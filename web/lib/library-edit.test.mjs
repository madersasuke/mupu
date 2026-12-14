import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autoEditLibraryMusic, editLibraryMusic, libraryReference } from './library-edit.ts';
import { validateLibraryEditPlan } from './library-edit-plan.ts';
import { validateLibraryTrack, validateLibraryAudioSource, libraryAttribution, libraryStyleNote, suggestLibraryQuery, readLibraryAudio } from './music-library.ts';
import { validateAudioRevision } from './audio-revisions.ts';
import { createHash } from 'node:crypto';

class Pcm {
  constructor({ length, numberOfChannels, sampleRate }) { Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate }); this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length)); }
  getChannelData(c) { return this.channels[c]; }
}
globalThis.AudioBuffer = Pcm;
function music(seconds = 12) {
  const b = new Pcm({ length: Math.round(seconds * 8000), numberOfChannels: 2, sampleRate: 8000 });
  b.channels.forEach((channel, c) => { for (let n = 0; n < channel.length; n++) channel[n] = .2 * Math.sin(2 * Math.PI * (220 + c * 110) * n / 8000) * Math.min(1, (channel.length - n) / 4000); }); return b;
}
const track = { id: 'legionnaire-2022', source: 'scott-buckley', title: 'Legionnaire', artist: 'Scott Buckley',
  description: 'Big military orchestra and bold brass.', tags: ['orchestral', 'brass', 'military'], durationSeconds: null, bpm: null,
  pageUrl: 'https://www.scottbuckley.com.au/library/legionnaire-2022/', audioUrl: 'https://www.scottbuckley.com.au/library/music.mp3',
  license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', attribution: 'Legionnaire by Scott Buckley, CC BY 4.0.', requiresAttribution: true }, score: 80, matchReasons: ['铜管', '战争配乐'] };

test('explicit library editing produces exactly picture length while keeping the real ending and original PCM', () => {
  const source = music(), original = source.channels.map(x => x.slice());
  const { buffer, report } = editLibraryMusic(source, 6.123456);
  assert.equal(buffer.length, Math.round(6.123456 * 8000)); assert.equal(report.internalSpliceCount, 0);
  assert.equal(report.sourceEndingIncluded, true); assert.equal(report.fadeOutSeconds, 0);
  assert.equal(report.endSeconds, 12); assert.equal(report.originalUnchanged, true);
  for (let c = 0; c < 2; c++) {
    assert.deepEqual(source.channels[c], original[c]);
    assert.deepEqual(buffer.channels[c].subarray(-4000), source.channels[c].subarray(-4000));
  }
});

test('manual excerpt is continuous, uses short fades, and never loops or changes internal samples', () => {
  const source = music(), { buffer, report } = editLibraryMusic(source, 5, 2);
  assert.equal(report.startSeconds, 2); assert.equal(report.endSeconds, 7); assert.equal(report.sourceEndingIncluded, false);
  assert.ok(buffer.channels[0][0] === 0); assert.ok(buffer.channels[0].at(-1) === 0);
  assert.deepEqual(buffer.channels[0].subarray(8000, 24000), source.channels[0].subarray(24000, 40000));
  assert.throws(() => editLibraryMusic(source, 13), /短于/);
  for (const start of [-1, NaN, Infinity, 9]) assert.throws(() => editLibraryMusic(source, 5, start));
  source.channels[1][20] = NaN; assert.throws(() => editLibraryMusic(source, 5));
});

test('style reference is an actual independently hashed, measured audio excerpt', async () => {
  const { profile, blob } = await libraryReference(music(), 'Legionnaire');
  assert.equal(profile.source, 'link'); assert.equal(profile.durationSeconds, 12);
  assert.equal(profile.sha256, createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex'));
  assert.ok(profile.measuredSeconds > 10); assert.match(profile.prompt, /画面|目标/);
});

test('catalogue provenance survives version validation and cannot substitute private URLs or a weaker license', () => {
  const source = { version: 1, track, originalAudioSha256: 'a'.repeat(64), edit: { startSeconds: 2, endSeconds: 7, fadeInSeconds: .12, fadeOutSeconds: .8 } };
  const meta = { id: '87a350d8-e7df-4202-9eca-47a7f23e9e8c', title: '剪辑版', kind: '曲库原曲', created: '2026-10-26T00:00:00.000Z', fingerprint: 'picture-plan', audioSha256: 'b'.repeat(64), librarySource: source };
  assert.deepEqual(validateAudioRevision(meta).librarySource, source);
  for (const mutate of [s => s.track.audioUrl = 'https://127.0.0.1/music.mp3', s => s.track.pageUrl = 'javascript:alert(1)',
    s => s.track.license.name = 'CC BY-NC', s => s.track.license.requiresAttribution = false, s => s.originalAudioSha256 = '',
    s => s.edit.endSeconds = 1]) {
    const changed = structuredClone(source); mutate(changed);
    assert.equal(validateLibraryAudioSource(changed), undefined); assert.equal(validateAudioRevision({ ...meta, librarySource: changed }), undefined);
  }
  assert.ok(libraryAttribution(track, source.edit).includes('Edited for picture: 2.000–7.000'));
});

test('style terms supplement the picture direction without leaking film names or discarding user wording', () => {
  const note = libraryStyleNote(track, '庄重，避免欢快。');
  assert.ok(note.startsWith('庄重，避免欢快。')); assert.match(note, /brass/); assert.ok(note.length <= 700);
  assert.equal(libraryStyleNote(track, note).split('[曲库曲风参考]').length, 2);
  assert.doesNotMatch(libraryStyleNote({ ...track, description: 'Solemn brass after 0:36, strings at 1:10 and natural ending.' }), /0:36|1:10/);
  const query = suggestLibraryQuery({ name: 'Secret Company Film', videoName: 'secret.mp4', summary: 'private plot', style: 'epic', musicProfile: { stylePrompt: 'dark military orchestra' } });
  assert.match(query, /military/); assert.doesNotMatch(query, /secret|private/i);
});

test('download binds canonical track and actual bytes, with tampering and cancellation rejected', async () => {
  const body = Buffer.from('ID3actual-music-bytes');
  const headers = { 'Content-Type': 'audio/mpeg', 'X-Music-Library-Track': encodeURIComponent(JSON.stringify(track)),
    'X-Music-Library-Sha256': createHash('sha256').update(body).digest('hex') };
  const downloaded = await readLibraryAudio(new Response(body, { headers }), new AbortController().signal);
  assert.deepEqual(downloaded.track, validateLibraryTrack(track)); assert.equal(downloaded.blob.size, body.length);
  await assert.rejects(readLibraryAudio(new Response(Buffer.from('changed'), { headers }), new AbortController().signal), /不完整/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(readLibraryAudio(new Response(body, { headers }), abort.signal), { name: 'AbortError' });
});

// Repeating pitched/percussive phrases with real dynamic contrast and an authored decay.
function phrasedMusic(seconds = 48, antiphase = false) {
  const b = new Pcm({ length: seconds * 8000, numberOfChannels: 2, sampleRate: 8000 });
  for (let n = 0; n < b.length; n++) {
    const t = n / 8000, beat = t % .5, phrase = Math.floor((t % 4) / .5);
    const note = [261.6256, 329.6276, 391.9954, 329.6276, 261.6256, 391.9954, 329.6276, 261.6256][phrase];
    const dynamic = t < 8 ? .3 : t < seconds * .6 ? .8 : .45;
    const tail = Math.min(1, Math.max(0, (seconds - t - .15) / 2));
    const value = dynamic * tail * (.24 * Math.sin(2 * Math.PI * note * t) + .12 * Math.sin(2 * Math.PI * 130.8128 * t)
      + .25 * Math.exp(-beat * 35) * Math.sin(2 * Math.PI * 75 * t));
    b.channels[0][n] = value; b.channels[1][n] = value * (antiphase ? -1 : .9);
  }
  return b;
}
const picture = duration => ({ duration, cues: [{ start: 0, end: duration * .3, energy: 25, emotion: '蓄势' },
  { start: duration * .3, end: duration * .75, energy: 85, emotion: '交战' }, { start: duration * .75, end: duration, energy: 35, emotion: '收束' }] });


/** Samples outside the declared overlaps must still be the original contiguous PCM. */
function assertOriginalSegmentPcm(source, output, plan) {
  for (let i = 0; i < plan.segments.length; i++) {
    const segment = plan.segments[i], next = plan.segments[i + 1], rate = source.sampleRate;
    const head = Math.round(Math.max(segment.overlapSeconds, i === 0 && segment.sourceStartSeconds ? .04 : 0) * rate);
    const tail = Math.round((next?.overlapSeconds ?? 0) * rate);
    const first = Math.round(segment.sourceStartSeconds * rate), last = Math.round(segment.sourceEndSeconds * rate);
    const at = Math.round(segment.outputStartSeconds * rate);
    assert.ok(last - first - head - tail > rate / 2);
    for (let c = 0; c < source.numberOfChannels; c++) {
      assert.deepEqual(output.channels[c].subarray(at + head, at + last - first - tail),
        source.channels[c].subarray(first + head, last - tail), `original-speed source segment ${i}, channel ${c}`);
    }
  }
}

test('automatic phrase edit keeps original-speed PCM and the actual ending near picture length', async () => {
  const source = phrasedMusic(), original = source.channels.map(x => x.slice());
  const { buffer, report } = await autoEditLibraryMusic(source, picture(24.123), { bpm: 120 });
  assert.equal(report.method, 'phrase-restructure'); assert.equal(report.internalSpliceCount, 1);
  assert.equal(buffer.length, Math.round(report.plan.renderDurationSeconds * 8000));
  assert.equal(report.plan.durationCorrectionSeconds, 0);
  assert.equal(report.outputDurationSeconds, buffer.duration);
  assert.equal(report.plan.outputDurationSeconds, buffer.duration);
  assert.equal(report.plan.videoDurationSeconds, 24.123);
  assert.ok(Math.abs(buffer.duration - 24.123) < 2);
  assert.notEqual(buffer.length, Math.round(24.123 * 8000));
  assertOriginalSegmentPcm(source, buffer, report.plan);
  assert.ok(report.plan.preservedOpening); assert.ok(report.sourceEndingIncluded);
  assert.ok(report.plan.sourceTailDecayed); assert.equal(report.plan.listeningVerified, false);
  assert.deepEqual(report.plan.pictureCues, picture(24.123).cues);
  assert.ok(report.plan.energyScore >= report.plan.baselineEnergyScore - .04);
  assert.ok(validateLibraryEditPlan(report.plan));
  for (let c = 0; c < 2; c++) {
    assert.deepEqual(source.channels[c], original[c]);
    assert.deepEqual(buffer.channels[c].subarray(0, 4000), original[c].subarray(0, 4000));
    assert.deepEqual(buffer.channels[c].subarray(-4000), original[c].subarray(-4000));
    assert.ok(buffer.channels[c].every(Number.isFinite));
  }
});

test('short music extends only with compatible measured repeats and retains the actual ending', async () => {
  const source = phrasedMusic(16, true), { buffer, report } = await autoEditLibraryMusic(source, picture(24.123), { bpm: 120 });
  assert.equal(report.method, 'loop-extension'); assert.ok(report.plan.joins.every(j => j.similarity >= .95));
  assert.equal(buffer.length, Math.round(report.plan.renderDurationSeconds * 8000));
  assert.equal(report.plan.durationCorrectionSeconds, 0);
  assert.equal(report.outputDurationSeconds, buffer.duration);
  assert.equal(report.plan.outputDurationSeconds, buffer.duration);
  assert.equal(report.plan.videoDurationSeconds, 24.123);
  assert.ok(Math.abs(buffer.duration - 24.123) < 2);
  assert.notEqual(buffer.length, Math.round(24.123 * 8000));
  assertOriginalSegmentPcm(source, buffer, report.plan);
  assert.ok(validateLibraryEditPlan(report.plan));
  assert.deepEqual(buffer.channels[1].subarray(-4000), source.channels[1].subarray(-4000));
  await assert.rejects(autoEditLibraryMusic(music(10), picture(20)), /短于视频|重复段/);
});

test('sub-two-second differences retain the complete decoded song instead of stretching or padding it', async () => {
  for (const seconds of [22.2, 24.3, 25.999]) {
    const source = phrasedMusic(seconds), before = source.channels.map(c => c.slice());
    const { buffer, report } = await autoEditLibraryMusic(source, picture(24.123), { bpm: 120, allowRetime: false });
    assert.equal(buffer.length, source.length);
    assert.equal(report.plan.durationCorrectionSeconds, 0);
    assert.equal(report.plan.videoDurationSeconds, 24.123);
    assert.ok(validateLibraryEditPlan(report.plan));
    assert.equal(report.plan.preservedOpening, true);
    assert.equal(report.sourceEndingIncluded, true);
    assert.equal(report.internalSpliceCount, 0);
    for (let c = 0; c < source.numberOfChannels; c++) {
      assert.deepEqual(buffer.channels[c], before[c]);
      assert.deepEqual(source.channels[c], before[c]);
    }
    assert.equal(validateLibraryEditPlan({ ...report.plan, videoDurationSeconds: buffer.duration + 2 }), undefined);
  }
});

test('only the explicit retiming compatibility option corrects the residual to exact picture length', async () => {
  const source = phrasedMusic(), original = source.channels.map(c => c.slice());
  const { buffer, report } = await autoEditLibraryMusic(source, picture(24.123), { bpm: 120, allowRetime: true });
  assert.equal(buffer.length, Math.round(24.123 * 8000));
  assert.ok(Math.abs(report.plan.durationCorrectionSeconds) > .01);
  assert.equal(report.plan.outputDurationSeconds, buffer.duration);
  assert.ok(validateLibraryEditPlan(report.plan));
  for (let c = 0; c < source.numberOfChannels; c++) {
    assert.deepEqual(source.channels[c], original[c]);
    assert.deepEqual(buffer.channels[c].subarray(-4000), original[c].subarray(-4000));
  }
});

test('source dynamics are bound to the picture guide and an edit cannot silently lose its saved plan', async () => {
  const p = picture(24.123), guide = { version: 1, sourceSha256: 'd'.repeat(64), videoDuration: p.duration, intervalSeconds: .25,
    points: Array.from({ length: Math.ceil(p.duration / .25) }, (_, i) => ({ time: i * .25, energy: i < 30 ? .1 : .9 })) };
  const result = await autoEditLibraryMusic(phrasedMusic(), { ...p, motionGuide: guide }, { bpm: 120 });
  assert.equal(result.report.plan.motionSourceSha256, guide.sourceSha256);
  const r = result.report, source = { version: 1, track, originalAudioSha256: 'e'.repeat(64),
    edit: { startSeconds: r.startSeconds, endSeconds: r.endSeconds, fadeInSeconds: r.fadeInSeconds, fadeOutSeconds: r.fadeOutSeconds, plan: r.plan } };
  assert.deepEqual(validateLibraryAudioSource(JSON.parse(JSON.stringify(source))), source);
  assert.match(libraryAttribution(track, source.edit), /Source segments/);
  for (const change of [p => p.segments[0].sourceEndSeconds = 900, p => p.outputDurationSeconds = 5,
    p => p.segments[1].outputStartSeconds += 1, p => p.listeningVerified = true]) {
    const changed = structuredClone(source); change(changed.edit.plan); assert.equal(validateLibraryAudioSource(changed), undefined);
  }
});

test('automatic analysis handles aperiodic music conservatively and honors cancellation', async () => {
  const source = music(12), result = await autoEditLibraryMusic(source, picture(6));
  assert.equal(result.report.method, 'continuous-excerpt'); assert.equal(result.report.internalSpliceCount, 0);
  assert.equal(result.buffer.length, 48000); assert.ok(result.report.plan.warnings.length);
  const controller = new AbortController();
  await assert.rejects(autoEditLibraryMusic(phrasedMusic(), picture(24.123), { signal: controller.signal,
    onProgress: phase => { if (phase.includes('画面')) controller.abort(); } }), { name: 'AbortError' });
});

test('long library edits retain more than 30 picture cues and validate late segment positions', async () => {
  const source = music(204), before = source.channels.map(channel => channel.slice());
  const target = { duration: 204, cues: Array.from({ length: 68 }, (_, i) => ({ start: i * 3, end: (i + 1) * 3,
    energy: i % 2 ? 80 : 30, emotion: `完整段落 ${i + 1}` })) };
  const { buffer, report } = await autoEditLibraryMusic(source, target);
  assert.equal(buffer.length, 204 * 8000);
  assert.deepEqual(report.plan.pictureCues, target.cues);
  assert.ok(validateLibraryEditPlan(JSON.parse(JSON.stringify(report.plan))));
  const legacy = structuredClone(report.plan); delete legacy.videoDurationSeconds;
  assert.ok(validateLibraryEditPlan(legacy), 'historical exact-duration plans remain valid');
  for (let channel = 0; channel < source.numberOfChannels; channel++) {
    assert.deepEqual(source.channels[channel], before[channel]);
    assert.deepEqual(buffer.channels[channel], before[channel]);
  }

  const latePlan = { ...report.plan, method: 'phrase-restructure', segments: [
    { sourceStartSeconds: 0, sourceEndSeconds: 190, outputStartSeconds: 0, overlapSeconds: 0, role: 'opening' },
    { sourceStartSeconds: 190, sourceEndSeconds: 204, outputStartSeconds: 190, overlapSeconds: 0, role: 'ending' },
  ], joins: [{ outputSeconds: 190, sourceFromSeconds: 190, sourceToSeconds: 190, similarity: 1, beatErrorSeconds: 0 }] };
  assert.ok(validateLibraryEditPlan(latePlan));
  for (const change of [plan => { plan.segments[1].outputStartSeconds += .5; }, plan => { plan.segments[1].outputStartSeconds = Infinity; },
    plan => { plan.pictureCues[50].end = 205; }, plan => { plan.pictureCues[50].energy = NaN; }]) {
    const invalid = structuredClone(latePlan); change(invalid); assert.equal(validateLibraryEditPlan(invalid), undefined);
  }
  const invalidPicture = structuredClone(target); invalidPicture.cues[50].start = -1;
  await assert.rejects(autoEditLibraryMusic(source, invalidPicture), /段落数据无效/);
});
