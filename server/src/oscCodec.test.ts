import { describe, expect, it } from "vitest";
import { decodeOsc, encodeOsc } from "./oscCodec";

describe("oscCodec", () => {
  it("encodes numbers as 32 bit integers", () => {
    const buf = encodeOsc("/cueb/set", [1, 2, 5, 53100]);
    expect(buf.toString("latin1", 0, 20)).toBe("/cueb/set\0\0\0,iiii\0\0\0");
    expect(buf.length).toBe(36);
    expect(buf.readInt32BE(28)).toBe(5);
  });

  it("round trips numbers and strings", () => {
    const args = ["e66118604b", 0, -1, 0x3fffffff, "8.1.0", ""];
    expect(decodeOsc(encodeOsc("/cueb/status", args))).toEqual({
      address: "/cueb/status",
      args,
    });
  });

  it("decodes floats, as sent by other OSC software", () => {
    const buf = Buffer.concat([
      Buffer.from("/x\0\0,f\0\0", "latin1"),
      Buffer.from([0x40, 0xa0, 0, 0]),
    ]);
    expect(decodeOsc(buf)).toEqual({ address: "/x", args: [5] });
  });

  it("refuses to encode anything that is not an integer", () => {
    expect(() => encodeOsc("/x", [1.5])).toThrow();
    expect(() => encodeOsc("/x", [NaN])).toThrow();
    expect(() => encodeOsc("x", [])).toThrow();
  });

  it("returns null rather than throwing on malformed packets", () => {
    const good = encodeOsc("/cueb/status", ["abc", 1, 2]);
    for (let length = 0; length < good.length; length++) {
      expect(() => decodeOsc(good.subarray(0, length))).not.toThrow();
    }
    expect(decodeOsc(Buffer.from("hello"))).toBeNull();
    expect(decodeOsc(Buffer.alloc(0))).toBeNull();
    expect(decodeOsc(good.subarray(0, good.length - 2))).toBeNull();
    expect(decodeOsc(Buffer.from("/x\0\0,b\0\0", "latin1"))).toBeNull();
  });
});
