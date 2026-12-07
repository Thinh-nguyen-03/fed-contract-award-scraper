/* Federal contract award explorer. Plain JS, no build step. */
(() => {
'use strict';

const API = 'https://api.usaspending.gov/api/v2';
const STORE_STATE = 'awards.state.v1';
const STORE_VISIT = 'awards.visit.v1';
const PAGE = 50;

// Every field in the data files. type drives the filter control.
const FIELDS = [
  { k: 'signed', label: 'Award date', type: 'date', group: 'Dates' },
  { k: 'start', label: 'Start date', type: 'date', group: 'Dates' },
  { k: 'end', label: 'Current end date', type: 'date', group: 'Dates', future: true },
  { k: 'potential_end', label: 'Potential end date', type: 'date', group: 'Dates', future: true },
  { k: 'modified', label: 'Last modified', type: 'date', group: 'Dates' },
  { k: 'first_seen', label: 'First seen on this site', type: 'date', group: 'Dates' },

  { k: 'obligated', label: 'Obligated amount', type: 'money', group: 'Amounts' },
  { k: 'current', label: 'Current value', type: 'money', group: 'Amounts' },
  { k: 'potential', label: 'Potential value', type: 'money', group: 'Amounts' },
  { k: 'outlays', label: 'Outlays', type: 'money', group: 'Amounts' },

  { k: 'recipient', label: 'Recipient', type: 'cat', group: 'Recipient' },
  { k: 'parent', label: 'Parent company', type: 'cat', group: 'Recipient' },
  { k: 'rec_state', label: 'Recipient state', type: 'cat', group: 'Recipient' },
  { k: 'rec_city', label: 'Recipient city', type: 'cat', group: 'Recipient' },
  { k: 'rec_country', label: 'Recipient country', type: 'cat', group: 'Recipient' },
  { k: 'uei', label: 'Recipient UEI', type: 'text', group: 'Recipient' },

  { k: 'agency', label: 'Awarding agency', type: 'cat', group: 'Agency' },
  { k: 'subagency', label: 'Awarding sub-agency', type: 'cat', group: 'Agency' },
  { k: 'office', label: 'Awarding office', type: 'cat', group: 'Agency' },
  { k: 'funding_agency', label: 'Funding agency', type: 'cat', group: 'Agency' },
  { k: 'funding_subagency', label: 'Funding sub-agency', type: 'cat', group: 'Agency' },

  { k: 'naics', label: 'Industry (NAICS)', type: 'cat', group: 'What was bought', desc: 'naics_desc' },
  { k: 'psc', label: 'Product or service code', type: 'cat', group: 'What was bought', desc: 'psc_desc' },
  { k: 'description', label: 'Description', type: 'text', group: 'What was bought' },

  { k: 'type', label: 'Award type', type: 'cat', group: 'Contract' },
  { k: 'pricing', label: 'Pricing type', type: 'cat', group: 'Contract' },
  { k: 'set_aside', label: 'Set-aside', type: 'cat', group: 'Contract' },
  { k: 'competition', label: 'Competition', type: 'cat', group: 'Contract' },
  { k: 'offers', label: 'Offers received', type: 'number', group: 'Contract' },
  { k: 'piid', label: 'Award ID', type: 'text', group: 'Contract' },
  { k: 'parent_award', label: 'Parent contract (vehicle)', type: 'text', group: 'Contract' },
  { k: 'solicitation', label: 'Solicitation ID', type: 'text', group: 'Contract' },

  { k: 'pop_state', label: 'Performance state', type: 'cat', group: 'Place of performance' },
  { k: 'pop_city', label: 'Performance city', type: 'cat', group: 'Place of performance' },
  { k: 'pop_country', label: 'Performance country', type: 'cat', group: 'Place of performance' },
];
// Labels, headings and buttons are written in Title Case throughout.
const TC_SMALL = new Set('a an and as at by for in of on or the to with'.split(' '));
const tc = s => String(s).replace(/[A-Za-z][A-Za-z']*/g, (w, at) =>
  at > 0 && TC_SMALL.has(w.toLowerCase()) ? w.toLowerCase() : /^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w);
for (const f of FIELDS) { f.label = tc(f.label); f.group = tc(f.group); }
const FIELD = Object.fromEntries(FIELDS.map(f => [f.k, f]));
const SEARCH_KEYS = ['recipient', 'parent', 'piid', 'uei', 'description', 'agency', 'subagency',
  'office', 'naics', 'naics_desc', 'psc', 'psc_desc', 'pop_city', 'rec_city', 'parent_award', 'solicitation'];
const PRESETS = [['7d', 7, '7 Days'], ['30d', 30, '30 Days'], ['90d', 90, '90 Days'], ['1y', 365, '1 Year']];
const MONEY_QUICK = [['$10M+', 1e7], ['$100M+', 1e8], ['$1B+', 1e9]];

const $ = id => document.getElementById(id);
const el = {
  status: $('status'), refresh: $('refresh'), q: $('q'), sort: $('sort'), dir: $('dir'),
  chips: $('chips'), summary: $('summary'), results: $('results'), more: $('more'),
  filters: $('filters'), filtersBody: $('filters-body'), filtersOpen: $('filters-open'),
  filtersApply: $('filters-apply'), detail: $('detail'), detailBody: $('detail-body'),
  detailLink: $('detail-link'), scope: $('scope-note'),
};

let rows = [];
let byId = new Map();
let meta = null;
let view = [];
let shown = PAGE;
let liveNote = '';
let lastSeen = null;      // ISO timestamp of the previous visit
let optionLabels = {};    // field key -> Map(value -> description) for coded fields
const wide = matchMedia('(min-width: 900px)');

const state = loadState();

/* ---------- formatting ---------- */

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtInt = new Intl.NumberFormat('en-US');
const fmtUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const fmtDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const fmtStamp = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function money(n) {
  if (n == null || n === '') return '';
  const a = Math.abs(n), sign = n < 0 ? '-' : '';
  if (a >= 1e9) return `${sign}$${trim(a / 1e9)}B`;
  if (a >= 1e6) return `${sign}$${trim(a / 1e6)}M`;
  if (a >= 1e3) return `${sign}$${trim(a / 1e3)}K`;
  return `${sign}$${Math.round(a)}`;
}
function trim(x) { return x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1).replace(/\.0$/, '') : x.toFixed(2).replace(/\.?0+$/, ''); }
function day(s) {
  if (!s) return '';
  const d = new Date(String(s).slice(0, 10) + 'T00:00:00Z');
  return isNaN(d) ? String(s) : fmtDay.format(d);
}
function isoDay(d) { return d.toISOString().slice(0, 10); }
function daysFromToday(n) { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return isoDay(d); }
function parseMoney(text) {
  const m = String(text ?? '').trim().toLowerCase().replace(/[$,\s]/g, '').match(/^(-?\d*\.?\d+)(k|m|mm|b|bn)?$/);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, mm: 1e6, b: 1e9, bn: 1e9 }[m[2]] || 1;
  return parseFloat(m[1]) * mult;
}

/* ---------- letter case ----------
   USAspending stores most names and descriptions in capitals. For reading we
   show them in letter case and keep abbreviations as they are. Search and
   filtering still run on the original text. */

const KEEP_UPPER = new Set(('US USA IT AI II III IV VI VII VIII IX XI XII LLC LLP LP PLLC PC PA JV DBA NA SAIC CACI AECOM NASA USAF USMC USCG USDA '
  + 'USACE NAVSEA NAVAIR NAVFAC NAVSUP FEMA HVAC IDIQ SBIR STTR GNMA NOAA USGS USPS AFRL DARPA DISA DHA SOCOM NIST CISA TRICARE GSA BPA FY CLIN POP RFP RFQ').split(' '));
const SHORT_WORDS = new Set(('a an as at be by do go if in is me my no of on or so to up we the and for air new sea oil gas car bus law tax lab one two six ten all any not '
  + 'per via its our use van von del las los san bay sun sky red big key net web pro eco bio geo war aid age art job pay map kit set row run end top low mid non '
  + 'pre sub tri de la le el du da di al inc co ltd mfg st mt ft dr mr jr sr day fee out off old raw dry hot ice bed fit fix box bar buy tow dam pad pit gun jet '
  + 'ship boat fire fuel food unit test site road port camp fort base army navy see are was has had can may who how why you but her his get let put add due '
  + 'jan feb mar apr jun jul aug sep oct nov dec mon tue wed thu fri sat qtr yr ea lot').split(' '));
const SMALL = new Set('a an and as at by for in of on or the to with de la del'.split(' '));
const niceCache = new Map();

function nice(s) {
  if (typeof s !== 'string' || !s || /[a-z]/.test(s)) return s; // already in letter case
  let out = niceCache.get(s);
  if (out !== undefined) return out;
  let first = true;
  out = s.replace(/[A-Z0-9][A-Z0-9']*/g, (w, at) => {
    const isFirst = first || /[.:!?]\s+$/.test(s.slice(Math.max(0, at - 3), at)); first = false; // start of a sentence
    if (/\d/.test(w)) return w;                       // IDs, part numbers
    if (KEEP_UPPER.has(w) || w.length === 1) return w;
    const low = w.toLowerCase();
    if (!isFirst && SMALL.has(low)) return low;
    if (w.length <= 3 && !SHORT_WORDS.has(low)) return w; // most short tokens are abbreviations
    if (!/[AEIOUY]/.test(w)) return w;                 // no vowels: abbreviation
    if (/^MC[A-Z]{3,}$/.test(w)) return 'Mc' + w[2] + low.slice(3); // McKesson, McLean
    return w[0] + low.slice(1);
  });
  out = out.replace(/(\s)([a-z])([a-z]*)$/, (m, sp, c, rest) => sp + c.toUpperCase() + rest); // "Company, The"
  niceCache.set(s, out);
  return out;
}
// Fields whose values are free text or names (codes and IDs are left alone).
const NICE_KEYS = new Set(['recipient', 'parent', 'description', 'naics_desc', 'psc_desc', 'type', 'pricing', 'set_aside',
  'competition', 'office', 'pop_city', 'pop_country', 'rec_city', 'rec_country']);
const show = (r, k) => NICE_KEYS.has(k) ? nice(r[k]) : r[k];
const showValue = (k, v) => NICE_KEYS.has(k) ? nice(v) : v;
const SEP = '<span class="sep" aria-hidden="true"></span>';

/* ---------- state ---------- */

function loadState() {
  const base = { q: '', sort: 'signed', dir: 'desc', filters: {}, onlyNew: false };
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_STATE) || 'null');
    if (saved && typeof saved === 'object') {
      Object.assign(base, saved);
      if (!FIELD[base.sort]) base.sort = 'signed';
      for (const k of Object.keys(base.filters || {})) if (!FIELD[k]) delete base.filters[k];
    }
  } catch { /* ignore corrupt storage */ }
  base.filters = base.filters || {};
  return base;
}
function saveState() {
  try { localStorage.setItem(STORE_STATE, JSON.stringify(state)); } catch { /* storage full or blocked */ }
}
function trackVisit() {
  // "Last visit" only moves forward after an hour away, so reloading the page
  // does not wipe out the new-award highlights.
  const now = Date.now();
  let v = null;
  try { v = JSON.parse(localStorage.getItem(STORE_VISIT) || 'null'); } catch { /* ignore */ }
  if (!v || typeof v.current !== 'number') v = { previous: null, current: now };
  else if (now - v.current > 3600e3) v = { previous: v.current, current: now };
  else v.current = now; // still the same visit
  try { localStorage.setItem(STORE_VISIT, JSON.stringify(v)); } catch { /* ignore */ }
  lastSeen = v.previous ? new Date(v.previous).toISOString() : null;
}
const isNew = r => !!lastSeen && !!r.first_seen && r.first_seen > lastSeen;

