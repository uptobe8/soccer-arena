// Video capture of the match view with MediaRecorder: the WebGL canvas is copied every rendered frame into a 16:9
// 2D canvas (optionally with a scoreboard / version overlay), and that canvas is recorded to WebM.
const MIMES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm;codecs=h264', 'video/mp4;codecs=avc1', 'video/webm'];
export const QUALITIES = { '720p': { w: 1280, h: 720, bps: 2.5e6 }, '1080p': { w: 1920, h: 1080, bps: 5e6 } };
export const pickMime = () => (typeof MediaRecorder === 'undefined' ? null : MIMES.find((m) => MediaRecorder.isTypeSupported(m)) || null);

/** Composite one output frame: the game canvas scaled to cover, plus the overlay. info: { names, colors, score, clock, versions, label } */
export function drawFrame(ctx, W, H, gl, info, overlay = true) {
  const s = Math.max(W / gl.width, H / gl.height), dw = gl.width * s, dh = gl.height * s;
  ctx.fillStyle = '#05070d'; ctx.fillRect(0, 0, W, H);
  ctx.drawImage(gl, (W - dw) / 2, (H - dh) / 2, dw, dh);
  if (!overlay || !info) return;
  const u = H / 720, x0 = 24 * u, y0 = 22 * u, bh = 40 * u;
  ctx.font = `700 ${18 * u}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`; ctx.textBaseline = 'middle';
  const wn = Math.max(ctx.measureText(info.names[0]).width, ctx.measureText(info.names[1]).width) + 44 * u, ws = 84 * u, wc = 64 * u;
  ctx.fillStyle = 'rgba(10,14,28,.86)'; ctx.fillRect(x0, y0, wn * 2 + ws + wc, bh);
  ctx.fillStyle = '#fff'; ctx.fillRect(x0 + wn, y0, ws, bh);
  ctx.fillStyle = '#c8102e'; ctx.fillRect(x0 + wn * 2 + ws, y0, wc, bh);
  for (const t of [0, 1]) {
    const bx = x0 + (t ? wn + ws : 0);
    ctx.fillStyle = info.colors[t]; ctx.fillRect(bx + 10 * u, y0 + 13 * u, 14 * u, 14 * u);
    ctx.fillStyle = '#f4f6fb'; ctx.textAlign = 'left'; ctx.fillText(info.names[t], bx + 32 * u, y0 + bh / 2 + u);
  }
  ctx.fillStyle = '#0a0e1c'; ctx.textAlign = 'center'; ctx.font = `800 ${24 * u}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.fillText(`${info.score[0]} – ${info.score[1]}`, x0 + wn + ws / 2, y0 + bh / 2 + u);
  ctx.fillStyle = '#fff'; ctx.font = `700 ${17 * u}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`;
  ctx.fillText(`${Math.floor(info.clock)}'`, x0 + wn * 2 + ws + wc / 2, y0 + bh / 2 + u);
  // agents' live brain versions under the team names
  ctx.font = `600 ${12.5 * u}px -apple-system, "Segoe UI", Roboto, Arial, sans-serif`; ctx.textAlign = 'left';
  for (const t of [0, 1]) {
    const bx = x0 + (t ? wn + ws : 0), text = info.versions[t];
    if (!text) continue;
    ctx.fillStyle = 'rgba(10,14,28,.78)'; ctx.fillRect(bx, y0 + bh + 2 * u, Math.min(wn, ctx.measureText(text).width + 20 * u), 22 * u);
    ctx.fillStyle = '#ffd23f'; ctx.fillText(text, bx + 10 * u, y0 + bh + 13.5 * u);
  }
  if (info.label) { ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(244,246,251,.75)'; ctx.fillText(info.label, W - 20 * u, H - 18 * u); }
}

export function createVideoRecorder(scene, getInfo) {
  let rec = null, chunks = [], comp = null, ctx = null, opts = null, started = 0;
  const api = {
    get active() { return !!rec; },
    get seconds() { return rec ? (performance.now() - started) / 1000 : 0; },
    start(quality = '720p', overlay = true) {
      const mime = pickMime();
      if (!mime) throw new Error('this browser cannot record video (no MediaRecorder support)');
      const Q = QUALITIES[quality] || QUALITIES['720p'];
      comp = document.createElement('canvas'); comp.width = Q.w; comp.height = Q.h; ctx = comp.getContext('2d'); opts = { overlay };
      drawFrame(ctx, Q.w, Q.h, scene.canvas, getInfo(), overlay);
      scene.hooks.afterRender = (gl) => drawFrame(ctx, Q.w, Q.h, gl, getInfo(), opts.overlay);
      chunks = [];
      rec = new MediaRecorder(comp.captureStream(30), { mimeType: mime, videoBitsPerSecond: Q.bps });
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.start(1000); started = performance.now();
      return { mime, ...Q };
    },
    /** Stop and return { blob, mime, seconds }. */
    stop() {
      return new Promise((resolve) => {
        if (!rec) return resolve(null);
        const r = rec, seconds = api.seconds;
        r.onstop = () => { scene.hooks.afterRender = null; rec = null; resolve({ blob: new Blob(chunks, { type: r.mimeType.split(';')[0] }), mime: r.mimeType, seconds }); };
        r.stop();
      });
    },
  };
  return api;
}

export function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
