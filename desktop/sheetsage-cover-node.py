"""Company-local SheetSage2 -> verified instrumental YuE2 cover conditioning.

Install as ComfyUI/custom_nodes/ComfyUI-Mupu-SheetSage2/__init__.py.
Uses the separately installed sheetsage2 runtime and the existing official
YuE2InstrumentalScore helpers. No model download or alternative melody fallback.
"""
from __future__ import annotations

import hashlib
import importlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import time
import uuid
import wave


JOB_PATTERN = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
HASH_PATTERN = r"[0-9a-f]{64}"
MAX_ABC_BYTES = 256 * 1024
MAX_AUDIO_BYTES = 160 * 1024 * 1024
MAX_SECONDS = 900
TIMEOUT_SECONDS = 900


def sha256(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def write_json(path, value):
    temporary = path.with_name("." + path.name + "." + uuid.uuid4().hex + ".tmp")
    with temporary.open("x", encoding="utf-8") as handle:
        json.dump(value, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def read_json(path):
    if path.stat().st_size > 524288:
        raise ValueError("SheetSage2 receipt exceeds the supported size")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise ValueError("SheetSage2 receipt must be an object")
    return value


def validate_identity(audio_file, draft_sha256, job_id, score_sha256, source_abc):
    if not isinstance(job_id, str) or not re.fullmatch(JOB_PATTERN, job_id):
        raise ValueError("Invalid Mupu cover job identity")
    for value in (draft_sha256, score_sha256):
        if not isinstance(value, str) or not re.fullmatch(HASH_PATTERN, value):
            raise ValueError("Invalid Mupu cover SHA256")
    expected = f"mupu_cover_{job_id}_{draft_sha256}.wav"
    if audio_file != expected:
        raise ValueError("Cover WAV must be the exact job-bound upload filename")
    if not isinstance(source_abc, str) or not source_abc.strip() or len(source_abc.encode("utf-8")) > MAX_ABC_BYTES:
        raise ValueError("Missing or oversized source picture score")
    return {"jobId": job_id, "draftSha256": draft_sha256, "scoreSha256": score_sha256,
            "sourceAbcSha256": sha256(source_abc), "audioFile": audio_file}


def resolve_audio(input_directory, audio_file):
    root = Path(input_directory).resolve(strict=True)
    path = (root / audio_file).resolve(strict=True)
    if path.parent != root or not path.is_file() or path.stat().st_size > MAX_AUDIO_BYTES:
        raise ValueError("Cover audio must be a bounded file directly inside ComfyUI input")
    return path


def validate_pcm(path, expected_hash):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != expected_hash:
        raise ValueError("Cover WAV checksum does not match this job")
    with wave.open(str(path), "rb") as audio:
        rate, count = audio.getframerate(), audio.getnframes()
        width, channels = audio.getsampwidth(), audio.getnchannels()
        if audio.getcomptype() != "NONE" or width != 2 or channels not in (1, 2) or not 8000 <= rate <= 192000:
            raise ValueError("Cover input must be mono/stereo PCM16 WAV")
        duration = count / rate
        if not math.isfinite(duration) or not 1 <= duration <= MAX_SECONDS:
            raise ValueError("Cover WAV duration must be between 1 and 900 seconds")
        frames = 0
        while block := audio.readframes(65536):
            if len(block) % (channels * width):
                raise ValueError("Incomplete PCM frame in cover WAV")
            frames += len(block) // (channels * width)
        if frames != count:
            raise ValueError("Truncated cover WAV data")
    return duration


def official_helpers():
    import nodes
    converter = nodes.NODE_CLASS_MAPPINGS.get("YuE2InstrumentalScore")
    if converter is None:
        raise RuntimeError("The verified YuE2InstrumentalScore node is not installed")
    package = converter.__module__
    parser = importlib.import_module(package + ".helpers.abc_tools")
    transfer = importlib.import_module(package + ".helpers.instrumentalize")
    compiler = importlib.import_module(package + ".helpers.compile_score")
    return converter, parser.parse_abc, transfer.section_starts, compiler.compile_events


def validate_source_duration(source_abc, duration, parse):
    source = parse(source_abc)
    seconds = float(source.voices["Ins"].time * 60 / source.bpm)
    # Original Mupu score may extend only its final rest to the eighth-note grid.
    tolerance = max(0.1, 3.5 * 60 / source.bpm / 8)
    if abs(seconds - duration) > tolerance:
        raise ValueError("Picture score duration and cover WAV duration disagree")
    return source


def convert_and_align(transcribed_abc, source_abc, helpers):
    """Keep transcribed note events exactly; only place picture section comments."""
    converter, parse, section_starts, compile_events = helpers
    original = parse(transcribed_abc)
    converted, _, report_text = converter().convert(transcribed_abc)
    report = json.loads(report_text)
    if (report.get("vocal_notes_after") != 0 or
            report.get("vocal_pitch_onset_duration_preserved") is not True or
            report.get("meter_and_tempo_preserved") is not True):
        raise ValueError("Official voice transfer did not verify instrumental timing")
    target = parse(converted)
    if target.voices["Vocal"].notes or not target.voices["Ins"].notes:
        raise ValueError("Transcribed cover must contain instrumental notes and a silent Vocal voice")
    source = parse(source_abc)
    sections = section_starts(source_abc, source)
    voice = target.voices["Ins"]
    starts = [float(start * 60 / target.bpm) for start, _, _ in voice.bars]
    placements, selected = [], {}
    for beat, label in sorted(sections.items()):
        expected = float(beat * 60 / source.bpm)
        index = min(range(len(starts)), key=lambda index: abs(starts[index] - expected))
        placements.append({"section": label, "pictureSeconds": expected,
                           "scoreSeconds": starts[index], "errorSeconds": starts[index] - expected,
                           "barIndex": index, "replacedSection": selected.get(index)})
        selected[index] = label
    # Without picture section markers retain the transcriber's native sections.
    if not selected:
        original_sections = section_starts(converted, target)
        selected = {index: original_sections[start] for index, (start, _, _) in enumerate(voice.bars)
                    if start in original_sections}
    bars = []
    for index, (start, _, (numerator, denominator)) in enumerate(voice.bars):
        key = next(key for when, key in reversed(voice.keys) if when <= start)
        bar = {"meter": f"{numerator}/{denominator}", "key": key}
        if index in selected:
            bar["section"] = selected[index]
        bars.append(bar)
    events = {"bpm": target.bpm, "key": voice.keys[0][1], "bars": bars,
              "notes": [[str(start), str(length), pitch] for start, pitch, length in voice.notes],
              "chords": []}
    result, _ = compile_events(events)
    final = parse(result)
    if (final.voices["Ins"].notes != voice.notes or final.voices["Ins"].bars != voice.bars or
            final.bpm != target.bpm or final.voices["Vocal"].notes):
        raise ValueError("Picture section mapping changed transcribed melody or timing")
    if re.search(r"(?im)^\s*[wW]:", result) or any(v.chords for v in final.voices.values()):
        raise ValueError("Melody cover must not contain lyrics or chord conditioning")
    if (original.voices["Vocal"].bars != final.voices["Vocal"].bars or original.bpm != final.bpm):
        raise ValueError("Cover conversion changed source meter or tempo")
    report.update(pictureSectionMapping=placements, melodyPreserved=True,
                  instrumentalOnlyVerified=True, harmonyRemoved=True,
                  scoreDurationSeconds=float(voice.time * 60 / target.bpm),
                  transcriptionAbcSha256=sha256(transcribed_abc),
                  instrumental_abc_sha256=sha256(result))
    return result, report


def run_transcription(runtime, audio, output, job_directory):
    import comfy.model_management as management
    python = runtime / ".venv" / "python.exe"
    script = runtime / "transcribe.py"
    if not python.is_file() or not script.is_file():
        raise RuntimeError("The isolated company SheetSage2 runtime is unavailable")
    management.throw_exception_if_processing_interrupted()
    management.unload_all_models()
    management.soft_empty_cache()
    with (job_directory / "launcher.log").open("x", encoding="utf-8") as log:
        process = subprocess.Popen([str(python), "-X", "utf8", str(script), str(audio), "--output", str(output)],
                                   cwd=str(runtime), stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                   shell=False, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            deadline = time.monotonic() + TIMEOUT_SECONDS
            while process.poll() is None:
                management.throw_exception_if_processing_interrupted()
                if time.monotonic() > deadline:
                    raise TimeoutError("SheetSage2 transcription timed out; its original output is retained")
                time.sleep(0.25)
            if process.returncode:
                raise RuntimeError(f"SheetSage2 transcription failed with exit code {process.returncode}; original output retained")
        except BaseException:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
            raise


def result_payload(receipt):
    text = json.dumps(receipt, ensure_ascii=False)
    if len(text.encode("utf-8")) > 524288:
        raise ValueError("Cover receipt exceeds the supported size")
    return {"ui": {"text": [text]}, "result": (receipt["scoreAbc"], text)}


class MupuSheetSage2Cover:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio_file": ("STRING",), "draft_sha256": ("STRING",),
                             "job_id": ("STRING",), "score_sha256": ("STRING",),
                             "source_abc": ("STRING", {"multiline": True})}}

    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("abc", "receipt")
    OUTPUT_NODE = True
    FUNCTION = "transcribe"
    CATEGORY = "audio/YuE2"
    DESCRIPTION = "幕谱声音草稿经 SheetSage2 转谱，验证旋律后作为纯音乐 Cover 条件。"

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # Always enter our persistent identity check, including after server restart.
        return float("nan")

    def transcribe(self, audio_file, draft_sha256, job_id, score_sha256, source_abc):
        import folder_paths
        identity = validate_identity(audio_file, draft_sha256, job_id, score_sha256, source_abc)
        audio = resolve_audio(folder_paths.get_input_directory(), audio_file)
        duration = validate_pcm(audio, draft_sha256)
        helpers = official_helpers()
        validate_source_duration(source_abc, duration, helpers[1])
        runtime = Path(__file__).resolve().parents[3] / "sheetsage2"
        directory = runtime / "mupu-cover-jobs" / job_id
        directory.parent.mkdir(parents=True, exist_ok=True)
        try:
            directory.mkdir(exist_ok=False)
        except FileExistsError:
            try:
                saved = read_json(directory / "input.json")
            except (OSError, ValueError) as error:
                raise RuntimeError("Existing cover job has unknown identity; it will not run again") from error
            if saved != identity:
                raise ValueError("Cover job identity changed; refusing to replace its original input")
            if (directory / "receipt.json").exists():
                receipt = read_json(directory / "receipt.json")
                for key, value in identity.items():
                    if receipt.get(key) != value:
                        raise ValueError("Saved cover receipt identity mismatch")
                abc = receipt.get("scoreAbc")
                if (not isinstance(abc, str) or sha256(abc) != receipt.get("abcSha256") or
                        receipt.get("instrumentalOnlyVerified") is not True or receipt.get("melodyPreserved") is not True):
                    raise ValueError("Saved cover receipt is incomplete or corrupted")
                verified = helpers[1](abc)
                if verified.voices["Vocal"].notes or not verified.voices["Ins"].notes:
                    raise ValueError("Saved cover score violates instrumental conditioning")
                return result_payload(receipt)
            raise RuntimeError("Cover job is running, failed, or has unknown completion; original output retained, no repeated inference")
        write_json(directory / "input.json", identity)
        write_json(directory / "status.json", {"state": "preparing", "jobId": job_id, "updatedAt": time.time()})
        try:
            (directory / "picture-source.abc").write_text(source_abc, encoding="utf-8")
            snapshot = directory / "source.wav"
            with audio.open("rb") as source, snapshot.open("xb") as target:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    target.write(block)
            # Immutable job snapshot prevents a later upload overwrite during inference.
            validate_pcm(snapshot, draft_sha256)
            output = directory / "transcription"
            write_json(directory / "status.json", {"state": "running", "jobId": job_id, "updatedAt": time.time()})
            run_transcription(runtime, snapshot, output, directory)
            status = read_json(output / "status.json")
            if status.get("complete") is not True or status.get("sourceSha256") != draft_sha256:
                raise ValueError("SheetSage2 did not return a completed transcription for this WAV")
            measured = status.get("durationSeconds")
            if (isinstance(measured, bool) or not isinstance(measured, (int, float)) or
                    not math.isfinite(measured) or abs(measured - duration) > 0.05):
                raise ValueError("SheetSage2 transcription source duration mismatch")
            transcription_file = output / "score.abc"
            if transcription_file.stat().st_size > MAX_ABC_BYTES:
                raise ValueError("Transcribed ABC exceeds the supported size")
            transcribed = transcription_file.read_text(encoding="utf-8")
            abc, conversion = convert_and_align(transcribed, source_abc, helpers)
            receipt = {**identity, "version": 1, "provider": "SheetSage2", "mode": "melody",
                       "sourceDurationSeconds": duration, "scoreDurationSeconds": conversion["scoreDurationSeconds"],
                       "transcriptionAbcSha256": sha256(transcribed), "abcSha256": sha256(abc), "scoreAbc": abc,
                       "instrumentalOnlyVerified": True, "melodyPreserved": True,
                       "transcriptionWarnings": status.get("warnings", []), "conversionReport": conversion,
                       "completedAt": time.time(), "listeningVerified": False}
            payload = result_payload(receipt)
            (directory / "instrumental.abc").write_text(abc, encoding="utf-8")
            write_json(directory / "receipt.json", receipt)
            write_json(directory / "status.json", {"state": "complete", "jobId": job_id, "updatedAt": time.time()})
            return payload
        except BaseException as error:
            write_json(directory / "status.json", {"state": "failed", "jobId": job_id,
                       "error": str(error), "errorType": type(error).__name__, "updatedAt": time.time()})
            raise


NODE_CLASS_MAPPINGS = {"MupuSheetSage2Cover": MupuSheetSage2Cover}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuSheetSage2Cover": "幕谱 SheetSage2 纯音乐 Cover 转谱"}
