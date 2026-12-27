/**
 * The outstation firmware that ships with this server, which outstations can be updated to over the network.
 *
 * It is a folder made by device/build_firmware.py, containing manifest.json and the files it lists. An
 * outstation asked to update fetches /firmware/manifest.json and then /firmware/files/<path> for each file.
 */
import fs from "fs";
import path from "path";

export type FirmwareFile = { path: string; size: number; sha256: string };
export type FirmwareManifest = {
  version: string;
  compiled?: boolean;
  files: FirmwareFile[];
};

export const firmwareDir = () =>
  process.env.CUEB_FIRMWARE_DIR ?? path.join(__dirname, "../../firmware");

let cache: { dir: string; manifest: FirmwareManifest | null } | undefined;

/** The firmware this server can install, or null if it was built without any */
export const getFirmware = (): FirmwareManifest | null => {
  const dir = firmwareDir();
  if (cache?.dir === dir) return cache.manifest;
  let manifest: FirmwareManifest | null = null;
  try {
    const parsed = JSON.parse(
      fs.readFileSync(path.join(dir, "manifest.json"), "utf8")
    );
    if (
      typeof parsed.version === "string" &&
      Array.isArray(parsed.files) &&
      parsed.files.every(
        (file: FirmwareFile) =>
          typeof file.path === "string" &&
          typeof file.size === "number" &&
          typeof file.sha256 === "string"
      )
    )
      manifest = parsed;
    else console.error("Firmware manifest is not valid");
  } catch (err) {
    console.log("No outstation firmware available at", dir);
  }
  cache = { dir, manifest };
  return manifest;
};

/**
 * The content for a request under /firmware/, or null if there is nothing to serve.
 * Only the manifest and the files it lists can be fetched.
 */
export const readFirmwareFile = (urlPath: string): Buffer | null => {
  const manifest = getFirmware();
  if (manifest === null) return null;
  try {
    if (urlPath === "/firmware/manifest.json")
      return fs.readFileSync(path.join(firmwareDir(), "manifest.json"));
    const prefix = "/firmware/files/";
    if (!urlPath.startsWith(prefix)) return null;
    const wanted = urlPath.slice(prefix.length);
    const file = manifest.files.find((entry) => entry.path === wanted);
    if (!file) return null;
    return fs.readFileSync(path.join(firmwareDir(), ...file.path.split("/")));
  } catch (err) {
    console.error("Could not read firmware file", urlPath, err);
    return null;
  }
};
