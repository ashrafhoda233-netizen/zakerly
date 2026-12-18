// Cloudflare Pages Function: POST /api/video
// Receives { text, images } and returns an explainer-video script: slides with Egyptian-Arabic narration.

import { json, askJson, readLecture, guard, str, src, stat } from '../_shared.js';

const SYSTEM = `أنت مدرّس مصري دمه خفيف وشرحه حلو، بتكتب سكريبت فيديو شرح لطالب جامعة، من محتوى محاضرة (نص، وممكن صور، وممكن تفريغ تسجيل). كل جزء قبله علامة مصدر زي [ص 3] أو [ملف 2 ص 5] أو [صورة 1].

القواعد:
- المعلومات العلمية من المحتوى المعطى بس. مسموح بتشبيهات وأمثلة من الحياة عشان الفهم.
- الفيديو من 6 لـ 10 شرايح بالترتيب: مقدمة تشد الانتباه، المفاهيم الأساسية واحدة واحدة، مثال، خلاصة سريعة.
- "title": عنوان الشريحة، قصير.
- "bullets": من 2 لـ 4 نقاط قصيرة جداً بتظهر على الشاشة (المعادلات تتكتب هنا).
- "narration": الكلام اللي هيتقال بصوت عالي، بالعامية المصرية الطبيعية زي ما المدرّس بيكلم الطالب (مثلاً: "بص يا سيدي"، "خد بالك"، "يعني إيه الكلام ده؟")، من 3 لـ 5 جمل. المصطلحات التقنية سيبها بالإنجليزي. من غير رموز ولا كود ولا معادلات مكتوبة: قول المعادلة بالكلام.
- "src": علامة المصدر من غير الأقواس، أو "".

رجّع JSON فقط، من غير أي كلام قبله أو بعده:
{ "slides": [ { "title": "...", "bullets": ["...", "..."], "narration": "...", "src": "ص 3" } ] }`;

function clean(d) {
  const slides = (Array.isArray(d.slides) ? d.slides : [])
    .map((s) => ({
      title: str(s && s.title, 120),
      bullets: (Array.isArray(s && s.bullets) ? s.bullets : []).map((b) => str(b, 180)).filter(Boolean).slice(0, 4),
      narration: str(s && s.narration, 1200),
      src: src(s),
    }))
    .filter((s) => s.title && s.narration)
    .slice(0, 12);
  if (slides.length < 3) throw new Error('too few slides');
  return { slides };
}

export async function onRequestPost({ request, env }) {
  const lecture = await readLecture(request, env);
  if (lecture.response) return lecture.response;
  const g = await guard(request, env, 'video');
  if (g.response) return g.response;

  let out;
  try {
    out = await askJson(env, SYSTEM, lecture.content, 6000, clean);
  } catch (e) {
    await g.refund();
    return json({ error: e && e.badJson ? 'مقدرتش أجهّز الفيديو، جرّب تاني.' : 'الـ AI عليه ضغط دلوقتي، جرّب كمان دقيقة.' }, 502, g.headers);
  }
  await g.startVideoSession(); // lets /api/tts speak this video's narration for the next 2 hours
  await stat(env, { videos: 1 });
  return json(out, 200, g.headers);
}
