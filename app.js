/* Monsoon onset forecasts: forecast maps, skill charts, reliability diagrams, the probabilistic confusion matrix
   and the forecast explorer. */
'use strict';

const STYLE = {
  ee:     { color: '#00b894', marker: 'circle',   dash: '' },
  blend:  { color: '#f47230', marker: 'triangle', dash: '' },
  blend2: { color: '#6a4ce2', marker: 'diamond',  dash: '5 3' },
  final:  { color: '#257de0', marker: 'square',   dash: '' },
  test:   { color: '#c2255c', marker: 'diamond',  dash: '5 3' },
};
/* diverging: red = worse than the reference, grey = level, blue = better */
const DIV = ['#8f1a1b', '#dc3c3d', '#f3a7a7', '#efefef', '#9dc8f7', '#338ced', '#0e3d7e'];
/* colour-scale limits; the daily Brier skill scores are small (pooled 0.02), so its pooled maps get a narrower scale */
const CLIPS = { weekly: { date: 1, year: 0.5, all: 0.3 }, daily: { date: 1, year: 0.2, all: 0.08 } };
const CLIP = new Proxy({}, { get: (_, k) => CLIPS[S.meta.temporal][k] });
const COL_DONE = '#cfd2d7';
const INDIA = { lon0: 66.5, lon1: 98.5, lat0: 6.0, lat1: 38.5 };
const VIEW = INDIA;   // every data set on the same all-India view
const KX = Math.cos(22 * Math.PI / 180);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const $ = id => document.getElementById(id);
const S = {
  ds: null, meta: null, skill: null, rel: null, india: null,
  year: null, date: null, model: 'final', ref: 'blend', over: 'all', fc: null, fcKey: null, bsY: null,
  cellIndex: null, hover: -1, pinned: false, canvases: [],
};
const cache = { json: new Map(), fc: new Map() };
/* always ask the server whether a data file changed: a rebuilt data set next to a browser-cached
   older file of another shape gives wrong numbers without any error */
const FRESH = { cache: 'no-cache' };

/* ------------------------------------------------------------------ utils */

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function fmt(v, nd = 3) { return v == null || !isFinite(v) ? '–' : v.toFixed(nd); }
function fmtN(n) { return n == null ? '–' : n.toLocaleString('en-US'); }
function parseYmd(s) { return new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))); }
function dayLabel(d, withYear) { return d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + (withYear ? ' ' + d.getUTCFullYear() : ''); }
function onsetDate(year, offset) { return new Date(Date.UTC(year, 3, 30) + offset * 864e5); }
function initOffset(ymd) { return Math.round((parseYmd(ymd) - Date.UTC(+ymd.slice(0, 4), 3, 30)) / 864e5); }

async function getJson(path) {
  if (!cache.json.has(path)) {
    cache.json.set(path, fetch(path, FRESH).then(r => { if (!r.ok) throw new Error(path + ': ' + r.status); return r.json(); }));
  }
  return cache.json.get(path);
}

async function getForecast(ds, ymd) {
  const key = ds + '/' + ymd;
  if (!cache.fc.has(key)) {
    cache.fc.set(key, (async () => {
      const r = await fetch('data/' + ds + '/f/' + ymd + '.bin.gz', FRESH);
      if (!r.ok) throw new Error('forecast ' + key + ': ' + r.status);
      let buf = new Uint8Array(await r.arrayBuffer());
      if (buf[0] === 0x1f && buf[1] === 0x8b) {   // not already decoded by the server
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
        buf = new Uint8Array(await new Response(stream).arrayBuffer());
      }
      return buf;
    })());
  }
  return cache.fc.get(key);
}

function markerPath(kind, x, y, r) {
  if (kind === 'square') return `M${x - r},${y - r}h${2 * r}v${2 * r}h${-2 * r}z`;
  if (kind === 'triangle') return `M${x},${y - r * 1.2}L${x + r * 1.1},${y + r * 0.9}L${x - r * 1.1},${y + r * 0.9}z`;
  if (kind === 'diamond') return `M${x},${y - r * 1.3}L${x + r * 1.3},${y}L${x},${y + r * 1.3}L${x - r * 1.3},${y}z`;
  return `M${x - r},${y}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0z`;
}

function legendSwatch(key) {
  const st = STYLE[key];
  return `<svg width="30" height="12" aria-hidden="true"><line x1="1" y1="6" x2="29" y2="6" stroke="${st.color}" stroke-width="2" stroke-dasharray="${st.dash}"/>` +
    `<path d="${markerPath(st.marker, 15, 6, 3.6)}" fill="${st.color}" stroke="#fff" stroke-width="1"/></svg>`;
}

function niceTicks(lo, hi, n = 5) {
  const span = (hi - lo) || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
  const step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag;
  const t = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) t.push(+v.toFixed(10));
  return { t, step };
}
function tickFmt(step) { const nd = Math.max(0, Math.min(4, -Math.floor(Math.log10(step) + 1e-9))); return v => v.toFixed(nd); }

/* ---------------------------------------------------------------- tooltip */

const tip = $('tip');
function showTip(html, x, y) {
  tip.innerHTML = html; tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, x + 14)) + 'px';
  tip.style.top = Math.max(6, (y + h + 20 > window.innerHeight ? y - h - 12 : y + 14)) + 'px';
}
function hideTip() { tip.hidden = true; }

/* ------------------------------------------------------------- line chart */

