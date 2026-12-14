"""One durable company-local ComfyUI job. Never retries POST /prompt."""
import argparse
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import uuid

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
SHA_RE = re.compile(r"^[0-9a-f]{64}$", re.I)
BASE = "http://127.0.0.1:8189"
MAX_SECONDS = 900
MAX_AUDIO_BYTES = 256 * 1024 * 1024


def atomic_json(destination, value):
    temporary = destination.with_name(destination.name + f".{os.getpid()}.tmp")
    with temporary.open("w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2, default=str)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, destination)


def exclusive_json(destination, value):
    descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())


def request_json(url, payload=None, timeout=30):
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read(10000001)
        if len(raw) > 10000000:
            raise ValueError("ComfyUI JSON response exceeds limit")
        return json.loads(raw)


def validate_input(job, directory):
    if not isinstance(job, dict) or not UUID_RE.fullmatch(str(job.get("id", ""))) or job["id"].lower() != directory.name.lower():
        raise ValueError("Job ID does not match its dedicated directory")
    if Path(job.get("comfyRoot", "")).resolve() != directory.parent.parent.resolve() or directory.parent.name != "mupu-jobs":
        raise ValueError("Job directory does not belong to this ComfyUI installation")
    prompt = job.get("prompt")
    abc = job.get("scoreAbc")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValueError("Invalid instrumental style prompt")
    if not isinstance(abc, str) or not abc.strip() or len(abc) > 500000 or not re.search(r"^X:", abc, re.M):
        raise ValueError("Missing complete ABC score")
    if re.search(r"^w:", abc, re.M | re.I):
        raise ValueError("Instrumental ABC cannot contain sung lyrics")
    for field in ("scoreSha256", "abcSha256"):
        if not SHA_RE.fullmatch(str(job.get(field, ""))):
            raise ValueError(f"Invalid {field}")
    if hashlib.sha256(abc.encode("utf-8")).hexdigest() != job["abcSha256"].lower():
        raise ValueError("ABC content hash mismatch")
    duration = job.get("videoDuration")
    if isinstance(duration, bool) or not isinstance(duration, (float, int)) or not math.isfinite(duration) or not 1 <= duration <= MAX_SECONDS:
        raise ValueError("Duration must be 1–900 seconds")
    seed = job.get("seed")
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 9007199254740991:
        raise ValueError("Invalid music seed")


def validate_instrumental_score(job):
    helper = Path(job["comfyRoot"]) / "ComfyUI" / "custom_nodes" / "ComfyUI-YuE2-Instrumental" / "helpers" / "abc_tools.py"
    spec = importlib.util.spec_from_file_location("mupu_yue_abc_tools", helper)
    if spec is None or spec.loader is None:
        raise ValueError("Installed YuE2 ABC validator is unavailable")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    score = module.parse_abc(job["scoreAbc"])
    if score.voices["Vocal"].notes or not score.voices["Ins"].notes:
        raise ValueError("YuE2 score must have silent Vocal and sounding instrumental voice")
    report = module.report(score)
    # L:1/32 notes keep their timing; the final rest may reach the next eighth.
    if abs(report["nominal_duration_seconds"] - job["videoDuration"]) > 3.5 * 60 / score.bpm / 8 + 0.0000001:
        raise ValueError("ABC nominal duration does not match the video")
    return report


