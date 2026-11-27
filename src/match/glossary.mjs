// Skill normalization: canonical names, aliases, and related skills (partial credit).
// A seed glossary; extend it with taxonomy imports (ESCO / O*NET) or learned entries via addTerms().
// Entry: [canonical, aliases[], related[]]. Related links are symmetric and give partial credit.
const SEED = [
  // languages
  ['python', ['py', 'python3'], ['django', 'flask', 'fastapi', 'pandas']],
  ['java', ['j2ee', 'java ee', 'core java'], ['spring', 'kotlin', 'jvm']],
  ['javascript', ['js', 'ecmascript', 'es6'], ['typescript', 'node.js', 'react', 'angular']],
  ['typescript', ['ts'], ['javascript']],
  ['c#', ['csharp', 'c sharp'], ['.net']],
  ['.net', ['dotnet', 'asp.net', '.net core', 'asp.net mvc', 'vb.net'], ['c#']],
  ['c++', ['cpp'], ['c']],
  ['c', ['ansi c'], ['c++']],
  ['go', ['golang'], []],
  ['ruby', ['ruby on rails', 'rails'], []],
  ['php', ['laravel'], []],
  ['scala', [], ['spark', 'java']],
  ['kotlin', [], ['java', 'android']],
  ['swift', [], ['ios']],
  ['r', ['r programming'], ['statistics']],
  ['sql', ['t-sql', 'pl/sql', 'plsql', 'tsql', 'structured query language'], ['relational databases']],
  ['shell scripting', ['bash', 'shell', 'powershell', 'unix scripting'], ['linux']],
  ['cobol', [], ['mainframe']],
  // frameworks / platforms
  ['spring', ['spring boot', 'spring mvc'], ['java']],
  ['django', [], ['python']],
  ['flask', [], ['python']],
  ['fastapi', [], ['python']],
  ['react', ['react.js', 'reactjs'], ['javascript', 'frontend development']],
  ['angular', ['angularjs', 'angular.js'], ['javascript', 'frontend development']],
  ['vue', ['vue.js', 'vuejs'], ['javascript', 'frontend development']],
  ['node.js', ['node', 'nodejs', 'express', 'express.js'], ['javascript', 'backend development']],
  ['salesforce', ['sfdc', 'salesforce.com', 'apex', 'lightning', 'vlocity'], ['crm']],
  ['sap', ['sap erp', 'sap r/3', 's/4hana', 'sap s/4hana'], ['erp', 'sap fi']],
  ['sap fi', ['sap fico', 'sap fi/co', 'sap finance'], ['sap', 'general ledger']],
  ['mainframe', ['z/os', 'jcl', 'cics', 'db2 mainframe'], ['cobol']],
  ['ios', ['iphone development'], ['swift', 'mobile development']],
  ['android', ['android development'], ['kotlin', 'java', 'mobile development']],
  // data
  ['relational databases', ['rdbms', 'relational database'], ['sql', 'postgresql', 'mysql', 'oracle database', 'sql server']],
  ['postgresql', ['postgres', 'psql'], ['relational databases', 'sql']],
  ['mysql', ['mariadb'], ['relational databases', 'sql']],
  ['oracle database', ['oracle db', 'oracle'], ['relational databases', 'sql']],
  ['sql server', ['mssql', 'ms sql', 'microsoft sql server', 'ssms'], ['relational databases', 'sql']],
  ['nosql', ['mongodb', 'cassandra', 'dynamodb', 'couchbase'], []],
  ['redis', [], ['caching']],
  ['spark', ['apache spark', 'pyspark'], ['big data', 'scala']],
  ['hadoop', ['hdfs', 'hive', 'mapreduce'], ['big data']],
  ['big data', [], ['spark', 'hadoop']],
  ['event streaming', ['kafka', 'apache kafka', 'pulsar', 'kinesis', 'rabbitmq', 'message queues', 'messaging', 'pub/sub'], ['distributed systems']],
  ['etl', ['data pipelines', 'data integration', 'informatica', 'ssis', 'talend'], ['data engineering']],
  ['data engineering', [], ['etl', 'spark', 'data warehousing']],
  ['data warehousing', ['data warehouse', 'snowflake', 'redshift', 'bigquery', 'teradata'], ['data engineering']],
  ['data analysis', ['data analytics', 'analytics', 'data analyst'], ['excel', 'sql', 'business intelligence', 'statistics']],
  ['business intelligence', ['bi', 'tableau', 'power bi', 'powerbi', 'qlik', 'looker', 'cognos', 'ssrs', 'reporting'], ['data analysis']],
  ['machine learning', ['ml', 'deep learning', 'scikit-learn', 'tensorflow', 'pytorch'], ['statistics', 'python']],
  ['statistics', ['statistical analysis'], ['data analysis', 'machine learning', 'r']],
  ['excel', ['ms excel', 'microsoft excel', 'advanced excel', 'vlookup', 'pivot tables'], ['data analysis']],
  // cloud / devops
  ['aws', ['amazon web services', 'ec2', 's3', 'lambda', 'cloudformation'], ['cloud']],
  ['azure', ['microsoft azure'], ['cloud']],
  ['gcp', ['google cloud', 'google cloud platform'], ['cloud']],
  ['cloud', ['cloud computing', 'public cloud'], ['aws', 'azure', 'gcp']],
  ['docker', ['containers', 'containerization'], ['kubernetes']],
  ['kubernetes', ['k8s', 'openshift', 'eks', 'aks', 'gke'], ['docker']],
  ['terraform', ['infrastructure as code', 'iac'], ['cloud']],
  ['ci/cd', ['jenkins', 'gitlab ci', 'github actions', 'continuous integration', 'continuous delivery', 'azure devops pipelines'], ['devops']],
  ['devops', [], ['ci/cd', 'docker', 'kubernetes']],
  ['linux', ['unix', 'red hat', 'rhel', 'ubuntu'], ['shell scripting']],
  ['aix', ['ibm aix'], ['linux']],
  ['git', ['github', 'gitlab', 'bitbucket', 'version control', 'svn', 'tfs'], []],
  // engineering practice
  ['backend development', ['server-side development', 'back-end development', 'apis', 'rest apis', 'restful services', 'web services', 'microservices'], ['distributed systems']],
  ['frontend development', ['front-end development', 'ui development', 'html', 'css', 'web development'], ['javascript']],
  ['distributed systems', ['high availability', 'scalability', 'low latency', 'high-volume transaction processing'], ['backend development', 'event streaming']],
  ['software testing', ['qa', 'quality assurance', 'test automation', 'selenium', 'manual testing', 'regression testing', 'test cases', 'test plans'], ['user acceptance testing']],
  ['user acceptance testing', ['uat', 'acceptance testing'], ['software testing', 'business analysis']],
  ['mobile development', [], ['ios', 'android']],
  ['system design', ['software architecture', 'solution architecture', 'architecture'], ['distributed systems']],
  ['agile', ['scrum', 'kanban', 'safe', 'sprint planning'], ['project management']],
  // business analysis / management
  ['business analysis', ['business analyst', 'requirements gathering', 'requirements analysis', 'requirements elicitation', 'brd', 'frd', 'business requirements', 'functional requirements', 'jad sessions', 'user stories', 'gap analysis'], ['process improvement', 'user acceptance testing', 'stakeholder management']],
  ['process improvement', ['business process improvement', 'process optimization', 'process mapping', 'process modeling', 'bpmn', 'lean', 'six sigma', 'workflow optimization'], ['business analysis']],
  ['project management', ['program management', 'pmp', 'project planning', 'project coordination', 'ms project', 'jira'], ['agile', 'stakeholder management']],
  ['stakeholder management', ['stakeholder communication', 'client management', 'cross-functional collaboration', 'executive communication'], ['project management', 'business analysis']],
  ['people management', ['team leadership', 'team lead', 'managing teams', 'mentoring', 'coaching', 'direct reports', 'hiring', 'performance reviews', 'led a team'], ['project management']],
  ['product management', ['product owner', 'roadmap', 'product roadmap', 'backlog management'], ['agile', 'stakeholder management']],
  ['crm', ['customer relationship management', 'dynamics crm', 'hubspot'], ['salesforce']],
  ['erp', ['enterprise resource planning', 'oracle ebs', 'netsuite', 'dynamics 365', 'peoplesoft'], ['sap']],
  // finance / accounting
  ['general ledger', ['gl', 'journal entries', 'gl reconciliation', 'chart of accounts'], ['accounting', 'month-end close']],
  ['month-end close', ['month end close', 'financial close', 'period close', 'closing process', 'cut-off'], ['general ledger', 'accounting']],
  ['account reconciliation', ['reconciliations', 'bank reconciliation', 'balance sheet reconciliation'], ['general ledger', 'accounting']],
  ['accounting', ['accountant', 'bookkeeping', 'accounts payable', 'accounts receivable', 'ap', 'ar'], ['general ledger', 'gaap']],
  ['gaap', ['us gaap', 'ifrs', 'accounting standards'], ['accounting']],
  ['financial analysis', ['financial reporting', 'variance analysis', 'fp&a', 'budgeting', 'forecasting', 'margin analysis', 'profitability analysis'], ['accounting', 'excel']],
  ['tax', ['tax preparation', 'sales tax', 'tax compliance', 'income tax'], ['accounting']],
  ['audit', ['internal audit', 'external audit', 'sox', 'sarbanes-oxley', 'internal controls'], ['accounting']],
  ['quickbooks', ['quick books'], ['accounting']],
  ['payments', ['payment processing', 'card payments', 'acquiring', 'merchant acquiring', 'fintech', 'banking', 'financial services'], []],
  // other common
  ['customer service', ['customer support', 'client service', 'call center'], []],
  ['sales', ['business development', 'account management', 'lead generation'], ['crm']],
  ['healthcare', ['clinical', 'hipaa', 'ehr', 'epic', 'healthcare it'], []],
  ['public sector', ['government', 'state agency', 'federal'], []],
  ['security', ['cybersecurity', 'information security', 'iam', 'vulnerability management', 'siem'], []],
  ['networking', ['tcp/ip', 'cisco', 'network administration', 'dns', 'lan/wan'], []],
];

