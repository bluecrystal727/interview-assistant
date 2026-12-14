const ui = Object.fromEntries(
  [...document.querySelectorAll('[id]')].map(element => [element.id, element])
);
const answerCommands = ['short', 'explain', 'negotiate', 'askThem', 'strategy', 'summarize'];
const answerKeyInputs = { openai: ui.key, claude: ui.claudeKey, gemini: ui.geminiKey };
const answerModelDrafts = new Map();
let answerModels = {};
const sessionLog = [];
const microphoneTranscript = [];
let conversationSequence = 0;
let microphone;
let microphoneSource;
let microphoneRecorder;
let microphoneQueue = Promise.resolve();
let microphonePending = 0;
let resettingInterview = false;
let prepPairs = [];
let selectedPrep = -1;
let configured = false;
let audioAvailable = true;
let audioActive = false;
let audioOpening = false;
let screenActive = false;
let selectingScreen = false;
let answersAvailable = false;
let localTranscription = false;
let transparentMode = false;
let realtimeTranscription = false;
let capture;
let audioContext;
let recorder;
let source;
let silentGain;
let epoch = 0;
let answerId = 0;
let history = [];
let interviewerSegments = [];
let audioParagraphs = [];
let captionStartSequence = 0;
let newInterviewerText = false;
const audioCommitTiming = new Map();
let latestQuestion = '';
let latestInterviewerCommit = 0;
let clearedThrough = 0;
const transcriptDeltas = new Map();
let screenEpoch = 0;
let screenTimer;
let lastScreenKey = '';
let lastScreenCaption;
let screenSpeaker;
// When the candidate's latest statement was seen; undefined until the next interviewer caption.
let screenTurnEndedAt;
let screenCandidateBlocks = [];
let queue = Promise.resolve();
let queued = 0;
let speaking = false;
let stopping;
let autoTimer;
// A turn can pause mid-question. Wait briefly after a final segment and cancel if speech resumes.
const autoAnswerDelayMs = 800;
const screenParagraphGapMs = 8000;
const screenCaptionVisibleMs = 15000;
const screenCaptionMaxLength = 2000;
let lastScreenEntry;

