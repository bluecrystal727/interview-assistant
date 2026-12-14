const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { cropBounds, displayRegion, windowRegion, findWindowSource, createScreenReader } = require('../screen-ocr.cjs');
const { captionKey, mergeScreenCaption, filterInterviewerCaption } = require('../caption-match.js');
const extendScreenCaption = (previous, next) => mergeScreenCaption(previous, next)?.text ?? null;

test('region fractions map to the captured image size, including its lower right edge', () => {
  assert.deepEqual(cropBounds({ x: 0.5, y: 0.75, width: 0.50000001, height: 0.25 }, { width: 1920, height: 1080 }),
    { x: 960, y: 810, width: 960, height: 270 });
});

test('caption keys ignore casing, punctuation and line wrapping', () => {
  assert.equal(captionKey('How do you deploy\nKubernetes?'), captionKey('HOW DO YOU DEPLOY KUBERNETES'));
});

test('a selected region uses the physical origin of its display', () => {
  assert.deepEqual(displayRegion({ x: 0.5, y: 0.75, width: 0.5, height: 0.25 },
    { x: -1920, y: 240, width: 1920, height: 1080 }),
  { x: -960, y: 1050, width: 960, height: 270 });
});

test('rolling screen captions require overlap and tolerate small OCR errors', () => {
  assert.equal(extendScreenCaption('How would you test', 'you test a payment API?'),
    'How would you test a payment API?');
  assert.equal(extendScreenCaption('How would you test a payment API?', 'a payment API?'),
    'How would you test a payment API?');
  assert.equal(extendScreenCaption('What is your', 'biggest strength?'), null);
  assert.equal(extendScreenCaption('What is your biggest strength?', 'Why do you want this role?'), null);
  assert.equal(extendScreenCaption('Describe the test. What failed?', 'What failed? How did you fix it?'),
    'Describe the test. What failed? How did you fix it?');
  assert.equal(extendScreenCaption('How would you test a payment API', 'would you tesl a payment API? What would you automate?'),
    'How would you test a payment API? What would you automate?');
  assert.equal(extendScreenCaption('Can you test API version 1?', 'Can you test API version 2?'), null);
  // An unfinished live caption can be revised. The newer reading wins and is never hidden as OCR noise.
  assert.equal(extendScreenCaption('You can deploy this now', 'You can’t deploy this now'), 'You can’t deploy this now');
});

test('caption merging follows live revisions and ignores OCR misreadings', () => {
  assert.equal(extendScreenCaption('I want to no about', 'I want to know about your project'), 'I want to know about your project');
  assert.equal(extendScreenCaption('Tell me about your last project and what you', 'last project and what do you think went wrong'),
    'Tell me about your last project and what do you think went wrong');
  assert.equal(extendScreenCaption('How would you test a payment API', 'How would you test a payrnent API? What would'),
    'How would you test a payment API? What would');
  assert.equal(extendScreenCaption('We use Kafka for the event pipeline', 'Wc usc Kafka for thc cvcnt pipeline and Postgres'),
    'We use Kafka for the event pipeline and Postgres');
  assert.equal(extendScreenCaption('Thanks for joining. Can you tell me about your last project and', 'about your last project and what you'),
    'Thanks for joining. Can you tell me about your last project and what you');
  // A finished sentence is not revised, and a frame showing only part of the text changes nothing.
  assert.equal(extendScreenCaption('What is your biggest strength?', 'And what is your biggest weakness?'), null);
  assert.equal(extendScreenCaption('One two three four five six seven eight nine', 'One two three four'),
    'One two three four five six seven eight nine');
});

test('a changed word is a correction, not an OCR misreading, and long captions take two-word fixes', () => {
  assert.equal(extendScreenCaption('Tell me about the project you shipped last year', 'Tell me about the product you shipped last year'),
    'Tell me about the product you shipped last year');
  assert.equal(extendScreenCaption('So for the backend we use Java and the frontend uses React',
    'So for the backend we used Kotlin and the frontend uses React'),
  'So for the backend we used Kotlin and the frontend uses React');
  // Look-alike characters are still OCR misreadings, and short captions do not take two-word changes.
  assert.equal(extendScreenCaption('Tell me about the project you shipped', 'Tell me about the proiecl you shipped'),
    'Tell me about the project you shipped');
  assert.equal(extendScreenCaption('What stack do you use', 'What team do you lead'), null);
});

test('speaker names are labels, not caption text', () => {
  const text = (frame, state, name = '') => filterInterviewerCaption(frame, state, name).groups;
  assert.deepEqual(text('Dana Smith\nTell me about your last project\nAlex Chen\nI built a billing service', {}, 'Alex Chen'), [
    { text: 'Tell me about your last project', self: false }, { text: 'I built a billing service', self: true },
  ]);
  assert.deepEqual(text('Dana Smith (Guest): Why this company?'), [{ text: 'Why this company?', self: false }]);
  // A sentence with a colon, and a short line that may be speech, keep their words.
  assert.deepEqual(text('Here is the thing: why did it fail?'), [{ text: 'Here is the thing: why did it fail?', self: false }]);
  assert.deepEqual(text('Hello Alex'), [{ text: 'Hello Alex', self: false }]);
  // A name seen above a caption is a label later too, even as the last line.
  const state = filterInterviewerCaption('Dana Smith\nHow big was it');
  assert.deepEqual(text('How big was it\nDana Smith', state), [{ text: 'How big was it', self: false }]);
});

