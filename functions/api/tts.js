// Cloudflare Pages Function: POST /api/tts   (optional)
// Turns narration text into Egyptian-Arabic speech with Azure Speech.
// Needs the secrets AZURE_SPEECH_KEY and AZURE_SPEECH_REGION. Without them it answers 501
// and the website falls back to the voice built into the student's browser.

import { json, guard } from '../_shared.js';

const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function onRequestPost({ request, env }) {
  const key = env.AZURE_SPEECH_KEY;
  const region = env.AZURE_SPEECH_REGION;
  if (!key || !region || !/^[a-z0-9-]+$/.test(region)) return json({ error: 'tts not configured' }, 501);
  const g = await guard(request, env, 'tts');
  if (g.response) return g.response;

  let text = '';
  try {
    text = String((await request.json()).text || '').trim().slice(0, 1200);
  } catch {
    // empty
  }
  if (!text) return json({ error: 'no text' }, 400);

  const voice = env.TTS_VOICE || 'ar-EG-SalmaNeural';
  const ssml = `<speak version="1.0" xml:lang="ar-EG"><voice xml:lang="ar-EG" name="${escapeXml(voice)}">${escapeXml(text)}</voice></speak>`;

  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'zakerly',
    },
    body: ssml,
  });
  if (!res.ok) return json({ error: 'tts failed' }, 502);
  return new Response(res.body, { headers: { 'content-type': 'audio/mpeg', 'cache-control': 'no-store', ...g.headers } });
}
