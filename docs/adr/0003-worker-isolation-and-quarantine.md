# ADR-0003: Quarantined Artifact Handling & Isolated Static Worker

- **Status:** Accepted (P0-B)
- **Date:** 2026-12-29

## Context
Uploaded APK archives are untrusted binary inputs that may contain malformed headers, zip-slip path traversal entries, symlinks, decompression bombs, or sensitive literals.

## Decision
1. **Never Extract Untrusted Archives to Arbitrary Paths**: Both the API quarantine validator and the Python static worker inspect ZIP central directory metadata in memory and read bounded entry streams directly without calling `extractall()`.
2. **Process Isolation**: The static worker (`workers/static/analyzer.py`) runs in a dedicated child process with a stripped environment (`PATH` only), strict timeout, `resource.setrlimit` CPU/memory caps, and no database/vault credentials.
3. **Real Binary Parsing, Zero Fabrication**:
   - `AndroidManifest.xml` is decoded directly from Android binary XML (AXML) chunks (`RES_XML_TYPE`, string pool, resource map, start-element attributes).
   - `classes*.dex` string pools are decoded directly after validating DEX magic bytes.
   - Non-APK / unsupported / missing components produce explicit `UNSUPPORTED` or `ERROR` coverage records rather than disguised passes.
4. **Rule Bundle Integrity**: Before scanning, the worker computes the canonical SHA-256 of the ruleset and verifies it against `packages/rules/manifest.json`.
5. **Defense-in-Depth Secret Masking**: Secret-like literals are redacted inside the worker before stdout emission and re-checked by the API before database persistence or report rendering.

## Consequences
- Safe, deterministic, reproducible static scans on authorized fixtures with honest coverage reporting.
- Prior to accepting untrusted external commercial binaries in production, the subprocess runner must be wrapped in an ephemeral rootless container with `--network=none` and read-only root filesystem.
