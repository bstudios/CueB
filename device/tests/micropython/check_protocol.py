# Run by test_on_micropython.py, under MicroPython: exercises protocol.py from the folder given
import sys
import time
sys.path.insert(0, sys.argv[1])
import protocol

sent = []
applied = []
p = protocol.Protocol("uid", "8.1.0", 77, lambda ip, port, address, *args: sent.append((ip, port, address, args)),
                      applied.append, time.ticks_ms, time.ticks_diff)

# Silent until a server speaks
p.local_change(1)
assert sent == [], sent

# Two servers, a cue from one (sent twice, with a float as other OSC software would)
assert p.on_message("/cueb/ping", (11, 53100), "10.0.0.1")
assert p.on_message("/cueb/ping", (22, 53100), "10.0.0.2")
assert p.on_message("/cueb/set", (11, 1, 5.0, 53100), "10.0.0.1")
assert p.on_message("/cueb/set", (11, 1, 5, 53100), "10.0.0.1")
assert applied == [1, 5], applied
to_second = [message for message in sent if message[0] == "10.0.0.2"]
# (uid, boot, version, state, session, seq, needAck, firmware): the other server is told, against its own session
assert to_second[-1][3][3] == 5 and to_second[-1][3][4] == 22 and to_second[-1][3][6] == 1, to_second[-1]

# A change made here is resent to both until each acknowledges
p.local_change(1)
count = len(sent)
started = time.ticks_ms()
while time.ticks_diff(time.ticks_ms(), started) < 700:
    p.tick()
assert len(sent) == count + 2 * len(protocol.RETRY_SCHEDULE_MS), (len(sent), count)
status = sent[-1][3]
p.on_message("/cueb/ack", (11, status[1], status[2]), "10.0.0.1")
assert p.needs_ack()
p.on_message("/cueb/ack", (22, status[1], status[2]), "10.0.0.2")
assert not p.needs_ack()

assert not p.on_message("/cueb/set", ("x", 1, 2, 3), "10.0.0.1")
assert p.stats["cuesApplied"] == 1 and p.stats["cuesRepeated"] == 1, p.stats
print("OK", protocol.__file__)
