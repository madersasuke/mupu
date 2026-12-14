import { env } from "cloudflare:workers";
import { ZodError } from "zod";

export const GEMINI_MODEL = "gemini-3.8-flash";
export const MUSIC_MODEL = "music_v2_5";
export const MAX_VIDEO_BYTES = 30 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 180;
export const MAX_FRAMES = 48;
export const MAX_ANALYSIS_BYTES = 10 * 1024 * 1024;

// REST contracts: ai.google.dev/api/interactions-api and
// elevenlabs.io/docs/api-reference/music/{compose,create-composition-plan,video-to-music}.
export const OFFICIAL_ENDPOINTS = {
  analyze: "https://generativelanguage.googleapis.com/v1beta/interactions",
  plan: "https://api.elevenlabs.io/v1/music/plan",
  compose: "https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128",
  video: "https://api.elevenlabs.io/v1/music/video-to-music?output_format=mp3_44100_128",
} as const;

type SecretName = "GEMINI_API_KEY" | "ELEVENLABS_API_KEY";
type OfficialEndpoint = (typeof OFFICIAL_ENDPOINTS)[keyof typeof OFFICIAL_ENDPOINTS];

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "REQUEST_ERROR",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const PRIVATE_HEADERS = {
  "Cache-Control": "no-store, private",
  "X-Content-Type-Options": "nosniff",
};

export function jsonResponse(value: unknown, status = 200) {
  return Response.json(value, { status, headers: PRIVATE_HEADERS });
}

export function errorResponse(error: unknown) {
  if (error instanceof ApiError) {
    return jsonResponse({ error: error.message, code: error.code }, error.status);
  }
  if (error instanceof ZodError) {
    const fields = [...new Set(error.issues.map((issue) => issue.path.join(".")))].slice(0, 5);
    return jsonResponse(
      { error: "输入格式或参数范围有误，请检查标记的字段。", code: "INVALID_INPUT", fields },
      400,
    );
  }
  // Upstream payloads and exception messages can include request headers.
  return jsonResponse({ error: "请求未能完成，请稍后重试。", code: "INTERNAL_ERROR" }, 500);
}

function secret(name: SecretName): string {
  const value = (env as unknown as Record<string, unknown>)[name];
  return typeof value === "string" ? value.trim() : "";
}

export function configured(name: SecretName): boolean {
  return secret(name).length > 0;
}

export function resolveKey(request: Request, header: string, name: SecretName, provider: string) {
  const override = request.headers.get(header)?.trim();
  const key = override || secret(name);
  if (!key) {
    throw new ApiError(428, `请先在连接设置中填写 ${provider} API Key。`, "KEY_REQUIRED");
  }
  if (key.length < 8 || key.length > 512 || /[\s\x00-\x1f\x7f]/.test(key)) {
    throw new ApiError(400, `${provider} API Key 格式无效。`, "INVALID_KEY_FORMAT");
  }
  return key;
}

export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("Origin");
  const site = request.headers.get("Sec-Fetch-Site");
  if (!origin || origin === "null" || site === "cross-site" || site === "same-site") {
    throw new ApiError(403, "仅允许从当前工具页面发起请求。", "ORIGIN_REJECTED");
  }
  try {
    if (new URL(origin).origin !== new URL(request.url).origin) {
      throw new Error("origin mismatch");
    }
  } catch {
    throw new ApiError(403, "请求来源与当前工具不一致。", "ORIGIN_REJECTED");
  }
}

function limitedRequestStream(request: Request, maxBytes: number) {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength && (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes)) {
    throw new ApiError(413, "上传内容过大，请压缩文件或减少抽帧数量。", "BODY_TOO_LARGE");
  }
  if (!request.body) throw new ApiError(400, "请求内容为空。", "EMPTY_BODY");

  const reader = request.body.getReader();
  let total = 0;
  let finished = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | undefined;
  const cleanup = () => {
    if (timeout) clearTimeout(timeout);
    request.signal.removeEventListener("abort", onAbort);
  };
  const stop = (error: ApiError) => {
    if (finished) return;
    finished = true;
    cleanup();
    controllerRef?.error(error);
    void reader.cancel().catch(() => undefined);
  };
  const onAbort = () => stop(new ApiError(408, "上传已取消。", "REQUEST_CANCELLED"));

  return new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
      timeout = setTimeout(
        () => stop(new ApiError(408, "上传超时，请检查网络后重试。", "UPLOAD_TIMEOUT")),
        90_000,
      );
      request.signal.addEventListener("abort", onAbort, { once: true });
      if (request.signal.aborted) onAbort();
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finished = true;
          cleanup();
          controller.close();
          return;
        }
        total += value.byteLength;
        if (total > maxBytes) {
          stop(new ApiError(413, "上传内容过大，请压缩文件或减少抽帧数量。", "BODY_TOO_LARGE"));
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        if (finished) return;
        finished = true;
        cleanup();
        controller.error(error instanceof ApiError ? error : new ApiError(400, "无法读取上传内容。", "BODY_READ_FAILED"));
      }
    },
    async cancel() {
      finished = true;
      cleanup();
      await reader.cancel().catch(() => undefined);
    },
  });
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("Content-Type") || "")) {
    throw new ApiError(415, "此请求需要 JSON 格式。", "UNSUPPORTED_CONTENT_TYPE");
  }
  const bounded = new Response(limitedRequestStream(request, maxBytes));
  try {
    return await bounded.json();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "JSON 内容无法解析。", "INVALID_JSON");
  }
}

