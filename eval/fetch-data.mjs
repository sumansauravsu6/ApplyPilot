// Downloads the public datasets used by the eval into eval/data/ (about 68 MB; not committed).
//   node eval/fetch-data.mjs
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
const FILES = {
  'hf/train.csv': 'https://huggingface.co/datasets/cnamuangtoun/resume-job-description-fit/resolve/main/train.csv',
  'hf/test.csv': 'https://huggingface.co/datasets/cnamuangtoun/resume-job-description-fit/resolve/main/test.csv',
  'audit/pairs.csv': 'https://raw.githubusercontent.com/nusratrita/resume-job-benchmark-audit/main/release/splits/pairs.csv',
  'audit/author_labels.csv': 'https://raw.githubusercontent.com/nusratrita/resume-job-benchmark-audit/main/release/labels/author_labels.csv',
  'audit/second_annotator_labels.csv': 'https://raw.githubusercontent.com/nusratrita/resume-job-benchmark-audit/main/release/labels/second_annotator_labels.csv',
};
for (const [rel, url] of Object.entries(FILES)) {
  const out = new URL(`./data/${rel}`, import.meta.url);
  if (existsSync(out)) { console.log(`have ${rel}`); continue; }
  mkdirSync(new URL('.', out), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  writeFileSync(out, Buffer.from(await r.arrayBuffer()));
  console.log(`got ${rel}`);
}
