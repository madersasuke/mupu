"""Verify native metadata and score provenance for both supported transports."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("mupu_audit", Path(__file__).with_name("yue-audit-node.py"))
audit = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(audit)
JOB_ID = "52d562b9-b547-4627-81dc-c22e427cd923"
ABC = "X:1\nL:1/32\nK:Dm\nD8 E8 F8 A8 |\n"
HASH = hashlib.sha256(ABC.encode()).hexdigest()


class AuditTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        audit.__file__ = str(self.root / "ComfyUI/custom_nodes/mupu-audit/__init__.py")
        self.conditioning = [[None, {"yue2_truncated": False, "yue2_frames": 600}]]
        self.graph = {
            "3": {"class_type": "YuE2GenerateMusic", "inputs": {"abc": ABC}},
            "13": {"class_type": "MupuYuE2Audit", "inputs": {"conditioning": ["3", 0], "seconds": ["3", 1]}},
        }

    def run_http(self, **kwargs):
        return audit.MupuYuE2Audit().record(self.conditioning, 24, JOB_ID, HASH, self.graph, "13", **kwargs)

    def test_http_checks_executed_abc_without_creating_files(self):
        report = json.loads(self.run_http()["ui"]["text"][0])
        self.assertEqual(report["abcSha256"], HASH)
        self.assertIs(report["truncated"], False)
        self.assertEqual(report["durationSeconds"], 24)
        self.assertFalse((self.root / "mupu-jobs").exists())

    def test_score_or_generator_or_link_mismatch_fails(self):
        cases = [
            ("abc", lambda: self.graph["3"]["inputs"].update(abc=ABC + "D8")),
            ("generator", lambda: self.graph["3"].update(class_type="AnotherNode")),
            ("link", lambda: self.graph["13"]["inputs"].update(seconds=["3", 0])),
        ]
        original = json.dumps(self.graph)
        for name, change in cases:
            with self.subTest(name=name):
                self.graph = json.loads(original)
                change()
                with self.assertRaises(ValueError):
                    self.run_http()

    def test_native_metadata_required_and_frame_duration_agrees(self):
        for metadata in [
            {"yue2_truncated": 0, "yue2_frames": 600},
            {"yue2_truncated": False, "yue2_frames": 601},
            {"yue2_truncated": False, "yue2_frames": 0},
        ]:
            with self.subTest(metadata=metadata):
                self.conditioning = [[None, metadata]]
                with self.assertRaises(ValueError):
                    self.run_http()

    def test_old_windows_input_still_writes_audit(self):
        directory = self.root / "mupu-jobs" / JOB_ID
        directory.mkdir(parents=True)
        (directory / "input.json").write_text(json.dumps({"id": JOB_ID, "scoreAbc": ABC, "abcSha256": HASH}))
        audit.MupuYuE2Audit().record(self.conditioning, 24, JOB_ID)
        report = json.loads((directory / "generation-audit.json").read_text())
        self.assertEqual(report["id"], JOB_ID)
        self.assertEqual(report["abcSha256"], HASH)
        # A graph that differs from the frozen old job must also fail.
        self.graph["3"]["inputs"]["abc"] += "D8"
        with self.assertRaises(ValueError):
            self.run_http()

    def test_no_file_and_no_hidden_prompt_is_rejected(self):
        with self.assertRaises(ValueError):
            audit.MupuYuE2Audit().record(self.conditioning, 24, JOB_ID, HASH)

    def test_cover_binds_actual_melody_to_the_same_generator(self):
        actual = ABC.replace("D8 E8 F8 A8", "F8 G8 A8 c8")
        actual_hash = hashlib.sha256(actual.encode()).hexdigest()
        self.graph["2"] = {"class_type": "MupuSheetSage2Cover", "inputs": {
            "job_id": JOB_ID, "draft_sha256": "d" * 64, "score_sha256": "e" * 64, "source_abc": ABC}}
        self.graph["3"]["inputs"].update(abc=["2", 0], mode="melody")
        self.graph["13"]["inputs"].update(actual_abc=["2", 0], cover_receipt=["2", 1])
        receipt = {"jobId": JOB_ID, "draftSha256": "d" * 64, "scoreSha256": "e" * 64,
                   "sourceAbcSha256": HASH, "abcSha256": actual_hash, "scoreAbc": actual,
                   "instrumentalOnlyVerified": True, "melodyPreserved": True}
        def run():
            return self.run_http(actual_abc=actual, cover_receipt=json.dumps(receipt))
        report = json.loads(run()["ui"]["text"][0])
        self.assertEqual(report["abcSha256"], actual_hash)
        self.assertNotEqual(report["abcSha256"], HASH)
        for field in ("jobId", "draftSha256", "scoreSha256", "sourceAbcSha256", "abcSha256", "scoreAbc", "instrumentalOnlyVerified", "melodyPreserved"):
            with self.subTest(field=field):
                old = receipt[field]
                receipt[field] = "tampered"
                with self.assertRaises(ValueError): run()
                receipt[field] = old
        for node, field, value in [("13", "actual_abc", ["2", 1]), ("13", "cover_receipt", ["3", 1]),
                                   ("3", "abc", ABC), ("3", "mode", "structure"), ("2", "source_abc", ABC + "D8")]:
            with self.subTest(node=node, field=field):
                old = self.graph[node]["inputs"][field]
                self.graph[node]["inputs"][field] = value
                with self.assertRaises(ValueError): run()
                self.graph[node]["inputs"][field] = old


class TextAuditTest(unittest.TestCase):
    def setUp(self):
        self.plan = '{"bpm":100,"cues":[]}'
        self.plan_hash = hashlib.sha256(self.plan.encode()).hexdigest()
        self.raw = ABC
        self.actual = ABC.replace("D8 E8 F8 A8", "F8 G8 A8 c8")
        self.actual_hash = hashlib.sha256(self.actual.encode()).hexdigest()
        self.style = "Instrumental piano, no vocals, no singing, no choir, no spoken words"
        self.conditioning = [[None, {"yue2_truncated": False, "yue2_frames": 600}]]
        self.graph = {
            "2": {"class_type": "YuE2GenerateABC", "inputs": {"clip": ["1", 1], "style": self.style, "seed": 42, "lyrics": "", "mode": "full"}},
            "14": {"class_type": "YuE2InstrumentalScore", "inputs": {"abc": ["2", 0]}},
            "3": {"class_type": "YuE2GenerateMusic", "inputs": {"clip": ["1", 1], "style": self.style, "seed": 42, "lyrics": ["14", 1], "abc": ["14", 0], "mode": "full"}},
            "13": {"class_type": "MupuYuE2Audit", "inputs": {"conditioning": ["3", 0], "seconds": ["3", 1],
                "job_id": JOB_ID, "input_kind": "picture-structure", "plan_json": self.plan, "plan_sha256": self.plan_hash, "score_sha256": "e" * 64,
                "generated_abc": ["2", 0], "actual_abc": ["14", 0], "instrumental_receipt": ["14", 2]}},
        }
        self.transfer = {"source_abc_sha256": HASH, "instrumental_abc_sha256": self.actual_hash,
                         "structure_only_lyrics": "", "vocal_notes_after": 0, "output_ins_notes": 4,
                         "vocal_pitch_onset_duration_preserved": True, "meter_and_tempo_preserved": True, "chords": "preserved"}

    def run_text(self, **kwargs):
        args = dict(conditioning=self.conditioning, seconds=24, job_id=JOB_ID, prompt=self.graph, unique_id="13",
                    input_kind="picture-structure", plan_json=self.plan, plan_sha256=self.plan_hash, score_sha256="e" * 64,
                    generated_abc=self.raw, actual_abc=self.actual, instrumental_receipt=json.dumps(self.transfer))
        args.update(kwargs)
        return json.loads(audit.MupuYuE2Audit().record(**args)["ui"]["text"][0])

    def test_native_planning_and_transfer_are_verified_without_any_job_file_lookup(self):
        with patch.object(Path, "exists", side_effect=AssertionError("Text route must not look up an old input file")):
            result = self.run_text()
        self.assertEqual(result["generatedAbcSha256"], HASH)
        self.assertEqual(result["abcSha256"], self.actual_hash)
        self.assertEqual(result["generatedScoreAbc"], self.raw)
        self.assertEqual(result["scoreAbc"], self.actual)
        self.assertEqual(result["planSha256"], self.plan_hash)
        self.assertFalse(result["audioReferenceConsumed"])
        self.assertFalse(result["musicalCompletionVerified"])
        self.assertNotIn("sourceAbcSha256", result)
        self.conditioning[0][1]["yue2_truncated"] = True
        self.assertTrue(self.run_text()["truncated"])

    def test_changed_plan_graph_inputs_or_native_generation_links_fail(self):
        for node, field, value in [("13", "job_id", "wrong"), ("13", "plan_sha256", "0" * 64), ("13", "score_sha256", "0" * 64),
                                   ("13", "seconds", ["2", 1]), ("13", "actual_abc", ["2", 0]), ("13", "generated_abc", ["14", 0]),
                                   ("13", "instrumental_receipt", ["14", 1]), ("14", "abc", ABC),
                                   ("3", "abc", ABC), ("3", "lyrics", "words to sing"), ("3", "mode", "off"),
                                   ("2", "lyrics", "words to sing"), ("2", "seed", 43), ("2", "style", "vocal pop")]:
            with self.subTest(node=node, field=field):
                old = self.graph[node]["inputs"][field]
                self.graph[node]["inputs"][field] = value
                with self.assertRaises(ValueError): self.run_text()
                self.graph[node]["inputs"][field] = old
        for kwargs in [{"plan_json": self.plan + " "}, {"input_kind": "cover"}, {"abc_sha256": HASH}, {"cover_receipt": "{}"}]:
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError): self.run_text(**kwargs)

    def test_input_audio_or_invalid_instrumental_transfer_is_rejected(self):
        self.graph["15"] = {"class_type": "LoadAudio", "inputs": {"audio": "draft.wav"}}
        with self.assertRaises(ValueError): self.run_text()
        del self.graph["15"]
        for field, value in [("source_abc_sha256", "0" * 64), ("instrumental_abc_sha256", "0" * 64),
                             ("vocal_notes_after", 1), ("output_ins_notes", 0), ("vocal_pitch_onset_duration_preserved", False),
                             ("meter_and_tempo_preserved", False), ("chords", "removed"), ("structure_only_lyrics", "[Verse]")]:
            with self.subTest(field=field):
                old = self.transfer[field]; self.transfer[field] = value
                with self.assertRaises(ValueError): self.run_text()
                self.transfer[field] = old
        for kwargs in [{"generated_abc": ABC + "D"}, {"actual_abc": self.actual + "\nw: singing"}, {"seconds": 25}]:
            with self.subTest(kwargs=kwargs), self.assertRaises(ValueError): self.run_text(**kwargs)


if __name__ == "__main__":
    unittest.main()