function status(message) { ui.status.textContent = message; }
function report(error) {
  const message = error.message || String(error);
  status(message.replace(/^Error invoking remote method '[^']+': Error: /, ''));
}

function updateCaptureControls() {
  const audioBusy = audioActive || audioOpening;
  ui.listen.disabled = !configured || !audioAvailable || audioBusy || screenActive;
  ui.testAudio.disabled = audioBusy || screenActive;
  ui.microphoneTranscription.disabled = audioBusy;
  ui.selectScreen.disabled = audioBusy || selectingScreen;
}

function showLatestQuestion() {
  ui.latestText.textContent = captionText([...transcriptDeltas.values()].join(' '));
  ui.useLatest.disabled = !latestQuestion;
  ui.copyCaptions.disabled = ui.clearCaptions.disabled = !history.length;
}

const nonSpeechCue = /^(?:blank[ _-]+(?:caption|audio)|silence|inaudible|unintelligible|(?:[a-z-]+ ){0,4}music(?: (?:plays?|playing|starts?|stops?|fades?(?: in| out)?))?|(?:[a-z-]+ ){0,3}(?:applause|clapping|laughter|laughs?|cheering|sighs?|coughs?|breathing|typing|clicking|footsteps|beeping|noise|sound effects?)|crosstalk|overlapping speech)$/i;

function captionText(text) {
  return text.replace(/[♪♫♬♩]+[^♪♫♬♩\r\n]*[♪♫♬♩]+/gu, ' ')
    .replace(/\[([^\[\]\r\n]+)\]|\(([^()\r\n]+)\)/g, (cue, bracketed, parenthetical) =>
      nonSpeechCue.test((bracketed ?? parenthetical).trim()) ? ' ' : cue)
    .replace(/\s+/g, ' ').trim();
}

function addCaption(text) {
  const caption = document.createElement('button');
  const entry = { text, caption };
  history.push(entry);
  caption.type = 'button';
  caption.className = 'caption';
  caption.title = 'Get a short answer';
  caption.textContent = text;
  caption.onclick = () => {
    ui.question.value = entry.text;
    return answer('short', entry.text);
  };
  ui.transcript.append(caption);
  if (history.length > 60) {
    history.shift();
    ui.transcript.firstElementChild.remove();
  }
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
  return entry;
}

function updateCaption(entry, text) {
  if (entry.text === text) return;
  entry.text = text;
  entry.caption.textContent = text;
}

function displayLatestCaption() {
  latestQuestion = history.at(-1)?.text || '';
  ui.transcript.scrollTop = ui.transcript.scrollHeight;
  showLatestQuestion();
}

function markScreenSeen(entry, at) {
  entry.screenSeenAt = at;
  lastScreenEntry = entry;
}

// afterReply: the text appeared after the candidate's statement, so it starts a new caption,
// even when it repeats an earlier question.
function recordScreenCaption(text, at = Date.now(), afterReply = false) {
  const key = captionKey(text);
  if (!key) return;
  const repeat = key === lastScreenKey;
  lastScreenKey = key;
  if (afterReply) return startScreenCaption(text, at);
  // Repeated OCR readings only match captions that are still on screen, so a question
  // asked again later is recorded again. A caption that was not visible during the candidate's
  // reply has been replaced, as in apps that show one speaker at a time.
  const onScreen = entry => entry.screenKey && at - entry.screenSeenAt < screenCaptionVisibleMs &&
    !(entry.screenSeenAt < screenTurnEndedAt);
  if (repeat && lastScreenEntry && onScreen(lastScreenEntry)) return markScreenSeen(lastScreenEntry, at);
  const turnEnded = screenTurnEndedAt !== undefined;
  const last = lastScreenCaption && onScreen(lastScreenCaption) ? lastScreenCaption : undefined;
  const lastMerge = last ? mergeScreenCaption(last.text, text) : null;
  // Live captions revise their newest words, even after a delay. After the candidate's
  // statement, the interviewer's earlier caption is finished.
  const merged = lastMerge?.revised && turnEnded ? null : lastMerge;
  if (merged && merged.text === last.text) return markScreenSeen(last, at);
  if (!merged) {
    const repeated = history.find(entry => onScreen(entry) &&
      captionShows(entry.text, entry.screenKey, text, key, entry === last ? lastMerge : undefined));
    if (repeated) return markScreenSeen(repeated, at);
  }
  // Without speaker labels, start a new paragraph after a pause in new text or at a size limit.
  const paused = last && !merged && at - last.screenUpdatedAt >= screenParagraphGapMs;
  const updated = last && (merged ? merged.text : last.text + ' ' + text);
  if (!last || (turnEnded && !merged) || paused || updated.length > screenCaptionMaxLength) {
    return startScreenCaption(text, at);
  }
  showScreenCaption(last, updated, at);
}

function startScreenCaption(text, at) {
  lastScreenCaption = addCaption(text);
  screenTurnEndedAt = undefined;
  showScreenCaption(lastScreenCaption, text, at);
}

function showScreenCaption(entry, text, at) {
  entry.screenKey = captionKey(text);
  entry.screenUpdatedAt = at;
  markScreenSeen(entry, at);
  updateCaption(entry, text);
  displayLatestCaption();
}

function resetScreenCaptions() {
  lastScreenKey = '';
  lastScreenCaption = lastScreenEntry = screenTurnEndedAt = undefined;
  screenCandidateBlocks = [];
}

// Returns true when the candidate's caption shows words not seen before. Several of the
// candidate's caption blocks can be on screen at once, as in Google Meet's caption history.
function recordCandidateCaption(text, key) {
  if (screenCandidateBlocks.some(block => containsWords(block.key, key))) return false;
  let extended;
  for (const block of screenCandidateBlocks) {
    const merged = mergeScreenCaption(block.text, text);
    if (merged?.added === 0) return false;
    if (merged && !extended) extended = { block, text: merged.text };
  }
  if (extended) {
    extended.block.text = extended.text.slice(-2000);
    extended.block.key = captionKey(extended.block.text);
  } else {
    screenCandidateBlocks.push({ text, key });
    if (screenCandidateBlocks.length > 8) screenCandidateBlocks.shift();
  }
  return true;
}

async function scanScreen(generation) {
  const startedAt = Date.now();
  try {
    const result = await window.assistant.readScreenRegion();
    if (generation !== screenEpoch) return;
    const frame = result?.text?.trim();
    if (frame) screenSpeaker = filterInterviewerCaption(frame, screenSpeaker, ui.captionName.value);
    const groups = (frame ? screenSpeaker.groups : []).map(group => {
      const text = captionText(group.text);
      return { self: group.self, text, key: captionKey(text) };
    }).filter(group => group.key);
    const lastReply = groups.findLastIndex(group => group.self);
    let foundInterviewer = false;
    const at = Number.isFinite(result?.capturedAt) ? result.capturedAt : Date.now();
    groups.forEach((group, index) => {
      if (group.self) {
        // Only new words mean the candidate spoke. OCR noise or scrolling does not end the turn.
        if (recordCandidateCaption(group.text, group.key)) screenTurnEndedAt = at;
        return;
      }
      foundInterviewer = true;
      // Interviewer text above a candidate caption was said before it.
      recordScreenCaption(group.text, at, screenTurnEndedAt !== undefined && index > lastReply);
    });
    if (result?.cursorNear) screenStatus('Move the pointer away from the scan area to resume.');
    else if (result?.resized) screenStatus('The selected window changed size. Select the region again.');
    else if (result?.unavailable) screenStatus('Selected window unavailable. Restore it or select again.');
    else if (result) screenStatus(foundInterviewer ? 'Screen text detected' : 'Waiting for interviewer text.');
    screenTimer = setTimeout(() => scanScreen(generation), Math.max(0, 1000 - (Date.now() - startedAt)));
  } catch (error) {
    if (generation !== screenEpoch) return;
    stopScreen().catch(() => {});
    screenStatus(error.message || String(error));
  }
}

function screenStatus(message) {
  if (ui.screenState.textContent !== message) ui.screenState.textContent = message;
}

async function stopScreen() {
  screenEpoch++;
  clearTimeout(screenTimer);
  ui.stopScreen.disabled = true;
  selectingScreen = true;
  updateCaptureControls();
  screenStatus('Screen text off');
  try { await window.assistant.stopScreenRegion(); }
  finally {
    screenActive = selectingScreen = false;
    updateCaptureControls();
  }
}

async function copyText(text, message) {
  try {
    await window.assistant.copyText(text);
    status(message);
  } catch {
    status('Could not copy to the clipboard.');
  }
}

function encodeWav(samples, sampleRate) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset, value) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, buffer.byteLength - 8, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  return buffer;
}

