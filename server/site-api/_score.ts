import { z } from "zod";
import { ApiError, MAX_FRAMES, MAX_VIDEO_SECONDS, MUSIC_MODEL } from "./_shared";

const seconds = z.number().finite().min(0).max(MAX_VIDEO_SECONDS);
const shortText = (max: number) => z.string().trim().max(max);

export const cueSchema = z.object({
  id: z.string().trim().min(1).max(80),
  start: seconds,
  end: seconds,
  label: z.string().trim().min(1).max(100),
  emotion: shortText(100),
  energy: z.number().finite().min(0).max(100),
  description: shortText(1000).default(""),
}).strict();

export type Cue = z.infer<typeof cueSchema>;

export const analyzeInputSchema = z.object({
  frames: z.array(z.object({
    time: seconds,
    dataUrl: z.string().min(64).max(1024 * 1024),
  }).strict()).min(2).max(MAX_FRAMES),
  duration: z.number().finite().min(3).max(MAX_VIDEO_SECONDS),
  style: shortText(160).default("cinematic"),
  brief: shortText(2400).default(""),
}).strict();

export const musicInputSchema = z.object({
  duration: z.number().finite().min(3).max(MAX_VIDEO_SECONDS),
  bpm: z.number().finite().min(30).max(240),
  style: shortText(160).default("cinematic"),
  brief: shortText(2400).default(""),
  cues: z.array(cueSchema).min(1).max(30),
  hitPoints: z.array(seconds).max(120).default([]),
  model: z.literal(MUSIC_MODEL).optional(),
  intensity: z.number().finite().min(0).max(100).default(60),
  fadeIn: z.number().finite().min(0).max(15).default(1),
  fadeOut: z.number().finite().min(0).max(15).default(2),
}).strict();

export type MusicInput = z.infer<typeof musicInputSchema>;

export const analysisOutputSchema = z.object({
  summary: z.string().trim().min(1).max(1600),
  cues: z.array(cueSchema.omit({ id: true })).min(1).max(30),
  bpm: z.number().finite().int().min(30).max(240),
  hitPoints: z.array(seconds).max(120),
}).strict();

export function validateTimeline(cues: Cue[], duration: number, status = 400): Cue[] {
  const fail = (message: string): never => {
    throw new ApiError(status, message, status === 400 ? "INVALID_TIMELINE" : "INVALID_ANALYSIS_TIMELINE");
  };
  if (!cues.length) return fail("配乐时间轴不能为空。");
  if (new Set(cues.map((cue) => cue.id)).size !== cues.length) return fail("时间轴段落 ID 必须唯一。");
  const normalized: Cue[] = [];
  let expected = 0;
  for (const cue of cues) {
    if (Math.abs(cue.start - expected) > 0.025) {
      return fail("时间轴必须从 0 秒开始，段落之间不得重叠或留空。");
    }
    const end = Math.round(cue.end * 1000) / 1000;
    if (end > duration + 0.025 || end <= expected || end - expected < 0.05) {
      return fail("段落结束时间必须晚于开始时间，且不得超过视频时长。");
    }
    normalized.push({ ...cue, start: expected, end: Math.min(end, duration) });
    expected = Math.min(end, duration);
  }
  if (Math.abs(expected - duration) > 0.025) return fail("最后一段必须覆盖到视频结尾。");
  normalized[normalized.length - 1].end = duration;
  return normalized;
}

export function validateHitPoints(points: number[], duration: number, status = 400): number[] {
  if (points.some((point) => !Number.isFinite(point) || point < 0 || point > duration)) {
    throw new ApiError(status, "重音点必须位于视频时间范围内。", "INVALID_HIT_POINTS");
  }
  return [...new Set(points.map((point) => Math.min(duration, Math.round(point * 1000) / 1000)))].sort((a, b) => a - b);
}

export type MusicSection = {
  startMs: number;
  durationMs: number;
  cues: Cue[];
};

