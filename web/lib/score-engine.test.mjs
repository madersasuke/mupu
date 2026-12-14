import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { renderScore } from './score-engine.ts';

// Capture the public AudioNode scheduling contract, including synthesized buffer
// contents. This avoids pretending browser convolution is bit deterministic
// across processes while checking seeded random consumption and every note.
function captureContext() {
  const calls = [], buffers = [];
  let id = 0;
  const serialize = value => ArrayBuffer.isView(value) ? Array.from(value) : value?.qaId ?? value;
  class Buffer {
    constructor(channels, length, rate) { this.qaId = `buffer${buffers.length}`; this.numberOfChannels = channels; this.length = length; this.sampleRate = rate; this.duration = length / rate; this.channels = Array.from({ length: channels }, () => new Float32Array(length)); buffers.push(this); }
    getChannelData(channel) { return this.channels[channel]; }
  }
  const param = name => new Proxy({ value: 0 }, {
    get(target, key) { if (key === 'value') return target.value; return (...args) => calls.push([name, key, ...args.map(serialize)]); },
    set(target, key, value) { target[key] = value; calls.push([name, key, serialize(value)]); return true; },
  });
  const node = type => {
    const name = `${type}${id++}`, target = { qaId: name };
    return new Proxy(target, {
      get(target, key) {
        if (key in target) return target[key];
        if (['gain', 'frequency', 'detune', 'Q', 'pan', 'threshold', 'knee', 'ratio', 'attack', 'release'].includes(key)) return target[key] = param(`${name}.${key}`);
        return (...args) => { calls.push([name, key, ...args.map(serialize)]); };
      },
      set(target, key, value) { target[key] = value; calls.push([name, key, serialize(value)]); return true; },
    });
  };
  class Context {
    constructor(channels, frames, rate) { this.destination = node('destination'); this.numberOfChannels = channels; this.length = frames; this.sampleRate = rate; }
    createBuffer(channels, length, rate) { return new Buffer(channels, length, rate); }
    createGain() { return node('gain'); } createBiquadFilter() { return node('filter'); }
    createConvolver() { return node('convolver'); } createDynamicsCompressor() { return node('compressor'); }
    createOscillator() { return node('oscillator'); } createBufferSource() { return node('source'); }
    createStereoPanner() { return node('panner'); }
    createPeriodicWave(...args) { calls.push(['periodicWave', ...args.map(serialize)]); return { qaId: `wave${id++}` }; }
    async startRendering() { return new Buffer(this.numberOfChannels, this.length, this.sampleRate); }
  }
  const hash = () => {
    const digest = createHash('sha256').update(JSON.stringify(calls));
    for (const buffer of buffers) for (const channel of buffer.channels) digest.update(BufferGlobal.from(channel.buffer));
    return digest.digest('hex');
  };
  return { Context, calls, hash, buffers };
}
const BufferGlobal = Buffer;
const options = { duration: 8, bpm: 120, style: 'epic', seed: 1234, intensity: 60, fadeIn: .05, fadeOut: .4,
  hitPoints: [2, 5], cues: [{ id: 'A01', start: 0, end: 8, label: 'same picture energy', emotion: 'neutral', energy: 60, description: 'same motion' }] };
async function capture(input, includeBuffers = false) {
  const spy = captureContext(), old = globalThis.OfflineAudioContext;
  globalThis.OfflineAudioContext = spy.Context;
  try { await renderScore(input); return { calls: spy.calls, hash: spy.hash(), ...(includeBuffers ? { buffers: spy.buffers } : {}) }; }
  finally { globalThis.OfflineAudioContext = old; }
}

