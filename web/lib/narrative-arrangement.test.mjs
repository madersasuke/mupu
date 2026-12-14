import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildNarrativeArrangement, isNarrativeMood, validateNarrativeCueSpec, validateNarrativeArrangementSpec, narrativeCueTimeline, narrativeTreatment,
  describeNarrativeArrangement, narrativeArrangementTreatment, NARRATIVE_ARRANGEMENT_STYLES, NARRATIVE_LEADS, NARRATIVE_GROOVES, NARRATIVE_ARTICULATIONS } from './narrative-arrangement.ts';
import { SCORE_PRESETS } from './score-engine.ts';

const moods = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'];
const guide = energy => ({ version: 1, sourceSha256: 'a'.repeat(64), videoDuration: 24, intervalSeconds: .25, points: Array.from({ length: 96 }, (_, i) => ({ time: i / 4, energy })) });
const cue = (mood, start = 0, end = 24, transition = 'gradual') => ({ start, end, energy: 70, narrative: { mood, tension: 60, transition } });
const options = mood => ({ duration: 24, bpm: 120, seed: 1234, intensity: 65, cues: [cue(mood)], motionGuide: guide(.75) });
const plan = mood => buildNarrativeArrangement(options(mood), SCORE_PRESETS.epic);

test('strict narrative data validator clones legal values and rejects accessors/extra fields/nonfinite tension', () => {
  assert.equal(validateNarrativeCueSpec(undefined), undefined);
  for (const mood of moods) { assert.ok(isNarrativeMood(mood)); const source = { mood, tension: 50, transition: 'gradual' }; assert.deepEqual(validateNarrativeCueSpec(source), source); assert.notEqual(validateNarrativeCueSpec(source), source); }
  for (const value of [null, [], {}, { mood: 'angry', tension: 50, transition: 'gradual' }, { mood: 'joyful', tension: NaN, transition: 'gradual' }, { mood: 'calm', tension: -1, transition: 'gradual' }, { mood: 'calm', tension: 101, transition: 'gradual' }, { mood: 'calm', tension: 50, transition: 'cut' }, { mood: 'calm', tension: 50, transition: 'gradual', injected: true }]) assert.throws(() => validateNarrativeCueSpec(value));
  let reads = 0;
  assert.throws(() => validateNarrativeCueSpec({ get mood() { reads++; return 'calm'; }, tension: 50, transition: 'gradual' }));
  assert.equal(reads, 0);
});

test('equal energy and source motion produce eight actual arrangements, not eight loudness labels', () => {
  const signatures = new Set(moods.map(mood => { const p = plan(mood); return JSON.stringify([p.notes.map(n => [n.at, n.duration, n.midi]), p.harmonies.map(h => h.notes)]); }));
  assert.equal(signatures.size, 8);
  const joy = plan('joyful'), suspense = plan('suspenseful'), heroic = plan('heroic'), sad = plan('sad');
  assert.ok(joy.notes.some(n => n.midi % 12 === 6), 'D-center joy uses a major third, regardless of epic preset global mood');
  assert.ok(sad.notes.some(n => n.midi < 62), 'sadness changes melodic contour instead of merely lowering a master gain');
  assert.ok(suspense.harmonies.every(h => h.bassMidi === 38), 'suspense retains the tonic pedal under high motion');
  assert.ok(suspense.notes.length < joy.notes.length);
  assert.ok(Math.max(...heroic.pulses.map(p => p.strength)) > Math.max(...suspense.pulses.map(p => p.strength)) * 3);
  assert.ok(heroic.notes.some(n => n.midi - 62 >= 9), 'heroic treatment actually expands the theme intervals');
  assert.ok(joy.notes.some(n => !n.cadence && n.duration < .3), 'joy is played as detached notes');
});

