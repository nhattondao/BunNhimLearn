// Lớp nội dung dùng chung cho web, connector Claude (MCP) và sau này Claude API:
// thêm/sửa/xóa câu hỏi & thẻ theo một dạng "mục" chung, ghi lịch sử, đọc ngân hàng và thống kê.
//
// Một "mục" (item) — dạng AI và JSON nhập dùng — có type:
// Mọi mục có thêm part? (phần bài, mặc định "Chung") nằm giữa môn và chủ đề.
//   mcq        trắc nghiệm   {type, level, topic, q, options[4], answer 0–3, explain?}
//   fill       điền chỗ trống {type, level, topic, q (có ___), a: [[đáp án…] mỗi chỗ trống], hint?, explain?, loose?}
//   flashcard  thẻ           {type, kind 'qa'|'cloze', topic, front, back, level?}
// mcq/fill lưu ở bảng questions (fill = essay k='b'), flashcard ở bảng flashcards.
const { pool, loadTenses } = require('./db');
const { validateQuestion, validateCard, DEFAULT_PART } = require('./validate');

const TENSE_NAME = Object.fromEntries(loadTenses().map((t) => [t.id, t.vi]));
const TABLE = { question: 'questions', flashcard: 'flashcards' };

class ContentError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; }
}

// Môn Tiếng Anh tạo ở bước chuyển dữ liệu 12 thì: nơi gán câu/thẻ cũ chỉ có tense.
let englishId;
async function englishSubjectId(c = pool) {
  if (englishId === undefined) {
    const { rows } = await c.query("SELECT value->>'subject_id' AS id FROM app_meta WHERE key='subjects-v1'");
    englishId = rows[0] ? Number(rows[0].id) : null;
  }
  return englishId;
}

// Câu/thẻ chỉ có tense → gán môn Tiếng Anh, chủ đề = tên thì.
async function fillLegacy(v, c) {
  if (v.tense && !v.subject_id) v.subject_id = await englishSubjectId(c);
  if (v.tense && !v.topic) v.topic = TENSE_NAME[v.tense] || v.tense;
  return v;
}

// Môn phải tồn tại, chưa xóa và là môn (có ngành cha), không phải ngành.
async function checkSubject(c, id) {
  const { rows } = await c.query('SELECT id, parent_id FROM subjects WHERE id=$1 AND deleted_at IS NULL', [id]);
  if (!rows[0]) return `Không có môn #${id} (hoặc đã bị xóa).`;
  if (!rows[0].parent_id) return `#${id} là ngành, cần chọn một môn bên trong ngành.`;
  return null;
}

// ---------- chuyển đổi giữa "mục" và dòng trong bảng ----------
function itemToRow(it, subject_id, part) {
  const base = { subject_id: it.subject_id ?? subject_id, part: it.part || part, topic: it.topic, level: it.level };
  if (it.type === 'mcq') {
    return { table: 'questions', v: validateQuestion({ ...base, kind: 'mcq', data: { q: it.q, options: it.options, answer: it.answer, explain: it.explain } }) };
  }
  if (it.type === 'fill') {
    return { table: 'questions', v: validateQuestion({ ...base, kind: 'essay', data: { k: 'b', q: it.q, a: it.a, hint: it.hint, explain: it.explain, loose: it.loose } }) };
  }
  if (it.type === 'flashcard') {
    return { table: 'flashcards', v: validateCard({ ...base, kind: it.kind || 'qa', front: it.front, back: it.back }) };
  }
  return { v: { error: 'type phải là mcq, fill hoặc flashcard.' } };
}

// Dòng questions/flashcards → "mục" gọn (có id) để trả cho Claude hoặc web.
function rowToItem(table, r) {
  const meta = { id: r.id, subject_id: r.subject_id, part: r.part || DEFAULT_PART, topic: r.topic, level: r.level, origin: r.origin, batch_id: r.batch_id,
    created_by: r.created_by, created_at: r.created_at, active: r.active };
  if (table === 'flashcards') return { type: 'flashcard', ...meta, kind: r.kind, front: r.front, back: r.back };
  const d = r.data || {};
  if (r.kind === 'mcq') return { type: 'mcq', ...meta, q: d.q, options: d.options, answer: d.answer, explain: d.explain };
  if (d.k === 'b') return { type: 'fill', ...meta, q: d.q, a: d.a, hint: d.hint, explain: d.explain, loose: d.loose };
  return { type: 'essay', ...meta, k: d.k, q: d.q, a: d.a, p: d.p, explain: d.explain };
}

