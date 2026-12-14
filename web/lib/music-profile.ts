import type { MusicStyle } from './projects';
import { getMusicDirection, recommendDirection } from './music-styles.ts';
import { validateNarrativeArrangementSpec, type NarrativeLead, type NarrativeCueArrangement } from './narrative-arrangement.ts';

/** Musical identity inferred from visible art direction, separate from motion. */
export type MusicProfile = {
  stylePrompt: string;
  instruments: string[];
  mood: string[];
  avoid: string[];
};
export type SavedMusicProfile = MusicProfile & { baseStyle: MusicStyle; directionId: string };

export function validateMusicProfile(value: unknown): MusicProfile | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const p = value as Record<string, unknown>;
  if (typeof p.stylePrompt !== 'string' || !p.stylePrompt.trim() || /[\u0000-\u001f\u007f]/.test(p.stylePrompt)) return undefined;
  for (const name of ['instruments', 'mood', 'avoid'] as const) {
    const items = p[name];
    if (!Array.isArray(items) || items.some(item => typeof item !== 'string' || !item.trim() || /[\u0000-\u001f\u007f]/.test(item))) return undefined;
  }
  return { stylePrompt: p.stylePrompt.trim(), instruments: (p.instruments as string[]).map(s => s.trim()), mood: (p.mood as string[]).map(s => s.trim()), avoid: (p.avoid as string[]).map(s => s.trim()) };
}

export function validateSavedMusicProfile(value: unknown): SavedMusicProfile | undefined {
  const profile = validateMusicProfile(value);
  if (!profile) return undefined;
  const p = value as Record<string, unknown>;
  const direction = getMusicDirection(p.directionId);
  return direction && direction.baseStyle === p.baseStyle ? { ...profile, baseStyle: direction.baseStyle, directionId: direction.id } : undefined;
}

export function activeMusicProfile(project: { style: MusicStyle; musicDirection?: string; musicProfile?: SavedMusicProfile }): SavedMusicProfile | undefined {
  const profile = validateSavedMusicProfile(project.musicProfile);
  return profile?.baseStyle === project.style && profile.directionId === project.musicDirection ? profile : undefined;
}

const NARRATIVE_LEAD_INSTRUMENTS: Record<NarrativeLead, RegExp[]> = {
  ensemble: [],
  plucked: [/\bguqin\b|古琴/i, /\bguzheng\b|古筝/i, /\bpipa\b|琵琶/i, /\bharp\b|竖琴/i, /\b(?:mandolin|banjo|koto|ruan|acoustic guitar)\b|阮|木吉他/i],
  bowed: [/\b(?:low-register |low )?erhu\b|二胡/i, /\bcello\b|大提琴/i, /\bviolin\b|小提琴/i, /\b(?:bowed strings|string ensemble|symphonic strings|strings)\b|弦乐/i],
  wind: [/\bxiao(?: flute)?\b|箫/i, /\bdizi(?: flute)?\b|笛子|竹笛/i, /\b(?:flute|oboe|clarinet|bassoon|shakuhachi|bansuri|duduk|ney|woodwinds|French horns?)\b|木管|圆号/i],
  piano: [/\b(?:(?:felt|electric|acoustic) )?piano\b|电钢琴|钢琴/i, /\bRhodes\b/i],
  guitar: [/\b(?:(?:electric|acoustic|rhythm|bass) )?guitars?\b|电吉他|木吉他|吉他/i],
  synth: [/\b(?:analog polysynth|polysynth|synthesizers?|synths?|synth(?:esizer)? pads|pads)\b|合成器/i],
};

/** The stored cue, draft, prompt and readiness check share this palette rule.
 * Unknown instruments resolve to ensemble; callers must persist that decision
 * during analysis or require reanalysis, never change only the model prompt. */
export function resolveNarrativeLead(project: { style: MusicStyle; musicDirection?: string; musicProfile?: SavedMusicProfile; styleNote?: string },
  value: NarrativeCueArrangement): { lead: NarrativeLead; instrument?: string } {
  const arrangement = validateNarrativeArrangementSpec(value)!;
  const profile = activeMusicProfile(project), selected = getMusicDirection(project.musicDirection);
  const direction = selected?.baseStyle === project.style ? selected : recommendDirection(project.style);
  const palette = profile?.instruments ?? direction.englishTags;
  const patterns = arrangement.lead === 'plucked' && ['driving', 'martial'].includes(arrangement.style)
    ? [NARRATIVE_LEAD_INSTRUMENTS.plucked[2], ...NARRATIVE_LEAD_INSTRUMENTS.plucked.filter((_, i) => i !== 2)]
    : NARRATIVE_LEAD_INSTRUMENTS[arrangement.lead];
  const negated = /\b(?:no|without|avoid|not|instead of|less)\b[^,;.!]*|(?:不要|避免|不用|少一点|少用|不加)[^，,；;.。]*/gi;
  const exclusions = [...(profile?.avoid ?? []), ...[project.styleNote ?? '', profile?.stylePrompt ?? '', ...palette]
    .flatMap(text => [...text.matchAll(negated)].map(match => match[0].replace(/^(?:no|without|avoid|not|instead of|less)\s+|^(?:不要|避免|不用|少一点|少用|不加)/i, '').trim()))]
    .filter(Boolean).map(term => term.toLowerCase());
  for (const pattern of patterns) for (const instrument of palette) {
    if (/\b(?:no|without|avoid|not)\b|不要|避免|不用/i.test(instrument)) continue;
    const candidate = instrument.match(pattern)?.[0];
    if (candidate && !exclusions.some(term => candidate.toLowerCase().includes(term))) return { lead: arrangement.lead, instrument: candidate };
  }
  return { lead: 'ensemble' };
}
