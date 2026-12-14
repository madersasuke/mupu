'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { probeVideo, fitBgm, muxBgm } = require('./bgm-media.cjs');

const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const json = (filename, value) => fs.writeFile(filename, JSON.stringify(value));

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mupu-media-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const videoPath = path.join(directory, 'picture.mp4');
  const candidate = path.join(directory, 'candidate.flac');
  await fs.writeFile(videoPath, 'original picture bytes');
  await fs.writeFile(candidate, 'original music bytes');
  const job = {
    schemaVersion: 1, id: crypto.randomUUID(), workDir: directory, videoDuration: 1,
    video: { path: videoPath, sha256: sha('original picture bytes'), duration: 1 },
    abcSha256: sha('abc'), scoreSha256: sha('frozen score'),
    scoreOptions: { duration: 1, hitPoints: [], cues: [] },
  };
  const calls = [];
  const packets = Array.from({ length: 25 }, (_, index) => ({
    pts_time: (index * 0.04).toFixed(6), dts_time: (index * 0.04).toFixed(6), duration_time: '0.040000',
  }));
  const metadata = filename => filename === candidate || filename.endsWith('.flac') ? {
    streams: [{ index: 0, codec_type: 'audio', sample_rate: '4000', channels: 1, duration: String(options.audioDuration || 1) }],
    format: { duration: String(options.audioDuration || 1) },
  } : {
    streams: [{ index: 0, codec_type: 'video', width: 640, height: 360,
      avg_frame_rate: '25/1', r_frame_rate: '25/1', time_base: '1/12800', nb_frames: '25', duration: '1.000' },
      ...(options.originalAudio || filename !== videoPath ? [{ index: 1, codec_type: 'audio', sample_rate: '4000', channels: 1,
        duration: String(filename === videoPath ? (options.originalAudioDuration || 1) : 1) }] : [])],
    format: { duration: '12.0' }, // Deliberately longer container/audio duration.
  };
  const runProcess = async (command, args) => {
    calls.push({ command, args });
    const filename = args.at(-1);
    if (command === 'ffprobe') return Buffer.from(JSON.stringify(args.includes('-show_packets') ? { packets } : metadata(filename)));
    if (args.includes('f32le')) {
      const isOutput = args[args.indexOf('-i') + 1] !== candidate && !args[args.indexOf('-i') + 1].endsWith('.flac');
      const length = 4000 * (isOutput ? 1 : (options.audioDuration || 1));
      const buffer = Buffer.alloc(length * 4);
      for (let index = 0; index < length; index++) buffer.writeFloatLE(Math.sin(index * 0.23) * (isOutput ? options.outputPeak || 0.15 : 0.15), index * 4);
      return buffer;
    }
    if (args.includes('hash')) {
      const output = args[args.indexOf('-i') + 1] !== videoPath;
      return Buffer.from(`SHA256=${sha(output && options.changedPicture ? 'changed' : 'compressed picture')}\n`);
    }
    await fs.writeFile(filename, 'new mux bytes');
    return Buffer.alloc(0);
  };
  const dependencies = { loadFrozenJob: async () => job, runProcess };
  const input = { jobDirectory: directory, ffprobe: 'ffprobe', ffmpeg: 'ffmpeg' };
  async function result(truncated = false) {
    const value = { schemaVersion: 1, jobId: job.id, scoreSha256: job.scoreSha256, provider: 'yue2',
      candidates: [{ path: candidate, filename: 'candidate.flac', sha256: sha('original music bytes'), duration: 1 }],
      generationAudit: { id: job.id, abcSha256: job.abcSha256, truncated, frames: 25, durationSeconds: 1 } };
    await json(path.join(directory, 'result.json'), value);
    return value;
  }
  return { directory, videoPath, candidate, job, calls, dependencies, input, result };
}

test('probe uses video packet timestamps, not container or audio length', async t => {
  const f = await fixture(t, { originalAudio: true, originalAudioDuration: 12 });
  const info = await probeVideo({ ...f.input, videoPath: f.videoPath }, f.dependencies);
  assert.equal(info.duration, 1);
  assert.equal(info.containerDuration, 12);
  assert.equal(info.audioDuration, 12);
  assert.equal(info.sha256, f.job.video.sha256);
  assert.equal(info.frameCount, 25);
  assert.equal(info.hasAudio, true);
});