async function logHistory(c, type, id, action, data, { userId = null, via = 'web', batchId = null } = {}) {
  await c.query('INSERT INTO item_history (item_type, item_id, action, data, user_id, via, batch_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [type, id, action, data, userId, via, batchId]);
}

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function insertRow(c, table, v, extra) {
  if (table === 'questions') {
    const { rows } = await c.query(
      `INSERT INTO questions (kind, level, tense, subject_id, topic, data, active, created_by, origin, batch_id, part)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [v.kind, v.level, v.tense, v.subject_id, v.topic, v.data, v.active !== false, extra.userId, extra.origin, extra.batchId, v.part]);
    return rows[0];
  }
  const { rows } = await c.query(
    `INSERT INTO flashcards (kind, level, tense, subject_id, topic, front, back, sort, active, created_by, origin, batch_id, part)
     VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8, (SELECT COALESCE(max(sort), 0) + 1 FROM flashcards)), $9,$10,$11,$12,$13) RETURNING *`,
    [v.kind, v.level, v.tense, v.subject_id, v.topic, v.front, v.back, v.sort, v.active !== false, extra.userId, extra.origin, extra.batchId, v.part]);
  return rows[0];
}

// ---------- thêm ----------
// Thêm nhiều mục một lần. Mục hợp lệ được lưu và dùng ngay (không qua bản nháp); mục lỗi trả về kèm lý do
// để người gọi (Claude) sửa và gửi lại. origin 'ai' thì gom vào một lô (ai_batches) của ownerId.
async function addItems({ ownerId, subjectId = null, part = null, items, via = 'web', origin = 'ai', note = null, source = null }) {
  if (!Array.isArray(items) || !items.length) throw new ContentError('Cần ít nhất một mục.');
  if (items.length > 200) throw new ContentError('Mỗi lần thêm tối đa 200 mục.');
  return tx(async (c) => {
    const subjectErr = new Map();
    const errors = [], ok = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i] || {};
      const { table, v } = itemToRow(it, subjectId, part);
      if (v.error) { errors.push({ index: i, error: v.error }); continue; }
      await fillLegacy(v.value, c);
      const sid = v.value.subject_id;
      if (!subjectErr.has(sid)) subjectErr.set(sid, sid ? await checkSubject(c, sid) : 'Thiếu môn học (subject_id).');
      if (subjectErr.get(sid)) { errors.push({ index: i, error: subjectErr.get(sid) }); continue; }
      ok.push({ index: i, table, value: v.value });
    }
    let batchId = null;
    if (ok.length && origin === 'ai') {
      const { rows } = await c.query(
        'INSERT INTO ai_batches (user_id, subject_id, via, note, source) VALUES ($1,$2,$3,$4,$5) RETURNING id',
        [ownerId, subjectId || ok[0].value.subject_id, via === 'api' ? 'api' : 'mcp', note, source]);
      batchId = rows[0].id;
    }
    const created = [];
    for (const x of ok) {
      const row = await insertRow(c, x.table, x.value, { userId: ownerId, origin, batchId });
      const type = x.table === 'questions' ? 'question' : 'flashcard';
      await logHistory(c, type, row.id, 'create', rowToItem(x.table, row), { userId: ownerId, via, batchId });
      created.push({ index: x.index, type, id: row.id });
    }
    return { batch_id: batchId, created, errors };
  });
}

// ---------- sửa ----------
// Sửa từng mục: {type: 'question'|'flashcard', id, ...các trường muốn đổi}. Trường không gửi giữ nguyên.
// onlyAi: chỉ cho sửa mục do AI tạo (connector Claude dùng chế độ này).
async function updateItems({ actorId, items, via = 'web', onlyAi = false }) {
  if (!Array.isArray(items) || !items.length) throw new ContentError('Cần ít nhất một mục để sửa.');
  if (items.length > 200) throw new ContentError('Mỗi lần sửa tối đa 200 mục.');
  return tx(async (c) => {
    const updated = [], errors = [];
    for (let i = 0; i < items.length; i++) {
      const p = items[i] || {};
      const table = TABLE[p.type];
      if (!table || !Number.isInteger(p.id)) { errors.push({ index: i, error: 'Cần type (question|flashcard) và id.' }); continue; }
      const { rows } = await c.query(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [p.id]);
      const cur = rows[0];
      if (!cur) { errors.push({ index: i, error: `Không tìm thấy ${p.type} #${p.id}.` }); continue; }
      if (onlyAi && cur.origin !== 'ai') { errors.push({ index: i, error: `${p.type} #${p.id} không do AI tạo nên không sửa qua connector.` }); continue; }
      const now = rowToItem(table, cur);
      const patch = { ...p };
      delete patch.id;
      if (table === 'questions') patch.type = now.type; // không đổi giữa mcq / fill
      const merged = { ...now, ...patch, type: patch.type || now.type };
      let v;
      if (now.type === 'essay') {
        v = validateQuestion({ kind: 'essay', level: merged.level, tense: cur.tense, subject_id: merged.subject_id, part: merged.part, topic: merged.topic,
          data: { k: merged.k, q: merged.q, a: merged.a, p: merged.p, explain: merged.explain } });
      } else {
        v = itemToRow(merged, merged.subject_id).v;
      }
      if (v.error) { errors.push({ index: i, error: v.error }); continue; }
      const val = v.value;
      if (!val.tense && cur.tense) val.tense = cur.tense;
      if (val.subject_id !== cur.subject_id) {
        const se = await checkSubject(c, val.subject_id);
        if (se) { errors.push({ index: i, error: se }); continue; }
      }
      const active = typeof p.active === 'boolean' ? p.active : cur.active;
      let row;
      if (table === 'questions') {
        ({ rows: [row] } = await c.query(
          `UPDATE questions SET level=$1, subject_id=$2, topic=$3, data=$4, tense=$5, active=$6, part=$8, updated_at=now() WHERE id=$7 RETURNING *`,
          [val.level, val.subject_id, val.topic, val.data, val.tense, active, cur.id, val.part]));
      } else {
        ({ rows: [row] } = await c.query(
          `UPDATE flashcards SET kind=$1, level=$2, subject_id=$3, topic=$4, front=$5, back=$6, tense=$7, active=$8, part=$10, updated_at=now() WHERE id=$9 RETURNING *`,
          [val.kind, val.level, val.subject_id, val.topic, val.front, val.back, val.tense, active, cur.id, val.part]));
      }
      await logHistory(c, p.type, cur.id, 'update', rowToItem(table, row), { userId: actorId, via, batchId: cur.batch_id });
      updated.push({ index: i, type: p.type, id: cur.id });
    }
    return { updated, errors };
  });
}

