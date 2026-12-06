import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Job-seeker flow pieces that need no model and no browser: fit rules, title filters, quick-fill rules, autopilot settings.
process.env.APPLYPILOT_HOME = mkdtempSync(join(tmpdir(), 'applypilot-seeker-'));
const { prefilter } = await import('../src/sources.mjs');
const { defaultFitRules, answerBankText, rememberAnswer, saveOnboarding } = await import('../src/candidate/onboarding.mjs');
const { rulesFrom } = await import('../src/candidate/quickfill.mjs');
const autopilot = await import('../src/candidate/autopilot.mjs');
const { db } = await import('../src/store.mjs');

const job = (title) => ({ id: `job_${title}`, company: 'Acme', title, location: 'Bengaluru, India', description: 'x'.repeat(500) });

test('excluded role types match whole words only', () => {
  const kept = prefilter(['Salesforce Engineer', 'Sales Executive', 'Backend Intern', 'Internal Tools Engineer', 'Graduate Trainee'].map(job), { fitRules: { excludeRoleTypes: ['sales', 'intern', 'trainee'] } }).map((j) => j.title);
  assert.deepEqual(kept, ['Salesforce Engineer', 'Internal Tools Engineer']);
});

test('fit rules default from the answers: experience ceiling, pay floor, home country', () => {
  const r = defaultFitRules({ yearsExperience: '4.5 years', currentSalary: '18 LPA', country: 'India' });
  assert.equal(r.maxRequiredYears, 5);
  assert.equal(r.payFloor, '18 LPA');
  assert.equal(r.homeCountry, 'India');
  assert.deepEqual(r.jobTypesHome, ['full-time']);
  assert.ok(r.abroadRequiresSponsorship);
  assert.equal(defaultFitRules({}).maxRequiredYears, null);
});

test('onboarding saves rules, derives visa need, and remembered answers reach the answer bank', () => {
  db.profiles.put({ id: 'me', facts: { name: 'Priya Raman' }, preferences: {} });
  saveOnboarding({ preferences: { countries: ['India'], cities: [] }, answers: { needsSponsorship: 'Yes', yearsExperience: '6', country: 'India' } });
  const p = db.profiles.get('me');
  assert.equal(p.preferences.needsVisaSponsorship, true);
  assert.equal(p.preferences.fitRules.maxRequiredYears, 6);
  assert.deepEqual(p.preferences.locations, ['india']);
  rememberAnswer('Are you willing to work night shifts?', 'No');
  rememberAnswer('are you willing to work night shifts?', 'Yes, occasionally');
  const bank = answerBankText(db.profiles.get('me'));
  assert.match(bank, /night shifts\?: Yes, occasionally/);
  assert.equal(db.profiles.get('me').extraAnswers.length, 1, 'the same question is stored once');
});

test('quick-fill rules map common labels to saved answers', () => {
  const rules = rulesFrom({ facts: {}, answers: { fullName: 'Priya Raman', email: 'p@example.com', workAuthorization: 'India', noticePeriod: '30 days' }, extraAnswers: [{ question: 'Do you have a driving licence?', answer: 'Yes' }] });
  const val = (label) => rules.find(([re]) => new RegExp(re, 'i').test(label))?.[1];
  assert.equal(val('First name'), 'Priya');
  assert.equal(val('Last Name'), 'Raman');
  assert.equal(val('Email address'), 'p@example.com');
  assert.equal(val('Are you legally authorized to work in India?'), 'Yes');
  assert.equal(val('Notice period'), '30 days');
  assert.equal(val('Do you have a driving licence'), 'Yes');
  assert.equal(val('Favourite colour'), undefined);
});

test('autopilot is off until turned on, and turning it on schedules a round right away', () => {
  assert.equal(autopilot.settings().enabled, false);
  autopilot.saveSettings({ enabled: true, dailyCap: 5 });
  const s = autopilot.settings();
  assert.equal(s.enabled, true);
  assert.equal(s.dailyCap, 5);
  assert.ok(Date.parse(s.nextRunAt) <= Date.now());
  autopilot.saveSettings({ enabled: false });
});

const { countryOf, visaText, makeRegister } = await import('../src/sponsors.mjs');
const { portalUrl, searchPlan } = await import('../src/discovery.mjs');

