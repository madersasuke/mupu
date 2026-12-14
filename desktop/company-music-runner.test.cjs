'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { makePcm16Wav } = require('../server/tests/fixtures/wav.cjs');
const { runCompanyMusicJob, validateInput, validateGraphSchema, graphHash } = require('./company-music-runner.cjs');
const { buildMusicModelGraph } = require('./music-model-graphs.cjs');
const { NATIVE_GENERATE_SHA256 } = require('./minimax-completion.cjs');
const { expectedRevisionAudit } = require('./ace-revision-audit.cjs');

// Recorded native node input/output schemas from company object_info, 2026-10-24.
// Only the dynamic LoadAudio file list is removed; tests never contact the service.
const NATIVE_SCHEMA = {
  MupuAceStructuralCover: {input:{required:{model:['MODEL'],positive:['CONDITIONING'],negative:['CONDITIONING'],latent_image:['LATENT'],source_latent:['LATENT'],seed:['INT'],steps:['INT'],cfg:['FLOAT'],shift:['FLOAT']}},output:['LATENT']},
  MupuAcePromptSampler: {input:{required:{model:['MODEL'],positive:['CONDITIONING'],negative:['CONDITIONING'],latent_image:['LATENT'],seed:['INT'],steps:['INT'],cfg:['FLOAT'],shift:['FLOAT']}},output:['LATENT']},
  "MupuAcePictureControl": {"input":{"required":{"model":["MODEL"]}},"output":["MODEL"]},
  "MupuMiniMaxMusic3PictureEncode": {"input":{"required":{"clip":["CLIP"],"caption":["STRING"],"lyrics":["STRING"],"seed":["INT"],"min_duration":["FLOAT"],"max_duration":["FLOAT"],"cfg_scale":["FLOAT"],"top_k":["INT"]},"optional":{"job_id":["STRING"]}},"output":["CONDITIONING","FLOAT","STRING"]},
  "CheckpointLoaderSimple": {"input":{"required":{"ckpt_name":[["stable_audio_3_medium.safetensors","yue2_3b_bf16.safetensors"],{"tooltip":"The name of the checkpoint (model) to load."}]}},"output":["MODEL","CLIP","VAE"]},
  "CLIPLoader": {"input":{"required":{"clip_name":[["minimax_music3_text_encoder_pruned_int8_convrot.safetensors","qwen3vl_8b_int8_convrot.safetensors","qwen_0.6b_ace15.safetensors","qwen_4b_ace15.safetensors","t5gemma_b_b_ul2.safetensors"]],"type":[["stable_diffusion","stable_cascade","sd3","stable_audio","mochi","ltxv","pixart","cosmos","lumina2","wan","hidream","chroma","ace","omnigen2","qwen_image","hunyuan_image","flux2","ovis","longcat_image","cogvideox","lens","pixeldit","ideogram4","boogu","krea2","joyimage","mage","minimax","yue2","flux3"]]},"optional":{"device":[["default","cpu"],{"advanced":true}]}},"output":["CLIP"]},
  "UNETLoader": {"input":{"required":{"unet_name":[["acestep_v1.5_xl_sft_bf16.safetensors","drama3_fp8experts_bf16.safetensors","minimax_music3_dit_fp16.safetensors","qwen_image_2.1_int8_convrot.safetensors"]],"weight_dtype":[["default","fp8_e4m3fn","fp8_e4m3fn_fast","fp8_e5m2"],{"advanced":true}]}},"output":["MODEL"]},
  "DualCLIPLoader": {"input":{"required":{"clip_name1":[["minimax_music3_text_encoder_pruned_int8_convrot.safetensors","qwen3vl_8b_int8_convrot.safetensors","qwen_0.6b_ace15.safetensors","qwen_4b_ace15.safetensors","t5gemma_b_b_ul2.safetensors"]],"clip_name2":[["minimax_music3_text_encoder_pruned_int8_convrot.safetensors","qwen3vl_8b_int8_convrot.safetensors","qwen_0.6b_ace15.safetensors","qwen_4b_ace15.safetensors","t5gemma_b_b_ul2.safetensors"]],"type":[["sdxl","sd3","flux","hunyuan_video","hidream","hunyuan_image","hunyuan_video_15","kandinsky5","kandinsky5_image","ltxv","newbie","ace"]]},"optional":{"device":[["default","cpu"],{"advanced":true}]}},"output":["CLIP"]},
  "VAELoader": {"input":{"required":{"vae_name":[["ace_1.5_vae.safetensors","drama3_codec.safetensors","minimax_music3_dav.safetensors","qwen_image_2.1_vae_bf16.safetensors","pixel_space"]]}},"output":["VAE"]},
  "TextEncodeAceStepAudio1.5": {"input":{"required":{"clip":["CLIP",{}],"tags":["STRING",{"multiline":true,"dynamicPrompts":true}],"lyrics":["STRING",{"multiline":true,"dynamicPrompts":true}],"seed":["INT",{"default":0,"min":0,"max":18446744073709552000,"control_after_generate":true}],"bpm":["INT",{"default":120,"min":10,"max":300}],"duration":["FLOAT",{"default":120,"min":0,"max":2000,"step":0.1}],"timesignature":["COMBO",{"multiselect":false,"options":["2","3","4","6"]}],"language":["COMBO",{"default":"en","multiselect":false,"options":["ar","az","bg","bn","ca","cs","da","de","el","en","es","fa","fi","fr","he","hi","hr","ht","hu","id","is","it","ja","ko","la","lt","ms","ne","nl","no","pa","pl","pt","ro","ru","sa","sk","sr","sv","sw","ta","te","th","tl","tr","uk","ur","vi","yue","zh","unknown"]}],"keyscale":["COMBO",{"multiselect":false,"options":["C major","C# major","Db major","D major","D# major","Eb major","E major","F major","F# major","Gb major","G major","G# major","Ab major","A major","A# major","Bb major","B major","C minor","C# minor","Db minor","D minor","D# minor","Eb minor","E minor","F minor","F# minor","Gb minor","G minor","G# minor","Ab minor","A minor","A# minor","Bb minor","B minor"]}],"generate_audio_codes":["BOOLEAN",{"tooltip":"Enable the LLM that generates audio codes. This can be slow but will increase the quality of the generated audio. Turn this off if you are giving the model an audio reference.","advanced":true,"default":true}],"cfg_scale":["FLOAT",{"advanced":true,"default":2,"min":0,"max":100,"step":0.1}],"temperature":["FLOAT",{"advanced":true,"default":0.85,"min":0,"max":2,"step":0.01}],"top_p":["FLOAT",{"advanced":true,"default":0.9,"min":0,"max":2000,"step":0.01}],"top_k":["INT",{"advanced":true,"default":0,"min":0,"max":100}],"min_p":["FLOAT",{"advanced":true,"default":0,"min":0,"max":1,"step":0.001}]}},"output":["CONDITIONING"]},
  "MiniMaxMusic3TextEncode": {"input":{"required":{"clip":["CLIP",{}],"caption":["STRING",{"multiline":true,"dynamicPrompts":true}],"lyrics":["STRING",{"multiline":true,"dynamicPrompts":true}],"seed":["INT",{"default":0,"min":0,"max":18446744073709552000,"control_after_generate":true}],"max_duration":["FLOAT",{"tooltip":"Maximum duration in seconds; the model can end the song earlier.","default":120,"min":0.04,"max":360,"step":0.04}],"cfg_scale":["FLOAT",{"advanced":true,"default":1.5,"min":0,"max":100,"step":0.1,"round":0.01}],"top_k":["INT",{"advanced":true,"default":50,"min":1,"max":16384}]}},"output":["CONDITIONING","FLOAT"]},
  "EmptyMiniMaxMusic3LatentAudio": {"input":{"required":{"seconds":["FLOAT",{"default":120,"min":0.04,"max":360,"step":0.04}],"batch_size":["INT",{"default":1,"min":1,"max":4096}]}},"output":["LATENT"]},
  "ModelSamplingAuraFlow": {"input":{"required":{"model":["MODEL"],"shift":["FLOAT",{"default":1.73,"min":0,"max":100,"step":0.01}]},"optional":{"sampling":[["flow","img_to_img_velocity"],{"default":"flow","advanced":true}]}},"output":["MODEL"]},
  "ReferenceTimbreAudio": {"input":{"required":{"conditioning":["CONDITIONING",{}]},"optional":{"latent":["LATENT",{}]}},"output":["CONDITIONING"]},
  "EmptyAceStep1.5LatentAudio": {"input":{"required":{"seconds":["FLOAT",{"default":120,"min":1,"max":1000,"step":0.01}],"batch_size":["INT",{"tooltip":"The number of latent images in the batch.","default":1,"min":1,"max":4096}]}},"output":["LATENT"]},
  "ConditioningZeroOut": {"input":{"required":{"conditioning":["CONDITIONING"]}},"output":["CONDITIONING"]},
  "CLIPTextEncode": {"input":{"required":{"text":["STRING",{"multiline":true,"dynamicPrompts":true,"tooltip":"The text to be encoded."}],"clip":["CLIP",{"tooltip":"The CLIP model used for encoding the text."}]}},"output":["CONDITIONING"]},
  "ConditioningStableAudio": {"input":{"required":{"positive":["CONDITIONING",{}],"negative":["CONDITIONING",{}],"seconds_start":["FLOAT",{"default":0,"min":0,"max":1000,"step":0.1}],"seconds_total":["FLOAT",{"default":47,"min":0,"max":1000,"step":0.1}]}},"output":["CONDITIONING","CONDITIONING"]},
  "LoadAudio": {"input":{"required":{"audio":["COMBO",{"multiselect":false,"options":[],"audio_upload":true}]}},"output":["AUDIO"]},
  "EmptyAudio": {"input":{"required":{"duration":["FLOAT",{"tooltip":"Duration of the empty audio clip in seconds","default":60,"min":0,"max":18446744073709552000,"step":0.01}],"sample_rate":["INT",{"tooltip":"Sample rate of the empty audio clip.","advanced":true,"default":44100,"min":1,"max":192000}],"channels":["INT",{"tooltip":"Number of audio channels (1 for mono, 2 for stereo).","advanced":true,"default":2,"min":1,"max":2}]}},"output":["AUDIO"]},
  "AudioConcat": {"input":{"required":{"audio1":["AUDIO",{}],"audio2":["AUDIO",{}],"direction":["COMBO",{"tooltip":"Whether to append audio2 after or before audio1.","default":"after","multiselect":false,"options":["after","before"]}]}},"output":["AUDIO"]},
  "VAEEncodeAudio": {"input":{"required":{"audio":["AUDIO",{}],"vae":["VAE",{}]}},"output":["LATENT"]},
  "KSampler": {"input":{"required":{"model":["MODEL",{"tooltip":"The model used for denoising the input latent."}],"seed":["INT",{"default":0,"min":0,"max":18446744073709552000,"control_after_generate":true,"tooltip":"The random seed used for creating the noise."}],"steps":["INT",{"default":20,"min":1,"max":10000,"tooltip":"The number of steps used in the denoising process."}],"cfg":["FLOAT",{"default":8,"min":0,"max":100,"step":0.1,"round":0.01,"tooltip":"The Classifier-Free Guidance scale balances creativity and adherence to the prompt. Higher values result in images more closely matching the prompt however too high values will negatively impact quality."}],"sampler_name":[["euler","euler_cfg_pp","euler_ancestral","euler_ancestral_cfg_pp","heun","heunpp2","exp_heun_2_x0","exp_heun_2_x0_sde","dpm_2","dpm_2_ancestral","lms","dpm_fast","dpm_adaptive","dpmpp_2s_ancestral","dpmpp_2s_ancestral_cfg_pp","dpmpp_sde","dpmpp_sde_gpu","dpmpp_2m","dpmpp_2m_cfg_pp","dpmpp_2m_sde","dpmpp_2m_sde_gpu","dpmpp_2m_sde_heun","dpmpp_2m_sde_heun_gpu","dpmpp_3m_sde","dpmpp_3m_sde_gpu","ddpm","lcm","ipndm","ipndm_v","deis","cfgpp_ud10_ab","res_multistep","res_multistep_cfg_pp","res_multistep_ancestral","res_multistep_ancestral_cfg_pp","gradient_estimation","gradient_estimation_cfg_pp","er_sde","seeds_2","seeds_3","sa_solver","sa_solver_pece","ddim","uni_pc","uni_pc_bh2"],{"tooltip":"The algorithm used when sampling, this can affect the quality, speed, and style of the generated output."}],"scheduler":[["simple","sgm_uniform","karras","exponential","ddim_uniform","beta","normal","linear_quadratic","kl_optimal"],{"tooltip":"The scheduler controls how noise is gradually removed to form the image."}],"positive":["CONDITIONING",{"tooltip":"The conditioning describing the attributes you want to include in the image."}],"negative":["CONDITIONING",{"tooltip":"The conditioning describing the attributes you want to exclude from the image."}],"latent_image":["LATENT",{"tooltip":"The latent image to denoise."}],"denoise":["FLOAT",{"default":1,"min":0,"max":1,"step":0.01,"tooltip":"The amount of denoising applied, lower values will maintain the structure of the initial image allowing for image to image sampling."}]}},"output":["LATENT"]},
  "VAEDecodeAudio": {"input":{"required":{"samples":["LATENT",{}],"vae":["VAE",{}]}},"output":["AUDIO"]},
  "SaveAudio": {"input":{"required":{"audio":["AUDIO",{}],"filename_prefix":["STRING",{"default":"audio/ComfyUI","multiline":false}]},"hidden":{"prompt":["PROMPT"],"extra_pnginfo":["EXTRA_PNGINFO"]}},"output":["AUDIO"]}
};
NATIVE_SCHEMA.MupuAceRevisionMask = { input: { required: { samples: ['LATENT'], ranges_json: ['STRING'], seconds: ['FLOAT'] } }, output: ['LATENT', 'STRING'] };
NATIVE_SCHEMA.EmptyLatentAudio = { input: { required: { seconds: ['FLOAT'], batch_size: ['INT'] } }, output: ['LATENT'] };
NATIVE_SCHEMA.MupuMiniMaxMusic3PictureEncode.input.optional = {...NATIVE_SCHEMA.MupuMiniMaxMusic3PictureEncode.input.optional, limit_policy: [['error','candidate'], {default:'error'}]};
NATIVE_SCHEMA.MupuAceRevisionText = structuredClone(NATIVE_SCHEMA['TextEncodeAceStepAudio1.5']);
NATIVE_SCHEMA.MupuAceRevisionText.input.required.keyscale[1].options.unshift('');
NATIVE_SCHEMA.MupuAceRevisionText.input.optional = { preserve_source_pulse: ['BOOLEAN', { default: false }] };
const ORIGIN = 'http://127.0.0.1:8189';
const TEST_KEY = 'synthetic-unit-test-key-never-persist';
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