test('continuous measured dynamics modulate density without turning suspense into heroic', () => {
  const low = buildNarrativeArrangement({ ...options('suspenseful'), motionGuide: guide(.05) }, SCORE_PRESETS.epic);
  const high = buildNarrativeArrangement({ ...options('suspenseful'), motionGuide: guide(1) }, SCORE_PRESETS.epic);
  assert.ok(high.notes.length > low.notes.length);
  assert.ok(high.notes.filter(n => !n.cadence).every(n => n.mood === 'suspenseful'));
  assert.ok(high.pulses.every(p => p.dark && p.strength < .2));
  assert.ok(high.harmonies.every(h => h.bassMidi === 38));
});

test('one motif and tonic persist across cues and equivalent cue splits do not restart the theme', () => {
  const whole = plan('neutral');
  const split = buildNarrativeArrangement({ ...options('neutral'), cues: [cue('neutral', 0, 5), cue('neutral', 5, 11), cue('neutral', 11, 24)] }, SCORE_PRESETS.epic);
  assert.deepEqual(split.notes, whole.notes);
  const sequence = buildNarrativeArrangement({ ...options('neutral'), cues: [cue('joyful', 0, 5), cue('suspenseful', 5, 9), cue('heroic', 9, 19), cue('resolved', 19, 24)] }, SCORE_PRESETS.emotional);
  assert.equal(sequence.tonicMidi, 65);
  assert.equal(sequence.bpm, 120);
  assert.deepEqual(sequence.motif, whole.motif);
  assert.ok(sequence.notes.every(n => n.at >= 0 && n.duration > 0 && n.at + n.duration <= 24));
  assert.deepEqual(sequence.notes.filter(n => n.cadence).map(n => [n.at, n.midi]), [[23, 65]]);
  assert.ok(sequence.harmonies.some(h => h.at === 5), 'a turn can change harmony on the original beat inside a bar');
});

test('gradual turns smooth texture across a bar; sudden turns change treatment on the same beat without resetting phase', () => {
  const create = transition => buildNarrativeArrangement({ ...options('neutral'), cues: [cue('joyful', 0, 4), cue('suspenseful', 4, 24, transition)] }, SCORE_PRESETS.epic);
  const gradual = create('gradual'), sudden = create('sudden');
  const g = gradual.harmonies.find(h => h.at === 4), s = sudden.harmonies.find(h => h.at === 4);
  assert.ok(g.performance.brightness > s.performance.brightness * 2);
  assert.ok(gradual.harmonies.find(h => h.at === 6).performance.brightness < g.performance.brightness);
  assert.ok(gradual.notes.every(n => Number.isInteger(n.midi)), 'voice-leading must never interpolate pitches into a glissando');
  for (const p of [gradual, sudden]) assert.ok(p.notes.every(n => Number.isInteger(n.at / .25)), 'the original half-beat phase survives both turn types');
  assert.deepEqual(gradual.notes.filter(n => n.at >= 6).map(n => n.at), sudden.notes.filter(n => n.at >= 6).map(n => n.at));
});

test('resolved middle passages remain musical; only the real film ending has a tonic cadence', () => {
  const p = buildNarrativeArrangement({ ...options('neutral'), cues: [cue('heroic', 0, 6), cue('resolved', 6, 14), cue('joyful', 14, 24)] }, SCORE_PRESETS.epic);
  assert.ok(p.notes.some(n => n.at >= 8 && n.at < 14 && !n.cadence));
  assert.ok(p.notes.some(n => n.at >= 14 && n.mood === 'joyful'));
  assert.equal(p.notes.filter(n => n.cadence).length, 1);
  for (const mood of moods) assert.ok(narrativeTreatment(mood).length > 8);
});

test('compact timeline preserves every mood, tension and transition, including late short cues', () => {
  const cues = moods.map((mood, i) => cue(mood, i * 3, (i + 1) * 3, i % 2 ? 'sudden' : 'gradual'));
  const text = narrativeCueTimeline({ duration: 24, cues }, true);
  for (const mood of moods) assert.ok(text.includes(mood));
  assert.ok(text.includes('21-24s neutral tension60 sudden'));
  assert.ok(!text.includes('climax'));
});

