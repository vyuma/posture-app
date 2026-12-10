import React from "react";
import { AuthPage } from '../src/features/accounts/AuthPage';
import { NativeLogin } from "./NativeLogin";
import ReactDOM from "react-dom/client";

import App from "../src/features/work/WorkApp";
import {
  DeveloperAccessProvider,
  useDeveloperAccess,
} from "../src/features/developer/DeveloperAccessContext";
import { DeveloperLoginPage } from "../src/features/developer/DeveloperLoginPage";
import { LandingPage } from "../src/features/landing/LandingPage";
import { LegalPageView } from "../src/features/legal/LegalContent";

const normalizedPath = window.location.pathname.replace(/\/+$/, "") || "/";
const isDeveloperLogin = normalizedPath === "/dev/login";
function previewForPath(pathname: string) {
  switch (pathname) {
    case "/dev/model":
      return React.lazy(() => import("../src/features/posture/ModelLab"));
    case "/dev/anago":
      return React.lazy(() => import("../src/features/overlay/AnagoMotionPreview"));
    default:
      return null;
  }
}
const DeveloperPreview = previewForPath(normalizedPath);

const WorkPreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/work/WorkPreview")) : null;
const TimelapsePreview = import.meta.env.DEV ? React.lazy(() => import("../src/features/timelapse/TimelapsePreview")) : null;

function RootRoute() {
  const { enabled, status } = useDeveloperAccess();
  if (["/login","/signup","/forgot-password","/reset-password"].includes(normalizedPath)) return <AuthPage mode={normalizedPath.slice(1) as "login"|"signup"|"forgot-password"|"reset-password"} />;
  if (normalizedPath === "/account/native") return <NativeLogin />;

  if (normalizedPath === '/privacy' || normalizedPath === '/support') return <LegalPageView page={normalizedPath === '/privacy' ? 'privacy' : 'support'} />;

  if (WorkPreview && normalizedPath === "/dev/work") return <React.Suspense fallback={null}><WorkPreview /></React.Suspense>;
  if (TimelapsePreview && normalizedPath === "/dev/timelapse") return <React.Suspense fallback={null}><TimelapsePreview /></React.Suspense>;

  if (isDeveloperLogin) {
    return <DeveloperLoginPage />;
  }

  if (DeveloperPreview) {
    if (status === "checking") {
      return null;
    }
    if (!enabled) {
      window.location.replace("/dev/login");
      return null;
    }

    return (
      <React.Suspense fallback={null}>
        <DeveloperPreview />
      </React.Suspense>
    );
  }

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
