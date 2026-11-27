import { createServer } from 'node:http';

// A local stand-in for an OpenAI-compatible /chat/completions endpoint, used to test the openai backend
// without a real key. It answers with a value built from the request's JSON Schema, records every request,
// and can reject a parameter once to exercise the backend's fallback.
function sample(s) {
  if (!s) return null;
  if (s.enum) return s.enum[0];
  const t = Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
  if (s.anyOf) return sample(s.anyOf.find((x) => x.type !== 'null') || s.anyOf[0]);
  if (t === 'object') return Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, sample(v)]));
  if (t === 'array') return [];
  if (t === 'number' || t === 'integer') return 3;
  if (t === 'boolean') return false;
  if (t === 'string') return 'x';
  return null;
}

export function startMock({ rejectOnce = 'reasoning_effort', model = 'gpt-mock-1' } = {}) {
  const requests = [];
  let rejected = false;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      requests.push({ url: req.url, headers: req.headers, body: b });
      if (rejectOnce && !rejected && b[rejectOnce] !== undefined) {
        rejected = true;
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: `Unsupported parameter: '${rejectOnce}'` } }));
      }
      const schema = b.response_format?.json_schema?.schema;
      const content = schema ? JSON.stringify(sample(schema)) : b.response_format?.type === 'json_object' ? '{}' : 'plain text answer';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => server.close() })));
}

// Standalone: node test/mock-openai.mjs  -> prints the base URL and serves until killed
if (process.argv[1]?.endsWith('mock-openai.mjs')) {
  const m = await startMock({ rejectOnce: null, model: process.env.OPENAI_MODEL || 'gpt-mock-1' });
  console.log(m.url);
}
