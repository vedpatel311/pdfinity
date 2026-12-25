/* tools.js: the list of tools.
   To add a tool, add one object to TOOLS:
     group   which group it belongs to (see GROUPS)
     name    what the user sees
     about   one short sentence for the card, including any limit
     takes   the file type it needs: 'pdf' (default), 'image', 'word', 'text' or 'any'
     fields  the inputs:  { k: key, label, type, val, ... }
     run     does the work. It gets:
               v      the input values
               bytes  the PDF
               pages  page indexes to work on (selected ones, or all). First page = 0
               n      number of pages
               files  every opened file (for tools with many: true)
               say    shows progress text
             and returns ONE of:
               { bytes }   a finished PDF
               { files }   several finished files
               { select }  pages to select
     needs   true if the user must select pages first
     every   true if the tool always uses the whole PDF
     many    true if the tool uses all opened files together
     only    'form' or 'text': shown only when the PDF has that */

const GROUPS = {
  'Organise': '#0a5cff', 'Compress and print': '#3b3f46', 'Convert to PDF': '#ffb400',
  'Convert from PDF': '#e6261f', 'Edit': '#00a05a', 'Security': '#0d7680'
};
const POPULAR = ['merge', 'split', 'compress', 'reduce', 'images', 'toimg', 'word', 'sign', 'organise'];
const area = { k: 'area', label: 'Drag a box on the page', type: 'area' };
const asPdf = (name, data) => ({ name, data, type: 'application/pdf' });
const need = (x, msg) => { if (!x) throw Error(msg); return x; };
const fill = (t, i, n) => t.replaceAll('{page}', i + 1).replaceAll('{total}', n)
  .replaceAll('{date}', new Date().toLocaleDateString()).replaceAll('{file}', App.name);

function ranges(text, n) {                 // "1-3, 5" -> [[0,1,2],[4]]
  return text.split(',').map(s => s.trim()).filter(Boolean).map(s => {
    const m = s.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    const a = m && +m[1], b = m && +(m[2] || m[1]);
    if (!m || a < 1 || b > n || a > b) throw Error(`"${s}" is not a valid range. This PDF has pages 1 to ${n}.`);
    return Array.from({ length: b - a + 1 }, (_, i) => a - 1 + i);
  });
}
async function stamp(bytes, pages, text, o, at) {   // write text on many pages
  const doc = await load(bytes), T = await textMaker(doc), n = doc.getPageCount();
  for (const [k, i] of pages.entries()) {
    const t = await T.prepare(fill(text, o.first == null ? i : o.first + k - 1, n), o.size, o.color, o.bold);
    drawSeen(doc.getPage(i), (W, H) => { const [x, y] = at(W, H, t.w); t.draw(doc.getPage(i), x, y, o); });
  }
  return { bytes: await save(doc) };
}
async function putImage(bytes, pages, png, a, opacity) {
  const doc = await load(bytes), img = await doc.embedPng(png);
  for (const i of pages) drawSeen(doc.getPage(i), (W, H) => {
    const k = Math.min(a.w * W / img.width, a.h * H / img.height), w = img.width * k, h = img.height * k;
    doc.getPage(i).drawImage(img, { x: a.x * W + (a.w * W - w) / 2, y: H - (a.y + a.h) * H + (a.h * H - h) / 2, width: w, height: h, opacity });
  });
  return { bytes: await save(doc) };
}
async function filePng(file) {
  const b = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw Error('That picture could not be opened.'); });
  const k = Math.min(1, 2000 / Math.max(b.width, b.height)), c = document.createElement('canvas');
  c.width = b.width * k; c.height = b.height * k;
  c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
  return toBytes(c, 'image/png');
}

