// netlify/functions/ai.mts
//
// Server-side AI proxy (security audit RFX-03, 28 Nov 2026).
//
// WHY: Vite compiles every VITE_* variable into the public JavaScript, so a
// Gemini key used from the browser is readable by every visitor. The key now
// lives only here, in the Netlify environment as GEMINI_API_KEY (no VITE_).
//
// The browser POSTs { prompt, temperature? } to /.netlify/functions/ai and
// gets back { text }. Model, token budget and limits are fixed server-side.
//
// Netlify environment variables (Site settings → Environment variables):
//   GEMINI_API_KEY      required; never prefix with VITE_
//   GEMINI_MODEL        optional, default "gemini-3.5-flash-lite"
//   AI_ALLOWED_ORIGINS  optional, comma-separated extra origins (e.g. the
//                       Capacitor app's https://localhost)
//
// SWITCH: the function refuses to call Gemini unless VITE_AI_ENABLED=true (the
// same flag that turns AI on in the app) or AI_ENABLED=true is set. A key left
// in the environment therefore can't be spent while AI is meant to be off.
//
// LIMITS: the per-IP limiter below lives in one function instance's memory, so
// it slows casual abuse but is not a hard global cap. The real backstop is a
// budget alert and spend cap on the Google Cloud project that owns the key.

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MAX_PROMPT_CHARS = 16_000;
const MAX_OUTPUT_TOKENS = 700;
const RATE_LIMIT = 30; // requests per IP per window, per instance
const RATE_WINDOW_MS = 60 * 60 * 1000;

const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (recent.length >= RATE_LIMIT) {
    hits.set(ip, recent);
    return true;
  }
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5_000) hits.clear(); // keep memory bounded
  return false;
}

function allowedOrigins(req: Request): Set<string> {
  // The page calling us must be served from this same site (production or a
  // deploy preview), or be listed in AI_ALLOWED_ORIGINS (e.g. the Android app).
  const own = new URL(req.url).origin;
  const extra = (process.env.AI_ALLOWED_ORIGINS ?? '').split(',');
  return new Set([own, ...extra].map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
}

/** AI must be deliberately switched on; a stored key alone is not enough. */
function aiSwitchedOn(): boolean {
  return process.env.VITE_AI_ENABLED === 'true' || process.env.AI_ENABLED === 'true';
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export default async (req: Request) => {
  if (req.method !== 'POST') return json(405, { error: 'Method not allowed.' });

  const key = process.env.GEMINI_API_KEY;
  if (!key || !aiSwitchedOn()) return json(503, { error: 'AI is not switched on.' });

  // Only our own pages may call this from a browser.
  const origin = (req.headers.get('origin') ?? '').replace(/\/$/, '');
  if (!allowedOrigins(req).has(origin)) return json(403, { error: 'Forbidden.' });

  const ip = req.headers.get('x-nf-client-connection-ip') ?? 'unknown';
  if (rateLimited(ip)) return json(429, { error: 'Too many AI requests. Try again later.' });

  let prompt = '';
  let temperature = 0.6;
  try {
    const body = (await req.json()) as { prompt?: unknown; temperature?: unknown };
    prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (typeof body.temperature === 'number') temperature = Math.min(1, Math.max(0, body.temperature));
  } catch {
    return json(400, { error: 'Invalid request.' });
  }
  if (!prompt.trim()) return json(400, { error: 'Empty prompt.' });
  if (prompt.length > MAX_PROMPT_CHARS) return json(413, { error: 'Prompt too long.' });

  const model = process.env.GEMINI_MODEL || DEFAULT_MODEL;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        // Key in a header, not the URL, so it never appears in request logs.
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature, maxOutputTokens: MAX_OUTPUT_TOKENS },
        }),
      }
    );
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      console.warn('Gemini error', res.status, data?.error?.status);
      return json(502, { error: 'AI service error.' });
    }
    const text = (data?.candidates?.[0]?.content?.parts ?? [])
      .map((p: any) => p?.text ?? '')
      .join('')
      .trim();
    return json(200, { text });
  } catch {
    return json(502, { error: 'AI service unreachable.' });
  }
};
