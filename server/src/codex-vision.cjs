'use strict';

const { maxVideoSeconds: MAX_VIDEO_SECONDS } = require('../../shared/media-limits.json');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createCodexEnvironment, CODEX_AUTH_ARGS } = require('../../desktop/codex-account.cjs');
const { arrangementSchema, checkedArrangement } = require('./narrative-arrangement.cjs');

const MAX_BODY_BYTES = 3_000_000;
const MAX_JPEG_BYTES = 2_000_000;
const CLI_TIMEOUT_MS = 150_000;
const MODEL = 'gpt-6.1-sol';
const STYLES = ['epic', 'ambient', 'tension', 'guofeng', 'emotional', 'electronic'];
const NARRATIVE_MOODS = ['joyful', 'suspenseful', 'heroic', 'sad', 'calm', 'ominous', 'resolved', 'neutral'];
// Keep the model's specific identity through the six procedural sketch styles.
// The contract test compares these ids and base styles with the visible catalog.
const DIRECTION_STYLES = {
  'cinematic-epic': 'epic', 'cinematic-action': 'epic', 'cinematic-suspense': 'tension',
  'cinematic-emotional': 'emotional', 'cinematic-fantasy': 'epic',
  'cinematic-western-fantasy': 'epic',
  'cinematic-documentary': 'emotional', 'cinematic-comedy': 'emotional',
  'chinese-wuxia': 'guofeng', 'chinese-three-kingdoms': 'guofeng', 'chinese-historical': 'guofeng',
  'chinese-ethereal': 'guofeng', 'chinese-festive': 'guofeng', 'chinese-electronic': 'electronic',
  'electronic-pulse': 'electronic', 'electronic-synthwave': 'electronic',
  'electronic-techno': 'electronic', 'electronic-cyberpunk': 'tension',
  'electronic-minimal': 'electronic', 'electronic-chill': 'ambient', 'game-retro': 'electronic',
  'game-japanese-anime': 'epic', 'popular-rock': 'epic', 'popular-funk': 'electronic', 'popular-jazz': 'emotional',
  'popular-acoustic': 'emotional', 'popular-lofi': 'ambient', 'popular-orchestral': 'emotional',
  'classical-chamber': 'emotional', 'ambient-cinematic': 'ambient', 'ambient-dark': 'tension',
  'ambient-nature': 'ambient', 'ambient-piano': 'emotional',
};
let running = false;

const responseSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sceneDescription: { type: 'string' },
    visualStyle: { type: 'string' },
    narrativeTone: { type: 'string' },
    emotionByThirds: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        properties: { mood: { type: 'string' }, energy: { type: 'integer' }, reason: { type: 'string' } },
        required: ['mood', 'energy', 'reason'],
      },
    },
    musicDirection: { type: 'string' },
    suggestedMusicStyle: { type: 'string', enum: STYLES },
    musicDirectionId: { type: 'string', enum: Object.keys(DIRECTION_STYLES) },
    musicProfile: {
      type: 'object', additionalProperties: false,
      properties: {
        stylePrompt: { type: 'string' },
        instruments: { type: 'array', items: { type: 'string' } },
        mood: { type: 'array', items: { type: 'string' } },
        avoid: { type: 'array', items: { type: 'string' } },
      },
      required: ['stylePrompt', 'instruments', 'mood', 'avoid'],
    },
    uncertainty: { type: 'array', items: { type: 'string' } },
    confidence: { type: 'number' },
  },
  required: ['sceneDescription', 'visualStyle', 'narrativeTone', 'emotionByThirds', 'musicDirection', 'suggestedMusicStyle', 'musicDirectionId', 'musicProfile', 'uncertainty', 'confidence'],
};

// Keep the existing standard schema byte-for-byte compatible with saved probes.
const { emotionByThirds: unusedThirdsSchema, ...identityProperties } = responseSchema.properties;
const narrativeResponseSchema = {
  ...responseSchema,
  properties: {
    ...identityProperties,
    narrativeArc: { type: 'array', minItems: 1, items: {
      type: 'object', additionalProperties: false,
      properties: {
        start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 },
        label: { type: 'string', minLength: 1 },
        emotion: { type: 'string', minLength: 1 },
        mood: { type: 'string', enum: NARRATIVE_MOODS },
        energy: { type: 'integer', minimum: 0, maximum: 100 }, tension: { type: 'integer', minimum: 0, maximum: 100 },
        transition: { type: 'string', enum: ['gradual', 'sudden'] },
        arrangement: arrangementSchema,
        reason: { type: 'string', minLength: 1 },
        uncertainty: { type: 'array', items: { type: 'string' } },
      },
      required: ['start', 'end', 'label', 'emotion', 'mood', 'energy', 'tension', 'transition', 'arrangement', 'reason', 'uncertainty'],
    } },
  },
  required: [...responseSchema.required.filter(key => key !== 'emotionByThirds'), 'narrativeArc'],
};

