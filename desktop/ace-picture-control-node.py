"""Task-local ACE 1.5 raw-source conditioning, matching upstream cover-nofsq.

Keep the native Set Reference Audio on both CFG branches. This node changes
only which source representation reaches the DiT context; it does not change
sampling, edit global model methods, or promise exact musical reproduction.
"""


class _RawSourceWrapper:
    def __init__(self, previous=None):
        self.previous = previous

    def __call__(self, apply_model, args):
        def apply_with_raw_source(input, timestep, **conditioning):
            source = conditioning.get("refer_audio")
            shape = getattr(source, "shape", ())
            input_shape = getattr(input, "shape", ())
            if len(shape) != 3 or shape[1] != 64 or tuple(shape) != tuple(input_shape):
                raise ValueError("ACE picture control requires the full matching source audio latent on both CFG branches")
            if conditioning.get("audio_codes") is not None:
                raise ValueError("ACE picture control requires source WAV latents, not generated audio codes")
            forwarded = dict(conditioning)
            # Native Comfy ACE uses this branch for raw 25 Hz reference latents.
            # Python False is required: prepare_condition checks `is False`.
            forwarded["is_covers"] = False
            return apply_model(input, timestep, **forwarded)

        if self.previous is not None:
            return self.previous(apply_with_raw_source, args)
        return apply_with_raw_source(args["input"], args["timestep"], **args["c"])

    def to(self, device):
        if self.previous is None or not hasattr(self.previous, "to"):
            return self
        # Preserve a prior wrapper's device migration without editing our clone.
        return _RawSourceWrapper(self.previous.to(device))

    def models(self):
        if self.previous is not None and hasattr(self.previous, "models"):
            return self.previous.models()
        return []

    def cleanup(self, **kwargs):
        if self.previous is not None and hasattr(self.previous, "cleanup"):
            return self.previous.cleanup(**kwargs)


class MupuAcePictureControl:
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"model": ("MODEL",)}}

    RETURN_TYPES = ("MODEL",)
    FUNCTION = "patch"
    CATEGORY = "Mupu/Audio"
    DESCRIPTION = "Use the complete source draft as ACE 1.5 raw latent context (cover-nofsq)."

    def patch(self, model):
        from comfy.model_base import ACEStep15

        if not isinstance(model.model, ACEStep15):
            raise ValueError("ACE picture control supports native ACE-Step 1.5 models only")
        patched = model.clone()
        previous = patched.model_options.get("model_function_wrapper")
        patched.set_model_unet_function_wrapper(_RawSourceWrapper(previous))
        return (patched,)


NODE_CLASS_MAPPINGS = {"MupuAcePictureControl": MupuAcePictureControl}
NODE_DISPLAY_NAME_MAPPINGS = {"MupuAcePictureControl": "幕谱 ACE 完整草稿结构控制"}
