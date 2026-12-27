# Run by test_on_micropython.py, under MicroPython, from inside a firmware folder: imports every module that
# does not need the Pico's hardware, and sends a message through the OSC library and back
import sys
sys.path.insert(0, "")
sys.path.insert(0, "libs")
import protocol
import updater
import configStore
import uosc.common
from uosc.client import create_message
from uosc.server import parse_message

message = create_message("/cueb/status", "uid", 1, 2, 3, 4, 5, 0, "8.1.0")
assert parse_message(message) == ("/cueb/status", "siiiiiis", ("uid", 1, 2, 3, 4, 5, 0, "8.1.0")), parse_message(message)
assert configStore.getConfig("update-allow") == "1"
assert updater.is_safe_path("app.mpy") and not updater.is_safe_path("boot.py")
print("OK", protocol.__file__, updater.__file__)