test('standard default and explicit mode schedule identical notes, envelopes and seeded buffers', async () => {
  // Captured before the optional arrangement control was added. Includes every
  // note/envelope operation and every seeded synthesis-buffer sample.
  const beforeArrangement = {
    epic: '6e0b85521f718e661f4c83baa88f2adb92cd214ea7724ba4d3e16766defa66ab',
    ambient: 'f0be0455d39a56ab77aa126b1be415f328c7452f35d8c6ff0e05e597518e47fe',
    emotional: 'a739b554751a01a2e5391881c40c6dabfef9bf6157ba724b1dba84d663222d36',
    guofeng: '574af8f21fac16a4e4e392ce36d7d274e898f52f909fd85b5efcbf62d5b52528',
    tension: '8fae62ce8f346cca11c81feb9a799b7c2a1bc6615165dfb7b906d1ff7a7f9b5b',
    electronic: 'a5739dc5e412e4da6d120c9aae684d8afdaf48ceeef58262e135bbafe92b04f5',
  };
  for (const style of ['epic', 'ambient', 'emotional', 'guofeng', 'tension', 'electronic']) {
    const implicit = await capture({ ...options, style }), explicit = await capture({ ...options, style, scoringMode: 'standard' });
    assert.equal(implicit.hash, beforeArrangement[style], `${style}: standard synthesis changed from the pre-arrangement recording`);
    assert.equal(explicit.hash, implicit.hash, style);
    // Optional narrative data in a standard project must not consume RNG or
    // alter a note, including after restoring an older composition.
    const annotated = await capture({ ...options, style, cues: options.cues.map(cue => ({ ...cue, narrative: { mood: 'joyful', tension: 90, transition: 'sudden' } })) });
    assert.equal(annotated.hash, implicit.hash, style);
  }
});

test('equal-energy narrative moods change oscillator pitches and note gates, not just master gain', async () => {
  const render = mood => capture({ ...options, scoringMode: 'narrative', cues: options.cues.map(cue => ({ ...cue, narrative: { mood, tension: 50, transition: 'gradual' } })) });
  const joy = await render('joyful'), suspense = await render('suspenseful'), heroic = await render('heroic');
  const pitches = calls => calls.filter(row => /oscillator\d+\.frequency/.test(row[0]) && row[1] === 'value').map(row => row[2]);
  assert.notDeepEqual(pitches(joy.calls), pitches(suspense.calls));
  assert.notDeepEqual(pitches(heroic.calls), pitches(suspense.calls));
  const stops = calls => calls.filter(row => /^source/.test(row[0]) && row[1] === 'stop').map(row => row[2]);
  assert.notDeepEqual(stops(joy.calls), stops(suspense.calls));
  assert.equal(new Set([joy.hash, suspense.hash, heroic.hash]).size, 3);
});

const withArrangement = arrangement => ({ ...options, style: 'guofeng', hitPoints: [], scoringMode: 'narrative', cues: options.cues.map(cue => ({ ...cue,
  narrative: { mood: 'neutral', tension: 50, transition: 'gradual', arrangement } })) });

test('all explicit lead roles change actual synthesis while preserving the same musical identity', async () => {
  const signatures = new Set();
  for (const lead of ['ensemble', 'plucked', 'bowed', 'wind', 'piano', 'guitar', 'synth']) {
    const rendered = await capture(withArrangement({ style: 'lyrical', lead, groove: 'pulse', articulation: 'mixed' }));
    signatures.add(rendered.hash);
    if (lead === 'bowed' || lead === 'wind' || lead === 'synth') assert.ok(rendered.calls.filter(row => row[0] === 'periodicWave').length > 2, `${lead} must create an actual sustained harmonic waveform`);
  }
  assert.equal(signatures.size, 7, 'instrument-role labels alone cannot satisfy a changed synthesis requirement');
});

test('bowed and wind sustained roles schedule long oscillator gates instead of decaying pluck buffers', async () => {
  const render = lead => capture(withArrangement({ style: 'resolving', lead, groove: 'suspended', articulation: 'sustained' }));
  const bowed = await render('bowed'), wind = await render('wind'), plucked = await render('plucked');
  const waves = calls => calls.filter(row => row[0] === 'periodicWave').map(row => row[2]);
  assert.notDeepEqual(waves(bowed.calls), waves(wind.calls));
  assert.ok(waves(bowed.calls).length > waves(plucked.calls).length);
  const longOscillatorGates = calls => calls.filter(row => /^oscillator/.test(row[0]) && row[1] === 'start')
    .filter(start => calls.some(stop => stop[0] === start[0] && stop[1] === 'stop' && stop[2] - start[2] >= 3.8));
  assert.ok(longOscillatorGates(bowed.calls).length, 'the final tonic must remain a real long oscillator tone');
  assert.ok(longOscillatorGates(wind.calls).length);
});

