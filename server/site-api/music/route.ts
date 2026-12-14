import { z } from "zod";
import {
  buildPlanPrompt,
  finalizePlan,
  initialPlan,
  musicInputSchema,
  musicSections,
  validateHitPoints,
  validateTimeline,
} from "../_score";
import {
  ApiError,
  assertSameOrigin,
  errorResponse,
  fetchOfficial,
  MAX_VIDEO_SECONDS,
  MUSIC_MODEL,
  OFFICIAL_ENDPOINTS,
  readJson,
  readUpstreamJson,
  readVideoForm,
  resolveKey,
  streamMusic,
} from "../_shared";
import { validateVideo } from "../_video";

const formBoolean = z.enum(["true", "false"]).default("false").transform((value) => value === "true");
const multipartSchema = z.object({
  description: z.string().trim().max(3600).default(""),
  style: z.string().trim().max(160).default("cinematic"),
  model: z.literal(MUSIC_MODEL).optional(),
  duration: z.coerce.number().finite().min(3).max(MAX_VIDEO_SECONDS).optional(),
  sfx: formBoolean,
  useAudioReference: formBoolean,
}).strict();

async function fromVideo(request: Request, key: string) {
  const form = await readVideoForm(request);
  const allowed = new Set(["file", "description", "style", "model", "duration", "sfx", "useAudioReference"]);
  const fields: Record<string, string> = {};
  for (const [name, value] of form.entries()) {
    if (!allowed.has(name) || form.getAll(name).length !== 1) {
      throw new ApiError(400, "上传表单含有未知或重复字段。", "INVALID_FORM_FIELDS");
    }
    if (name === "file") continue;
    if (typeof value !== "string") throw new ApiError(400, "配乐参数必须为文本。", "INVALID_FORM_FIELDS");
    fields[name] = value;
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "请先选择一个视频文件。", "VIDEO_REQUIRED");
  const input = multipartSchema.parse(fields);
  const video = await validateVideo(file, input.duration);
  const description = [
    "Create a purely instrumental film score following the visual action and emotional arc. No lyrics, singing, choir or spoken voice.",
    `Musical style: ${input.style}.`,
    input.description,
  ].filter(Boolean).join("\n");
  if (description.length > 4100) throw new ApiError(400, "配乐说明过长，请精简后重试。", "DESCRIPTION_TOO_LONG");

  const upstreamForm = new FormData();
  upstreamForm.append("videos[]", file.slice(0, file.size, video.mime), `picture.${video.extension}`);
  upstreamForm.append("model_id", MUSIC_MODEL);
  upstreamForm.append("description", description);
  upstreamForm.append("add_sfx", String(input.sfx));
  upstreamForm.append("use_audio_as_reference", String(input.useAudioReference));
  upstreamForm.append("separate_tracks", "false");
  const connection = await fetchOfficial(OFFICIAL_ENDPOINTS.video, {
    method: "POST",
    headers: { "xi-api-key": key },
    body: upstreamForm,
  }, request.signal, 300_000);
  return streamMusic(connection);
}

async function fromTimeline(request: Request, key: string) {
  const input = musicInputSchema.parse(await readJson(request, 128 * 1024));
  input.cues = validateTimeline(input.cues, input.duration);
  input.hitPoints = validateHitPoints(input.hitPoints, input.duration);
  if (input.fadeIn + input.fadeOut > input.duration) {
    throw new ApiError(400, "淡入与淡出时长之和不能超过视频总时长。", "INVALID_FADES");
  }
  const sections = musicSections(input.cues, input.duration);
  const prompt = buildPlanPrompt(sections, input);

  // The planner interprets Chinese directions; the composer receives English
  // styles and the exact user-edited durations. See ElevenLabs composition docs.
  const planned = await fetchOfficial(OFFICIAL_ENDPOINTS.plan, {
    method: "POST",
    headers: { "Content-Type": "application/json", "xi-api-key": key },
    body: JSON.stringify({
      model_id: MUSIC_MODEL,
      music_length_ms: Math.round(input.duration * 1000),
      prompt,
      source_composition_plan: initialPlan(sections, input),
    }),
  }, request.signal, 90_000);
  const rawPlan = await readUpstreamJson(planned, "ElevenLabs", "音乐规划");
  const composition = finalizePlan(rawPlan, sections, input);

  const connection = await fetchOfficial(OFFICIAL_ENDPOINTS.compose, {
    method: "POST",
    headers: { "Content-Type": "application/json", "xi-api-key": key },
    body: JSON.stringify({
      model_id: MUSIC_MODEL,
      composition_plan: composition,
    }),
  }, request.signal, 300_000);
  return streamMusic(connection);
}

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const key = resolveKey(request, "x-eleven-key", "ELEVENLABS_API_KEY", "ElevenLabs");
    const type = request.headers.get("Content-Type") || "";
    if (/^multipart\/form-data(?:;|$)/i.test(type)) return await fromVideo(request, key);
    return await fromTimeline(request, key);
  } catch (error) {
    return errorResponse(error);
  }
}
