import assert from 'node:assert/strict';
import test from 'node:test';
import { floatWav, decodeFloatWav, wavMix } from './audio-pcm.ts';
import { replaceMusicRegion } from './music-region.ts';
import { audioBufferToWav } from './score-engine.ts';

class TestAudioBuffer {
  constructor({ length, numberOfChannels, sampleRate }) {
    this.length = length;
    this.numberOfChannels = numberOfChannels;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.channels[channel]; }
}
globalThis.AudioBuffer = TestAudioBuffer;

function sound(duration, { sampleRate = 44_100, channels = 2, frequency = 220 } = {}) {
  const buffer = new TestAudioBuffer({ length: Math.round(duration * sampleRate), numberOfChannels: channels, sampleRate });
  for (let channel = 0; channel < channels; channel++) {
    for (let frame = 0; frame < buffer.length; frame++) {
      buffer.channels[channel][frame] = Math.sin(frame / sampleRate * frequency * Math.PI * 2 + channel * 0.3)
        * (0.12 + 0.15 * Math.sin(frame / sampleRate * 0.6) ** 2);
    }
  }
  return buffer;
}

function assertSamePcm(actual, expected) {
  assert.equal(actual.length, expected.length);
  assert.equal(actual.sampleRate, expected.sampleRate);
  assert.equal(actual.numberOfChannels, expected.numberOfChannels);
  for (let channel = 0; channel < expected.numberOfChannels; channel++) {
    // Compare raw Float32 bits as well as values, including -0 and very small finite samples.
    assert.deepEqual(new Uint8Array(actual.channels[channel].buffer), new Uint8Array(expected.channels[channel].buffer));
  }
}

test('Float32 WAV storage restores exact mono/stereo PCM and the original sample rate', async () => {
  for (const sampleRate of [8_000, 44_100, 48_000, 96_000]) {
    for (const channels of [1, 2]) {
      const original = sound(0.137, { sampleRate, channels });
      original.channels[0].set([0, -0, 1, -1, 1.25, -1.25, 1e-20, -1e-20, Math.PI / 10]);
      const before = original.channels.map(samples => new Uint8Array(samples.buffer).slice());
      const blob = floatWav(original);
      assert.equal(blob.type, 'audio/wav');
      const bytes = await blob.arrayBuffer();
      const header = new DataView(bytes);
      assert.equal(bytes.byteLength, 44 + original.length * channels * 4);
      assert.equal(header.getUint32(4, true), bytes.byteLength - 8);
      assert.equal(header.getUint16(20, true), 3);
      assert.equal(header.getUint32(24, true), sampleRate);
      assert.equal(header.getUint32(28, true), sampleRate * channels * 4);
      assert.equal(header.getUint16(34, true), 32);
      const restored = decodeFloatWav(bytes);
      assert.ok(restored);
      assertSamePcm(restored, original);
      for (let channel = 0; channel < channels; channel++) {
        assert.deepEqual(new Uint8Array(original.channels[channel].buffer), before[channel]);
      }
    }
  }
});

test('repeated lossless storage does not accumulate 16-bit quantization or resampling', async () => {
  const original = sound(0.231, { sampleRate: 48_000 });
  let current = original;
  for (let revision = 0; revision < 12; revision++) {
    current = decodeFloatWav(await floatWav(current).arrayBuffer());
    assert.ok(current);
    assertSamePcm(current, original);
  }
});

