const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

const autoAnswerDelay = () => new Promise(resolve => setTimeout(resolve, 900));

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

function renderer({ display, moduleLoad, close, selectScreen, stopScreen, screenText, screenTime = Date.now,
  configure = async () => ({ localTranscription: true, answersAvailable: true }) } = {}) {
  const ids = [...fs.readFileSync(require.resolve('../index.html'), 'utf8').matchAll(/id="([^"]+)"/g)].map(m => m[1]);
  const elements = Object.fromEntries(ids.map(id => [id, {
    id, value: '', textContent: '', disabled: false, checked: false,
  }]));
  const captions = [];
  const answers = [];
  const rootStyles = new Map();
  elements.transcript.append = caption => captions.push(caption);
  elements.transcript.replaceChildren = () => { captions.length = 0; };
  elements.prepResults.append = () => {};
  elements.prepResults.replaceChildren = () => {};
  elements.question.focus = () => {};
  let transcriptions = 0;
  let selections = 0;
  let audioRequests = 0;
  let node;
  let realtimeCallback;
  let transparentModeCallback;
  const realtimeStarts = [];
  const realtimeFrames = [];
  const tracks = [{ stop() { this.stopped = true; } }];
  const stream = { getAudioTracks: () => tracks, getTracks: () => tracks };
  const context = vm.createContext({
    document: {
      querySelectorAll: () => Object.values(elements),
      createElement: () => ({
        remove() {
          const index = captions.indexOf(this);
          if (index !== -1) captions.splice(index, 1);
        },
        replaceChildren(...children) {
          this.children = children;
          this.textContent = children.map(child => child.textContent).join('');
        },
      }),
      documentElement: { style: { setProperty: (name, value) => rootStyles.set(name, value) } },
    },
    window: { assistant: {
      configure,
      cancel: async () => {}, cancelAnswer: async () => {},
      answer: async input => { answers.push(input); return { cancelled: false }; },
      selectScreenRegion: async () => { selections++; return selectScreen?.promise ?? true; },
      setSystemPrompt: async prompt => prompt.trim() || 'Default interview prompt.',
      readScreenRegion: async () => {
        const text = screenText?.();
        return text && { text, capturedAt: screenTime() };
      },
      stopScreenRegion: async () => stopScreen?.promise,
      transcribe: async () => { transcriptions++; return 'Question'; },
      info: async () => ({ platform: 'win32', transparentMode: false, protection: false, systemPrompt: 'Default interview prompt.' }),
      onTransparentMode: callback => { transparentModeCallback = callback; },
      setTransparentMode: async enabled => ({ transparentMode: enabled, protection: enabled }),
      startRealtimeTranscription: async input => { realtimeStarts.push(input); },
      realtimeAudio: async input => { realtimeFrames.push(input); },
      onRealtimeTranscription: callback => { realtimeCallback = callback; },
      onDelta() {}, onShortcut() {},
    } },
    navigator: { mediaDevices: { getDisplayMedia: () => {
      audioRequests++;
      return display?.promise || Promise.resolve(stream);
    } } },
    MediaStream: class {},
    AudioContext: class {
      constructor(options) {
        this.sampleRate = options?.sampleRate;
        this.state = 'running';
        this.audioWorklet = { addModule: () => moduleLoad?.promise || Promise.resolve() };
      }
      createMediaStreamSource() { return { connect(n) { return n; }, disconnect() {} }; }
      createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
      async resume() {}
      close() { return close?.promise || Promise.resolve(); }
    },
    AudioWorkletNode: class {
      constructor(_, __, options) { node = this; this.options = options; this.port = {}; }
      connect(n) { return n; }
      disconnect() {}
    },
    setTimeout, clearTimeout,
  });
  for (const file of ['../caption-match.js', '../renderer.js']) {
    vm.runInContext(fs.readFileSync(require.resolve(file), 'utf8'), context);
  }
  return { elements, stream, tracks, context, captions, answers, rootStyles, realtimeStarts, realtimeFrames,
    realtimeEvent: realtimeCallback, transparentModeEvent: transparentModeCallback, get node() { return node; },
    get transcriptions() { return transcriptions; }, get selections() { return selections; },
    get audioRequests() { return audioRequests; } };
}

test('AI answers stand in for the candidate in the log and follow-up context', async () => {
  const r = renderer();
  vm.runInContext("window.assistant.answer = async input => { ui.output.textContent = 'Answer to ' + input.question; return { cancelled: false }; }", r.context);
  await r.elements.apply.onclick();
  vm.runInContext('refreshLog()', r.context);
  assert.equal(r.elements.exportLog.disabled, true);
  r.elements.question.value = 'Which database?';
  await r.elements.answer.onclick();
  r.context.sent = [];
  vm.runInContext("window.assistant.answer = async input => { sent.push(input); ui.output.textContent = 'Second'; return { cancelled: false }; }", r.context);
  r.elements.question.value = 'Why that one?';
  await r.elements.answer.onclick();
  const [request] = r.context.sent;
  assert.equal(JSON.stringify(request.previousTurns), JSON.stringify([{ question: 'Which database?', response: 'Answer to Which database?' }]));
  assert.equal('candidateTranscript' in request, false);
  r.elements.sessionLog.open = true;
  vm.runInContext('refreshLog()', r.context);
  assert.equal(r.elements.logEntries.textContent,
    '1. Question\nWhich database?\n\nAI answer\nAnswer to Which database?\n\n2. Question\nWhy that one?\n\nAI answer\nSecond');
});

