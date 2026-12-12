import { expect, mock, spyOn, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import * as developerAccess from "../src/features/developer/DeveloperAccessContext";
import { developerPreviewForPath } from "../web/developerPreview";

for (const [path, heading] of [
  ["/dev/model", "姿勢モデル 特徴量抽出ラボ"],
  ["/dev/anago", "アナゴの小さなリアクション"],
]) {
  for (const [status, enabled, outcome] of [
    ["checking", true, "wait"],
    ["anonymous", false, "redirect"],
    ["authenticated", true, "render"],
    ["anonymous", true, "render"], // Debug builds may grant access without a session.
  ] as const) {
    test(`${path} with ${status} session and developer access ${enabled ? "enabled" : "disabled"}`, async () => {
      const access = spyOn(developerAccess, "useDeveloperAccess").mockReturnValue({
        enabled, status, canLogout: false,
        refresh: async () => false, logout: async () => {},
      });
      const original = Object.getOwnPropertyDescriptor(globalThis, "window");
      const replace = mock(() => {});
      Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { replace } } });
      try {
        // Render the real lazy page without starting camera or animation effects.
        const stream = await renderToReadableStream(developerPreviewForPath(path));
        await stream.allReady;
        const html = await new Response(stream).text();
        if (outcome === "render") expect(html).toContain(`<h1>${heading}</h1>`);
        else expect(html).toBe("");
        if (outcome === "redirect") expect(replace.mock.calls).toEqual([["/dev/login"]]);
        else expect(replace).not.toHaveBeenCalled();
      } finally {
        access.mockRestore();
        if (original) Object.defineProperty(globalThis, "window", original);
        else Reflect.deleteProperty(globalThis, "window");
      }
    });
  }
}

test("the developer login and app routes fall through to the web router", () => {
  expect(developerPreviewForPath("/dev/login")).toBeNull();
  expect(developerPreviewForPath("/app")).toBeNull();
});
