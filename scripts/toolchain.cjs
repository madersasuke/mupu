'use strict';

const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');

function findTool(relative) {
  const candidates = [
    path.join(projectRoot, 'node_modules', relative),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error(`缺少 ${relative}。请在幕谱桌面项目中运行 npm install。`);
  return found;
}

module.exports = { projectRoot, findTool };
