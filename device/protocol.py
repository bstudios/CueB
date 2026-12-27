"""
CueB outstation <-> server protocol (version 2).

This module is deliberately free of any hardware imports so that exactly the
same code runs on the Pico (MicroPython) and on a desktop (CPython) for the
unit tests and the simulator. See the top level Readme for the message
reference.

Design rules:
 - The outstation never broadcasts. It only ever talks to the address that a
   server last spoke to it from, so with no server running it is silent.
 - Every command from the server carries (session, seq). A command is applied
   at most once: retransmissions and stale packets are answered with the
   current status but never re-applied.
 - Every state change made on the outstation (button press, auto green off)
   bumps `version`. It is retransmitted on a short back-off until the server
   acknowledges that exact version, and after that the 1Hz ping/status
   exchange repairs anything that is still out of step.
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
        self.acked_version = 0  # last version the server confirmed it has seen
        self.session = 0        # (session, seq) of the last command applied
        self.seq = 0

        self.server = None      # (ip, port) of the server we last heard from
        self.last_heard = None  # tick value when a server last spoke to us
        self._changed_at = 0
        self._retry_index = len(RETRY_SCHEDULE_MS)

    '''
    Helpers
    '''
    def server_alive(self):
        if self.server is None or self.last_heard is None:
            return False
        if self._ticks_diff(self._ticks_ms(), self.last_heard) < SERVER_TIMEOUT_MS:
            return True
        # Forget the server completely, so a tick counter wrapping round days later cannot make it look alive again
        self.server = None
        self.last_heard = None
        return False

    def needs_ack(self):
        return self.acked_version != self.version

    def _send_status(self, dest):
        self._send(dest[0], dest[1], "/cueb/status",
                   self.uid, self.boot_id, self.version, self.state,
                   self.session, self.seq, 1 if self.needs_ack() else 0,
                   self.firmware)

    def _heard_from(self, ip, port):
        self.server = (ip, port)
        self.last_heard = self._ticks_ms()

    def _set(self, new_state):
        self.state = new_state
        self.version = (self.version + 1) & 0x3FFFFFFF
        self._apply_state(new_state)

    '''
    Outstation changes its own state (button, timer)
    '''
    def local_change(self, new_state):
        self.stats["localChanges"] += 1
        self._set(new_state)
        self._changed_at = self._ticks_ms()
        self._retry_index = 0
        if self.server_alive():
            self._send_status(self.server)

    '''
    Call regularly (every 10ms or so) to drive retransmissions
    '''
    def tick(self):
        self.server_alive()  # expires a server that has gone quiet
        if self._retry_index >= len(RETRY_SCHEDULE_MS):
            return
        if not self.needs_ack():
            self._retry_index = len(RETRY_SCHEDULE_MS)
            return
        elapsed = self._ticks_diff(self._ticks_ms(), self._changed_at)
        if elapsed < RETRY_SCHEDULE_MS[self._retry_index]:
            return
        self._retry_index += 1
        if self.server_alive():
            self.stats["retransmits"] += 1
            self._send_status(self.server)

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
            self._heard_from(src_ip, args[1])
            self._send_status(self.server)
            return True

        if address == "/cueb/set" and len(args) == 4:
            # (session, seq, state, replyPort) - server wants a new state
            session, seq, new_state, reply_port = args
            self._heard_from(src_ip, reply_port)
            is_new = session != self.session or seq > self.seq
            if is_new and STATE_READY <= new_state <= STATE_IDENTIFY:
                self.session = session
                self.seq = seq
                self._set(new_state)
                # The reply below tells the server both that the command landed and what the state now is, so no separate acknowledgement is needed
                self.acked_version = self.version
                self.stats["cuesApplied"] += 1
            else:
                self.stats["cuesRepeated"] += 1
            self._send_status(self.server)
            return True

        if address == "/cueb/ack" and len(args) == 2:
            # (bootId, version) - server confirms it has seen that version of our state
            if self.server is not None and src_ip == self.server[0]:
                self.last_heard = self._ticks_ms()
            if args[0] == self.boot_id and args[1] == self.version:
                self.acked_version = self.version
            return True

        if address == "/cueb/discover" and len(args) == 1:
            # (replyPort) - a server is scanning the network. Answer, but do not adopt it as our server
            self._send_status((src_ip, args[0]))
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
