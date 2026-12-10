// Tiny JavaScript syntax highlighter and line diff for the brain code panels (no dependencies).
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const KW = new Set('const let var function return if else for while do break continue switch case default new typeof instanceof in of null undefined true false this throw try catch finally class extends delete void yield async await'.split(' '));
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b)|([A-Za-z_$][\w$]*)/g;

/** Highlight a whole source text; returns an array of HTML strings, one per line. */
export function highlightLines(src) {
  let out = '', last = 0, m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(src))) {
    out += esc(src.slice(last, m.index));
    const [tok, com, str, num, id] = m;
    if (com) out += com.split('\n').map((l) => `<span class="t-com">${esc(l)}</span>`).join('\n');
    else if (str) out += str.split('\n').map((l) => `<span class="t-str">${esc(l)}</span>`).join('\n');
    else if (num) out += `<span class="t-num">${num}</span>`;
    else if (KW.has(id)) out += `<span class="t-kw">${id}</span>`;
    else if (src[m.index + tok.length] === '(') out += `<span class="t-fn">${esc(id)}</span>`;
    else out += esc(id);
    last = m.index + tok.length;
  }
  out += esc(src.slice(last));
  return out.split('\n');
}

/** Line diff (LCS). Returns [{op: ' ' | '+' | '-', a: lineNoInOld|null, b: lineNoInNew|null}] */
export function diffLines(oldText, newText) {
  const A = oldText.split('\n'), B = newText.split('\n'), n = A.length, m = B.length;
  let pre = 0; while (pre < n && pre < m && A[pre] === B[pre]) pre++;
  let suf = 0; while (suf < n - pre && suf < m - pre && A[n - 1 - suf] === B[m - 1 - suf]) suf++;
  const a = A.slice(pre, n - suf), b = B.slice(pre, m - suf), ops = [];
  for (let i = 0; i < pre; i++) ops.push({ op: ' ', a: i, b: i });
  if (a.length * b.length > 4e6) { a.forEach((_, i) => ops.push({ op: '-', a: pre + i, b: null })); b.forEach((_, j) => ops.push({ op: '+', a: null, b: pre + j })); }
  else {
    const W = b.length + 1, L = new Uint16Array((a.length + 1) * W);
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i * W + j] = a[i] === b[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { ops.push({ op: ' ', a: pre + i, b: pre + j }); i++; j++; }
      else if (L[(i + 1) * W + j] >= L[i * W + j + 1]) { ops.push({ op: '-', a: pre + i, b: null }); i++; }
      else { ops.push({ op: '+', a: null, b: pre + j }); j++; }
    }
    while (i < a.length) ops.push({ op: '-', a: pre + i++, b: null });
    while (j < b.length) ops.push({ op: '+', a: null, b: pre + j++ });
  }
  for (let k = 0; k < suf; k++) ops.push({ op: ' ', a: n - suf + k, b: m - suf + k });
  return ops;
}

/** HTML for the diff view: changed lines with `context` unchanged lines around each hunk. */
export function renderDiff(oldText, newText, context = 2) {
  const ops = diffLines(oldText, newText), ha = highlightLines(oldText), hb = highlightLines(newText);
  const keep = new Uint8Array(ops.length);
  ops.forEach((o, i) => { if (o.op !== ' ') for (let k = Math.max(0, i - context); k <= Math.min(ops.length - 1, i + context); k++) keep[k] = 1; });
  let html = '', gap = false, added = 0, removed = 0;
  ops.forEach((o, i) => {
    if (o.op === '+') added++; else if (o.op === '-') removed++;
    if (!keep[i]) { gap = true; return; }
    if (gap && html) html += '<div class="ln gap">⋯</div>';
    gap = false;
    const no = o.op === '-' ? o.a + 1 : o.b + 1, body = o.op === '-' ? ha[o.a] : hb[o.b];
    html += `<div class="ln ${o.op === '+' ? 'add' : o.op === '-' ? 'del' : ''}"><i>${no}</i><b>${o.op === ' ' ? '' : o.op}</b><span>${body || ' '}</span></div>`;
  });
  return { html: html || '<div class="ln gap">no changes</div>', added, removed };
}

/** HTML for the full code view; lines added relative to `prevText` get a marker. */
export function renderCode(text, prevText) {
  const lines = highlightLines(text), changed = new Set();
  if (prevText != null) for (const o of diffLines(prevText, text)) if (o.op === '+') changed.add(o.b);
  return lines.map((l, i) => `<div class="ln ${changed.has(i) ? 'add' : ''}"><i>${i + 1}</i><b></b><span>${l || ' '}</span></div>`).join('');
}
