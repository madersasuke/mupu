import {test} from 'node:test';
import assert from 'node:assert/strict';
import {companyMusicMode,supportsPreviewAudio} from './company-music.ts';
test('Stable cannot advertise structure-only preview while its audio-to-audio also carries timbre',()=>{
  assert.equal(supportsPreviewAudio('stable-audio3'),false);
  assert.equal(companyMusicMode('stable-audio3','guided-draft'),'text');
  assert.equal(companyMusicMode('ace-step15xl','guided-draft'),'reference');
  assert.equal(companyMusicMode('yue2','guided-draft'),'score');
});