/* opt: {cats, series:[{key,label,vals}], zero, zeroLabel, xTitle, tickEvery, tipHead(i), nd, vline, hover, W, H} */
function lineChart(el, opt) {
  const W = opt.W || 440, H = opt.H || 250, m = { l: 44, r: 12, t: 10, b: opt.xTitle ? 42 : 26 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b, n = opt.cats.length;
  let lo = Infinity, hi = -Infinity;
  for (const s of opt.series) for (const v of s.vals) if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!isFinite(lo)) { lo = 0; hi = 1; }
  if (opt.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
  if (opt.min0) lo = 0;
  const pad = (hi - lo || 0.1) * 0.08;
  const tk = niceTicks(opt.min0 ? 0 : lo - pad, hi + pad, 5);
  const y0 = Math.min(opt.min0 ? 0 : lo - pad, tk.t[0]), y1 = Math.max(hi + pad, tk.t[tk.t.length - 1]);
  const X = i => m.l + (n === 1 ? pw / 2 : pw * (i + 0.5) / n);
  const Y = v => m.t + ph * (1 - (v - y0) / (y1 - y0));
  const tf = tickFmt(tk.step);
  let g = '';
  for (const t of tk.t) g += `<line class="gridl" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${tf(t)}</text>`;
  g += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ph}" y2="${m.t + ph}"/>`;
  const every = opt.tickEvery || 1;
  opt.cats.forEach((c, i) => { if (c && (opt.lastTick ? (i === n - 1 || (i % every === 0 && n - 1 - i >= every)) : i % every === 0)) g += `<text x="${X(i)}" y="${m.t + ph + 15}" text-anchor="middle">${esc(c)}</text>`; });
  if (opt.xTitle) g += `<text x="${m.l + pw / 2}" y="${H - 6}" text-anchor="middle">${esc(opt.xTitle)}</text>`;
  if (opt.zero) {
    g += `<line class="zero" x1="${m.l}" x2="${W - m.r}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    if (opt.zeroLabel) g += `<text x="${W - m.r - 2}" y="${Y(0) - 4}" text-anchor="end">${esc(opt.zeroLabel)}</text>`;
  }
  if (opt.vline != null && opt.vline >= 0 && opt.vline < n) {
    g += `<line x1="${X(opt.vline)}" x2="${X(opt.vline)}" y1="${m.t}" y2="${m.t + ph}" stroke="#191919" stroke-width="1.5" stroke-dasharray="3 3"/>` +
      `<text x="${X(opt.vline) + (opt.vline > n * 0.7 ? -5 : 5)}" y="${m.t + 10}" text-anchor="${opt.vline > n * 0.7 ? 'end' : 'start'}" style="fill:#191919">observed</text>`;
  }
  const r = opt.markerR == null ? 3.6 : opt.markerR;
  for (const s of opt.series) {
    const st = STYLE[s.key];
    let d = '', pen = false, marks = '';
    s.vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(v).toFixed(1); pen = true;
      const alone = s.vals[i - 1] == null && s.vals[i + 1] == null;   // a point no line reaches
      if (r > 0 || alone || (opt.markLast && i === n - 1)) marks += `<path d="${markerPath(st.marker, X(i), Y(v), r || 3.6)}" fill="${st.color}" stroke="#fff" stroke-width="1"/>`;
    });
    g += `<path d="${d}" fill="none" stroke="${st.color}" stroke-width="2" stroke-linejoin="round" stroke-dasharray="${st.dash}"/>` + marks;
  }
  g += `<line class="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ph}" visibility="hidden"/>`;
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opt.aria || '')}">${g}</svg>`;
  if (opt.hover === false) return;
  const svg = el.firstChild, cross = svg.querySelector('.cross');
  svg.addEventListener('mousemove', ev => {
    const bb = svg.getBoundingClientRect(), x = (ev.clientX - bb.left) * W / bb.width;
    const i = Math.max(0, Math.min(n - 1, Math.floor((x - m.l) / pw * n)));
    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
    let html = `<b>${esc(opt.tipHead ? opt.tipHead(i) : opt.cats[i])}</b>`;
    for (const s of opt.series) {
      html += `<div class="row"><i style="background:${STYLE[s.key].color}"></i><span>${esc(s.label)}</span><span>${fmt(s.vals[i], opt.nd || 3)}</span></div>`;
    }
    if (opt.tipFoot) html += `<div class="sub">${esc(opt.tipFoot(i))}</div>`;
    showTip(html, ev.clientX, ev.clientY);
  });
  svg.addEventListener('mouseleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
}

/* ------------------------------------------------------ reliability chart */

function relChart(el, key, label, d, axMax) {
  const W = 300, H = 290, m = { l: 40, r: 10, t: 8, b: 40 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
  const st = STYLE[key];
  const X = v => m.l + pw * v / axMax, Y = v => m.t + ph * (1 - v / axMax);
  const tk = niceTicks(0, axMax, 4), tf = tickFmt(tk.step);
  let g = `<defs><clipPath id="clip-${el.id}"><rect x="${m.l}" y="${m.t}" width="${pw}" height="${ph}"/></clipPath></defs>`;
  const hmax = Math.max(1, ...d.hist.filter(h => h[0] < axMax).map(h => h[2]));
  let bars = '';
  for (const [a, b, c] of d.hist) {
    if (a >= axMax || !c) continue;
    const hgt = ph * c / hmax, x = X(a), w = Math.max(0.5, X(Math.min(b, axMax)) - x - (pw * (b - a) / axMax > 4 ? 1 : 0));
    bars += `<rect x="${x.toFixed(1)}" y="${(m.t + ph - hgt).toFixed(1)}" width="${w.toFixed(1)}" height="${hgt.toFixed(1)}" fill="${st.color}" opacity="0.22"/>`;
  }
  g += `<g clip-path="url(#clip-${el.id})">${bars}</g>`;
  for (const t of tk.t) {
    g += `<line class="gridl" x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${tf(t)}</text>` +
      `<text x="${X(t)}" y="${m.t + ph + 15}" text-anchor="middle">${tf(t)}</text>`;
  }
  g += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ph}" y2="${m.t + ph}"/><line class="axis" x1="${m.l}" x2="${m.l}" y1="${m.t}" y2="${m.t + ph}"/>`;
  g += `<line class="zero" x1="${X(0)}" y1="${Y(0)}" x2="${X(axMax)}" y2="${Y(axMax)}"/>`;
  g += `<text x="${m.l + pw / 2}" y="${H - 6}" text-anchor="middle">Forecast probability</text>`;
  g += `<text transform="translate(11 ${m.t + ph / 2}) rotate(-90)" text-anchor="middle">Observed frequency</text>`;
  const pts = d.cal.filter(p => p[0] != null && p[1] != null);
  g += `<g clip-path="url(#clip-${el.id})"><path d="${pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('')}" fill="none" stroke="${st.color}" stroke-width="2"/></g>`;
  pts.forEach((p, i) => {
    if (p[0] > axMax || p[1] > axMax) return;
    g += `<path d="${markerPath(st.marker, X(p[0]), Y(p[1]), 3.8)}" fill="${st.color}" stroke="#fff" stroke-width="1"/>` +
      `<circle class="hit" data-i="${i}" cx="${X(p[0])}" cy="${Y(p[1])}" r="11" fill="transparent"/>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Reliability diagram, ${esc(label)}">${g}</svg>`;
  el.querySelectorAll('.hit').forEach(c => {
    c.addEventListener('mousemove', ev => {
      const p = pts[+c.dataset.i];
      showTip(`<b>${esc(label)}</b><div class="row"><span>Forecast probability</span><span>${fmt(p[0], 4)}</span></div>` +
        `<div class="row"><span>Observed frequency</span><span>${fmt(p[1], 4)}</span></div><div class="sub">${fmtN(p[2])} forecast–bin pairs</div>`, ev.clientX, ev.clientY);
    });
    c.addEventListener('mouseleave', hideTip);
  });
}

function relAxisMax(models) {
  let mx = 0;
  for (const k in models) for (const p of models[k].cal) mx = Math.max(mx, p[0] || 0, p[1] || 0);
  if (mx > 0.6) return 1;
  const tk = niceTicks(0, mx * 1.08, 4);
  return tk.t[tk.t.length - 1] + (tk.t[tk.t.length - 1] < mx * 1.02 ? tk.step : 0);
}

/* ------------------------------------------------------------------ skill */

function windowName(label) {
  if (S.meta.temporal !== 'weekly') return label === 'Later' ? 'Later' : label;
  const mm = /^(\d+)–(\d+)$/.exec(label);
  return mm ? 'Week ' + (+mm[2] / 7) : 'Later';
}

function renderLegend() {
  $('legend').innerHTML = S.meta.models.map(mo => `<span>${legendSwatch(mo.key)}${esc(mo.label)}</span>`).join('') +
    `<span><svg width="30" height="12" aria-hidden="true"><line x1="1" y1="6" x2="29" y2="6" stroke="#8d929b" stroke-dasharray="4 3"/></svg>Static climatology (skill reference)</span>`;
}

/* the pooled table of a set of models: {reference, models: {key: {aggregate}}} */
function skillTableRows(reference, data, models) {
  let bRpss = null;
  for (const mo of models) { const v = data[mo.key].aggregate.rpss; if (v != null && (bRpss == null || v > bRpss)) bRpss = v; }
  let rows = `<tr><th>Model</th><th>BSS</th><th>RPSS</th><th>AUC</th><th>Forecasts scored</th></tr>`;
  rows += `<tr class="ref"><td>${esc(reference.label)} (reference)</td><td>0</td><td>0</td><td>${fmt(reference.auc, 3)}</td><td>${fmtN(reference.n)}</td></tr>`;
  for (const mo of models) {
    const a = data[mo.key].aggregate;
    rows += `<tr class="${a.rpss === bRpss ? 'best' : ''}"><td><span class="dot" style="background:${STYLE[mo.key].color}"></span>${esc(mo.label)}${mo.star ? '*' : ''}</td>` +
      `<td>${fmt(a.bss, 3)}</td><td>${fmt(a.rpss, 3)}</td><td>${fmt(a.auc, 3)}</td><td>${fmtN(a.n)}</td></tr>`;
  }
  return rows;
}

function renderSkill() {
  const sk = S.skill, models = S.meta.models;
  $('skillTable').innerHTML = skillTableRows(sk.reference, sk.models, models);
  $('skillStar').hidden = !models.some(mo => mo.star);
  $('skillDrop2020').hidden = S.meta.years.includes(2020);
  $('winNote').textContent = 'OnsetCast gives sharper, more skilful forecasts than the blended model for onsets in '
    + (S.meta.spatial === '2x2' ? 'week 1' : 'weeks 1 and 2') + ', and is on par with it for later onsets. Overall this makes OnsetCast’s forecasts more accurate.';

  // the years with an explanation in the matrix section (those OnsetCast is behind the blend in)
  const lost = Object.keys(WM_MARKS[S.ds] || {}).filter(k => /^[0-9]{4}$/.test(k));
  $('yearNote').hidden = !lost.length;
  $('yearNote').innerHTML = lost.length ? 'See the <a href="#weekmatrix">Probabilistic Confusion Matrix</a> section for why OnsetCast loses to the blended model in '
    + (lost.length > 1 ? lost.slice(0, -1).join(', ') + ' and ' : '') + lost[lost.length - 1] + '.' : '';

  const yrs = [];
  for (let y = sk.years[0]; y <= sk.years[sk.years.length - 1]; y++) yrs.push(y);
  const metrics = [['bss', 'Brier skill score', true], ['rpss', 'RPS skill score', true], ['auc', 'AUC', false]];
  $('skillYear').innerHTML = metrics.map((mt, i) => `<div class="card"><h4>${mt[1]} <small>↑ higher is better</small></h4><div id="sy${i}"></div></div>`).join('');
  $('skillWindow').innerHTML = metrics.map((mt, i) => `<div class="card"><h4>${mt[1]} <small>↑ higher is better</small></h4><div id="sw${i}"></div></div>`).join('');
  const wins = sk.models[models[0].key].windows;
  $('winTitle').textContent = S.meta.temporal === 'weekly'
    ? 'By the week the observed onset fell in' : 'By lead of the observed onset (days after the init date)';
  metrics.forEach((mt, i) => {
    lineChart($('sy' + i), {
      cats: yrs.map(y => y == null ? '' : String(y)), tickEvery: 4, lastTick: true, zero: mt[2], aria: mt[1] + ' by year',
      series: models.map(mo => ({ key: mo.key, label: mo.label, vals: yrs.map(y => { const p = y == null ? null : sk.models[mo.key].per_year[y]; return p ? p[mt[0]] : null; }) })),
      tipHead: j => yrs[j] == null ? '–' : String(yrs[j]),
      tipFoot: j => {
        const p = yrs[j] == null ? null : sk.models[models[0].key].per_year[yrs[j]];
        return p ? fmtN(p.n) + ' forecasts' : 'year not scored';
      },
    });
    lineChart($('sw' + i), {
      cats: wins.map(w => windowName(w.label)), zero: mt[2], aria: mt[1] + ' by onset window',
      xTitle: S.meta.temporal === 'weekly' ? '' : 'Observed onset, days after the init date',
      series: models.map(mo => ({ key: mo.key, label: mo.label, vals: sk.models[mo.key].windows.map(w => w[mt[0]]) })),
      tipHead: j => (S.meta.temporal === 'weekly' ? '' : 'Days ') + windowName(wins[j].label),
      tipFoot: j => fmtN(wins[j].n) + ' forecasts',
    });
  });
}

function renderReliability() {
  const models = S.meta.models, rel = S.rel;
  const ax = relAxisMax(rel.pooled);
  $('relPooled').innerHTML = models.map(mo => `<div class="card"><h4>${esc(mo.label)}</h4><div id="rp-${mo.key}"></div></div>`).join('');
  for (const mo of models) relChart($('rp-' + mo.key), mo.key, mo.label, rel.pooled[mo.key], ax);
}

/* ------------------------------------------------------ onset-week matrix */

function wmOptions() {
  const all = S.wm.years.map(String);
  const opts = [['all', all[0] + '–' + all[all.length - 1] + ', all years pooled']].concat(all.map(y => [y, y]));
  $('selWmYears').innerHTML = opts.map(o => `<option value="${o[0]}">${esc(o[1])}</option>`).join('');
  $('selWmYears').value = 'all';
  $('wmDaily').textContent = S.meta.temporal === 'daily' ? ' The daily probabilities are summed to weeks.' : '';
}

/* the years in which OnsetCast is behind the blend: the
   cells [row, column] (1-based) that show where it loses, and the line that explains them */
const WM_LATE = 'for onsets in weeks 3 and 4 it leaves more probability on “later” than the blended model (too late), and for week-3 onsets less on week 3 itself.';
const WM_MARKS = {
  daily_0p25: {
    only: 'the only years it is behind (2002, 2020, 2025)',
    2002: { cells: [[5, 5]], why: 'for onsets later than week 4 it leaves less probability on “later” than the blended model, so it calls the onset too early during the long wait.' },
    2020: { cells: [[3, 5], [4, 5], [3, 3]], why: WM_LATE },
    2025: { cells: [[3, 5], [4, 5], [3, 3]], why: WM_LATE },
  },
  weekly_0p25: {
    2002: { cells: [[5, 5]], why: 'for onsets later than week 4 it leaves less probability on “later” than the blended model, so it calls the onset too early during the long wait.' },
    2004: { cells: [[5, 5]], why: 'for onsets later than week 4 it leaves less probability on “later” than the blended model, so it calls the onset too early.' },
    2024: { cells: [[5, 5], [3, 3]], why: 'it is behind on the Brier score only (on RPS it is ahead): for onsets later than week 4 it leaves less probability on “later” than the blended model (too early), and for week-3 onsets slightly less on week 3 itself.' },
    2025: { cells: [[3, 5], [4, 5]], why: 'for onsets in weeks 3 and 4 it leaves more probability on “later” than the blended model (too late).' },
  },
};

function renderWeekMatrix() {
  const sel = $('selWmYears').value;
  const mark = (WM_MARKS[S.ds] || {})[sel] || null;
  const marked = (w, b) => !!mark && mark.cells.some(c => c[0] === w + 1 && c[1] === b + 1);
  $('wmMarks').hidden = !mark;
  $('wmMarks').textContent = mark ? 'Red squares: where OnsetCast loses to the blended model in ' + sel + (WM_MARKS[S.ds].only ? ', ' + WM_MARKS[S.ds].only : '') + '. In ' + sel + ' ' + mark.why + ' Compare the same cells in the blended model’s panel.' : '';
  const yis = S.wm.years.map((y, i) => [String(y), i]).filter(p => sel === 'all' || p[0] === sel).map(p => p[1]);
  const cols = ['Week 1', 'Week 2', 'Week 3', 'Week 4', 'Later'];
  const mats = [];
  for (const mo of S.meta.models) {
    const d = S.wm.models[mo.key];
    if (!d) continue;
    const nr = d.n[0].length, n = Array(nr).fill(0), sum = n.map(() => [0, 0, 0, 0, 0]);
    for (const yi of yis) for (let w = 0; w < nr; w++) { n[w] += d.n[yi][w]; for (let b = 0; b < 5; b++) sum[w][b] += d.sum[yi][w][b]; }
    if (n.some(v => v > 0)) mats.push({ mo, n, p: sum.map((r, w) => r.map(v => n[w] ? v / n[w] : NaN)) });
  }
  const vmax = Math.max(0.01, ...mats.flatMap(m => m.p.flat().filter(isFinite)));
  // the other years: how much probability each model puts on the observed week (the diagonal)
  const fin = mats.find(m => m.mo.key === 'final'), rest = mats.filter(m => m.mo.key !== 'final');
  let diagNote = '';
  if (!mark && fin && rest.length) {
    const onDiag = m => { let a = 0, t = 0; m.p.forEach((r, w) => { if (m.n[w]) { a += r[w] * m.n[w]; t += m.n[w]; } }); return a / t; };
    const f = onDiag(fin), others = rest.map(m => `${m.mo.label} ${onDiag(m).toFixed(3)}`).join(', ');
    const where = sel === 'all' ? 'Over all years' : 'In ' + sel;
    diagNote = rest.every(m => f > onDiag(m))
      ? `${where} OnsetCast puts more weight on the diagonal than the other models: on average ${f.toFixed(3)} of its probability falls in the observed week (${others}).`
      : `${where} OnsetCast does not put the most weight on the diagonal: on average ${f.toFixed(3)} of its probability falls in the observed week (${others}).`;
  }
  $('wmDiag').hidden = !diagNote;
  $('wmDiag').textContent = diagNote;
  const cell = (v, diag, red) => {
    if (!isFinite(v)) return '<td class="na">–</td>';
    const t = v / vmax, mix = (a, b) => Math.round(a + (b - a) * t);
    return `<td${red ? ' class="mark"' : diag ? ' class="diag"' : ''} style="background:rgb(${mix(247, 14)},${mix(250, 61)},${mix(255, 126)});color:${t > 0.5 ? '#fff' : '#191919'}">${v.toFixed(3)}</td>`;
  };
  $('wmGrid').innerHTML = mats.map(m => `<div class="card"><h4><span class="dot" style="background:${STYLE[m.mo.key].color}"></span>${esc(m.mo.label)}</h4>
    <table class="heat"><thead><tr><th>Observed onset in</th>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${
    m.p.map((r, w) => `<tr><th>${w < 4 ? 'Week ' + (w + 1) : 'Later'}<small>${fmtN(m.n[w])} forecasts</small></th>${r.map((v, b) => cell(v, b === w, m.mo.key === 'final' && marked(w, b))).join('')}</tr>`).join('')
    }</tbody></table></div>`).join('') || '<p class="note">No forecasts for this selection.</p>';
}

/* --------------------------------------------------------------- explorer */

async function getBin(path) {
  const r = await fetch(path, FRESH);
  if (!r.ok) throw new Error(path + ': ' + r.status);
  let buf = new Uint8Array(await r.arrayBuffer());
  if (buf[0] === 0x1f && buf[1] === 0x8b) {   // not already decoded by the server
    const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
    buf = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return buf;
}

function nWin() { return S.meta.n_bins - 2; }                 // 4 weeks or 28 days
function nCells() { return S.meta.lat.length; }
function srcIndex(key) { return key === 'clim' ? S.meta.models.length : S.meta.models.findIndex(mo => mo.key === key); }
function srcLabel(key) { return key === 'clim' ? 'Static climatology' : S.meta.models.find(mo => mo.key === key).label; }

function rawProb(m, c, b) {
  const v = S.fc[(m * nCells() + c) * S.meta.n_bins + b];
  return v === 255 ? null : (v / 254) * (v / 254);
}
/* Brier score of source k (models, then the climatology) at cell c for the loaded init date */
function bsDate(k, c) {
  const o = S.meta.models.length * nCells() * S.meta.n_bins + 2 * (k * nCells() + c);
  const v = S.fc[o] | (S.fc[o + 1] << 8);
  return v === 65535 ? null : v / 65534 * 2;
}
/* mean Brier score of source k at cell c over one year (yi) or all years (yi < 0: the
   leave-one-year-out years, without the extra years) */
function bsPooled(k, c, yi) {
  const Y = S.meta.years.length, C = nCells(), xs = S.meta.extra_years || [];
  let sum = 0, n = 0;
  for (let y = (yi < 0 ? 0 : yi); y < (yi < 0 ? Y : yi + 1); y++) {
    if (yi < 0 && xs.includes(S.meta.years[y])) continue;
    sum += S.bsY.sum[(k * Y + y) * C + c]; n += S.bsY.cnt[(k * Y + y) * C + c];
  }
  return n ? sum / n : null;
}
function cellBss(c) {
  const k = srcIndex(S.model), r = srcIndex(S.ref);
  let a, b;
  if (S.over === 'date') { a = bsDate(k, c); b = bsDate(r, c); }
  else { const yi = S.over === 'year' ? S.meta.years.indexOf(+S.year) : -1; a = bsPooled(k, c, yi); b = bsPooled(r, c, yi); }
  if (a == null || b == null) return null;
  if (b < 1e-9) return a < 1e-9 ? 0 : -Infinity;
  return 1 - a / b;
}
function leadOf(c) {   // days from the init date to the observed onset; null = no record
  const o = S.meta.onset[S.year][c];
  return o < 0 ? null : o - initOffset(S.date);
}
function divColor(v, clip) {
  const x = (Math.max(-clip, Math.min(clip, v)) / clip + 1) / 2 * (DIV.length - 1);
  const i = Math.min(DIV.length - 2, Math.floor(x)), f = x - i, a = DIV[i], b = DIV[i + 1];
  const ch = k => Math.round(parseInt(a.slice(k, k + 2), 16) * (1 - f) + parseInt(b.slice(k, k + 2), 16) * f);
  return `rgb(${ch(1)},${ch(3)},${ch(5)})`;
}

function mapTitle() {
  const over = S.over === 'date' ? 'the forecast of ' + dayLabel(parseYmd(S.date), true)
    : S.over === 'year' ? 'all init dates of ' + S.year
      : 'all init dates of ' + ((S.meta.extra_years || []).length ? 'the leave-one-year-out years' : 'all years');
  $('mapTitle').textContent = `Brier skill score of ${srcLabel(S.model)} against ${srcLabel(S.ref).replace(/^S/, 's')}, ${over}`;
  const clip = CLIP[S.over];
  $('rampLo').textContent = '≤ −' + clip; $('rampHi').textContent = '≥ +' + clip;
  $('keyDone').hidden = S.over !== 'date';
}

function buildExplorer() {
  const me = S.meta;
  if (!me.years.includes(+S.year)) S.year = String(me.years[0]);
  $('selYear').max = me.years.length - 1;   // the slider holds the index: the scored years have gaps
  $('selYear').value = me.years.indexOf(+S.year);
  $('outYear').textContent = S.year;
  const keys = me.models.map(mo => mo.key);
  if (!keys.includes(S.model)) S.model = 'final';
  if (S.ref !== 'clim' && !keys.includes(S.ref)) S.ref = 'clim';
  $('selModel').innerHTML = me.models.map(mo => `<option value="${mo.key}">${esc(mo.label)}</option>`).join('');
  $('selModel').value = S.model;
  fillRefs();
  $('selOver').value = S.over;
  $('ramp').style.background = `linear-gradient(to right, ${DIV.join(',')})`;
  S.canvases = [$('map')];
  S.cellIndex = new Map();
  me.lat.forEach((la, c) => S.cellIndex.set(Math.round(la / me.cell_deg) + '_' + Math.round(me.lon[c] / me.cell_deg), c));
  fillDates();
}

function fillRefs() {
  const opts = [['clim', 'Static climatology']].concat(S.meta.models.filter(mo => mo.key !== S.model).map(mo => [mo.key, mo.label]));
  if (!opts.some(o => o[0] === S.ref)) S.ref = 'clim';
  $('selRef').innerHTML = opts.map(o => `<option value="${o[0]}">${esc(o[1])}</option>`).join('');
  $('selRef').value = S.ref;
}

function showDate() {
  $('selDate').value = S.meta.dates[S.year].indexOf(S.date);
  $('outDate').textContent = dayLabel(parseYmd(S.date));
}

function fillDates() {
  const ds = S.meta.dates[S.year];
  if (!ds.includes(S.date)) {
    // keep the same day of the season when the year changes, else the first init date
    const want = S.date ? S.date.slice(4) : '0501';
    S.date = ds.reduce((best, d) => Math.abs(+d.slice(4) - +want) < Math.abs(+best.slice(4) - +want) ? d : best, ds[0]);
  }
  $('selDate').max = ds.length - 1;
  showDate();
  const mk = S.meta.mok[S.year];
  $('mokInfo').textContent = (mk ? 'Onset over Kerala in ' + S.year + ': ' + dayLabel(parseYmd(mk)) : '') +
    ((S.meta.extra_years || []).includes(+S.year) ? ' · outside the leave-one-year-out years' : '');
  loadForecast();
}

async function loadForecast() {
  const key = S.ds + '/' + S.date;
  S.fcKey = key;
  $('mapStatus').textContent = 'Loading forecasts…';
  try {
    const buf = await getForecast(S.ds, S.date);
    if (S.fcKey !== key) return;
    S.fc = buf;
    $('mapStatus').textContent = '';
    drawMaps();
    if (S.wantCell != null) {   // a cell named in the link: open its window, pinned
      const c = S.wantCell, bb = $('map').getBoundingClientRect();
      S.wantCell = null;
      if (c >= 0 && c < nCells()) {
        setHover(c, { clientX: bb.left + PX(S.meta.lon[c], bb.width), clientY: bb.top + PY(S.meta.lat[c], bb.height) });
        S.pinned = true; $('cellWin').classList.add('pinned');
      }
    } else if (S.hover >= 0) renderCellWin();
    saveLink();
  } catch (e) {
    if (S.fcKey === key) $('mapStatus').textContent = 'Could not load the forecasts of this init date (' + e.message + ').';
  }
}

function sizeCanvas(cv) {
  const w = cv.clientWidth, h = Math.round(w * (VIEW.lat1 - VIEW.lat0) / ((VIEW.lon1 - VIEW.lon0) * KX));
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.height = h + 'px';
  }
  return { w, h, dpr };
}
const PX = (lon, w) => (lon - VIEW.lon0) / (VIEW.lon1 - VIEW.lon0) * w;
const PY = (lat, h) => (VIEW.lat1 - lat) / (VIEW.lat1 - VIEW.lat0) * h;

/* a pale tint around the country and the land itself, under the cells */
function mapBase(ctx, w, h) {
  ctx.fillStyle = '#e9f1f9'; ctx.fillRect(0, 0, w, h);
  if (!S.india) return;
  ctx.fillStyle = '#fdfdfb';
  for (const ring of S.india) {
    ctx.beginPath();
    ring.forEach((pt, i) => i ? ctx.lineTo(PX(pt[0], w), PY(pt[1], h)) : ctx.moveTo(PX(pt[0], w), PY(pt[1], h)));
    ctx.closePath(); ctx.fill();
  }
}

function cellAt(cv, ev) {
  const bb = cv.getBoundingClientRect();
  const lon = VIEW.lon0 + (ev.clientX - bb.left) / bb.width * (VIEW.lon1 - VIEW.lon0);
  const lat = VIEW.lat1 - (ev.clientY - bb.top) / bb.height * (VIEW.lat1 - VIEW.lat0);
  const d = S.meta.cell_deg, c = S.cellIndex.get(Math.round(lat / d) + '_' + Math.round(lon / d));
  return c == null ? -1 : c;
}

function drawMaps() {
  if (!S.fc || !S.bsY) return;
  mapTitle();
  const me = S.meta, d = me.cell_deg, nc = nCells(), clip = CLIP[S.over], cv = $('map');
  const { w, h, dpr } = sizeCanvas(cv), ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h); mapBase(ctx, w, h);
  const cw = PX(VIEW.lon0 + d, w), chh = PY(VIEW.lat1 - d, h), gap = d >= 1 ? 1 : 0;
  for (let c = 0; c < nc; c++) {
    const x = PX(me.lon[c] - d / 2, w), y = PY(me.lat[c] + d / 2, h);
    let col = null;
    if (S.over === 'date') { const lead = leadOf(c); if (lead != null && lead <= 0) col = COL_DONE; }
    if (col == null) { const v = cellBss(c); if (v != null) col = divColor(v, clip); }
    if (col == null) {
      ctx.fillStyle = '#f7f7f8'; ctx.fillRect(x, y, cw + 0.5 - gap, chh + 0.5 - gap);
      ctx.strokeStyle = '#d9dbe0'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, y + chh - gap); ctx.lineTo(x + cw - gap, y); ctx.stroke();
      continue;
    }
    ctx.fillStyle = col; ctx.fillRect(x, y, cw + 0.5 - gap, chh + 0.5 - gap);
  }
  if (S.india) {
    ctx.strokeStyle = '#4a4d52'; ctx.lineWidth = 1.2; ctx.lineJoin = 'round';
    for (const ring of S.india) {
      ctx.beginPath();
      ring.forEach((pt, i) => i ? ctx.lineTo(PX(pt[0], w), PY(pt[1], h)) : ctx.moveTo(PX(pt[0], w), PY(pt[1], h)));
      ctx.stroke();
    }
  }
  if (S.hover >= 0) {
    const x = PX(me.lon[S.hover] - d / 2, w), y = PY(me.lat[S.hover] + d / 2, h);
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3.5; ctx.strokeRect(x - 1.5, y - 1.5, cw + 3, chh + 3);
    ctx.strokeStyle = '#191919'; ctx.lineWidth = 1.5; ctx.strokeRect(x - 1.5, y - 1.5, cw + 3, chh + 3);
  }
}

function setHover(c, ev) {
  const win = $('cellWin');
  if (c === S.hover && c < 0) return;
  const changed = c !== S.hover;
  S.hover = c;
  if (changed) drawMaps();
  if (c < 0) { win.hidden = true; return; }
  if (changed) renderCellWin();
  win.hidden = false;
  if (ev) {
    const w = win.offsetWidth, h = win.offsetHeight;
    let x = ev.clientX + 18, y = ev.clientY + 18;
    if (x + w > window.innerWidth - 8) x = ev.clientX - w - 18;
    if (y + h > window.innerHeight - 8) y = Math.max(8, window.innerHeight - h - 8);
    win.style.left = Math.max(8, x) + 'px'; win.style.top = y + 'px';
  }
}

function renderCellWin() {
  const me = S.meta, c = S.hover, win = $('cellWin');
  if (c < 0 || !S.fc) return;
  const lead = leadOf(c), o = me.onset[S.year][c], W = nWin(), weekly = me.temporal === 'weekly';
  let obs;
  if (o < 0) obs = 'No onset on record for ' + S.year + '.';
  else {
    const od = dayLabel(onsetDate(+S.year, o));
    if (lead <= 0) obs = `Observed onset ${od}: ${lead === 0 ? 'on' : (-lead) + ' day' + (lead === -1 ? '' : 's') + ' before'} this init date (not scored).`;
    else obs = `Observed onset ${od}: ${lead} day${lead === 1 ? '' : 's'} after this init date (${lead > 28 ? 'later than 28 days' : 'week ' + Math.ceil(lead / 7)}).`;
  }
  // weekly: weeks 1-4 and "Later"; daily: days 1-28 and "Later", one line through all of them
  const cats = [];
  for (let b = 1; b <= W; b++) cats.push(weekly ? 'Week ' + b : String(b));
  cats.push('Later');
  const series = me.models.map((mo, mi) => {
    const vals = [];
    for (let b = 1; b <= W; b++) vals.push(rawProb(mi, c, b));
    vals.push(rawProb(mi, c, W + 1));
    return { key: mo.key, label: mo.label, vals };
  });
  let vline = null;
  if (lead != null && lead > 0) vline = lead > 28 ? cats.length - 1 : (weekly ? Math.ceil(lead / 7) - 1 : lead - 1);
  const v = cellBss(c);
  const onMap = `<p>On the map: ${v == null ? 'no value' : 'BSS ' + (isFinite(v) ? fmt(v, 2) : 'below −' + CLIP[S.over])}.</p>`;
  const la = me.lat[c], lo = me.lon[c], nd = me.cell_deg < 1 ? 2 : 0;
  win.classList.toggle('daily', !weekly);
  win.innerHTML = `<h5>${la.toFixed(nd)}°N, ${lo.toFixed(nd)}°E · init ${dayLabel(parseYmd(S.date), true)}</h5><p>${esc(obs)}</p>` +
    `<div id="cellChart"></div>${onMap}`;
  lineChart($('cellChart'), {
    cats, series, vline, hover: false, min0: true, W: weekly ? 340 : 400, H: 190, markerR: weekly ? 3.6 : 0,
    tickEvery: weekly ? 1 : 3, lastTick: true, markLast: true, xTitle: weekly ? '' : 'Onset day after the init date (probability per day), and later than 28 days',
    aria: 'Forecast probabilities of the models at this cell',
  });
}

/* ---------------------------------------------------------- forecast maps */

/* One question per map: how likely is it that the rains set in within the next few weeks?
   The first map shows where they did (the same colour scale, 0 or 1). */
const PLACES = [
  ['Nagpur', 21.15, 79.09], ['Bhopal', 23.26, 77.41], ['Hyderabad', 17.39, 78.49], ['Bengaluru', 12.97, 77.59],
  ['Pune', 18.52, 73.86], ['Mumbai', 19.08, 72.88], ['Ahmedabad', 23.02, 72.57], ['Kolkata', 22.57, 88.36],
  ['Patna', 25.59, 85.14], ['Lucknow', 26.85, 80.95], ['Jaipur', 26.91, 75.79], ['Delhi', 28.61, 77.21],
  ['Thiruvananthapuram', 8.52, 76.94],
];
/* five seasons of different kinds, not all the years */
const VZ_YEARS = [
  [2013, 'a quick, steady advance', 'The rains reached Kerala on time and moved north quickly and steadily.'],
  [2023, 'a late start, then a fast sweep', 'The rains reached Kerala a week late, then covered the south and the north almost together.'],
  [2009, 'an early start, then a long stall', 'The rains reached Kerala early, then stalled for weeks: a drought year.'],
  [2021, 'quick in the south, a long wait in the north', 'The rains covered the south and the centre quickly, then kept the north waiting into July.'],
  [2025, 'the earliest start, then a pause', 'The earliest start in the record, then a pause before the advance resumed. OnsetCast is slightly behind the blended model in this year.'],
];
const V = { year: '2009', date: null, h: 2, cell: -1, place: 'Nagpur', lat: 21.15, lon: 79.09, fc: null, key: null, timer: null };

function seqColor(t) {   // 0 = almost white, 1 = dark blue
  const mix = (a, b) => Math.round(a + (b - a) * t);
  return `rgb(${mix(247, 14)},${mix(250, 61)},${mix(255, 126)})`;
}
function vzWeeks() { return V.h + ' week' + (V.h > 1 ? 's' : ''); }
function vzPct(p) { return p == null ? '–' : p < 0.005 ? 'under 1%' : Math.round(p * 100) + '%'; }
/* probability of model m at cell c that the onset falls within the next V.h weeks */
function vzWithin(m, c) {
  const o = (m * nCells() + c) * S.meta.n_bins, nb = V.h * (S.meta.temporal === 'weekly' ? 1 : 7);
  let p = 0;
  for (let b = 1; b <= nb; b++) { const v = V.fc[o + b]; if (v === 255) return null; p += (v / 254) * (v / 254); }
  return Math.min(1, p);
}
function vzLead(c) { const o = S.meta.onset[V.year][c]; return o < 0 ? null : o - initOffset(V.date); }
function nearestCell(lat, lon) {
  const me = S.meta, lim = me.cell_deg * 0.75;
  let best = -1, bd = Infinity;
  for (let c = 0; c < me.lat.length; c++) {
    const dy = Math.abs(me.lat[c] - lat), dx = Math.abs(me.lon[c] - lon);
    if (dy <= lim && dx <= lim && dx + dy < bd) { bd = dx + dy; best = c; }
  }
  return best;
}

function vzPlaces() {
  const here = PLACES.filter(p => nearestCell(p[1], p[2]) >= 0);
  if (V.place && !here.some(p => p[0] === V.place)) V.place = null;
  V.cell = nearestCell(V.lat, V.lon);
  if (V.cell < 0 && here.length) { V.place = here[0][0]; V.lat = here[0][1]; V.lon = here[0][2]; V.cell = nearestCell(V.lat, V.lon); }
  const nd = S.meta.cell_deg < 1 ? 2 : 0;
  $('vzPlace').innerHTML = here.map(p => `<option value="${p[0]}">${p[0]}</option>`).join('') +
    (V.place || V.cell < 0 ? '' : `<option value="">${S.meta.lat[V.cell].toFixed(nd)}°N, ${S.meta.lon[V.cell].toFixed(nd)}°E (picked on the map)</option>`);
  $('vzPlace').value = V.place || '';
}

function buildViz() {
  const me = S.meta;
  vzStop();
  const yrs = VZ_YEARS.filter(y => me.years.includes(y[0]));
  if (!yrs.some(y => String(y[0]) === V.year)) V.year = String(yrs[0][0]);
  $('vzYear').innerHTML = yrs.map(y => `<option value="${y[0]}">${y[0]}: ${y[1]}</option>`).join('');
  $('vzYear').value = V.year;
  $('vzH').value = V.h;
  vzPlaces();
  $('vzRamp').style.background = `linear-gradient(to right, ${seqColor(0)}, ${seqColor(1)})`;
  const cards = [['obs', 'What happened', '#191919']].concat(me.models.map(mo => [mo.key, mo.label, STYLE[mo.key].color]));
  $('vzMaps').innerHTML = cards.map(k => `<div class="mapcard"><h4><span class="dot" style="background:${k[2]}"></span>${esc(k[1])}</h4><canvas id="vzc-${k[0]}"></canvas></div>`).join('');
  for (const k of cards) {
    const cv = $('vzc-' + k[0]);
    cv.addEventListener('mousemove', ev => vzTip(cellAt(cv, ev), ev));
    cv.addEventListener('mouseleave', hideTip);
    cv.addEventListener('click', ev => {
      const c = cellAt(cv, ev);
      if (c < 0) return;
      V.cell = c; V.place = null; V.lat = me.lat[c]; V.lon = me.lon[c];
      vzPlaces(); vzDraw(); vzSay();
    });
  }
  vzTexts();
  vzDates();
}

function vzTexts() {
  $('vzH1').textContent = vzWeeks(); $('vzH2').textContent = vzWeeks(); $('vzH3').textContent = vzWeeks();
}
function vzShowDate() {
  $('vzDate').value = S.meta.dates[V.year].indexOf(V.date);
  $('vzOutDate').textContent = dayLabel(parseYmd(V.date), true);
}
function vzDates() {
  const ds = S.meta.dates[V.year], kind = VZ_YEARS.find(y => String(y[0]) === V.year), mk = S.meta.mok[V.year];
  $('vzKind').textContent = V.year + ': ' + kind[2] + (mk ? ' Onset over Kerala: ' + dayLabel(parseYmd(mk)) + '.' : '');
  if (!ds.includes(V.date)) {   // the same day of the season in another year, else 28 May
    const want = V.date ? V.date.slice(4) : '0528';
    V.date = ds.reduce((best, d) => Math.abs(+d.slice(4) - +want) < Math.abs(+best.slice(4) - +want) ? d : best, ds[0]);
  }
  $('vzDate').max = ds.length - 1;
  vzShowDate();
  return vzLoad();
}
async function vzLoad() {
  const key = S.ds + '/' + V.date;
  V.key = key;
  try {
    const buf = await getForecast(S.ds, V.date);
    if (V.key !== key) return;
    V.fc = buf;
    $('vzStatus').textContent = '';
    vzDraw(); vzSay();
  } catch (e) {
    if (V.key === key) $('vzStatus').textContent = 'Could not load the forecasts of this date (' + e.message + ').';
  }
}

function vzDraw() {
  if (!V.fc || V.key !== S.ds + '/' + V.date) return;
  const me = S.meta, d = me.cell_deg, nc = nCells(), gap = d >= 1 ? 1 : 0, days = V.h * 7;
  const leads = new Array(nc);
  for (let c = 0; c < nc; c++) leads[c] = vzLead(c);
  ['obs'].concat(me.models.map(mo => mo.key)).forEach((k, i) => {
    const cv = $('vzc-' + k);
    if (!cv) return;
    const { w, h, dpr } = sizeCanvas(cv), ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h); mapBase(ctx, w, h);
    const cw = PX(VIEW.lon0 + d, w), chh = PY(VIEW.lat1 - d, h);
    for (let c = 0; c < nc; c++) {
      const x = PX(me.lon[c] - d / 2, w), y = PY(me.lat[c] + d / 2, h), lead = leads[c];
      let col = null;
      if (lead != null && lead <= 0) col = COL_DONE;                    // the rains are already here
      else if (i === 0) { if (lead != null) col = seqColor(lead <= days ? 1 : 0); }
      else { const p = vzWithin(i - 1, c); if (p != null) col = seqColor(p); }
      if (col == null) {
        ctx.fillStyle = '#f7f7f8'; ctx.fillRect(x, y, cw + 0.5 - gap, chh + 0.5 - gap);
        ctx.strokeStyle = '#d9dbe0'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, y + chh - gap); ctx.lineTo(x + cw - gap, y); ctx.stroke();
        continue;
      }
      ctx.fillStyle = col; ctx.fillRect(x, y, cw + 0.5 - gap, chh + 0.5 - gap);
    }
    if (S.india) {
      ctx.strokeStyle = '#4a4d52'; ctx.lineWidth = 1.2; ctx.lineJoin = 'round';
      for (const ring of S.india) {
        ctx.beginPath();
        ring.forEach((pt, j) => j ? ctx.lineTo(PX(pt[0], w), PY(pt[1], h)) : ctx.moveTo(PX(pt[0], w), PY(pt[1], h)));
        ctx.stroke();
      }
    }
    if (V.cell >= 0) {   // the place of the sentence below the maps
      const x = PX(me.lon[V.cell], w), y = PY(me.lat[V.cell], h), r = Math.max(5, cw * 0.9);
      ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.stroke();
      ctx.strokeStyle = '#d42020'; ctx.lineWidth = 2; ctx.stroke();
    }
  });
}

