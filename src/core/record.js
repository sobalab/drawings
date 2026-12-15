import { downloadBlob } from './presets.js';

// Quick takes straight off the canvas. MP4 (H.264) where the browser can, WebM otherwise.
const AUDIO_MIME_CHOICES = [
  'video/mp4;codecs=avc1.640033,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/webm;codecs=vp9,opus',
  'video/webm',
];
const MIME_CHOICES = [
  'video/mp4;codecs=avc1.640033',
  'video/mp4;codecs=avc1',
  'video/mp4',
  'video/webm;codecs=vp9',
  'video/webm',
];

export class Recorder {
  constructor(canvas) {
    this.canvas = canvas;
    this.recorder = null;
    this.startedAt = 0;
    this.onchange = () => {};
    this.mime = MIME_CHOICES.find((m) => window.MediaRecorder?.isTypeSupported(m)) ?? '';
  }

  get recording() {
    return this.recorder?.state === 'recording';
  }

  get elapsed() {
    return this.recording ? (performance.now() - this.startedAt) / 1000 : 0;
  }

  /** seconds = 0 records until stop() is called; audio: a MediaStreamTrack to include */
  start({ fps = 60, seconds = 6, bitrate = 24_000_000, filename = 'take', audio = null } = {}) {
    if (this.recording || !this.mime) return false;
    const stream = this.canvas.captureStream(fps);
    const mime = (audio && AUDIO_MIME_CHOICES.find((m) => MediaRecorder.isTypeSupported(m))) || this.mime;
    if (audio && mime !== this.mime) stream.addTrack(audio);
    const chunks = [];
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: bitrate, audioBitsPerSecond: 256_000 });
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      stream.getVideoTracks().forEach((t) => t.stop()); // the audio track is the clip's; keep it
      const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
      downloadBlob(new Blob(chunks, { type: mime }), `${filename}.${ext}`);
      this.recorder = null;
      clearTimeout(this.timer);
      this.onchange(false);
    };
    rec.start(250);
    this.recorder = rec;
    this.startedAt = performance.now();
    if (seconds > 0) this.timer = setTimeout(() => this.stop(), seconds * 1000);
    this.onchange(true);
    return true;
  }

  stop() {
    if (this.recording) this.recorder.stop();
  }
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
