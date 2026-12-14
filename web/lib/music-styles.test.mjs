import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MUSIC_DIRECTIONS, MUSIC_DIRECTION_GROUPS, getMusicDirection, recommendDirection, filterMusicDirections } from './music-styles.ts';

const baseStyles = ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic'];

test('music direction catalogue has unique, distinct instrumental prompt directions', () => {
  assert.ok(MUSIC_DIRECTIONS.length >= 24);
  assert.equal(MUSIC_DIRECTIONS.length, 33);
  assert.equal(new Set(MUSIC_DIRECTIONS.map(direction => direction.id)).size, MUSIC_DIRECTIONS.length);
  assert.equal(new Set(MUSIC_DIRECTIONS.map(direction => direction.label)).size, MUSIC_DIRECTIONS.length);
  assert.equal(new Set(MUSIC_DIRECTIONS.map(direction => direction.englishTags.join(', '))).size, MUSIC_DIRECTIONS.length);
  const groups = new Set(MUSIC_DIRECTION_GROUPS.map(group => group.id));
  assert.equal(groups.size, 5);
  for (const direction of MUSIC_DIRECTIONS) {
    assert.ok(groups.has(direction.group), direction.id);
    assert.ok(baseStyles.includes(direction.baseStyle), direction.id);
    assert.ok(direction.subtitle.length > 4, direction.id);
    assert.ok(direction.englishTags.length >= 5, direction.id);
    assert.ok(direction.englishTags.includes('instrumental'), direction.id);
    assert.ok(direction.englishTags.every(tag => /^[\x20-\x7e]+$/.test(tag)), direction.id);
    assert.doesNotMatch(direction.englishTags.join(' '), /\b(vocals?|choir|choral|singing|singer|chant|lyrics?|rapping|rap|a cappella)\b/i, direction.id);
    assert.ok(direction.searchText.includes(direction.label), direction.id);
  }
});

test('each original synthesis style keeps a stable default recommendation', () => {
  const expected = {
    epic: 'cinematic-epic', ambient: 'ambient-cinematic', tension: 'cinematic-suspense',
    guofeng: 'chinese-wuxia', emotional: 'cinematic-emotional', electronic: 'electronic-pulse',
  };
  for (const style of baseStyles) {
    assert.equal(recommendDirection(style).id, expected[style]);
    assert.equal(recommendDirection(style).baseStyle, style);
    assert.equal(getMusicDirection(expected[style]), recommendDirection(style));
  }
  assert.equal(getMusicDirection(null), undefined);
  assert.equal(getMusicDirection('__proto__'), undefined);
  assert.equal(getMusicDirection('not-a-style'), undefined);
});

test('directions vary actual genre, instrumentation, and mood within the same synthesis family', () => {
  const guofeng = MUSIC_DIRECTIONS.filter(direction => direction.baseStyle === 'guofeng');
  assert.ok(guofeng.length >= 4);
  for (const direction of MUSIC_DIRECTIONS) {
    const others = MUSIC_DIRECTIONS.filter(other => other.id !== direction.id);
    const ownTags = direction.englishTags.filter(tag => tag !== 'instrumental');
    assert.ok(ownTags.some(tag => others.every(other => !other.englishTags.includes(tag))), `${direction.id} needs a meaningful unique tag`);
  }
  assert.ok(getMusicDirection('chinese-wuxia').englishTags.includes('dizi flute'));
  const battlefield = getMusicDirection('chinese-three-kingdoms');
  assert.match(battlefield.subtitle, /低弓弦.*二胡.*战鼓/);
  assert.match(battlefield.englishTags.join(', '), /low bowed strings and erhu ensemble.*Chinese battle drums.*optional low brass/);
  assert.match(battlefield.englishTags.join(', '), /scene-led contrasts in suspended phrasing, rhythmic accents and percussion density/);
  assert.doesNotMatch(battlefield.englishTags.join(', '), /pipa motifs/);
  assert.ok(getMusicDirection('chinese-festive').englishTags.includes('bright suona'));
  assert.ok(getMusicDirection('chinese-festive').englishTags.includes('pipa'), 'other Chinese scenes retain their own pipa palette');
  assert.ok(getMusicDirection('popular-rock').englishTags.includes('distorted electric guitar riffs'));
  assert.ok(getMusicDirection('game-retro').englishTags.includes('8-bit square wave lead'));
});

test('catalogue filters use group and Chinese or English search without changing source order', () => {
  const all = filterMusicDirections();
  assert.deepEqual(all, MUSIC_DIRECTIONS);
  assert.notEqual(all, MUSIC_DIRECTIONS);
  const chinese = filterMusicDirections({ group: 'chinese' });
  assert.equal(chinese.length, 6);
  assert.ok(chinese.every(direction => direction.group === 'chinese'));
  assert.deepEqual(filterMusicDirections({ query: '  FELT   PIANO ' }).map(direction => direction.id), ['cinematic-emotional', 'ambient-piano']);
  assert.ok(filterMusicDirections({ query: '钢琴' }).some(direction => direction.id === 'ambient-piano'));
  assert.deepEqual(filterMusicDirections({ group: 'chinese', query: 'techno' }), []);
  assert.deepEqual(filterMusicDirections({ query: 'missing-genre' }), []);
});
