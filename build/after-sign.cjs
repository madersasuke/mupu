'use strict';
// Windows resource editing (including version and ASAR integrity) runs after
// afterPack, even when code signing is disabled. Capture only the final EXE.
module.exports = async context => {
  if (context.electronPlatformName !== 'win32') return;
  const { prepareFastUpdate } = require('../scripts/prepare-fast-update.cjs');
  console.log('[mupu] fast update payload', prepareFastUpdate(context.appOutDir));
};
