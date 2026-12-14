"""Read native YuE2 completion metadata without changing the generated audio."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import time
import uuid


class MupuYuE2Audit:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"conditioning": ("CONDITIONING",),
                             "seconds": ("FLOAT", {"forceInput": True}),
                             "job_id": ("STRING",)},
                "optional": {"abc_sha256": ("STRING", {"default": ""}),
                             "actual_abc": ("STRING", {"forceInput": True}),
                             "cover_receipt": ("STRING", {"forceInput": True}),
                             "input_kind": ("STRING", {"default": ""}),
                             "plan_json": ("STRING", {"default": ""}),
                             "plan_sha256": ("STRING", {"default": ""}),
                             "score_sha256": ("STRING", {"default": ""}),
                             "generated_abc": ("STRING", {"forceInput": True}),
                             "instrumental_receipt": ("STRING", {"forceInput": True})},
                "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"}}

    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "record"
    CATEGORY = "audio/YuE2"

    def record(self, conditioning, seconds, job_id, abc_sha256="", prompt=None, unique_id=None, actual_abc=None, cover_receipt=None,
               input_kind="", plan_json="", plan_sha256="", score_sha256="", generated_abc=None, instrumental_receipt=None):
        if not isinstance(job_id, str) or not re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", job_id, re.I):
            raise ValueError("Invalid Mupu job identity")
        if input_kind or plan_json or plan_sha256 or score_sha256 or generated_abc is not None or instrumental_receipt is not None:
            if abc_sha256 or cover_receipt is not None:
                raise ValueError("Text generation cannot consume an input score or cover")
            return self.record_text(conditioning, seconds, job_id, prompt, unique_id, input_kind, plan_json,
                                    plan_sha256, score_sha256, generated_abc, actual_abc, instrumental_receipt)
        # The HTTP client supplies ABC inline. Bind this audit to the generator
        # that actually feeds the node, without accepting a client file path.
        graph_hash = None
        cover = None
        if prompt is not None:
            own = prompt.get(str(unique_id), {})
            inputs = own.get("inputs", {})
            link = inputs.get("conditioning")
            if not isinstance(link, list) or len(link) != 2 or link[1] != 0:
                raise ValueError("Mupu audit conditioning link is invalid")
            generator = prompt.get(str(link[0]), {})
            abc = generator.get("inputs", {}).get("abc")
            if generator.get("class_type") != "YuE2GenerateMusic":
                raise ValueError("Mupu audit requires a direct native ABC generator")
            if inputs.get("seconds") != [link[0], 1]:
                raise ValueError("Mupu audit duration link is invalid")
            if actual_abc is not None or cover_receipt is not None:
                if (not isinstance(abc, list) or len(abc) != 2 or abc[1] != 0
                        or inputs.get("actual_abc") != abc or inputs.get("cover_receipt") != [abc[0], 1]
                        or not isinstance(actual_abc, str) or not isinstance(cover_receipt, str)
                        or len(actual_abc.encode("utf-8")) > 256 * 1024 or len(cover_receipt.encode("utf-8")) > 512 * 1024):
                    raise ValueError("Mupu cover audit links are invalid")
                source = prompt.get(str(abc[0]), {})
                source_input = source.get("inputs", {})
                if source.get("class_type") != "MupuSheetSage2Cover" or generator.get("inputs", {}).get("mode") != "melody":
                    raise ValueError("Mupu cover must use the transcribed melody")
                cover = json.loads(cover_receipt)
                source_abc = source_input.get("source_abc")
                if not isinstance(source_abc, str) or not isinstance(cover, dict):
                    raise ValueError("Mupu cover source is missing")
                source_hash = hashlib.sha256(source_abc.encode("utf-8")).hexdigest()
                graph_hash = hashlib.sha256(actual_abc.encode("utf-8")).hexdigest()
                if (cover.get("jobId") != job_id or source_input.get("job_id") != job_id
                        or cover.get("draftSha256") != source_input.get("draft_sha256")
                        or cover.get("scoreSha256") != source_input.get("score_sha256")
                        or cover.get("sourceAbcSha256") != source_hash or abc_sha256 != source_hash
                        or cover.get("abcSha256") != graph_hash or cover.get("scoreAbc") != actual_abc
                        or cover.get("instrumentalOnlyVerified") is not True or cover.get("melodyPreserved") is not True):
                    raise ValueError("Mupu cover provenance mismatch")
            else:
                if not isinstance(abc, str):
                    raise ValueError("Mupu audit requires an inline ABC score")
                graph_hash = hashlib.sha256(abc.encode("utf-8")).hexdigest()
        elif actual_abc is not None or cover_receipt is not None:
            raise ValueError("Mupu cover requires the executed prompt graph")
        if abc_sha256 and (not isinstance(abc_sha256, str) or not re.fullmatch(r"[0-9a-f]{64}", abc_sha256)):
            raise ValueError("Mupu expected score hash is invalid")
        # Installed at <root>/ComfyUI/custom_nodes/ComfyUI-Mupu-YuE2-Audit/__init__.py.
        directory = Path(__file__).resolve().parents[3] / "mupu-jobs" / job_id
        input_file = directory / "input.json"
        if cover is not None:
            abc_hash = graph_hash
        elif input_file.exists():
            job = json.loads(input_file.read_text(encoding="utf-8"))
            if job.get("id") != job_id:
                raise ValueError("Mupu audit input identity mismatch")
            abc = job.get("scoreAbc")
            if not isinstance(abc, str):
                raise ValueError("Missing Mupu score")
            abc_hash = hashlib.sha256(abc.encode("utf-8")).hexdigest()
            if abc_hash != job.get("abcSha256") or graph_hash is not None and abc_hash != graph_hash:
                raise ValueError("Mupu audit score hash mismatch")
        else:
            if not graph_hash or not abc_sha256:
                raise ValueError("Mupu audit requires a verified inline score")
            abc_hash = graph_hash
        if cover is None and abc_sha256 and abc_hash != abc_sha256:
            raise ValueError("Mupu expected and executed score hashes disagree")
        metadata = conditioning[0][1]
        truncated = metadata.get("yue2_truncated")
        frames = metadata.get("yue2_frames")
        if type(truncated) is not bool or type(frames) is not int or frames <= 0:
            raise ValueError("Native YuE2 completion metadata is unavailable")
        if not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or abs(seconds - frames / 25) > 1e-7:
            raise ValueError("Native YuE2 frame count and seconds disagree")
        report = {"id": job_id, "abcSha256": abc_hash, "truncated": truncated,
                  "frames": frames, "durationSeconds": frames / 25, "checkedAt": time.time()}
        if cover is None and input_file.exists():
            destination = directory / "generation-audit.json"
            temporary = directory / (".generation-audit-" + uuid.uuid4().hex + ".tmp")
            with temporary.open("x", encoding="utf-8") as handle:
                json.dump(report, handle, ensure_ascii=False, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, destination)
        return {"ui": {"text": [json.dumps(report)]}}

    def record_text(self, conditioning, seconds, job_id, prompt, unique_id, input_kind, plan_json,
                    plan_sha256, score_sha256, generated_abc, actual_abc, instrumental_receipt):
        """Audit model-written planning and official instrumental transfer, with no input-file lookup."""
        if (input_kind != "picture-structure" or not isinstance(prompt, dict)
                or not all(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) for value in (plan_sha256, score_sha256))
                or not isinstance(plan_json, str) or len(plan_json.encode("utf-8")) > 262144
                or hashlib.sha256(plan_json.encode("utf-8")).hexdigest() != plan_sha256):
            raise ValueError("Invalid text-plan identity")
        plan = json.loads(plan_json)
        if not isinstance(plan, dict) or "revision" in plan:
            raise ValueError("Text plan cannot contain a source revision")
        inputs = prompt.get(str(unique_id), {}).get("inputs", {})
        for name, value in {"job_id": job_id, "input_kind": input_kind, "plan_json": plan_json,
                            "plan_sha256": plan_sha256, "score_sha256": score_sha256}.items():
            if inputs.get(name) != value:
                raise ValueError("Text audit identity differs from executed graph")
        link = inputs.get("conditioning")
        if not isinstance(link, list) or len(link) != 2 or link[1] != 0 or inputs.get("seconds") != [link[0], 1]:
            raise ValueError("Invalid native generation link")
        generator = prompt.get(str(link[0]), {})
        gen = generator.get("inputs", {})
        converted_link = gen.get("abc")
        raw_link = inputs.get("generated_abc")
        if (generator.get("class_type") != "YuE2GenerateMusic" or gen.get("mode") != "full"
                or not isinstance(converted_link, list) or len(converted_link) != 2 or converted_link[1] != 0
                or not isinstance(raw_link, list) or len(raw_link) != 2 or raw_link[1] != 0
                or inputs.get("actual_abc") != converted_link or inputs.get("instrumental_receipt") != [converted_link[0], 2]
                or gen.get("lyrics") != [converted_link[0], 1]):
            raise ValueError("Text route requires generated instrumental score and its own section tags")
        converter = prompt.get(str(converted_link[0]), {})
        planner = prompt.get(str(raw_link[0]), {})
        planning = planner.get("inputs", {})
        style = gen.get("style")
        if (converter.get("class_type") != "YuE2InstrumentalScore" or converter.get("inputs", {}).get("abc") != raw_link
                or planner.get("class_type") != "YuE2GenerateABC" or planning.get("mode") != "full" or planning.get("lyrics") != ""
                or planning.get("clip") != gen.get("clip") or planning.get("seed") != gen.get("seed") or planning.get("style") != style
                or not isinstance(style, str) or not re.match(r"^instrumental\b", style.strip(), re.I)
                or not all(term in style.lower() for term in ("no vocals", "no singing", "no choir", "no spoken words"))):
            raise ValueError("Text route must use native model planning and instrumental conditioning")
        if any(re.search(r"LoadAudio|SheetSage|Cover|ReferenceTimbreAudio", str(node.get("class_type", "")), re.I)
               for node in prompt.values() if isinstance(node, dict)):
            raise ValueError("Text route cannot consume audio references")
        if not all(isinstance(value, str) and 0 < len(value.encode("utf-8")) <= 262144 and re.search(r"^X:", value, re.M)
                   for value in (generated_abc, actual_abc)) or re.search(r"^w:", actual_abc, re.I | re.M):
            raise ValueError("Invalid generated or instrumental score")
        if not isinstance(instrumental_receipt, str) or len(instrumental_receipt.encode("utf-8")) > 524288:
            raise ValueError("Invalid instrumental transfer receipt")
        transfer = json.loads(instrumental_receipt)
        generated_hash = hashlib.sha256(generated_abc.encode("utf-8")).hexdigest()
        abc_hash = hashlib.sha256(actual_abc.encode("utf-8")).hexdigest()
        lyrics = "\n\n".join("[" + line[2:].title() + "]" for line in actual_abc.splitlines() if line.startswith("% "))
        if (not isinstance(transfer, dict) or transfer.get("source_abc_sha256") != generated_hash
                or transfer.get("instrumental_abc_sha256") != abc_hash or transfer.get("structure_only_lyrics") != lyrics
                or type(transfer.get("vocal_notes_after")) is not int or transfer["vocal_notes_after"] != 0
                or type(transfer.get("output_ins_notes")) is not int or transfer["output_ins_notes"] <= 0
                or transfer.get("vocal_pitch_onset_duration_preserved") is not True
                or transfer.get("meter_and_tempo_preserved") is not True or transfer.get("chords") != "preserved"):
            raise ValueError("Generated instrumental transfer did not verify")
        metadata = conditioning[0][1]
        truncated, frames = metadata.get("yue2_truncated"), metadata.get("yue2_frames")
        if (type(truncated) is not bool or type(frames) is not int or frames <= 0
                or not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or abs(seconds - frames / 25) > 1e-7):
            raise ValueError("Native YuE2 completion metadata is unavailable or inconsistent")
        report = {"id": job_id, "inputKind": input_kind, "planSha256": plan_sha256, "scoreSha256": score_sha256,
                  "generatedAbcSha256": generated_hash, "abcSha256": abc_hash, "generatedScoreAbc": generated_abc, "scoreAbc": actual_abc,
                  "instrumentalOnlyVerified": True, "audioReferenceConsumed": False, "truncated": truncated,
                  "frames": frames, "durationSeconds": frames / 25, "musicalCompletionVerified": False, "checkedAt": time.time()}
        return {"ui": {"text": [json.dumps(report)]}}


NODE_CLASS_MAPPINGS = {"MupuYuE2Audit": MupuYuE2Audit}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuYuE2Audit": "幕谱 YuE2 自然结束检查"}
