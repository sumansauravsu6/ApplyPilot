import { FEATURES, logit } from './aggregate.mjs';

// Tiny L2-regularised logistic regression (batch gradient descent) for the aggregation weights,
// plus k-fold cross-validation so reported accuracy is always out-of-sample.

export function fitLogistic(X, y, { features = FEATURES, l2 = 0.05, iters = 4000, lr = 0.5 } = {}) {
  const w = { bias: 0, ...Object.fromEntries(features.map((f) => [f, 0])) };
  const n = X.length;
  for (let it = 0; it < iters; it++) {
    const g = { bias: 0, ...Object.fromEntries(features.map((f) => [f, 0])) };
    for (let i = 0; i < n; i++) {
      const p = 1 / (1 + Math.exp(-logit(X[i], w)));
      const err = p - y[i];
      g.bias += err;
      for (const f of features) g[f] += err * X[i][f];
    }
    w.bias -= (lr * g.bias) / n;
    for (const f of features) w[f] -= lr * (g[f] / n + l2 * w[f]);
  }
  return w;
}

/** Out-of-fold probabilities (0-100) for every row, using deterministic folds. */
export function crossValPredict(X, y, { k = 5, seed = 13, ...opts } = {}) {
  const idx = X.map((_, i) => i);
  let s = seed; const rnd = () => ((s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  const pred = new Array(X.length);
  for (let f = 0; f < k; f++) {
    const test = idx.filter((_, i) => i % k === f); const train = idx.filter((_, i) => i % k !== f);
    const w = fitLogistic(train.map((i) => X[i]), train.map((i) => y[i]), opts);
    for (const i of test) pred[i] = 100 / (1 + Math.exp(-logit(X[i], w)));
  }
  return pred;
}