function vzOutcome(c) {
  const lead = vzLead(c);
  if (lead == null) return 'no onset on record this year';
  const od = dayLabel(onsetDate(+V.year, S.meta.onset[V.year][c]));
  if (lead <= 0) return 'the rains had already set in (' + od + ')';
  return 'the rains set in on ' + od + ', ' + lead + ' day' + (lead === 1 ? '' : 's') + ' later';
}

function vzTip(c, ev) {
  if (c < 0 || !V.fc) return hideTip();
  const me = S.meta, nd = me.cell_deg < 1 ? 2 : 0, lead = vzLead(c);
  let html = `<b>${me.lat[c].toFixed(nd)}°N, ${me.lon[c].toFixed(nd)}°E</b>`;
  if (lead == null || lead > 0) {
    html += `<div class="sub">Chance of onset within ${vzWeeks()}</div>`;
    me.models.forEach((mo, mi) => { html += `<div class="row"><i style="background:${STYLE[mo.key].color}"></i><span>${esc(mo.label)}</span><span>${vzPct(vzWithin(mi, c))}</span></div>`; });
  }
  html += `<div class="sub">What happened: ${esc(vzOutcome(c))}. Click to choose this place.</div>`;
  showTip(html, ev.clientX, ev.clientY);
}

/* the forecast of the chosen place in words */
function vzSay() {
  const el = $('vzSay'), c = V.cell, me = S.meta;
  if (c < 0 || !V.fc) { el.innerHTML = ''; return; }
  const nd = me.cell_deg < 1 ? 2 : 0, lead = vzLead(c), days = V.h * 7;
  const where = (V.place ? 'near ' + esc(V.place) : 'at the place picked on the map') + ` <small>(${me.lat[c].toFixed(nd)}°N, ${me.lon[c].toFixed(nd)}°E)</small>`;
  let html = `<h3>One place, one forecast: will the rains set in within the next ${vzWeeks()}?</h3>` +
    `<h4>Forecast made on ${dayLabel(parseYmd(V.date), true)}, ${where}</h4>`;
  if (lead != null && lead <= 0) {
    html += `<p>The monsoon rains had already set in here, on ${dayLabel(onsetDate(+V.year, me.onset[V.year][c]))}. Choose an earlier date to see the forecasts.</p>`;
  } else {
    const by = dayLabel(new Date(parseYmd(V.date).getTime() + days * 864e5));
    const row = (color, name, p, text) => `<div class="sayrow"><span class="dot" style="background:${color}"></span><span class="nm">${esc(name)}</span>` +
      `<span class="bar"><i style="width:${p == null ? 0 : (p * 100).toFixed(1)}%;background:${color}"></i></span><b>${text}</b></div>`;
    html += `<p>Each bar is the chance a model gave that the rains set in by ${by}. The first bar is what happened: 100% if they did, 0% if they did not.</p><div class="sayrows">`;
    const did = lead == null ? null : lead <= days ? 1 : 0;
    html += row('#191919', 'What happened', did, did == null ? 'no record' : did ? '100%' : '0%');
    me.models.forEach((mo, mi) => {
      const p = vzWithin(mi, c);
      html += row(STYLE[mo.key].color, mo.label, p, p == null ? 'no forecast' : vzPct(p));
    });
    html += '</div>';
    if (lead == null) html += `<p><b>What happened:</b> no onset is on record here for ${V.year}.</p>`;
    else {
      html += `<p><b>What happened:</b> ${esc(vzOutcome(c))}, ${lead <= days ? 'within' : 'after'} the ${vzWeeks()}. ` +
        (lead <= days ? 'The higher the chance a model gave, the better.' : 'The lower the chance a model gave, the better.') + '</p>';
    }
  }
  el.innerHTML = html;
}

