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

/* opt: {cats, series:[{key,label,vals,errs}], zero, zeroLabel, xTitle, tickEvery, tipHead(i), nd, vline, hover, W, H}
   errs: per point the half-length of an error bar, or null
   bands: [{from, to, color, opacity}] category indices covered by a coloured band behind the lines */
const BAND = '#f5c542', BAND_HIND = '#a78bfa';
function lineChart(el, opt) {
  const W = opt.W || 440, H = opt.H || 250, m = { l: 44, r: 12, t: 10, b: opt.xTitle ? 42 : 26 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b, n = opt.cats.length;
  let lo = Infinity, hi = -Infinity;
  for (const s of opt.series) s.vals.forEach((v, i) => {
    if (v == null) return;
    const e = (s.errs && s.errs[i]) || 0;
    lo = Math.min(lo, v - e); hi = Math.max(hi, v + e);
  });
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
  for (const b of opt.bands || []) {
    const half = pw / n / 2, x0 = X(b.from) - half, x1 = X(b.to) + half;
    g += `<rect x="${x0.toFixed(1)}" y="${m.t}" width="${(x1 - x0).toFixed(1)}" height="${ph}" fill="${b.color}" opacity="${b.opacity}"/>`;
  }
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
      const e = s.errs && s.errs[i];
      if (e) {   // error bar with caps, under the marker
        const x = X(i).toFixed(1), a = Y(v + e).toFixed(1), b = Y(v - e).toFixed(1);
        marks += `<path d="M${x},${a}V${b}M${X(i) - 3.5},${a}h7M${X(i) - 3.5},${b}h7" fill="none" stroke="#191919" stroke-width="1.2"/>`;
      }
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
      html += `<div class="row"><i style="background:${STYLE[s.key].color}"></i><span>${esc(s.label)}</span><span>${fmt(s.vals[i], opt.nd || 3)}${s.errs && s.errs[i] ? ' ± ' + fmt(s.errs[i], opt.nd || 3) : ''}</span></div>`;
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

/* the number, in the list at the bottom of the page, of the paper a model comes from */
const REF_OF = { ee: 5, blend: 5, blend2: 5 };

/* the pooled table of a set of models: {reference, models: {key: {aggregate}}} */
/* In how many years a model beats the blended model, per score: "17 / 23 / 24 of 26".
   For a year with several training runs the model's value is their mean, as on the by-year charts. */
function yearsAhead(sk, key, base) {
  const sb = sk.seed_bars && sk.seed_bars.model === key ? sk.seed_bars.years : {};
  const val = (k, y, m) => (k === key && sb[y] ? sb[y][m][0] : (sk.models[k].per_year[y] || {})[m]);
  let n = 0;
  const wins = ['bss', 'rpss', 'auc'].map((m, mi) => {
    let w = 0, c = 0;
    for (const y of sk.years) { const a = val(key, y, m), b = val(base, y, m); if (a != null && b != null) { c++; if (a > b) w++; } }
    if (!mi) n = c;
    return w;
  });
  return wins.join(' / ') + ' of ' + n;
}

function skillTableRows(sk, models) {
  const reference = sk.reference, data = sk.models;
  let bRpss = null;
  for (const mo of models) { const v = data[mo.key].aggregate.rpss; if (v != null && (bRpss == null || v > bRpss)) bRpss = v; }
  // the blend the others are counted against: the one with the same inputs as OnsetCast where there are two
  const base = data.blend2 ? 'blend2' : 'blend';
  const baseLabel = data.blend2 ? (models.find(mo => mo.key === base) || {}).label || 'the blended model' : 'the blended model';
  let rows = `<tr><th>Model</th><th>BSS</th><th>RPSS</th><th>AUC</th><th>Forecasts scored</th>`
    + `<th>Years better than ${esc(baseLabel.replace(/^Blended/, 'the blended'))}<br><span class="sub">BSS / RPSS / AUC</span></th></tr>`;
  rows += `<tr class="ref"><td>${esc(reference.label)} (reference)</td><td>0</td><td>0</td><td>${fmt(reference.auc, 3)}</td><td>${fmtN(reference.n)}</td><td>–</td></tr>`;
  for (const mo of models) {
    const a = data[mo.key].aggregate;
    rows += `<tr class="${a.rpss === bRpss ? 'best' : ''}"><td><span class="dot" style="background:${STYLE[mo.key].color}"></span>${esc(mo.label)}${mo.star ? '*' : ''}${REF_OF[mo.key] ? `<span class="cites">[<a href="#ref${REF_OF[mo.key]}">${REF_OF[mo.key]}</a>]</span>` : ''}</td>` +
      `<td>${fmt(a.bss, 3)}</td><td>${fmt(a.rpss, 3)}</td><td>${fmt(a.auc, 3)}</td><td>${fmtN(a.n)}</td><td>${mo.key === base ? '–' : yearsAhead(sk, mo.key, base)}</td></tr>`;
  }
  return rows;
}

function renderSkill() {
  const sk = S.skill, models = S.meta.models;
  $('skillTable').innerHTML = skillTableRows(sk, models);
  $('skillStar').hidden = !models.some(mo => mo.star);
  $('skillDrop2020').hidden = S.meta.years.includes(2020);
  $('downNote').hidden = S.meta.spatial !== '2x2';
  $('retrainWho').textContent = S.meta.spatial === '2x2' ? 'AIFS-only blended model' : 'Blended model';
  $('retrainHow').textContent = S.meta.spatial === '2x2' ? ', at its own resolution (weekly forecasts at 2°), with AIFS forecasts only'
    : S.meta.temporal === 'weekly' ? ', applied at 0.25° (weekly forecasts)' : ', extended to daily forecasts at 0.25°';
  $('gridNote').innerHTML = S.meta.spatial === '2x2'
    ? '<b>Grid cells:</b> as defined in the blended model paper<span class="cites">[<a href="#ref5">5</a>]</span>.'
    : S.meta.temporal === 'weekly'
      ? '<b>Grid cells:</b> the same region as in the blended model paper<span class="cites">[<a href="#ref5">5</a>]</span>.'
      : '<b>Grid cells:</b> most of India, except regions with inconsistent onsets (e.g. the rain-shadow region).';
  $('blendHere').textContent = S.meta.spatial === '2x2' ? 'Shown here: the published model and a version with AIFS forecasts only.'
    : S.meta.temporal === 'weekly' ? 'Shown here: the same method refitted at 0.25°, with AIFS forecasts only.'
      : 'Shown here: the same method extended to daily forecasts at 0.25°, with AIFS forecasts only.';
  $('trainNote').hidden = S.meta.spatial === '2x2';   // the 2° blends are fitted on other files and years
  $('winNote').innerHTML = 'OnsetCast gives <b>sharper, more skilful forecasts</b> than the blended model for onsets in <b>'
    + (S.meta.spatial === '2x2' ? 'week 1' : 'weeks 1 and 2') + '</b>, and is <b>on par</b> with it for later onsets. Overall this makes OnsetCast’s forecasts <b>more accurate</b>.';

  // the years with an explanation in the matrix section (those OnsetCast is behind the blend in)
  const lost = wmLostYears(WM_CARD_MIN[S.ds] || 0);
  // the two latest seasons: why OnsetCast is behind the blend in them, worked out as in the matrix section
  const allLost = wmLostYears(), rec = [2025, 2026].filter(y => allLost.includes(y));
  const ylink = y => `<a href="#weekmatrix" data-wmy="${y}">${y}</a>`;
  const list = a => (a.length > 1 ? a.slice(0, -1).join(', ') + ' and ' : '') + a[a.length - 1];
  $('yearNote').hidden = !lost.length && !rec.length;
  $('yearNote').innerHTML = (lost.length ? 'See the <a href="#weekmatrix">Probabilistic Confusion Matrix</a> section for why OnsetCast’s Brier skill score loses to ' + wmBaseName() + ' in '
    + list(lost.map(ylink)) + '.' : '')
    + (!rec.length ? '' : (lost.length ? '<br>' : '') + '<b>Recent seasons:</b> OnsetCast’s Brier skill score is behind that of ' + wmBaseName() + ' in ' + list(rec.map(ylink)) + '.'
      + rec.map(y => { const w = wmWhy(y); return w ? ' In ' + y + ' it expected the rains ' + esc(w.short) + '.' : ''; }).join('')
      + (lost.length ? '' : ' See the <a href="#weekmatrix">Probabilistic Confusion Matrix</a>.'));

  const yrs = [];
  for (let y = sk.years[0]; y <= sk.years[sk.years.length - 1]; y++) yrs.push(y);
  const metrics = [['bss', 'Brier skill score', true], ['rpss', 'RPS skill score', true], ['auc', 'AUC', false]];
  // years in which OnsetCast was trained several times: the point is the mean of the runs, the bar one standard deviation
  const sb = sk.seed_bars || { years: {} }, sbYears = Object.keys(sb.years).sort();
  const seedPt = (key, y, m) => (key === sb.model && sb.years[y]) ? sb.years[y][m] : null;
  const sbList = (sbYears.length > 1 ? sbYears.slice(0, -1).join(', ') + ' and ' : '') + sbYears[sbYears.length - 1];
  const hindLast = sbYears.length ? yrs[yrs.indexOf(+sbYears[0]) - 1] : yrs[yrs.length - 1];   // no forecast years: every year is a hindcast
  $('seedNote').hidden = false;
  $('seedNote').innerHTML = (hindLast == null ? '' : '<b>Hindcast years (' + yrs[0] + '–' + hindLast + '):</b> scored by leave-one-year-out cross validation: each year is forecast by a version of OnsetCast that was trained without it.' + (sbYears.length ? '<br>' : ''))
    + (!sbYears.length ? '' : '<b>Forecast scenario (' + sbYears[0] + '–' + sbYears[sbYears.length - 1] + '):</b> in ' + sbList
    + ' OnsetCast was trained only on the years before the one it forecasts, to simulate a real forecast setup. It was trained ' + sb.n_seeds + ' times from different random starts: its point is the mean of the runs and the bar is ± one standard deviation.');
  // the forecast years (those with seed runs): a band on the by-year charts and its legend
  const bandIdx = sbYears.map(y => yrs.indexOf(+y)).filter(i => i >= 0);
  const f0 = bandIdx.length ? Math.min(...bandIdx) : -1;
  // the years before them are hindcast years (each forecast by a model that did not train on it)
  const bands = f0 < 0 ? [{ from: 0, to: yrs.length - 1, color: BAND_HIND, opacity: 0.13 }] : (f0 > 0 ? [{ from: 0, to: f0 - 1, color: BAND_HIND, opacity: 0.13 }] : [])
    .concat([{ from: f0, to: Math.max(...bandIdx), color: BAND, opacity: 0.22 }]);
  const sw = (c, o, t) => `<span><svg width="22" height="12" aria-hidden="true"><rect x="0" y="0" width="22" height="12" rx="2" fill="${c}" opacity="${o}"/></svg>${t}</span>`;
  $('yearLegend').innerHTML = (f0 ? sw(BAND_HIND, 0.3, `Hindcast years (${yrs[0]}–${f0 > 0 ? yrs[f0 - 1] : yrs[yrs.length - 1]})`) : '')
    + (f0 < 0 ? '' : sw(BAND, 0.45, `Forecast scenario (${sbYears[0]}–${sbYears[sbYears.length - 1]})`));
  $('skillYear').innerHTML = metrics.map((mt, i) => `<div class="card"><h4>${mt[1]} <small>↑ higher is better</small></h4><div id="sy${i}"></div></div>`).join('');
  $('skillWindow').innerHTML = metrics.map((mt, i) => `<div class="card"><h4>${mt[1]} <small>↑ higher is better</small></h4><div id="sw${i}"></div></div>`).join('');
  const wins = sk.models[models[0].key].windows;
  metrics.forEach((mt, i) => {
    lineChart($('sy' + i), {
      cats: yrs.map(y => y == null ? '' : String(y)), tickEvery: 4, lastTick: true, zero: mt[2], aria: mt[1] + ' by year', bands,
      series: models.map(mo => ({
        key: mo.key, label: mo.label,
        vals: yrs.map(y => { const q = seedPt(mo.key, y, mt[0]); if (q) return q[0]; const p = y == null ? null : sk.models[mo.key].per_year[y]; return p ? p[mt[0]] : null; }),
        errs: yrs.map(y => { const q = seedPt(mo.key, y, mt[0]); return q ? q[1] : null; }),
      })),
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
  const want = new URLSearchParams(location.search).get('wmy');   // a link can open the matrix on one year
  $('selWmYears').value = all.includes(want) ? want : 'all';
  $('wmDaily').textContent = S.meta.temporal === 'daily' ? ' The daily probabilities are summed to weeks.' : '';
}

/* hand-written entries of the matrix section: a year explained against another model than the blend
   ("panels" = the panels its cells are marked in, "text" = its line). The years lost to the blend
   and their reasons are worked out from the data (wmLostYears, wmWhy). */
const WM_MARKS = {
  daily_0p25: {
    2026: { cells: [[5, 5]], panels: ['ee', 'final'], text: 'Red Squares: OnsetCast left less probability on “later” (0.635) than evolving expectations (0.657): it expected the rains sooner than they came.' },
  },
};

/* The years OnsetCast is behind the blended model in (Brier skill score, the values of the by-year
   chart: the mean of the training runs where there are several) and, per year, one sentence that
   says why, worked out from the matrix data: the rows (week of the observed onset) that carry most
   of its Brier-score deficit, and whether its probability sits too early or too late there. */
function wmBase() { return S.wm && S.wm.models.blend2 ? 'blend2' : 'blend'; }
function wmBaseName() { return wmBase() === 'blend2' ? 'the AIFS-only blended model' : 'the blended model'; }
function wmBss(key, y, mean) {
  const sb = S.skill.seed_bars;
  if (mean && sb && sb.model === key && sb.years[y]) return sb.years[y].bss[0];
  const p = S.skill.models[key].per_year[y];
  return p ? p.bss : null;
}
/* the card under the skill columns names only the years lost by at least this much Brier skill score
   (about twice the spread between training runs: 0.002 daily, 0.010 weekly); the matrix explains every lost year */
const WM_CARD_MIN = { daily_0p25: 0.004, weekly_0p25: 0.02, weekly_2x2: 0.02 };
function wmLostYears(min = 0) {
  if (!S.wm || !S.wm.models.final || !S.wm.models.final.bs || !S.skill.models[wmBase()]) return [];
  return S.wm.years.filter(y => { const a = wmBss('final', y, true), b = wmBss(wmBase(), y, false); return a != null && b != null && a < b && b - a >= min; });
}
function wmWhy(y) {
  if (!wmLostYears().includes(+y)) return null;
  const i = S.wm.years.indexOf(+y), F = S.wm.models.final, B = S.wm.models[wmBase()];
  const d = [0, 1, 2, 3, 4].map(w => [0, 1, 2, 3, 4].map(b => F.n[i][w] && B.n[i][w] ? F.sum[i][w][b] / F.n[i][w] - B.sum[i][w][b] / B.n[i][w] : 0));
  const rows = [0, 1, 2, 3, 4].map(w => [w, F.bs[i][w] - B.bs[i][w]]).filter(r => r[1] > 0).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((t, r) => t + r[1], 0);
  const picked = [];
  for (let k = 0, cum = 0; k < rows.length && k < 3 && cum < 0.6 * total; k++) { picked.push(rows[k][0]); cum += rows[k][1]; }
  const cells = [], groups = { late: [], early: [], later: [] };
  const best = (w, bs) => bs.reduce((a, b) => (d[w][b] > d[w][a] ? b : a), bs[0]);
  for (const w of picked) {
    if (w === 4) { groups.later.push(w); cells.push([5, 5]); continue; }
    const after = [1, 2, 3, 4].filter(b => b > w), before = [0, 1, 2, 3].filter(b => b < w);
    const late = after.reduce((t, b) => t + d[w][b], 0), early = before.reduce((t, b) => t + d[w][b], 0);
    if (Math.max(late, early) <= 0) continue;   // no shift to either side: the matrix does not show why
    const side = late >= early ? after : before;
    groups[late >= early ? 'late' : 'early'].push(w);
    cells.push([w + 1, best(w, side) + 1]);
    if (d[w][w] < 0) cells.push([w + 1, w + 1]);
  }
  const weeks = ws => { const v = ws.slice().sort().map(w => w + 1); return (v.length > 1 ? 'weeks ' + v.slice(0, -1).join(', ') + ' and ' : 'week ') + v[v.length - 1]; };
  // the card's short form: where it expected the rains against where they came
  const short = picked.map(w => w === 4 ? 'in week 3/4 when they came beyond 4 weeks'   // fixed wording (user, 2026-12-22)
    : groups.late.includes(w) ? `beyond week ${w + 1} when they came in week ${w + 1}`
      : groups.early.includes(w) ? `before week ${w + 1} when they came in week ${w + 1}` : null).filter(Boolean);
  const parts = [];
  for (const w of picked) {   // in the order of the deficit
    const g = w === 4 ? 'later' : groups.late.includes(w) ? 'late' : groups.early.includes(w) ? 'early' : null;
    if (!g) continue;
    if (!groups[g].length) continue;
    parts.push(g === 'later' ? 'for onsets later than week 4 it puts less probability on “later” (too early)'
      : `for onsets in ${weeks(groups[g])} it puts more probability on ${g === 'late' ? 'later' : 'earlier'} weeks (too ${g})`);
    groups[g] = [];
  }
  if (!parts.length) return null;
  const meanOnly = wmBss('final', y, false) >= wmBss(wmBase(), y, false);
  return { cells, reason: parts.join(', and '), short: short.join(', and '), text: `in ${y} OnsetCast is behind ${wmBaseName()}${meanOnly ? ' on the mean of its training runs' : ''} because ${parts.join(', and ')}.` };
}

function renderWeekMatrix() {
  const sel = $('selWmYears').value;
  const extra = (WM_MARKS[S.ds] || {})[sel] || null, why = sel === 'all' ? null : wmWhy(sel);
  const mark = extra || why;
  const has = (cs, w, b) => cs.some(c => c[0] === w + 1 && c[1] === b + 1);
  // the worked-out cells are marked in OnsetCast's panel, a hand-written entry's in the panels it names
  const markedIn = (key, w, b) => (!!why && key === 'final' && has(why.cells, w, b)) || (!!extra && extra.panels.includes(key) && has(extra.cells, w, b));
  $('wmMarks').hidden = !mark;
  $('wmMarks').textContent = !mark ? '' : extra ? extra.text + (why ? ' It is also behind ' + wmBaseName() + ', because ' + why.reason + '.' : '') : 'Red squares: ' + why.text;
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
    m.p.map((r, w) => `<tr><th>${w < 4 ? 'Week ' + (w + 1) : 'Later'}<small>${fmtN(m.n[w])} forecasts</small></th>${r.map((v, b) => cell(v, b === w, markedIn(m.mo.key, w, b))).join('')}</tr>`).join('')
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
/* six seasons of different kinds, not all the years */
const VZ_YEARS = [
  [2013, 'a quick, steady advance', 'The rains reached Kerala on time and moved north quickly and steadily.'],
  [2023, 'a late start, then a fast sweep', 'The rains reached Kerala a week late, then covered the south and the north almost together.'],
  [2009, 'an early start, then a long stall', 'The rains reached Kerala early, then stalled for weeks: a drought year.'],
  [2021, 'quick in the south, a long wait in the north', 'The rains covered the south and the centre quickly, then kept the north waiting into July.'],
  [2025, 'a very early start, then a pause', 'The earliest start since 2009, then a pause before the advance resumed. OnsetCast’s Brier skill score is slightly behind the blended model’s in this year.'],
  [2026, 'a slow advance', 'The most recent season. The rains reached Kerala a few days late and moved north slowly, reaching most of the centre and the north only around the end of June.'],
];
const V = { year: '2009', date: null, h: 2, fc: null, key: null, timer: null };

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
function buildViz() {
  const me = S.meta;
  vzStop();
  const yrs = VZ_YEARS.filter(y => me.years.includes(y[0]));
  if (!yrs.some(y => String(y[0]) === V.year)) V.year = String(yrs[0][0]);
  $('vzYear').innerHTML = yrs.slice().sort((a, b) => a[0] - b[0]).map(y => `<option value="${y[0]}">${y[0]}: ${y[1]}</option>`).join('');
  $('vzYear').value = V.year;
  $('vzH').value = V.h;
  // one map, the true outcome; hovering a cell shows the chance every model gave (user, 2026-12-22)
  const cv = $('vzc-obs');
  if (!cv.dataset.wired) {
    cv.dataset.wired = '1';
    cv.addEventListener('mousemove', ev => vzTip(cellAt(cv, ev), ev));
    cv.addEventListener('mouseleave', hideTip);
    cv.addEventListener('click', ev => vzTip(cellAt(cv, ev), ev));   // a tap, where nothing hovers
  }
  vzTexts();
  vzDates();
}

function vzTexts() {
  $('vzH2').textContent = vzWeeks();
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
    vzDraw();
  } catch (e) {
    if (V.key === key) $('vzStatus').textContent = 'Could not load the forecasts of this date (' + e.message + ').';
  }
}

function vzDraw() {
  if (!V.fc || V.key !== S.ds + '/' + V.date) return;
  const me = S.meta, d = me.cell_deg, nc = nCells(), gap = d >= 1 ? 1 : 0, days = V.h * 7;
  const leads = new Array(nc);
  for (let c = 0; c < nc; c++) leads[c] = vzLead(c);
  ['obs'].forEach((k, i) => {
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
      else if (i === 0) { if (lead != null) col = seqColor(lead <= days ? 1 : 0); }   // the forecasts' scale, 0 or 1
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
    html += `<div class="sub">Chance of onset within ${vzWeeks()}</div>` +
      `<div class="row"><i style="background:#191919"></i><span>True Outcome</span><span>${lead == null ? 'no record' : lead <= V.h * 7 ? '100%' : '0%'}</span></div>` +
      `<div class="grp">Forecast</div>`;
    me.models.forEach((mo, mi) => { html += `<div class="row"><i style="background:${STYLE[mo.key].color}"></i><span>${esc(mo.label)}</span><span>${vzPct(vzWithin(mi, c))}</span></div>`; });
  }
  html += `<div class="sub">True Outcome: ${esc(vzOutcome(c))}` + (lead == null || lead <= 0 ? '.'
    : `, ${lead <= V.h * 7 ? 'within' : 'after'} the ${vzWeeks()}. The ${lead <= V.h * 7 ? 'higher' : 'lower'} the chance a model gave, the better.`) + '</div>';
  showTip(html, ev.clientX, ev.clientY);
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
$('vzH').addEventListener('change', ev => { V.h = +ev.target.value; vzTexts(); vzDraw(); });

/* ------------------------------------------------------------------- boot */

function spatialOptions() {
  const t = $('selTemporal').value, sel = $('selSpatial'), prev = sel.value;
  const opts = t === 'daily' ? [['0p25', '0.25°']] : [['0p25', '0.25°'], ['2x2', '2°']];
  sel.innerHTML = opts.map(o => `<option value="${o[0]}">${o[1]}</option>`).join('');
  if (opts.some(o => o[0] === prev)) sel.value = prev;
}

/* touch screens: a tap on a map opens the numbers box, a tap anywhere else closes it */
if (matchMedia('(hover: none)').matches) $('vzHow').textContent = 'Tap the map';
document.addEventListener('click', ev => { if (!ev.target.closest('#vzMaps canvas, .cites a')) hideTip(); });

/* a reference number shows its entry of the list at the bottom: on hover, and on a tap where nothing hovers */
function citeTip(a, ev) {
  const li = document.querySelector(a.getAttribute('href'));
  if (li) showTip(`<b>[${esc(a.textContent)}]</b> ${esc(li.textContent)}`, ev.clientX, ev.clientY);
}
document.addEventListener('mouseover', ev => { const a = ev.target.closest('.cites a'); if (a) citeTip(a, ev); });
document.addEventListener('mouseout', ev => { if (ev.target.closest('.cites a')) hideTip(); });
document.addEventListener('click', ev => {
  const a = ev.target.closest('.cites a');
  if (a && matchMedia('(hover: none)').matches) { ev.preventDefault(); citeTip(a, ev); }
});

/* the two rows of buttons stand for the (hidden) selects: the pressed one is the select's value */
function segSync() {
  for (const [seg, sel] of [['segTemporal', 'selTemporal'], ['segSpatial', 'selSpatial']]) {
    for (const b of $(seg).querySelectorAll('button')) {
      b.setAttribute('aria-pressed', String(b.dataset.v === $(sel).value));
      b.disabled = ![...$(sel).options].some(o => o.value === b.dataset.v);   // no daily 2° forecasts
    }
  }
}
for (const [seg, sel] of [['segTemporal', 'selTemporal'], ['segSpatial', 'selSpatial']]) {
  $(seg).addEventListener('click', ev => {
    const b = ev.target.closest('button');
    if (!b || b.disabled || $(sel).value === b.dataset.v) return;
    $(sel).value = b.dataset.v;
    $(sel).dispatchEvent(new Event('change'));
    segSync();
  });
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
  $('scope').innerHTML = esc(meta.title + ': ' + meta.scope) + (meta.scope_ref ? `<span class="cites">[<a href="#ref${meta.scope_ref}">${meta.scope_ref}</a>]</span>` : '') + '.';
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
/* a link to the matrix that names a year opens the matrix on that year */
document.addEventListener('click', ev => {
  const a = ev.target.closest('a[data-wmy]');
  if (a && [...$('selWmYears').options].some(o => o.value === a.dataset.wmy)) { $('selWmYears').value = a.dataset.wmy; renderWeekMatrix(); }
});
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
segSync();
loadDataset().catch(fail);
