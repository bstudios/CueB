import type { HotkeyAction, HotkeysList } from "../../../server/src/db/controllers/hotkeys";

export type { HotkeyAction, HotkeysList };

const MODIFIER_CODES = ["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight"];

/**
 * The name a key press is stored under, for example "F5", "Numpad1" or "Ctrl+Shift+KeyG".
 *
 * This uses the physical key (KeyboardEvent.code) rather than the character it types, so it does not depend on the keyboard layout or on caps lock, and the number pad is told apart from the number row - which suits a programmable keypad.
 * Returns null for a press of only a modifier key, or a key the browser cannot identify.
 */
export const keyFromEvent = (event: KeyboardEvent): string | null => {
  if (!event.code || event.code === "Unidentified" || MODIFIER_CODES.includes(event.code)) return null;
  if (!/^[A-Za-z0-9]+$/.test(event.code)) return null;
  const parts = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Meta");
  parts.push(event.code);
  return parts.join("+");
};

/**
 * How a stored key is shown to a person: "Ctrl+Shift+KeyG" becomes "Ctrl + Shift + G"
 */
export const formatKey = (key: string) =>
  key
    .split("+")
    .map((part) =>
      part
        .replace(/^Key(?=[A-Z]$)/, "")
        .replace(/^Digit(?=[0-9]$)/, "")
        .replace(/^Numpad/, "Num ")
        .replace(/^Arrow/, "")
        .replace(/^Meta$/, navigator.platform.toLowerCase().includes("mac") ? "Cmd" : "Win")
    )
    .join(" + ");

/**
 * Whether a key press should be left alone because the person is typing into something
 */
export const isTyping = (event: KeyboardEvent) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
};

/**
 * The key for a button, if it has one. Device is null for the buttons of the master channel.
 */
export const keyFor = (hotkeys: HotkeysList, action: HotkeyAction, device: number | null) =>
  hotkeys.find((hotkey) => hotkey.action === action && hotkey.device === device)?.key ?? null;