function vzStop() { if (V.timer != null) clearTimeout(V.timer); V.timer = null; $('vzPlay').textContent = '▶ Play'; }
async function vzTick() {
  const ds = S.meta.dates[V.year], i = ds.indexOf(V.date);
  if (i >= ds.length - 1) return vzStop();
  V.date = ds[i + 1]; vzShowDate();
  getForecast(S.ds, ds[Math.min(ds.length - 1, i + 2)]).catch(() => {});   // the next one, ahead of time
  await vzLoad();
  if (V.timer != null) V.timer = setTimeout(vzTick, 900);
}
function vzStart() {
  const ds = S.meta.dates[V.year];
  if (ds.indexOf(V.date) >= ds.length - 1) { V.date = ds[0]; vzShowDate(); vzLoad(); }
  $('vzPlay').textContent = '❚❚ Pause';
  V.timer = setTimeout(vzTick, 900);
}
$('vzPlay').addEventListener('click', () => { if (V.timer != null) vzStop(); else vzStart(); });
$('vzYear').addEventListener('change', ev => { vzStop(); V.year = ev.target.value; vzDates(); });
$('vzDate').addEventListener('input', ev => { vzStop(); V.date = S.meta.dates[V.year][+ev.target.value]; vzShowDate(); vzLoad(); });
$('vzH').addEventListener('change', ev => { V.h = +ev.target.value; vzTexts(); vzDraw(); vzSay(); });
$('vzPlace').addEventListener('change', ev => {
  const p = PLACES.find(q => q[0] === ev.target.value);
  if (!p) return;
  V.place = p[0]; V.lat = p[1]; V.lon = p[2];
  vzPlaces(); vzDraw(); vzSay();
});

