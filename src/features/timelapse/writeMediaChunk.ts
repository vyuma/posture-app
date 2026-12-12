import type { MediaWriter } from './storage';

export const MEDIA_CHUNK_BYTES = 512 * 1024;

/** Muxers can seek back and rewrite headers. Preserve their absolute byte offset. */
export async function writeMediaChunk(writer: MediaWriter, chunk: { data: Uint8Array; position: number }) {
  for (let offset = 0; offset < chunk.data.length; offset += MEDIA_CHUNK_BYTES) {
    await writer.write(chunk.data.subarray(offset, offset + MEDIA_CHUNK_BYTES), chunk.position + offset);
  }
}
