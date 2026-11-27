import { auc, bootstrap, ci, confusion, fmt, mean, ndcgAtK, precisionAtK, rankBy, recallAtK } from './metrics.mjs';

// One metric set per question, so baselines and ApplyPilot are reported identically.
// scored items: { rel, score, tiebreak, decision? }   (decision = ApplyPilot's own yes/no, when it has one)

export function candidateMetrics(groups) {
  const per = groups.map((items) => {
    const r = rankBy(items);
    return {
      base: items.filter((x) => x.rel >= 1).length / items.length,
      p5: precisionAtK(r, 5), p10: precisionAtK(r, 10), good5: precisionAtK(r, 5, 2), ndcg10: ndcgAtK(r, 10), auc: auc(items),
      dec: items.some((x) => x.decision != null) ? confusion(items, (x) => x.decision) : null,
    };
  });
  const col = (k) => per.map((p) => p[k]);
  const dec = per.filter((p) => p.dec);
  const sum = (k) => dec.reduce((s, p) => s + p.dec[k], 0);
  return {
    groups: per.length,
    relevantPer30: mean(col('base')) * 30,
    p5: mean(col('p5')), p5ci: bootstrap(col('p5')), p10: mean(col('p10')), p10ci: bootstrap(col('p10')),
    good5: mean(col('good5')), ndcg10: mean(col('ndcg10')), auc: mean(col('auc').filter((x) => !Number.isNaN(x))),
    shortlist: dec.length ? { perCandidate: sum('selected') / dec.length, precision: sum('tp') / (sum('tp') + sum('fp')), recall: sum('tp') / (sum('tp') + sum('fn')), precisionCi: bootstrap(dec.map((p) => p.dec.precision)) } : null,
  };
}

export function employerMetrics(groups) {
  const per = groups.map((items) => {
    const r = rankBy(items);
    return {
      n: items.length, goodBase: items.filter((x) => x.rel === 2).length / items.length, fitBase: items.filter((x) => x.rel >= 1).length / items.length,
      p10fit: precisionAtK(r, 10), p10good: precisionAtK(r, 10, 2), r20good: recallAtK(r, 20, 2), ndcg10: ndcgAtK(r, 10), aucFit: auc(items), aucGood: auc(items, 2),
      adv: items.some((x) => x.decision != null) ? confusion(items, (x) => x.decision) : null,
      advGood: items.some((x) => x.decision != null) ? confusion(items, (x) => x.decision, 2) : null,
    };
  });
  return per;
}

export function candidateTable(rows) {
  const h = '| Method | Relevant in the 30 (avg) | Precision@5 | Precision@10 | Good-fit@5 | nDCG@10 | AUC | Shortlist size | Shortlist precision | Shortlist recall |\n|---|---|---|---|---|---|---|---|---|---|';
  return [h, ...rows.map(([name, m]) => `| ${name} | ${fmt(m.relevantPer30, 1)} | ${fmt(m.p5)} ${ci(m.p5ci)} | ${fmt(m.p10)} ${ci(m.p10ci)} | ${fmt(m.good5)} | ${fmt(m.ndcg10)} | ${fmt(m.auc)} | ${m.shortlist ? fmt(m.shortlist.perCandidate, 1) : '–'} | ${m.shortlist ? `${fmt(m.shortlist.precision)} ${ci(m.shortlist.precisionCi)}` : '–'} | ${m.shortlist ? fmt(m.shortlist.recall) : '–'} |`)].join('\n');
}

export function employerTable(rows, jobNames) {
  const h = '| Method | Job | Applicants | Good-fit share | Top-10: qualified (Good+Potential) | Top-10: Good fit | Recall of Good fits in top-20 | AUC fit | Advanced | Advanced who are qualified | Qualified who were advanced |\n|---|---|---|---|---|---|---|---|---|---|---|';
  const lines = [];
  for (const [name, per] of rows) per.forEach((p, i) => lines.push(`| ${name} | ${jobNames[i]} | ${p.n} | ${fmt(p.goodBase)} | ${fmt(p.p10fit)} | ${fmt(p.p10good)} | ${fmt(p.r20good)} | ${fmt(p.aucFit)} | ${p.adv ? p.adv.selected : '–'} | ${p.adv ? fmt(p.adv.precision) : '–'} | ${p.adv ? fmt(p.adv.recall) : '–'} |`));
  return [h, ...lines].join('\n');
}
