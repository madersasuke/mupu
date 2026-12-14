import type { MusicStyle } from './projects';

export type MusicDirectionGroup = 'cinematic' | 'chinese' | 'modern' | 'popular' | 'ambient';

export const MUSIC_DIRECTION_GROUPS: ReadonlyArray<{ id: MusicDirectionGroup; label: string }> = [
  { id: 'cinematic', label: '影视叙事' },
  { id: 'chinese', label: '中国风' },
  { id: 'modern', label: '电子与游戏' },
  { id: 'popular', label: '流行与器乐' },
  { id: 'ambient', label: '氛围与极简' },
];

type DirectionDefinition = {
  id: string;
  label: string;
  subtitle: string;
  group: MusicDirectionGroup;
  baseStyle: MusicStyle;
  englishTags: readonly string[];
};

// These directions control model prompts. The local sketch engine still uses
// six base styles; a direction is not a separate procedural synthesis engine.
const definitions = [
  {
    id: 'cinematic-epic', label: '史诗电影', subtitle: '铜管 · 弦乐 · 力量感', group: 'cinematic', baseStyle: 'epic',
    englishTags: ['instrumental', 'epic orchestral film score', 'heroic brass', 'sweeping strings', 'timpani', 'majestic and triumphant'],
  },
  {
    id: 'cinematic-action', label: '动作追逐', subtitle: '弦乐律动 · 冲击鼓组', group: 'cinematic', baseStyle: 'epic',
    englishTags: ['instrumental', 'cinematic action score', 'rapid string ostinatos', 'low brass stabs', 'hybrid percussion', 'urgent and propulsive'],
  },
  {
    id: 'cinematic-suspense', label: '悬疑紧张', subtitle: '低频 · 不安 · 逐步逼近', group: 'cinematic', baseStyle: 'tension',
    englishTags: ['instrumental', 'psychological thriller score', 'dissonant string textures', 'sub-bass pulses', 'sparse metallic percussion', 'restrained suspense'],
  },
  {
    id: 'cinematic-emotional', label: '情绪叙事', subtitle: '钢琴 · 弦乐 · 细腻', group: 'cinematic', baseStyle: 'emotional',
    englishTags: ['instrumental', 'emotional cinematic score', 'felt piano', 'expressive chamber strings', 'warm harmonic development', 'intimate and heartfelt'],
  },
  {
    id: 'cinematic-fantasy', label: '奇幻冒险', subtitle: '木管 · 竖琴 · 探索感', group: 'cinematic', baseStyle: 'epic',
    englishTags: ['instrumental', 'fantasy adventure score', 'playful woodwinds', 'harp arpeggios', 'celesta', 'lyrical orchestral themes', 'wonder and discovery'],
  },
  {
    id: 'cinematic-western-fantasy', label: '西方幻想', subtitle: '管弦 · 圆号 · 魔法质感', group: 'cinematic', baseStyle: 'epic',
    englishTags: ['instrumental', 'Western high-fantasy game score', 'symphonic strings', 'French horn themes', 'woodwinds and harp', 'orchestral percussion', 'mythic modal harmony'],
  },
  {
    id: 'cinematic-documentary', label: '纪实人文', subtitle: '原声乐器 · 克制 · 真实', group: 'cinematic', baseStyle: 'emotional',
    englishTags: ['instrumental', 'documentary underscore', 'acoustic guitar', 'piano motifs', 'soft string ensemble', 'organic and reflective'],
  },
  {
    id: 'cinematic-comedy', label: '轻喜剧', subtitle: '拨弦 · 木管 · 俏皮', group: 'cinematic', baseStyle: 'emotional',
    englishTags: ['instrumental', 'light comedy score', 'pizzicato strings', 'bassoon', 'marimba', 'whimsical and mischievous'],
  },
  {
    id: 'chinese-wuxia', label: '国风武侠', subtitle: '古筝 · 笛箫 · 江湖', group: 'chinese', baseStyle: 'guofeng',
    englishTags: ['instrumental', 'Chinese wuxia film score', 'guzheng plucks', 'dizi flute', 'erhu melody', 'pentatonic harmony', 'gallant and flowing'],
  },
  {
    id: 'chinese-three-kingdoms', label: '三国史诗', subtitle: '低弓弦 · 二胡声部 · 战鼓', group: 'chinese', baseStyle: 'guofeng',
    englishTags: ['instrumental', 'Three Kingdoms historical battlefield score', 'low bowed strings and erhu ensemble', 'Chinese battle drums', 'optional low brass depth without fanfares', 'scene-led contrasts in suspended phrasing, rhythmic accents and percussion density', 'solemn Chinese modal themes'],
  },
  {
    id: 'chinese-historical', label: '历史权谋', subtitle: '鼓阵 · 低弦 · 庄重', group: 'chinese', baseStyle: 'guofeng',
    englishTags: ['instrumental', 'Chinese historical drama score', 'solemn guqin', 'Chinese war drums', 'dark low strings', 'regal and strategic'],
  },
  {
    id: 'chinese-ethereal', label: '仙侠空灵', subtitle: '箫 · 竖琴 · 飘逸', group: 'chinese', baseStyle: 'guofeng',
    englishTags: ['instrumental', 'Chinese fantasy ambient score', 'breathy xiao flute', 'guzheng harmonics', 'airy string pads', 'delicate bells', 'ethereal and serene'],
  },
  {
    id: 'chinese-festive', label: '国风欢庆', subtitle: '唢呐 · 民乐 · 明快', group: 'chinese', baseStyle: 'guofeng',
    englishTags: ['instrumental', 'festive Chinese folk ensemble', 'bright suona', 'pipa', 'Chinese cymbals and drums', 'lively pentatonic melodies', 'joyful and celebratory'],
  },
  {
    id: 'chinese-electronic', label: '国潮电子', subtitle: '民乐采样 · 合成器 · 潮流', group: 'chinese', baseStyle: 'electronic',
    englishTags: ['instrumental', 'Chinese electronic fusion', 'pipa riffs', 'guzheng accents', 'modern synth bass', 'crisp electronic drums', 'bold and stylish'],
  },
  {
    id: 'electronic-pulse', label: '电子律动', subtitle: '合成器 · 脉冲 · 节奏感', group: 'modern', baseStyle: 'electronic',
    englishTags: ['instrumental', 'modern electronic soundtrack', 'sequenced synthesizer arpeggios', 'punchy electronic drums', 'pulsating bass', 'focused and energetic'],
  },
  {
    id: 'electronic-synthwave', label: '复古合成器', subtitle: '模拟合成器 · 霓虹 · 怀旧', group: 'modern', baseStyle: 'electronic',
    englishTags: ['instrumental', 'synthwave', 'analog polysynth chords', 'retro drum machines', 'gated snare', 'neon nocturnal nostalgia'],
  },
  {
    id: 'electronic-techno', label: '机械律动', subtitle: '底鼓 · 序列 · 工业感', group: 'modern', baseStyle: 'electronic',
    englishTags: ['instrumental', 'minimal techno', 'four-on-the-floor kick', 'hypnotic modular sequences', 'dry hi-hats', 'precise industrial groove'],
  },
  {
    id: 'electronic-cyberpunk', label: '赛博暗潮', subtitle: '失真低音 · 金属 · 未来感', group: 'modern', baseStyle: 'tension',
    englishTags: ['instrumental', 'cyberpunk industrial soundtrack', 'distorted bass synthesizer', 'glitch percussion', 'metallic impacts', 'gritty dystopian atmosphere'],
  },
  {
    id: 'electronic-minimal', label: '科技极简', subtitle: '细碎脉冲 · 留白 · 精密', group: 'modern', baseStyle: 'electronic',
    englishTags: ['instrumental', 'minimal technology underscore', 'clean plucked synths', 'micro-percussion', 'restrained sub-bass', 'spacious precise arrangement'],
  },
  {
    id: 'electronic-chill', label: '舒缓电子', subtitle: '柔软和弦 · 轻鼓 · 松弛', group: 'modern', baseStyle: 'ambient',
    englishTags: ['instrumental', 'downtempo chill electronica', 'soft electric piano', 'rounded synth bass', 'gentle breakbeats', 'relaxed and warm'],
  },
  {
    id: 'game-retro', label: '像素游戏', subtitle: '芯片音色 · 方波 · 童趣', group: 'modern', baseStyle: 'electronic',
    englishTags: ['instrumental', 'retro chiptune game music', '8-bit square wave lead', 'triangle wave bass', 'noise channel drums', 'playful arcade melody'],
  },
  {
    id: 'game-japanese-anime', label: '日式热血', subtitle: '电吉他 · 真鼓 · 旋律弦乐', group: 'modern', baseStyle: 'epic',
    englishTags: ['instrumental', 'Japanese shonen action soundtrack', 'melodic electric guitar leads', 'live rock drums and bass', 'soaring string counterlines', 'memorable instrumental hooks', 'determined emotional momentum'],
  },
  {
    id: 'popular-rock', label: '热血摇滚', subtitle: '电吉他 · 真鼓 · 冲劲', group: 'popular', baseStyle: 'epic',
    englishTags: ['instrumental', 'anthemic alternative rock', 'distorted electric guitar riffs', 'live drum kit', 'driving electric bass', 'resolute and uplifting'],
  },
  {
    id: 'popular-funk', label: '轻快放克', subtitle: '贝斯 · 切分 · 灵动', group: 'popular', baseStyle: 'electronic',
    englishTags: ['instrumental', 'upbeat funk', 'syncopated electric bass', 'muted rhythm guitar', 'clavinet', 'tight live drums', 'buoyant and playful'],
  },
  {
    id: 'popular-jazz', label: '爵士都市', subtitle: '钢琴三重奏 · 轻摇摆', group: 'popular', baseStyle: 'emotional',
    englishTags: ['instrumental', 'cool jazz trio', 'acoustic piano improvisation', 'upright bass', 'brushed drums', 'subtle swing', 'sophisticated and mellow'],
  },
  {
    id: 'popular-acoustic', label: '清新原声', subtitle: '木吉他 · 轻打击 · 自然', group: 'popular', baseStyle: 'emotional',
    englishTags: ['instrumental', 'acoustic indie folk', 'fingerpicked acoustic guitar', 'mandolin accents', 'soft hand percussion', 'sunlit and sincere'],
  },
  {
    id: 'popular-lofi', label: '慵懒低保真', subtitle: '电钢琴 · 碎拍 · 颗粒感', group: 'popular', baseStyle: 'ambient',
    englishTags: ['instrumental', 'lo-fi hip-hop', 'dusty electric piano chords', 'muffled boom-bap drums', 'warm tape saturation', 'laid-back and introspective'],
  },
  {
    id: 'popular-orchestral', label: '明亮流行', subtitle: '弦乐 · 钢琴 · 轻盈律动', group: 'popular', baseStyle: 'emotional',
    englishTags: ['instrumental', 'orchestral pop', 'bright piano hooks', 'lush string lines', 'clean electric guitar', 'light pop drums', 'optimistic and polished'],
  },
  {
    id: 'classical-chamber', label: '古典室内乐', subtitle: '弦乐四重奏 · 优雅 · 对话', group: 'popular', baseStyle: 'emotional',
    englishTags: ['instrumental', 'classical chamber music', 'string quartet', 'contrapuntal melodic interplay', 'natural acoustic dynamics', 'elegant and graceful'],
  },
  {
    id: 'ambient-cinematic', label: '氛围空灵', subtitle: '空间 · 缓慢和声 · 留白', group: 'ambient', baseStyle: 'ambient',
    englishTags: ['instrumental', 'cinematic ambient', 'slow evolving synthesizer pads', 'soft shimmering textures', 'sparse melodic fragments', 'spacious and contemplative'],
  },
  {
    id: 'ambient-dark', label: '暗黑氛围', subtitle: '低频长音 · 压迫 · 未知', group: 'ambient', baseStyle: 'tension',
    englishTags: ['instrumental', 'dark ambient', 'deep resonant drones', 'granular sound textures', 'sparse low piano', 'ominous and desolate'],
  },
  {
    id: 'ambient-nature', label: '自然治愈', subtitle: '手碟 · 木琴 · 轻柔', group: 'ambient', baseStyle: 'ambient',
    englishTags: ['instrumental', 'organic ambient', 'handpan', 'soft wooden mallets', 'gentle acoustic resonances', 'peaceful pastoral atmosphere'],
  },
  {
    id: 'ambient-piano', label: '极简钢琴', subtitle: '独奏钢琴 · 呼吸 · 克制', group: 'ambient', baseStyle: 'emotional',
    englishTags: ['instrumental', 'minimalist solo piano', 'repeating piano motifs', 'delicate felt hammer tone', 'natural room resonance', 'quiet and introspective'],
  },
] as const satisfies readonly DirectionDefinition[];

