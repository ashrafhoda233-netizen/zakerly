// Shared helpers for the API functions (not a route: it has no onRequest export).

export const MAX_CHARS = 80000;
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra },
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
  if (Number(request.headers.get('content-length') || 0) > 2_000_000) return { response: json({ error: 'الملف كبير أوي.' }, 413) };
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


/* ------------------------------------------------------------------ */
/* Security: server-side limits, subscription tokens                    */
/* All limits live on the server (Cloudflare KV, binding name USAGE).   */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const secretOf = (env) => String(env.TOKEN_SECRET || env.ANTHROPIC_API_KEY || '');
const hmacKey = (env) =>
  crypto.subtle.importKey('raw', enc.encode(secretOf(env)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);

export async function hmacHex(env, msg) {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(msg)));
}

export async function signToken(env, payload) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = b64u(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(body)));
  return body + '.' + sig;
}

// Returns the payload if the token is genuine and not expired, otherwise null.
export async function verifyToken(env, token) {
  try {
    if (!secretOf(env) || typeof token !== 'string' || token.length > 600) return null;
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(env), unb64u(sig), enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64u(body)));
    if (!p || typeof p.c !== 'string' || !Number.isFinite(p.exp) || p.exp * 1000 <= Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

// ACTIVATION_CODES = "CODE" or "CODE:days", comma separated. Default is 30 days.
export function parseCodes(env) {
  return String(env.ACTIVATION_CODES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [c, d] = s.split(':');
      return { code: c.trim().toLowerCase(), days: Math.max(1, parseInt(d, 10) || 30) };
    })
    .filter((x) => x.code);
}
export const codeId = (env, code) => hmacHex(env, 'code:' + code).then((h) => h.slice(0, 24));

const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
};
export function limits(env) {
  return {
    freeFiles: num(env.FREE_FILES_PER_WEEK, 1),
    freeVideos: num(env.FREE_VIDEOS_PER_WEEK, 1),
    premFiles: num(env.PREMIUM_FILES_PER_DAY, 10),
    premVideos: num(env.PREMIUM_VIDEOS_PER_DAY, 5),
    // Generous on purpose: many students share one mobile-carrier IP. This only stops floods.
    ipCalls: num(env.IP_CALLS_PER_DAY, 200),
    codeActivations: num(env.CODE_MAX_ACTIVATIONS, 4),
  };
}

export const cairoDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
export const weekKey = () => 'w' + Math.floor((Date.parse(cairoDay() + 'T00:00:00Z') / 86400000 + 3) / 7);
export const dateOf = (sec) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(sec * 1000));

