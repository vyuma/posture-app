import { invoke } from "@tauri-apps/api/core";
import { blobToDataUrl } from "./blobToDataUrl";
import { isTauriRuntime } from "./tauriRuntime";

async function blobToBase64(blob: Blob): Promise<string> {
  const dataUrl = await blobToDataUrl(blob);
  const commaIndex = dataUrl.indexOf(",");
  if (commaIndex === -1) {
    throw new Error("Invalid data URL");
  }
  return dataUrl.slice(commaIndex + 1);
}

export function shouldPreferNativeClipboardShare(): boolean {
  return isTauriRuntime();
}

export async function copyShareImageNative(blob: Blob): Promise<boolean> {
  if (!isTauriRuntime()) {
    return false;
  }

  try {
    await invoke("copy_share_image_to_clipboard", {
      pngBase64: await blobToBase64(blob),
    });
    return true;
  } catch (error) {
    console.warn("Failed to copy share image with native clipboard", error);
    return false;
  }
}


/** Store sandbox exports must be acknowledged by the native save panel. */
export async function saveResultImageNative(blob: Blob): Promise<'downloaded' | 'aborted' | undefined> {
  if (import.meta.env.VITE_DISTRIBUTION_CHANNEL !== 'mac-app-store' || !isTauriRuntime()) return undefined;
  const saved = await invoke<boolean>('save_result_image', { pngBase64: await blobToBase64(blob) });
  return saved ? 'downloaded' : 'aborted';
}
