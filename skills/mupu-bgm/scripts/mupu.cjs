#!/usr/bin/env node
'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const skill = path.resolve(__dirname, '..');
let configured;
try { configured = JSON.parse(fs.readFileSync(path.join(skill, 'engine-location.json'), 'utf8')).root; } catch {}
const choices = [process.env.MUPU_SOURCE_ROOT, configured, path.resolve(skill, '../..'), path.join(skill, 'runtime')].filter(Boolean);
const root = choices.find(p => path.isAbsolute(p) && fs.existsSync(path.join(p, 'scripts', 'mupu-agent.cjs')) && (fs.existsSync(path.join(p, 'web', 'lib', 'structure-generation.ts')) || fs.existsSync(path.join(p, '.agent-cache', 'core.cjs'))));
if (!root) { process.stderr.write('找不到幕谱引擎；设置 MUPU_SOURCE_ROOT，或确认本 Skill 内置 runtime 目录完整。\n'); process.exit(1); }
const engine = path.join(root, 'scripts', 'mupu-agent.cjs');
if (process.argv[2] === 'locate') { process.stdout.write(JSON.stringify({ root, engine, rules: path.join(root, 'docs', 'confirmed-product-rules.md'), prompts: path.join(root, 'docs', 'official-music-prompts.md') }, null, 2) + '\n'); }
else {
  const child = spawn(process.execPath, [engine, ...process.argv.slice(2)], { shell: false, windowsHide: true, stdio: 'inherit' });
  child.on('error', error => { process.stderr.write(error.message + '\n'); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