test('Ask AI shows a similar prepared answer before starting the Short live answer', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  vm.runInContext(`prepPairs = [
    { question: 'How do you test a payments API?', answer: 'I check idempotency.' },
    { question: 'How do you deploy Kubernetes?', answer: 'I use staged rollouts.' },
  ];
  latestQuestion = 'How would you test the payments API?';
  window.assistant.answer = async input => {
    if (ui.prepAnswer.value !== 'I check idempotency.') throw new Error('Prepared answer was not displayed.');
    ui.output.textContent = 'SAY: I check idempotency and retries.';
    return { cancelled: false };
  };`, r.context);
  await r.elements.answer.onclick();
  assert.equal(r.elements.question.value, 'How would you test the payments API?');
  assert.equal(r.elements.prepAnswer.value, 'I check idempotency.');
  assert.match(vm.runInContext('logText()', r.context), /How would you test the payments API\?[\s\S]+SAY: I check idempotency and retries\./);
});

test('starting a new interview clears follow-up context and ignores a late answer', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  r.elements.sessionLog.close = () => {};
  const late = deferred();
  r.context.lateAnswer = late.promise;
  vm.runInContext(`window.confirm = () => true;
    sessionLog.push({question: 'Earlier question', response: 'Earlier draft'});
    latestQuestion = 'Earlier caption';
    window.assistant.answer = () => lateAnswer;`, r.context);
  const answering = r.elements.answer.onclick();
  await r.elements.newInterview.onclick();
  late.resolve({ cancelled: false });
  await answering;
  assert.equal(vm.runInContext('logText()', r.context), '');
  assert.equal(vm.runInContext('latestQuestion', r.context), '');
  assert.equal(r.elements.question.value, '');
  assert.equal(r.elements.output.textContent, '');
});

test('Stop during the system audio picker disposes late tracks without opening processing', async () => {
  const display = deferred();
  const r = renderer({ display });
  const starting = r.elements.testAudio.onclick();
  assert.equal(r.elements.stop.disabled, false);
  await r.elements.stop.onclick();
  await r.elements.selectScreen.onclick();
  assert.equal(r.selections, 0);
  display.resolve(r.stream);
  await starting;
  assert.equal(r.elements.selectScreen.disabled, false);
  assert.equal(r.tracks[0].stopped, true);
  assert.equal(r.node, undefined);
  assert.equal(r.transcriptions, 0);
});

test('the app checkbox enables opacity and a tray change makes the UI opaque again', async () => {
  const r = renderer();
  await Promise.resolve();
  assert.equal(r.elements.transparentMode.checked, false);
  assert.equal(r.elements.opacity.disabled, true);
  r.elements.opacity.value = '35';
  r.elements.transparentMode.checked = true;
  await r.elements.transparentMode.onchange();
  assert.equal(r.elements.opacity.disabled, false);
  assert.equal(r.rootStyles.get('--background-opacity'), '35%');
  assert.equal(r.elements.opacityValue.textContent, '35%');
  assert.match(r.elements.protection.textContent, /requested/);
  r.transparentModeEvent({ transparentMode: false, protection: false });
  assert.equal(r.elements.transparentMode.checked, false);
  assert.equal(r.elements.opacity.disabled, true);
  assert.equal(r.rootStyles.get('--background-opacity'), '100%');
  assert.match(r.elements.protection.textContent, /off/);
});

test('Stop during worklet loading cannot restart a closed audio context', async () => {
  const moduleLoad = deferred();
  const r = renderer({ moduleLoad });
  const starting = r.elements.testAudio.onclick();
  await Promise.resolve();
  await r.elements.stop.onclick();
  moduleLoad.resolve();
  await starting;
  assert.equal(r.node, undefined);
  assert.equal(r.tracks[0].stopped, true);
});

test('diagnostic runs without a key and does not transcribe meter messages', async () => {
  const r = renderer();
  await r.elements.testAudio.onclick();
  assert.equal(r.node.options.processorOptions.monitorOnly, true);
  r.node.port.onmessage({ data: { type: 'level', rms: 0.1, speaking: false } });
  r.node.port.onmessage({ data: { samples: new Float32Array(16000), sampleRate: 16000, final: true } });
  await vm.runInContext('queue', r.context);
  assert.ok(r.elements.level.value > 0);
  assert.equal(r.transcriptions, 0);
  await r.elements.stop.onclick();
});

test('pure silence boundary finishes a pending question without an API upload', async () => {
  const r = renderer();
  await r.elements.testAudio.onclick();
  vm.runInContext("enqueue({ type: 'boundary', final: true }, epoch)", r.context);
  await vm.runInContext('queue', r.context);
  assert.equal(r.transcriptions, 0);
  await r.elements.stop.onclick();
});

