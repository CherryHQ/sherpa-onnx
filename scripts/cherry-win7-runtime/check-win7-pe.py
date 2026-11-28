#!/usr/bin/env python3
"""Verify Windows 7 PE compatibility (subsystem, imports, exports) with zero external deps."""

import argparse
import os
import struct
import sys

WIN8_FORBIDDEN_FUNCS = {
    "AddDllDirectory",
    "CreateDXGIFactory2",
    "CreateFile2",
    "DiscardVirtualMemory",
    "EventSetInformation",
    "GetProcessMitigationPolicy",
    "GetSystemTimePreciseAsFileTime",
    "GetThreadDescription",
    "MapViewOfFile3",
    "PathCchCanonicalize",
    "PathCchCombine",
    "PathCchRemoveBackslash",
    "PathCchRemoveFileSpec",
    "PrefetchVirtualMemory",
    "SetDefaultDllDirectories",
    "SetThreadDescription",
    "VirtualAlloc2",
    "WaitOnAddress",
    "WakeByAddressAll",
    "WakeByAddressSingle",
}

EXPECTED_ORT_EXPORTS = {
    1: "OrtGetApiBase",
    2: "OrtSessionOptionsAppendExecutionProvider_CPU",
    4: "OrtSessionOptionsAppendExecutionProvider_DML",
}


def rva_to_off(sections, rva):
    for vs, va, rs, ro in sections:
        if va <= rva < va + max(vs, rs):
            return ro + (rva - va)
    return None


def read_cstr(data, off):
    end = data.index(b"\x00", off)
    return data[off:end].decode("ascii", errors="replace")


def parse_pe(path):
    with open(path, "rb") as f:
        data = f.read()

    if len(data) < 0x40 or data[:2] != b"MZ":
        raise ValueError(f"{path}: not a DOS/PE executable")

    e_lfanew = struct.unpack_from("<I", data, 0x3C)[0]
    if data[e_lfanew : e_lfanew + 4] != b"PE\x00\x00":
        raise ValueError(f"{path}: missing PE signature")

    machine, num_sec = struct.unpack_from("<HH", data, e_lfanew + 4)
    opt_size = struct.unpack_from("<H", data, e_lfanew + 20)[0]
    opt_off = e_lfanew + 24
    magic = struct.unpack_from("<H", data, opt_off)[0]
    if magic != 0x20B:
        raise ValueError(f"{path}: expected PE32+ (0x20b), got 0x{magic:x}")

    subsys = struct.unpack_from("<HH", data, opt_off + 48)
    dd_off = opt_off + 112
    exp_rva, exp_sz = struct.unpack_from("<II", data, dd_off)
    imp_rva, _ = struct.unpack_from("<II", data, dd_off + 8)
    delay_imp_rva, _ = struct.unpack_from("<II", data, dd_off + 104)

    sec_off = opt_off + opt_size
    sections = [struct.unpack_from("<IIII", data, sec_off + i * 40 + 8) for i in range(num_sec)]

    imports = {}
    if imp_rva:
        off = rva_to_off(sections, imp_rva)
        while True:
            ilt, _, _, name_rva, iat = struct.unpack_from("<IIIII", data, off)
            if not name_rva:
                break
            dll = read_cstr(data, rva_to_off(sections, name_rva))
            funcs = []
            t_off = rva_to_off(sections, ilt or iat)
            while True:
                val = struct.unpack_from("<Q", data, t_off)[0]
                if not val:
                    break
                if val & (1 << 63):
                    funcs.append(f"ordinal#{val & 0xFFFF}")
                else:
                    funcs.append(read_cstr(data, rva_to_off(sections, val) + 2))
                t_off += 8
            imports[dll] = funcs
            off += 20

    delay_dlls = []
    if delay_imp_rva:
        off = rva_to_off(sections, delay_imp_rva)
        while off is not None and off + 32 <= len(data):
            attrs, name_rva = struct.unpack_from("<II", data, off)
            if not name_rva:
                break
            if attrs & 1:
                delay_dlls.append(read_cstr(data, rva_to_off(sections, name_rva)))
            off += 32

    exports = {}
    if exp_rva and exp_sz:
        eoff = rva_to_off(sections, exp_rva)
        base, _, num_names, _, names_rva, ords_rva = struct.unpack_from("<IIIIII", data, eoff + 16)
        noff = rva_to_off(sections, names_rva)
        ooff = rva_to_off(sections, ords_rva)
        for i in range(num_names):
            nrva = struct.unpack_from("<I", data, noff + i * 4)[0]
            ord_idx = struct.unpack_from("<H", data, ooff + i * 2)[0]
            exports[base + ord_idx] = read_cstr(data, rva_to_off(sections, nrva))

    return machine, subsys, imports, delay_dlls, exports


def inspect_file(path, strict_mt):
    machine, subsys, imports, delay_dlls, exports = parse_pe(path)
    errors = []

    if machine != 0x8664:
        errors.append(f"unexpected machine 0x{machine:x} (expected x64 0x8664)")
    if subsys > (6, 1):
        errors.append(f"subsystem {subsys[0]}.{subsys[1]} > 6.1 (Windows 7)")

    all_dlls = list(imports.keys()) + [f"{d} (delay)" for d in delay_dlls]
    for dll in list(imports.keys()) + delay_dlls:
        low = dll.lower()
        if low.startswith("api-ms-win-core-") or low == "directml.dll":
            errors.append(f"forbidden Win8+/DML DLL import: {dll}")
        if low.startswith("msvcp140_atomic_wait"):
            errors.append(f"forbidden WaitOnAddress CRT import: {dll}")
        if strict_mt and (
            low.startswith("msvcp") or low.startswith("vcruntime") or low.startswith("api-ms-win-")
        ):
            errors.append(f"unexpected dynamic CRT import in strict /MT binary: {dll}")

    for dll, funcs in imports.items():
        for fn in funcs:
            if fn in WIN8_FORBIDDEN_FUNCS:
                errors.append(f"forbidden Win8+ function import: {dll}!{fn}")

    if os.path.basename(path).lower() == "onnxruntime.dll":
        for ordinal, expected_name in EXPECTED_ORT_EXPORTS.items():
            actual_name = exports.get(ordinal)
            if actual_name != expected_name:
                errors.append(
                    f"onnxruntime.dll export @{ordinal}: expected {expected_name}, got {actual_name}"
                )

    print(
        f"[check-win7-pe] {path} ({'strict-mt' if strict_mt else 'allow-ucrt'}): "
        f"subsys={subsys[0]}.{subsys[1]}, dlls={all_dlls}, exports={len(exports)}"
    )
    if errors:
        for err in errors:
            print(f"  ERROR: {err}", file=sys.stderr)
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict-mt", nargs="*", default=[], help="Files required to use static /MT")
    parser.add_argument(
        "--allow-ucrt", nargs="*", default=[], help="Files allowed to depend on dynamic UCRT/VC140"
    )
    args = parser.parse_args()

    if not args.strict_mt and not args.allow_ucrt:
        parser.error("Provide at least one file via --strict-mt or --allow-ucrt")

    all_errors = []
    for path in args.strict_mt:
        all_errors.extend(inspect_file(path, strict_mt=True))
    for path in args.allow_ucrt:
        all_errors.extend(inspect_file(path, strict_mt=False))

    if all_errors:
        sys.exit(1)
    print("[check-win7-pe] All inspected binaries passed Windows 7 compatibility checks.")


if __name__ == "__main__":
    main()
