import {
  configured,
  GEMINI_MODEL,
  jsonResponse,
  MAX_FRAMES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MUSIC_MODEL,
} from "../_shared";

export async function GET() {
  return jsonResponse({
    geminiConfigured: configured("GEMINI_API_KEY"),
    elevenConfigured: configured("ELEVENLABS_API_KEY"),
    geminiModel: GEMINI_MODEL,
    musicModel: MUSIC_MODEL,
    limits: {
      maxVideoBytes: MAX_VIDEO_BYTES,
      maxVideoSeconds: MAX_VIDEO_SECONDS,
      maxFrames: MAX_FRAMES,
    },
  });
}
