import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { devices } from "./devices";

/**
 * Keyboard shortcuts for the Operate page. Each row ties one key (or key combination) to one button:
 * either a button of a particular device, or - when device is null - a button of the master channel.
 */
export const hotkeys = sqliteTable("hotkeys", {
  id: integer("hotkeys.id", { mode: "number" })
    .primaryKey({
      autoIncrement: true,
    })
    .notNull(),
  // The key as the browser reports it, with any modifiers first - for example "F5", "Numpad1" or "Ctrl+Shift+KeyG"
  key: text("hotkeys.key").notNull().unique(),
  // Which button: see HOTKEY_ACTIONS
  action: text("hotkeys.action").notNull(),
  device: integer("devices.id", { mode: "number" }).references(
    () => devices.id,
    {
      onDelete: "cascade",
      onUpdate: "cascade",
    }
  ),
});
