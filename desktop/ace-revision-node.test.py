"""CPU-only mask/shape tests: no weights, GPU, service calls or deployment."""
import ast
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType
import unittest
from unittest.mock import patch

import numpy as np


SPEC = importlib.util.spec_from_file_location("mupu_ace_revision", Path(__file__).with_name("ace-revision-node.py"))
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class Tensor:
    """Small CPU tensor adapter for data invariants when PyTorch is not installed."""
    def __init__(self, data):
        self.data = np.asarray(data)
        self.device = "cpu"

    @property
    def shape(self):
        return self.data.shape

    @property
    def ndim(self):
        return self.data.ndim

    def is_floating_point(self):
        return np.issubdtype(self.data.dtype, np.floating)

    def detach(self):
        return self

    def clone(self):
        return Tensor(self.data.copy())

    def expand(self, *shape):
        return Tensor(np.broadcast_to(self.data, tuple(old if new == -1 else new for old, new in zip(self.shape, shape))))

    def all(self):
        return Tensor(self.data.all())

    def item(self):
        return self.data.item()

    def __getitem__(self, key):
        return Tensor(self.data[key])

    def __setitem__(self, key, value):
        self.data[key] = value


def cpu_torch():
    torch = ModuleType("torch")
    torch.float32 = np.float32
    torch.is_tensor = lambda value: isinstance(value, Tensor)
    torch.isfinite = lambda value: Tensor(np.isfinite(value.data))
    torch.zeros = lambda shape, dtype, device: Tensor(np.zeros(shape, dtype=dtype))
    torch.cat = lambda values, dim: Tensor(np.concatenate([value.data for value in values], axis=dim))
    return torch


def native_text_mock():
    """Run the recorded native execute body without importing Comfy or weights."""
    recorded = Path(__file__).parents[1] / "qa-output/music-models-20261024/ace-sources/nodes_ace.py"
    tree = ast.parse(recorded.read_text(encoding="utf-8"))
    native = next(value for value in tree.body if isinstance(value, ast.ClassDef) and value.name == "TextEncodeAceStepAudio15")
    execute = next(value for value in native.body if isinstance(value, ast.FunctionDef) and value.name == "execute")
    native.bases = []
    native.body = [execute]
    class NodeOutput:
        def __init__(self, *values): self.result = values
    io = ModuleType("IO")
    io.NodeOutput = NodeOutput
    scope = {"IO": io}
    exec(compile(ast.Module(body=[native], type_ignores=[]), str(recorded), "exec"), scope)
    cls = scope["TextEncodeAceStepAudio15"]
    schema = {"required": {"clip": ("CLIP",), "keyscale": ("COMBO", {"options": ["C major", "D minor"]}),
                           "bpm": ("INT", {"min": 10, "max": 300})}}
    cls.INPUT_TYPES = classmethod(lambda cls: schema)
    package, module_mock = ModuleType("comfy_extras"), ModuleType("comfy_extras.nodes_ace")
    module_mock.TextEncodeAceStepAudio15 = cls
    package.nodes_ace = module_mock
    return {"comfy_extras": package, "comfy_extras.nodes_ace": module_mock}, schema


