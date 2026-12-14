import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachAutomaticSource, mergeMotionHitPoints, prepareAutomaticSource, shouldAutoRetryYue } from './auto-scoring.ts';

const file = new File(['video bytes'], 'film.mp4', { type: 'video/mp4', lastModified: 20 });
const measured = {
  duration: 0.25, width: 640, height: 360, fps: 12, sampledFrames: 3,
  samples: [
    { time: 0, upper: 0, lower: 0, speed: 0, vertical: 0 },
    { time: 1 / 12, upper: 0.2, lower: 0.3, speed: 0.4, vertical: 0.1 },
    { time: 2 / 12, upper: 0.6, lower: 0.2, speed: 0.7, vertical: -0.1 },
  ], hitPoints: [0.1],
};
function pcm(length = 11_025) {
  const channels = [new Float32Array(length), new Float32Array(length)];
  channels[0][10] = 0.5;
  channels[1][10] = -0.5;
  return { sampleRate: 44_100, numberOfChannels: 2, length, duration: length / 44_100,
    getChannelData: channel => channels[channel] };
}
function dependencies(overrides = {}) {
  return {
    analyzeMotionSource: async () => structuredClone(measured),
    renderSoundSource: async () => pcm(),
    buildSourcePrompt: () => 'Actual measured motion summary',
    ...overrides,
  };
}

test('merges measured hits without displacing existing marks or accepting invalid timestamps', () => {
  const existing = [0.4, 0.1, 0.11, NaN];
  const incoming = [0.22, 0.58, -1, Infinity, 1, 0.8];
  assert.deepEqual(mergeMotionHitPoints(existing, incoming, 1), [0.1, 0.4, 0.58, 0.8]);
  assert.deepEqual(existing, [0.4, 0.1, 0.11, NaN]);
  const marks = Array.from({ length: 50 }, (_, i) => i);
  assert.equal(mergeMotionHitPoints(marks, [50], 100, 80).length, 40);
  assert.deepEqual(mergeMotionHitPoints([2, 1], [3], 5, 1), [2]);
  assert.deepEqual(mergeMotionHitPoints([1], [2], NaN), []);
});

test('attaches only source metadata and distinct hits, preserving chosen style and cues', () => {
  const cues = [{ start: 0, end: 0.25, energy: 60 }];
  const project = { id: 'film-a', duration: 0.25, style: 'guofeng', brief: 'Chosen by user', cues, hitPoints: [0.02] };
  const result = { analysis: measured, mode: 'mixed', summary: 'Motion summary', buffer: pcm(), blob: new Blob() };
  const attached = attachAutomaticSource(project, result);
  assert.equal(attached.style, 'guofeng');
  assert.equal(attached.brief, 'Chosen by user');
  assert.equal(attached.cues, cues);
  assert.equal(attached.sourceMode, 'mixed');
  assert.equal(attached.sourceSummary, 'Motion summary');
  assert.equal(attached.referenceMode, 'source');
  assert.deepEqual(attached.hitPoints, [0.02]);
  assert.equal(project.referenceMode, undefined);
  assert.throws(() => attachAutomaticSource({ ...project, duration: 1 }, result), /其他视频/);
});

test('allows at most two retries only after a known completed quality failure of unchanged input', () => {
  const state = { status: 'completed', qualityRejected: true, attempt: 1, projectUnchanged: true, sourceUnchanged: true };
  assert.equal(shouldAutoRetryYue(state), true);
  assert.equal(shouldAutoRetryYue({ ...state, attempt: 2 }), true);
  for (const patch of [
    { attempt: 3 }, { attempt: 0 }, { attempt: NaN }, { attempt: 1.5 }, { attempt: 3, maxAttempts: 99 },
    { qualityRejected: false }, { projectUnchanged: false }, { sourceUnchanged: false },
    { stopped: true }, { unknownSubmission: true }, { maxAttempts: 1 }, { maxAttempts: NaN },
    ...['unknown', 'timeout', 'error', 'failed', 'queued', 'running', 'preparing', 'idle'].map(status => ({ status })),
  ]) assert.equal(shouldAutoRetryYue({ ...state, ...patch }), false, JSON.stringify(patch));
});

test('only a verified MiniMax duration failure joins the same three-attempt loop without audio', () => {
  const state = { status: 'failed', provider: 'minimax-music3', failureCode: 'COMPANY_DURATION_LIMIT',
    durationFailureConfirmed: true, qualityRejected: false, attempt: 1, projectUnchanged: true, sourceUnchanged: true };
  assert.equal(shouldAutoRetryYue(state), true);
  assert.equal(shouldAutoRetryYue({ ...state, attempt: 2 }), true);
  for (const patch of [
    { attempt: 3 }, { attempt: 0 }, { attempt: 1.5 }, { attempt: 3, maxAttempts: 99 }, { maxAttempts: 1 },
    { provider: 'ace-step15xl' }, { provider: 'stable-audio3' }, { provider: 'yue2' }, { provider: undefined },
    { failureCode: 'COMPANY_INFERENCE_FAILED' }, { failureCode: undefined }, { durationFailureConfirmed: false },
    { durationFailureConfirmed: undefined }, { projectUnchanged: false }, { sourceUnchanged: false },
    { stopped: true }, { unknownSubmission: true }, { status: 'unknown' }, { status: 'running' }, { status: 'completed' },
  ]) assert.equal(shouldAutoRetryYue({ ...state, ...patch }), false, JSON.stringify(patch));
});

