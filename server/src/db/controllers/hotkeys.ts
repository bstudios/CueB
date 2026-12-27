import { and, eq, isNull } from "drizzle-orm";
import { Database } from "../database";
import { hotkeys } from "../schema/hotkeys";

/** Buttons of a single device that a key can be tied to */
export const DEVICE_HOTKEY_ACTIONS = ["standby", "go", "reset", "preset"] as const;
/** Buttons of the master channel that a key can be tied to */
export const MASTER_HOTKEY_ACTIONS = [
  "masterStandby",
  "masterGo",
  "masterClear",
] as const;
export type HotkeyAction =
  | typeof DEVICE_HOTKEY_ACTIONS[number]
  | typeof MASTER_HOTKEY_ACTIONS[number];

export const getHotkeys = async () => {
  return await Database.db.select().from(hotkeys);
};
export type HotkeysList = Awaited<ReturnType<typeof getHotkeys>>;

const isDeviceAction = (action: string) =>
  (DEVICE_HOTKEY_ACTIONS as readonly string[]).includes(action);

/**
 * Tie a key to a button, or pass a key of null to leave the button with no key.
 * A button has at most one key and a key works at most one button, so anything in the way is replaced.
 */
export const setHotkey = async (input: {
  action: HotkeyAction;
  device: number | null;
  key: string | null;
}) => {
  if (isDeviceAction(input.action) !== (input.device !== null))
    throw new Error("That button does not exist");
  Database.db.transaction((tx) => {
    tx.delete(hotkeys)
      .where(
        and(
          eq(hotkeys.action, input.action),
          input.device === null
            ? isNull(hotkeys.device)
            : eq(hotkeys.device, input.device)
        )
      )
      .run();
    if (input.key !== null) {
      tx.delete(hotkeys).where(eq(hotkeys.key, input.key)).run();
      tx.insert(hotkeys)
        .values({ key: input.key, action: input.action, device: input.device })
        .run();
    }
  });
};

export const deleteHotkeysForDevice = (deviceId: number) => {
  Database.db.delete(hotkeys).where(eq(hotkeys.device, deviceId)).run();
};