function reply(status, code, message, extra) {
  return Response.json({ code, message, ...extra }, { status, headers: { 'Cache-Control': 'no-store, private' } });
}

async function readLimitedJson(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('EMPTY_BODY');
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_BODY_BYTES) throw new Error('BODY_TOO_LARGE');
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('INVALID_JSON'); }
}

function validInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (!Number.isFinite(body.duration) || body.duration <= 0) return null;
  if (body.scoringMode !== undefined && !['standard', 'narrative'].includes(body.scoringMode)) return null;
  const narrative = body.scoringMode === 'narrative';
  if (!Array.isArray(body.frameTimes) || (narrative ? body.frameTimes.length < 4 || body.frameTimes.length > 32 : body.frameTimes.length !== 9)) return null;
  if (!body.frameTimes.every((time, index) => Number.isFinite(time) && time >= 0 && time <= body.duration && (index === 0 || time > body.frameTimes[index - 1]))) return null;
  if (typeof body.imageDataUrl !== 'string' || body.imageDataUrl.length > MAX_JPEG_BYTES * 1.4 + 64) return null;
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.imageDataUrl);
  if (!match) return null;
  const jpeg = Buffer.from(match[1], 'base64');
  if (jpeg.length < 100 || jpeg.length > MAX_JPEG_BYTES || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff) return null;
  return { jpeg, duration: body.duration, frameTimes: body.frameTimes, ...(narrative ? { scoringMode: 'narrative' } : {}) };
}

function managedCodexConfig() {
  const cli = process.env.MUPU_MANAGED_CODEX_CLI;
  const home = process.env.MUPU_MANAGED_CODEX_HOME;
  if (cli === undefined && home === undefined) return null;
  // A partial managed configuration must never use the operator's global CLI
  // profile. Both paths are supplied together by the packaged desktop app.
  if (typeof cli !== 'string' || !path.isAbsolute(cli) || /^[\\/]{2}/.test(cli)
    || typeof home !== 'string' || !path.isAbsolute(home) || /^[\\/]{2}/.test(home)) throw new Error('CLI_NOT_FOUND');
  createCodexEnvironment({ codexHome: home });
  return { cli, home };
}

async function findDesktopCodex() {
  let managed;
  try { managed = managedCodexConfig(); } catch { return null; }
  if (managed) {
    try {
      const info = await fs.promises.lstat(managed.cli);
      return info.isFile() && !info.isSymbolicLink() ? managed.cli : null;
    } catch { return null; }
  }
  const candidates = [];
  if (process.env.MUPU_CODEX_CLI) candidates.push(process.env.MUPU_CODEX_CLI);
  const appData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const binRoot = path.join(appData, 'OpenAI', 'Codex', 'bin');
  try {
    const entries = await fs.promises.readdir(binRoot, { withFileTypes: true });
    const desktop = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const candidate = path.join(binRoot, entry.name, 'codex.exe');
      try {
        const stat = await fs.promises.stat(candidate);
        if (stat.isFile()) desktop.push({ candidate, modified: stat.mtimeMs });
      } catch { /* Another app version may have been removed while scanning. */ }
    }
    desktop.sort((a, b) => b.modified - a.modified);
    candidates.push(...desktop.map(item => item.candidate));
  } catch { /* Codex Desktop may not be installed. */ }
  for (const candidate of candidates) {
    try { if ((await fs.promises.stat(candidate)).isFile()) return candidate; }
    catch { /* Try the next installed version. */ }
  }
  return null;
}

function checkedMusicProfile(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.stylePrompt !== 'string' || !value.stylePrompt.trim() || /[\u0000-\u001f\u007f]/.test(value.stylePrompt)) return null;
  for (const key of ['instruments', 'mood', 'avoid']) {
    if (!Array.isArray(value[key]) || value[key].some(item => typeof item !== 'string' || !item.trim() || /[\u0000-\u001f\u007f]/.test(item))) return null;
  }
  return { stylePrompt: value.stylePrompt.trim(), instruments: value.instruments.map(item => item.trim()), mood: value.mood.map(item => item.trim()), avoid: value.avoid.map(item => item.trim()) };
}