export type MusicDirectionId = (typeof definitions)[number]['id'];
export type MusicDirection = Readonly<{
  id: MusicDirectionId;
  label: string;
  subtitle: string;
  group: MusicDirectionGroup;
  baseStyle: MusicStyle;
  englishTags: readonly string[];
  searchText: string;
}>;

export const MUSIC_DIRECTIONS: readonly MusicDirection[] = Object.freeze(definitions.map(direction => Object.freeze({
  ...direction,
  englishTags: Object.freeze([...direction.englishTags]),
  searchText: [direction.label, direction.subtitle, ...direction.englishTags].join(' ').toLocaleLowerCase(),
})));

const directionById = new Map(MUSIC_DIRECTIONS.map(direction => [direction.id, direction]));
const defaults: Record<MusicStyle, MusicDirectionId> = {
  epic: 'cinematic-epic',
  ambient: 'ambient-cinematic',
  tension: 'cinematic-suspense',
  guofeng: 'chinese-wuxia',
  emotional: 'cinematic-emotional',
  electronic: 'electronic-pulse',
};

export function getMusicDirection(id: unknown): MusicDirection | undefined {
  return typeof id === 'string' ? directionById.get(id as MusicDirectionId) : undefined;
}

export function recommendDirection(baseStyle: MusicStyle): MusicDirection {
  return directionById.get(defaults[baseStyle]) ?? MUSIC_DIRECTIONS[0];
}

export function filterMusicDirections(options: { group?: MusicDirectionGroup | 'all'; query?: string } = {}): MusicDirection[] {
  const words = (options.query ?? '').trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return MUSIC_DIRECTIONS.filter(direction =>
    (!options.group || options.group === 'all' || direction.group === options.group)
    && words.every(word => direction.searchText.includes(word)));
}
