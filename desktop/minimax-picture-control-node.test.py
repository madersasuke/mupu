"""CPU-only contract tests, including the actual pinned native AR loop.

NumPy fakes tensor transport only; the loop is compiled unchanged from the
read-only deployed-source QA snapshot. No model, GPU or inference is invoked.
"""
import ast
import contextlib
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch
import numpy as np

SPEC = importlib.util.spec_from_file_location("mupu_minimax_picture", Path(__file__).with_name("minimax-picture-control-node.py"))
m = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(m)
SOURCE = Path(__file__).resolve().parents[1] / "qa-output/music-models-20261024/minimax-diagnosis-sources/comfy_ldm_minimax_music_ar.py"


class Tensor:
    def __init__(self, value): self.value = np.array(value)
    @property
    def shape(self): return self.value.shape
    @property
    def device(self): return "cpu"
    @property
    def dtype(self): return "float32"
    def float(self): return self
    def to(self, *a, **k): return self
    def clone(self): return Tensor(self.value.copy())
    def detach(self): return self
    def item(self): return self.value.item()
    def repeat(self, n): return Tensor(np.tile(self.value, n))
    def unsqueeze(self, axis): return Tensor(np.expand_dims(self.value, axis))
    def copy_(self, source, **k): self.value[...] = source.value; return self
    def __getitem__(self, item): return Tensor(self.value[item])
    def __setitem__(self, item, value): self.value[item] = value
    def __add__(self, other): return Tensor(self.value + other)


class TorchFake:
    long = "long"
    bool = "bool"
    bfloat16 = "bfloat16"
    float32 = "float32"
    @staticmethod
    def empty_like(x, **k): return Tensor(np.zeros(x.shape))
    @staticmethod
    def empty(shape, **k): return Tensor(np.zeros(shape))
    @staticmethod
    def cat(items, dim=0): return Tensor(np.concatenate([i.value for i in items], axis=dim))
    @staticmethod
    def stack(items): return Tensor(np.stack([i.value for i in items]))
    @staticmethod
    def Generator(**k): return SimpleNamespace(manual_seed=lambda seed: object())
    @staticmethod
    def device(device): return SimpleNamespace(type="cpu")


class ModelFake:
    pruned_embedding = True
    pruned_lm_head = True
    graph_dynamic_vbar_blocks = False
    audio_decoder = object()
    audio_extra_embedding = object()
    def embed_tokens_prefill(self, text, **k): return Tensor(np.zeros((*text.shape, 1)))
    def init_kv_cache(self, *a): return None
    def __call__(self, *a, **k): return (Tensor(np.zeros((2, 1, 1))), None, None)


class BaseFake:
    num_codebooks = 2
    def __init__(self, eos_on_allowed_call=1):
        self.model = ModelFake()
        self.allowed_calls = 0
        self.eos_on_allowed_call = eos_on_allowed_call
    def _sample_c0(self, *a):
        self.allowed_calls += 1
        raw = 0 if self.allowed_calls == self.eos_on_allowed_call else 1
        return Tensor([0]), Tensor([raw]), 0
    def _embed_c0(self, *a): return Tensor(np.zeros((2, 1)))
    def _depth_codes(self, *a): return Tensor(np.zeros((2, 2))), Tensor(np.zeros((1, 1)))
    def _embed_audio_frame(self, *a): return Tensor(np.zeros((2, 1, 1)))


class DeterministicTask(m._TaskAR):
    def _sample_non_eos(self, *a): return Tensor([0]), Tensor([1]), 0


