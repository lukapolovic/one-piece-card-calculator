/* A small PDF writer, plain Node, no dependencies: A4 pages, Helvetica text with line wrapping,
   boxes, lines, links, and PNG or JPEG pictures. Positions are in points from the top left. */
'use strict';

const zlib = require('zlib');

const A4 = [595.28, 841.89];

/* ---------- text: WinAnsi bytes and Helvetica widths (in 1/1000 of the font size) ---------- */

const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
// Characters above 126: [WinAnsi byte, regular width, bold width]
const HIGH = {
  '€': [0x80, 556, 556], '‚': [0x82, 222, 278], '„': [0x84, 333, 500], '…': [0x85, 1000, 1000], '‘': [0x91, 222, 278], '’': [0x92, 222, 278],
  '“': [0x93, 333, 500], '”': [0x94, 333, 500], '•': [0x95, 350, 350], '–': [0x96, 556, 556], '—': [0x97, 1000, 1000], '™': [0x99, 1000, 1000],
  '·': [0xb7, 278, 278], '×': [0xd7, 584, 584], '°': [0xb0, 400, 400], '±': [0xb1, 584, 584], '½': [0xbd, 834, 834]
};
const SWAP = { '−': '-', '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '★': '*', '✓': 'v', '✗': 'x', '\u00a0': ' ', '\u2009': ' ', '\u202f': ' ' };

function bytesOf(str) {
  const out = [];
  for (const ch of String(str).replace(/[−≤≥→←★✓✗\u00a0\u2009\u202f]/g, c => SWAP[c])) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code <= 126) out.push(code);
    else if (HIGH[ch]) out.push(HIGH[ch][0]);
    else if (code >= 0xa0 && code <= 0xff) out.push(code);
    else if (code === 10 || code === 9) out.push(32);
    else {
      const plain = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const c2 = plain.codePointAt(0);
      out.push(plain.length === 1 && c2 >= 32 && c2 <= 126 ? c2 : 63); // "?" for anything else
    }
  }
  return out;
}
const HIGH_W = {};
for (const [, [b, r, w]] of Object.entries(HIGH)) HIGH_W[b] = [r, w];
function width(str, size, bold) {
  let w = 0;
  for (const b of bytesOf(str)) {
    if (b >= 32 && b <= 126) w += (bold ? W_BOLD : W_REG)[b - 32];
    else w += HIGH_W[b] ? HIGH_W[b][bold ? 1 : 0] : 556;
  }
  return (w * size) / 1000;
}
// Splits text into lines that fit `max` points. Words longer than a line are cut.
function wrap(str, max, size, bold) {
  const lines = [];
  for (const para of String(str == null ? '' : str).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (width(next, size, bold) <= max) { line = next; continue; }
      if (line) lines.push(line);
      let rest = word;
      while (width(rest, size, bold) > max && rest.length > 1) {
        let n = rest.length - 1;
        while (n > 1 && width(rest.slice(0, n), size, bold) > max) n--;
        lines.push(rest.slice(0, n));
        rest = rest.slice(n);
      }
      line = rest;
    }
    lines.push(line);
  }
  return lines;
}
const pdfString = bytes => '(' + bytes.map(b => (b === 40 || b === 41 || b === 92 ? '\\' + String.fromCharCode(b)
  : b < 32 || b > 126 ? '\\' + b.toString(8).padStart(3, '0') : String.fromCharCode(b))).join('') + ')';
function color(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '#000000');
  return [1, 2, 3].map(k => (parseInt(m[k], 16) / 255).toFixed(3)).join(' ');
}
const n = x => (Math.round(x * 100) / 100).toString();

/* ---------- pictures ---------- */

// PNG (8 bits per channel, not interlaced) -> RGB pixels on white. Anything else: null.
function decodePng(buf) {
  if (!buf || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
  let pos = 8, w, h, depth, type, interlace, palette = null, alpha = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos), kind = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (kind === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === 'PLTE') palette = data;
    else if (kind === 'tRNS') alpha = data;
    else if (kind === 'IDAT') idat.push(data);
    else if (kind === 'IEND') break;
    pos += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!w || !h || depth !== 8 || interlace !== 0 || !ch || (type === 3 && !palette)) return null;
  let raw;
  try { raw = zlib.inflateSync(Buffer.concat(idat)); } catch (e) { return null; }
  const stride = w * ch;
  if (raw.length < h * (stride + 1)) return null;
  const px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, row = y * stride, up = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[row + x - ch] : 0, b = y ? px[up + x] : 0, c = x >= ch && y ? px[up + x - ch] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[row + x] = v & 255;
    }
  }
  const rgb = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    let r, g, b, a = 255;
    if (type === 3) {
      const k = px[i];
      r = palette[k * 3]; g = palette[k * 3 + 1]; b = palette[k * 3 + 2];
      if (alpha && k < alpha.length) a = alpha[k];
    } else if (type === 0 || type === 4) {
      r = g = b = px[i * ch];
      if (type === 4) a = px[i * ch + 1];
    } else {
      r = px[i * ch]; g = px[i * ch + 1]; b = px[i * ch + 2];
      if (type === 6) a = px[i * ch + 3];
    }
    rgb[i * 3] = (r * a + 255 * (255 - a)) / 255;
    rgb[i * 3 + 1] = (g * a + 255 * (255 - a)) / 255;
    rgb[i * 3 + 2] = (b * a + 255 * (255 - a)) / 255;
  }
  return { w, h, rgb };
}

