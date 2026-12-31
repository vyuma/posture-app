import { StrictMode, Suspense } from "react";
import { renderToString } from "react-dom/server";
import { DeveloperAccessProvider } from "../src/features/developer/DeveloperAccessContext";
import { GuidePage } from "../src/features/guide/GuidePage";
import { GUIDES } from "../src/features/guide/guides";
import { LandingPage } from "../src/features/landing/LandingPage";
import { LegalPageView } from "../src/features/legal/LegalContent";

export { SITE_ORIGIN, WEB_PAGES, structuredData, llmsText } from "./pages";

/** Mirror web/main.tsx so the browser can hydrate this markup. */
export function render(path: string) {
  const guide = GUIDES.find(item => item.path === path);
  const page = path === "/" ? <LandingPage />
    : guide ? <GuidePage guide={guide} />
    : path === "/privacy" || path === "/support" ? <LegalPageView page={path === "/privacy" ? "privacy" : "support"} />
    : null;
  if (!page) throw new Error(`No prerenderer for ${path}`);
  return renderToString(<StrictMode><DeveloperAccessProvider><Suspense fallback={null}>{page}</Suspense></DeveloperAccessProvider></StrictMode>);
}
