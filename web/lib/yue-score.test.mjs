import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { buildYueScore } from './yue-score.ts';
import { buildNarrativeArrangement } from './narrative-arrangement.ts';
import { SCORE_PRESETS } from './score-engine.ts';

const input = { duration: 24, bpm: 96, style: 'epic', seed: 42, intensity: 65,
  fadeIn: 0.6, fadeOut: 2, hitPoints: [6, 12, 18],
  cues: [{start:0,end:6,energy:26},{start:6,end:12,energy:52},{start:12,end:18,energy:87},{start:18,end:24,energy:34}],
};

// Read the emitted instrumental voice, including ties, rather than asserting
// against the scheduling implementation that produced it.
function instrumentalNotes(abc) {
  const notes = [];
  const nativeToBase = 32 / Number(/^L:1\/(\d+)$/m.exec(abc)[1]);
  let cursor = 0;
  for (const match of abc.matchAll(/V: Ins\n(?:M:[^\n]+\n)?([^\n]+)\n/g)) {
    const accidentals = new Map();
    for (const token of match[1].matchAll(/([=^_]?[A-Ga-g][,']*|z)(\d*)(-?)/g)) {
      const duration = Number(token[2] || 1) * nativeToBase, name = token[1];
      if (name !== 'z') {
        const letter = name.match(/[A-Ga-g]/)[0], key = letter.toUpperCase();
        const accidental = name[0] === '^' ? 1 : name[0] === '_' ? -1 : name[0] === '=' ? 0 : accidentals.get(key) || 0;
        if (/^[=^_]/.test(name)) accidentals.set(key, accidental);
        const pitch = { C: 60, D: 62, E: 64, F: 65, G: 67, A: 69, B: 71 }[key] + accidental
          + (letter === letter.toLowerCase() ? 12 : 0) + (name.match(/'/g) || []).length * 12 - (name.match(/,/g) || []).length * 12;
        const previous = notes.at(-1);
        if (previous?.tied && previous.pitch === pitch && previous.tick + previous.duration === cursor) {
          previous.duration += duration; previous.tied = Boolean(token[3]);
        } else notes.push({ tick: cursor, duration, pitch, tied: Boolean(token[3]) });
      }
      cursor += duration;
    }
  }
  return notes;
}

const guidedInput = {
  ...input, bpm: 100, duration: 49.782993,
  cues: [{ start: 0, end: 49.782993, energy: 70 }],
  hitPoints: [6.25, 7.75, 9.83, 13.83, 14.75, 15.33, 16.08, 18.33, 18.83, 19.5, 20.33,
    21.75, 22.25, 22.75, 23.5, 23.92, 25.33, 25.95, 27, 28.25, 29.5, 31.25, 32.5, 33,
    33.5, 35.5, 35.92, 37.25, 38.08, 38.5, 38.92, 39.25, 42.58, 43.25],
  motionGuide: { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: 49.782993,
    intervalSeconds: 0.25, points: Array.from({ length: 200 }, (_, i) => ({ time: i * 0.25, energy: 0.75 })) },
};

test('isolated picture accents do not drift to the next sparse phrase when there is musical room', () => {
  const score = buildYueScore({ ...input, style: 'guofeng', bpm: 97, duration: 24, hitPoints: [1.75, 11.667],
    cues: [{ start: 0, end: 24, energy: 35 }], motionGuide: { version: 1, sourceSha256: 'a'.repeat(64),
      videoDuration: 24, intervalSeconds: 0.25, points: Array.from({ length: 96 }, (_, i) => ({ time: i / 4, energy: 0.2 })) } });
  assert.ok(score.report.hitPoints.every(hit => Math.abs(hit.errorSeconds) <= score.report.timeGridSeconds / 2 + 1e-8));
  assert.ok(instrumentalNotes(score.abc).every(note => note.duration >= 4));
});

test('dense picture accents retain phrase notes without inserting short high-octave fragments', () => {
  const score = buildYueScore(guidedInput), notes = instrumentalNotes(score.abc);
  assert.ok(notes.length > 20, 'The score must still contain a developed instrumental line.');
  assert.equal(notes.filter(note => note.duration * score.report.timeGridSeconds <= 0.15 + 1e-8).length, 0,
    'Picture accents must not clip a sustained melody into 75–150 ms fragments.');
  assert.equal(notes.slice(1).filter((note, i) => Math.abs(note.pitch - notes[i].pitch) >= 12).length, 0,
    'Accents must not force repeated octave jumps out of the melodic register.');
  assert.equal(score.report.hitPoints.length, guidedInput.hitPoints.length);
  for (const hit of score.report.hitPoints) {
    assert.ok(notes.some(note => Math.abs(note.tick * score.report.timeGridSeconds - hit.encodedSeconds) < 1e-7));
    assert.ok(Math.abs(hit.errorSeconds - (hit.encodedSeconds - hit.requestedSeconds)) < 1e-7);
  }
  assert.ok(score.report.hitPoints.some(hit => Math.abs(hit.errorSeconds) > score.report.timeGridSeconds / 2),
    'The report must expose musical onset snapping instead of claiming exact picture alignment.');
  assert.ok(score.report.limitations.some(text => /重音.*旋律起音/.test(text)));
});

test('motion density selects a playable beat subdivision instead of uneven arbitrary bar divisions', () => {
  const score = buildYueScore({ ...guidedInput, hitPoints: [] });
  const notes = instrumentalNotes(score.abc);
  // The deliberately placed final tonic may use the precise ending grid.
  for (const note of notes.slice(0, -1)) assert.equal(note.tick % 4, 0);
  assert.ok(Math.abs(score.report.nominalDurationSeconds - guidedInput.duration) <= score.report.endingToleranceSeconds);
});

test('produces a deterministic instrumental score with honest picture-hit and final timing errors', () => {
  const score = buildYueScore(input);
  assert.deepEqual(buildYueScore(input), score);
  assert.ok(Math.abs(score.report.nominalDurationSeconds - 24) <= score.report.endingToleranceSeconds);
  assert.equal(score.report.hitPoints.length, 3);
  const onsets = instrumentalNotes(score.abc).map(note => note.tick * score.report.timeGridSeconds);
  for (const hit of score.report.hitPoints) {
    assert.ok(onsets.some(time => Math.abs(time - hit.encodedSeconds) < 1e-7));
    assert.ok(Math.abs(hit.errorSeconds) <= 60 / score.report.effectiveBpm);
    assert.ok(Math.abs(hit.errorSeconds - (hit.encodedSeconds - hit.requestedSeconds)) < 1e-7);
  }
  const music = score.abc.split('K:C\n')[1];
  for (const block of music.split('V: Vocal\n').slice(1)) {
    const vocal = block.split('V: Ins\n')[0].replace(/"[^"]*"/g, '').replace(/^M:.*$/gm, '');
    assert.doesNotMatch(vocal, /[A-Ga-g]/, 'Vocal must contain rests only');
  }
  assert.match(score.abc, /% outro/);
  assert.ok(score.report.limitations.length > 0);
});

test('keeps fractional films and short clips within the same time grid without adding full bars', () => {
  for (const duration of [1, 2.5, 6, 14, 23.4, 179.99, 180]) {
    for (const bpm of [40, 96, 180]) {
      const score = buildYueScore({...input, duration, bpm, hitPoints:[duration/3,2*duration/3]});
      assert.ok(Math.abs(score.report.nominalDurationSeconds - duration) <= score.report.endingToleranceSeconds + 1e-9);
      assert.equal(score.report.targetDurationSeconds, duration);
      assert.equal(score.report.hitPoints.length, 2);
    }
  }
});

test('rejects invalid film lengths and keeps a complete score beyond the former three-minute cap', () => {
  for (const duration of [0, -1, NaN, Infinity]) assert.throws(() => buildYueScore({...input,duration}));
  const full=buildYueScore({...input,duration:300,cues:[{start:0,end:300,energy:65}],hitPoints:[280]});
  assert.equal(full.report.targetDurationSeconds,300);
  assert.ok(Math.abs(full.report.nominalDurationSeconds-300)<=full.report.endingToleranceSeconds);
  assert.equal(full.report.hitPoints[0].requestedSeconds,280);
});

test('native chorus follows the picture climax rather than the middle of the film', () => {
  const make=energies=>buildYueScore({...input,duration:24,bpm:120,hitPoints:[],cues:energies.map((energy,i)=>({start:i*6,end:(i+1)*6,energy}))});
  const sectionTimes=abc=>{
    let bars=0;const times={};
    for(const line of abc.split('\n')){
      if(line.startsWith('% '))times[line.slice(2)]=bars*2;
      if(/^"[^"]+"z/.test(line))bars++;
    }
    return times;
  };
  assert.equal(sectionTimes(make([20,95,40,20]).abc).chorus,6);
  assert.equal(sectionTimes(make([20,40,95,20]).abc).chorus,12);
  assert.equal(sectionTimes(make([20,95,40,20]).abc).outro,18);
});

test('measured reference texture changes actual ABC while picture timing and requested accents stay fixed', () => {
  const original = buildYueScore(input);
  const sparse = buildYueScore({ ...input, styleReference: { brightness: 'warm', rhythmicDensity: 'sparse', dynamicRangeDb: 14 } });
  const dense = buildYueScore({ ...input, styleReference: { brightness: 'bright', rhythmicDensity: 'dense', dynamicRangeDb: 14 } });
  assert.notEqual(sparse.abc, original.abc);
  assert.notEqual(dense.abc, sparse.abc);
  for (const result of [sparse, dense]) {
    assert.deepEqual(result.report.hitPoints.map(hit => hit.requestedSeconds), input.hitPoints);
    const onsets = instrumentalNotes(result.abc).map(note => note.tick * result.report.timeGridSeconds);
    for (const hit of result.report.hitPoints) assert.ok(onsets.some(time => Math.abs(time - hit.encodedSeconds) < 1e-7));
    assert.equal(result.report.nominalDurationSeconds, original.report.nominalDurationSeconds);
    assert.equal(result.report.effectiveBpm, original.report.effectiveBpm);
    assert.match(result.abc, /% outro/);
    assert.ok(result.report.limitations.some(line => line.includes('画面拍速、片长、重音与终止位置优先')));
    const vocal = abc => abc.split('V: Vocal\n').slice(1).map(block => block.split('V: Ins\n')[0]);
    assert.deepEqual(vocal(result.abc), vocal(original.abc), 'Harmony and meter are not copied from the reference.');
  }
  assert.deepEqual(buildYueScore({ ...input, styleReference: { brightness: 'balanced', rhythmicDensity: 'moderate', dynamicRangeDb: 14 } }).abc, original.abc);
});

test('malformed reference fields cannot produce invalid native score data', () => {
  assert.throws(() => buildYueScore({ ...input, styleReference: { brightness: 'instrument', rhythmicDensity: 'sparse', dynamicRangeDb: 12 } }), /特征无效/);
  assert.throws(() => buildYueScore({ ...input, styleReference: { brightness: 'warm', rhythmicDensity: 'sparse', dynamicRangeDb: NaN } }), /特征无效/);
});

// Frozen before the notation-only fix. Hashes describe sounding note pitch,
// onset, duration and articulation on the original 1/32 grid, not ABC spelling.
const MELODY_BEFORE_FIX = {
  epic: ['a54a7903aea972ec89852f8d6709afd9f4876bff77168ff894120a7588a44efb', '4c0603da88cc9873365a688e5a86e294e450abfdc21506682a9d6d1bda0c650a', 'ac7598508d77cfe09e59dd2746eab04da12a678922e441bb9b4ce0801e682da5', '9af6d85a00d6ccb17e0279914973cfabf0248a0cb6628496b225e403b0a44981', 'b8d0f3af24667376119c87bfa5b08a73f2838e76ee55506139dba603a16767a0'],
  ambient: ['a54a7903aea972ec89852f8d6709afd9f4876bff77168ff894120a7588a44efb', '6d907dc0bda46fd15dcfadf356283ed9a2edb78be3cd02f22a7ae81528bc5f8e', '0c03ad4f4bf9e677d86714f3a3f73ec4df77f3280362dc29fbe6428048062607', 'ab5aea6f1ef871fb403210a048dc7455f2ff283e5ffbc63ba675107dad82cc60', '8223f92360f328eac0479d0f2198005ae1c7cad257aad82ec0f2559acb754d09'],
  tension: ['a54a7903aea972ec89852f8d6709afd9f4876bff77168ff894120a7588a44efb', '4c0603da88cc9873365a688e5a86e294e450abfdc21506682a9d6d1bda0c650a', 'ab0465e4303dd18b52350fe7918d418167be0c24fe74f38bbecc74a1d2b71a95', '1036a9ddceba957df51b4171dd795ff35d853e2e63a9240bb22b87053dc55c67', '18f54702b25e1f3962177e1fdb600a10b4a44347bff1e108de4dbe4358b51851'],
  guofeng: ['a54a7903aea972ec89852f8d6709afd9f4876bff77168ff894120a7588a44efb', '32a64a91913316775af0c19200fb77787e3134fa98c9309dad610f4194f7d52c', '6d0909b5ee63751348319b37853e6e73ecc94e812efb100942b11039ff99a90c', '59f4ff322bb472c23fe3a92ec42e4749359e3b8d31de84c2ebc6a17bc8420909', 'a4e49ec4c126a796d50f7fcdbc68b11557b953b7d22dc0d62444471cf830ab5d'],
  emotional: ['b7c5434fb93d6bedd47b0bb4b702ec289d9febf79825c02cc83d1445043d983d', '690a86cf40d3fe3fa93c34609b8145f2766f1d32163bd084ae3996e2c4bdb289', 'd12ec58b99325b799ef79912ba2650ab57fca873319c5156a3ebc218b86dd4cd', '3a20f92b8b55d6580fd3e936c1a4b851924a81a33608c1797e0eebd161a22722', '7776ae170a03035b59cc5151a0c98bad36ceff5bfa4a50802ca38fafe40f0cfe'],
  electronic: ['a54a7903aea972ec89852f8d6709afd9f4876bff77168ff894120a7588a44efb', '4c0603da88cc9873365a688e5a86e294e450abfdc21506682a9d6d1bda0c650a', '3a855e0bbdc369b2de45e9b4a10a10dc2405359b2bab92d7a90264f77bc8d5b0', '0ebe330464aa06fc17ffe2a94ef17d2ee08d631d09b50656a303f02971fcd766', '0d5f4b5ab107ff5a2579c4f0d5879a173a899542c07259e4f8d7a2e2ee8c7d6b'],
};

test('standard native notation preserves all 30 original melodies, phrase timing and duration', () => {
  const durations = [1, 3.5, 24, 49.78, 180];
  const legalLengths = new Set([1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48]);
  for (const [style, expectedHashes] of Object.entries(MELODY_BEFORE_FIX)) for (const [index, duration] of durations.entries()) {
    const score = buildYueScore({ duration, bpm: 96, style, seed: 4242, intensity: 55, cues: [], hitPoints: [] });
    const emittedUnit = Number(/^L:1\/(\d+)$/m.exec(score.abc)[1]);
    assert.ok([32, 64, 128].includes(emittedUnit));
    for (const match of score.abc.matchAll(/^M:\d+\/(\d+)$/gm)) assert.equal(emittedUnit % (4 * Number(match[1])), 0, `${style} ${duration}: native subbeat grid`);
    for (const match of score.abc.matchAll(/V: (?:Ins|Vocal)\n(?:M:[^\n]+\n)?([^\n]+)\n/g)) {
      const music = match[1].replace(/"[^"]*"/g, '');
      for (const token of music.matchAll(/(?:[=^_]?[A-Ga-g][,']*|z)(\d*)/g)) assert.ok(legalLengths.has(Number(token[1] || 1)));
    }
    const notes = instrumentalNotes(score.abc);
    assert.equal(createHash('sha256').update(JSON.stringify(notes)).digest('hex'), expectedHashes[index], `${style} ${duration}: musical events changed`);
    const last = notes.at(-1);
    assert.ok((last.tick + last.duration) * score.report.timeGridSeconds <= score.report.nominalDurationSeconds + 1e-9);
    assert.ok(Math.abs(score.report.nominalDurationSeconds - duration) <= score.report.endingToleranceSeconds + 1e-9);
  }
});

test('native L stays 1/32 by extending only the final rest', () => {
  for (const [duration, bpm, denominator] of [[8, 96, 32], [24, 96, 32], [24, 120, 32], [25, 96, 32]]) {
    const result = buildYueScore({ ...input, duration, bpm, hitPoints: [] });
    assert.match(result.abc, new RegExp(`^L:1/${denominator}$`, 'm'));
    assert.ok(Math.abs(result.report.nominalDurationSeconds - duration) <= result.report.endingToleranceSeconds + 1e-9);
    assert.equal(result.report.targetDurationSeconds, duration);
  }
});

test('explicit standard and optional narrative metadata preserve pre-narrative ABC byte for byte', () => {
  const p = { duration: 12, bpm: 120, style: 'epic', seed: 1234, intensity: 60, fadeIn: .05, fadeOut: .4, hitPoints: [4, 8],
    cues: [{ id: 'A01', start: 0, end: 12, label: 'baseline', emotion: 'neutral', energy: 60, description: 'baseline' }],
    motionGuide: { version: 1, sourceSha256: 'a'.repeat(64), videoDuration: 12, intervalSeconds: .25,
      points: Array.from({ length: 48 }, (_, i) => ({ time: i * .25, energy: .65 })) } };
  const original = buildYueScore(p).abc;
  assert.equal(createHash('sha256').update(original).digest('hex'), 'bf341ae379e3a7b75ec4001ff6d530d25450b4e643bd063b442bc24ebe00469f');
  assert.equal(buildYueScore({ ...p, scoringMode: 'standard' }).abc, original);
  assert.equal(buildYueScore({ ...p, cues: p.cues.map(cue => ({ ...cue, narrative: { mood: 'joyful', tension: 90, transition: 'sudden' } })) }).abc, original);
});

test('same motion and energy with different moods encode different actual pitches, gates and harmony', () => {
  const results = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'].map(mood => buildYueScore({ ...input, bpm: 120, hitPoints: [], scoringMode: 'narrative', cues: [{ start: 0, end: 24, energy: 70, narrative: { mood, tension: 60, transition: 'gradual' } }] }));
  const notes = results.map(score => instrumentalNotes(score.abc));
  assert.equal(new Set(notes.map(line => JSON.stringify(line))).size, 8);
  assert.ok(notes[0].some(note => note.pitch % 12 === 6), 'joy includes the major third of the same D tonic');
  assert.ok(notes[3].some(note => note.pitch < 62), 'sad treatment descends below the theme root');
  assert.ok(notes[1].length < notes[0].length, 'suspense holds fewer notes despite the same energy');
  assert.notDeepEqual(notes[0].map(n => n.duration), notes[1].map(n => n.duration));
  for (const [index, result] of results.entries()) {
    assert.equal(result.report.effectiveBpm, 120);
    assert.equal(result.report.nominalDurationSeconds, 24);
    assert.equal(notes[index].at(-1).pitch, 62);
    const qualities = new Set(['', 'm', 'dim', 'aug', '7', 'maj7', 'm7', 'dim7', 'm7b5', 'sus4', 'sus2', '6', 'm6', '7sus4', 'm(maj7)']);
    for (const chord of result.abc.matchAll(/"([A-G][#b]?)([^"/]*)/g)) assert.ok(qualities.has(chord[2]), `native chord grammar: ${chord[0]}`);
  }
});

test('narrative final section begins at the real final bar, not the start of a long last emotional cue', () => {
  const result = buildYueScore({ ...input, bpm: 120, scoringMode: 'narrative', cues: [
    { start: 0, end: 9, energy: 70, narrative: { mood: 'joyful', tension: 40, transition: 'gradual' } },
    { start: 9, end: 24, energy: 70, narrative: { mood: 'suspenseful', tension: 80, transition: 'gradual' } },
  ] });
  const before = result.abc.split('% outro')[0], musicalBars = [...before.matchAll(/V: Ins\n/g)].length;
  assert.equal(musicalBars, 11, '24s at 120 BPM has its last two-second bar at 22s');
  assert.ok(result.abc.includes('"Dsus2"') || result.abc.includes('"Dsus4"'));
  assert.ok(result.report.limitations.some(line => line.includes('暗色降二邻音')));
});

test('arranged narrative ABC retains the canonical long tonic instead of dropping it before an old one-second ending', () => {
  const p = { ...input, bpm: 120, scoringMode: 'narrative', hitPoints: [], cues: [
    { start: 0, end: 16, energy: 70, narrative: { mood: 'heroic', tension: 60, transition: 'gradual', arrangement: { style: 'martial', lead: 'plucked', groove: 'half-time', articulation: 'short' } } },
    { start: 16, end: 24, energy: 30, narrative: { mood: 'resolved', tension: 10, transition: 'gradual', arrangement: { style: 'resolving', lead: 'wind', groove: 'suspended', articulation: 'sustained' } } },
  ] };
  const canonical = buildNarrativeArrangement(p, SCORE_PRESETS.epic).notes.find(note => note.cadence);
  const score = buildYueScore(p), ending = instrumentalNotes(score.abc).at(-1);
  assert.equal(canonical.at, 20);
  assert.equal(ending.pitch, canonical.midi);
  assert.ok(Math.abs(ending.tick * score.report.timeGridSeconds - canonical.at) <= score.report.timeGridSeconds / 2);
  assert.ok(Math.abs(ending.duration * score.report.timeGridSeconds - canonical.duration) <= score.report.timeGridSeconds / 2);
  assert.ok(ending.duration * score.report.timeGridSeconds >= 3.8, 'the long existing final phrase must not become a silent gap plus a new short tonic');
});

test('sub-grid narrative ending still encodes a bounded final tonic and reports the approximation', () => {
  const duration = 12.0000001;
  const score = buildYueScore({ ...input, duration, bpm: 100, hitPoints: [], scoringMode: 'narrative', cues: [
    { start: 0, end: 12, energy: 70, narrative: { mood: 'heroic', tension: 70, transition: 'gradual' } },
    { start: 12, end: duration, energy: 30, narrative: { mood: 'resolved', tension: 10, transition: 'gradual', arrangement: { style: 'resolving', lead: 'wind', groove: 'suspended', articulation: 'sustained' } } },
  ] });
  const ending = instrumentalNotes(score.abc).at(-1);
  assert.equal(ending.pitch, 62);
  assert.ok((ending.tick + ending.duration) * score.report.timeGridSeconds <= duration);
  assert.ok(score.report.limitations.some(line => line.includes('最后一个可表示的网格')));
});
