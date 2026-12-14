// One capture at most per animation callback, even at 8× (eight frames).
const captureFrames = 8;
const previewMs = 60;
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

  captureFrame(core) {
    if (this.#disabled || ++this.#frames < captureFrames) return;
    this.#frames = 0;
    if (core.snapshotLimit() > maxSnapshot) {
      this.#disabled = true;
      return;
    }
    let bytes;
    try {
      bytes = core.snapshot();
    } catch {
      // A failed allocation should release history and leave playback usable.
      this.#entries = [];
      this.#bytes = 0;
      this.#disabled = true;
      return;
    }
    while (this.#bytes + bytes.byteLength > budget) {
      this.#bytes -= this.#entries.shift().byteLength;
    }
    this.#entries.push(bytes);
    this.#bytes += bytes.byteLength;
  }

  // Decode directly from snapshot bytes. Only the displayed candidate lives
  // alongside the live machine, with no separate history of preview images.
  step(now) {
    if (!this.active) {
      if (!this.available) return;
      this.#position = this.#entries.length - (this.#frames ? 0 : 1);
    } else if (!this.#position || now < this.#nextPreview) {
      return;
    }
    this.#nextPreview = now + previewMs;
    return this.#entries[--this.#position];
  }

  finish(committed) {
    if (committed) {
      while (this.#entries.length > this.#position + 1) {
        this.#bytes -= this.#entries.pop().byteLength;
      }
      this.#frames = 0;
    }
    this.#position = undefined;
  }
}