// A musical phrase must be at least 3 seconds, while visual cues can be shorter.
// Adjacent short visual cues remain in their original order inside one phrase.
export function musicSections(cues: Cue[], duration: number): MusicSection[] {
  const sections: MusicSection[] = [];
  let pending: MusicSection | undefined;
  for (const cue of cues) {
    const startMs = Math.round(cue.start * 1000);
    const endMs = Math.round(cue.end * 1000);
    const count = Math.ceil((endMs - startMs) / 120_000);
    for (let part = 0; part < count; part++) {
      const from = startMs + Math.round(((endMs - startMs) * part) / count);
      const to = startMs + Math.round(((endMs - startMs) * (part + 1)) / count);
      const piece = { startMs: from, durationMs: to - from, cues: [cue] };
      if (pending) {
        if (pending.durationMs + piece.durationMs <= 120_000) {
          pending.durationMs += piece.durationMs;
          if (!pending.cues.some((item) => item.id === cue.id)) pending.cues.push(cue);
        } else {
          // Rebalance the boundary without changing the order of the cues.
          const needed = 3000 - pending.durationMs;
          pending.durationMs += needed;
          pending.cues.push(cue);
          piece.startMs += needed;
          piece.durationMs -= needed;
          sections.push(pending);
          pending = piece;
        }
      } else {
        pending = piece;
      }
      if (pending.durationMs >= 3000) {
        sections.push(pending);
        pending = undefined;
      }
    }
  }
  if (pending) {
    const previous = sections[sections.length - 1];
    if (!previous) throw new ApiError(400, "音乐总时长至少需要 3 秒。", "MUSIC_TOO_SHORT");
    if (previous.durationMs + pending.durationMs <= 120_000) {
      previous.durationMs += pending.durationMs;
      for (const cue of pending.cues) {
        if (!previous.cues.some((item) => item.id === cue.id)) previous.cues.push(cue);
      }
    } else {
      const needed = 3000 - pending.durationMs;
      previous.durationMs -= needed;
      pending.startMs -= needed;
      pending.durationMs += needed;
      pending.cues.unshift(previous.cues[previous.cues.length - 1]);
      sections.push(pending);
    }
  }
  const total = sections.reduce((sum, section) => sum + section.durationMs, 0);
  if (sections.length > 30 || total !== Math.round(duration * 1000) || sections.some((section) => section.durationMs < 3000 || section.durationMs > 120_000)) {
    throw new ApiError(400, "音乐分段无法满足 3–120 秒、最多 30 段的要求，请合并部分段落。", "INVALID_MUSIC_SECTIONS");
  }
  return sections;
}

export type CompositionChunk = {
  text: string;
  duration_ms: number;
  positive_styles: string[];
  negative_styles: string[];
  context_adherence: "high";
};

export function initialPlan(sections: MusicSection[], input: MusicInput) {
  return {
    chunks: sections.map((section, index): CompositionChunk => ({
      text: `[Cue ${String(index + 1).padStart(2, "0")}]`,
      duration_ms: section.durationMs,
      positive_styles: [
        "instrumental film score",
        "coherent musical theme",
        "cinematic arrangement",
        `${Math.round(input.bpm)} BPM`,
        "expressive dynamics following the picture",
        "clean balanced production",
      ],
      negative_styles: ["vocals", "lyrics", "singing", "spoken words"],
      context_adherence: "high",
    })),
  };
}

