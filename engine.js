/* engine.js: small helpers that the tools share.
   pdf-lib  = changes PDF files      (global: PDFLib)
   pdf.js   = draws and reads PDFs   (global: pdfjsLib) */

const { PDFDocument, StandardFonts, PDFName, rgb, degrees,
        pushGraphicsState, popGraphicsState, concatTransformationMatrix } = PDFLib;

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const SIZES = { A3: [841.89, 1190.55], A4: [595.28, 841.89], A5: [419.53, 595.28],
                Letter: [612, 792], Legal: [612, 1008] };

/* ---------- open and save ---------- */
const load = bytes => PDFDocument.load(bytes, { updateMetadata: false });
const save = doc => doc.save({ useObjectStreams: true });

// A pdf.js copy for drawing. slice() because pdf.js takes over the memory it is given.
const openView = bytes => pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
async function withView(bytes, fn) {
  const view = await openView(bytes);
  try { return await fn(view); } finally { view.destroy(); }
}

// Load a big library only when a tool needs it.
const loaded = {};
function lib(url) {
  return loaded[url] ??= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = url; s.onload = ok;
    s.onerror = () => { delete loaded[url]; no(Error('Could not load a library. Check your internet connection.')); };
    document.head.append(s);
  });
}

/* ---------- page order ---------- */
// Build a new PDF from the listed pages. Deleted pages are really gone from the new file.
async function pick(bytes, indexes) {
  const from = await load(bytes);
  flattenForm(from);                       // copied pages lose live form fields, so print them on first
  const to = await PDFDocument.create({ updateMetadata: false });
  const uses = {};
  indexes.forEach(i => uses[i] = (uses[i] || 0) + 1);
  const rounds = Math.max(...Object.values(uses));
  const copies = {};                       // one separate copy for every repeat of a page
  for (let r = 0; r < rounds; r++) {
    const need = Object.keys(uses).map(Number).filter(i => uses[i] > r);
    (await to.copyPages(from, need)).forEach((p, k) => (copies[need[k]] ??= []).push(p));
  }
  indexes.forEach(i => to.addPage(copies[i].shift()));
  if (from.getTitle()) to.setTitle(from.getTitle());
  if (from.getAuthor()) to.setAuthor(from.getAuthor());
  return save(to);
}

function flattenForm(doc) {
  if (!doc.catalog.has(PDFName.of('AcroForm'))) return;
  const form = doc.getForm();
  if (form.getFields().length) form.flatten();
}

async function insert(bytes, extra, at) {  // put all pages of one PDF into another
  const doc = await load(bytes), add = await load(extra);
  flattenForm(add);
  (await doc.copyPages(add, add.getPageIndices())).forEach((p, k) => doc.insertPage(at + k, p));
  return save(doc);
}

/* ---------- finding out what a file is ---------- */
function kindOf(file) {
  const n = file.name.toLowerCase();
  if (n.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (n.endsWith('.docx')) return 'word';
  if (file.type.startsWith('image/')) return 'image';
  if (/\.(txt|md|csv)$/.test(n) || file.type === 'text/plain') return 'text';
  return null;
}
// Look inside a PDF: pages, fillable boxes, and whether it has real text.
async function lookInside(bytes) {
  const doc = await load(bytes);
  let form = false;
  try { form = doc.catalog.has(PDFName.of('AcroForm')) && doc.getForm().getFields().length > 0; } catch {}
  const text = await withView(bytes, async view => {
    for (let i = 1; i <= Math.min(view.numPages, 10); i++)
      if ((await (await view.getPage(i)).getTextContent()).items.some(t => t.str.trim())) return true;
    return false;
  });
  return { pages: doc.getPageCount(), form, text };
}

/* ---------- drawing on a page ---------- */
// A page can be stored sideways with a "rotate me" flag. These numbers turn
// "what you see" coordinates into the page's own coordinates.
function seen(page) {
  const { x, y, width: w, height: h } = page.getCropBox();
  const r = ((page.getRotation().angle % 360) + 360) % 360;
  const m = { 0: [1, 0, 0, 1, x, y], 90: [0, 1, -1, 0, x + w, y],
              180: [-1, 0, 0, -1, x + w, y + h], 270: [0, -1, 1, 0, x, y + h] }[r] || [1, 0, 0, 1, x, y];
  return { W: r % 180 ? h : w, H: r % 180 ? w : h, m };
}
function drawSeen(page, fn) {
  const s = seen(page);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...s.m));
  fn(s.W, s.H);
  page.pushOperators(popGraphicsState());
}

