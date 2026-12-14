// Original, limited WebM writer for this app's MediaRecorder output.
// Element IDs and tick units: https://www.matroska.org/technical/elements.html
// Media bytes are retained as Blob slices; this does not remux or decode frames.

const ID = {
  ebml: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966,
  tracks: 0x1654ae6b, cluster: 0x1f43b675, tags: 0x1254c367,
  seekHead: 0x114d9b74, cues: 0x1c53bb6b, chapters: 0x1043a770,
  attachments: 0x1941a469, duration: 0x4489, scale: 0x2ad7b1,
  void: 0xec, crc: 0xbf,
};
const TOP_LEVEL = new Set([
  ID.info, ID.tracks, ID.cluster, ID.tags, ID.seekHead, ID.cues,
  ID.chapters, ID.attachments, ID.ebml, ID.segment,
]);

function invalid(detail: string): never {
  throw new Error(`无法补写录制视频时长：${detail} 请重新录制，或导出为标准 MP4。`);
}

type Element = {
  id: number; start: number; idLength: number; sizeLength: number;
  payload: number; end: number; unknown: boolean;
};

/** Only headers/metadata enter JS memory, even for a large recording. */
class Reader {
  private cache = new Uint8Array(0);
  private cacheStart = -1;
  private elements = 0;

  constructor(readonly blob: Blob) {}

  async bytes(start: number, length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length < 0 || start + length > this.blob.size) {
      invalid('文件已截断。');
    }
    if (start < this.cacheStart || start + length > this.cacheStart + this.cache.length) {
      this.cacheStart = start;
      this.cache = new Uint8Array(await this.blob.slice(start, Math.min(this.blob.size, start + Math.max(length, 65_536))).arrayBuffer());
    }
    return this.cache.subarray(start - this.cacheStart, start - this.cacheStart + length);
  }

  async element(start: number, limit: number): Promise<Element> {
    if (++this.elements > 100_000 || start >= limit || limit > this.blob.size) invalid('元素数量或边界异常。');
    const data = await this.bytes(start, Math.min(12, limit - start));
    const vint = (offset: number, asId = false) => {
      if (offset >= data.length || data[offset] === 0) invalid('EBML 长度标记无效。');
      let length = 1;
      let marker = 0x80;
      while (!(data[offset] & marker)) { marker >>= 1; length++; }
      if (length > (asId ? 4 : 8) || offset + length > data.length) invalid('EBML 元素头已截断。');
      let value = asId ? data[offset] : data[offset] & (marker - 1);
      let unknown = !asId && value === marker - 1;
      for (let i = 1; i < length; i++) {
        value = value * 256 + data[offset + i];
        unknown = unknown && data[offset + i] === 0xff;
      }
      if (!unknown && !Number.isSafeInteger(value)) invalid('元素长度超出可安全处理的范围。');
      return { value, length, unknown };
    };
    const id = vint(0, true);
    const size = vint(id.length);
    const payload = start + id.length + size.length;
    const end = size.unknown ? limit : payload + size.value;
    if (!Number.isSafeInteger(end) || end > limit || payload > end) invalid('元素内容已截断。');
    return { id: id.value, start, idLength: id.length, sizeLength: size.length, payload, end, unknown: size.unknown };
  }

  async uint(element: Element) {
    if (element.unknown || element.end - element.payload < 1 || element.end - element.payload > 8) invalid('整数元数据无效。');
    let value = 0;
    for (const byte of await this.bytes(element.payload, element.end - element.payload)) value = value * 256 + byte;
    if (!Number.isSafeInteger(value)) invalid('整数元数据超出范围。');
    return value;
  }

  async text(element: Element) {
    if (element.unknown || element.end - element.payload > 32) invalid('格式标识无效。');
    return new TextDecoder().decode(await this.bytes(element.payload, element.end - element.payload));
  }
}

function known(element: Element) {
  if (element.unknown) invalid('仅支持 Segment 和 Cluster 使用未知长度。');
  return element;
}

function sizeVint(value: number, originalWidth: number, maxWidth: number): ArrayBuffer {
  if (!Number.isSafeInteger(value) || value < 0) invalid('写入长度无效。');
  let width = originalWidth;
  // The all-ones value is reserved for unknown sizes.
  while (width <= maxWidth && value >= 2 ** (7 * width) - 1) width++;
  if (width > maxWidth || width > 8) invalid('新的长度超出 EBML 头允许的范围。');
  const data = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) { data[i] = value % 256; value = Math.floor(value / 256); }
  data[0] |= 1 << (8 - width);
  return data.buffer;
}