test('encodes actual stereo PCM to a duration-matched WAV with fixed sampling and rendering options', async () => {
  const seeds = [];
  const progress = [];
  const injected = dependencies({
    analyzeMotionSource: async (input, report, signal, options) => {
      assert.equal(input, file);
      assert.deepEqual(options, { fps: 12 });
      report(100);
      return structuredClone(measured);
    },
    renderSoundSource: async (analysis, options, report) => {
      assert.deepEqual(analysis, measured);
      assert.equal(options.mode, 'mixed');
      assert.equal(options.intensity, 70);
      seeds.push(options.seed);
      report(100);
      return pcm();
    },
  });
  const result = await prepareAutomaticSource(file, { onProgress: n => progress.push(n) }, injected);
  await prepareAutomaticSource(file, {}, injected);
  assert.equal(seeds[0], seeds[1], 'Same input must keep its noise seed');
  assert.equal(result.mode, 'mixed');
  assert.equal(result.blob.type, 'audio/wav');
  assert.equal(result.blob.size, 44 + 11_025 * 4);
  const bytes = await result.blob.arrayBuffer();
  const view = new DataView(bytes);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
  assert.equal(new TextDecoder().decode(bytes.slice(8, 12)), 'WAVE');
  assert.equal(view.getUint16(22, true), 2);
  assert.equal(view.getUint32(24, true), 44_100);
  assert.equal(view.getUint32(40, true) / view.getUint32(28, true), measured.duration);
  assert.equal(view.getInt16(44 + 10 * 4, true), 16_384);
  assert.equal(view.getInt16(44 + 10 * 4 + 2, true), -16_384);
  assert.equal(progress.at(-1), 100);
  assert.ok(progress.every((value, i) => i === 0 || value >= progress[i - 1]));
});

test('rejects empty or oversized videos before decoding', async () => {
  let calls = 0;
  const injected = dependencies({ analyzeMotionSource: async () => { calls++; return measured; } });
  await assert.rejects(prepareAutomaticSource(new File([], 'empty.mp4'), {}, injected), /有效/);
  await assert.rejects(prepareAutomaticSource({ size: 512 * 1024 * 1024 + 1 }, {}, injected), /512 MB/);
  assert.equal(calls, 0);
});

test('five minute source preparation retains all measured frames and every output sample',async()=>{
  const duration=300,count=duration*12;
  const analysis={...measured,duration,sampledFrames:count,samples:Array.from({length:count},(_,i)=>({time:i/12,upper:.1,lower:.2,speed:.3,vertical:0}))};
  const result=await prepareAutomaticSource(file,{},dependencies({analyzeMotionSource:async()=>analysis,renderSoundSource:async()=>pcm(duration*44100)}));
  assert.equal(result.analysis.duration,300);assert.equal(result.analysis.samples.length,3600);
  assert.equal(result.buffer.length,13230000);assert.equal(result.blob.size,44+13230000*4);
});

test('does not mark failed, partial, or overlength frame analysis as completed', async () => {
  for (const analyzeMotionSource of [
    async () => { throw new Error('decoder failed'); },
    async () => ({ ...measured, sampledFrames: 2, samples: measured.samples.slice(0, 2) }),
    async () => ({ ...measured, duration: 180.01 }),
  ]) {
    const progress = [];
    let rendered = false;
    await assert.rejects(prepareAutomaticSource(file, { onProgress: n => progress.push(n) }, dependencies({
      analyzeMotionSource,
      renderSoundSource: async () => { rendered = true; return pcm(); },
    })));
    assert.equal(rendered, false);
    assert.ok(!progress.includes(100));
  }
});

test('cancellation before analysis or during rendering cannot publish a completed source', async () => {
  const before = new AbortController();
  before.abort();
  let called = false;
  await assert.rejects(prepareAutomaticSource(file, { signal: before.signal }, dependencies({
    analyzeMotionSource: async () => { called = true; return measured; },
  })), { name: 'AbortError' });
  assert.equal(called, false);
  const controller = new AbortController();
  const progress = [];
  await assert.rejects(prepareAutomaticSource(file, { signal: controller.signal, onProgress: n => progress.push(n) }, dependencies({
    renderSoundSource: async (_analysis, _options, report) => { report(50); controller.abort(); return pcm(); },
  })), { name: 'AbortError' });
  assert.ok(!progress.includes(100));
});

test('rejects render output with the wrong sample length before completing', async () => {
  const progress = [];
  await assert.rejects(prepareAutomaticSource(file, { onProgress: n => progress.push(n) }, dependencies({
    renderSoundSource: async () => pcm(11_024),
  })), /时长或采样格式/);
  assert.ok(!progress.includes(100));
});
