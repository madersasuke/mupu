'use strict';

const { spawn } = require('node:child_process');
const { projectRoot, findTool } = require('./toolchain.cjs');

const electron = findTool('electron/dist/electron.exe');
const child = spawn(electron, [projectRoot], { cwd: projectRoot, stdio: 'inherit' });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
child.on('error', (error) => { console.error(error); process.exitCode = 1; });