// Box filter down to `maxW` pixels wide, so a page of pictures stays small.
function shrink(img, maxW) {
  if (img.w <= maxW) return img;
  const f = img.w / maxW, w = maxW, h = Math.max(1, Math.round(img.h / f));
  const out = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * f), y1 = Math.min(img.h, Math.max(y0 + 1, Math.floor((y + 1) * f)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * f), x1 = Math.min(img.w, Math.max(x0 + 1, Math.floor((x + 1) * f)));
      let r = 0, g = 0, b = 0, k = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.w + xx) * 3;
          r += img.rgb[i]; g += img.rgb[i + 1]; b += img.rgb[i + 2]; k++;
        }
      }
      const o = (y * w + x) * 3;
      out[o] = r / k; out[o + 1] = g / k; out[o + 2] = b / k;
    }
  }
  return { w, h, rgb: out };
}

// JPEG: the file goes in as it is. Returns null for kinds PDF readers cannot show directly.
function jpegInfo(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let pos = 2;
  while (pos + 9 < buf.length) {
    if (buf[pos] !== 0xff) return null;
    const marker = buf[pos + 1], len = buf.readUInt16BE(pos + 2);
    if (marker >= 0xc0 && marker <= 0xc2) {
      const comps = buf[pos + 9];
      if (comps !== 1 && comps !== 3) return null;
      return { h: buf.readUInt16BE(pos + 5), w: buf.readUInt16BE(pos + 7), space: comps === 1 ? '/DeviceGray' : '/DeviceRGB' };
    }
    pos += 2 + len;
  }
  return null;
}

/* ---------- the document ---------- */

class Pdf {
  constructor({ title = '', author = '' } = {}) {
    this.W = A4[0];
    this.H = A4[1];
    this.pages = [];
    this.images = [];
    this.info = { title, author };
  }

  page() {
    this.cur = { ops: [], links: [] };
    this.pages.push(this.cur);
    return this;
  }
  op(s) { this.cur.ops.push(s); }

  measure(str, size = 10, bold = false) { return width(str, size, bold); }
  wrap(str, max, size = 10, bold = false) { return wrap(str, max, size, bold); }

  // One line of text with its top at y. Returns its width.
  line(str, x, y, { size = 10, bold = false, color: c = '#1a1a1a', align = 'left', width: box = 0 } = {}) {
    const w = width(str, size, bold);
    const left = align === 'right' ? x + box - w : align === 'center' ? x + (box - w) / 2 : x;
    this.op(`BT /${bold ? 'F2' : 'F1'} ${n(size)} Tf ${color(c)} rg ${n(left)} ${n(this.H - y - size * 0.8)} Td ${pdfString(bytesOf(str))} Tj ET`);
    return w;
  }

  // Wrapped text in a box `width` wide. maxLines cuts it with "…". Returns the height used.
  text(str, x, y, { size = 10, bold = false, color: c, width: box = this.W - x - 40, gap = 1.3, maxLines = 0, align } = {}) {
    let lines = wrap(str, box, size, bold);
    if (maxLines && lines.length > maxLines) {
      lines = lines.slice(0, maxLines);
      let last = lines[maxLines - 1];
      while (last && width(last + '…', size, bold) > box) last = last.slice(0, -1);
      lines[maxLines - 1] = last.replace(/\s+$/, '') + '…';
    }
    lines.forEach((l, k) => this.line(l, x, y + k * size * gap, { size, bold, color: c, align, width: box }));
    return lines.length * size * gap;
  }

