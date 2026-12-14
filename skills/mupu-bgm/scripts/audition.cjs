#!/usr/bin/env node
'use strict';
// Transport only. Capture stdout inside the tool bridge, never print it to chat.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const [file, from, seconds, ffmpeg] = process.argv.slice(2);
const start = Number(from), duration = Number(seconds);
if (!file || !path.isAbsolute(file) || !fs.statSync(file).isFile() ||
    !Number.isFinite(start) || start < 0 || !(duration > 0 && duration <= 30)) {
  throw Error('Usage: node audition.cjs ABSOLUTE_FILE START_SECONDS DURATION_SECONDS(0..30] [FFMPEG_PATH]');
}
const bundled = path.resolve(__dirname, '../runtime/build/agent-runtime/ffmpeg.exe');
const exe = ffmpeg || process.env.VIDEO_AGENT_FFMPEG || (fs.existsSync(bundled) ? bundled : 'ffmpeg');
const rate = 24000;
const wav = execFileSync(exe, ['-v', 'error', '-nostdin', '-ss', String(start), '-i', file,
  '-t', String(duration), '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-ac', '1',
  '-ar', String(rate), '-c:a', 'pcm_s16le', '-bitexact', '-f', 'wav', 'pipe:1'],
  { maxBuffer: 2 * 1024 * 1024, windowsHide: true });
// FFmpeg cannot seek back to fill the two RIFF lengths when writing to a pipe.
if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 36, 40) !== 'data') throw Error('No audio in window or unexpected PCM header.');
wav.writeUInt32LE(wav.length - 8, 4);
wav.writeUInt32LE(wav.length - 44, 40);
process.stdout.write(JSON.stringify({ start, end: start + (wav.length - 44) / (2 * rate),
  mimeType: 'audio/wav', data: wav.toString('base64') }));
