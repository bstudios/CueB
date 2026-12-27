'''
Runs before main.py on every boot, and is responsible for swapping in firmware updates and for putting the
old firmware back if an update did not work.

This file is never replaced by a network update, and uses nothing but the standard library, so that there is
always something on the board able to undo a bad update. Keep it small and change it rarely - a change to
this file has to be installed over USB.

How an update is applied (see updater.py for the first step):
 1. updater.py downloads and verifies every file into update/ and writes update.json with state "staged"
 2. On the next boot (here) the files being replaced are moved to backup/, the new ones are moved into place,
    and the state becomes "trial"
 3. Once the new firmware has heard from a server it deletes backup/ and update.json - the update is confirmed
 4. If the board boots again while still in "trial", the new firmware never got that far (it crashed, hung
    and was reset by the watchdog, or could not reach the server), so the backup is restored
Every step can be repeated safely, so losing power part way through is recovered from on the next boot.
'''
import os
import json

_MARKER = "update.json"
_STAGE = "update"
_BACKUP = "backup"

def _exists(path):
    try:
        os.stat(path)
        return True
    except OSError:
        return False

def _flat(path):
    # update/ and backup/ are flat, so that no directories need creating in them
    return path.replace("/", "%")

def _alternate(path):
    # A module can be installed as source or compiled. Only one may be present, as source would win
    if path.endswith(".mpy"):
        return path[:-4] + ".py"
    if path.endswith(".py"):
        return path[:-3] + ".mpy"
    return None

def _make_parents(path):
    parts = path.split("/")[:-1]
    current = ""
    for part in parts:
        current = current + "/" + part if current else part
        if not _exists(current):
            os.mkdir(current)

def _remove_dir(path):
    if _exists(path):
        for name in os.listdir(path):
            os.remove(path + "/" + name)
        os.rmdir(path)

def _write_json(path, data):
    with open(path + ".tmp", "w") as f:
        f.write(json.dumps(data))
    os.rename(path + ".tmp", path)

def _install(marker):
    files = marker["files"]
    if marker["state"] == "staged":
        # Work out what is about to be displaced and write it down before touching anything
        replaced = []
        for path in files:
            for old in (path, _alternate(path)):
                if old and _exists(old) and old not in replaced:
                    replaced.append(old)
        marker["replaced"] = replaced
        marker["state"] = "swapping"
        _write_json(_MARKER, marker)
    if not _exists(_BACKUP):
        os.mkdir(_BACKUP)
    for path in marker["replaced"]:
        if _exists(path) and not _exists(_BACKUP + "/" + _flat(path)):
            os.rename(path, _BACKUP + "/" + _flat(path))
    for path in files:
        staged = _STAGE + "/" + _flat(path)
        if _exists(staged):
            if _exists(path):
                os.remove(path)
            _make_parents(path)
            os.rename(staged, path)
    marker["state"] = "trial"
    _write_json(_MARKER, marker)
    _remove_dir(_STAGE)
    print("[BOOT] Installed firmware", marker.get("version"), "- on trial until it reaches a server")

def _roll_back(marker):
    replaced = marker.get("replaced", [])
    for path in replaced:
        backup = _BACKUP + "/" + _flat(path)
        if _exists(backup):
            if _exists(path):
                os.remove(path)
            os.rename(backup, path)
    for path in marker["files"]:
        if path not in replaced and _exists(path):
            os.remove(path)
    _write_json("update-result.json", {"ok": False, "version": marker.get("version"), "message": "Did not start correctly or could not reach the server, so the previous firmware was restored"})
    os.remove(_MARKER)
    _remove_dir(_BACKUP)
    _remove_dir(_STAGE)
    print("[BOOT] Firmware", marker.get("version"), "did not work - previous firmware restored")

def _check_for_update():
    try:
        with open(_MARKER) as f:
            marker = json.loads(f.read())
        state = marker["state"]
    except (OSError, ValueError, KeyError):
        return
    if state == "staged" or state == "swapping":
        _install(marker)
    elif state == "trial":
        _roll_back(marker)

try:
    _check_for_update()
except Exception as e:
    print("[BOOT] Error applying update", e)
