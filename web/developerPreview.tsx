import { lazy, Suspense, type ReactNode } from "react";
import { useDeveloperAccess } from "../src/features/developer/DeveloperAccessContext";

const ModelLab = lazy(() => import("../src/features/posture/ModelLab"));
const AnagoMotionPreview = lazy(() => import("../src/features/overlay/AnagoMotionPreview"));

function DeveloperPreview({ children }: { children: ReactNode }) {
  const { enabled, status } = useDeveloperAccess();
  if (status === "checking") return null;
  if (!enabled) {
    window.location.replace("/dev/login");
    return null;
  }
  return <Suspense fallback={null}>{children}</Suspense>;
}

export function developerPreviewForPath(pathname: string) {
  switch (pathname) {
    case "/dev/model":
      return <DeveloperPreview><ModelLab /></DeveloperPreview>;
    case "/dev/anago":
      return <DeveloperPreview><AnagoMotionPreview /></DeveloperPreview>;
    default:
      return null;
  }
}
