// src/services/aiProxy.ts
//
// Browser side of the AI proxy (security audit RFX-03, 28 Nov 2026).
// The Gemini key lives only in the Netlify function (netlify/functions/ai.mts).
// Nothing secret is ever compiled into the app.
//
// VITE_AI_ENABLED=true turns online AI on. It's a plain on/off switch, not a
// secret. With it off (the default), the app uses its offline responses.

const ENDPOINT = '/.netlify/functions/ai';

export function aiEnabled(): boolean {
  return ((import.meta as any).env?.VITE_AI_ENABLED ?? '') === 'true';
}

/** Returns the model's text, or null if AI is off or the request failed. */
export async function callAI(prompt: string, temperature = 0.6): Promise<string | null> {
  if (!aiEnabled()) return null;
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, temperature }),
    });
    const data = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!res.ok) {
      console.warn(`AI request failed (${res.status}):`, data?.error);
      return null;
    }
    return (data.text ?? '').trim() || null;
  } catch (error) {
    console.warn('AI request error:', error);
    return null;
  }
}
