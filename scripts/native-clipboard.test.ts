import { expect, test } from "bun:test";
import { copyShareImageNative, shouldPreferNativeClipboardShare } from "../src/lib/shareNativeClipboard";

test("result image sharing uses the native clipboard only in a Tauri window", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    Reflect.deleteProperty(globalThis, "window");
    expect(shouldPreferNativeClipboardShare()).toBe(false);

    const browser = {};
    Object.defineProperty(globalThis, "window", { configurable: true, value: browser });
    expect(shouldPreferNativeClipboardShare()).toBe(false);
    expect(await copyShareImageNative(new Blob())).toBe(false);

    Object.assign(browser, { __TAURI_INTERNALS__: {} });
    expect(shouldPreferNativeClipboardShare()).toBe(true);
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