async function validateTracks(reader: Reader, tracks: Element) {
  let video = false;
  const numbers = new Set<number>();
  for (let cursor = tracks.payload; cursor < tracks.end;) {
    const entry = known(await reader.element(cursor, tracks.end));
    if (entry.id === 0xae) {
      let type = 0, number = 0, codec = '';
      for (let position = entry.payload; position < entry.end;) {
        const field = known(await reader.element(position, entry.end));
        if (field.id === 0x83) { if (type) invalid('轨道类型重复。'); type = await reader.uint(field); }
        if (field.id === 0xd7) { if (number) invalid('轨道编号重复。'); number = await reader.uint(field); }
        if (field.id === 0x86) { if (codec) invalid('轨道编码重复。'); codec = await reader.text(field); }
        position = field.end;
      }
      if (!number || numbers.has(number) || !type || !codec) invalid('轨道信息不完整。');
      numbers.add(number);
      if (type === 1) {
        if (!['V_VP8', 'V_VP9', 'V_AV1'].includes(codec)) invalid('不支持此 WebM 视频编码。');
        video = true;
      }
    } else if (entry.id !== ID.void && entry.id !== ID.crc) invalid('Tracks 结构不受支持。');
    cursor = entry.end;
  }
  if (!video) invalid('未找到 WebM 视频轨道。');
}

/** VP9 alpha planes and other codec additions contain payloads, not file offsets. */
async function validateBlockAdditions(reader: Reader, additions: Element) {
  for (let cursor = additions.payload; cursor < additions.end;) {
    const more = known(await reader.element(cursor, additions.end));
    if (more.id === 0xa6) {
      let payload = false, addId = false;
      for (let position = more.payload; position < more.end;) {
        const field = known(await reader.element(position, more.end));
        if (field.id === 0xa5) {
          if (payload) invalid('BlockAdditional 重复。');
          payload = true;
        } else if (field.id === 0xee) {
          if (addId || await reader.uint(field) === 0) invalid('BlockAddID 无效。');
          addId = true;
        } else if (field.id !== ID.void && field.id !== ID.crc) {
          invalid(`不支持的 BlockMore 扩展 0x${field.id.toString(16)}。`);
        }
        position = field.end;
      }
      if (!payload) invalid('BlockMore 缺少附加编码数据。');
    } else if (more.id !== ID.void && more.id !== ID.crc) {
      invalid(`不支持的 BlockAdditions 扩展 0x${more.id.toString(16)}。`);
    }
    cursor = more.end;
  }
}

/** Resolve unknown Cluster boundaries using element headers, never byte search. */
async function clusterEnd(reader: Reader, cluster: Element) {
  let cursor = cluster.payload;
  let timestamp = false, blocks = 0;
  while (cursor < cluster.end) {
    const child = await reader.element(cursor, cluster.end);
    if (TOP_LEVEL.has(child.id)) {
      if (!cluster.unknown) invalid('Cluster 内出现了顶层元素。');
      break;
    }
    known(child);
    if (child.id === 0xe7) {
      if (timestamp) invalid('Cluster 时间戳重复。');
      await reader.uint(child); timestamp = true;
    } else if (child.id === 0xa3) {
      if (child.end - child.payload < 4) invalid('视频帧头已截断。');
      blocks++;
    } else if (child.id === 0xa0) {
      let block = false;
      for (let position = child.payload; position < child.end;) {
        const field = known(await reader.element(position, child.end));
        if (field.id === 0xa1) {
          if (block || field.end - field.payload < 4) invalid('BlockGroup 的帧头无效。');
          block = true;
        } else if (field.id === 0x75a1) {
          await validateBlockAdditions(reader, field);
        } else if (field.id === 0x9b || field.id === 0xfa) {
          await reader.uint(field); // BlockDuration / ReferencePriority.
        } else if (field.id === 0xfb || field.id === 0x75a2) {
          // ReferenceBlock and DiscardPadding are signed time values, not offsets.
          if (field.end - field.payload < 1 || field.end - field.payload > 8) invalid('BlockGroup 时间元数据无效。');
        } else if (field.id === 0xfd || field.id === 0xa2) {
          invalid('BlockGroup 含不能安全保留的虚拟帧位置引用。');
        } else if (![0xa4, ID.void, ID.crc].includes(field.id)) {
          // CodecState (0xa4) is opaque codec data; byte-position indexes remain rejected.
          invalid(`录制文件含不支持的 BlockGroup 扩展 0x${field.id.toString(16)}。`);
        }
        position = field.end;
      }
      if (!block) invalid('BlockGroup 缺少视频帧。');
      blocks++;
    } else if (child.id === 0xa7) {
      if (await reader.uint(child) !== 0) invalid('录制文件含会失效的 Cluster 绝对位置。');
    } else if (child.id !== ID.void && child.id !== ID.crc && child.id !== 0xab) {
      invalid('录制文件含不支持的 Cluster 扩展。');
    }
    cursor = child.end;
  }
  if (!timestamp || !blocks) invalid('Cluster 缺少时间戳或媒体帧。');
  return cursor;
}

/**
 * Stamp the elapsed source-video time captured by this app's recording loop.
 * Accepts a single WebM Segment with video Tracks and media Clusters. Indexed,
 * checksummed, concatenated or truncated layouts that cannot be preserved fail.
 * The upload endpoint must still validate the resulting media and its duration.
 */
