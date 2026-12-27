#!/usr/bin/env python3
"""
Packages the outstation firmware into a folder that the server can send to outstations over the network, and
that can be copied onto a new Pico over USB.

    python3 device/build_firmware.py server/firmware             # used by the server when running from source
    python3 device/build_firmware.py out --compile --version 8.2.0

--compile turns the Python into MicroPython bytecode (.mpy), which loads faster and uses less memory on the
Pico. It needs `pip install mpy-cross==1.29.0.post2`, the compiler from the MicroPython release the boards run.
Compiled files are in the ".mpy version 6" format, which every MicroPython from 1.20 onwards loads, so they do
not have to be rebuilt for a board on a different 1.2x release. The manifest records the format, and an
outstation refuses an update in a format it cannot load.
main.py and boot.py are always left as source, as MicroPython only runs those two by name.

The folder contains manifest.json, which lists every file an update installs with its size and SHA-256.
boot.py is in the folder (a new Pico needs it) but is deliberately not in the manifest: it is the part that
undoes a bad update, so it is never replaced over the network.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# The MicroPython release the boards run (device/W5500_EVB_PICO-...-v1.29.0.uf2), and the mpy-cross package for it
MICROPYTHON_VERSION = "1.29.0"
MPY_CROSS_PACKAGE = "mpy-cross==1.29.0.post2"
# Installed by an update
SOURCES = ["main.py", "app.py", "protocol.py", "updater.py", "configStore.py"]
SOURCE_DIRS = ["libs", "assets"]
# Needed on a new Pico, but never replaced by an update
USB_ONLY = ["boot.py"]
NEVER_COMPILED = ["main.py", "boot.py"]


def find_sources():
    paths = list(SOURCES)
    for directory in SOURCE_DIRS:
        for root, dirs, files in os.walk(os.path.join(HERE, directory)):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__")
            for name in sorted(files):
                if name.endswith(".pyc") or name.startswith("."):
                    continue
                paths.append(os.path.relpath(os.path.join(root, name), HERE).replace(os.sep, "/"))
    return paths


def read_version(source):
    match = re.search(r"^VERSION = '([^']+)'", source, re.MULTILINE)
    if not match:
        sys.exit("Could not find VERSION in app.py")
    return match.group(1)


def main():
    parser = argparse.ArgumentParser(description="Package the CueB outstation firmware")
    parser.add_argument("output", help="folder to write the firmware to (it is emptied first)")
    parser.add_argument("--compile", action="store_true", help="compile to .mpy with mpy-cross")
    parser.add_argument("--version", help="version to stamp into the firmware, instead of the one in app.py")
    options = parser.parse_args()

    if options.version and not re.fullmatch(r"[0-9A-Za-z.+-]{1,30}", options.version):
        sys.exit("Invalid version")
    if options.compile:
        try:
            compiler = subprocess.run([sys.executable, "-m", "mpy_cross", "--version"], capture_output=True, text=True).stdout
        except OSError:
            compiler = ""
        format_match = re.search(r"emitting mpy v(\d+)\.(\d+)", compiler)
        if "MicroPython v" + MICROPYTHON_VERSION not in compiler or not format_match:
            sys.exit("--compile needs mpy-cross %s: pip install %s" % (MICROPYTHON_VERSION, MPY_CROSS_PACKAGE))
        mpy_format = int(format_match.group(1))

    else:
        mpy_format = None

    output = os.path.abspath(options.output)
    if os.path.exists(output):
        if os.path.exists(os.path.join(output, ".git")) or (os.listdir(output) and not os.path.exists(os.path.join(output, "manifest.json"))):
            sys.exit("Refusing to empty %s: it does not look like a firmware folder" % output)
        shutil.rmtree(output)
    os.makedirs(output)

    version = None
    manifest_files = []
    for path in find_sources() + USB_ONLY:
        with open(os.path.join(HERE, path), "rb") as f:
            data = f.read()
        if path == "app.py":
            source = data.decode("utf-8")
            if options.version:
                source = re.sub(r"^VERSION = '[^']+'", "VERSION = '%s'" % options.version, source, count=1, flags=re.MULTILINE)
            version = read_version(source)
            data = source.encode("utf-8")
        target = os.path.join(output, path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as f:
            f.write(data)
        installed = path
        if options.compile and path.endswith(".py") and path not in NEVER_COMPILED:
            installed = path[:-3] + ".mpy"
            subprocess.run([sys.executable, "-m", "mpy_cross", "-s", path, "-o", os.path.join(output, installed), target], check=True)
            os.remove(target)
            with open(os.path.join(output, installed), "rb") as f:
                data = f.read()
        if path not in USB_ONLY:
            manifest_files.append({"path": installed, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})

    manifest = {
        "version": version,
        "compiled": bool(options.compile),
        "micropython": MICROPYTHON_VERSION,
        # The .mpy format the compiled files are in (absent for source, which any MicroPython can run)
        "mpy": mpy_format,
        "files": manifest_files,
    }
    if mpy_format is None:
        del manifest["mpy"]
    with open(os.path.join(output, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print("Firmware %s (%s, %d files, %d bytes) written to %s" % (
        version, "compiled" if options.compile else "source", len(manifest_files), sum(e["size"] for e in manifest_files), output))


if __name__ == "__main__":
    main()
