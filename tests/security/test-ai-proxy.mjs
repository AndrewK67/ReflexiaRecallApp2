// AI proxy regression test (security audit RFX-03). Run: npm run test:ai
// Uses a fake Gemini endpoint; needs no real key and costs nothing.
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hello from mock Gemini' }] } }] }), { status: 200 });
};

const { default: handler } = await import(new URL("../../netlify/functions/ai.mts", import.meta.url));
let fails = 0;
const check = (l, ok, d='') => { console.log(`  ${ok?'ok  ':'FAIL'}  ${l}${d?' — '+d:''}`); if(!ok) fails++; };
const req = (body, { origin = 'https://reflexia-recall.netlify.app', method = 'POST', ip = '1.2.3.4' } = {}) =>
  new Request('https://reflexia-recall.netlify.app/.netlify/functions/ai', { method, headers: { 'content-type': 'application/json', origin, 'x-nf-client-connection-ip': ip }, body: method === 'POST' ? JSON.stringify(body) : undefined });

delete process.env.GEMINI_API_KEY; process.env.VITE_AI_ENABLED = 'true';
check('no key configured → 503', (await handler(req({ prompt: 'hi' }))).status === 503);
process.env.GEMINI_API_KEY = 'AIza-test-key-never-real'; delete process.env.VITE_AI_ENABLED;
check('key present but AI not switched on → 503, Gemini never called', (await handler(req({ prompt: 'hi' }))).status === 503 && calls.length === 0);
process.env.VITE_AI_ENABLED = 'true';

let r = await handler(req({ prompt: 'Coach me' }));
const j = await r.json();
check('valid request returns text', r.status === 200 && j.text === 'Hello from mock Gemini', JSON.stringify(j));
check('key sent in header, not URL', calls[0].headers['x-goog-api-key'] === 'AIza-test-key-never-real' && !calls[0].url.includes('key='));
check('default model is gemini-3.5-flash-lite', calls[0].url.includes('/models/gemini-3.5-flash-lite:'));
check('output tokens capped at 700', calls[0].body.generationConfig.maxOutputTokens === 700);
check('response never contains the key', !JSON.stringify(j).includes('AIza'));

check('deploy-preview origin allowed (same site)', (await handler(new Request('https://deploy-preview-3--reflexia-recall.netlify.app/.netlify/functions/ai', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://deploy-preview-3--reflexia-recall.netlify.app', 'x-nf-client-connection-ip': '7.7.7.7' }, body: JSON.stringify({ prompt: 'x' }) }))).status === 200);
check('other website origin → 403', (await handler(req({ prompt: 'x' }, { origin: 'https://evil.example' }))).status === 403);
check('GET → 405', (await handler(req(null, { method: 'GET' }))).status === 405);
check('empty prompt → 400', (await handler(req({ prompt: '  ' }))).status === 400);
check('oversized prompt → 413', (await handler(req({ prompt: 'x'.repeat(16001) }))).status === 413);
r = await handler(req({ prompt: 'x', temperature: 9 })); check('temperature clamped to ≤1', calls.at(-1).body.generationConfig.temperature === 1);

let last; for (let i = 0; i < 31; i++) last = await handler(req({ prompt: 'spam' }, { ip: '9.9.9.9' }));
check('31st request in an hour from one IP → 429', last.status === 429, `HTTP ${last.status}`);

globalThis.fetch = async () => new Response(JSON.stringify({ error: { status: 'PERMISSION_DENIED', message: 'API key AIza-test-key-never-real invalid' } }), { status: 403 });
r = await handler(req({ prompt: 'x' }, { ip: '5.5.5.5' })); const e = await r.text();
check('upstream error → 502 without leaking details', r.status === 502 && !e.includes('AIza'), e);
console.log(fails ? `\n${fails} FAILED` : '\nPASS'); process.exit(fails ? 1 : 0);
