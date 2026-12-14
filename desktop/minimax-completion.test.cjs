'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMinimaxCompletion, NATIVE_GENERATE_SHA256 } = require('./minimax-completion.cjs');

// Small, self-contained excerpt of the completed minimax-sections-eos-auditfix
// workflow/history/FLAC header. No QA directory dependency and no inference.
const CAPTION = 'Global Metadata:\nA continuous instrumental Three Kingdoms Chinese military film score, 100 BPM, approximately 60.84 seconds. Restrained martial tension grows into a weighty central battle passage, then settles into solemn, elegiac resolve. Pentatonic melodic writing, natural acoustic ensemble space and controlled cinematic depth. Keep one recognisable melodic theme through the entire piece. Avoid Western brass fanfares, triumphant major-key marches, EDM drops, rock guitar and playful folk flourishes.\n\nVocal Details:\nInstrumental throughout: no singing, speech, humming, chanting, choir or vocal samples. Guqin introduces the main motif; low-register erhu answers and later develops that melody. Pipa supplies independent accompaniment and occasional answering figures. Chinese war drums provide the pulse beneath the melodic instruments. The ensemble performs complementary roles, never simply doubling every line in unison.\n\nArrangement:\n[Intro] 0–7.61 seconds: the quietest opening, sparse guqin notes with long spaces; restrained low erhu responses. No drum pattern or large opening accent. Establish anticipation without spending the climax early.\n[Instrumental] 7.61–15.21 seconds: pipa quietly joins with evenly spaced notes; a soft low drum pulse enters. Guqin retains the theme. Slightly fuller than the opening.\n[Solo] 15.21–21.14 seconds: erhu brings the theme forward; pipa figures grow closer together and the drum pulse becomes firmer. A clear continuous crescendo, never dropping into a quiet third section.\n[Instrumental] 21.14–30.42 seconds: the principal climax, urgent pipa motion under a broad erhu melody, strong measured war drums and guqin responses. This is substantially denser and louder than the opening.\n[Instrumental] 30.42–37 seconds: sustain the central high energy and develop the same theme with ensemble call and response; keep the rhythmic drive alive until the transition at 37 seconds.\n[Bridge] 37–47.57 seconds: gradually thin the drum pattern and widen the melodic phrases; low erhu carries solemn resolve over lighter pipa support. Clear release from the climax without a cut or restart.\n[Instrumental] 47.57–55.5 seconds: restrained thematic reprise, guqin and erhu exchanging phrases above a softer pulse; maintain a connected musical line toward the ending.\n[Outro] 55.5–60.84 seconds: percussion retires, pipa settles and the final guqin/erhu phrase resolves close to 60.5 seconds. Keep the melody active into this final phrase, then allow a short natural resonance. No early final cadence, long empty tail or abrupt cutoff.';
const LYRICS = '[Intro]\n[Instrumental]\n[Solo]\n[Instrumental]\n[Instrumental]\n[Bridge]\n[Instrumental]\n[Outro]';
const JOB_ID = '3c1a22fd-b5c5-4dbc-81dd-521a52bc6c17';
const AUDIT = {
  type: 'mupu-minimax-picture-control', version: 1, jobId: JOB_ID, seed: 691911002,
  actualFrames: 1498, minFrames: 1496, maxFrames: 1570, stopReason: 'eos', seconds: 59.92,
  captionSHA: '22519ff43c17a3b468194504d0a353c68b99b82dd55b471031655e748f046022',
  lyricsSHA: '4b84e6deccde45025f086e433866b1317840816d949fa4efe62c6c8754c0506d',
  nativeGenerateSHA: 'cd85e79620c60e6d7f7b81a6487614de2c48f44a3f9a02980fc1e11ec5b2ac1c',
  musicalEndingVerified: false,
};