// ---------- xóa (mềm: vào thùng rác, khôi phục được ở trang quản trị) ----------
async function deleteItems({ actorId, questions = [], flashcards = [], via = 'web', onlyAi = false }) {
  const lists = { question: questions, flashcard: flashcards };
  const total = questions.length + flashcards.length;
  if (!total) throw new ContentError('Cần ít nhất một mã để xóa.');
  if (total > 500) throw new ContentError('Mỗi lần xóa tối đa 500 mục.');
  return tx(async (c) => {
    const deleted = [], errors = [];
    for (const [type, ids] of Object.entries(lists)) {
      const table = TABLE[type];
      for (const id of ids) {
        const { rows } = await c.query(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [id]);
        const cur = rows[0];
        if (!cur) { errors.push({ type, id, error: 'Không tìm thấy (có thể đã xóa).' }); continue; }
        if (onlyAi && cur.origin !== 'ai') { errors.push({ type, id, error: 'Không do AI tạo nên không xóa qua connector.' }); continue; }
        await c.query(`UPDATE ${table} SET deleted_at=now(), deleted_by=$2 WHERE id=$1`, [id, actorId]);
        await logHistory(c, type, id, 'delete', rowToItem(table, cur), { userId: actorId, via, batchId: cur.batch_id });
        deleted.push({ type, id });
      }
    }
    return { deleted, errors };
  });
}