def native_loop(check_interrupt=lambda: None):
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"))
    fn = next(n for c in tree.body if isinstance(c, ast.ClassDef) and c.name == "MiniMaxMusic3AR"
              for n in c.body if isinstance(n, ast.FunctionDef) and n.name == "generate")
    fingerprint = hashlib.sha256(ast.dump(fn, include_attributes=False).encode()).hexdigest()
    if fingerprint != m.NATIVE_GENERATE_SHA256:
        raise AssertionError("Native QA snapshot changed; these frame-boundary tests must be reviewed")
    def pop(*a, **k):
        if "core" in k: k["core"]()
    comfy = SimpleNamespace(
        model_management=SimpleNamespace(should_use_bf16=lambda d: False,
            throw_exception_if_processing_interrupted=check_interrupt),
        model_prefetch=SimpleNamespace(malloc_graph_begin=lambda *a: None,
            malloc_graph_end=lambda: None, make_prefetch_queue=lambda *a: None,
            prefetch_queue_pop=pop),
        utils=SimpleNamespace(ProgressBar=lambda n: SimpleNamespace(update_absolute=lambda n: None),
            model_trange=lambda n, **k: range(n)))
    scope = dict(torch=TorchFake, comfy=comfy, CFG_SCALE=1.5, CFG_TOP_K=50,
                 MAX_PROMPT_TOKENS=5000, MAX_AUDIO_FRAMES=9000,
                 SPECIAL_TOKEN_IDS={"<|audio_cfg|>": 2}, derive_seed=lambda *a: 3)
    exec(compile(ast.Module(body=[fn], type_ignores=[]), str(SOURCE), "exec"), scope)
    return scope["generate"]


