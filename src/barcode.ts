import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import { canonicalBarcode, validBarcode } from "./foods.js";

/**
 * Retail barcodes from a photo, on the server, so the phone's plain camera photo works as a scanner: zxing-cpp
 * (zxing-wasm, MIT) decodes JPEG and PNG itself. The WebAssembly binary is read from a local file, never from a CDN:
 * `zxing_reader.wasm` next to the bundled server (`dist/`, copied there by `npm run build`), or, in a checkout
 * running from `src/` (dev, tests), from node_modules.
 */

export type ImageKind = "jpeg" | "png" | "webp";

export function imageKind(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP") return "webp";
  return null;
}

const here = dirname(fileURLToPath(import.meta.url));

function wasmPath(): string {
  const candidates = [
    join(here, "zxing_reader.wasm"),
    join(here, "..", "node_modules", "zxing-wasm", "dist", "reader", "zxing_reader.wasm"),
    join(here, "..", "..", "node_modules", "zxing-wasm", "dist", "reader", "zxing_reader.wasm"),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error("zxing_reader.wasm not found");
  return found;
}

let ready: Promise<unknown> | null = null;
function prepare() {
  ready ??= Promise.resolve(prepareZXingModule({ overrides: { wasmBinary: readFileSync(wasmPath()).buffer as ArrayBuffer }, fireImmediately: true })).catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}

/** The valid retail barcodes in an image (EAN-13, EAN-8, UPC-A, UPC-E), in canonical form, once each; [] for anything else. */
export async function decodeBarcodes(bytes: Uint8Array): Promise<string[]> {
  if (!imageKind(bytes)) return [];
  await prepare();
  const results = await readBarcodes(new Blob([bytes as BlobPart]), {
    formats: ["EAN-13", "EAN-8", "UPC-A", "UPC-E"],
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    maxNumberOfSymbols: 8,
  });
  const out: string[] = [];
  for (const r of results) {
    const c = canonicalBarcode(r.text);
    if (validBarcode(c) && !out.includes(c)) out.push(c);
  }
  return out;
}
