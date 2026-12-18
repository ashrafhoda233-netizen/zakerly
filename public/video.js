// Cloudflare Pages Function: POST /api/video
// Receives { text } and returns a short explainer-video script: slides with narration.

import { json, extractJson, callClaude, readLecture, guard, str } from '../_shared.js';

const SYSTEM = `أنت بتكتب سكريبت فيديو شرح قصير لطالب مصري، من نص محاضرة فيه علامات زي [صفحة 3].

القواعد:
- اعتمد على النص المعطى فقط. ممنوع تضيف معلومة مش موجودة فيه.
- الفيديو من 5 لـ 7 شرايح بالترتيب ده: مقدمة، المفاهيم الأساسية (شريحة أو اتنين أو تلاتة)، مثال، خلاصة.
- "title": عنوان الشريحة، قصير.
- "bullets": من 2 لـ 4 نقاط قصيرة جداً بتظهر على الشاشة.
- "narration": الكلام اللي هيتقال بصوت عالي بعربي مصري بسيط، من 2 لـ 4 جمل قصيرة. المصطلحات التقنية سيبها بالإنجليزي. من غير رموز ولا كود (لو فيه كود اشرحه بالكلام).
- "page": رقم الصفحة اللي اتجاب منها الشرح (رقم صحيح)، أو null.

رجّع JSON فقط، من غير أي كلام قبله أو بعده:
{ "slides": [ { "title": "...", "bullets": ["...", "..."], "narration": "...", "page": 3 } ] }`;

function clean(d) {
  const slides = (Array.isArray(d.slides) ? d.slides : [])
    .map((s) => ({
      title: str(s && s.title, 120),
      bullets: (Array.isArray(s && s.bullets) ? s.bullets : []).map((b) => str(b, 160)).filter(Boolean).slice(0, 4),
      narration: str(s && s.narration, 900),
      page: Number.isInteger(s && s.page) ? s.page : null,
    }))
    .filter((s) => s.title && s.narration)
    .slice(0, 8);
  if (slides.length < 3) throw new Error('too few slides');
  return { slides };
}

export async function onRequestPost({ request, env }) {
  const lecture = await readLecture(request, env);
  if (lecture.response) return lecture.response;
  const g = await guard(request, env, 'video');
  if (g.response) return g.response;

  let raw;
  try {
    raw = await callClaude(env, SYSTEM, lecture.text, 3500);
  } catch {
    await g.refund();
    return json({ error: 'الـ AI مش بيرد دلوقتي، جرّب كمان شوية.' }, 502, g.headers);
  }
  let out;
  try {
    out = clean(extractJson(raw));
  } catch {
    await g.refund();
    return json({ error: 'مقدرتش أجهّز الفيديو من الملف ده، جرّب تاني.' }, 502, g.headers);
  }
  await g.startVideoSession(); // lets /api/tts speak this video's narration for the next 2 hours
  return json(out, 200, g.headers);
}
