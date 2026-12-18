// Cloudflare Pages Function: POST /api/study
// Receives { text } (PDF text with [صفحة N] markers) and returns the summary + quiz as JSON.
// The Anthropic API key lives only on the server, as the secret ANTHROPIC_API_KEY.

import { json, extractJson, callClaude, readLecture, guard, str } from '../_shared.js';

const SYSTEM = `أنت مساعد مذاكرة لطلاب مصريين. هتاخد نص محاضرة، وفيه علامات زي [صفحة 3] بتقول كل جزء جاي من أنهي صفحة.

القواعد:
- اعتمد على النص المعطى فقط. ممنوع تضيف معلومة مش موجودة فيه. لو حاجة مش واضحة في النص، سيبها.
- اكتب بعربي مصري بسيط وواضح. المصطلحات التقنية والعلمية سيبها بالإنجليزي زي ما هي (مثلاً pointer, limit, array).
- كل نقطة في الملخص لازم يكون جنبها رقم الصفحة اللي اتجابت منها (رقم صحيح من علامات [صفحة N]).
- الأسئلة لازم تتجاوب من النص، ولكل سؤال تفسير قصير فيه رقم الصفحة.

رجّع JSON فقط، من غير أي كلام قبله أو بعده، بالشكل ده بالظبط:
{
  "title": "عنوان قصير للمحاضرة",
  "summary": [ { "text": "نقطة في الملخص", "page": 3 } ],
  "explanation": "شرح مبسط بتشبيه من الحياة، في فقرتين أو تلاتة، الفقرات مفصولة بسطر فاضي",
  "example": { "text": "مثال تطبيقي من النص", "code": "كود لو المحاضرة برمجة، وإلا سيبه فاضي" },
  "quiz": [ { "question": "السؤال", "options": ["اختيار 1", "اختيار 2", "اختيار 3", "اختيار 4"], "answer": 0, "why": "ليه ده الصح (صفحة N)" } ]
}

الملخص من 6 لـ 10 نقاط. الكويز 5 أسئلة اختيار من متعدد، كل سؤال 4 اختيارات، وفيه اختيار واحد صح بس، و"answer" هو رقم الاختيار الصح (من 0 لـ 3).`;

function clean(d) {
  const summary = (Array.isArray(d.summary) ? d.summary : [])
    .map((p) => ({ text: str(p && p.text, 400), page: Number.isInteger(p && p.page) ? p.page : null }))
    .filter((p) => p.text)
    .slice(0, 12);
  const quiz = (Array.isArray(d.quiz) ? d.quiz : [])
    .map((q) => ({
      question: str(q && q.question, 400),
      options: (Array.isArray(q && q.options) ? q.options : []).map((o) => str(o, 200)).filter(Boolean).slice(0, 4),
      answer: Number.isInteger(q && q.answer) ? q.answer : -1,
      why: str(q && q.why, 400),
    }))
    .filter((q) => q.question && q.options.length >= 2 && q.answer >= 0 && q.answer < q.options.length)
    .slice(0, 8);
  const ex = d.example && typeof d.example === 'object' ? d.example : {};
  if (!summary.length || !quiz.length) throw new Error('empty result');
  return {
    title: str(d.title, 120) || 'ملخص المحاضرة',
    summary,
    explanation: str(d.explanation, 4000),
    example: { text: str(ex.text, 1500), code: str(ex.code, 1500) },
    quiz,
  };
}

export async function onRequestPost({ request, env }) {
  const lecture = await readLecture(request, env);
  if (lecture.response) return lecture.response;
  const g = await guard(request, env, 'study');
  if (g.response) return g.response;

  let raw;
  try {
    raw = await callClaude(env, SYSTEM, lecture.text, 4000);
  } catch {
    await g.refund(); // a failed try does not use up the student's file
    return json({ error: 'الـ AI مش بيرد دلوقتي، جرّب كمان شوية.' }, 502, g.headers);
  }
  try {
    return json(clean(extractJson(raw)), 200, g.headers);
  } catch {
    await g.refund();
    return json({ error: 'مقدرتش أجهّز الملخص من الملف ده، جرّب ملف تاني.' }, 502, g.headers);
  }
}
