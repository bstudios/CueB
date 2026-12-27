"""
A CueB outstation that runs on a desktop, for trying the server without hardware.
It runs the real protocol code (protocol.py) over real UDP.

    python3 device/simulator.py                 # one outstation on port 53001
    python3 device/simulator.py --port 53002 --uid sim2
    python3 device/simulator.py --auto-ack      # acknowledges standby after a second

Add it to the server as a device with IP address 127.0.0.1 and the port given
here. It only listens to this computer unless told otherwise: to reach it from
a server on another computer (or to have it found by "Scan Network"), give
--host the address of the network interface to listen on.

While it is running, type a letter then Enter:  s = press standby, p = panic, q = quit
"""
import argparse
import logging  # noqa: F401 - loaded before libs/ joins the path, as libs/logging.py only works on MicroPython
import os
import random
import select
import socket
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "libs"))

from protocol import Protocol  # noqa: E402
from uosc.client import create_message  # noqa: E402
from uosc.server import parse_message  # noqa: E402

STATE_NAMES = ["Error", "Ready", "Standby (flashing)", "Standby (acknowledged)",
               "Go (flashing)", "GO", "PANIC", "Identify"]


def main():
    parser = argparse.ArgumentParser(description="Simulated CueB outstation")
    parser.add_argument("--port", type=int, default=53001, help="UDP port to listen on")
    parser.add_argument("--host", default="127.0.0.1", help="address to listen on (default: this computer only)")
    parser.add_argument("--uid", default=None, help="unique id to report")
    parser.add_argument("--auto-off", type=float, default=3.0, help="seconds before go clears itself (0 = never)")
    parser.add_argument("--auto-ack", action="store_true", help="acknowledge standby automatically after a second")
    parser.add_argument("--loss", type=float, default=0.0, help="fraction of packets to drop in each direction, to test recovery")
    parser.add_argument("--quiet", action="store_true")
    options = parser.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind((options.host, options.port))
    timers = {}

    def log(*parts):
        if not options.quiet:
            print(*parts, flush=True)

    def send(ip, port, address, *args):
        if random.random() < options.loss:
            return
        try:
            sock.sendto(create_message(address, *args), (ip, port))
        except OSError as error:
            log("send failed", error)

    def apply_state(state):
        log("STATE", state, STATE_NAMES[state] if 0 <= state < len(STATE_NAMES) else "?")
        timers.pop("off", None)
        timers.pop("ack", None)
        if state == 5 and options.auto_off > 0:
            timers["off"] = time.monotonic() + options.auto_off
        if state == 2 and options.auto_ack:
            timers["ack"] = time.monotonic() + 1.0

    proto = Protocol(options.uid or "sim%d" % options.port, "simulator", random.getrandbits(30),
                     send, apply_state, lambda: int(time.monotonic() * 1000), lambda a, b: a - b)
    proto.local_change(1)
    log("Simulated outstation", proto.uid, "listening on", options.host, "UDP port", options.port)

    watch = [sock]
    if sys.stdin is not None and sys.stdin.isatty():
        watch.append(sys.stdin)

    while True:
        readable, _, _ = select.select(watch, [], [], 0.005)
        for source in readable:
            if source is sock:
                data, addr = sock.recvfrom(1472)
                if random.random() < options.loss:
                    continue
                try:
                    address, _tags, args = parse_message(data)
                except Exception:
                    continue
                proto.on_message(address, args, addr[0])
            else:
                key = sys.stdin.readline().strip().lower()
                if key == "q":
                    return
                if key == "s" and proto.state == 2:
                    proto.local_change(3)
                if key == "p":
                    proto.local_change(1 if proto.state == 6 else 6)
        now = time.monotonic()
        if "off" in timers and now >= timers["off"]:
            del timers["off"]
            if proto.state == 5:
                proto.local_change(1)
        if "ack" in timers and now >= timers["ack"]:
            del timers["ack"]
            if proto.state == 2:
                proto.local_change(3)
        proto.tick()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