// Minimal STREAMINFO fixture tests transport/header checks, not an audio decoder.
function mockFlac({ sampleRate = 44100, frames = 89964, channels = 2 } = {}) {
  const bytes = Buffer.alloc(128);
  bytes.write('fLaC'); bytes[4] = 0x80; bytes.writeUIntBE(34, 5, 3);
  bytes.writeUInt16BE(4096, 8); bytes.writeUInt16BE(4096, 10);
  const packed = (BigInt(sampleRate) << 44n) | (BigInt(channels - 1) << 41n) | (15n << 36n) | BigInt(frames);
  bytes.writeBigUInt64BE(packed, 18); bytes[42] = 0xff; bytes[43] = 0xf8;
  return bytes;
}

async function fixture(t, provider = 'stable-audio3', mode = 'reference') {
  const fixtureRoot = path.join(__dirname, '..', 'qa-output', 'company-runner-unit');
  await fs.mkdir(fixtureRoot, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(fixtureRoot, 'job-'));
  t.after(() => fs.rm(workDir, { recursive: true, force: true }));
  const scoreAbc = 'X:1\nM:4/4\nL:1/4\nQ:1/4=120\nK:Dmin\nD E F A|D4|]';
  const draft = makePcm16Wav({ duration: 2, sampleRate: 44100, channels: 2 });
  const job = {
    id: randomUUID(), provider, mode, workDir, videoDuration: 2, seed: 42,
    prompt: 'Chinese orchestral instrumental, guqin, dizi, strings and restrained battle drums.',
    scoreAbc, abcSha256: sha(scoreAbc), scoreSha256: 'a'.repeat(64), draftSha256: sha(draft),
    draftSongPath: path.join(workDir, 'draft-song.wav'),
    plan: { bpm: 100, keyscale: 'D minor', timesignature: '4/4', cues: [{ start: 0, end: 2, emotion: 'resolved', energy: 35 }] },
  };
  if (mode === 'text') {
    for (const key of ['scoreAbc', 'abcSha256', 'draftSha256', 'draftSongPath']) delete job[key];
    job.inputKind = 'picture-structure'; job.planSha256 = graphHash(job.plan);
  } else await fs.writeFile(job.draftSongPath, draft);
  const promptId = randomUUID();
  const state = { info: structuredClone(NATIVE_SCHEMA), queue: { queue_running: [], queue_pending: [] },
    audio: mockFlac(), calls: [], updates: [], clock: 0, graph: null, outputNodeId: null, handler: null, mutateHistory: null };
  const receiptPath = path.join(workDir, 'company-remote-attempt.json');
  const graphPath = path.join(workDir, 'company-submitted-graph.json');
  const update = async patch => { state.updates.push(patch); };
  const options = {
    getCredentials: async () => ({ url: ORIGIN, apiKey: TEST_KEY }),
    now: () => state.clock,
    sleep: async ms => { state.clock += ms; }, timeoutMs: 20, pollMs: 1,
    fetch: async (url, request) => {
      const parsed = new URL(url);
      state.calls.push({ pathname: parsed.pathname, url, request });
      assert.equal(parsed.origin, ORIGIN);
      assert.equal(request.headers.Authorization, `Bearer ${TEST_KEY}`);
      assert.equal(request.redirect, 'manual');
      if (state.handler) { const response = await state.handler(parsed, request); if (response) return response; }
      if (parsed.pathname === '/object_info') return json(state.info);
      if (parsed.pathname === '/queue') return json(state.queue);
      if (parsed.pathname === '/upload/image') {
        const uploaded = request.body.get('image');
        const name = `mupu_cover_${job.id}_${job.draftSha256}.wav`;
        assert.equal(uploaded.name, name);
        assert.equal(uploaded.type, 'audio/wav');
        assert.equal(sha(Buffer.from(await uploaded.arrayBuffer())), job.draftSha256);
        assert.equal(request.headers['Content-Type'], undefined);
        assert.equal(request.body.get('type'), 'input');
        return json({ name, subfolder: '', type: 'input' });
      }
      if (parsed.pathname === '/prompt') {
        const receipt = JSON.parse(await fs.readFile(receiptPath, 'utf8'));
        const frozen = JSON.parse(await fs.readFile(graphPath, 'utf8'));
        const body = JSON.parse(request.body);
        assert.equal(receipt.attempted, true);
        assert.equal(receipt.stage, 'prompt_reserved');
        assert.equal(state.updates.at(-1).stage, 'prompt_reserved');
        assert.equal(body.client_id, job.id);
        assert.equal(graphHash(body.prompt), receipt.graphSha256);
        assert.deepEqual(body.prompt, frozen.workflow);
        state.graph = body.prompt; state.outputNodeId = frozen.outputNodeId;
        if (state.graph['4']?.class_type === 'MupuMiniMaxMusic3PictureEncode') {
          state.audio = mockFlac({ frames: Math.floor(51 * 1764 / 512) * 512 });
        }
        if (state.graph['31']?.class_type === 'MupuAceRevisionMask') {
          state.audio = mockFlac({ sampleRate: 48000, frames: expectedRevisionAudit(job).targetFrames * 1920 });
        }
        return json({ prompt_id: promptId });
      }
      if (parsed.pathname === `/history/${promptId}`) {
        const frozen = JSON.parse(await fs.readFile(graphPath, 'utf8'));
        const prefix = frozen.workflow[frozen.outputNodeId].inputs.filename_prefix;
        const item = {
          prompt: [0, promptId, structuredClone(state.graph || frozen.workflow), {}, [frozen.outputNodeId]],
          status: { completed: true, status_str: 'success' },
          outputs: { [frozen.outputNodeId]: { audio: [{ filename: `mupu_${job.id}_00001_.flac`,
            subfolder: prefix.slice(0, prefix.lastIndexOf('/')), type: 'output' }] } },
        };
        if (frozen.workflow['4']?.class_type === 'MupuMiniMaxMusic3PictureEncode') {
          const controls = frozen.workflow['4'].inputs;
          const pcmFrames = Number(state.audio.readBigUInt64BE(18) & ((1n << 36n) - 1n));
          const actualFrames = Math.round(pcmFrames / 1764);
          item.outputs['4'] = { text: [JSON.stringify({ type: 'mupu-minimax-picture-control', version: 1,
            jobId: controls.job_id, seed: controls.seed, captionSHA: sha(controls.caption), lyricsSHA: sha(controls.lyrics),
            nativeGenerateSHA: NATIVE_GENERATE_SHA256, minFrames: Math.ceil(controls.min_duration * 25 - 1e-8),
            maxFrames: Math.floor(controls.max_duration * 25 + 1e-8), actualFrames, stopReason: 'eos',
            seconds: actualFrames / 25, musicalEndingVerified: false,
            ...(controls.limit_policy ? {limitPolicy:controls.limit_policy} : {}) })] };
        }
        if (frozen.workflow['31']?.class_type === 'MupuAceRevisionMask') {
          item.outputs['31'] = { text: [JSON.stringify(expectedRevisionAudit(job))] };
        }
        if (['MupuAcePromptSampler','MupuAceStructuralCover'].includes(frozen.workflow['7']?.class_type)) {
          const sampling = frozen.workflow['7'].inputs;
          const structuralCover=frozen.workflow['7'].class_type==='MupuAceStructuralCover';
          item.outputs['7'] = {text:[JSON.stringify({audioReferenceConsumed:structuralCover,fullNoise:true,negativePreservesSameCodes:true,nativeForwardUnchanged:true,
            apgCalls:sampling.steps,steps:sampling.steps,seed:sampling.seed,cfg:sampling.cfg,shift:sampling.shift,audioCodesSha256:'a'.repeat(64),codeCount:Math.ceil(job.videoDuration)*5,
            ...(structuralCover?{audioCodesSource:'source-audio-fsq',sourceInitialized:false,timbreReferenceConsumed:false,sourceLatentSha256:'b'.repeat(64),sourceFrames:Math.floor(job.videoDuration*25)}:{})})]};
        }
        if (state.mutateHistory) state.mutateHistory(item, frozen);
        return json({ [promptId]: item });
      }
      if (parsed.pathname === '/view') return new Response(state.audio, { headers: { 'Content-Type': 'audio/flac' } });
      throw new Error(`Unexpected mocked route: ${parsed.pathname}`);
    },
  };
  const calls = route => state.calls.filter(call => call.pathname === route);
  return { job, state, promptId, draft, receiptPath, graphPath, options, update, calls,
    run: changed => runCompanyMusicJob({ ...job, ...changed }, update, options) };
}