async function answer(command = 'short', question = ui.question.value.trim() || latestQuestion, auto = false) {
  clearTimeout(autoTimer);
  if (resettingInterview) return;
  if (!question) return status('Enter or capture a question first.');
  newInterviewerText = false;
  if (!auto && !ui.question.value.trim()) ui.question.value = question;
  // Leave the prep pane alone during auto-answers and while the user is working in it.
  const editingPrep = [ui.prepSearch, ui.prepQuestion, ui.prepAnswer].includes(document.activeElement);
  if (prepPairs.length && !auto && !editingPrep) matchPrep(question);
  if (!answersAvailable) return status('Add an API key in Session setup to generate a live answer.');
  const id = ++answerId;
  const turnStart = ++conversationSequence;
  const previousTurn = sessionLog.at(-1);
  if (previousTurn && previousTurn.end === undefined) previousTurn.end = turnStart;
  ui.output.textContent = '';
  ui.output.scrollTop = 0;
  ui.copyAnswer.disabled = true;
  ui.cancel.disabled = false;
  status('Generating answer…');
  try {
    const recentTurns = sessionLog.slice(-3);
    const previousTurns = recentTurns.map(({ question, response, start, end }) => {
      const spoken = microphoneTranscript.filter(segment => !segment.echo && segment.sequence > start && segment.sequence < end)
        .map(segment => segment.text).join('\n').slice(0, 750);
      return { question: question.slice(0, 500), response: response.slice(0, 1500), spoken };
    });
    const candidateTranscript = microphoneTranscript.filter(({ sequence, echo }) =>
      !echo && !recentTurns.some(({ start, end }) => sequence > start && sequence < end))
      .slice(-2).map(({ text }) => text.slice(0, 400)).join('\n');
    const result = await window.assistant.answer({
      id, question, command, history: history.slice(-3).map(entry => entry.text).join('\n'), previousTurns,
      candidateTranscript,
    });
    if (id === answerId) {
      const response = ui.output.textContent.trim();
      if (!result.cancelled && response) {
        sessionLog.push({ question, response, start: turnStart });
        if (ui.sessionLog.open) refreshLog();
      }
      status(result.cancelled ? 'Answer cancelled.' : 'Answer ready.');
    }
  } catch (error) {
    if (id === answerId) report(error);
  } finally {
    if (id === answerId) ui.cancel.disabled = true;
  }
}

function enqueue(segment, sessionEpoch) {
  if (sessionEpoch !== epoch) return;
  if (queued >= 4) {
    stopListening().catch(report);
    status(localTranscription
      ? 'Local transcription cannot keep up. Try a smaller Whisper model and restart.'
      : 'Transcription cannot keep up. Check your connection and restart.');
    return;
  }
  queued++;
  const sequence = latestInterviewerCommit = ++conversationSequence;
  const timing = segmentTiming(segment, sequence);
  queue = queue.then(async () => {
    if (sessionEpoch !== epoch) return;
    status('Transcribing interviewer audio…');
    try {
      const text = segment.type === 'boundary' ? '' :
        (await window.assistant.transcribe(encodeWav(segment.samples, segment.sampleRate))).trim();
      if (sessionEpoch !== epoch) return;
      recordInterviewerSegment(text, segment.final, sequence, timing, queued === 1);
    } catch (error) {
      if (sessionEpoch === epoch) {
        stopListening().catch(report);
        report(error);
      }
    } finally {
      if (sessionEpoch === epoch) queued--;
    }
  });
}

function segmentTiming({ start, end }, sequence) {
  return { start: start ?? sequence, end: end ?? sequence };
}

function resetAudioParagraphs() {
  interviewerSegments = [];
  audioParagraphs = [];
  captionStartSequence = conversationSequence;
  newInterviewerText = false;
}

function refreshAudioParagraphs() {
  const candidates = microphoneTranscript.filter(segment => segment.sequence > captionStartSequence);
  for (const candidate of candidates) {
    // Playback can bleed into the microphone. Recheck when either track finishes transcribing.
    if (candidate.key.split(' ').length < 3) continue;
    const overlapping = interviewerSegments.filter(segment => segment.start < candidate.end && candidate.start < segment.end);
    const playback = overlapping.map(segment => segment.key).join(' ');
    candidate.echo = containsWords(playback, candidate.key) ||
      overlapping.some(segment => sameScreenText(segment.key, candidate.key));
  }
  const spoken = candidates.filter(segment => !segment.echo).sort((first, second) => first.end - second.end);
  const groups = [];
  let nextCandidate = 0;
  let paragraph;
  for (const segment of interviewerSegments) {
    const afterReply = spoken[nextCandidate]?.end <= segment.start;
    while (spoken[nextCandidate]?.end <= segment.start) nextCandidate++;
    if (!paragraph || afterReply) {
      paragraph = { sequence: segment.sequence, text: segment.text };
      groups.push(paragraph);
    } else paragraph.text += ' ' + segment.text;
  }

  let common = 0;
  while (common < groups.length && audioParagraphs[common]?.sequence === groups[common].sequence) {
    updateCaption(audioParagraphs[common].entry, groups[common].text);
    common++;
  }
  for (const { entry } of audioParagraphs.splice(common)) {
    const index = history.indexOf(entry);
    if (index === -1) continue;
    history.splice(index, 1);
    entry.caption.remove();
  }
  for (const group of groups.slice(common)) {
    audioParagraphs.push({ sequence: group.sequence, entry: addCaption(group.text) });
  }
  displayLatestCaption();
  if (ui.sessionLog.open) refreshLog();
}

function recordInterviewerSegment(text, final, sequence, timing, canAutoAnswer = true) {
  if (!timing || sequence <= clearedThrough) return;
  const caption = captionText(text);
  const key = captionKey(caption);
  if (key) {
    interviewerSegments.push({ ...timing, sequence, text: caption, key });
    refreshAudioParagraphs();
    newInterviewerText = true;
  }
  status(key ? 'Listening · transcript updated.' : 'Listening to system audio · waiting for speech.');
  if (!final || !newInterviewerText) return;
  if (!answersAvailable || !ui.auto.checked) {
    newInterviewerText = false;
    return;
  }
  // Keep the text pending when the turn continues, so the next final segment can answer it.
  if (canAutoAnswer && sequence === latestInterviewerCommit && !speaking) scheduleAutoAnswer(sequence);
}

function scheduleAutoAnswer(sequence) {
  clearTimeout(autoTimer);
  const sessionEpoch = epoch;
  autoTimer = setTimeout(() => {
    if (sessionEpoch === epoch && sequence === latestInterviewerCommit && queued === 0 && !speaking &&
        newInterviewerText && answersAvailable && ui.auto.checked) {
      void answer('short', latestQuestion, true);
    }
  }, autoAnswerDelayMs);
}

