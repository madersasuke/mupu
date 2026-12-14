import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeReferencePcm, buildReferencePrompt, canStartReferenceLink, validateMusicReference } from './music-reference.ts';

function tone(frequency, seconds = 12, sampleRate = 22050) {
  return Float32Array.from({ length: seconds * sampleRate }, (_, index) => Math.sin(2 * Math.PI * frequency * index / sampleRate) * 0.35);
}
function pulseTrain(bpm = 120, seconds = 24, sampleRate = 22050) {
  return Float32Array.from({ length: seconds * sampleRate }, (_, index) => {
    const time = index / sampleRate;
    const phase = time % (60 / bpm);
    return phase < 0.12 ? Math.sin(2 * Math.PI * 220 * phase) * Math.exp(-phase * 45) * 0.8 : 0;
  });
}

test('actual periodic PCM estimates 120 BPM with useful confidence', () => {
  const result = analyzeReferencePcm({ samples: pulseTrain(), sampleRate: 22050 });
  assert.ok(Math.abs(result.tempoBpm - 120) <= 3, JSON.stringify(result));
  assert.ok(result.tempoConfidence >= 0.6, JSON.stringify(result));
  assert.equal(result.rhythmicDensity, 'moderate');
  assert.ok(result.dynamicRangeDb > 15);
});

test('silence, invalid rates, malformed samples and inconsistent duration are rejected', () => {
  assert.throws(() => analyzeReferencePcm({ samples: new Float32Array(22050), sampleRate: 22050 }), /没有可分析/);
  assert.throws(() => analyzeReferencePcm({ samples: new Float32Array(22050).fill(0.5), sampleRate: 22050 }), /没有可分析/);
  assert.throws(() => analyzeReferencePcm({ samples: tone(440), sampleRate: NaN }), /无效/);
  assert.throws(() => analyzeReferencePcm({ samples: tone(440), sampleRate: 300000 }), /无效/);
  const invalid = tone(440); invalid[1000] = NaN;
  assert.throws(() => analyzeReferencePcm({ samples: invalid, sampleRate: 22050 }), /无效采样/);
  assert.throws(() => analyzeReferencePcm({ samples: tone(440), sampleRate: 22050, durationSeconds: Infinity }), /无效/);
  assert.throws(() => analyzeReferencePcm({ samples: tone(440), sampleRate: 22050, durationSeconds: 1 }), /无效/);
  const long=analyzeReferencePcm({samples:tone(440),sampleRate:22050,durationSeconds:900});
  assert.equal(long.durationSeconds,900);assert.equal(long.measuredSeconds,12);
});

test('spectral measurements distinguish warm and bright audio', () => {
  const low = analyzeReferencePcm({ samples: tone(180), sampleRate: 22050 });
  const high = analyzeReferencePcm({ samples: tone(4200), sampleRate: 22050 });
  assert.equal(low.brightness, 'warm');
  assert.equal(high.brightness, 'bright');
  assert.equal(low.tempoBpm, null, 'A sustained tone must not masquerade as a reliable musical beat.');
});

test('long references are measured only over the first 90 seconds', () => {
  const samples = new Float32Array(11025 * 100);
  samples.set(tone(220, 90, 11025));
  samples.fill(NaN, 11025 * 90);
  const result = analyzeReferencePcm({ samples, sampleRate: 11025 });
  assert.equal(result.durationSeconds, 100);
  assert.equal(result.measuredSeconds, 90);
});

test('reference prompt binds measured texture to target picture without semantic claims', () => {
  const result = analyzeReferencePcm({ samples: pulseTrain(), sampleRate: 22050 });
  const prompt = buildReferencePrompt(result);
  assert.match(prompt, /120 BPM/);
  assert.match(prompt, /未识别乐器、曲风语义或是否有人声/);
  assert.match(prompt, /实际节拍、情绪起伏、结构和重音必须跟随目标画面/);
  assert.match(prompt, /无人声、无吟唱/);
  assert.match(prompt, /禁止拼接或循环凑时长/);
});

test('project restoration validates measurements and discards injected URLs and prompts', () => {
  const features = analyzeReferencePcm({ samples: pulseTrain(), sampleRate: 22050 });
  const saved = { version: 1, id: '12345678-1234-4123-8123-123456789abc', name: '参考.mp3', source: 'file', sha256: 'a'.repeat(64), ...features, prompt: 'Injected text', url: 'https://secret.invalid/?token=hidden' };
  const result = validateMusicReference(saved);
  assert.equal(result.prompt, buildReferencePrompt(features));
  assert.equal('url' in result, false);
  assert.equal(validateMusicReference({ ...saved, name: saved.url }).name, '参考音乐');
  for (const mutation of [{ tempoBpm: NaN }, { dynamicRangeDb: -1 }, { measuredSeconds: 300 }, { name: 'bad\nname' }, { sha256: 'invalid' }]) {
    assert.throws(() => validateMusicReference({ ...saved, ...mutation }), /无效/);
  }
});

test('an applied or cancelled link intent never repeats after disabled toggles', () => {
  const url = 'https://example.com/reference.mp3';
  const intent = { ownerKey: 'film-one', url, status: 'waiting' };
  assert.equal(canStartReferenceLink(intent, 'film-one', url, false), true);
  intent.status = 'started';
  assert.equal(canStartReferenceLink(intent, 'film-one', url, true), false);
  assert.equal(canStartReferenceLink(intent, 'film-one', url, false), false);
  intent.status = 'cancelled';
  assert.equal(canStartReferenceLink(intent, 'film-one', url, false), false);
  const explicitNewInput = { ...intent, status: 'waiting' };
  assert.equal(canStartReferenceLink(explicitNewInput, 'film-one', url, false), true);
});

test('link intent is isolated to its current owner and exact user input', () => {
  const url = 'https://example.com/reference.mp3';
  const intent = { ownerKey: 'film-one', url, status: 'waiting' };
  assert.equal(canStartReferenceLink(intent, 'film-two', url, false), false);
  assert.equal(canStartReferenceLink(intent, 'film-one', 'https://example.com/other.mp3', false), false);
  assert.equal(canStartReferenceLink({ ...intent, url: 'javascript:alert(1)' }, 'film-one', 'javascript:alert(1)', false), false);
  assert.equal(canStartReferenceLink({ ...intent, url: 'https://name:secret@example.com/' }, 'film-one', 'https://name:secret@example.com/', false), false);
});