/* ---------- data ---------- */

async function getJson(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

async function loadData(fresh) {
  const bust = fresh ? `?t=${Date.now()}` : '';
  const opts = fresh ? { cache: 'no-store' } : undefined;
  const newMeta = await getJson(`data/meta.json${bust || `?d=${isoDay(new Date())}`}`, opts);
  const version = encodeURIComponent(newMeta.updated || '');
  const next = new Map();
  let first = true;
  // Newest month first so there is something on screen quickly.
  for (const f of newMeta.files || []) {
    const blob = await getJson(`data/${f.file}?v=${version}`, opts);
    const cols = blob.columns;
    for (const arr of blob.rows) {
      const r = {};
      for (let i = 0; i < cols.length; i++) if (arr[i] != null) r[cols[i]] = arr[i];
      next.set(r.id, r);
    }
    if (first && !rows.length) { setRows(next, newMeta); first = false; }
  }
  setRows(next, newMeta);
}

function setRows(map, newMeta) {
  byId = new Map(map);
  rows = [...byId.values()];
  meta = newMeta;
  optionLabels = {};
  for (const f of FIELDS) {
    if (!f.desc) continue;
    const m = new Map();
    for (const r of rows) if (r[f.k] && r[f.desc] && !m.has(r[f.k])) m.set(r[f.k], r[f.desc]);
    optionLabels[f.k] = m;
  }
  if (meta) {
    el.scope.textContent = `Contracts (award types A–D) first signed in the last ${meta.window_days} days with at least ${money(meta.min_amount)} obligated, from USAspending.gov. Refreshed twice a day, at 8 AM and 5 PM Central.`;
  }
  renderStatus();
  apply();
}

function renderStatus() {
  if (!meta) return;
  const when = meta.updated ? fmtStamp.format(new Date(meta.updated)) : 'unknown';
  el.status.innerHTML = `<span>Data Updated ${esc(when)}</span>${liveNote ? `<span>${esc(liveNote)}</span>` : ''}`;
}

// Maps a row from /search/spending_by_award/ to the same shape as the stored data.
function fromSearch(x) {
  const rl = x['Recipient Location'] || {}, pp = x['Primary Place of Performance'] || {};
  const r = {
    id: x.generated_internal_id, piid: x['Award ID'], recipient: x['Recipient Name'], uei: x['Recipient UEI'],
    obligated: x['Award Amount'], outlays: x['Total Outlays'], signed: x['Base Obligation Date'],
    start: x['Start Date'], end: x['End Date'], modified: x['Last Modified Date'],
    agency: x['Awarding Agency'], subagency: x['Awarding Sub Agency'],
    funding_agency: x['Funding Agency'], funding_subagency: x['Funding Sub Agency'],
    type: x['Contract Award Type'], naics: x.NAICS?.code, naics_desc: x.NAICS?.description,
    psc: x.PSC?.code, psc_desc: x.PSC?.description,
    pop_state: pp.state_code, pop_city: pp.city_name, pop_country: pp.country_name,
    rec_state: rl.state_code, rec_city: rl.city_name, rec_country: rl.country_name,
    description: x.Description,
  };
  for (const k of Object.keys(r)) if (r[k] == null || r[k] === '') delete r[k];
  return r;
}

async function liveCheck() {
  // Ask USAspending directly for awards newer than the stored file.
  const since = new Date((meta?.newest_signed || isoDay(new Date())) + 'T00:00:00Z');
  since.setUTCDate(since.getUTCDate() - 5);
  const found = [];
  for (let page = 1; page <= 5; page++) {
    const body = {
      filters: {
        award_type_codes: ['A', 'B', 'C', 'D'],
        time_period: [{ start_date: isoDay(since), end_date: isoDay(new Date()), date_type: 'new_awards_only' }],
        award_amounts: [{ lower_bound: meta?.min_amount || 1e6 }],
      },
      fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Award Amount', 'Total Outlays', 'Description',
        'Contract Award Type', 'Start Date', 'End Date', 'Base Obligation Date', 'Last Modified Date',
        'Awarding Agency', 'Awarding Sub Agency', 'Funding Agency', 'Funding Sub Agency',
        'Recipient Location', 'Primary Place of Performance', 'NAICS', 'PSC'],
      limit: 100, page, sort: 'Base Obligation Date', order: 'desc',
    };
    const data = await getJson(`${API}/search/spending_by_award/`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const res = data.results || [];
    found.push(...res);
    if (res.length < 100) break;
  }
  let added = 0;
  const nowIso = new Date().toISOString();
  for (const x of found) {
    if (!x.generated_internal_id || byId.has(x.generated_internal_id)) continue;
    const r = fromSearch(x);
    r.first_seen = nowIso;
    r.live = true;
    byId.set(r.id, r);
    added++;
  }
  if (added) rows = [...byId.values()];
  return added;
}

async function refresh() {
  el.refresh.disabled = true;
  el.refresh.textContent = 'Refreshing…';
  liveNote = '';
  try {
    await loadData(true);
  } catch (err) {
    console.warn(err);
    el.status.textContent = 'Could not reload the stored data. Check your connection.';
  }
  try {
    const added = await liveCheck();
    liveNote = added
      ? `${added} Newer Award${added === 1 ? '' : 's'} Pulled Live From USAspending`
      : 'Nothing Newer on USAspending';
    if (added) apply();
  } catch (err) {
    console.warn('Live check failed', err);
    liveNote = 'Live Check Unavailable, Showing Stored Data';
  }
  renderStatus();
  el.refresh.disabled = false;
  el.refresh.textContent = 'Refresh';
}

/* ---------- filtering ---------- */

function dateRange(f) {
  if (!f) return [null, null];
  if (f.preset) {
    const n = (PRESETS.find(p => p[0] === f.preset) || [0, 0])[1];
    return f.future ? [daysFromToday(0), daysFromToday(n)] : [daysFromToday(-n), null];
  }
  return [f.from || null, f.to || null];
}

function compileFilters(skipKey) {
  const tests = [];
  for (const [k, f] of Object.entries(state.filters)) {
    if (k === skipKey || !FIELD[k]) continue;
    const type = FIELD[k].type;
    if (type === 'date') {
      const [from, to] = dateRange(f);
      if (!from && !to) continue;
      tests.push(r => { const v = r[k] && r[k].slice(0, 10); return !!v && (!from || v >= from) && (!to || v <= to); });
    } else if (type === 'money' || type === 'number') {
      const { min, max } = f;
      if (min == null && max == null) continue;
      tests.push(r => { const v = r[k]; return v != null && (min == null || v >= min) && (max == null || v <= max); });
    } else if (type === 'cat') {
      if (!f.in || !f.in.length) continue;
      const set = new Set(f.in);
      tests.push(r => set.has(r[k]));
    } else if (type === 'text') {
      const needle = (f.q || '').trim().toLowerCase();
      if (!needle) continue;
      tests.push(r => !!r[k] && r[k].toLowerCase().includes(needle));
    }
  }
  const terms = state.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    tests.push(r => {
      if (r._s === undefined) r._s = SEARCH_KEYS.map(k => r[k] || '').join(' ').toLowerCase();
      return terms.every(t => r._s.includes(t));
    });
  }
  if (state.onlyNew) tests.push(isNew);
  return r => { for (const t of tests) if (!t(r)) return false; return true; };
}