test('native YuE truncation rejects and invalidates an old accepted report', async t => {
  const f = await fixture(t);
  await f.result(true);
  await json(path.join(f.directory, 'fit-report.json'), { accepted: true, fittedPath: 'old.wav' });
  await assert.rejects(fitBgm(f.input, f.dependencies), /截断/);
  const report = JSON.parse(await fs.readFile(path.join(f.directory, 'fit-report.json')));
  assert.equal(report.accepted, false);
  assert.equal(report.stage, 'rejected');
  assert.equal(f.calls.length, 0);
  await assert.rejects(fs.stat(path.join(f.directory, 'fit-runs')), { code: 'ENOENT' });
});

test('renaming a truncated YuE candidate and declaring manual cannot bypass native audit', async t => {
  const f = await fixture(t);
  await f.result(true);
  const renamed = path.join(f.directory, 'renamed.flac');
  await fs.copyFile(f.candidate, renamed);
  await assert.rejects(fitBgm({ ...f.input, candidates: [renamed], provider: 'manual' }, f.dependencies), /截断/);
  assert.equal(f.calls.length, 0);
});

test('external candidate requires explicit provenance', async t => {
  const f = await fixture(t);
  await assert.rejects(fitBgm({ ...f.input, candidates: [f.candidate] }, f.dependencies), /manual/);
});

test('strict whole-song acceptance writes real PCM16 WAV with exact sample count and SHA', async t => {
  const f = await fixture(t);
  const report = await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  assert.equal(report.accepted, true);
  assert.equal(report.musicFit.method, 'identity');
  assert.equal(report.creativeReviewed, false);
  const wav = await fs.readFile(report.fittedPath);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 4000 * 2);
  assert.equal(report.sampleCount, 4000);
  assert.equal(report.fittedSha256, sha(wav));
  assert.match(report.fittedPath, /fit-runs/);
});

test('length rejection (>= 2s delta) writes no fitted audio and blocks mux before running media tools', async t => {
  const f = await fixture(t, { audioDuration: 3.5 });
  const report = await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'suno' }, f.dependencies);
  assert.equal(report.accepted, false);
  assert.equal(report.fittedPath, undefined);
  f.calls.length = 0;
  await assert.rejects(muxBgm({ ...f.input, outputPath: path.join(f.directory, 'output.mp4'), audioMode: 'replace' }, f.dependencies), /合格整曲/);
  assert.equal(f.calls.length, 0);
});

test('track within 2s tolerance is accepted intact without forced stretching and muxes cleanly', async t => {
  const f = await fixture(t, { audioDuration: 1.8 });
  const report = await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'suno' }, f.dependencies);
  assert.equal(report.accepted, true);
  assert.equal(report.musicFit.method, 'identity');
  assert.equal(report.sampleCount, Math.round(1.8 * 4000));
  const muxed = await muxBgm({ ...f.input, outputPath: path.join(f.directory, 'output-2s.mp4'), audioMode: 'replace' }, f.dependencies);
  assert.equal(muxed.accepted, true);
});

test('changed video is blocked before fit or mux', async t => {
  const f = await fixture(t);
  await fs.appendFile(f.videoPath, 'edit');
  await assert.rejects(fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies), /视频已改变/);
  await assert.rejects(muxBgm({ ...f.input, outputPath: path.join(f.directory, 'output.mp4'), audioMode: 'replace' }, f.dependencies), /视频已改变/);
  assert.equal(f.calls.length, 0);
});

test('changed accepted source or WAV is blocked before mux', async t => {
  const f = await fixture(t);
  const report = await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  await fs.appendFile(report.fittedPath, 'changed');
  f.calls.length = 0;
  await assert.rejects(muxBgm({ ...f.input, outputPath: path.join(f.directory, 'output.mp4'), audioMode: 'replace' }, f.dependencies), /音轨或来源已改变/);
  assert.equal(f.calls.length, 0);
});

