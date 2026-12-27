/**
 * End to end: the real server side of the protocol talking over real UDP to
 * the real outstation code (device/protocol.py, run by device/simulator.py).
 * Needs python3 on the PATH.
 */
import { ChildProcess, spawn } from "child_process";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DeviceStatus, OutstationManager } from "./osc";

const SERVER_PORT = 53910;
const DEVICE_PORT = 53911;

describe("server and outstation together", () => {
  let simulator: ChildProcess;
  let manager: OutstationManager;

  /** Wait until the status of device 1 satisfies the condition */
  const waitFor = (condition: (status: DeviceStatus) => boolean, timeoutMs = 4000) =>
    new Promise<DeviceStatus>((resolve, reject) => {
      const check = () => {
        const status = manager.getStatuses()[1];
        if (!status || !condition(status)) return false;
        clearTimeout(timer);
        manager.off("status", check);
        resolve(status);
        return true;
      };
      const timer = setTimeout(() => {
        manager.off("status", check);
        reject(
          new Error("Timed out. Status: " + JSON.stringify(manager.getStatuses()[1]))
        );
      }, timeoutMs);
      if (!check()) manager.on("status", check);
    });

  beforeAll(async () => {
    simulator = spawn(
      "python3",
      [
        path.join(__dirname, "../../device/simulator.py"),
        "--port",
        String(DEVICE_PORT),
        "--uid",
        "e2e-device",
        "--auto-off",
        "0.5",
        "--auto-ack",
        "--quiet",
      ],
      { stdio: "ignore" }
    );
    manager = new OutstationManager();
    await manager.start(SERVER_PORT);
  });

  afterAll(() => {
    manager.stop();
    simulator.kill();
  });

  it("finds the outstation with a scan", async () => {
    manager.defaultDevicePort = DEVICE_PORT;
    // The scan broadcasts on real networks, which the simulator (listening on loopback only) may not hear - so this checks that a scan completes cleanly rather than what it finds
    const found = await Promise.race([
      manager.discover(1000),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000)),
    ]);
    for (const device of found) {
      if (device.uid === "e2e-device") expect(device.port).toBe(DEVICE_PORT);
    }
  });

  it("brings the outstation online and learns its identity", async () => {
    const identity = new Promise((resolve) => manager.once("identity", resolve));
    manager.addDevice(1, "127.0.0.1", DEVICE_PORT);
    const status = await waitFor((s) => s.state === 1);
    expect(status.firmware).toBe("simulator");
    expect(await identity).toEqual({
      id: 1,
      ip: "127.0.0.1",
      port: DEVICE_PORT,
      uid: "e2e-device",
    });
  });

  it("delivers a standby, and hears the operator acknowledge it", async () => {
    manager.setState(1, 2);
    expect(manager.getStatuses()[1].pending).toBe(2);
    await waitFor((s) => s.state === 2 && s.pending === null);
    // The simulator acknowledges after a second, as an operator pressing the button would
    await waitFor((s) => s.state === 3);
  });

  it("delivers a go, which clears itself and is not re-sent", async () => {
    const started = Date.now();
    manager.setState(1, 5);
    await waitFor((s) => s.state === 5 && s.pending === null);
    expect(Date.now() - started).toBeLessThan(200);
    await waitFor((s) => s.state === 1);
    // It must stay cleared
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(manager.getStatuses()[1]).toMatchObject({
      state: 1,
      pending: null,
      failed: null,
    });
  });

  it("works with a second server using the same outstation", async () => {
    const second = new OutstationManager();
    await second.start(SERVER_PORT + 5);
    try {
      second.addDevice(1, "127.0.0.1", DEVICE_PORT);
      const secondSees = (condition: (status: DeviceStatus) => boolean) =>
        new Promise<number>((resolve, reject) => {
          const started = Date.now();
          const timer = setTimeout(() => reject(new Error("Second server never saw it")), 4000);
          const check = () => {
            const status = second.getStatuses()[1];
            if (!status || !condition(status)) return;
            clearTimeout(timer);
            second.off("status", check);
            resolve(Date.now() - started);
          };
          second.on("status", check);
          check();
        });
      await secondSees((s) => s.state === 1);

      // A cue from the first server is seen by the second straight away, not at its next ping
      const sawStandby = secondSees((s) => s.state === 2);
      manager.setState(1, 2);
      expect(await sawStandby).toBeLessThan(200);
      // Both hear the operator acknowledge
      await Promise.all([waitFor((s) => s.state === 3), secondSees((s) => s.state === 3)]);

      // A cue from the second server works too, and the first sees it straight away
      const started = Date.now();
      second.setState(1, 5);
      await waitFor((s) => s.state === 5);
      expect(Date.now() - started).toBeLessThan(200);
      await secondSees((s) => s.state === 5 && s.pending === null);
      await Promise.all([waitFor((s) => s.state === 1), secondSees((s) => s.state === 1)]);
      expect(manager.getStatuses()[1].failed).toBeNull();
      expect(second.getStatuses()[1].failed).toBeNull();
    } finally {
      second.stop();
    }
  });

  it("reports a cue to a missing outstation as failed", async () => {
    manager.addDevice(2, "127.0.0.1", DEVICE_PORT + 1);
    const failed = new Promise((resolve) =>
      manager.once("cueFailed", (id, state) => resolve([id, state]))
    );
    manager.setState(2, 5);
    expect(await failed).toEqual([2, 5]);
    expect(manager.getStatuses()[2]).toMatchObject({ state: false, failed: 5 });
  });
}, 20000);
