"""Native ACE 1.5 prompt-only sampling with velocity-space APG.

Uses the independently verified prompt-only worker path. This module does not
install itself, patch model forward methods, or load reference audio. Timeline
instructions remain soft text requests, not timestamp controls.
"""
import hashlib
import json
import math


def _official_sigmas(steps, shift):
    import torch

    t = torch.linspace(1.0, 0.0, steps + 1, dtype=torch.float32)
    return shift * t / (1.0 + (shift - 1.0) * t)


def _make_velocity_cfg(audit):
    import torch
    import torch.nn.functional as F

    running = None
    previous_sigma = None

    def cfg(args):
        nonlocal running, previous_sigma
        sigma = args["sigma"].reshape(-1)
        if not torch.isfinite(sigma).all() or not (sigma > 0).all() or not torch.all(sigma == sigma[0]):
            raise ValueError("ACE APG requires one finite positive Euler sigma per batch")
        current = float(sigma[0])
        if previous_sigma is not None and current > previous_sigma:
            running = None
        previous_sigma = current
        if args["cond_scale"] <= 1:
            return args["cond"]
        # Comfy supplies x-x0 = sigma*v, and expects that same representation back.
        scale = sigma[0].to(args["cond"])
        cond, uncond = args["cond"] / scale, args["uncond"] / scale
        if cond.ndim != 3 or cond.shape[1] != 64:
            raise ValueError("Expected native ACE B64T velocities")
        diff = cond - uncond
        running = diff if running is None else diff - .75 * running
        norm = running.norm(p=2, dim=2, keepdim=True)
        update = running * torch.minimum(torch.ones_like(running), 2.5 / norm)
        # Official XL-SFT passes dims=[1] on BTC: native B64T uses TIME dim=2.
        # Its projection uses float64, eta=0; momentum=-.75, threshold=2.5.
        direction = F.normalize(cond.double(), dim=2)
        parallel = (update.double() * direction).sum(dim=2, keepdim=True) * direction
        orthogonal = (update.double() - parallel).to(update.dtype)
        guided = cond + (args["cond_scale"] - 1) * orthogonal
        audit["apgCalls"] += 1
        return guided * scale

    return cfg


def _conditioning_codes(conditioning):
    if not isinstance(conditioning, (list, tuple)) or len(conditioning) != 1:
        raise ValueError("Use one native ACE text conditioning with generated LM audio codes")
    metadata = conditioning[0][1]
    if "reference_audio_timbre_latents" in metadata:
        raise ValueError("Prompt-only ACE must not contain reference audio, including silence-reference metadata")
    codes = metadata.get("audio_codes")
    if not isinstance(codes, list) or len(codes) != 1 or not isinstance(codes[0], list) or not codes[0]:
        raise ValueError("Enable generate_audio_codes on the ACE text encoder")
    # Native ACE LM's audio vocabulary is [151669,215669), returned with the offset removed.
    if not all(isinstance(code, int) and not isinstance(code, bool) and 0 <= code < 64000 for code in codes[0]):
        raise ValueError("Invalid native ACE audio codes")
    return codes