test('mux copies picture, validates packet content and timestamps, and does not declare creative adoption', async t => {
  const f = await fixture(t);
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  const outputPath = path.join(f.directory, 'new-output.mp4');
  const report = await muxBgm({ ...f.input, outputPath, audioMode: 'replace' }, f.dependencies);
  assert.equal(report.accepted, true);
  assert.equal(report.technicalComplete, true);
  assert.equal(report.pictureStreamUnchanged, true);
  assert.equal(report.timestampsUnchanged, true);
  assert.equal(report.creativeReviewed, false);
  assert.equal(report.adopted, false);
  assert.equal(report.bgmGainDb, 0);
  assert.equal(report.outputAudioDecoded, true);
  assert.ok(report.outputSamplePeakDbfs < 0);
  assert.equal(await fs.readFile(outputPath, 'utf8'), 'new mux bytes');
  const mux = f.calls.find(call => call.command === 'ffmpeg' && call.args.includes('aac'));
  assert.equal(mux.args[mux.args.indexOf('-c:v') + 1], 'copy');
  assert.equal(mux.args[mux.args.indexOf('-map') + 1], '0:v:0');
  assert.ok(mux.args.includes('1:a:0'));
  assert.ok(!mux.args.includes('-shortest'));
  assert.ok(!mux.args.some(value => /atrim|apad|aloop|stream_loop/.test(value)));
  await assert.rejects(muxBgm({ ...f.input, outputPath, audioMode: 'replace' }, f.dependencies), /已存在/);
});

test('picture hash mismatch rejects unpublished mux output', async t => {
  const f = await fixture(t, { changedPicture: true });
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  const outputPath = path.join(f.directory, 'bad-output.mp4');
  await assert.rejects(muxBgm({ ...f.input, outputPath, audioMode: 'replace' }, f.dependencies), /画面内容/);
  await assert.rejects(fs.stat(outputPath), { code: 'ENOENT' });
  const report = JSON.parse(await fs.readFile(path.join(f.directory, 'mux-report.json')));
  assert.equal(report.accepted, false);
});

test('mix rejects a longer original audio track instead of trimming or padding', async t => {
  const f = await fixture(t, { originalAudio: true, originalAudioDuration: 12 });
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  await assert.rejects(muxBgm({ ...f.input, outputPath: path.join(f.directory, 'output.mp4'), audioMode: 'mix' }, f.dependencies), /超长音轨/);
  assert.ok(!f.calls.some(call => call.args.includes('aac')));
});

test('mix attenuates BGM by default and reports the applied gain', async t => {
  const f = await fixture(t, { originalAudio: true });
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  const report = await muxBgm({ ...f.input, outputPath: path.join(f.directory, 'mix.mp4'), audioMode: 'mix' }, f.dependencies);
  assert.equal(report.bgmGainDb, -12);
  const mux = f.calls.find(call => call.args.includes('aac'));
  assert.match(mux.args[mux.args.indexOf('-filter_complex') + 1], /volume=-12dB/);
  assert.ok(report.limitations.some(value => /既有 BGM/.test(value)));
});

test('decoded AAC clipping is rejected without publishing output', async t => {
  const f = await fixture(t, { originalAudio: true, outputPeak: 1.2 });
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  const outputPath = path.join(f.directory, 'clipped.mp4');
  await assert.rejects(muxBgm({ ...f.input, outputPath, audioMode: 'mix', bgmGainDb: -3 }, f.dependencies), /峰值超过/);
  await assert.rejects(fs.stat(outputPath), { code: 'ENOENT' });
  const report = JSON.parse(await fs.readFile(path.join(f.directory, 'mux-report.json')));
  assert.equal(report.accepted, false);
  assert.equal(report.bgmGainDb, -3);
  assert.ok(report.outputSamplePeakDbfs > 0);
});

test('invalid BGM gain is rejected before muxing', async t => {
  const f = await fixture(t);
  await fitBgm({ ...f.input, candidates: [f.candidate], provider: 'manual' }, f.dependencies);
  f.calls.length = 0;
  await assert.rejects(muxBgm({ ...f.input, outputPath: path.join(f.directory, 'badgain.mp4'), audioMode: 'replace', bgmGainDb: 100 }, f.dependencies), /BGM 音量/);
  assert.equal(f.calls.length, 0);
});
