// Cloudflare Pages Function: POST /api/activate
// Checks a subscription code against the ACTIVATION_CODES secret (comma-separated list).

export async function onRequestPost({ request, env }) {
  let code = '';
  try {
    const body = await request.json();
    code = String(body.code || '').trim().toLowerCase();
  } catch {
    // fall through with an empty code
  }
  const codes = String(env.ACTIVATION_CODES || '')
    .split(',')
    .map((c) => c.trim().toLowerCase())
    .filter(Boolean);
  const ok = code.length > 0 && codes.includes(code);
  return new Response(JSON.stringify({ ok }), {
    status: ok ? 200 : 400,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