function failRealtime(source, sessionEpoch, error) {
  if (sessionEpoch !== epoch) return;
  if (source === 'microphone') {
    if (microphone) closeMicrophone(sessionEpoch, 'Mic transcription failed');
  } else {
    stopListening().catch(report);
    report(error);
  }
}

function sendRealtimeAudio(source, sessionEpoch, data) {
  const input = { source, id: sessionEpoch };
  if (data.type === 'audio') input.pcm = data.pcm;
  else if (data.type === 'commit' || data.type === 'boundary') {
    input.sequence = ++conversationSequence;
    input.final = data.final;
    input.boundary = data.type === 'boundary';
    audioCommitTiming.set(input.sequence, segmentTiming(data, input.sequence));
    if (source === 'interviewer') latestInterviewerCommit = input.sequence;
  } else return;
  void window.assistant.realtimeAudio(input).catch(error => failRealtime(source, sessionEpoch, error));
}

window.assistant.onRealtimeTranscription(({ source, id, type, itemId, text, final, sequence, message }) => {
  if (epoch !== id) return;
  if (type === 'error') return failRealtime(source, id, new Error(message));
  if (type === 'delta' && source === 'interviewer') {
    transcriptDeltas.set(itemId, ((transcriptDeltas.get(itemId) || '') + text).slice(-16000));
    showLatestQuestion();
  } else if (type === 'transcript') {
    const timing = audioCommitTiming.get(sequence);
    audioCommitTiming.delete(sequence);
    if (source === 'microphone') {
      if (microphoneRecorder && timing) recordMicrophoneSegment(text, sequence, timing);
    } else {
      transcriptDeltas.delete(itemId);
      recordInterviewerSegment(text, final, sequence, timing);
      showLatestQuestion();
    }
  }
});

function stopListening() {
  if (stopping) return stopping;
  stopping = releaseAudio().finally(() => {
    stopping = undefined;
    audioActive = false;
    updateCaptureControls();
    ui.apply.disabled = false;
  });
  return stopping;
}

async function releaseAudio() {
  epoch++;
  clearTimeout(autoTimer);
  stopMicrophone();
  microphoneQueue = Promise.resolve();
  microphonePending = 0;
  ui.microphoneState.textContent = 'Mic off';
  queued = 0;
  speaking = false;
  audioCommitTiming.clear();
  resetAudioParagraphs();
  transcriptDeltas.clear();
  showLatestQuestion();
  ui.level.value = 0;
  ui.audioState.textContent = 'Audio stopped';
  queue = Promise.resolve();
  recorder?.disconnect();
  source?.disconnect();
  silentGain?.disconnect();
  capture?.getTracks().forEach(track => track.stop());
  capture = undefined;
  recorder = undefined;
  source = undefined;
  silentGain = undefined;
  const previousContext = audioContext;
  audioContext = undefined;
  ui.listen.disabled = true;
  ui.testAudio.disabled = true;
  ui.stop.disabled = true;
  ui.apply.disabled = true;
  ++answerId;
  ui.cancel.disabled = true;
  try { await window.assistant.cancel(); }
  finally { await previousContext?.close(); }
}

function updateProviderFields() {
  const provider = ui.answerProvider.value;
  const cloud = ui.transcriptionProvider.value === 'cloud';
  ui.whisperFields.hidden = ui.transcriptionProvider.value !== 'local';
  ui.cloudModel.hidden = !cloud;
  ui.openaiKeyField.hidden = provider !== 'openai' && !cloud;
  ui.claudeKeyField.hidden = provider !== 'claude';
  ui.geminiKeyField.hidden = provider !== 'gemini';
  ui.answerModel.placeholder = answerModels[provider] || '';
}

ui.transcriptionProvider.onchange = updateProviderFields;
ui.answerModel.oninput = () => answerModelDrafts.set(ui.answerProvider.value, ui.answerModel.value);
ui.answerProvider.onchange = () => {
  ui.answerModel.value = answerModelDrafts.get(ui.answerProvider.value) || '';
  updateProviderFields();
};

function activateSession(result, submittedKeys = {}) {
  configured = true;
  audioAvailable = result.audioAvailable !== false;
  answersAvailable = result.answersAvailable;
  localTranscription = result.localTranscription;
  realtimeTranscription = result.realtimeTranscription === true;
  if (result.transcriptionModel) ui.transcriptionModel.value = result.transcriptionModel;
  for (const provider of result.configuredKeys || []) {
    const field = answerKeyInputs[provider];
    if (field.value === submittedKeys[provider]) field.value = '';
    field.placeholder = result.saved === false ? 'Key configured for this session' : 'Saved key configured';
  }
  ++answerId;
  updateCaptureControls();
  ui.answer.disabled = !answersAvailable && !prepPairs.length;
  ui.cancel.disabled = true;
  for (const command of answerCommands) ui[command].disabled = !answersAvailable;
  ui.auto.disabled = !answersAvailable;
  if (!answersAvailable) ui.auto.checked = false;
  status(answersAvailable ? 'Ready. Capture audio or screen text, or type a question.'
    : 'Captions are ready. Add an API key for your answer provider to enable Ask AI.');
  if (result.saved === false) status('Settings applied for this session. Could not save them for restart.');
}

ui.apply.onclick = async () => {
  ui.apply.disabled = true;
  const prompt = ui.systemPrompt.value;
  const answerProvider = ui.answerProvider.value || 'openai';
  const transcriptionProvider = ui.transcriptionProvider.value;
  const key = answerProvider === 'openai' || transcriptionProvider === 'cloud' ? ui.key.value : '';
  const claudeKey = answerProvider === 'claude' ? ui.claudeKey.value : '';
  const geminiKey = answerProvider === 'gemini' ? ui.geminiKey.value : '';
  try {
    const result = await window.assistant.configure({
      key, claudeKey, geminiKey, answerProvider, answerModel: ui.answerModel.value,
      transcriptionProvider,
      transcriptionModel: ui.transcriptionModel.value,
      resume: ui.resume.value, jobDescription: ui.jobDescription.value, notes: ui.notes.value,
      captionName: ui.captionName.value,
      systemPrompt: prompt,
      prepPrompt: ui.prepPrompt.value,
      whisperExecutable: ui.whisperExecutable.value, whisperModel: ui.whisperModel.value,
    });
    if (ui.systemPrompt.value === prompt && result.systemPrompt !== undefined) {
      ui.systemPrompt.value = result.systemPrompt;
    }
    activateSession(result, { openai: key, claude: claudeKey, gemini: geminiKey });
    ui.settings.open = false;
  } catch (error) { report(error); }
  finally { ui.apply.disabled = audioActive; }
};

