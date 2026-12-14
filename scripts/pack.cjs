'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { projectRoot, findTool } = require('./toolchain.cjs');
const { prepareRuntime } = require('./prepare-runtime.cjs');
const { prepareCodex } = require('./prepare-codex.cjs');
const { createSigningConfig } = require('./signing-config.cjs');
const { verifySignature } = require('./verify-signature.cjs');

async function main() {
  const manifest = require('../package.json');
  const target = process.argv[2] === 'dir' ? ['dir'] : process.argv[2] === 'nsis' ? ['nsis'] : ['nsis', 'portable'];
  const signing = await createSigningConfig({ baseConfig: manifest.build, target, projectRoot });
  console.log('[mupu] signing configuration', signing.summary);
  console.log('[mupu] verifying bundled browser runtime', prepareRuntime());
  console.log('[mupu] verifying bundled Codex CLI', prepareCodex());
  const builder = findTool('electron-builder/cli.js');
  const electronDist = path.dirname(findTool('electron/dist/electron.exe'));
  const config = { ...signing.config, electronDist };
  const profile = process.env.MUPU_COMPANY_PROFILE_FILE;
  if (profile) throw new Error('公开构建不得附带共享服务凭据；请在目标机器单独配置。');
  const configRoot = path.join(projectRoot, '.private');
  fs.mkdirSync(configRoot, { recursive: true });
  const configDirectory = fs.mkdtempSync(path.join(configRoot, 'builder-'));
  const configPath = path.join(configDirectory, 'config.json');
  try {
    fs.writeFileSync(configPath, JSON.stringify(config), { flag: 'wx' });
    const result = spawnSync(process.execPath, [builder, '--projectDir', projectRoot, '--win', ...target,
      '--x64', '--publish', 'never', '--config', configPath], {
      cwd: projectRoot, stdio: 'inherit', env: signing.env,
    });
    if (result.error || result.status !== 0) throw new Error('Windows 打包未完成，未进入发布步骤。');
    if (signing.summary.distributable) {
      const files = [path.join(projectRoot, 'release', 'win-unpacked', '幕谱.exe'),
        ...(target.includes('nsis') ? [path.join(projectRoot, 'release', `Mupu-Setup-${manifest.version}-x64.exe`)] : []),
        ...(target.includes('portable') ? [path.join(projectRoot, 'release', `Mupu-Portable-${manifest.version}-x64.exe`)] : [])];
      const signatures = [];
      for (const filename of files) signatures.push({ filename: path.basename(filename), ...await verifySignature(filename) });
      fs.writeFileSync(path.join(projectRoot, 'release', `signatures-${manifest.version}.json`), JSON.stringify({ version: manifest.version, verified: true, signatures }, null, 2));
      console.log('[mupu] all application and installer signatures verified');
    }
  } finally {
    if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    fs.rmdirSync(configDirectory);
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