function sortRows(list) {
  const k = state.sort, sign = state.dir === 'asc' ? 1 : -1;
  const numeric = ['money', 'number'].includes(FIELD[k].type);
  list.sort((a, b) => {
    const x = a[k], y = b[k];
    if (x == null && y == null) return (b.obligated || 0) - (a.obligated || 0);
    if (x == null) return 1;   // empty values always last
    if (y == null) return -1;
    if (x === y) return (b.obligated || 0) - (a.obligated || 0);
    return (numeric ? x - y : (x < y ? -1 : 1)) * sign;
  });
}

function apply(keepPage) {
  const pass = compileFilters();
  view = rows.filter(pass);
  sortRows(view);
  if (!keepPage) shown = PAGE;
  saveState();
  renderChips();
  renderSummary();
  renderResults();
  refreshOpenLists();
  const n = activeCount();
  el.filtersOpen.textContent = n ? `Filters (${n})` : 'Filters';
  el.filtersApply.textContent = `Show ${fmtInt.format(view.length)} Result${view.length === 1 ? '' : 's'}`;
}

const activeKeys = () => Object.keys(state.filters).filter(k => describeFilter(k));
const activeCount = () => activeKeys().length + (state.onlyNew ? 1 : 0);

function describeFilter(k) {
  const f = state.filters[k], field = FIELD[k];
  if (!f || !field) return '';
  if (field.type === 'date') {
    if (f.preset) return `${field.future ? 'Next' : 'Last'} ${(PRESETS.find(p => p[0] === f.preset) || [])[2] || ''}`.replace('1 Year', 'Year');
    if (f.from && f.to) return `${day(f.from)} – ${day(f.to)}`;
    if (f.from) return `From ${day(f.from)}`;
    if (f.to) return `Until ${day(f.to)}`;
    return '';
  }
  if (field.type === 'money' || field.type === 'number') {
    const fmtNum = field.type === 'money' ? money : v => fmtInt.format(v);
    if (f.min != null && f.max != null) return `${fmtNum(f.min)} – ${fmtNum(f.max)}`;
    if (f.min != null) return `At Least ${fmtNum(f.min)}`;
    if (f.max != null) return `Up To ${fmtNum(f.max)}`;
    return '';
  }
  if (field.type === 'cat') {
    if (!f.in || !f.in.length) return '';
    return f.in.length === 1 ? showValue(k, f.in[0]) : `${showValue(k, f.in[0])} +${f.in.length - 1}`;
  }
  return (f.q || '').trim() ? `“${f.q.trim()}”` : '';
}

