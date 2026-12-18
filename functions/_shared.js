// Shared helpers for the API functions (not a route: it has no onRequest export).

export const MAX_CHARS = 150000;
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const MAX_IMAGES = 10;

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

export const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
// A source label such as "ص 3", "ملف 2 ص 5", "صورة 1", "تسجيل 1".
export const src = (p) => {
  if (p && typeof p.src === 'string' && p.src.trim()) return p.src.trim().slice(0, 30);
  if (p && Number.isInteger(p.page)) return 'ص ' + p.page;
  return '';
};

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Price per token in micro-dollars (input, output), used only for the owner's cost estimate.
function priceOf(model) {
  if (/haiku/.test(model)) return [0.1, 0.5];
  if (/opus/.test(model)) return [4, 20];
  return [2, 10];
}

// Calls the Claude API and returns { text }. Retries busy/overloaded answers so the site does not get stuck.
export async function callClaude(env, system, content, maxTokens) {
  const model = env.MODEL || DEFAULT_MODEL;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt * 2500);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 120000);
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: ctl.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
      });
      if (res.status === 429 || res.status === 529 || res.status >= 500) {
        lastErr = new Error('busy ' + res.status);
        continue;
      }
      if (!res.ok) throw new Error('api ' + res.status);
      const data = await res.json();
      const u = data.usage || {};
      const [pi, po] = priceOf(model);
      await stat(env, { aiCalls: 1, costMicro: Math.round((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) });
      return { text: (data.content || []).map((b) => b.text || '').join(''), cut: data.stop_reason === 'max_tokens' };
    } catch (e) {
      lastErr = e;
      if (String(e && e.message).startsWith('api ')) break; // a real request error: trying again will not help
    } finally {
      clearTimeout(timer);
    }
  }
  await stat(env, { aiErrors: 1 });
  throw lastErr || new Error('api');
}

// Asks Claude for JSON and checks it with clean(). Asks once more if the answer was not usable.
export async function askJson(env, system, content, maxTokens, clean) {
  let last = null;
  for (let i = 0; i < 2; i++) {
    const { text } = await callClaude(env, system, content, maxTokens);
    try {
      return clean(extractJson(text));
    } catch (e) {
      last = e;
    }
  }
  throw Object.assign(last || new Error('bad json'), { badJson: true });
}

// Reads { text, images } from the request and builds the message for Claude.
// Returns { content } or { response } with the error to send back.
export async function readLecture(request, env) {
  if (!env.ANTHROPIC_API_KEY) return { response: json({ error: 'السيرفر مش متظبط لسه (مفيش API key).' }, 500) };
  if (Number(request.headers.get('content-length') || 0) > 20_000_000) return { response: json({ error: 'الملفات كبيرة أوي.' }, 413) };
  let body;
  try {
    body = await request.json();
  } catch {
    return { response: json({ error: 'الطلب مش مفهوم.' }, 400) };
  }
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_CHARS) : '';
  const images = [];
  for (const im of (Array.isArray(body.images) ? body.images : []).slice(0, MAX_IMAGES)) {
    const type = im && im.type;
    const data = im && typeof im.data === 'string' ? im.data : '';
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) continue;
    if (!data || data.length > 3_000_000 || !/^[A-Za-z0-9+/=]+$/.test(data)) continue;
    const label = typeof im.label === 'string' && /^[\u0600-\u06FF0-9 ]{1,30}$/.test(im.label) ? im.label : '';
    images.push({ type, data, label });
  }
  if (text.length < 200 && !images.length) return { response: json({ error: 'الملفات فاضية أو مفيهاش كلام كفاية.' }, 400) };
  const content = [];
  images.forEach((im, i) => {
    content.push({ type: 'text', text: `[${im.label || 'صورة ' + (i + 1)}]` });
    content.push({ type: 'image', source: { type: 'base64', media_type: im.type, data: im.data } });
  });
  content.push({ type: 'text', text: text || '(مفيش نص، اعتمد على الصور)' });
  return { content, images: images.length };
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

