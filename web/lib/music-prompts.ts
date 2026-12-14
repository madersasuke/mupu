import type { ProjectData } from './projects';
import { getMusicDirection, recommendDirection } from './music-styles.ts';
import { combineMotionAndCueEnergy } from './motion-music-guide.ts';
import { activeMusicProfile, resolveNarrativeLead } from './music-profile.ts';
import { isCompanyMusicProvider, musicPlanMetadata, type MusicProvider } from './company-music.ts';
import { describeNarrativeMood, describeNarrativeArrangement, narrativeCueTimeline, validateNarrativeArrangementSpec, type ScoringMode } from './narrative-arrangement.ts';

export type MusicPromptProvider = MusicProvider;
export type MusicPromptInput = Pick<ProjectData, 'style' | 'bpm' | 'intensity' | 'duration' | 'cues' | 'hitPoints'> &
  Partial<Pick<ProjectData, 'styleNote' | 'musicReference' | 'brief' | 'sourceSummary' | 'motionGuide' | 'musicProfile'>> & { musicDirection?: string; scoringMode?: ScoringMode };
export type MusicPromptOptions = {
  mode?: 'prompt-only' | 'arrange-draft' | 'text';
  feedback?: string;
  scoreAbc?: string;
};
export type MusicPrompts = {
  formatVersion: 'official-v2';
  stylePrompt: string;
  arrangementNotes: string;
  lyrics: string;
  // An adapter must actually support and populate an exclusion field to use this.
  excludeStyles: string;
};

/** No application character budget. Adapters verify the real model input. */
export const MUSIC_STYLE_CODEPOINT_BUDGET = Infinity;
export const YUE_STYLE_CODEPOINT_BUDGET = Infinity;
export const OFFICIAL_MUSIC_PROMPT_SOURCES = {
  sunoVocabulary: 'https://help.suno.com/en/articles/9010177',
  sunoCustomMode: 'https://help.suno.com/en/articles/3726721',
  sunoExclude: 'https://help.suno.com/en/articles/3161921',
  yueGeneration: 'https://github.com/multimodal-art-projection/YuE/blob/main/docs/generation.md',
  yueInstrumental: 'https://github.com/multimodal-art-projection/YuE/blob/main/skills/yue2-music/instrumental/SKILL.md',
  yueInstrumentalImplementation: 'https://github.com/multimodal-art-projection/YuE/blob/main/skills/yue2-music/instrumental/scripts/instrumental.py',
} as const;

type StyleFieldInput = {
  musicalTerms: string[];
  supplementaryTerms?: string[];
  timeline: string;
  accents?: string;
  narrative?: boolean;
};

/** Suno Styles stays descriptive; suno.cn's adapter sets Instrumental separately. */
function sunoStyleField({ musicalTerms, supplementaryTerms = [], timeline, narrative }: StyleFieldInput): string {
  const style = ['Instrumental', ...musicalTerms, ...supplementaryTerms].filter(Boolean).join(', ');
  return [style + (narrative ? '.' : ''), timeline].filter(Boolean).join(' ');
}

/** YuE2 instrumental.py prepares style this way; the native encoder owns [Tags]/[Lyrics]. */
function yue2StyleField({ musicalTerms, supplementaryTerms = [], timeline, accents, narrative }: StyleFieldInput): string {
  const instrumentalConditions = ['no vocals', 'no singing', 'no choir', 'no spoken words',
    ...(narrative ? ['no chanting, humming or vocal samples'] : [])];
  const style = ['Instrumental', ...musicalTerms, ...instrumentalConditions, ...supplementaryTerms].filter(Boolean).join(', ');
  return [style + (narrative ? '.' : ''), timeline, accents].filter(Boolean).join(' ');
}

const bounded = (value: unknown, limit: number): string => typeof value === 'string'
  ? Array.from(value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, limit).join('') : '';