def build_graph(job, object_info):
    required = {
        "CheckpointLoaderSimple", "YuE2GenerateMusic", "EmptyYuE2LatentAudio", "ConditioningZeroOut",
        "CFGGuider", "RandomNoise", "KSamplerSelect", "BasicScheduler", "SamplerCustomAdvanced", "VAEDecodeAudio", "SaveAudio", "MupuYuE2Audit",
    }
    missing = sorted(required - object_info.keys())
    if missing:
        raise ValueError("Missing ComfyUI nodes: " + ", ".join(missing))
    checkpoint = "yue2_3b_bf16.safetensors"
    checkpoints = object_info["CheckpointLoaderSimple"]["input"]["required"]["ckpt_name"][0]
    if checkpoint not in checkpoints:
        raise ValueError("YuE2 checkpoint is unavailable")
    expected = {
        "YuE2GenerateMusic": {"clip", "style", "lyrics", "abc", "seed", "mode", "max_duration", "temperature", "top_p", "top_k", "repetition_penalty", "cfg_scale"},
        "EmptyYuE2LatentAudio": {"seconds", "batch_size"},
        "MupuYuE2Audit": {"conditioning", "seconds", "job_id"},
    }
    for node, fields in expected.items():
        info = object_info[node].get("input", {})
        if fields - (info.get("required", {}).keys() | info.get("optional", {}).keys()):
            raise ValueError("ComfyUI node schema changed: " + node)
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}
    seed = job["seed"]
    sections = re.findall(r"^% (intro|verse|pre-chorus|chorus|bridge|interlude|outro|instrumental)\s*$", job["scoreAbc"], re.M)
    structure = "\n\n".join("[" + section.title() + "]" for section in sections)
    return {
        "1": node("CheckpointLoaderSimple", ckpt_name=checkpoint),
        "3": node("YuE2GenerateMusic", clip=["1", 1], style=job["prompt"], lyrics=structure, abc=job["scoreAbc"], seed=seed,
                  mode="full", max_duration=min(MAX_SECONDS, max(job["videoDuration"] + 8, job["videoDuration"] * 1.75)), temperature=1.0, top_p=0.95, top_k=100, repetition_penalty=1.2, cfg_scale=1.0),
        "4": node("EmptyYuE2LatentAudio", seconds=["3", 1], batch_size=1),
        "5": node("ConditioningZeroOut", conditioning=["3", 0]),
        "6": node("CFGGuider", model=["1", 0], positive=["3", 0], negative=["5", 0], cfg=1.0),
        "7": node("RandomNoise", noise_seed=seed),
        "8": node("KSamplerSelect", sampler_name="dpm_2"),
        "9": node("BasicScheduler", model=["1", 0], scheduler="sgm_uniform", steps=32, denoise=1.0),
        "10": node("SamplerCustomAdvanced", noise=["7", 0], guider=["6", 0], sampler=["8", 0], sigmas=["9", 0], latent_image=["4", 0]),
        "11": node("VAEDecodeAudio", samples=["10", 0], vae=["1", 2]),
        "12": node("SaveAudio", audio=["11", 0], filename_prefix="audio/YuE2/mupu_" + job["id"]),
        "13": node("MupuYuE2Audit", conditioning=["3", 0], seconds=["3", 1], job_id=job["id"]),
    }


def queue_idle(base, optional=False):
    try:
        queue = request_json(base + "/queue", timeout=8)
    except (urllib.error.URLError, TimeoutError, OSError):
        if optional:
            return
        raise
    if not isinstance(queue, dict) or not isinstance(queue.get("queue_running"), list) or not isinstance(queue.get("queue_pending"), list):
        raise ValueError("Cannot verify ComfyUI queue")
    if queue["queue_running"] or queue["queue_pending"]:
        raise ValueError("ComfyUI has an existing task; wait for it to finish")


