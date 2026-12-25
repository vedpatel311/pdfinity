/* app.js: the screens.
   Home -> upload -> detected (what can be done) -> tool -> result (download).
   The part after # in the address says which screen to show. */

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = n => n < 1e6 ? Math.max(1, Math.round(n / 1000)) + ' KB' : (n / 1e6).toFixed(1) + ' MB';
const many = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const baseName = n => n.replace(/\.[^.]+$/, '');
const toolOf = id => TOOLS.find(t => t.id === id);

const App = {
  files: [],          // [{ file, name, kind, bytes, pages, form, text, locked }]
  name: 'file',       // used by tools to name their results
  tool: null, fields: [], result: null,
  picked: new Set(),  // selected page indexes
  order: []           // page order for Organise pages
};
let busy = false, view = null, watcher = null, turn = 0, last = null;

/* ---------- messages ---------- */
let hideMsg;
function say(text, bad) {
  clearTimeout(hideMsg);
  $('msg').textContent = text || ''; $('msg').className = bad ? 'bad' : '';
  const m = !bad && /(\d+) of (\d+)/.exec(text || '');     // "page 3 of 8" also fills the bar
  if (m && +m[2] > 1) { $('msg').classList.add('steps'); $('msg').style.setProperty('--p', m[1] / m[2]); }
  if (text && !busy) hideMsg = setTimeout(() => say(''), bad ? 9000 : 4000);
}
// Run one job at a time and show any error in plain words.
async function job(fn) {
  if (busy) return;
  busy = true; document.body.classList.add('busy'); say('Working…');
  let text = '', bad = false;
  try { text = await fn(); } catch (e) { console.error(e); text = e.message || 'Something went wrong. Your file was not changed.'; bad = true; }
  busy = false; document.body.classList.remove('busy'); say(text, bad);
}