const hex = c => rgb(...[1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16) / 255));

// Built-in PDF fonts only know Western letters. Other scripts (Hindi, Gujarati...)
// are drawn by the browser and placed as a sharp picture.
async function textMaker(doc) {
  const plain = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const known = t => { try { plain.encodeText(t); return true; } catch { return false; } };
  const g = document.createElement('canvas').getContext('2d');
  const face = (size, b) => `${b ? 700 : 400} ${size}px "Noto Sans Gujarati","Noto Sans Devanagari",Helvetica,Arial,sans-serif`;
  const width = (t, size, b) => {
    if (known(t)) return (b ? bold : plain).widthOfTextAtSize(t, size);
    g.font = face(100, b); return g.measureText(t).width * size / 100;
  };
  const cache = {};
  async function prepare(t, size, color, b) {   // do the slow part before drawing
    const w = width(t, size, b);
    if (known(t)) return { w, draw: (page, x, y, o = {}) =>
      page.drawText(t, { x, y, size, font: b ? bold : plain, color: hex(color), opacity: o.opacity, rotate: degrees(o.angle || 0) }) };
    const key = [t, size, color, b].join('|');
    const img = cache[key] ??= await (async () => {
      const k = 4, c = document.createElement('canvas');
      c.width = Math.ceil(w * k) + 2; c.height = Math.ceil(size * 1.6 * k);
      const q = c.getContext('2d');
      q.font = face(size * k, b); q.fillStyle = color; q.fillText(t, 0, size * 1.15 * k);
      return doc.embedPng(c.toDataURL('image/png'));
    })();
    return { w, draw: (page, x, y, o = {}) => {
      const a = (o.angle || 0) * Math.PI / 180, d = size * .45;
      page.drawImage(img, { x: x + d * Math.sin(a), y: y - d * Math.cos(a), width: w, height: size * 1.6, opacity: o.opacity, rotate: degrees(o.angle || 0) });
    } };
  }
  return { width, prepare };
}

const SPOTS = ['Top left', 'Top centre', 'Top right', 'Bottom left', 'Bottom centre', 'Bottom right'];
function spot(name, W, H, w, size, gap = 28) {
  const x = name.endsWith('left') ? gap : name.endsWith('right') ? W - gap - w : (W - w) / 2;
  return [x, name.startsWith('Top') ? H - gap - size * .7 : gap];
}

/* ---------- pages as pictures ---------- */
async function draw(view, index, dpi) {
  const page = await view.getPage(index + 1);
  const one = page.getViewport({ scale: 1 });
  const scale = Math.min(dpi / 72, 5000 / Math.max(one.width, one.height));
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(vp.width)); c.height = Math.max(1, Math.round(vp.height));
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport: vp }).promise;
  return { c, g, W: one.width, H: one.height };
}
const toBytes = (c, type, q) => new Promise((ok, no) =>
  c.toBlob(async b => b ? ok(new Uint8Array(await b.arrayBuffer())) : no(Error('This page is too large to draw.')), type, q));

// Replace the listed pages with pictures. paint() may change the picture first.
async function flattenToPictures(bytes, indexes, dpi, quality, say, paint) {
  const base = await load(bytes);
  flattenForm(base);
  const out = await PDFDocument.create({ updateMetadata: false });
  const swap = new Set(indexes), keep = base.getPageIndices().filter(i => !swap.has(i));
  const kept = keep.length ? await out.copyPages(base, keep) : [];
  await withView(bytes, async view => {
    for (let i = 0, n = base.getPageCount(); i < n; i++) {
      if (!swap.has(i)) { out.addPage(kept.shift()); continue; }
      say(`Working on page ${i + 1} of ${n}…`);
      const p = await draw(view, i, dpi);
      if (paint) paint(p.g, p.c);
      const img = await out.embedJpg(await toBytes(p.c, 'image/jpeg', quality));
      out.addPage([p.W, p.H]).drawImage(img, { x: 0, y: 0, width: p.W, height: p.H });
      p.c.width = 0;
    }
  });
  return save(out);
}