// Settings restored from the saved session, and those that settings JSON files also carry.
const sessionFields = ['answerProvider', 'answerModel', 'transcriptionProvider', 'transcriptionModel',
  'whisperExecutable', 'whisperModel', 'resume', 'jobDescription', 'notes', 'captionName'];
const portableFields = [...sessionFields, 'systemPrompt', 'prepPrompt', 'answerShortcut'];

ui.exportSettings.onclick = async () => {
  try {
    const data = Object.fromEntries(portableFields.map(field => [field, ui[field].value]));
    if (await window.assistant.sessionFile({ action: 'export', kind: 'settings', data })) status('Settings JSON saved.');
  } catch (error) { report(error); }
};

ui.importSettings.onclick = async () => {
  try {
    const data = await window.assistant.sessionFile({ action: 'import', kind: 'settings' });
    if (!data) return;
    for (const field of portableFields) {
      if (Object.hasOwn(data, field)) ui[field].value = data[field];
    }
    answerModelDrafts.set(ui.answerProvider.value, ui.answerModel.value);
    updateProviderFields();
    status('Settings loaded. Click Apply settings, and Set shortcut if it changed.');
  } catch (error) { report(error); }
};

const commonWords = new Set('a an and are as at be can could did do does for from how i in is it me of on or tell that the to use was were what when where which who why with would you your'.split(' '));
function prepWords(text) {
  return text.toLowerCase().match(/[\p{L}\p{N}+#]+/gu) || [];
}

function showPrep(index) {
  selectedPrep = index;
  const pair = prepPairs[index];
  ui.prepQuestion.value = pair?.question || '';
  ui.prepAnswer.value = pair?.answer || '';
  ui.prepQuestion.disabled = ui.prepAnswer.disabled = ui.deletePrep.disabled = !pair;
}

function listPrep(indices, selected, message) {
  ui.prepResults.replaceChildren();
  for (const index of indices) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = prepPairs[index].question || 'Untitled question';
    ui.prepResults.append(option);
  }
  ui.prepResults.value = selected < 0 ? '' : String(selected);
  showPrep(selected);
  ui.prepStatus.textContent = message;
}

function filterPrep(preferred = selectedPrep) {
  const words = prepWords(ui.prepSearch.value);
  const indices = prepPairs.map((_, index) => index).filter(index => {
    const pair = prepPairs[index];
    const text = (pair.question + ' ' + pair.answer).toLowerCase();
    return words.every(word => text.includes(word));
  });
  listPrep(indices, indices.includes(preferred) ? preferred : indices[0] ?? -1,
    words.length ? `${indices.length} matching questions` : `${prepPairs.length} prepared questions`);
  ui.answer.disabled = !answersAvailable && !prepPairs.length;
}

function matchPrep(question) {
  const normalized = prepWords(question).join(' ');
  const tokens = text => new Set(prepWords(text).filter(word => !commonWords.has(word)));
  const query = tokens(question);
  const ranked = prepPairs.flatMap((pair, index) => {
    if (!pair.answer.trim()) return [];
    if (prepWords(pair.question).join(' ') === normalized) return [{ index, score: 2 }];
    const candidate = tokens(pair.question);
    const overlap = [...query].filter(word => candidate.has(word)).length;
    const score = 2 * overlap / (query.size + candidate.size);
    return overlap && score >= 0.45 ? [{ index, score }] : [];
  }).sort((a, b) => b.score - a.score);
  ui.prepSearch.value = '';
  if (!ranked.length) {
    listPrep(prepPairs.map((_, index) => index), -1, 'No close prepared match.');
    return;
  }
  listPrep(ranked.map(pair => pair.index), ranked[0].index, 'Closest prepared match');
}

ui.prepSearch.oninput = () => filterPrep();
ui.prepResults.onchange = () => showPrep(ui.prepResults.value === '' ? -1 : Number(ui.prepResults.value));
ui.prepQuestion.oninput = () => {
  if (selectedPrep < 0) return;
  prepPairs[selectedPrep].question = ui.prepQuestion.value;
  const option = ui.prepResults.selectedOptions[0];
  if (option) option.textContent = ui.prepQuestion.value || 'Untitled question';
};
ui.prepAnswer.oninput = () => {
  if (selectedPrep >= 0) prepPairs[selectedPrep].answer = ui.prepAnswer.value;
};
ui.addPrep.onclick = () => {
  if (prepPairs.length >= maxPrepPairs) return status('Interview prep supports up to 100 questions.');
  prepPairs.push({ question: '', answer: '' });
  ui.prepSearch.value = '';
  filterPrep(prepPairs.length - 1);
  ui.prepQuestion.focus();
};
ui.deletePrep.onclick = () => {
  if (selectedPrep < 0) return;
  prepPairs.splice(selectedPrep, 1);
  filterPrep(-1);
};
const maxPrepPairs = 100;
function appendPrep(pairs, overflowMessage) {
  if (prepPairs.length + pairs.length > maxPrepPairs) throw new Error(overflowMessage);
  const firstNew = prepPairs.length;
  prepPairs.push(...pairs);
  ui.prepSearch.value = '';
  filterPrep(firstNew);
}
ui.generatePrep.onclick = async () => {
  ui.generatePrep.disabled = ui.loadPrep.disabled = true;
  ui.prepStatus.textContent = 'Generating interview prep…';
  try {
    const pairs = await window.assistant.generatePrep({
      resume: ui.resume.value, jobDescription: ui.jobDescription.value,
      notes: ui.notes.value, prompt: ui.prepPrompt.value,
    });
    if (pairs) appendPrep(pairs, 'Save your current prep and remove some questions before adding more.');
    else filterPrep();
  } catch (error) { ui.prepStatus.textContent = error.message; }
  finally { ui.generatePrep.disabled = ui.loadPrep.disabled = false; }
};
ui.loadPrep.onclick = async () => {
  try {
    const pairs = await window.assistant.sessionFile({ action: 'import', kind: 'prep' });
    if (pairs) appendPrep(pairs, 'Remove some prepared questions before importing more.');
  } catch (error) { report(error); }
};
ui.savePrep.onclick = async () => {
  try {
    // Drop questions that were added but never filled in, and point to any answer without a question.
    const blank = pair => !pair.question.trim() && !pair.answer.trim();
    if (prepPairs.some(blank)) {
      prepPairs = prepPairs.filter(pair => !blank(pair));
      filterPrep(-1);
    }
    const untitled = prepPairs.findIndex(pair => !pair.question.trim());
    if (untitled !== -1) {
      ui.prepSearch.value = '';
      filterPrep(untitled);
      return status(`Prepared question ${untitled + 1} has an answer but no question. Add a question or delete it.`);
    }
    if (!prepPairs.length) return status('Add or generate a prepared question first.');
    if (await window.assistant.sessionFile({ action: 'export', kind: 'prep', data: prepPairs })) status('Interview prep DOCX saved.');
  } catch (error) { report(error); }
};

function logText() {
  const answers = sessionLog.map(({ question, response }, index) =>
    `${index + 1}. Question\n${question}\n\nAI draft\n${response}`).join('\n\n');
  const spoken = microphoneTranscript.filter(segment => !segment.echo);
  const candidate = spoken.length
    ? 'Candidate microphone transcript\n' + spoken.map(({ text }) => text).join('\n') : '';
  return [answers, candidate].filter(Boolean).join('\n\n');
}
function refreshLog() {
  const text = logText();
  ui.logEntries.textContent = text || 'No completed answers this session.';
  ui.exportLog.disabled = !text;
}
ui.viewLog.onclick = () => { refreshLog(); ui.sessionLog.showModal(); };
ui.closeLog.onclick = () => ui.sessionLog.close();
ui.newInterview.onclick = async () => {
  if (resettingInterview || !window.confirm('Start a new interview? This clears the current captions and session log.')) return;
  resettingInterview = true;
  ++answerId;
  try {
    const results = await Promise.allSettled([
      audioActive || audioOpening ? stopListening() : window.assistant.cancelAnswer(),
      screenActive || selectingScreen ? stopScreen() : Promise.resolve(),
    ]);
    sessionLog.length = 0;
    microphoneTranscript.length = 0;
    ui.clearCaptions.onclick();
    ui.question.value = '';
    ui.output.textContent = '';
    ui.copyAnswer.disabled = ui.cancel.disabled = true;
    refreshLog();
    ui.sessionLog.close();
    const failure = results.find(result => result.status === 'rejected');
    if (failure) report(failure.reason);
    else status('New interview started. Previous interview history cleared.');
  } finally {
    resettingInterview = false;
  }
};
ui.exportLog.onclick = async () => {
  try {
    if (await window.assistant.sessionFile({ action: 'export', kind: 'log', data: logText() })) status('Session log TXT saved.');
  } catch (error) { report(error); }
};
ui.alwaysOnTop.onclick = async () => {
  ui.alwaysOnTop.disabled = true;
  try {
    const enabled = await window.assistant.controlWindow('toggle-always-on-top');
    ui.alwaysOnTop.setAttribute('aria-pressed', String(enabled));
  } catch (error) { report(error); }
  finally { ui.alwaysOnTop.disabled = false; }
};

function stopMicrophone() {
  microphoneSource?.disconnect();
  microphoneRecorder?.disconnect();
  microphone?.getTracks().forEach(track => {
    track.onended = null;
    track.stop();
  });
  microphone = microphoneSource = microphoneRecorder = undefined;
}

// Stops the microphone during listening and shows why.
function closeMicrophone(sessionEpoch, message) {
  stopMicrophone();
  if (realtimeTranscription) {
    void window.assistant.stopRealtimeTranscription({ source: 'microphone', id: sessionEpoch }).catch(() => {});
  }
  ui.microphoneState.textContent = message;
}

function recordMicrophoneSegment(text, sequence, timing) {
  ui.microphoneState.textContent = 'Mic listening';
  const transcript = captionText(text);
  const key = captionKey(transcript);
  if (!key) return;
  microphoneTranscript.push({ ...timing, sequence, text: transcript, key });
  refreshAudioParagraphs();
}

async function startMicrophone(sessionEpoch) {
  ui.microphoneState.textContent = 'Opening mic…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    if (sessionEpoch !== epoch) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    microphone = stream;
    const tracks = stream.getAudioTracks();
    if (!tracks.length) throw new Error('No microphone track.');
    if (realtimeTranscription) {
      await window.assistant.startRealtimeTranscription({ source: 'microphone', id: sessionEpoch });
      if (sessionEpoch !== epoch) return;
      if (tracks.every(track => track.readyState === 'ended')) throw new Error('Microphone disconnected.');
    }
    microphoneSource = audioContext.createMediaStreamSource(new MediaStream(tracks));
    const activeRecorder = new AudioWorkletNode(audioContext, 'segment-recorder', {
      processorOptions: { streaming: realtimeTranscription },
    });
    microphoneRecorder = activeRecorder;
    microphoneSource.connect(activeRecorder).connect(silentGain);
    activeRecorder.port.onmessage = ({ data }) => {
      if (sessionEpoch !== epoch || microphoneRecorder !== activeRecorder) return;
      if (realtimeTranscription) return sendRealtimeAudio('microphone', sessionEpoch, data);
      if (!data.samples) return;
      if (microphonePending >= 4) {
        ui.microphoneState.textContent = 'Mic transcription delayed';
        return;
      }
      microphonePending++;
      const sequence = ++conversationSequence;
      microphoneQueue = microphoneQueue.then(async () => {
        try {
          if (sessionEpoch !== epoch || microphoneRecorder !== activeRecorder) return;
          const text = (await window.assistant.transcribe(encodeWav(data.samples, data.sampleRate))).trim();
          if (text && sessionEpoch === epoch && microphoneRecorder === activeRecorder) {
            recordMicrophoneSegment(text, sequence, segmentTiming(data, sequence));
          }
        } catch {
          if (sessionEpoch === epoch && microphoneRecorder === activeRecorder) ui.microphoneState.textContent = 'Mic transcription failed';
        } finally {
          if (sessionEpoch === epoch) microphonePending--;
        }
      });
    };
    const disconnected = () => {
      if (sessionEpoch === epoch && microphoneRecorder === activeRecorder) closeMicrophone(sessionEpoch, 'Mic disconnected');
    };
    activeRecorder.onprocessorerror = disconnected;
    for (const track of tracks) track.onended = disconnected;
    ui.microphoneState.textContent = 'Mic listening';
  } catch {
    if (sessionEpoch === epoch) closeMicrophone(sessionEpoch, 'Mic unavailable');
  }
}

