#!/usr/bin/env python3
"""
Synthetic Android APK fixture generator for AppSentinel AI (P0-B).
Creates legally owned, structurally valid APK ZIP archives containing real
Android binary XML (AXML) manifests and valid DEX 035 string tables, plus
malicious-archive negative test fixtures (malformed, zip-slip, bomb, symlink).
Zero real credentials or third-party proprietary code are used.
"""

from __future__ import annotations

import hashlib
import os
import stat
import struct
import zipfile
import zlib
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent / "generated"

# Android binary XML (AXML) constants
RES_XML_TYPE = 0x0003
RES_STRING_POOL_TYPE = 0x0001
RES_XML_RESOURCE_MAP_TYPE = 0x0180
RES_XML_START_NAMESPACE_TYPE = 0x0100
RES_XML_END_NAMESPACE_TYPE = 0x0101
RES_XML_START_ELEMENT_TYPE = 0x0102
RES_XML_END_ELEMENT_TYPE = 0x0103

TYPE_STRING = 0x03
TYPE_INT_DEC = 0x10
TYPE_INT_BOOLEAN = 0x12

ANDROID_NS = "http://schemas.android.com/apk/res/android"

# Standard Android framework resource IDs for manifest attributes
ATTR_RESOURCE_IDS = {
    "name": 0x01010003,
    "permission": 0x01010006,
    "debuggable": 0x0101000F,
    "exported": 0x01010010,
    "minSdkVersion": 0x0101020C,
    "versionCode": 0x0101021B,
    "versionName": 0x0101021C,
    "targetSdkVersion": 0x01010270,
    "allowBackup": 0x01010280,
    "usesCleartextTraffic": 0x010104EC,
}


def encode_utf16le_pool_string(s: str) -> bytes:
    encoded = s.encode("utf-16le")
    return struct.pack("<H", len(s)) + encoded + b"\x00\x00"


