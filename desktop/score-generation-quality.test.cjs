'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');
const input = {
  id: '52d562b9-b547-4627-81dc-c22e427cd923', draftSha256: 'a'.repeat(64),
  videoDuration: 60.84, seed: 20261026,
  prompt: 'Orchestral instrumental, strings, brass and Chinese battle drums. Timeline: 0-10s opening; 10-50s climax; 50-60.84s resolve.',
  plan: { bpm: 100, keyscale: 'D minor', timesignature: '4',
    musicProfile: { stylePrompt: 'Cinematic orchestral battlefield score', instruments: ['Strings', 'Brass', 'Chinese battle drums'], mood: ['determined'], avoid: ['EDM'] },
    cues: [{start:0,end:10,emotion:'紧张',energy:35},{start:10,end:50,emotion:'雄壮',energy:90},{start:50,end:60.84,emotion:'释然',energy:25}],
    motionGuide: { points: [{time:0,energy:.1},{time:10,energy:.1},{time:50,energy:.05}] },
    hitPoints: [10,50] },
};
test('original ACE composition uses generated music codes and never consumes synthetic draft timbre', () => {
  const { workflow, referenceKind, metadata } = buildMusicModelGraph({provider:'ace-step15xl',input,
    uploadedAudio:{name:`mupu_cover_${input.id}_${input.draftSha256}.wav`,type:'input',subfolder:''}});
  assert.equal(referenceKind,'text-timeline');
  assert.ok(Object.values(workflow).every(n=>!['LoadAudio','VAEEncodeAudio','ReferenceTimbreAudio','MupuAcePictureControl'].includes(n.class_type)));
  assert.equal(workflow['4'].inputs.generate_audio_codes,true);
  assert.equal(metadata.audioReferenceConsumed,false);
  const ace=workflow['4'].inputs;
  assert.doesNotMatch(ace.tags,/Timeline|60\.84|100 BPM|D minor|Global Metadata|Vocal Details/);
  assert.equal(ace.bpm,100);
  assert.equal(ace.duration,60.84);
  assert.equal(ace.keyscale,'D minor');
  assert.match(ace.lyrics,/\[Instrumental\]/);
  assert.match(ace.lyrics,/\[Chorus - determined\]/);
  assert.match(ace.lyrics,/\[Outro - reflective\]/);
  assert.doesNotMatch(ace.lyrics.replace(/\[[^\]]+\]/g,''),/\S/);
});

test('provider compilers express canonical cues using their own contracts',()=>{
  const plan=structuredClone(input);
  plan.prompt='Global Metadata:\nUnrelated legacy caption\nArrangement:\nTimeline: stale';
  plan.plan.cues[1].description='Low brass answers the bowed-string theme; drums leave deliberate rests.';
  const ace=buildMusicModelGraph({provider:'ace-step15xl',input:plan}).workflow['4'].inputs;
  const stable=buildMusicModelGraph({provider:'stable-audio3',input:plan}).workflow['3'].inputs.text;
  const mini=buildMusicModelGraph({provider:'minimax-music3',input:plan}).workflow['4'].inputs;
  for(const caption of [ace.tags,stable,mini.caption]) {
    assert.match(caption,/Low brass answers the bowed-string theme/);
    assert.doesNotMatch(caption,/Unrelated legacy caption|Timeline: stale|dynamics \d+\/100/);
  }
  assert.equal((mini.caption.match(/^(?:Global Metadata|Vocal Details|Arrangement):/gm)||[]).length,3);
  assert.match(mini.caption,/Vocal Details:\nInstrumental only/);
  assert.match(mini.caption,/melodic role is carried by Strings/);
  assert.notEqual(ace.tags,stable);
  assert.notEqual(mini.caption,stable);
  assert.notEqual(ace.lyrics,mini.lyrics);
});
test('Stable sends one musical plan without duplicated timeline or raw motion statistics', () => {
  const { workflow }=buildMusicModelGraph({provider:'stable-audio3',input});
  const text=workflow['3'].inputs.text;
  assert.equal((text.match(/(?:Actual score )?Timeline\s*[:(]/gi)||[]).length,1);
  assert.doesNotMatch(text,/performance intensity|score energy|picture motion|\d+\/100/);
  assert.ok(text.length<=3000);
  assert.match(text,/10-50s[^\n]*climax/i);
  assert.doesNotMatch(text,/10-50s[^\n]*sparse accompaniment/i);
});
test('ACE solemn battlefield direction removes bright heroic ambiguity without changing Stable', () => {
  const solemn=structuredClone(input);
  solemn.plan.musicProfile.stylePrompt='Heroic Three Kingdoms battlefield score';
  solemn.plan.musicProfile.mood=['solemn','mounting tension'];
  const ace=buildMusicModelGraph({provider:'ace-step15xl',input:solemn});
  assert.equal(ace.metadata.promptStylePolicy,'solemn-battlefield');
  assert.match(ace.workflow['4'].inputs.tags,/Dark, grave Chinese historical battlefield/);
  assert.doesNotMatch(ace.workflow['4'].inputs.tags,/heroic/i);
  assert.equal(ace.workflow['4'].inputs.keyscale,'D minor');
  const stable=buildMusicModelGraph({provider:'stable-audio3',input:solemn});
  assert.match(stable.workflow['3'].inputs.text,/Heroic Three Kingdoms/);
  solemn.plan.styleNote='Joyful celebratory music for a victory festival.';
  assert.equal(buildMusicModelGraph({provider:'ace-step15xl',input:solemn}).metadata.promptStylePolicy,'project-musical-direction');
});
