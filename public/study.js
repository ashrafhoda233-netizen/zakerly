// Cloudflare Pages Function: POST /api/study
// Receives { text, images } (text of the PDFs / recordings with source markers like [ص 3]) and returns
// a colourful summary + a graded quiz as JSON. The Anthropic API key lives only on the server.

import { json, askJson, readLecture, guard, str, src, stat } from '../_shared.js';

const SYSTEM = `أنت مدرّس شاطر بتساعد طلاب الجامعة في مصر يذاكروا. هتاخد محتوى محاضرة: نص من ملفات PDF، وممكن صور (سلايدات أو صفحات متصوّرة أو سبورة)، وممكن تفريغ تسجيل صوتي.
كل جزء قبله علامة مصدر بين قوسين مربعين، زي [ص 3] أو [ملف 2 ص 5] أو [صورة 1] أو [تسجيل 1].

القواعد:
- المعلومات العلمية لازم تكون من المحتوى المعطى بس. ممنوع تخترع حقيقة أو رقم مش موجود.
- مسموح تشرح بتشبيه من الحياة أو بمثال توضيحي من عندك، بس اكتب جنبه "(مثال توضيحي)".
- اكتب بالعامية المصرية البسيطة الواضحة، والمصطلحات العلمية والتقنية سيبها بالإنجليزي زي ما هي (مثلاً resistor, limit, pointer).
- "src" هو علامة المصدر اللي المعلومة جاية منها، منقولة زي ما هي من غير الأقواس (مثلاً "ص 3" أو "ملف 2 ص 5" أو "صورة 1"). لو مش متأكد سيبه "".
- المعادلات اكتبها بشكل نصي واضح (مثلاً ΔV = ε − I r).

رجّع JSON فقط، من غير أي كلام قبله أو بعده، بالشكل ده:
{
  "title": "عنوان قصير للمحاضرة",
  "intro": "جملتين بالمصري: المحاضرة دي عن إيه، وليه مهمة",
  "sections": [
    { "heading": "عنوان الجزء", "points": [ { "text": "نقطة واضحة", "src": "ص 3" } ], "tip": "نصيحة أو تشبيه يسهّل الفهم، أو فاضي" }
  ],
  "keyTerms": [ { "term": "المصطلح بالإنجليزي", "meaning": "معناه بالمصري", "src": "ص 2" } ],
  "formulas": [ { "f": "المعادلة", "meaning": "بتقول إيه ومتى نستخدمها", "src": "ص 5" } ],
  "examples": [ { "title": "عنوان المثال", "steps": ["خطوة 1", "خطوة 2"], "code": "كود لو المحاضرة برمجة وإلا فاضي", "src": "ص 17 أو (مثال توضيحي)" } ],
  "mistakes": ["غلطة شائعة لازم الطالب ياخد باله منها"],
  "quiz": [ { "question": "السؤال", "options": ["أ", "ب", "ج", "د"], "answer": 0, "why": "ليه ده الصح، وليه الباقي غلط باختصار", "src": "ص 3", "level": "سهل" } ]
}

العدد: من 3 لـ 7 أجزاء في sections، كل جزء من 2 لـ 6 نقاط. keyTerms لحد 10. formulas كل المعادلات المهمة (أو [] لو مفيش). examples من 1 لـ 3. mistakes من 2 لـ 5.
الكويز 10 أسئلة اختيار من متعدد، 4 اختيارات، اختيار واحد صح بس، "answer" رقمه من 0 لـ 3، ووزّع مكان الإجابة الصح. "level" واحد من: سهل، متوسط، صعب (خليط من الثلاثة). خلي فيه أسئلة فهم مش حفظ بس.`;

const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);

function clean(d) {
  const sections = list(d.sections, 8)
    .map((s) => ({
      heading: str(s && s.heading, 120),
      points: list(s && s.points, 8).map((p) => ({ text: str(p && p.text, 500), src: src(p) })).filter((p) => p.text),
      tip: str(s && s.tip, 500),
    }))
    .filter((s) => s.heading && s.points.length);
  // older answer shape: a flat "summary" list
  if (!sections.length && Array.isArray(d.summary)) {
    const pts = list(d.summary, 12).map((p) => ({ text: str(p && p.text, 500), src: src(p) })).filter((p) => p.text);
    if (pts.length) sections.push({ heading: 'الملخص', points: pts, tip: '' });
  }
  const quiz = list(d.quiz, 15)
    .map((q) => ({
      question: str(q && q.question, 500),
      options: list(q && q.options, 4).map((o) => str(o, 250)).filter(Boolean),
      answer: Number.isInteger(q && q.answer) ? q.answer : -1,
      why: str(q && q.why, 600),
      src: src(q),
      level: ['سهل', 'متوسط', 'صعب'].includes(q && q.level) ? q.level : '',
    }))
    .filter((q) => q.question && q.options.length >= 2 && q.answer >= 0 && q.answer < q.options.length);
  if (!sections.length || quiz.length < 3) throw new Error('empty result');
  return {
    title: str(d.title, 120) || 'ملخص المحاضرة',
    intro: str(d.intro, 600),
    sections,
    keyTerms: list(d.keyTerms, 14).map((t) => ({ term: str(t && t.term, 80), meaning: str(t && t.meaning, 300), src: src(t) })).filter((t) => t.term && t.meaning),
    formulas: list(d.formulas, 12).map((f) => ({ f: str(f && f.f, 200), meaning: str(f && f.meaning, 300), src: src(f) })).filter((f) => f.f),
    examples: list(d.examples, 4)
      .map((e) => ({ title: str(e && e.title, 150), steps: list(e && e.steps, 10).map((s) => str(s, 400)).filter(Boolean), code: str(e && e.code, 2000), src: src(e) }))
      .filter((e) => e.title && (e.steps.length || e.code)),
    mistakes: list(d.mistakes, 6).map((m) => str(m, 300)).filter(Boolean),
    quiz,
  };
}

export async function onRequestPost({ request, env }) {
  const lecture = await readLecture(request, env);
  if (lecture.response) return lecture.response;
  const g = await guard(request, env, 'study');
  if (g.response) return g.response;

  try {
    const out = await askJson(env, SYSTEM, lecture.content, 9000, clean);
    await stat(env, { files: 1, images: lecture.images, [g.id.premium ? 'filesPaid' : 'filesFree']: 1 });
    return json(out, 200, g.headers);
  } catch (e) {
    await g.refund(); // a failed try does not use up the student's file
    return json({ error: e && e.badJson ? 'مقدرتش أجهّز الملخص من الملفات دي، جرّب تاني.' : 'الـ AI عليه ضغط دلوقتي، جرّب كمان دقيقة.' }, 502, g.headers);
  }
}
