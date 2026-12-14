export const AUTO_LIBRARY_SOURCES = {
  incompetech: { name: 'Incompetech', url: 'https://incompetech.com/music/' },
  'scott-buckley': { name: 'Scott Buckley', url: 'https://www.scottbuckley.com.au/library/' },
  ccmixter: { name: 'ccMixter', url: 'https://dig.ccmixter.org/instrumental' },
  audionautix: { name: 'Audionautix', url: 'https://audionautix.com/' },
  soundimage: { name: 'Soundimage', url: 'https://soundimage.org/' },
} as const;
export type LibrarySourceId = keyof typeof AUTO_LIBRARY_SOURCES;
export const librarySourceName = (id: LibrarySourceId) => AUTO_LIBRARY_SOURCES[id].name;
// The public ccMixter API works, but its media server currently refuses direct app downloads.
export const libraryCanDownload = (id: LibrarySourceId) => id !== 'ccmixter';

export type LibraryWebsite = { id: string; name: string; url: string; region: 'cn' | 'global' | 'jp'; description: string; access: string; search?: 'pixabay'; };
/** Official website workflows. These are not automatic full-audio download adapters. */
export const LIBRARY_WEBSITES: LibraryWebsite[] = [
  { id: 'chtmusic', name: '畅听音乐 · 罐头音乐', url: 'https://www.chtmusic.com/', region: 'cn', description: '商业影视、广告与游戏宣传配乐', access: '按项目取得音乐授权' },
  { id: '100audio', name: '100Audio', url: 'https://100audio.com/', region: 'cn', description: '国内原创版权音乐与商业配乐', access: '账号 / 购买授权' },
  { id: 'vfine', name: 'VFine Music', url: 'https://www.vfinemusic.com/', region: 'cn', description: '商用版权音乐，广告与影视配乐', access: '账号 / 商业授权' },
  { id: 'houzi', name: '猴子音悦', url: 'https://houzi8.com/', region: 'cn', description: '按情绪、场景寻找商业音乐', access: '官网登录后使用' },
  { id: 'pixabay', name: 'Pixabay Music', url: 'https://pixabay.com/music/', region: 'global', description: '按情绪、用途和风格检索音乐', access: '官网取得完整文件与许可', search: 'pixabay' },
  { id: 'mixkit', name: 'Mixkit', url: 'https://mixkit.co/free-stock-music/', region: 'global', description: '免费影视、广告与社交视频配乐', access: '使用范围按 Mixkit Music License' },
  { id: 'chosic', name: 'Chosic', url: 'https://www.chosic.com/free-music/all/', region: 'global', description: '多作者免费配乐，逐曲查看许可', access: '部分曲目需要署名' },
  { id: 'freetouse', name: 'Free To Use', url: 'https://freetouse.com/music', region: 'global', description: '现代电子、管弦与创作者音乐', access: '公司 / 广告用途需商业许可' },
  { id: 'uppbeat', name: 'Uppbeat', url: 'https://uppbeat.io/', region: 'global', description: '视频创作者曲库与主题歌单', access: '登录 / 按套餐取得许可' },
  { id: 'bensound', name: 'Bensound', url: 'https://www.bensound.com/free-music-for-videos', region: 'global', description: '免费与付费视频音乐', access: '按下载取得对应视频许可' },
  { id: 'artlist', name: 'Artlist', url: 'https://artlist.io/royalty-free-music', region: 'global', description: '影视、广告、预告片与高品质录音', access: '会员 / 对应商用许可' },
  { id: 'epidemic', name: 'Epidemic Sound', url: 'https://www.epidemicsound.com/music/', region: 'global', description: '多曲风音乐、分轨与场景歌单', access: '账号 / 对应商用许可' },
  { id: 'premiumbeat', name: 'PremiumBeat', url: 'https://www.premiumbeat.com/', region: 'global', description: '电影、游戏宣传与商业配乐', access: '购买曲目授权' },
  { id: 'audiojungle', name: 'AudioJungle', url: 'https://audiojungle.net/category/music', region: 'global', description: '预告片、战斗与广告音乐素材', access: '购买曲目授权' },
  { id: 'audionetwork', name: 'Audio Network', url: 'https://www.audionetwork.com/', region: 'global', description: '专业影视、交响与叙事音乐', access: '账号 / 项目许可' },
  { id: 'universal', name: 'Universal Production Music', url: 'https://www.universalproductionmusic.com/en-us', region: 'global', description: '专业影视与商业音乐厂牌曲库', access: '账号 / 下载资格 / 项目授权' },
  { id: 'soundstripe', name: 'Soundstripe', url: 'https://www.soundstripe.com/library/royalty-free-music', region: 'global', description: '视频与商业项目的音乐库', access: '账号 / 对应许可' },
  { id: 'musicbed', name: 'Musicbed', url: 'https://www.musicbed.com/songs', region: 'global', description: '电影叙事、氛围与商业音乐', access: '账号 / 项目许可' },
  { id: 'motionarray', name: 'Motion Array', url: 'https://motionarray.com/royalty-free-music/', region: 'global', description: '视频制作与商业音乐素材', access: '账号 / 对应许可' },
  { id: 'pond5', name: 'Pond5', url: 'https://www.pond5.com/royalty-free-music/', region: 'global', description: '电影、预告片和商业音乐素材', access: '购买曲目授权' },
  { id: 'opentracks', name: 'OpenTracks · 原 DOVA', url: 'https://opentracks.com/bgm?kind=1', region: 'jp', description: '日式热血、和风与游戏配乐', access: '官网选曲，逐曲核对使用条件' },
  { id: 'musmus', name: 'MusMus', url: 'https://musmus.main.jp/music.html', region: 'jp', description: '日式、和风、钢琴与游戏音乐', access: '官网下载，使用需署名' },
];

export function libraryWebsiteKeywords(query: string): string {
  const styles: [RegExp, string][] = [
    [/三国|战场|战争|军队/, 'epic orchestral battle'], [/武侠|仙侠|古风|国风|江湖/, 'chinese oriental cinematic'],
    [/西方|幻想|魔法|奇幻/, 'fantasy orchestral adventure'], [/日式|热血|动漫/, 'japanese energetic rock'],
    [/悬疑|紧张|恐怖/, 'dark suspense tension'], [/温暖|治愈|温馨/, 'warm gentle piano'],
    [/悲伤|忧伤|怀念/, 'sad melancholic strings'], [/科幻|科技|未来/, 'cinematic electronic futuristic'],
  ];
  const mapped = styles.filter(([pattern]) => pattern.test(query)).map(([, value]) => value);
  const english = (query.toLowerCase().match(/[a-z][a-z-]{2,24}/g) || []).filter(word => !['with', 'and', 'the', 'from', 'this', 'that', 'music', 'score', 'reference'].includes(word));
  return [...new Set((mapped.length ? mapped.join(' ').split(' ') : english.length ? english : ['cinematic', 'instrumental']))].slice(0, 9).join(' ');
}
export function libraryWebsiteUrl(site: LibraryWebsite, query: string): string {
  return site.search === 'pixabay' ? `https://pixabay.com/music/search/${encodeURIComponent(libraryWebsiteKeywords(query))}/` : site.url;
}
