// Pure search logic: query parsing, lexical scoring, fusion. No DOM, no network.

const STOP = new Set(('a an and are as at be but by for from had has have how i if in into is it its me my of on or ' +
  'our so than that the their them then there these they this to was we were what when where which who why will with you ' +
  'about did do does find show tell remember recall').split(' '));

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

export function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && /(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

export function tokenize(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'.%$-]*[\p{L}\p{N}%]|[\p{L}\p{N}]/gu) || []).map((t) => t.replace(/'s$/, ''));
}

// Optimal string alignment distance: counts an adjacent swap ("baord") as one edit.
export function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// Pulls structured filters out of a plain-language query; whatever is left is the topic.
export function parseQuery(raw, now = new Date()) {
  let q = ' ' + raw + ' ';
  const out = { phrases: [], exclude: [], tags: [], sources: [], range: null, rangeLabel: '' };

  q = q.replace(/"([^"]+)"/g, (_, p) => { out.phrases.push(p.toLowerCase().trim()); return ' '; });
  q = q.replace(/\s-([\p{L}\p{N}]+)/gu, (_, w) => { out.exclude.push(w.toLowerCase()); return ' '; });
  q = q.replace(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu, (_, t) => { out.tags.push(t.toLowerCase()); return ' '; });
  q = q.replace(/\b(?:source|from|via):([\w-]+)/gi, (_, s) => { out.sources.push(s.toLowerCase()); return ' '; });

  const today = startOfDay(now);
  const setRange = (from, to, label) => { if (!out.range) { out.range = [from, to]; out.rangeLabel = label; } return ' '; };
  const dow = (today.getDay() + 6) % 7; // Monday = 0

  q = q.replace(/\btoday\b/i, () => setRange(today, addDays(today, 1), 'today'));
  q = q.replace(/\byesterday\b/i, () => setRange(addDays(today, -1), today, 'yesterday'));
  q = q.replace(/\bthis week\b/i, () => setRange(addDays(today, -dow), addDays(today, 7 - dow), 'this week'));
  q = q.replace(/\blast week\b/i, () => setRange(addDays(today, -dow - 7), addDays(today, -dow), 'last week'));
  q = q.replace(/\bthis month\b/i, () => setRange(new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 1), 'this month'));
  q = q.replace(/\blast month\b/i, () => setRange(new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 1), 'last month'));
  q = q.replace(/\bthis year\b/i, () => setRange(new Date(now.getFullYear(), 0, 1), new Date(now.getFullYear() + 1, 0, 1), 'this year'));
  q = q.replace(/\blast year\b/i, () => setRange(new Date(now.getFullYear() - 1, 0, 1), new Date(now.getFullYear(), 0, 1), 'last year'));
  q = q.replace(/\b(?:in |during |since )?(january|february|march|april|may|june|july|august|september|october|november|december)(?: (\d{4}))?\b/i, (m, mon, yr) => {
    // "may" alone is too ambiguous as a word; only treat it as a month with "in/during" or a year.
    if (/^may$/i.test(mon) && !/^(in|during) /i.test(m) && !yr) return m;
    const mi = MONTHS.indexOf(mon.toLowerCase());
    let y = yr ? +yr : now.getFullYear();
    if (!yr && mi > now.getMonth()) y -= 1;
    return setRange(new Date(y, mi, 1), new Date(y, mi + 1, 1), `${mon} ${y}`);
  });
  q = q.replace(/\b(?:in |during |from )?(20\d{2})\b/, (m, yr) => setRange(new Date(+yr, 0, 1), new Date(+yr + 1, 0, 1), yr));
  q = q.replace(/\b(?:in the )?(?:last|past) (\d+) (day|week|month)s?\b/i, (m, n, unit) => {
    const from = unit === 'day' ? addDays(today, -n) : unit === 'week' ? addDays(today, -7 * n) : new Date(now.getFullYear(), now.getMonth() - n, now.getDate());
    return setRange(from, addDays(today, 1), `last ${n} ${unit}s`);
  });

  const topic = q.replace(/\s+/g, ' ').trim();
  const terms = tokenize(topic).filter((t) => !STOP.has(t));
  return { ...out, topic, terms: [...new Set(terms)] };
}

// Baserow values come as strings, numbers, select objects or arrays of either.
export function fieldText(v) {
  if (v == null || v === false || v === true) return '';
  if (Array.isArray(v)) return v.map(fieldText).filter(Boolean).join(', ');
  if (typeof v === 'object') return fieldText(v.value ?? v.name);
  return String(v).trim();
}

// A date without a time means that calendar day here, not midnight UTC (which is the day before in the US).
export function parseDate(v) {
  if (!v) return null;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const d = day ? new Date(+day[1], day[2] - 1, +day[3]) : new Date(v);
  return isNaN(d) ? null : d;
}

// Also index the pieces of joined words, so "example" and "garden" both find "example-garden.com".
function withParts(tokens) {
  return tokens.flatMap((t) => (/[.-]/.test(t) ? [t, ...t.split(/[.-]+/).filter(Boolean)] : [t]));
}

