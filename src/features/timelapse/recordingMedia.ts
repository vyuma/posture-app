import { BlobSource, Input, MATROSKA, MP4, QTFF, UrlSource, WEBM } from 'mediabunny';
import type { MediaFile } from './storage';

// MediaRecorder emits MP4 or WebM. Keep their QuickTime and Matroska variants readable too.
export function openRecording({ blob, url }: MediaFile) {
  return new Input({
    source: blob ? new BlobSource(blob) : new UrlSource(url),
    formats: [MP4, QTFF, MATROSKA, WEBM],
  });
}

export {
  canEncodeVideo, CanvasSource, Conversion, Mp4OutputFormat, Output,
  StreamTarget, VideoSampleSink, WebMOutputFormat,
} from 'mediabunny';