test('one click requests a full answer using the whole recruiter paragraph', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  vm.runInContext(`recordScreenCaption('First sentence. Second sentence.');
    recordScreenCaption('First sentence. Second sentence. Third sentence?');`, r.context);
  assert.equal(r.captions.length, 1);
  r.elements.question.value = 'My notes.';
  await r.captions[0].onclick({ detail: 1 });
  assert.equal(r.answers.length, 1);
  assert.equal(r.answers[0].command, '');
  assert.equal(r.answers[0].question, 'First sentence. Second sentence. Third sentence?');
  assert.equal(r.elements.question.value, r.answers[0].question);
});

test('screen text suppresses repeated OCR readings and updates overlapping captions', async () => {
  let text;
  let at = 0;
  const r = renderer({ screenText: () => text, screenTime: () => at });
  await r.elements.apply.onclick();
  await r.elements.selectScreen.onclick();
  for (const frame of ['How would you test an API', 'How would you tesl an API', '', 'HOW WOULD YOU TEST\nAN API',
    'How would you test an API? What would you automate?', 'You: I use automated tests.\nInterviewer: Why do you want this role?',
    'How would you test an API?', 'How would you test an API? What would you autornate?']) {
    text = frame;
    at += 400;
    await vm.runInContext('clearTimeout(screenTimer); scanScreen(screenEpoch)', r.context);
  }
  assert.equal(r.elements.screenState.textContent, 'Screen text detected');
  await r.elements.stopScreen.onclick();
  assert.equal(r.elements.screenState.textContent, 'Screen text off');
  r.elements.question.value = '';
  await r.elements.answer.onclick();
  assert.equal(r.answers.at(-1).question, 'Why do you want this role?');
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'How would you test an API? What would you automate?', 'Why do you want this role?',
  ]);
});

test('screen captions after an answer start a new caption while the answered one stays listed', async () => {
  let text;
  let at = 0;
  const r = renderer({ screenText: () => text, screenTime: () => at });
  await r.elements.apply.onclick();
  await r.elements.selectScreen.onclick();
  const scan = async frame => {
    text = frame;
    at += 500;
    await vm.runInContext('clearTimeout(screenTimer); scanScreen(screenEpoch)', r.context);
  };
  const shown = () => r.captions.map(caption => caption.textContent);
  try {
    for (const frame of ['My name i', 'My name is', 'My name is + My name is abc', 'My name is abc def']) await scan(frame);
    assert.deepEqual(shown(), ['My name is abc def']);
    await r.captions.at(-1).onclick();
    // The answered caption stays on screen above the interviewer's next words.
    await scan('My name is abc def (upbeat music)');
    await scan('My name is abc def');
    assert.deepEqual(shown(), ['My name is abc def']);
    await scan('My name is abc def I use C++');
    await scan('My name is abc def I use C++ every');
    await scan('name is abc def I use C++ every day');
    assert.deepEqual(shown(), ['My name is abc def', 'I use C++ every day']);
    // A later answer finishes that caption too, even with both still visible.
    r.elements.question.value = 'Typed question';
    await r.elements.answer.onclick();
    await scan('My name is abc def I use C++ every day');
    await scan('My name is abc def I use C++ every day What else');
    assert.deepEqual(shown(), ['My name is abc def', 'I use C++ every day', 'What else']);
  } finally {
    await r.elements.stopScreen.onclick();
  }
});

test('a new short question that replaces the previous caption on screen keeps the earlier words', () => {
  const r = renderer();
  const record = (text, at) => {
    r.context.screenSample = { text, at };
    vm.runInContext('recordScreenCaption(screenSample.text, screenSample.at)', r.context);
  };
  record('What stack do you use', 1000);
  record('What team do you lead', 3000);
  record('Tell me about yourself', 5000);
  record('Tell me about your team', 7000);
  // Without speaker labels the questions share a paragraph, but none replaces another.
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'What stack do you use What team do you lead Tell me about yourself Tell me about your team',
  ]);
});

test('OCR keeps one paragraph across long pauses and rolling text', () => {
  const r = renderer();
  const record = (text, at) => {
    r.context.screenSample = { text, at };
    vm.runInContext('recordScreenCaption(screenSample.text, screenSample.at)', r.context);
  };
  record('Thanks for joining us today.', 1000);
  const first = r.captions[0];
  record('Tell me about your role', 2000);
  record('Tell me about your role', 4000);
  record('Tell me about your role', 5000);
  assert.equal(r.captions.length, 1);
  assert.equal(first.textContent, 'Thanks for joining us today. Tell me about your role');

  record('Tell me about your role in the launch', 7000);
  record('Tell me about your role in the launch last year', 7900);
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'Thanks for joining us today. Tell me about your role in the launch last year',
  ]);
});