// ---------- đọc ngân hàng ----------
// filter: subject_id, part, topic, batch_id, owner_id (created_by), origin, type ('question'|'flashcard'), q (tìm chữ), limit.
async function listItems(f = {}) {
  const limit = Math.max(1, Math.min(500, Number(f.limit) || 100));
  const out = [];
  for (const type of f.type ? [f.type] : ['question', 'flashcard']) {
    const table = TABLE[type];
    const w = ['deleted_at IS NULL'], args = [];
    const add = (sql, v) => { args.push(v); w.push(sql.replaceAll('?', '$' + args.length)); };
    if (!f.includeInactive) w.push('active');
    if (f.subject_id) add('subject_id = ?', f.subject_id);
    if (f.part) add(`lower(COALESCE(part, '${DEFAULT_PART}')) = lower(?)`, f.part);
    if (f.topic) add('lower(topic) = lower(?)', f.topic);
    if (f.batch_id) add('batch_id = ?', f.batch_id);
    if (f.owner_id) add('created_by = ?', f.owner_id);
    if (f.origin) add('origin = ?', f.origin);
    if (f.q) add(table === 'questions' ? 'data::text ILIKE ?' : '(front ILIKE ? OR back ILIKE ?)', '%' + String(f.q).replace(/[\\%_]/g, (ch) => '\\' + ch) + '%');
    const { rows } = await pool.query(`SELECT * FROM ${table} WHERE ${w.join(' AND ')} ORDER BY id DESC LIMIT ${limit}`, args);
    rows.forEach((r) => out.push(rowToItem(table, r)));
  }
  return out;
}

// Cây ngành → môn, kèm số câu hỏi/thẻ; mỗi môn có parts (phần → chủ đề) và topics (mọi chủ đề, kèm tên phần).
async function subjectTree() {
  const { rows: subs } = await pool.query('SELECT id, parent_id, name, sort FROM subjects WHERE deleted_at IS NULL ORDER BY sort, lower(name)');
  const { rows: cnt } = await pool.query(`
    SELECT subject_id, part, topic, sum(q)::int AS questions, sum(f)::int AS flashcards FROM (
      SELECT subject_id, COALESCE(part, $1) AS part, topic, 1 AS q, 0 AS f FROM questions  WHERE deleted_at IS NULL AND active
      UNION ALL
      SELECT subject_id, COALESCE(part, $1), topic, 0, 1 FROM flashcards WHERE deleted_at IS NULL AND active) x
    WHERE subject_id IS NOT NULL GROUP BY subject_id, part, topic ORDER BY lower(part), topic`, [DEFAULT_PART]);
  const by = new Map();
  cnt.forEach((r) => {
    const s = by.get(r.subject_id) || { questions: 0, flashcards: 0, parts: [], topics: [] };
    s.questions += r.questions; s.flashcards += r.flashcards;
    let p = s.parts.find((x) => x.name === r.part);
    if (!p) s.parts.push(p = { name: r.part, questions: 0, flashcards: 0, topics: [] });
    p.questions += r.questions; p.flashcards += r.flashcards;
    if (r.topic) {
      const t = { name: r.topic, part: r.part, questions: r.questions, flashcards: r.flashcards };
      p.topics.push(t); s.topics.push(t);
    }
    by.set(r.subject_id, s);
  });
  // Phần "Chung" luôn đứng cuối.
  by.forEach((s) => s.parts.sort((a, b) => (a.name === DEFAULT_PART) - (b.name === DEFAULT_PART)));
  return subs.filter((s) => !s.parent_id).map((n) => ({
    id: n.id, name: n.name,
    subjects: subs.filter((s) => s.parent_id === n.id).map((s) => ({ id: s.id, name: s.name, ...(by.get(s.id) || { questions: 0, flashcards: 0, parts: [], topics: [] }) })),
  }));
}

// Tạo ngành (không có parent_id) hoặc môn (parent_id = ngành). Trùng tên thì trả về cái đã có.
async function createSubject({ name, parentId = null, actorId = null }) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (n.length < 2 || n.length > 80) throw new ContentError('Tên ngành/môn cần 2–80 ký tự.');
  if (parentId) {
    const { rows } = await pool.query('SELECT parent_id FROM subjects WHERE id=$1 AND deleted_at IS NULL', [parentId]);
    if (!rows[0]) throw new ContentError(`Không có ngành #${parentId}.`, 404);
    if (rows[0].parent_id) throw new ContentError(`#${parentId} là môn; môn chỉ nằm trong ngành, không lồng nhau.`);
  }
  const ex = await pool.query('SELECT id, parent_id, name FROM subjects WHERE COALESCE(parent_id,0)=$1 AND lower(name)=lower($2) AND deleted_at IS NULL',
    [parentId || 0, n]);
  if (ex.rows[0]) return { ...ex.rows[0], existed: true };
  const { rows } = await pool.query(
    `INSERT INTO subjects (parent_id, name, sort, created_by)
     VALUES ($1,$2,(SELECT COALESCE(max(sort),0)+1 FROM subjects WHERE COALESCE(parent_id,0)=$3),$4) RETURNING id, parent_id, name`,
    [parentId, n, parentId || 0, actorId]);
  return { ...rows[0], existed: false };
}

