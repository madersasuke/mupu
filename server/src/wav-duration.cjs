'use strict';

/** Parse actual PCM frames instead of trusting a file extension or claimed duration. */
function parsePcm16Wav(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 44 ||
      bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('INVALID_WAV');
  }
  const riffEnd = bytes.readUInt32LE(4) + 8;
  if (riffEnd !== bytes.length) throw new Error('INVALID_WAV');

  let format;
  let dataBytes;
  for (let offset = 12; offset < riffEnd;) {
    if (offset + 8 > riffEnd) throw new Error('INVALID_WAV');
    const name = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    const end = start + size;
    if (end > riffEnd || end + (size & 1) > riffEnd) throw new Error('INVALID_WAV');
    if (name === 'fmt ') {
      if (format || size < 16) throw new Error('INVALID_WAV');
      format = {
        encoding: bytes.readUInt16LE(start),
        channels: bytes.readUInt16LE(start + 2),
        sampleRate: bytes.readUInt32LE(start + 4),
        byteRate: bytes.readUInt32LE(start + 8),
        blockAlign: bytes.readUInt16LE(start + 12),
        bitsPerSample: bytes.readUInt16LE(start + 14),
      };
    } else if (name === 'data') {
      if (dataBytes !== undefined) throw new Error('INVALID_WAV');
      dataBytes = size;
    }
    offset = end + (size & 1);
  }
  if (!format || !dataBytes || format.encoding !== 1 || format.bitsPerSample !== 16 ||
      ![1, 2].includes(format.channels) || format.sampleRate < 8000 || format.sampleRate > 192000 ||
      format.blockAlign !== format.channels * 2 ||
      format.byteRate !== format.sampleRate * format.blockAlign ||
      dataBytes % format.blockAlign !== 0) {
    throw new Error('INVALID_WAV');
  }
  const frames = dataBytes / format.blockAlign;
  return {
    durationSeconds: frames / format.sampleRate,
    frames,
    sampleRate: format.sampleRate,
    channels: format.channels,
    bitsPerSample: 16,
  };
}

module.exports = { parsePcm16Wav };