const level = (value: number) => value < 36 ? 'restrained' : value < 70 ? 'moderate' : 'powerful';
const cleanEnergy = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
  ? Math.min(100, Math.max(0, value)) : 50;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

// Carry musical performance choices into the model field without copying the
// underlying picture report, project identifiers or arbitrary scene prose.
function cuePerformance(description: unknown): string {
  const text = bounded(description, Infinity);
  const patterns: [RegExp, string][] = [
    [/无鼓|撤鼓|鼓退出|不加鼓|\bno drums\b|\bdrums? (?:absent|stop|recede)\b/i, 'percussion rests'],
    [/悬停|悬置|\bsuspended\b/i, 'suspended pulse and long notes'],
    [/低音持续|持续低音|低音踏板|\bpedal tone\b/i, 'low pedal and suspended harmony'],
    [/附点|马蹄|\bdotted\b|\bgallop(?:ing)?\b/i, 'dotted galloping rhythm'],
    [/半拍|\bhalf[- ]time\b/i, 'heavy half-time accents'],
    [/十六分|\bsixteenth[- ]note\b/i, 'sixteenth-note rhythmic figures'],
    [/切分|错位重音|\bsyncopat\w*\b/i, 'syncopated accents'],
    [/滚奏|短滚|\bdrum (?:fills?|rolls?)\b/i, 'short drum fills and rolls'],
    [/长音|长线|\bsustained\b/i, 'sustained melodic phrases'],
    [/停顿|休止|\brests?\b|\bbreath spaces?\b/i, 'brief rhythmic rests'],
    [/问答|呼应|\bcall[- ]and[- ]response\b/i, 'ensemble call-and-response'],
  ];
  return patterns.filter(([pattern]) => pattern.test(text)).map(([, term]) => term).join(', ');
}

// The scoring skill treats emotion independently of speed or loudness. Only
// supported musical terms enter conditioning; raw picture reports stay in notes.
function emotionalArc(project: MusicPromptInput): string[] {
  const moods = project.cues.map(cue => {
    const text = cue.emotion || '';
    if (/suspense|ominous|tense|悬疑|戒备|隐忍|不安|紧张/i.test(text)) return 'suspended harmonic tension';
    if (/sad|sorrow|solemn|悲|苍凉/i.test(text)) return 'solemn restrained phrasing';
    if (/joyful|playful|愉悦|欢乐|轻快/i.test(text)) return 'light buoyant articulation';
    if (/heroic|determined|战意|热血|激昂/i.test(text)) return 'resolute weighty phrasing';
    if (/calm|quiet|resolved|释然|平静|余韵/i.test(text)) return 'spacious settled phrasing';
    return '';
  }).filter((mood,index,list)=>mood&&mood!==list[index-1]);
  return moods.length ? [`emotional arc: ${moods.join(' then ')}`] : [];
}

function cueEnergy(project: MusicPromptInput, cue: MusicPromptInput['cues'][number]): number {
  const points=project.motionGuide?.points.filter(point=>point.time>=cue.start&&point.time<cue.end);
  if(!points?.length)return cleanEnergy(cue.energy);
  const measured=points.reduce((sum,point)=>sum+point.energy,0)/points.length;
  return combineMotionAndCueEnergy(cleanEnergy(cue.energy)/100,measured)*100;
}

/** Same picture boundaries and source dynamics used by the score builder. This
 * is musical conditioning in the style field, never invented lyric syntax. */
