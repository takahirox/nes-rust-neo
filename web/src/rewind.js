// One capture at most per animation callback, even at 8× (eight frames).
const captureFrames = 8;
const previewMs = 60;
export const frameMs = 1000 / 60.0988;
export const rewindSpeed = captureFrames * frameMs / previewMs;
const budget = 64 * 1024 * 1024;
// Bound temporary Wasm work too, including reconstructing the FDS tracks.
const maxSnapshot = 4 * 1024 * 1024;

export class RewindHistory {
  #entries = [];
  #bytes = 0;
  #frames = 0;
  #position;
  #nextPreview;
  #disabled = false;

  get active() { return this.#position !== undefined; }

  // A snapshot taken on this very frame is the live screen, not a step back.
  get available() { return this.#entries.length > (this.#frames ? 0 : 1); }

  captureFrame(core, samples) {
    if (this.#disabled) return;
    try {
      // Each state owns the sound from there to the next state (or live
      // frame). Copy the Wasm view before a snapshot or another frame runs.
      const entry = this.#entries.at(-1);
      if (entry) {
        const pcm = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) {
          pcm[i] = Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767);
        }
        entry.audio.push(pcm);
        entry.audioBytes += pcm.byteLength;
        this.#bytes += pcm.byteLength;
      }
      if (++this.#frames === captureFrames) {
        this.#frames = 0;
        if (core.snapshotLimit() > maxSnapshot) {
          this.#disabled = true;
          return;
        }
        const bytes = core.snapshot();
        this.#entries.push({ bytes, audio: [], audioBytes: 0 });
        this.#bytes += bytes.byteLength;
      }
      while (this.#bytes > budget) {
        const oldest = this.#entries.shift();
        this.#bytes -= oldest.bytes.byteLength + oldest.audioBytes;
      }
    } catch {
      // A failed allocation should release history and leave playback usable.
      this.#entries = [];
      this.#bytes = 0;
      this.#disabled = true;
    }
  }

  // Decode directly from snapshot bytes. Only the displayed candidate lives
  // alongside the live machine, with no separate history of preview images.
  step(now) {
    if (!this.active) {
      if (!this.available) return;
      this.#position = this.#entries.length - (this.#frames ? 0 : 1);
      this.#nextPreview = now;
    } else if (!this.#position || now < this.#nextPreview) {
      return;
    }
    const { bytes, audio, audioBytes } = this.#entries[--this.#position];
    // Carry animation-frame rounding forward so the picture keeps pace
    // with the continuous audio clock. Don't catch up after a long stall.
    if (now - this.#nextPreview >= previewMs) this.#nextPreview = now;
    this.#nextPreview += previewMs * audio.length / captureFrames;
    const samples = new Float32Array(audioBytes / Int16Array.BYTES_PER_ELEMENT);
    let index = samples.length;
    for (const block of audio) {
      for (let i = 0; i < block.length; i++) samples[--index] = block[i] / 32767;
    }
    return { bytes, samples };
  }

  finish(committed) {
    if (committed) {
      while (this.#entries.length > this.#position + 1) {
        const future = this.#entries.pop();
        this.#bytes -= future.bytes.byteLength + future.audioBytes;
      }
      const current = this.#entries.at(-1);
      this.#bytes -= current.audioBytes;
      current.audio = [];
      current.audioBytes = 0;
      this.#frames = 0;
    }
    this.#position = undefined;
  }
}
