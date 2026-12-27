import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getFirmware, readFirmwareFile } from "./firmware";

describe("firmware", () => {
  let dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "cueb-firmware-"));
    fs.mkdirSync(path.join(dir, "libs"));
    fs.writeFileSync(path.join(dir, "app.mpy"), "the app");
    fs.writeFileSync(path.join(dir, "libs", "lib.mpy"), "a library");
    fs.writeFileSync(path.join(dir, "boot.py"), "not in the manifest");
    fs.writeFileSync(
      path.join(dir, "manifest.json"),
      JSON.stringify({
        version: "9.0.0",
        files: [
          { path: "app.mpy", size: 7, sha256: "aa" },
          { path: "libs/lib.mpy", size: 9, sha256: "bb" },
        ],
      })
    );
    process.env.CUEB_FIRMWARE_DIR = dir;
  });
  afterAll(() => {
    delete process.env.CUEB_FIRMWARE_DIR;
    fs.rmSync(dir, { recursive: true });
  });

  it("reads the version from the manifest", () => {
    expect(getFirmware()?.version).toBe("9.0.0");
  });

  it("serves the manifest and the files it lists", () => {
    expect(readFirmwareFile("/firmware/manifest.json")?.toString()).toContain("9.0.0");
    expect(readFirmwareFile("/firmware/files/app.mpy")?.toString()).toBe("the app");
    expect(readFirmwareFile("/firmware/files/libs/lib.mpy")?.toString()).toBe("a library");
  });

  it("serves nothing else", () => {
    for (const url of [
      "/firmware/files/boot.py",
      "/firmware/files/../manifest.json",
      "/firmware/files/libs/../app.mpy",
      "/firmware/files/",
      "/firmware/",
      "/firmware/app.mpy",
      "/firmware/files/%2e%2e/secret",
    ]) {
      expect(readFirmwareFile(url)).toBeNull();
    }
  });

  it("copes with there being no firmware", () => {
    process.env.CUEB_FIRMWARE_DIR = path.join(dir, "missing");
    expect(getFirmware()).toBeNull();
    expect(readFirmwareFile("/firmware/manifest.json")).toBeNull();
    process.env.CUEB_FIRMWARE_DIR = dir;
  });
});