export function pictureMusicTimeline(project: MusicPromptInput, compact = false): string {
  if (!finite(project.duration) || project.duration <= 0) return '';
  const cues = project.cues.filter(c => finite(c.start) && finite(c.end) && c.start >= 0 && c.start < project.duration && c.end > c.start)
    .slice().sort((a,b)=>a.start-b.start);
  if (!cues.length) return '';
  const energies=cues.map(c=>cueEnergy(project,c)), peak=Math.max(...energies), valley=Math.min(...energies);
  const time=(n:number)=>String(Number(n.toFixed(2)));
  const plan=cues.map((cue,i)=>{
    const energy=energies[i], previous=energies[Math.max(0,i-1)];
    const high=peak-valley>=18&&energy>=peak-5;
    const releasing=i>0&&energy<previous-12;
    const action=high?'climax':releasing?'release':energy<36?'soft':energy>=70?'urgent':i>0&&energy>previous+12?'build':'steady';
    const interval=`${time(cue.start)}-${time(Math.min(cue.end,project.duration))}s`;
    if(compact)return `${interval} ${action}`;
    const texture=cuePerformance(cue.description)||(high||energy>=70?'dense urgent pulse':energy<36?'sparse unhurried phrases':'measured pulse');
    return `${interval}: ${action}, ${texture}, dynamics ${Math.round(energy)}/100${cue.emotion?`, ${bounded(cue.emotion,Infinity)}`:''}${i===cues.length-1?', resolve the theme and end naturally':''}`;
  });
  return `Timeline: ${plan.join('; ')}.`;
}

function energyDirection(project: MusicPromptInput): string[] {
  const cues = project.cues.filter(cue => finite(cue.start) && finite(cue.end) && cue.end > cue.start)
    .slice().sort((a, b) => a.start - b.start);
  if (!cues.length) return [`${level(cleanEnergy(project.intensity))} dynamics`];
  const energies = cues.map(cue => cueEnergy(project,cue));
  const first = energies[0], last = energies.at(-1)!;
  const peak = Math.max(...energies), valley = Math.min(...energies);
  const result = [`${level(first)} opening`];
  if (peak - valley >= 24) {
    const peakIndex = energies.indexOf(peak);
    if (peakIndex === 0) result.push('strong initial statement with contrasting softer passages');
    else if (peakIndex === energies.length - 1) result.push('gradual crescendo toward the final section');
    else result.push('evolving orchestration with a central dynamic peak');
    if (last <= peak - 20) result.push('gentle release after the climax');
  } else result.push('subtle variations in texture and rhythmic density');
  return result;
}

function referenceTexture(project: MusicPromptInput): string[] {
  const reference = project.musicReference;
  if (!reference) return [];
  const terms: string[] = [];
  if (reference.brightness === 'warm') terms.push('warm mellow timbre');
  else if (reference.brightness === 'bright') terms.push('bright clear timbre');
  else if (reference.brightness === 'balanced') terms.push('balanced tonal color');
  if (reference.rhythmicDensity === 'sparse') terms.push('spacious rhythmic texture');
  else if (reference.rhythmicDensity === 'dense') terms.push('detailed rhythmic texture');
  else if (reference.rhythmicDensity === 'moderate') terms.push('balanced rhythmic texture');
  if (finite(reference.dynamicRangeDb) && reference.dynamicRangeDb >= 10) terms.push('expressive dynamic contrast');
  else if (finite(reference.dynamicRangeDb) && reference.dynamicRangeDb < 5) terms.push('evenly controlled dynamics');
  // The measured reference tempo never replaces the picture-derived tempo.
  // Spectrum and onset density do not identify genre, instruments or melody.
  return terms;
}

function musicalFeedback(feedback: string | undefined): string[] {
  // Only map known classes to musical language. Never send raw errors, hashes,
  // paths, seconds or retry instructions as model conditioning.
  const value = bounded(feedback, Infinity).toLowerCase();
  const result: string[] = [];
  if (/重音|起音|accent|attack|hit/.test(value)) result.push('clear rhythmic accents');
  if (/能量|强度|energy|dynamic/.test(value)) result.push('distinct dynamic contrast between phrases');
  if (/片长|时长|长度|duration|length|结尾|收束|ending|cadence|truncat/.test(value)) {
    result.push('concise complete phrasing with a resolved final cadence');
  }
  return result;
}