test('all provider graphs conform to recorded real native schema and typed graph links', () => {
  for (const provider of ['ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const input = { id: randomUUID(), draftSha256: 'a'.repeat(64), seed: 42, videoDuration: 2,
      prompt: 'Instrumental strings.', plan: { bpm: 100, cues: [{ start: 0, end: 2, energy: 35, emotion: 'resolved' }] } };
    const uploadedAudio = { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, type: 'input', subfolder: '' };
    const { workflow } = buildMusicModelGraph({ provider, input, uploadedAudio });
    validateGraphSchema(workflow, NATIVE_SCHEMA);
    for (const node of Object.values(workflow)) for (const [key, value] of Object.entries(node.inputs)) {
      const spec = NATIVE_SCHEMA[node.class_type];
      const field = spec.input.required[key] || spec.input.optional?.[key];
      assert.ok(field, `${node.class_type}.${key}`);
      if (Array.isArray(value)) {
        assert.ok(workflow[value[0]], 'referenced node exists');
        assert.equal(NATIVE_SCHEMA[workflow[value[0]].class_type].output[value[1]], field[0]);
      } else if (Array.isArray(field[0])) assert.ok(field[0].includes(value), `${node.class_type}.${key}`);
      else if (field[0] === 'COMBO' && !field[1]?.audio_upload) assert.ok(field[1].options.includes(value), `${node.class_type}.${key}`);
    }
  }
});

