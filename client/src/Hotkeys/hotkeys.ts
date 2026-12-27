import { useEffect, useState } from "react";
import type { HotkeyAction, HotkeysList } from "../../../server/src/db/controllers/hotkeys";

/**
 * Whether this page is the one that key presses are going to. It is not when another program or browser tab is in front, or the address bar or developer tools are being typed into - and hotkeys cannot work then.
 */
export const usePageHasFocus = () => {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const onFocus = () => setFocused(true);
    const onBlur = () => setFocused(false);
    const onVisibilityChange = () => setFocused(document.visibilityState === "visible" && document.hasFocus());
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // In case it changed between the first render and now
    setFocused(document.hasFocus());
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);
  return focused;
};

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