def build_axml_manifest(
    package_name: str,
    version_name: str,
    version_code: int,
    min_sdk: int,
    target_sdk: int,
    debuggable: bool,
    allow_backup: bool,
    uses_cleartext: bool,
    permissions: list[str],
    components: list[dict],
) -> bytes:
    """Builds a standards-compliant Android binary XML (AXML) manifest."""
    strings: list[str] = []
    res_map: list[int] = []

    def add_string(s: str, res_id: int | None = None) -> int:
        if s in strings:
            return strings.index(s)
        if res_id is not None:
            # Reserve resource-mapped attribute names at front of pool
            raise ValueError("Add resource-mapped attribute names first")
        strings.append(s)
        return len(strings) - 1

    # Add resource-mapped attribute names at indices 0..N-1 first
    for attr_name, res_id in ATTR_RESOURCE_IDS.items():
        strings.append(attr_name)
        res_map.append(res_id)

    ns_prefix_idx = add_string("android")
    ns_uri_idx = add_string(ANDROID_NS)

    # Pre-register tag and value strings
    for tag in [
        "manifest",
        "uses-sdk",
        "uses-permission",
        "application",
        "activity",
        "service",
        "receiver",
        "provider",
        "package",
    ]:
        add_string(tag)

    add_string(package_name)
    add_string(version_name)
    for perm in permissions:
        add_string(perm)
    for comp in components:
        add_string(comp["name"])
        if comp.get("permission"):
            add_string(comp["permission"])

    # Build string pool chunk (UTF-16LE)
    offsets = []
    pool_blob = bytearray()
    for s in strings:
        offsets.append(len(pool_blob))
        pool_blob.extend(encode_utf16le_pool_string(s))
    while len(pool_blob) % 4 != 0:
        pool_blob.append(0)

    header_size = 28
    strings_start = header_size + 4 * len(strings)
    pool_chunk_size = strings_start + len(pool_blob)
    string_pool_chunk = (
        struct.pack(
            "<HHIIIIII",
            RES_STRING_POOL_TYPE,
            header_size,
            pool_chunk_size,
            len(strings),
            0,  # styleCount
            0,  # flags (UTF-16)
            strings_start,
            0,  # stylesStart
        )
        + b"".join(struct.pack("<I", off) for off in offsets)
        + bytes(pool_blob)
    )

    # Build resource map chunk
    res_map_chunk = struct.pack(
        "<HHI",
        RES_XML_RESOURCE_MAP_TYPE,
        8,
        8 + 4 * len(res_map),
    ) + b"".join(struct.pack("<I", rid) for rid in res_map)

    def idx(s: str) -> int:
        return strings.index(s)

    def make_start_ns() -> bytes:
        return struct.pack(
            "<HHIIII",
            RES_XML_START_NAMESPACE_TYPE,
            16,
            24,
            1,
            0xFFFFFFFF,
            ns_prefix_idx,
        ) + struct.pack("<I", ns_uri_idx)

    def make_end_ns() -> bytes:
        return struct.pack(
            "<HHIIII",
            RES_XML_END_NAMESPACE_TYPE,
            16,
            24,
            1,
            0xFFFFFFFF,
            ns_prefix_idx,
        ) + struct.pack("<I", ns_uri_idx)

    def make_start_elem(tag: str, attrs: list[tuple[int, str, int, int]]) -> bytes:
        # attrs: (ns_idx_or_0xFFFFFFFF, attr_name, val_type, data_int_or_str_idx)
        attr_bytes = bytearray()
        for ns_i, attr_name, val_type, val_data in attrs:
            raw_val = val_data if val_type == TYPE_STRING else 0xFFFFFFFF
            attr_bytes.extend(
                struct.pack(
                    "<IIIHBBi",
                    ns_i,
                    idx(attr_name),
                    raw_val,
                    8,  # Res_value.size
                    0,  # res0
                    val_type,
                    val_data,
                )
            )
        chunk_size = 36 + len(attr_bytes)
        return (
            struct.pack(
                "<HHIIIIIIHHHHHH",
                RES_XML_START_ELEMENT_TYPE,
                16,
                chunk_size,
                1,  # lineNumber
                0xFFFFFFFF,  # comment
                0xFFFFFFFF,  # ns
                idx(tag),
                20,  # attributeStart
                20,  # attributeSize
                len(attrs),
                0,
                0,
                0,
                0,
            )[:36]
            + bytes(attr_bytes)
        )

    def make_start_elem_exact(tag: str, attrs: list[tuple[int, str, int, int]]) -> bytes:
        attr_bytes = bytearray()
        for ns_i, attr_name, val_type, val_data in attrs:
            raw_val = val_data if val_type == TYPE_STRING else 0xFFFFFFFF
            attr_bytes.extend(
                struct.pack(
                    "<IIIHBBi",
                    ns_i,
                    idx(attr_name),
                    raw_val,
                    8,
                    0,
                    val_type,
                    val_data,
                )
            )
        chunk_size = 36 + len(attr_bytes)
        # ResXMLTree_node (16 bytes) + ResXMLTree_attrExt (20 bytes) = 36 bytes
        node = struct.pack("<HHIII", RES_XML_START_ELEMENT_TYPE, 16, chunk_size, 1, 0xFFFFFFFF)
        ext = struct.pack(
            "<IIHHHHHH",
            0xFFFFFFFF,
            idx(tag),
            20,  # attributeStart
            20,  # attributeSize
            len(attrs),
            0,  # idIndex
            0,  # classIndex
            0,  # styleIndex
        )
        return node + ext + bytes(attr_bytes)

    def make_end_elem(tag: str) -> bytes:
        node = struct.pack("<HHIII", RES_XML_END_ELEMENT_TYPE, 16, 24, 1, 0xFFFFFFFF)
        ext = struct.pack("<II", 0xFFFFFFFF, idx(tag))
        return node + ext

    body = bytearray()
    body.extend(make_start_ns())
    body.extend(
        make_start_elem_exact(
            "manifest",
            [
                (0xFFFFFFFF, "package", TYPE_STRING, idx(package_name)),
                (ns_uri_idx, "versionCode", TYPE_INT_DEC, version_code),
                (ns_uri_idx, "versionName", TYPE_STRING, idx(version_name)),
            ],
        )
    )
    body.extend(
        make_start_elem_exact(
            "uses-sdk",
            [
                (ns_uri_idx, "minSdkVersion", TYPE_INT_DEC, min_sdk),
                (ns_uri_idx, "targetSdkVersion", TYPE_INT_DEC, target_sdk),
            ],
        )
    )
    body.extend(make_end_elem("uses-sdk"))

    for perm in permissions:
        body.extend(
            make_start_elem_exact(
                "uses-permission",
                [(ns_uri_idx, "name", TYPE_STRING, idx(perm))],
            )
        )
        body.extend(make_end_elem("uses-permission"))

    body.extend(
        make_start_elem_exact(
            "application",
            [
                (ns_uri_idx, "debuggable", TYPE_INT_BOOLEAN, -1 if debuggable else 0),
                (ns_uri_idx, "allowBackup", TYPE_INT_BOOLEAN, -1 if allow_backup else 0),
                (ns_uri_idx, "usesCleartextTraffic", TYPE_INT_BOOLEAN, -1 if uses_cleartext else 0),
            ],
        )
    )

    for comp in components:
        c_attrs = [
            (ns_uri_idx, "name", TYPE_STRING, idx(comp["name"])),
            (ns_uri_idx, "exported", TYPE_INT_BOOLEAN, -1 if comp.get("exported") else 0),
        ]
        if comp.get("permission"):
            c_attrs.append((ns_uri_idx, "permission", TYPE_STRING, idx(comp["permission"])))
        body.extend(make_start_elem_exact(comp["type"], c_attrs))
        body.extend(make_end_elem(comp["type"]))

    body.extend(make_end_elem("application"))
    body.extend(make_end_elem("manifest"))
    body.extend(make_end_ns())

    total_size = 8 + len(string_pool_chunk) + len(res_map_chunk) + len(body)
    xml_header = struct.pack("<HHI", RES_XML_TYPE, 8, total_size)
    return xml_header + string_pool_chunk + res_map_chunk + bytes(body)


