/* Local encoder worker. Unmodified lamejs 1.2.1 is loaded as a separate library.
 * License and complete upstream source: /vendor/lamejs-LICENSE.txt,
 * /vendor/lamejs-COPYING.txt, /vendor/lamejs-1.2.1-source.tgz.
 * Upstream: https://github.com/zhuker/lamejs
 */
importScripts('/vendor/lame.min.js');

self.onmessage = function (event) {
  try {
    const { left, right, sampleRate, bitrate } = event.data;
    const l = new Float32Array(left), r = new Float32Array(right);
    if (!l.length || l.length !== r.length || ![32000, 44100, 48000].includes(sampleRate) || ![128, 192, 320].includes(bitrate)) {
      throw new Error('Invalid audio input');
    }
    const encoder = new lamejs.Mp3Encoder(2, sampleRate, bitrate);
    const chunks = [];
    let total = 0;
    const push = bytes => { if (bytes.length) { const copy = new Uint8Array(bytes); chunks.push(copy); total += copy.length; } };
    const pcm = value => { const n = Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0)); return Math.round(n < 0 ? n * 32768 : n * 32767); };
    for (let offset = 0, block = 0; offset < l.length; offset += 1152, block++) {
      const size = Math.min(1152, l.length - offset);
      const lb = new Int16Array(size), rb = new Int16Array(size);
      for (let i = 0; i < size; i++) { lb[i] = pcm(l[offset + i]); rb[i] = pcm(r[offset + i]); }
      push(encoder.encodeBuffer(lb, rb));
      if (block % 32 === 0) self.postMessage({ type: 'progress', progress: Math.round((offset + size) / l.length * 99) });
    }
    push(encoder.flush());
    if (!total) throw new Error('Empty MP3 result');
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; }
    self.postMessage({ type: 'done', buffer: result.buffer }, [result.buffer]);
  } catch (_) { self.postMessage({ type: 'error' }); }
};