test('Google Meet filters You paragraphs even when the speaker label scrolls away', async () => {
  let text;
  let at = 0;
  const r = renderer({ screenText: () => text, screenTime: () => at });
  await r.elements.selectScreen.onclick();
  try {
    for (const frame of [
      'Interviewer: First tell me about\nyour last project.\nYou: I led the team\nand ran the release.',
      'and ran the release.\nInterviewer: What did you learn?',
      'Interviewer: What did you learn?\nWhat would you change next time?',
    ]) {
      text = frame;
      at += 1000;
      await vm.runInContext('clearTimeout(screenTimer); scanScreen(screenEpoch)', r.context);
    }
    assert.deepEqual(r.captions.map(caption => caption.textContent), [
      'First tell me about your last project.',
      'What did you learn? What would you change next time?',
    ]);
  } finally {
    await r.elements.stopScreen.onclick();
  }
});

test('session setup shows the full prompt and restores it when an empty prompt is applied', async () => {
  const r = renderer();
  await Promise.resolve();
  assert.equal(r.elements.systemPrompt.value, 'Default interview prompt.');
  r.elements.systemPrompt.value = ' Speak as the candidate. ';
  await r.elements.applyPrompt.onclick();
  assert.equal(r.elements.systemPrompt.value, 'Speak as the candidate.');
  r.elements.systemPrompt.value = '';
  await r.elements.applyPrompt.onclick();
  assert.equal(r.elements.systemPrompt.value, 'Default interview prompt.');
});

test('answer provider selection keeps model drafts and only sends keys for the selected services', async () => {
  let settings;
  const { elements } = renderer({ configure: async input => {
    settings = input;
    return { answersAvailable: true, configuredKeys: ['openai', 'claude'] };
  } });
  elements.answerProvider.value = 'claude';
  elements.answerProvider.onchange();
  elements.answerModel.value = 'custom-claude-model';
  elements.answerModel.oninput();
  elements.answerProvider.value = 'gemini';
  elements.answerProvider.onchange();
  assert.equal(elements.answerModel.value, '');
  elements.answerProvider.value = 'claude';
  elements.answerProvider.onchange();
  elements.transcriptionProvider.value = 'cloud';
  elements.transcriptionProvider.onchange();
  assert.equal(elements.openaiKeyField.hidden, false);
  assert.equal(elements.geminiKeyField.hidden, true);
  elements.key.value = 'openai-fixture';
  elements.claudeKey.value = 'claude-fixture';
  elements.geminiKey.value = 'unused-gemini-fixture';
  await elements.apply.onclick();
  assert.equal(settings.answerProvider, 'claude');
  assert.equal(settings.answerModel, 'custom-claude-model');
  assert.equal(settings.key, 'openai-fixture');
  assert.equal(settings.claudeKey, 'claude-fixture');
  assert.equal(settings.geminiKey, '');
  assert.equal(elements.key.value, '');
  assert.equal(elements.claudeKey.value, '');
});

test('screen capture and audio exclude each other during selection, capture, and cleanup', async () => {
  const selectScreen = deferred();
  const stopScreen = deferred();
  const r = renderer({ selectScreen, stopScreen });
  await r.elements.apply.onclick();
  const selecting = r.elements.selectScreen.onclick();
  assert.equal(r.elements.listen.disabled, true);
  await r.elements.listen.onclick();
  selectScreen.resolve(true);
  await selecting;
  await r.elements.testAudio.onclick();
  const stopping = r.elements.stopScreen.onclick();
  await r.elements.listen.onclick();
  assert.equal(r.audioRequests, 0);
  stopScreen.resolve();
  await stopping;
  await r.elements.listen.onclick();
  assert.equal(r.audioRequests, 1);
  assert.equal(r.elements.selectScreen.disabled, true);
  await r.elements.selectScreen.onclick();
  assert.equal(r.selections, 1);
  await r.elements.stop.onclick();
  assert.equal(r.elements.selectScreen.disabled, false);
});

test('restart remains disabled until audio cleanup has completed', async () => {
  const close = deferred();
  const r = renderer({ close });
  await r.elements.testAudio.onclick();
  const stopping = r.elements.stop.onclick();
  assert.equal(r.elements.testAudio.disabled, true);
  close.resolve();
  await stopping;
  assert.equal(r.elements.testAudio.disabled, false);
});

test('captions leave typed questions intact and Ask AI can use the latest turn', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  await r.elements.listen.onclick();
  r.elements.question.value = 'Typed question';
  for (const final of [false, true]) {
    r.node.port.onmessage({ data: { samples: new Float32Array(16000), sampleRate: 16000, final } });
  }
  await vm.runInContext('queue', r.context);
  assert.equal(r.elements.question.value, 'Typed question');
  assert.equal(r.captions.length, 1);
  assert.equal(r.answers.length, 0);
  await r.elements.short.onclick();
  assert.equal(r.answers[0].question, 'Typed question');
  assert.equal(r.answers[0].command, 'short');
  r.elements.question.value = '';
  await r.elements.answer.onclick();
  assert.equal(r.answers[1].question, 'Question Question');
  assert.equal(r.answers[1].command, '');
  assert.equal(r.elements.question.value, 'Question Question');
  r.elements.clearCaptions.onclick();
  assert.equal(r.captions.length, 0);
  assert.equal(r.elements.useLatest.disabled, true);
  await r.elements.stop.onclick();
});