// Compares two strings without leaking how much of them matched.
export async function safeEqual(env, a, b) {
  const [x, y] = await Promise.all([hmacHex(env, 'eq:' + a), hmacHex(env, 'eq:' + b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0 && a.length === b.length;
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

// Codes come from two places: the ACTIVATION_CODES secret ("CODE" or "CODE:days", comma separated)
// and the owner's dashboard (stored in KV as cdef:<code>).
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

export async function findCode(env, code) {
  if (!code) return null;
  const fromEnv = parseCodes(env).find((c) => c.code === code);
  if (fromEnv) return fromEnv;
  try {
    const d = JSON.parse((await env.USAGE.get('cdef:' + code)) || 'null');
    if (d && !d.revoked) return { code, days: d.days, note: d.note };
  } catch {
    // not stored
  }
  return null;
}

async function codeStillValid(env, id) {
  for (const c of parseCodes(env)) if ((await codeId(env, c.code)) === id) return true;
  return !!(await env.USAGE.get('cval:' + id)); // removed or revoked codes stop working at once
}

const num = (v, d) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
};
export function limits(env) {
  return {
    freeFiles: num(env.FREE_FILES_PER_WEEK, 1),
    freeVideos: num(env.FREE_VIDEOS_PER_WEEK, 1),
    freeAudioChunks: num(env.FREE_AUDIO_CHUNKS_PER_WEEK, 20), // 45-second pieces, about 15 minutes
    premFiles: num(env.PREMIUM_FILES_PER_DAY, 5),
    premVideos: num(env.PREMIUM_VIDEOS_PER_DAY, 5),
    premAudioChunks: num(env.PREMIUM_AUDIO_CHUNKS_PER_DAY, 160), // about 2 hours
    // Generous on purpose: many students share one mobile-carrier IP. This only stops floods.
    ipCalls: num(env.IP_CALLS_PER_DAY, 200),
    codeActivations: num(env.CODE_MAX_ACTIVATIONS, 4),
  };
}

export const cairoDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(d);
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

/* ---------- owner's statistics: one small record per day, kept 120 days ---------- */
export async function stat(env, delta) {
  const kv = env.USAGE;
  if (!kv) return;
  try {
    const key = 'st:' + cairoDay();
    const cur = JSON.parse((await kv.get(key)) || '{}');
    for (const [k, v] of Object.entries(delta)) cur[k] = (cur[k] || 0) + v;
    await kv.put(key, JSON.stringify(cur), { expirationTtl: 120 * 86400 });
  } catch {
    // statistics must never break the site
  }
}

export function readCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? m[1] : '';
}

// Works out who is calling: a device id (cookie, set by us), the IP, and the subscription (if any).
export async function identify(request, env) {
  let device = readCookie(request, 'zk_d');
  const cookies = [];
  let isNew = false;
  if (!/^[a-f0-9]{32}$/.test(device)) {
    device = toHex(crypto.getRandomValues(new Uint8Array(16)));
    cookies.push(`zk_d=${device}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`);
    isNew = true;
  }
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  let premium = null;
  let badToken = false;
  const tok = request.headers.get('x-zk-token');
  if (tok) {
    const p = await verifyToken(env, tok);
    if (p && (await codeStillValid(env, p.c))) premium = { c: p.c, exp: p.exp };
    else badToken = true;
  }
  return { device, ip, premium, badToken, isNew, cookies, headers: cookies.length ? { 'set-cookie': cookies[0] } : {} };
}

const KINDS = {
  study: { free: 'freeFiles', prem: 'premFiles', fmsg: 'خلصت الملف المجاني بتاع الأسبوع ده. اشترك، أو استنى الأسبوع الجاي.', pmsg: (n) => `وصلت الحد اليومي (${n} ملفات). ارجع بكرة.` },
  video: { free: 'freeVideos', prem: 'premVideos', fmsg: 'خلصت الفيديو المجاني بتاع الأسبوع ده. اشترك، أو استنى الأسبوع الجاي.', pmsg: (n) => `وصلت الحد اليومي للفيديوهات (${n}). ارجع بكرة.` },
  audio: { free: 'freeAudioChunks', prem: 'premAudioChunks', fmsg: 'خلصت دقايق التسجيل المجانية بتاعة الأسبوع ده.', pmsg: () => 'وصلت الحد اليومي للتسجيلات الصوتية. ارجع بكرة.' },
};

function quotaFor(kind, id, L, day, week) {
  const k = KINDS[kind];
  const tag = kind[0];
  if (id.premium) {
    return { key: `pq:${id.premium.c}:${day}:${tag}`, limit: L[k.prem], ttl: 172800, msg: k.pmsg(L[k.prem]) };
  }
  return { key: `fq:${tag}:${id.device}:${week}`, limit: L[k.free], ttl: 864000, msg: k.fmsg };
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

// Gate for /api/study, /api/video, /api/transcribe (reserves one use) and /api/tts (needs a recent video).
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

  // Audio pieces are counted by their own quota only, to keep storage writes low.
  if (kind !== 'audio') {
    const ipKey = `${kind === 'tts' ? 'ipt' : 'ip'}:${id.ip}:${day}`;
    const ipCap = kind === 'tts' ? L.ipCalls * 4 : L.ipCalls;
    if ((await getCount(kv, ipKey)) >= ipCap) {
      return { response: json({ error: 'فيه ضغط كبير من الشبكة دي النهارده. جرّب بكرة.' }, 429, id.headers) };
    }
    await bump(kv, ipKey, 1, 172800);
  }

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
// Also counts visitors for the owner (once per device per day, using a cookie, so it costs one write).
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
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  for (const c of id.cookies) headers.append('set-cookie', c);
  if (readCookie(request, 'zk_s') !== day) {
    await stat(env, { visitors: 1, newVisitors: id.isNew ? 1 : 0, subscriberVisits: id.premium ? 1 : 0 });
    headers.append('set-cookie', `zk_s=${day}; Path=/; Max-Age=172800; HttpOnly; Secure; SameSite=Lax`);
  }
  const body = {
    premium: !!id.premium,
    expired: id.badToken,
    until: id.premium ? dateOf(id.premium.exp) : null,
    filesLeft: await left('study'),
    videosLeft: await left('video'),
  };
  return new Response(JSON.stringify(body), { status: 200, headers });
}