/* ---------- rendering: chips, summary, results ---------- */

function renderChips() {
  const parts = [];
  if (state.q.trim()) parts.push(chip('q', `Search: “${state.q.trim()}”`));
  if (state.onlyNew) parts.push(chip('new', 'New Since Last Visit'));
  for (const k of activeKeys()) parts.push(chip('f:' + k, `${FIELD[k].label}: ${describeFilter(k)}`));
  if (parts.length > 1) parts.push('<button class="link" data-chip="all" type="button">Clear All</button>');
  el.chips.innerHTML = parts.join('');
  el.chips.hidden = !parts.length;
}
const chip = (id, text) => `<button class="chip" data-chip="${esc(id)}" type="button" title="Remove filter"><span>${esc(text)}</span><span class="x" aria-hidden="true">×</span></button>`;

function renderSummary() {
  if (!rows.length) { el.summary.innerHTML = ''; return; }
  let total = 0, newest = '', fresh = 0;
  for (const r of view) {
    total += r.obligated || 0;
    if (r.signed && r.signed > newest) newest = r.signed;
    if (isNew(r)) fresh++;
  }
  const stat = (label, value) => `<div class="stat"><span class="label">${label}</span><span class="stat-value">${value}</span></div>`;
  el.summary.innerHTML = `<div class="stats">${stat(view.length === 1 ? 'Award' : 'Awards', fmtInt.format(view.length))}${stat('Obligated', money(total) || '$0')}${stat('Newest', newest ? day(newest) : '–')}</div>`
    + (fresh && !state.onlyNew ? `<button class="new-link" data-act="only-new" type="button"><span class="new-dot"></span>${fmtInt.format(fresh)} New Since Your Last Visit</button>` : '');
}