// Make the photos inside a PDF smaller. Text and drawings are not touched.
async function shrinkPhotos(bytes, maxSide, quality, say) {
  const doc = await load(await pick(bytes, (await load(bytes)).getPageIndices()));
  const N = PDFName.of, get = (d, k) => doc.context.lookup(d.get(N(k)));
  let done = 0;
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFLib.PDFRawStream) || get(obj.dict, 'Subtype') !== N('Image')) continue;
    let filter = get(obj.dict, 'Filter');
    if (filter instanceof PDFLib.PDFArray) filter = filter.size() === 1 ? filter.lookup(0) : null;
    if (filter !== N('DCTDecode') || obj.dict.has(N('Decode')) || obj.dict.has(N('Mask'))) continue;   // JPEG photos only
    const cs = get(obj.dict, 'ColorSpace');
    const plain = cs === N('DeviceRGB') || cs === N('DeviceGray') ||
      (cs instanceof PDFLib.PDFArray && cs.lookup(0) === N('ICCBased') && [1, 3].includes(cs.lookup(1).dict.lookup(N('N')).asNumber()));
    if (!plain) continue;                                  // print colours (CMYK) would come out wrong
    const pic = await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' }), { imageOrientation: 'none' }).catch(() => null);
    if (!pic) continue;
    say(`Shrinking photo ${++done}…`);
    const k = Math.min(1, maxSide / Math.max(pic.width, pic.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(pic.width * k)); c.height = Math.max(1, Math.round(pic.height * k));
    c.getContext('2d').drawImage(pic, 0, 0, c.width, c.height);
    const jpg = await toBytes(c, 'image/jpeg', quality);
    if (jpg.length >= obj.contents.length) continue;
    const dict = obj.dict.clone(doc.context), num = PDFLib.PDFNumber.of;
    dict.set(N('Width'), num(c.width)); dict.set(N('Height'), num(c.height)); dict.set(N('Length'), num(jpg.length));
    dict.set(N('ColorSpace'), N('DeviceRGB')); dict.set(N('BitsPerComponent'), num(8));
    dict.set(N('Filter'), N('DCTDecode')); dict.delete(N('DecodeParms'));
    doc.context.assign(ref, PDFLib.PDFRawStream.of(dict, jpg));
  }
  return save(doc);
}