export async function readVideoForm(request: Request): Promise<FormData> {
  const type = request.headers.get("Content-Type") || "";
  if (!/^multipart\/form-data\s*;/i.test(type) || !/boundary=/i.test(type)) {
    throw new ApiError(415, "视频上传需要 multipart/form-data 格式。", "UNSUPPORTED_CONTENT_TYPE");
  }
  try {
    return await new Response(limitedRequestStream(request, MAX_VIDEO_BYTES + 64 * 1024), {
      headers: { "Content-Type": type },
    }).formData();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, "无法解析上传文件。", "INVALID_MULTIPART");
  }
}

export type UpstreamConnection = {
  response: Response;
  release: () => void;
};

export async function fetchOfficial(
  url: OfficialEndpoint,
  init: RequestInit,
  requestSignal: AbortSignal,
  timeoutMs: number,
): Promise<UpstreamConnection> {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const release = () => {
    clearTimeout(timeout);
    requestSignal.removeEventListener("abort", onAbort);
  };
  requestSignal.addEventListener("abort", onAbort, { once: true });
  if (requestSignal.aborted) controller.abort();
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
    return { response, release };
  } catch {
    release();
    if (requestSignal.aborted) throw new ApiError(408, "请求已取消。", "REQUEST_CANCELLED");
    if (timedOut) throw new ApiError(504, "模型服务响应超时，请稍后重试。", "UPSTREAM_TIMEOUT");
    throw new ApiError(502, "暂时无法连接官方模型服务，请稍后重试。", "UPSTREAM_UNAVAILABLE");
  }
}

export function providerError(status: number, provider: string, phase: string): ApiError {
  if (status === 401) return new ApiError(401, `${provider} API Key 无效，请检查连接设置。`, "PROVIDER_AUTH_FAILED");
  if (status === 403) return new ApiError(403, `${provider} 拒绝了${phase}请求，请检查账号权限或服务可用地区。`, "PROVIDER_FORBIDDEN");
  if (status === 402) return new ApiError(402, `${provider} 账号额度不足，请检查服务账号。`, "PROVIDER_QUOTA");
  if (status === 429) return new ApiError(429, `${provider} 请求受到限流或额度限制，请检查账号后稍后重试。`, "PROVIDER_RATE_LIMIT");
  if (status === 400 || status === 422) return new ApiError(422, `${provider} 未接受${phase}参数，请简化说明、检查分段或移除具体艺人和作品名后重试。`, "PROVIDER_INPUT_REJECTED");
  return new ApiError(502, `${provider} ${phase}服务发生错误（HTTP ${status}），请稍后重试。`, "PROVIDER_ERROR");
}

export async function readUpstreamJson(
  connection: UpstreamConnection,
  provider: string,
  phase: string,
): Promise<unknown> {
  try {
    const { response } = connection;
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw providerError(response.status, provider, phase);
    }
    if (!response.body) throw new ApiError(502, `${provider} 返回内容为空。`, "EMPTY_UPSTREAM_RESPONSE");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const item = await reader.read();
        if (item.done) break;
        size += item.value.byteLength;
        if (size > 1024 * 1024) {
          await reader.cancel();
          throw new ApiError(502, `${provider} 返回的分析内容过大。`, "UPSTREAM_RESPONSE_TOO_LARGE");
        }
        chunks.push(item.value);
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(504, `${provider} 返回内容中断或超时，请重试。`, "UPSTREAM_READ_FAILED");
    }
    const buffer = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    try {
      return JSON.parse(new TextDecoder().decode(buffer));
    } catch {
      throw new ApiError(502, `${provider} 返回了无法解析的结果。`, "INVALID_UPSTREAM_JSON");
    }
  } finally {
    connection.release();
  }
}

export async function streamMusic(connection: UpstreamConnection): Promise<Response> {
  const { response, release } = connection;
  if (!response.ok) {
    release();
    void response.body?.cancel().catch(() => undefined);
    throw providerError(response.status, "ElevenLabs", "音乐生成");
  }
  const type = response.headers.get("Content-Type") || "";
  if (!response.body || (!type.startsWith("audio/") && !type.startsWith("application/octet-stream"))) {
    release();
    void response.body?.cancel().catch(() => undefined);
    throw new ApiError(502, "音乐服务未返回有效音频，请重试。", "INVALID_AUDIO_RESPONSE");
  }
  const reader = response.body.getReader();
  let first: ReadableStreamReadResult<Uint8Array>;
  try {
    first = await reader.read();
  } catch {
    release();
    throw new ApiError(504, "音乐服务输出中断或超时，请重试。", "AUDIO_STREAM_FAILED");
  }
  if (first.done || first.value.byteLength === 0) {
    release();
    void reader.cancel().catch(() => undefined);
    throw new ApiError(502, "音乐服务返回了空音频，请重试。", "EMPTY_AUDIO_RESPONSE");
  }
  const firstChunk = first.value;
  let sentFirst = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!sentFirst) {
        sentFirst = true;
        controller.enqueue(firstChunk);
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          release();
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch {
        release();
        controller.error(new Error("音乐传输中断，请重新生成。"));
      }
    },
    async cancel() {
      release();
      await reader.cancel().catch(() => undefined);
    },
  });
  return new Response(stream, {
    headers: {
      ...PRIVATE_HEADERS,
      "Content-Type": "audio/mpeg",
      "Content-Disposition": 'attachment; filename="mupu-score.mp3"',
      "X-Music-Model": MUSIC_MODEL,
    },
  });
}