// ---------- lô AI của một người (mục "AI mới tạo") ----------
async function myBatches(userId, { limit = 20, before = null } = {}) {
  const { rows: bs } = await pool.query(
    `SELECT b.id, b.subject_id, s.name AS subject, b.via, b.note, b.created_at FROM ai_batches b
     LEFT JOIN subjects s ON s.id = b.subject_id
     WHERE b.user_id=$1 AND ($2::int IS NULL OR b.id < $2) ORDER BY b.id DESC LIMIT $3`,
    [userId, before, Math.max(1, Math.min(50, limit))]);
  if (!bs.length) return [];
  const ids = bs.map((b) => b.id);
  const { rows: q } = await pool.query('SELECT * FROM questions  WHERE batch_id = ANY($1::int[]) AND deleted_at IS NULL ORDER BY id', [ids]);
  const { rows: f } = await pool.query('SELECT * FROM flashcards WHERE batch_id = ANY($1::int[]) AND deleted_at IS NULL ORDER BY id', [ids]);
  const items = [...q.map((r) => rowToItem('questions', r)), ...f.map((r) => rowToItem('flashcards', r))];
  return bs.map((b) => ({ ...b, items: items.filter((it) => it.batch_id === b.id) }));
}

// ---------- thống kê học của một người ----------
async function userStats(userId, { subjectId = null } = {}) {
  const { rows: topics } = await pool.query(
    `SELECT q.subject_id, s.name AS subject, COALESCE(q.part, '${DEFAULT_PART}') AS part, q.topic, count(*)::int AS total, count(*) FILTER (WHERE ai.ok)::int AS correct
     FROM attempt_items ai JOIN attempts a ON a.id = ai.attempt_id AND a.deleted_at IS NULL AND a.user_id = $1
     JOIN questions q ON q.id = ai.question_id LEFT JOIN subjects s ON s.id = q.subject_id
     WHERE ($2::int IS NULL OR q.subject_id = $2) GROUP BY 1, 2, 3, 4 ORDER BY (count(*) FILTER (WHERE ai.ok))::float / count(*), total DESC`,
    [userId, subjectId]);
  const { rows: wrong } = await pool.query(
    `SELECT q.*, count(*) FILTER (WHERE NOT ai.ok)::int AS wrong, count(*)::int AS seen
     FROM attempt_items ai JOIN attempts a ON a.id = ai.attempt_id AND a.deleted_at IS NULL AND a.user_id = $1
     JOIN questions q ON q.id = ai.question_id AND q.deleted_at IS NULL
     WHERE ($2::int IS NULL OR q.subject_id = $2) GROUP BY q.id HAVING count(*) FILTER (WHERE NOT ai.ok) > 0
     ORDER BY wrong DESC, seen DESC LIMIT 20`,
    [userId, subjectId]);
  const { rows: recent } = await pool.query(
    `SELECT a.id, a.mode, a.level, a.score, a.total, a.pct, a.part, a.topic, s.name AS subject, a.created_at FROM attempts a
     LEFT JOIN subjects s ON s.id = a.subject_id
     WHERE a.user_id=$1 AND a.deleted_at IS NULL AND ($2::int IS NULL OR a.subject_id = $2) ORDER BY a.created_at DESC LIMIT 10`,
    [userId, subjectId]);
  return {
    topics: topics.map((t) => ({ ...t, pct: Math.round((t.correct / t.total) * 100) })),
    often_wrong: wrong.map((r) => ({ ...rowToItem('questions', r), wrong: r.wrong, seen: r.seen })),
    recent_attempts: recent,
  };
}

module.exports = {
  ContentError, englishSubjectId, fillLegacy, checkSubject, rowToItem, logHistory, tx,
  addItems, updateItems, deleteItems, listItems, subjectTree, createSubject, myBatches, userStats,
};