/* ---------- several pages on one sheet ---------- */
async function sheets(bytes, order, cols, rows, size, gap) {
  const from = await load(bytes);
  flattenForm(from);
  const out = await PDFDocument.create({ updateMetadata: false });
  const per = cols * rows;
  for (let i = 0; i < order.length; i += per) {
    const sheet = out.addPage(size);
    for (let k = 0; k < per && i + k < order.length; k++) {
      const idx = order[i + k];
      if (idx == null || idx < 0) continue;
      const cw = (size[0] - gap * (cols + 1)) / cols, ch = (size[1] - gap * (rows + 1)) / rows;
      const col = k % cols, row = Math.floor(k / cols);
      await place(out, sheet, from.getPage(idx),
        gap + col * (cw + gap), size[1] - (row + 1) * (ch + gap), cw, ch);
    }
  }
  return save(out);
}
// Draw a whole page inside a box on another page, keeping its shape.
async function place(out, sheet, src, x, y, w, h) {
  const box = src.getCropBox(), { W, H, m } = seen(src);
  if (!src.node.Contents()) return;        // an empty page has nothing to draw
  const e = await out.embedPage(src, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
  const k = Math.min(w / W, h / H), dx = x + (w - W * k) / 2, dy = y + (h - H * k) / 2;
  const [a, b, c, d] = m, ex = m[4] - box.x, fy = m[5] - box.y, det = a * d - b * c;
  const inv = [d / det, -b / det, -c / det, a / det, (c * fy - d * ex) / det, (b * ex - a * fy) / det];
  sheet.pushOperators(pushGraphicsState(),
    concatTransformationMatrix(k, 0, 0, k, dx, dy), concatTransformationMatrix(...inv));
  sheet.drawPage(e, { x: 0, y: 0, width: box.width, height: box.height });
  sheet.pushOperators(popGraphicsState());
}

/* ---------- reading text ---------- */
// PDFs store words by position. This groups them back into lines.
async function readLines(view, index) {
  const page = await view.getPage(index + 1);
  const vp = page.getViewport({ scale: 1 });
  const words = (await page.getTextContent()).items.filter(t => t.str && t.str.trim()).map(t => {
    const m = pdfjsLib.Util.transform(vp.transform, t.transform);
    return { t: t.str, x: m[4], y: m[5], w: t.width, s: Math.hypot(m[2], m[3]) || 10 };
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const w of words) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - w.y) < Math.max(2, w.s * .4)) last.words.push(w);
    else lines.push({ y: w.y, s: w.s, words: [w] });
  }
  for (const l of lines) {
    l.words.sort((a, b) => a.x - b.x);
    l.cells = []; let end = null;
    for (const w of l.words) {
      const gap = end == null ? 0 : w.x - end;
      if (end == null || gap > w.s * 1.2) l.cells.push(w.t);
      else l.cells[l.cells.length - 1] += (gap > w.s * .12 ? ' ' : '') + w.t;
      end = w.x + w.w;
    }
    l.cells = l.cells.map(c => c.replace(/\s+/g, ' ').trim());
    l.text = l.cells.join(' ');
  }
  return lines;
}
// Join lines into paragraphs: a bigger gap or a new text size starts a new one.
function paragraphs(lines) {
  const out = [];
  lines.forEach((l, i) => {
    const p = lines[i - 1];
    if (p && Math.abs(p.s - l.s) < 1 && l.y - p.y < l.s * 1.6 && l.cells.length === 1 && p.cells.length === 1)
      out[out.length - 1].text += ' ' + l.text;
    else out.push({ text: l.text, s: l.s });
  });
  return out;
}
async function readAll(bytes, pages, say) {
  const all = await withView(bytes, async view => {
    const r = [];
    for (const i of pages) { say(`Reading page ${i + 1}…`); r.push(await readLines(view, i)); }
    return r;
  });
  if (!all.some(l => l.length)) throw Error('No text found. These pages are probably scans (pictures of text), which need OCR.');
  return all;
}

/* ---------- other files into PDF ---------- */
// blocks: [{ text, size, bold, gap }]
async function textToPdf(blocks, size = SIZES.A4) {
  const doc = await PDFDocument.create({ updateMetadata: false }), T = await textMaker(doc);
  const edge = 56, wide = size[0] - edge * 2;
  let page = doc.addPage(size), y = size[1] - edge;
  for (const b of blocks) {
    y -= b.gap || 0;
    for (const raw of b.text.replace(/\t/g, '    ').split(/\r?\n/)) {
      let line = ''; const lines = [];
      for (let word of raw.split(/(?<=\s)/)) {
        if (T.width(line + word, b.size, b.bold) <= wide) { line += word; continue; }
        if (line) lines.push(line);
        while (T.width(word, b.size, b.bold) > wide) {      // one word longer than the page
          let n = word.length;
          while (n > 1 && T.width(word.slice(0, n), b.size, b.bold) > wide) n--;
          lines.push(word.slice(0, n)); word = word.slice(n);
        }
        line = word;
      }
      lines.push(line);
      for (const l of lines) {
        if (y - b.size * 1.4 < edge) { page = doc.addPage(size); y = size[1] - edge; }
        y -= b.size * 1.4;
        if (l.trim()) (await T.prepare(l.trimEnd(), b.size, '#111111', b.bold)).draw(page, edge, y);
      }
    }
  }
  return save(doc);
}

