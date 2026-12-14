# Third-party notices

The project license covers the project authors' code and original test data. It
does not replace the independent licenses and notices described below.

## Optional Codex CLI build notices

`build/codex-licenses/` retains the upstream Apache-2.0 license and notices,
ripgrep MIT notice, and Microsoft VC runtime redistribution notice used by
`scripts/prepare-codex.cjs`. The CLI and Microsoft binaries are not included in
this repository. Obtain them separately and retain these notices in builds.

## lamejs 1.2.1 — independent LGPL library

- Author: Alex Zhukov and the upstream LAME contributors.
- Upstream: <https://github.com/zhuker/lamejs>
- Published package: <https://www.npmjs.com/package/lamejs/v/1.2.1>
- Location: `web/public/vendor/lame.min.js`.
- The upstream npm package declares `LGPL-3.0`. Its bundled LAME source also
  contains GNU Library/Lesser GPL version 2 or later notices and a version 2
  `COPYING` text. Those upstream notices are retained; this project does not
  relicense the library under its own license.
- `lamejs-LICENSE.txt` and `lamejs-COPYING.txt` retain the upstream statements.
  `lamejs-1.2.1-source.tgz` is the complete, unmodified npm source distribution.
  `README.txt` records the provenance and separate loading arrangement.
- The application loads lamejs as a separate browser library for local MP3
  encoding. The vendored library and notice text have only been normalized to
  LF line endings. No encoder logic was modified.

Keep these notices and the corresponding source archive when redistributing the
vendored encoder. The application source and the third-party encoder retain
separate license notices.

## YuE2 instrumental score-conversion helpers — MIT

- Upstream: <https://github.com/multimodal-art-projection/YuE>
- Revision: `1647252d68b70cbead046ffd3f7caf036dde47ee`.
- Original scope: `skills/yue2-music/instrumental/scripts/` and its `LICENSE`.
- Local scope: the four Python helpers in
  `desktop/fixtures/sheetsage-official/helpers/`: `abc_tools.py`, `common.py`,
  `compile_score.py`, and `instrumentalize.py`.
- Copyright: Copyright (c) 2026 yue2-music contributors.
- License: MIT; the complete notice is retained at
  `desktop/fixtures/sheetsage-official/LICENSE`.
- `PROVENANCE.json` records the original URLs, hashes, revision, and the relative
  import changes required for packaging. The helper files use LF line endings
  so their hashes match the recorded packaged hashes.

Only the score-conversion helpers are vendored. No YuE/SheetSage model weights
or model runtime are included by this notice, and their licenses are not
inferred from the helper license.

The two short `.abc` files beside the helpers are original synthetic test scores
created for this project. Despite the historical fixture directory and filenames,
no recording was transcribed to make these public fixtures. The MiniMax duration
failure JSON fixture is also synthetic project test data; it is not a customer
prompt, a live task receipt, or evidence of an actual generation.

## Optional external skills — not redistributed

### Suno.cn official skill

The Suno.cn `suno-cn-music` skill and its five original files are not redistributed
in this public source tree. The official package identifies Suno.cn as its author;
no open-source redistribution license was found in the supplied package. Its
installation instructions require the original files to remain unchanged.

Users who need that integration must obtain the official, unmodified skill from
Suno.cn (<https://www.suno.cn>) and follow its own installation and personal
account authorization instructions. The integration does not grant access to a
Suno account, credits, or rights to third-party music.

### Tutorial-derived skill collections

The external `ai-video-scoring-prompts` and `music-skills-collection-0.1.0` bundles
are not redistributed. They were derived from tutorials credited to 我是刘大健,
小鹿 Lawrence, 张导导 Plus, and 映美剪辑实战学院. Attribution and tutorial links
alone do not establish an open-source redistribution license for those bundles.

If desired, users must obtain and install those optional skills separately with
the applicable permission. Their exclusion does not relicense their source
material or require the third-party bundles for the core application tests.

## Dependencies obtained during installation

JavaScript dependencies installed from the lockfiles retain their own licenses.
This source tree does not include `node_modules`, Python/Codex/FFmpeg binary
runtimes, model weights, or personal credentials. Anyone distributing additional
binaries must retain their applicable upstream licenses and notices separately.