def encode_uleb128(value: int) -> bytes:
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value != 0:
            b |= 0x80
        out.append(b)
        if value == 0:
            break
    return bytes(out)


def build_minimal_dex(strings: list[str]) -> bytes:
    """Builds a structurally valid DEX 035 file with a real string_ids table."""
    sorted_strings = sorted(set(strings))
    header_size = 0x70
    string_ids_off = header_size
    string_data_start = string_ids_off + 4 * len(sorted_strings)

    string_offsets = []
    string_data = bytearray()
    for s in sorted_strings:
        string_offsets.append(string_data_start + len(string_data))
        utf8_bytes = s.encode("utf-8")
        string_data.extend(encode_uleb128(len(s)))
        string_data.extend(utf8_bytes)
        string_data.append(0)

    body = b"".join(struct.pack("<I", off) for off in string_offsets) + bytes(string_data)
    file_size = header_size + len(body)

    # Build header fields after magic(8) + checksum(4) + sha1(20) = offset 32
    header_tail = struct.pack(
        "<IIIIIIIIIIIIIIIIIIII",
        file_size,
        header_size,
        0x12345678,  # endian_tag
        0,  # link_size
        0,  # link_off
        0,  # map_off
        len(sorted_strings),  # string_ids_size
        string_ids_off,  # string_ids_off
        0, 0,  # type_ids
        0, 0,  # proto_ids
        0, 0,  # field_ids
        0, 0,  # method_ids
        0, 0,  # class_defs
        len(string_data),  # data_size
        string_data_start,  # data_off
    )
    sha1 = hashlib.sha1(header_tail + body).digest()
    checksum = zlib.adler32(sha1 + header_tail + body) & 0xFFFFFFFF
    header = b"dex\n035\x00" + struct.pack("<I", checksum) + sha1 + header_tail
    return header + body


def write_apk(
    path: Path,
    manifest_bytes: bytes,
    dex_bytes: bytes,
    extra_entries: dict[str, bytes] | None = None,
    signed: bool = True,
) -> None:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("AndroidManifest.xml", manifest_bytes)
        zf.writestr("classes.dex", dex_bytes)
        zf.writestr("resources.arsc", b"ARSC_SYNTHETIC_RESOURCE_TABLE")
        if signed:
            zf.writestr("META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\nCreated-By: AppSentinel-Fixture\n")
            zf.writestr("META-INF/CERT.SF", b"Signature-Version: 1.0\nSHA-256-Digest-Manifest: synthetic\n")
            zf.writestr("META-INF/CERT.RSA", b"SYNTHETIC_TEST_CERT_BLOCK_NOT_FOR_DISTRIBUTION")
        if extra_entries:
            for name, content in extra_entries.items():
                zf.writestr(name, content)


