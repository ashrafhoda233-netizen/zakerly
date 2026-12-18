// Cloudflare Pages Function: POST /api/admin   (for the owner only)
// Needs the secret ADMIN_PASSWORD (12 characters or more). Wrong passwords are limited to 5 per hour per IP.
// Actions: stats, codes, create, revoke.

import { json, sameOriginOk, safeEqual, getCount, bump, codeId, parseCodes, cairoDay, dateOf, limits } from '../_shared.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I, easy to read on WhatsApp
function newCode() {
  const r = crypto.getRandomValues(new Uint8Array(8));
  const s = [...r].map((b) => ALPHABET[b % ALPHABET.length]).join('');
  return `ZK-${s.slice(0, 4)}-${s.slice(4)}`;
}

async function readJson(kv, key, d) {
  try {
    return JSON.parse((await kv.get(key)) || 'null') ?? d;
  } catch {
    return d;
  }
}

async function codeRows(env) {
  const kv = env.USAGE;
  const now = Math.floor(Date.now() / 1000);
  const day = cairoDay();
  const idx = await readJson(kv, 'cidx', []);
  const all = [
    ...idx.map((c) => ({ ...c, from: 'لوحة التحكم' })),
    ...parseCodes(env).map((c) => ({ code: c.code, days: c.days, note: '', created: null, from: 'ACTIVATION_CODES' })),
  ].slice(-400);
  const rows = [];
  for (const c of all) {
    const id = await codeId(env, c.code);
    const rec = await readJson(kv, 'code:' + id, null);
    const def = c.from === 'لوحة التحكم' ? await readJson(kv, 'cdef:' + c.code, {}) : {};
    const exp = rec ? rec.first + c.days * 86400 : null;
    let state = 'لسه متفعّلش';
    if (def.revoked) state = 'ملغي';
    else if (exp && exp <= now) state = 'خلص';
    else if (rec) state = 'شغال';
    rows.push({
      code: c.code.toUpperCase(),
      days: c.days,
      note: c.note || '',
      created: c.created ? dateOf(c.created) : '',
      from: c.from,
      activated: rec ? dateOf(rec.first) : '',
      until: exp ? dateOf(exp) : '',
      devices: rec ? rec.acts : 0,
      filesToday: await getCount(kv, `pq:${id}:${day}:s`),
      videosToday: await getCount(kv, `pq:${id}:${day}:v`),
      state,
    });
  }
  return rows.reverse();
}

export async function onRequestPost({ request, env }) {
  const kv = env.USAGE;
  if (!kv) return json({ error: 'التخزين USAGE مش متربط.' }, 500);
  if (!sameOriginOk(request)) return json({ error: 'طلب مش مسموح.' }, 403);
  const pass = String(env.ADMIN_PASSWORD || '');
  if (pass.length < 12) return json({ error: 'لازم تحط ADMIN_PASSWORD في Cloudflare (12 حرف أو أكتر).' }, 500);

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const failKey = `adm:${ip}:${Math.floor(Date.now() / 3600000)}`;
  if ((await getCount(kv, failKey)) >= 5) return json({ error: 'محاولات غلط كتير. استنى ساعة.' }, 429);
  const given = String(request.headers.get('x-admin-key') || '').slice(0, 200);
  if (!(await safeEqual(env, given, pass))) {
    await bump(kv, failKey, 1, 7200);
    return json({ error: 'الباسورد غلط.' }, 401);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    // empty
  }
  const action = body.action;

  if (action === 'stats') {
    const days = [];
    const now = Date.now();
    for (let i = 0; i < 30; i++) {
      const d = cairoDay(new Date(now - i * 86400000));
      days.push({ day: d, ...(await readJson(kv, 'st:' + d, {})) });
    }
    return json({
      days,
      config: {
        apiKey: !!env.ANTHROPIC_API_KEY,
        tokenSecret: !!env.TOKEN_SECRET,
        audio: !!env.AI,
        voice: !!(env.AZURE_SPEECH_KEY && env.AZURE_SPEECH_REGION),
        model: env.MODEL || 'claude-sonnet-5-5',
        limits: limits(env),
      },
    });
  }

  if (action === 'codes') return json({ codes: await codeRows(env) });

  if (action === 'create') {
    const days = Math.min(400, Math.max(1, parseInt(body.days, 10) || 30));
    const note = String(body.note || '').trim().slice(0, 80);
    const code = newCode();
    const low = code.toLowerCase();
    const id = await codeId(env, low);
    const created = Math.floor(Date.now() / 1000);
    await kv.put('cdef:' + low, JSON.stringify({ days, note, created }));
    await kv.put('cval:' + id, '1');
    const idx = await readJson(kv, 'cidx', []);
    idx.push({ code: low, days, note, created });
    await kv.put('cidx', JSON.stringify(idx.slice(-2000)));
    return json({ ok: true, code, days, note });
  }

  if (action === 'revoke') {
    const low = String(body.code || '').trim().toLowerCase();
    const def = await readJson(kv, 'cdef:' + low, null);
    if (!def) return json({ error: 'الكود ده مش من لوحة التحكم. لو في ACTIVATION_CODES امسحه من هناك.' }, 400);
    def.revoked = true;
    await kv.put('cdef:' + low, JSON.stringify(def));
    await kv.delete('cval:' + (await codeId(env, low)));
    return json({ ok: true });
  }

  return json({ error: 'طلب مش معروف.' }, 400);
}