function renderResults() {
  if (!rows.length) return;
  const list = view.slice(0, shown);
  if (!list.length) {
    el.results.innerHTML = '<p class="empty">No awards match these filters.</p>';
  } else if (wide.matches) {
    el.results.innerHTML = tableHtml(list);
  } else {
    el.results.innerHTML = `<ul class="cards">${list.map(cardHtml).join('')}</ul>`;
  }
  const left = view.length - list.length;
  el.more.hidden = left <= 0;
  if (left > 0) el.more.textContent = `Show ${fmtInt.format(Math.min(left, PAGE * 2))} More (${fmtInt.format(left)} Left)`;
}

const period = r => r.start || r.end ? `${day(r.start) || '?'} – ${day(r.end) || '?'}` : '';
const agencyLine = r => esc(r.agency || '') + (r.subagency && r.subagency !== r.agency ? `${SEP}${esc(r.subagency)}` : '');
const newDot = r => isNew(r) ? '<span class="new-dot" title="New Since Your Last Visit"></span><span class="visually-hidden">New: </span>' : '';

const metaItem = (label, value) => value ? `<span class="meta-item"><span class="label">${label}</span><span>${value}</span></span>` : '';

function cardHtml(r) {
  return `<li><button class="card" data-id="${esc(r.id)}" type="button">
    <span class="card-top"><span class="card-recipient">${newDot(r)}${esc(show(r, 'recipient') || 'Unknown Recipient')}</span><span class="card-amount">${money(r.obligated)}</span></span>
    <span class="card-agency">${agencyLine(r)}</span>
    ${r.description ? `<span class="card-desc">${esc(show(r, 'description'))}</span>` : ''}
    <span class="card-meta">${metaItem('Awarded', day(r.signed))}${metaItem('Ends', day(r.end))}${r.potential && r.potential > (r.obligated || 0) * 1.01 ? metaItem('Potential', money(r.potential)) : ''}</span>
  </button></li>`;
}

