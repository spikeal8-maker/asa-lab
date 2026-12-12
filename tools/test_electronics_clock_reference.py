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


def pace_fixture(mode):
    replay = {
        "preflight": 1, "fullRepliesEqual": True, "committed": 4000, "reachedMicroseconds": 4000,
        "horizons": [0, 2000, 4000], "positiveWindows": 2, "ledEdges": 2, "thermalEntries": 1,
        "inputs": [
            {"targetId": "uno", "operation": "serialRx", "payload": "Z", "atMicroseconds": 2500},
            {"targetId": "button", "operation": "state", "payload": True, "atMicroseconds": 3000},
        ],
    }
    if mode == "overload":
        return [{"selectedRate": 2, "stalledRate": 0, "stalledCommittedMicroseconds": 2000,
                 "recoveredRate": 0.7, "recoveredPresentedMicroseconds": 4000, **replay}]
    return [{
        "selectedRate": 2, "cdpPageThrottle": 8, "calibration": {"ms": 5.5, "value": 93},
        "throttledCalibration": {"ms": 12.5, "value": 93}, "normal": {"rate": 0.8},
        "slower": {"rate": 0.4}, "normalUiRate": 0.77, "slowerUiRate": 0.38, "replay": replay,
        "terminal": {"quality": True, "C": 4000, "P": 4000},
        "stopped": {"committed": 0, "running": False, "ratePresent": False, "wallMs": 102},
    }]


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
        for mode in ("overload", "slow-cpu"):
            self.write("s4", f"{mode}-receipt.json", pace_fixture(mode))
        self.reference()
        ids = sorted(key for roster in self.universal.values() for key in roster)
        digest = hashlib.sha256(("\n".join(ids) + "\n").encode()).hexdigest()
        slot_digests = {slot: MODULE["roster_digest"](roster) for slot, roster in self.universal.items()}
        patched = patch.dict(QUALIFY.__globals__, {
            "UNIVERSAL_ROSTER_SHA256": digest, "UNIVERSAL_SLOT_ROSTER_SHA256": slot_digests,
        })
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

    def interrupt(self, slot, file, *, observation=None):
        path = self.root / slot / file
        start, begin, first, *rest = map(json.loads, path.read_text().splitlines())
        if observation is not None:
            begin["runnerTiming"] = observation
        footer = dict(rest[-1], sequence=4, status="interrupted")
        footer["observedAttemptCounts"] = dict.fromkeys(MODULE["END_STATUSES"], 0) | {first["status"]: 1}
        path.write_text("\n".join(map(json.dumps, (start, begin, first, footer))) + "\n")

    def test_full_pass_preserves_frozen_counts_and_legacy_status(self):
        data = self.result()
        self.assertEqual((data["status"], data["failure_kind"]), ("passed", "PASS"))
        self.assertEqual((len(data["universalIds"]), len(data["referenceIds"])), (252, 25))
        self.assertEqual(len(data["paceProofs"]), 2)

    def test_second_reference_assignment_cannot_silently_drop_out_of_the_cohort(self):
        for value in (None, "aarch64", "", 64):
            with self.subTest(architecture=value):
                assignment = dict(REFERENCE)
                if value is None:
                    del assignment["architecture"]
                else:
                    assignment["architecture"] = value
                self.write("s1", "assignment.json", assignment)
                data = self.result()
                self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_INVALID"))
                self.assertEqual(data["invalid_evidence"]["s1"][0]["file"], "assignment.json")
        self.write("s1", "assignment.json", {**REFERENCE, "status": "unavailable"})
        self.assertEqual(self.result()["failure_kind"], "EVIDENCE_INVALID")

    def test_nonreference_slot_rejects_each_unexpected_reference_file(self):
        for name in ("reference-before.json", "reference.ndjson", "reference-exit.json"):
            with self.subTest(name=name):
                self.write("s1", name, REFERENCE)
                data = self.result()
                (self.root / "s1" / name).unlink()
                self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_INVALID"))
                self.assertEqual(data["invalid_evidence"]["s1"][0]["file"], name)
        self.assertEqual(self.result()["failure_kind"], "PASS")

    def test_unavailable_sample_can_only_report_unverified_hardware(self):
        unverified = {"status": "unavailable", "scope": "test-runner", "phase": "before",
                      "hardwareClass": {"referenceId": MODULE["HARDWARE"], "status": "unverified"}}
        self.write("s1", "assignment.json", unverified)
        self.assertEqual(self.result()["failure_kind"], "PASS")
        self.write("s1", "assignment.json", {**unverified, "hardwareClass": OTHER["hardwareClass"]})
        self.assertEqual(self.result()["failure_kind"], "EVIDENCE_INVALID")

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

    def test_pace_proofs_require_scenario_measurements_not_arbitrary_objects(self):
        swapped = pace_fixture("slow-cpu")
        for mode, proof in (("slow-cpu", [{"errors": ["not a receipt"]}]), ("overload", swapped),
                            ("overload", [{"arbitrary": True}])):
            with self.subTest(mode=mode, proof=proof):
                original = self.root / "s4" / f"{mode}-receipt.json"
                real_bytes = original.read_bytes()
                self.write("s4", original.name, proof)
                data = self.result()
                self.assertEqual((data["status"], data["failure_kind"]), ("failed", "EVIDENCE_INVALID"))
                self.assertNotIn(mode, data["paceProofs"])
                original.write_bytes(real_bytes)

    def test_pace_proofs_count_only_strictly_increasing_windows(self):
        for mode in ("slow-cpu", "overload"):
            with self.subTest(mode=mode):
                proof = pace_fixture(mode)
                replay = proof[0] if mode == "overload" else proof[0]["replay"]
                name = f"{mode}-receipt.json"
                replay["horizons"] = [0, 0, 4000]
                self.write("s4", name, proof)
                data = self.result()
                self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
                self.assertNotIn(mode, data["paceProofs"])
                replay["horizons"] = [0, 2000, 2000, 4000]
                self.write("s4", name, proof)
                self.assertEqual(self.result()["failure_kind"], "PASS")
                replay["positiveWindows"] = 3
                self.write("s4", name, proof)
                self.assertEqual(self.result()["failure_kind"], "EVIDENCE_INVALID")
                self.write("s4", name, pace_fixture(mode))

    def test_overload_accepts_a_lagging_presented_frame_from_producer(self):
        proof = pace_fixture("overload")
        proof[0]["recoveredPresentedMicroseconds"] = 1750
        self.write("s4", "overload-receipt.json", proof)
        self.assertEqual(self.result()["failure_kind"], "PASS")

    def test_rejects_replaced_universal_ids_even_when_another_slot_is_missing(self):
        roster = self.universal["s1"].copy()
        forged = "a" * 20 + "-" + "b" * 20
        roster[forged] = roster.pop(next(iter(roster)))
        self.write("s1", "universal-roster.json", roster)
        self.write("s1", "universal-exit.json", "failure")
        self.report("s1", "universal.ndjson", roster, failed=forged)
        self.remove_slot("s2")
        self.reference(TEST_ID)
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
        self.assertIn("s2", data["missing_slots"])
        self.assertEqual(data["failed_test_ids"], [TEST_ID])

    def test_retains_verified_universal_id_even_when_another_slot_is_missing(self):
        roster = self.universal["s1"]
        actual = next(iter(roster))
        self.write("s1", "universal-exit.json", "failure")
        self.report("s1", "universal.ndjson", roster, failed=actual)
        self.remove_slot("s2")
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_MISSING")
        self.assertEqual(data["failed_test_ids"], [actual])

    def test_skipped_universal_slot_cannot_supply_a_failure(self):
        roster = self.universal["s1"]
        self.write("s1", "universal-exit.json", "skipped")
        self.report("s1", "universal.ndjson", roster, failed=next(iter(roster)))
        data = self.result("failure")
        self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
        self.assertEqual(data["failed_test_ids"], [])

    def test_cancelled_step_can_retain_a_valid_partial_journal(self):
        self.interrupt("s1", "universal.ndjson")
        self.write("s1", "universal-exit.json", "cancelled")
        data = self.result("cancelled")
        self.assertEqual(data["failure_kind"], "RUN_INCOMPLETE")
        self.assertTrue(any("validated universal journal stopped" in reason for reason in data["incomplete_reasons"]))
        complete_count = 252 - len(self.universal["s1"])
        self.assertEqual(len(data["universalIds"]), complete_count)
        self.assertIn(f"checked {complete_count + 1}/252 universal", next(MODULE["qualification_summary"](data)))
        self.assertEqual(data["failed_test_ids"], [])
        self.write("s1", "universal-exit.json", "success")
        self.assertEqual(self.result()["failure_kind"], "EVIDENCE_INVALID")

    def test_cancelled_step_keeps_a_verified_failure_from_before_interruption(self):
        roster = self.universal["s1"]
        actual = next(iter(roster))
        self.report("s1", "universal.ndjson", roster, failed=actual)
        self.interrupt("s1", "universal.ndjson")
        self.write("s1", "universal-exit.json", "cancelled")
        data = self.result("cancelled")
        self.assertEqual(data["failed_test_ids"], [actual])
        self.assertTrue(data["incomplete_reasons"])

    def test_interrupted_reference_requires_prequalified_hardware_and_nonzero_exit(self):
        for observation, code, error_file in (
            (REFERENCE, "broken", "reference-exit.json"),
            (REFERENCE, 0, "reference-exit.json"),
            (OTHER, 1, "reference.ndjson"),
        ):
            with self.subTest(observation=observation, code=code):
                self.reference(TEST_ID)
                self.interrupt("s4", "reference.ndjson", observation=observation)
                self.write("s4", "reference-exit.json", code)
                data = self.result("cancelled")
                self.assertEqual(data["failure_kind"], "EVIDENCE_INVALID")
                self.assertEqual(data["invalid_evidence"]["s4"][0]["file"], error_file)
                self.assertEqual(data["failed_test_ids"], [])
        self.reference(TEST_ID)
        self.interrupt("s4", "reference.ndjson")
        self.write("s4", "reference-exit.json", 1)
        data = self.result("cancelled")
        self.assertEqual(data["failed_test_ids"], [TEST_ID])
        self.assertTrue(data["incomplete_reasons"])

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
