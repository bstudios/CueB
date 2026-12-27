/**
 * All communication with the outstations (protocol version 2).
 *
 * The message reference is in the top level Readme. In short:
 *  - Every command ("cue") carries (session, seq). The outstation applies each
 *    one at most once and reports the last one it applied, which is how we
 *    know a cue has landed.
 *  - A cue is sent several times in its first few milliseconds, then on a
 *    back-off, and is abandoned after CUE_EXPIRE_AFTER_MS. A cue is never
 *    delivered late: if it could not be delivered promptly it is reported as
 *    failed so that the operator can decide what to do.
 *  - One ping a second per outstation keeps state in step and detects
 *    outstations going offline. Everything is unicast apart from the single
 *    broadcast packet used to scan for outstations.
 *  - Outstations are recognised by their unique id, so they are followed if
 *    their IP address changes.
 *  - More than one server (on different computers) can use the same
 *    outstations. An outstation tracks each server separately by its session
 *    number, tells every one of them about each change, and always reports
 *    back to a server the sequence number of that server's own last cue.
 */
import dgram from "dgram";
import os from "os";
import { EventEmitter } from "events";
import { decodeOsc, encodeOsc, OscArg } from "./oscCodec";

/** How often an online outstation is pinged */
export const PING_INTERVAL_MS = 1000;
/** Random extra delay added to each ping, so outstations are not all pinged in the same instant */
export const PING_JITTER_MS = 200;
/** How often an offline outstation is pinged */
export const OFFLINE_PING_INTERVAL_MS = 3000;
/** An outstation is offline when nothing has been heard from it for this long */
export const OFFLINE_AFTER_MS = 3500;
/** When (ms after the first send) a cue that has not been confirmed is sent again */
export const CUE_RESEND_AT_MS = [15, 40, 100, 200, 400, 800, 1600];
/** When an unconfirmed cue is abandoned and reported as failed */
export const CUE_EXPIRE_AFTER_MS = 2000;
/** How long a failed cue is reported to clients for */
export const FAILED_DISPLAY_MS = 6000;
/** How long an outstation has to download new firmware, restart and report the new version */
export const UPDATE_TIMEOUT_MS = 120000;
/** How long a failed firmware update is reported to clients for */
export const UPDATE_FAILED_DISPLAY_MS = 60000;
const TICK_MS = 100;

export const STATE_MIN = 1;
export const STATE_MAX = 7;

export type DeviceStatus = {
  /** The state the outstation last reported, or false if it is offline */
  state: number | false;
  /** The state of a cue that has been sent but not yet confirmed */
  pending: number | null;
  /** The state of a cue that could not be delivered */
  failed: number | null;
  firmware: string | null;
  /** Progress of a firmware update that this server asked for */
  update: "updating" | "failed" | null;
};
export type DeviceStatuses = { [deviceId: number]: DeviceStatus };
export type DiscoveredDevice = {
  ip: string;
  port: number;
  uid: string;
  firmware: string | null;
};
export type DeviceIdentity = {
  id: number;
  ip: string;
  port: number;
  uid: string;
};

export interface Transport {
  send(data: Buffer, port: number, ip: string): void;
  close(): void;
}

type Cue = {
  seq: number;
  state: number;
  startedAt: number;
  /** How many of the resends in CUE_RESEND_AT_MS have been made */
  resends: number;
  timer?: NodeJS.Timeout;
};

type Device = {
  id: number;
  ip: string;
  port: number;
  uid: string | null;
  state: number | false;
  firmware: string | null;
  lastHeard: number;
  nextPingAt: number;
  cue: Cue | null;
  failed: number | null;
  failedTimer?: NodeJS.Timeout;
  /** The boot id the outstation last reported, which changes each time it restarts */
  bootId: number | null;
  update: {
    target: string;
    failed: boolean;
    timer: NodeJS.Timeout;
    /** The boot id when the update was asked for */
    bootId: number | null;
  } | null;
};

/** The broadcast address of every network this computer is connected to */
export const getBroadcastAddresses = () => {
  const addresses = new Set<string>();
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const address of iface ?? []) {
      if (address.family !== "IPv4" || address.internal) continue;
      const ip = address.address.split(".").map(Number);
      const mask = address.netmask.split(".").map(Number);
      addresses.add(ip.map((octet, i) => (octet | ~mask[i]) & 0xff).join("."));
    }
  }
  return [...addresses];
};