class AceRevisionTests(unittest.TestCase):
    def plan(self, seconds=24, ranges=None):
        pcm = int(np.ceil(seconds * 44100))
        frames = pcm * 25 // 44100
        return module.plan_mask(frames, json.dumps(ranges or [{"start": 6, "end": 12}]), seconds)

    def test_exact_range_mask_and_nonofficial_method_are_explicit(self):
        value = self.plan()
        self.assertEqual(value["generationFrameRanges"], [[150, 300]])
        self.assertEqual(value["sourceFrames"], 600)
        self.assertEqual(value["targetFrames"], 600)
        self.assertEqual(value["paddedFrames"], 0)
        self.assertEqual(value["preservedLatentFrames"], 450)
        self.assertFalse(value["officialNativeRepaint"])
        self.assertFalse(value["samplingCompleted"])
        self.assertFalse(value["waveformPreservationVerified"])

    def test_fractional_tail_adds_one_masked_context_frame_not_completed_audio(self):
        value = self.plan(seconds=49.782993)
        self.assertEqual(value["sourceFrames"], 1244)
        self.assertEqual(value["targetFrames"], 1245)
        self.assertEqual(value["paddedFrames"], 1)
        self.assertIn([1244, 1245], value["generationFrameRanges"])
        self.assertEqual(value["paddingMethod"], "repeat-last-source-latent")
        self.assertTrue(value["paddingMaskedForGeneration"])
        self.assertFalse(value["paddingIsCompletedAudio"])
        self.assertGreaterEqual(value["processingSeconds"], value["targetSeconds"])

    def test_outward_rounding_union_and_short_subframe_windows(self):
        value = self.plan(ranges=[{"start": 3.001, "end": 4.002}, {"start": 2, "end": 3.01}, {"start": 6.001, "end": 6.002}])
        self.assertEqual(value["generationFrameRanges"], [[50, 101], [150, 151]])
        self.assertEqual(value["generationFrames"], 52)

    def test_range_roundoff_snaps_but_pcm_ceil_matches_the_runner_exactly(self):
        value = self.plan(ranges=[{"start": 6.000000000000001, "end": 12.000000000000002}])
        self.assertEqual(value["generationFrameRanges"], [[150, 300]])
        value = self.plan(seconds=24.000000000000004)
        self.assertEqual(value["rendered44100Frames"], 1058401)
        self.assertEqual(value["sourceFrames"], 600)
        self.assertEqual(value["targetFrames"], 601)
        self.assertIn([600, 601], value["generationFrameRanges"])

    def test_tail_repair_unions_with_padding_and_never_exceeds_target_frames(self):
        value = self.plan(seconds=49.782993, ranges=[{"start": 46, "end": 49.782993}])
        self.assertEqual(value["generationFrameRanges"], [[1150, 1245]])
        self.assertTrue(value["paddingMaskedForGeneration"])

    def test_only_bounded_numeric_known_fields_are_accepted(self):
        invalid = ["not-json", "{}", "[]", '[{"start":0,"end":true}]', '[{"start":0,"end":NaN}]',
                   '[{"start":0,"end":1,"instruction":"extra"}]', '[{"start":-1,"end":3}]',
                   '[{"start":2,"end":2}]', '[{"start":23,"end":25}]',
                   '"' + "x" * (256 * 1024) + '"']
        for value in invalid:
            with self.subTest(value=value[:60]):
                with self.assertRaises(ValueError):
                    module.plan_mask(600, value, 24)
        with self.assertRaises(ValueError):
            module.plan_mask(600, json.dumps([{"start":10**999,"end":2}]), 24)
        for seconds in [True, -1, 0, 0.99, 600.1, float("nan"), float("inf"), "24"]:
            with self.assertRaises(ValueError):
                module.plan_mask(600, '[{"start":0,"end":1}]', seconds)

    def test_long_target_and_many_ranges_keep_the_full_mask(self):
        ranges = [{"start": i * 5, "end": i * 5 + 1} for i in range(100)]
        result = self.plan(600, ranges)
        self.assertEqual(result["targetFrames"], 15000)
        self.assertEqual(len(result["requestedRanges"]), 100)
        self.assertEqual(result["requestedRanges"][-1]["endFrameExclusive"], 12400)
        self.assertEqual(module.MupuAceRevisionMask.INPUT_TYPES()["required"]["seconds"][1]["max"], 600)

    def test_source_frame_contract_rejects_missing_extra_or_wrong_timeline(self):
        for frames in [0, 599, 601, 4501, True, 600.0]:
            with self.assertRaises(ValueError):
                module.plan_mask(frames, '[{"start":0,"end":1}]', 24)

    def test_tensor_mask_uses_true_one_dimensional_layout_and_preserves_context(self):
        source = Tensor(np.arange(2 * 64 * 600, dtype=np.float32).reshape(2, 64, 600) / 1000)
        original = source.data.copy()
        metadata = object()
        samples = {"samples": source, "type": "audio", "metadata": metadata}
        with patch.dict(sys.modules, {"torch": cpu_torch()}):
            output = module.MupuAceRevisionMask().prepare(samples, '[{"start":6,"end":12}]', 24)
        masked, text = output["result"]
        self.assertEqual(masked["noise_mask"].shape, (2, 1, 600))
        np.testing.assert_array_equal(masked["noise_mask"].data[:, :, 150:300], 1)
        np.testing.assert_array_equal(masked["noise_mask"].data[:, :, :150], 0)
        np.testing.assert_array_equal(masked["noise_mask"].data[:, :, 300:], 0)
        np.testing.assert_array_equal(source.data, original)
        np.testing.assert_array_equal(masked["samples"].data, original)
        self.assertIsNot(masked["samples"], source)
        self.assertNotIn("noise_mask", samples)
        self.assertIs(masked["metadata"], metadata)
        self.assertEqual(output["ui"]["text"], [text])
        self.assertEqual(json.loads(text)["maskShape"], [2, 1, 600])

    def test_padded_context_repeats_last_latent_and_is_always_fully_noised(self):
        source = Tensor(np.arange(64 * 1244, dtype=np.float32).reshape(1, 64, 1244))
        before = source.data.copy()
        with patch.dict(sys.modules, {"torch": cpu_torch()}):
            result = module.MupuAceRevisionMask().prepare({"samples": source}, '[{"start":6,"end":12}]', 49.782993)
        masked, text = result["result"]
        self.assertEqual(masked["samples"].shape, (1, 64, 1245))
        np.testing.assert_array_equal(masked["samples"].data[:, :, :1244], before)
        np.testing.assert_array_equal(masked["samples"].data[:, :, -1], before[:, :, -1])
        np.testing.assert_array_equal(masked["noise_mask"].data[:, :, -1], 1)
        np.testing.assert_array_equal(source.data, before)
        self.assertFalse(json.loads(text)["paddingIsCompletedAudio"])

    def test_malformed_nonfinite_nonfloating_or_preexisting_masked_tensors_are_rejected(self):
        shapes = [(64, 600), (1, 63, 600), (17, 64, 600), (1, 64, 599), (1, 64, 600, 1)]
        values = [{"samples": Tensor(np.zeros(shape, np.float32))} for shape in shapes]
        values.extend([{"samples": Tensor(np.zeros((1,64,600), np.int32))}, {"samples": object()}, {},
                       {"samples": Tensor(np.full((1,64,600), np.nan, np.float32))},
                       {"samples": Tensor(np.zeros((1,64,600), np.float32)), "noise_mask": object()}])
        with patch.dict(sys.modules, {"torch": cpu_torch()}):
            for value in values:
                with self.subTest(value=str(value)[:60]):
                    with self.assertRaises(ValueError):
                        module.MupuAceRevisionMask().prepare(value, '[{"start":6,"end":12}]', 24)

    def test_audit_stays_bounded_at_maximum_ranges(self):
        ranges = [{"start": index * 2, "end": index * 2 + 0.7} for index in range(64)]
        source = Tensor(np.zeros((1,64,4500), np.float32))
        with patch.dict(sys.modules, {"torch": cpu_torch()}):
            result = module.MupuAceRevisionMask().prepare({"samples":source}, json.dumps(ranges), 180)
        text = result["result"][1]
        self.assertLess(len(text.encode("utf-8")), 24 * 1024)
        self.assertEqual(len(json.loads(text)["requestedRanges"]), 64)

    def test_revision_text_reuses_native_schema_without_mutating_its_key_options(self):
        modules, native_schema = native_text_mock()
        original = deepcopy(native_schema)
        with patch.dict(sys.modules, modules):
            schema = module.MupuAceRevisionText.INPUT_TYPES()
        self.assertEqual(schema["required"]["keyscale"][1]["options"], ["", "C major", "D minor"])
        self.assertEqual(schema["required"]["bpm"], original["required"]["bpm"])
        self.assertEqual(schema["optional"]["preserve_source_pulse"], ("BOOLEAN", {"default": False}))
        self.assertEqual(native_schema, original)
        schema["required"]["keyscale"][1]["options"].append("other")
        self.assertEqual(native_schema, original)

    def test_revision_text_omits_only_unspecified_key_from_native_tokenize_metadata(self):
        modules, _ = native_text_mock()
        class Clip:
            def __init__(self): self.calls = []
            def tokenize(self, tags, **kwargs):
                self.calls.append((tags, kwargs))
                return {"caption": tags, "metadata": kwargs}
            def encode_from_tokens_scheduled(self, tokens): return ("conditioning", tokens)
        for key in ["", "D minor"]:
            clip = Clip()
            with patch.dict(sys.modules, modules):
                result = module.MupuAceRevisionText().encode(clip, "Keep the source theme and timbre.", "[Instrumental]",
                    42, 100, 24.0, "4", "unknown", key, False, 2, .85, 1, 0, 0)
            self.assertEqual(len(result), 1)
            caption = result[0][1]
            self.assertEqual(caption["caption"], "Keep the source theme and timbre.")
            self.assertEqual(caption["metadata"]["lyrics"], "[Instrumental]")
            self.assertEqual(caption["metadata"]["timesignature"], 4)
            self.assertFalse(caption["metadata"]["generate_audio_codes"])
            self.assertEqual(caption["metadata"]["seed"], 42)
            self.assertEqual(caption["metadata"]["duration"], 24.0)
            if key:
                self.assertEqual(caption["metadata"]["keyscale"], key)
            else:
                self.assertNotIn("keyscale", caption["metadata"])
                self.assertNotIn("D minor", str(caption))

    def test_uploaded_source_pulse_omits_bpm_and_meter_only_when_explicitly_enabled(self):
        modules, _ = native_text_mock()
        class Clip:
            def tokenize(self, tags, **kwargs): return {"tags": tags, "metadata": kwargs}
            def encode_from_tokens_scheduled(self, tokens): return tokens
        for enabled in [False, True]:
            with patch.dict(sys.modules, modules):
                result = module.MupuAceRevisionText().encode(Clip(), "Keep the supplied pulse.", "[Instrumental]",
                    42, 96, 28.0, "4", "unknown", "", False, 2, .85, 1, 0, 0,
                    preserve_source_pulse=enabled)
            metadata = result[0]["metadata"]
            self.assertEqual(result[0]["tags"], "Keep the supplied pulse.")
            self.assertNotIn("keyscale", metadata)
            self.assertEqual(metadata["seed"], 42)
            self.assertEqual(metadata["duration"], 28.0)
            self.assertEqual(metadata["lyrics"], "[Instrumental]")
            self.assertFalse(metadata["generate_audio_codes"])
            if enabled:
                self.assertNotIn("bpm", metadata)
                self.assertNotIn("timesignature", metadata)
                self.assertNotIn("N/A", str(metadata))
                self.assertNotIn("preserve_source_pulse", metadata)
            else:
                self.assertEqual(metadata["bpm"], 96)
                self.assertEqual(metadata["timesignature"], 4)

    def test_source_pulse_flag_rejects_non_boolean_values(self):
        modules, _ = native_text_mock()
        with patch.dict(sys.modules, modules):
            for value in [None, 0, 1, "true", "false", []]:
                with self.subTest(value=value):
                    with self.assertRaises(ValueError):
                        module.MupuAceRevisionText().encode(object(), "Instrumental", "[Instrumental]", 42, 96,
                            28.0, "4", "unknown", "", False, 2, .85, 1, 0, 0,
                            preserve_source_pulse=value)


if __name__ == "__main__":
    unittest.main()
