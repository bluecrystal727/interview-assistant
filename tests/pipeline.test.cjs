const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { consumeAnswerStream } = require('../answer-stream.cjs');

async function* events(parts) { yield* parts; }
test('streams text and requires a completed response', async () => {
  let text = '';
  const result = await consumeAnswerStream(events([
    { type: 'response.output_text.delta', delta: 'Hello' },
    { type: 'response.completed' },
  ]), new AbortController().signal, delta => { text += delta; });
  assert.equal(text, 'Hello');
  assert.equal(result.cancelled, false);
});
test('incomplete, failed, empty and disconnected streams cannot report success', async () => {
  for (const ending of ['response.incomplete', 'response.failed', 'error', null]) {
    const parts = [{ type: 'response.output_text.delta', delta: 'Partial' }];
    if (ending) parts.push({ type: ending, message: 'secret should not propagate' });
    await assert.rejects(consumeAnswerStream(events(parts), new AbortController().signal, () => {}),
      error => !error.message.includes('secret'));
  }
  await assert.rejects(consumeAnswerStream(events([{ type: 'response.completed' }]),
    new AbortController().signal, () => {}));
});
test('cancelled streams stop emitting text', async () => {
  const controller = new AbortController();
  controller.abort();
  const result = await consumeAnswerStream(events([{ type: 'response.output_text.delta', delta: 'stale' }]),
    controller.signal, () => assert.fail('stale delta'));
  assert.equal(result.cancelled, true);
});

function recorder(options, rate = 16000) {
  let Processor;
  const messages = [];
  const context = {
    currentFrame: 0,
    AudioWorkletProcessor: class { constructor() { this.port = { postMessage: value => messages.push(value) }; } },
    sampleRate: rate,
    registerProcessor: (_, value) => { Processor = value; },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../audio-worklet.js'), 'utf8'), context);
  const processor = new Processor(options);
  return { messages, feed(value, seconds) {
    for (let i = 0; i < Math.ceil(seconds * rate / 128); i++) {
      processor.process([[new Float32Array(128).fill(value)]]);
      context.currentFrame += 128;
    }
  } };
}
test('silence does not transcribe; speech has preroll and ends after a 1.2 s pause', () => {
  const r = recorder();
  r.feed(0, 2);
  assert.equal(r.messages.filter(x => x.samples).length, 0);
  r.feed(0.1, 1);
  r.feed(0, 1.19);
  assert.equal(r.messages.filter(x => x.samples).length, 0);
  r.feed(0, 0.02);
  const segments = r.messages.filter(x => x.samples);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].final, true);
  assert.ok(segments[0].samples.length > 16000);
  assert.equal(segments[0].start, 32000);
  assert.equal(segments[0].end, 48000);
  assert.ok(r.messages.some(x => x.type === 'level' && x.rms > 0.008));
});
test('speech ending at the 20-second split emits a final boundary without transcribing silence', () => {
  const r = recorder();
  r.feed(0.1, 20);
  r.feed(0, 1.4);
  const segments = r.messages.filter(x => x.samples);
  assert.equal(segments.length, 1);
  assert.equal(segments[0].final, false);
  assert.ok(r.messages.some(x => x.type === 'boundary' && x.final));
});

test('audio diagnostic emits meter readings without uploading audio segments', () => {
  const r = recorder({ processorOptions: { monitorOnly: true } });
  r.feed(0.1, 22);
  r.feed(0, 2);
  assert.ok(r.messages.some(x => x.type === 'level' && x.rms > 0));
  assert.equal(r.messages.filter(x => x.type !== 'level').length, 0);
});

test('Realtime capture streams PCM before 400 ms of silence and then commits the turn', () => {
  const r = recorder({ processorOptions: { streaming: true } }, 24000);
  r.feed(0, 1);
  assert.equal(r.messages.some(event => event.type === 'audio'), false);
  r.feed(0.1, 0.75);
  const firstAudio = r.messages.find(event => event.type === 'audio');
  assert.ok(firstAudio.pcm.byteLength > 0);
  assert.equal(r.messages.some(event => event.type === 'commit'), false);
  r.feed(0, 0.39);
  assert.equal(r.messages.some(event => event.type === 'commit'), false);
  r.feed(0, 0.02);
  assert.deepEqual(r.messages.filter(event => event.type === 'commit').map(event => event.final), [true]);
  assert.equal(r.messages.some(event => event.samples), false);
});

test('Realtime sends audio before commit and emits final transcripts in capture order', async () => {
  const { EventEmitter } = require('node:events');
  let socket;
  class FakeWebSocket extends EventEmitter {
    constructor(url, options) {
      super();
      this.url = url;
      this.options = options;
      this.sent = [];
      socket = this;
    }
    send(payload, callback) { this.sent.push(JSON.parse(payload)); callback(); }
    terminate() { this.terminated = true; this.emit('close'); }
    receive(event) { this.emit('message', JSON.stringify(event)); }
  }
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(require.resolve('../realtime-transcription.cjs'), 'utf8'), {
    module, require: () => FakeWebSocket, setTimeout, clearTimeout,
  });
  const received = [];
  const connection = module.exports.openTranscription({
    apiKey: 'fixture', model: module.exports.defaultTranscriptionModel, onEvent: event => received.push(event),
  });
  try {
    socket.emit('open');
    assert.match(socket.url, /realtime\?intent=transcription$/);
    assert.equal(socket.options.headers.Authorization, 'Bearer fixture');
    const input = socket.sent[0].session.audio.input;
    assert.deepEqual(input.format, { type: 'audio/pcm', rate: 24000 });
    assert.equal(input.turn_detection, null);
    assert.equal(input.transcription.model, 'gpt-live-transcribe');
    socket.receive({ type: 'session.updated' });
    await connection.ready;
    connection.append(Buffer.from([1, 2, 3, 4]));
    const eventPrefix = 'conversation.item.input_audio_transcription.';
    socket.receive({ type: eventPrefix + 'delta', item_id: 'one', delta: 'How' });
    assert.equal(received[0].text, 'How');
    connection.commit(5, false, false);
    socket.receive({ type: 'input_audio_buffer.committed', item_id: 'one' });
    connection.append(Buffer.from([5, 6]));
    connection.commit(7, true, false);
    socket.receive({ type: eventPrefix + 'completed', item_id: 'two', transcript: 'are you?' });
    socket.receive({ type: 'input_audio_buffer.committed', item_id: 'two' });
    connection.commit(8, true, true);
    assert.equal(received.length, 1);
    socket.receive({ type: eventPrefix + 'completed', item_id: 'one', transcript: 'How' });
    assert.deepEqual(received.slice(1).map(event => [event.sequence, event.text, event.final]),
      [[5, 'How', false], [7, 'are you?', true], [8, '', true]]);
    assert.deepEqual(socket.sent.slice(1).map(event => event.type), [
      'input_audio_buffer.append', 'input_audio_buffer.commit', 'input_audio_buffer.append', 'input_audio_buffer.commit',
    ]);
  } finally {
    connection.close();
    assert.equal(socket.terminated, true);
  }
});
