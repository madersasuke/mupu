import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMusicProfile, validateSavedMusicProfile, activeMusicProfile } from './music-profile.ts';

test('music profiles retain complete descriptions and all chosen instruments without imposing a quota', () => {
  const profile = {
    stylePrompt: `${'连贯纯器乐主题，保留克制的和声张力与完整收尾。'.repeat(100)}最终音乐要求`,
    instruments: Array.from({ length: 12 }, (_, i) => `乐器 ${i}：${'承担旋律、和声或节奏的互补作用。'.repeat(12)}`),
    mood: Array.from({ length: 9 }, (_, i) => `情绪 ${i}：${'保持连续发展的完整叙事。'.repeat(12)}`),
    avoid: Array.from({ length: 11 }, (_, i) => `排除 ${i}：${'与当前文化及配器不相符的处理。'.repeat(12)}`),
  };
  const before = structuredClone(profile), parsed = validateMusicProfile(profile);
  assert.deepEqual(parsed, profile);
  assert.notEqual(parsed, profile);
  assert.notEqual(parsed.instruments, profile.instruments);
  const saved = { ...profile, baseStyle: 'guofeng', directionId: 'chinese-historical' };
  assert.deepEqual(validateSavedMusicProfile(saved), saved);
  assert.deepEqual(activeMusicProfile({ style: 'guofeng', musicDirection: saved.directionId, musicProfile: saved }), saved);
  assert.equal(activeMusicProfile({ style: 'epic', musicDirection: saved.directionId, musicProfile: saved }), undefined);
  assert.equal(validateSavedMusicProfile({ ...saved, baseStyle: 'epic' }), undefined);
  assert.equal(validateSavedMusicProfile({ ...saved, directionId: 'unknown' }), undefined);
  assert.deepEqual(profile, before);
  assert.deepEqual(validateMusicProfile({ stylePrompt: 'Solo guqin', instruments: ['Guqin'], mood: ['restrained'], avoid: [] }).instruments, ['Guqin']);
});

test('unbounded profile text still requires legal nonempty strings and profile field types', () => {
  const source = { stylePrompt: 'Instrumental theme', instruments: ['Guqin'], mood: ['restrained'], avoid: [] };
  for (const invalid of [null, [], {}, { ...source, stylePrompt: ' ' }, { ...source, stylePrompt: 12 },
    { ...source, stylePrompt: 'unsafe\u0000text' }, { ...source, instruments: 'Guqin' },
    { ...source, instruments: [' '] }, { ...source, mood: [null] }, { ...source, avoid: ['line\nbreak'] }]) {
    assert.equal(validateMusicProfile(invalid), undefined);
  }
});
