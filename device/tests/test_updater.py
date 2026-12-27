"""
Tests for firmware updates: downloading and verifying (updater.py), then installing and rolling back (boot.py).
The firmware is fetched from a real web server running in this process, into a temporary folder that stands
in for the Pico's file system.

    python3 -m unittest discover -s device/tests
"""
import asyncio
import hashlib
import http.server
import json
import os
import runpy
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest

DEVICE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, DEVICE)

import updater  # noqa: E402

OLD = {
    "main.py": b"old main",
    "app.py": b"old app",
    "protocol.py": b"old protocol",
    "libs/uosc/client.py": b"old client",
    "assets/style.css": b"old style",
    "boot.py": b"the boot file",
    "config.json": b'{"name": "Stage Left"}',
    "device.json": b'{"serial": "CUEBGEN2-7"}',
}
NEW = {
    "main.py": b"new main",
    "app.mpy": b"new app, compiled" * 200,
    "protocol.mpy": b"new protocol, compiled",
    "libs/uosc/client.mpy": b"new client, compiled",
    "libs/extra/brand_new.mpy": b"a file the old firmware did not have",
    "assets/style.css": b"new style",
}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def read_tree(root):
    tree = {}
    for folder, _dirs, files in os.walk(root):
        for name in files:
            path = os.path.relpath(os.path.join(folder, name), root).replace(os.sep, "/")
            with open(os.path.join(folder, name), "rb") as f:
                tree[path] = f.read()
    return tree