async function imageToPdf(file, sizeName = 'Same as picture', gap = 0) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw Error(`This browser cannot open the picture "${file.name}".`); }
  const c = document.createElement('canvas');
  const k = Math.min(1, 5000 / Math.max(bmp.width, bmp.height));
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'), png = file.type === 'image/png';
  if (!png) { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
  g.drawImage(bmp, 0, 0, c.width, c.height);
  const img = png ? await doc.embedPng(await toBytes(c, 'image/png')) : await doc.embedJpg(await toBytes(c, 'image/jpeg', .9));
  let size = SIZES[sizeName];
  if (!size) { const f = 842 / Math.max(c.width, c.height); size = [c.width * f + gap * 2, c.height * f + gap * 2]; }
  else if (c.width > c.height) size = [size[1], size[0]];
  const f = Math.min((size[0] - gap * 2) / c.width, (size[1] - gap * 2) / c.height);
  doc.addPage(size).drawImage(img, { x: (size[0] - c.width * f) / 2, y: (size[1] - c.height * f) / 2, width: c.width * f, height: c.height * f });
  return save(doc);
}

async function wordToPdf(file) {
  await lib('https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js');
  let html;
  try { html = (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value; }
  catch { throw Error(`"${file.name}" could not be read. Only .docx files work, not the older .doc.`); }
  const dom = new DOMParser().parseFromString(html, 'text/html'), blocks = [];
  const big = { H1: 22, H2: 17, H3: 14 };
  dom.body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,tr').forEach(n => {
    if (n.tagName === 'P' && n.closest('li,td,th')) return;
    if (n.tagName === 'LI' && n.closest('td,th')) return;
    let text;
    if (n.tagName === 'TR') text = [...n.cells].map(c => c.textContent.trim()).join('   |   ');
    else if (n.tagName === 'LI') {
      const copy = n.cloneNode(true); copy.querySelectorAll('ul,ol').forEach(x => x.remove());
      const list = n.parentElement;
      text = (list.tagName === 'OL' ? [...list.children].indexOf(n) + 1 + '. ' : '• ') + copy.textContent.trim();
    } else text = n.textContent.trim();
    if (text) blocks.push({ text, size: big[n.tagName] || 11, bold: /^H/.test(n.tagName), gap: /^H/.test(n.tagName) ? 12 : 5 });
  });
  if (!blocks.length) throw Error(`No text found in "${file.name}".`);
  return textToPdf(blocks);
}

// Turn any supported file into PDF bytes.
async function fileToPdf(file, opt = {}) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return unlock(new Uint8Array(await file.arrayBuffer()), file.name);
  if (name.endsWith('.docx')) return wordToPdf(file);
  if (file.type.startsWith('image/')) return imageToPdf(file, opt.size, opt.gap);
  if (/\.(txt|md|csv)$/.test(name) || file.type.startsWith('text/')) return textToPdf([{ text: await file.text(), size: 11 }]);
  throw Error(`"${file.name}" is not a type this site can open.`);
}

// Open a PDF. If it has a password, ask for it and return an unlocked copy.
async function unlock(bytes, name, quiet) {
  let password, wrong = false;
  for (;;) {
    try {
      const doc = await PDFDocument.load(bytes, { password, updateMetadata: false });
      doc.getPageCount();
      if (password === undefined && !doc.isEncrypted) return bytes;
      // The content is unlocked now, so drop the old lock notes. Old index objects (XRef) hold one too.
      doc.context.trailerInfo.Encrypt = undefined;
      for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
        const raw = o.data instanceof Uint8Array ? new TextDecoder('latin1').decode(o.data) : '';
        if (raw.includes('/XRef') || o.dict?.get(PDFName.of('Type')) === PDFName.of('XRef')) doc.context.delete(ref);
      }
      return await save(doc);
    } catch (e) {
      if (!/password|encrypt/i.test(e.message + e.name)) throw Error(`"${name}" could not be opened. It may be damaged or not a real PDF.`);
      if (password === undefined) { password = ''; continue; }   // some files lock editing with an empty password
      if (quiet) return null;                  // only checking: tell the caller it is locked
      password = await askPassword(name, wrong); wrong = true;
      if (password == null) throw Error('Opening was cancelled. That file needs its password.');
    }
  }
}
