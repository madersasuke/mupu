'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { assertCodexRuntime } = require('../scripts/prepare-codex.cjs');

module.exports = async (context) => {
  if (context.electronPlatformName !== 'win32') return;
  const output = path.resolve(context.appOutDir);
  const release = path.resolve(__dirname, '..', 'release');
  if (path.dirname(output) !== release || !path.basename(output).startsWith('win-')) {
    throw new Error('程序权限修正目标不在幕谱发布目录内。');
  }
  const runtime = path.join(output, 'resources', 'runtime');
  assertCodexRuntime(path.join(output, 'resources', 'codex'));
  for (const name of ['manifest.json', 'python/python.exe', 'python/python312.dll', 'python/python312._pth',
    'python/Lib/site-packages/browser_use/__main__.py', 'python/Lib/site-packages/browser_harness/daemon.py']) {
    if (!fs.existsSync(path.join(runtime, name))) throw new Error('安装包缺少内置浏览运行时：' + name);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(runtime, 'manifest.json'), 'utf8'));
  if (manifest.platform !== 'win32-x64' || manifest.formatVersion !== 1) throw new Error('安装包运行时清单无效。');
  const result = spawnSync('icacls.exe', [output, '/grant', '*S-1-15-2-1:(OI)(CI)(RX)', '/T', '/Q'], {
    windowsHide: true,
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    throw new Error('无法设置 Windows 沙箱读取权限。' + (result.error?.message || result.stderr));
  }
};