def generate_all() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Clean Android FieldWork release fixture (should pass within tested scope)
    clean_manifest = build_axml_manifest(
        package_name="com.acme.fieldwork.pilot",
        version_name="1.0.0",
        version_code=100,
        min_sdk=26,
        target_sdk=35,
        debuggable=False,
        allow_backup=False,
        uses_cleartext=False,
        permissions=["android.permission.INTERNET"],
        components=[
            {"type": "activity", "name": ".MainActivity", "exported": True, "permission": "com.acme.fieldwork.LAUNCH"},
            {"type": "service", "name": ".OfflineSyncService", "exported": False},
        ],
    )
    clean_dex = build_minimal_dex([
        "Lcom/acme/fieldwork/MainActivity;",
        "Lcom/acme/fieldwork/SyncRepository;",
        "https://staging.fieldwork.example.test/api/v1/appointments",
        "AES/GCM/NoPadding",
    ])
    write_apk(
        OUT_DIR / "clean-fieldwork-v1.0.0.apk",
        clean_manifest,
        clean_dex,
        extra_entries={
            "lib/arm64-v8a/libflutter.so": b"\x7fELFSYNTHETIC_FLUTTER_MARKER",
            "META-INF/com.example_http-helper.version": b"1.4.2\n",
        },
        signed=True,
    )

    # 2. Seeded-risk FieldWork v1.0.0 release fixture (deliberate non-real risks)
    risky_manifest = build_axml_manifest(
        package_name="com.acme.fieldwork.pilot",
        version_name="1.0.0",
        version_code=101,
        min_sdk=24,
        target_sdk=34,
        debuggable=True,
        allow_backup=True,
        uses_cleartext=True,
        permissions=[
            "android.permission.INTERNET",
            "android.permission.ACCESS_FINE_LOCATION",
            "android.permission.CAMERA",
        ],
        components=[
            {"type": "activity", "name": ".MainActivity", "exported": True},
            {"type": "service", "name": ".SyncUploadService", "exported": True},
        ],
    )
    risky_dex = build_minimal_dex([
        "Lcom/acme/fieldwork/AuthRepository;",
        "Landroid/util/Log;",
        "Log.d: debug auth_token payload dump",
        "SYNTH_TEST_KEY_99887766554433221100",
        "AES/ECB/PKCS5Padding",
        "http://staging-insecure.fieldwork.example.test/v1/sync",
    ])
    write_apk(
        OUT_DIR / "fieldwork-v1.0.0-seeded.apk",
        risky_manifest,
        risky_dex,
        extra_entries={
            "lib/arm64-v8a/libflutter.so": b"\x7fELFSYNTHETIC_FLUTTER_MARKER",
            "META-INF/com.example_http-helper.version": b"1.2.0\n",
        },
        signed=True,
    )

    # 3. Patched FieldWork v1.1.0 release fixture:
    #    Fixes debuggable, cleartext, synthetic secret, weak cipher, exported service, and vulnerable dep,
    #    while keeping allowBackup=true (1 persistent issue) for release comparison demo.
    patched_manifest = build_axml_manifest(
        package_name="com.acme.fieldwork.pilot",
        version_name="1.1.0",
        version_code=102,
        min_sdk=26,
        target_sdk=35,
        debuggable=False,
        allow_backup=True,
        uses_cleartext=False,
        permissions=[
            "android.permission.INTERNET",
            "android.permission.CAMERA",
        ],
        components=[
            {"type": "activity", "name": ".MainActivity", "exported": True, "permission": "com.acme.fieldwork.LAUNCH"},
            {"type": "service", "name": ".SyncUploadService", "exported": False},
        ],
    )
    patched_dex = build_minimal_dex([
        "Lcom/acme/fieldwork/AuthRepository;",
        "AES/GCM/NoPadding",
        "https://staging.fieldwork.example.test/v1/sync",
    ])
    write_apk(
        OUT_DIR / "fieldwork-v1.1.0-patched.apk",
        patched_manifest,
        patched_dex,
        extra_entries={
            "lib/arm64-v8a/libflutter.so": b"\x7fELFSYNTHETIC_FLUTTER_MARKER",
            "META-INF/com.example_http-helper.version": b"1.4.2\n",
        },
        signed=True,
    )

    # 4. Negative security fixtures
    (OUT_DIR / "malformed-not-zip.apk").write_bytes(b"NOT_A_VALID_APK_BINARY_PAYLOAD")

    with zipfile.ZipFile(OUT_DIR / "path-traversal-zipslip.apk", "w") as zf:
        zf.writestr("../../outside_escape.sh", b"#!/bin/sh\necho blocked\n")
        zf.writestr("AndroidManifest.xml", clean_manifest)

    # Decompression bomb fixture: highly compressible zeros exceeding ratio limit
    with zipfile.ZipFile(OUT_DIR / "decompression-bomb.apk", "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("AndroidManifest.xml", clean_manifest)
        zf.writestr("assets/zero_bomb.bin", b"\x00" * (12 * 1024 * 1024))

    # Symlink entry fixture
    with zipfile.ZipFile(OUT_DIR / "symlink-attack.apk", "w") as zf:
        info = zipfile.ZipInfo("assets/link_to_etc")
        info.create_system = 3  # Unix
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        zf.writestr(info, b"/etc/passwd")
        zf.writestr("AndroidManifest.xml", clean_manifest)

    print(f"Generated synthetic APK fixtures in {OUT_DIR}")


if __name__ == "__main__":
    generate_all()