const arrangementSpec = (changes = {}) => ({ style: 'martial', lead: 'plucked', groove: 'driving', articulation: 'short', ...changes });
const arranged = (changes = {}, cueChanges = {}) => buildNarrativeArrangement({ ...options('heroic'), cues: [{ ...cue('heroic'), ...cueChanges,
  narrative: { ...cue('heroic').narrative, arrangement: arrangementSpec(changes), ...cueChanges.narrative } }] }, SCORE_PRESETS.guofeng);

test('optional arrangement validates all four exact enums, clones data and preserves legacy three-field cues', () => {
  assert.equal(validateNarrativeArrangementSpec(undefined), undefined);
  const legacy = { mood: 'calm', tension: 30, transition: 'gradual' };
  assert.deepEqual(validateNarrativeCueSpec(legacy), legacy);
  for (const [key, values] of Object.entries({ style: NARRATIVE_ARRANGEMENT_STYLES, lead: NARRATIVE_LEADS, groove: NARRATIVE_GROOVES, articulation: NARRATIVE_ARTICULATIONS })) for (const value of values) assert.equal(validateNarrativeArrangementSpec(arrangementSpec({ [key]: value }))[key], value);
  for (const key of ['style', 'lead', 'groove', 'articulation']) {
    const absent = arrangementSpec(); delete absent[key];
    assert.throws(() => validateNarrativeArrangementSpec(absent));
    assert.throws(() => validateNarrativeArrangementSpec(arrangementSpec({ [key]: 'invented' })));
  }
  for (const value of [null, [], { ...arrangementSpec(), surprise: 'field' }, { ...arrangementSpec(), [Symbol('unknown')]: true }]) assert.throws(() => validateNarrativeArrangementSpec(value));
  let reads = 0;
  assert.throws(() => validateNarrativeArrangementSpec({ ...arrangementSpec(), get lead() { reads++; return 'wind'; } }));
  assert.equal(reads, 0);
  const input = { ...legacy, arrangement: arrangementSpec() }, parsed = validateNarrativeCueSpec(input);
  assert.deepEqual(parsed, input); assert.notEqual(parsed.arrangement, input.arrangement);
  assert.throws(() => validateNarrativeCueSpec({ ...legacy, arrangement: { ...arrangementSpec(), unknown: 1 } }));
});

test('half-time creates fewer, heavier downbeats and the actual beat-three backbeat at unchanged tempo', () => {
  const driving = arranged(), half = arranged({ groove: 'half-time' });
  const opening = p => p.pulses.filter(pulse => pulse.at < 2);
  assert.deepEqual(opening(half).map(p => [p.at, p.kind]), [[0, 'kick'], [1, 'snare']]);
  assert.equal(opening(driving).filter(p => p.kind === 'kick').length, 4);
  assert.ok(opening(half)[0].strength > opening(driving)[0].strength);
  assert.equal(opening(half)[0].accent, 'heavy');
  assert.equal(half.bpm, driving.bpm); assert.equal(half.tonicMidi, driving.tonicMidi); assert.deepEqual(half.motif, driving.motif);
});

test('same mood can drive short plucks or longer bowed/wind lines through real note and role events', () => {
  const plucked = arranged(), bowed = arranged({ style: 'lyrical', lead: 'bowed', groove: 'flowing', articulation: 'sustained' });
  const wind = arranged({ style: 'lyrical', lead: 'wind', groove: 'flowing', articulation: 'sustained' });
  assert.ok(plucked.notes.filter(n => !n.cadence).every(n => n.lead === 'plucked' && n.duration < .4));
  assert.ok(bowed.notes.filter(n => !n.cadence).some(n => n.duration >= 1.9 && n.lead === 'bowed'));
  assert.ok(wind.notes.filter(n => !n.cadence).some(n => n.duration >= 1.9 && n.lead === 'wind'));
  assert.ok(bowed.notes.length < plucked.notes.length);
  assert.deepEqual(plucked.roles.map(r => r.role).slice(0, 2), ['harmony', 'bass']);
  assert.notDeepEqual(plucked.roles.map(r => r.level), bowed.roles.map(r => r.level));
  assert.deepEqual(plucked.motif, bowed.motif); assert.equal(plucked.tonicMidi, wind.tonicMidi);
});