test('Realtime captions stream before a turn is final and auto-answer starts on completion', async () => {
  const r = renderer({ configure: async () => ({ realtimeTranscription: true, answersAvailable: true }) });
  await r.elements.apply.onclick();
  r.elements.auto.checked = true;
  await r.elements.listen.onclick();
  const [{ id }] = r.realtimeStarts;
  assert.equal(r.realtimeStarts[0].source, 'interviewer');
  assert.equal(vm.runInContext('audioContext.sampleRate', r.context), 24000);
  assert.equal(r.node.options.processorOptions.streaming, true);
  r.node.port.onmessage({ data: { type: 'speech', speaking: true } });
  r.node.port.onmessage({ data: { type: 'audio', pcm: new ArrayBuffer(4800) } });
  assert.equal(r.realtimeFrames[0].pcm.byteLength, 4800);
  r.realtimeEvent({ source: 'interviewer', id, type: 'delta', itemId: 'question', text: 'What is' });
  assert.equal(r.elements.latestText.textContent, 'What is');
  assert.equal(r.answers.length, 0);
  r.node.port.onmessage({ data: { type: 'speech', speaking: false } });
  r.node.port.onmessage({ data: { type: 'commit', final: true } });
  const { sequence } = r.realtimeFrames.at(-1);
  r.realtimeEvent({ source: 'interviewer', id, type: 'transcript', itemId: 'question',
    text: 'What is CI?', sequence, final: true });
  assert.equal(r.captions.length, 1);
  assert.equal(r.answers.length, 0);
  await autoAnswerDelay();
  assert.equal(r.answers[0].question, 'What is CI?');
  assert.equal(r.transcriptions, 0);
  await r.elements.stop.onclick();
  r.realtimeEvent({ source: 'interviewer', id, type: 'transcript', itemId: 'late',
    text: 'Stale answer', sequence: sequence + 1, final: true });
  assert.equal(r.captions.length, 1);
});

test('recruiter text stays together through noise and music, and splits after an answer', async () => {
  const r = renderer({ configure: async () => ({ realtimeTranscription: true, answersAvailable: true }) });
  await r.elements.apply.onclick();
  await r.elements.listen.onclick();
  await new Promise(setImmediate);
  assert.deepEqual(r.realtimeStarts.map(start => start.source), ['interviewer']);
  const interviewer = vm.runInContext('recorder', r.context);
  const { id } = r.realtimeStarts[0];
  const capture = (start, end) => {
    for (const data of [{ type: 'speech', speaking: true }, { type: 'speech', speaking: false },
      { type: 'commit', start, end, final: true }]) interviewer.port.onmessage({ data });
    return r.realtimeFrames.at(-1);
  };
  const transcript = ({ source, sequence }, text) => r.realtimeEvent({
    source, id, type: 'transcript', itemId: 'item-' + sequence, sequence, text, final: true,
  });
  transcript(capture(10, 20), '[blank caption]');
  transcript(capture(25, 35), '(upbeat music)');
  assert.equal(r.captions.length, 0);
  transcript(capture(40, 100), 'Walk me through the change.');
  const late = capture(130, 200);
  transcript(capture(210, 265), 'Explain CI (continuous integration).');
  await r.captions[0].onclick();
  // Speech committed before the answer still belongs to the answered paragraph.
  transcript(late, '(upbeat music) How did you test it? [applause]');
  assert.equal(r.captions.length, 1);
  transcript(capture(355, 390), 'What would you do differently?');
  transcript(capture(400, 420), 'And why?');
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'Walk me through the change. Explain CI (continuous integration). How did you test it?',
    'What would you do differently? And why?',
  ]);
  await r.captions[1].onclick();
  assert.deepEqual(r.answers.map(({ question }) => question), [
    'Walk me through the change. Explain CI (continuous integration).',
    'What would you do differently? And why?',
  ]);
  await r.elements.stop.onclick();
});

test('offline transcription joins recruiter sentences and starts a new paragraph after an answer', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  await r.elements.listen.onclick();
  const interviewer = vm.runInContext('recorder', r.context);
  const transcribe = async (text, start, end) => {
    r.context.recognized = text;
    vm.runInContext('window.assistant.transcribe = async () => recognized', r.context);
    interviewer.port.onmessage({ data: { type: 'speech', speaking: true } });
    interviewer.port.onmessage({ data: { type: 'speech', speaking: false } });
    interviewer.port.onmessage({ data: { samples: new Float32Array(16000), sampleRate: 16000, final: true, start, end } });
    await vm.runInContext('queue', r.context);
  };
  await transcribe('Here is the first part.', 10, 50);
  await transcribe('Here is the second part. (upbeat music)', 80, 120);
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'Here is the first part. Here is the second part.',
  ]);
  r.elements.question.value = '';
  await r.elements.answer.onclick();
  await transcribe('Could you explain how it worked?', 170, 200);
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'Here is the first part. Here is the second part.', 'Could you explain how it worked?',
  ]);
  await r.elements.stop.onclick();
});

