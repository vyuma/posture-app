import { expect, test } from 'bun:test';
import { openTimelapseStore } from '../src/features/timelapse/platform';
import { MEDIA_CHUNK_BYTES } from '../src/features/timelapse/writeMediaChunk';

test('native video writes send bounded binary views and preserve absolute offsets', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalTauri = Object.getOwnPropertyDescriptor(globalThis, 'isTauri');
  const writes: { data: Uint8Array; headers: Headers }[] = [];
  const invoke = async (cmd: string, data: Uint8Array | { operation: string }, options?: { headers: HeadersInit }) => {
    if (cmd === 'timelapse_store' && !(data instanceof Uint8Array) && data.operation === 'create') return;
    expect(cmd).toBe('timelapse_write');
    expect(data).toBeInstanceOf(Uint8Array);
    writes.push({ data: data as Uint8Array, headers: new Headers(options?.headers) });
  };
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    Object.defineProperty(globalThis, 'isTauri', { configurable: true, value: true });
    const store = await openTimelapseStore('profile-a');
    const writer = await store.writer('clip-g7.mp4', 3);
    const backing = new Uint8Array(MEDIA_CHUNK_BYTES + 4).fill(255);
    backing.set([0, 128], MEDIA_CHUNK_BYTES + 1);
    await writer.write(backing.subarray(1, -1));
    await writer.write(new Uint8Array([3]));
    await writer.write(new Uint8Array([1, 2]), 0);
    await writer.close();

    expect(writes.map(({ data }) => data.length)).toEqual([MEDIA_CHUNK_BYTES, 2, 1, 2]);
    expect([...writes[1].data]).toEqual([0, 128]);
    expect([...writes[3].data]).toEqual([1, 2]);
    expect(writes.map(({ headers }) => Number(headers.get('x-piiin-position')))).toEqual([0, MEDIA_CHUNK_BYTES, MEDIA_CHUNK_BYTES + 2, 0]);
    for (const { headers } of writes) {
      expect(headers.get('x-piiin-name')).toBe('clip-g7.mp4');
      expect(headers.get('x-piiin-space')).toBe('profile-a');
      expect(headers.get('x-piiin-epoch')).toBe('3');
      expect(headers.get('x-piiin-qa')).toBe('false');
    }
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalTauri) Object.defineProperty(globalThis, 'isTauri', originalTauri);
    else Reflect.deleteProperty(globalThis, 'isTauri');
  }
});
