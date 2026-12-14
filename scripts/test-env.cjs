"use strict";

// Test-only preload: Windows temporary-directory aliases (8.3 names or
// junctions) must use the same canonical spelling as configureSuno's realpath.
// This changes only the current test process and its children, never HOME or
// account/credential locations.
const fs = require('node:fs');
const os = require('node:os');
const canonicalTemp = fs.realpathSync(os.tmpdir());
process.env.TEMP = canonicalTemp;
process.env.TMP = canonicalTemp;