test('locations resolve to countries, cities included', () => {
  assert.equal(countryOf('London, England'), 'GB');
  assert.equal(countryOf('Amsterdam'), 'NL');
  assert.equal(countryOf('Bengaluru, Karnataka'), 'IN');
  assert.equal(countryOf('Remote'), null);
});

test('the posting decides sponsorship when it says so', () => {
  assert.equal(visaText('We are unable to offer visa sponsorship for this role.').says, 'no');
  assert.equal(visaText('Candidates must have the right to work in the UK, this is essential.').says, 'no');
  assert.equal(visaText('We offer visa sponsorship and relocation support.').says, 'yes');
  assert.equal(visaText('Great team, flexible hours.').says, 'silent');
});

test('sponsor register matches company names loosely but not wildly', () => {
  const r = makeRegister([{ name: 'Monzo Bank Limited' }, { name: 'Booking.com B.V.' }]);
  assert.ok(r.match('Monzo'));
  assert.ok(r.match('Booking.com'));
  assert.equal(r.match('Acme Robotics'), null);
});

test('countries, not cities, decide where a job is; cities narrow the home country only', () => {
  const at = (location) => ({ id: `job_${location}`, company: 'Acme', title: 'Software Engineer', location, description: 'x'.repeat(500) });
  const prefs = { titleKeywords: ['engineer'], countries: ['India', 'United Kingdom'], cities: ['Bengaluru'], locations: ['bengaluru'], fitRules: { homeCountry: 'India' } };
  const kept = prefilter(['London, UK', 'Manchester', 'Bengaluru, Karnataka', 'Pune, India', 'Paris, France'].map(at), prefs).map((j) => j.location);
  assert.deepEqual(kept, ['London, UK', 'Manchester', 'Bengaluru, Karnataka']);
});