def save_audio(directory, audio):
    filename = audio.get("filename", "")
    subfolder = audio.get("subfolder", "")
    if not isinstance(filename, str) or Path(filename).name != filename or "/" in filename or "\\" in filename:
        raise ValueError("Invalid output filename")
    suffix = Path(filename).suffix.lower()
    if suffix not in {".wav", ".flac", ".mp3", ".ogg"} or audio.get("type") != "output":
        raise ValueError("Unexpected ComfyUI audio format")
    if not isinstance(subfolder, str) or ".." in subfolder.replace("\\", "/").split("/") or subfolder.startswith(("/", "\\")) or ":" in subfolder:
        raise ValueError("Invalid output subfolder")
    destination = directory / ("candidate" + suffix)
    url = BASE + "/view?" + urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": "output"})
    total = 0
    digest = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=90) as response, destination.open("xb") as handle:
        while True:
            block = response.read(1024 * 1024)
            if not block:
                break
            total += len(block)
            if total > MAX_AUDIO_BYTES:
                raise ValueError("Generated audio exceeds size limit")
            handle.write(block)
            digest.update(block)
        handle.flush()
        os.fsync(handle.fileno())
    import soundfile as sf
    import numpy as np
    decoded, sample_rate = sf.read(str(destination), dtype="float32", always_2d=True)
    if decoded.shape[0] < 1 or not 8000 <= sample_rate <= 192000 or decoded.shape[1] not in (1, 2) or not np.isfinite(decoded).all():
        raise ValueError("Generated audio could not be decoded safely")
    duration = decoded.shape[0] / sample_rate
    if not 0 < duration <= MAX_SECONDS + 2:
        raise ValueError("Generated audio has invalid actual duration")
    peak = float(np.max(np.abs(decoded)))
    rms = float(np.sqrt(np.mean(decoded.astype(np.float64) ** 2)))
    if peak < 0.00001 or rms < 0.000001:
        raise ValueError("Generated audio is silent")
    candidate = {"filename": destination.name, "sha256": digest.hexdigest(), "size": total, "duration": duration}
    measurements = {"sampleRate": sample_rate, "channels": decoded.shape[1], "frames": decoded.shape[0], "peak": peak, "rms": rms}
    return candidate, measurements


