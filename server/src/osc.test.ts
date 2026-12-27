import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeOsc, encodeOsc, OscArg } from "./oscCodec";
import {
  CUE_EXPIRE_AFTER_MS,
  CUE_RESEND_AT_MS,
  FAILED_DISPLAY_MS,
  OutstationManager,
  UPDATE_FAILED_DISPLAY_MS,
  UPDATE_TIMEOUT_MS,
} from "./osc";

const SERVER_PORT = 53100;
const IP = "10.0.0.20";
const PORT = 53001;

type Sent = { address: string; args: OscArg[]; ip: string; port: number };

const setup = () => {
  const sent: Sent[] = [];
  const manager = new OutstationManager();
  manager.attach(
    {
      send: (data, port, ip) => {
        const message = decodeOsc(data);
        if (message === null) throw new Error("Sent an invalid packet");
        sent.push({ ...message, ip, port });
      },
      close: () => undefined,
    },
    SERVER_PORT
  );
  const statusEvents = vi.fn();
  manager.on("status", statusEvents);
  /** Pretend that an outstation has sent us its status */
  const status = (
    overrides: {
      uid?: string;
      state?: number;
      session?: number;
      seq?: number;
      needAck?: number;
      ip?: string;
      port?: number;
    } = {}
  ) =>
    manager.receive(
      encodeOsc("/cueb/status", [
        overrides.uid ?? "uid-a",
        77,
        4,
        overrides.state ?? 1,
        overrides.session ?? 0,
        overrides.seq ?? 0,
        overrides.needAck ?? 0,
        "8.1.0",
      ]),
      { address: overrides.ip ?? IP, port: overrides.port ?? PORT }
    );
  const sets = () => sent.filter((message) => message.address === "/cueb/set");
  const pings = () => sent.filter((message) => message.address === "/cueb/ping");
  return { manager, sent, status, sets, pings, statusEvents };
};