test('ACE and Stable upload the exact preview once and bind the generated audio to that source', async t => {
  for (const provider of ['ace-step15xl', 'stable-audio3']) {
    const f = await fixture(t, provider);
    const result = await f.run();
    const usesAudio = true;
    assert.equal(f.calls('/upload/image').length, usesAudio ? 1 : 0);
    assert.equal(f.calls('/prompt').length, 1);
    assert.equal(result.referenceAudit.audioReferenceConsumed, usesAudio);
    assert.equal(result.referenceAudit.previewControl, provider === 'ace-step15xl' ? 'semantic-codes-without-timbre' : undefined);
    assert.equal(result.referenceAudit.referenceKind, usesAudio ? 'audio-cover' : 'text-timeline');
    assert.equal(result.referenceAudit.graphSha256, graphHash(f.state.graph));
    assert.equal(result.referenceAudit.draftSha256, f.job.draftSha256);
    assert.equal(result.referenceAudit.promptId, f.promptId);
    assert.equal(result.candidates[0].duration, 2.04, 'raw duration must not be silently trimmed to the video');
    assert.equal(result.measurements.musicalCompletionVerified, false);
    assert.equal(result.measurements.vocalAbsenceVerified, false);
    assert.deepEqual(await fs.readFile(result.candidates[0].path), f.state.audio);
    await f.run({ recoverOnly: true });
    assert.equal(f.calls('/prompt').length, 1);
    assert.equal(f.calls('/upload/image').length, usesAudio ? 1 : 0);
    const history = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'company-history.json'), 'utf8'));
    assert.equal(graphHash(history.prompt[2]), graphHash(f.state.graph));
    const files = await Promise.all((await fs.readdir(f.job.workDir)).map(file => fs.readFile(path.join(f.job.workDir, file))));
    assert.ok(files.every(bytes => !bytes.includes(TEST_KEY)));
    assert.ok(!JSON.stringify(f.state.updates).includes(TEST_KEY));
  }
});

test('a disconnected or fully noised preview cannot be recovered as an audio-guided output', async t => {
  for (const provider of ['ace-step15xl','stable-audio3']) {
    const f=await fixture(t,provider);const first=await f.run();
    const original=await fs.readFile(first.candidates[0].path);
    const bundle=JSON.parse(await fs.readFile(f.graphPath,'utf8'));
    const sampler=bundle.workflow[provider==='ace-step15xl'?'7':'10'];
    if(provider==='ace-step15xl')sampler.inputs.source_latent=['6',0];else sampler.inputs.denoise=1;
    await fs.writeFile(f.graphPath,JSON.stringify(bundle));
    const receipt=JSON.parse(await fs.readFile(f.receiptPath,'utf8'));receipt.graphSha256=graphHash(bundle.workflow);
    await fs.writeFile(f.receiptPath,JSON.stringify(receipt));
    const downloads=f.calls('/view').length;
    await assert.rejects(f.run({recoverOnly:true}),{code:'UNKNOWN_SUBMISSION'});
    assert.equal(f.calls('/view').length,downloads);
    assert.equal(f.calls('/prompt').length,1);assert.equal(f.calls('/upload/image').length,1);
    assert.deepEqual(await fs.readFile(first.candidates[0].path),original);
  }
});

test('new text mode never creates or reads a draft, uploads audio or emits fabricated ABC provenance', async t => {
  for (const provider of ['ace-step15xl', 'stable-audio3', 'minimax-music3']) {
    const f = await fixture(t, provider, 'text');
    assert.deepEqual(await fs.readdir(f.job.workDir), []);
    const result = await f.run();
    const binding = { inputKind: 'picture-structure', planSha256: f.job.planSha256, scoreSha256: f.job.scoreSha256 };
    for (const audit of [result.referenceAudit, result.completionAudit].filter(Boolean)) {
      for (const [key, value] of Object.entries(binding)) assert.equal(audit[key], value, key);
      for (const key of ['draftSha256', 'abcSha256', 'sourceAbcSha256']) assert.equal(Object.hasOwn(audit, key), false, key);
      assert.equal(audit.promptId, f.promptId); assert.equal(audit.graphSha256, graphHash(f.state.graph));
    }
    assert.equal(result.referenceAudit.sourceDurationSeconds, f.job.videoDuration);
    assert.equal(result.referenceAudit.referenceKind, 'text-timeline');
    assert.equal(result.referenceAudit.audioReferenceConsumed, false);
    assert.equal(Object.values(f.state.graph).some(node => ['LoadAudio', 'VAEEncodeAudio', 'ReferenceTimbreAudio'].includes(node.class_type)), false);
    assert.equal(f.calls('/upload/image').length, 0); assert.equal(f.calls('/prompt').length, 1);
    const recovery = await f.run({ recoverOnly: true });
    assert.deepEqual(recovery.referenceAudit, result.referenceAudit);
    assert.equal(f.calls('/prompt').length, 1); assert.equal(f.calls('/upload/image').length, 0);
    const files = await fs.readdir(f.job.workDir);
    for (const file of ['score.abc', 'draft-song.wav', 'reference.wav']) assert.equal(files.includes(file), false, file);
  }
});

test('text runner refuses mixed inputs, mutated plan hashes and source revisions before any network call', async t => {
  const f = await fixture(t, 'ace-step15xl', 'text');
  for (const key of ['draftSongPath', 'draftSha256', 'draftSeed', 'scoreAbc', 'scoreAbcPath', 'abcSha256', 'sourceAbcSha256', 'referencePath']) {
    await assert.rejects(f.run({ [key]: undefined }), { code: 'COMPANY_MUSIC_INVALID' });
  }
  for (const change of [{ planSha256: 'f'.repeat(64) }, { plan: { ...f.job.plan, bpm: 121 } },
    { inputKind: 'audio-cover' }, { scoreSha256: undefined }]) await assert.rejects(f.run(change), { code: 'COMPANY_MUSIC_INVALID' });
  const revisionPlan = { ...f.job.plan, revision: {} };
  await assert.rejects(f.run({ plan: revisionPlan, planSha256: graphHash(revisionPlan) }), { code: 'COMPANY_MUSIC_INVALID' });
  assert.equal(f.state.calls.length, 0);
});

test('text recovery rejects audio conditioning even if a forged saved graph has a matching receipt digest', async t => {
  const f = await fixture(t, 'stable-audio3', 'text'); await f.run();
  const original = JSON.parse(await fs.readFile(f.graphPath, 'utf8'));
  const receipt = JSON.parse(await fs.readFile(f.receiptPath, 'utf8'));
  for (const mutate of [bundle => { bundle.referenceKind = 'audio-cover'; },
    bundle => { bundle.workflow['20'] = { class_type: 'LoadAudio', inputs: { audio: 'unrelated.wav' } }; },
    bundle => { bundle.workflow['21'] = { class_type: 'ReferenceTimbreAudio', inputs: { conditioning: ['3', 0] } }; }]) {
    const bundle = structuredClone(original); mutate(bundle);
    await fs.writeFile(f.graphPath, JSON.stringify(bundle));
    await fs.writeFile(f.receiptPath, JSON.stringify({ ...receipt, graphSha256: graphHash(bundle.workflow) }));
    await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
  }
  assert.equal(f.calls('/prompt').length, 1); assert.equal(f.calls('/view').length, 1);
});

test('text MiniMax confirmed cap failure binds the original plan without inventing an audio candidate', async t => {
  const f = await fixture(t, 'minimax-music3', 'text');
  f.state.mutateHistory = (item, frozen) => {
    const controls = frozen.workflow['4'].inputs, maximum = Math.floor(controls.max_duration * 25 + 1e-8);
    const audit = { type: 'mupu-minimax-picture-control', version: 1, jobId: f.job.id, seed: f.job.seed,
      minFrames: 1, maxFrames: maximum, actualFrames: maximum, stopReason: 'limit', seconds: maximum / 25,
      captionSHA: sha(controls.caption), lyricsSHA: sha(controls.lyrics), nativeGenerateSHA: NATIVE_GENERATE_SHA256 };
    item.status = { completed: false, status_str: 'error', messages: [['execution_error', {
      node_id: '4', node_type: 'MupuMiniMaxMusic3PictureEncode', exception_type: 'RuntimeError',
      exception_message: 'MINIMAX_DURATION_LIMIT_WITHOUT_EOS ' + JSON.stringify(audit) }]] }; item.outputs = {};
  };
  for (const recoverOnly of [false, true]) await assert.rejects(f.run({ recoverOnly }), error => {
    assert.equal(error.code, 'COMPANY_DURATION_LIMIT'); assert.equal(error.confirmedFailure, true);
    assert.equal(error.durationFailure.planSha256, f.job.planSha256); assert.equal(error.durationFailure.inputKind, 'picture-structure');
    assert.equal(error.durationFailure.promptId, f.promptId);
    for (const key of ['draftSha256', 'sourceAbcSha256']) assert.equal(Object.hasOwn(error.durationFailure, key), false);
    return true;
  });
  assert.equal(f.calls('/view').length, 0); assert.equal(f.calls('/prompt').length, 1);
  await assert.rejects(fs.stat(path.join(f.job.workDir, 'company-candidate.flac')), { code: 'ENOENT' });
});

