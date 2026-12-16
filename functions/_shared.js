// Shared helpers for the API functions (not a route: it has no onRequest export).

export const MAX_CHARS = 80000;
export const DEFAULT_MODEL = 'claude-haiku-5-5';

export function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export function extractJson(raw) {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no json');
  return JSON.parse(raw.slice(start, end + 1));
}

export const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

// Calls the Claude API and returns the model's text. Throws on any API error.
export async function callClaude(env, system, text, maxTokens) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: env.MODEL || DEFAULT_MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: text.slice(0, MAX_CHARS) }],
    }),
  });
  if (!res.ok) throw new Error('api');
  const data = await res.json();
  return (data.content || []).map((b) => b.text || '').join('');
}

// Reads { text } from the request. Returns { text } or { response } with the error to send back.
export async function readLecture(request, env) {
  if (!env.ANTHROPIC_API_KEY) return { response: json({ error: 'السيرفر مش متظبط لسه (مفيش API key).' }, 500) };
  let body;
  try {
    body = await request.json();
  } catch {
    return { response: json({ error: 'الطلب مش مفهوم.' }, 400) };
  }
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 200) return { response: json({ error: 'الملف فاضي أو شكله صور مش نص.' }, 400) };
  return { text };
}
