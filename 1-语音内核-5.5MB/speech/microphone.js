// Batch the mono input to avoid sending one message per 128-frame render block.
// No microphone audio is routed to the speakers.
class DreamMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.offset = 0;
    this.active = true;
    this.port.onmessage = () => {
      this.active = false;
      if (this.offset) this.port.postMessage(this.block.slice(0, this.offset));
      this.port.postMessage(null);
    };
  }
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (!this.active || !mono) return this.active;
    let i = 0;
    while (i < mono.length) {
      const count = Math.min(this.block.length - this.offset, mono.length - i);
      this.block.set(mono.subarray(i, i + count), this.offset);
      this.offset += count;
      i += count;
      if (this.offset === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Float32Array(2048);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('dream-microphone', DreamMicrophone);