/* ---------- moving between screens ---------- */
function go(name) { if (location.hash === '#' + name) route(); else location.hash = name; }
function show(id) { for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== id; scrollTo(0, 0); }
async function route() {
  const id = location.hash.slice(1), tool = toolOf(id);
  App.result = null; App.tool = tool || null; turn++; if (!busy) say('');
  document.querySelectorAll('nav a').forEach(a => a.getAttribute('href') === '#' + (id || 'home') ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (tool) return openTool(tool);
  if (id === 'file' && App.files.length) return showDetected();
  show('home');
}
addEventListener('hashchange', route);

/* ---------- which tools fit the opened files ---------- */
const fits = (tool, files) => files.length > 0 && files.every(f => tool.takes === 'any' || f.kind === (tool.takes || 'pdf'));
const inBatch = t => !t.many && !t.needs && !t.board && !['form', 'details', 'find'].includes(t.id);
function available(files) {
  const pdfs = files.every(f => f.kind === 'pdf'), one = files.length === 1;
  return TOOLS.filter(t => {
    if (!fits(t, files)) return false;
    if (t.id === 'merge') return pdfs || !one;
    if (t.id === 'mix') return files.length <= 2;
    if (t.many) return true;
    if (!one && !inBatch(t)) return false;
    if (t.only === 'locked') return files.some(f => f.locked);
    return !t.only || files.every(f => f.locked || f[t.only]);
  });
}
function suggest(files) {                     // the most likely jobs for these files
  const f = files[0];
  if (files.some(f => f.locked)) return ['unlock'];
  if (f.kind !== 'pdf' || files.some(x => x.kind !== f.kind)) return available(files).map(t => t.id).sort((a, b) => (a === 'merge') - (b === 'merge'));
  if (files.length > 1) return ['merge', 'compress', 'reduce', 'mix', 'toimg'];
  return [f.form && 'form', f.file.size > 1e6 && 'compress', f.file.size > 2e4 && 'reduce', f.pages > 1 && 'organise', f.pages > 1 && 'split', f.text && 'word', 'sign', 'toimg', 'compress']
    .filter((x, i, a) => x && a.indexOf(x) === i).slice(0, 4);
}
const card = t => `<a class="card" href="#${t.id}" style="--c:${GROUPS[t.group]}">${icon(t)}<h3>${t.name}</h3><p>${esc(t.about)}</p></a>`;

/* ---------- 1. home ---------- */
let chip = 'All';
function drawHome() {
  const q = $('find').value.trim().toLowerCase();
  $('chips').innerHTML = ['All', 'Popular', ...Object.keys(GROUPS)].map(c => `<button aria-pressed="${c === chip}" data-chip="${c}">${GROUPS[c] ? `<i style="background:${GROUPS[c]}"></i>` : ''}${c}</button>`).join('');
  const first = t => { const i = POPULAR.indexOf(t.id); return i < 0 ? 99 : i; };
  const list = [...TOOLS].sort((a, b) => first(a) - first(b)).filter(t => q ? (t.name + ' ' + t.about + ' ' + t.group).toLowerCase().includes(q)
    : chip === 'All' || t.group === chip || (chip === 'Popular' && POPULAR.includes(t.id)));
  $('grid').innerHTML = list.map(card).join('') || '<p>No tool matches that. Try a shorter word.</p>';
}
$('find').oninput = () => { chip = 'All'; drawHome(); };
$('chips').onclick = e => { const b = e.target.closest('button'); if (b) { chip = b.dataset.chip; $('find').value = ''; drawHome(); $('chips').querySelector('[aria-pressed=true]').focus(); } };
addEventListener('keydown', e => {              // press / to search the tools
  if (e.key === '/' && !$('home').hidden && !e.target.closest('input,textarea,select')) { e.preventDefault(); $('find').focus(); }
});

/* pages travelling around an infinity loop. They move when the mouse does, then settle. */
const LOOP = { merge: 'Merge', reduce: 'Reduce', sign: 'Sign', toimg: 'To JPG', protect: 'Protect', split: 'Split', word: 'To Word' };   // an odd number, so two never meet where the loop crosses
const loopAt = t => { const d = 1 + Math.sin(t) ** 2; return [50 + 40 * Math.cos(t) / d, 32 + 62 * Math.sin(t) * Math.cos(t) / d]; };   // on a 100 by 64 area
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let angle = .35, speed = 0, frame = 0, before = 0;
$('loop').innerHTML = `<svg viewBox="0 0 100 64" aria-hidden="true"><path d="M${Array.from({ length: 121 }, (_, i) => loopAt(i / 60 * Math.PI).map(x => x.toFixed(2)).join(' ')).join('L')}Z"/></svg>`
  + Object.entries(LOOP).map(([id, name]) => `<a class="sheet" href="#${id}" draggable="false" title="${toolOf(id).name}">${icon(toolOf(id))}<b>${name}</b></a>`).join('');
const sheetEls = [...$('loop').querySelectorAll('.sheet')];
function placeLoop() {
  const k = $('loop').clientWidth / 100; if (!k) return;
  sheetEls.forEach((s, i) => {
    const t = angle + i / sheetEls.length * 2 * Math.PI, [x, y] = loopAt(t), near = 1 - .14 * Math.sin(t);   // one strand passes in front
    s.style.transform = `translate(${x * k}px,${y * k}px) translate(-50%,-50%) rotate(${(Math.cos(t * 2) * 7).toFixed(2)}deg) scale(${near.toFixed(3)})`;
    s.style.zIndex = Math.round(near * 100);
  });
}
function spin(v) {
  if (calm.matches) return;
  speed = Math.max(speed, v);
  if (!frame) { before = performance.now(); frame = requestAnimationFrame(step); }
}
function step(now) {
  const dt = Math.min(.05, (now - before) / 1000); before = now;
  angle += speed * dt; speed *= Math.exp(-dt / 1.6); placeLoop();
  frame = speed > .01 && !$('home').hidden ? requestAnimationFrame(step) : 0;
}
$('loop').addEventListener('focusin', () => { speed = 0; });   // stand still so it can be used
$('hero').onpointermove = e => { if (e.target.closest('.sheet')) speed = 0; else if (e.pointerType === 'mouse') spin(.3); };
new ResizeObserver(placeLoop).observe($('loop'));

/* ---------- reading files ---------- */
async function readFile(file) {
  const kind = kindOf(file);
  if (!kind) throw Error(`"${file.name}" is not a supported type. Use PDF, a picture, .docx or a text file.`);
  const f = { file, kind, name: baseName(file.name) };
  if (kind === 'pdf') {
    const bytes = new Uint8Array(await file.arrayBuffer());
    try { Object.assign(f, { bytes }, await lookInside(bytes)); }
    catch {
      const open = await unlock(bytes, file.name, true);    // null means it needs a password
      if (open) Object.assign(f, { bytes: open }, await lookInside(open)); else Object.assign(f, { bytes, locked: true });
    }
  }
  return f;
}
async function openLocked(files) {
  for (const f of files) if (f.locked) {
    const bytes = await unlock(f.bytes, f.file.name);
    Object.assign(f, { bytes, locked: false }, await lookInside(bytes));
  }
}
function upload(list, addMore) {
  const files = [...list]; if (!files.length) return;
  return job(async () => {
    const read = [];
    for (const f of files) { say(`Checking ${f.name}…`); read.push(await readFile(f)); }
    const all = addMore ? [...App.files, ...read] : read, tool = App.tool;
    if (tool && !fits(tool, all)) {
      if (addMore) throw Error(`${tool.name} cannot use that type of file.`);
      App.files = all; go('file');
      return `${tool.name} cannot use that file. Here is what you can do with it.`;
    }
    App.files = all;
    if (tool) await openTool(tool); else go('file');
  });
}
document.addEventListener('change', e => {
  if (!e.target.classList.contains('up')) return;
  const list = [...e.target.files]; e.target.value = '';
  upload(list, e.target.dataset.more);
});

/* ---------- 2. detected ---------- */
const TYPES = { pdf: 'PDF', image: 'picture', word: 'Word file', text: 'text file' };
async function showDetected() {
  const mine = turn, files = App.files, f = files[0], same = files.every(x => x.kind === f.kind);
  const total = files.reduce((n, x) => n + x.file.size, 0);
  const title = files.length > 1 ? (same ? `You uploaded ${many(files.length, TYPES[f.kind])}` : `You uploaded ${files.length} files of different types`)
    : f.locked ? 'This PDF is locked with a password' : f.kind === 'pdf' ? `This is a PDF with ${many(f.pages, 'page')}` : `This is a ${TYPES[f.kind]}`;
  const tags = [size(total)];
  if (files.length === 1 && f.kind === 'pdf' && !f.locked) tags.push(f.text ? 'Has text' : 'No text, probably a scan', ...(f.form ? ['Fillable form'] : []));
  $('found').innerHTML = `<div class="what"><div id="cover"></div><div><h1>${title}</h1><p>${esc(files.map(x => x.file.name).slice(0, 6).join(', '))}${files.length > 6 ? ` and ${files.length - 6} more` : ''}</p>
    <ul class="tags">${tags.map(t => `<li>${t}</li>`).join('')}</ul>
    <label class="btn line">Upload a different file<input type="file" multiple class="up" id="up-again" accept=".pdf,image/*,.docx,.txt,.md,.csv"></label></div></div>`;
  $('options').innerHTML = optionCards(files);
  show('detected');
  const c = await cover(f, 130, 170); if (mine === turn && c) $('cover')?.replaceChildren(c);
}
function optionCards(files) {
  const list = available(files), top = suggest(files).map(id => list.find(t => t.id === id)).filter(Boolean);
  const f = files[0], notes = [];
  if (files.length === 1 && f.kind === 'pdf' && !f.locked && !f.text) notes.push('Text tools are hidden because this file has no readable text.');
  if (files.length > 1 && files.every(x => x.kind === 'pdf')) notes.push('Settings are applied to every file. Tools that need you to choose pages work on one PDF at a time.');
  if (files.some(x => x.locked)) notes.push('You will be asked for the password when you choose a tool.');
  return `<h2>${top.length === list.length ? 'What you can do' : 'Suggested for this file'}</h2><div class="grid">${top.map(card).join('')}</div>`
    + (top.length === list.length ? '' : Object.keys(GROUPS).map(g => { const t = list.filter(t => t.group === g && !top.includes(t)); return t.length ? `<h2>${g}</h2><div class="grid">${t.map(card).join('')}</div>` : ''; }).join(''))
    + notes.map(n => `<p class="note">${n}</p>`).join('');
}
async function cover(f, w, h) {               // small picture of a file
  try {
    if (f.kind === 'pdf' && !f.locked) return await withView(f.bytes, v => small(v, 0, w, h));
    if (f.kind === 'image') {
      const b = await createImageBitmap(f.file, { imageOrientation: 'from-image' }), k = Math.min(w / b.width, h / b.height), c = document.createElement('canvas');
      c.width = b.width * k * 2; c.height = b.height * k * 2; c.style.width = b.width * k + 'px';
      c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); return c;
    }
  } catch (e) { console.warn(e); }
  const d = document.createElement('div'); d.className = 'type';
  d.textContent = f.locked ? 'Locked' : { pdf: 'PDF', image: 'Image', word: 'DOCX', text: 'TXT' }[f.kind]; return d;
}
async function small(v, i, w, h) {
  const page = await v.getPage(i + 1), one = page.getViewport({ scale: 1 }), k = Math.min(w / one.width, h / one.height);
  const vp = page.getViewport({ scale: k * Math.min(2, devicePixelRatio || 1) }), c = document.createElement('canvas');
  c.width = vp.width; c.height = vp.height; c.style.width = one.width * k + 'px';
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return c;
}