function checkedNarrativeArc(value, duration) {
  if (!Number.isFinite(duration) || duration <= 0 || !Array.isArray(value) || value.length < 1) return null;
  let end = 0;
  for (const segment of value) {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)
      || !Number.isFinite(segment.start) || !Number.isFinite(segment.end) || Math.abs(segment.start - end) > 0.000001
      || segment.start < 0 || segment.end <= segment.start || segment.end > duration) return null;
    for (const key of ['label', 'emotion', 'reason']) {
      if (typeof segment[key] !== 'string' || !segment[key].trim()) return null;
    }
    if (!NARRATIVE_MOODS.includes(segment.mood) || !['gradual', 'sudden'].includes(segment.transition)) return null;
    if (segment.arrangement !== undefined && !checkedArrangement(segment.arrangement)) return null;
    if (![segment.energy, segment.tension].every(n => Number.isInteger(n) && n >= 0 && n <= 100)) return null;
    if (!Array.isArray(segment.uncertainty) || !segment.uncertainty.every(item => typeof item === 'string')) return null;
    end = segment.end;
  }
  if (Math.abs(end - duration) > 0.000001) return null;
  return value.map(segment => ({ start: segment.start, end: segment.end, label: segment.label,
    emotion: segment.emotion, mood: segment.mood, energy: segment.energy, tension: segment.tension,
    transition: segment.transition, ...(segment.arrangement !== undefined ? { arrangement: checkedArrangement(segment.arrangement) } : {}),
    reason: segment.reason, uncertainty: [...segment.uncertainty] }));
}

function checkedResult(value, input) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of ['sceneDescription', 'visualStyle', 'narrativeTone', 'musicDirection']) {
    if (typeof value[key] !== 'string' || !value[key].trim()) return null;
  }
  if (!STYLES.includes(value.suggestedMusicStyle)) return null;
  if (!Number.isFinite(value.confidence) || value.confidence < 0 || value.confidence > 1) return null;
  const narrative = input?.scoringMode === 'narrative';
  if (value.scoringMode !== undefined && value.scoringMode !== (narrative ? 'narrative' : 'standard')) return null;
  const narrativeArc = narrative ? checkedNarrativeArc(value.narrativeArc, input.duration) : null;
  if (narrative ? !narrativeArc || value.emotionByThirds !== undefined
    : value.narrativeArc !== undefined || !Array.isArray(value.emotionByThirds) || value.emotionByThirds.length !== 3) return null;
  for (const item of narrative ? [] : value.emotionByThirds) {
    if (!item || typeof item.mood !== 'string' || typeof item.reason !== 'string' || !Number.isInteger(item.energy) || item.energy < 0 || item.energy > 100) return null;
  }
  if (!Array.isArray(value.uncertainty) || !value.uncertainty.every(item => typeof item === 'string')) return null;
  // Existing projects and captured results predate the optional identity fields.
  if (value.musicDirectionId !== undefined && (typeof value.musicDirectionId !== 'string' || !Object.hasOwn(DIRECTION_STYLES, value.musicDirectionId))) return null;
  const musicProfile = value.musicProfile === undefined ? undefined : checkedMusicProfile(value.musicProfile);
  if (musicProfile === null) return null;
  if (narrative && (value.musicDirectionId === undefined || musicProfile === undefined)) return null;
  const uncertainty = [...value.uncertainty];
  if (narrative) {
    if (!Array.isArray(input.frameTimes) || input.frameTimes.length < 4 || input.frameTimes.length > 32
      || !input.frameTimes.every((time, index) => Number.isFinite(time) && time >= 0 && time <= input.duration && (!index || time > input.frameTimes[index - 1]))) return null;
    const evidenceLimit = input.frameTimes.length < 12 ? `实际仅 ${input.frameTimes.length} 张抽帧，短暂表情和转折可能未被采到；分段是可见证据下的建议。` : '抽帧之间的动作、对白和人物意图无法确定；转折时间仅为可见画面支持的估计。';
    // Always disclose sparse evidence, even if the model omitted that limitation.
    if (!uncertainty.includes(evidenceLimit)) uncertainty.push(evidenceLimit);
  }
  return {
    source: 'codex_vision',
    sceneDescription: value.sceneDescription, visualStyle: value.visualStyle,
    narrativeTone: value.narrativeTone,
    ...(narrative ? { scoringMode: 'narrative', duration: input.duration, frameTimes: [...input.frameTimes], narrativeArc }
      : { emotionByThirds: value.emotionByThirds }),
    musicDirection: value.musicDirection,
    suggestedMusicStyle: DIRECTION_STYLES[value.musicDirectionId] ?? value.suggestedMusicStyle,
    ...(value.musicDirectionId === undefined ? {} : { musicDirectionId: value.musicDirectionId }),
    ...(musicProfile ? { musicProfile } : {}),
    uncertainty, confidence: Math.min(narrative && input.frameTimes.length < 12 ? 0.6 : 0.8, value.confidence),
  };
}