const TOOLS = [
/* ---------------- Organise ---------------- */
{ id: 'merge', group: 'Organise', name: 'Merge PDF', about: 'Join PDFs, pictures, Word and text files into one PDF.', takes: 'any', many: true, min: 2, fields: [],
  async run({ files, say }) {
    let bytes = null;
    for (const f of files) {
      say(`Adding ${f.file.name}…`);
      const add = f.bytes || await fileToPdf(f.file);
      bytes = bytes ? await insert(bytes, add, (await load(bytes)).getPageCount()) : add;
    }
    return { bytes };
  } },
{ id: 'split', group: 'Organise', name: 'Split PDF', about: 'Cut one PDF into several smaller files.', every: true,
  fields: [{ k: 'how', label: 'Split', type: 'select', opts: ['Every so many pages', 'By page ranges'] },
           { k: 'each', label: 'Pages in each file', type: 'number', val: 1, min: 1, when: ['how', 'Every so many pages'] },
           { k: 'list', label: 'Ranges, one file for each', type: 'text', val: '1-2, 3', when: ['how', 'By page ranges'] }],
  async run({ v, bytes, n, say }) {
    const sets = v.how.startsWith('By') ? ranges(v.list, n)
      : Array.from({ length: Math.ceil(n / v.each) }, (_, i) => Array.from({ length: Math.min(v.each, n - i * v.each) }, (_, k) => i * v.each + k));
    need(sets.length, 'Type at least one range, such as 1-3.');
    const files = [];
    for (const [i, s] of sets.entries()) {
      say(`Making file ${i + 1} of ${sets.length}…`);
      files.push(asPdf(`${App.name}-part${i + 1}-p${s[0] + 1}-${s.at(-1) + 1}.pdf`, await pick(bytes, s)));
    }
    return { files };
  } },
{ id: 'organise', group: 'Organise', name: 'Organise pages', about: 'Drag pages into a new order, turn them or remove them.', board: true, every: true, fields: [],
  async run({ bytes, order }) {               // order: [{ i: page index, turn: 0, 90, 180 or 270 }]
    need(order.length, 'Keep at least one page.');
    const doc = await load(await pick(bytes, order.map(p => p.i)));
    order.forEach((p, k) => { const g = doc.getPage(k); g.setRotation(degrees((g.getRotation().angle + p.turn + 360) % 360)); });
    return { bytes: await save(doc) };
  } },
{ id: 'rotate', group: 'Organise', name: 'Rotate PDF', about: 'Turn all pages, or only the ones you select.',
  fields: [{ k: 'by', label: 'Turn', type: 'select', opts: ['Right 90°', 'Left 90°', 'Upside down 180°'] }],
  async run({ v, bytes, pages }) {
    const doc = await load(bytes), d = { R: 90, L: 270, U: 180 }[v.by[0]];
    pages.forEach(i => { const p = doc.getPage(i); p.setRotation(degrees((p.getRotation().angle + d + 360) % 360)); });
    return { bytes: await save(doc) };
  } },
{ id: 'delete', group: 'Organise', name: 'Delete pages', about: 'Click the pages to remove.', needs: true, fields: [],
  async run({ bytes, pages, n }) {
    const keep = [...Array(n).keys()].filter(i => !pages.includes(i));
    need(keep.length, 'You cannot delete every page.');
    return { bytes: await pick(bytes, keep) };
  } },
{ id: 'extract', group: 'Organise', name: 'Extract pages', about: 'Click the pages to save as a new PDF.', needs: true, fields: [],
  run: async ({ bytes, pages }) => ({ files: [asPdf(`${App.name}-pages.pdf`, await pick(bytes, pages))] }) },
{ id: 'copy', group: 'Organise', name: 'Duplicate pages', about: 'Puts a copy right after each selected page.', needs: true,
  fields: [{ k: 'times', label: 'Copies of each', type: 'number', val: 1, min: 1, max: 50 }],
  run: async ({ v, bytes, pages, n }) => ({ bytes: await pick(bytes,
    [...Array(n).keys()].flatMap(i => Array(pages.includes(i) ? v.times + 1 : 1).fill(i))) }) },
{ id: 'reverse', group: 'Organise', name: 'Reverse order', about: 'Last page first.', every: true, fields: [],
  run: async ({ bytes, n }) => ({ bytes: await pick(bytes, [...Array(n).keys()].reverse()) }) },
{ id: 'blank', group: 'Organise', name: 'Add blank pages', about: 'Adds a blank page after each selected page, or after every page.', fields: [],
  async run({ bytes, pages }) {
    const doc = await load(bytes);
    [...pages].reverse().forEach(i => { const s = seen(doc.getPage(i)); doc.insertPage(i + 1, [s.W, s.H]); });
    return { bytes: await save(doc) };
  } },
{ id: 'noblank', group: 'Organise', name: 'Remove blank pages', about: 'Finds pages with almost nothing on them and removes them. Check the result.', every: true, fields: [],
  async run({ bytes, n, say }) {
    const keep = await withView(bytes, async view => {
      const r = [];
      for (let i = 0; i < n; i++) {
        say(`Checking page ${i + 1}…`);
        const { c, g } = await draw(view, i, 50), d = g.getImageData(0, 0, c.width, c.height).data;
        let ink = 0; for (let k = 0; k < d.length; k += 4) if (d[k] + d[k + 1] + d[k + 2] < 690) ink++;
        if (ink / (d.length / 4) > .0005) r.push(i);
      }
      return r;
    });
    need(keep.length < n, 'No blank pages found.'); need(keep.length, 'Every page looks blank, so nothing was removed.');
    return { bytes: await pick(bytes, keep) };
  } },
{ id: 'mix', group: 'Organise', name: 'Mix two PDFs', about: 'Take one page from each in turn. For front and back sides scanned separately.', many: true, min: 2, max: 2,
  fields: [{ k: 'back', label: 'The second PDF is in reverse order', type: 'check' }],
  async run({ v, files }) {
    const [a, b] = files, n = a.pages, m = b.pages, both = await insert(a.bytes, b.bytes, n), order = [];
    for (let i = 0; i < Math.max(n, m); i++) {
      if (i < n) order.push(i);
      if (i < m) order.push(n + (v.back ? m - 1 - i : i));
    }
    return { bytes: await pick(both, order) };
  } },
{ id: 'find', only: 'text', group: 'Organise', name: 'Find text', about: 'Selects every page that contains the words.', every: true, fields: [{ k: 'text', label: 'Words', type: 'text' }],
  async run({ v, bytes, n, say }) {
    const q = need(v.text.trim(), 'Type what to look for.').toLowerCase();
    const all = await readAll(bytes, [...Array(n).keys()], say);
    const hit = all.flatMap((l, i) => l.map(x => x.text).join(' ').toLowerCase().includes(q) ? [i] : []);
    need(hit.length, `"${v.text}" was not found.`);
    return { select: hit };
  } },

/* ---------------- Compress and print ---------------- */
{ id: 'compress', group: 'Compress and print', name: 'Compress PDF', about: 'Make the file smaller by choosing how strongly to compress it.', every: true,
  fields: [{ k: 'level', label: 'How much', type: 'select', val: 'Recommended: shrink photos, keep text',
    opts: ['Recommended: shrink photos, keep text', 'Strong: lower photo quality, keep text', 'Strongest: pages become pictures'] }],
  async run({ v, bytes, n, say }) {
    const out = v.level.startsWith('Rec') ? await shrinkPhotos(bytes, 1600, .7, say)
      : v.level.startsWith('Strong:') ? await shrinkPhotos(bytes, 1000, .45, say)
      : await flattenToPictures(bytes, [...Array(n).keys()], 96, .45, say);
    need(out.length < bytes.length * .99, 'This file is already about as small as this level can make it, so nothing was changed.');
    return { bytes: out };
  } },
{ id: 'reduce', group: 'Compress and print', name: 'Reduce PDF to a size', about: 'Get the file under 20 KB, 50 KB, 100 KB or any limit, or make it as small as it can go.', every: true,
  fields: [{ k: 'limit', label: 'Make it smaller than', type: 'select', val: '100 KB',
             opts: ['20 KB', '50 KB', '100 KB', '200 KB', '500 KB', '1 MB', 'Other size', 'Smallest that is still readable', 'Smallest possible (may be blurry)'] },
           { k: 'kb', label: 'Limit in KB', type: 'number', val: 300, min: 10, when: ['limit', 'Other size'] }],
  async run({ v, bytes, n, say }) {
    const photos = (px, q) => shrinkPhotos(bytes, px, q, say);
    const pictures = (dpi, q) => flattenToPictures(bytes, [...Array(n).keys()], dpi, q, t => say('Trying a smaller size. ' + t));
    const flat = 'Pages were turned into pictures, so their text cannot be selected. Check that you can still read them.';
    const blurry = 'The quality is very low. Check that you can still read every page before you send it.';

    if (v.limit.startsWith('Smallest')) {       // make a few versions and keep the smallest
      const clear = v.limit.includes('readable');
      const tries = clear ? [[photos, 700, .35, ''], [pictures, 72, .3, flat]] : [[photos, 500, .25, blurry], [pictures, 45, .08, blurry]];
      let best = { bytes, note: 'Files that were already as small as possible were not changed.' };
      const tidy = await pick(bytes, [...Array(n).keys()]);      // saving again can help without any quality loss
      if (tidy.length < bytes.length) best = { bytes: tidy };
      for (const [make, a, q, note] of tries) { const out = await make(a, q); if (out.length < best.bytes.length) best = { bytes: out, note }; }
      return best;
    }

    const name = v.limit === 'Other size' ? v.kb + ' KB' : v.limit, max = parseInt(name) * (name.endsWith('MB') ? 1e6 : 1000);
    if (bytes.length <= max) return { bytes, note: `Files already under ${name} were not changed.` };
    let least = bytes.length;
    // Best quality first. Stop at the first result that fits.
    for (const [make, a, q, note] of [
      [photos, 1600, .7], [photos, 1000, .45], [photos, 700, .35],
      [pictures, 150, .7, flat], [pictures, 120, .6, flat], [pictures, 100, .5, flat], [pictures, 85, .4, flat], [pictures, 72, .3, flat],
      [pictures, 55, .2, blurry], [photos, 500, .25, blurry], [pictures, 50, .12, blurry], [pictures, 45, .08, blurry]]) {
      const out = await make(a, q);
      if (out.length <= max) return { bytes: out, note };
      least = Math.min(least, out.length);
    }
    throw Error(`This file cannot go under ${name}. The smallest result was ${Math.ceil(least / 1000)} KB. Choose a bigger limit, remove some pages or split the file.`);
  } },
{ id: 'resize', group: 'Compress and print', name: 'Change page size', about: 'Fits every page onto one paper size. This changes the paper, not the file size.', every: true,
  fields: [{ k: 'size', label: 'Paper', type: 'select', opts: Object.keys(SIZES), val: 'A4' }, { k: 'gap', label: 'Margin in mm', type: 'number', val: 0, min: 0, max: 60 }],
  async run({ v, bytes }) {
    const from = await load(bytes), out = await PDFDocument.create({ updateMetadata: false }), g = v.gap * 72 / 25.4;
    flattenForm(from);
    for (const p of from.getPages()) {
      const s = seen(p), [w, h] = s.W > s.H ? [...SIZES[v.size]].reverse() : SIZES[v.size];
      await place(out, out.addPage([w, h]), p, g, g, w - g * 2, h - g * 2);
    }
    return { bytes: await save(out) };
  } },
{ id: 'colours', group: 'Compress and print', name: 'Greyscale or invert', about: 'Pages become pictures, so their text can no longer be selected.',
  fields: [{ k: 'how', label: 'Change to', type: 'select', opts: ['Greyscale', 'Black and white', 'Inverted (dark)'] }],
  run: async ({ v, bytes, pages, say }) => ({ bytes: await flattenToPictures(bytes, pages, 150, .85, say, (g, c) => {
    const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
    for (let i = 0; i < d.length; i += 4) {
      if (v.how[0] === 'I') { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; continue; }
      let y = d[i] * .3 + d[i + 1] * .59 + d[i + 2] * .11;
      if (v.how[0] === 'B') y = y > 150 ? 255 : 0;
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    g.putImageData(im, 0, 0);
  }) }) },
{ id: 'nup', group: 'Compress and print', name: 'Pages per sheet', about: 'Saves paper when printing. Links stop working on the new sheets.',
  fields: [{ k: 'per', label: 'Pages on each sheet', type: 'select', opts: ['2', '4', '6', '9'] },
           { k: 'size', label: 'Paper', type: 'select', opts: Object.keys(SIZES), val: 'A4' }],
  async run({ v, bytes, pages }) {
    const [c, r, wide] = { 2: [2, 1, 1], 4: [2, 2, 0], 6: [2, 3, 0], 9: [3, 3, 0] }[v.per], s = SIZES[v.size];
    return { bytes: await sheets(bytes, pages, c, r, wide ? [s[1], s[0]] : s, 14) };
  } },
{ id: 'booklet', group: 'Compress and print', name: 'Make a booklet', about: 'Orders pages so you can print both sides (flip on the short edge), fold and staple.', every: true,
  fields: [{ k: 'size', label: 'Paper', type: 'select', opts: Object.keys(SIZES), val: 'A4' }],
  async run({ v, bytes, n }) {
    const t = Math.ceil(n / 4) * 4, order = [], p = i => i < n ? i : -1;
    for (let i = 0; i < t / 2; i++) order.push(...(i % 2 ? [p(i), p(t - 1 - i)] : [p(t - 1 - i), p(i)]));
    const s = SIZES[v.size];
    return { bytes: await sheets(bytes, order, 2, 1, [s[1], s[0]], 14) };
  } },

/* ---------------- Convert to PDF ---------------- */
{ id: 'images', group: 'Convert to PDF', name: 'JPG or PNG to PDF', about: 'Turn pictures into a PDF, one on each page.', takes: 'image', many: true, min: 1,
  fields: [{ k: 'size', label: 'Page size', type: 'select', opts: ['Same as picture', ...Object.keys(SIZES)], val: 'A4' },
           { k: 'gap', label: 'Margin in mm', type: 'number', val: 10, min: 0, max: 60 },
           { k: 'how', label: 'Result', type: 'select', opts: ['One PDF with all pictures', 'One PDF for each picture'] }],
  async run({ v, files, say }) {
    let all = null; const each = [];
    for (const f of files) {
      say(`Adding ${f.file.name}…`);
      const add = await imageToPdf(f.file, v.size, v.gap * 72 / 25.4);
      if (v.how.includes('each')) each.push(asPdf(f.name + '.pdf', add));
      else all = all ? await insert(all, add, (await load(all)).getPageCount()) : add;
    }
    return all ? { bytes: all } : { files: each };
  } },
{ id: 'word2pdf', group: 'Convert to PDF', name: 'Word to PDF', about: 'Keeps headings, paragraphs, lists and table text. Pictures and exact layout are lost.', takes: 'word', many: true, min: 1, fields: [],
  async run({ files, say }) {
    const out = [];
    for (const f of files) { say(`Converting ${f.file.name}…`); out.push(asPdf(f.name + '.pdf', await wordToPdf(f.file))); }
    return { files: out };
  } },
{ id: 'text2pdf', group: 'Convert to PDF', name: 'Text to PDF', about: 'Open a text file, or type and paste your own text.', takes: 'text', many: true, min: 0,
  async fields(bytes, files) {
    const text = (await Promise.all(files.map(f => f.file.text()))).join('\n\n');
    return [{ k: 'text', label: 'Text', type: 'area-text', val: text }, { k: 'size', label: 'Text size', type: 'number', val: 11, min: 6, max: 72 }];
  },
  run: async ({ v }) => ({ bytes: await textToPdf([{ text: need(v.text.trim(), 'Type some text.'), size: v.size }]) }) },

/* ---------------- Convert from PDF ---------------- */
{ id: 'toimg', group: 'Convert from PDF', name: 'PDF to JPG or PNG', about: 'One picture for each page.',
  fields: [{ k: 'type', label: 'Type', type: 'select', opts: ['JPG', 'PNG'] }, { k: 'dpi', label: 'Quality', type: 'select', opts: ['Screen (96 dpi)', 'Good (150 dpi)', 'Print (300 dpi)'], val: 'Good (150 dpi)' }],
  run: ({ v, bytes, pages, say }) => withView(bytes, async view => {
    const files = [], ext = v.type.toLowerCase(), type = v.type === 'PNG' ? 'image/png' : 'image/jpeg';
    for (const i of pages) {
      say(`Drawing page ${i + 1}…`);
      files.push({ name: `${App.name}-page${i + 1}.${ext}`, type, data: await toBytes((await draw(view, i, +v.dpi.match(/\d+/)[0])).c, type, .92) });
    }
    return { files };
  }) },
{ id: 'word', group: 'Convert from PDF', name: 'PDF to Word', about: 'Choose editable text (layout is lost) or exact look (each page is a picture you cannot edit).',
  fields: [{ k: 'how', label: 'Result', type: 'select', opts: ['Editable text', 'Exact look'] }],
  async run({ v, bytes, pages, say }) {
    await lib('https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js');
    const D = docx; let sections;
    if (v.how[0] === 'E' && v.how[1] === 'x') sections = await withView(bytes, async view => {
      const r = [];
      for (const i of pages) {
        say(`Drawing page ${i + 1}…`);
        const p = await draw(view, i, 150), tall = Math.max(p.H * 20, 200);
        r.push({ properties: { page: { size: { width: Math.round(p.W * 20), height: Math.round(tall) }, margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0 } } },
          children: [new D.Paragraph({ spacing: { before: 0, after: 0 }, children: [new D.ImageRun({ type: 'jpg', data: await toBytes(p.c, 'image/jpeg', .88),
            transformation: { width: p.W * 1.31, height: p.H * 1.31 } })] })] });
      }
      return r;
    });
    else {
      const all = await readAll(bytes, pages, say), sizes = all.flat().map(l => l.s).sort((a, b) => a - b), body = sizes[sizes.length >> 1];
      sections = [{ children: all.flatMap((lines, k) => paragraphs(lines).map((p, j) => new D.Paragraph({ pageBreakBefore: k > 0 && j === 0, spacing: { after: 120 },
        children: [new D.TextRun({ text: p.text, size: Math.round(p.s * 2), bold: p.s > body * 1.25 })] }))) }];
    }
    const blob = await D.Packer.toBlob(new D.Document({ sections }));
    return { files: [{ name: App.name + '.docx', type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: new Uint8Array(await blob.arrayBuffer()) }] };
  } },
{ id: 'tocsv', only: 'text', group: 'Convert from PDF', name: 'PDF to Excel (CSV)', about: 'Opens in Excel. Columns are guessed from the gaps between words, so check the result.', fields: [],
  async run({ bytes, pages, say }) {
    // A cell starting with = + - @ could run as a formula in Excel, so mark it as text (numbers stay numbers).
    const cell = c => { if (/^[=+\-@]/.test(c) && isNaN(c.replace(/[,%\s]/g, ''))) c = "'" + c; return /[",\n]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c; };
    const rows = (await readAll(bytes, pages, say)).flat().map(l => l.cells.map(cell).join(','));
    return { files: [{ name: App.name + '.csv', type: 'text/csv', data: new TextEncoder().encode('\ufeff' + rows.join('\r\n')) }] };
  } },
{ id: 'totext', only: 'text', group: 'Convert from PDF', name: 'PDF to text', about: 'Saves the words as a plain text file.', fields: [],
  run: async ({ bytes, pages, say }) => ({ files: [{ name: App.name + '.txt', type: 'text/plain',
    data: new TextEncoder().encode((await readAll(bytes, pages, say)).map(l => l.map(x => x.text).join('\n')).join('\n\n')) }] }) },
{ id: 'tohtml', only: 'text', group: 'Convert from PDF', name: 'PDF to web page', about: 'Saves headings and paragraphs as an HTML file. Pictures are left out.', fields: [],
  async run({ bytes, pages, say }) {
    const all = await readAll(bytes, pages, say), sizes = all.flat().map(l => l.s).sort((a, b) => a - b), body = sizes[sizes.length >> 1];
    const html = all.flatMap(l => paragraphs(l).map(p => { const t = p.s > body * 1.25 ? 'h2' : 'p'; return `<${t}>${esc(p.text)}</${t}>`; })).join('\n');
    return { files: [{ name: App.name + '.html', type: 'text/html', data: new TextEncoder().encode(
      `<!DOCTYPE html>\n<html lang="en">\n<meta charset="utf-8">\n<title>${esc(App.name)}</title>\n${html}\n</html>`) }] };
  } },

/* ---------------- Edit ---------------- */
{ id: 'sign', group: 'Edit', name: 'Sign PDF', about: 'Draw your signature and place it. It is not a legal digital certificate.', needs: true,
  fields: [{ k: 'ink', label: 'Draw your signature', type: 'sign' }, { ...area, label: 'Where to put it: drag a box' }],
  run: ({ v, bytes, pages }) => putImage(bytes, pages, need(v.ink, 'Draw your signature first.'), v.area) },
{ id: 'text', group: 'Edit', name: 'Add text', about: 'Writes one line at the left of the box you drag. It cannot change text that is already there.',
  fields: [{ k: 'text', label: 'Text', type: 'text' }, area, { k: 'size', label: 'Text size', type: 'number', val: 14, min: 4, max: 200 },
           { k: 'color', label: 'Colour', type: 'color', val: '#111111' }],
  run: ({ v, bytes, pages }) => stamp(bytes, pages, need(v.text, 'Type some text.'), v,
    (W, H) => [v.area.x * W, H - (v.area.y + v.area.h / 2) * H - v.size * .35]) },
{ id: 'numbers', group: 'Edit', name: 'Add page numbers', about: 'Numbers the pages. Add leading zeros and a prefix for case or record numbers.',
  fields: [{ k: 'format', label: 'Format', type: 'select', opts: ['1', 'Page 1', '1 of 10', 'Page 1 of 10'], val: 'Page 1 of 10' },
           { k: 'where', label: 'Position', type: 'select', opts: SPOTS, val: 'Bottom centre' },
           { k: 'first', label: 'Start at', type: 'number', val: 1, min: 0 },
           { k: 'prefix', label: 'Text before the number', type: 'text' },
           { k: 'zeros', label: 'Minimum digits', type: 'number', val: 1, min: 1, max: 8 },
           { k: 'size', label: 'Text size', type: 'number', val: 11, min: 5, max: 72 },
           { k: 'color', label: 'Colour', type: 'color', val: '#111111' }],
  async run({ v, bytes, pages }) {
    const doc = await load(bytes), T = await textMaker(doc), end = v.first + pages.length - 1;
    for (const [k, i] of pages.entries()) {
      const no = v.prefix + String(v.first + k).padStart(v.zeros, '0');
      const t = await T.prepare((v.format.startsWith('Page') ? 'Page ' : '') + no + (v.format.includes('of') ? ` of ${end}` : ''), v.size, v.color);
      drawSeen(doc.getPage(i), (W, H) => t.draw(doc.getPage(i), ...spot(v.where, W, H, t.w, v.size)));
    }
    return { bytes: await save(doc) };
  } },
{ id: 'watermark', group: 'Edit', name: 'Add watermark', about: 'Large see-through text across each page.',
  fields: [{ k: 'text', label: 'Text', type: 'text', val: 'DRAFT' }, { k: 'size', label: 'Text size', type: 'number', val: 80, min: 8, max: 300 },
           { k: 'angle', label: 'Angle', type: 'number', val: 45, min: -90, max: 90 }, { k: 'opacity', label: 'Strength', type: 'range', val: 20, min: 5, max: 100 },
           { k: 'color', label: 'Colour', type: 'color', val: '#e6261f' }],
  run: ({ v, bytes, pages }) => {
    const a = v.angle * Math.PI / 180, up = v.size * .35;
    return stamp(bytes, pages, need(v.text, 'Type some text.'), { ...v, bold: true, opacity: v.opacity / 100 },
      (W, H, w) => [W / 2 - w / 2 * Math.cos(a) + up * Math.sin(a), H / 2 - w / 2 * Math.sin(a) - up * Math.cos(a)]);
  } },
{ id: 'header', group: 'Edit', name: 'Header and footer', about: 'You can use {page}, {total}, {date} and {file} in the text.',
  fields: [{ k: 'text', label: 'Text', type: 'text', val: '{file} · {date}' }, { k: 'where', label: 'Position', type: 'select', opts: SPOTS, val: 'Top left' },
           { k: 'size', label: 'Text size', type: 'number', val: 10, min: 5, max: 72 }, { k: 'color', label: 'Colour', type: 'color', val: '#555555' }],
  run: ({ v, bytes, pages }) => stamp(bytes, pages, need(v.text, 'Type some text.'), v, (W, H, w) => spot(v.where, W, H, w, v.size)) },
{ id: 'form', only: 'form', group: 'Edit', name: 'Fill in a form', about: 'Type into the boxes of a fillable PDF.', every: true,
  async fields(bytes) {
    const form = (await load(bytes)).getForm(), out = [];
    form.getFields().forEach((f, i) => {
      const b = { k: 'f' + i, label: f.getName() };
      if (f instanceof PDFLib.PDFTextField) out.push({ ...b, type: f.isMultiline() ? 'area-text' : 'text', val: f.getText() || '' });
      else if (f instanceof PDFLib.PDFCheckBox) out.push({ ...b, type: 'check', val: f.isChecked() });
      else if (f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFRadioGroup)
        out.push({ ...b, type: 'select', opts: ['', ...f.getOptions()], val: [f.getSelected()].flat()[0] || '' });
    });
    need(out.length, 'This PDF has no fillable boxes. Use Add text instead.');
    return [...out, { k: 'lock', label: 'Lock the answers so they cannot be edited', type: 'check' }];
  },
  async run({ v, bytes }) {
    const doc = await load(bytes), form = doc.getForm();
    form.getFields().forEach((f, i) => {
      const x = v['f' + i]; if (x === undefined) return;
      if (f instanceof PDFLib.PDFTextField) f.setText(x);
      else if (f instanceof PDFLib.PDFCheckBox) x ? f.check() : f.uncheck();
      else if (x) f.select(x);
    });
    try { form.updateFieldAppearances(); } catch { throw Error('Form boxes accept Western letters only for now. Use Add text for other scripts.'); }
    if (v.lock) form.flatten();
    return { bytes: await save(doc) };
  } },
{ id: 'image', group: 'Edit', name: 'Add picture or logo', about: 'Fits a picture inside the box you drag.',
  fields: [{ k: 'file', label: 'Picture', type: 'file', accept: 'image/*' }, area, { k: 'opacity', label: 'Strength', type: 'range', val: 100, min: 5, max: 100 }],
  run: async ({ v, bytes, pages }) => putImage(bytes, pages, await filePng(need(v.file, 'Choose a picture.')), v.area, v.opacity / 100) },
{ id: 'mark', group: 'Edit', name: 'Highlight', about: 'Marks the area you drag.',
  fields: [area, { k: 'how', label: 'Style', type: 'select', opts: ['Highlight', 'Outline'] }, { k: 'color', label: 'Colour', type: 'color', val: '#ffd400' }],
  async run({ v, bytes, pages }) {
    const doc = await load(bytes), a = v.area;
    for (const i of pages) drawSeen(doc.getPage(i), (W, H) => {
      const box = { x: a.x * W, y: H - (a.y + a.h) * H, width: a.w * W, height: a.h * H };
      doc.getPage(i).drawRectangle(v.how === 'Outline' ? { ...box, borderColor: hex(v.color), borderWidth: 2 }
        : { ...box, color: hex(v.color), opacity: .4, blendMode: 'Multiply' });
    });
    return { bytes: await save(doc) };
  } },
{ id: 'crop', group: 'Edit', name: 'Crop PDF', about: 'Shows only the box you drag. The hidden part is still in the file; use Redact PDF for private details.', fields: [area],
  async run({ v, bytes, pages }) {
    const doc = await load(bytes), a = v.area;
    for (const i of pages) {
      const p = doc.getPage(i), { W, H, m } = seen(p);
      const pt = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const [x1, y1] = pt(a.x * W, H - (a.y + a.h) * H), [x2, y2] = pt((a.x + a.w) * W, H - a.y * H);
      p.setCropBox(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    }
    return { bytes: await save(doc) };
  } },

/* ---------------- Security ---------------- */
{ id: 'protect', group: 'Security', name: 'Protect PDF', about: 'Add a password. If you forget it, this site cannot recover it.', every: true,
  fields: [{ k: 'a', label: 'Password', type: 'password' }, { k: 'b', label: 'Same password again', type: 'password' },
           { k: 'print', label: 'Ask PDF apps to allow printing', type: 'check', val: true }, { k: 'copy', label: 'Ask PDF apps to allow copying text', type: 'check', val: true }],
  async run({ v, bytes }) {
    need(v.a, 'Type a password.'); need(v.a === v.b, 'The two passwords are different.');
    const doc = await load(bytes);
    const owner = [...crypto.getRandomValues(new Uint8Array(16))].map(x => x.toString(16).padStart(2, '0')).join('');
    doc.encrypt({ userPassword: v.a, ownerPassword: owner, permissions: { printing: v.print ? 'highResolution' : false, copying: v.copy, modifying: false } });
    return { files: [asPdf(App.name + '-locked.pdf', await doc.save())] };
  } },
{ id: 'unlock', group: 'Security', name: 'Unlock PDF', about: 'Remove the password from a PDF. You need to know the password.', every: true, only: 'locked', fields: [],
  run: async ({ bytes }) => ({ bytes }) },
{ id: 'redact', group: 'Security', name: 'Redact PDF', about: 'Black out private details for good. The page becomes a picture, so nothing under the box can be copied.', needs: true, fields: [area],
  run: async ({ v, bytes, pages, say }) => ({ bytes: await flattenToPictures(bytes, pages, 170, .88, say, (g, c) => {
    g.fillStyle = '#000'; g.fillRect(v.area.x * c.width, v.area.y * c.height, v.area.w * c.width, v.area.h * c.height); }) }) },
{ id: 'clean', group: 'Security', name: 'Remove hidden details', about: 'Removes the author, dates and software name. Text and pictures on the pages do not change.', every: true, fields: [],
  async run({ bytes, n }) {
    const d = await load(await pick(bytes, [...Array(n).keys()]));
    d.catalog.delete(PDFName.of('Metadata'));
    d.getPages().forEach(p => { p.node.delete(PDFName.of('Metadata')); p.node.delete(PDFName.of('PieceInfo')); });
    d.context.trailerInfo.Info = undefined;
    return { bytes: await save(d) };
  } },
{ id: 'details', group: 'Security', name: 'Edit title and author', about: 'These are the details that PDF apps show under Properties.', every: true,
  async fields(bytes) {
    const d = await load(bytes);
    return [['title', 'Title', d.getTitle()], ['author', 'Author', d.getAuthor()], ['subject', 'Subject', d.getSubject()], ['words', 'Keywords', d.getKeywords()]]
      .map(([k, label, val]) => ({ k, label, type: 'text', val: val || '' }));
  },
  async run({ v, bytes }) {
    const d = await load(bytes);
    d.catalog.delete(PDFName.of('Metadata'));
    d.setTitle(v.title); d.setAuthor(v.author); d.setSubject(v.subject); d.setKeywords([v.words]);
    return { bytes: await save(d) };
  } },
{ id: 'picture', group: 'Security', name: 'Lock pages as pictures', about: 'Text can no longer be selected or edited. The file may get bigger.', fields: [],
  run: async ({ bytes, pages, say }) => ({ bytes: await flattenToPictures(bytes, pages, 150, .85, say) }) },
{ id: 'flat', only: 'form', group: 'Security', name: 'Lock form answers', about: 'Turns fillable boxes into normal page content.', every: true, fields: [],
  async run({ bytes }) {
    const d = await load(bytes);
    need(d.catalog.has(PDFName.of('AcroForm')) && d.getForm().getFields().length, 'This PDF has no fillable boxes.');
    flattenForm(d); return { bytes: await save(d) };
  } },
{ id: 'attach', group: 'Security', name: 'Attach a file', about: 'Stores any file inside the PDF as an attachment. Not every PDF app shows attachments.', every: true,
  fields: [{ k: 'file', label: 'File', type: 'file' }],
  async run({ v, bytes }) {
    const f = need(v.file, 'Choose a file.'), d = await load(bytes);
    await d.attach(new Uint8Array(await f.arrayBuffer()), f.name, { mimeType: f.type || 'application/octet-stream' });
    return { bytes: await save(d) };
  } }
];