/* ---------- 3. tool ---------- */
const NEED = { pdf: ['PDF', '.pdf'], image: ['pictures', 'image/*'], word: ['Word files', '.docx'], text: ['text files', '.txt,.md,.csv'], any: ['files', '.pdf,image/*,.docx,.txt,.md,.csv'] };
async function openTool(tool) {
  const mine = turn, ready = fits(tool, App.files) || tool.min === 0, [word, accept] = NEED[tool.takes || 'pdf'];
  const files = fits(tool, App.files) ? App.files : [];
  $('ticon').innerHTML = icon(tool); $('tname').textContent = tool.name; $('tabout').textContent = tool.about;
  $('empty').hidden = ready; $('work').hidden = true; $('uptext').textContent = 'Upload ' + word;
  $('up-tool').accept = accept; $('up-tool').multiple = !!(tool.many || inBatch(tool));
  show('tool');
  if (!ready) return;
  try {
    if (files.some(f => f.locked)) await openLocked(files);
    if (files.length > 1 && !tool.many && !inBatch(tool)) throw Error(`${tool.name} works on one PDF at a time. Upload a single file.`);
    if (tool.max && files.length > tool.max) throw Error(`${tool.name} uses ${tool.max} files. Remove the others first.`);
    App.fields = typeof tool.fields === 'function' ? await tool.fields(files[0]?.bytes, files) : tool.fields;
  } catch (e) {
    if (mine !== turn) return;
    $('empty').hidden = false; setTimeout(() => say(e.message, true)); return;
  }
  if (mine !== turn) return;
  App.picked.clear(); last = null;
  $('work').hidden = false;
  drawPanel(tool);
  await drawStage(tool, files);
}

