import { DeveloperAccessProvider } from "./features/developer/DeveloperAccessContext";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./features/work/WorkApp";
import { installDesktopCompatibility } from "./lib/desktopCompatibility";
import "./lib/legacy-viewport.css";

installDesktopCompatibility(window);

const WorkPreview = import.meta.env.DEV && location.pathname === "/dev/work" ? React.lazy(() => import("./features/work/WorkPreview")) : null;

const TimelapsePreview = import.meta.env.DEV && location.pathname === "/dev/timelapse" ? React.lazy(() => import("./features/timelapse/TimelapsePreview")) : null;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <DeveloperAccessProvider>{TimelapsePreview ? <React.Suspense fallback={null}><TimelapsePreview /></React.Suspense> : WorkPreview ? <React.Suspense fallback={null}><WorkPreview /></React.Suspense> : <App />}</DeveloperAccessProvider>
  </React.StrictMode>,
);