def execute(input_path):
    directory = input_path.resolve().parent
    job_id = directory.name
    status_path = directory / "status.json"
    prompt_id = None
    submitted = False
    attempted = False
    global_lock = directory.parent / "active-worker.json"
    own_global_lock = False
    def status(state, stage, message, **extra):
        atomic_json(status_path, {"id": job_id, "status": state, "stage": stage, "message": message,
                                  "attempted": attempted, "submitted": prompt_id is not None, "promptId": prompt_id, "updatedAt": time.time(), **extra})
    try:
        exclusive_json(directory / "worker-lock.json", {"id": job_id, "pid": os.getpid(), "startedAt": time.time()})
    except FileExistsError:
        return  # A persistent per-job lock never permits a second POST.
    try:
        job = json.loads(input_path.read_text(encoding="utf-8"))
        validate_input(job, directory)
        score_report = validate_instrumental_score(job)
        atomic_json(directory / "score-validation.json", score_report)
        try:
            exclusive_json(global_lock, {"id": job_id, "pid": os.getpid(), "startedAt": time.time()})
            own_global_lock = True
        except FileExistsError:
            raise ValueError("Another 幕谱 YuE2 worker has reserved the company GPU")
        status("running", "remote_preflight", "正在核对公司 YuE2 节点与空闲队列。", progress=5)
        graph = build_graph(job, request_json(BASE + "/object_info"))
        atomic_json(directory / "workflow.json", graph)
        queue_idle("http://127.0.0.1:8188", optional=True)
        queue_idle(BASE)
        attempt = {"id": job_id, "attempted": True, "reservedAt": time.time(), "abcSha256": job["abcSha256"], "scoreSha256": job["scoreSha256"]}
        exclusive_json(directory / "prompt-attempt.json", attempt)
        attempted = True
        submitted = True
        status("running", "prompt_reserved", "已保留唯一 YuE2 生成提交。", progress=10)
        # A transport timeout here is UNKNOWN. There is deliberately no retry.
        try:
            receipt = request_json(BASE + "/prompt", {"prompt": graph, "client_id": job_id}, timeout=90)
        except urllib.error.HTTPError as error:
            body = error.read(500000).decode("utf-8", errors="replace")
            atomic_json(directory / "prompt-response-error.json", {"httpStatus": error.code, "body": body})
            if 400 <= error.code < 500:
                submitted = False
                raise ValueError("ComfyUI rejected the YuE2 graph: " + body[:1000]) from error
            raise
        atomic_json(directory / "prompt-response.json", receipt)
        prompt_id = receipt.get("prompt_id")
        if not isinstance(prompt_id, str) or not UUID_RE.fullmatch(prompt_id):
            raise ValueError("ComfyUI did not return a valid prompt ID")
        atomic_json(directory / "prompt-receipt.json", {**attempt, "promptId": prompt_id})
        status("running", "remote_generating", "公司 YuE2 正在根据整首器乐谱生成音乐。", progress=15)
        deadline = time.monotonic() + 30 * 60
        while time.monotonic() < deadline:
            history = request_json(BASE + "/history/" + prompt_id)
            item = history.get(prompt_id)
            if item:
                atomic_json(directory / "history.json", item)
                history_status = item.get("status", {})
                if history_status.get("status_str") == "error":
                    submitted = False
                    status("error", "remote_failed", "公司 YuE2 生成失败，详情已保留。", code="YUE_INFERENCE_ERROR", historyStatus=history_status)
                    return
                audio = item.get("outputs", {}).get("12", {}).get("audio", [])
                if history_status.get("completed") and audio:
                    if len(audio) != 1:
                        raise ValueError("Unexpected number of YuE2 output tracks")
                    submitted = False  # ComfyUI has confirmed a terminal inference result.
                    status("running", "remote_verifying", "正在解码并校验器乐候选文件。", progress=90)
                    audit = json.loads((directory / "generation-audit.json").read_text(encoding="utf-8"))
                    if audit.get("id") != job_id or audit.get("abcSha256") != job["abcSha256"] or not isinstance(audit.get("truncated"), bool) or isinstance(audit.get("frames"), bool) or not isinstance(audit.get("frames"), int) or audit["frames"] <= 0 or isinstance(audit.get("durationSeconds"), bool) or not isinstance(audit.get("durationSeconds"), (int, float)) or not math.isfinite(audit["durationSeconds"]) or audit["durationSeconds"] <= 0:
                        raise ValueError("YuE2 native generation audit is missing or does not match this score")
                    candidate, measurements = save_audio(directory, audio[0])
                    submitted = False  # The one known inference has finished.
                    measurements.update(maxDurationCapSeconds=graph["3"]["inputs"]["max_duration"],
                                        semanticTruncated=audit["truncated"], semanticFrames=audit["frames"],
                                        semanticSeconds=audit["durationSeconds"], musicalCompletionVerified=False)
                    status("completed", "completed", "YuE2 器乐候选已生成，等待幕谱检查时长与画面节奏。", candidates=[candidate], measurements=measurements,
                           generationAudit={key: audit[key] for key in ("truncated", "frames", "durationSeconds", "abcSha256")}, progress=100)
                    return
                if history_status.get("completed"):
                    submitted = False
                    raise ValueError("YuE2 finished without an audio output")
            time.sleep(2)
        status("unknown", "remote_timeout", "YuE2 等待超时，已有生成任务未自动重提。", code="UNKNOWN_SUBMISSION")
    except Exception as error:
        (directory / "worker-error.log").write_text(traceback.format_exc(), encoding="utf-8")
        status("unknown" if submitted else "error", "remote_unknown" if submitted else "remote_failed",
               str(error)[:2000], code="UNKNOWN_SUBMISSION" if submitted else "YUE_PREFLIGHT_ERROR")
    finally:
        if own_global_lock and not submitted:
            try:
                current = json.loads(global_lock.read_text(encoding="utf-8"))
                if current.get("id") == job_id:
                    global_lock.unlink()
            except FileNotFoundError:
                pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True)
    arguments = parser.parse_args()
    execute(Path(arguments.job))