test('a saved legacy Stable cover recovers its original audio graph without submitting or relabelling it', async t => {
  const f = await fixture(t);
  const input = validateInput(f.job);
  const bundle = buildMusicModelGraph({ provider: input.provider, input: { ...input, mode: 'text' } });
  bundle.referenceKind = 'audio-cover';
  bundle.metadata.mode = 'audio-to-audio';
  bundle.workflow['6'] = { class_type: 'LoadAudio', inputs: { audio: `mupu_cover_${input.id}_${input.draftSha256}.wav` } };
  bundle.workflow['9'] = { class_type: 'VAEEncodeAudio', inputs: { audio: ['6', 0], vae: ['1', 2] } };
  Object.assign(bundle.workflow['10'].inputs, { latent_image: ['9', 0], denoise: .35 });
  const receipt = { id: input.id, provider: input.provider, transport: 'authenticated-http', origin: ORIGIN,
    inputSha256: graphHash({ origin: ORIGIN, input }), graphSha256: graphHash(bundle.workflow),
    attempted: true, stage: 'remote_generating', promptId: f.promptId };
  await fs.writeFile(f.graphPath, JSON.stringify(bundle));
  await fs.writeFile(f.receiptPath, JSON.stringify(receipt));
  f.state.graph = structuredClone(bundle.workflow); f.state.outputNodeId = bundle.outputNodeId;
  const result = await f.run({ recoverOnly: true });
  assert.equal(result.referenceAudit.audioReferenceConsumed, true);
  assert.equal(result.referenceAudit.referenceKind, 'audio-cover');
  assert.equal(result.receipt.promptId, f.promptId);
  assert.equal(f.calls('/prompt').length, 0); assert.equal(f.calls('/upload/image').length, 0);
});

test('MiniMax does not upload a draft or claim audio reference consumption', async t => {
  const f = await fixture(t, 'minimax-music3');
  const result = await f.run();
  assert.equal(f.calls('/upload/image').length, 0);
  assert.equal(f.calls('/prompt').length, 1);
  assert.ok(Object.values(f.state.graph).every(node => node.class_type !== 'LoadAudio'));
  assert.equal(result.referenceAudit.audioReferenceConsumed, false);
  assert.equal(result.referenceAudit.referenceKind, 'text-timeline');
  const saved = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'company-result.json'), 'utf8'));
  assert.equal(saved.referenceAudit.audioReferenceConsumed, false);
  assert.equal(saved.metadata.melodyPreserved, false);
  assert.equal(f.state.graph['4'].class_type, 'MupuMiniMaxMusic3PictureEncode');
  assert.equal(result.measurements.completion.naturalEosVerified, true);
  assert.deepEqual(saved.measurements.completion, result.measurements.completion);
});

test('modified draft hashes, PCM format and duration fail before network access', async t => {
  for (const variant of ['changed-bytes', 'mono', 'wrong-rate', 'short', 'invalid-wav']) {
    const f = await fixture(t);
    let draft = variant === 'mono' ? makePcm16Wav({ duration: 2, sampleRate: 44100, channels: 1 })
      : variant === 'wrong-rate' ? makePcm16Wav({ duration: 2, sampleRate: 48000, channels: 2 })
      : variant === 'short' ? makePcm16Wav({ duration: 1, sampleRate: 44100, channels: 2 })
      : Buffer.from(f.draft);
    if (variant === 'invalid-wav') draft.fill(0, 0, 4);
    if (variant === 'changed-bytes') draft[60] ^= 1;
    else f.job.draftSha256 = sha(draft);
    await fs.writeFile(f.job.draftSongPath, draft);
    await assert.rejects(f.run(), { code: 'COMPANY_MUSIC_INVALID' });
    assert.equal(f.state.calls.length, 0, variant);
    await assert.rejects(fs.access(f.receiptPath), { code: 'ENOENT' });
  }
});

test('reference sample count uses the shared ceil contract and rejects even one missing or extra frame', async t => {
  for (const delta of [-1, 0, 1]) {
    const f = await fixture(t);
    f.job.videoDuration = 2.000001;
    const frames = Math.ceil(f.job.videoDuration * 44100) + delta;
    const draft = makePcm16Wav({ duration: frames / 44100, sampleRate: 44100, channels: 2 });
    f.job.draftSha256 = sha(draft);
    await fs.writeFile(f.job.draftSongPath, draft);
    if (delta === 0) {
      const result = await f.run();
      assert.equal(result.referenceAudit.sourceDurationSeconds, frames / 44100);
      assert.equal(f.calls('/prompt').length, 1);
    } else {
      await assert.rejects(f.run(), { code: 'COMPANY_MUSIC_INVALID' });
      assert.equal(f.state.calls.length, 0);
    }
  }
});

test('busy queue and changed upload receipt prevent prompt reservation and submission', async t => {
  for (const variant of ['busy', 'wrong-upload']) {
    const f = variant === 'wrong-upload' ? await revisionFixture(t) : await fixture(t, 'stable-audio3');
    if (variant === 'busy') f.state.queue.queue_running = [[0, 'other-job']];
    else f.state.handler = async url => url.pathname === '/upload/image' ? json({ name: 'other.wav', type: 'input', subfolder: '' }) : undefined;
    await assert.rejects(f.run());
    assert.equal(f.calls('/prompt').length, 0);
    await assert.rejects(fs.access(f.receiptPath), { code: 'ENOENT' });
  }
});

test('missing nodes and legacy or modern enum changes fail the actual preflight schema validator', async t => {
  for (const variant of ['missing-node', 'required-input', 'legacy-model', 'modern-model']) {
    const f = await fixture(t);
    if (variant === 'missing-node') delete f.state.info.VAEEncodeAudio;
    if (variant === 'required-input') f.state.info.VAEEncodeAudio.input.required.changed_required = ['STRING'];
    if (variant === 'legacy-model') f.state.info.CheckpointLoaderSimple.input.required.ckpt_name = [['unavailable.safetensors']];
    if (variant === 'modern-model') f.state.info.CheckpointLoaderSimple.input.required.ckpt_name = ['COMBO', { options: ['unavailable.safetensors'] }];
    await assert.rejects(f.run(), { code: 'COMPANY_MUSIC_INVALID' });
    assert.equal(f.calls('/prompt').length, 0, variant);
    assert.equal(f.calls('/upload/image').length, 0, variant);
  }
});

test('unknown POST acceptance is reserved durably and a rerun never submits again', async t => {
  const f = await fixture(t);
  f.state.handler = async url => { if (url.pathname === '/prompt') throw new Error(`mock socket drop ${TEST_KEY}`); };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(f.run(), error => error.code === 'UNKNOWN_SUBMISSION' && !error.message.includes(TEST_KEY));
  }
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/upload/image').length, 1);
  const receipt = JSON.parse(await fs.readFile(f.receiptPath, 'utf8'));
  assert.equal(receipt.attempted, true);
  assert.equal(receipt.promptId, undefined);
});

test('completed history with changed graph, prompt identity or missing graph is rejected before download', async t => {
  for (const variant of ['wrong-graph', 'wrong-prompt', 'missing-graph']) {
    const f = await fixture(t);
    f.state.mutateHistory = item => {
      if (variant === 'wrong-graph') item.prompt[2]['1'].inputs.changed = true;
      if (variant === 'wrong-prompt') item.prompt[1] = randomUUID();
      if (variant === 'missing-graph') item.prompt.length = 2;
    };
    await assert.rejects(f.run(), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.calls('/view').length, 0);
    assert.equal(f.calls('/prompt').length, 1);
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-result.json')), { code: 'ENOENT' });
  }
});