async function startListening(testOnly = false) {
  if (audioActive || audioOpening || screenActive) return;
  audioActive = true;
  audioOpening = true;
  updateCaptureControls();
  ui.apply.disabled = true;
  ui.stop.disabled = false;
  const sessionEpoch = ++epoch;
  resetAudioParagraphs();
  status('Opening system audio…');
  try {
    let openedCapture;
    try {
      openedCapture = await navigator.mediaDevices.getDisplayMedia({
        video: { width: 1, height: 1, frameRate: 1 },
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
    } finally {
      audioOpening = false;
      updateCaptureControls();
    }
    if (sessionEpoch !== epoch) {
      openedCapture.getTracks().forEach(track => track.stop());
      return;
    }
    capture = openedCapture;
    if (!capture.getAudioTracks().length) throw new Error('No system audio track. Check the Windows output device.');
    // Video is requested by the capture API but never rendered, saved, or sent.
    const streaming = realtimeTranscription && !testOnly;
    const sampleRate = streaming ? 24000 : localTranscription && !testOnly ? 16000 : undefined;
    audioContext = new AudioContext(sampleRate ? { sampleRate } : undefined);
    const openedContext = audioContext;
    const loadWorklet = openedContext.audioWorklet.addModule('audio-worklet.js');
    if (streaming) {
      status('Connecting to OpenAI Realtime transcription…');
      await Promise.all([loadWorklet, window.assistant.startRealtimeTranscription({ source: 'interviewer', id: sessionEpoch })]);
    } else await loadWorklet;
    if (sessionEpoch !== epoch) return;
    source = audioContext.createMediaStreamSource(new MediaStream(capture.getAudioTracks()));
    recorder = new AudioWorkletNode(audioContext, 'segment-recorder', {
      processorOptions: { monitorOnly: testOnly, streaming },
    });
    recorder.onprocessorerror = () => {
      if (sessionEpoch === epoch) {
        stopListening().catch(report);
        status('Audio processing failed. Restart listening.');
      }
    };
    silentGain = audioContext.createGain();
    silentGain.gain.value = 0;
    source.connect(recorder).connect(silentGain).connect(audioContext.destination);
    recorder.port.onmessage = event => {
      if (sessionEpoch !== epoch) return;
      if (event.data.type === 'level') {
        ui.level.value = Math.min(1, event.data.rms * 12);
        ui.audioState.textContent = event.data.rms > 0.008
          ? 'System audio detected' : 'Quiet — play meeting audio; check the output device if this stays quiet';
      } else if (event.data.type === 'speech') {
        speaking = event.data.speaking;
        if (speaking) clearTimeout(autoTimer);
      } else if (streaming) sendRealtimeAudio('interviewer', sessionEpoch, event.data);
      else if (!testOnly) enqueue(event.data, sessionEpoch);
    };
    for (const track of capture.getTracks()) track.onended = () => {
      if (sessionEpoch === epoch) {
        stopListening().catch(report);
        status('Audio source ended. Restart listening to reconnect.');
      }
    };
    await audioContext.resume();
    if (sessionEpoch !== epoch) return;
    if (audioContext.state !== 'running') throw new Error('Audio processing did not start. Stop and try listening again.');
    // The microphone is opt-in: it records the candidate and may upload their speech.
    if (!testOnly && ui.microphoneTranscription.checked && navigator.mediaDevices.getUserMedia) {
      void startMicrophone(sessionEpoch);
    }
    ui.stop.disabled = false;
    if (testOnly) {
      status('Testing system audio. Play a spoken question and check the meter. Nothing is uploaded.');
      return;
    }
    status('Listening to system audio · waiting for speech.');
  } catch (error) {
    if (sessionEpoch !== epoch) return;
    await stopListening();
    report(error.name === 'NotReadableError'
      ? new Error('Windows could not open system audio. Check the output device, close other capture apps, and retry.')
      : error);
  }
};
ui.listen.onclick = () => startListening();
ui.testAudio.onclick = () => startListening(true);
ui.applyPrompt.onclick = async () => {
  const prompt = ui.systemPrompt.value;
  try {
    const applied = await window.assistant.setSystemPrompt(prompt);
    if (ui.systemPrompt.value === prompt) ui.systemPrompt.value = applied;
    status(prompt.trim() ? 'System prompt applied to the next answer.' : 'Default system prompt restored.');
  } catch (error) { report(error); }
};
ui.selectScreen.onclick = async () => {
  if (audioActive || audioOpening || selectingScreen) return;
  screenActive = selectingScreen = true;
  updateCaptureControls();
  const generation = ++screenEpoch;
  clearTimeout(screenTimer);
  const wasReading = !ui.stopScreen.disabled;
  try {
    const selected = await window.assistant.selectScreenRegion();
    if (generation !== screenEpoch) return;
    if (selected) {
      resetScreenCaptions();
      screenSpeaker = undefined;
      screenStatus('Scanning selected region…');
    }
    if (selected || wasReading) {
      ui.stopScreen.disabled = false;
      screenTimer = setTimeout(() => scanScreen(generation), 250);
    } else screenActive = false;
  } catch (error) {
    await stopScreen().catch(() => {});
    report(error);
  } finally {
    if (generation === screenEpoch) {
      selectingScreen = false;
      updateCaptureControls();
    }
  }
};
ui.stopScreen.onclick = () => stopScreen().catch(report);
ui.stop.onclick = async () => {
  await stopListening();
  status('Stopped. Unfinished audio and requests discarded. Transcript remains available.');
};
ui.answer.onclick = () => answer();
for (const command of answerCommands) ui[command].onclick = () => answer(command);
ui.question.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    answer();
  }
};
ui.useLatest.onclick = () => {
  ui.question.value = latestQuestion;
  ui.question.focus();
};
ui.auto.onchange = () => { if (!ui.auto.checked) clearTimeout(autoTimer); };
ui.clearCaptions.onclick = () => {
  clearTimeout(autoTimer);
  clearedThrough = conversationSequence;
  transcriptDeltas.clear();
  history = [];
  resetAudioParagraphs();
  audioCommitTiming.clear();
  latestQuestion = '';
  resetScreenCaptions();
  ui.transcript.replaceChildren();
  showLatestQuestion();
};
ui.copyCaptions.onclick = () => copyText(history.map(entry => entry.text).join('\n\n'), 'Captions copied.');
ui.copyAnswer.onclick = () => copyText(ui.output.textContent, 'Answer copied.');
function updateOpacity() {
  const opacity = transparentMode ? ui.opacity.value + '%' : '100%';
  document.documentElement.style.setProperty('--background-opacity', opacity);
  ui.opacityValue.textContent = opacity;
}