const COLS = [
  ['signed', 'Awarded'], ['recipient', 'Recipient'], ['obligated', 'Obligated', 'num'], ['potential', 'Potential', 'num'],
  ['agency', 'Agency'], ['description', 'Description'], ['end', 'Period'],
];
function tableHtml(list) {
  const head = COLS.map(([k, label, cls]) => {
    const on = state.sort === k;
    return `<th class="c-${k} ${cls || ''}" aria-sort="${on ? (state.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" data-sort="${k}">${label}${on ? `<span class="arrow">${state.dir === 'asc' ? '↑' : '↓'}</span>` : ''}</button></th>`;
  }).join('');
  const body = list.map(r => `<tr data-id="${esc(r.id)}" tabindex="0">
    <td class="nowrap">${day(r.signed)}</td>
    <td class="t-recipient"><b>${newDot(r)}${esc(show(r, 'recipient') || 'Unknown')}</b>${r.parent && r.parent !== r.recipient ? `<small>${esc(show(r, 'parent'))}</small>` : ''}</td>
    <td class="num"><b>${money(r.obligated)}</b></td>
    <td class="num c-potential">${money(r.potential)}</td>
    <td class="t-agency">${esc(r.agency || '')}${r.subagency && r.subagency !== r.agency ? `<small>${esc(r.subagency)}</small>` : ''}</td>
    <td class="t-desc"><span>${esc(show(r, 'description') || '')}</span>${r.naics_desc ? `<small>${esc(show(r, 'naics_desc'))}</small>` : ''}</td>
    <td class="nowrap t-period c-end">${day(r.start)}<small>To ${day(r.end) || '?'}</small></td>
  </tr>`).join('');
  return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

/* ---------- filter panel ---------- */

function buildFilterPanel() {
  const groups = [];
  for (const f of FIELDS) {
    let g = groups.find(x => x.name === f.group);
    if (!g) groups.push(g = { name: f.group, fields: [] });
    g.fields.push(f);
  }
  el.filtersBody.innerHTML = `
    <label class="switch-row"><span>New Since My Last Visit</span><input type="checkbox" id="only-new" class="switch"></label>
    ${groups.map(g => `<section class="fgroup"><h3>${esc(g.name)}</h3><div class="fcard">${g.fields.map(f =>
      `<details class="f" data-k="${f.k}"><summary><span class="f-name">${esc(f.label)}</span><em></em><span class="chev" aria-hidden="true"></span></summary><div class="f-panel"><div class="f-body"></div><button class="link f-clear" type="button" data-clear>Clear</button></div></details>`).join('')}</div></section>`).join('')}`;
  syncPanel();
}

// Bring the panel in line with state (after chips are removed, on load, etc).
function syncPanel() {
  $('only-new').checked = state.onlyNew;
  $('only-new').closest('label').hidden = !lastSeen;
  for (const d of el.filtersBody.querySelectorAll('details.f')) {
    const k = d.dataset.k, text = describeFilter(k);
    d.classList.toggle('active', !!text);
    d.querySelector('summary em').textContent = text;
    if (d.open) fillControl(d);
  }
}

function fillControl(d) {
  const k = d.dataset.k, field = FIELD[k], f = state.filters[k] || {}, body = d.querySelector('.f-body');
  if (field.type === 'date') {
    const [from, to] = f.preset ? ['', ''] : [f.from || '', f.to || ''];
    body.innerHTML = `<div class="presets">${PRESETS.map(([p, , text]) =>
      `<button type="button" class="pill${f.preset === p ? ' on' : ''}" data-preset="${p}">${text}</button>`).join('')}</div>
      <div class="range"><label>From<input type="date" data-part="from" value="${esc(from)}"></label><label>To<input type="date" data-part="to" value="${esc(to)}"></label></div>`;
  } else if (field.type === 'money' || field.type === 'number') {
    const val = v => v == null ? '' : (field.type === 'money' ? money(v).replace('$', '') : v);
    body.innerHTML = `${field.type === 'money' ? `<div class="presets">${MONEY_QUICK.map(([t, v]) =>
      `<button type="button" class="pill${f.min === v && f.max == null ? ' on' : ''}" data-min="${v}">${t}</button>`).join('')}</div>` : ''}
      <div class="range"><label>Min<input type="text" inputmode="decimal" data-part="min" placeholder="${field.type === 'money' ? '5M' : ''}" value="${esc(val(f.min))}"></label><label>Max<input type="text" inputmode="decimal" data-part="max" placeholder="${field.type === 'money' ? '1B' : ''}" value="${esc(val(f.max))}"></label></div>`;
  } else if (field.type === 'text') {
    body.innerHTML = `<input type="search" data-part="q" placeholder="Contains…" value="${esc(f.q || '')}" aria-label="${esc(field.label)} contains">`;
  } else {
    if (!body.querySelector('.opt-search')) {
      body.innerHTML = `<input type="search" class="opt-search" placeholder="Search…" aria-label="Search options"><div class="opts"></div>`;
    }
    fillOptions(d);
  }
}

function fillOptions(d) {
  const k = d.dataset.k, body = d.querySelector('.f-body'), box = body.querySelector('.opts');
  if (!box) return;
  const selected = new Set(state.filters[k]?.in || []);
  const pass = compileFilters(k); // counts respect every other filter
  const counts = new Map();
  for (const r of rows) if (r[k] != null && pass(r)) counts.set(r[k], (counts.get(r[k]) || 0) + 1);
  for (const v of selected) if (!counts.has(v)) counts.set(v, 0);
  const labels = optionLabels[k];
  const needle = body.querySelector('.opt-search').value.trim().toLowerCase();
  let opts = [...counts.entries()];
  if (needle) opts = opts.filter(([v]) => v.toLowerCase().includes(needle) || (labels?.get(v) || '').toLowerCase().includes(needle));
  opts.sort((a, b) => (selected.has(b[0]) - selected.has(a[0])) || b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const LIMIT = 60;
  box.innerHTML = opts.slice(0, LIMIT).map(([v, n]) =>
    `<label class="check"><input type="checkbox" value="${esc(v)}"${selected.has(v) ? ' checked' : ''}> <span>${labels?.get(v) ? `<b>${esc(v)}</b> ${esc(nice(labels.get(v)))}` : esc(showValue(k, v))}</span><i>${fmtInt.format(n)}</i></label>`).join('')
    + (opts.length > LIMIT ? `<p class="hint">${fmtInt.format(opts.length - LIMIT)} more. Type to narrow.</p>` : '')
    + (!opts.length ? '<p class="hint">No matches.</p>' : '');
}

function refreshOpenLists() {
  for (const d of el.filtersBody.querySelectorAll('details.f')) {
    const text = describeFilter(d.dataset.k);
    d.classList.toggle('active', !!text);
    d.querySelector('summary em').textContent = text;
    // Leave the list alone while it is being used so it does not jump around.
    if (d.open && FIELD[d.dataset.k].type === 'cat' && !d.contains(document.activeElement)) fillOptions(d);
  }
}

function setFilter(k, value) {
  if (value == null) delete state.filters[k]; else state.filters[k] = value;
  apply();
}

let timer;
const later = fn => { clearTimeout(timer); timer = setTimeout(fn, 180); };

function wireFilterPanel() {
  const body = el.filtersBody;
  body.addEventListener('toggle', e => {
    const d = e.target;
    if (d.matches?.('details.f') && d.open) fillControl(d);
  }, true);

  body.addEventListener('click', e => {
    const clear = e.target.closest('[data-clear]');
    if (clear) { const d = clear.closest('details.f'); setFilter(d.dataset.k, null); fillControl(d); return; }
    const pill = e.target.closest('.pill');
    if (!pill) return;
    const d = pill.closest('details.f'), k = d.dataset.k, on = pill.classList.contains('on');
    if (pill.dataset.preset) setFilter(k, on ? null : { preset: pill.dataset.preset, future: !!FIELD[k].future });
    else setFilter(k, on ? null : { min: Number(pill.dataset.min) });
    fillControl(d);
  });

  body.addEventListener('change', e => {
    const t = e.target;
    if (t.id === 'only-new') { state.onlyNew = t.checked; apply(); return; }
    const d = t.closest('details.f');
    if (!d) return;
    const k = d.dataset.k, field = FIELD[k];
    if (t.type === 'checkbox') {
      const set = new Set(state.filters[k]?.in || []);
      t.checked ? set.add(t.value) : set.delete(t.value);
      setFilter(k, set.size ? { in: [...set] } : null);
    } else if (field.type === 'date' && t.dataset.part) {
      const from = d.querySelector('[data-part=from]').value, to = d.querySelector('[data-part=to]').value;
      setFilter(k, from || to ? { from, to } : null);
      d.querySelectorAll('.pill').forEach(p => p.classList.remove('on'));
    }
  });

  body.addEventListener('input', e => {
    const t = e.target, d = t.closest('details.f');
    if (!d) return;
    const k = d.dataset.k, field = FIELD[k];
    if (t.classList.contains('opt-search')) { later(() => fillOptions(d)); return; }
    if (field.type === 'text') { later(() => setFilter(k, t.value.trim() ? { q: t.value } : null)); return; }
    if (field.type === 'money' || field.type === 'number') {
      later(() => {
        const parse = field.type === 'money' ? parseMoney : v => (v.trim() === '' || isNaN(+v) ? null : +v);
        const min = parse(d.querySelector('[data-part=min]').value), max = parse(d.querySelector('[data-part=max]').value);
        setFilter(k, min == null && max == null ? null : { ...(min != null && { min }), ...(max != null && { max }) });
        d.querySelectorAll('.pill').forEach(p => p.classList.toggle('on', Number(p.dataset.min) === min && max == null));
      });
    }
  });
}

/* ---------- detail view ---------- */

const DETAIL_GROUPS = [
  ['Amounts', ['obligated', 'current', 'potential', 'outlays']],
  ['Dates', ['signed', 'start', 'end', 'potential_end', 'modified', 'first_seen']],
  ['Recipient', ['recipient', 'parent', 'uei', 'rec_city', 'rec_state', 'rec_country']],
  ['Agency', ['agency', 'subagency', 'office', 'funding_agency', 'funding_subagency']],
  ['What was bought', ['naics', 'psc']],
  ['Contract', ['type', 'pricing', 'set_aside', 'competition', 'offers', 'piid', 'parent_award', 'solicitation']],
  ['Place of performance', ['pop_city', 'pop_state', 'pop_country']],
];
const fmtFull = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function detailValue(r, k) {
  const field = FIELD[k], v = r[k];
  if (v == null || v === '') return '';
  if (field.type === 'money') return fmtFull.format(v);
  if (field.type === 'date') return day(v);
  if (field.type === 'number') return fmtInt.format(v);
  return String(showValue(k, v));
}

function openDetail(id, fromHistory) {
  const r = byId.get(id);
  if (!r) return;
  const sections = DETAIL_GROUPS.map(([name, keys]) => {
    const items = keys.map(k => {
      const text = detailValue(r, k);
      if (!text) return '';
      const canFilter = FIELD[k].type === 'cat';
      const desc = FIELD[k].desc && r[FIELD[k].desc] ? `${SEP}${esc(nice(r[FIELD[k].desc]))}` : '';
      return `<div class="kv"><dt>${esc(FIELD[k].label)}</dt><dd>${esc(text)}${desc}${canFilter ? ` <button class="link" type="button" data-filter="${k}" data-value="${esc(r[k])}">Filter</button>` : ''}</dd></div>`;
    }).join('');
    return items ? `<section><h3>${tc(name)}</h3><dl>${items}</dl></section>` : '';
  }).join('');
  el.detailBody.innerHTML = `
    <p class="d-agency">${agencyLine(r)}</p>
    <h2 id="detail-title">${esc(show(r, 'recipient') || 'Unknown Recipient')}</h2>
    ${isNew(r) ? '<p class="d-new"><span class="new-dot"></span>New Since Your Last Visit</p>' : ''}
    <div class="d-stats">${[['Obligated', r.obligated], ['Current Value', r.current], ['Potential Value', r.potential]].map(([l, v]) =>
      v == null ? '' : `<div class="stat"><span class="label">${l}</span><span class="stat-value">${money(v)}</span></div>`).join('')}</div>
    ${r.description ? `<section><h3>Description</h3><p class="d-desc" id="d-desc">${esc(show(r, 'description'))}</p></section>` : ''}
    ${r.live ? '<p class="hint">Pulled live from USAspending. Full detail arrives with the next scheduled update.</p>' : ''}
    ${sections}
    <div id="d-extra"><p class="hint">Loading more from USAspending…</p></div>`;
  el.detailLink.href = `https://www.usaspending.gov/award/${encodeURIComponent(r.id)}`;
  if (!el.detail.open) el.detail.showModal();
  el.detailBody.scrollTop = 0;
  if (!fromHistory) history.pushState({ overlay: 'detail', id }, '', '#award=' + encodeURIComponent(id));
  loadExtra(r);
}

// Labels for the long tail of fields that only the live award endpoint has.
const SKIP_KEYS = /(_hash|^id$|^slug$|has_agency_page|^generated_unique_award_id$|^category$|defc$)/;
const human = k => { const s = k.replace(/_description$/, '').replace(/^location_/, '').replace(/_/g, ' '); return tc(s); };

function flatten(obj, out, prefix) {
  for (const [k, v] of Object.entries(obj || {})) {
    if (v == null || v === '' || SKIP_KEYS.test(k)) continue;
    if (obj[k + '_description'] != null) continue; // prefer the readable version of a code
    const label = prefix ? `${prefix} ${human(k)}` : human(k);
    if (Array.isArray(v)) {
      if (!v.length) continue;
      if (typeof v[0] === 'object') {
        if (k === 'officers') out.push(['Top Executives', v.filter(o => o.name).map(o => `${o.name}${o.amount ? ` (${fmtUsd.format(o.amount)})` : ''}`).join('; ')]);
      } else out.push([label, v.join(', ')]);
    } else if (typeof v === 'object') {
      flatten(v, out, prefix);
    } else if (typeof v === 'boolean') {
      out.push([label, v ? 'Yes' : 'No']);
    } else {
      out.push([label, /amount|obligation|outlay|options$/.test(k) && typeof v === 'number' ? fmtFull.format(v) : String(v)]);
    }
  }
  return out;
}

async function loadExtra(r) {
  const box = () => (el.detail.open && el.detailLink.href.endsWith(encodeURIComponent(r.id)) ? $('d-extra') : null);
  try {
    const d = await getJson(`${API}/awards/${encodeURIComponent(r.id)}/`);
    const target = box();
    if (!target) return;
    if (d.description && d.description.length > (r.description || '').length && $('d-desc')) $('d-desc').textContent = nice(d.description);
    const groups = [
      ['Recipient details', flatten({ ...d.recipient?.location, business_categories: d.recipient?.business_categories, parent_recipient_uei: d.recipient?.parent_recipient_uei }, [])],
      ['Executive compensation', flatten(d.executive_details, [])],
      ['Place of performance details', flatten(d.place_of_performance, [])],
      ['Contract details', flatten(d.latest_transaction_contract_data, [])],
      ['Funding office', flatten({ funding_office: d.funding_agency?.office_agency_name }, [])],
      ['Sub-awards and accounts', flatten({ subaward_count: d.subaward_count, total_subaward_amount: d.total_subaward_amount, total_account_obligation: d.total_account_obligation, total_account_outlay: d.total_account_outlay }, [])],
    ].filter(g => g[1].length);
    target.innerHTML = groups.map(([name, items]) =>
      `<section><h3>${tc(name)}</h3><dl>${items.map(([k, v]) => `<div class="kv"><dt>${esc(k)}</dt><dd>${esc(nice(v))}</dd></div>`).join('')}</dl></section>`).join('');
  } catch (err) {
    const target = box();
    if (target) target.innerHTML = '<p class="hint">More detail could not be loaded from USAspending right now. Use the button above to open the full record.</p>';
  }
}

/* ---------- overlays and history ---------- */

function closeOverlays() {
  if (el.detail.open) el.detail.close();
  document.body.classList.remove('filters-open');
}
function openFilters() {
  document.body.classList.add('filters-open');
  history.pushState({ overlay: 'filters' }, '', '#filters');
}
function back() {
  if (history.state?.overlay) history.back(); else { closeOverlays(); history.replaceState(null, '', location.pathname + location.search); }
}

/* ---------- events ---------- */

function buildSort() {
  el.sort.innerHTML = FIELDS.map(f => `<option value="${f.k}">${esc(f.label)}</option>`).join('');
  syncSort();
}
function syncSort() {
  el.sort.value = state.sort;
  const type = FIELD[state.sort].type, asc = state.dir === 'asc';
  el.dir.textContent = type === 'date' ? (asc ? 'Oldest First' : 'Newest First')
    : type === 'money' || type === 'number' ? (asc ? 'Low to High' : 'High to Low') : (asc ? 'A to Z' : 'Z to A');
}

function wire() {
  el.q.value = state.q;
  el.q.addEventListener('input', () => later(() => { state.q = el.q.value; apply(); }));
  el.sort.addEventListener('change', () => {
    state.sort = el.sort.value;
    state.dir = FIELD[state.sort].type === 'cat' || FIELD[state.sort].type === 'text' ? 'asc' : 'desc';
    syncSort(); apply();
  });
  el.dir.addEventListener('click', () => { state.dir = state.dir === 'asc' ? 'desc' : 'asc'; syncSort(); apply(); });
  el.refresh.addEventListener('click', refresh);
  $('theme').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('awards.theme', next); } catch { /* ignore */ }
    syncThemeColor();
  });
  syncThemeColor();
  el.more.addEventListener('click', () => { shown += PAGE * 2; renderResults(); });

  el.chips.addEventListener('click', e => {
    const id = e.target.closest('[data-chip]')?.dataset.chip;
    if (!id) return;
    if (id === 'all') clearAll();
    else {
      if (id === 'q') { state.q = ''; el.q.value = ''; }
      else if (id === 'new') state.onlyNew = false;
      else delete state.filters[id.slice(2)];
      apply(); syncPanel();
    }
  });
  $('filters-clear').addEventListener('click', clearAll);
  el.summary.addEventListener('click', e => {
    if (e.target.closest('[data-act=only-new]')) { state.onlyNew = true; apply(); syncPanel(); }
  });

  el.results.addEventListener('click', e => {
    const sortBtn = e.target.closest('[data-sort]');
    if (sortBtn) {
      const k = sortBtn.dataset.sort;
      if (state.sort === k) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
      else { state.sort = k; state.dir = ['cat', 'text'].includes(FIELD[k].type) ? 'asc' : 'desc'; }
      syncSort(); apply();
      return;
    }
    const row = e.target.closest('[data-id]');
    if (row && !getSelection().toString()) openDetail(row.dataset.id);
  });
  el.results.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('tr[data-id]')) openDetail(e.target.dataset.id);
  });

  el.filtersOpen.addEventListener('click', openFilters);
  $('filters-close').addEventListener('click', back);
  el.filtersApply.addEventListener('click', back);

  $('detail-close').addEventListener('click', back);
  el.detail.addEventListener('cancel', e => { e.preventDefault(); back(); });
  el.detail.addEventListener('click', e => {
    if (e.target === el.detail) { back(); return; } // click on the backdrop
    const btn = e.target.closest('[data-filter]');
    if (btn) {
      state.filters[btn.dataset.filter] = { in: [btn.dataset.value] };
      back(); apply(); syncPanel();
      scrollTo({ top: 0 });
    }
  });

  addEventListener('popstate', e => {
    closeOverlays();
    if (e.state?.overlay === 'detail') openDetail(e.state.id, true);
    else if (e.state?.overlay === 'filters') document.body.classList.add('filters-open');
  });
  wide.addEventListener('change', () => { document.body.classList.remove('filters-open'); renderResults(); });
}

function syncThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim();
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', bg);
}

function clearAll() {
  state.q = ''; el.q.value = ''; state.filters = {}; state.onlyNew = false;
  apply(); syncPanel();
}

/* ---------- start ---------- */

async function start() {
  trackVisit();
  history.replaceState(null, '', location.pathname + location.search);
  buildSort();
  buildFilterPanel();
  wireFilterPanel();
  wire();
  try {
    await loadData(false);
    syncPanel();
  } catch (err) {
    console.error(err);
    el.status.textContent = 'Could not load award data.';
    el.results.innerHTML = '<p class="empty">The data files could not be loaded. If this site was just set up, the first scheduled update may not have run yet.</p>';
  }
}
start();
})();
