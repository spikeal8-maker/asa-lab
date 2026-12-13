"""Plan and verify the strict Electronics qualification on the preassigned CI cohort."""
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys

HARDWARE = "intel-xeon-6975p-c-4vcpu"
GATE = ["pnpm", "gate:electronics-m1:browser", "--workers=1"]
REPORT_FILE = "electronics-failures.ndjson"
WALL_CASES = {
    '8a29f5cd1c1d4876027f-7521807377fd0a02650b': ('s1', (
        '', '', 'electronics-classroom-timing.spec.ts',
        'Classroom D13: visible 100, 200, 300, 150 and asymmetric phases on one circuit',
    )),
    '8a29f5cd1c1d4876027f-65bd89a58d918807aecb': ('s1', (
        '', '', 'electronics-classroom-timing.spec.ts',
        'Classroom D13: failed edit, correction, Reset and cookies-only saved reopen',
    )),
    '8a29f5cd1c1d4876027f-c8addcb544c9ea57c3dd': ('s1', (
        '', '', 'electronics-classroom-timing.spec.ts',
        'Classroom D13: open LED stays dark while real D13 L blinks',
    )),
    '8a29f5cd1c1d4876027f-c8307bf97d812b7fb04a': ('s1', (
        '', '', 'electronics-classroom-timing.spec.ts',
        'Classroom D13: reversed LED stays dark while real D13 L blinks',
    )),
    '8a29f5cd1c1d4876027f-b8da7c26a72f991e6b63': ('s1', (
        '', '', 'electronics-classroom-timing.spec.ts',
        'Classroom D13: sixty-second bounded running and responsive Stop',
    )),
    'c9f765b305866cb2bfbc-405b76819f0fee002998': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino timing: blink delay 100 ms, complete ready frames and real LED transitions',
    )),
    'c9f765b305866cb2bfbc-884aafffe44324076569': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino timing: blink delay 50 ms, complete ready frames and real LED transitions',
    )),
    'c9f765b305866cb2bfbc-faa1efe16ae5862bf596': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino execution: no-delay realtime, production frames and painted LEDs',
    )),
    'c9f765b305866cb2bfbc-2277bed08d46e8c12cb8': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino execution: independent ports, production frames and painted LEDs',
    )),
    'c9f765b305866cb2bfbc-0c67f4fc7fdc9efb8b63': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino Blockly: visible default wait edits 100/50/1 ms, real light and cookies-only reopen',
    )),
    'c9f765b305866cb2bfbc-4ea95af6ef815e757a40': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino temporal: delay 2000 ms, two complete electrical and loaded-image cycles',
    )),
    'c9f765b305866cb2bfbc-d1f588579d1bb9be8565': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino temporal: delay 1 ms, independent optical integrals and stable loaded-image brightness',
    )),
    'c9f765b305866cb2bfbc-2c34694ca34608b66dfb': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino temporal: independent millis 500/200/100 ms outputs with different initial phases',
    )),
    'c9f765b305866cb2bfbc-aa4e36b3d083db1102e8': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts',
        'Owner Arduino temporal: real Arduino Reset restarts setup and clears fast optical history',
    )),
    'c9f765b305866cb2bfbc-d6ba2ceda3c1d09b3be6': ('s2', (
        '', '', 'electronics-ready-cadence.spec.ts', 'Classroom D2-D4 next visible slice',
        'Classroom D2-D4: ordered joint LEDs, five delays, Reset and cookies-only saved reopen',
    )),
    'fb1e0875f7e4e1e7b7a8-655bf9a4a41c489e2b97': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'delays: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-b116e5799a0f3a1531df': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'button-serial: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-8b6a23fc50c30f8a05df': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'short20: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-b72452cced04bccae016': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'short30: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-04c93d5c353061eaca6d': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'short50: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-366e89864680367d6078': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'short100: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-92687e32f6a67d121bb7': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'long1000: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-8749d998e7560cf1782a': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'long5000: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-b88ca66aeacbd72caec9': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'long10000: strict real time and acknowledged native evidence',
    )),
    'fb1e0875f7e4e1e7b7a8-dda64177233e2de6b3cb': ('arduino-realtime', (
        '', '', 'electronics-interactions.spec.ts', 'Issue 682 acknowledged native realtime baseline',
        'long20000: strict real time and acknowledged native evidence',
    )),
}

