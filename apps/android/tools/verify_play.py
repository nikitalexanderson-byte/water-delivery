"""Verify the final Google Play bundle using Google's bundletool and Python 3."""

import argparse
import json
import struct
import subprocess
import xml.etree.ElementTree as ET
from zipfile import ZipFile


def verify_elf_alignment(name, data):
    # Android arm64-v8a and x86_64 use the little-endian ELF64 program header layout.
    if data[:6] != b"\x7fELF\x02\x01":
        raise ValueError(f"Invalid 64-bit library: {name}")
    table = struct.unpack_from("<Q", data, 32)[0]
    entry_size, count = struct.unpack_from("<HH", data, 54)
    for index in range(count):
        kind, _, offset, address, _, _, _, alignment = struct.unpack_from("<IIQQQQQQ", data, table + entry_size * index)
        if kind == 1 and (alignment < 16384 or (address - offset) % 16384):
            raise ValueError(f"ELF LOAD segment is not aligned for 16 KB pages: {name}")


def verify(bundletool, bundle, version, origin=None):
    command = ["java", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-jar", bundletool]
    subprocess.run([*command, "validate", f"--bundle={bundle}"], check=True, stdout=subprocess.DEVNULL)
    manifest = subprocess.check_output([*command, "dump", "manifest", f"--bundle={bundle}"])
    root = ET.fromstring(manifest)
    android = "{http://schemas.android.com/apk/res/android}"
    if root.get("package") != "ru.farvater.driver" or root.get(android + "versionCode") != version:
        raise ValueError("Unexpected application ID or version code")
    sdk = root.find("uses-sdk")
    if sdk is None or int(sdk.get(android + "targetSdkVersion", "0")) < 36:
        raise ValueError("Unexpected target SDK")
    app = root.find("application")
    if (app is None or app.get(android + "usesCleartextTraffic") != "false" or
            app.get(android + "debuggable") == "true" or app.get(android + "allowBackup") != "false"):
        raise ValueError("Expected a non-debuggable bundle with cleartext disabled")
    restricted = {"android.permission.REQUEST_INSTALL_PACKAGES", "android.permission.ACCESS_BACKGROUND_LOCATION"}
    if any(node.get(android + "name") in restricted for node in root):
        raise ValueError("Unexpected restricted permission found in the Play bundle")
    if any(node.get(android + "authorities") == "ru.farvater.driver.update" for node in app.findall("provider")):
        raise ValueError("APK update provider found in the Play bundle")
    with ZipFile(bundle) as archive:
        entries = archive.namelist()
        if "base/res/xml/update_paths.xml" in entries:
            raise ValueError("APK update file paths found in the Play bundle")
        libraries = [name for name in entries if name.endswith(".so") and
                     ("/lib/arm64-v8a/" in name or "/lib/x86_64/" in name)]
        if libraries:
            config = json.loads(subprocess.check_output([*command, "dump", "config", f"--bundle={bundle}"]))
            packaging = config["optimizations"]["uncompressNativeLibraries"]
            if packaging["enabled"] and packaging.get("alignment") != "PAGE_ALIGNMENT_16K":
                raise ValueError("Native libraries require 16 KB ZIP alignment")
            for name in libraries:
                verify_elf_alignment(name, archive.read(name))
        bytecode = [name for name in entries if "/dex/" in name and name.endswith(".dex")]
        if not bytecode:
            raise ValueError("Missing application bytecode")
        found_origin = origin is None
        for name in bytecode:
            data = archive.read(name)
            if origin is not None and origin.encode("ascii") in data:
                found_origin = True
            if any(marker in data for marker in (
                b"/downloads/wayslate.apk", b"/downloads/farvater-driver.apk", b"Lru/farvater/driver/UpdateModel;",
            )):
                raise ValueError(f"Direct APK updater found in {name}")
        if not found_origin:
            raise ValueError("The expected HTTPS API origin is missing from the Play bundle")
    print(f"Verified Google Play bundle: ru.farvater.driver, version code {version}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundletool", required=True, help="Path to the official bundletool-all JAR")
    parser.add_argument("--bundle", required=True, help="Path to the AAB")
    parser.add_argument("--version-code", required=True)
    parser.add_argument("--origin", help="Expected HTTPS API origin")
    args = parser.parse_args()
    verify(args.bundletool, args.bundle, args.version_code, args.origin)