class MupuAcePromptSampler:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "model": ("MODEL",),
            "positive": ("CONDITIONING",),
            "negative": ("CONDITIONING",),
            "latent_image": ("LATENT",),
            "seed": ("INT", {"default": 0, "min": 0, "max": 0xffffffffffffffff, "control_after_generate": True}),
            "steps": ("INT", {"default": 50, "min": 1, "max": 200}),
            "cfg": ("FLOAT", {"default": 7., "min": 1., "max": 15., "step": .1}),
            "shift": ("FLOAT", {"default": 3., "min": .1, "max": 10., "step": .1}),
        }}

    RETURN_TYPES = ("LATENT",)
    FUNCTION = "sample"
    CATEGORY = "Mupu/Audio"
    DESCRIPTION = "Prompt-only native ACE 1.5: generated LM codes, full-noise Euler, velocity APG; no audio reference."

    def sample(self, model, positive, negative, latent_image, seed, steps=50, cfg=7., shift=3.):
        import torch
        import comfy.sample
        import comfy.samplers
        import comfy.utils
        from comfy.model_base import ACEStep15

        if not isinstance(model.model, ACEStep15):
            raise ValueError("MupuAcePromptSampler requires the native ACE-Step 1.5 model")
        if isinstance(steps, bool) or not isinstance(steps, int) or not 1 <= steps <= 200:
            raise ValueError("steps must be an integer in 1..200")
        if not math.isfinite(cfg) or not 1 <= cfg <= 15 or not math.isfinite(shift) or not .1 <= shift <= 10:
            raise ValueError("Invalid CFG or timestep shift")
        if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= 0xffffffffffffffff:
            raise ValueError("Invalid seed")
        if getattr(model.get_model_object("model_sampling"), "multiplier", None) != 1:
            raise ValueError("Native ACE flow multiplier=1 is required")
        options = model.model_options
        if any(options.get(key) for key in ("model_function_wrapper", "sampler_cfg_function",
                                            "sampler_pre_cfg_function", "sampler_post_cfg_function")):
            raise ValueError("Start from a native model without other source/guidance wrappers")
        if any(key in model.object_patches for key in ("diffusion_model", "diffusion_model.forward", "diffusion_model.prepare_condition")):
            raise ValueError("A source-conditioned diffusion forward override is not allowed")
        codes = _conditioning_codes(positive)
        if _conditioning_codes(negative) != codes:
            raise ValueError("Positive and negative branches must preserve the same LM codes")
        if torch.count_nonzero(negative[0][0]) != 0:
            raise ValueError("Use ConditioningZeroOut on positive for native learned-null negative conditioning")
        latent = latent_image.get("samples")
        if not torch.is_tensor(latent) or latent.ndim != 3 or latent.shape[1] != 64 or min(latent.shape) < 1:
            raise ValueError("Use EmptyAceStep1.5LatentAudio (B64T)")
        if not torch.isfinite(latent).all() or torch.count_nonzero(latent) != 0 or "noise_mask" in latent_image:
            raise ValueError("Prompt-only ACE requires an empty, unmasked latent; no encoded source audio")
        if len(codes[0]) * 5 < latent.shape[-1]:
            raise ValueError("LM audio codes do not cover the target duration")

        audit = {"audioReferenceConsumed": False, "hardTimingControl": False,
                 "codeCount": len(codes[0]), "audioCodesSource": "text-conditioning",
                 "audioCodesSha256": hashlib.sha256(json.dumps(codes, separators=(',', ':')).encode()).hexdigest(),
                 "negativePreservesSameCodes": True, "nativeForwardUnchanged": True,
                 "apgCalls": 0, "seed": seed, "steps": steps, "cfg": cfg, "shift": shift,
                 "sampler": "euler", "schedule": "shifted linear", "fullNoise": True,
                 "guidance": "velocity APG", "momentum": -.75, "eta": 0., "normThreshold": 2.5,
                 "officialPipelineReplica": False}
        patched = model.clone()
        patched.set_model_sampler_cfg_function(_make_velocity_cfg(audit), disable_cfg1_optimization=True)
        sigmas = _official_sigmas(steps, shift)
        noise = comfy.sample.prepare_noise(latent, seed)
        progress = comfy.utils.ProgressBar(steps)

        def callback(step, x0, x, total):
            progress.update_absolute(step + 1, total)

        with torch.inference_mode():
            samples = comfy.sample.sample_custom(patched, noise, cfg, comfy.samplers.sampler_object("euler"),
                sigmas, positive, negative, latent, callback=callback, seed=seed)
        if audit["apgCalls"] != (steps if cfg > 1 else 0):
            raise RuntimeError("Unexpected APG call count for the Euler schedule")
        result = dict(latent_image)
        result["samples"] = samples
        return {"ui": {"text": [json.dumps(audit, sort_keys=True)]}, "result": (result,)}