test('rejects non-finite saved PCM and invalid Float32 headers while leaving other formats to WebAudio', async () => {
  const bytes = await floatWav(sound(0.01)).arrayBuffer();
  assert.equal(decodeFloatWav(new ArrayBuffer(20)), null);
  for (const sample of [NaN, Infinity, -Infinity]) {
    const altered = bytes.slice(0);
    new DataView(altered).setFloat32(44, sample, true);
    assert.throws(() => decodeFloatWav(altered), /无效采样/);
  }
  for (const [offset, value, width] of [[22, 0, 2], [22, 9, 2], [24, 1_000, 4], [32, 99, 2], [40, 0, 4], [40, 3, 4]]) {
    const altered = bytes.slice(0);
    const view = new DataView(altered);
    if (width === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    assert.throws(() => decodeFloatWav(altered), /WAV 格式无效/);
  }
  for (const offset of [0, 8, 12, 36]) {
    const altered = bytes.slice(0);
    new DataView(altered).setUint8(offset, 0);
    assert.equal(decodeFloatWav(altered), null);
  }
  const pcm16 = await audioBufferToWav(sound(0.01)).arrayBuffer();
  assert.equal(decodeFloatWav(pcm16), null);
  assert.throws(() => decodeFloatWav(bytes.slice(0, -1)), /WAV 格式无效/);
});

test('WAV gain and fades are pointwise and preserve the source sample grid', () => {
  const original = sound(2.3, { sampleRate: 48_000 });
  const mixed = wavMix(original, 0.7, original.duration, 0.2, 0.4);
  assert.equal(mixed.sampleRate, 48_000);
  assert.equal(mixed.length, original.length);
  assert.equal(mixed.numberOfChannels, original.numberOfChannels);
  for (const frame of [0, 1, 4_000, 10_000, 48_000, original.length - 1]) {
    const second = frame / original.sampleRate;
    const envelope = Math.min(Math.min(1, second / 0.2), Math.max(0, Math.min(1, (original.duration - second) / 0.4)));
    for (let channel = 0; channel < original.numberOfChannels; channel++) {
      assert.equal(mixed.channels[channel][frame], Math.fround(original.channels[channel][frame] * 0.7 * envelope));
    }
  }
  const unchanged = wavMix(original, 1, original.duration, 0, 0);
  assertSamePcm(unchanged, original);
  for (const args of [[NaN, 2, 0, 0], [1, Infinity, 0, 0], [1, 2, -1, 0], [1, 2, 0, Infinity]]) {
    assert.throws(() => wavMix(original, ...args), /导出参数无效/);
  }
});

test('a local edit stays inside its selected samples after WAV mixing and final 16-bit encoding', async () => {
  for (const sampleRate of [44_100, 48_000]) {
    const original = sound(2.4, { sampleRate });
    for (const [start, end] of [[0.1, 0.8], [1.2, 1.8], [1.6, 2.4]]) {
      const replacement = sound(end - start, { sampleRate: 48_000, frequency: 440 });
      const changed = replaceMusicRegion({ original, replacement, start, end });
      const originalStored = decodeFloatWav(await floatWav(original).arrayBuffer());
      const changedStored = decodeFloatWav(await floatWav(changed.buffer).arrayBuffer());
      assert.ok(originalStored && changedStored);
      const originalMix = wavMix(originalStored, 0.77, original.duration, 0.3, 0.4);
      const changedMix = wavMix(changedStored, 0.77, original.duration, 0.3, 0.4);
      const { startFrame, endFrameExclusive } = changed.report;
      assert.equal(changedMix.length, originalMix.length);
      assert.equal(changedMix.sampleRate, originalMix.sampleRate);
      for (let channel = 0; channel < original.numberOfChannels; channel++) {
        assert.deepEqual(changedMix.channels[channel].subarray(0, startFrame), originalMix.channels[channel].subarray(0, startFrame));
        assert.deepEqual(changedMix.channels[channel].subarray(endFrameExclusive), originalMix.channels[channel].subarray(endFrameExclusive));
        assert.notDeepEqual(changedMix.channels[channel].subarray(startFrame, endFrameExclusive), originalMix.channels[channel].subarray(startFrame, endFrameExclusive));
      }
      const originalWav = new Uint8Array(await audioBufferToWav(originalMix).arrayBuffer());
      const changedWav = new Uint8Array(await audioBufferToWav(changedMix).arrayBuffer());
      assert.equal(changedWav.byteLength, originalWav.byteLength);
      const bytesPerFrame = original.numberOfChannels * 2;
      const firstByte = 44 + startFrame * bytesPerFrame;
      const lastByteExclusive = 44 + endFrameExclusive * bytesPerFrame;
      assert.deepEqual(changedWav.subarray(0, firstByte), originalWav.subarray(0, firstByte));
      assert.deepEqual(changedWav.subarray(lastByteExclusive), originalWav.subarray(lastByteExclusive));
      assert.notDeepEqual(changedWav.subarray(firstByte, lastByteExclusive), originalWav.subarray(firstByte, lastByteExclusive));
    }
  }
});
