import { describe, expect, it } from "vitest";
import { decodeBarcodes, imageKind } from "../src/barcode.js";
import { barcodePng } from "./barcode-png.js";

describe("imageKind", () => {
  it("knows images by their first bytes", () => {
    expect(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]))).toBe("jpeg");
    expect(imageKind(barcodePng("5449000000996"))).toBe("png");
    expect(imageKind(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(imageKind(new TextEncoder().encode("hello world, not an image"))).toBeNull();
    expect(imageKind(new Uint8Array())).toBeNull();
  });
});

describe("decodeBarcodes", () => {
  it("reads an EAN-13 from a PNG", async () => {
    expect(await decodeBarcodes(barcodePng("5449000000996"))).toEqual(["5449000000996"]);
  });
  it("reads a UPC-A as its 13-digit form", async () => {
    // 036000291452 is a valid UPC-A; as EAN-13 it starts with 0
    expect(await decodeBarcodes(barcodePng("0036000291452"))).toEqual(["0036000291452"]);
  });
  it("returns [] for something that is not an image", async () => {
    expect(await decodeBarcodes(new TextEncoder().encode("not an image"))).toEqual([]);
    expect(await decodeBarcodes(new Uint8Array())).toEqual([]);
  });
  it("returns [] for an image with no barcode", async () => {
    const blank = barcodePng("5449000000996").slice();
    expect(await decodeBarcodes(blank.subarray(0, 40))).toEqual([]);
  });
});
