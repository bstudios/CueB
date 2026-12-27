import { initTRPC } from "@trpc/server";
import type { CreateHTTPContextOptions } from "@trpc/server/adapters/standalone";
import { createHTTPHandler } from "@trpc/server/adapters/standalone";
import { createServer } from "http";
import type { AddressInfo } from "net";
import type { CreateWSSContextFnOptions } from "@trpc/server/adapters/ws";
import { applyWSSHandler } from "@trpc/server/adapters/ws";
import { observable } from "@trpc/server/observable";
import { WebSocketServer } from "ws";
import { EventEmitter } from "events";
import { z } from "zod";
import cors from "cors";
import path from "path";
import url from "url";
import fs from "fs";
import {
  DevicesList,
  createDevice,
  deleteDevice,
  getDeviceDiagnostics,
  getDevices,
  syncDevice,
} from "./db/controllers/devices";
import { DeviceStatuses, OSC, STATE_MAX, STATE_MIN } from "./osc";
import {
  DEVICE_HOTKEY_ACTIONS,
  HotkeysList,
  MASTER_HOTKEY_ACTIONS,
  getHotkeys,
  setHotkey,
} from "./db/controllers/hotkeys";
import { mimeTypes } from "./utils/mimeTypes";
import { getFirmware, readFirmwareFile } from "./firmware";

function createContext(
  _opts: CreateHTTPContextOptions | CreateWSSContextFnOptions
) {
  return {};
}
type Context = Awaited<ReturnType<typeof createContext>>;
const t = initTRPC.context<Context>().create();
const publicProcedure = t.procedure;
const router = t.router;

export const eventEmitter = new EventEmitter();
// Every connected client adds a listener to each of these, so the default limit of 10 is too low
eventEmitter.setMaxListeners(0);
OSC.setMaxListeners(0);

const connectionStatusRouter = router({
  connectionStatus: publicProcedure.query(() => {
    return "Connected";
  }),
  webSocketStatus: publicProcedure.subscription(() => {
    return observable<{ status: number }>((emit) => {
      // One straight away, so a client knows it is connected without waiting for the first tick
      emit.next({ status: 200 });
      const timer = setInterval(() => {
        emit.next({ status: 200 });
      }, 1000);

      return () => {
        clearInterval(timer);
      };
    });
  }),
});

const devicesRouter = router({
  sub: publicProcedure.subscription(() => {
    return observable<{ devices: DevicesList }>((emit) => {
      const broadcast = () => {
        getDevices().then((DevicesList) => {
          emit.next({ devices: DevicesList });
        });
      };

      // When client joins, send them the current devices
      broadcast();

      eventEmitter.on("trpc.devices", broadcast);
      return () => {
        eventEmitter.off("trpc.devices", broadcast);
      };
    });
  }),
  create: publicProcedure
    .input(
      z.object({
        ip: z.string(),
        name: z.string(),
        port: z.number(),
      })
    )
    .mutation(async ({ input }) => {
      await createDevice(input);
      eventEmitter.emit("trpc.devices");
      return {};
    }),
  delete: publicProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      deleteDevice(input.id);
      eventEmitter.emit("trpc.devices");
      eventEmitter.emit("trpc.hotkeys");
      return {};
    }),
  requestSync: publicProcedure
    .input(
      z.object({
        id: z.number(),
      })
    )
    .mutation(async ({ input }) => {
      // Get the config from the device and set it up as the new config
      const sync = await syncDevice(input.id);
      if (sync) eventEmitter.emit("trpc.devices");
      return sync;
    }),
  subStatus: publicProcedure.subscription(() => {
    return observable<DeviceStatuses>((emit) => {
      const broadcast = () => {
        emit.next(OSC.getStatuses());
      };

      // When client joins, send them the current statuses
      broadcast();

      OSC.on("status", broadcast);
      return () => {
        OSC.off("status", broadcast);
      };
    });
  }),
  setState: publicProcedure
    .input(
      z.object({
        id: z.number(),
        newState: z.number().int().min(STATE_MIN).max(STATE_MAX),
      })
    )
    .mutation(({ input }) => {
      OSC.setState(input.id, input.newState);
      return {};
    }),
  /** The outstation firmware that came with this server, which outstations can be updated to */
  firmware: publicProcedure.query(() => {
    const firmware = getFirmware();
    return firmware === null ? null : { version: firmware.version };
  }),
  updateFirmware: publicProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      const firmware = getFirmware();
      if (firmware === null)
        throw new Error("This server has no outstation firmware to install");
      // The outstation fetches the firmware from this web server
      const address = server.address() as AddressInfo | null;
      if (address === null) throw new Error("Web server is not running");
      OSC.requestUpdate(input.id, address.port, firmware.version);
      return {};
    }),
  /** Ask an outstation to restart */
  reboot: publicProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => {
      OSC.requestReboot(input.id);
      return {};
    }),
  /** Uptime, counters, crash log and so on, read from the outstation itself */
  diagnostics: publicProcedure
    .input(z.object({ id: z.number() }))
    .mutation(({ input }) => getDeviceDiagnostics(input.id)),
  scanForDevices: publicProcedure.mutation(() => {
    // One broadcast packet per network - outstations not yet in the project reply
    return OSC.discover();
  }),
});