  rect(x, y, w, h, { fill, stroke, lineWidth = 0.75, radius = 0 } = {}) {
    const top = this.H - y, k = 0.5523 * radius;
    let path;
    if (radius > 0) {
      const r = Math.min(radius, w / 2, h / 2);
      const L = x, R = x + w, T = top, B = top - h;
      path = [`${n(L + r)} ${n(T)} m`, `${n(R - r)} ${n(T)} l`, `${n(R - r + k)} ${n(T)} ${n(R)} ${n(T - r + k)} ${n(R)} ${n(T - r)} c`,
        `${n(R)} ${n(B + r)} l`, `${n(R)} ${n(B + r - k)} ${n(R - r + k)} ${n(B)} ${n(R - r)} ${n(B)} c`, `${n(L + r)} ${n(B)} l`,
        `${n(L + r - k)} ${n(B)} ${n(L)} ${n(B + r - k)} ${n(L)} ${n(B + r)} c`, `${n(L)} ${n(T - r)} l`,
        `${n(L)} ${n(T - r + k)} ${n(L + r - k)} ${n(T)} ${n(L + r)} ${n(T)} c`, 'h'].join(' ');
    } else path = `${n(x)} ${n(top - h)} ${n(w)} ${n(h)} re`;
    const paint = fill && stroke ? 'B' : fill ? 'f' : 'S';
    this.op(`q ${fill ? color(fill) + ' rg ' : ''}${stroke ? color(stroke) + ' RG ' + n(lineWidth) + ' w ' : ''}${path} ${paint} Q`);
  }

  hline(x1, x2, y, { color: c = '#d0d0d0', lineWidth = 0.75 } = {}) {
    this.op(`q ${color(c)} RG ${n(lineWidth)} w ${n(x1)} ${n(this.H - y)} m ${n(x2)} ${n(this.H - y)} l S Q`);
  }

  // A picture from PNG or JPEG bytes, shrunk to `maxPx` wide. Returns a handle for draw(), or null.
  picture(buf, maxPx = 240) {
    const j = jpegInfo(buf);
    if (j) {
      this.images.push({ kind: 'jpeg', data: buf, w: j.w, h: j.h, space: j.space });
      return this.images.length - 1;
    }
    const p = decodePng(buf);
    if (!p) return null;
    const s = shrink(p, maxPx);
    this.images.push({ kind: 'rgb', data: zlib.deflateSync(s.rgb), w: s.w, h: s.h });
    return this.images.length - 1;
  }
  draw(handle, x, y, w, h) {
    if (handle == null) return;
    this.op(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(this.H - y - h)} cm /Im${handle} Do Q`);
  }

  link(x, y, w, h, url) {
    if (url) this.cur.links.push({ rect: [x, this.H - y - h, x + w, this.H - y], url: String(url) });
  }

  save() {
    const objs = [];
    const add = body => { objs.push(body); return objs.length; };
    const catalog = add(null), pagesRef = add(null);
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const imgRefs = this.images.map(im => add({
      dict: `<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace ${im.kind === 'jpeg' ? im.space : '/DeviceRGB'} /BitsPerComponent 8 /Filter ${im.kind === 'jpeg' ? '/DCTDecode' : '/FlateDecode'} /Length ${im.data.length} >>`,
      data: im.data
    }));
    const xobj = imgRefs.length ? `/XObject << ${imgRefs.map((r, k) => `/Im${k} ${r} 0 R`).join(' ')} >>` : '';
    const kids = [];
    for (const pg of this.pages) {
      const content = zlib.deflateSync(Buffer.from(pg.ops.join('\n'), 'latin1'));
      const cRef = add({ dict: `<< /Filter /FlateDecode /Length ${content.length} >>`, data: content });
      const annots = pg.links.map(l => add(`<< /Type /Annot /Subtype /Link /Rect [${l.rect.map(n).join(' ')}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(bytesOf(l.url))} >> >>`));
      kids.push(add(`<< /Type /Page /Parent ${pagesRef} 0 R /MediaBox [0 0 ${n(this.W)} ${n(this.H)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> ${xobj} >> /Contents ${cRef} 0 R${annots.length ? ` /Annots [${annots.map(a => `${a} 0 R`).join(' ')}]` : ''} >>`));
    }
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesRef} 0 R >>`;
    objs[pagesRef - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] >>`;
    const now = new Date();
    const stamp = `D:${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}${String(now.getUTCHours()).padStart(2, '0')}${String(now.getUTCMinutes()).padStart(2, '0')}00Z`;
    const info = add(`<< /Title ${pdfString(bytesOf(this.info.title))} /Producer (One Piece card calculator) /CreationDate (${stamp}) >>`);

    const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
    let size = parts[0].length;
    const offsets = [];
    objs.forEach((o, k) => {
      offsets.push(size);
      const head = Buffer.from(`${k + 1} 0 obj\n${typeof o === 'string' ? o : o.dict + '\nstream\n'}`, 'latin1');
      const chunk = typeof o === 'string' ? [head, Buffer.from('\nendobj\n')] : [head, o.data, Buffer.from('\nendstream\nendobj\n')];
      for (const c of chunk) { parts.push(c); size += c.length; }
    });
    const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`)].join('');
    parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${size}\n%%EOF\n`, 'latin1'));
    return Buffer.concat(parts);
  }
}

module.exports = { Pdf, decodePng, wrap, width, bytesOf };