class MinimaxPictureTests(unittest.TestCase):
    def run_native(self, minimum, maximum, eos_on_allowed_call=1):
        base = BaseFake(eos_on_allowed_call)
        task = DeterministicTask(base, None, minimum)
        hidden = native_loop()(task, Tensor([[1, 2, 3, 4]]), 12, maximum, "cpu")
        return base, task, hidden

    def test_frames_round_min_up_max_down_on_native_grid(self):
        self.assertEqual(m._frames(60.836009 - 1, 60.836009 + 2), (1496, 1570))
        self.assertEqual(m._frames(59.84, 62.8), (1496, 1570))
        self.assertEqual(m._frames(0.04, 0.12), (1, 3))
        self.assertEqual(m._frames(298, 300), (7450, 7500))

    def test_invalid_windows_fail_before_sampling(self):
        for low, high in ((True, 2), (0, 3), (2, 2), (3, 2), (1, 300.1), (float("nan"), 2), (1, float("inf")), (0.081, 0.119)):
            with self.subTest(low=low, high=high), self.assertRaises(ValueError): m._frames(low, high)

    def test_actual_native_first_frame_and_pending_commit_minimum(self):
        for minimum in (1, 2, 3, 19):
            base, task, hidden = self.run_native(minimum, minimum + 4)
            self.assertEqual(hidden.shape[0], minimum)
            self.assertEqual(task.calls, minimum + 2)
            self.assertEqual(base.allowed_calls, 1)
            self.assertEqual(task.outcome(hidden.shape[0], minimum + 4), "eos")

    def test_eos_is_allowed_normally_after_minimum(self):
        _, task, hidden = self.run_native(3, 8, eos_on_allowed_call=3)
        self.assertEqual(hidden.shape[0], 5)
        self.assertEqual(task.outcome(5, 8), "eos")

    def test_actual_native_limit_is_not_a_natural_stop(self):
        _, task, hidden = self.run_native(3, 8, eos_on_allowed_call=99)
        self.assertEqual(hidden.shape[0], 8)
        self.assertEqual(task.calls, 9)
        self.assertEqual(task.outcome(8, 8), "limit")

    def test_last_observable_eos_before_cap_is_valid(self):
        _, task, hidden = self.run_native(3, 8, eos_on_allowed_call=5)
        self.assertEqual(hidden.shape[0], 7)
        self.assertEqual(task.outcome(7, 8), "eos")

    def test_eos_at_unobserved_frame_after_cap_is_limit(self):
        _, task, hidden = self.run_native(3, 8, eos_on_allowed_call=6)
        self.assertEqual(hidden.shape[0], 8)
        self.assertEqual(task.outcome(8, 8), "limit")

    def test_proxy_never_replaces_shared_model_or_methods(self):
        base = BaseFake()
        original_func = base._sample_c0.__func__
        original_model = base.model
        first = DeterministicTask(base, None, 3)
        second = DeterministicTask(base, None, 6)
        native_loop()(first, Tensor([[1, 2, 3, 4]]), 12, 8, "cpu")
        self.assertIs(base._sample_c0.__func__, original_func)
        self.assertIs(base.model, original_model)
        self.assertNotIn("_sample_c0", base.__dict__)
        self.assertEqual(second.calls, 0)
        self.assertIsNone(second.last_code)

    def test_native_cancellation_propagates_without_model_mutation(self):
        base = BaseFake()
        task = DeterministicTask(base, None, 3)
        class Cancelled(Exception): pass
        def cancel(): raise Cancelled("stop")
        with self.assertRaises(Cancelled):
            native_loop(cancel)(task, Tensor([[1, 2, 3, 4]]), 12, 8, "cpu")
        self.assertNotIn("_sample_c0", base.__dict__)
        self.assertEqual(task.calls, 0)

    def test_pruned_and_full_heads_exclude_eos_before_top_k_one(self):
        for pruned in (True, False):
            with self.subTest(pruned=pruned):
                seen = []
                # EOS dominates both heads. Real acoustic indices are [7..10]
                # for the full head and [1..4] for the pruned head.
                logits = [100, 3, 2, 1, 0] if pruned else [0, 0, 100, 0, 0, 0, 0, 3, 2, 1, 0]
                model = SimpleNamespace(pruned_lm_head=pruned,
                    lm_head_pruned=lambda h: Tensor([logits, logits]), lm_head=lambda h: Tensor([logits, logits]))
                def guided(values, cfg, k):
                    seen.append((values.value.copy(), k)); return values[0:1]
                base = SimpleNamespace(model=model, _guided_c0=guided)
                ar = SimpleNamespace(AUDIO_CODE_OFFSET=7, C0_VOCAB_SIZE=4,
                    SPECIAL_TOKEN_IDS={"<|audio_end|>": 2},
                    sample_topk=lambda values, k, g: Tensor([int(np.argmax(values.value[0]))]))
                task = m._TaskAR(base, ar, 3)
                c0, raw, stop = task._sample_c0(None, 1.7, 1, None, None)
                self.assertEqual(seen[0][0].tolist(), [[3, 2, 1, 0], [3, 2, 1, 0]])
                self.assertEqual(seen[0][1], 1)
                self.assertEqual(c0.item(), 0)
                self.assertEqual(raw.item(), 1 if pruned else 7)
                self.assertNotEqual(raw.item(), stop)

    def test_inconsistent_stop_receipts_fail_closed(self):
        task = DeterministicTask(BaseFake(), None, 3)
        for actual, raw in ((2, 0), (9, 0), (8, 0), (5, 1)):
            task.last_code, task.last_stop_token = raw, 0
            with self.subTest(actual=actual, raw=raw), self.assertRaises(RuntimeError): task.outcome(actual, 8)

    def test_native_pending_cpu_eos_survives_later_gpu_buffer_overwrite(self):
        class ReusedBufferBase(BaseFake):
            def __init__(self):
                super().__init__()
                self.raw = Tensor([17])
                raw = self.raw
                class OverwritingModel(ModelFake):
                    def __call__(self, *a, **k):
                        # Native copies code to its CPU pending buffer before
                        # feedback/model forward. Simulate malloc graph storage
                        # reuse while the Python Tensor object still exists.
                        raw.value[...] = 17
                        return super().__call__(*a, **k)
                self.model = OverwritingModel()
            def _sample_c0(self, *a):
                self.allowed_calls += 1
                self.raw.value[...] = 0
                return Tensor([0]), self.raw, 0
        class TaskWithUnsafeReference(DeterministicTask):
            def _sample_c0(self, *a):
                result = super()._sample_c0(*a)
                self.unsafe_gpu_reference = result[1]
                return result
        base = ReusedBufferBase()
        task = TaskWithUnsafeReference(base, None, 3)
        hidden = native_loop()(task, Tensor([[1, 2, 3, 4]]), 12, 8, "cpu")
        self.assertEqual(hidden.shape[0], 3)
        self.assertEqual(task.unsafe_gpu_reference.item(), 17)
        self.assertEqual(task.last_code, 0)
        self.assertEqual(task.outcome(3, 8), "eos")
        self.assertEqual(task.sample_tail[-1], {
            "call": 5, "committedFrames": 3, "eosAllowed": True, "token": 0, "stopToken": 0})
        # The old delayed .item() would incorrectly classify this native EOS
        # as non-EOS and then fail actualFrames != maxFrames.
        self.assertNotEqual(task.unsafe_gpu_reference.item(), task.last_stop_token)

    def test_small_diagnostics_are_scalars_bounded_and_in_errors(self):
        _, task, hidden = self.run_native(19, 24)
        diagnostics = task.diagnostics(hidden.shape[0], 24)
        self.assertEqual(len(diagnostics["sampleTail"]), 8)
        self.assertEqual(diagnostics["sampleCalls"], 21)
        self.assertEqual(diagnostics["tokenSnapshot"], "immediate-cpu-scalar")
        self.assertEqual(diagnostics["lastToken"], 0)
        self.assertLess(len(json.dumps(diagnostics)), 1500)
        with self.assertRaisesRegex(RuntimeError, "MINIMAX_FRAME_WINDOW_VIOLATION") as raised:
            task.outcome(18, 24)
        error_details = json.loads(str(raised.exception).split(" ", 1)[1])
        self.assertEqual(error_details["actualFrames"], 18)
        self.assertEqual(error_details["sampleCalls"], 21)
        self.assertEqual(error_details["sampleTail"][-1]["token"], 0)

    def test_no_sample_failure_has_compact_diagnostics(self):
        task = DeterministicTask(BaseFake(), None, 3)
        with self.assertRaisesRegex(RuntimeError, "MINIMAX_NO_SAMPLE_RECEIPT") as raised:
            task.outcome(0, 8)
        details = json.loads(str(raised.exception).split(" ", 1)[1])
        self.assertEqual(details["sampleCalls"], 0)
        self.assertIsNone(details["lastToken"])

    def test_production_entry_never_mutates_or_bypasses_native_generate(self):
        tree = ast.parse(Path(__file__).with_name("minimax-picture-control-node.py").read_text(encoding="utf-8"))
        assignments = [n for n in ast.walk(tree) if isinstance(n, (ast.Assign, ast.AnnAssign))]
        for statement in assignments:
            targets = statement.targets if isinstance(statement, ast.Assign) else [statement.target]
            for target in targets:
                if isinstance(target, ast.Attribute):
                    self.assertNotIn(target.attr, ("generate", "_sample_c0", "sample_topk"))
        text = Path(__file__).with_name("minimax-picture-control-node.py").read_text(encoding="utf-8")
        self.assertIn('if reason != "eos" and limit_policy == "error":', text)
        self.assertIn('raise RuntimeError("MINIMAX_DURATION_LIMIT_WITHOUT_EOS " + audit_json)', text)

    def invoke_node(self, eos=1, lyrics="[Intro]\n[Instrumental]\n[Outro]", limit_policy="error"):
        base = BaseFake(eos)
        base.model.lm_head_pruned = lambda h: Tensor([[100, 3, 2, 1, 0], [100, 3, 2, 1, 0]])
        base._guided_c0 = lambda values, cfg, k: values[0:1]
        class Clip:
            use_clip_schedule = False
            layer_idx = None
            patcher = SimpleNamespace(forced_hooks=None, load_device="cpu")
            cond_stage_model = base
            def tokenize(self, *a, **k): return {"minimax_music3": [[(i, 1) for i in (1, 2, 3, 4)]]}
            def clone(self): return Clip()
            def load_model(self, tokens): pass
            def add_hooks_to_dict(self, info): return info
        names = ("comfy", "comfy.model_management", "comfy.ldm", "comfy.ldm.minimax_music",
                 "comfy.ldm.minimax_music.ar", "comfy.text_encoders", "comfy.text_encoders.minimax_music", "torch")
        mods = {name: ModuleType(name) for name in names}
        for name, value in mods.items():
            if "." in name:
                owner, attribute = name.rsplit(".", 1)
                setattr(mods[owner], attribute, value)
        mods["comfy.model_management"].cuda_device_context = lambda d: contextlib.nullcontext()
        mods["comfy.text_encoders.minimax_music"].MiniMaxMusic3TEModel = BaseFake
        ar = mods["comfy.ldm.minimax_music.ar"]
        ar.C0_VOCAB_SIZE = 4
        ar.MiniMaxMusic3AR = SimpleNamespace(generate=native_loop())
        ar.sample_topk = lambda values, k, g: Tensor([int(np.argmax(values.value[0]))])
        torch = mods["torch"]
        torch.long = "long"
        torch.tensor = lambda values, **k: Tensor(values)
        torch.ones = lambda shape, **k: Tensor(np.ones(shape))
        torch.inference_mode = contextlib.nullcontext
        with patch.dict(sys.modules, mods):
            return m.MupuMiniMaxMusic3PictureEncode().encode(Clip(), "Instrumental restrained martial score.", lyrics,
                123, 3/25, 8/25, 1.7, 1, "test-job", limit_policy=limit_policy)

    def test_node_success_returns_matching_history_and_condition_audit(self):
        result = self.invoke_node()
        conditioning, seconds, receipt = result["result"]
        self.assertEqual(result["ui"]["text"], [receipt])
        audit = json.loads(receipt)
        self.assertEqual((audit["actualFrames"], audit["minFrames"], audit["maxFrames"]), (3, 3, 8))
        self.assertEqual(audit["stopReason"], "eos")
        self.assertEqual(audit["seed"], 123)
        self.assertEqual(audit["jobId"], "test-job")
        self.assertEqual(audit["captionSHA"], hashlib.sha256(b"Instrumental restrained martial score.").hexdigest())
        self.assertEqual(seconds, 3/25)
        self.assertEqual(conditioning[0][0].shape, (1, 3, 2))
        self.assertFalse(audit["musicalEndingVerified"])
        self.assertEqual(audit["samplingDiagnostics"]["lastToken"], 0)
        self.assertEqual(audit["samplingDiagnostics"]["tokenSnapshot"], "immediate-cpu-scalar")

    def test_node_limit_raises_audit_and_does_not_return_conditioning(self):
        with self.assertRaisesRegex(RuntimeError, "MINIMAX_DURATION_LIMIT_WITHOUT_EOS") as raised:
            self.invoke_node(eos=99)
        audit = json.loads(str(raised.exception).split(" ", 1)[1])
        self.assertEqual(audit["stopReason"], "limit")
        self.assertEqual(audit["actualFrames"], 8)
        self.assertEqual(audit["jobId"], "test-job")

    def test_candidate_policy_exports_real_bounded_audio_without_claiming_eos(self):
        result = self.invoke_node(eos=99, limit_policy="candidate")
        conditioning, seconds, receipt = result["result"]
        audit = json.loads(receipt)
        self.assertEqual(audit["stopReason"], "limit")
        self.assertEqual(audit["limitPolicy"], "candidate")
        self.assertEqual(audit["actualFrames"], 8)
        self.assertEqual(seconds, 8/25)
        self.assertEqual(conditioning[0][0].shape, (1, 8, 2))
        self.assertTrue(audit["requiresEndingReview"])
        self.assertFalse(audit["musicalEndingVerified"])

    def test_node_rejects_singable_lyric_body(self):
        with self.assertRaisesRegex(ValueError, "section tags only"):
            self.invoke_node(lyrics="[Intro]\nsing these words")


if __name__ == "__main__": unittest.main(verbosity=2)
