/** Local MP3 encoding in a dedicated worker; audio never leaves this browser. */
export async function exportMp3(
  buffer: AudioBuffer,
  bitrate: 128 | 192 | 320 = 192,
  onProgress?: (progress: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  if (typeof Worker === 'undefined') throw new Error('当前浏览器无法运行 MP3 编码器，请改为导出 WAV。');
  if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) {
    throw new Error('MP3 导出需要有效音轨。');
  }
  if (![128, 192, 320].includes(bitrate)) throw new Error('请选择 128、192 或 320 kbps。');
  if (![32000, 44100, 48000].includes(buffer.sampleRate)) {
    throw new Error('MP3 导出需要 32、44.1 或 48 kHz 音轨，请先使用 WAV。');
  }
  const aborted = () => signal?.reason instanceof Error ? signal.reason : new DOMException('MP3 导出已取消', 'AbortError');
  if (signal?.aborted) throw aborted();
  return new Promise<Blob>((resolve, reject) => {
    let worker: Worker;
    try { worker = new Worker('/mupu-mp3-worker.js'); }
    catch { reject(new Error('MP3 编码器无法加载，请重试或导出 WAV。')); return; }
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: Error, blob?: Blob) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      worker.terminate();
      if (error) reject(error);
      else if (blob) { onProgress?.(100); resolve(blob); }
    };
    const cancel = () => finish(aborted());
    signal?.addEventListener('abort', cancel, { once: true });
    timer = setTimeout(() => finish(new Error('MP3 编码超时，请改用 WAV 或缩短片段。')), 120_000);
    worker.onerror = () => finish(new Error('MP3 编码失败，请重试或导出 WAV。'));
    worker.onmessage = (event: MessageEvent<{ type: string; progress?: number; buffer?: ArrayBuffer; message?: string }>) => {
      if (done) return;
      if (event.data.type === 'progress') onProgress?.(Math.max(0, Math.min(99, event.data.progress ?? 0)));
      else if (event.data.type === 'done' && event.data.buffer?.byteLength) {
        finish(undefined, new Blob([event.data.buffer], { type: 'audio/mpeg' }));
      } else if (event.data.type === 'error') finish(new Error('音轨没有成功编码为 MP3，请改为导出 WAV。'));
    };
    try {
      onProgress?.(0);
      // Transfer copies: the original AudioBuffer remains available for playback.
      const left = new Float32Array(buffer.getChannelData(0));
      const right = new Float32Array(buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1)));
      worker.postMessage({ left: left.buffer, right: right.buffer, sampleRate: buffer.sampleRate, bitrate }, [left.buffer, right.buffer]);
    } catch (error) { finish(error instanceof Error ? error : new Error('MP3 编码初始化失败。')); }
  });
}