function runCli(cli, args, cwd, signal, inputText) {
  return new Promise((resolve, reject) => {
    const managed = managedCodexConfig();
    const home = process.env.USERPROFILE || os.homedir();
    const child = spawn(cli, args, {
      cwd, windowsHide: true, stdio: [inputText === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      env: managed
        ? createCodexEnvironment({ codexHome: managed.home })
        : { ...process.env, HOME: home, CODEX_HOME: process.env.CODEX_HOME || path.join(home, '.codex') },
    });
    let settled = false;
    let outputBytes = 0;
    const timer = setTimeout(() => finish(new Error('TIMEOUT')), CLI_TIMEOUT_MS);
    const abort = () => finish(new Error('ABORTED'));
    signal?.addEventListener('abort', abort, { once: true });
    function finish(error, code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error || code !== 0) {
        child.kill();
        reject(error || new Error('CLI_FAILED'));
      } else resolve();
    }
    child.stdout.on('data', data => { outputBytes += data.length; if (outputBytes > 2_000_000) finish(new Error('CLI_OUTPUT_TOO_LARGE')); });
    child.stderr.on('data', data => { outputBytes += data.length; if (outputBytes > 2_000_000) finish(new Error('CLI_OUTPUT_TOO_LARGE')); });
    child.once('error', error => finish(error));
    child.once('close', code => finish(null, code));
    if (signal?.aborted) abort();
    else if (inputText !== undefined) {
      child.stdin.once('error', () => finish(new Error('CLI_STDIN_FAILED')));
      try { child.stdin.end(inputText); }
      catch { finish(new Error('CLI_STDIN_FAILED')); }
    }
  });
}