/** Use only the native section comments found in the actual supplied score. */
export function yueInstrumentalSections(scoreAbc: string): string {
  if (typeof scoreAbc !== 'string' || scoreAbc.length > 256 * 1024) return '';
  return [...scoreAbc.matchAll(/^% (intro|verse|pre-chorus|chorus|bridge|interlude|outro|instrumental)\s*$/gm)]
    .map(match => `[${match[1].split('-').map(word => word[0].toUpperCase() + word.slice(1)).join('-')}]`).join('\n\n');
}

// Narrative scoring shares a musical vocabulary and instrument family across
// cues. Free-form profile prose may also prescribe a single emotional arc, so
// extract concrete musical terms from profiles. Neutral user style phrases
// can remain verbatim, including instruments or genres outside this lexicon.
const NARRATIVE_STYLE_TERMS = /\b(?:orchestral film score|film score|electronic fusion|lo-fi hip-hop|alternative rock|bossa nova|drum and bass|minimal techno|heavy metal|Chinese|Japanese|Western|Celtic|Nordic|Indian|Arabic|Latin|historical|fantasy|cinematic|documentary|orchestral|symphonic|chamber|classical|baroque|pentatonic|modal|acoustic|electronic|industrial|synthwave|chiptune|ambient|downtempo|jazz|blues|bluegrass|folk|indie|rock|metal|pop|funk|reggae|gamelan)\b|(?:电影配乐|管弦乐|交响乐|室内乐|五声音阶|民族调式|中国风|国风|民乐|古典|爵士|电子|摇滚|放克)/gi;
const NARRATIVE_INSTRUMENT_TERMS = /\b(?:Chinese (?:war |battle )?drums|French horns?|electric piano|felt piano|acoustic piano|acoustic guitar|electric guitar|rhythm guitar|bass guitar|electric bass|upright bass|double bass|synth(?:esizer)? bass|synth(?:esizer)? pads|analog polysynth|polysynth|drum machines?|drum kit|rock drums|hand percussion|wooden mallets|string quartet|chamber strings|string ensemble|woodwinds|guqin|guzheng|pipa|erhu|dizi(?: flute)?|xiao(?: flute)?|suona|yangqin|zhongruan|hulusi|bawu|sheng|ruan|morin khuur|piano|guitar|mandolin|banjo|harp|celesta|bassoon|clarinet|piccolo|oboe|flute|trumpet|trombone|tuba|horns?|brass|strings|violin|viola|cello|timpani|cymbals|snare|drums|percussion|mallets|marimba|vibraphone|xylophone|glockenspiel|bells|handpan|waterphone|synthesizers?|synths?|sub-bass|pads|drones|clavinet|Rhodes|Hammond organ|organ|accordion|harmonica|sitar|tabla|bansuri|duduk|oud|ney|saz|darbuka|koto|shakuhachi|taiko|gamelan|steelpan|mbira|kalimba|ocarina|bass)\b|(?:古琴|古筝|琵琶|二胡|笛子|竹笛|唢呐|扬琴|电钢琴|钢琴|小提琴|中提琴|大提琴|低音提琴|木吉他|电吉他|吉他|圆号|长号|小号|木管|铜管|弦乐|打击乐|合成器|战鼓|竖琴|马林巴|手碟|箫|笙|阮)/gi;
const narrativeTerms = (text: string, pattern: RegExp): string[] => [...text.matchAll(pattern)].map(match => match[0]
  .replace(/Chinese (?:war |battle )drums/i, 'Chinese drums'));