test('auto-answer waits after a pause and answers the whole turn when the interviewer keeps speaking', async () => {
  const r = renderer({ configure: async () => ({ realtimeTranscription: true, answersAvailable: true }) });
  await r.elements.apply.onclick();
  r.elements.auto.checked = true;
  await r.elements.listen.onclick();
  const [{ id }] = r.realtimeStarts;
  const turn = text => {
    r.node.port.onmessage({ data: { type: 'speech', speaking: true } });
    r.node.port.onmessage({ data: { type: 'speech', speaking: false } });
    r.node.port.onmessage({ data: { type: 'commit', final: true } });
    const { sequence } = r.realtimeFrames.at(-1);
    r.realtimeEvent({ source: 'interviewer', id, type: 'transcript', itemId: 'item-' + sequence, text, sequence, final: true });
  };
  turn('Tell me about your last project');
  r.node.port.onmessage({ data: { type: 'speech', speaking: true } });
  await autoAnswerDelay();
  assert.equal(r.answers.length, 0);
  r.node.port.onmessage({ data: { type: 'speech', speaking: false } });
  r.node.port.onmessage({ data: { type: 'commit', final: true } });
  const { sequence } = r.realtimeFrames.at(-1);
  r.realtimeEvent({ source: 'interviewer', id, type: 'transcript', itemId: 'noise', text: '(typing)', sequence, final: true });
  await autoAnswerDelay();
  assert.deepEqual(r.answers.map(answer => answer.question), ['Tell me about your last project']);
  turn("and what you'd change.");
  r.elements.auto.checked = false;
  r.elements.auto.onchange();
  await autoAnswerDelay();
  assert.equal(r.answers.length, 1);
  await r.elements.stop.onclick();
});

test('listening never opens the microphone', async () => {
  const r = renderer();
  let microphoneRequests = 0;
  r.context.countMicrophone = () => { microphoneRequests++; };
  vm.runInContext('navigator.mediaDevices.getUserMedia = async () => { countMicrophone(); };', r.context);
  assert.equal('microphoneTranscription' in r.elements, false);
  await r.elements.apply.onclick();
  await r.elements.listen.onclick();
  await new Promise(setImmediate);
  assert.equal(microphoneRequests, 0);
  await r.elements.stop.onclick();
});

test('auto-answers and edits in the prep pane keep the prep search and editor intact', async () => {
  const r = renderer({ configure: async () => ({ realtimeTranscription: true, answersAvailable: true }) });
  await r.elements.apply.onclick();
  vm.runInContext(`prepPairs = [
    { question: 'How do you test a payments API?', answer: 'I check idempotency.' },
    { question: 'How do you deploy Kubernetes?', answer: 'I use staged rollouts.' },
  ];`, r.context);
  r.elements.prepSearch.value = 'Kubernetes';
  r.elements.prepSearch.oninput();
  assert.equal(r.elements.prepAnswer.value, 'I use staged rollouts.');
  r.elements.auto.checked = true;
  await r.elements.listen.onclick();
  const [{ id }] = r.realtimeStarts;
  r.node.port.onmessage({ data: { type: 'commit', final: true } });
  const { sequence } = r.realtimeFrames.at(-1);
  r.realtimeEvent({ source: 'interviewer', id, type: 'transcript', itemId: 'question',
    text: 'How would you test the payments API?', sequence, final: true });
  await autoAnswerDelay();
  assert.equal(r.answers.length, 1);
  assert.equal(r.elements.prepSearch.value, 'Kubernetes');
  assert.equal(r.elements.prepAnswer.value, 'I use staged rollouts.');
  r.context.document.activeElement = r.elements.prepAnswer;
  await r.elements.answer.onclick();
  assert.equal(r.answers.length, 2);
  assert.equal(r.elements.prepAnswer.value, 'I use staged rollouts.');
  r.context.document.activeElement = r.elements.answer;
  await r.elements.answer.onclick();
  assert.equal(r.elements.prepSearch.value, '');
  assert.equal(r.elements.prepAnswer.value, 'I check idempotency.');
  await r.elements.stop.onclick();
});

test('Save DOCX drops blank prepared questions and names an answer without a question', async () => {
  const r = renderer();
  r.elements.prepResults.selectedOptions = [];
  r.context.saved = [];
  vm.runInContext(`window.assistant.sessionFile = async input => { saved.push(input.data); return true; };
    prepPairs = [
      { question: 'Why this role?', answer: 'Sample answer.' },
      { question: '', answer: '' },
      { question: ' ', answer: 'Orphan answer.' },
    ];`, r.context);
  await r.elements.savePrep.onclick();
  assert.equal(r.context.saved.length, 0);
  assert.equal(r.elements.status.textContent,
    'Prepared question 2 has an answer but no question. Add a question or delete it.');
  assert.equal(r.elements.prepAnswer.value, 'Orphan answer.');
  r.elements.prepQuestion.value = 'What did you build?';
  r.elements.prepQuestion.oninput();
  await r.elements.savePrep.onclick();
  assert.equal(r.elements.status.textContent, 'Interview prep DOCX saved.');
  assert.deepEqual(Array.from(r.context.saved[0], pair => pair.question), ['Why this role?', 'What did you build?']);
});