function prompt(input) {
  const times = input.frameTimes.map(time => time.toFixed(2)).join(', ');
  const directions = Object.entries(DIRECTION_STYLES).map(([id, style]) => `${id} (${style})`).join(', ');
  // Method adapted from the user-supplied ai-video-scoring-prompts skill.
  // Keep the existing schema: downstream adapters render their own native input.
  const scoringRules = `Build a film-scoring brief before choosing musical adjectives: purpose, existing picture duration, intended listener emotion, tonal/harmonic character, measured tempo and meter, instrumental roles, timed development, and exclusions. Use the existing output fields; do not add schema fields.
Make the intended emotion audible through register, dynamics, articulation, harmonic tension and changes in accompaniment. Minor/major color and tempo ranges are possible composition choices, never universal rules or measurements from pictures. A high-energy scene is not automatically cheerful, faster or louder. The application supplies measured rhythm; do not replace it with a mood-to-BPM table or infer an exact key or time signature from still frames.
Within musicProfile, give the selected instruments complementary melodic, harmonic and rhythmic roles. Exchange lead and accompaniment across phrases where appropriate. Preserve the selected cultural palette and any explicit musical constraint; do not add unrelated instruments merely to fill roles. Suspense may use a low pedal, sparse suspensions and restrained dissonance; lyrical sadness may use lower-register legato phrases; relief may release harmonic tension. Choose these actions only when the visible emotion supports them.
Use the established picture time axis for musical changes. Distinguish the harmonic cadence from its final resonance: resolve the phrase early enough that its tail fits inside the final picture interval. Keep one continuous melody and connected transitions. Still frames cannot establish dialogue or audio loudness; do not invent speech windows, silence the original track or prescribe a universal mixing gain. A reference supplies broad timbre, groove and production character; a new original route writes its own melody rather than copying a reference tune.`;
  const genreRules = `Automatically select and apply the musical identity; the user normally only changes it if dissatisfied. Company projects commonly include the following visual families. These are conditional examples, never assumptions about unseen footage:
- Three Kingdoms / Chinese historical military visuals: chinese-three-kingdoms; battlefield passages prioritize low bowed strings, erhu ensemble parts and Chinese battle drums with Chinese modal themes. Low brass may add restrained depth when it fits the cinematic palette, without imposing Western heroic fanfares. Distinguish the musical treatment of supported scenes: suspended phrases and withheld percussion for watchful pauses; dotted riding figures for visible cavalry; separated weighty accents for shield formations; interlocking short figures and irregular percussion bursts for close combat; retiring drums and longer bowed phrases for a settling ending. These are musical choices from visible scene character, not measured gait, beat timing or a required sequence. Do not impose one pulse, constant half-time drums or one accompaniment pattern throughout. Lyrical, reflective or court scenes may instead favor guqin, pipa or xiao and lighter accompaniment; neither force pipa into the battlefield pulse nor globally exclude it. Strategy, grief, battlefield pressure and heroism change the mood and arrangement within this identity; do not make every scene triumphant.
- Chinese wuxia / jianghu: chinese-wuxia; flowing dizi or xiao melody, guzheng or pipa, expressive erhu and light Chinese percussion. Martial action increases articulation and density while retaining this instrumental language.
- Western high fantasy: cinematic-western-fantasy; symphonic strings, French horns, woodwinds, harp and orchestral percussion. Choose noble, dark, mysterious or lyrical treatment from the actual scene; do not default to playful adventure or Chinese traditional instruments.
- Japanese shonen / hot-blooded anime: game-japanese-anime; melodic electric guitars, bass, live rock drums, driving strings and optional piano. Keep a memorable instrumental theme; Japanese anime does not automatically mean koto, shamisen or traditional Japanese folk instrumentation.
Choose a coherent instrumental palette for the selected family and visible tone. Include only instruments that serve the composition; do not add instruments to fill a quota. Describe melodic language and arrangement as well as instruments. The positive stylePrompt and instruments must agree with the selected musicDirectionId; avoid only describes exclusions. Visual intensity changes dynamics, not cultural identity. For mixed or unsupported styles choose another available direction and state uncertainty. Never use file names or the company's usual projects as evidence.`;
  if (input.scoringMode === 'narrative') return `You are a film composer analyzing ${input.frameTimes.length} ACTUAL sampled still frames in chronological order, laid out left to right in EIGHT columns and FOUR rows on one contact sheet. Only the numbered cells 1 through ${input.frameTimes.length} are evidence; remaining blank cells are not frames. Numbered timestamps in seconds: ${input.frameTimes.map((time, index) => `${index + 1}=${time}`).join(', ')}. Exact video duration is ${input.duration} seconds.
${genreRules}
${scoringRules}
Describe only visible subjects, facial expressions when readable, interactions, composition, art direction and changes supported by these actual frames. Do not invent dialogue, identities, hidden intentions or action between stills. These small images cannot establish an entire plot. If a face, event or turn is unreadable or absent, explicitly state uncertainty. More frames do not make an inferred plot certain.
Build narrativeArc from ACTUAL supported emotional or dramatic turns at their observed times, NOT equal thirds, NOT equal spacing, NOT a forced four-part story. Return one or more contiguous positive-length segments covering exactly 0 through ${input.duration}; each start equals the previous end, the first start is 0 and the final end is ${input.duration}. If no turn is visible, ONE segment is correct. Never insert a joyful-to-suspenseful-to-heroic-to-resolved progression just because those moods are available. Use actual timestamps to locate a turn near its supporting frames; when the turn is only bracketed between sampled frames, explain that timing uncertainty instead of claiming an exact edit or action.
For each segment provide a Simplified Chinese label and emotion, mood from joyful/suspenseful/heroic/sad/calm/ominous/resolved/neutral, INTEGER energy and tension each 0..100, transition gradual or sudden for entry into this segment, a visible reason referring to actual numbered frame timestamps, and an uncertainty array describing unsupported or unclear details. Preserve the complete musical intent and relevant uncertainties. Energy is musical intensity; tension is harmonic/dramatic unease. They are independent: joy and dread can have identical energy. A sudden visual cut alone does not prove an emotional change. Distinguish emotional character using harmony, register, phrasing, articulation and orchestration, not just volume, speed or drum density. Keep ONE recurring melodic theme and coherent instrumental identity throughout; gradual or sudden emotional changes remain parts of one complete musical composition. Start and end with complete musical phrases; do not demand separate tracks or audible edits. All music must be pure instrumental, with no singing, speech, choir or vocal textures. Do not infer BPM, exact movement or beat timing from still frames; the app measures rhythm separately from video.
For EACH segment also return an executable arrangement with ALL four fields: style (restrained/lyrical/driving/martial/suspense/resolving), lead (ensemble/plucked/bowed/wind/piano/guitar/synth), groove (sparse/pulse/flowing/half-time/driving/suspended), articulation (short/sustained/mixed). These fields control the actual reference score and model prompt. Do not leave musical instructions only in reason. For example, a watchful bowed-string passage can use suspense + bowed + suspended + sustained, a weighty shield-line passage can use martial + ensemble + half-time + short, and a long-note ending needs resolving + suspended + sustained with an appropriate lead. These are examples, not a required progression or one groove for every battle scene. Choose lead roles from instruments present in musicProfile; plucked can mean pipa/guqin when the scene supports it, bowed can mean erhu/strings, wind can mean xiao/flute. Keep the same thematic motif while changing the lead, groove, articulation and section style to reflect the visible emotional turns. A sparse threatening section and a martial climax need different arrangements even if their measured energy is equal.
Choose musicDirectionId from: ${directions}, and set suggestedMusicStyle to its parenthesized base style. musicDirection explains the overall coherent instrumental choice in Simplified Chinese. Keep musicProfile global and reusable: stylePrompt describes English musical genre/texture/character without plot or time commands, instruments lists English instrumental phrases, mood lists English musical-character phrases, and avoid lists incompatible musical traits. Include all necessary musical intent and exclusions. Only musicProfile uses English; all other free-text fields use Simplified Chinese. Do not include vocal exclusions in musicProfile; instrumental mode handles them. Preserve a coherent cultural identity and related instrumental palette, while allowing contrasting section styles and lead handovers within that palette. Do not flatten the entire piece into one emotional treatment. Keep uncertainty explicit, especially with few frames. Confidence describes visible evidence strength, not statistical probability, and must be <=0.8 (<=0.6 if fewer than 12 frames). Return concise JSON matching the narrative schema, without emotionByThirds. Do not call tools or read other files.`;
  return `You are a film composer analyzing a 3x3 contact sheet of NINE still frames in chronological order. The video is ${input.duration.toFixed(2)} seconds long; frame timestamps are ${times} seconds. Each row is one third of the clip.
${genreRules}
${scoringRules}
Describe only subjects, colors, materials, visible cultural or period markers, art direction and changes actually visible in these nine frames. Infer a cautious mood progression for opening, development and ending, with one reason tied to visible evidence in each third. Separate musical identity from rhythmic intensity: choose the instrumentation and genre from supported art direction, culture, setting and tone. Do not equate armor, visual motion, dark lighting or a battlefield with Western epic orchestration or a triumphant mood. A fast or intense scene can keep restrained, culturally appropriate instrumentation. If the cultural or period evidence is absent, say so; do not invent it.
For example, clearly visible Chinese historical battlefield art can suggest low bowed strings, erhu ensemble parts and Chinese war drums, with restrained low brass depth if appropriate. A quiet court or reflective scene can instead support guqin, pipa and xiao. Choose phrasing, accent groups, space and instrumental handovers for the actual scene instead of one repeating pulse. Military art does not by itself call for heroic Western brass fanfares, celebratory pop or EDM. This is an example, not a default for other footage. Use the specific visible art direction to choose musicDirectionId from: ${directions}. Set suggestedMusicStyle to that direction's base style in parentheses. musicDirection explains the specific instrumental choice in Simplified Chinese.
Return a reusable musicProfile containing ONLY musical descriptions: stylePrompt describes English genre, texture and musical character, instruments lists English instrumental phrases, mood lists English musical-character phrases, and avoid lists incompatible musical traits to exclude. Include all necessary musical intent and exclusions. Only musicProfile uses English; all other free-text fields use Simplified Chinese. Keep stylePrompt specific to the visible art direction, not a generic category. Do not include plot, character names, shot lists, file names, timing commands or unsupported instrument claims in musicProfile. All suggested music is pure instrumental; do not request singing, speech, choir or vocal textures. Do not place vocal-related exclusions in this provider-neutral profile; the generator's instrumental mode handles them. Do not invent BPM from still frames. Do not add loudness, drums or celebratory character just because the scene looks large or busy.
For each third, energy must be an INTEGER from 0 to 100 for suggested musical intensity; a quiet scene might be 20 to 35, never 0.2. You cannot infer exact movement, cuts, tempo or beat timing from nine still frames; the app measures rhythm separately from the actual video. Treat any plot, character intent, action between stills or emotional certainty as unknown unless plainly visible. In uncertainty, state what cannot be inferred from nine frames. Confidence describes the evidence for the inferred narrative tone or mood, not statistical probability; keep it at or below 0.8 because only still frames are available. Output concise JSON matching the schema. Do not call tools or read other files.`;
}