/* ------------------------------------------------------------------- boot */

function spatialOptions() {
  const t = $('selTemporal').value, sel = $('selSpatial'), prev = sel.value;
  const opts = t === 'daily' ? [['0p25', '0.25°']] : [['0p25', '0.25°'], ['2x2', '2°']];
  sel.innerHTML = opts.map(o => `<option value="${o[0]}">${o[1]}</option>`).join('');
  if (opts.some(o => o[0] === prev)) sel.value = prev;
}

async function loadDataset() {
  const ds = $('selTemporal').value + '_' + $('selSpatial').value;
  $('scope').textContent = 'Loading…';
  const [meta, skill, rel, india, bsBuf, wm] = await Promise.all([
    getJson('data/' + ds + '/meta.json'), getJson('data/' + ds + '/skill.json'),
    getJson('data/' + ds + '/reliability.json'), getJson('data/india.json'), getBin('data/' + ds + '/bs_years.bin.gz'),
    getJson('data/' + ds + '/weekmatrix.json'),
  ]);
  S.ds = ds; S.meta = meta; S.skill = skill; S.rel = rel; S.india = india; S.wm = wm;
  const n = (meta.models.length + 1) * meta.years.length * meta.lat.length;
  if (bsBuf.length !== 6 * n) throw new Error('bs_years.bin.gz does not fit meta.json (' + bsBuf.length + ' bytes, expected ' + 6 * n + '): reload the page without the cache');
  S.bsY = { sum: new Float32Array(bsBuf.buffer.slice(0, 4 * n)), cnt: new Uint16Array(bsBuf.buffer.slice(4 * n, 6 * n)) };
  S.fc = null; S.hover = -1; S.pinned = false; $('cellWin').hidden = true; $('cellWin').classList.remove('pinned');
  $('scope').innerHTML = esc(meta.title + ': ' + meta.scope) + (meta.scope_ref ? `<sup><a href="#ref${meta.scope_ref}">${meta.scope_ref}</a></sup>` : '') + '.';
  renderLegend(); renderSkill(); renderReliability(); wmOptions(); renderWeekMatrix(); buildExplorer(); buildViz();
}