test('screen captions split after a pause or size limit and record a question repeated after it scrolled away', () => {
  const r = renderer();
  const record = (text, at) => {
    r.context.screenSample = { text, at };
    vm.runInContext('recordScreenCaption(screenSample.text, screenSample.at)', r.context);
  };
  record('Tell me about your last project.', 1000);
  record('Tell me about your last project.', 5000);
  record('What would you change?', 12000);
  record('Can you elaborate?', 13000);
  record('What would you change? Can you elaborate?', 14000);
  assert.deepEqual(r.captions.map(caption => caption.textContent), [
    'Tell me about your last project.', 'What would you change? Can you elaborate?',
  ]);
  record('Can you elaborate?', 40000);
  assert.equal(r.captions.length, 3);
  assert.equal(r.captions[2].textContent, 'Can you elaborate?');
  record(Array.from({ length: 200 }, (_, index) => 'word' + index).join(' '), 41000);
  assert.equal(r.captions.length, 3);
  record(Array.from({ length: 150 }, (_, index) => 'term' + index).join(' '), 42000);
  assert.equal(r.captions.length, 4);
  assert.match(r.captions[3].textContent, /^term0 term1/);
});

async function scanCaptionFrames(frames, captionName = '') {
  let text;
  let at = 0;
  const r = renderer({ screenText: () => text, screenTime: () => at });
  r.elements.captionName.value = captionName;
  await r.elements.selectScreen.onclick();
  for (const frame of frames) {
    const [next, seconds = 1] = Array.isArray(frame) ? frame : [frame];
    text = next;
    at += seconds * 1000;
    await vm.runInContext('clearTimeout(screenTimer); scanScreen(screenEpoch)', r.context);
  }
  await r.elements.stopScreen.onclick();
  return r.captions.map(caption => caption.textContent);
}

test('screen captions follow rolling windows, live revisions, and OCR misreadings without duplicates', async () => {
  const scenarios = [
    [[
      'Thanks for joining today. Can you tell me',
      'Thanks for joining today. Can you tell me\nabout your last project and',
      'about your last project and what you',
      'about your last project and what you\nlearned from it?',
      'learned from it?',
    ], ['Thanks for joining today. Can you tell me about your last project and what you learned from it?']],
    [['I want to no about', 'I want to know about your', 'I want to know about your project'],
      ['I want to know about your project']],
    [[
      'Tell me about your last project and what you',
      'last project and what do you think went wrong',
      'what do you think went wrong there?',
    ], ['Tell me about your last project and what do you think went wrong there?']],
    [[
      'How would you test a payment API',
      'How would you tesl a payment API',
      'How would you test a payrnent API? What would',
      'How would you test a payment API? What would you automate?',
    ], ['How would you test a payment API? What would you automate?']],
    [[
      'We use Kafka for the event pipeline\nand Postgres for reporting',
      'Wc usc Kafka for thc cvcnt pipeline\nand Postgres for reporting. Why',
      'and Postgres for reporting. Why did you',
    ], ['We use Kafka for the event pipeline and Postgres for reporting. Why did you']],
    [['Can you walk me through\nthe architecture of the system', 'the architecture of the system',
      'Can you walk me through\nthe architecture of the system you built?'],
    ['Can you walk me through the architecture of the system you built?']],
    [['What is your biggest strength?', ['And what is your biggest weakness?', 2]],
      ['What is your biggest strength? And what is your biggest weakness?']],
    [['Tell me about your project.', ['Tell me about your weakness.', 4]],
      ['Tell me about your project. Tell me about your weakness.']],
    [['Why do you want this role?', ['Why do you want this role?', 10], ['Why do you want this role?', 10]],
      ['Why do you want this role?']],
  ];
  for (const [frames, expected] of scenarios) assert.deepEqual(await scanCaptionFrames(frames), expected);
});

test('screen captions split interviewer turns around the candidate reply in each caption layout', async () => {
  // Google Meet: speaker names on their own line, "You" for the candidate, history kept on screen.
  assert.deepEqual(await scanCaptionFrames([
    'Interviewer\nWhat did you build?',
    'Interviewer\nWhat did you build?\nYou\nA billing service.',
    'Interviewer\nWhat did you build?\nYou\nA billing service.\nInterviewer\nHow big was the team?',
    'You\nA billing service.\nInterviewer\nHow big was the team? And your role?',
    'Interviewer\nHow big was the team? And your role?\nYou\nFive people. I led it.',
  ]), ['What did you build?', 'How big was the team? And your role?']);
  // A question asked again below the candidate reply is new speech.
  assert.deepEqual(await scanCaptionFrames([
    'Interviewer: Can you elaborate?',
    'Interviewer: Can you elaborate?\nYou: Sure, I built the API.',
    'You: Sure, I built the API.',
    'You: Sure, I built the API.\nInterviewer: Can you elaborate?',
  ]), ['Can you elaborate?', 'Can you elaborate?']);
  // Zoom: one speaker at a time.
  assert.deepEqual(await scanCaptionFrames([
    'Interviewer: Can you elaborate?', 'You: Sure, I built the API.', 'Interviewer: Can you elaborate?',
  ]), ['Can you elaborate?', 'Can you elaborate?']);
  // OCR noise in the candidate caption is not a new reply.
  assert.deepEqual(await scanCaptionFrames([
    'Interviewer: How did you scale it?\nYou: We sharded the database',
    'Interviewer: How did you scale it?\nYou: We sharded the databasc',
    'Interviewer: How did you scale it? And why?\nYou: We sharded the database',
  ]), ['How did you scale it? And why?']);
});