test('each portal is searched in the right place per country, with the person\'s job types on LinkedIn', () => {
  const portals = JSON.parse(readFileSync(new URL('../data/portals.json', import.meta.url), 'utf8')).portals;
  const p = (id) => portals.find((x) => x.id === id);
  const prefs = { roles: ['Software Engineer'], countries: ['India', 'United Kingdom'], cities: ['Bengaluru'], fitRules: { homeCountry: 'India', jobTypesHome: ['full-time'], jobTypesAbroad: ['full-time', 'contract'] } };
  assert.match(portalUrl(p('indeed'), 'IN', { query: 'Software Engineer' }, prefs, 'IN'), /^https:\/\/in\.indeed\.com\/.*l=Bengaluru/);
  assert.match(portalUrl(p('indeed'), 'GB', { query: 'Software Engineer' }, prefs, 'IN'), /^https:\/\/uk\.indeed\.com\//);
  assert.equal(portalUrl(p('reed'), 'GB', { query: 'Software Engineer' }, prefs, 'IN'), 'https://www.reed.co.uk/jobs/software-engineer-jobs');
  assert.match(portalUrl(p('linkedin'), 'GB', { query: 'Software Engineer' }, prefs, 'IN'), /location=United%20Kingdom.*f_JT=F%2CC/);
  assert.match(portalUrl(p('linkedin'), 'IN', { query: 'Software Engineer' }, prefs, 'IN'), /location=Bengaluru.*f_JT=F$/);
});

test('the search plan lists portals per country and flags unknown countries', () => {
  const plan = searchPlan({ roles: ['Software Engineer'], countries: ['India', 'United Kingdom', 'Atlantis'], fitRules: { homeCountry: 'India' } });
  const [inn, gb] = plan.countries;
  assert.ok(inn.home && inn.portals.some((x) => x.id === 'naukri'));
  assert.ok(!gb.home && gb.portals.some((x) => x.id === 'reed') && !gb.portals.some((x) => x.id === 'naukri'));
  assert.equal(gb.needsSponsor, true);
  assert.match(gb.register, /UK/);
  assert.deepEqual(plan.unknown, ['Atlantis']);
});

const portal = await import('../src/portalsearch.mjs');

test('portal search reads the job data a site loads, like the hand-run Naukri scan', () => {
  const naukri = { noOfJobs: 2, jobDetails: [
    { jobId: '1', title: 'Software Engineer', companyName: 'Postman', jdURL: '/job-listings-software-engineer-postman-1', placeholders: [{ type: 'location', label: 'Bengaluru' }, { type: 'experience', label: '2-7 Yrs' }], jobDescription: '<p>Build APIs</p>' },
    { jobId: '2', title: 'Backend Engineer', companyName: 'Cisco', jdURL: 'https://www.naukri.com/job-listings-backend-cisco-2', placeholders: [{ type: 'location', label: 'Pune' }] },
  ] };
  const [arr] = portal.jobArrays(naukri);
  const jobs = arr.map((x) => portal.fromJson(x, 'https://www.naukri.com'));
  assert.equal(jobs[0].url, 'https://www.naukri.com/job-listings-software-engineer-postman-1');
  assert.equal(jobs[0].location, 'Bengaluru');
  assert.equal(jobs[0].experience, '2-7 Yrs');
  assert.equal(jobs[0].description, 'Build APIs');
  assert.equal(jobs[1].company, 'Cisco');
});

test('bot checks are recognised, and result cards lose their badges', () => {
  assert.match('Just a moment...', portal.BLOCKED);
  assert.match('Additional Verification Required', portal.BLOCKED);
  assert.doesNotMatch('Software Engineer jobs in London', portal.BLOCKED);
  assert.deepEqual(portal.cleanDetails(['4 days ago by Wissen Technology', '£40,000 - £55,000 per annum · London · Permanent']), { company: 'Wissen Technology', location: 'London', experience: null, title: '' });
  assert.deepEqual(portal.cleanDetails(['Often replies in 4 days', 'Dell · Chennai, Tamil Nadu · Full-time']), { company: 'Dell', location: 'Chennai, Tamil Nadu', experience: null, title: '' });
  // Hirist-style cards: experience, pay and reviews are not the place; the company leads the title.
  assert.deepEqual(portal.cleanDetails(['1 - 3 yrs', 'Bangalore, 801+ Reviews'], 'Infinity Learn - Forward Deployed Engineer'), { company: 'Infinity Learn', location: 'Bangalore', experience: '1-3 yrs', title: 'Forward Deployed Engineer' });
  assert.deepEqual(portal.cleanDetails(['0 - 4 yrs', '10-30 LPA, Bangalore'], 'AI Research Engineer - Deep Learning'), { company: '', location: 'Bangalore', experience: '0-4 yrs', title: 'AI Research Engineer - Deep Learning' });
  assert.equal(portal.cleanDetails(['2 - 5 yrs', 'Generative AI', 'Bangalore'], 'AI Engineer - LLM/RAG').company, '');
});

test('connection: Claude Code child gets a clean env, model names are normalised, switching keeps only its own fields', async () => {
  const { childEnv, modelId } = await import('../src/backends/claude-code.mjs');
  const env = childEnv({ PATH: 'x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'desktop', ANTHROPIC_BASE_URL: 'u', ANTHROPIC_API_KEY: 'k', APPLYPILOT_MODEL: 'm' });
  assert.deepEqual(env, { PATH: 'x', APPLYPILOT_MODEL: 'm' });
  assert.equal(modelId('claude opus 5.5'), 'claude-opus-5-5');
  assert.equal(modelId('Claude Sonnet 5.5'), 'claude-sonnet-5-5');
  assert.equal(modelId('opus'), 'opus');
  assert.equal(modelId(' default '), '');
  const saved = { ...process.env };
  try {
    const { saveConnection } = await import('../src/connection.mjs');
    const c = saveConnection({ APPLYPILOT_BACKEND: 'claude-code', APPLYPILOT_MODEL: 'Claude Opus 5.5', COPILOT_MODEL: 'leaked' });
    assert.equal(c.backend, 'claude-code');
    assert.equal(c.values.APPLYPILOT_MODEL, 'claude-opus-5-5');
    assert.equal(JSON.parse(readFileSync(join(process.env.APPLYPILOT_HOME, 'connection.json'), 'utf8')).COPILOT_MODEL, undefined);
  } finally { for (const k of ['APPLYPILOT_BACKEND', 'APPLYPILOT_MODEL', 'COPILOT_MODEL']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

test('resume parser: contact details by rules, a clean PDF page from Markdown, PDF file name', async () => {
  const { contactFrom, resumeHtml } = await import('../src/candidate/resume.mjs');
  const c = contactFrom('Jane Q Doe\njane.doe@mail.com | +91 98450 12345 | linkedin.com/in/jane-doe | github.com/janedoe\nBackend Engineer\nAcme Corp 2019 - 2023');
  assert.equal(c.name, 'Jane Q Doe');
  assert.equal(c.email, 'jane.doe@mail.com');
  assert.equal(c.phone, '+91 98450 12345');
  assert.equal(c.linkedin, 'https://linkedin.com/in/jane-doe');
  assert.equal(c.github, 'https://github.com/janedoe');
  assert.equal(contactFrom('# Sam Lee\nsam@x.io').name, 'Sam Lee');
  assert.equal(contactFrom('Worked 2015 - 2020 at a place').phone, null);
  const html = resumeHtml('# Jane Doe\n## Experience\n- Built **fast** things\n<script>x</script>');
  assert.match(html, /<h1>Jane Doe<\/h1>/);
  assert.match(html, /<li>Built <b>fast<\/b> things<\/li>/);
  assert.doesNotMatch(html, /<script>x/);
});

test('saved answers match the same question across wording and "required" marks', async () => {
  const { savedAnswer, qkey } = await import('../src/candidate/onboarding.mjs');
  const p = { extraAnswers: [{ question: 'Are you willing to work night shifts?', answer: 'Yes' }] };
  assert.equal(savedAnswer(p, 'Are you willing to work night shifts? *'), 'Yes');
  assert.equal(savedAnswer(p, 'are you willing to work NIGHT shifts (required)'), 'Yes');
  assert.equal(savedAnswer(p, 'Do you have a driving licence?'), null);
  assert.equal(qkey('Notice period?*'), 'notice period');
});

test('resume parser: links behind words, any web address, years from dates, known answers', async () => {
  const { contactFrom } = await import('../src/candidate/resume.mjs');
  const c = contactFrom('A B\nBengaluru | LinkedIn | GitHub | Portfolio\n\nLinks in the document:\n- LinkedIn: https://www.linkedin.com/in/a-b-123/\n- GitHub: https://github.com/ab/Project\n- GitHub: https://github.com/ab\n- Portfolio: https://ab.vercel.app/');
  assert.equal(c.linkedin, 'https://www.linkedin.com/in/a-b-123/');
  assert.equal(c.github, 'https://github.com/ab');
  assert.ok(c.links.includes('https://ab.vercel.app/'));
  const { yearsFrom, knownAnswer } = await import('../src/candidate/onboarding.mjs');
  assert.equal(yearsFrom([{ title: 'Engineer', start: 'Jan 2020', end: 'Jan 2023' }, { title: 'SDE Intern', start: 'May 2019', end: 'Jul 2019' }]), 3);
  assert.equal(yearsFrom([{ title: 'Dev', start: 'Jan 2020', end: 'Dec 2021' }, { title: 'Dev', start: 'Jun 2021', end: 'Jan 2023' }]), 3);
  assert.equal(yearsFrom([]), null);
  const p = { answers: { noticePeriod: '30 days', linkedin: 'https://linkedin.com/in/x' }, extraAnswers: [] };
  assert.equal(knownAnswer(p, 'What is your notice period, and is it negotiable?'), '30 days');
  assert.equal(knownAnswer(p, 'LinkedIn profile URL'), 'https://linkedin.com/in/x');
  assert.equal(knownAnswer(p, 'Current CTC?'), null);
});

test('activity: what is happening now, pause holds at the next step, stop ends only the current application', async () => {
  const act = await import('../src/activity.mjs');
  act.begin({ appId: 'x1', company: 'Acme', title: 'Engineer', score: 80 });
  act.step('Filling the form', 'quick_fill');
  let snap = act.snapshot();
  assert.equal(snap.now.company, 'Acme'); assert.equal(snap.now.step, 'Filling the form'); assert.equal(snap.now.steps, 1);
  await act.checkpoint(); // not paused, not stopped: passes
  act.setPaused(true);
  let passed = false;
  const held = act.checkpoint().then(() => { passed = true; });
  await new Promise((r) => setTimeout(r, 900));
  assert.equal(passed, false, 'paused work waits');
  act.setPaused(false);
  await held; assert.equal(passed, true);
  act.cancelCurrent();
  await assert.rejects(act.checkpoint(), (e) => e instanceof act.Cancelled);
  act.end('stopped');
  assert.equal(act.snapshot().now, null);
  act.begin({ appId: 'x2', company: 'Beta', title: 'Dev' });
  await act.checkpoint(); // the stop was for x1 only
  act.end('applied');
  assert.ok(act.snapshot().feed.some((f) => f.kind === 'ok' && /Beta/.test(f.text)));
});

test('bestOption matches what the person means to the option on screen', async () => {
  const { bestOption } = await import('../src/candidate/quickfill.mjs');
  assert.equal(bestOption('He/Him', ['She / Her', 'He / Him', 'They / Them']), 'He / Him');
  assert.equal(bestOption('India', ['Indonesia', 'India (+91)', 'Ireland']), 'India (+91)');
  assert.equal(bestOption('Yes', ['No', 'Yes, I am authorised']), 'Yes, I am authorised');
  assert.equal(bestOption('Bachelor of Technology', ["Master's degree", "Bachelor's degree"]), "Bachelor's degree");
  assert.equal(bestOption('Klingon', ['English', 'Hindi']), null);
});

test('retryGuard stops a field after two failures and resets on success', async () => {
  const { retryGuard } = await import('../src/candidate/apply.mjs');
  const guard = retryGuard();
  let calls = 0;
  const fail = () => { calls++; return { status: 'no_match', options: ['A', 'B'] }; };
  assert.match((await guard('Pronouns', fail)).advice, /listed options/);
  assert.match((await guard('pronouns:', fail)).advice, /stop trying/);
  const third = await guard('Pronouns', fail);
  assert.equal(third.status, 'gave_up');
  assert.equal(calls, 2, 'the third try is not run at all');
  assert.equal((await guard('Visa status', () => ({ status: 'picked' }))).status, 'picked');
});

test('retryGuard does a stuck field by hand once before giving it up, and says so', async () => {
  const { retryGuard } = await import('../src/candidate/apply.mjs');
  const guard = retryGuard();
  const fail = () => ({ status: 'no_match' });
  let hand = 0;
  const rescue = async () => { hand++; return { status: 'filled', tried: ['clicked and typed'] }; };
  assert.equal((await guard('Degree', fail, rescue)).status, 'no_match');
  assert.equal(hand, 0, 'the first failure gets one more normal try');
  const second = await guard('Degree', fail, rescue);
  assert.equal(second.status, 'filled');
  assert.match(second.rescued, /by hand/);
  const stuck = await guard('Country', fail, async () => ({ status: 'not_kept', tried: ['x'] }));
  assert.equal(stuck.status, 'no_match');
  const again = await guard('Country', fail, async () => ({ status: 'not_kept', tried: ['x'] }));
  assert.equal(again.byHand.status, 'not_kept');
  assert.match(again.advice, /stop trying/);
});

test('a date refused in one format is tried in the other common ones; field matching prefers the real label', async () => {
  const { dateForms, findField } = await import('../src/candidate/quickfill.mjs');
  assert.deepEqual(dateForms('2027-01-15'), ['2027-01-15', '15/01/2027', '01/15/2027', '15-01-2027']);
  assert.deepEqual(dateForms('as soon as possible'), ['as soon as possible']);
  const fields = [{ label: 'Personal information. First Name, Last Name, Degree, Country and Area of Study are asked on the next steps', group: '' }, { label: 'First Name', group: '' }, { label: 'Degree', group: '', dlg: true }];
  assert.equal(findField(fields, 'Degree').label, 'Degree');
  assert.equal(findField(fields, 'first name').label, 'First Name');
  assert.equal(findField(fields, 'Salary'), null);
});

test('ledger: the same job from another site or link is recognised; applied jobs are never applied to again', async () => {
  const { jobKey, seenBefore, appliedBefore } = await import('../src/candidate/ledger.mjs');
  const { db } = await import('../src/store.mjs');
  assert.equal(jobKey({ company: 'Smartstream Limited', title: 'SMSTR76 - Senior Software Engineer' }), jobKey({ company: 'SmartStream', title: 'Sr. Software Engineer' }));
  assert.equal(jobKey({ company: 'Acme GmbH', title: 'ML Engineer (m/w/d)' }), jobKey({ company: 'acme', title: 'ML Engineer' }));
  assert.notEqual(jobKey({ company: 'Acme', title: 'ML Engineer' }), jobKey({ company: 'Acme', title: 'Data Engineer' }));
  assert.equal(jobKey({ company: 'Unknown', title: 'ML Engineer' }), '');
  db.jobs.put({ id: 'job_led1', company: 'Ledger Co', title: 'LLM Engineer', url: 'https://a.example/1' });
  db.applications.put({ id: 'app_led1', jobId: 'job_led1', company: 'Ledger Co', title: 'LLM Engineer', status: 'applied', appliedAt: '2026-12-01T10:00:00Z' });
  const seen = seenBefore();
  assert.ok(seen.has({ id: 'job_other', company: 'Ledger Co Pvt Ltd', title: 'LLM Engineer' }), 'same job on another portal');
  assert.ok(!seen.has({ id: 'job_new', company: 'Ledger Co', title: 'Platform Engineer' }));
  assert.equal(appliedBefore({ id: 'job_other', company: 'LEDGER CO', title: 'llm engineer' }, 'app_other')?.id, 'app_led1');
  assert.equal(appliedBefore({ id: 'job_led1', company: 'Ledger Co', title: 'LLM Engineer' }, 'app_led1'), null, 'its own record does not count');
});

test('ledger: country is part of the key, so applying in one country never hides the same role elsewhere', async () => {
  const { jobKey, appliedBefore } = await import('../src/candidate/ledger.mjs');
  const { db } = await import('../src/store.mjs');
  // Same company, same title, three different countries: three different openings.
  assert.notEqual(jobKey({ company: 'Globex', title: 'Software Engineer', location: 'Bengaluru, India' }), jobKey({ company: 'Globex', title: 'Software Engineer', location: 'London, UK' }));
  assert.notEqual(jobKey({ company: 'Globex', title: 'Software Engineer', location: 'London, UK' }), jobKey({ company: 'Globex', title: 'Software Engineer', location: 'Amsterdam, Netherlands' }));
  // Same company, same title, same country, different portal/listing: still the same key (dedupe still works).
  assert.equal(jobKey({ company: 'Globex', title: 'Software Engineer', location: 'Bengaluru, India' }), jobKey({ company: 'Globex Pvt Ltd', title: 'Software Engineer', location: 'Bengaluru' }));
  db.jobs.put({ id: 'job_in1', company: 'Globex', title: 'Software Engineer', location: 'Bengaluru, India' });
  db.applications.put({ id: 'app_in1', jobId: 'job_in1', company: 'Globex', title: 'Software Engineer', location: 'Bengaluru, India', status: 'applied', appliedAt: '2026-12-01T10:00:00Z' });
  // The UK opening at the same company is not blocked by the India application.
  assert.equal(appliedBefore({ id: 'job_gb1', company: 'Globex', title: 'Software Engineer', location: 'London, UK' }), null);
  // Another portal's listing of the same India opening is still recognised and blocked.
  assert.equal(appliedBefore({ id: 'job_in2', company: 'Globex Technologies', title: 'Software Engineer', location: 'Bengaluru' })?.id, 'app_in1');
});

test('analytics: funnel counts, response rate and median time-to-first-response, from data already tracked', async () => {
  const { db } = await import('../src/store.mjs');
  const { analytics } = await import('../src/candidate/analytics.mjs');
  // A distinct portal/country pair so this fixture's group is never mixed up with another test's applications.
  const put = (n, over) => {
    db.jobs.put({ id: `job_an_${n}`, company: `AnalyticsCo${n}`, title: 'Engineer', location: 'Oslo, Norway', source: 'zzzportal:test' });
    db.applications.put({ id: `app_an_${n}`, jobId: `job_an_${n}`, company: `AnalyticsCo${n}`, title: 'Engineer', history: [], ...over });
  };
  // Replied after 3 days (moved to interviewing).
  put(1, { status: 'interviewing', appliedAt: '2026-11-01T00:00:00Z', history: [{ at: '2026-11-01T00:00:00Z', to: 'applied' }, { at: '2026-11-04T00:00:00Z', to: 'interviewing' }] });
  // Applied, nothing back yet.
  put(2, { status: 'applied', appliedAt: '2026-11-05T00:00:00Z', history: [{ at: '2026-11-05T00:00:00Z', to: 'applied' }] });
  const a = analytics();
  assert.equal(a.medianDaysToFirstResponse, 3, 'the still-waiting application does not drag the median down');
  const portal = a.byPortal.find((p) => p.key === 'zzzportal');
  assert.ok(portal, 'a portal with 2+ applications is shown');
  assert.equal(portal.applied, 2);
  assert.equal(portal.responded, 1);
  assert.equal(portal.responseRate, 0.5);
  const country = a.byCountry.find((c) => c.key === 'NO');
  assert.ok(country, 'a country with 2+ applications is shown');
  assert.equal(country.applied, 2);
});

test('apply() refuses a job already applied to through another link', async () => {
  const { db } = await import('../src/store.mjs');
  const { apply } = await import('../src/candidate/apply.mjs');
  db.jobs.put({ id: 'job_led2', company: 'Ledger Co', title: 'LLM Engineer', url: 'https://b.example/2' });
  db.applications.put({ id: 'app_led2', jobId: 'job_led2', profileId: 'me', company: 'Ledger Co', title: 'LLM Engineer', status: 'shortlisted', verdict: 'apply' });
  const r = await apply('app_led2', { force: true });
  assert.equal(r.status, 'blocked');
  assert.match(r.reason, /already applied/);
  assert.equal(db.applications.get('app_led2').status, 'skipped');
});

test('Apply all keeps its list across a pause and refuses an empty list', async () => {
  const ap = await import('../src/candidate/autopilot.mjs');
  assert.throws(() => ap.applyAll(['app_led1']), /nothing left/); // already applied
  const { db } = await import('../src/store.mjs');
  db.settings.put({ id: 'apply-all', ids: ['a1', 'a2', 'a3'], done: { a1: { outcome: 'applied', at: '2026-12-01T00:00:00Z' } }, status: 'running', startedAt: '2026-12-01T00:00:00Z' });
  const q = ap.queueStatus();
  assert.equal(q.status, 'paused', 'a list that was running when ApplyPilot closed waits for Resume');
  assert.equal(q.left, 2);
  assert.equal(q.total, 3);
  db.settings.put({ id: 'apply-all', ids: [], done: {}, status: 'finished' });
});

test('titleFits: whole words, plurals, and no sales/delivery/marketing roles for an engineer', async () => {
  const { titleFits } = await import('../src/sources.mjs');
  const prefs = { roles: ['LLM Engineer'], titleKeywords: ['llm', 'ai engineer', 'rag', 'software engineer'], fitRules: { excludeRoleTypes: ['intern', 'sales'] } };
  for (const t of ['AI/ML Engineer', 'Senior LLMs Engineer', 'RAG Engineer', 'Software Engineer II']) assert.ok(titleFits(t, prefs), t);
  for (const t of ['Storage Engineer', 'Delivery Manager - AI', 'GenAI Delivery Lead', 'AI Sales Engineer', 'Pre-Sales Architect (LLM)', 'Software Engineer Intern', 'Marketing Data Scientist (LLM)']) assert.ok(!titleFits(t, prefs), t);
  // A person who looks for marketing roles keeps them.
  assert.ok(titleFits('Product Marketing Manager', { roles: ['Product Marketing Manager'], titleKeywords: ['marketing'] }));
});

test('discover judges each job as it arrives, tags it with the search, and never brings a seen job back', async () => {
  process.env.APPLYPILOT_BACKEND = 'mock';
  const { db } = await import('../src/store.mjs');
  const { discover } = await import('../src/candidate/jobs.mjs');
  db.profiles.put({ id: 'disc', facts: { name: 'Test Person', skills: [{ name: 'python' }], experience: [] }, preferences: { roles: ['LLM Engineer'], titleKeywords: ['llm'], countries: [], sources: [] }, answers: {} });
  db.requisitions.put({ id: 'req_disc1', status: 'open', company: 'Native Co', location: 'Remote', remote: true, description: 'Build LLM systems with python. '.repeat(20), rubric: { title: 'LLM Engineer', criteria: [] } });
  db.requisitions.put({ id: 'req_disc2', status: 'open', company: 'Native Co', location: 'Remote', remote: true, description: 'Sell things. '.repeat(40), rubric: { title: 'Inside Sales Executive', criteria: [] } });
  const progress = [];
  const r = await discover({ profileId: 'disc', searchId: 's_test', onProgress: (t) => progress.push(t) });
  assert.equal(r.evaluated, 1, 'the sales role is filtered out by title before judging');
  assert.equal(db.applications.get('app_native_req_disc1').searchId, 's_test');
  assert.ok(progress.some((t) => /^Judging fit 1/.test(t)));
  assert.ok(progress.some((t) => /\(fit \d+\): Native Co/.test(t)), 'each judged job is announced as it is judged');
  const again = await discover({ profileId: 'disc', searchId: 's_test2' });
  assert.equal(again.evaluated, 0, 'a job seen before is not judged again');
  assert.equal(again.seenBefore, 1, 'the judged job counts as seen; the filtered sales role is simply filtered again');
  delete process.env.APPLYPILOT_BACKEND;
});