const uniqueTerms = (terms: string[]): string[] => {
  const seen = new Set<string>();
  return terms.filter(term => { const key = term.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; });
};
const NARRATIVE_GLOBAL_AFFECT = /\b(?:majestic|triumphant|victory|heroic|joy(?:ful|ous)?|happ(?:y|iness)|sad(?:ness)?|sorrow(?:ful)?|mourn(?:ful|ing)?|grief|melanchol(?:y|ic)|suspense(?:ful)?|mystery|mysterious|anxious|tense|tension|ominous|menacing|calm|peaceful|serene|relaxed|cheerful|playful|whimsical|mischievous|aggressive|uplifting|upbeat|euphoric|epic|dramatic|solemn|somber|sombre|gloomy|regal|stoic|strategic|intimate|heartfelt|haunting|uneasy|emotional|romantic|angry|energetic|powerful|climax|crescendo|decrescendo|throughout|always|never|entire|whole|global|everywhere|ending|opening|final|vocals?|singing|choir|speech|humming|chanting)\b|全[程片曲部]|始终|从头到尾|一直|永远|情绪|高潮|渐强|渐弱|收尾|结尾|开场|热血|激昂|史诗|恢弘|宏伟|庄严|庄重|雄壮|悲|忧|哀|欢|喜|紧张|悬疑|惊悚|恐怖|不安|恐惧|阴森|阴暗|诡异|温柔|温暖|治愈|平静|安静|宁静|舒缓|激烈|愤怒|浪漫|甜蜜|庆祝|人声|歌唱|吟唱|哼唱|合唱|配音|念白|朗读/i;

function narrativeMusicIdentity(project: MusicPromptInput, tags: readonly string[], profile: ReturnType<typeof activeMusicProfile>): string[] {
  // Preserve exclusions as exclusions; never turn "no drums" into a request
  // for drums while extracting vocabulary from a user correction.
  const note = bounded(project.styleNote, Infinity);
  const negated = /\b(?:no|without|avoid|not|instead of|less)\b[^,;.!]*|(?:不要|避免|不用|少一点|少用|不加)[^，,；;.。]*/gi;
  const sources = [note, profile?.stylePrompt ?? tags.join(', '), ...(profile?.instruments ?? [])];
  const exclusions = sources.flatMap(text => [...text.matchAll(negated)].map(match => match[0]));
  const positiveSources = sources.map(text => text.replace(negated, ' '));
  const positiveNote = positiveSources[0];
  const neutralNote = positiveNote.split(/[，,；;。.!?]/u).map(term => term.trim())
    .filter(term => term && !NARRATIVE_GLOBAL_AFFECT.test(term));
  const neutralInstruments = positiveSources.slice(2).map(term => term.trim()).filter(term => term && !NARRATIVE_GLOBAL_AFFECT.test(term));
  const preferred = positiveSources.join(', ');
  const vocabulary = narrativeTerms(preferred, NARRATIVE_STYLE_TERMS);
  const instruments = narrativeTerms(preferred, NARRATIVE_INSTRUMENT_TERMS);
  // Preserve each excluded musical trait's scope. "Rock guitar riffs" does not
  // forbid every guitar, and "Playful folk flourishes" does not forbid folk.
  const avoided = uniqueTerms([...exclusions.map(text => text.replace(/^(?:no|without|avoid|not|instead of|less)\s+|^(?:不要|避免|不用|少一点|少用|不加)/i, '').trim()),
    ...(profile?.avoid ?? [])].filter(Boolean));
  const identity = uniqueTerms([
    ...neutralNote,
    ...neutralInstruments,
    ...(vocabulary.length ? vocabulary : narrativeTerms(tags.join(', '), NARRATIVE_STYLE_TERMS)),
    ...(instruments.length ? instruments : narrativeTerms(tags.join(', '), NARRATIVE_INSTRUMENT_TERMS)),
  ]).filter(term => !avoided.some(avoid => avoid.toLowerCase() === term.toLowerCase()));
  return [...identity, ...avoided.map(term => `avoid ${term}`)];
}

