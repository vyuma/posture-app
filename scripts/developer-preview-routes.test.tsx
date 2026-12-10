import { expect, mock, spyOn, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import ReactDOM from "react-dom/client";

const browser = new Window({ url: "https://example.test" });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  IS_REACT_ACT_ENVIRONMENT: true,
});

mock.module("../src/features/landing/LandingPage", () => ({ LandingPage: () => <main>Home</main> }));

mock.module("../src/features/work/WorkApp", () => ({ default: () => <main>App</main> }));
mock.module("../src/features/posture/ModelLab", () => ({ default: () => <main>ModelLab</main> }));
mock.module("../src/features/overlay/AnagoMotionPreview", () => ({ default: () => <main>AnagoMotionPreview</main> }));

for (const [pathname, page] of [["/dev/model", "ModelLab"], ["/dev/anago", "AnagoMotionPreview"]]) {
  for (const allowed of [false, true]) {
    test(`${pathname} waits for access, then ${allowed ? "shows the matching preview" : "replaces the URL with the developer login"}`, async () => {
      browser.happyDOM.setURL(`https://example.test${pathname}`);
      document.body.innerHTML = '<div id="root"></div>';
      const host = document.getElementById("root")!;
      const replace = spyOn(browser.location, "replace").mockImplementation(() => {});
      const mount = spyOn(ReactDOM, "createRoot");
      const session = Promise.withResolvers<boolean>();
      const request = spyOn(globalThis, "fetch").mockImplementation(async () =>
        Response.json({ authenticated: await session.promise })
      );
      try {
        // Each page load re-evaluates the entry point, which reads location at startup.
        await act(async () => { await import(`../web/main.tsx?case=${page}-${allowed}`); });
        expect(request).toHaveBeenCalled();
        expect(request.mock.calls[0][0]).toBe("/api/dev-session");
        expect(host.innerHTML).toBe("");
        expect(replace).not.toHaveBeenCalled();

        await act(async () => { session.resolve(allowed); });
        if (allowed) {
          expect(host.textContent).toBe(page);
          expect(replace).not.toHaveBeenCalled();
        } else {
          expect(host.innerHTML).toBe("");
          expect(replace).toHaveBeenCalledWith("/dev/login");
        }
      } finally {
        const root = mount.mock.results[0]?.value;
        if (root) await act(() => root.unmount());
        mount.mockRestore();
        replace.mockRestore();
        request.mockRestore();
      }
    });
  }
}
