// Ngân hàng câu hỏi đa môn: cây ngành/môn, đọc/thêm/sửa/xóa câu hỏi & thẻ, nhập JSON,
// mục "AI mới tạo" của từng tài khoản và lịch sử thay đổi. Mọi thay đổi đi qua content.js.
const content = require('./content');
const { pool } = require('./db');
const { intIn, text, DEFAULT_PART } = require('./validate');

const idOf = (v) => intIn(v, 1, 2 ** 31 - 1);
const idList = (v) => (Array.isArray(v) ? v.map(idOf) : []);

module.exports = function bank(app, { wrap, bad, requireAuth, requireAdmin }) {
  // ---------- ngành / môn ----------
  app.get('/api/subjects', wrap(async (req, res) => {
    res.json({ tree: await content.subjectTree(), english_id: await content.englishSubjectId() });
  }));

  app.post('/api/subjects', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    const s = await content.createSubject({ name: b.name, parentId: idOf(b.parent_id), actorId: req.user.id });
    res.json({ subject: s });
  }));

  app.put('/api/subjects/:id', requireAdmin, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = req.body || {};
    const name = text(b.name, 80).replace(/\s+/g, ' ');
    if (!id) return bad(res, 'Mã ngành/môn không hợp lệ.');
    if (name.length < 2) return bad(res, 'Tên ngành/môn cần 2–80 ký tự.');
    const sort = b.sort === undefined || b.sort === '' ? null : intIn(b.sort, -100000, 100000);
    try {
      const { rows } = await pool.query(
        'UPDATE subjects SET name=$1, sort=COALESCE($2, sort) WHERE id=$3 AND deleted_at IS NULL RETURNING id, parent_id, name, sort',
        [name, sort, id]);
      if (!rows[0]) return bad(res, 'Không tìm thấy ngành/môn.', 404);
      res.json({ subject: rows[0] });
    } catch (e) {
      if (e.code === '23505') return bad(res, 'Đã có ngành/môn trùng tên ở cùng cấp.', 409);
      throw e;
    }
  }));

  // Đổi tên (hoặc gộp) một phần bài của môn: {from, to} — mọi câu hỏi/thẻ của phần from chuyển sang phần to.
  app.put('/api/subjects/:id/part', requireAdmin, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    const b = req.body || {};
    const from = text(b.from, 80), to = text(b.to, 80).replace(/\s+/g, ' ');
    if (!id || !from) return bad(res, 'Thiếu môn hoặc tên phần cần đổi.');
    if (to.length < 1) return bad(res, 'Tên phần mới cần 1–80 ký tự.');
    const n = await content.tx(async (c) => {
      let k = 0;
      for (const t of ['questions', 'flashcards']) {
        k += (await c.query(
          `UPDATE ${t} SET part=$3, updated_at=now() WHERE subject_id=$1 AND lower(COALESCE(part, '${DEFAULT_PART}'))=lower($2) AND deleted_at IS NULL`,
          [id, from, to])).rowCount;
      }
      return k;
    });
    res.json({ updated: n });
  }));

  // ---------- ngân hàng ----------
  // Lọc: type (question|flashcard), subject_id, part, topic, origin, q, mine=1 (chỉ của mình), batch_id, limit.
  app.get('/api/bank', requireAuth, wrap(async (req, res) => {
    const q = req.query;
    const items = await content.listItems({
      type: ['question', 'flashcard'].includes(q.type) ? q.type : undefined,
      subject_id: idOf(q.subject_id), part: text(q.part, 80) || undefined, topic: text(q.topic, 80) || undefined,
      origin: ['seed', 'manual', 'import', 'ai'].includes(q.origin) ? q.origin : undefined,
      owner_id: q.mine === '1' ? req.user.id : idOf(q.owner),
      batch_id: idOf(q.batch_id), q: text(q.q, 100) || undefined,
      includeInactive: q.all === '1', limit: q.limit,
    });
    res.json({ items });
  }));

  // Tạo tay (origin manual) hoặc nhập JSON (origin import): {subject_id?, items: [mục…]} — xem dạng mục ở content.js.
  for (const [path, origin] of [['/api/bank/items', 'manual'], ['/api/bank/import', 'import']]) {
    app.post(path, requireAdmin, wrap(async (req, res) => {
      const b = req.body || {};
      const out = await content.addItems({ ownerId: req.user.id, subjectId: idOf(b.subject_id), part: text(b.part, 80) || null, items: b.items, via: 'web', origin });
      res.json(out);
    }));
  }

  // Sửa: {items: [{type: 'question'|'flashcard', id, ...trường cần đổi}]}
  app.put('/api/bank/items', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    res.json(await content.updateItems({ actorId: req.user.id, items: b.items, via: 'web' }));
  }));

  // Xóa mềm: {questions: [id…], flashcards: [id…]}
  app.post('/api/bank/delete', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    const questions = idList(b.questions), flashcards = idList(b.flashcards);
    if ([...questions, ...flashcards].some((x) => !x)) return bad(res, 'Mã câu hỏi/thẻ không hợp lệ.');
    res.json(await content.deleteItems({ actorId: req.user.id, questions, flashcards, via: 'web' }));
  }));

  // Lịch sử thay đổi của một câu hỏi/thẻ.
  app.get('/api/bank/history/:type(question|flashcard)/:id', requireAdmin, wrap(async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã không hợp lệ.');
    const { rows } = await pool.query(
      `SELECT h.id, h.action, h.data, h.via, h.batch_id, h.created_at, u.name AS user_name FROM item_history h
       LEFT JOIN users u ON u.id = h.user_id WHERE h.item_type=$1 AND h.item_id=$2 ORDER BY h.id DESC LIMIT 100`,
      [req.params.type, id]);
    res.json({ history: rows });
  }));

  // ---------- mục "AI mới tạo" của tài khoản đang đăng nhập ----------
  app.get('/api/me/ai', requireAuth, wrap(async (req, res) => {
    res.json({ batches: await content.myBatches(req.user.id, { limit: intIn(req.query.limit, 1, 50) || 20, before: idOf(req.query.before) }) });
  }));
};
