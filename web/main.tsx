import React from "react";
import { AuthPage } from '../src/features/accounts/AuthPage';
import { NativeLogin } from "./NativeLogin";
import { developerPreviewForPath } from "./developerPreview";
import ReactDOM from "react-dom/client";

import App from "../src/features/work/WorkApp";
import { DeveloperAccessProvider } from "../src/features/developer/DeveloperAccessContext";
import { DeveloperLoginPage } from "../src/features/developer/DeveloperLoginPage";
import { LandingPage } from "../src/features/landing/LandingPage";
import { LegalPageView } from "../src/features/legal/LegalContent";

const normalizedPath = window.location.pathname.replace(/\/+$/, "") || "/";
const isDeveloperLogin = normalizedPath === "/dev/login";
const developerPreview = developerPreviewForPath(normalizedPath);

const WorkPreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/work/WorkPreview")) : null;
const TimelapsePreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/timelapse/TimelapsePreview")) : null;

function RootRoute() {
  if (["/login","/signup","/forgot-password","/reset-password"].includes(normalizedPath)) return <AuthPage mode={normalizedPath.slice(1) as "login"|"signup"|"forgot-password"|"reset-password"} />;
  if (normalizedPath === "/account/native") return <NativeLogin />;

  if (normalizedPath === '/privacy' || normalizedPath === '/support') return <LegalPageView page={normalizedPath === '/privacy' ? 'privacy' : 'support'} />;

  if (WorkPreview && normalizedPath === "/dev/work") return <React.Suspense fallback={null}><WorkPreview /></React.Suspense>;
  if (TimelapsePreview && normalizedPath === "/dev/timelapse") return <React.Suspense fallback={null}><TimelapsePreview /></React.Suspense>;

  if (isDeveloperLogin) {
    return <DeveloperLoginPage />;
  }

  if (developerPreview) return developerPreview;

  if (normalizedPath === "/") {
    return <LandingPage />;
  }

  return <App />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DeveloperAccessProvider>
      <RootRoute />
    </DeveloperAccessProvider>
  </React.StrictMode>,
);
