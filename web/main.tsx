import React from "react";
import { AuthPage } from '../src/features/accounts/AuthPage';
import { NativeLogin } from "./NativeLogin";
import { developerPreviewForPath } from "./developerPreview";
import ReactDOM from "react-dom/client";
import { getAppLanguage, t, useAppLanguage } from "../src/features/i18n";

// Keep the reset and fonts available on every route.
import "../src/styles/base.css";
import { DeveloperAccessProvider } from "../src/features/developer/DeveloperAccessContext";
import { DeveloperLoginPage } from "../src/features/developer/DeveloperLoginPage";
import { GUIDES } from "../src/features/guide/guides";
import { LegalPageView } from "../src/features/legal/LegalContent";

function RouteLoadError() {
  useAppLanguage();
  return (
    <main className="developer-login-page auth-page">
      <div className="developer-login-card developer-login-form">
        <p role="alert">{t("接続できませんでした。ページを再読み込みしてください。")}</p>
        <button type="button" onClick={() => window.location.reload()}>{t("再読み込み")}</button>
      </div>
    </main>
  );
}

// Only handle initial route downloads. Never reload automatically during a measurement.
const unavailable = () => ({ default: RouteLoadError });
const App = React.lazy(() => import("../src/features/work/WorkApp").catch(unavailable));
const LandingPage = React.lazy(() => import("../src/features/landing/LandingPage")
  .then(module => ({ default: module.LandingPage }))
  .catch(unavailable));

const GuidePage = React.lazy(() => import("../src/features/guide/GuidePage")
  .then(module => ({ default: module.GuidePage }))
  .catch(unavailable));

const normalizedPath = window.location.pathname.replace(/\/+$/, "") || "/";
const guide = GUIDES.find(item => item.path === normalizedPath);
const isDeveloperLogin = normalizedPath === "/dev/login";
const developerPreview = developerPreviewForPath(normalizedPath);

const WorkPreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/work/WorkPreview")) : null;
const TimelapsePreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/timelapse/TimelapsePreview")) : null;

function RootRoute() {
  if (["/login","/signup","/forgot-password","/reset-password"].includes(normalizedPath)) return <AuthPage mode={normalizedPath.slice(1) as "login"|"signup"|"forgot-password"|"reset-password"} />;
  if (normalizedPath === "/account/native") return <NativeLogin />;

  if (normalizedPath === '/privacy' || normalizedPath === '/support') return <LegalPageView page={normalizedPath === '/privacy' ? 'privacy' : 'support'} />;

  if (guide) return <GuidePage guide={guide} />;

  if (WorkPreview && normalizedPath === "/dev/work") return <WorkPreview />;
  if (TimelapsePreview && normalizedPath === "/dev/timelapse") return <TimelapsePreview />;

  if (isDeveloperLogin) {
    return <DeveloperLoginPage />;
  }

  if (developerPreview) return developerPreview;

  if (normalizedPath === "/") {
    return <LandingPage />;
  }

  return <App />;
}

const container = document.getElementById("root") as HTMLElement;
const page = (
  <React.StrictMode>
    <DeveloperAccessProvider>
      <React.Suspense fallback={null}><RootRoute /></React.Suspense>
    </DeveloperAccessProvider>
  </React.StrictMode>
);
// Public pages are prerendered in Japanese (web/prerender.tsx). Other languages render from scratch.
if (container.hasChildNodes() && getAppLanguage() === "ja") ReactDOM.hydrateRoot(container, page);
else ReactDOM.createRoot(container).render(page);
