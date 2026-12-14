import { audioBufferToWav } from './score-engine';
import { stampRecordedWebmDuration } from './webm-duration';
import { decodeFloatWav, wavMix } from './audio-pcm';

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href=url; a.download=name; a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 30000);
}
export async function decodeAudio(blob: Blob): Promise<AudioBuffer> {
  const bytes = await blob.arrayBuffer();
  const lossless = decodeFloatWav(bytes);
  if (lossless) return lossless;
  const ctx = new AudioContext();
  try { return await ctx.decodeAudioData(bytes); }
  finally { await ctx.close(); }
}
export async function exportWav(buffer: AudioBuffer, gain: number, duration: number, fadeIn: number, fadeOut: number) {
  return audioBufferToWav(wavMix(buffer, gain, duration, fadeIn, fadeOut));
}

/** Browser-native realtime export. Source files are never sent to a server. */
export async function exportMixedVideo(options: {
  videoUrl: string; audioBuffer: AudioBuffer; duration: number;
  width: number; height: number; musicVolume: number; originalVolume: number;
  fadeIn: number; fadeOut: number; onProgress?: (n:number)=>void; signal?: AbortSignal;
  maxWidth?: number; maxHeight?: number; videoBitsPerSecond?: number;
}): Promise<{blob: Blob; extension: string}> {
  if(typeof MediaRecorder==='undefined')throw new Error('当前浏览器不支持合成视频，请导出 WAV 后在剪辑软件中合成。');
  const choices=[{type:'video/webm;codecs=vp9,opus',ext:'webm'},{type:'video/webm;codecs=vp8,opus',ext:'webm'},{type:'video/mp4',ext:'mp4'}];
  const format=choices.find(c=>MediaRecorder.isTypeSupported(c.type));
  if(!format)throw new Error('当前浏览器没有可用的视频编码器，请导出 WAV。');
  const v=document.createElement('video'); v.src=options.videoUrl; v.playsInline=true; v.preload='auto';
  v.style.cssText='position:fixed;width:2px;height:2px;left:-100px;bottom:0;opacity:.01;pointer-events:none';
  document.body.appendChild(v);
  const ctx=new AudioContext();
  let raf=0, recorder: MediaRecorder|undefined, timer: ReturnType<typeof setTimeout>|undefined, timedOut=false;
  const streams: MediaStream[]=[];
  try {
    await ctx.resume();
    await new Promise<void>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('视频读取超时。')),15000);
      v.onloadeddata=()=>{clearTimeout(timeout);resolve();};
      v.onerror=()=>{clearTimeout(timeout);reject(new Error('视频编码不受当前浏览器支持。'));};
      if(v.readyState>=2){clearTimeout(timeout);resolve();}
    });
    if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
    const scale=Math.min(1,(options.maxWidth??1280)/options.width,(options.maxHeight??720)/options.height);
    const canvas=document.createElement('canvas'); canvas.width=Math.max(2,Math.floor(options.width*scale/2)*2); canvas.height=Math.max(2,Math.floor(options.height*scale/2)*2);
    const g=canvas.getContext('2d'); if(!g)throw new Error('无法创建画面合成器。');
    const videoStream=canvas.captureStream(30); streams.push(videoStream);
    const destination=ctx.createMediaStreamDestination(); streams.push(destination.stream);
    const original=ctx.createMediaElementSource(v), originalGain=ctx.createGain(); originalGain.gain.value=options.originalVolume/100;
    original.connect(originalGain).connect(destination);
    const music=ctx.createBufferSource(); music.buffer=options.audioBuffer;
    const musicGain=ctx.createGain(); musicGain.gain.value=0;
    music.connect(musicGain).connect(destination);
    const mixed=new MediaStream([...videoStream.getVideoTracks(),...destination.stream.getAudioTracks()]); streams.push(mixed);
    recorder=new MediaRecorder(mixed,{mimeType:format.type,videoBitsPerSecond:options.videoBitsPerSecond??5000000,audioBitsPerSecond:192000});
    const chunks: Blob[]=[];
    const completed=new Promise<Blob>((resolve,reject)=>{
      recorder!.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
      recorder!.onstop=()=>timedOut?reject(new Error('视频合成超时，未导出不完整文件。请保持页面在前台重试，或导出 WAV。')):resolve(new Blob(chunks,{type:format.type}));
      recorder!.onerror=()=>reject(new Error('视频编码失败，请尝试导出 WAV。'));
      const abort=()=>{v.pause();if(recorder?.state==='recording')recorder.stop();reject(new DOMException('已取消','AbortError'));};
      options.signal?.addEventListener('abort',abort,{once:true});
      recorder!.addEventListener('stop',()=>options.signal?.removeEventListener('abort',abort),{once:true});
    });
    // Integrate the rate we actually applied; wall-clock time is not the
    // buffer position once playbackRate has been adjusted.
    let startedAt=ctx.currentTime, lastAudioClock=startedAt, audioPosition=0, playbackRate=1;
    const draw=()=>{
      g.drawImage(v,0,0,canvas.width,canvas.height);
      options.onProgress?.(Math.min(99,100*v.currentTime/options.duration));
      const now=ctx.currentTime;
      audioPosition+=Math.max(0,now-lastAudioClock)*playbackRate;
      lastAudioClock=now;
      const drift=audioPosition-v.currentTime;
      playbackRate=Math.max(.97,Math.min(1.03,1-drift*.12));
      music.playbackRate.setValueAtTime(playbackRate,now);
      if(v.ended || v.currentTime>=options.duration-.04){ if(recorder?.state==='recording')recorder.stop(); return; }
      raf=requestAnimationFrame(draw);
    };
    g.drawImage(v,0,0,canvas.width,canvas.height);
    const gain=options.musicVolume/100;
    v.currentTime=0;
    await v.play();
    startedAt=ctx.currentTime;
    lastAudioClock=startedAt;
    audioPosition=Math.min(v.currentTime,Math.max(0,options.audioBuffer.duration-.001));
    musicGain.gain.setValueAtTime(options.fadeIn>0?0:gain,startedAt);
    if(options.fadeIn>0)musicGain.gain.linearRampToValueAtTime(gain,startedAt+Math.min(options.fadeIn,options.duration/3));
    musicGain.gain.setValueAtTime(gain,startedAt+Math.max(0,options.duration-options.fadeOut));
    if(options.fadeOut>0)musicGain.gain.linearRampToValueAtTime(0,startedAt+options.duration);
    recorder.start(500); music.start(startedAt,audioPosition); draw();
    timer=setTimeout(()=>{timedOut=true;if(recorder?.state==='recording')recorder.stop();},(options.duration+8)*1000);
    const recorded=await completed;
    if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
    const actualDuration=Math.min(options.duration,v.currentTime);
    const blob=format.ext==='webm'?await stampRecordedWebmDuration(recorded,actualDuration):recorded;
    if(blob.size<1024)throw new Error('导出文件为空，请在桌面浏览器中重试。');
    options.onProgress?.(100);
    return {blob,extension:format.ext};
  } finally {
    cancelAnimationFrame(raf); if(timer)clearTimeout(timer);
    v.pause();v.removeAttribute('src');v.load();v.remove();
    if(recorder?.state==='recording')recorder.stop();
    streams.forEach(s=>s.getTracks().forEach(t=>t.stop()));
    await ctx.close();
  }
}
