const defaultTranscriptionModel = 'gpt-live-transcribe';
const transcriptionURL = 'wss://api.openai.com/v1/realtime?intent=transcription';
const sourceError = 'OpenAI Realtime transcription failed. Check your connection, API key and model access, then restart listening.';
const stalledError = 'OpenAI Realtime transcription fell behind. Check your connection and restart listening.';
const transcriptionEvent = 'conversation.item.input_audio_transcription.';

function openTranscription({ apiKey, model, onEvent }) {
  const WebSocket = require('ws');
  const socket = new WebSocket(transcriptionURL, {
    headers: { Authorization: 'Bearer ' + apiKey },
    handshakeTimeout: 10000,
    maxPayload: 1024 * 1024,
    followRedirects: false,
  });
  const pending = [];
  const completed = new Map();
  let closed = false;
  let configured = false;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const connectionTimeout = setTimeout(() => close(sourceError), 10000);

  function close(message) {
    if (closed) return;
    closed = true;
    clearTimeout(connectionTimeout);
    for (const turn of pending) clearTimeout(turn.timeout);
    pending.length = 0;
    completed.clear();
    socket.terminate();
    if (!configured) rejectReady(new Error(message || 'Transcription cancelled.'));
    else if (message) onEvent({ type: 'error', message });
  }

  function send(event) {
    if (closed) return;
    if (socket.bufferedAmount > 256 * 1024) return close(stalledError);
    socket.send(JSON.stringify(event), error => { if (error) close(sourceError); });
  }

  function drain() {
    // Commits are acknowledged in send order; recognition can finish in any order.
    while (pending[0]?.done) {
      const { itemId, sequence, final, text, timeout } = pending.shift();
      clearTimeout(timeout);
      onEvent({ type: 'transcript', itemId, sequence, final, text });
    }
  }

  socket.on('open', () => {
    const transcription = { model };
    if (model === defaultTranscriptionModel) {
      transcription.languages = ['en'];
      transcription.delay = 'minimal';
    } else if (model !== 'gpt-realtime-whisper') transcription.language = 'en';
    send({ type: 'session.update', session: { type: 'transcription', audio: { input: {
      format: { type: 'audio/pcm', rate: 24000 }, transcription, turn_detection: null,
    } } } });
  });
  socket.on('error', () => close(sourceError));
  socket.on('close', () => close(sourceError));
  socket.on('message', data => {
    if (closed) return;
    let event;
    try { event = JSON.parse(data.toString()); }
    catch { return close(sourceError); }
    switch (event?.type) {
      case 'session.updated':
      case 'transcription_session.updated':
        if (configured) return;
        configured = true;
        clearTimeout(connectionTimeout);
        resolveReady();
        break;
      case 'input_audio_buffer.committed': {
        const turn = pending.find(entry => !entry.done && !entry.itemId);
        if (!turn || typeof event.item_id !== 'string') return close(sourceError);
        turn.itemId = event.item_id;
        if (completed.has(turn.itemId)) {
          turn.text = completed.get(turn.itemId);
          turn.done = true;
          completed.delete(turn.itemId);
          drain();
        }
        break;
      }
      case transcriptionEvent + 'delta':
        if (typeof event.item_id === 'string' && typeof event.delta === 'string') {
          onEvent({ type: 'delta', itemId: event.item_id, text: event.delta });
        }
        break;
      case transcriptionEvent + 'completed': {
        if (typeof event.item_id !== 'string' || typeof event.transcript !== 'string') return close(sourceError);
        const text = event.transcript.trim();
        const turn = pending.find(entry => entry.itemId === event.item_id);
        if (turn) {
          turn.text = text;
          turn.done = true;
          drain();
        } else {
          if (completed.size >= 8) return close(stalledError);
          completed.set(event.item_id, text);
        }
        break;
      }
      case 'error':
      case transcriptionEvent + 'failed':
        close(sourceError);
        break;
    }
  });

  return {
    ready,
    append(pcm) {
      send({ type: 'input_audio_buffer.append', audio: pcm.toString('base64') });
    },
    commit(sequence, final, boundary) {
      if (closed) return;
      if (pending.length >= 8) return close(stalledError);
      const timeout = setTimeout(() => close(stalledError), 20000);
      pending.push({ sequence, final, timeout, done: boundary, text: '' });
      if (boundary) drain();
      else send({ type: 'input_audio_buffer.commit' });
    },
    close,
  };
}

module.exports = { defaultTranscriptionModel, openTranscription };
