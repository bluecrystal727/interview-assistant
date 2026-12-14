// Realtime streams audio during speech, so short pauses only commit what was sent.
// Segment uploads and local Whisper process one request per pause and need a longer gap.
const streamingSilenceSeconds = 0.4;
const segmentSilenceSeconds = 1.2;
const streamChunkSeconds = 0.08;

class SegmentRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.frames = [];
    this.preRoll = [];
    this.length = 0;
    this.silence = 0;
    this.active = false;
    this.meterFrames = 0;
    this.continuing = false;
    this.monitorOnly = options?.processorOptions?.monitorOnly === true;
    this.streaming = options?.processorOptions?.streaming === true;
    this.silenceSeconds = this.streaming ? streamingSilenceSeconds : segmentSilenceSeconds;
    this.sentLength = 0;
    this.voicedLength = 0;
    this.port.onmessage = event => {
      if (!this.streaming && event.data === 'flush') this.flush(true);
    };
  }
  sendAudio() {
    const buffer = new ArrayBuffer((this.length - this.sentLength) * 2);
    const pcm = new DataView(buffer);
    let offset = 0;
    for (const frame of this.frames) {
      for (const value of frame) {
        const sample = Math.max(-1, Math.min(1, value));
        pcm.setInt16(offset, sample < 0 ? sample * 32768 : sample * 32767, true);
        offset += 2;
      }
    }
    this.port.postMessage({ type: 'audio', pcm: buffer }, [buffer]);
    this.frames = [];
    this.sentLength = this.length;
  }
  flush(final) {
    const timing = { start: this.speechStart, end: this.speechEnd };
    if (final) this.port.postMessage({ type: 'speech', speaking: false });
    if (this.streaming && this.voicedLength) {
      if (this.length > this.sentLength) this.sendAudio();
      this.port.postMessage({ type: 'commit', final, ...timing });
    } else if (this.length > sampleRate * 0.25 && this.voicedLength > 0) {
      const samples = new Float32Array(this.length);
      let offset = 0;
      for (const frame of this.frames) {
        samples.set(frame, offset);
        offset += frame.length;
      }
      this.port.postMessage({ samples, sampleRate, final, ...timing }, [samples.buffer]);
    } else if (final && this.continuing) {
      // Signal the pause without uploading pure silence after a long segment.
      this.port.postMessage({ type: 'boundary', final: true });
    }
    this.continuing = !final;
    this.speechStart = this.speechEnd = undefined;
    this.frames = [];
    this.length = 0;
    if (final) this.silence = 0;
    this.active = false;
    this.sentLength = 0;
    this.voicedLength = 0;
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels?.length) return true;
    const mono = new Float32Array(channels[0].length);
    let energy = 0;
    for (let i = 0; i < mono.length; i++) {
      for (const channel of channels) mono[i] += channel[i] / channels.length;
      energy += mono[i] * mono[i];
    }
    const rms = Math.sqrt(energy / mono.length);
    const voiced = rms > 0.008;
    this.meterFrames += mono.length;
    if (this.meterFrames >= sampleRate * 0.1) {
      this.port.postMessage({ type: 'level', rms, speaking: voiced || this.active });
      this.meterFrames = 0;
    }
    if (this.monitorOnly) return true;
    if (!this.active && (voiced || this.continuing)) {
      this.active = true;
      if (!this.continuing) this.port.postMessage({ type: 'speech', speaking: true });
      this.frames = this.preRoll;
      this.length = this.frames.reduce((sum, frame) => sum + frame.length, 0);
      this.preRoll = [];
    }
    if (this.active) {
      this.frames.push(mono);
      this.length += mono.length;
      if (voiced) {
        this.voicedLength += mono.length;
        this.speechStart ??= currentFrame;
        this.speechEnd = currentFrame + mono.length;
      }
      this.silence = voiced ? 0 : this.silence + mono.length;
      if (this.silence >= sampleRate * this.silenceSeconds) this.flush(true);
      else if (this.length >= sampleRate * 20) this.flush(false);
      else if (this.streaming && this.voicedLength && this.length - this.sentLength >= sampleRate * streamChunkSeconds) {
        this.sendAudio();
      }
    } else {
      this.preRoll.push(mono);
      if (this.preRoll.length > Math.ceil(sampleRate * 0.2 / mono.length)) this.preRoll.shift();
    }
    return true;
  }
}
registerProcessor('segment-recorder', SegmentRecorder);