UNIVERSAL_COUNTS = {"s1": 83, "s2": 132, "s3": 0, "s4": 42}
UNIVERSAL_TOTAL = sum(UNIVERSAL_COUNTS.values())
UNIVERSAL_ROSTER_SHA256 = "ad2134e1579057cde963f490e02c2d747634441f200a97b9466b4176dddd2a86"
# Strict run 49102887255/1 plus the five handoff cases in s2 from 49070814722/1.
UNIVERSAL_SLOT_ROSTER_SHA256 = {
    "s1": "fb3f056494d090384d396b9585678165df16e1842453c2d6895f3c2d468e36d4",
    "s2": "101848e93bc0be675f1be85d23e4d98ef2c5d1198ec5218091116bd0c49e891b",
    "s3": "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    "s4": "252e4cc8c9be0697fe539aa3dd3f7b794088e348987595422dc01de61fd1e5ca",
}
SLOTS = (*UNIVERSAL_COUNTS, "arduino-realtime")
END_STATUSES = ("passed", "failed", "timedOut", "skipped", "interrupted", "unknown")


class EvidenceError(ValueError):
    """A fixed verifier message, safe to include in a CI summary."""


def verify(equal, message):
    if not equal:
        raise EvidenceError(message)


def hardware_class(observation):
    if not isinstance(observation, dict):
        return "unverified"
    classified = observation.get("hardwareClass")
    if not isinstance(classified, dict):
        return "unverified"
    if (observation.get("status"), observation.get("scope"), observation.get("phase"),
        observation.get("architecture"), classified.get("referenceId")) != (
            "available", "test-runner", "before", "x86_64", HARDWARE
        ):
        return "unverified"
    return classified.get("status", "unverified")


