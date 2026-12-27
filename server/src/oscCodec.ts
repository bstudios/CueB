/**
 * A minimal OSC encoder/decoder covering what the CueB protocol uses.
 *
 * Numbers are always sent as 32 bit integers (OSC type "i") so that what goes
 * on the wire never depends on how a library chooses to guess a type.
 */
export type OscArg = number | string;
export type OscMessage = { address: string; args: OscArg[] };

const oscString = (value: string) => {
  const raw = Buffer.from(value, "utf8");
  // Null terminated, then padded with nulls to a multiple of four bytes
  const padded = Buffer.alloc((raw.length + 4) & ~0x03);
  raw.copy(padded);
  return padded;
};

export const encodeOsc = (address: string, args: OscArg[] = []): Buffer => {
  if (!address.startsWith("/")) throw new Error("OSC address must start with /");
  let tags = ",";
  const data: Buffer[] = [];
  for (const arg of args) {
    if (typeof arg === "number") {
      if (!Number.isInteger(arg) || arg < -0x80000000 || arg > 0x7fffffff)
        throw new Error(`OSC argument ${arg} is not a 32 bit integer`);
      const buf = Buffer.alloc(4);
      buf.writeInt32BE(arg);
      tags += "i";
      data.push(buf);
    } else {
      tags += "s";
      data.push(oscString(arg));
    }
  }
  return Buffer.concat([oscString(address), oscString(tags), ...data]);
};

const readString = (buf: Buffer, offset: number) => {
  const end = buf.indexOf(0, offset);
  if (end === -1) return null;
  return {
    value: buf.toString("utf8", offset, end),
    next: (end + 4) & ~0x03,
  };
};

/**
 * Returns null for anything that is not a well formed OSC message made of
 * numbers and strings - a malformed packet must never throw.
 */
export const decodeOsc = (buf: Buffer): OscMessage | null => {
  const address = readString(buf, 0);
  if (address === null || !address.value.startsWith("/")) return null;
  if (address.next >= buf.length) return { address: address.value, args: [] };
  const tags = readString(buf, address.next);
  if (tags === null || !tags.value.startsWith(",")) return null;
  let offset = tags.next;
  const args: OscArg[] = [];
  for (const tag of tags.value.slice(1)) {
    if (tag === "i" || tag === "f") {
      if (offset + 4 > buf.length) return null;
      args.push(tag === "i" ? buf.readInt32BE(offset) : buf.readFloatBE(offset));
      offset += 4;
    } else if (tag === "d") {
      if (offset + 8 > buf.length) return null;
      args.push(buf.readDoubleBE(offset));
      offset += 8;
    } else if (tag === "s" || tag === "S") {
      const str = readString(buf, offset);
      if (str === null) return null;
      args.push(str.value);
      offset = str.next;
    } else {
      return null;
    }
  }
  return { address: address.value, args };
};