function saveLink() {
  const q = new URLSearchParams({ t: $('selTemporal').value, s: $('selSpatial').value, year: S.year, date: S.date.slice(4), model: S.model, ref: S.ref, over: S.over });
  if (S.pinned && S.hover >= 0) q.set('cell', S.hover);
  history.replaceState(null, '', '?' + q + location.hash);
}

function step(dir) {
  const ds = S.meta.dates[S.year], i = ds.indexOf(S.date) + dir;
  if (i < 0 || i >= ds.length) return;
  S.date = ds[i]; showDate(); loadForecast();
}

function fail(e) { $('scope').textContent = 'Could not load the data: ' + e.message; console.error(e); }
function redraw() { drawMaps(); if (S.hover >= 0) renderCellWin(); saveLink(); }

{
  const cv = $('map');
  cv.addEventListener('mousemove', ev => { if (!S.pinned) setHover(cellAt(cv, ev), ev); });
  cv.addEventListener('mouseleave', () => { if (!S.pinned) setHover(-1); });
  cv.addEventListener('click', ev => {
    const c = cellAt(cv, ev);
    if (S.pinned) { S.pinned = false; setHover(c, ev); if (c >= 0) S.pinned = true; }
    else if (c >= 0) { S.pinned = true; }
    $('cellWin').classList.toggle('pinned', S.pinned);
    saveLink();
  });
}
/* a click anywhere but the map, the forecast window itself or a control closes a pinned window */
document.addEventListener('click', ev => {
  if (!S.pinned || ev.target.closest('#map, #cellWin, .controls, select, input, label')) return;
  S.pinned = false; $('cellWin').classList.remove('pinned'); setHover(-1); saveLink();
});
$('selTemporal').addEventListener('change', () => { spatialOptions(); loadDataset().catch(fail); });
$('selSpatial').addEventListener('change', () => loadDataset().catch(fail));
$('selYear').addEventListener('input', ev => { S.year = String(S.meta.years[+ev.target.value]); $('outYear').textContent = S.year; fillDates(); });
$('selDate').addEventListener('input', ev => { S.date = S.meta.dates[S.year][+ev.target.value]; showDate(); loadForecast(); });
$('selModel').addEventListener('change', ev => { S.model = ev.target.value; fillRefs(); redraw(); });
$('selRef').addEventListener('change', ev => { S.ref = ev.target.value; redraw(); });
$('selWmYears').addEventListener('change', renderWeekMatrix);
$('selOver').addEventListener('change', ev => { S.over = ev.target.value; redraw(); });
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && S.pinned) { S.pinned = false; $('cellWin').classList.remove('pinned'); setHover(-1); }
  if (/^(SELECT|INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;   // a focused slider steps itself
  if (ev.key === 'ArrowLeft') step(-1);
  if (ev.key === 'ArrowRight') step(1);
});
/* the explorer's controls stick just under the page header, whatever its height */
{
  const top = document.querySelector('header.top');
  const setTop = () => document.documentElement.style.setProperty('--top-h', top.offsetHeight + 'px');
  new ResizeObserver(setTop).observe(top);
  setTop();
}
/* the explorer is closed until asked for: its map is drawn when it opens */
$('explorerBox').addEventListener('toggle', () => { if ($('explorerBox').open) drawMaps(); });
document.querySelector('.jump a[href="#explorer"]').addEventListener('click', () => { $('explorerBox').open = true; });
let resizeTimer = null;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { drawMaps(); vzDraw(); }, 120); });

{
  const q = new URLSearchParams(location.search);
  if (['daily', 'weekly'].includes(q.get('t'))) $('selTemporal').value = q.get('t');
  spatialOptions();
  if ([...$('selSpatial').options].some(o => o.value === q.get('s'))) $('selSpatial').value = q.get('s');
  if (q.get('year')) S.year = q.get('year');
  if (q.get('year') && /^\d{4}$/.test(q.get('date') || '')) S.date = q.get('year') + q.get('date');
  if (/^(ee|blend|blend2|final|test)$/.test(q.get('model') || '')) S.model = q.get('model');
  if (/^(clim|ee|blend|blend2|final|test)$/.test(q.get('ref') || '')) S.ref = q.get('ref');
  if (/^(date|year|all)$/.test(q.get('over') || '')) S.over = q.get('over');
  if (/^\d+$/.test(q.get('cell') || '')) S.wantCell = +q.get('cell');
  if (S.wantCell != null || location.hash === '#explorer') $('explorerBox').open = true;
}
loadDataset().catch(fail);
