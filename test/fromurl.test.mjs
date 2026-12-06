import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A job link the person pastes: company and role from the posting's own job data or the ATS link, and the
// never-apply-twice rule applied before it is queued.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-url-'));
const { companyFromUrl, fromJobPosting, recordPosting, validUrl } = await import('../src/candidate/fromurl.mjs');
const { db } = await import('../src/store.mjs');

test('company from the ATS link', () => {
  assert.equal(companyFromUrl('https://boards.greenhouse.io/stripe/jobs/123'), 'Stripe');
  assert.equal(companyFromUrl('https://jobs.lever.co/acme-labs/abc'), 'Acme Labs');
  assert.equal(companyFromUrl('https://zalando.wd3.myworkdayjobs.com/en/job/1'), 'Zalando');
  assert.equal(companyFromUrl('https://jobs.ashbyhq.com/openai/1'), 'Openai');
  assert.throws(() => validUrl('not a link'), /full job link/);
  assert.throws(() => validUrl('http://127.0.0.1:4317/'), /public/);
});

test('schema.org JobPosting → job fields', () => {
  const j = fromJobPosting({ '@type': 'JobPosting', title: 'Backend Engineer (m/f/d)', hiringOrganization: { name: 'Zalando SE' },
    jobLocation: [{ address: { addressLocality: 'Berlin', addressCountry: 'DE' } }], description: '<p>Go &amp; Kubernetes</p><ul><li>5 years</li></ul>',
    datePosted: '2026-11-30', baseSalary: { currency: 'EUR', value: { minValue: 70000, maxValue: 90000, unitText: 'YEAR' } } });
  assert.equal(j.company, 'Zalando SE');
  assert.equal(j.location, 'Berlin, DE');
  assert.equal(j.description, 'Go & Kubernetes\n 5 years');
  assert.equal(j.salary, '70000-90000 EUR YEAR');
  assert.equal(fromJobPosting({ jobLocationType: 'TELECOMMUTE', title: 'x' }).location, 'Remote');
});

test('a pasted job is added once, and refused when already applied to through another site', () => {
  const job = { id: 'job_p1', source: 'pasted link', company: 'Zalando', title: 'Backend Engineer', location: 'Berlin, Germany', url: 'https://x.example/1', applyUrl: 'https://x.example/1', description: 'Go' };
  const first = recordPosting(job);
  assert.equal(first.app.status, 'shortlisted');
  assert.equal(first.app.pasted, true);
  assert.ok(first.app.fit, 'has a fit so tailoring works without judging');
  assert.equal(recordPosting(job).existing, true);
  db.applications.put({ ...first.app, appliedAt: new Date().toISOString(), status: 'applied' });
  const again = recordPosting({ ...job, id: 'job_p2', company: 'Zalando GmbH', url: 'https://linkedin.example/9' });
  assert.match(again.blocked, /already applied/);
});