test('dragging pins the initial window and OCR keeps using it when other windows cover it', async () => {
  const handlers = new Map();
  const samples = [];
  let picker;
  let frame = { png: 'example', capturedAt: 10 };
  const outside = [1.2, 1.2, 1.3, 1.3];
  let pointer = outside;
  let enumerations = 0;
  const display = { id: 1, bounds: { x: 0, y: 0, width: 1280, height: 720 } };
  class Picker extends EventEmitter {
    constructor() {
      super();
      picker = this;
      this.webContents = { mainFrame: {}, on() {}, setWindowOpenHandler() {},
        executeJavaScript: async () => frame };
    }
    loadFile(file) {
      this.webContents.mainFrame.url = pathToFileURL(file).href;
      this.webContents.getURL = () => this.webContents.mainFrame.url;
      return Promise.resolve();
    }
    setAlwaysOnTop() {}
    setContentProtection(value) { this.protected = value; }
    isDestroyed() { return false; }
    show() { this.shown = true; }
    hide() { this.hidden = true; }
    close() { this.emit('closed'); }
  }
  const reader = createScreenReader({
    BrowserWindow: Picker,
    ipcMain: { handle: (name, callback) => handlers.set(name, callback) },
    screen: { getCursorScreenPoint() {}, getDisplayNearestPoint: () => display,
      dipToScreenRect: () => ({ x: 0, y: 0, width: 1920, height: 1080 }) },
    desktopCapturer: { getSources: async () => {
      enumerations++;
      return [{ id: 'window:200:0' }, { id: 'window:100:0' }];
    } },
    ocr: { read: async request => {
      samples.push(request);
      if (request.action === 'cursor') return { pointer };
      if (request.action === 'pick') return { target: { hwnd: '100', x: 192, y: 108, width: 960, height: 540 } };
      return request.pointers.length ? { text: 'Tell me about yourself.', clipped: true } : { text: 'What is an API?' };
    }, stop() {} },
  });
  let assistantHidden = false;
  const selection = reader.select(() => { assistantHidden = picker.shown; });
  await Promise.resolve();
  assert.equal(assistantHidden, true);
  assert.equal(picker.protected, false);
  reader.setContentProtection(true);
  assert.equal(picker.protected, true);
  const event = { sender: picker.webContents, senderFrame: picker.webContents.mainFrame };
  await handlers.get('screen-window-anchor')(event, { x: 0.125, y: 0.125 });
  assert.deepEqual(samples[0], { action: 'pick', pid: process.pid, x: 240, y: 135 });
  assert.equal(reader.allowsCapture(picker.webContents), false);
  const source = await handlers.get('screen-region-source')(event, { x: 0.125, y: 0.125, width: 0.25, height: 0.25 });
  assert.deepEqual(source, { id: 'window:100:0', crop: { x: 0.05, y: 0.05, width: 0.5, height: 0.5 } });
  assert.equal(reader.allowsCapture(picker.webContents), true);
  handlers.get('screen-region-picked')(event, true);
  assert.equal(await selection, true);
  assert.equal(picker.hidden, true);
  reader.setContentProtection(false);
  assert.equal(picker.protected, false);
  assert.equal(reader.allowsCapture(picker.webContents), false);
  // Text above the pointer is still read. The pointer of the previous reading counts once more,
  // because the capture stream can hold an older frame.
  const inside = [0.4, 0.5, 0.6, 0.7];
  pointer = inside;
  const clipped = { text: 'Tell me about yourself.', capturedAt: 10, cursorNear: true };
  assert.deepEqual(await reader.read(), clipped);
  pointer = outside;
  assert.deepEqual(await reader.read(), clipped);
  assert.deepEqual(await reader.read(), { text: 'What is an API?', capturedAt: 10 });
  assert.deepEqual(await reader.read(), { text: 'What is an API?', capturedAt: 10 });
  frame = null;
  assert.deepEqual(await reader.read(), { unavailable: true });
  frame = { png: 'example', capturedAt: 10 };
  pointer = null;
  assert.deepEqual(await reader.read(), { unavailable: true });
  assert.equal(enumerations, 1);
  assert.deepEqual(samples.filter(request => request.action === 'ocr'), [
    { action: 'ocr', png: 'example', pointers: [inside, inside] },
    { action: 'ocr', png: 'example', pointers: [inside] },
    { action: 'ocr', png: 'example', pointers: [] },
  ]);
  assert.deepEqual(samples[1], { action: 'cursor', hwnd: '100', ...source.crop });
  reader.stop();
});

test('window selection excludes app-owned sources and rejects crops that cross window borders', () => {
  assert.equal(findWindowSource([{ id: 'window:100:1' }, { id: 'window:200:0' }], '100'), undefined);
  assert.throws(() => windowRegion({ x: 90, y: 100, width: 100, height: 50 },
    { x: 100, y: 100, width: 200, height: 100 }), /fully inside/);
});
