// Recording file writer: gzip of newline-delimited JSON. Line 1 is the header; snapshot frames are encoded by
// shared/recording.js; any other record is an object with a short `k` (kind) written as-is. Not arena-specific:
// give it a header, call frame(snapshot) for snapshots and write(record) for anything else, then close().
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createFrameEncoder, parseRecording, RECORDING_FORMAT } from '../../shared/recording.js';

const slug = (s) => String(s || 'team').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'team';

export function recordingName(home, away, date = new Date()) {
  const d = date.toISOString().replace(/[:T]/g, '-').slice(0, 16), id = Math.random().toString(16).slice(2, 8);
  return `${d}-${slug(home)}-vs-${slug(away)}-${id}.arena.gz`;
}

export function createRecorder({ dir, name, header }) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name), enc = createFrameEncoder();
  const gz = zlib.createGzip({ level: 9 }), out = fs.createWriteStream(file);
  gz.pipe(out);
  let frames = 0, closed = false, lastFlush = Date.now();
  const line = (obj) => { if (!closed) gz.write(JSON.stringify(obj) + '\n'); };
  line({ format: RECORDING_FORMAT, ...header });
  return {
    file, name,
    frame(snapshot) {
      line(enc.encode(snapshot)); frames++;
      if (Date.now() - lastFlush > 5000) { lastFlush = Date.now(); gz.flush(zlib.constants.Z_SYNC_FLUSH); } // a match in progress stays readable
    },
    write: line,
    get frames() { return frames; },
    close() {
      if (closed) return Promise.resolve({ file, bytes: fs.existsSync(file) ? fs.statSync(file).size : 0, frames });
      closed = true;
      return new Promise((resolve) => { out.on('close', () => resolve({ file, bytes: fs.statSync(file).size, frames })); gz.end(); });
    },
  };
}

/** Read a recording file (complete or still being written) -> parsed recording (see shared/recording.js). */
export function readRecording(file) {
  const buf = zlib.gunzipSync(fs.readFileSync(file), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  return parseRecording(buf.toString('utf8'));
}

/** Header of a recording without inflating the whole file. */
export function readHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = Buffer.alloc(256 * 1024), n = fs.readSync(fd, chunk, 0, chunk.length, 0);
    const text = zlib.gunzipSync(chunk.subarray(0, n), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString('utf8');
    const nl = text.indexOf('\n');
    return nl > 0 ? JSON.parse(text.slice(0, nl)) : null;
  } catch { return null; } finally { fs.closeSync(fd); }
}