/**
 * Events:
 *  - "status": the result of getStatuses() has changed
 *  - "identity" (DeviceIdentity): an outstation's unique id has been learnt, or its address has changed
 *  - "cueFailed" (deviceId, state): a cue was abandoned without being confirmed
 */
export class OutstationManager extends EventEmitter {
  /** Identifies this run of the server, so outstations do not mistake our first cue for an old one */
  readonly session = 1 + Math.floor(Math.random() * 0x3ffffffe);
  private seq = 0;
  private port = 0;
  private transport: Transport | null = null;
  private devices = new Map<number, Device>();
  private tickTimer: NodeJS.Timeout | null = null;
  private discovered: Map<string, DiscoveredDevice> | null = null;

  /** Open the UDP port. Rejects if the port cannot be used. */
  start(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket({ type: "udp4" });
      socket.once("error", reject);
      socket.on("message", (data, rinfo) => this.receive(data, rinfo));
      socket.bind(port, () => {
        socket.off("error", reject);
        socket.on("error", (err) => console.error("OSC socket error", err));
        socket.setBroadcast(true);
        this.attach(
          {
            send: (data, toPort, ip) =>
              socket.send(data, toPort, ip, (err) => {
                // Usually an unreachable address - the device simply shows as offline
                if (err) console.error(`OSC send to ${ip} failed`, err.message);
              }),
            close: () => socket.close(),
          },
          port
        );
        console.log("OSC is listening on port", port);
        resolve();
      });
    });
  }

  /** Use the given transport - start() calls this, tests call it directly */
  attach(transport: Transport, port: number) {
    this.transport = transport;
    this.port = port;
    if (this.tickTimer === null)
      this.tickTimer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    if (this.tickTimer !== null) clearInterval(this.tickTimer);
    this.tickTimer = null;
    for (const id of [...this.devices.keys()]) this.removeDevice(id);
    this.transport?.close();
    this.transport = null;
  }

  addDevice(id: number, ip: string, port: number, uid: string | null = null) {
    const existing = this.devices.get(id);
    if (
      existing &&
      existing.ip === ip &&
      existing.port === port &&
      (uid === null || existing.uid === null || existing.uid === uid)
    ) {
      // Nothing about where it is has changed, so keep what is known about it (its state, a cue that is
      // on its way, a firmware update in progress) rather than starting again from offline
      if (uid !== null) existing.uid = uid;
      return;
    }
    this.removeDevice(id);
    this.devices.set(id, {
      id,
      ip,
      port,
      uid,
      state: false,
      firmware: null,
      lastHeard: 0,
      nextPingAt: 0,
      cue: null,
      failed: null,
      bootId: null,
      update: null,
    });
    this.tick();
    this.emit("status");
  }

  removeDevice(id: number) {
    const device = this.devices.get(id);
    if (!device) return;
    this.clearCue(device);
    clearTimeout(device.failedTimer);
    clearTimeout(device.update?.timer);
    this.devices.delete(id);
    this.emit("status");
  }

  getStatuses(): DeviceStatuses {
    const statuses: DeviceStatuses = {};
    for (const device of this.devices.values()) {
      statuses[device.id] = {
        state: device.state,
        pending: device.cue?.state ?? null,
        failed: device.failed,
        firmware: device.firmware,
        update:
          device.update === null
            ? null
            : device.update.failed
            ? "failed"
            : "updating",
      };
    }
    return statuses;
  }

  /**
   * Send a cue to an outstation. Returns straight away - progress is reported
   * through the "status" event (pending, then either the new state or failed).
   */
  setState(id: number, state: number) {
    const device = this.devices.get(id);
    if (!device) throw new Error("Device does not exist");
    if (!Number.isInteger(state) || state < STATE_MIN || state > STATE_MAX)
      throw new Error("Invalid state");
    // The same cue is already on its way
    if (device.cue?.state === state) return;

    const alreadyThere =
      // While another cue is on its way the last reported state says nothing about where the outstation
      // will end up, so the new cue is always sent - otherwise a Reset pressed to cancel it would be lost
      device.cue === null &&
      // Asking for standby when it is already showing must not un-acknowledge it
      ((state === 2 && (device.state === 2 || device.state === 3)) ||
        // Go is the exception: sending it again re-fires it (restarting the auto off timer)
        (state === device.state && state !== 5));

    this.clearCue(device);
    clearTimeout(device.failedTimer);
    device.failed = null;
    if (!alreadyThere) {
      this.seq += 1;
      const cue: Cue = {
        seq: this.seq,
        state,
        startedAt: Date.now(),
        resends: 0,
      };
      device.cue = cue;
      this.sendCue(device, cue);
      this.scheduleCue(device, cue);
    }
    this.emit("status");
  }

  /**
   * Ask an outstation to update itself to the firmware served by our web server on httpPort.
   * Returns straight away - progress is reported through the "status" event: "updating" until the
   * outstation reports the target version, or "failed" if it has not done so in UPDATE_TIMEOUT_MS.
   */
  requestUpdate(id: number, httpPort: number, targetVersion: string) {
    const device = this.devices.get(id);
    if (!device) throw new Error("Device does not exist");
    if (device.update !== null && !device.update.failed) return;
    // The outstation refuses to update unless it is idle, so that an update cannot interrupt a cue
    if (device.state !== 1 || device.cue !== null)
      throw new Error(
        "An outstation can only be updated while it is connected and idle"
      );
    if (device.firmware === targetVersion) return;
    clearTimeout(device.update?.timer);
    const update: NonNullable<Device["update"]> = {
      target: targetVersion,
      failed: false,
      bootId: device.bootId,
      timer: setTimeout(
        () => this.failUpdate(device, update),
        UPDATE_TIMEOUT_MS
      ),
    };
    device.update = update;
    this.send(device, "/cueb/update", [httpPort]);
    // Sent twice in case the first is lost - the outstation ignores a request while it is already updating
    setTimeout(() => {
      if (device.update === update && !update.failed)
        this.send(device, "/cueb/update", [httpPort]);
    }, 500);
    this.emit("status");
  }

  private failUpdate(device: Device, update: NonNullable<Device["update"]>) {
    if (device.update !== update || update.failed) return;
    console.log("Firmware update was not completed", device.id);
    clearTimeout(update.timer);
    update.failed = true;
    update.timer = setTimeout(() => {
      if (device.update === update) device.update = null;
      this.emit("status");
    }, UPDATE_FAILED_DISPLAY_MS);
    this.emit("status");
  }

  /** Ask an outstation to restart. It will drop offline for a few seconds. */
  requestReboot(id: number) {
    const device = this.devices.get(id);
    if (!device) throw new Error("Device does not exist");
    this.send(device, "/cueb/reboot", [this.session]);
  }

  /** Where an outstation was last heard from, for fetching diagnostics from its web interface */
  getDeviceAddress(id: number) {
    return this.devices.get(id)?.ip ?? null;
  }

  /**
   * Ask every outstation on the local networks to identify itself, and return
   * the ones that are not already in the project.
   */
  discover(waitMs = 1500): Promise<DiscoveredDevice[]> {
    if (this.discovered === null) {
      this.discovered = new Map();
      const message = encodeOsc("/cueb/discover", [this.port]);
      // Outstations only hear the scan on the port they listen on, so as well as the default try every
      // port that an outstation in the project has been moved to
      const ports = new Set([this.defaultDevicePort]);
      for (const device of this.devices.values()) ports.add(device.port);
      for (const address of getBroadcastAddresses()) {
        for (const port of ports) this.transport?.send(message, port, address);
      }
    }
    const discovered = this.discovered;
    return new Promise((resolve) =>
      setTimeout(() => {
        if (this.discovered === discovered) this.discovered = null;
        resolve([...discovered.values()]);
      }, waitMs)
    );
  }
  /** The port outstations listen on unless they have been configured otherwise */
  defaultDevicePort = 53001;

  /** A packet has arrived */
  receive(data: Buffer, rinfo: { address: string; port: number }) {
    const message = decodeOsc(data);
    if (message === null || message.address !== "/cueb/status") return;
    const [uid, boot, version, state, session, seq, needAck, firmware] =
      message.args;
    if (
      typeof uid !== "string" ||
      typeof boot !== "number" ||
      typeof version !== "number" ||
      typeof state !== "number" ||
      typeof session !== "number" ||
      typeof seq !== "number" ||
      typeof needAck !== "number"
    )
      return;
    const fw = typeof firmware === "string" ? firmware : null;

    const device = this.findDevice(uid, rinfo);
    if (!device) {
      this.discovered?.set(uid, {
        ip: rinfo.address,
        port: rinfo.port,
        uid,
        firmware: fw,
      });
      return;
    }

    if (
      device.uid !== uid ||
      device.ip !== rinfo.address ||
      device.port !== rinfo.port
    ) {
      // First contact, or the outstation has moved to a new address - remember it
      device.uid = uid;
      device.ip = rinfo.address;
      device.port = rinfo.port;
      this.emit("identity", {
        id: device.id,
        ip: device.ip,
        port: device.port,
        uid,
      } as DeviceIdentity);
    }

    let changed = device.state !== state || device.firmware !== fw;
    device.lastHeard = Date.now();
    if (device.state === false) {
      // Back online - return to the normal ping rate straight away
      device.nextPingAt = device.lastHeard + PING_INTERVAL_MS;
    }
    device.state = state;
    device.firmware = fw;
    if (
      device.cue !== null &&
      session === this.session &&
      seq >= device.cue.seq
    ) {
      // The outstation has applied our cue (or one sent after it)
      this.clearCue(device);
      changed = true;
    }
    if (device.update !== null && !device.update.failed) {
      if (fw === device.update.target) {
        // The outstation is back, running the firmware we asked it to install
        clearTimeout(device.update.timer);
        device.update = null;
        changed = true;
      } else if (
        device.update.bootId !== null &&
        boot !== device.update.bootId
      ) {
        // It has restarted and is still not on the new firmware. New firmware is installed before anything
        // else runs, so either it never downloaded it or it tried it and went back to the old one
        this.failUpdate(device, device.update);
      }
    }
    device.bootId = boot;
    if (needAck) {
      // The outstation changed state by itself and wants to know that we have seen it
      this.send(device, "/cueb/ack", [this.session, boot, version]);
    }
    if (changed) this.emit("status");
  }

  private findDevice(uid: string, rinfo: { address: string; port: number }) {
    let byAddress: Device | undefined;
    for (const device of this.devices.values()) {
      if (device.uid === uid) return device;
      if (
        device.uid === null &&
        device.ip === rinfo.address &&
        device.port === rinfo.port
      )
        byAddress = device;
    }
    return byAddress;
  }

  private tick() {
    if (this.transport === null) return;
    const now = Date.now();
    for (const device of this.devices.values()) {
      if (device.state !== false && now - device.lastHeard > OFFLINE_AFTER_MS) {
        console.log("Device timed out", device.id);
        device.state = false;
        this.emit("status");
      }
      if (now >= device.nextPingAt) {
        device.nextPingAt =
          now +
          (device.state === false ? OFFLINE_PING_INTERVAL_MS : PING_INTERVAL_MS) +
          Math.random() * PING_JITTER_MS;
        this.send(device, "/cueb/ping", [this.session, this.port]);
      }
    }
  }

  private sendCue(device: Device, cue: Cue) {
    this.send(device, "/cueb/set", [
      this.session,
      cue.seq,
      cue.state,
      this.port,
    ]);
  }

  private scheduleCue(device: Device, cue: Cue) {
    const expired = cue.resends >= CUE_RESEND_AT_MS.length;
    const dueAt =
      cue.startedAt +
      (expired ? CUE_EXPIRE_AFTER_MS : CUE_RESEND_AT_MS[cue.resends]);
    cue.timer = setTimeout(() => {
      if (device.cue !== cue) return;
      if (expired) {
        console.log("Cue was not confirmed", device.id, cue.state);
        device.cue = null;
        device.failed = cue.state;
        device.failedTimer = setTimeout(() => {
          device.failed = null;
          this.emit("status");
        }, FAILED_DISPLAY_MS);
        this.emit("status");
        this.emit("cueFailed", device.id, cue.state);
        return;
      }
      cue.resends += 1;
      this.sendCue(device, cue);
      this.scheduleCue(device, cue);
    }, Math.max(0, dueAt - Date.now()));
  }

  private clearCue(device: Device) {
    if (device.cue === null) return;
    clearTimeout(device.cue.timer);
    device.cue = null;
  }

  private send(device: Device, address: string, args: OscArg[]) {
    try {
      this.transport?.send(encodeOsc(address, args), device.port, device.ip);
    } catch (err) {
      console.error("Could not send to device", device.id, err);
    }
  }
}

export const OSC = new OutstationManager();
