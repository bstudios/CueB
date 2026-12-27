"""
CueB outstation <-> server protocol (version 2).

This module is deliberately free of any hardware imports so that exactly the
same code runs on the Pico (MicroPython) and on a desktop (CPython) for the
unit tests and the simulator. See the top level Readme for the message
reference.

Design rules:
 - The outstation never broadcasts. It only ever talks to servers that have
   spoken to it in the last few seconds, so with no server running it is silent.
 - Every command from a server carries (session, seq). A command is applied
   at most once: retransmissions and stale packets are answered with the
   current status but never re-applied.
 - Every state change (button press, auto green off, or a command from a
   server) bumps `version`. Each server is sent it until that server has
   acknowledged that exact version, on a short back-off, and after that the
   1Hz ping/status exchange repairs anything that is still out of step.
 - More than one server can be used at once. Each is tracked separately (by
   its session number), so all of them are told about every change straight
   away, and each sees confirmation of its own commands.
"""

# States - keep in sync with the table in the Readme
STATE_ERROR = 0
STATE_READY = 1
STATE_STANDBY = 2
STATE_STANDBY_ACK = 3
STATE_GO_UNACK = 4
STATE_GO = 5
STATE_PANIC = 6
STATE_IDENTIFY = 7

# Delays (ms, since the change) at which an unacknowledged local change is resent
RETRY_SCHEDULE_MS = (30, 80, 200, 500)
# If nothing has been heard from a server for this long, stop talking to it
SERVER_TIMEOUT_MS = 5000
# How many servers are kept track of at once
MAX_SERVERS = 4
# Positions in the list kept for each server
_IP = 0
_PORT = 1
_HEARD = 2
_SEQ = 3
_KNOWS = 4


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


