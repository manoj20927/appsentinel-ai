#!/usr/bin/env python3
"""
Unit, security, and benchmark evaluation tests for AppSentinel AI static worker.
Verifies real AXML/DEX parsing, secret masking, quarantine rejection,
repeatability, scope package binding, and rule manifest integrity.
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "packages" / "test-fixtures" / "generated"
RULES_PATH = ROOT / "packages" / "rules" / "rules.json"
MANIFEST_PATH = ROOT / "packages" / "rules" / "manifest.json"

sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyzer  # noqa: E402


class StaticAnalyzerTests(unittest.TestCase):
    def test_clean_fixture_passes_all_rules_zero_findings(self) -> None:
        res = analyzer.analyze_apk(
            FIXTURES / "clean-fieldwork-v1.0.0.apk",
            RULES_PATH,
            MANIFEST_PATH,
            expected_package="com.acme.fieldwork.pilot",
        )
        self.assertEqual(res["status"], "COMPLETED")
        self.assertEqual(res["findings"], [])
        self.assertEqual(res["metadata"]["packageName"], "com.acme.fieldwork.pilot")
        self.assertEqual(res["metadata"]["versionName"], "1.0.0")
        self.assertEqual(res["metadata"]["debuggable"], False)
        self.assertEqual(len(res["coverage"]), 10)
        self.assertTrue(all(c["status"] == "EXECUTED_PASS" for c in res["coverage"]))
        self.assertTrue(any("Flutter" in clue for clue in res["metadata"]["frameworkClues"]))

    def test_seeded_fixture_detects_expected_rules_and_masks_secret(self) -> None:
        res = analyzer.analyze_apk(
            FIXTURES / "fieldwork-v1.0.0-seeded.apk",
            RULES_PATH,
            MANIFEST_PATH,
            expected_package="com.acme.fieldwork.pilot",
        )
        self.assertEqual(res["status"], "COMPLETED")
        rule_ids = {f["ruleId"] for f in res["findings"]}
        expected = {
            "AND-CFG-001",
            "AND-NET-001",
            "AND-STO-001",
            "AND-PLT-001",
            "AND-SEC-001",
            "AND-LOG-001",
            "AND-CRY-001",
            "AND-DEP-001",
            "AND-PRV-001",
        }
        self.assertEqual(rule_ids, expected)

        # Synthetic secret must NEVER appear unmasked in serialized output
        serialized = json.dumps(res)
        self.assertNotIn("SYNTH_TEST_KEY_99887766554433221100", serialized)
        self.assertIn("***REDACTED***", serialized)

    def test_repeatability_produces_identical_fingerprints(self) -> None:
        r1 = analyzer.analyze_apk(FIXTURES / "fieldwork-v1.0.0-seeded.apk", RULES_PATH, MANIFEST_PATH)
        r2 = analyzer.analyze_apk(FIXTURES / "fieldwork-v1.0.0-seeded.apk", RULES_PATH, MANIFEST_PATH)
        fp1 = sorted(f["fingerprint"] for f in r1["findings"])
        fp2 = sorted(f["fingerprint"] for f in r2["findings"])
        self.assertEqual(fp1, fp2)

    def test_patched_fixture_fixes_issues_but_retains_allow_backup(self) -> None:
        res = analyzer.analyze_apk(
            FIXTURES / "fieldwork-v1.1.0-patched.apk",
            RULES_PATH,
            MANIFEST_PATH,
            expected_package="com.acme.fieldwork.pilot",
        )
        self.assertEqual(res["status"], "COMPLETED")
        rule_ids = {f["ruleId"] for f in res["findings"]}
        self.assertIn("AND-STO-001", rule_ids)
        self.assertNotIn("AND-CFG-001", rule_ids)
        self.assertNotIn("AND-NET-001", rule_ids)
        self.assertNotIn("AND-SEC-001", rule_ids)
        self.assertNotIn("AND-DEP-001", rule_ids)

    def test_disabled_rule_marks_skipped_and_partial_status(self) -> None:
        res = analyzer.analyze_apk(
            FIXTURES / "fieldwork-v1.1.0-patched.apk",
            RULES_PATH,
            MANIFEST_PATH,
            disabled_rules={"AND-NET-001"},
        )
        self.assertEqual(res["status"], "PARTIAL")
        net_cov = next(c for c in res["coverage"] if c["ruleId"] == "AND-NET-001")
        self.assertEqual(net_cov["status"], "SKIPPED")

    def test_rejects_malformed_zipslip_bomb_and_symlink(self) -> None:
        for fname in [
            "malformed-not-zip.apk",
            "path-traversal-zipslip.apk",
            "decompression-bomb.apk",
            "symlink-attack.apk",
        ]:
            with self.subTest(fixture=fname):
                res = analyzer.analyze_apk(FIXTURES / fname, RULES_PATH, MANIFEST_PATH)
                self.assertEqual(res["status"], "REJECTED")
                self.assertIsNotNone(res["rejectionReason"])
                self.assertEqual(res["findings"], [])

    def test_rejects_package_scope_mismatch(self) -> None:
        res = analyzer.analyze_apk(
            FIXTURES / "clean-fieldwork-v1.0.0.apk",
            RULES_PATH,
            MANIFEST_PATH,
            expected_package="com.other.unrelated.app",
        )
        self.assertEqual(res["status"], "REJECTED")
        self.assertIn("does not match authorized project scope", res["rejectionReason"])

    def test_rejects_tampered_rules_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            bad_manifest = Path(tmp) / "manifest.json"
            bad_manifest.write_text(json.dumps({"canonicalDigestSha256": "0" * 64}), encoding="utf-8")
            with self.assertRaises(RuntimeError):
                analyzer.analyze_apk(FIXTURES / "clean-fieldwork-v1.0.0.apk", RULES_PATH, bad_manifest)


if __name__ == "__main__":
    unittest.main()
