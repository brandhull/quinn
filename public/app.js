import { hasVault, saveVault, openVault, resetVault } from './vault.js';
import { listTables, listFields, fetchRows } from './baserow.js';
import { matchProfile } from './collections.js';
import { decorate, dedupe, buildIndex, parseQuery, lexicalSearch, semanticSearch, fuse, byRecency } from './search.js';
import { Embedder, loadCache, saveCache, hash } from './embeddings.js';

const $ = (s) => document.querySelector(s);
const state = {
  config: null, index: null, mode: 'smart', sourceFilter: new Set(),
  vectors: new Map(), semantic: 'idle', // idle | loading | indexing | ready | off
  indexed: 0, toIndex: 0, loadPct: 0, qvecCache: new Map(),
  collections: new Map(), // key -> { label, tables: [{id, profile}], docs: null until loaded, loading, error }
  enabled: new Set(),
};
const ENABLED_KEY = 'quinn_collections';
const embedder = new Embedder();

// ---------- Lock screen ----------
function showLock() {
  const setup = !hasVault();
  $('#lock-screen').classList.remove('hidden');
  $('#app').classList.add('hidden');
  $('#setup-fields').classList.toggle('hidden', !setup);
  $('#reset-setup').classList.toggle('hidden', setup);
  $('#lock-submit').textContent = setup ? 'Save & unlock' : 'Unlock';
  $('#pass-input').autocomplete = setup ? 'new-password' : 'current-password';
  $('#pass-input').value = '';
  $('#pass-input').focus();
}

$('#reset-setup').addEventListener('click', () => {
  if (confirm('Forget the saved token on this device?')) { resetVault(); showLock(); }
});

$('#lock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#lock-error');
  err.textContent = '';
  const pass = $('#pass-input').value;
  if (!pass) return;
  try {
    if (!hasVault()) {
      const token = $('#token-input').value.trim();
      const baseUrl = $('#url-input').value.trim() || 'https://api.baserow.io';
      if (!token) { err.textContent = 'A Baserow token is required'; return; }
      if (pass.length < 8) { err.textContent = 'Use a passphrase of 8+ characters'; return; }
      state.config = { token, baseUrl };
      await listTables(state.config); // fail fast on bad credentials
      await saveVault(pass, state.config);
      $('#token-input').value = '';
    } else {
      state.config = await openVault(pass);
    }
  } catch (ex) {
    state.config = null;
    err.textContent = hasVault() ? 'Wrong passphrase' : `Could not reach Baserow (${ex.message})`;
    return;
  }
  $('#lock-screen').classList.add('hidden');
  $('#pass-input').value = '';
  start();
});

$('#lock-btn').addEventListener('click', () => location.reload());

// ---------- Boot ----------
async function start() {
  $('#app').classList.remove('hidden');
  $('#search-input').focus();
  setStatus('Loading…');
  try {
    await discover();
  } catch (ex) {
    return setStatus(`Could not load from Baserow (${ex.message})`);
  }
  if (!state.collections.size) return setStatus('This token cannot read any table Quinn knows how to search.');

  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(ENABLED_KEY)) || []; } catch {}
  saved = saved.filter((k) => state.collections.has(k));
  const fallback = state.collections.has('quinn') ? 'quinn' : state.collections.keys().next().value;
  state.enabled = new Set(saved.length ? saved : [fallback]);

  renderCollections();
  await Promise.all([...state.enabled].map(load));
  initSemantic();
}

// Finds which of the token's tables Quinn recognises, by their field names.
async function discover() {
  const tables = await listTables(state.config);
  for (const t of tables) {
    const profile = matchProfile((await listFields(state.config, t.id)).map((f) => f.name));
    if (!profile) continue;
    const c = state.collections.get(profile.key) || { label: profile.label, tables: [], docs: null };
    c.tables.push({ id: t.id, profile });
    state.collections.set(profile.key, c);
  }
}

// Rows are only fetched for collections that are switched on.
async function load(key) {
  const c = state.collections.get(key);
  if (c.docs || c.loading) return;
  c.loading = true;
  c.error = '';
  renderCollections();
  try {
    const docs = [];
    for (const { id, profile } of c.tables) {
      const rows = await fetchRows(state.config, id);
      docs.push(...rows.map((r) => decorate(r, profile, id)).filter(Boolean));
    }
    c.docs = docs;
  } catch (ex) {
    c.error = `Could not load ${c.label} (${ex.message})`;
    state.enabled.delete(key);
  }
  c.loading = false;
  rebuild();
}