export function buildPlanPrompt(sections: MusicSection[], input: MusicInput) {
  const prompt = [
    "Revise the supplied composition plan for an INSTRUMENTAL film score.",
    `Return EXACTLY ${sections.length} chunks in the same chronological order. Keep every chunk duration unchanged.`,
    "Translate all musical intentions below into detailed ENGLISH positive_styles and negative_styles. Never include lyrics, singing, choir, voiceover or spoken words. text must only contain the supplied [Cue NN] name. Preserve a coherent musical theme across chunks.",
    "Use the stated timings as priority: action accents should occur at the listed relative times inside each chunk. Do not move, reorder or invent visual events.",
    `Style: ${input.style}. Tempo: ${Math.round(input.bpm)} BPM. Overall intensity: ${input.intensity}/100. Musical fade-in: ${input.fadeIn}s; fade-out: ${input.fadeOut}s.`,
    `User directions: ${input.brief || "Follow the stated picture cues."}`,
    ...sections.map((section, index) => {
      const start = section.startMs / 1000;
      const end = (section.startMs + section.durationMs) / 1000;
      const hits = input.hitPoints.filter((time) => time >= start && (time < end || index === sections.length - 1));
      return `Cue ${index + 1} [${start}–${end}s], ${section.durationMs}ms. Picture: ${section.cues.map((cue) => `${cue.start}–${cue.end}s ${cue.label}; ${cue.emotion}; energy ${cue.energy}/100; ${cue.description}`).join(" / ")}. Accent times relative to this chunk: ${hits.map((time) => `${Math.round((time - start) * 1000) / 1000}s`).join(", ") || "none"}.`;
    }),
  ].join("\n");
  if (prompt.length > 4100) {
    throw new ApiError(400, "配乐说明与段落描述合计过长，请精简说明或合并部分段落后重试。", "PLAN_PROMPT_TOO_LONG");
  }
  return prompt;
}

const providerPlanSchema = z.object({
  chunks: z.array(z.object({
    text: z.string().trim().min(1).max(10_000),
    duration_ms: z.number().finite().positive(),
    positive_styles: z.array(z.string().trim().min(1).max(1000)).min(1).max(50),
    negative_styles: z.array(z.string().trim().min(1).max(1000)).max(50).optional().default([]),
  })).min(1).max(30),
});

export function finalizePlan(raw: unknown, sections: MusicSection[], input: MusicInput) {
  const parsed = providerPlanSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(502, "音乐规划服务未返回有效分段，请重试。", "INVALID_COMPOSITION_PLAN");
  }
  if (parsed.data.chunks.length !== sections.length) {
    throw new ApiError(502, "音乐规划服务改变了段落数量，本次已停止生成。请重试或精简说明。", "COMPOSITION_ORDER_MISMATCH");
  }
  return {
    chunks: parsed.data.chunks.map((chunk, index): CompositionChunk => {
      const returnedId = /^\[Cue\s+(\d{1,2})\]$/i.exec(chunk.text);
      if (!returnedId || Number(returnedId[1]) !== index + 1) {
        throw new ApiError(502, "音乐规划服务改变了段落标识或顺序，本次已停止生成，请重试。", "COMPOSITION_ORDER_MISMATCH");
      }
      const section = sections[index];
      const start = section.startMs / 1000;
      const end = (section.startMs + section.durationMs) / 1000;
      const hits = input.hitPoints.filter((time) => time >= start && (time < end || index === sections.length - 1));
      const styles = [...chunk.positive_styles, ...chunk.negative_styles];
      if (styles.some((style) => /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/u.test(style))) {
        throw new ApiError(502, "音乐规划服务未完成英文风格转换，本次已停止生成，请重试。", "PLAN_LANGUAGE_MISMATCH");
      }
      const timing: string[] = hits.length
        ? [`Musical accents at ${hits.map((time) => (Math.round((time - start) * 1000) / 1000).toString()).join(", ")} seconds after this section starts`]
        : [];
      if (index === 0 && input.fadeIn > 0) timing.push(`Gradual musical entrance over ${input.fadeIn} seconds`);
      if (index === sections.length - 1 && input.fadeOut > 0) timing.push(`Musical fade out during the final ${input.fadeOut} seconds`);
      return {
        text: `[Cue ${String(index + 1).padStart(2, "0")}]`,
        // User-edited timing is authoritative, even when the planner rounds it.
        duration_ms: section.durationMs,
        positive_styles: [...new Set(["purely instrumental film score", `${Math.round(input.bpm)} BPM`, ...timing, ...chunk.positive_styles])].slice(0, 50),
        negative_styles: [...new Set(["vocals", "lyrics", "singing", "spoken words", "choir", ...chunk.negative_styles])].slice(0, 50),
        context_adherence: "high",
      };
    }),
  };
}