// Turns a row into a searchable doc using its collection profile. Returns null for hidden or empty rows.
export function decorate(row, profile, tableId) {
  if (profile.hideIf && row[profile.hideIf]) return null;
  const get = (f) => fieldText(row[f]);
  const mainField = profile.main.find(get);
  if (!mainField) return null;
  const text = get(mainField);
  const byline = (profile.byline || []).filter((f) => f !== mainField).map(get).filter(Boolean).join(' · ');
  const extras = [
    ...(profile.also || []).filter((f) => f !== mainField && get(f)).map(get),
    ...(profile.labelled || []).filter(get).map((f) => `${f}: ${get(f)}`),
  ];
  const full = [text, byline, ...extras].filter(Boolean).join('\n');
  const tags = [...full.matchAll(/(?:^|\s)#([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]);
  if (profile.tags) tags.push(...get(profile.tags).split(/[;,]/));
  const date = profile.date ? parseDate(row[profile.date]) : null;
  const stems = withParts(tokenize(full)).map(stem);
  return {
    id: `${tableId}:${row.id}`,
    collections: [profile.label],
    text,
    byline,
    extras,
    url: profile.url ? safeUrl(get(profile.url)) : '',
    created: date,
    source: profile.source ? get(profile.source) : '',
    tags: [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))],
    semantic: profile.semantic !== false,
    full,
    lower: full.toLowerCase(),
    stemSet: new Set(stems),
  };
}

// Only ever link to web addresses; a bare domain gets https://.
export function safeUrl(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(u) ? `https://${u}` : '';
}

const DUPLICATE_MIN = 40; // shorter texts can match by coincidence

// The same quote saved in two collections is shown once, carrying both names and both sets of notes.
export function dedupe(docs) {
  const seen = new Map();
  const out = [];
  for (const d of docs) {
    const key = d.semantic ? d.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '') : '';
    const first = key.length >= DUPLICATE_MIN ? seen.get(key) : null;
    if (!first || d.collections.some((c) => first.collections.includes(c))) {
      const copy = { ...d };
      if (key.length >= DUPLICATE_MIN && !first) seen.set(key, copy);
      out.push(copy);
      continue;
    }
    first.collections = [...first.collections, ...d.collections];
    first.extras = [...new Set([...first.extras, ...d.extras])];
    first.byline = first.byline || d.byline;
    first.url = first.url || d.url;
    first.created = first.created || d.created;
    first.tags = [...new Set([...first.tags, ...d.tags])];
    first.full = `${first.full}\n${d.full}`;
    first.lower = first.full.toLowerCase();
    first.stemSet = new Set([...first.stemSet, ...d.stemSet]);
  }
  return out;
}

export function buildIndex(docs) {
  const df = new Map();
  for (const d of docs) for (const s of d.stemSet) df.set(s, (df.get(s) || 0) + 1);
  return { docs, df, n: docs.length };
}

export function passesFilters(d, p) {
  if (p.range && (!d.created || d.created < p.range[0] || d.created >= p.range[1])) return false;
  if (p.sources.length && !p.sources.some((s) => d.source.toLowerCase().includes(s))) return false;
  if (p.tags.length && !p.tags.every((t) => d.tags.includes(t))) return false;
  if (p.phrases.length && !p.phrases.every((ph) => d.lower.includes(ph))) return false;
  if (p.exclude.length && p.exclude.some((w) => d.stemSet.has(stem(w)))) return false;
  return true;
}

// Which words in the whole collection a query term can stand for, and what each is worth:
// exact stem > prefix > fuzzy. Worked out once per search, not once per doc.
function expandTerm(term, index) {
  const s = stem(term);
  const idf = (k) => Math.log(1 + (index.n - (index.df.get(k) || 0) + 0.5) / ((index.df.get(k) || 0) + 0.5));
  const out = [];
  for (const ds of index.df.keys()) {
    if (ds === s) continue;
    if (s.length >= 3 && ds.length > s.length && ds.startsWith(s)) out.push([ds, 0.6 * idf(ds)]);
    else if (s.length >= 5) {
      const max = s.length >= 8 ? 2 : 1;
      if (editDistance(s, ds, max) <= max) out.push([ds, 0.5 * idf(ds)]);
    }
  }
  return { exact: s, exactScore: idf(s), others: out.sort((a, b) => b[1] - a[1]) };
}

function termScore({ exact, exactScore, others }, d) {
  if (d.stemSet.has(exact)) return exactScore;
  const found = others.find(([word]) => d.stemSet.has(word));
  return found ? found[1] : 0;
}

export function lexicalSearch(index, parsed) {
  const out = [];
  const expanded = parsed.terms.map((t) => expandTerm(t, index));
  for (const d of index.docs) {
    if (!passesFilters(d, parsed)) continue;
    if (!expanded.length) { out.push({ doc: d, score: 0 }); continue; }
    let score = 0, hits = 0;
    for (const e of expanded) {
      const sc = termScore(e, d);
      if (sc > 0) { score += sc; hits++; }
    }
    if (!hits) continue;
    if (hits === expanded.length && hits > 1) score *= 1.5;
    out.push({ doc: d, score });
  }
  return out.sort((a, b) => b.score - a.score);
}

export function cosine(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s; // vectors are pre-normalised
}

export function semanticSearch(index, parsed, qvec, vectors, threshold = 0.3, limit = 40) {
  const out = [];
  for (const d of index.docs) {
    const v = vectors.get(d.id);
    if (!v || !passesFilters(d, parsed)) continue;
    const score = cosine(qvec, v);
    if (score >= threshold) out.push({ doc: d, score });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

// Reciprocal rank fusion; docs found by both lists rise to the top.
export function fuse(lexical, semantic, k = 60) {
  const m = new Map();
  const add = (list, key) => list.forEach((r, i) => {
    const e = m.get(r.doc.id) || { doc: r.doc, score: 0, lex: false, sem: false };
    e.score += 1 / (k + i + 1);
    e[key] = true;
    m.set(r.doc.id, e);
  });
  add(lexical, 'lex');
  add(semantic, 'sem');
  return [...m.values()].sort((a, b) => b.score - a.score);
}

export function byRecency(list) {
  return [...list].sort((a, b) => (b.doc.created?.getTime() || 0) - (a.doc.created?.getTime() || 0));
}