const norm = (s) => String(s).toLowerCase().replace(/[“”"'`]/g, '').replace(/\s*\/\s*/g, '/').replace(/[^a-z0-9+#./& -]+/g, ' ').replace(/\s+/g, ' ').trim();

const canonOf = new Map(); // normalized term -> canonical
const related = new Map(); // canonical -> Set(canonical)
export function addTerms(entries) {
  for (const [canon, aliases = [], rel = []] of entries) {
    const c = norm(canon);
    canonOf.set(c, c);
    for (const a of aliases) canonOf.set(norm(a), c);
    if (!related.has(c)) related.set(c, new Set());
    for (const r of rel) {
      const rc = norm(r);
      related.get(c).add(rc);
      if (!related.has(rc)) related.set(rc, new Set());
      related.get(rc).add(c);
    }
  }
}
addTerms(SEED);

/** Canonical form of a skill string. Unknown terms keep their normalized text (and can still match exactly). */
export function canonical(term) {
  const n = norm(term);
  if (canonOf.has(n)) return canonOf.get(n);
  // Strip common decorations: "experience with X", "X development", "X programming", plural
  const stripped = n.replace(/^(experience (with|in) |knowledge of |proficiency (in|with) |strong |advanced |working knowledge of )/, '')
    .replace(/ (programming|development|experience|skills|knowledge)$/, '').replace(/s$/, '');
  const unvendored = stripped.replace(/^(apache|microsoft|ms|amazon|aws|google|ibm|oracle|adobe|atlassian) /, '');
  return canonOf.get(stripped) || canonOf.get(`${stripped}s`) || canonOf.get(unvendored) || stripped;
}

export const known = (term) => canonOf.has(norm(term)) || canonOf.has(canonical(term));

/** 1 = same skill (exact or alias), 0.6 = related, 0 = unrelated. */
export function relation(a, b) {
  const ca = canonical(a); const cb = canonical(b);
  if (ca === cb) return 1;
  if (related.get(ca)?.has(cb)) return 0.6;
  return 0;
}

/** Same skill, related, or siblings under a shared related skill (e.g. MariaDB and PostgreSQL). Used for routing, not credit. */
export function near(a, b) {
  if (relation(a, b)) return true;
  const ra = related.get(canonical(a)); const rb = related.get(canonical(b));
  return !!(ra && rb && [...ra].some((x) => rb.has(x)));
}

export const tokens = (s) => new Set(norm(s).split(/[ /]+/).filter((w) => w.length > 2 && !STOP.has(w)));
const STOP = new Set('and the for with from that this have has into able strong experience knowledge years year work working skills skill using use ability including must plus preferred required other various'.split(' '));
