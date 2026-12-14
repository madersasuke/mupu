"""No weights/GPU needed: test per-task isolation and exact wrapper transport."""
import importlib.util
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("mupu_ace_picture", Path(__file__).with_name("ace-picture-control-node.py"))
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class ACEStep15:
    pass


class Patcher:
    def __init__(self, base=None, options=None):
        self.model = base or ACEStep15()
        self.model_options = options or {}

    def clone(self):
        return Patcher(self.model, dict(self.model_options))

    def set_model_unet_function_wrapper(self, wrapper):
        self.model_options["model_function_wrapper"] = wrapper


class PictureControlTests(unittest.TestCase):
    def setUp(self):
        base = ModuleType("comfy.model_base")
        base.ACEStep15 = ACEStep15
        self.modules = patch.dict(sys.modules, {"comfy": ModuleType("comfy"), "comfy.model_base": base})
        self.modules.start()
        self.addCleanup(self.modules.stop)

    def args(self, branch=0):
        return {"input": SimpleNamespace(shape=(2, 64, 1521)), "timestep": object(),
                "c": {"refer_audio": SimpleNamespace(shape=(2, 64, 1521)),
                      "is_covers": True, "c_crossattn": object(), "lyric_embed": object(),
                      "replace_with_null_embeds": branch == 1, "transformer_options": {"marker": 3}},
                "cond_or_uncond": [branch]}

    def test_only_cloned_patcher_is_changed_and_both_cfg_branches_use_raw_source(self):
        original = Patcher(options={"other": object()})
        first, = module.MupuAcePictureControl().patch(original)
        second, = module.MupuAcePictureControl().patch(original)
        self.assertIsNot(first, original)
        self.assertIs(first.model, original.model)
        self.assertNotIn("model_function_wrapper", original.model_options)
        wrapper = first.model_options["model_function_wrapper"]
        self.assertIsNot(wrapper, second.model_options["model_function_wrapper"])
        for branch in (0, 1):
            args = self.args(branch)
            original_condition = dict(args["c"])
            seen = {}
            result = wrapper(lambda x, t, **c: seen.update(input=x, timestep=t, **c) or "done", args)
            self.assertEqual(result, "done")
            self.assertIs(seen["is_covers"], False)
            self.assertEqual(args["c"], original_condition)
            for key in ("refer_audio", "c_crossattn", "lyric_embed", "transformer_options"):
                self.assertIs(seen[key], args["c"][key])
            self.assertEqual(seen["replace_with_null_embeds"], branch == 1)
            self.assertIs(seen["input"], args["input"])
            self.assertIs(seen["timestep"], args["timestep"])

    def test_prior_wrapper_is_preserved_and_cannot_reenable_fsq(self):
        calls = []
        def prior(fn, args):
            calls.append(args["cond_or_uncond"])
            c = dict(args["c"], is_covers=True, prior_marker="preserved")
            return fn(args["input"], args["timestep"], **c)
        model = Patcher(options={"model_function_wrapper": prior})
        patched, = module.MupuAcePictureControl().patch(model)
        seen = patched.model_options["model_function_wrapper"](lambda x, t, **c: c, self.args(1))
        self.assertEqual(calls, [[1]])
        self.assertEqual(seen["prior_marker"], "preserved")
        self.assertIs(seen["is_covers"], False)
        self.assertIs(model.model_options["model_function_wrapper"], prior)

    def test_missing_mismatched_or_generated_code_source_rejected_before_model_call(self):
        for change in ({"refer_audio": None}, {"refer_audio": SimpleNamespace(shape=(2, 64, 700))}, {"audio_codes": object()}):
            args = self.args()
            args["c"].update(change)
            with self.assertRaises(ValueError):
                module._RawSourceWrapper()(lambda *a, **k: self.fail("must not call model"), args)

    def test_non_ace_models_rejected(self):
        with self.assertRaises(ValueError):
            module.MupuAcePictureControl().patch(Patcher(base=object()))

    def test_existing_wrapper_lifecycle_is_retained(self):
        events = []
        class Prior:
            def to(self, device):
                events.append(("to", device))
                return self
            def models(self):
                return ["previous-model"]
            def cleanup(self, **kwargs):
                events.append(("cleanup", kwargs))
        wrapped = module._RawSourceWrapper(Prior())
        moved = wrapped.to("cpu")
        self.assertIsNot(moved, wrapped)
        self.assertEqual(moved.models(), ["previous-model"])
        moved.cleanup(tag="finished")
        self.assertEqual(events, [("to", "cpu"), ("cleanup", {"tag": "finished"})])


if __name__ == "__main__":
    unittest.main()
