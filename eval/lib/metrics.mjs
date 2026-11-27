// Ranking and classification metrics. "Relevant" = label >= threshold (default 1: Potential or Good Fit).

export const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

export function precisionAtK(ranked, k, thr = 1) {
  const top = ranked.slice(0, k);
  return top.length ? top.filter((x) => x.rel >= thr).length / top.length : NaN;
}

export function recallAtK(ranked, k, thr = 1) {
  const total = ranked.filter((x) => x.rel >= thr).length;
  return total ? ranked.slice(0, k).filter((x) => x.rel >= thr).length / total : NaN;
}

export function ndcgAtK(ranked, k) {
  const dcg = (xs) => xs.slice(0, k).reduce((s, x, i) => s + (2 ** x.rel - 1) / Math.log2(i + 2), 0);
  const ideal = dcg([...ranked].sort((a, b) => b.rel - a.rel));
  return ideal ? dcg(ranked) / ideal : NaN;
}

/** AUC of score separating positives (rel >= thr) from the rest; ties count half. */
export function auc(items, thr = 1) {
  const pos = items.filter((x) => x.rel >= thr).map((x) => x.score);
  const neg = items.filter((x) => x.rel < thr).map((x) => x.score);
  if (!pos.length || !neg.length) return NaN;
  let s = 0;
  for (const p of pos) for (const n of neg) s += p > n ? 1 : p === n ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

/** Confusion metrics for a yes/no decision (e.g. shortlisted, advanced) against labels. */
export function confusion(items, pick, thr = 1) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const x of items) {
    const y = x.rel >= thr; const p = pick(x);
    if (p && y) tp++; else if (p) fp++; else if (y) fn++; else tn++;
  }
  return { tp, fp, fn, tn, precision: tp + fp ? tp / (tp + fp) : NaN, recall: tp + fn ? tp / (tp + fn) : NaN, specificity: tn + fp ? tn / (tn + fp) : NaN, selected: tp + fp };
}

/** Bootstrap 95% CI over groups (resumes or jobs) for a per-group statistic. */
export function bootstrap(values, iters = 2000, seed = 7) {
  const v = values.filter((x) => !Number.isNaN(x));
  if (!v.length) return [NaN, NaN];
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const means = [];
  for (let i = 0; i < iters; i++) { let t = 0; for (let j = 0; j < v.length; j++) t += v[Math.floor(rnd() * v.length)]; means.push(t / v.length); }
  means.sort((a, b) => a - b);
  return [means[Math.floor(iters * 0.025)], means[Math.floor(iters * 0.975)]];
}

export const rankBy = (items, key = 'score') => [...items].sort((a, b) => b[key] - a[key] || a.tiebreak - b.tiebreak);

/** Deterministic PRNG + shuffle so case selection is reproducible. */
export function shuffle(arr, seed = 42) {
  let s = seed; const a = [...arr];
  const rnd = () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export const fmt = (x, d = 2) => (Number.isNaN(x) || x == null ? '–' : x.toFixed(d));
export const ci = ([lo, hi]) => `[${fmt(lo)}, ${fmt(hi)}]`;

// ---------- Paired comparisons (same items scored by two systems) ----------

/** Paired bootstrap of AUC(b) - AUC(a) over the same items. Returns { diff, ci: [lo, hi], pBetter } (pBetter = share of resamples where b > a). */
export function pairedAucDiff(rel, scoresA, scoresB, { iters = 2000, seed = 11, thr = 1 } = {}) {
  const n = rel.length;
  const A = (idx, s) => auc(idx.map((i, j) => ({ rel: rel[i], score: s[i], tiebreak: j })), thr);
  const all = rel.map((_, i) => i);
  const diff = A(all, scoresB) - A(all, scoresA);
  let s = seed; const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const ds = [];
  for (let it = 0; it < iters; it++) {
    const idx = all.map(() => Math.floor(rnd() * n));
    const d = A(idx, scoresB) - A(idx, scoresA);
    if (!Number.isNaN(d)) ds.push(d);
  }
  ds.sort((x, y) => x - y);
  return { diff, ci: [ds[Math.floor(ds.length * 0.025)], ds[Math.floor(ds.length * 0.975)]], pBetter: ds.filter((d) => d > 0).length / ds.length };
}

/** McNemar test on two yes/no decisions vs truth: counts where only A is right (b) and only B is right (c); exact two-sided p. */
export function mcnemar(truth, decA, decB) {
  let b = 0; let c = 0;
  truth.forEach((t, i) => { const a = decA[i] === t; const bb = decB[i] === t; if (a && !bb) b++; if (!a && bb) c++; });
  const n = b + c; if (!n) return { onlyA: 0, onlyB: 0, p: 1 };
  const k = Math.min(b, c); let p = 0;
  const comb = (n2, k2) => { let r = 1; for (let i = 1; i <= k2; i++) r = (r * (n2 - k2 + i)) / i; return r; };
  for (let i = 0; i <= k; i++) p += comb(n, i) * 0.5 ** n;
  return { onlyA: b, onlyB: c, p: Math.min(1, 2 * p) };
}

/** Krippendorff's alpha for ordinal/interval-free nominal labels from several annotators. units: [[label|null, ...], ...] */
export function krippendorffAlpha(units, metric = (a, b) => (a === b ? 0 : 1)) {
  const pairs = []; const values = [];
  for (const u of units) {
    const v = u.filter((x) => x != null); if (v.length < 2) continue;
    values.push(...v);
    for (let i = 0; i < v.length; i++) for (let j = 0; j < v.length; j++) if (i !== j) pairs.push([v[i], v[j], 1 / (v.length - 1)]);
  }
  const N = values.length; if (N < 2) return NaN;
  const Do = pairs.reduce((s, [a, b, w]) => s + w * metric(a, b), 0) / N;
  let De = 0; for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) if (i !== j) De += metric(values[i], values[j]);
  De /= N * (N - 1);
  return De ? 1 - Do / De : 1;
}