const hotkeysRouter = router({
  sub: publicProcedure.subscription(() => {
    return observable<{ hotkeys: HotkeysList }>((emit) => {
      const broadcast = () => {
        getHotkeys().then((hotkeys) => {
          emit.next({ hotkeys });
        });
      };

      // When client joins, send them the current hotkeys
      broadcast();

      eventEmitter.on("trpc.hotkeys", broadcast);
      return () => {
        eventEmitter.off("trpc.hotkeys", broadcast);
      };
    });
  }),
  set: publicProcedure
    .input(
      z.object({
        action: z.enum([...DEVICE_HOTKEY_ACTIONS, ...MASTER_HOTKEY_ACTIONS]),
        device: z.number().nullable(),
        // For example "F5" or "Ctrl+Shift+KeyG". Null removes the key from the button
        key: z
          .string()
          .regex(/^((Ctrl|Alt|Shift|Meta)\+)*[A-Za-z0-9]+$/)
          .max(60)
          .nullable(),
      })
    )
    .mutation(async ({ input }) => {
      await setHotkey(input);
      eventEmitter.emit("trpc.hotkeys");
      return {};
    }),
});

// Merge routers together
const appRouter = router({
  hotkeys: hotkeysRouter,
  devices: devicesRouter,
  connectionStatus: connectionStatusRouter,
});
export type AppRouter = typeof appRouter;

const handler = createHTTPHandler({
  router: appRouter,
  middleware: cors(),
  createContext() {
    return {};
  },
});
export const server = createServer((req, res) => {
  if (req.url?.startsWith("/firmware/")) {
    // Outstations fetch firmware updates from here
    const data = readFirmwareFile(req.url);
    if (data === null) {
      res.statusCode = 404;
      return res.end("Not found");
    }
    res.setHeader("Content-Type", "application/octet-stream");
    res.setHeader("Content-Length", data.length);
    return res.end(data);
  }
  if (req.url?.startsWith("/api")) {
    // Send for TRPC to handle
    const newReq = req;
    newReq.url = newReq.url?.replace(/^\/api/, "");
    return handler(newReq, res);
  }
  if (req.url !== undefined) {
    const parsedUrl = url.parse(req.url);
    if (parsedUrl.pathname !== null) {
      const sanitizePath = path
        .normalize(parsedUrl.pathname)
        .replace(/^(\.\.[/\\])+/, "");
      let pathname = path.join(__dirname, "../../public/", sanitizePath);

      fs.exists(pathname, function (exist) {
        if (!exist) {
          // if the file is not found, return 404
          res.statusCode = 404;
          res.end(`File ${pathname} not found!`);
          return;
        }

        // if is a directory, then look for index.html
        if (fs.statSync(pathname).isDirectory()) {
          pathname += "/index.html";
        }

        // read file from file system
        fs.readFile(pathname, function (err, data) {
          if (err) {
            res.statusCode = 500;
            res.end(`Error getting the file: ${err}.`);
          } else {
            // based on the URL path, extract the file extention. e.g. .js, .doc, ...
            const ext = path.parse(pathname).ext;
            // if the file is found, set Content-type and send data
            res.setHeader("Content-type", mimeTypes[ext] || "text/plain");
            res.end(data);
          }
        });
      });
    }
  }
});

// ws server
const wss = new WebSocketServer({ server });
applyWSSHandler<AppRouter>({
  wss,
  router: appRouter,
  createContext,
});