async function analyzeWithCli(input, signal) {
  const cli = await findDesktopCodex();
  if (!cli) throw new Error('CLI_NOT_FOUND');
  const tempRoot = path.resolve(os.tmpdir());
  if (/[^\x20-\x7e]/.test(tempRoot)) throw new Error('ASCII_TEMP_UNAVAILABLE');
  const directory = await fs.promises.mkdtemp(path.join(tempRoot, 'mupu-vision-'));
  const imagePath = path.join(directory, 'contact.jpg');
  const schemaPath = path.join(directory, 'schema.json');
  const outputPath = path.join(directory, 'result.json');
  try {
    await Promise.all([
      fs.promises.writeFile(imagePath, input.jpeg),
      fs.promises.writeFile(schemaPath, JSON.stringify(input.scoringMode === 'narrative' ? narrativeResponseSchema : responseSchema)),
    ]);
    const managed = managedCodexConfig();
    const args = [
      'exec', '--ignore-user-config', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check',
      ...(managed ? CODEX_AUTH_ARGS : ['-m', MODEL]),
      '--output-schema', schemaPath, '-i', imagePath, '-o', outputPath, prompt(input),
    ];
    await runCli(cli, args, directory, signal);
    const raw = await fs.promises.readFile(outputPath, 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); }
    catch { throw new Error('INVALID_CLI_RESPONSE'); }
    const result = checkedResult(parsed, input);
    if (!result || input.scoringMode === 'narrative' && result.narrativeArc.some(segment => !segment.arrangement)) throw new Error('INVALID_CLI_RESPONSE');
    return result;
  } finally {
    // Only delete the unique directory we created under the resolved temp root.
    const relative = path.relative(tempRoot, path.resolve(directory));
    if (relative.startsWith('mupu-vision-') && !relative.includes(path.sep) && !relative.includes('..')) {
      await fs.promises.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function POST(request) {
  const expectedOrigin = new URL(request.url).origin;
  if (request.headers.get('origin') !== expectedOrigin || ['cross-site', 'same-site'].includes(request.headers.get('sec-fetch-site'))) {
    return reply(403, 'ORIGIN_REJECTED', '仅允许从当前工具页面发起视觉分析。');
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) {
    return reply(415, 'UNSUPPORTED_MEDIA_TYPE', '请以 JSON 发送 JPEG 联系表。');
  }
  if (running) return reply(429, 'VISION_BUSY', 'Codex 正在分析另一段画面，请稍后再试。');
  let input;
  try { input = validInput(await readLimitedJson(request)); }
  catch (error) {
    return reply(400, error?.message === 'BODY_TOO_LARGE' ? 'BODY_TOO_LARGE' : 'INVALID_JSON', '视觉分析请求无效。');
  }
  if (!input) return reply(400, 'INVALID_INPUT', '视觉联系表或时间码无效。');

  running = true;
  try {
    const result = await analyzeWithCli(input, request.signal);
    return Response.json(result, { headers: { 'Cache-Control': 'no-store, private' } });
  } catch (error) {
    const code = error?.message === 'CLI_NOT_FOUND' ? 'CODEX_NOT_INSTALLED'
      : error?.message === 'TIMEOUT' ? 'CODEX_TIMEOUT'
        : 'CODEX_UNAVAILABLE';
    return reply(503, code, input.scoringMode === 'narrative'
      ? 'Codex 复杂叙事分析暂不可用，尚未完成画面情绪转折识别。' : 'Codex 画面分析暂不可用，已改用本地视觉特征建议。');
  } finally { running = false; }
}

module.exports = { POST, findDesktopCodex, runCli, managedCodexConfig, checkedResult, checkedNarrativeArc, validInput, responseSchema, narrativeResponseSchema, prompt, DIRECTION_STYLES, NARRATIVE_MOODS };
