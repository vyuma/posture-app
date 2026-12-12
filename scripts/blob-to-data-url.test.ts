import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { blobToDataUrl } from "../src/lib/blobToDataUrl";

const browser = new Window();
const previousReader = Object.getOwnPropertyDescriptor(globalThis, "FileReader");
const image = new browser.Blob([Uint8Array.of(0x00, 0x7f, 0x80, 0xff)], { type: "image/png" }) as Blob;

beforeAll(() => Object.defineProperty(globalThis, "FileReader", { configurable: true, value: browser.FileReader }));
afterAll(() => {
  if (previousReader) Object.defineProperty(globalThis, "FileReader", previousReader);
  else Reflect.deleteProperty(globalThis, "FileReader");
});

test("preserves the image MIME type and binary bytes in the data URL", async () => {
  expect(await blobToDataUrl(image)).toBe("data:image/png;base64,AH+A/w==");
});

test("rejects with the error reported by FileReader", async () => {
  const error = new DOMException("Cannot read image", "NotReadableError");
  const read = spyOn(browser.FileReader.prototype, "readAsDataURL").mockImplementation(function () {
    Object.defineProperty(this, "error", { value: error });
    this.dispatchEvent(new browser.ProgressEvent("error"));
  });
  try {
    await expect(blobToDataUrl(image)).rejects.toBe(error);
  } finally {
    read.mockRestore();
  }
});