class Protocol:
    def __init__(self, uid, firmware, boot_id, send, apply_state, ticks_ms, ticks_diff):
        """
        uid         - unique id of this board (string)
        firmware    - firmware version (string)
        boot_id     - random integer chosen at boot, lets the server spot a reboot
        send        - function(ip, port, osc_address, *args), must never raise
        apply_state - function(state), drives the LEDs/timers for a new state
        ticks_ms    - function() returning a millisecond tick counter
        ticks_diff  - function(a, b) returning a - b for two tick values
        """
        self.uid = uid
        self.firmware = firmware
        self.boot_id = boot_id
        self._send = send
        self._apply_state = apply_state
        self._ticks_ms = ticks_ms
        self._ticks_diff = ticks_diff
        # Set this to a function(server_ip, http_port) to be told when a server asks for a firmware update
        self.on_update_request = None
        # Set this to a function() to be told when a server asks for a restart
        self.on_reboot_request = None
        # Counters since boot, for diagnosing a troublesome outstation or network
        self.stats = {
            "cuesApplied": 0,       # commands from the server that changed our state
            "cuesRepeated": 0,      # copies of a command we had already applied (normal in small numbers: the server sends early repeats)
            "localChanges": 0,      # state changes made here (buttons, go timing out)
            "retransmits": 0,       # times a local change had to be sent again because the server had not acknowledged it
            "pings": 0,
            "ignoredMessages": 0,   # messages that were not understood
        }

        self.state = STATE_ERROR
        self.version = 0        # bumped on every state change

        # Every server heard from recently, by its session number. Each is a list of:
        #   [ip, port, tick last heard, seq of its last command we applied, version of our state it is known to have]
        # Keeping these apart is what lets more than one server be used at once: each is told about every change,
        # and a repeat of one server's command is still recognised after a command from another.
        self.servers = {}
        self.last_heard = None  # tick value when any server last spoke to us
        self._changed_at = 0
        self._retry_index = len(RETRY_SCHEDULE_MS)

    '''
    Helpers
    '''
    def _expire(self):
        # Forget servers that have gone quiet (completely, so a tick counter wrapping round days later cannot make one look alive again)
        now = self._ticks_ms()
        for session in [key for key in self.servers if self._ticks_diff(now, self.servers[key][_HEARD]) >= SERVER_TIMEOUT_MS]:
            del self.servers[session]
        if len(self.servers) == 0:
            self.last_heard = None

    def server_alive(self):
        self._expire()
        return len(self.servers) > 0

    def needs_ack(self):
        # True if any server has not yet been confirmed to have our current state
        self._expire()
        for server in self.servers.values():
            if server[_KNOWS] != self.version:
                return True
        return False

    def _heard_from(self, session, ip, port):
        now = self._ticks_ms()
        server = self.servers.get(session)
        if server is None:
            self._expire()
            if len(self.servers) >= MAX_SERVERS:
                # Make room by dropping whichever has been quiet the longest
                oldest = None
                for key in self.servers:
                    if oldest is None or self._ticks_diff(self.servers[key][_HEARD], self.servers[oldest][_HEARD]) < 0:
                        oldest = key
                del self.servers[oldest]
            server = [ip, port, now, 0, -1]
            self.servers[session] = server
        server[_IP] = ip
        server[_PORT] = port
        server[_HEARD] = now
        self.last_heard = now
        return server

    def _send_status(self, session, server):
        self._send(server[_IP], server[_PORT], "/cueb/status",
                   self.uid, self.boot_id, self.version, self.state,
                   session, server[_SEQ], 0 if server[_KNOWS] == self.version else 1,
                   self.firmware)

    def _set(self, new_state):
        self.state = new_state
        self.version = (self.version + 1) & 0x3FFFFFFF
        self._apply_state(new_state)

    def _tell_servers(self, retransmission):
        # Send our status to every server that is not yet known to have the current state
        self._expire()
        for session in self.servers:
            server = self.servers[session]
            if server[_KNOWS] != self.version:
                if retransmission:
                    self.stats["retransmits"] += 1
                self._send_status(session, server)

    def _state_changed(self):
        # Tell the servers now, and start the retransmissions for any that do not acknowledge
        self._changed_at = self._ticks_ms()
        self._retry_index = 0
        self._tell_servers(False)

    '''
    Outstation changes its own state (button, timer)
    '''
    def local_change(self, new_state):
        self.stats["localChanges"] += 1
        self._set(new_state)
        self._state_changed()

    '''
    Call regularly (every 10ms or so) to drive retransmissions
    '''
    def tick(self):
        self._expire()
        if self._retry_index >= len(RETRY_SCHEDULE_MS):
            return
        if not self.needs_ack():
            self._retry_index = len(RETRY_SCHEDULE_MS)
            return
        elapsed = self._ticks_diff(self._ticks_ms(), self._changed_at)
        if elapsed < RETRY_SCHEDULE_MS[self._retry_index]:
            return
        self._retry_index += 1
        self._tell_servers(True)

    '''
    A message has arrived. Returns True if it was understood.
    '''
    def on_message(self, address, args, src_ip):
        understood = self._handle(address, args, src_ip)
        if not understood:
            self.stats["ignoredMessages"] += 1
        return understood

    def _handle(self, address, args, src_ip):
        for arg in args:
            if not _is_number(arg):
                return False
        args = [int(arg) for arg in args]

        if address == "/cueb/ping" and len(args) == 2:
            # (session, replyPort) - server heartbeat, always answered
            self.stats["pings"] += 1
            self._send_status(args[0], self._heard_from(args[0], src_ip, args[1]))
            return True

        if address == "/cueb/set" and len(args) == 4:
            # (session, seq, state, replyPort) - server wants a new state
            session, seq, new_state, reply_port = args
            server = self._heard_from(session, src_ip, reply_port)
            if seq > server[_SEQ] and STATE_READY <= new_state <= STATE_IDENTIFY:
                server[_SEQ] = seq
                self._set(new_state)
                # The reply below tells this server both that the command landed and what the state now is, so it needs no separate acknowledgement
                server[_KNOWS] = self.version
                self.stats["cuesApplied"] += 1
                self._send_status(session, server)
                # Any other servers need to hear about it too
                self._state_changed()
            else:
                self.stats["cuesRepeated"] += 1
                self._send_status(session, server)
            return True

        if address == "/cueb/ack" and len(args) == 3:
            # (session, bootId, version) - that server confirms it has seen that version of our state
            server = self.servers.get(args[0])
            if server is not None:
                server[_HEARD] = self._ticks_ms()
                self.last_heard = server[_HEARD]
                if args[1] == self.boot_id and args[2] == self.version:
                    server[_KNOWS] = self.version
            return True

        if address == "/cueb/discover" and len(args) == 1:
            # (replyPort) - a server is scanning the network. Answer, but do not add it to our servers
            self._send(src_ip, args[0], "/cueb/status",
                       self.uid, self.boot_id, self.version, self.state, 0, 0, 0, self.firmware)
            return True

        if address == "/cueb/update" and len(args) == 1:
            # (httpPort) - the server has firmware for us at http://<server>:<httpPort>/firmware/
            if self.on_update_request is not None:
                self.on_update_request(src_ip, args[0])
            return True

        if address == "/cueb/reboot" and len(args) == 1:
            # (session) - the server wants us to restart
            if self.on_reboot_request is not None:
                self.on_reboot_request()
            return True

        return False
