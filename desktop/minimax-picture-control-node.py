"""Per-task MiniMax Music 3 minimum EOS window. No shared model mutation.

The pinned native loop skips its first sampled frame, then commits one frame
behind sampling. Only C0 EOS eligibility changes; RVQ and decoding stay native.
An EOS is evidence of AR completion, not proof of a natural musical cadence.
"""
import ast
import hashlib
import inspect
import json
import math
import textwrap


NATIVE_GENERATE_SHA256 = "cd85e79620c60e6d7f7b81a6487614de2c48f44a3f9a02980fc1e11ec5b2ac1c"
FPS = 25


def _frames(min_duration, max_duration):
    if (isinstance(min_duration, bool) or isinstance(max_duration, bool)
            or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in (min_duration, max_duration))
            or not 0 < min_duration <= max_duration <= 300):
        raise ValueError("MiniMax picture duration window must be finite, positive and at most 300 seconds")
    minimum = max(1, math.ceil(min_duration * FPS - 1e-8))
    maximum = math.floor(max_duration * FPS + 1e-8)
    if minimum >= maximum:
        raise ValueError("MiniMax picture duration window needs room for natural EOS")
    return minimum, maximum


def _verify_native_loop(generate):
    tree = ast.parse(textwrap.dedent(inspect.getsource(generate)))
    digest = hashlib.sha256(ast.dump(tree.body[0], include_attributes=False).encode()).hexdigest()
    if digest != NATIVE_GENERATE_SHA256:
        raise RuntimeError("MINIMAX_NATIVE_LOOP_CHANGED: validate the installed Comfy AR loop before generation")


class _TaskAR:
    """A read-through owner for native generate(self), never a model patch."""
    def __init__(self, base, ar_module, min_frames):
        self._base = base
        self._ar = ar_module
        self.min_frames = min_frames
        self.calls = 0
        self.last_code = None
        self.last_stop_token = None
        self.sample_tail = []

    def __getattr__(self, name):
        return getattr(self._base, name)

    @property
    def committed_frames(self):
        # Before sampling call j (zero based), native generate has committed
        # max(0,j-1) frames. Call 0 is its deliberately discarded warmup frame.
        return max(0, self.calls - 1)

    def _sample_non_eos(self, hidden, cfg_scale, top_k, generator):
        model = self._base.model
        if model.pruned_lm_head:
            # Pruned C0 head: [EOS, 16384 acoustic codes]. Remove EOS before
            # either top-k operation, including top_k=1; no all-inf fallback.
            logits = model.lm_head_pruned(hidden).float()[:, 1:]
            offset, stop_token = 1, 0
        else:
            offset = self._ar.AUDIO_CODE_OFFSET
            stop_token = self._ar.SPECIAL_TOKEN_IDS["<|audio_end|>"]
            logits = model.lm_head(hidden).float()[:, offset:offset + self._ar.C0_VOCAB_SIZE]
        k = min(top_k, logits.shape[-1])
        guided = self._base._guided_c0(logits, cfg_scale, k)
        code = self._ar.sample_topk(guided, k, generator)
        return code, code + offset, stop_token

    def _sample_c0(self, hidden, cfg_scale, top_k, generator, vocab_mask):
        committed = self.committed_frames
        eos_allowed = committed >= self.min_frames
        if not eos_allowed:
            result = self._sample_non_eos(hidden, cfg_scale, top_k, generator)
        else:
            result = self._base._sample_c0(hidden, cfg_scale, top_k, generator, vocab_mask)
        self.calls += 1
        # Freeze the scalar BEFORE native depth/feedback and malloc_graph_end.
        # A Python reference to a GPU tensor does not protect its storage from
        # Comfy's malloc-graph reuse. The native loop also freezes its pending
        # token into a separate CPU buffer before those later operations.
        # This immediate sync is intentional: correctness precedes optimizing
        # the extra one-scalar transfer. Never read that GPU reference later.
        self.last_code = int(result[1].item())
        self.last_stop_token = int(result[2])
        self.sample_tail.append({
            "call": self.calls, "committedFrames": committed,
            "eosAllowed": eos_allowed, "token": self.last_code,
            "stopToken": self.last_stop_token,
        })
        self.sample_tail = self.sample_tail[-8:]
        return result

    def diagnostics(self, actual_frames, max_frames):
        return {
            "actualFrames": actual_frames, "minFrames": self.min_frames,
            "maxFrames": max_frames, "sampleCalls": self.calls,
            "lastToken": self.last_code, "stopToken": self.last_stop_token,
            "tokenSnapshot": "immediate-cpu-scalar", "sampleTail": self.sample_tail,
        }

    def outcome(self, actual_frames, max_frames):
        def fail(code):
            raise RuntimeError(code + " " + json.dumps(self.diagnostics(actual_frames, max_frames), separators=(",", ":")))
        if self.last_code is None:
            fail("MINIMAX_NO_SAMPLE_RECEIPT")
        stopped_by_eos = self.last_code == self.last_stop_token
        reason = "eos" if stopped_by_eos else "limit"
        if actual_frames < self.min_frames or actual_frames > max_frames:
            fail("MINIMAX_FRAME_WINDOW_VIOLATION")
        # Under the pinned loop, an EOS frame is not appended. An EOS return
        # can therefore contain at most max_frames-1 committed audio frames.
        if stopped_by_eos and actual_frames >= max_frames:
            fail("MINIMAX_STOP_RECEIPT_INCONSISTENT")
        if not stopped_by_eos and actual_frames != max_frames:
            fail("MINIMAX_STOP_RECEIPT_INCONSISTENT")
        return reason


