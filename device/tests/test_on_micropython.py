"""
Runs the outstation code on MicroPython itself, rather than on desktop Python as the other tests do.

The other tests prove the logic. These prove that the same code - including the compiled .mpy files that a
release ships - actually loads and behaves on the MicroPython runtime: its asyncio, its sockets, its file
handling. They use the desktop build of MicroPython, which shares the language and standard library with the
Pico's but not its network stack or flash file system, so they are not a substitute for trying a real board.

Needs a desktop build of MicroPython: either `micropython` on the PATH, or the MICROPYTHON environment variable
set to one (CI builds the release the boards run, and also uses the older one that Ubuntu packages, to prove
that compiled firmware loads on both). For the compiled firmware it also needs `pip install mpy-cross==1.29.0.post2`.
Tests are skipped when these are missing, unless REQUIRE_MICROPYTHON is set - which CI does, so that they cannot
be skipped there by accident.

    python3 -m unittest discover -s device/tests
"""
import hashlib
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import unittest

DEVICE = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
SCRIPTS = os.path.join(DEVICE, "tests", "micropython")
REQUIRED = bool(os.environ.get("REQUIRE_MICROPYTHON"))
MICROPYTHON = os.environ.get("MICROPYTHON") or shutil.which("micropython")


def have_mpy_cross():
    try:
        return subprocess.run([sys.executable, "-m", "mpy_cross", "--version"], capture_output=True).returncode == 0
    except OSError:
        return False


HAVE_MPY_CROSS = have_mpy_cross()
if REQUIRED and not (MICROPYTHON and HAVE_MPY_CROSS):
    raise RuntimeError("REQUIRE_MICROPYTHON is set, but micropython and mpy-cross are not both installed")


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