def roster_digest(roster):
    return hashlib.sha256(json.dumps(roster, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode()).hexdigest()


def load_report(path, head, expected, *, cancelled=False):
    raw = path.read_bytes()
    rows = [json.loads(line) for line in raw.decode("utf-8").splitlines()]
    verify(3 <= len(rows) <= len(expected) + 3 and
           all(row["schemaVersion"] == 1 and row["sequence"] == i
               for i, row in enumerate(rows, 1)), "incomplete report")
    start, begin, *tests, end = rows
    verify(start["event"] == "started" and start["expectedSourceSha"] == head and
           start["qualificationProfile"] == "strict-real-time" and start["mode"] == "test" and
           begin["event"] == "begin" and begin["expectedTestCount"] == len(expected), "incorrect report identity")
    counts = Counter()
    failures = []
    details = {}
    seen = set()
    interrupted = cancelled and end["event"] == "end" and end["status"] == "interrupted"
    accepted_statuses = ("passed", "failed", "timedOut", "interrupted") if interrupted else ("passed", "failed", "timedOut")
    for row in tests:
        key = row["testId"]
        verify(row["event"] == "testEnd" and row["expectedStatus"] == "passed" and row["retry"] == 0 and
               row["status"] in accepted_statuses and key in expected and key not in seen and
               tuple(row["titlePath"]) == expected[key][1] and
               Path(row["location"]["file"]).name == expected[key][1][2], "unexpected test result")
        counts[row["status"]] += 1
        seen.add(key)
        if row["status"] in ("failed", "timedOut"):
            failures.append(key)
            details[key] = {"status": row["status"], "reason": short_failure_reason(row)}
    checked_counts = {status: counts[status] for status in END_STATUSES}
    verify(end["dataEventsOmitted"] == end["runnerErrorCount"] == 0 and not end["evidenceLimited"] and
           end["observedAttemptCounts"] == checked_counts, "incomplete or conflicting report footer")
    if interrupted:
        observed = sorted(row["testId"] for row in tests if row["status"] != "interrupted")
    else:
        verify(len(tests) == len(expected) and end["event"] == "end" and
               end["status"] == ("failed" if failures else "passed"), "incomplete or conflicting report footer")
        observed = sorted(expected)
    return {
        "before": begin.get("runnerTiming", {}),
        "ids": observed,
        "interrupted": interrupted,
        "failedIds": failures,
        "failureDetails": details,
        "sha256": hashlib.sha256(raw).hexdigest(),
    }


def short_failure_reason(row):
    # Emit only a recognized fragment, never a stack, operand or arbitrary
    # error string. Tests can include credentials or CI command syntax in errors.
    errors = row.get("errors")
    for error in errors if isinstance(errors, list) else ():
        message = error.get("message") if isinstance(error, dict) else None
        if not isinstance(message, str):
            continue
        if re.search(r"\b[Tt]est timeout of [0-9]+\s*ms exceeded\b", message):
            return "test timeout exceeded"
        if "TimeoutError:" in message:
            return "TimeoutError"
        if "AssertionError:" in message:
            return "AssertionError"
        if "expect(" in message and "Received:" in message:
            return "assertion did not match"
    return None


def list_entries(suite, parents=()):
    for spec in suite.get("specs", []):
        verify(len(spec["tests"]) == 1, "more than one project selected")
        yield spec["id"], ("", "", *parents, spec["title"])
    for child in suite.get("suites", []):
        yield from list_entries(child, (*parents, child["title"]))


def selector(titles):
    # Playwright uses an ECMAScript RegExp with no slash delimiters.
    escapes = str.maketrans({char: "\\" + char for char in r"\.^$|?*+()[]{}"})
    return "(?:^| )(?:" + "|".join(title.translate(escapes) for title in titles) + ")$"


def store(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def collect(arguments):
    listed = subprocess.check_output([*GATE, *arguments, "--list", "--reporter=json"],
                                     text=True, encoding="utf-8")
    report = json.loads(listed[listed.index("\n{") + 1:] if not listed.startswith("{") else listed)
    entries = list(list_entries(report))
    verify(not report["errors"] and len(entries) == len(dict(entries)), "incorrect Playwright roster")
    return dict(entries)


def clock_selector():
    return selector(label[1][-1] for label in WALL_CASES.values())


def roster(shard, output):
    cases = collect(["--grep-invert", clock_selector(), "--shard", shard])
    verify(not (cases.keys() & WALL_CASES.keys()), "universal roster contains reference cases")
    store(output, cases)


def run_reference():
    before = json.loads(subprocess.check_output(
        ["python3", "tools/electronics-runner-timing.py", "test-runner", "before"],
    ))
    store(Path("reports/reference-before.json"), before)
    verify(hardware_class(before) == "reference", "reference container no longer eligible")
    arguments = ["--grep", clock_selector()]
    verify(collect(arguments) == {key: label[1] for key, label in WALL_CASES.items()},
           "discovery does not match all 25 frozen strict cases")
    environment = {**os.environ, "ASA_ELECTRONICS_FAILURE_REPORT": "true"}
    return subprocess.run([*GATE, *arguments], env=environment, check=False).returncode


NEXT_ACTIONS = {
    "EVIDENCE_MISSING": "Collect the missing artifacts for one complete attempt on this exact SHA.",
    "EVIDENCE_INVALID": "Correct the listed evidence and collect one consistent attempt on this exact SHA.",
    "TEST_FAILURE": "Reproduce the verified test IDs in their reported slots.",
    "RUN_INCOMPLETE": "Check the cohort job outcome and complete a single attempt on this exact SHA.",
    "PASS": "Check the remaining required CI and independent review on this exact SHA.",
}


def nature(value):
    return type(value) is int and 0 <= value <= 2**53 - 1


def finite_measurement(value):
    return (type(value) is int and abs(value) <= 2**53 - 1) or (type(value) is float and math.isfinite(value))


def check_pace_proof(mode, proof):
    """Validate the focused browser producer's one measured scenario and replay."""
    verify(isinstance(proof, list) and len(proof) == 1 and isinstance(proof[0], dict),
           f"Expected one measured {mode} scenario")
    row = proof[0]
    verify(row.get("selectedRate") == 2 and "errors" not in row, f"Invalid {mode} scenario")
    replay = row if mode == "overload" else row.get("replay")
    verify(isinstance(replay, dict) and replay.get("fullRepliesEqual") is True
           and replay.get("preflight") == 1, f"Missing {mode} deterministic control replay")
    horizon = replay.get("committed")
    timeline = replay.get("horizons")
    inputs = replay.get("inputs")
    verify(nature(horizon) and horizon > 0 and replay.get("reachedMicroseconds") == horizon
           and isinstance(timeline, list) and len(timeline) >= 3
           and all(nature(item) for item in timeline)
           and timeline[0] == 0 and timeline[-1] == horizon and timeline == sorted(timeline)
           and all(nature(replay.get(key)) and replay[key] >= minimum for key, minimum in
                   (("positiveWindows", 2), ("ledEdges", 2), ("thermalEntries", 1)))
           and replay["positiveWindows"] == sum(b > a for a, b in zip(timeline, timeline[1:]))
           and isinstance(inputs, list) and len(inputs) == 2
           and all(isinstance(item, dict) and nature(item.get("atMicroseconds"))
                   and item["atMicroseconds"] <= horizon for item in inputs),
           f"Invalid {mode} replay horizon or input measurements")
    first, second = inputs
    verify((first.get("targetId"), first.get("operation"), first.get("payload")) == ("uno", "serialRx", "Z")
           and (second.get("targetId"), second.get("operation")) == ("button", "state")
           and second.get("payload") is True
           and first["atMicroseconds"] <= second["atMicroseconds"], f"Wrong {mode} replay inputs")
    if mode == "overload":
        stopped_at = row.get("stalledCommittedMicroseconds")
        presented = row.get("recoveredPresentedMicroseconds")
        verify(row.get("stalledRate") == 0 and finite_measurement(row.get("recoveredRate"))
               and row["recoveredRate"] > 0 and nature(stopped_at) and nature(presented)
               and stopped_at < horizon and 0 < presented <= horizon and first["atMicroseconds"] > stopped_at,
               "Invalid overload stall or recovery measurements")
        return
    calibration = row.get("calibration")
    throttled = row.get("throttledCalibration")
    normal, slower = row.get("normal"), row.get("slower")
    terminal, stopped = row.get("terminal"), row.get("stopped")
    verify(row.get("cdpPageThrottle") == 8
           and all(isinstance(report, dict) for report in (calibration, throttled, normal, slower, terminal, stopped))
           and all(finite_measurement(item) for item in
                   (calibration.get("ms"), throttled.get("ms"), normal.get("rate"), slower.get("rate"),
                    row.get("normalUiRate"), row.get("slowerUiRate"), stopped.get("wallMs")))
           and type(calibration.get("value")) is int and calibration["value"] == throttled.get("value")
           and calibration["ms"] > 0 and throttled["ms"] >= calibration["ms"] * 2
           and 0 < slower["rate"] < normal["rate"] * 0.85
           and row["normalUiRate"] > 0 and 0 < row["slowerUiRate"] < 2 * 0.9
           and terminal.get("quality") is True and terminal.get("C") == horizon
           and nature(terminal.get("P")) and 0 < terminal["P"] <= horizon
           and first["atMicroseconds"] < second["atMicroseconds"]
           and stopped.get("committed") == 0 and stopped.get("running") is False
           and stopped.get("ratePresent") is False and 0 <= stopped["wallMs"] <= 1000,
           "Invalid slow-CPU calibration, terminal frame or Stop measurements")


def qualification(head, inputs, browser_result, run, attempt):
    data = {"head": head, "run": run, "attempt": attempt, "slots": {},
            "errors": [], "universalIds": [], "referenceIds": []}
    universals = set()
    references = 0
    reference_files = ("reference-before.json", "reference.ndjson", "reference-exit.json")
    trusted_slots = set()
    missing, invalid, failures, incomplete = {}, {}, [], []

    def require_files(slot, *names):
        absent = [name for name in names if not (inputs / slot / name).exists()]
        if absent:
            missing.setdefault(slot, []).extend(absent)
        return not absent

    def record_invalid(slot, field, reason):
        invalid.setdefault(slot, []).append({"file": field, "reason": reason})
        data["errors"].append(f"{slot}: {field}: {reason}")

    def record_failures(slot, report):
        failures.extend({"slot": slot, "id": test_id, **detail}
                        for test_id, detail in sorted(report["failureDetails"].items()))

    for slot in SLOTS:
        path = inputs / slot
        result = data["slots"][slot] = {}
        required = ["identity.json", "assignment.json"]
        if slot in UNIVERSAL_COUNTS:
            required += ["universal-roster.json", "universal-exit.json"]
            if UNIVERSAL_COUNTS[slot]:
                required.append("universal.ndjson")
        require_files(slot, *required)
        if any(name in missing.get(slot, ()) for name in required[:2]):
            continue
        field = "identity.json"
        try:
            verify(read(path / "identity.json") == [head, slot, run, attempt], "wrong cohort run or SHA")
            trusted_slots.add(slot)
            field = "assignment.json"
            first = read(path / "assignment.json")
            verify(isinstance(first, dict) and first.get("status") in ("available", "unavailable")
                   and first.get("scope") == "test-runner" and first.get("phase") == "before"
                   and isinstance(first.get("hardwareClass"), dict)
                   and first["hardwareClass"].get("referenceId") == HARDWARE
                   and first["hardwareClass"].get("status") in ("reference", "other", "unverified"),
                   "invalid hardware assignment")
            kind = hardware_class(first)
            # A malformed sample cannot excuse a runner already marked as a
            # reference, even if a different runner supplied all 25 verdicts.
            declared = first["hardwareClass"]["status"]
            verify(first["status"] != "unavailable" or declared == "unverified",
                   "unavailable hardware sample claims a verified class")
            verify(declared != "reference" or kind == "reference",
                   "reference assignment contradicts the hardware sample")
            result["hardware"] = kind
            if kind == "reference":
                require_files(slot, *reference_files)
        except (OSError, TypeError, ValueError, KeyError, IndexError, AttributeError) as error:
            record_invalid(slot, field, safe_evidence_reason(error))
            continue

        try:
            if slot in UNIVERSAL_COUNTS and not any(
                name.startswith("universal-") or name == "universal.ndjson"
                for name in missing.get(slot, ())
            ):
                field = "universal-roster.json"
                roster_rows = read(path / "universal-roster.json")
                verify(isinstance(roster_rows, dict) and len(roster_rows) == UNIVERSAL_COUNTS[slot]
                       and all(re.fullmatch(r"[a-f0-9]{20}-[a-f0-9]{20}", key) for key in roster_rows)
                       and not (roster_rows.keys() & (universals | WALL_CASES.keys())),
                       "incorrect or overlapping universal roster")
                verify(roster_digest(roster_rows) == UNIVERSAL_SLOT_ROSTER_SHA256[slot],
                       "Universal roster differs from the frozen slot IDs or title paths")
                field = "universal-exit.json"
                outcome = read(path / field)
                verify(outcome in ("success", "failure", "cancelled", "skipped"), "unknown universal outcome")
                if roster_rows:
                    verify(outcome != "skipped", "Nonempty universal slot was marked skipped but supplied a journal")
                    field = "universal.ndjson"
                    expected = {key: (slot, tuple(titles)) for key, titles in roster_rows.items()}
                    universal = load_report(path / field, head, expected, cancelled=outcome == "cancelled")
                    field = "universal-exit.json"
                    verify(not (universal["failedIds"] and outcome == "success"), "conflicting universal exit outcome")
                    result["universal"] = universal
                    record_failures(slot, universal)
                    if universal["interrupted"]:
                        incomplete.append(f"{slot}: validated universal journal stopped before qualification completed")
                        data["errors"].append(f"{slot}: universal qualification interrupted")
                    else:
                        universals.update(universal["ids"])
                        if universal["failedIds"] or outcome != "success":
                            data["errors"].append(f"{slot}: universal qualification failed")
                        if not universal["failedIds"] and outcome != "success":
                            incomplete.append(f"{slot}: universal job did not finish successfully")
                else:
                    verify(outcome == "skipped" and not (path / "universal.ndjson").exists(),
                           "unexpected execution for the empty discovery shard")
        except (OSError, TypeError, ValueError, KeyError, IndexError, AttributeError) as error:
            record_invalid(slot, field, safe_evidence_reason(error))

        field = "reference.ndjson"
        try:
            if kind == "reference":
                if any(name.startswith("reference") for name in missing.get(slot, ())):
                    continue
                field = "reference-before.json"
                observed_before = read(path / field)
                field = "reference.ndjson"
                physical = load_report(path / field, head, WALL_CASES, cancelled=browser_result == "cancelled")
                verify(hardware_class(observed_before) == hardware_class(physical["before"]) == "reference",
                       "reference assignment and browser hardware differ")
                field = "reference-exit.json"
                code = read(path / field)
                verify(type(code) is int and code >= 0, "invalid reference exit code")
                verify(not ((physical["failedIds"] or physical["interrupted"]) and code == 0),
                       "conflicting reference exit outcome")
                result["reference"] = physical
                record_failures(slot, physical)
                if physical["interrupted"]:
                    incomplete.append(f"{slot}: validated reference journal stopped before qualification completed")
                    data["errors"].append(f"{slot}: strict reference qualification interrupted")
                elif not physical["failedIds"] and code == 0:
                    references += 1
                else:
                    data["errors"].append(f"{slot}: strict reference qualification failed")
                    if not physical["failedIds"]:
                        incomplete.append(f"{slot}: reference job did not finish successfully")
            else:
                for name in reference_files:
                    if (path / name).exists():
                        record_invalid(slot, name, "reference attempt without prequalification")
        except (OSError, TypeError, ValueError, KeyError, IndexError, AttributeError) as error:
            record_invalid(slot, field, safe_evidence_reason(error))
    data["universalIds"] = sorted(universals)
    data["referenceIds"] = sorted(WALL_CASES) if references else []
    if len(universals) != UNIVERSAL_TOTAL:
        data["errors"].append(f"Expected {UNIVERSAL_TOTAL} distinct universal cases, observed {len(universals)}")
    elif hashlib.sha256(("\n".join(data["universalIds"]) + "\n").encode()).hexdigest() != UNIVERSAL_ROSTER_SHA256:
        record_invalid("cohort", "universal-roster.json", "Universal test identities differ from the frozen complete roster")
        failures = [item for item in failures if item["id"] in WALL_CASES]
    data["paceProofs"] = {}
    for mode in ("overload", "slow-cpu"):
        name = f"{mode}-receipt.json"
        if not require_files("s4", name) or "s4" not in trusted_slots:
            continue
        try:
            path = inputs / "s4" / name
            check_pace_proof(mode, read(path))
            data["paceProofs"][mode] = hashlib.sha256(path.read_bytes()).hexdigest()
        except (OSError, TypeError, ValueError) as error:
            record_invalid("s4", name, safe_evidence_reason(error))
    if not references:
        data["errors"].append("No successful prequalified reference measurement")
    if browser_result != "success":
        data["errors"].append("A cohort job or generic pace proof did not complete successfully")
        if not failures:
            incomplete.append(f"browser cohort outcome: {browser_result}"
                              if browser_result in ("failure", "cancelled", "skipped")
                              else "browser cohort outcome: unknown")
    if not references and not (missing or invalid or failures or incomplete):
        incomplete.append("No prequalified reference slot finished successfully")
    data["errors"].extend(f"{slot}: missing {', '.join(names)}" for slot, names in missing.items())
    data["status"] = "failed" if data["errors"] else "passed"
    if invalid:
        failure_kind = "EVIDENCE_INVALID"
    elif browser_result in ("cancelled", "skipped") and not failures:
        failure_kind = "RUN_INCOMPLETE"
    elif missing:
        failure_kind = "EVIDENCE_MISSING"
    elif failures:
        failure_kind = "TEST_FAILURE"
    elif data["status"] == "failed":
        failure_kind = "RUN_INCOMPLETE"
    else:
        failure_kind = "PASS"
    data.update(failure_kind=failure_kind, missing_slots=missing, invalid_evidence=invalid,
                failed_test_ids=sorted({item["id"] for item in failures}), failed_tests=failures,
                incomplete_reasons=incomplete, next_action=NEXT_ACTIONS[failure_kind])
    return data


def safe_evidence_reason(error):
    # Assertion messages come from this verifier, not from artifact content.
    # Malformed external values and runner error text must never reach stdout.
    if isinstance(error, json.JSONDecodeError):
        return f"invalid JSON at line {error.lineno}, column {error.colno}"
    if isinstance(error, UnicodeError):
        return "invalid UTF-8"
    if isinstance(error, EvidenceError):
        return str(error)
    if isinstance(error, OSError):
        return "cannot read evidence"
    return "invalid evidence structure"


def qualification_summary(data):
    # Report validated observations even in an interrupted journal. Only
    # completed slots contribute to universalIds and the qualification gate.
    observed_universal = {
        test_id for slot in data["slots"].values() for test_id in slot.get("universal", {}).get("ids", ())
    }
    observed_reference = {
        test_id for slot in data["slots"].values() for test_id in slot.get("reference", {}).get("ids", ())
    }
    yield (f"{data['head']} run={data['run']}/{data['attempt']} {data['failure_kind']} "
           f"(checked {len(observed_universal)}/{UNIVERSAL_TOTAL} universal, {len(observed_reference)}/25 strict reference)")
    for slot, files in data["missing_slots"].items():
        yield f"missing {slot}: {', '.join(files)}"
    for slot, entries in data["invalid_evidence"].items():
        for entry in entries:
            yield f"invalid {slot}/{entry['file']}: {entry['reason']}"
    for failure in data["failed_tests"][:8]:
        reason = f" — {failure['reason']}" if failure["reason"] else ""
        yield f"failed {failure['slot']}: {failure['id']} ({failure['status']}){reason}"
    if len(data["failed_tests"]) > 8:
        yield "Additional verified failures are listed in clock-qualification.json."
    yield from data["incomplete_reasons"]
    yield f"next: {data['next_action']}"


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    verify(len(WALL_CASES) == 25, "clock case roster changed")
    if mode == "pattern" and not args:
        print(clock_selector())
    elif mode == "roster":
        shard, output = args
        roster(shard, Path(output))
    elif mode == "classify":
        (sample,) = args
        print(hardware_class(read(Path(sample))))
    elif mode == "reference" and not args:
        sys.exit(run_reference())
    elif mode == "aggregate":
        head, inputs, output, browser_result, run, attempt = args
        verify(re.fullmatch(r"[a-f0-9]{40}", head), "exact source SHA required")
        data = qualification(head, Path(inputs), browser_result, run, attempt)
        store(Path(output), data)
        print("\n".join(qualification_summary(data)))
        sys.exit(int(data["status"] != "passed"))
    else:
        raise ValueError("unrecognized clock qualification command")