function rebuild() {
  // Map order puts Quinn-then-others in a stable order, so duplicates always merge the same way.
  const order = ['quinn', 'seneca', 'cannon', 'winston', 'dallin', 'domains'];
  const docs = order.filter((k) => state.enabled.has(k)).flatMap((k) => state.collections.get(k)?.docs || []);
  state.index = buildIndex(dedupe(docs));
  renderCollections();
  renderChips();
  render();
}

// Embeds whatever is switched on and not yet cached. Safe to call again while it is running.
let indexing = false;
let cache = null;
async function initSemantic() {
  if (indexing || state.semantic === 'off' || !state.index) return;
  indexing = true;
  try {
    cache = cache || await loadCache();
    const pending = () => state.index.docs.filter((d) => {
      if (!d.semantic || state.vectors.has(d.id)) return false;
      const c = cache.get(d.id);
      if (!c || c.hash !== hash(d.full)) return true;
      state.vectors.set(d.id, Float32Array.from(c.vec));
      return false;
    });
    pruneCache();
    let need = pending();
    if (state.semantic === 'idle') state.semantic = 'loading';
    embedder.onProgress = (pct) => { state.loadPct = pct; if (state.semantic === 'loading') render(); };
    await embedder.start();
    state.indexed = 0;
    while (need.length) {
      state.semantic = 'indexing';
      state.toIndex = state.indexed + need.length;
      const batch = need.slice(0, 16);
      const vecs = await embedder.embed(batch.map((d) => d.full.slice(0, 1500)));
      const entries = batch.map((d, j) => {
        state.vectors.set(d.id, Float32Array.from(vecs[j]));
        const val = { hash: hash(d.full), vec: vecs[j] };
        cache.set(d.id, val);
        return [d.id, val];
      });
      await saveCache(entries, []);
      state.indexed += batch.length;
      need = pending(); // picks up anything switched on in the meantime
      render();
    }
    state.semantic = 'ready';
  } catch (ex) {
    console.warn('semantic search unavailable', ex);
    state.semantic = 'off';
  }
  indexing = false;
  render();
}

// Drops cached vectors for rows that have gone from a table that was just loaded.
function pruneCache() {
  const live = new Set();
  const tables = new Set();
  for (const c of state.collections.values()) {
    if (!c.docs) continue;
    c.tables.forEach((t) => tables.add(String(t.id)));
    c.docs.forEach((d) => live.add(d.id));
  }
  const stale = [...cache.keys()].filter((id) => typeof id !== 'string' || (tables.has(id.split(':')[0]) && !live.has(id)));
  if (!stale.length) return;
  stale.forEach((id) => cache.delete(id));
  saveCache([], stale);
}

// ---------- Search ----------
function currentParsed() {
  const p = parseQuery($('#search-input').value.trim());
  p.sources = [...p.sources, ...state.sourceFilter];
  return p;
}

async function runSearch(parsed) {
  const lex = lexicalSearch(state.index, parsed);
  // Never wait on the model download: keyword results show until it is ready.
  const useSem = state.mode === 'smart' && ['indexing', 'ready'].includes(state.semantic) && parsed.terms.length
    && state.index.docs.some((d) => state.vectors.has(d.id));
  if (!useSem) return { hits: parsed.terms.length ? lex : byRecency(lex), fused: false };
  let qvec = state.qvecCache.get(parsed.topic);
  if (!qvec) {
    try { qvec = Float32Array.from((await embedder.embed([parsed.topic]))[0]); state.qvecCache.set(parsed.topic, qvec); }
    catch { return { hits: lex, fused: false }; }
  }
  const sem = semanticSearch(state.index, parsed, qvec, state.vectors, 0.32);
  return { hits: fuse(lex, sem), fused: true };
}

let timer;
$('#search-input').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => render(), 120); });
$('#mode-smart').addEventListener('click', () => setMode('smart'));
$('#mode-exact').addEventListener('click', () => setMode('exact'));
function setMode(m) {
  state.mode = m;
  $('#mode-smart').classList.toggle('active', m === 'smart');
  $('#mode-exact').classList.toggle('active', m === 'exact');
  render();
}

// ---------- Render ----------
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDate = (d) => d ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';

function highlight(text, terms) {
  const safe = esc(text);
  const words = terms.filter((t) => t.length > 1).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return safe;
  return safe.replace(new RegExp(`(${words.join('|')})`, 'gi'), '<mark>$1</mark>');
}

function setStatus(t) { $('#status').textContent = t; }

function semanticNote() {
  if (state.mode !== 'smart') return '';
  if (state.semantic === 'loading') return ` · preparing smart search${state.loadPct ? ` (${Math.round(state.loadPct)}%)` : ''}…`;
  if (state.semantic === 'indexing') return ` · preparing smart search ${state.indexed}/${state.toIndex}…`;
  if (state.semantic === 'off') return ' · smart search unavailable, using exact';
  return '';
}

