'''
Firmware updates over the network.

The server asks the outstation to update, and the outstation fetches the firmware from that server's web
server: first /firmware/manifest.json, then each file it lists. Every file is checked against the size and
SHA-256 in the manifest, and nothing on the board is touched until all of them have been downloaded and
verified. The swap itself, and the roll back if the new firmware does not work, is done by boot.py.

Like protocol.py this has no hardware dependencies, so it is tested on a desktop.
'''
import os
import json
import hashlib
import binascii
try:
    import asyncio
except ImportError:
    import uasyncio as asyncio

MARKER = "update.json"
RESULT = "update-result.json"
STAGE = "update"
BACKUP = "backup"
MAX_MANIFEST_SIZE = 16384
MAX_FILES = 100
# How long to wait for the server at each step of a download
IO_TIMEOUT_S = 4
# Files an update is never allowed to write: the part that can undo an update, and everything specific to this one board
PROTECTED = ("boot.py", "config.json", "device.json", "crash.log", MARKER, RESULT)
ALLOWED_CHARACTERS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-/"


class UpdateError(Exception):
    pass


def runtime_mpy_format():
    # The compiled (.mpy) format this MicroPython loads, or None if that cannot be told (not running on MicroPython)
    try:
        import sys
        return sys.implementation._mpy & 0xff
    except AttributeError:
        return None


def _exists(path):
    try:
        os.stat(path)
        return True
    except OSError:
        return False


def _flat(path):
    return path.replace("/", "%")


def _remove_dir(path):
    if _exists(path):
        for name in os.listdir(path):
            os.remove(path + "/" + name)
        os.rmdir(path)


def _write_json(path, data):
    with open(path + ".tmp", "w") as f:
        f.write(json.dumps(data))
    os.rename(path + ".tmp", path)


def _read_json(path):
    try:
        with open(path) as f:
            return json.loads(f.read())
    except (OSError, ValueError):
        return None


def is_safe_path(path):
    if not isinstance(path, str) or len(path) == 0 or len(path) > 80:
        return False
    for character in path:
        if character not in ALLOWED_CHARACTERS:
            return False
    if path.startswith("/") or path.endswith("/") or "//" in path:
        return False
    for part in path.split("/"):
        if part.startswith("."):
            return False
    if path in PROTECTED or path.split("/")[0] in (STAGE, BACKUP):
        return False
    return True


async def _within(awaitable, what):
    # Give up on a step that the server has not answered in time
    try:
        return await asyncio.wait_for(awaitable, IO_TIMEOUT_S)
    except asyncio.TimeoutError:
        raise UpdateError("Timed out %s" % what)


async def http_get(host, port, path, on_chunk, max_size):
    '''
    Fetch http://host:port/path, passing the body to on_chunk a piece at a time. Returns the size of the body.
    Nothing here blocks: while it waits for the server (to connect, or for the next piece) the rest of the
    outstation keeps running, so cues and pings are still answered and the watchdog is still fed.
    '''
    reader, writer = await _within(asyncio.open_connection(host, port), "connecting to the server")
    try:
        writer.write(("GET %s HTTP/1.0\r\nHost: %s\r\nConnection: close\r\n\r\n" % (path, host)).encode())
        await _within(writer.drain(), "asking for %s" % path)
        header = b""
        while b"\r\n\r\n" not in header:
            chunk = await _within(reader.read(256), "reading %s" % path)
            if not chunk:
                raise UpdateError("Connection closed while reading %s" % path)
            header += chunk
            if len(header) > 4096:
                raise UpdateError("Response header too long for %s" % path)
        end = header.index(b"\r\n\r\n")
        status_line = header[:header.index(b"\r\n")].split(b" ")
        if len(status_line) < 2 or status_line[1] != b"200":
            raise UpdateError("Server could not supply %s" % path)
        # Some of the body may have arrived along with the header
        body = header[end + 4:]
        size = 0
        while True:
            if body:
                size += len(body)
                if size > max_size:
                    raise UpdateError("%s is larger than expected" % path)
                on_chunk(body)
                await asyncio.sleep(0)
            body = await _within(reader.read(512), "reading %s" % path)
            if not body:
                return size
    finally:
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass


async def stage(host, port, current_version):
    '''
    Download and verify the firmware offered by the server. Returns the version staged, ready for a reboot to
    install it, or None if the outstation already has that version. Raises on any problem, leaving the
    running firmware untouched.
    '''
    if _read_json(MARKER) is not None:
        raise UpdateError("An update is already part way through")
    parts = []
    await http_get(host, port, "/firmware/manifest.json", parts.append, MAX_MANIFEST_SIZE)
    try:
        manifest = json.loads(b"".join(parts).decode())
        version = manifest["version"]
        files = manifest["files"]
    except (ValueError, KeyError, TypeError):
        raise UpdateError("Firmware manifest could not be read")
    parts = None
    if not isinstance(version, str) or not isinstance(files, list) or len(files) == 0 or len(files) > MAX_FILES:
        raise UpdateError("Firmware manifest is not valid")
    if version == current_version:
        return None
    # Compiled firmware only loads on a MicroPython that uses the same .mpy format. Installing it anyway would
    # only crash and roll back, so refuse now and say why
    wanted = manifest.get("mpy")
    if wanted is not None and runtime_mpy_format() is not None and wanted != runtime_mpy_format():
        raise UpdateError("Firmware %s is compiled for a different MicroPython (format %s, this board loads %s)" % (version, wanted, runtime_mpy_format()))
    paths = []
    for entry in files:
        if not isinstance(entry, dict) or not is_safe_path(entry.get("path")) or not isinstance(entry.get("size"), int) or not isinstance(entry.get("sha256"), str):
            raise UpdateError("Firmware manifest lists a file that is not allowed")
        if entry["path"] in paths:
            raise UpdateError("Firmware manifest lists a file twice")
        paths.append(entry["path"])
    if "app.py" not in paths and "app.mpy" not in paths:
        raise UpdateError("Firmware manifest is incomplete")

    _remove_dir(STAGE)
    os.mkdir(STAGE)
    try:
        for entry in files:
            digest = hashlib.sha256()
            with open(STAGE + "/" + _flat(entry["path"]), "wb") as f:
                def on_chunk(chunk):
                    digest.update(chunk)
                    f.write(chunk)
                size = await http_get(host, port, "/firmware/files/" + entry["path"], on_chunk, entry["size"])
            if size != entry["size"] or binascii.hexlify(digest.digest()).decode() != entry["sha256"].lower():
                raise UpdateError("%s was damaged in transit" % entry["path"])
        _write_json(MARKER, {"state": "staged", "version": version, "files": paths})
    except Exception:
        _remove_dir(STAGE)
        raise
    return version


def on_trial():
    # True if the firmware now running was installed by an update that has not been confirmed yet
    marker = _read_json(MARKER)
    return marker is not None and marker.get("state") == "trial"


def confirm():
    # The new firmware works: keep it, and delete the copy of the old one
    marker = _read_json(MARKER)
    if marker is None or marker.get("state") != "trial":
        return
    _write_json(RESULT, {"ok": True, "version": marker.get("version"), "message": "Installed"})
    os.remove(MARKER)
    _remove_dir(BACKUP)


def record_failure(version, message):
    try:
        _write_json(RESULT, {"ok": False, "version": version, "message": str(message)})
    except OSError:
        pass


def last_result():
    return _read_json(RESULT)
