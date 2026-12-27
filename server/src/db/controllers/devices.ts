import { eq, and } from "drizzle-orm";
import { Database } from "../database";
import { devices } from "../schema/devices";
import { DeviceIdentity, OSC } from "../../osc";
import { z } from "zod";
import { deleteHotkeysForDevice } from "./hotkeys";

export const getDevices = async () => {
  return await Database.db.query.devices.findMany({
    with: {
      channels: true,
    },
  });
};
export type DevicesList = Awaited<ReturnType<typeof getDevices>>;

export const getDevice = async (id: number) => {
  return await Database.db.query.devices.findFirst({
    where: eq(devices.id, id),
  });
};
export type Device = Awaited<ReturnType<typeof getDevice>>;

export const deleteDevice = (id: number) => {
  deleteHotkeysForDevice(id);
  Database.db.delete(devices).where(eq(devices.id, id)).execute();
  OSC.removeDevice(id);
};

type NewDevice = typeof devices.$inferInsert;
export const createDevice = async (device: NewDevice) => {
  const existingDevices = await Database.db.query.devices.findFirst({
    where: and(eq(devices.ip, device.ip), eq(devices.port, device.port)),
  });
  if (existingDevices) {
    throw new Error("Device with same IP & Port already exists");
  } else {
    const newDevice = await Database.db
      .insert(devices)
      .values(device)
      .returning({
        insertedId: devices.id,
        ip: devices.ip,
        port: devices.port,
      });
    OSC.addDevice(newDevice[0].insertedId, newDevice[0].ip, newDevice[0].port);
  }
};
export const updateDevice = async (id: number, device: NewDevice) => {
  const existingDevices = await Database.db.query.devices.findFirst({
    where: and(eq(devices.ip, device.ip), eq(devices.port, device.port)),
  });
  if (existingDevices && existingDevices.id !== id) {
    throw new Error("Device with same IP & Port already exists");
  }
  await Database.db
    .update(devices)
    .set(device)
    .where(eq(devices.id, id))
    .execute();
  OSC.addDevice(id, device.ip, device.port, device.uid ?? null);
};

/**
 * An outstation has told us its unique id for the first time, or has turned up
 * at a new address - save it so that it is still found after a restart.
 */
export const saveDeviceIdentity = async (identity: DeviceIdentity) => {
  await Database.db
    .update(devices)
    .set({ uid: identity.uid, ip: identity.ip, port: identity.port })
    .where(eq(devices.id, identity.id))
    .execute();
};

export const syncDevice = async (id: number) => {
  const deviceIp = await Database.db
    .select({
      ip: devices.ip,
      uid: devices.uid,
    })
    .from(devices)
    .limit(1)
    .where(eq(devices.id, id));
  if (deviceIp.length !== 1) throw new Error("Device does not exist");
  const ip = deviceIp[0].ip;
  const deviceResponse = await fetch(`http://${ip}:80/about.json`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
    },
    cache: "no-cache",
    redirect: "follow",
    referrerPolicy: "no-referrer",
  });
  if (!deviceResponse.ok) throw new Error("Could not connect to device");
  const deviceResponseJson = await deviceResponse.json();
  if (!deviceResponseJson)
    throw new Error("Could not interpret device response");
  const schema = z.object({
    uid: z.string().optional(),
    config: z.object({
      name: z.object({
        value: z.string(),
      }),
      "osc-recieveport": z.object({
        value: z.coerce.number(),
      }),
    }),
  });
  console.log(deviceResponseJson);
  const deviceData = schema.safeParse(deviceResponseJson);
  if (!deviceData.success)
    throw new Error(
      "Could not interpret device response correctly + " +
        deviceData.error.message
    );
  await Database.db
    .update(devices)
    .set({
      name: deviceData.data.config.name.value,
      port: deviceData.data.config["osc-recieveport"].value,
    })
    .where(eq(devices.id, id))
    .execute();
  // The port may have changed, so point the OSC connection at the new one
  OSC.addDevice(
    id,
    ip,
    deviceData.data.config["osc-recieveport"].value,
    deviceData.data.uid ?? deviceIp[0].uid
  );
  return true;
};

const diagnosticsSchema = z.object({
  version: z.string().optional(),
  serial: z.string().optional(),
  uid: z.string().optional(),
  stateString: z.string().optional(),
  serverConnected: z.boolean().optional(),
  cpuTempDegrees: z.number().optional(),
  uptimeSeconds: z.number().optional(),
  resetCause: z.string().optional(),
  lastCrash: z.string().nullable().optional(),
  lastUpdate: z
    .object({
      ok: z.boolean(),
      version: z.string().nullable().optional(),
      message: z.string().optional(),
    })
    .nullable()
    .optional(),
  stats: z.record(z.number().nullable()).optional(),
  network: z.record(z.string()).optional(),
  os: z.string().optional(),
});
export type DeviceDiagnostics = z.infer<typeof diagnosticsSchema>;

/**
 * Fetch the diagnostics an outstation publishes on its own web interface (uptime, why it last restarted,
 * counters, its crash log and the result of its last firmware update).
 */
export const getDeviceDiagnostics = async (
  id: number
): Promise<DeviceDiagnostics> => {
  const ip = OSC.getDeviceAddress(id);
  if (ip === null) throw new Error("Device does not exist");
  let response;
  try {
    response = await fetch(`http://${ip}:80/about.json`, {
      signal: AbortSignal.timeout(4000),
    });
  } catch (err) {
    throw new Error("Could not reach the outstation's web interface");
  }
  if (!response.ok) throw new Error("Outstation returned an error");
  const parsed = diagnosticsSchema.safeParse(await response.json());
  if (!parsed.success)
    throw new Error("Could not understand the outstation's diagnostics");
  return parsed.data;
};
