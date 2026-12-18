// Cloudflare Pages Function: POST /api/transcribe
// Receives one short piece (about 45 seconds) of a lecture recording as 16 kHz WAV, and returns its text.
// Uses Cloudflare Workers AI (Whisper). Needs the Workers AI binding named AI in the Pages project settings.

import { json, guard, stat } from '../_shared.js';

const MODEL = '@cf/openai/whisper-large-v3-turbo';

function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function onRequestPost({ request, env }) {
  if (!env.AI) return json({ error: 'التسجيلات الصوتية مش متفعّلة لسه على السيرفر.' }, 501);
  if (Number(request.headers.get('content-length') || 0) > 3_000_000) return json({ error: 'الجزء ده كبير أوي.' }, 413);
  const g = await guard(request, env, 'audio');
  if (g.response) return g.response;

  const bytes = new Uint8Array(await request.arrayBuffer());
  // a WAV file starts with "RIFF"
  if (bytes.length < 1000 || bytes.length > 3_000_000 || bytes[0] !== 0x52 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x46) {
    await g.refund();
    return json({ error: 'الصوت ده مش مفهوم.' }, 400, g.headers);
  }
  try {
    const out = await env.AI.run(MODEL, { audio: toBase64(bytes), language: 'ar' });
    await stat(env, { audioPieces: 1 });
    return json({ text: String((out && out.text) || '').trim().slice(0, 20000) }, 200, g.headers);
  } catch {
    await g.refund();
    return json({ error: 'مقدرتش أفرّغ التسجيل دلوقتي، جرّب تاني.' }, 502, g.headers);
  }
}