function buildNarrativeMusicPrompts(project: MusicPromptInput, provider: MusicPromptProvider, options: MusicPromptOptions): MusicPrompts {
  const selected = getMusicDirection(project.musicDirection);
  const direction = selected?.baseStyle === project.style ? selected : recommendDirection(project.style);
  const profile = activeMusicProfile(project);
  const identity = narrativeMusicIdentity(project, direction.englishTags, profile);
  const bpm = Math.round(Math.min(180, Math.max(40, finite(project.bpm) ? project.bpm : 96)));
  const boundCues = project.cues.map(cue => {
    const arrangement = validateNarrativeArrangementSpec(cue.narrative?.arrangement);
    if (!arrangement) return { cue, instrument: undefined };
    const resolved = resolveNarrativeLead(project, arrangement);
    if (resolved.lead !== arrangement.lead) throw new Error('段落主奏与当前音乐风格不一致，请重新分析情绪编配后生成。');
    return { cue, instrument: resolved.instrument };
  });
  const sectional = project.cues.some(cue => cue.narrative?.arrangement);
  const cueTimeline = sectional ? boundCues.map(({ cue, instrument }) => {
    const section = narrativeCueTimeline({ ...project, cues: [cue] }, provider === 'suno');
    return section ? section + (instrument ? provider === 'suno' ? ` lead ${instrument}` : `; lead instrument: ${instrument}` : '') : '';
  }).filter(Boolean).join('; ') : narrativeCueTimeline(project, provider === 'suno');
  if (!cueTimeline) throw new Error('复杂叙事情绪段落未完成，请先分析情绪转折。');
  const timeline = `Timeline: ${cueTimeline}.`;
  const required = provider === 'suno'
    ? [`${bpm} BPM`, 'one theme and tonal center', sectional ? 'section styles, leads and grooves may change within a shared cultural ensemble' : 'continuous groove', 'unified instrumental ensemble',
      'cue moods and tensions lead', 'natural opening and resolved ending']
    : [`${bpm} BPM`, 'one continuous melodic theme', 'shared tonal center', sectional ? 'continuous musical time with changing sectional styles, lead roles and grooves within the shared cultural ensemble' : 'continuous groove with evolving texture',
      'cohesive ensemble orchestration', 'complementary melodic, harmonic and rhythmic roles',
      'cue mood and tension lead the arrangement', 'complete natural opening and resolved ending'];
  required.push('video underscore', '4/4');
  if (provider === 'suno' && options.mode === 'arrange-draft') required.push('retain the reference melody and phrasing');
  if (provider !== 'suno' && provider !== 'yue2') required.push('no vocals', 'no singing', 'no choir', 'no spoken words', 'no chanting, humming or vocal samples');
  const duration = finite(project.duration) && project.duration > 0 ? project.duration.toFixed(2) : 'unknown';
  const hits = project.hitPoints.filter(finite).filter(time => time >= 0 && time < project.duration).map(time => time.toFixed(2)).join(', ');
  const accents = provider !== 'suno' && hits ? `Picture accents at ${hits}s; carry them within the same continuous theme.` : '';
  const formatPrompt = (extra: string[]) => {
    if (provider === 'suno') return sunoStyleField({ musicalTerms: [...identity, ...required], supplementaryTerms: extra, timeline, narrative: true });
    if (provider === 'yue2') return yue2StyleField({ musicalTerms: [...identity, ...required], supplementaryTerms: extra, timeline, accents, narrative: true });
    const style = ['Instrumental', ...identity, ...required, ...extra].join(', ');
    return provider === 'minimax-music3'
      ? `Global Metadata:\n${style}. Intended duration ${duration} seconds.\n\nVocal Details:\nInstrumental only. The melodic lead is played by instruments from the shared musical identity.\n\nArrangement:\n${timeline}\n${accents}\nOne continuous piece through all emotional changes, with a natural resolved ending; no abrupt musical edits.`
      : [`${style}.`, timeline, accents].filter(Boolean).join(' ');
  };
  const stylePrompt = formatPrompt([...referenceTexture(project), ...musicalFeedback(options.feedback)]);
  const route = boundCues.map(({ cue, instrument }) => `${cue.start.toFixed(2)}–${cue.end.toFixed(2)} s: ${cue.narrative ? describeNarrativeMood(cue.narrative.mood) : 'neutral'}; tension ${cue.narrative?.tension ?? 50}/100; transition ${cue.narrative?.transition ?? 'gradual'}${cue.narrative?.arrangement ? `; ${describeNarrativeArrangement(cue.narrative.arrangement)}` : ''}${instrument ? `; lead instrument: ${instrument}` : ''}`);
  return {
    formatVersion: 'official-v2', stylePrompt,
    arrangementNotes: [
      `Purpose: locked-picture video underscore. Picture duration: ${duration} s. Musical identity: ${identity.join(', ')}. Tempo: ${bpm} BPM. Meter: 4/4. Tonal colors follow each cue within the shared musical identity.`,
      sectional ? 'One complete instrumental piece with a shared theme, tonal center and cultural ensemble. Each cue controls its performance style, lead role, groove and articulation as well as mood and tension; connect these changes musically without separate songs or audible edits.' : 'One complete instrumental piece with a shared theme, tonal center and continuous groove. Each cue controls mood and tension; emotional changes develop within the same composition.',
      'Picture cue plan (application data, not lyric tags or a model guarantee of exact audio timing):', ...route,
      `Planned accent positions: ${hits || 'none'} s.`,
      'Preserve a complete opening and natural resolved ending. Exact duration, accents, instrumental purity and musical continuity require generated-audio checks.',
    ].join('\n'),
    lyrics: provider === 'yue2' && options.scoreAbc ? yueInstrumentalSections(options.scoreAbc) : provider === 'minimax-music3' ? '[Intro]\n\n[Instrumental]\n\n[Outro]' : '',
    excludeStyles: 'vocals, singing, choir, spoken words',
  };
}