test('output filename, subfolder, type and count must belong to the exact job', async t => {
  for (const variant of ['filename', 'folder', 'type', 'count']) {
    const f = await fixture(t);
    f.state.mutateHistory = (item, bundle) => {
      const outputs = item.outputs[bundle.outputNodeId].audio;
      if (variant === 'filename') outputs[0].filename = `mupu_${randomUUID()}_00001_.flac`;
      if (variant === 'folder') outputs[0].subfolder = 'audio/another-provider';
      if (variant === 'type') outputs[0].type = 'input';
      if (variant === 'count') outputs.push({ ...outputs[0] });
    };
    await assert.rejects(f.run(), { code: 'COMPANY_MUSIC_RESULT' });
    assert.equal(f.calls('/view').length, 0);
    f.state.mutateHistory = null;
    await f.run({ recoverOnly: true });
    assert.equal(f.calls('/prompt').length, 1);
  }
});

test('recovery without receipt fails closed and changed input or frozen graph cannot resubmit', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
  assert.equal(f.state.calls.length, 0);
  await f.run();
  await assert.rejects(f.run({ prompt: 'Different style' }), { code: 'UNKNOWN_SUBMISSION' });
  const frozen = JSON.parse(await fs.readFile(f.graphPath, 'utf8'));
  frozen.workflow['10'].inputs.seed++;
  await fs.writeFile(f.graphPath, JSON.stringify(frozen));
  await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
  assert.equal(f.calls('/prompt').length, 1);
});

test('partial download can recover the original prompt while retaining any earlier local audio until success', async t => {
  const f = await fixture(t);
  const destination = path.join(f.job.workDir, 'company-candidate.flac');
  const prior = Buffer.from('prior candidate remains until atomic replacement');
  await fs.writeFile(destination, prior);
  f.state.handler = async url => {
    if (url.pathname !== '/view') return undefined;
    let chunk = 0;
    return new Response(new ReadableStream({ pull(controller) {
      if (chunk++ === 0) controller.enqueue(f.state.audio.subarray(0, 25));
      else controller.error(new Error('mock interrupted download'));
    } }), { headers: { 'Content-Type': 'audio/flac' } });
  };
  await assert.rejects(f.run(), { code: 'UNKNOWN_SUBMISSION' });
  assert.deepEqual(await fs.readFile(destination), prior);
  assert.ok((await fs.readdir(f.job.workDir)).every(file => !file.endsWith('.tmp')));
  f.state.handler = null;
  const recovered = await f.run({ recoverOnly: true });
  assert.equal(recovered.receipt.promptId, f.promptId);
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/view').length, 2);
  assert.deepEqual(await fs.readFile(destination), f.state.audio);
});

test('explicit error on the exact submitted graph is confirmed failure and recovery never resubmits', async t => {
  const f = await fixture(t);
  f.state.mutateHistory = item => { item.status = { completed: false, status_str: 'error' }; };
  for (let attempt = 0; attempt < 2; attempt++) {
    await assert.rejects(f.run(), error => error.code === 'COMPANY_INFERENCE_FAILED'
      && error.confirmedFailure === true && error.receipt.promptId === f.promptId);
  }
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/view').length, 0);
});

test('MiniMax ending-limit history exposes a bound retry reason and recovery never resubmits', async t => {
  const f = await fixture(t, 'minimax-music3');
  f.state.mutateHistory = (item, frozen) => {
    const controls = frozen.workflow['4'].inputs;
    const maximum = Math.floor(controls.max_duration * 25 + 1e-8);
    const audit = { type:'mupu-minimax-picture-control', version:1, jobId:f.job.id, seed:f.job.seed,
      minFrames:Math.max(1, Math.ceil(controls.min_duration * 25 - 1e-8)), maxFrames:maximum, actualFrames:maximum,
      stopReason:'limit', seconds:maximum/25, captionSHA:sha(controls.caption), lyricsSHA:sha(controls.lyrics), nativeGenerateSHA:NATIVE_GENERATE_SHA256 };
    item.status = {completed:false,status_str:'error',messages:[['execution_error',{
      node_id:'4',node_type:'MupuMiniMaxMusic3PictureEncode',exception_type:'RuntimeError',
      exception_message:'MINIMAX_DURATION_LIMIT_WITHOUT_EOS '+JSON.stringify(audit)}]]};
    item.outputs = {};
  };
  for (let i=0;i<2;i++) await assert.rejects(f.run(i?{recoverOnly:true}:undefined), error => {
    assert.equal(error.code,'COMPANY_DURATION_LIMIT');
    assert.equal(error.confirmedFailure,true);
    assert.equal(error.durationFailure.promptId,f.promptId);
    assert.equal(error.durationFailure.jobId,f.job.id);
    assert.equal(error.durationFailure.scoreSha256,f.job.scoreSha256);
    assert.equal(error.durationFailure.sourceAbcSha256,f.job.abcSha256);
    assert.equal(error.durationFailure.audioAvailable,false);
    return true;
  });
  const saved=JSON.parse(await fs.readFile(path.join(f.job.workDir,'company-failure.json'),'utf8'));
  assert.equal(saved.code,'COMPANY_DURATION_LIMIT');
  assert.equal(f.calls('/prompt').length,1);
  assert.equal(f.calls('/view').length,0);
});

test('opt-in MiniMax limit exports real audio with an ending-review audit instead of an inference error', async t => {
  const f=await fixture(t,'minimax-music3');
  f.state.mutateHistory=(item,frozen)=>{
    const controls=frozen.workflow['4'].inputs,frames=Math.floor(controls.max_duration*25+1e-8);
    const audit=JSON.parse(item.outputs['4'].text[0]);
    Object.assign(audit,{actualFrames:frames,seconds:frames/25,stopReason:'limit',limitPolicy:'candidate',
      requiresEndingReview:true,samplingDiagnostics:{lastToken:6876,stopToken:0}});
    item.outputs['4'].text=[JSON.stringify(audit)];
    f.state.audio=mockFlac({frames:Math.floor(frames*1764/512)*512});
  };
  const result=await f.run();
  assert.equal(result.candidates.length,1);
  assert.equal(result.completionAudit.stopReason,'limit');
  assert.equal(result.completionAudit.naturalEosVerified,false);
  assert.equal(result.completionAudit.requiresEndingReview,true);
  assert.equal(result.completionAudit.musicalEndingVerified,false);
  assert.equal(result.completionAudit.promptId,f.promptId);
  assert.equal(result.completionAudit.draftSha256,f.job.draftSha256);
  assert.equal(f.calls('/prompt').length,1);
  assert.equal(f.calls('/view').length,1);
});

test('an error belonging to a different graph is not a confirmed failure for this job', async t => {
  const f = await fixture(t);
  f.state.mutateHistory = item => {
    item.status = { completed: false, status_str: 'error' };
    item.prompt[2]['1'].inputs.changed = true;
  };
  await assert.rejects(f.run(), error => error.code === 'UNKNOWN_SUBMISSION' && error.confirmedFailure !== true);
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/view').length, 0);
});

test('poll timeout preserves prompt identity for later recovery without a new request', async t => {
  const f = await fixture(t);
  f.state.mutateHistory = item => { item.status = { completed: false, status_str: 'running' }; };
  await assert.rejects(f.run(), { code: 'UNKNOWN_SUBMISSION' });
  f.state.mutateHistory = null;
  const result = await f.run({ recoverOnly: true });
  assert.equal(result.receipt.promptId, f.promptId);
  assert.equal(f.calls('/prompt').length, 1);
});

