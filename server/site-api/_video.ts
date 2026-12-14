import { ApiError, MAX_VIDEO_BYTES, MAX_VIDEO_SECONDS } from "./_shared";

function invalidVideo(message = "视频缺少可校验的时长信息，请导出为标准 MP4 后重试。") {
  return new ApiError(422, message, "INVALID_VIDEO_METADATA");
}

function uint64(view: DataView, offset: number) {
  const value = view.getUint32(offset) * 4_294_967_296 + view.getUint32(offset + 4);
  if (!Number.isSafeInteger(value)) throw invalidVideo();
  return value;
}

function fourcc(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

type Box = { type: string; payload: number; end: number };

async function* boxes(file: Blob, start: number, end: number): AsyncGenerator<Box> {
  let offset = start;
  let count = 0;
  while (offset < end) {
    if (++count > 2048 || end - offset < 8) throw invalidVideo();
    const header = new Uint8Array(await file.slice(offset, Math.min(offset + 16, end)).arrayBuffer());
    const view = new DataView(header.buffer);
    let size = view.getUint32(0);
    let headerSize = 8;
    if (size === 1) {
      if (header.byteLength < 16) throw invalidVideo();
      size = uint64(view, 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }
    if (size < headerSize || offset + size > end) throw invalidVideo();
    yield { type: fourcc(header, 4), payload: offset + headerSize, end: offset + size };
    offset += size;
  }
}

async function mp4HeaderDuration(file: Blob, box: Box) {
  const bytes = new Uint8Array(await file.slice(box.payload, Math.min(box.payload + 32, box.end)).arrayBuffer());
  const view = new DataView(bytes.buffer);
  if (bytes.length < 20) throw invalidVideo();
  const version = bytes[0];
  let scale: number;
  let ticks: number;
  if (version === 0) {
    scale = view.getUint32(12);
    ticks = view.getUint32(16);
    if (ticks === 0xffffffff) throw invalidVideo();
  } else if (version === 1 && bytes.length >= 32) {
    scale = view.getUint32(20);
    ticks = uint64(view, 24);
  } else {
    throw invalidVideo();
  }
  if (!scale || !ticks) throw invalidVideo();
  return ticks / scale;
}

async function mp4TrackDuration(file: Blob, track: Box) {
  let duration: number | undefined;
  let isVideo = false;
  for await (const child of boxes(file, track.payload, track.end)) {
    if (child.type !== "mdia") continue;
    for await (const media of boxes(file, child.payload, child.end)) {
      if (media.type === "mdhd") duration = await mp4HeaderDuration(file, media);
      if (media.type === "hdlr") {
        const data = new Uint8Array(await file.slice(media.payload, Math.min(media.payload + 12, media.end)).arrayBuffer());
        if (data.length >= 12) isVideo = fourcc(data, 8) === "vide";
      }
    }
  }
  return isVideo ? duration : undefined;
}

async function mp4Duration(file: Blob) {
  let movie: number | undefined;
  const tracks: number[] = [];
  let foundMoov = false;
  for await (const top of boxes(file, 0, file.size)) {
    if (top.type === "moof") {
      throw invalidVideo("暂不支持缺少完整时长信息的分片视频，请先导出为标准 MP4。");
    }
    if (top.type !== "moov") continue;
    foundMoov = true;
    for await (const child of boxes(file, top.payload, top.end)) {
      if (child.type === "mvhd") movie = await mp4HeaderDuration(file, child);
      if (child.type === "trak") {
        const duration = await mp4TrackDuration(file, child);
        if (duration !== undefined) tracks.push(duration);
      }
    }
  }
  if (!foundMoov || !movie || !tracks.length) throw invalidVideo();
  return Math.max(movie, ...tracks);
}

type Vint = { value: number; bytes: number; unknown: boolean };

function vint(data: Uint8Array, offset: number, asId = false): Vint {
  if (offset >= data.length || data[offset] === 0) throw invalidVideo();
  let length = 1;
  let marker = 0x80;
  while (!(data[offset] & marker)) {
    marker >>= 1;
    length++;
    if (length > 8) throw invalidVideo();
  }
  if (offset + length > data.length || (asId && length > 4)) throw invalidVideo();
  let value = asId ? data[offset] : data[offset] & (marker - 1);
  let unknown = !asId && (data[offset] & (marker - 1)) === marker - 1;
  for (let i = 1; i < length; i++) {
    value = value * 256 + data[offset + i];
    unknown = unknown && data[offset + i] === 0xff;
  }
  if (!unknown && !Number.isSafeInteger(value)) throw invalidVideo();
  return { value, bytes: length, unknown };
}

function ebmlElement(data: Uint8Array, offset: number, limit: number) {
  const id = vint(data, offset, true);
  const size = vint(data, offset + id.bytes);
  const payload = offset + id.bytes + size.bytes;
  const end = size.unknown ? limit : payload + size.value;
  if (end <= offset || end > limit) throw invalidVideo();
  return { id: id.value, payload, end };
}

async function webmDuration(file: Blob) {
  // WebM Info is normally near the beginning; bounded reads protect Worker memory.
  const data = new Uint8Array(await file.slice(0, Math.min(file.size, 2 * 1024 * 1024)).arrayBuffer());
  let offset = 0;
  let segmentStart = -1;
  let segmentEnd = data.length;
  for (let count = 0; count < 128 && offset < data.length; count++) {
    const id = vint(data, offset, true);
    const size = vint(data, offset + id.bytes);
    const payload = offset + id.bytes + size.bytes;
    if (id.value === 0x18538067) {
      segmentStart = payload;
      segmentEnd = Math.min(data.length, size.unknown ? file.size : payload + size.value);
      break;
    }
    if (size.unknown || payload + size.value > data.length) throw invalidVideo();
    offset = payload + size.value;
  }
  if (segmentStart < 0) throw invalidVideo();
  offset = segmentStart;
  for (let count = 0; count < 1024 && offset < segmentEnd; count++) {
    const element = ebmlElement(data, offset, segmentEnd);
    if (element.id === 0x1549a966) {
      let scale = 1_000_000;
      let duration: number | undefined;
      let cursor = element.payload;
      for (let children = 0; children < 256 && cursor < element.end; children++) {
        const entry = ebmlElement(data, cursor, element.end);
        const length = entry.end - entry.payload;
        if (entry.id === 0x2ad7b1) {
          if (length < 1 || length > 8) throw invalidVideo();
          scale = 0;
          for (let i = entry.payload; i < entry.end; i++) scale = scale * 256 + data[i];
        }
        if (entry.id === 0x4489) {
          const view = new DataView(data.buffer, entry.payload, length);
          if (length === 4) duration = view.getFloat32(0);
          else if (length === 8) duration = view.getFloat64(0);
          else throw invalidVideo();
        }
        cursor = entry.end;
      }
      if (!duration || !Number.isFinite(duration) || !Number.isFinite(scale) || scale <= 0) throw invalidVideo();
      return (duration * scale) / 1_000_000_000;
    }
    offset = element.end;
  }
  throw invalidVideo("此 WebM 没有可校验的时长，请导出为带时长信息的 MP4 后重试。");
}

export async function validateVideo(file: File, declaredDuration?: number) {
  if (!file.size) throw new ApiError(400, "上传的视频文件为空。", "EMPTY_VIDEO");
  if (file.size > MAX_VIDEO_BYTES) throw new ApiError(413, "视频不能超过 30 MB，请先压缩后重试。", "VIDEO_TOO_LARGE");
  const magic = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (magic.length < 8) throw invalidVideo();
  let duration: number;
  let mime: string;
  let extension: string;
  if (magic[0] === 0x1a && magic[1] === 0x45 && magic[2] === 0xdf && magic[3] === 0xa3) {
    duration = await webmDuration(file);
    mime = "video/webm";
    extension = "webm";
  } else if (["ftyp", "moov", "wide", "free", "mdat", "skip"].includes(fourcc(magic, 4))) {
    duration = await mp4Duration(file);
    mime = "video/mp4";
    extension = "mp4";
  } else {
    throw new ApiError(415, "目前支持 MP4、MOV 与带时长信息的 WebM，请转换格式后重试。", "UNSUPPORTED_VIDEO_FORMAT");
  }
  if (!Number.isFinite(duration) || duration < 3 || duration > MAX_VIDEO_SECONDS + 0.025) {
    throw new ApiError(422, "视频时长需在 3–180 秒之间。", "INVALID_VIDEO_DURATION");
  }
  if (declaredDuration !== undefined && Math.abs(duration - declaredDuration) > Math.max(0.25, duration * 0.01)) {
    throw new ApiError(422, "视频文件时长与页面记录不一致，请重新选择视频。", "VIDEO_DURATION_MISMATCH");
  }
  return { duration: Math.min(duration, MAX_VIDEO_SECONDS), mime, extension };
}
