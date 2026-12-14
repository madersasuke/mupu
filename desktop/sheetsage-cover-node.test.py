"""Real official-converter tests; inference is substituted only for job lifecycle tests."""
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import sys
import tempfile
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch
import wave


ROOT = Path(__file__).resolve().parent
FIXTURE = ROOT / "fixtures" / "sheetsage-official"
SPEC = importlib.util.spec_from_file_location("mupu_sheetsage", ROOT / "sheetsage-cover-node.py")
cover = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cover)
SPEC = importlib.util.spec_from_file_location("mupu_sheet_official", FIXTURE / "helpers" / "__init__.py",
                                             submodule_search_locations=[str(FIXTURE / "helpers")])
package = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = package
SPEC.loader.exec_module(package)
from mupu_sheet_official.abc_tools import parse_abc
from mupu_sheet_official.compile_score import compile_events
from mupu_sheet_official.instrumentalize import convert_score, section_starts


class Converter:
    def convert(self, abc):
        result, report = convert_score(abc, overlap="vocal", keep_chords=True)
        return result, "", json.dumps(report)


HELPERS = (Converter, parse_abc, section_starts, compile_events)
JOB = "52d562b9-b547-4627-81dc-c22e427cd923"
SOURCE, _ = compile_events({"bpm": 120, "key": "C", "bars": [{"meter": "4/4", "section": "intro"}],
                            "notes": [["0", "2", 60], ["2", "2", 64]], "chords": []})
TRANSCRIBED, _ = compile_events({"bpm": 120, "key": "G", "bars": [{"meter": "4/4", "section": "verse"}],
                                 "notes": [["0", "1", 67], ["1", "3", 71]], "chords": []})


class ConversionTest(unittest.TestCase):
    def test_synthetic_transcription_retains_notes_mixed_meter_and_picture_sections(self):
        transcribed = (FIXTURE / "transcribed-reference.abc").read_text(encoding="utf-8")
        picture = (FIXTURE / "picture-source.abc").read_text(encoding="utf-8")
        converted, report = cover.convert_and_align(transcribed, picture, HELPERS)
        before, after = parse_abc(transcribed), parse_abc(converted)
        self.assertEqual(len(after.voices["Ins"].notes), 10)
        self.assertEqual(after.voices["Ins"].notes, before.voices["Ins"].notes)
        self.assertFalse(after.voices["Vocal"].notes)
        self.assertEqual(after.bpm, before.bpm)
        self.assertNotEqual(after.voices["Ins"].notes, parse_abc(picture).voices["Ins"].notes)
        self.assertTrue(report["melodyPreserved"])
        self.assertTrue(report["instrumentalOnlyVerified"])
        self.assertTrue(any(item["section"] == "chorus" for item in report["pictureSectionMapping"]))
        self.assertAlmostEqual(report["scoreDurationSeconds"], 17.5 * 60 / 132)
        self.assertEqual(after.voices["Ins"].bars, before.voices["Ins"].bars)
        self.assertEqual(after.voices["Ins"].bars[-1][2], (3, 8))
        self.assertEqual(report["transcriptionAbcSha256"], cover.sha256(transcribed))

    def test_generated_long_synthetic_score_retains_90_notes_beyond_sixty_seconds(self):
        # Construct 32 bars locally: no audio, model request, or transcribed work.
        bars = [{"meter": "4/4", "section": "intro"}] + [{} for _ in range(31)]
        bars[16]["section"] = "chorus"
        bars[30]["section"] = "outro"
        notes = [[str(bar * 4 + offset), str(length), 60 + (bar * 5 + step * 7) % 19]
                 for bar in range(30) for step, (offset, length) in enumerate([(0, 1), (1, 1), (2, 2)])]
        original, _ = compile_events({"bpm": 120, "key": "C", "bars": bars, "notes": notes, "chords": []})
        result, report = cover.convert_and_align(original, original, HELPERS)
        before, after = parse_abc(original), parse_abc(result)
        self.assertEqual(len(after.voices["Ins"].notes), 90)
        self.assertEqual(after.voices["Ins"].notes, before.voices["Ins"].notes)
        self.assertEqual(after.voices["Ins"].bars, before.voices["Ins"].bars)
        self.assertFalse(after.voices["Vocal"].notes)
        self.assertEqual(report["scoreDurationSeconds"], 64)
        self.assertTrue(any(item["section"] == "chorus" for item in report["pictureSectionMapping"]))
        self.assertTrue(report["melodyPreserved"])

    def test_vocal_notes_move_exactly_and_ins_overlap_is_recorded(self):
        # Both voices sound; official Vocal-priority keeps the uncovered Ins tail.
        original = SOURCE.replace("V: Vocal\nZ|", "V: Vocal\n^F8-F8z16|")
        self.assertEqual(len(parse_abc(original).voices["Vocal"].notes), 1)
        result, report = cover.convert_and_align(original, SOURCE, HELPERS)
        score = parse_abc(result)
        self.assertFalse(score.voices["Vocal"].notes)
        for note in parse_abc(original).voices["Vocal"].notes:
            self.assertIn(note, score.voices["Ins"].notes)
        self.assertTrue(report["affected_ins_notes"])
        self.assertTrue(report["vocal_pitch_onset_duration_preserved"])

    def test_failed_transcription_is_not_replaced_with_picture_melody(self):
        with self.assertRaises(ValueError):
            cover.convert_and_align("not valid ABC", SOURCE, HELPERS)

    def test_lyrics_and_vocalized_output_are_rejected(self):
        class BadConverter:
            def convert(self, abc):
                result, _, report = Converter().convert(abc)
                return result + "w: sung text\n", "", report
        with self.assertRaises(ValueError):
            cover.convert_and_align(TRANSCRIBED, SOURCE, (BadConverter, *HELPERS[1:]))


class LifecycleTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.input = self.root / "input"
        self.input.mkdir()
        self.runtime = self.root / "sheetsage2"
        self.runtime.mkdir()
        self.original_file = cover.__file__
        cover.__file__ = str(self.root / "ComfyUI/custom_nodes/MupuSheetSage2/__init__.py")
        self.addCleanup(setattr, cover, "__file__", self.original_file)
        folder_paths = ModuleType("folder_paths")
        folder_paths.get_input_directory = lambda: str(self.input)
        self.addCleanup(patch.stopall)
        patch.dict(sys.modules, {"folder_paths": folder_paths}).start()
        patch.object(cover, "official_helpers", return_value=HELPERS).start()
        raw = self.input / "raw.wav"
        with wave.open(str(raw), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(8000)
            wav.writeframes(struct.pack("<h", 30) * 16000)
        self.digest = hashlib.sha256(raw.read_bytes()).hexdigest()
        self.name = f"mupu_cover_{JOB}_{self.digest}.wav"
        self.wav = raw.rename(self.input / self.name)
        self.calls = 0
        self.runner = patch.object(cover, "run_transcription", side_effect=self.transcribe).start()
        self.directory = self.runtime / "mupu-cover-jobs" / JOB

    def test_full_900_second_stereo_wav_exceeds_old_byte_cap_without_truncation(self):
        long_audio = self.input / "long-preview.wav"
        with wave.open(str(long_audio), "wb") as audio:
            audio.setnchannels(2)
            audio.setsampwidth(2)
            audio.setframerate(44100)
            block = b"\0" * (44100 * 2 * 2)
            for _ in range(900):
                audio.writeframesraw(block)
        self.assertGreater(long_audio.stat().st_size, 64 * 1024 * 1024)
        self.assertEqual(cover.resolve_audio(self.input, long_audio.name), long_audio)
        digest = hashlib.sha256()
        with long_audio.open("rb") as handle:
            for block in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(block)
        self.assertEqual(cover.validate_pcm(long_audio, digest.hexdigest()), 900)

    def transcribe(self, runtime, audio, output, directory):
        self.calls += 1
        self.assertEqual(runtime, self.runtime)
        self.assertEqual(hashlib.sha256(audio.read_bytes()).hexdigest(), self.digest)
        output.mkdir(exist_ok=False)
        (output / "score.abc").write_text(TRANSCRIBED, encoding="utf-8")
        cover.write_json(output / "status.json", {"complete": True, "durationSeconds": 2,
            "sourceSha256": self.digest, "warnings": ["test warning"]})

    def run_cover(self, **updates):
        args = dict(audio_file=self.name, draft_sha256=self.digest, job_id=JOB,
                    score_sha256="a" * 64, source_abc=SOURCE)
        args.update(updates)
        return cover.MupuSheetSage2Cover().transcribe(**args)

    def test_success_receipt_and_repeat_reuse_verified_result(self):
        result = self.run_cover()
        repeated = self.run_cover()
        self.assertEqual(self.calls, 1)
        self.assertEqual(result, repeated)
        receipt = json.loads(result["ui"]["text"][0])
        self.assertEqual(receipt["scoreAbc"], result["result"][0])
        self.assertEqual(receipt["abcSha256"], cover.sha256(result["result"][0]))
        self.assertEqual(receipt["sourceAbcSha256"], cover.sha256(SOURCE))
        self.assertEqual(receipt["scoreDurationSeconds"], 2)
        self.assertEqual(receipt["sourceDurationSeconds"], 2)
        self.assertEqual(receipt["transcriptionWarnings"], ["test warning"])
        self.assertEqual(parse_abc(result["result"][0]).voices["Ins"].notes,
                         parse_abc(TRANSCRIBED).voices["Ins"].notes)

    def test_changed_identity_refuses_original_job_overwrite(self):
        self.run_cover()
        with self.assertRaisesRegex(ValueError, "identity changed"):
            self.run_cover(score_sha256="b" * 64)
        altered = SOURCE.replace("C16", "D16")
        with self.assertRaisesRegex(ValueError, "identity changed"):
            self.run_cover(source_abc=altered)
        self.assertEqual(self.calls, 1)

    def test_failed_or_in_progress_job_is_never_resubmitted(self):
        self.runner.side_effect = RuntimeError("GPU unavailable")
        with self.assertRaisesRegex(RuntimeError, "GPU unavailable"):
            self.run_cover()
        self.assertTrue((self.directory / "source.wav").exists())
        self.assertEqual(cover.read_json(self.directory / "status.json")["state"], "failed")
        with self.assertRaisesRegex(RuntimeError, "no repeated inference"):
            self.run_cover()
        self.assertEqual(self.runner.call_count, 1)

    def test_unknown_partial_directory_does_not_restart(self):
        self.directory.mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, "unknown identity"):
            self.run_cover()
        self.assertEqual(self.calls, 0)

    def test_corrupt_saved_abc_rejected(self):
        self.run_cover()
        receipt = cover.read_json(self.directory / "receipt.json")
        receipt["scoreAbc"] += "garbage"
        cover.write_json(self.directory / "receipt.json", receipt)
        with self.assertRaisesRegex(ValueError, "corrupted"):
            self.run_cover()
        self.assertEqual(self.calls, 1)

    def test_filename_path_digest_and_decode_fail_before_inference(self):
        for name in ["../" + self.name, "sub/" + self.name, str(self.wav), self.name + " [input]", self.name.replace(JOB, "a" * 36)]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.run_cover(audio_file=name)
        self.wav.write_bytes(self.wav.read_bytes()[:-100])
        with self.assertRaisesRegex(ValueError, "checksum"):
            self.run_cover()
        self.assertEqual(self.calls, 0)

    def test_incomplete_pcm_rejected_even_when_hash_matches(self):
        self.wav.write_bytes(self.wav.read_bytes()[:-100])
        digest = hashlib.sha256(self.wav.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError, "Truncated"):
            cover.validate_pcm(self.wav, digest)

    def test_source_timeline_mismatch_rejected_before_inference(self):
        with self.assertRaisesRegex(ValueError, "duration"):
            self.run_cover(source_abc=SOURCE.replace("Q:1/4=120", "Q:1/4=60"))
        self.assertEqual(self.calls, 0)

    def test_completion_without_correct_source_hash_is_rejected(self):
        original = self.transcribe
        def wrong_result(*args):
            original(*args)
            status = args[2] / "status.json"
            data = cover.read_json(status)
            data["sourceSha256"] = "b" * 64
            cover.write_json(status, data)
        self.runner.side_effect = wrong_result
        with self.assertRaisesRegex(ValueError, "completed transcription"):
            self.run_cover()
        self.assertFalse((self.directory / "receipt.json").exists())