async function frozenMiniRecovery(f, { custom = true, mutateBundle } = {}) {
  const input = validateInput(f.job);
  const bundle = buildMusicModelGraph({ provider: input.provider, input });
  if (custom) {
    bundle.workflow['4'].class_type = 'MupuMiniMaxMusic3PictureEncode';
    Object.assign(bundle.workflow['4'].inputs, { min_duration: 1.8, max_duration: 2.2, job_id: input.id });
  } else {
    // Preserve the old graph explicitly even after the current builder changes.
    bundle.workflow['4'].class_type = 'MiniMaxMusic3TextEncode';
    delete bundle.workflow['4'].inputs.min_duration;
    delete bundle.workflow['4'].inputs.job_id;
  }
  if (mutateBundle) mutateBundle(bundle);
  const receipt = { id: input.id, provider: input.provider, transport: 'authenticated-http', origin: ORIGIN,
    inputSha256: graphHash({ origin: ORIGIN, input }), graphSha256: graphHash(bundle.workflow),
    attempted: true, stage: 'remote_generating', promptId: f.promptId };
  await fs.writeFile(f.graphPath, JSON.stringify(bundle));
  await fs.writeFile(f.receiptPath, JSON.stringify(receipt));
  f.state.graph = structuredClone(bundle.workflow);
  f.state.outputNodeId = bundle.outputNodeId;
  const actualFrames = 50;
  f.state.audio = mockFlac({ frames: Math.floor(actualFrames * 1764 / 512) * 512 });
  const controls = bundle.workflow['4'].inputs;
  const audit = { type: 'mupu-minimax-picture-control', version: 1, jobId: input.id, seed: input.seed,
    captionSHA: sha(controls.caption), lyricsSHA: sha(controls.lyrics), nativeGenerateSHA: NATIVE_GENERATE_SHA256,
    minFrames: 45, maxFrames: 55, actualFrames, stopReason: 'eos', seconds: actualFrames / 25,
    musicalEndingVerified: false, ...(controls.limit_policy ? {limitPolicy:controls.limit_policy} : {}) };
  f.state.mutateHistory = custom ? item => { item.outputs['4'] = { text: [JSON.stringify(audit)] }; } : null;
  return { bundle, receipt, audit };
}

test('new MiniMax EOS graph validates and saves canonical completion with returned measurements', async t => {
  const f = await fixture(t, 'minimax-music3');
  const { audit } = await frozenMiniRecovery(f);
  audit.untrustedExtra = { pretendQualityVerified: true };
  audit.musicalEndingVerified = true;
  const result = await f.run({ recoverOnly: true });
  const completion = result.measurements.completion;
  assert.equal(completion.naturalEosVerified, true);
  assert.equal(completion.musicalEndingVerified, false);
  assert.equal(Object.hasOwn(completion, 'untrustedExtra'), false);
  assert.equal(completion.actualFrames, 50);
  assert.equal(completion.audioFrames, 88064);
  assert.equal(result.measurements.musicalCompletionVerified, false);
  assert.equal(result.measurements.vocalAbsenceVerified, false);
  const saved = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'company-result.json'), 'utf8'));
  assert.deepEqual(saved.measurements, result.measurements);
  assert.deepEqual(saved.measurements.completion, completion);
  assert.deepEqual(await fs.readFile(result.candidates[0].path), f.state.audio);
  assert.equal(f.calls('/prompt').length, 0);
  assert.equal(f.calls('/upload/image').length, 0);
});

test('new MiniMax missing, forged, limit or sample-mismatched audit cannot replace an existing candidate', async t => {
  for (const variant of ['missing', 'duplicate', 'job', 'caption', 'limit', 'one-sample']) {
    const f = await fixture(t, 'minimax-music3');
    const { audit } = await frozenMiniRecovery(f);
    const destination = path.join(f.job.workDir, 'company-candidate.flac');
    const prior = Buffer.from('previous verified audio stays untouched on audit rejection');
    await fs.writeFile(destination, prior);
    if (variant === 'missing') f.state.mutateHistory = item => { delete item.outputs['4']; };
    if (variant === 'duplicate') f.state.mutateHistory = item => { item.outputs['4'] = { text: [JSON.stringify(audit), JSON.stringify(audit)] }; };
    if (variant === 'job') audit.jobId = randomUUID();
    if (variant === 'caption') audit.captionSHA = 'f'.repeat(64);
    if (variant === 'limit') { audit.stopReason = 'limit'; audit.actualFrames = 55; audit.seconds = 2.2; }
    if (variant === 'one-sample') f.state.audio = mockFlac({ frames: 88065 });
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(f.run({ recoverOnly: true }), error => error.code === 'COMPANY_MUSIC_AUDIT_INVALID'
        && error.receipt.promptId === f.promptId && error.confirmedFailure !== true, variant);
    }
    assert.deepEqual(await fs.readFile(destination), prior);
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-result.json')), { code: 'ENOENT' });
    assert.ok((await fs.readdir(f.job.workDir)).every(file => !file.endsWith('.tmp')));
    assert.equal(f.calls('/prompt').length, 0);
    assert.equal(f.calls('/upload/image').length, 0);
  }
});

test('new MiniMax audit must feed the actual saved audio branch even when the altered graph hash matches its receipt', async t => {
  const disconnects = [
    bundle => { bundle.workflow['6'].inputs.seconds = 2; },
    bundle => { bundle.workflow['6'].inputs.batch_size = 2; },
    bundle => { bundle.workflow['7'].inputs.positive = ['5', 0]; },
    bundle => { bundle.workflow['7'].inputs.latent_image = ['other', 0]; },
    bundle => { bundle.workflow['8'].inputs.samples = ['other', 0]; },
    bundle => { bundle.workflow['9'].inputs.audio = ['other', 0]; },
    bundle => { bundle.workflow['8'].class_type = 'DifferentDecoder'; },
    bundle => { bundle.outputNodeId = '10'; bundle.workflow['10'] = structuredClone(bundle.workflow['9']); },
  ];
  for (const mutateBundle of disconnects) {
    const f = await fixture(t, 'minimax-music3');
    await frozenMiniRecovery(f, { mutateBundle });
    await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.state.calls.length, 0, 'reject a disconnected frozen graph before history or download');
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-candidate.flac')), { code: 'ENOENT' });
  }
});

test('old native MiniMax graph recovers without an EOS claim or another prompt', async t => {
  const f = await fixture(t, 'minimax-music3');
  await frozenMiniRecovery(f, { custom: false });
  const result = await f.run({ recoverOnly: true });
  assert.equal(result.measurements.completion, undefined);
  assert.equal(result.measurements.musicalCompletionVerified, false);
  const saved = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'company-result.json'), 'utf8'));
  assert.equal(Object.hasOwn(saved.measurements, 'completion'), false);
  assert.equal(f.calls('/prompt').length, 0);
  assert.equal(f.calls('/upload/image').length, 0);
});

async function revisionFixture(t, seconds = 2) {
  const f = await fixture(t, 'ace-step15xl');
  f.job.videoDuration = seconds;
  f.job.plan.revision = { version: 1, baseAudioSha256: 'b'.repeat(64), baseRevisionId: randomUUID(),
    oldVideoSha256: 'c'.repeat(64), newVideoSha256: 'd'.repeat(64), sourceDurationSeconds: 2,
    repairRanges: [{ start: .401, end: Math.min(1.203, seconds) }] };
  const frames = Math.ceil(seconds * 44100);
  const draft = makePcm16Wav({ duration: frames / 44100, sampleRate: 44100, channels: 2 });
  f.job.draftSha256 = sha(draft);
  await fs.writeFile(f.job.draftSongPath, draft);
  return f;
}

async function frozenRevisionRecovery(f, mutateBundle) {
  const input = validateInput(f.job);
  const uploadedAudio = { name: `mupu_cover_${input.id}_${input.draftSha256}.wav`, type: 'input', subfolder: '' };
  const bundle = buildMusicModelGraph({ provider: input.provider, input, uploadedAudio });
  if (mutateBundle) mutateBundle(bundle);
  const receipt = { id: input.id, provider: input.provider, transport: 'authenticated-http', origin: ORIGIN,
    inputSha256: graphHash({ origin: ORIGIN, input }), graphSha256: graphHash(bundle.workflow),
    attempted: true, stage: 'remote_generating', promptId: f.promptId };
  await fs.writeFile(f.graphPath, JSON.stringify(bundle));
  await fs.writeFile(f.receiptPath, JSON.stringify(receipt));
  f.state.graph = structuredClone(bundle.workflow);
  f.state.outputNodeId = bundle.outputNodeId;
  f.state.audio = mockFlac({ sampleRate: 48000, frames: expectedRevisionAudit(input).targetFrames * 1920 });
  return bundle;
}

