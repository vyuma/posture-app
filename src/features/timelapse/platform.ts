import { activeSpace, scopedDatabase } from '../accounts/localScope';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { openBrowserTimelapse, type TimelapseStore } from './storage';
import { MEDIA_CHUNK_BYTES } from './writeMediaChunk';
function makeNativeStore(qa = false, space = activeSpace()): TimelapseStore {
const call = <T>(operation: string, payload?: unknown) => invoke<T>('timelapse_store', { operation, payload: payload ?? null, qa, space });
return {
  epoch: () => call('epoch'), get: id => call('get', { id }), put: clip => call('put', { clip }),
  async writer(name, epoch) {
    await call('create', { name, epoch }); let position = 0, closed = false;
    return { async write(data, at = position) {
      if (closed) throw new Error('動画ファイルは閉じられています');
      for (let offset = 0; offset < data.length; offset += MEDIA_CHUNK_BYTES) {
        await invoke('timelapse_write', data.subarray(offset, offset + MEDIA_CHUNK_BYTES), {
          headers: {
            'x-piiin-name': name,
            'x-piiin-position': String(at + offset),
            'x-piiin-epoch': String(epoch),
            'x-piiin-space': space,
            'x-piiin-qa': String(qa),
          },
        });
      }
      position = at + data.length;
    }, async close() { closed = true; }, async abort() { closed = true; } };
  },
  async media(name) { return { url: convertFileSrc(await call<string>('path', { name })), release() {} }; },
  remove: name => call('remove', { name }), clear: () => call('clear'), clearBefore: generation => call('clear_before', { generation }), recover: () => call('recover'),
  releaseExport: name => call('remove', { name }),
  async deliver(name, _mime, share) {
    if (share) { const result = await call<{ path: string; shared: boolean }>('share', { name }); return result.shared ? '共有メニューを開きました。共有先を選んでください。' : `動画を保存しました。共有先にファイルを添付してください。\n${result.path}`; }
    const path = await call<string | null>('deliver', { name }); return path ? `動画を保存しました。\n${path}` : '';
  },
};
}
export const openTimelapseStore = async (space = activeSpace()) => isTauri() ? makeNativeStore(false, space) : openBrowserTimelapse(scopedDatabase('piiin-timelapse', space));
export const openTimelapseTestStore = async () => isTauri() ? makeNativeStore(true) : openBrowserTimelapse('piiin-timelapse-qa');
export const canResizeTimelapsePreview = isTauri();
export const resizeTimelapsePreview = (width: number, height: number) => invoke('work_preview_window', { width, height });