export async function stampRecordedWebmDuration(blob: Blob, durationSeconds: number): Promise<Blob> {
  const reader = new Reader(blob);
  const magic = await reader.bytes(0, Math.min(blob.size, 16));
  // ISO BMFF is handled by the MP4 recorder and the existing backend validator.
  if (magic.length >= 12 && String.fromCharCode(...magic.subarray(4, 8)) === 'ftyp') return blob;
  if (magic.length < 8 || new DataView(magic.buffer, magic.byteOffset, magic.byteLength).getUint32(0) !== ID.ebml) {
    invalid('文件不是可识别的 WebM 或 MP4。');
  }
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) invalid('录制时长必须为正数。');
  const header = known(await reader.element(0, blob.size));
  let docType = '', maxSizeLength = 8;
  for (let cursor = header.payload; cursor < header.end;) {
    const field = known(await reader.element(cursor, header.end));
    if (field.id === 0x4282) { if (docType) invalid('文档类型重复。'); docType = await reader.text(field); }
    if (field.id === 0x42f2 && await reader.uint(field) !== 4) invalid('EBML ID 长度不受支持。');
    if (field.id === 0x42f3) {
      maxSizeLength = await reader.uint(field);
      if (maxSizeLength < 1 || maxSizeLength > 8) invalid('EBML size 长度不受支持。');
    }
    cursor = field.end;
  }
  if (docType !== 'webm') invalid('EBML 文档类型不是 WebM。');
  let cursor = header.end;
  let segment = await reader.element(cursor, blob.size);
  while (segment.id === ID.void) { known(segment); cursor = segment.end; segment = await reader.element(cursor, blob.size); }
  if (segment.id !== ID.segment || segment.end !== blob.size) invalid('仅支持单个完整的 WebM Segment。');
  if (segment.sizeLength > maxSizeLength) invalid('Segment 长度头不符合 EBML 声明。');

  let info: Element | undefined, duration: Element | undefined;
  let scale = 1_000_000, sawScale = false, tracks = false, clusters = 0;
  for (cursor = segment.payload; cursor < segment.end;) {
    const element = await reader.element(cursor, segment.end);
    if (element.id === ID.seekHead || element.id === ID.cues) invalid('文件含定位索引，修改长度会使索引失效。');
    if (element.id === ID.crc) invalid('Segment 含不可原样保留的校验和。');
    if (element.id === ID.info) {
      known(element);
      if (info || clusters) invalid('Info 重复或出现在媒体帧之后。');
      info = element;
      for (let position = element.payload; position < element.end;) {
        const field = known(await reader.element(position, element.end));
        if (field.id === ID.crc) invalid('Info 含不可原样保留的校验和。');
        if (field.id === ID.scale) {
          if (sawScale) invalid('TimestampScale 重复。');
          scale = await reader.uint(field); sawScale = true;
          if (scale <= 0) invalid('TimestampScale 必须为正数。');
        }
        if (field.id === ID.duration) {
          if (duration || ![4, 8].includes(field.end - field.payload)) invalid('Duration 重复或格式无效。');
          duration = field;
        }
        position = field.end;
      }
    } else if (element.id === ID.tracks) {
      known(element);
      if (tracks || clusters) invalid('Tracks 重复或出现在媒体帧之后。');
      await validateTracks(reader, element); tracks = true;
    } else if (element.id === ID.cluster) {
      if (!info || !tracks) invalid('媒体帧之前缺少 Info 或 Tracks。');
      cursor = await clusterEnd(reader, element); clusters++; continue;
    } else if (element.id !== ID.void && element.id !== ID.tags) {
      invalid('文件含不支持的顶层元素。');
    }
    known(element);
    cursor = element.end;
  }
  if (!info || !tracks || !clusters) invalid('缺少录制视频所需的结构。');
  const ticks = durationSeconds * (1_000_000_000 / scale);
  if (!Number.isFinite(ticks) || ticks <= 0) invalid('换算后的时长无效。');
  const value = new ArrayBuffer(8);
  new DataView(value).setFloat64(0, ticks, false);
  const durationBytes = new Blob([
    duration ? blob.slice(duration.start, duration.start + duration.idLength) : new Uint8Array([0x44, 0x89]).buffer,
    sizeVint(8, duration?.sizeLength ?? 1, maxSizeLength), value,
  ]);
  const infoPayload = duration
    ? new Blob([blob.slice(info.payload, duration.start), durationBytes, blob.slice(duration.end, info.end)])
    : new Blob([blob.slice(info.payload, info.end), durationBytes]);
  const newInfo = new Blob([
    blob.slice(info.start, info.start + info.idLength),
    sizeVint(infoPayload.size, info.sizeLength, maxSizeLength), infoPayload,
  ]);
  const delta = newInfo.size - (info.end - info.start);
  const segmentSize = segment.unknown
    ? blob.slice(segment.start + segment.idLength, segment.payload)
    : sizeVint(segment.end - segment.payload + delta, segment.sizeLength, maxSizeLength);
  return new Blob([
    blob.slice(0, segment.start + segment.idLength), segmentSize,
    blob.slice(segment.payload, info.start), newInfo, blob.slice(info.end),
  ], { type: blob.type.toLowerCase().startsWith('video/webm') ? blob.type : 'video/webm' });
}