class ProcessTest(unittest.TestCase):
    def test_cancellation_terminates_spawned_process_and_uses_no_shell(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / ".venv").mkdir()
            (root / ".venv/python.exe").touch()
            (root / "transcribe.py").touch()
            management = ModuleType("comfy.model_management")
            calls = {"interrupt": 0}
            def interrupt():
                calls["interrupt"] += 1
                if calls["interrupt"] > 1:
                    raise RuntimeError("Comfy cancellation")
            management.throw_exception_if_processing_interrupted = interrupt
            management.unload_all_models = lambda: None
            management.soft_empty_cache = lambda: None
            comfy = ModuleType("comfy")
            comfy.model_management = management
            with patch.dict(sys.modules, {"comfy": comfy, "comfy.model_management": management}), \
                    patch.object(cover.subprocess, "Popen") as spawn:
                process = spawn.return_value
                process.poll.return_value = None
                with self.assertRaisesRegex(RuntimeError, "Comfy cancellation"):
                    cover.run_transcription(root, root / "a.wav", root / "out", root)
                process.terminate.assert_called_once()
                process.wait.assert_called_once_with(timeout=5)
                self.assertIs(spawn.call_args.kwargs["shell"], False)
                self.assertIsInstance(spawn.call_args.args[0], list)


if __name__ == "__main__":
    unittest.main()
