'use strict';

const { createSigningConfig } = require('./signing-config.cjs');

async function main() {
  const { summary } = await createSigningConfig({ baseConfig: require('../package.json').build, target: 'nsis' });
  console.log('[mupu] 正式签名构建预检通过', summary);
  console.log('[mupu] 预检不等于成品已签名，构建完成后仍须校验 EXE 和安装包的可信签名及时间戳。');
}

main().catch(error => {
  console.error(`[mupu] 签名尚未就绪：${error.message}`);
  process.exitCode = 1;
});
