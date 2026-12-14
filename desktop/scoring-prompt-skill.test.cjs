'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');

const input = {
  id: '5a46cb70-9f25-4338-adb3-0e04a36ab701', provider:'ace-step15xl', mode:'text',
  videoDuration:30, seed:1234, prompt:'Chinese historical instrumental score',
  plan:{bpm:108, keyscale:'D minor', timesignature:'4', hitPoints:[22,22,-1,NaN,31],
    musicProfile:{stylePrompt:'Chinese historical battlefield underscore',instruments:['Erhu ensemble','Chinese battle drums'],mood:['solemn'],avoid:['Festive folk flourishes']},
    cues:[
      {start:0,end:12,energy:40,emotion:'悬疑',description:'本段编配：低音持续，悬置和声，长音留白。画面证据：PRIVATE_FRAME',narrative:{mood:'suspenseful',arrangement:{groove:'suspended',lead:'bowed',articulation:'sustained'}}},
      {start:12,end:26,energy:90,emotion:'战意',description:'本段编配：半拍重音，切分和短滚奏。画面证据：PRIVATE_FRAME'},
      {start:26,end:30,energy:25,emotion:'释然',description:'本段编配：回归主音终止，持续长乐句。画面证据：PRIVATE_FRAME'},
    ],
  },
};
const generated = (provider, changed={}) => buildMusicModelGraph({provider,input:{...structuredClone(input),provider,...changed}}).workflow;

test('each actual company model receives musical actions and real accent positions without visual evidence prose', () => {
  for(const provider of ['ace-step15xl','stable-audio3','minimax-music3']) {
    const graph=generated(provider), node=provider==='stable-audio3'?{caption:graph['3'].inputs.text}:graph['4'].inputs;
    const text=node.caption||node.tags;
    assert.match(text,/22s/);
    assert.match(text,/half-time/i);
    assert.match(text,/low pedal|pedal tone/i);
    assert.doesNotMatch(text,/PRIVATE_FRAME|画面证据|本段编配|NaN|-1s|31s/);
    assert.match(text,/instrumental/i);
    if(provider==='ace-step15xl') {
      assert.equal(node.bpm,108);assert.equal(node.keyscale,'D minor');assert.equal(node.timesignature,'4');
      assert.doesNotMatch(node.tags,/108 BPM|D minor/);
      assert.doesNotMatch(node.lyrics.replace(/\[[^\]]+\]/g,''),/\S/);
    }
  }
});

test('a suspended accent uses harmonic movement and never reintroduces drums', () => {
  const value=structuredClone(input);value.plan.hitPoints=[3];
  for(const provider of ['ace-step15xl','stable-audio3','minimax-music3']) {
    const graph=generated(provider,{plan:value.plan});
    const text=provider==='stable-audio3'?graph['3'].inputs.text:graph['4'].inputs.caption||graph['4'].inputs.tags;
    assert.match(text,/3s[^\n]*harmonic swell/i);
    assert.match(text,/percussion (?:remains silent|rests)/i);
  }
});
