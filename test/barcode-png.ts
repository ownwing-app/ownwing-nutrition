import { deflateSync } from "node:zlib";

/** Test images: an EAN-13 drawn as a PNG, the way a phone photo of a label would hold it (sharper). */

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

export function ean13Modules(code: string): string {
  const d = code.split("").map(Number);
  const p = PARITY[d[0]];
  let m = "101";
  for (let i = 0; i < 6; i++) m += (p[i] === "L" ? L : G)[d[i + 1]];
  m += "01010";
  for (let i = 7; i < 13; i++) m += R[d[i]];
  return m + "101";
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** A grayscale PNG of the barcode: 4 px modules, 10 module quiet zones, 80 px tall. */
export function barcodePng(code: string, scale = 4): Uint8Array {
  const modules = ean13Modules(code);
  const quiet = 10;
  const w = (modules.length + 2 * quiet) * scale;
  const h = 80;
  const row = Buffer.alloc(1 + w, 255);
  row[0] = 0;
  for (let i = 0; i < modules.length; i++) if (modules[i] === "1") row.fill(0, 1 + (quiet + i) * scale, 1 + (quiet + i + 1) * scale);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]));
}