class MupuAceStructuralCover(MupuAcePromptSampler):
    """Encode the real preview into native FSQ composition codes only.

    Comfy's ReferenceTimbreAudio feeds the source to both the semantic encoder
    and global acoustic encoder. Instead derive codes before sampling, then
    let native ACEStep15 use its neutral silence timbre context. No raw source
    is used to initialize diffusion. FSQ still carries some acoustic content.
    """
    @classmethod
    def INPUT_TYPES(cls):
        schema = super().INPUT_TYPES()
        schema["required"]["source_latent"] = ("LATENT",)
        return schema

    DESCRIPTION = "Use preview FSQ composition codes, full noise and text style; no raw/global timbre reference."

    def sample(self, model, positive, negative, latent_image, source_latent, seed, steps=50, cfg=7., shift=3.):
        import torch
        import comfy.model_management
        from comfy.model_base import ACEStep15

        if not isinstance(model.model, ACEStep15):
            raise ValueError("Structural cover requires native ACE-Step 1.5")
        for branch in (positive, negative):
            if not isinstance(branch, (list, tuple)) or len(branch) != 1:
                raise ValueError("Use one native ACE conditioning per branch")
            if "reference_audio_timbre_latents" in branch[0][1] or branch[0][1].get("audio_codes") is not None:
                raise ValueError("Structural cover must not consume timbre references or LM-generated codes")
        source = source_latent.get("samples")
        target = latent_image.get("samples")
        if not torch.is_tensor(source) or source.ndim != 3 or source.shape[0] != 1 or source.shape[1] != 64:
            raise ValueError("Preview needs one complete native ACE 25 Hz source latent")
        if not torch.is_tensor(target) or target.ndim != 3 or tuple(source.shape[:2]) != tuple(target.shape[:2]):
            raise ValueError("Preview and output latent formats disagree")
        if abs(source.shape[-1] - target.shape[-1]) > 2 or not torch.isfinite(source).all():
            raise ValueError("Preview must cover the complete target duration")
        if torch.count_nonzero(target) != 0 or "noise_mask" in latent_image:
            raise ValueError("Structural cover starts from a new empty latent")
        source_sha = hashlib.sha256(source.detach().float().cpu().contiguous().numpy().tobytes()).hexdigest()
        comfy.model_management.load_models_gpu([model])
        diffusion = model.model.diffusion_model
        with torch.inference_mode():
            _, indices = diffusion.tokenizer.tokenize(source.to(device=model.load_device, dtype=diffusion.dtype).movedim(-1, -2))
            codes = indices.squeeze(-1).long().cpu().tolist()
        # This reuses native ACE conditioning and the already verified APG
        # sampler. Its source checks reject raw/global audio metadata and zeros.
        def with_codes(branch):
            tensor, metadata = branch[0]
            return [[tensor, dict(metadata, audio_codes=codes)]]
        output = super().sample(model, with_codes(positive), with_codes(negative), latent_image, seed, steps, cfg, shift)
        audit = json.loads(output["ui"]["text"][0])
        audit.update(audioReferenceConsumed=True, audioCodesSource="source-audio-fsq",
                     sourceLatentSha256=source_sha, sourceFrames=source.shape[-1],
                     sourceInitialized=False, timbreReferenceConsumed=False,
                     partialSourceTimbreMayRemain=True)
        output["ui"]["text"] = [json.dumps(audit, sort_keys=True)]
        return output


NODE_CLASS_MAPPINGS = {"MupuAcePromptSampler": MupuAcePromptSampler, "MupuAceStructuralCover": MupuAceStructuralCover}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuAcePromptSampler": "幕谱 ACE 纯提示词采样", "MupuAceStructuralCover": "幕谱 ACE 预演结构重配器"}