describe("OutstationManager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends a cue several times straight away, then backs off, then gives up", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    const failed = vi.fn();
    manager.on("cueFailed", failed);

    manager.setState(1, 5);
    expect(sets()).toHaveLength(1);
    expect(sets()[0]).toMatchObject({ ip: IP, port: PORT });
    expect(sets()[0].args).toEqual([manager.session, 1, 5, SERVER_PORT]);
    expect(manager.getStatuses()[1].pending).toBe(5);

    vi.advanceTimersByTime(50);
    expect(sets()).toHaveLength(3);
    vi.advanceTimersByTime(CUE_EXPIRE_AFTER_MS - 51);
    expect(sets()).toHaveLength(1 + CUE_RESEND_AT_MS.length);
    expect(failed).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(failed).toHaveBeenCalledWith(1, 5);
    expect(manager.getStatuses()[1]).toMatchObject({ pending: null, failed: 5 });

    // ... and it is never sent again, however long we wait
    vi.advanceTimersByTime(60000);
    expect(sets()).toHaveLength(1 + CUE_RESEND_AT_MS.length);
    expect(manager.getStatuses()[1].failed).toBeNull();
  });

  it("stops sending as soon as the outstation confirms the cue", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 2);
    status({ state: 2, session: manager.session, seq: 1 });
    expect(manager.getStatuses()[1]).toMatchObject({ state: 2, pending: null });
    vi.advanceTimersByTime(5000);
    expect(sets()).toHaveLength(1);
    expect(manager.getStatuses()[1].failed).toBeNull();
  });

  it("is not fooled by the right state with the wrong sequence", () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 2);
    manager.setState(1, 5);
    // A reply to the first cue, and a reply from before this server started
    status({ state: 5, session: manager.session, seq: 1 });
    status({ state: 5, session: manager.session + 1, seq: 99 });
    expect(manager.getStatuses()[1].pending).toBe(5);
    status({ state: 5, session: manager.session, seq: 2 });
    expect(manager.getStatuses()[1].pending).toBeNull();
  });

  it("confirms a go even if the green light has already gone off again", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 5);
    // The confirmation was lost; the next thing we hear is after the auto off
    status({ state: 1, session: manager.session, seq: 1, needAck: 1 });
    expect(manager.getStatuses()[1]).toMatchObject({ state: 1, pending: null });
    vi.advanceTimersByTime(5000);
    expect(sets()).toHaveLength(1);
  });

  it("never delivers a cue late to an outstation that was offline", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    manager.setState(1, 5);
    vi.advanceTimersByTime(10 * 60 * 1000);
    const before = sets().length;
    status();
    expect(manager.getStatuses()[1]).toMatchObject({ state: 1, pending: null });
    vi.advanceTimersByTime(60000);
    expect(sets()).toHaveLength(before);
  });

  it("replaces a pending cue with a newer one", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 2);
    manager.setState(1, 5);
    vi.advanceTimersByTime(20);
    const states = sets().map((message) => message.args[2]);
    expect(states).toEqual([2, 5, 5]);
  });

  it("does not un-acknowledge a standby, but does re-fire a go", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status({ state: 3 });
    manager.setState(1, 2);
    expect(sets()).toHaveLength(0);
    status({ state: 5 });
    manager.setState(1, 5);
    expect(sets()).toHaveLength(1);
  });

  it("replaces a pending cue when asked for the state the outstation last reported", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status({ state: 1 });
    manager.setState(1, 5);
    // The go may already have landed, so the reset is sent rather than assumed
    manager.setState(1, 1);
    expect(sets().map((message) => message.args[2])).toEqual([5, 1]);
    expect(manager.getStatuses()[1].pending).toBe(1);
    // The go is no longer resent, and the outstation confirming the reset settles it
    status({ state: 1, session: manager.session, seq: 2 });
    vi.advanceTimersByTime(5000);
    expect(sets().filter((message) => message.args[2] === 5)).toHaveLength(1);
    expect(manager.getStatuses()[1]).toMatchObject({ pending: null, failed: null });
  });

  it("rejects unknown devices and invalid states", () => {
    const { manager } = setup();
    manager.addDevice(1, IP, PORT);
    expect(() => manager.setState(2, 5)).toThrow();
    expect(() => manager.setState(1, 0)).toThrow();
    expect(() => manager.setState(1, 8)).toThrow();
    expect(() => manager.setState(1, 2.5)).toThrow();
  });

  it("acknowledges a change made on the outstation", () => {
    const { manager, status, sent } = setup();
    manager.addDevice(1, IP, PORT);
    status({ state: 3, needAck: 1 });
    const acks = sent.filter((message) => message.address === "/cueb/ack");
    expect(acks).toHaveLength(1);
    expect(acks[0].args).toEqual([manager.session, 77, 4]);
    expect(manager.getStatuses()[1].state).toBe(3);
  });

  it("pings about once a second while online and less often when offline", () => {
    const { manager, status, pings } = setup();
    manager.addDevice(1, IP, PORT);
    expect(pings()).toHaveLength(1);
    expect(pings()[0].args).toEqual([manager.session, SERVER_PORT]);
    // Answer every ping, as an outstation would
    for (let i = 0; i < 100; i++) {
      vi.advanceTimersByTime(100);
      status();
    }
    const online = pings().length;
    expect(online).toBeGreaterThanOrEqual(8);
    expect(online).toBeLessThanOrEqual(11);
    expect(manager.getStatuses()[1].state).toBe(1);

    vi.advanceTimersByTime(4000);
    expect(manager.getStatuses()[1].state).toBe(false);
    const before = pings().length;
    vi.advanceTimersByTime(60000);
    const offline = pings().length - before;
    expect(offline).toBeGreaterThanOrEqual(17);
    expect(offline).toBeLessThanOrEqual(21);
  });

  it("learns the unique id, then follows the outstation to a new address", () => {
    const { manager, status, sets } = setup();
    const identity = vi.fn();
    manager.on("identity", identity);
    manager.addDevice(1, IP, PORT);
    status({ uid: "uid-a" });
    expect(identity).toHaveBeenCalledWith({ id: 1, ip: IP, port: PORT, uid: "uid-a" });

    // A different outstation has been given the old address: it is not ours
    status({ uid: "uid-b", state: 6 });
    expect(manager.getStatuses()[1].state).toBe(1);

    status({ uid: "uid-a", ip: "10.0.0.99" });
    expect(identity).toHaveBeenLastCalledWith({
      id: 1,
      ip: "10.0.0.99",
      port: PORT,
      uid: "uid-a",
    });
    manager.setState(1, 2);
    expect(sets()[0].ip).toBe("10.0.0.99");
  });

  it("tells apart outstations sharing an address by their port", () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, 53001);
    manager.addDevice(2, IP, 53002);
    status({ uid: "uid-b", port: 53002, state: 6 });
    expect(manager.getStatuses()[1].state).toBe(false);
    expect(manager.getStatuses()[2].state).toBe(6);
  });

  it("stops everything for a device that is removed with a cue pending", () => {
    const { manager, status, sent } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 5);
    manager.removeDevice(1);
    const before = sent.length;
    vi.advanceTimersByTime(60000);
    expect(sent).toHaveLength(before);
    expect(manager.getStatuses()).toEqual({});
  });

  it("only emits a status event when something has changed", () => {
    const { manager, status, statusEvents } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    statusEvents.mockClear();
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(500);
      status();
    }
    expect(statusEvents).not.toHaveBeenCalled();
  });

  it("clears a failed cue after a while, or when another cue is sent", () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.setState(1, 5);
    vi.advanceTimersByTime(CUE_EXPIRE_AFTER_MS);
    expect(manager.getStatuses()[1].failed).toBe(5);
    manager.setState(1, 2);
    expect(manager.getStatuses()[1]).toMatchObject({ failed: null, pending: 2 });
    vi.advanceTimersByTime(CUE_EXPIRE_AFTER_MS);
    expect(manager.getStatuses()[1].failed).toBe(2);
    vi.advanceTimersByTime(FAILED_DISPLAY_MS);
    expect(manager.getStatuses()[1].failed).toBeNull();
  });

  it("tracks a firmware update until the outstation reports the new version", () => {
    const { manager, status, sent } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.requestUpdate(1, 8080, "9.0.0");
    manager.requestUpdate(1, 8080, "9.0.0");
    vi.advanceTimersByTime(600);
    const requests = sent.filter((message) => message.address === "/cueb/update");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toMatchObject({ args: [8080], ip: IP, port: PORT });
    expect(manager.getStatuses()[1].update).toBe("updating");
    // It drops offline while it restarts, then comes back on the new version
    vi.advanceTimersByTime(20000);
    expect(manager.getStatuses()[1]).toMatchObject({ state: false, update: "updating" });
    manager.receive(
      encodeOsc("/cueb/status", ["uid-a", 78, 1, 1, 0, 0, 1, "9.0.0"]),
      { address: IP, port: PORT }
    );
    expect(manager.getStatuses()[1]).toMatchObject({ firmware: "9.0.0", update: null });
    vi.advanceTimersByTime(UPDATE_TIMEOUT_MS);
    expect(manager.getStatuses()[1].update).toBeNull();
  });

  it("reports a firmware update that never completes as failed", () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.requestUpdate(1, 8080, "9.0.0");
    vi.advanceTimersByTime(UPDATE_TIMEOUT_MS - 1);
    expect(manager.getStatuses()[1].update).toBe("updating");
    vi.advanceTimersByTime(1);
    expect(manager.getStatuses()[1].update).toBe("failed");
    vi.advanceTimersByTime(UPDATE_FAILED_DISPLAY_MS);
    expect(manager.getStatuses()[1].update).toBeNull();
  });

  it("reports a failed update as soon as the outstation returns on its old firmware", () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, PORT);
    status();
    manager.requestUpdate(1, 8080, "9.0.0");
    // Still downloading: same boot, old version
    status();
    expect(manager.getStatuses()[1].update).toBe("updating");
    // Restarted (new boot id) but still reporting the old version: it rolled back
    manager.receive(
      encodeOsc("/cueb/status", ["uid-a", 79, 1, 1, 0, 0, 1, "8.1.0"]),
      { address: IP, port: PORT }
    );
    expect(manager.getStatuses()[1].update).toBe("failed");
    // It can be tried again
    manager.requestUpdate(1, 8080, "9.0.0");
    expect(manager.getStatuses()[1].update).toBe("updating");
  });

  it("asks an outstation to restart", () => {
    const { manager, sent } = setup();
    manager.addDevice(1, IP, PORT);
    manager.requestReboot(1);
    expect(sent.filter((message) => message.address === "/cueb/reboot")).toEqual([
      { address: "/cueb/reboot", args: [manager.session], ip: IP, port: PORT },
    ]);
    expect(() => manager.requestReboot(9)).toThrow();
  });

  it("only updates an outstation that is connected and idle", () => {
    const { manager, status, sent } = setup();
    manager.addDevice(1, IP, PORT);
    expect(() => manager.requestUpdate(1, 8080, "9.0.0")).toThrow();
    status({ state: 2 });
    expect(() => manager.requestUpdate(1, 8080, "9.0.0")).toThrow();
    expect(() => manager.requestUpdate(7, 8080, "9.0.0")).toThrow();
    status({ state: 1 });
    manager.requestUpdate(1, 8080, "8.1.0");
    expect(sent.filter((message) => message.address === "/cueb/update")).toHaveLength(0);
    expect(manager.getStatuses()[1].update).toBeNull();
  });

  it("finds outstations that are not in the project", async () => {
    const { manager, status } = setup();
    manager.addDevice(1, IP, PORT);
    status({ uid: "uid-a" });
    const scan = manager.discover(1500);
    status({ uid: "uid-a" });
    status({ uid: "uid-new", ip: "10.0.0.31" });
    status({ uid: "uid-new", ip: "10.0.0.31" });
    vi.advanceTimersByTime(1500);
    expect(await scan).toEqual([
      { ip: "10.0.0.31", port: PORT, uid: "uid-new", firmware: "8.1.0" },
    ]);
    // Outside of a scan, strangers are ignored
    expect(() => status({ uid: "uid-other", ip: "10.0.0.32" })).not.toThrow();
  });

  it("scans on the default port and on every port a project outstation uses", () => {
    const { manager, sent } = setup();
    manager.addDevice(1, IP, 53001);
    manager.addDevice(2, "10.0.0.21", 53005);
    manager.addDevice(3, "10.0.0.22", 53005);
    sent.length = 0;
    manager.discover(1500);
    const ports = sent
      .filter((message) => message.address === "/cueb/discover")
      .map((message) => message.port);
    // One packet per port for each network this computer is on
    expect(new Set(ports)).toEqual(ports.length > 0 ? new Set([53001, 53005]) : new Set());
    expect(ports.filter((port) => port === 53005).length).toBe(ports.filter((port) => port === 53001).length);
    vi.advanceTimersByTime(1500);
  });

  it("sends a reset pressed while another cue is still on its way", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status({ state: 1 });
    manager.setState(1, 2);
    expect(sets()).toHaveLength(1);
    // The outstation may already have applied the standby, even though it still reports 1 here
    manager.setState(1, 1);
    expect(sets()).toHaveLength(2);
    expect(sets()[1].args.slice(1, 3)).toEqual([2, 1]);
    expect(manager.getStatuses()[1].pending).toBe(1);
  });

  it("keeps what it knows about a device that is added again unchanged", () => {
    const { manager, status, sets } = setup();
    manager.addDevice(1, IP, PORT);
    status({ uid: "uid-a", state: 1 });
    manager.setState(1, 2);
    manager.addDevice(1, IP, PORT, "uid-a");
    expect(manager.getStatuses()[1]).toMatchObject({ state: 1, pending: 2 });
    // The cue is still being resent
    vi.advanceTimersByTime(50);
    expect(sets().length).toBeGreaterThan(1);
    // A new address starts again from offline
    manager.addDevice(1, "10.0.0.99", PORT, "uid-a");
    expect(manager.getStatuses()[1]).toMatchObject({ state: false, pending: null });
  });

  it("ignores packets that are not valid status messages", () => {
    const { manager } = setup();
    manager.addDevice(1, IP, PORT);
    const rinfo = { address: IP, port: PORT };
    expect(() => {
      manager.receive(Buffer.from("rubbish"), rinfo);
      manager.receive(Buffer.alloc(0), rinfo);
      manager.receive(encodeOsc("/cueb/status", []), rinfo);
      manager.receive(encodeOsc("/cueb/status", [1, 2, 3, 4, 5, 6, 7]), rinfo);
      manager.receive(encodeOsc("/cueb/outstationState", [5, "uid"]), rinfo);
    }).not.toThrow();
    expect(manager.getStatuses()[1].state).toBe(false);
  });
});