let renderSeq = 0;
async function render() {
  if (!state.index) return;
  const my = ++renderSeq;
  const q = $('#search-input').value.trim();
  const parsed = currentParsed();
  const hasQuery = q || state.sourceFilter.size;
  $('#search-shell').classList.toggle('has-results', !!hasQuery);

  let hits, fused = false;
  if (!hasQuery) {
    hits = byRecency(state.index.docs.map((doc) => ({ doc }))).slice(0, 25);
  } else {
    ({ hits, fused } = await runSearch(parsed));
    if (my !== renderSeq) return; // a newer keystroke superseded this one
  }

  const bits = [];
  if (!hasQuery) bits.push(`${state.index.docs.length} entries · newest first`);
  else {
    bits.push(`${hits.length} result${hits.length === 1 ? '' : 's'}`);
    if (parsed.rangeLabel) bits.push(parsed.rangeLabel);
    parsed.phrases.forEach((p) => bits.push(`“${p}”`));
    parsed.tags.forEach((t) => bits.push(`#${t}`));
    parsed.exclude.forEach((w) => bits.push(`not ${w}`));
  }
  const loading = [...state.collections.values()].filter((c) => c.loading).map((c) => c.label);
  if (loading.length) bits.push(`loading ${loading.join(', ')}…`);
  for (const c of state.collections.values()) if (c.error) bits.push(c.error);
  setStatus(bits.join(' · ') + semanticNote());

  const container = $('#results');
  if (!hits.length) {
    const none = !state.enabled.size ? 'Pick a collection to search.' : loading.length ? '' : 'Nothing matches that.';
    container.innerHTML = `<div class="empty">${none}</div>`;
    return;
  }
  container.innerHTML = hits.slice(0, 100).map((hit) => card(hit, parsed.terms, fused)).join('');
}

function card({ doc, lex, sem }, terms, fused) {
  const related = fused && sem && !lex ? '<span class="badge related" title="Matched by meaning, not wording">≈ related</span>' : '';
  const long = doc.full.length > 400 ? ' clamp' : '';
  const names = state.collections.size > 1 ? doc.collections : [];
  const badges = [...names, doc.source].filter(Boolean).map((b) => `<span class="badge">${esc(b)}</span>`).join('');
  const link = doc.url ? `<a href="${esc(doc.url)}" target="_blank" rel="noopener noreferrer">Open ↗</a>` : '';
  return `<article class="card${long}">
      <div class="body">
        <div class="text">${highlight(doc.text, terms)}</div>
        ${doc.byline ? `<div class="byline">${highlight(doc.byline, terms)}</div>` : ''}
        ${doc.extras.map((x) => `<div class="extra">${highlight(x, terms)}</div>`).join('')}
      </div>
      <div class="meta">${badges}${related}${link}<span class="date">${fmtDate(doc.created)}</span></div>
    </article>`;
}

$('#results').addEventListener('click', (e) => {
  if (e.target.closest('a')) return;
  const c = e.target.closest('.card.clamp');
  if (c && !window.getSelection().toString()) c.classList.toggle('open');
});

function renderCollections() {
  const box = $('#collections');
  if (state.collections.size < 2) { box.innerHTML = ''; return; }
  box.innerHTML = [...state.collections].map(([key, c]) =>
    `<button type="button" class="chip${state.enabled.has(key) ? ' active' : ''}" data-c="${key}" aria-pressed="${state.enabled.has(key)}">${esc(c.label)}${c.loading ? '…' : ''}</button>`
  ).join('');
}

$('#collections').addEventListener('click', async (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const key = b.dataset.c;
  state.enabled.has(key) ? state.enabled.delete(key) : state.enabled.add(key);
  try { localStorage.setItem(ENABLED_KEY, JSON.stringify([...state.enabled])); } catch {}
  rebuild();
  if (state.enabled.has(key)) await load(key);
  initSemantic();
});

// Source chips (which app captured it) only apply to collections that record one.
function renderChips() {
  const sources = [...new Set(state.index.docs.map((d) => d.source).filter(Boolean))].sort();
  const live = new Set(sources.map((s) => s.toLowerCase()));
  for (const s of state.sourceFilter) if (!live.has(s)) state.sourceFilter.delete(s);
  $('#chips').innerHTML = sources.length > 1 ? sources.map((s) =>
    `<button type="button" class="chip${state.sourceFilter.has(s.toLowerCase()) ? ' active' : ''}" data-s="${esc(s.toLowerCase())}">${esc(s)}</button>`).join('') : '';
}
$('#chips').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  const s = b.dataset.s;
  state.sourceFilter.has(s) ? state.sourceFilter.delete(s) : state.sourceFilter.add(s);
  b.classList.toggle('active');
  render();
});

showLock();
