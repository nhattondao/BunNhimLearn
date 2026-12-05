// Kiểm tra dữ liệu câu hỏi trước khi lưu.
const TENSES = ['ps', 'pc', 'pp', 'ppc', 'pas', 'pac', 'pap', 'papc', 'fs', 'fc', 'fp', 'fpc'];

const str = (v, min, max) => typeof v === 'string' && v.trim().length >= min && v.trim().length <= max;
const strList = (arr, min, max) =>
  Array.isArray(arr) && arr.length >= min && arr.length <= max && arr.every((s) => str(s, 1, 200));

function validateQuestion(body) {
  const b = body || {};
  const kind = b.kind;
  const level = Number(b.level);
  const tense = b.tense;
  const d = b.data || {};
  if (!['mcq', 'essay'].includes(kind)) return { error: 'Loại câu hỏi phải là mcq hoặc essay.' };
  if (![1, 2, 3].includes(level)) return { error: 'Mức độ phải là 1, 2 hoặc 3.' };
  if (!TENSES.includes(tense)) return { error: 'Thì không hợp lệ.' };
  if (!str(d.q, 3, 400)) return { error: 'Nội dung câu hỏi cần từ 3 đến 400 ký tự.' };
  const explain = typeof d.explain === 'string' ? d.explain.trim().slice(0, 800) : '';

  if (kind === 'mcq') {
    if (!strList(d.options, 4, 4)) return { error: 'Trắc nghiệm cần đúng 4 đáp án, mỗi đáp án 1–200 ký tự.' };
    const options = d.options.map((s) => s.trim());
    if (new Set(options.map((s) => s.toLowerCase())).size !== 4) return { error: '4 đáp án không được trùng nhau.' };
    const answer = Number(d.answer);
    if (![0, 1, 2, 3].includes(answer)) return { error: 'Chọn đáp án đúng (A–D).' };
    return { value: { kind, level, tense, data: { q: d.q.trim(), options, answer, explain } } };
  }

  if (!['v', 'r', 'f'].includes(d.k)) return { error: 'Dạng tự luận phải là v (chia động từ), r (viết lại câu) hoặc f (sửa lỗi).' };
  const out = { k: d.k, q: d.q.trim(), explain };
  if (d.k === 'v') {
    const blanks = (d.q.match(/___/g) || []).length;
    if (!blanks) return { error: 'Câu chia động từ cần có chỗ trống ___ (3 dấu gạch dưới).' };
    if (!Array.isArray(d.a) || d.a.length !== blanks) return { error: `Câu có ${blanks} chỗ trống nên cần ${blanks} dòng đáp án.` };
    if (!d.a.every((x) => strList(x, 1, 10))) return { error: 'Mỗi chỗ trống cần 1–10 đáp án được chấp nhận.' };
    out.a = d.a.map((x) => x.map((s) => s.trim()));
  } else {
    if (!strList(d.a, 1, 10)) return { error: 'Cần 1–10 đáp án được chấp nhận.' };
    out.a = d.a.map((s) => s.trim());
    if (d.k === 'r') {
      if (!str(d.p, 1, 120)) return { error: 'Câu viết lại cần phần mở đầu cho sẵn (1–120 ký tự).' };
      out.p = d.p.trim();
    }
  }
  return { value: { kind, level, tense, data: out } };
}

module.exports = { TENSES, validateQuestion };