export async function getCount(kv, key) {
  const n = parseInt(await kv.get(key), 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
export async function bump(kv, key, delta, ttl) {
  const n = Math.max(0, (await getCount(kv, key)) + delta);
  await kv.put(key, String(n), { expirationTtl: Math.max(60, ttl) });
  return n;
}

function readCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : '';
}

// Works out who is calling: a device id (cookie, set by us), the IP, and the subscription (if any).
export async function identify(request, env) {
  let device = readCookie(request, 'zk_d');
  let cookie = '';
  if (!/^[a-f0-9]{32}$/.test(device)) {
    device = toHex(crypto.getRandomValues(new Uint8Array(16)));
    cookie = `zk_d=${device}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  let premium = null;
  let badToken = false;
  const tok = request.headers.get('x-zk-token');
  if (tok) {
    const p = await verifyToken(env, tok);
    let valid = false;
    if (p) {
      for (const c of parseCodes(env)) {
        if ((await codeId(env, c.code)) === p.c) valid = true; // a removed code stops working at once
      }
    }
    if (valid) premium = { c: p.c, exp: p.exp };
    else badToken = true;
  }
  return { device, cookie, ip, premium, badToken, headers: cookie ? { 'set-cookie': cookie } : {} };
}

function quotaFor(kind, id, L, day, week) {
  if (id.premium) {
    const study = kind === 'study';
    return {
      key: `pq:${id.premium.c}:${day}:${study ? 's' : 'v'}`,
      limit: study ? L.premFiles : L.premVideos,
      ttl: 172800,
      msg: study
        ? `وصلت الحد اليومي للاشتراك (${L.premFiles} ملفات). ارجع بكرة.`
        : `وصلت الحد اليومي للفيديوهات (${L.premVideos}). ارجع بكرة.`,
    };
  }
  return kind === 'study'
    ? { key: `fq:${id.device}:${week}`, limit: L.freeFiles, ttl: 864000, msg: 'خلصت الملف المجاني بتاع الأسبوع ده. فعّل الاشتراك، أو استنى الأسبوع الجاي.' }
    : { key: `fv:${id.device}:${week}`, limit: L.freeVideos, ttl: 864000, msg: 'خلصت الفيديو المجاني بتاع الأسبوع ده. فعّل الاشتراك، أو استنى الأسبوع الجاي.' };
}

export const subjectOf = (id) => (id.premium ? 'c:' + id.premium.c : 'd:' + id.device);

export function sameOriginOk(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

// Gate for /api/study, /api/video (reserves one use) and /api/tts (needs a recent video).
// Returns { response } to send back, or { id, headers, refund(), startVideoSession() }.
export async function guard(request, env, kind) {
  const kv = env.USAGE;
  if (!kv) return { response: json({ error: 'السيرفر مش متظبط لسه (التخزين USAGE).' }, 500) };
  if (!sameOriginOk(request)) return { response: json({ error: 'طلب مش مسموح.' }, 403) };
  const id = await identify(request, env);
  if (id.badToken) {
    return { response: json({ error: 'الاشتراك خلص أو الكود اتلغى. فعّل كود جديد.', expired: true }, 401, id.headers) };
  }
  const L = limits(env);
  const day = cairoDay();

  const ipKey = `${kind === 'tts' ? 'ipt' : 'ip'}:${id.ip}:${day}`;
  const ipCap = kind === 'tts' ? L.ipCalls * 4 : L.ipCalls;
  if ((await getCount(kv, ipKey)) >= ipCap) {
    return { response: json({ error: 'فيه ضغط كبير من الشبكة دي النهارده. جرّب بكرة.' }, 429, id.headers) };
  }
  await bump(kv, ipKey, 1, 172800);

  if (kind === 'tts') {
    const ok = await kv.get('vs:' + subjectOf(id));
    if (!ok) return { response: json({ error: 'الصوت متاح بس مع فيديو شغال.' }, 403, id.headers) };
    return { id, headers: id.headers, refund: async () => {}, startVideoSession: async () => {} };
  }

  const q = quotaFor(kind, id, L, day, weekKey());
  if ((await getCount(kv, q.key)) >= q.limit) {
    return { response: json({ error: q.msg, limit: true }, 429, id.headers) };
  }
  await bump(kv, q.key, 1, q.ttl);
  return {
    id,
    headers: id.headers,
    refund: () => bump(kv, q.key, -1, q.ttl),
    startVideoSession: () => kv.put('vs:' + subjectOf(id), '1', { expirationTtl: 7200 }),
  };
}

// What the website shows: subscription state and what is left today / this week.
export async function statusOf(request, env) {
  const kv = env.USAGE;
  const id = await identify(request, env);
  const L = limits(env);
  const day = cairoDay();
  const week = weekKey();
  const left = async (kind) => {
    const q = quotaFor(kind, id, L, day, week);
    return Math.max(0, q.limit - (await getCount(kv, q.key)));
  };
  const body = {
    premium: !!id.premium,
    expired: id.badToken,
    until: id.premium ? dateOf(id.premium.exp) : null,
    filesLeft: await left('study'),
    videosLeft: await left('video'),
  };
  return { body, headers: id.headers };
}