test('ACE revision submits source, exact masked context and no preset key once, then recovers by GET only', async t => {
  const f = await revisionFixture(t, 2.000001);
  const result = await f.run();
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/upload/image').length, 1);
  assert.equal(f.state.graph['4'].class_type, 'MupuAceRevisionText');
  assert.equal(f.state.graph['4'].inputs.keyscale, '');
  assert.equal(f.state.graph['4'].inputs.lyrics, '[Instrumental]');
  assert.deepEqual(f.state.graph['7'].inputs.latent_image, ['31', 0]);
  assert.deepEqual(f.state.graph['22'].inputs.latent, ['31', 0]);
  assert.equal(result.measurements.revision.targetFrames, 51);
  assert.equal(result.measurements.revision.sourceFrames, 50);
  assert.equal(result.measurements.revision.paddedFrames, 1);
  assert.equal(result.measurements.revision.outputFrames, 97920);
  assert.equal(result.measurements.revision.targetAudioCovered, true);
  assert.equal(result.measurements.revision.waveformPreservationVerified, false);
  assert.equal(result.measurements.revision.paddingIsCompletedAudio, false);
  assert.equal(result.measurements.revision.officialNativeRepaint, false);
  assert.equal(result.referenceAudit.revision.baseAudioSha256, f.job.plan.revision.baseAudioSha256);
  assert.equal(result.referenceAudit.revision.newVideoSha256, f.job.plan.revision.newVideoSha256);
  const saved = JSON.parse(await fs.readFile(path.join(f.job.workDir, 'company-result.json'), 'utf8'));
  assert.deepEqual(saved.measurements.revision, result.measurements.revision);
  assert.deepEqual(await fs.readFile(result.candidates[0].path), f.state.audio);
  await f.run({ recoverOnly: true });
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/upload/image').length, 1);
  assert.equal(f.calls(`/history/${f.promptId}`).length, 2);
});

test('revision plan hashes, bounds and unsupported providers fail before any network access', async t => {
  const mutations = [
    j => j.plan.revision.baseAudioSha256 = 'wrong', j => j.plan.revision.newVideoSha256 = 'wrong',
    j => j.plan.revision.repairRanges[0].start = -.1, j => j.plan.revision.repairRanges[0].end = 2.001,
    j => j.plan.revision.repairRanges = [], j => j.plan.revision.extra = 'unchecked',
    j => j.provider = 'stable-audio3', j => j.provider = 'minimax-music3',
  ];
  for (const mutate of mutations) {
    const f = await revisionFixture(t); mutate(f.job);
    await assert.rejects(f.run(), { code: 'INVALID_REVISION_PLAN' });
    assert.equal(f.state.calls.length, 0);
    await assert.rejects(fs.access(f.receiptPath), { code: 'ENOENT' });
  }
});

test('revision missing or changed audit rejects before download and preserves any existing candidate', async t => {
  for (const variant of ['missing', 'duplicate', 'source', 'target', 'seconds', 'range', 'padding', 'quality', 'unexpected']) {
    const f = await revisionFixture(t, 2.000001);
    await frozenRevisionRecovery(f);
    const destination = path.join(f.job.workDir, 'company-candidate.flac');
    const prior = Buffer.from('existing candidate is preserved');
    await fs.writeFile(destination, prior);
    f.state.mutateHistory = item => {
      if (variant === 'missing') { delete item.outputs['31']; return; }
      if (variant === 'duplicate') { item.outputs['31'].text.push(item.outputs['31'].text[0]); return; }
      const audit = JSON.parse(item.outputs['31'].text[0]);
      if (variant === 'source') audit.sourceFrames--;
      if (variant === 'target') audit.targetFrames--;
      if (variant === 'seconds') audit.targetSeconds = 2;
      if (variant === 'range') audit.generationFrameRanges[0][0]--;
      if (variant === 'padding') audit.paddingIsCompletedAudio = true;
      if (variant === 'quality') audit.waveformPreservationVerified = true;
      if (variant === 'unexpected') audit.extra = true;
      item.outputs['31'].text[0] = JSON.stringify(audit);
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(f.run({ recoverOnly: true }), error => error.code === 'COMPANY_MUSIC_AUDIT_INVALID'
        && error.receipt.promptId === f.promptId && error.confirmedFailure !== true, variant);
    }
    assert.equal(f.calls('/view').length, 0, variant);
    assert.equal(f.calls('/prompt').length, 0);
    assert.equal(f.calls('/upload/image').length, 0);
    assert.deepEqual(await fs.readFile(destination), prior);
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-result.json')), { code: 'ENOENT' });
  }
});

test('revision graph and plan must feed the saved output even if its receipt hash has been changed to match', async t => {
  const mutations = [
    b => b.workflow['31'].inputs.samples = ['20', 0], b => b.workflow['22'].inputs.latent = ['21', 0],
    b => b.workflow['7'].inputs.latent_image = ['21', 0], b => b.workflow['7'].inputs.denoise = .35,
    b => b.workflow['4'].class_type = 'TextEncodeAceStepAudio1.5', b => b.workflow['4'].inputs.keyscale = 'D minor',
    b => b.workflow['8'].inputs.samples = ['31', 0], b => b.workflow['9'].inputs.audio = ['20', 0],
    b => b.metadata.revision.newVideoSha256 = 'f'.repeat(64), b => b.metadata.nativeDurationSeconds = 1.96,
  ];
  for (const mutate of mutations) {
    const f = await revisionFixture(t); await frozenRevisionRecovery(f, mutate);
    await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
    assert.equal(f.state.calls.length, 0);
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-candidate.flac')), { code: 'ENOENT' });
  }
});

test('revision FLAC must cover the complete audited latent at actual stereo 48 kHz before import', async t => {
  for (const variant of ['missing-one', 'extra-one', 'wrong-rate', 'mono']) {
    const f = await revisionFixture(t, 2.000001); await frozenRevisionRecovery(f);
    const destination = path.join(f.job.workDir, 'company-candidate.flac'), prior = Buffer.from('previous candidate');
    await fs.writeFile(destination, prior);
    f.state.audio = mockFlac({ sampleRate: variant === 'wrong-rate' ? 44100 : 48000,
      channels: variant === 'mono' ? 1 : 2, frames: 97920 + (variant === 'missing-one' ? -1 : variant === 'extra-one' ? 1 : 0) });
    await assert.rejects(f.run({ recoverOnly: true }), { code: 'COMPANY_MUSIC_AUDIT_INVALID' });
    assert.deepEqual(await fs.readFile(destination), prior);
    await assert.rejects(fs.access(path.join(f.job.workDir, 'company-result.json')), { code: 'ENOENT' });
    assert.equal(f.calls('/prompt').length, 0);
    assert.equal(f.calls('/upload/image').length, 0);
  }
});

test('revision unknown submission is durably reserved and never reuploads or submits on retry', async t => {
  const f = await revisionFixture(t);
  f.state.handler = async url => { if (url.pathname === '/prompt') throw new Error('socket drop'); };
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(f.run(), { code: 'UNKNOWN_SUBMISSION' });
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/upload/image').length, 1);
  const receipt = JSON.parse(await fs.readFile(f.receiptPath, 'utf8'));
  assert.equal(receipt.attempted, true);
  assert.equal(receipt.promptId, undefined);
});

test('uploaded BGM kind and long local source remain fingerprint-bound while the model consumes only the short draft', async t => {
  const f = await revisionFixture(t);
  const { oldVideoSha256, ...source } = f.job.plan.revision;
  f.job.plan.revision = { ...source, sourceKind: 'uploaded-bgm', sourceDurationSeconds: 600 };
  const result = await f.run();
  assert.equal(result.referenceAudit.revision.sourceKind, 'uploaded-bgm');
  assert.equal(result.referenceAudit.revision.sourceDurationSeconds, 600);
  assert.equal(result.referenceAudit.sourceDurationSeconds, 2, 'native source audit measures the target-length draft');
  assert.equal(result.measurements.revision.sourceFrames, 50);
  assert.equal(f.state.graph['31'].inputs.seconds, 2);
  assert.equal(f.state.graph['4'].inputs.preserve_source_pulse, true);
  assert.equal(f.calls('/prompt').length, 1);
  await f.run({ recoverOnly: true });
  const priorCalls = f.state.calls.length;
  const frozenSource = f.job.plan.revision;
  f.job.plan = { ...f.job.plan, revision: { ...frozenSource, sourceDurationSeconds: 599 } };
  await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
  f.job.plan = { ...f.job.plan, revision: source };
  f.job.plan.revision.oldVideoSha256 = oldVideoSha256;
  await assert.rejects(f.run({ recoverOnly: true }), { code: 'UNKNOWN_SUBMISSION' });
  assert.equal(f.state.calls.length, priorCalls);
  assert.equal(f.calls('/prompt').length, 1);
  assert.equal(f.calls('/upload/image').length, 1);
});