class UpdaterTests(unittest.TestCase):
    def setUp(self):
        self.previous_dir = os.getcwd()
        self.web = tempfile.mkdtemp()
        self.pico = tempfile.mkdtemp()
        self.publish(NEW)
        for path, data in OLD.items():
            self.write(self.pico, path, data)
        handler = lambda *args: QuietHandler(*args, directory=self.web)  # noqa: E731
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        os.chdir(self.pico)

    def tearDown(self):
        os.chdir(self.previous_dir)
        self.server.shutdown()
        self.server.server_close()
        shutil.rmtree(self.web)
        shutil.rmtree(self.pico)

    def write(self, root, path, data):
        target = os.path.join(root, path)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as f:
            f.write(data)

    def publish(self, files, version="9.0.0", manifest=None):
        # Lay the firmware out as the server serves it
        shutil.rmtree(os.path.join(self.web, "firmware"), ignore_errors=True)
        for path, data in files.items():
            self.write(self.web, "firmware/files/" + path, data)
        if manifest is None:
            manifest = {"version": version, "files": [
                {"path": path, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
                for path, data in files.items()]}
        self.write(self.web, "firmware/manifest.json", json.dumps(manifest).encode())

    def stage(self, current_version="8.1.0"):
        return asyncio.run(updater.stage("127.0.0.1", self.port, current_version))

    def boot(self):
        # What the Pico does at power on, before main.py
        runpy.run_path(os.path.join(DEVICE, "boot.py"))

    def pico_files(self):
        return read_tree(self.pico)

    def test_staging_downloads_everything_and_touches_nothing(self):
        self.assertEqual(self.stage(), "9.0.0")
        files = self.pico_files()
        for path, data in OLD.items():
            self.assertEqual(files[path], data)
        for path, data in NEW.items():
            self.assertEqual(files["update/" + path.replace("/", "%")], data)
        self.assertEqual(json.loads(files["update.json"])["state"], "staged")

    def test_boot_installs_then_confirm_keeps_it(self):
        self.stage()
        self.boot()
        files = self.pico_files()
        for path, data in NEW.items():
            self.assertEqual(files[path], data)
        # Source that has been replaced by a compiled file must be gone, or MicroPython would still run it
        for path in ("app.py", "protocol.py", "libs/uosc/client.py"):
            self.assertNotIn(path, files)
        for path in ("boot.py", "config.json", "device.json"):
            self.assertEqual(files[path], OLD[path])
        self.assertTrue(updater.on_trial())

        updater.confirm()
        files = self.pico_files()
        self.assertFalse(updater.on_trial())
        self.assertEqual(updater.last_result(), {"ok": True, "version": "9.0.0", "message": "Installed"})
        self.assertEqual(sorted(files), sorted(list(NEW) + ["boot.py", "config.json", "device.json", "update-result.json"]))
        # A later boot must leave a confirmed update alone
        self.boot()
        self.assertEqual(self.pico_files(), files)

    def test_unconfirmed_update_is_rolled_back_on_the_next_boot(self):
        self.stage()
        self.boot()
        self.boot()
        files = self.pico_files()
        result = json.loads(files.pop("update-result.json"))
        self.assertEqual(files, OLD)
        self.assertFalse(result["ok"])
        self.assertEqual(result["version"], "9.0.0")
        # ... and another update can then be attempted
        self.assertEqual(self.stage(), "9.0.0")

    def test_power_loss_at_any_point_during_install_is_recovered(self):
        self.stage()
        staged = self.pico_files()
        self.boot()
        expected = self.pico_files()
        operations = self.count_operations(staged, self.boot)
        self.assertGreater(operations, 10)
        for fail_at in range(operations):
            self.restore(staged)
            self.run_with_power_loss(fail_at)
            self.boot()
            self.assertEqual(self.pico_files(), expected, "power lost at file operation %d" % fail_at)

    def test_power_loss_at_any_point_during_roll_back_is_recovered(self):
        self.stage()
        self.boot()
        trial = self.pico_files()
        operations = self.count_operations(trial, self.boot)
        for fail_at in range(operations):
            self.restore(trial)
            self.run_with_power_loss(fail_at)
            self.boot()
            files = self.pico_files()
            files.pop("update-result.json", None)
            self.assertEqual(files, OLD, "power lost at file operation %d" % fail_at)

    # Helpers that cut the power part way through boot.py by making the Nth rename or remove fail
    def restore(self, tree):
        os.chdir(self.previous_dir)
        shutil.rmtree(self.pico)
        os.makedirs(self.pico)
        for path, data in tree.items():
            self.write(self.pico, path, data)
        os.chdir(self.pico)

    def count_operations(self, tree, action):
        self.restore(tree)
        count = [0]
        real_rename, real_remove = os.rename, os.remove

        def rename(*args):
            count[0] += 1
            return real_rename(*args)

        def remove(*args):
            count[0] += 1
            return real_remove(*args)
        os.rename, os.remove = rename, remove
        try:
            action()
        finally:
            os.rename, os.remove = real_rename, real_remove
        return count[0]

    def run_with_power_loss(self, fail_at):
        count = [0]
        real_rename, real_remove = os.rename, os.remove

        class PowerLoss(BaseException):
            pass

        def guard(real):
            def operation(*args):
                if count[0] == fail_at:
                    raise PowerLoss()
                count[0] += 1
                return real(*args)
            return operation
        os.rename, os.remove = guard(real_rename), guard(real_remove)
        try:
            self.boot()
        except PowerLoss:
            pass
        finally:
            os.rename, os.remove = real_rename, real_remove

    def assert_refused(self, expected_files=None):
        before = self.pico_files() if expected_files is None else expected_files
        with self.assertRaises(Exception):
            self.stage()
        self.assertEqual(self.pico_files(), before)

    def test_damaged_download_is_refused(self):
        self.write(self.web, "firmware/files/app.mpy", b"x" * len(NEW["app.mpy"]))
        self.assert_refused()

    def test_wrong_size_is_refused(self):
        self.write(self.web, "firmware/files/protocol.mpy", NEW["protocol.mpy"] + b"extra")
        self.assert_refused()

    def test_missing_file_is_refused(self):
        os.remove(os.path.join(self.web, "firmware/files/assets/style.css"))
        self.assert_refused()

    def test_unreachable_server_is_refused(self):
        before = self.pico_files()
        with self.assertRaises(Exception):
            asyncio.run(updater.stage("127.0.0.1", 9, "8.1.0"))
        self.assertEqual(self.pico_files(), before)

    def test_a_server_that_stops_answering_does_not_hold_up_the_outstation(self):
        # A server that accepts the connection and then says nothing
        silent = socket.socket()
        silent.bind(("127.0.0.1", 0))
        silent.listen(1)
        ticks = []

        async def rest_of_the_outstation():
            while True:
                ticks.append(time.monotonic())
                await asyncio.sleep(0.01)

        async def run():
            other = asyncio.ensure_future(rest_of_the_outstation())
            try:
                with self.assertRaises(updater.UpdateError):
                    await updater.stage("127.0.0.1", silent.getsockname()[1], "8.1.0")
            finally:
                other.cancel()

        original = updater.IO_TIMEOUT_S
        updater.IO_TIMEOUT_S = 0.3
        try:
            asyncio.run(run())
        finally:
            updater.IO_TIMEOUT_S = original
            silent.close()
        # Everything else kept running throughout: no gap anywhere near as long as the wait for the server
        self.assertGreater(len(ticks), 10)
        self.assertLess(max(b - a for a, b in zip(ticks, ticks[1:])), 0.15)

    def test_manifest_cannot_write_protected_or_outside_files(self):
        for bad in ("boot.py", "config.json", "device.json", "update.json", "../outside.py", "/etc/passwd",
                    "libs/../../outside.py", "update/x", "backup/x", ".hidden", "a b.py", "", "libs//x.py", "libs/"):
            self.assertFalse(updater.is_safe_path(bad), bad)
            files = dict(NEW)
            entries = [{"path": p, "size": len(d), "sha256": hashlib.sha256(d).hexdigest()} for p, d in files.items()]
            entries.append({"path": bad, "size": 1, "sha256": "00"})
            self.publish(files, manifest={"version": "9.0.0", "files": entries})
            self.assert_refused()
        for good in ("app.mpy", "libs/tinyweb/__init__.mpy", "assets/favicon.png"):
            self.assertTrue(updater.is_safe_path(good), good)

    def test_malformed_manifests_are_refused(self):
        for manifest in ("not json", [], {}, {"version": "9", "files": []}, {"version": 9, "files": [{}]},
                         {"version": "9", "files": [{"path": "protocol.mpy", "size": "1", "sha256": "00"}]},
                         {"version": "9", "files": [{"path": "protocol.mpy", "size": 22, "sha256": hashlib.sha256(NEW["protocol.mpy"]).hexdigest()}]}):
            self.publish(NEW, manifest=manifest)
            self.assert_refused()

    def test_firmware_compiled_for_a_different_micropython_is_refused(self):
        entries = [{"path": p, "size": len(d), "sha256": hashlib.sha256(d).hexdigest()} for p, d in NEW.items()]
        original = updater.runtime_mpy_format
        updater.runtime_mpy_format = lambda: 6
        try:
            self.publish(NEW, manifest={"version": "9.0.0", "mpy": 7, "files": entries})
            before = self.pico_files()
            with self.assertRaises(updater.UpdateError) as raised:
                self.stage()
            self.assertIn("different MicroPython", str(raised.exception))
            self.assertEqual(self.pico_files(), before)
            # The same format is accepted, as is firmware sent as source (no format given)
            self.publish(NEW, manifest={"version": "9.0.0", "mpy": 6, "files": entries})
            self.assertEqual(self.stage(), "9.0.0")
        finally:
            updater.runtime_mpy_format = original

    def test_same_version_is_not_reinstalled(self):
        before = self.pico_files()
        self.assertIsNone(self.stage(current_version="9.0.0"))
        self.assertEqual(self.pico_files(), before)

    def test_second_update_is_refused_while_one_is_pending(self):
        self.stage()
        self.assert_refused()


if __name__ == "__main__":
    unittest.main()
