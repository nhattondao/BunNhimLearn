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

const MODES = ['quiz', 'essay', 'mix'];
const CARD_KINDS = ['f', 'u', 's', 'x'];
const REPORT_TYPES = ['question', 'flashcard', 'other'];
const REPORT_STATUS = ['new', 'doing', 'done', 'rejected'];
const intIn = (v, lo, hi) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const text = (v, max) => (typeof v === 'string' ? v.replace(/\r\n/g, '\n').trim().slice(0, max) : '');
const cleanName = (v) => String(v || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();

function validateCard(b = {}) {
  if (!TENSES.includes(b.tense)) return { error: 'Thì không hợp lệ.' };
  if (!CARD_KINDS.includes(b.kind)) return { error: 'Loại thẻ không hợp lệ.' };
  const front = text(b.front, 600), back = text(b.back, 2000);
  if (front.length < 2) return { error: 'Mặt trước cần ít nhất 2 ký tự.' };
  if (back.length < 1) return { error: 'Mặt sau không được để trống.' };
  const sort = b.sort === '' || b.sort == null ? null : intIn(b.sort, -100000, 100000);
  if (b.sort !== '' && b.sort != null && sort === null) return { error: 'Thứ tự phải là số nguyên.' };
  return { value: { tense: b.tense, kind: b.kind, front, back, sort, active: b.active !== false } };
}

function validateAttempt(b = {}) {
  const user_id = intIn(b.user_id, 1, 2 ** 31 - 1);
  if (!user_id) return { error: 'Chọn người học.' };
  if (!MODES.includes(b.mode)) return { error: 'Phần thi không hợp lệ.' };
  const level = b.mode === 'mix' ? 0 : intIn(b.level, 1, 3);
  if (level === null) return { error: 'Mức độ phải là 1, 2 hoặc 3.' };
  const total = intIn(b.total, 1, 100);
  if (!total) return { error: 'Tổng số câu từ 1 đến 100.' };
  const score = intIn(b.score, 0, total);
  if (score === null) return { error: `Số câu đúng từ 0 đến ${total}.` };
  const duration = b.duration === '' || b.duration == null ? 0 : intIn(b.duration, 0, 6 * 3600);
  if (duration === null) return { error: 'Thời lượng (giây) từ 0 đến 21600.' };
  let created_at = null;
  if (b.created_at) {
    const d = new Date(b.created_at);
    if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 60000) return { error: 'Thời điểm làm bài không hợp lệ.' };
    created_at = d.toISOString();
  }
  return { value: { user_id, mode: b.mode, level, score, total, pct: Math.round((score / total) * 100), duration, created_at } };
}

function validateUser(b = {}, { creating } = {}) {
  const out = {};
  if (creating || b.email !== undefined) {
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 200) return { error: 'Email không hợp lệ.' };
    out.email = email;
  }
  if (b.name !== undefined) {
    const name = cleanName(b.name);
    if (name && (name.length < 2 || name.length > 24)) return { error: 'Tên cần từ 2 đến 24 ký tự.' };
    out.name = name || null;
  }
  if (b.note !== undefined) out.note = text(b.note, 500) || null;
  return { value: out };
}

function validateReport(b = {}, { admin } = {}) {
  if (!REPORT_TYPES.includes(b.target_type)) return { error: 'Loại báo lỗi không hợp lệ.' };
  const target_id = b.target_type === 'other' || b.target_id === '' || b.target_id == null ? null : intIn(b.target_id, 1, 2 ** 31 - 1);
  if (b.target_type !== 'other' && !target_id) return { error: 'Thiếu mã câu hỏi/thẻ bị báo lỗi.' };
  const message = text(b.message, 1000);
  if (message.length < 3) return { error: 'Mô tả lỗi cần ít nhất 3 ký tự.' };
  const v = { target_type: b.target_type, target_id, message };
  if (admin) {
    if (b.status !== undefined && !REPORT_STATUS.includes(b.status)) return { error: 'Trạng thái không hợp lệ.' };
    v.status = b.status || 'new';
    v.admin_note = text(b.admin_note, 1000) || null;
  }
  return { value: v };
}

module.exports = { TENSES, MODES, cleanName, validateQuestion, validateCard, validateAttempt, validateUser, validateReport };