test('plucked and guitar roles use different real excitation PCM rather than renaming one buffer', async () => {
  const plucked = await capture(withArrangement({ style: 'driving', lead: 'plucked', groove: 'driving', articulation: 'short' }), true);
  const guitar = await capture(withArrangement({ style: 'driving', lead: 'guitar', groove: 'driving', articulation: 'short' }), true);
  const tone = result => result.buffers.find(buffer => buffer.numberOfChannels === 1 && [3 * 44100, Math.ceil(2.8 * 44100)].includes(buffer.length));
  const pluckTone = tone(plucked), guitarTone = tone(guitar);
  assert.ok(pluckTone); assert.ok(guitarTone);
  const rms = samples => Math.sqrt(samples.reduce((sum, n) => sum + n * n, 0) / samples.length);
  assert.ok(rms(pluckTone.channels[0].subarray(200, 4200)) > .01);
  assert.ok(rms(guitarTone.channels[0].subarray(200, 4200)) > .01);
  assert.notEqual(createHash('sha256').update(Buffer.from(pluckTone.channels[0].buffer)).digest('hex'), createHash('sha256').update(Buffer.from(guitarTone.channels[0].buffer)).digest('hex'));
});

test('real offline Web Audio renders distinct arranged timbres with unchanged mood and tempo', { skip: process.env.MUPU_TEST_WEB_AUDIO !== '1' }, async () => {
  const { createRequire } = await import('node:module'), { readFileSync } = await import('node:fs'), path = await import('node:path'), os = await import('node:os');
  const { createServer } = await import('node:http'), { once } = await import('node:events');
  const require = createRequire(import.meta.url), ts = require('../node_modules/typescript');
  const { chromium } = require(path.join(os.tmpdir(), 'mupu-playwright-verify/node_modules/playwright-core'));
  const server = createServer((request, response) => {
    const name = new URL(request.url, 'http://127.0.0.1').pathname;
    if (name === '/') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<!doctype html><title>Isolated arrangement PCM test</title>'); return; }
    if (!['/score-engine.js', '/narrative-arrangement.js', '/motion-music-guide.js'].includes(name)) { response.writeHead(404); response.end(); return; }
    const source = readFileSync(new URL('.' + name.replace('.js', '.ts'), import.meta.url), 'utf8');
    const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replace(/(['"])\.\/([a-z-]+)(?:\.ts)?\1/g, "'/$2.js'");
    response.writeHead(200, { 'Content-Type': 'text/javascript' }); response.end(js);
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
    const context = await browser.newContext(), page = await context.newPage();
    await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
    await page.goto(origin);
    const result = await page.evaluate(async input => {
      const { renderScore } = await import('/score-engine.js');
      const buffers = {}, statistics = {};
      for (const lead of ['plucked', 'bowed', 'wind']) {
        const value = { ...input, cues: input.cues.map(cue => ({ ...cue, narrative: { ...cue.narrative, arrangement: { style: 'lyrical', lead, groove: 'suspended', articulation: 'sustained' } } })) };
        const buffer = await renderScore(value), pcm = buffer.getChannelData(0);
        let squares = 0, finite = true; for (const n of pcm) { squares += n * n; finite &&= Number.isFinite(n); }
        buffers[lead] = pcm; statistics[lead] = { length: buffer.length, rate: buffer.sampleRate, channels: buffer.numberOfChannels, rms: Math.sqrt(squares / pcm.length), finite, first: pcm[0], last: pcm.at(-1) };
      }
      const differences = {};
      for (const [left, right] of [['plucked', 'bowed'], ['plucked', 'wind'], ['bowed', 'wind']]) {
        const a = buffers[left], b = buffers[right]; let dot = 0, aa = 0, bb = 0;
        for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
        const gain = dot / aa; let residual = 0; for (let i = 0; i < a.length; i++) residual += (b[i] - gain * a[i]) ** 2;
        differences[left + '/' + right] = { normalizedResidualRms: Math.sqrt(residual / bb), correlation: dot / Math.sqrt(aa * bb) };
      }
      return { statistics, differences };
    }, withArrangement({ style: 'lyrical', lead: 'bowed', groove: 'suspended', articulation: 'sustained' }));
    for (const stats of Object.values(result.statistics)) { assert.equal(stats.length, 8 * 44100); assert.equal(stats.rate, 44100); assert.equal(stats.channels, 2); assert.equal(stats.finite, true); assert.ok(stats.rms > .001); assert.equal(Math.abs(stats.first), 0); assert.equal(Math.abs(stats.last), 0); }
    for (const difference of Object.values(result.differences)) assert.ok(difference.normalizedResidualRms > .02, 'actual timbral differences must exceed browser noise and master gain changes');
    console.log(JSON.stringify({ realOfflineArrangementPcm: result, inferencePosts: 0 }));
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
});