test('resolving suspended ending keeps a full sustained tonic without adding drum attacks or restarting the theme', () => {
  const p = arranged({ style: 'resolving', lead: 'wind', groove: 'suspended', articulation: 'sustained' });
  assert.deepEqual(p.pulses, []);
  const cadence = p.notes.at(-1);
  assert.equal(cadence.cadence, true); assert.equal(cadence.midi, p.tonicMidi); assert.equal(cadence.lead, 'wind');
  assert.ok(cadence.duration >= 3.8); assert.ok(cadence.at + cadence.duration <= 24);
  assert.ok(p.notes.some(n => !n.cadence && n.duration >= 1.9));
  assert.ok(p.limitations.some(text => text.includes('合成控制音')));
});

test('arrangement timeline and shared descriptions preserve actual four-part controls without changing the input', () => {
  const source = options('neutral'); source.cues[0].narrative.arrangement = arrangementSpec({ groove: 'half-time' });
  const before = JSON.stringify(source), compact = narrativeCueTimeline(source, true), full = narrativeCueTimeline(source);
  assert.match(compact, /martial\/plucked\/half-time\/short/);
  assert.match(full, /half-time heavy downbeat/);
  assert.match(describeNarrativeArrangement(source.cues[0].narrative.arrangement), /plucked-string/);
  assert.match(narrativeArrangementTreatment(source.cues[0].narrative.arrangement), /并非真实乐器录音/);
  buildNarrativeArrangement(source, SCORE_PRESETS.epic);
  assert.equal(JSON.stringify(source), before);
});

test('fractional short ending cues never round melody or cadence past the actual film', () => {
  for (const duration of [12.1, 12.0001, 12.0000001]) {
    const p = buildNarrativeArrangement({ duration, bpm: 100, seed: 42, intensity: 60, cues: [
      { start: 0, end: 12, energy: 80, narrative: { mood: 'heroic', tension: 70, transition: 'gradual', arrangement: arrangementSpec({ groove: 'half-time' }) } },
      { start: 12, end: duration, energy: 30, narrative: { mood: 'resolved', tension: 10, transition: 'gradual', arrangement: arrangementSpec({ style: 'resolving', lead: 'wind', groove: 'suspended', articulation: 'sustained' }) } },
    ] }, SCORE_PRESETS.epic);
    assert.ok(p.resolveAt >= 0 && p.resolveAt < duration);
    for (const n of p.notes) assert.ok(n.at >= 0 && n.duration > 0 && n.at + n.duration <= duration, `out-of-film note ${JSON.stringify(n)}`);
    for (const h of p.harmonies) assert.ok(h.at >= 0 && h.duration > 0 && h.at + h.duration <= duration);
  }
});

test('local narrative arrangements retain the complete long film and its late cues', () => {
  for (const duration of [181, 360]) {
    const input = { ...options('neutral'), duration, motionGuide: undefined,
      cues: Array.from({ length: 72 }, (_, i) => cue(i === 71 ? 'resolved' : i % 2 ? 'suspenseful' : 'joyful', i * duration / 72, (i + 1) * duration / 72)) };
    const before = structuredClone(input), result = buildNarrativeArrangement(input, SCORE_PRESETS.epic);
    assert.equal(result.duration, duration);
    assert.ok(result.notes.some(note => note.at + note.duration > 180));
    assert.ok(result.harmonies.some(harmony => harmony.at > duration - 6));
    assert.equal(result.notes.filter(note => note.cadence).length, 1);
    assert.ok(result.notes.every(note => note.at >= 0 && note.duration > 0 && note.at + note.duration <= duration));
    assert.ok(result.harmonies.every(harmony => harmony.at >= 0 && harmony.duration > 0 && harmony.at + harmony.duration <= duration));
    assert.ok(result.pulses.every(pulse => pulse.at >= 0 && pulse.at < duration));
    assert.deepEqual(input, before);
  }
  for (const duration of [0, NaN, Infinity, -Infinity]) assert.throws(() => buildNarrativeArrangement({ ...options('neutral'), duration }, SCORE_PRESETS.epic));
});