@unittest.skipUnless(MICROPYTHON, "micropython is not installed")
class OnMicroPython(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work = tempfile.mkdtemp()
        # The firmware as it is in this folder, as a release ships it, and a newer release to update to
        cls.source = cls.build("source")
        if HAVE_MPY_CROSS:
            cls.compiled = cls.build("compiled", "--compile")
            cls.newer = cls.build("newer", "--compile", "--version", "99.0.0")
        else:
            cls.newer = cls.build("newer", "--version", "99.0.0")
        # Serve the newer firmware the way the CueB server does
        cls.web = os.path.join(cls.work, "web")
        shutil.copytree(cls.newer, os.path.join(cls.web, "firmware", "files"))
        shutil.move(os.path.join(cls.web, "firmware", "files", "manifest.json"), os.path.join(cls.web, "firmware", "manifest.json"))
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), lambda *args: QuietHandler(*args, directory=cls.web))
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        shutil.rmtree(cls.work)

    @classmethod
    def build(cls, name, *options):
        folder = os.path.join(cls.work, name)
        subprocess.run([sys.executable, os.path.join(DEVICE, "build_firmware.py"), folder] + list(options), check=True, capture_output=True)
        return folder

    def micropython(self, script, *args, cwd=None):
        if not os.path.isabs(script) and cwd is None:
            script = os.path.join(SCRIPTS, script)
        elif not os.path.isabs(script) and not os.path.exists(os.path.join(cwd, script)):
            script = os.path.join(SCRIPTS, script)
        result = subprocess.run([MICROPYTHON, script] + [str(arg) for arg in args], cwd=cwd, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def new_pico(self):
        # A folder standing in for the file system of an outstation running the current firmware
        pico = tempfile.mkdtemp(dir=self.work)
        shutil.copytree(self.source, pico, dirs_exist_ok=True)
        os.remove(os.path.join(pico, "manifest.json"))
        with open(os.path.join(pico, "device.json"), "w") as f:
            f.write('{"serial": "CUEBGEN2-7"}')
        with open(os.path.join(pico, "config.json"), "w") as f:
            f.write('{"name": "Stage Left"}')
        return pico

    def stage(self, pico, port=None, current="8.1.0"):
        output = self.micropython("stage_update.py", "127.0.0.1", port or self.port, current, cwd=pico)
        report = dict(line.split(" ", 1) for line in output.strip().splitlines())
        return report

    def test_protocol_from_source(self):
        self.assertIn("protocol.py", self.micropython("check_protocol.py", self.source))

    @unittest.skipUnless(HAVE_MPY_CROSS, "mpy-cross is not installed")
    def test_protocol_compiled(self):
        self.assertIn("protocol.mpy", self.micropython("check_protocol.py", self.compiled))

    @unittest.skipUnless(HAVE_MPY_CROSS, "mpy-cross is not installed")
    def test_compiled_firmware_loads(self):
        output = self.micropython("check_imports.py", cwd=self.compiled)
        self.assertIn("protocol.mpy", output)
        self.assertIn("updater.mpy", output)

    def test_update_downloads_installs_and_is_kept_once_confirmed(self):
        pico = self.new_pico()
        report = self.stage(pico)
        self.assertEqual(report.get("STAGED"), "99.0.0", report)
        # The rest of the outstation must keep running while it downloads
        self.assertLess(int(report["STALL"]), 100, report)

        self.micropython("boot.py", cwd=pico)
        with open(os.path.join(self.newer, "manifest.json")) as f:
            manifest = json.load(f)
        files = read_tree(pico)
        for entry in manifest["files"]:
            self.assertEqual(hashlib.sha256(files[entry["path"]]).hexdigest(), entry["sha256"], entry["path"])
        if HAVE_MPY_CROSS:
            # Source replaced by a compiled file must be gone, or MicroPython would still run it
            self.assertNotIn("app.py", files)
            self.assertNotIn("libs/uosc/client.py", files)
        self.assertEqual(json.loads(files["update.json"])["state"], "trial")
        self.assertEqual(files["device.json"], b'{"serial": "CUEBGEN2-7"}')
        self.assertEqual(files["config.json"], b'{"name": "Stage Left"}')
        self.assertEqual(files["boot.py"], read_tree(self.source)["boot.py"])

        # The newly installed updater (compiled, if mpy-cross is available) confirms the update
        with open(os.path.join(pico, "confirm.py"), "w") as f:
            f.write('import sys\nsys.path.insert(0, "")\nimport updater\nassert updater.on_trial()\nupdater.confirm()\n'
                    'assert not updater.on_trial()\nprint(updater.last_result()["ok"], updater.__file__)\n')
        output = self.micropython("confirm.py", cwd=pico)
        self.assertTrue(output.startswith("True"), output)
        os.remove(os.path.join(pico, "confirm.py"))
        after = read_tree(pico)
        self.assertNotIn("update.json", after)
        self.assertFalse([path for path in after if path.startswith("backup/") or path.startswith("update/")])
        # A later boot leaves a confirmed update alone, and the new firmware's modules load
        self.micropython("boot.py", cwd=pico)
        self.assertEqual(read_tree(pico), after)
        self.micropython("check_imports.py", cwd=pico)

    def test_update_that_is_never_confirmed_is_rolled_back(self):
        pico = self.new_pico()
        before = read_tree(pico)
        self.assertEqual(self.stage(pico).get("STAGED"), "99.0.0")
        self.micropython("boot.py", cwd=pico)
        self.assertNotEqual(read_tree(pico), before)
        self.micropython("boot.py", cwd=pico)
        after = read_tree(pico)
        result = json.loads(after.pop("update-result.json"))
        self.assertEqual(after, before)
        self.assertFalse(result["ok"])

    def test_server_that_stops_answering_is_given_up_on_without_holding_up_the_outstation(self):
        pico = self.new_pico()
        before = read_tree(pico)
        silent = socket.socket()
        silent.bind(("127.0.0.1", 0))
        silent.listen(1)
        try:
            report = self.stage(pico, port=silent.getsockname()[1])
        finally:
            silent.close()
        self.assertIn("Timed out", report.get("REFUSED", ""), report)
        self.assertLess(int(report["TOOK"]), 8000, report)
        self.assertLess(int(report["STALL"]), 100, report)
        self.assertEqual(read_tree(pico), before)

    @unittest.skipUnless(HAVE_MPY_CROSS, "mpy-cross is not installed")
    def test_firmware_in_a_format_this_micropython_cannot_load_is_refused(self):
        pico = self.new_pico()
        before = read_tree(pico)
        # Serve the same firmware, but claiming to be in a later format
        web = tempfile.mkdtemp(dir=self.work)
        shutil.copytree(os.path.join(self.web, "firmware"), os.path.join(web, "firmware"))
        with open(os.path.join(web, "firmware", "manifest.json")) as f:
            manifest = json.load(f)
        self.assertEqual(manifest["mpy"], 6)
        manifest["mpy"] = 7
        with open(os.path.join(web, "firmware", "manifest.json"), "w") as f:
            json.dump(manifest, f)
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), lambda *args: QuietHandler(*args, directory=web))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            report = self.stage(pico, port=server.server_address[1])
        finally:
            server.shutdown()
            server.server_close()
        self.assertIn("different MicroPython", report.get("REFUSED", ""), report)
        self.assertEqual(read_tree(pico), before)

    def test_unreachable_server_and_same_version_change_nothing(self):
        pico = self.new_pico()
        before = read_tree(pico)
        self.assertIn("REFUSED", self.stage(pico, port=9))
        self.assertEqual(self.stage(pico, current="99.0.0").get("STAGED"), "None")
        self.assertEqual(read_tree(pico), before)


if __name__ == "__main__":
    unittest.main()
