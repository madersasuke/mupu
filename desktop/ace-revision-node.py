"""Task-local 1-D ACE sampling mask for a revised full-length audio draft.

This supplies Comfy's generic masked sampler, not ACE's native repaint task.
Only the sampler generates audio. Source-latent padding is processing context
and is always masked for generation; it is never declared completed audio.
"""

import json
import math


RATE = 25
SOURCE_RATE = 44100
MAX_SECONDS = 600
MAX_JSON_BYTES = 256 * 1024


def _number(value):
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _snap(value):
    """Only snap unavoidable float roundoff at an exact integer boundary."""
    nearest = round(value)
    return float(nearest) if abs(value - nearest) <= max(math.ulp(value) * 4, 1e-10) else value


def plan_mask(source_frames, ranges_json, seconds):
    """Validate timeline/encoder agreement and return a bounded, CPU-only plan."""
    if type(source_frames) is not int or source_frames < 1 or source_frames > RATE * MAX_SECONDS:
        raise ValueError("ACE revision source latent length is invalid")
    if not _number(seconds) or seconds < 1 or seconds > MAX_SECONDS:
        raise ValueError("ACE revision duration must be between 1 and 600 seconds")
    if type(ranges_json) is not str or not ranges_json or len(ranges_json.encode("utf-8")) > MAX_JSON_BYTES:
        raise ValueError("ACE revision ranges JSON is empty or too large")
    try:
        ranges = json.loads(ranges_json)
    except (ValueError, TypeError):
        raise ValueError("ACE revision ranges JSON is invalid") from None
    if type(ranges) is not list or not ranges:
        raise ValueError("ACE revision needs at least one repair range")

    # The existing runner renders a complete draft to ceil(seconds * 44100)
    # frames. Match that sample contract using integer arithmetic after the
    # one unavoidable conversion to source PCM frames.
    pcm_frames = math.ceil(seconds * SOURCE_RATE)
    numerator = pcm_frames * RATE
    expected_source = numerator // SOURCE_RATE
    target_frames = (numerator + SOURCE_RATE - 1) // SOURCE_RATE
    if source_frames != expected_source:
        raise ValueError("ACE revision latent length disagrees with the complete 44.1 kHz draft")

    intervals = []
    requested = []
    for value in ranges:
        if type(value) is not dict or set(value) != {"start", "end"}:
            raise ValueError("ACE repair ranges must contain only start and end seconds")
        start, end = value["start"], value["end"]
        if not _number(start) or not _number(end) or start < 0 or end > seconds or end <= start:
            raise ValueError("ACE repair range lies outside the target audio timeline")
        first = max(0, math.floor(_snap(start * RATE)))
        last = min(target_frames, math.ceil(_snap(end * RATE)))
        if first >= last:
            raise ValueError("ACE repair range contains no latent frames")
        intervals.append((first, last))
        requested.append({"start": start, "end": end, "startFrame": first, "endFrameExclusive": last})

    padded_frames = target_frames - source_frames
    if padded_frames:
        intervals.append((source_frames, target_frames))
    merged = []
    for first, last in sorted(intervals):
        if merged and first <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], last)
        else:
            merged.append([first, last])
    generation_frames = sum(last - first for first, last in merged)
    return {
        "schemaVersion": 1,
        "method": "ace-generic-masked-raw-context",
        "officialNativeRepaint": False,
        "sampleRate": SOURCE_RATE,
        "latentRate": RATE,
        "targetSeconds": seconds,
        "rendered44100Frames": pcm_frames,
        "sourceFrames": source_frames,
        "targetFrames": target_frames,
        "paddedFrames": padded_frames,
        "sourceNativeSeconds": source_frames / RATE,
        "processingSeconds": target_frames / RATE,
        "maskShape": [1, 1, target_frames],
        "requestedRanges": requested,
        "generationFrameRanges": merged,
        "generationFrames": generation_frames,
        "preservedLatentFrames": target_frames - generation_frames,
        "paddingMethod": "repeat-last-source-latent" if padded_frames else "none",
        "paddingMaskedForGeneration": padded_frames == 0 or any(first <= source_frames and last == target_frames for first, last in merged),
        "paddingIsCompletedAudio": False,
        "samplingCompleted": False,
        "waveformPreservationVerified": False,
    }