class MupuMiniMaxMusic3PictureEncode:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "clip": ("CLIP",),
            "caption": ("STRING", {"multiline": True}),
            "lyrics": ("STRING", {"multiline": True}),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff}),
            "min_duration": ("FLOAT", {"default": 59, "min": 0.04, "max": 300, "step": 0.04}),
            "max_duration": ("FLOAT", {"default": 62, "min": 0.08, "max": 300, "step": 0.04}),
            "cfg_scale": ("FLOAT", {"default": 1.7, "min": 0.0, "max": 100.0}),
            "top_k": ("INT", {"default": 50, "min": 1, "max": 16384}),
        }, "optional": {"job_id": ("STRING", {"default": ""}),
                         "limit_policy": (["error", "candidate"], {"default": "error"})}}

    RETURN_TYPES = ("CONDITIONING", "FLOAT", "STRING")
    RETURN_NAMES = ("conditioning", "seconds", "audit")
    FUNCTION = "encode"
    OUTPUT_NODE = True
    CATEGORY = "Mupu/Audio"

    def encode(self, clip, caption, lyrics, seed, min_duration, max_duration, cfg_scale, top_k, job_id="", limit_policy="error"):
        import torch
        import comfy.model_management as mm
        import comfy.ldm.minimax_music.ar as ar
        from comfy.text_encoders.minimax_music import MiniMaxMusic3TEModel

        min_frames, max_frames = _frames(min_duration, max_duration)
        if limit_policy not in ("error", "candidate"):
            raise ValueError("Unknown MiniMax duration-limit policy")
        if not isinstance(clip.cond_stage_model, MiniMaxMusic3TEModel):
            raise ValueError("MiniMax picture control requires the native MiniMax Music 3 CLIP")
        if clip.use_clip_schedule or clip.patcher.forced_hooks is not None or clip.layer_idx is not None:
            raise ValueError("MiniMax picture control does not accept scheduled or layer-modified CLIP")
        if (not isinstance(seed, int) or isinstance(seed, bool) or not 0 <= seed < 2 ** 64
                or not isinstance(top_k, int) or isinstance(top_k, bool) or not 1 <= top_k <= ar.C0_VOCAB_SIZE
                or not isinstance(cfg_scale, (int, float)) or not math.isfinite(cfg_scale) or not 0 <= cfg_scale <= 100):
            raise ValueError("MiniMax picture sampling parameters are invalid")
        if not isinstance(caption, str) or not caption.strip() or not isinstance(lyrics, str):
            raise ValueError("MiniMax picture caption and instrumental section tags are required")
        # Keep lyric contents non-singable. Native normalization accepts tags;
        # caption instructions are separate and cannot become lyric body text.
        import re
        if not re.fullmatch(r"\s*(?:\[(?:Intro|Instrumental|Solo|Bridge|Outro|Break|Interlude)\]\s*)+", lyrics, re.I):
            raise ValueError("MiniMax picture lyrics may contain instrumental section tags only")
        _verify_native_loop(ar.MiniMaxMusic3AR.generate)
        tokens = clip.tokenize(caption, lyrics=lyrics, seed=seed, max_audio_frames=max_frames, cfg_scale=cfg_scale, top_k=top_k)
        task_clip = clip.clone()
        task_clip.load_model(tokens)
        device = task_clip.patcher.load_device
        base = task_clip.cond_stage_model
        task = _TaskAR(base, ar, min_frames)
        token_ids = [token for token, _ in tokens["minimax_music3"][0]]
        input_ids = torch.tensor([token_ids], dtype=torch.long)
        # Neither base.generate nor base._sample_c0 nor a module function is
        # replaced. Only this call's `self` resolves to the task-local proxy.
        with mm.cuda_device_context(device), torch.inference_mode():
            hidden = ar.MiniMaxMusic3AR.generate(task, input_ids, seed, max_frames, device, cfg_scale, top_k)
        actual = int(hidden.shape[0])
        reason = task.outcome(actual, max_frames)
        audit = {
            "type": "mupu-minimax-picture-control", "version": 1,
            "jobId": job_id, "seed": seed, "actualFrames": actual,
            "minFrames": min_frames, "maxFrames": max_frames,
            "stopReason": reason, "seconds": actual / FPS,
            "limitPolicy": limit_policy, "requiresEndingReview": reason != "eos",
            "captionSHA": hashlib.sha256(caption.encode()).hexdigest(),
            "lyricsSHA": hashlib.sha256(lyrics.encode()).hexdigest(),
            "nativeGenerateSHA": NATIVE_GENERATE_SHA256,
            "samplingDiagnostics": task.diagnostics(actual, max_frames),
            "musicalEndingVerified": False,
        }
        audit_json = json.dumps(audit, ensure_ascii=False, separators=(",", ":"))
        if reason != "eos" and limit_policy == "error":
            # Comfy records this exact audit in history.status.messages.
            # Retain the original strict contract for frozen old clients.
            raise RuntimeError("MINIMAX_DURATION_LIMIT_WITHOUT_EOS " + audit_json)
        # Native generation normally returns at its frame cap. Export its real
        # conditioning under the opt-in policy; the client checks the waveform
        # ending before adoption and never labels this as a natural EOS.
        cond = hidden.unsqueeze(0)
        info = {"pooled_output": None, "conditioning_scale": torch.ones((cond.shape[0], 1, 1), device=cond.device, dtype=cond.dtype)}
        task_clip.add_hooks_to_dict(info)
        return {"ui": {"text": [audit_json]}, "result": ([[cond, info]], actual / FPS, audit_json)}


NODE_CLASS_MAPPINGS = {"MupuMiniMaxMusic3PictureEncode": MupuMiniMaxMusic3PictureEncode}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuMiniMaxMusic3PictureEncode": "幕谱 MiniMax 画面时长与结束检查"}
