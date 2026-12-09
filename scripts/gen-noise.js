// Generates seamless 16-bit mono WAV noise loops for Naptrip's sleep sounds.
// Usage: node scripts/gen-noise.js assets/sounds
const fs = require('fs');
const path = require('path');

const outDir = process.argv[2];
const RATE = 22050;
const SECONDS = 20;
const FADE = Math.round(RATE * 1.0); // 1 s crossfade for a click-free loop
const N = RATE * SECONDS;

// Deterministic PRNG so the files are reproducible
let seed = 12345;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296 * 2 - 1;
};

function white(len) {
  const a = new Float32Array(len);
  for (let i = 0; i < len; i++) a[i] = rand();
  return a;
}

function pink(len) {
  // Paul Kellet's refined pink filter
  const a = new Float32Array(len);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const w = rand();
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.96900 * b2 + w * 0.1538520;
    b3 = 0.86650 * b3 + w * 0.3104856;
    b4 = 0.55000 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.0168980;
    a[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
  }
  return a;
}

function brown(len) {
  const a = new Float32Array(len);
  let last = 0;
  for (let i = 0; i < len; i++) {
    last = (last + 0.02 * rand()) / 1.02;
    a[i] = last;
  }
  return a;
}

function makeLoop(gen) {
  const src = gen(N + FADE);
  const out = new Float32Array(N);
  out.set(src.subarray(0, N));
  // Equal-power crossfade of the tail (beyond N) into the head
  for (let i = 0; i < FADE; i++) {
    const t = i / FADE;
    out[i] = src[i] * Math.sin(t * Math.PI / 2) + src[N + i] * Math.cos(t * Math.PI / 2);
  }
  // Remove DC offset, normalise RMS to a calm level, limit peaks
  let mean = 0;
  for (const v of out) mean += v;
  mean /= N;
  let rms = 0;
  for (let i = 0; i < N; i++) { out[i] -= mean; rms += out[i] * out[i]; }
  rms = Math.sqrt(rms / N);
  const gain = 0.18 / rms;
  for (let i = 0; i < N; i++) out[i] = Math.max(-0.95, Math.min(0.95, out[i] * gain));
  return out;
}

function writeWav(file, samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(samples[i] * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

fs.mkdirSync(outDir, { recursive: true });
writeWav(path.join(outDir, 'white_noise.wav'), makeLoop(white));
writeWav(path.join(outDir, 'pink_noise.wav'), makeLoop(pink));
writeWav(path.join(outDir, 'brown_noise.wav'), makeLoop(brown));
console.log('done');
