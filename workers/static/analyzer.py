#!/usr/bin/env python3
"""
AppSentinel AI — Isolated Android APK Static Analyzer Worker (P0-B).
Reads a single quarantined APK path, verifies the SHA-256 rule bundle manifest,
parses real binary AndroidManifest.xml (AXML) and classes*.dex string tables in memory
(never extracting archive entries to disk), masks all secret-like literals before output,
and emits deterministic findings + explicit per-rule coverage records as JSON on stdout.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import resource
import stat
import struct
import sys
import time
import zipfile
from pathlib import Path
from typing import Any

SCANNER_NAME = "appsentinel-android-static"
SCANNER_VERSION = "1.0.0"

MAX_ENTRIES = 10_000
MAX_TOTAL_UNCOMPRESSED_BYTES = 250 * 1024 * 1024  # 250 MiB
MAX_SINGLE_ENTRY_BYTES = 64 * 1024 * 1024  # 64 MiB
MAX_COMPRESSION_RATIO = 50.0
MIN_RATIO_CHECK_BYTES = 1 * 1024 * 1024  # 1 MiB

# AXML chunk types
RES_XML_TYPE = 0x0003
RES_STRING_POOL_TYPE = 0x0001
RES_XML_RESOURCE_MAP_TYPE = 0x0180
RES_XML_START_ELEMENT_TYPE = 0x0102
UTF8_FLAG = 1 << 8

TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_HEX = 0x11
TYPE_INT_BOOLEAN = 0x12

SENSITIVE_PERMISSIONS = {
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.ACCESS_BACKGROUND_LOCATION",
    "android.permission.CAMERA",
    "android.permission.RECORD_AUDIO",
    "android.permission.READ_CONTACTS",
    "android.permission.READ_SMS",
    "android.permission.READ_EXTERNAL_STORAGE",
    "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.READ_PHONE_STATE",
}

SECRET_REGEXES = [
    ("synthetic_test_key", re.compile(r"SYNTH_TEST_KEY_[A-Za-z0-9_-]{8,}")),
    ("gateway_secret_key", re.compile(r"\b(?:sk_live|sk_test|rk_live|rk_test|whsec|rzp_live|rzp_test)_[A-Za-z0-9]{8,}\b")),
    ("aws_access_key_id", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z\-_]{35}\b")),
    ("github_pat", re.compile(r"\bghp_[A-Za-z0-9]{20,}\b")),
]

WEAK_CRYPTO_INDICATORS = [
    ("AES/ECB", "ECB cipher mode lacks semantic security / authentication"),
    ("DES/ECB", "Obsolete DES cipher in ECB mode"),
    ("ALLOW_ALL_HOSTNAME_VERIFIER", "Permissive TLS hostname verification indicator"),
    ("TrustAllCerts", "Permissive X509TrustManager indicator"),
]


def apply_resource_limits() -> None:
    try:
        resource.setrlimit(resource.RLIMIT_CPU, (15, 20))
    except (ValueError, OSError):
        pass
    try:
        # Limit file writes; worker writes only JSON to stdout
        resource.setrlimit(resource.RLIMIT_FSIZE, (10 * 1024 * 1024, 10 * 1024 * 1024))
    except (ValueError, OSError):
        pass


def mask_secret(value: str) -> str:
    s = value.strip()
    if len(s) <= 8:
        return "***REDACTED***"
    return f"{s[:4]}***REDACTED***{s[-4:]}"


def redact_text(text: str) -> str:
    out = text
    for _, regex in SECRET_REGEXES:
        out = regex.sub(lambda m: mask_secret(m.group(0)), out)
    out = re.sub(r"\bBearer\s+[A-Za-z0-9\-._~+/]+=*\b", "Bearer ***REDACTED***", out, flags=re.I)
    return out


def stable_fingerprint(rule_id: str, component: str, discriminator: str) -> str:
    raw = f"{rule_id}|{component}|{discriminator}".encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:32]


def load_and_verify_ruleset(rules_path: Path, manifest_path: Path) -> tuple[dict[str, Any], str]:
    rules_raw = rules_path.read_text(encoding="utf-8")
    ruleset = json.loads(rules_raw)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    canonical = json.dumps(ruleset, separators=(",", ":"), ensure_ascii=False)
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    expected = manifest.get("canonicalDigestSha256")
    if digest != expected:
        raise RuntimeError(f"Ruleset SHA-256 verification failed (expected {expected}, got {digest})")
    return ruleset, digest


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(65536)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def validate_zip_quarantine(path: Path) -> tuple[bool, str | None, int, int]:
    """Validates archive safety strictly from ZIP central directory without extracting."""
    try:
        with path.open("rb") as fh:
            magic = fh.read(4)
        if magic not in (b"PK\x03\x04", b"PK\x05\x06"):
            return False, "File does not begin with a valid APK/ZIP signature.", 0, 0
    except OSError as exc:
        return False, f"Unable to read artifact: {exc}", 0, 0

    try:
        with zipfile.ZipFile(path, "r") as zf:
            infos = zf.infolist()
            if len(infos) == 0:
                return False, "Archive contains zero entries.", 0, 0
            if len(infos) > MAX_ENTRIES:
                return False, f"Archive entry count ({len(infos)}) exceeds limit ({MAX_ENTRIES}).", len(infos), 0

            total_uncompressed = 0
            for info in infos:
                name = info.filename
                if "\x00" in name:
                    return False, f"Rejected archive entry containing null byte.", len(infos), total_uncompressed
                if name.startswith("/") or name.startswith("\\") or re.match(r"^[A-Za-z]:", name):
                    return False, f"Rejected absolute path entry: {name}", len(infos), total_uncompressed
                normalized_parts = name.replace("\\", "/").split("/")
                if ".." in normalized_parts:
                    return False, f"Rejected path traversal (zip-slip) entry: {name}", len(infos), total_uncompressed
                mode = info.external_attr >> 16
                if stat.S_ISLNK(mode):
                    return False, f"Rejected symbolic link entry in archive: {name}", len(infos), total_uncompressed
                if info.file_size > MAX_SINGLE_ENTRY_BYTES:
                    return (
                        False,
                        f"Rejected oversized archive entry ({info.file_size} bytes): {name}",
                        len(infos),
                        total_uncompressed,
                    )
                if info.file_size >= MIN_RATIO_CHECK_BYTES:
                    ratio = info.file_size / max(info.compress_size, 1)
                    if ratio > MAX_COMPRESSION_RATIO:
                        return (
                            False,
                            f"Rejected suspected decompression bomb entry ({ratio:.1f}x ratio): {name}",
                            len(infos),
                            total_uncompressed,
                        )
                total_uncompressed += info.file_size
                if total_uncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES:
                    return (
                        False,
                        f"Rejected archive exceeding total uncompressed size cap ({MAX_TOTAL_UNCOMPRESSED_BYTES} bytes).",
                        len(infos),
                        total_uncompressed,
                    )
            return True, None, len(infos), total_uncompressed
    except zipfile.BadZipFile:
        return False, "Malformed or truncated ZIP/APK archive.", 0, 0


def parse_axml_string_pool(data: bytes, offset: int, chunk_size: int) -> list[str]:
    if offset + 28 > len(data):
        raise ValueError("Truncated AXML string pool header")
    _, header_size, _, string_count, _style_count, flags, strings_start, _ = struct.unpack_from(
        "<HHIIIIII", data, offset
    )
    is_utf8 = bool(flags & UTF8_FLAG)
    offsets_base = offset + header_size
    pool_data_base = offset + strings_start
    strings: list[str] = []

    for i in range(string_count):
        str_rel_off = struct.unpack_from("<I", data, offsets_base + i * 4)[0]
        pos = pool_data_base + str_rel_off
        if pos >= offset + chunk_size:
            strings.append("")
            continue
        if is_utf8:
            # Skip UTF-16 length (1-2 bytes)
            first = data[pos]
            pos += 2 if (first & 0x80) else 1
            byte_len = data[pos]
            if byte_len & 0x80:
                byte_len = ((byte_len & 0x7F) << 8) | data[pos + 1]
                pos += 2
            else:
                pos += 1
            raw = data[pos : pos + byte_len]
            strings.append(raw.decode("utf-8", errors="replace"))
        else:
            char_len = struct.unpack_from("<H", data, pos)[0]
            pos += 2
            if char_len & 0x8000:
                low = struct.unpack_from("<H", data, pos)[0]
                char_len = ((char_len & 0x7FFF) << 16) | low
                pos += 2
            raw = data[pos : pos + char_len * 2]
            strings.append(raw.decode("utf-16le", errors="replace"))
    return strings


def parse_axml_manifest(data: bytes) -> dict[str, Any]:
    """Decodes real Android binary XML (AXML) into structured manifest fields."""
    if len(data) < 8:
        raise ValueError("AndroidManifest.xml too small to be AXML")
    root_type, root_header_size, root_size = struct.unpack_from("<HHI", data, 0)
    if root_type != RES_XML_TYPE:
        raise ValueError(f"Unsupported AndroidManifest.xml header type 0x{root_type:04x}")

    pos = root_header_size
    end = min(len(data), root_size)
    strings: list[str] = []

    result: dict[str, Any] = {
        "packageName": None,
        "versionName": None,
        "versionCode": None,
        "minSdkVersion": None,
        "targetSdkVersion": None,
        "debuggable": None,
        "allowBackup": None,
        "usesCleartextTraffic": None,
        "permissions": [],
        "components": [],
    }

    while pos + 8 <= end:
        chunk_type, header_size, chunk_size = struct.unpack_from("<HHI", data, pos)
        if chunk_size < 8 or pos + chunk_size > end:
            break

        if chunk_type == RES_STRING_POOL_TYPE:
            strings = parse_axml_string_pool(data, pos, chunk_size)
        elif chunk_type == RES_XML_START_ELEMENT_TYPE and pos + 36 <= end:
            # Node header (16 bytes) + attrExt (20 bytes)
            _line, _comment = struct.unpack_from("<II", data, pos + 8)
            _ns_idx, name_idx, attr_start, attr_size, attr_count = struct.unpack_from("<IIHHH", data, pos + 16)
            tag_name = strings[name_idx] if 0 <= name_idx < len(strings) else ""
            attrs_base = pos + header_size + attr_start
            attrs: dict[str, Any] = {}
            for a_i in range(attr_count):
                a_off = attrs_base + a_i * attr_size
                if a_off + 20 > pos + chunk_size:
                    break
                _a_ns, a_name_idx, a_raw_val, _val_size, _res0, val_type, val_data = struct.unpack_from(
                    "<IIIHBBi", data, a_off
                )
                attr_name = strings[a_name_idx] if 0 <= a_name_idx < len(strings) else ""
                if val_type == TYPE_STRING:
                    s_idx = val_data if val_data >= 0 else a_raw_val
                    attrs[attr_name] = strings[s_idx] if 0 <= s_idx < len(strings) else ""
                elif val_type == TYPE_INT_BOOLEAN:
                    attrs[attr_name] = val_data != 0
                elif val_type in (TYPE_INT_DEC, TYPE_INT_HEX):
                    attrs[attr_name] = int(val_data)
                elif a_raw_val != 0xFFFFFFFF and a_raw_val < len(strings):
                    attrs[attr_name] = strings[a_raw_val]

            if tag_name == "manifest":
                result["packageName"] = attrs.get("package")
                if "versionName" in attrs:
                    result["versionName"] = str(attrs["versionName"])
                if "versionCode" in attrs:
                    result["versionCode"] = str(attrs["versionCode"])
            elif tag_name == "uses-sdk":
                if isinstance(attrs.get("minSdkVersion"), int):
                    result["minSdkVersion"] = attrs["minSdkVersion"]
                if isinstance(attrs.get("targetSdkVersion"), int):
                    result["targetSdkVersion"] = attrs["targetSdkVersion"]
            elif tag_name == "uses-permission":
                perm_name = attrs.get("name")
                if isinstance(perm_name, str) and perm_name:
                    result["permissions"].append(perm_name)
            elif tag_name == "application":
                if "debuggable" in attrs:
                    result["debuggable"] = bool(attrs["debuggable"])
                if "allowBackup" in attrs:
                    result["allowBackup"] = bool(attrs["allowBackup"])
                if "usesCleartextTraffic" in attrs:
                    result["usesCleartextTraffic"] = bool(attrs["usesCleartextTraffic"])
            elif tag_name in ("activity", "service", "receiver", "provider"):
                result["components"].append(
                    {
                        "type": tag_name,
                        "name": str(attrs.get("name", "<unnamed>")),
                        "exported": bool(attrs.get("exported", False)),
                        "permission": attrs.get("permission"),
                    }
                )

        pos += chunk_size

    return result


def read_uleb128(data: bytes, pos: int) -> tuple[int, int]:
    value = 0
    shift = 0
    while pos < len(data) and shift < 35:
        b = data[pos]
        pos += 1
        value |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            break
        shift += 7
    return value, pos


def extract_dex_strings(data: bytes, max_strings: int = 50_000) -> list[str]:
    """Reads the real DEX string_ids pool from a DEX file."""
    if len(data) < 0x70 or not data.startswith(b"dex\n"):
        raise ValueError("Invalid DEX header magic")
    string_ids_size, string_ids_off = struct.unpack_from("<II", data, 56)
    count = min(string_ids_size, max_strings)
    extracted: list[str] = []

    for i in range(count):
        id_off = string_ids_off + i * 4
        if id_off + 4 > len(data):
            break
        str_data_off = struct.unpack_from("<I", data, id_off)[0]
        if str_data_off >= len(data):
            continue
        _utf16_len, p = read_uleb128(data, str_data_off)
        nul = data.find(b"\x00", p, min(len(data), p + 4096))
        if nul == -1:
            continue
        extracted.append(data[p:nul].decode("utf-8", errors="replace"))
    return extracted


def analyze_apk(
    artifact_path: Path,
    rules_path: Path,
    manifest_path: Path,
    expected_package: str | None = None,
    disabled_rules: set[str] | None = None,
) -> dict[str, Any]:
    start_ms = time.monotonic() * 1000.0
    disabled = disabled_rules or set()

    ruleset, ruleset_digest = load_and_verify_ruleset(rules_path, manifest_path)
    rules_by_id = {r["ruleId"]: r for r in ruleset["rules"]}
    advisories = ruleset.get("vulnerableDependencyAdvisories", [])

    sha256 = compute_sha256(artifact_path)
    file_size = artifact_path.stat().st_size

    safe, reject_reason, entry_count, total_uncompressed = validate_zip_quarantine(artifact_path)
    if not safe:
        coverage = [
            {
                "ruleId": r["ruleId"],
                "ruleVersion": r["ruleVersion"],
                "status": "ERROR",
                "reason": f"Quarantine rejected archive: {reject_reason}",
            }
            for r in ruleset["rules"]
        ]
        return {
            "schemaVersion": "1.0.0",
            "scannerName": SCANNER_NAME,
            "scannerVersion": SCANNER_VERSION,
            "rulesetVersion": ruleset["rulesetVersion"],
            "rulesetDigestSha256": ruleset_digest,
            "status": "REJECTED",
            "rejectionReason": reject_reason,
            "durationMs": max(1, int(time.monotonic() * 1000.0 - start_ms)),
            "metadata": None,
            "findings": [],
            "coverage": coverage,
            "limitations": [
                "Archive failed quarantine safety checks before static analysis.",
            ],
        }

    findings: list[dict[str, Any]] = []
    coverage_map: dict[str, dict[str, Any]] = {}
    limitations: list[str] = [
        "Static Android APK checks inspect AndroidManifest.xml (AXML), classes*.dex string pools, META-INF signature files, and META-INF/*.version metadata only.",
        "Obfuscated native binaries (.so), encrypted payloads, dynamic runtime flows, and backend business logic are outside static scope.",
        "Secret-like findings are never validated against external services and are always masked before persistence.",
    ]

    detected_facts: list[str] = []
    framework_clues: list[str] = []
    signature_entries: list[str] = []
    dependencies: list[dict[str, str]] = []
    manifest_info: dict[str, Any] | None = None
    manifest_error: str | None = None
    dex_strings: list[str] = []
    dex_file_count = 0
    dex_error: str | None = None

    with zipfile.ZipFile(artifact_path, "r") as zf:
        names = zf.namelist()
        detected_facts.append(f"ZIP entries inspected: {len(names)}")

        # Framework clues (clearly separated from facts)
        for name in names:
            if name.endswith("libflutter.so"):
                framework_clues.append(f"Flutter runtime clue ({name})")
            elif name.endswith("libreactnativejni.so") or name == "assets/index.android.bundle":
                framework_clues.append(f"React Native bundle/runtime clue ({name})")
            elif name.startswith("META-INF/") and (
                name.endswith(".SF") or name.endswith(".RSA") or name.endswith(".DSA") or name.endswith(".EC")
            ):
                signature_entries.append(name)
            elif name.startswith("META-INF/") and name.endswith(".version"):
                dep_name = name[len("META-INF/") : -len(".version")]
                ver_raw = zf.read(name).decode("utf-8", errors="replace").strip().splitlines()
                version = ver_raw[0].strip() if ver_raw else "unknown"
                dependencies.append({"name": dep_name, "version": version, "sourceEntry": name})

        if "AndroidManifest.xml" in names:
            try:
                manifest_info = parse_axml_manifest(zf.read("AndroidManifest.xml"))
                if manifest_info.get("packageName"):
                    detected_facts.append(f"Manifest package: {manifest_info['packageName']}")
                if manifest_info.get("versionName"):
                    detected_facts.append(
                        f"Manifest version: {manifest_info['versionName']} (code {manifest_info.get('versionCode') or 'unknown'})"
                    )
            except Exception as exc:
                manifest_error = f"Unable to decode AndroidManifest.xml: {exc}"
        else:
            manifest_error = "AndroidManifest.xml entry not found in APK."

        dex_entries = [n for n in names if re.match(r"^classes\d*\.dex$", n)]
        dex_file_count = len(dex_entries)
        detected_facts.append(f"DEX bytecode files found: {dex_file_count}")
        for d_name in dex_entries:
            try:
                dex_strings.extend(extract_dex_strings(zf.read(d_name)))
            except Exception as exc:
                dex_error = f"Unable to parse {d_name}: {exc}"

    if expected_package and manifest_info and manifest_info.get("packageName"):
        if manifest_info["packageName"] != expected_package:
            coverage = [
                {
                    "ruleId": r["ruleId"],
                    "ruleVersion": r["ruleVersion"],
                    "status": "ERROR",
                    "reason": f"Scope mismatch: APK package '{manifest_info['packageName']}' does not match authorized scope package '{expected_package}'.",
                }
                for r in ruleset["rules"]
            ]
            return {
                "schemaVersion": "1.0.0",
                "scannerName": SCANNER_NAME,
                "scannerVersion": SCANNER_VERSION,
                "rulesetVersion": ruleset["rulesetVersion"],
                "rulesetDigestSha256": ruleset_digest,
                "status": "REJECTED",
                "rejectionReason": f"APK package '{manifest_info['packageName']}' does not match authorized project scope '{expected_package}'.",
                "durationMs": max(1, int(time.monotonic() * 1000.0 - start_ms)),
                "metadata": None,
                "findings": [],
                "coverage": coverage,
                "limitations": limitations,
            }

    def set_cov(rule_id: str, status: str, reason: str | None = None) -> None:
        rule = rules_by_id[rule_id]
        coverage_map[rule_id] = {
            "ruleId": rule_id,
            "ruleVersion": rule["ruleVersion"],
            "status": status,
            "reason": reason,
        }

    def add_finding(
        rule_id: str,
        component: str,
        discriminator: str,
        summary: str,
        expected_behavior: str,
        observed_behavior: str,
        evidence_redacted: str,
        impact_rationale: str,
        source_location: str | None = None,
    ) -> None:
        rule = rules_by_id[rule_id]
        findings.append(
            {
                "ruleId": rule_id,
                "ruleVersion": rule["ruleVersion"],
                "category": rule["category"],
                "standardControlRefs": rule["standardControlRefs"],
                "severity": rule["severity"],
                "confidence": rule["confidence"],
                "title": rule["title"],
                "summary": redact_text(summary),
                "affectedComponent": component,
                "sourceLocation": source_location,
                "expectedBehavior": expected_behavior,
                "observedBehavior": redact_text(observed_behavior),
                "evidenceRedacted": redact_text(evidence_redacted),
                "remediation": rule["remediation"],
                "impactRationale": impact_rationale,
                "fingerprint": stable_fingerprint(rule_id, component, discriminator),
            }
        )

    # Helper to execute or skip manifest rules
    def check_manifest_ready(rule_id: str) -> bool:
        if rule_id in disabled:
            set_cov(rule_id, "SKIPPED", "Rule skipped by explicit scan configuration.")
            return False
        if manifest_info is None:
            set_cov(rule_id, "UNSUPPORTED", manifest_error or "AndroidManifest.xml unavailable.")
            return False
        return True

    # AND-CFG-001: Debuggable
    if check_manifest_ready("AND-CFG-001"):
        if manifest_info and manifest_info.get("debuggable") is True:
            add_finding(
                "AND-CFG-001",
                "AndroidManifest.xml",
                "application:debuggable=true",
                "android:debuggable is explicitly set to true in AndroidManifest.xml.",
                "Release builds must set android:debuggable=\"false\".",
                "Observed android:debuggable=\"true\" on <application>.",
                "AndroidManifest.xml -> <application android:debuggable=\"true\">",
                "Allows attaching debuggers and inspecting runtime state on accessible devices.",
                "AndroidManifest.xml:<application>",
            )
            set_cov("AND-CFG-001", "EXECUTED_FAIL", "Detected debuggable=true.")
        else:
            set_cov("AND-CFG-001", "EXECUTED_PASS", None)

    # AND-NET-001: Cleartext traffic
    if check_manifest_ready("AND-NET-001"):
        if manifest_info and manifest_info.get("usesCleartextTraffic") is True:
            add_finding(
                "AND-NET-001",
                "AndroidManifest.xml",
                "application:usesCleartextTraffic=true",
                "android:usesCleartextTraffic is explicitly enabled in AndroidManifest.xml.",
                "Release builds should enforce HTTPS and set android:usesCleartextTraffic=\"false\".",
                "Observed android:usesCleartextTraffic=\"true\" on <application>.",
                "AndroidManifest.xml -> <application android:usesCleartextTraffic=\"true\">",
                "Permits unencrypted HTTP network requests susceptible to interception on untrusted networks.",
                "AndroidManifest.xml:<application>",
            )
            set_cov("AND-NET-001", "EXECUTED_FAIL", "Detected usesCleartextTraffic=true.")
        else:
            set_cov("AND-NET-001", "EXECUTED_PASS", None)

    # AND-STO-001: allowBackup
    if check_manifest_ready("AND-STO-001"):
        if manifest_info and manifest_info.get("allowBackup") is True:
            add_finding(
                "AND-STO-001",
                "AndroidManifest.xml",
                "application:allowBackup=true",
                "android:allowBackup is enabled without explicit restriction in AndroidManifest.xml.",
                "Release builds should disable backup or apply strict dataExtractionRules.",
                "Observed android:allowBackup=\"true\" on <application>.",
                "AndroidManifest.xml -> <application android:allowBackup=\"true\">",
                "May allow application data extraction via device backup tooling if sensitive state is stored locally.",
                "AndroidManifest.xml:<application>",
            )
            set_cov("AND-STO-001", "EXECUTED_FAIL", "Detected allowBackup=true.")
        else:
            set_cov("AND-STO-001", "EXECUTED_PASS", None)

    # AND-PLT-001: Exported components without permission guard
    if check_manifest_ready("AND-PLT-001"):
        unprotected = [
            c
            for c in (manifest_info.get("components", []) if manifest_info else [])
            if c.get("exported") and not c.get("permission")
        ]
        if unprotected:
            for comp in unprotected:
                comp_label = f"{comp['type']}:{comp['name']}"
                add_finding(
                    "AND-PLT-001",
                    comp_label,
                    f"exported-no-perm:{comp_label}",
                    f"Exported {comp['type']} '{comp['name']}' does not declare an explicit android:permission guard.",
                    "Internal components should set android:exported=\"false\" or require explicit permission protection.",
                    f"Observed <{comp['type']} android:name=\"{comp['name']}\" android:exported=\"true\"> without android:permission.",
                    f"AndroidManifest.xml -> <{comp['type']} name=\"{comp['name']}\" exported=\"true\" permission=\"(none)\">",
                    "Unprotected exported components can be invoked by other installed applications on the device.",
                    f"AndroidManifest.xml:<{comp['type']}>",
                )
            set_cov("AND-PLT-001", "EXECUTED_FAIL", f"Found {len(unprotected)} unprotected exported component(s).")
        else:
            set_cov("AND-PLT-001", "EXECUTED_PASS", None)

    # AND-PRV-001: Sensitive declared permissions
    if check_manifest_ready("AND-PRV-001"):
        declared_sensitive = sorted(
            p for p in (manifest_info.get("permissions", []) if manifest_info else []) if p in SENSITIVE_PERMISSIONS
        )
        if declared_sensitive:
            add_finding(
                "AND-PRV-001",
                "AndroidManifest.xml",
                "sensitive-permissions:" + ",".join(declared_sensitive),
                f"Manifest declares {len(declared_sensitive)} sensitive runtime permission(s): {', '.join(declared_sensitive)}.",
                "Declare only permissions strictly required for documented user features.",
                f"Declared permissions: {', '.join(declared_sensitive)} (declared metadata only; runtime usage not observed).",
                "AndroidManifest.xml -> uses-permission: " + ", ".join(declared_sensitive),
                "Requires privacy review to confirm user disclosure and least-privilege access.",
                "AndroidManifest.xml:<uses-permission>",
            )
            set_cov("AND-PRV-001", "EXECUTED_FAIL", f"{len(declared_sensitive)} sensitive permission(s) inventoried.")
        else:
            set_cov("AND-PRV-001", "EXECUTED_PASS", None)

    # Helper for DEX rules
    def check_dex_ready(rule_id: str) -> bool:
        if rule_id in disabled:
            set_cov(rule_id, "SKIPPED", "Rule skipped by explicit scan configuration.")
            return False
        if dex_file_count == 0:
            set_cov(rule_id, "UNSUPPORTED", "No classes*.dex files present in archive.")
            return False
        if dex_error and not dex_strings:
            set_cov(rule_id, "ERROR", dex_error)
            return False
        return True

    # AND-SEC-001: Candidate hardcoded secret-like literals (ALWAYS MASKED)
    if check_dex_ready("AND-SEC-001"):
        secret_hits: list[tuple[str, str]] = []
        seen_hashes: set[str] = set()
        for s in dex_strings:
            for kind, regex in SECRET_REGEXES:
                for match in regex.finditer(s):
                    raw_val = match.group(0)
                    val_hash = hashlib.sha256(raw_val.encode("utf-8")).hexdigest()[:12]
                    if val_hash not in seen_hashes:
                        seen_hashes.add(val_hash)
                        secret_hits.append((kind, mask_secret(raw_val)))
        if secret_hits:
            for kind, masked in secret_hits:
                add_finding(
                    "AND-SEC-001",
                    "classes.dex",
                    f"secret:{kind}:{masked}",
                    f"Detected candidate secret-like literal ({kind}) in DEX string pool. Value has been masked.",
                    "Do not embed static API secrets or private keys in mobile client binaries.",
                    f"Observed masked literal '{masked}' matching pattern '{kind}'.",
                    f"classes.dex string pool match -> {kind}: {masked}",
                    "Hardcoded credentials can be extracted from distributed binaries and abused if privileged.",
                    "classes.dex:string_pool",
                )
            set_cov("AND-SEC-001", "EXECUTED_FAIL", f"Detected {len(secret_hits)} masked secret-like candidate(s).")
        else:
            set_cov("AND-SEC-001", "EXECUTED_PASS", None)

    # AND-LOG-001: Candidate sensitive logging callsite
    if check_dex_ready("AND-LOG-001"):
        has_android_log = any("Landroid/util/Log;" in s or "Log.d" in s or "Log.v" in s for s in dex_strings)
        sensitive_log_msgs = [
            s
            for s in dex_strings
            if ("Log." in s or "debug" in s.lower())
            and any(k in s.lower() for k in ("token", "password", "secret", "session"))
        ]
        if has_android_log and sensitive_log_msgs:
            sample = redact_text(sensitive_log_msgs[0][:120])
            add_finding(
                "AND-LOG-001",
                "classes.dex",
                "sensitive-log-callsite",
                "Candidate sensitive logging callsite referencing token/password/session strings in DEX.",
                "Strip verbose/debug logging calls containing sensitive fields in release builds.",
                f"Static DEX reference to Android logging alongside sensitive log string clue: '{sample}'. Static presence does not prove runtime emission.",
                f"classes.dex -> Landroid/util/Log; + '{sample}'",
                "Debug logs on shared or compromised test devices may expose session material if executed.",
                "classes.dex:string_pool",
            )
            set_cov("AND-LOG-001", "EXECUTED_FAIL", "Detected candidate sensitive logging callsite.")
        else:
            set_cov("AND-LOG-001", "EXECUTED_PASS", None)

    # AND-CRY-001: Weak crypto / TLS indicators
    if check_dex_ready("AND-CRY-001"):
        crypto_hits = []
        for token, note in WEAK_CRYPTO_INDICATORS:
            if any(token in s for s in dex_strings):
                crypto_hits.append((token, note))
        if crypto_hits:
            for token, note in crypto_hits:
                add_finding(
                    "AND-CRY-001",
                    "classes.dex",
                    f"weak-crypto:{token}",
                    f"Detected weak cryptographic/TLS indicator '{token}' in DEX strings.",
                    "Use authenticated encryption (AES/GCM) and strict TLS certificate/hostname verification.",
                    f"Observed string literal indicator '{token}': {note}.",
                    f"classes.dex -> literal '{token}'",
                    "Weak cryptographic primitives or disabled hostname checks undermine confidentiality and transport security.",
                    "classes.dex:string_pool",
                )
            set_cov("AND-CRY-001", "EXECUTED_FAIL", f"Detected {len(crypto_hits)} weak crypto/TLS indicator(s).")
        else:
            set_cov("AND-CRY-001", "EXECUTED_PASS", None)

    # AND-DEP-001: Known vulnerable dependency version in META-INF/*.version
    if "AND-DEP-001" in disabled:
        set_cov("AND-DEP-001", "SKIPPED", "Rule skipped by explicit scan configuration.")
    else:
        dep_hits = 0
        for dep in dependencies:
            for adv in advisories:
                if dep["name"] == adv["packageName"] and dep["version"] in adv["affectedVersions"]:
                    dep_hits += 1
                    add_finding(
                        "AND-DEP-001",
                        dep["sourceEntry"],
                        f"dep:{dep['name']}:{dep['version']}:{adv['advisoryRef']}",
                        f"Dependency {dep['name']} version {dep['version']} matches advisory {adv['advisoryRef']}.",
                        f"Upgrade {dep['name']} to version {adv['fixedVersion']} or later.",
                        f"Observed {dep['sourceEntry']} == {dep['version']} (affected: {', '.join(adv['affectedVersions'])}). Version match does not by itself prove exploitability.",
                        f"{dep['sourceEntry']} -> {dep['version']} ({adv['advisoryRef']})",
                        adv["summary"],
                        dep["sourceEntry"],
                    )
        if dep_hits > 0:
            set_cov("AND-DEP-001", "EXECUTED_FAIL", f"{dep_hits} dependency advisory match(es).")
        elif len(dependencies) == 0:
            set_cov("AND-DEP-001", "EXECUTED_PASS", "No META-INF/*.version descriptors present (partial SBOM visibility).")
        else:
            set_cov("AND-DEP-001", "EXECUTED_PASS", f"Checked {len(dependencies)} META-INF dependency version(s).")

    # AND-SIG-001: META-INF signature entries
    if "AND-SIG-001" in disabled:
        set_cov("AND-SIG-001", "SKIPPED", "Rule skipped by explicit scan configuration.")
    else:
        has_sf = any(e.endswith(".SF") for e in signature_entries)
        has_cert = any(e.endswith((".RSA", ".DSA", ".EC")) for e in signature_entries)
        if not (has_sf and has_cert):
            add_finding(
                "AND-SIG-001",
                "META-INF/",
                "missing-meta-inf-signature",
                "APK archive does not contain META-INF/*.SF and certificate block entries (.RSA/.DSA/.EC).",
                "Release APKs should be signed via your authorized release signing workflow.",
                f"Observed META-INF signature entries: {signature_entries or ['none']}.",
                "META-INF/ signature inspection -> missing .SF or certificate block",
                "Unsigned or improperly signed packages cannot be distributed safely and lack build provenance.",
                "META-INF/",
            )
            set_cov("AND-SIG-001", "EXECUTED_FAIL", "Missing META-INF signature files.")
        else:
            detected_facts.append(f"META-INF signature entries present: {len(signature_entries)}")
            set_cov("AND-SIG-001", "EXECUTED_PASS", None)

    coverage_list = [coverage_map[r["ruleId"]] for r in ruleset["rules"] if r["ruleId"] in coverage_map]
    has_non_exec = any(c["status"] in ("SKIPPED", "UNSUPPORTED", "ERROR") for c in coverage_list)
    overall_status = "PARTIAL" if has_non_exec else "COMPLETED"

    metadata = {
        "sha256": sha256,
        "fileSizeBytes": file_size,
        "entryCount": entry_count,
        "uncompressedTotalBytes": total_uncompressed,
        "packageName": manifest_info.get("packageName") if manifest_info else None,
        "versionName": manifest_info.get("versionName") if manifest_info else None,
        "versionCode": manifest_info.get("versionCode") if manifest_info else None,
        "minSdkVersion": manifest_info.get("minSdkVersion") if manifest_info else None,
        "targetSdkVersion": manifest_info.get("targetSdkVersion") if manifest_info else None,
        "debuggable": manifest_info.get("debuggable") if manifest_info else None,
        "allowBackup": manifest_info.get("allowBackup") if manifest_info else None,
        "usesCleartextTraffic": manifest_info.get("usesCleartextTraffic") if manifest_info else None,
        "permissions": manifest_info.get("permissions", []) if manifest_info else [],
        "exportedComponents": [
            f"{c['type']}:{c['name']}"
            for c in (manifest_info.get("components", []) if manifest_info else [])
            if c.get("exported")
        ],
        "signatureEntries": signature_entries,
        "detectedFacts": detected_facts,
        "frameworkClues": framework_clues,
        "dependencies": dependencies,
    }

    return {
        "schemaVersion": "1.0.0",
        "scannerName": SCANNER_NAME,
        "scannerVersion": SCANNER_VERSION,
        "rulesetVersion": ruleset["rulesetVersion"],
        "rulesetDigestSha256": ruleset_digest,
        "status": overall_status,
        "rejectionReason": None,
        "durationMs": max(1, int(time.monotonic() * 1000.0 - start_ms)),
        "metadata": metadata,
        "findings": findings,
        "coverage": coverage_list,
        "limitations": limitations,
    }


def main() -> int:
    apply_resource_limits()
    parser = argparse.ArgumentParser(description="AppSentinel AI Isolated Android Static Worker")
    parser.add_argument("--artifact", required=True, help="Path to quarantined APK file")
    parser.add_argument("--rules", required=True, help="Path to rules.json")
    parser.add_argument("--manifest", required=True, help="Path to rules manifest.json")
    parser.add_argument("--expected-package", default=None, help="Authorized package identifier")
    parser.add_argument("--disabled-rules", default="", help="Comma-separated rule IDs to skip")
    args = parser.parse_args()

    disabled = {r.strip() for r in args.disabled_rules.split(",") if r.strip()}
    try:
        output = analyze_apk(
            artifact_path=Path(args.artifact),
            rules_path=Path(args.rules),
            manifest_path=Path(args.manifest),
            expected_package=args.expected_package or None,
            disabled_rules=disabled,
        )
        sys.stdout.write(json.dumps(output, indent=2) + "\n")
        return 0
    except Exception as exc:
        err_payload = {
            "schemaVersion": "1.0.0",
            "scannerName": SCANNER_NAME,
            "scannerVersion": SCANNER_VERSION,
            "rulesetVersion": "unknown",
            "rulesetDigestSha256": "unknown",
            "status": "FAILED",
            "rejectionReason": str(exc),
            "durationMs": 1,
            "metadata": None,
            "findings": [],
            "coverage": [],
            "limitations": ["Worker failed before completing rule evaluation."],
        }
        sys.stdout.write(json.dumps(err_payload, indent=2) + "\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