function fixture() {
  return {
    item: { outputs: { '4': { text: [JSON.stringify(AUDIT)] } } },
    bundle: { workflow: { '4': { class_type: 'MupuMiniMaxMusic3PictureEncode', inputs: {
      clip: ['2', 0], caption: CAPTION, lyrics: LYRICS, seed: 691911002,
      min_duration: 59.84, max_duration: 62.8, cfg_scale: 1.7, top_k: 50, job_id: JOB_ID,
    } } } },
    input: { id: JOB_ID, provider: 'minimax-music3', seed: 691911002 },
    measurements: { sampleRate: 44100, channels: 2, bitsPerSample: 16, frames: 2642432, duration: 59.91909297052154 },
  };
}
function changeAudit(value, update) {
  const audit = JSON.parse(value.item.outputs['4'].text[0]);
  update(audit);
  value.item.outputs['4'].text = [JSON.stringify(audit)];
}
const rejected = value => assert.throws(() => validateMinimaxCompletion(value), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });

test('real EOS audit binds exact task, prompt content and native FLAC sample grid', () => {
  const value = fixture(), before = structuredClone(value);
  const result = validateMinimaxCompletion(value);
  assert.equal(result.naturalEosVerified, true);
  assert.equal(result.musicalEndingVerified, false);
  assert.equal(result.actualFrames, 1498);
  assert.equal(result.audioFrames, 2642432);
  assert.equal(result.audioDurationSeconds, 59.91909297052154);
  assert.equal(result.nativeGenerateSHA, NATIVE_GENERATE_SHA256);
  assert.deepEqual(value, before);
});

test('legacy native graph remains recoverable without claiming EOS verification', () => {
  const value = fixture();
  value.bundle.workflow['4'].class_type = 'MiniMaxMusic3TextEncode';
  delete value.item.outputs['4'];
  assert.equal(validateMinimaxCompletion(value), undefined);
});

test('opt-in frame-limit output remains a reviewable candidate and never claims a natural EOS', () => {
  const value=fixture();
  value.bundle.workflow['4'].inputs.limit_policy='candidate';
  changeAudit(value,audit=>Object.assign(audit,{limitPolicy:'candidate',actualFrames:1570,seconds:62.8,stopReason:'limit',
    requiresEndingReview:true,samplingDiagnostics:{lastToken:6876,stopToken:0}}));
  value.measurements.frames=Math.floor(1570*1764/512)*512;
  const result=validateMinimaxCompletion(value);
  assert.equal(result.stopReason,'limit');
  assert.equal(result.naturalEosVerified,false);
  assert.equal(result.musicalEndingVerified,false);
  assert.equal(result.requiresEndingReview,true);
  assert.equal(result.audioFrames,value.measurements.frames);
  for(const mutate of [
    x=>{delete x.bundle.workflow['4'].inputs.limit_policy;},
    x=>changeAudit(x,a=>{a.limitPolicy='error';}),
    x=>changeAudit(x,a=>{a.actualFrames--;a.seconds=a.actualFrames/25;}),
    x=>changeAudit(x,a=>{a.requiresEndingReview=false;}),
    x=>changeAudit(x,a=>{a.samplingDiagnostics.lastToken=0;}),
  ]){const changed=structuredClone(value);mutate(changed);rejected(changed);}
});

test('custom node requires exactly one bounded JSON object from node 4 UI text', () => {
  for (const text of [undefined, [], ['{}', '{}'], {}, [AUDIT], ['invalid'], ['null'], ['[]'], [JSON.stringify(AUDIT) + ' '.repeat(16384)]]) {
    const value = fixture(); value.item.outputs['4'].text = text; rejected(value);
  }
  const value = fixture(); value.item.outputs['7'] = value.item.outputs['4']; delete value.item.outputs['4']; rejected(value);
});

test('every required audit binding must be present', () => {
  for (const key of Object.keys(AUDIT).filter(key => key !== 'musicalEndingVerified')) {
    const value = fixture(); changeAudit(value, audit => delete audit[key]); rejected(value);
  }
});