/** Send the music identity and picture timing plan as actual style conditioning. */
export function buildMusicPrompts(project: MusicPromptInput, provider: MusicPromptProvider,
  options: MusicPromptOptions = {}): MusicPrompts {
  if (provider !== 'suno' && !isCompanyMusicProvider(provider)) throw new Error('不支持的音乐生成服务。');
  if (project.scoringMode === 'narrative') return buildNarrativeMusicPrompts(project, provider, options);
  const selected = getMusicDirection(project.musicDirection);
  // A stale fine direction must not silently override a newly chosen broad style.
  const direction = selected?.baseStyle === project.style ? selected : recommendDirection(project.style);
  const profile = activeMusicProfile(project);
  const metadata = musicPlanMetadata(project);
  const bpm = Math.round(Math.min(180, Math.max(40, finite(project.bpm) ? project.bpm : 96)));
  const note = bounded(project.styleNote, Infinity);
  // Musical identity belongs in the actual model field. It used to survive only
  // in arrangementNotes, so every visual subgenre fell back to six defaults.
  const identity = profile ? [profile.stylePrompt, ...profile.instruments, ...profile.mood, ...profile.avoid.map(term => `avoid ${term}`)]
    : direction.englishTags.filter(tag => tag.toLowerCase() !== 'instrumental');
  const coreIdentity = [...(note ? [note] : []), ...identity];
  const common = [...coreIdentity, ...emotionalArc(project), ...energyDirection(project),
    ...referenceTexture(project), ...musicalFeedback(options.feedback),
  ];
  const required = [`${bpm} BPM`, 'one continuous melodic theme', 'cohesive ensemble orchestration',
    'complementary melodic, harmonic and rhythmic roles', 'coherent development', 'resolved ending', 'video underscore', '4/4'];
  // User musical language stays authoritative; automatic pitch is only a
  // composition choice, never a claim that still frames reveal a musical key.
  if (!note && (provider === 'suno' || provider === 'yue2')) common.push(metadata.keyscale);
  if (provider !== 'suno' && provider !== 'yue2') required.push('no vocals', 'no singing', 'no choir', 'no spoken words');
  // Suno.cn's instrumental control asks for no vocal-related style settings.
  // Keep that adapter's actual instrumental toggle authoritative.
  if (provider === 'suno' && options.mode === 'arrange-draft') {
    common.push('retain the reference melody and phrasing', 'develop the instrumental arrangement');
  }
  const cleanTerms = common.map(term => bounded(term, Infinity)).filter(Boolean)
    .map(term => provider === 'suno' ? term.replace(/\b(?:(?:no|without|avoid)\s+)?(?:vocals?|singing|choir|spoken words)\b/gi, '').replace(/\s+/g, ' ').trim() : term).filter(Boolean);
  const tail = required.join(', ');
  const timeline=pictureMusicTimeline(project);
  const duration = finite(project.duration) && project.duration > 0 ? project.duration.toFixed(2) : 'unknown';
  const route = project.cues.map(cue =>
    `${finite(cue.start) ? cue.start.toFixed(2) : '?'}–${finite(cue.end) ? cue.end.toFixed(2) : '?'} s: ` +
    `${bounded(cue.label, Infinity)}; energy ${cleanEnergy(cue.energy)}/100; ${bounded(cue.emotion, Infinity)}; ${bounded(cue.description, Infinity)}`);
  const hits = project.hitPoints.filter(finite).filter(time => time >= 0 && (!finite(project.duration) || time < project.duration))
    .map(time => time.toFixed(2)).join(', ');
  const accents = provider!=='suno'&&hits?`Picture accents at ${hits}s; carry them within the same continuous theme.`:'';
  const formatPrompt = (description: string) => {
    if (provider === 'suno') return sunoStyleField({ musicalTerms: [description, tail], timeline });
    if (provider === 'yue2') return yue2StyleField({ musicalTerms: [description, tail], timeline, accents });
    const styleBase = ['Instrumental', description, tail].filter(Boolean).join(', ');
    return provider === 'minimax-music3'
    ? `Global Metadata:\n${styleBase}. Intended duration ${duration} seconds.\n\nVocal Details:\nInstrumental only. No singing, speech, choir, chanting, humming or vocal samples. The melodic lead is played by ${profile?.instruments.join(', ') || 'instruments appropriate to the musical style'}.\n\nArrangement:\n${timeline}\n${accents}\nContinuous development with a natural resolved ending; no abrupt musical edits.`
    : [styleBase, timeline, accents]
    .filter(Boolean).join(' ');
  };
  const description = [...new Set(cleanTerms)].join(', ').replace(/[,;\s]+$/, '');
  const stylePrompt = formatPrompt(description);
  const arrangementNotes = [
    `Purpose: locked-picture video underscore. Picture duration: ${duration} s. Direction: ${direction.label}. Tempo: ${bpm} BPM.`,
    `Planned tonality: ${metadata.keyscale}. Meter: 4/4. These are composition settings shared with the preview, not measurements inferred from images or a reference recording. User musical constraints take priority.`,
    'One complete instrumental piece: establish a theme, develop it through changes in orchestration, harmony and density, then resolve naturally.',
    'Picture cue plan (application data, not lyric tags or a model guarantee of exact audio timing):', ...route,
    `Planned accent positions: ${hits || 'none'} s.`,
    project.brief ? `Picture interpretation: ${bounded(project.brief, Infinity)}` : '',
    project.sourceSummary ? `Measured motion summary: ${bounded(project.sourceSummary, Infinity)}` : '',
    project.musicReference ? 'Reference analysis constrains timbral brightness, density and dynamics only; it does not transcribe instruments or melody. Picture timing has priority.' : '',
    note ? `User musical direction (original language): ${note}` : '',
    'Exact duration and accents require generated-audio checks. Text tags alone do not guarantee synchronization.',
  ].filter(Boolean).join('\n');
  return { formatVersion: 'official-v2', stylePrompt, arrangementNotes,
    lyrics: provider === 'yue2' && options.scoreAbc ? yueInstrumentalSections(options.scoreAbc) : provider === 'minimax-music3' ? '[Intro]\n\n[Instrumental]\n\n[Outro]' : '',
    excludeStyles: 'vocals, singing, choir, spoken words' };
}