function drawPanel(tool) {
  $('panel').innerHTML = App.fields.map(f => {
    const tag = f.type === 'area' || f.type === 'sign' || asPicks(f) ? 'div' : 'label';
    return `<${tag} class="f ${f.type === 'check' ? 'tick' : ''}" data-f="${esc(f.k)}"><span>${esc(f.label)}</span>${input(f)}</${tag}>`;
  }).join('') + `<button class="btn">${tool.name}</button>`;
  App.fields.forEach(f => { if (f.type === 'area') areaPad(f); if (f.type === 'sign') signPad(f); if (asPicks(f)) picks(f); });
  toggle();
}
// Short lists are buttons you can see at once. Lists from a PDF form stay as a normal menu.
const asPicks = f => f.type === 'select' && !f.opts.includes('') && f.opts.length < 10;
function picks(f) {                           // lets the rest of the code read .value like a menu
  const el = $('f-' + f.k);
  Object.defineProperty(el, 'value', { get: () => el.querySelector('input:checked').value });
}
const input = f => {
  const id = `id="f-${f.k}"`, val = esc(f.val ?? '');
  switch (f.type) {
    case 'select': if (asPicks(f)) return `<div ${id} class="picks" role="radiogroup" aria-label="${esc(f.label)}">${f.opts.map((o, i) => `<label><input type="radio" name="f-${f.k}" value="${esc(o)}" ${o === (f.val ?? f.opts[0]) ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}</div>`;
      return `<select ${id}>${f.opts.map(o => `<option ${o === f.val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    case 'area-text': return `<textarea ${id} rows="9">\n${val}</textarea>`;
    case 'check': return `<input ${id} type="checkbox" ${f.val ? 'checked' : ''}>`;
    case 'file': return `<input ${id} type="file" accept="${f.accept || ''}">`;
    case 'area': return `<div class="pad" ${id}><canvas></canvas><div class="box"></div></div>`;
    case 'sign': return `<div class="pad" ${id}><canvas width="800" height="300"></canvas></div><button type="button" class="link" id="wipe">Clear signature</button>`;
    case 'password': return `<input ${id} type="password" autocomplete="new-password">`;
    default: return `<input ${id} type="${f.type}" value="${val}" ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null ? `max="${f.max}"` : ''}>`;
  }
};
function toggle() {                           // hide inputs that do not apply
  App.fields.forEach(f => { if (f.when) document.querySelector(`[data-f="${f.k}"]`).hidden = $('f-' + f.when[0]).value !== f.when[1]; });
}
$('panel').onchange = toggle;

// The left side: files to join, or the pages of one PDF.
async function drawStage(tool, files) {
  view?.destroy(); view = null; watcher?.disconnect();
  $('stage').innerHTML = ''; $('stage').hidden = false;
  if (tool.many || files.length > 1) return drawFiles(tool);
  view = await openView(files[0].bytes);
  if (tool.board) { App.order = Array.from({ length: view.numPages }, (_, i) => ({ i, turn: 0 })); return drawBoard(); }
  const pick = !tool.every, tag = pick ? 'button' : 'div', mine = view;
  $('stage').innerHTML = Array.from({ length: view.numPages }, (_, i) =>
    `<${tag} class="pg" data-i="${i}" ${pick ? `aria-pressed="false" aria-label="Page ${i + 1}"` : ''}><canvas width="110" height="155"></canvas><span>${i + 1}</span></${tag}>`).join('');
  watch(mine); mark(); refreshArea();
}
function watch(mine) {                        // draw a page only when it scrolls into sight
  watcher?.disconnect();
  watcher = new IntersectionObserver(list => list.forEach(async x => {
    if (!x.isIntersecting) return;
    watcher.unobserve(x.target);
    try {
      const c = await small(mine, +x.target.dataset.i, 140, 190), old = x.target.querySelector('canvas');
      c.style.rotate = old.style.rotate; c.style.scale = old.style.scale; old.replaceWith(c);
    } catch (e) { if (mine === view) console.warn(e); }
  }), { root: $('stage'), rootMargin: '300px' });
  $('stage').querySelectorAll('.pg').forEach(p => watcher.observe(p));
}
function mark() {
  const t = App.tool, n = App.picked.size;
  $('stage').querySelectorAll('button.pg').forEach((b, i) => b.setAttribute('aria-pressed', App.picked.has(i)));
  $('hint').innerHTML = t.every ? `${many(view.numPages, 'page')}` :
    `<span>${n ? many(n, 'page') + ' selected' : t.needs ? 'Click the pages you want' : 'All pages. Click pages to use only those'}</span><button class="link" data-all>Select all</button>${n ? '<button class="link" data-none>Clear</button>' : ''}`;
}
$('hint').onclick = e => {
  if ('all' in e.target.dataset) for (let i = 0; i < view.numPages; i++) App.picked.add(i);
  else if ('none' in e.target.dataset) App.picked.clear(); else return;
  mark(); refreshArea();
};
$('stage').onclick = e => {
  const p = e.target.closest('button.pg'), a = e.target.closest('[data-do]');
  if (a) return moveCard(+a.closest('[data-n]').dataset.n, a.dataset.do);
  if (!p) return;
  const i = +p.dataset.i;
  if (e.shiftKey && last != null) for (let k = Math.min(i, last); k <= Math.max(i, last); k++) App.picked.add(k);
  else App.picked.has(i) ? App.picked.delete(i) : App.picked.add(i);
  last = i; mark(); refreshArea();
};

/* cards that can be moved: files to join, and pages in Organise pages */
const mini = (n, len, what, turn) => `<div class="mini"><button type="button" data-do="left" aria-label="Move ${what} earlier" ${n ? '' : 'disabled'}>←</button>${turn ? `<button type="button" data-do="turn" aria-label="Turn ${what}">↻</button>` : ''}<button type="button" data-do="x" aria-label="Remove ${what}">×</button><button type="button" data-do="right" aria-label="Move ${what} later" ${n < len - 1 ? '' : 'disabled'}>→</button></div>`;
const covers = new WeakMap();
async function drawFiles(tool) {
  const mine = turn, joins = tool.many, L = App.files, shown = fits(tool, L) ? L : [];
  $('hint').innerHTML = `<span>${shown.length ? many(shown.length, 'file') + (joins && shown.length > 1 ? ', joined in this order' : joins ? '' : ', all get the same settings') : 'Type your text, or upload a file'}</span>
    <label class="btn line">${shown.length ? 'Add more' : 'Upload'}<input type="file" multiple class="up" id="up-more" data-more="1" accept="${NEED[tool.takes || 'pdf'][1]}"></label>`;
  $('stage').hidden = !shown.length;
  $('stage').innerHTML = shown.map((f, n) => `<div class="fc" data-n="${n}" draggable="true"><canvas width="110" height="140"></canvas><span>${esc(f.file.name)}</span>${mini(n, L.length, 'file')}</div>`).join('');
  for (const [n, f] of shown.entries()) {
    const c = covers.get(f) || await cover(f, 130, 160); covers.set(f, c);
    if (mine !== turn || App.files !== L) return;
    $('stage').querySelector(`[data-n="${n}"] canvas, [data-n="${n}"] .type`)?.replaceWith(c);
  }
}
function drawBoard() {
  const L = App.order, had = {};
  $('stage').querySelectorAll('.pg').forEach(p => { if (p.dataset.ok) had[p.dataset.i] = p.querySelector('canvas'); });
  $('hint').innerHTML = `<span>${many(L.length, 'page')}. Drag to reorder, or use the buttons</span>`;
  $('stage').innerHTML = L.map((p, n) => `<div class="pg" data-n="${n}" data-i="${p.i}" draggable="true"><canvas width="110" height="155" style="rotate:${p.turn}deg;scale:${p.turn % 180 ? .72 : 1}"></canvas><span>${p.i + 1}</span>${mini(n, L.length, 'page ' + (p.i + 1), true)}</div>`).join('');
  watch(view);
}
function moveCard(n, what, to) {
  const board = App.tool.board, L = board ? [...App.order] : [...App.files];
  if (what === 'x') L.splice(n, 1);
  else if (what === 'turn') L[n] = { ...L[n], turn: (L[n].turn + 90) % 360 };
  else { const [c] = L.splice(n, 1); L.splice(what === 'left' ? n - 1 : what === 'right' ? n + 1 : to, 0, c); }
  if (board) { App.order = L; return drawBoard(); }
  App.files = L;
  // One file left can go back to the page view, and no files goes back to upload.
  if (!L.length || (!App.tool.many && L.length === 1)) return openTool(App.tool);
  drawFiles(App.tool);
}

/* ---------- drag and drop ---------- */
let held = null;
const clearOver = () => { document.body.classList.remove('drop'); document.querySelectorAll('.over').forEach(x => x.classList.remove('over')); };
$('stage').ondragstart = e => { const c = e.target.closest('[data-n]'); if (c) { held = +c.dataset.n; e.dataTransfer.setData('text/plain', held); e.dataTransfer.effectAllowed = 'move'; } };
$('stage').ondragend = () => { held = null; clearOver(); };
document.ondragover = e => { e.preventDefault(); clearOver(); if (held == null) { document.body.classList.add('drop'); spin(1.6); } else e.target.closest?.('[data-n]')?.classList.add('over'); };
document.ondragleave = e => { if (!e.relatedTarget) clearOver(); };
document.ondrop = e => {
  e.preventDefault(); clearOver();
  const to = e.target.closest?.('[data-n]'), from = held; held = null;
  if (from != null) { if (to && +to.dataset.n !== from) moveCard(from, 'to', +to.dataset.n); }
  else upload(e.dataTransfer.files, App.tool?.many && !App.result && fits(App.tool, App.files));
};

/* ---------- running a tool ---------- */
$('panel').onsubmit = e => {
  e.preventDefault();
  const v = {};
  for (const f of App.fields) {
    const el = $('f-' + f.k);
    if (f.type === 'number' || f.type === 'range') {
      v[f.k] = Math.round(+el.value);
      if (!el.closest('.f').hidden && (el.value === '' || !Number.isFinite(v[f.k]))) return say(`${f.label}: type a number.`, true);
      if (f.min != null) v[f.k] = Math.max(f.min, v[f.k]);
      if (f.max != null) v[f.k] = Math.min(f.max, v[f.k]);
    }
    else if (f.type === 'check') v[f.k] = el.checked;
    else if (f.type === 'file') v[f.k] = el.files[0];
    else if (f.type === 'area' || f.type === 'sign') v[f.k] = f.get();
    else v[f.k] = el.value;
  }
  runTool(App.tool, v);
};
function runTool(tool, v) {
  return job(async () => {
    const files = fits(tool, App.files) ? App.files : [], mine = turn;
    if (tool.min && files.length < tool.min) throw Error(`Add at least ${tool.min} files. Use Add more.`);
    const sel = !tool.every && App.picked.size && files.length === 1 ? [...App.picked].sort((a, b) => a - b) : null;
    if (tool.needs && !sel) throw Error('Click one or more pages first.');
    let out = [], note = '';
    if (tool.many) {
      App.name = files[0]?.name || 'text';
      const r = await tool.run({ v, files, say });
      out = r.files || [{ name: App.name + (files.length > 1 ? '-merged' : '') + '.pdf', data: r.bytes, type: 'application/pdf' }];
    } else for (const f of files) {
      App.name = f.name;
      const step = files.length > 1 ? t => say(`${f.file.name}: ${t}`) : say;
      let r;
      try { r = await tool.run({ v, bytes: f.bytes, pages: sel || [...Array(f.pages).keys()], n: f.pages, order: App.order, say: step }); }
      catch (e) { throw files.length > 1 ? Error(`${f.file.name}: ${e.message}`) : e; }
      if (r.select) { App.picked = new Set(r.select); showFound(r.select); return `Found on ${many(r.select.length, 'page')}.`; }
      if (r.note && !note.includes(r.note)) note += (note ? ' ' : '') + r.note;
      out.push(...(r.files || [{ name: `${f.name}-${tool.id}.pdf`, data: r.bytes, type: 'application/pdf' }]));
    }
    if (mine !== turn) return;                // the user already left this tool
    if (files.length > 1) App.name = 'files';
    const seen = {};                          // two results must not share one name
    out.forEach(o => { const n = seen[o.name] = (seen[o.name] || 0) + 1; if (n > 1) o.name = o.name.replace(/(\.[^.]+)$/, `-${n}$1`); });
    showResult(tool, out, files.reduce((n, f) => n + f.file.size, 0), note);
  });
}
function showFound(pages) {
  $('hint').innerHTML = `<span>Found on pages ${pages.map(i => i + 1).join(', ')}</span>`;
  $('stage').querySelectorAll('.pg').forEach((p, i) => p.setAttribute('aria-pressed', pages.includes(i)));
  $('stage').querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
}

/* ---------- 4. result ---------- */
function showResult(tool, out, before, note) {
  App.result = out;
  const total = out.reduce((n, o) => n + o.data.length, 0), one = out.length === 1, pdf = one && out[0].type === 'application/pdf';
  const squeezed = ['compress', 'reduce'].includes(tool.id), less = Math.max(0, Math.round(100 - total / before * 100));
  const bar = (name, n) => `<li><span>${name}</span><i style="--w:${Math.max(1, Math.min(100, n / before * 100))}%"></i><b>${size(n)}</b></li>`;
  const text = squeezed ? (less ? `${less}% smaller` : 'The size is about the same')
    : one ? `${out[0].name}, ${size(total)}` : `${out.length} files, ${size(total)}`;
  $('result').innerHTML = `<div class="done"><svg class="tickmark" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 13l5 5L19.500 7" pathLength="1"/></svg><h1>${one ? 'Your file is ready' : 'Your files are ready'}</h1><p>${esc(text)}${note ? '<br>' + esc(note) : ''}</p>
    ${squeezed ? `<ul class="shrink">${bar('Before', before)}${bar('Now', total)}</ul>` : ''}
    <button class="btn big" id="get">${one ? 'Download ' + esc(out[0].name.split('.').pop().toUpperCase()) : 'Download all (ZIP)'}</button>
    <div class="acts"><button class="link" id="again">Change settings</button><a class="link" href="#home" id="fresh">Start with a new file</a></div></div>
    ${one ? '' : `<ul class="outs">${out.map((o, i) => `<li><span>${esc(o.name)}</span><button class="link" data-o="${i}">Download, ${size(o.data.length)}</button></li>`).join('')}</ul>`}
    <div id="next"></div>`;
  $('get').onclick = () => job(async () => { await giveAll(out, tool.id); return 'Download started.'; });
  $('again').onclick = () => show('tool');
  $('fresh').onclick = () => { App.files = []; };
  show('result');
  if (pdf && tool.id !== 'protect') nextSteps(out[0]);
}
$('result').addEventListener('click', e => { const o = App.result?.[e.target.dataset.o]; if (o) job(async () => { await give(o.name, o.data, o.type); return 'Download started.'; }); });
// Offer more tools for the finished PDF, so it does not need to be uploaded again.
async function nextSteps(o) {
  const mine = turn;
  try {
    const f = await readFile(new File([o.data], o.name, { type: o.type }));
    if (mine !== turn || App.result?.[0] !== o) return;
    const list = suggest([f]).filter(id => id !== App.tool.id).map(toolOf).filter(t => available([f]).includes(t));
    $('next').innerHTML = `<h2>Do more with this file</h2><div class="grid">${list.map(card).join('')}</div><p class="note"><a class="btn line" href="#file">See everything you can do</a></p>`;
    $('next').onclick = e => { if (e.target.closest('a')) App.files = [f]; };
  } catch (e) { console.warn(e); }
}

// Inside Claude a page needs permission to save. On a normal website a link does it.
const claudeSave = window.claude?.use ? window.claude.use('downloads') : null;
async function give(name, data, type) {
  const blob = new Blob([data], { type });
  if (claudeSave) {
    const d = await claudeSave;
    if (!d) throw Error('Downloads are not available in this view.');
    try { await d.save({ filename: name, data: blob }); } catch { throw Error('The download did not finish. It may have been cancelled.'); }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function giveAll(files, label) {
  if (files.length === 1) return give(files[0].name, files[0].data, files[0].type);
  const zip = new JSZip(); files.forEach(f => zip.file(f.name, f.data));
  return give(`${App.name}-${label}.zip`, await zip.generateAsync({ type: 'uint8array' }), 'application/zip');
}

/* ---------- drag a box on a page ---------- */
let areaDraw = 0;
function areaPad(f) {
  const pad = $('f-' + f.k), box = pad.querySelector('.box');
  let a = { x: .55, y: .82, w: .35, h: .08 }, from = null;
  const paint = () => Object.assign(box.style, { left: a.x * 100 + '%', top: a.y * 100 + '%', width: a.w * 100 + '%', height: a.h * 100 + '%' });
  const at = e => { const r = pad.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
  pad.onpointerdown = e => { pad.setPointerCapture(e.pointerId); from = at(e); };
  pad.onpointermove = e => {
    if (!from) return; const [x, y] = at(e);
    a = { x: Math.min(x, from[0]), y: Math.min(y, from[1]), w: Math.max(.01, Math.abs(x - from[0])), h: Math.max(.006, Math.abs(y - from[1])) }; paint();
  };
  pad.onpointerup = pad.onpointercancel = () => { from = null; };
  f.get = () => ({ ...a }); paint();
  if (!view && App.files.length > 1) withView(App.files[0].bytes, v => draw(v, 0, 100)).then(p => pad.querySelector('canvas').replaceWith(p.c));
}
async function refreshArea() {
  const f = App.fields.find(f => f.type === 'area'); if (!f || !view) return;
  const mine = ++areaDraw, i = App.picked.size ? Math.min(...App.picked) : 0;
  try {
    const p = await draw(view, i, 100), pad = $('f-' + f.k);
    if (mine === areaDraw && pad) pad.querySelector('canvas').replaceWith(p.c);
  } catch (e) { console.warn(e); }
}
function signPad(f) {
  const c = $('f-' + f.k).querySelector('canvas'), g = c.getContext('2d'); let on = false, used = false;
  g.lineWidth = 7; g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#10205c';
  const at = e => { const r = c.getBoundingClientRect(); return [(e.clientX - r.left) * c.width / r.width, (e.clientY - r.top) * c.height / r.height]; };
  c.onpointerdown = e => { c.setPointerCapture(e.pointerId); on = used = true; g.beginPath(); g.moveTo(...at(e)); };
  c.onpointermove = e => { if (on) { g.lineTo(...at(e)); g.stroke(); } };
  c.onpointerup = c.onpointercancel = () => { on = false; };
  $('wipe').onclick = () => { g.clearRect(0, 0, c.width, c.height); used = false; };
  f.get = () => used ? c.toDataURL('image/png') : null;
}

/* ---------- password question ---------- */
$('askNo').onclick = () => $('ask').close('no');
function askPassword(name, wrong) {
  return new Promise(ok => {
    const d = $('ask');
    $('askText').textContent = wrong ? `That password did not work. Try again for ${name}` : `${name} is locked. Type its password`;
    $('pw').value = ''; d.returnValue = 'no';
    d.onclose = () => { const p = $('pw').value; $('pw').value = ''; ok(d.returnValue === 'ok' ? p : null); };
    d.showModal(); $('pw').focus();
  });
}

drawHome(); route(); placeLoop(); spin(1);