test('different job IDs, graph identity and seeds are rejected', () => {
  for (const mutate of [
    value => { value.input.id = '00000000-0000-0000-0000-000000000000'; },
    value => { value.bundle.workflow['4'].inputs.job_id = ''; },
    value => { value.bundle.workflow['4'].inputs.seed++; },
    value => { value.input.seed++; },
    value => changeAudit(value, audit => { audit.jobId = '00000000-0000-0000-0000-000000000000'; }),
    value => changeAudit(value, audit => { audit.seed++; }),
  ]) { const value = fixture(); mutate(value); rejected(value); }
});

test('exact caption and lyric UTF-8 hashes bind the actual graph inputs', () => {
  for (const field of ['caption', 'lyrics']) {
    const value = fixture(); value.bundle.workflow['4'].inputs[field] += '\n'; rejected(value);
    const changed = fixture(); changeAudit(changed, audit => { audit[field + 'SHA'] = '0'.repeat(64); }); rejected(changed);
  }
});

test('unknown audit schema, native implementation and non-EOS stops fail closed', () => {
  for (const [field, replacement] of [['type', 'other'], ['version', 2], ['version', '1'], ['nativeGenerateSHA', '0'.repeat(64)], ['stopReason', 'limit'], ['stopReason', 'EOS']]) {
    const value = fixture(); changeAudit(value, audit => { audit[field] = replacement; }); rejected(value);
  }
});

test('minimum rounds up, maximum rounds down, and receipts must match both', () => {
  const fractional = fixture();
  fractional.bundle.workflow['4'].inputs.min_duration = 59.836009;
  fractional.bundle.workflow['4'].inputs.max_duration = 62.836009;
  assert.equal(validateMinimaxCompletion(fractional).minFrames, 1496);
  assert.equal(validateMinimaxCompletion(fractional).maxFrames, 1570);
  for (const field of ['minFrames', 'maxFrames']) {
    const value = fixture(); changeAudit(value, audit => { audit[field]++; }); rejected(value);
  }
  for (const [min, max] of [[NaN, 62.8], [59.84, Infinity], [0, 62.8], [59.84, 180.1], [59.84, 59.84], [0.081, 0.119], ['59.84', 62.8]]) {
    const value = fixture(); Object.assign(value.bundle.workflow['4'].inputs, { min_duration: min, max_duration: max }); rejected(value);
  }
});

test('natural EOS requires an integer actual frame count inside the half-open window', () => {
  for (const count of [1495, 1570, 1571, 1498.5, '1498', null]) {
    const value = fixture(); changeAudit(value, audit => { audit.actualFrames = count; audit.seconds = count / 25; }); rejected(value);
  }
  for (const count of [1496, 1569]) {
    const value = fixture(); changeAudit(value, audit => { audit.actualFrames = count; audit.seconds = count / 25; });
    value.measurements.frames = Math.floor(count * 1764 / 512) * 512;
    assert.equal(validateMinimaxCompletion(value).actualFrames, count);
  }
});

test('seconds must exactly agree with AR frames and cannot substitute FLAC duration', () => {
  for (const seconds of [59.91909297052154, 59.921, '59.92']) {
    const value = fixture(); changeAudit(value, audit => { audit.seconds = seconds; }); rejected(value);
  }
});

test('one PCM sample error, wrong sample rate or channel count blocks import', () => {
  for (const [field, wrong] of [['frames', 2642431], ['frames', 2642433], ['frames', 2642944], ['frames', '2642432'], ['sampleRate', 48000], ['channels', 1]]) {
    const value = fixture(); value.measurements[field] = wrong; rejected(value);
  }
  const missing = fixture(); delete missing.measurements; rejected(missing);
});

test('canonical output strips unverified UI claims and extra fields', () => {
  const value = fixture();
  changeAudit(value, audit => { audit.musicalEndingVerified = true; audit.vocalAbsenceVerified = true; audit.extra = { untrusted: true }; });
  const result = validateMinimaxCompletion(value);
  assert.equal(result.musicalEndingVerified, false);
  assert.equal(Object.hasOwn(result, 'vocalAbsenceVerified'), false);
  assert.equal(Object.hasOwn(result, 'extra'), false);
});
