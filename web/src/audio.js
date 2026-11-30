export class Sound {
  #context;
  #gain;
  #next = 0;
  #sources = new Set();
  #volume = 1;
  #muted = false;
  #suppressed = false;

  get muted() { return this.#muted; }
  get active() { return this.#context?.state === 'running'; }

  settings(volume, muted) {
    this.#volume = volume;
    this.#muted = muted;
    this.#updateGain();
    if (muted) this.clear();
  }

  setSuppressed(suppressed) {
    if (this.#suppressed === suppressed) return;
    this.#suppressed = suppressed;
    this.#updateGain();
    this.clear();
  }

  #updateGain() {
    if (this.#gain) this.#gain.gain.value = this.#muted || this.#suppressed ? 0 : this.#volume;
  }

  async unlock() {
    if (!this.#context) {
      this.#context = new AudioContext({ latencyHint: 'interactive' });
      this.#gain = this.#context.createGain();
      this.#gain.connect(this.#context.destination);
      this.settings(this.#volume, this.#muted);
    }
    await this.#context.resume();
  }

  async resume() {
    if (this.#context) await this.#context.resume();
  }

  async suspend() {
    this.clear();
    if (this.#context) await this.#context.suspend();
  }

  clear() {
    for (const source of this.#sources) source.stop();
    this.#sources.clear();
    this.#next = 0;
  }

  queue(samples) {
    const context = this.#context;
    if (!this.active || this.#muted || this.#suppressed || !samples.length) return;
    const now = context.currentTime;
    if (this.#next > now + .10) return;
    if (this.#next < now) this.#next = now + .025;
    const buffer = context.createBuffer(1, samples.length, 48000);
    buffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#gain);
    source.onended = () => { this.#sources.delete(source); source.disconnect(); };
    this.#sources.add(source);
    source.start(this.#next);
    this.#next += buffer.duration;
  }
}