test('screen captions use the candidate display name and start a new caption after the statement', async () => {
  // Microsoft Teams labels the candidate with their display name instead of You.
  assert.deepEqual(await scanCaptionFrames([
    'Jane Smith\nTell me about yourself.',
    'Jane Smith\nTell me about yourself.\nAlex Chen\nI am a backend engineer',
    'Alex Chen\nI am a backend engineer with six years',
    'Alex Chen\nI am a backend engineer with six years\nJane Smith\nWhat stack do you use?',
  ], 'Alex Chen'), ['Tell me about yourself.', 'What stack do you use?']);
  assert.deepEqual(await scanCaptionFrames([
    'Jane Smith (Guest): Why this company?',
    'Jane Smith (Guest): Why this company?\nalex chen: I like the product.',
    'Jane Smith (Guest): Why this company?',
  ], 'Alex Chen'), ['Why this company?', 'Why this company?']);
  // Interviewer text after the statement is a new caption, even when it continues a sentence.
  assert.deepEqual(await scanCaptionFrames([
    'Interviewer: Tell me about the outage and',
    'Interviewer: Tell me about the outage and\nYou: Sure.',
    'You: Sure.\nInterviewer: what you changed afterwards',
  ]), ['Tell me about the outage and', 'what you changed afterwards']);
  // Several candidate blocks in view are not new statements on every scan.
  const history = 'Interviewer\nWhat did you build?\nYou\nA billing service.\nInterviewer\nHow big was the team?\nYou\nFive people.';
  assert.deepEqual(await scanCaptionFrames([history, history, history]),
    ['What did you build?', 'How big was the team?']);
});

test('a slow live correction updates the current screen caption', async () => {
  assert.deepEqual(await scanCaptionFrames([
    'Can you walk me through the deployment pipe',
    ['Can you walk me through the deployment pipeline you built', 6],
  ]), ['Can you walk me through the deployment pipeline you built']);
});

test('Ask AI and the shortcut answer the newest caption when the box holds an earlier one', async () => {
  const r = renderer();
  await r.elements.apply.onclick();
  vm.runInContext("recordScreenCaption('Tell me about yourself.', 1000)", r.context);
  await r.captions[0].onclick();
  assert.equal(r.elements.question.value, 'Tell me about yourself.');
  vm.runInContext("recordScreenCaption('Why do you want this role?', 30000)", r.context);
  await r.elements.answer.onclick();
  assert.equal(r.answers.at(-1).question, 'Why do you want this role?');
  assert.equal(r.elements.question.value, 'Why do you want this role?');
  // A question the user edited is answered as written.
  r.elements.question.value = 'Why do you want this role? Mention the team.';
  vm.runInContext("recordScreenCaption('What is your notice period?', 60000)", r.context);
  await r.elements.answer.onclick();
  assert.equal(r.answers.at(-1).question, 'Why do you want this role? Mention the team.');
  assert.equal(r.elements.question.value, 'Why do you want this role? Mention the team.');
});

test('asking without an API key still ends the interviewer turn', async () => {
  const r = renderer({ configure: async () => ({ localTranscription: true, answersAvailable: false }) });
  await r.elements.apply.onclick();
  vm.runInContext("recordScreenCaption('Tell me about your last project', 1000)", r.context);
  await r.captions[0].onclick();
  assert.equal(r.answers.length, 0);
  vm.runInContext("recordScreenCaption('Tell me about your last project and the team', 2000)", r.context);
  assert.deepEqual(r.captions.map(caption => caption.textContent), ['Tell me about your last project', 'and the team']);
});

test('a Realtime reconnect drops unfinished text and keeps listening', async () => {
  const r = renderer({ configure: async () => ({ realtimeTranscription: true, answersAvailable: true }) });
  await r.elements.apply.onclick();
  await r.elements.listen.onclick();
  const [{ id }] = r.realtimeStarts;
  r.realtimeEvent({ source: 'interviewer', id, type: 'delta', itemId: 'lost', text: 'What is' });
  assert.equal(r.elements.latestText.textContent, 'What is');
  r.realtimeEvent({ source: 'interviewer', id, type: 'reconnecting' });
  assert.equal(r.elements.latestText.textContent, '');
  assert.equal(r.elements.status.textContent, 'Transcription connection dropped. Reconnecting…');
  r.realtimeEvent({ source: 'interviewer', id, type: 'reconnected' });
  assert.equal(r.elements.status.textContent, 'Listening · transcription reconnected.');
  assert.equal(r.elements.stop.disabled, false);
  await r.elements.stop.onclick();
});

test('Answer length starts at Standard and is sent when settings are applied', async () => {
  let settings;
  const { elements } = renderer({ configure: async input => {
    settings = input;
    return { answersAvailable: true };
  } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements.answerLength.value, 'standard');
  elements.answerLength.value = 'long';
  await elements.apply.onclick();
  assert.equal(settings.answerLength, 'long');
});
