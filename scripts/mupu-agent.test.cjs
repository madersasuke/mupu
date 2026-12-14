'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs/promises');
const m = require('./mupu-agent.cjs');
const QA = path.join(m.ROOT, 'qa-output', 'mupu-skill-20261111');
let directory, engine, analysis, project, original;
const inputFile = async (name, value) => { const file = path.join(directory, name + '.json'); await m.writeJson(file, value); return file; };
const invoke = async (command, value, name = command) => m.main([command, '--input', await inputFile(name, value)]);
test('MUPU skill uses real current engine media paths without paid generation', async t => {
  directory = path.join(QA, 'run-' + Date.now()); await fs.mkdir(directory, { recursive: true });
  engine = await m.core();
  const ffmpeg = await m.binary({}, 'ffmpeg'), video = path.join(directory, 'source.mp4');
  await m.run(ffmpeg, ['-v', 'error', '-nostdin', '-n', '-f', 'lavfi', '-i', 'testsrc2=size=192x108:rate=12:duration=6', '-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=44100:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', video]);
  await t.test('analyze decodes actual video and binds actual source WAV', async () => {
    analysis = await invoke('analyze', { video, analysisMode: 'motion', outputDirectory: path.join(directory, 'analysis') });
    assert.equal(analysis.duration, 6); assert.equal(analysis.videoSha256, await m.hashFile(video));
    assert.equal(analysis.motionGuide.sourceSha256, await m.hashFile(analysis.source.file));
    assert.ok(analysis.motionGuide.points.some(x => x.energy > 0)); assert.equal(analysis.semanticAnalysisCompleted, false);
  });
  await t.test('revision matching can skip the sheet and retain technical data', async () => {
    assert.ok((await fs.stat(analysis.filmstrip)).size > 0);
    const out = path.join(directory, 'revision-analysis');
    const av = await invoke('analyze', { video, analysisMode: 'motion', outputDirectory: out, filmstrip: false }, 'analyze-revision');
    assert.equal(av.hasAudio, true);
    assert.equal(av.semanticAnalysisCompleted, false);
    assert.equal(av.filmstrip, null);
    assert.deepEqual(av.frameTimes, []);
    assert.ok(!(await fs.readdir(out)).includes('filmstrip.jpg'));
    assert.equal(av.videoSha256, analysis.videoSha256);
    assert.deepEqual(av.motionGuide, analysis.motionGuide);
    assert.deepEqual(av.hitPoints, analysis.hitPoints);
    assert.ok((await m.json(path.join(out, 'revision-features.json'))).frames.length > 0);
  });
  project = { version: 1, id: 'mupu-agent-test', name: 'Offline QA', videoName: 'source.mp4', duration: 6, width: 192, height: 108,
    style: 'epic', musicDirection: 'cinematic-epic', generationRoute: 'structure-original', brief: 'Restrained minor-key orchestral tension. Low strings, brass and drums. Resolve quietly.',
    bpm: 96, intensity: 65, fadeIn: .2, fadeOut: 1, musicVolume: 75, originalVolume: 100, cues: [
      { id: 'A01', start: 0, end: 3, label: 'Setup', emotion: 'restrained', energy: 30, description: 'Low strings sustain a quiet minor pedal.' },
      { id: 'A02', start: 3, end: 6, label: 'Resolve', emotion: 'serious', energy: 70, description: 'Low brass and restrained drums broaden, then resolve with a natural decay.' }
    ], hitPoints: [3], analysisKind: 'manual', summary: 'Synthetic fixture, not a film interpretation.', sourceKind: 'file' };
  const analysisDirectory = path.join(directory, 'analysis');
  await t.test('native review binds only the video and follows authored dynamics through a rebind', async () => {
    const dir = path.join(directory, 'native-analysis');
    const av = await invoke('analyze', { video, outputDirectory: dir }, 'analyze-native');
    assert.equal(av.analysisMode, 'native-av');
    assert.equal(av.semanticAnalysisCompleted, false);
    assert.deepEqual(await fs.readdir(dir), ['metadata.json']);
    const args = { projectDirectory: directory, analysisDirectory: dir, provider: 'suno', project };
    const needed = await invoke('compile', args, 'native-suno-context');
    assert.equal(needed.context.sourceDynamics, undefined);
    const output = path.join(directory, 'native.request.json');
    await invoke('compile', { ...args, provider: 'stable-audio3', output }, 'native-compile');
    const frozen = await m.json(output);
    assert.equal(frozen.project.dynamicsSource, 'cue-plan-v1');
    assert.deepEqual(frozen.project.hitPoints, [3]);
    const guide = JSON.parse(frozen.fields.musicPlan).motionGuide;
    assert.ok(guide.points.every(x => x.energy === (x.time < 3 ? .3 : .7)));
    const rebound = await m.bindProject({ ...args, project: frozen.project }, engine);
    assert.deepEqual(engine.scoreInputSnapshot(rebound), engine.scoreInputSnapshot(frozen.project));
    const flipped = { ...project, cues: project.cues.map(c => ({ ...c, energy: 100 - c.energy })) };
    const other = await m.bindProject({ ...args, project: flipped }, engine);
    assert.equal(other.motionGuide.points[0].energy, .7);
    assert.notEqual(other.motionGuide.sourceSha256, guide.sourceSha256);
    await assert.rejects(m.bindProject({ ...args, project: { ...project, cues: [] } }, engine), /情绪/);
    await assert.rejects(m.bindProject({ ...args, project: { ...project, videoSha256: '0'.repeat(64) } }, engine), /版本/);
  });
  await t.test('all five structure routes have native text fields and no audio; Suno exceeds old 950 cap', async () => {
    for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
      const args = { projectDirectory: directory, analysisDirectory, project, provider, output: path.join(directory, provider + '.request.json') };
      if (provider === 'suno') {
        const needed = await invoke('compile', args, 'suno-context'); assert.equal(needed.needsComposition, true);
        args.composition = { style: 'Restrained orchestral minor-key underscore. ' + 'Maintain a solemn, coherent dramatic character with a connected original theme and contrasting registers. '.repeat(12),
          harmonyRhythm: 'Minor harmony, spacious half-time pulse, connected transitions.', instrumentRoles: (needed.context.instruments.length ? needed.context.instruments : ['Low strings', 'Low brass', 'Orchestral drums']).map(instrument => ({ instrument, name: instrument, performance: 'Support the ensemble with clear articulation and restrained dynamics.' })),
          sections: needed.context.cues.map(c => ({ start: c.start, end: c.end, music: c.description })), ending: 'Resolve the low-string motif and leave the final resonance to decay naturally.', exclusions: 'Bright dance grooves, cheerful melodic turns, busy plucked solos.' };
      }
      const summary = await invoke('compile', args, provider + '-compile'); const frozen = await m.json(args.output);
      assert.equal(frozen.fields.mode, 'text'); assert.deepEqual(frozen.files, {}); assert.equal(frozen.actualRoute, 'structure-original');
      assert.equal(frozen.fields.videoDuration, '6'); assert.equal(JSON.parse(frozen.fields.musicPlan).motionGuide.sourceSha256, analysis.source.sha256);
      assert.equal(frozen.fields.planSha256, m.sha(frozen.fields.musicPlan)); if (provider === 'suno') assert.ok(summary.promptCharacters > 950);
    }
  });
  await t.test('five-minute plan has no legacy 180-second cap', async () => {
    const long = { ...project, duration: 300, cues: [{ ...project.cues[0], end: 300 }], hitPoints: [], motionGuide: { version: 1, videoDuration: 300, intervalSeconds: .25, sourceSha256: 'a'.repeat(64), points: Array.from({ length: 1200 }, (_, i) => ({ time: i / 4, energy: .5 })) } };
    const p = m.checkedProject(engine, long); const r = await engine.makeStructureGenerationRequest(p, 'stable-audio3', crypto.randomUUID(), 123);
    assert.equal(r.form.get('videoDuration'), '300');
  });
  await t.test('preview really renders and reuses identical cached PCM', async () => {
    const args = { projectDirectory: directory, analysisDirectory, project: { ...project, generationRoute: 'guided-draft' }, output: path.join(directory, 'preview.wav'), seed: 12345 };
    const result = await invoke('preview', args); assert.equal(result.audio.duration, 6); assert.equal(result.reused, false);
    const decoded = await m.decode({}, result.audio.file); assert.equal(decoded.sampleRate, 44100); assert.equal(decoded.numberOfChannels, 2); assert.ok(decoded.channels[0].some(v => v !== 0));
    const reused = await invoke('preview', args, 'preview-reuse'); assert.equal(reused.reused, true); assert.equal(result.audio.sha256, reused.audio.sha256);
    const paused = { projectDirectory: directory, analysisDirectory, project: args.project, provider: 'stable-audio3', output: path.join(directory, 'paused-default.json') };
    await invoke('compile', paused, 'paused-default-input');
    const pausedFrozen = await m.json(paused.output);
    assert.equal(pausedFrozen.actualRoute, 'structure-original');
    assert.deepEqual(pausedFrozen.files, {});
    for (const provider of ['suno', 'yue2', 'ace-step15xl', 'stable-audio3', 'minimax-music3']) {
      const input = { projectDirectory: directory, analysisDirectory, project: args.project, provider, allowPreviewRoute: true, previewMetadata: args.output + '.json', output: path.join(directory, 'guided-' + provider + '.json') };
      if (provider === 'suno') { const old = await m.json(path.join(directory, 'suno-compile.json')); input.composition = old.composition; }
      await invoke('compile', input, 'guided-' + provider + '-input'); const frozen = await m.json(input.output);
      assert.equal(!!frozen.files.draftSong, false);
      assert.equal(frozen.actualRoute, 'structure-original');
      assert.equal(frozen.fields.mode, 'text');
      if (provider === 'suno') { assert.equal(frozen.suno.body.custom_mode, false); assert.equal(frozen.suno.body.prompt, frozen.fields.prompt); }
    }
  });
  const source = new m.Pcm({ length: 44100 * 6, sampleRate: 44100, numberOfChannels: 2 });
  for (let n = 0; n < source.length; n++) for (let c = 0; c < 2; c++) source.channels[c][n] = .08 * Math.sin(2 * Math.PI * (c ? 330 : 220) * n / 44100) * Math.min(1, n / 2205, ((source.length - 1 - n) / 44100) ** 3);
  original = await m.saveAudio(engine, source, path.join(directory, 'music.wav'));
  const bound = (await m.json(path.join(directory, 'stable-audio3.request.json'))).project;
  await t.test('actual fit and library editing export decoded audio and retain original', async () => {
    const before = await m.hashFile(original.file);
    for (const operation of ['fit', 'library-edit']) {
      const result = await invoke('process', { operation, source: original.file, project: bound, output: path.join(directory, operation + '.wav') }, operation);
      assert.equal(result.accepted, true); assert.ok(Math.abs(result.audio.duration - 6) < .001); assert.equal(result.listeningVerified, false);
      assert.ok(result.climaxAlignment && typeof result.climaxAlignment.overallAgreement === 'number');
    }
    assert.equal(before, await m.hashFile(original.file));
  });
  await t.test('climax-check, compile:suno-infill, and process:suno-infill-fit align shifted climax', async () => {
    const longSamples = 44100 * 30;
    const shifted = new m.Pcm({ length: longSamples, sampleRate: 44100, numberOfChannels: 2 });
    for (let n = 0; n < longSamples; n++) {
      const tSec = n / 44100;
      const amp = tSec >= 4 && tSec <= 9 ? 0.5 : 0.04;
      for (let c = 0; c < 2; c++) shifted.channels[c][n] = amp * Math.sin(2 * Math.PI * (c ? 330 : 220) * tSec);
    }
    const shiftedSaved = await m.saveAudio(engine, shifted, path.join(directory, 'shifted-30s.wav'));
    const longProject = {
      ...bound, duration: 30, bpm: 120,
      cues: [
        { id: 'C1', start: 0, end: 14, label: 'Build', emotion: 'restrained', energy: 30, description: 'Quiet intro.' },
        { id: 'C2', start: 14, end: 26, label: 'Climax', emotion: '悲壮史诗', energy: 92, description: 'Full battle climax.' },
        { id: 'C3', start: 26, end: 30, label: 'Outro', emotion: 'serious', energy: 40, description: 'Decay.' },
      ],
      hitPoints: [16, 20, 24],
      motionGuide: { version: 1, videoDuration: 30, intervalSeconds: 0.5, sourceSha256: analysis.source.sha256, points: Array.from({ length: 60 }, (_, i) => ({ time: i * 0.5, energy: i * 0.5 >= 14 && i * 0.5 <= 26 ? 0.92 : 0.25 })) },
    };
    const check = await invoke('process', { operation: 'climax-check', source: shiftedSaved.file, project: longProject, output: path.join(directory, 'climax-check-report.json') }, 'climax-check');
    assert.equal(check.climaxAlignment.needsLocalAdjustment, true);
    assert.equal(check.climaxAlignment.canSunoInfill, true);
    assert.ok(check.climaxAlignment.recommendation);
    const rec = check.climaxAlignment.recommendation;
    assert.ok(rec.regionDurationSeconds >= 10 && rec.regionDurationSeconds <= 60);
    const infillOut = path.join(directory, 'suno-infill.request.json');
    const compiledInfill = await invoke('compile', {
      projectDirectory: directory, project: longProject, provider: 'suno', operation: 'suno-infill',
      baseAudio: shiftedSaved.file, continueSerialNo: 'suno_serial_123456',
      startSeconds: rec.startSeconds, endSeconds: rec.endSeconds, instruction: rec.instruction, output: infillOut,
    }, 'compile-suno-infill');
    assert.equal(compiledInfill.mode, 'infill');
    assert.equal(compiledInfill.actualRoute, 'suno-infill');
    const infillFrozen = await m.json(infillOut);
    assert.equal(infillFrozen.fields.mode, 'infill');
    assert.equal(infillFrozen.fields.continueSerialNo, 'suno_serial_123456');
    const edit = { projectDirectory: directory, project: longProject, provider: 'suno', operation: 'suno-infill',
      baseAudio: shiftedSaved.file, continueSerialNo: '2123456789012345678', startSeconds: 5, endSeconds: 17,
      sourceHitPoints: [11], instruction: '保持主题，过渡后自然回落。', output: path.join(directory, 'mapped-infill.json') };
    await invoke('compile', edit, 'mapped-infill-input');
    const mapped = await m.json(edit.output);
    assert.deepEqual(mapped.project.hitPoints, longProject.hitPoints);
    assert.deepEqual(mapped.bindings.infillPlan.hitPointsInWindow, [11 - Number(mapped.fields.startSeconds)]);
    assert.equal(mapped.fields.continueSerialNo, edit.continueSerialNo);
    await assert.rejects(invoke('compile', { ...edit, output: path.join(directory, 'bad-map.json'),
      sourceHitPoints: [24] }, 'invalid-mapping'), /源曲落点/);
    assert.ok(infillFrozen.fields.infillLyrics.startsWith('[Instrumental Break:'));
    const spanSec = Number(infillFrozen.fields.endSeconds) - Number(infillFrozen.fields.startSeconds);
    const candLen = Math.round(spanSec * 44100);
    const candQuiet = new m.Pcm({ length: candLen, sampleRate: 44100, numberOfChannels: 2 });
    const candLoud = new m.Pcm({ length: candLen, sampleRate: 44100, numberOfChannels: 2 });
    for (let n = 0; n < candLen; n++) for (let c = 0; c < 2; c++) {
      candQuiet.channels[c][n] = 0.03 * Math.sin(2 * Math.PI * 220 * n / 44100);
      candLoud.channels[c][n] = 0.55 * Math.sin(2 * Math.PI * 440 * n / 44100);
    }
    const savedQuiet = await m.saveAudio(engine, candQuiet, path.join(directory, 'infill-cand-0.wav'));
    const savedLoud = await m.saveAudio(engine, candLoud, path.join(directory, 'infill-cand-1.wav'));
    await assert.rejects(invoke('process', {
      operation: 'suno-infill-fit', source: shiftedSaved.file, candidates: [savedQuiet.file, savedLoud.file],
      start: Number(infillFrozen.fields.startSeconds), end: Number(infillFrozen.fields.endSeconds),
      project: longProject, targetKind: 'climax', output: path.join(directory, 'infill-fitted.wav'),
    }, 'suno-infill-fit'), /整曲|片段|原生|上下文|原曲/);
    await assert.rejects(fs.access(path.join(directory, 'infill-fitted.wav')));
  });
  await t.test('section-conform preserves pending repairs as a draft rather than a completed BGM', async () => {
    const p = { ...bound, duration: 20, cues: [{ ...bound.cues[0], start: 0, end: 10 }, { ...bound.cues[1], start: 10, end: 20 }], hitPoints: [10], motionGuide: undefined };
    const result = await invoke('process', { operation: 'section-conform', source: original.file, project: p, output: path.join(directory, 'section-draft.wav') }, 'section-draft');
    assert.equal(result.accepted, false); assert.equal(result.draftOnly, true); assert.ok(result.report.repairRanges.length);
    assert.equal(result.listeningVerified, false); assert.equal(result.musicalContinuityVerified, false);
    const persisted = await m.json(result.audio.file + '.json'); assert.equal(persisted.accepted, false); assert.ok(persisted.report.placements.length);
  });
  await t.test('partial replacement preserves every unselected PCM sample', async () => {
    const patch = new m.Pcm({ length: 44100 * 2, sampleRate: 44100, numberOfChannels: 2 });
    for (const channel of patch.channels) for (let n = 0; n < channel.length; n++) channel[n] = .05 * Math.sin(2 * Math.PI * 660 * n / 44100);
    const replacement = await m.saveAudio(engine, patch, path.join(directory, 'region-source.wav'));
    const result = await invoke('process', { operation: 'region', source: original.file, replacement: replacement.file, start: 2, end: 4, output: path.join(directory, 'region.wav') }, 'region');
    assert.equal(result.report.outsideSelectionPreserved, true); const output = await m.decode({}, result.audio.file);
    for (let c = 0; c < 2; c++) { assert.deepEqual(output.channels[c].subarray(0, 88200), source.channels[c].subarray(0, 88200)); assert.deepEqual(output.channels[c].subarray(176400), source.channels[c].subarray(176400)); }
  });
  await t.test('SFX placement renders a real independent track', async () => {
    const cue = { id: 'cue1', eventId: 'impact', layer: 'action', start: 1, end: 3, anchorTime: 1, evidenceTimes: [1], query: 'fixture', description: 'Synthetic QA event', confidence: 1, distance: 'mid', placement: 'attack', priority: 1, timingUncertaintySeconds: .1, gainDb: -6, pan: 0, enabled: true };
    const result = await invoke('process', { operation: 'sfx', duration: 6, cues: [{ file: path.join(directory, 'region-source.wav'), asset: { id: 'test-sfx', name: 'Synthetic', folder: 'QA', bytes: 1, url: '', listeningVerified: false }, cue }],
      mix: { layers: { environment: 100, action: 100, human: 100, atmosphere: 100, rhythm: 100 }, muted: [], effects: 100, original: 100, bgm: 75 }, output: path.join(directory, 'sfx.wav') }, 'sfx');
    assert.equal(result.report.usedCues, 1); assert.equal(result.audio.sampleRate, 48000);
  });
  await t.test('mix/export retains actual picture stream and fully decodes', async () => {
    const result = await invoke('export', { projectDirectory: directory, video, audio: original.file, musicVolume: .5, originalVolume: .3, output: path.join(directory, 'scored.mp4') });
    assert.equal(result.videoStreamCopied, true); assert.equal(result.fullDecodeVerified, true); assert.equal(result.listeningVerified, false);
  });
  await t.test('version adoption, delete and restore retain the original file', async () => {
    let result = await invoke('history', { projectDirectory: directory, action: 'add', file: original.file, route: 'structure-original', provider: 'offline-fixture' });
    const id = result.versions[0].id;
    result = await invoke('history', { projectDirectory: directory, action: 'adopt', id }, 'adopt'); assert.equal(result.versions[0].adopted, true);
    result = await invoke('history', { projectDirectory: directory, action: 'delete', id }, 'delete'); assert.equal(result.versions[0].deleted, true);
    result = await invoke('history', { projectDirectory: directory, action: 'restore', id }, 'restore'); assert.equal(result.versions[0].deleted, false); assert.equal(await m.hashFile(original.file), original.sha256);
  });
  await t.test('actual API capabilities respond through the headless local bridge with no submission', async () => {
    const result = await invoke('api', { projectDirectory: directory, route: '/api/music/capabilities' }, 'api-capabilities');
    assert.ok(result && typeof result === 'object'); await m.writeJson(path.join(directory, 'capabilities-result.json'), result);
    assert.deepEqual(await fs.readdir(path.join(directory, 'references', 'bgm', 'mupu', 'jobs')), []);
  });
  await t.test('tampered frozen prompt is rejected before any provider can run', async () => {
    const request = await m.json(path.join(directory, 'stable-audio3.request.json')); request.fields.prompt += 'changed';
    await m.writeJson(path.join(directory, 'tampered-request.json'), request);
    await assert.rejects(invoke('submit', { projectDirectory: directory, requestFile: path.join(directory, 'tampered-request.json') }, 'tampered-submit'), /校验失败/);
  });
  await t.test('paused production manifest prevents submission before any host starts', async () => {
    await m.writeJson(path.join(directory, 'production-manifest.json'), { stop: { requested: true } });
    await assert.rejects(invoke('submit', { projectDirectory: directory, requestFile: path.join(directory, 'stable-audio3.request.json') }, 'paused-submit'), /暂停/);
  });
  await m.writeJson(path.join(directory, 'verification.json'), { paidSubmissions: 0, projectDirectory: directory, inputVideo: video, generatedMusic: false, syntheticFixturesOnly: true, verifiedAt: new Date().toISOString() });
});
