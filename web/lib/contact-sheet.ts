import type { VideoFrame, VideoInfo } from './video-analysis';

export type VisionContactSheet = {
  jpeg: Blob;
  frameTimes: number[];
  width: 1600;
  height: 900;
};

const WIDTH = 1600;
const HEIGHT = 900;
const COLUMNS = 3;
const ROWS = 3;
const LABEL_HEIGHT = 34;

/** Choose nine distinct frames at the middle of each ninth of the clip. Each row is one third. */
export function selectContactSheetFrames(info: VideoInfo, mode: 'standard' | 'narrative' = 'standard'): VideoFrame[] {
  if (!Number.isFinite(info.duration) || info.duration <= 0) throw new Error('视频时长无效，无法制作关键帧联系表。');
  const frames = info.frames
    .filter(frame => Number.isFinite(frame.time) && frame.time >= 0 && frame.time <= info.duration && /^data:image\/jpeg;base64,/.test(frame.dataUrl))
    .sort((a, b) => a.time - b.time);
  if (mode === 'narrative') {
    // Decoder seeks can land on the same real frame. Never duplicate evidence.
    const distinct = frames.filter((frame, index) => index === 0 || frame.time > frames[index - 1].time);
    if (distinct.length < 4) throw new Error('实际有效关键帧不足 4 张，尚不能完成复杂叙事分析。');
    if (distinct.length <= 32) return distinct;
    // Current analysis samples at most 32 frames; bound imported/test inputs too.
    return Array.from({ length: 32 }, (_, index) => distinct[Math.round(index * (distinct.length - 1) / 31)]);
  }
  if (frames.length < 9) throw new Error('有效关键帧不足 9 张，无法制作视觉分析联系表。');

  const selected: VideoFrame[] = [];
  for (let slot = 0; slot < 9; slot++) {
    const target = info.duration * (slot + 0.5) / 9;
    const left = selected.length ? frames.indexOf(selected[selected.length - 1]) + 1 : 0;
    // Reserve one frame for each remaining slot, so the grid always advances in time.
    const right = frames.length - (9 - slot);
    let best = left;
    for (let index = left + 1; index <= right; index++) {
      if (Math.abs(frames[index].time - target) < Math.abs(frames[best].time - target)) best = index;
    }
    selected.push(frames[best]);
  }
  return selected;
}

function timecode(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds - minutes * 60;
  return `${String(minutes).padStart(2, '0')}:${remaining.toFixed(2).padStart(5, '0')}`;
}

function loadFrame(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => image.naturalWidth > 0 && image.naturalHeight > 0
      ? resolve(image)
      : reject(new Error('关键帧图片没有可解码的尺寸。'));
    image.onerror = () => reject(new Error('无法解码关键帧图片。'));
    image.src = dataUrl;
  });
}

/** Build a compact JPEG locally from existing sampled frames; the source video is never uploaded. */
export async function buildVisionContactSheet(info: VideoInfo, mode: 'standard' | 'narrative' = 'standard'): Promise<VisionContactSheet> {
  if (typeof document === 'undefined') throw new Error('请在浏览器中制作视觉联系表。');
  const frames = selectContactSheetFrames(info, mode);
  const columns = mode === 'narrative' ? 8 : COLUMNS;
  const rows = mode === 'narrative' ? 4 : ROWS;
  const labelHeight = mode === 'narrative' ? 26 : LABEL_HEIGHT;
  const images = await Promise.all(frames.map(frame => loadFrame(frame.dataUrl)));
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('当前浏览器无法创建视觉联系表。');
  context.fillStyle = '#111111';
  context.fillRect(0, 0, WIDTH, HEIGHT);

  for (let index = 0; index < frames.length; index++) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const left = Math.floor(column * WIDTH / columns);
    const right = Math.floor((column + 1) * WIDTH / columns);
    const top = Math.floor(row * HEIGHT / rows);
    const bottom = Math.floor((row + 1) * HEIGHT / rows);
    const cellWidth = right - left;
    const pictureHeight = bottom - top - labelHeight;
    const image = images[index];
    const scale = Math.min(cellWidth / image.naturalWidth, pictureHeight / image.naturalHeight);
    const imageWidth = image.naturalWidth * scale;
    const imageHeight = image.naturalHeight * scale;
    context.drawImage(image, left + (cellWidth - imageWidth) / 2, top + (pictureHeight - imageHeight) / 2, imageWidth, imageHeight);
    context.fillStyle = '#111111';
    context.fillRect(left, bottom - labelHeight, cellWidth, labelHeight);
    context.font = `${mode === 'narrative' ? 16 : 22}px Arial, sans-serif`;
    context.fillStyle = '#ffffff';
    context.fillText(`${mode === 'narrative' ? `${index + 1} · ` : ''}${timecode(frames[index].time)}`,
      left + (mode === 'narrative' ? 8 : 12), bottom - (mode === 'narrative' ? 7 : 8));
  }

  const jpeg = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('视觉联系表 JPEG 编码失败。')), 'image/jpeg', 0.84);
  });
  return { jpeg, frameTimes: frames.map(frame => Number(frame.time.toFixed(3))), width: WIDTH, height: HEIGHT };
}
