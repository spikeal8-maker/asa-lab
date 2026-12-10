"""Contract tests for the strict qualification aggregator, with no browser rerun."""
import hashlib
import json
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch


MODULE = runpy.run_path(str(Path(__file__).with_name("electronics-clock-reference.py")))
QUALIFY = MODULE["qualification"]
HEAD = "a" * 40
RUN, ATTEMPT = "47731489042", "1"
REFERENCE = {
    "status": "available", "scope": "test-runner", "phase": "before", "architecture": "x86_64",
    "hardwareClass": {"referenceId": MODULE["HARDWARE"], "status": "reference"},
}
OTHER = {**REFERENCE, "hardwareClass": {**REFERENCE["hardwareClass"], "status": "other"}}
TEST_ID = next(iter(MODULE["WALL_CASES"]))


class QualificationTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.universal = {}
        for index, slot in enumerate(MODULE["SLOTS"], 1):
            self.write(slot, "identity.json", [HEAD, slot, RUN, ATTEMPT])
            self.write(slot, "assignment.json", REFERENCE if slot == "s4" else OTHER)
            if slot not in MODULE["UNIVERSAL_COUNTS"]:
                continue
            titles = {f"{index:020x}-{offset:020x}": ("", "", "universal.spec.ts", f"case {offset}")
                      for offset in range(MODULE["UNIVERSAL_COUNTS"][slot])}
            self.universal[slot] = titles
            self.write(slot, "universal-roster.json", titles)
            self.write(slot, "universal-exit.json", "success" if titles else "skipped")
            if titles:
                self.report(slot, "universal.ndjson", titles)
        self.write("s4", "reference-before.json", REFERENCE)
        self.write("s4", "reference-exit.json", 0)
        self.write("s4", "overload-receipt.json", [{"status": "passed"}])
        self.write("s4", "slow-cpu-receipt.json", [{"status": "passed"}])
        self.reference()
        ids = sorted(key for roster in self.universal.values() for key in roster)
        digest = hashlib.sha256(("\n".join(ids) + "\n").encode()).hexdigest()
        patched = patch.dict(QUALIFY.__globals__, {"UNIVERSAL_ROSTER_SHA256": digest})
        patched.start()
        self.addCleanup(patched.stop)

    def write(self, slot, file, value):
        directory = self.root / slot
        directory.mkdir(exist_ok=True)
        (directory / file).write_text(json.dumps(value), encoding="utf-8")

    def reference(self, failed=None):
        self.report("s4", "reference.ndjson", {key: titles for key, (_, titles) in MODULE["WALL_CASES"].items()},
                    failed=failed, observation=REFERENCE)
        self.write("s4", "reference-exit.json", int(failed is not None))

    def report(self, slot, file, roster, *, failed=None, observation=None):
        rows = [
            {"event": "started", "expectedSourceSha": HEAD, "qualificationProfile": "strict-real-time",
             "mode": "test"},
            {"event": "begin", "expectedTestCount": len(roster), "runnerTiming": observation},
        ]
        for key, titles in roster.items():
            rows.append({"event": "testEnd", "testId": key, "expectedStatus": "passed", "retry": 0,
                         "status": "timedOut" if key == failed else "passed", "titlePath": titles,
                         "location": {"file": titles[2]},
                         "errors": [{"message": "Test timeout of 30000ms exceeded. PRIVATE_TEST_PAYLOAD"}]
                         if key == failed else []})
        counts = dict.fromkeys(MODULE["END_STATUSES"], 0)
        counts["passed"] = len(roster) - int(failed is not None)
        counts["timedOut"] = int(failed is not None)
        rows.append({"event": "end", "status": "failed" if failed else "passed", "dataEventsOmitted": 0,
                     "runnerErrorCount": 0, "evidenceLimited": False, "observedAttemptCounts": counts})
        (self.root / slot / file).write_text("\n".join(
            json.dumps(dict(row, schemaVersion=1, sequence=index)) for index, row in enumerate(rows, 1)
        ) + "\n", encoding="utf-8")

    def result(self, browser="success"):
        return QUALIFY(HEAD, self.root, browser, RUN, ATTEMPT)

    def remove_slot(self, slot):
        for item in (self.root / slot).iterdir():
            item.unlink()

    def test_full_pass_preserves_frozen_counts_and_legacy_status(self):
        data = self.result()
        self.assertEqual((data["status"], data["failure_kind"]), ("passed", "PASS"))
        self.assertEqual((len(data["universalIds"]), len(data["referenceIds"])), (252, 25))
        self.assertEqual(len(data["paceProofs"]), 2)

    def test_partial_attempt_reports_exact_missing_files(self):
        for slot in ("s1", "s3"):
            self.remove_slot(slot)
        data = self.result("failure")
        self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_MISSING"))
        self.assertEqual(set(data["missing_slots"]), {"s1", "s3"})
        self.assertIn("universal.ndjson", data["missing_slots"]["s1"])
        self.assertNotIn("universal.ndjson", data["missing_slots"]["s3"])
        self.assertEqual(data["failed_test_ids"], [])

    def test_wrong_sha_or_attempt_never_supplies_ids(self):
        self.reference(TEST_ID)
        for identity in (["b" * 40, "s4", RUN, ATTEMPT], [HEAD, "s4", RUN, "2"]):
            with self.subTest(identity=identity):
                self.write("s4", "identity.json", identity)
                data = self.result("failure")
                self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
                self.assertEqual(data["invalid_evidence"]["s4"][0]["file"], "identity.json")
                self.assertEqual(data["failed_test_ids"], [])

    def test_malformed_and_conflicting_reports_are_invalid(self):
        (self.root / "s1" / "universal.ndjson").write_text("PRIVATE_TEST_PAYLOAD", encoding="utf-8")
        self.reference(TEST_ID)
        self.write("s4", "reference-exit.json", 0)
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
        self.assertEqual(data["failed_test_ids"], [])
        self.assertEqual(set(data["invalid_evidence"]), {"s1", "s4"})
        self.assertNotIn("PRIVATE_TEST_PAYLOAD", "\n".join(MODULE["qualification_summary"](data)))

    def test_valid_json_with_wrong_assignment_or_pace_shape_is_invalid(self):
        self.write("s1", "assignment.json", ["not", "an", "assignment"])
        self.write("s4", "overload-receipt.json", ["not", "a", "receipt"])
        data = self.result()
        self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_INVALID"))
        self.assertEqual(data["invalid_evidence"]["s1"][0]["file"], "assignment.json")
        self.assertEqual(data["invalid_evidence"]["s4"][0]["file"], "overload-receipt.json")

    def test_cancelled_run_does_not_invent_test_failure(self):
        self.remove_slot("s4")
        data = self.result("cancelled")
        self.assertEqual(data["failure_kind"], "RUN_INCOMPLETE")
        self.assertIn("s4", data["missing_slots"])
        self.assertIn("browser cohort outcome: cancelled", data["incomplete_reasons"])
        self.assertEqual(data["failed_test_ids"], [])

    def test_failed_test_reports_verified_id_even_with_complete_input(self):
        self.reference(TEST_ID)
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "TEST_FAILURE")
        self.assertEqual(data["failed_test_ids"], [TEST_ID])
        self.assertIn(f"failed s4: {TEST_ID} (timedOut)",
                      list(MODULE["qualification_summary"](data))[1])
        self.assertIn("test timeout exceeded", list(MODULE["qualification_summary"](data))[1])
        self.assertNotIn("PRIVATE_TEST_PAYLOAD", "\n".join(MODULE["qualification_summary"](data)))

    def test_mixed_missing_and_verified_failure_keeps_both(self):
        self.reference(TEST_ID)
        self.remove_slot("s1")
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_MISSING")
        self.assertIn("s1", data["missing_slots"])
        self.assertEqual(data["failed_test_ids"], [TEST_ID])

    def test_mixed_invalid_and_verified_failure_keeps_both(self):
        self.reference(TEST_ID)
        self.write("s1", "identity.json", [HEAD, "s1", RUN, "2"])
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
        self.assertIn("s1", data["invalid_evidence"])
        self.assertEqual(data["failed_test_ids"], [TEST_ID])

    def test_frozen_roster_must_match_even_at_252(self):
        with patch.dict(QUALIFY.__globals__, {"UNIVERSAL_ROSTER_SHA256": "0" * 64}):
            data = self.result()
        self.assertEqual(len(data["universalIds"]), 252)
        self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_INVALID"))


if __name__ == "__main__":
    unittest.main()