class MupuAceRevisionMask:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "samples": ("LATENT",),
            "ranges_json": ("STRING", {"multiline": True, "default": "[]"}),
            "seconds": ("FLOAT", {"min": 1, "max": MAX_SECONDS, "step": 0.001, "default": 24}),
        }}

    RETURN_TYPES = ("LATENT", "STRING")
    RETURN_NAMES = ("masked_samples", "mask_audit_json")
    FUNCTION = "prepare"
    CATEGORY = "Mupu/Audio"
    DESCRIPTION = "Create a 1-D audio mask for task-local ACE sampling; unchanged PCM is preserved by the client after generation."

    def prepare(self, samples, ranges_json, seconds):
        import torch

        if type(samples) is not dict or "samples" not in samples or "noise_mask" in samples:
            raise ValueError("ACE revision needs an unmasked source audio latent")
        source = samples["samples"]
        if not torch.is_tensor(source) or source.ndim != 3 or source.shape[1] != 64 or not 1 <= source.shape[0] <= 16:
            raise ValueError("ACE revision requires source latents shaped [B,64,T]")
        audit = plan_mask(int(source.shape[-1]), ranges_json, seconds)
        if not source.is_floating_point() or not bool(torch.isfinite(source).all().item()):
            raise ValueError("ACE revision source latents must contain finite floating point values")
        batch = int(source.shape[0])
        padded = source.detach().clone()
        if audit["paddedFrames"]:
            boundary = source[:, :, -1:].detach().expand(-1, -1, audit["paddedFrames"]).clone()
            padded = torch.cat((padded, boundary), dim=-1)
        mask = torch.zeros((batch, 1, audit["targetFrames"]), dtype=torch.float32, device=source.device)
        for first, last in audit["generationFrameRanges"]:
            mask[:, :, first:last] = 1.0
        result = dict(samples)
        result["samples"] = padded
        result["noise_mask"] = mask
        audit["maskShape"] = [batch, 1, audit["targetFrames"]]
        encoded = json.dumps(audit, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
        if len(encoded.encode("utf-8")) > 24 * 1024:
            raise ValueError("ACE revision mask audit exceeds its bound")
        return {"ui": {"text": [encoded]}, "result": (result, encoded)}


class _RevisionClip:
    """Keep the native encoder; an unspecified revision key remains unspecified."""
    def __init__(self, clip, preserve_source_pulse=False):
        self.clip = clip
        self.preserve_source_pulse = preserve_source_pulse

    def __getattr__(self, name):
        return getattr(self.clip, name)

    def tokenize(self, *args, **kwargs):
        if kwargs.get("keyscale") == "":
            kwargs.pop("keyscale")
        if self.preserve_source_pulse:
            kwargs.pop("bpm", None)
            kwargs.pop("timesignature", None)
        return self.clip.tokenize(*args, **kwargs)


class MupuAceRevisionText:
    @classmethod
    def INPUT_TYPES(cls):
        from copy import deepcopy
        from comfy_extras.nodes_ace import TextEncodeAceStepAudio15

        inputs = deepcopy(TextEncodeAceStepAudio15.INPUT_TYPES())
        field = inputs["required"]["keyscale"]
        if isinstance(field[0], (tuple, list)):
            field = list(field)
            field[0] = [""] + [key for key in field[0] if key != ""]
            inputs["required"]["keyscale"] = tuple(field)
        elif field[0] == "COMBO" and isinstance(field[1].get("options"), list):
            field[1]["options"] = [""] + [key for key in field[1]["options"] if key != ""]
        else:
            raise ValueError("Native ACE keyscale schema changed")
        inputs.setdefault("optional", {})["preserve_source_pulse"] = ("BOOLEAN", {"default": False})
        return inputs

    RETURN_TYPES = ("CONDITIONING",)
    FUNCTION = "encode"
    CATEGORY = "Mupu/Audio"
    DESCRIPTION = "Native ACE text conditioning with an unspecified key for source-audio revisions."

    def encode(self, clip, tags, lyrics, seed, bpm, duration, timesignature, language,
               keyscale, generate_audio_codes, cfg_scale, temperature, top_p, top_k, min_p,
               preserve_source_pulse=False):
        from comfy_extras.nodes_ace import TextEncodeAceStepAudio15

        if type(preserve_source_pulse) is not bool:
            raise ValueError("ACE source pulse preservation must be a boolean")
        result = TextEncodeAceStepAudio15.execute(
            _RevisionClip(clip, preserve_source_pulse), tags, lyrics, seed, bpm, duration, timesignature,
            language, keyscale, generate_audio_codes, cfg_scale, temperature,
            top_p, top_k, min_p)
        return result.result


NODE_CLASS_MAPPINGS = {"MupuAceRevisionMask": MupuAceRevisionMask, "MupuAceRevisionText": MupuAceRevisionText}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuAceRevisionMask": "幕谱 ACE 局部续写掩码", "MupuAceRevisionText": "幕谱 ACE 原曲调性续写"}
