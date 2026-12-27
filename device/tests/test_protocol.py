"""
Unit tests for the outstation side of the protocol. Runs on a desktop:

    python3 -m unittest discover -s device/tests
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from protocol import Protocol, RETRY_SCHEDULE_MS, SERVER_TIMEOUT_MS

SERVER = "10.0.0.1"
PORT = 53100
SESSION = 1234
SERVER_B = "10.0.0.2"
SESSION_B = 9876


class Harness:
    def __init__(self):
        self.now = 1000
        self.sent = []
        self.applied = []
        self.proto = Protocol("uid1", "9.9.9", 77, self.send, self.applied.append,
                              lambda: self.now, lambda a, b: a - b)

    def send(self, ip, port, address, *args):
        self.sent.append((ip, port, address, args))

    def advance(self, ms):
        # Move time forward a millisecond at a time, as the main loop would
        for _ in range(ms):
            self.now += 1
            self.proto.tick()

    def ping(self, ip=SERVER, session=SESSION):
        return self.proto.on_message("/cueb/ping", (session, PORT), ip)

    def set(self, seq, state, session=SESSION, ip=SERVER):
        return self.proto.on_message("/cueb/set", (session, seq, state, PORT), ip)

    def statuses_to(self, ip):
        keys = ("uid", "boot", "version", "state", "session", "seq", "needAck", "firmware")
        return [dict(zip(keys, args)) for to, _port, address, args in self.sent if to == ip and address == "/cueb/status"]

    def last_status(self):
        ip, port, address, args = self.sent[-1]
        assert address == "/cueb/status"
        keys = ("uid", "boot", "version", "state", "session", "seq", "needAck", "firmware")
        status = dict(zip(keys, args))
        status["to"] = (ip, port)
        return status


class ProtocolTests(unittest.TestCase):
    def test_silent_until_a_server_speaks(self):
        h = Harness()
        h.proto.local_change(1)
        h.proto.local_change(6)
        h.advance(5000)
        self.assertEqual(h.sent, [])
        self.assertEqual(h.applied, [1, 6])

    def test_ping_is_answered_with_status_to_the_sender(self):
        h = Harness()
        h.proto.local_change(1)
        self.assertTrue(h.ping())
        status = h.last_status()
        self.assertEqual(status["to"], (SERVER, PORT))
        self.assertEqual(status["uid"], "uid1")
        self.assertEqual(status["state"], 1)
        self.assertEqual(status["needAck"], 1)
        self.assertEqual(status["firmware"], "9.9.9")

    def test_set_is_applied_once_and_duplicates_only_answered(self):
        h = Harness()
        h.set(1, 5)
        h.set(1, 5)
        h.set(1, 5)
        self.assertEqual(h.applied, [5])
        self.assertEqual(len(h.sent), 3)
        status = h.last_status()
        self.assertEqual((status["session"], status["seq"], status["state"]), (SESSION, 1, 5))
        self.assertEqual(status["needAck"], 0)

    def test_late_go_does_not_relight_after_auto_off(self):
        h = Harness()
        h.set(4, 5)
        h.proto.local_change(1)  # auto green off
        h.set(4, 5)              # a delayed copy of the same go
        self.assertEqual(h.proto.state, 1)
        self.assertEqual(h.applied, [5, 1])

    def test_older_sequence_is_ignored(self):
        h = Harness()
        h.set(10, 2)
        h.set(9, 5)
        self.assertEqual(h.proto.state, 2)
        self.assertEqual(h.last_status()["seq"], 10)

    def test_new_session_is_accepted_even_with_lower_sequence(self):
        h = Harness()
        h.set(10, 2)
        h.set(1, 5, session=SESSION + 1)
        self.assertEqual(h.proto.state, 5)

    def test_invalid_states_are_rejected(self):
        h = Harness()
        h.set(1, 2)
        h.set(2, 99)
        h.set(3, 0)
        self.assertEqual(h.proto.state, 2)
        self.assertEqual(h.last_status()["seq"], 1)

    def test_local_change_is_retried_until_acknowledged(self):
        h = Harness()
        h.ping()
        h.sent.clear()
        h.proto.local_change(3)
        self.assertEqual(len(h.sent), 1)
        h.advance(RETRY_SCHEDULE_MS[1] + 1)
        self.assertEqual(len(h.sent), 3)
        status = h.last_status()
        self.assertEqual(status["needAck"], 1)
        h.proto.on_message("/cueb/ack", (SESSION, status["boot"], status["version"]), SERVER)
        h.advance(2000)
        self.assertEqual(len(h.sent), 3)
        self.assertFalse(h.proto.needs_ack())

    def test_retries_stop_after_the_schedule(self):
        h = Harness()
        h.ping()
        h.sent.clear()
        h.proto.local_change(3)
        h.advance(4000)
        self.assertEqual(len(h.sent), 1 + len(RETRY_SCHEDULE_MS))
        # ... and the next ping still reports that an acknowledgement is wanted
        h.ping()
        self.assertEqual(h.last_status()["needAck"], 1)

    def test_ack_for_an_old_version_or_boot_is_ignored(self):
        h = Harness()
        h.ping()
        h.proto.local_change(3)
        h.proto.on_message("/cueb/ack", (SESSION, 77, h.proto.version - 1), SERVER)
        h.proto.on_message("/cueb/ack", (SESSION, 78, h.proto.version), SERVER)
        h.proto.on_message("/cueb/ack", (SESSION + 1, 77, h.proto.version), SERVER)
        self.assertTrue(h.proto.needs_ack())

    def test_stops_talking_to_a_server_that_has_gone_quiet(self):
        h = Harness()
        h.ping()
        h.advance(SERVER_TIMEOUT_MS + 1)
        self.assertFalse(h.proto.server_alive())
        h.sent.clear()
        h.proto.local_change(6)
        h.advance(3000)
        self.assertEqual(h.sent, [])

    def test_discover_is_answered_but_server_not_adopted(self):
        h = Harness()
        self.assertTrue(h.proto.on_message("/cueb/discover", (4000,), "10.0.0.9"))
        self.assertEqual(h.last_status()["to"], ("10.0.0.9", 4000))
        self.assertEqual(h.proto.servers, {})

    # More than one server at once
    def test_every_server_is_told_about_a_button_press(self):
        h = Harness()
        h.ping(SERVER, SESSION)
        h.ping(SERVER_B, SESSION_B)
        h.sent.clear()
        h.proto.local_change(3)
        self.assertEqual(len(h.statuses_to(SERVER)), 1)
        self.assertEqual(len(h.statuses_to(SERVER_B)), 1)
        # Only one acknowledges: the other keeps being told, the first is left alone
        status = h.statuses_to(SERVER)[0]
        h.proto.on_message("/cueb/ack", (SESSION, status["boot"], status["version"]), SERVER)
        h.advance(1000)
        self.assertEqual(len(h.statuses_to(SERVER)), 1)
        self.assertEqual(len(h.statuses_to(SERVER_B)), 1 + len(RETRY_SCHEDULE_MS))
        self.assertTrue(h.proto.needs_ack())
        h.proto.on_message("/cueb/ack", (SESSION_B, status["boot"], status["version"]), SERVER_B)
        self.assertFalse(h.proto.needs_ack())

    def test_other_servers_are_told_about_a_cue_straight_away(self):
        h = Harness()
        h.ping(SERVER, SESSION)
        h.ping(SERVER_B, SESSION_B)
        h.sent.clear()
        h.set(1, 5, SESSION, SERVER)
        to_a, to_b = h.statuses_to(SERVER), h.statuses_to(SERVER_B)
        # The sender gets its confirmation, and needs to acknowledge nothing
        self.assertEqual((to_a[0]["session"], to_a[0]["seq"], to_a[0]["state"], to_a[0]["needAck"]), (SESSION, 1, 5, 0))
        self.assertEqual(len(to_a), 1)
        # The other server is told the new state, against its own session
        self.assertEqual((to_b[0]["session"], to_b[0]["seq"], to_b[0]["state"], to_b[0]["needAck"]), (SESSION_B, 0, 5, 1))

    def test_repeat_from_one_server_is_ignored_after_a_cue_from_another(self):
        h = Harness()
        h.set(7, 5, SESSION, SERVER)
        h.set(3, 1, SESSION_B, SERVER_B)
        h.set(7, 5, SESSION, SERVER)  # a delayed copy of the first server's go
        self.assertEqual(h.proto.state, 1)
        self.assertEqual(h.applied, [5, 1])
        # ... and each server still sees its own sequence number confirmed
        self.assertEqual(h.statuses_to(SERVER)[-1]["seq"], 7)
        self.assertEqual(h.statuses_to(SERVER_B)[-1]["seq"], 3)

    def test_a_server_that_goes_quiet_is_dropped_but_the_other_is_kept(self):
        h = Harness()
        h.ping(SERVER, SESSION)
        h.advance(3000)
        h.ping(SERVER_B, SESSION_B)
        h.advance(3000)
        self.assertEqual(list(h.proto.servers), [SESSION_B])
        self.assertTrue(h.proto.server_alive())
        h.sent.clear()
        h.proto.local_change(6)
        self.assertEqual(len(h.statuses_to(SERVER)), 0)
        self.assertEqual(len(h.statuses_to(SERVER_B)), 1)

    def test_only_so_many_servers_are_remembered(self):
        h = Harness()
        for i in range(6):
            h.ping("10.0.1.%d" % i, 100 + i)
            h.advance(10)
        self.assertEqual(sorted(h.proto.servers), [102, 103, 104, 105])

    def test_update_and_reboot_requests_are_passed_on(self):
        h = Harness()
        self.assertTrue(h.proto.on_message("/cueb/update", (8080,), SERVER))
        self.assertTrue(h.proto.on_message("/cueb/reboot", (SESSION,), SERVER))
        updates, reboots = [], []
        h.proto.on_update_request = lambda ip, port: updates.append((ip, port))
        h.proto.on_reboot_request = lambda: reboots.append(True)
        h.proto.on_message("/cueb/update", (8080,), SERVER)
        h.proto.on_message("/cueb/reboot", (SESSION,), SERVER)
        self.assertEqual(updates, [(SERVER, 8080)])
        self.assertEqual(reboots, [True])

    def test_counts_what_happened(self):
        h = Harness()
        h.ping()
        h.set(1, 2)
        h.set(1, 2)
        h.proto.local_change(3)
        h.advance(100)
        h.proto.on_message("/nonsense", (), SERVER)
        self.assertEqual(h.proto.stats, {"cuesApplied": 1, "cuesRepeated": 1, "localChanges": 1,
                                         "retransmits": 2, "pings": 1, "ignoredMessages": 1})

    def test_accepts_floats_and_rejects_rubbish(self):
        h = Harness()
        self.assertTrue(h.proto.on_message("/cueb/set", (float(SESSION), 1.0, 2.0, float(PORT)), SERVER))
        self.assertEqual(h.proto.state, 2)
        self.assertFalse(h.proto.on_message("/cueb/set", ("a", 1, 2, 3), SERVER))
        self.assertFalse(h.proto.on_message("/cueb/outstationState", (5,), SERVER))
        self.assertFalse(h.proto.on_message("/cueb/ping", (), SERVER))


if __name__ == "__main__":
    unittest.main()