function showTransparentMode(state) {
  transparentMode = Boolean(state.transparentMode);
  ui.transparentMode.checked = transparentMode;
  ui.transparentMode.title = state.compatibleDisplay ? 'Enabling this restarts the app in standard display mode' : '';
  ui.opacity.disabled = !transparentMode;
  ui.opacity.title = transparentMode ? '' : 'Turn on Transparent mode to adjust opacity';
  ui.protection.textContent = transparentMode
    ? state.protection ? 'Capture exclusion requested' : 'Capture exclusion unavailable'
    : 'Capture exclusion off';
  updateOpacity();
}

ui.opacity.oninput = updateOpacity;
ui.transparentMode.onchange = async () => {
  ui.transparentMode.disabled = true;
  let restarting = false;
  try {
    const state = await window.assistant.setTransparentMode(ui.transparentMode.checked);
    restarting = Boolean(state.restarting);
    if (!restarting) showTransparentMode(state);
  } catch (error) {
    ui.transparentMode.checked = transparentMode;
    report(error);
  } finally {
    ui.transparentMode.disabled = restarting;
  }
};
window.assistant.onTransparentMode(showTransparentMode);
ui.minimizeWindow.onclick = () => window.assistant.controlWindow('minimize').catch(report);
ui.maximizeWindow.onclick = () => window.assistant.controlWindow('maximize').catch(report);
ui.closeWindow.onclick = () => window.assistant.controlWindow('close').catch(report);
ui.theme.onclick = () => {
  const root = document.documentElement;
  const light = root.dataset.theme !== 'light';
  root.dataset.theme = light ? 'light' : 'dark';
  ui.theme.textContent = light ? 'Dark mode' : 'Light mode';
};
ui.cancel.onclick = async () => {
  clearTimeout(autoTimer);
  ++answerId;
  ui.cancel.disabled = true;
  await window.assistant.cancelAnswer();
  status('Answer cancelled.');
};
window.assistant.onDelta(({ id, text }) => {
  if (id === answerId) {
    ui.output.textContent += text;
    ui.copyAnswer.disabled = !ui.output.textContent;
  }
});
window.assistant.onShortcut(() => answer());
ui.saveShortcut.onclick = async () => {
  ui.saveShortcut.disabled = true;
  try {
    const { shortcut, saved } = await window.assistant.setAnswerShortcut(ui.answerShortcut.value);
    ui.answerShortcut.value = ui.activeShortcut.textContent = shortcut;
    status(saved ? 'Ask AI shortcut saved.' : 'Ask AI shortcut is active for this session.');
  } catch (error) { report(error); }
  finally { ui.saveShortcut.disabled = false; }
};
window.assistant.info().then(info => {
  if (info.version) ui.appVersion.textContent = 'v' + info.version;
  showTransparentMode(info);
  ui.transparentMode.disabled = info.platform !== 'win32';
  answerModels = info.answerModels || {};
  if (info.savedConfiguration) {
    const saved = info.savedConfiguration;
    for (const field of sessionFields) {
      ui[field].value = saved[field] ?? '';
    }
    answerModelDrafts.set(saved.answerProvider, saved.answerModel);
  }
  if (info.restoredSession) activateSession(info.restoredSession);
  if (info.sessionWarning) status(info.sessionWarning);
  updateProviderFields();
  if (!ui.systemPrompt.value && info.systemPrompt !== undefined) ui.systemPrompt.value = info.systemPrompt;
  if (!ui.prepPrompt.value && info.prepPrompt !== undefined) ui.prepPrompt.value = info.prepPrompt;
  ui.activeShortcut.textContent = info.shortcut || 'Unavailable';
  if (info.shortcut) ui.answerShortcut.value = info.shortcut;
}).catch(report);
