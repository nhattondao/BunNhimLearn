// API quản trị: CRUD cho câu hỏi, lượt làm (xếp hạng), người học, báo lỗi, flashcard, cùng thùng rác (xóa mềm).
// Xóa = đặt deleted_at (vào thùng rác); khôi phục = bỏ deleted_at; xóa vĩnh viễn chỉ làm được với dòng đã ở thùng rác.
const { TENSES, MODES, CARD_KINDS, validateQuestion, validateCard, validateAttempt, validateUser, validateReport, DEFAULT_PART } = require('./validate');
const content = require('./content');

const RES = ['questions', 'users', 'attempts', 'flashcards', 'reports', 'subjects'];
const NAME = { questions: 'câu hỏi', users: 'người học', attempts: 'lượt làm', flashcards: 'thẻ', reports: 'báo lỗi', subjects: 'ngành/môn' };
const ITEM = { questions: 'question', flashcards: 'flashcard' }; // bảng có ghi lịch sử
const RES_RE = RES.join('|');

module.exports = function admin(app, { pool, wrap, bad, requireAdmin, isAdmin }) {
  const idOf = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null; };
  const like = (s) => '%' + String(s).trim().replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  // Ghép điều kiện WHERE; mỗi "?" trong một điều kiện là cùng một tham số.
  function where() {
    const w = [], args = [];
    return {
      args,
      raw(sql) { w.push(sql); },
      add(sql, v) { args.push(v); w.push(sql.replaceAll('?', '$' + args.length)); },
      sql() { return w.length ? 'WHERE ' + w.join(' AND ') : ''; },
    };
  }
  const get = (path, fn) => app.get('/api/admin' + path, requireAdmin, wrap(fn));
  const post = (path, fn) => app.post('/api/admin' + path, requireAdmin, wrap(fn));
  const put = (path, fn) => app.put('/api/admin' + path, requireAdmin, wrap(fn));
  const del = (path, fn) => app.delete('/api/admin' + path, requireAdmin, wrap(fn));
  // Ghi lịch sử cho câu hỏi/thẻ sửa từ trang quản trị.
  const hist = (table, row, action, req) => content.logHistory(pool, ITEM[table], row.id, action,
    content.rowToItem(table, row), { userId: req.user.id, via: 'admin', batchId: row.batch_id });
  const dup = (e, msg) => { if (e.code === '23505') { const x = new Error(msg); x.status = 409; throw x; } throw e; };

  // ---------- tổng quan (số trên các thẻ mục) ----------
  get('/summary', async (req, res) => {
    const { rows } = await pool.query(`SELECT
      (SELECT count(*) FROM questions  WHERE deleted_at IS NULL)::int AS questions,
      (SELECT count(*) FROM users      WHERE deleted_at IS NULL)::int AS users,
      (SELECT count(*) FROM attempts   WHERE deleted_at IS NULL)::int AS attempts,
      (SELECT count(*) FROM flashcards WHERE deleted_at IS NULL)::int AS flashcards,
      (SELECT count(*) FROM reports    WHERE deleted_at IS NULL)::int AS reports,
      (SELECT count(*) FROM reports    WHERE deleted_at IS NULL AND status = 'new')::int AS reports_new,
      ((SELECT count(*) FROM questions WHERE deleted_at IS NOT NULL) + (SELECT count(*) FROM users WHERE deleted_at IS NOT NULL)
       + (SELECT count(*) FROM attempts WHERE deleted_at IS NOT NULL) + (SELECT count(*) FROM flashcards WHERE deleted_at IS NOT NULL)
       + (SELECT count(*) FROM reports WHERE deleted_at IS NOT NULL) + (SELECT count(*) FROM subjects WHERE deleted_at IS NOT NULL))::int AS trash`);
    res.json(rows[0]);
  });

  // ---------- câu hỏi ----------
  get('/questions', async (req, res) => {
    const q = req.query, w = where();
    w.raw('deleted_at IS NULL');
    if (idOf(q.id)) w.add('id = ?', idOf(q.id));
    if (['mcq', 'essay'].includes(q.kind)) w.add('kind = ?', q.kind);
    if ([1, 2, 3].includes(Number(q.level))) w.add('level = ?', Number(q.level));
    if (TENSES.includes(q.tense)) w.add('tense = ?', q.tense);
    if (idOf(q.subject_id)) w.add('subject_id = ?', idOf(q.subject_id));
    if (typeof q.part === 'string' && q.part.trim()) w.add(`lower(COALESCE(part, '${DEFAULT_PART}')) = lower(?)`, q.part.trim());
    if (typeof q.topic === 'string' && q.topic.trim()) w.add('lower(topic) = lower(?)', q.topic.trim());
    if (['seed', 'manual', 'import', 'ai'].includes(q.origin)) w.add('origin = ?', q.origin);
    if (q.active === 'true' || q.active === 'false') w.add('active = ?', q.active === 'true');
    if (typeof q.q === 'string' && q.q.trim()) w.add('data::text ILIKE ?', like(q.q));
    const { rows } = await pool.query(
      `SELECT id, kind, level, tense, subject_id, part, topic, origin, batch_id, created_by, data, active, updated_at
       FROM questions ${w.sql()} ORDER BY id DESC LIMIT 600`, w.args);
    res.json({ questions: rows });
  });

  post('/questions', async (req, res) => {
    const v = validateQuestion(req.body);
    if (v.error) return bad(res, v.error);
    const { kind, level, tense, subject_id, part, topic, data } = await content.fillLegacy(v.value);
    const se = await content.checkSubject(pool, subject_id);
    if (se) return bad(res, se);
    const { rows } = await pool.query(
      `INSERT INTO questions (kind, level, tense, subject_id, topic, data, active, created_by, origin, part)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'manual',$9) RETURNING *`,
      [kind, level, tense, subject_id, topic, data, req.body.active !== false, req.user.id, part]);
    await hist('questions', rows[0], 'create', req);
    res.json({ question: rows[0] });
  });

  post('/questions/import', async (req, res) => {
    const list = Array.isArray(req.body && req.body.items) ? req.body.items : null;
    if (!list || !list.length || list.length > 500) return bad(res, 'Cần một mảng items gồm 1–500 câu hỏi.');
    const vals = [];
    for (let i = 0; i < list.length; i++) {
      const v = validateQuestion(list[i]);
      if (v.error) return bad(res, `Câu thứ ${i + 1}: ${v.error}`);
      await content.fillLegacy(v.value);
      const se = await content.checkSubject(pool, v.value.subject_id);
      if (se) return bad(res, `Câu thứ ${i + 1}: ${se}`);
      vals.push(v.value);
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const v of vals) {
        const { rows } = await client.query(
          `INSERT INTO questions (kind, level, tense, subject_id, topic, data, created_by, origin, part) VALUES ($1,$2,$3,$4,$5,$6,$7,'import',$8) RETURNING *`,
          [v.kind, v.level, v.tense, v.subject_id, v.topic, v.data, req.user.id, v.part]);
        await content.logHistory(client, 'question', rows[0].id, 'create', content.rowToItem('questions', rows[0]), { userId: req.user.id, via: 'import' });
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    res.json({ added: vals.length });
  });

  put('/questions/:id', async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã câu hỏi không hợp lệ.');
    const b = req.body || {};
    let rows;
    if (Object.keys(b).length === 1 && typeof b.active === 'boolean') {
      ({ rows } = await pool.query('UPDATE questions SET active=$1, updated_at=now() WHERE id=$2 AND deleted_at IS NULL RETURNING *', [b.active, id]));
    } else {
      const v = validateQuestion(b);
      if (v.error) return bad(res, v.error);
      const { kind, level, tense, subject_id, part, topic, data } = await content.fillLegacy(v.value);
      const se = await content.checkSubject(pool, subject_id);
      if (se) return bad(res, se);
      ({ rows } = await pool.query(
        `UPDATE questions SET kind=$1, level=$2, tense=$3, subject_id=$4, topic=$5, data=$6, active=$7, part=$9, updated_at=now()
         WHERE id=$8 AND deleted_at IS NULL RETURNING *`,
        [kind, level, tense, subject_id, topic, data, b.active !== false, id, part]));
    }
    if (!rows[0]) return bad(res, 'Không tìm thấy câu hỏi.', 404);
    await hist('questions', rows[0], 'update', req);
    res.json({ question: rows[0] });
  });

  // ---------- người học ----------
  get('/users', async (req, res) => {
    const q = req.query, w = where();
    w.raw('u.deleted_at IS NULL');
    if (typeof q.q === 'string' && q.q.trim()) w.add('(u.name ILIKE ? OR u.email ILIKE ? OR u.note ILIKE ?)', like(q.q));
    if (q.status === 'pending') w.raw("u.google_sub LIKE 'pending:%'");
    if (q.status === 'active') w.raw("u.google_sub NOT LIKE 'pending:%'");
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.name, u.note, u.created_at, u.last_login, u.google_sub LIKE 'pending:%' AS pending,
              count(a.id)::int AS attempts, max(a.pct)::int AS best, round(avg(a.pct))::int AS avg, max(a.created_at) AS last_attempt
       FROM users u LEFT JOIN attempts a ON a.user_id = u.id AND a.deleted_at IS NULL
       ${w.sql()} GROUP BY u.id ORDER BY u.id DESC LIMIT 1000`, w.args);
    res.json({ users: rows.map((u) => ({ ...u, isAdmin: isAdmin(u) })) });
  });

  post('/users', async (req, res) => {
    const v = validateUser(req.body, { creating: true });
    if (v.error) return bad(res, v.error);
    const { email, name = null, note = null } = v.value;
    const ex = await pool.query('SELECT id, deleted_at FROM users WHERE lower(email) = $1 LIMIT 1', [email]);
    if (ex.rows[0]) return bad(res, `Email này đã có tài khoản #${ex.rows[0].id}${ex.rows[0].deleted_at ? ' (đang ở thùng rác — hãy khôi phục)' : ''}.`, 409);
    try {
      const { rows } = await pool.query(
        'INSERT INTO users (google_sub, email, name, note) VALUES ($1,$2,$3,$4) RETURNING *', ['pending:' + email, email, name, note]);
      res.json({ user: rows[0] });
    } catch (e) { dup(e, 'Tên hiển thị này đã có người dùng.'); }
  });

  put('/users/:id', async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã người học không hợp lệ.');
    const v = validateUser(req.body);
    if (v.error) return bad(res, v.error);
    const { rows: cur } = await pool.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL', [id]);
    if (!cur[0]) return bad(res, 'Không tìm thấy người học.', 404);
    const pending = cur[0].google_sub.startsWith('pending:');
    const f = v.value;
    if (f.email !== undefined && f.email !== cur[0].email.toLowerCase() && !pending) {
      return bad(res, 'Chỉ sửa được email của tài khoản chưa đăng nhập lần nào (email Gmail tự cập nhật khi đăng nhập).');
    }
    if (f.email !== undefined && f.email !== cur[0].email.toLowerCase()) {
      const ex = await pool.query('SELECT id FROM users WHERE lower(email) = $1 AND id <> $2 LIMIT 1', [f.email, id]);
      if (ex.rows[0]) return bad(res, `Email này đã có tài khoản #${ex.rows[0].id}.`, 409);
    }
    const sets = [], args = [];
    const set = (col, val) => { args.push(val); sets.push(`${col}=$${args.length}`); };
    if (f.name !== undefined) set('name', f.name);
    if (f.note !== undefined) set('note', f.note);
    if (f.email !== undefined && pending) { set('email', f.email); set('google_sub', 'pending:' + f.email); }
    if (!sets.length) return res.json({ user: cur[0] });
    args.push(id);
    try {
      const { rows } = await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id=$${args.length} RETURNING *`, args);
      res.json({ user: rows[0] });
    } catch (e) { dup(e, 'Tên hiển thị này đã có người dùng.'); }
  });

  // ---------- lượt làm (nguồn của bảng xếp hạng) ----------
  get('/attempts', async (req, res) => {
    const q = req.query, w = where();
    w.raw('a.deleted_at IS NULL');
    if (idOf(q.user)) w.add('a.user_id = ?', idOf(q.user));
    if (MODES.includes(q.mode)) w.add('a.mode = ?', q.mode);
    if ([0, 1, 2, 3].includes(Number(q.level)) && q.level !== '' && q.level !== undefined) w.add('a.level = ?', Number(q.level));
    const { rows } = await pool.query(
      `SELECT a.id, a.user_id, a.mode, a.level, a.score, a.total, a.pct, a.duration, a.by_tense, a.created_at,
              cardinality(a.question_ids) = 0 AS manual, u.name AS user_name, u.email AS user_email, u.deleted_at IS NOT NULL AS user_deleted
       FROM attempts a JOIN users u ON u.id = a.user_id ${w.sql()} ORDER BY a.created_at DESC LIMIT 500`, w.args);
    res.json({ attempts: rows });
  });

  const userAlive = async (id) => (await pool.query('SELECT 1 FROM users WHERE id=$1 AND deleted_at IS NULL', [id])).rowCount > 0;

  post('/attempts', async (req, res) => {
    const v = validateAttempt(req.body);
    if (v.error) return bad(res, v.error);
    const a = v.value;
    if (!(await userAlive(a.user_id))) return bad(res, 'Không tìm thấy người học này.', 404);
    const { rows } = await pool.query(
      `INSERT INTO attempts (user_id, mode, level, score, total, pct, duration, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8::timestamptz, now())) RETURNING *`,
      [a.user_id, a.mode, a.level, a.score, a.total, a.pct, a.duration, a.created_at]);
    res.json({ attempt: rows[0] });
  });

  put('/attempts/:id', async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã lượt làm không hợp lệ.');
    const v = validateAttempt(req.body);
    if (v.error) return bad(res, v.error);
    const a = v.value;
    if (!(await userAlive(a.user_id))) return bad(res, 'Không tìm thấy người học này.', 404);
    const { rows } = await pool.query(
      `UPDATE attempts SET user_id=$1, mode=$2, level=$3, score=$4, total=$5, pct=$6, duration=$7,
              created_at=COALESCE($8::timestamptz, created_at)
       WHERE id=$9 AND deleted_at IS NULL RETURNING *`,
      [a.user_id, a.mode, a.level, a.score, a.total, a.pct, a.duration, a.created_at, id]);
    if (!rows[0]) return bad(res, 'Không tìm thấy lượt làm.', 404);
    res.json({ attempt: rows[0] });
  });

  // Xóa nhiều lượt một lúc (ví dụ: reset điểm của một người).
  post('/attempts/delete', async (req, res) => {
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(idOf) : [];
    if (!ids.length || ids.length > 1000 || ids.some((x) => !x)) return bad(res, 'Cần danh sách 1–1000 mã lượt làm.');
    const { rowCount } = await pool.query(
      'UPDATE attempts SET deleted_at=now(), deleted_by=$2 WHERE id = ANY($1::int[]) AND deleted_at IS NULL', [ids, req.user.id]);
    res.json({ deleted: rowCount });
  });

  // ---------- flashcard ----------
  get('/flashcards', async (req, res) => {
    const q = req.query, w = where();
    w.raw('deleted_at IS NULL');
    if (idOf(q.id)) w.add('id = ?', idOf(q.id));
    if (TENSES.includes(q.tense)) w.add('tense = ?', q.tense);
    if (idOf(q.subject_id)) w.add('subject_id = ?', idOf(q.subject_id));
    if (typeof q.part === 'string' && q.part.trim()) w.add(`lower(COALESCE(part, '${DEFAULT_PART}')) = lower(?)`, q.part.trim());
    if (typeof q.topic === 'string' && q.topic.trim()) w.add('lower(topic) = lower(?)', q.topic.trim());
    if (['seed', 'manual', 'import', 'ai'].includes(q.origin)) w.add('origin = ?', q.origin);
    if (CARD_KINDS.includes(q.kind)) w.add('kind = ?', q.kind);
    if (q.active === 'true' || q.active === 'false') w.add('active = ?', q.active === 'true');
    if (typeof q.q === 'string' && q.q.trim()) w.add('(front ILIKE ? OR back ILIKE ?)', like(q.q));
    const { rows } = await pool.query(
      `SELECT id, code, tense, subject_id, part, topic, origin, batch_id, created_by, kind, level, front, back, sort, active, updated_at
       FROM flashcards ${w.sql()} ORDER BY sort, id LIMIT 1000`, w.args);
    res.json({ cards: rows });
  });

  post('/flashcards', async (req, res) => {
    const v = validateCard(req.body);
    if (v.error) return bad(res, v.error);
    const c = await content.fillLegacy(v.value);
    const se = await content.checkSubject(pool, c.subject_id);
    if (se) return bad(res, se);
    const { rows } = await pool.query(
      `INSERT INTO flashcards (tense, subject_id, topic, kind, level, front, back, sort, active, created_by, origin, part)
       VALUES ($1,$2,$3,$4,$5,$6,$7, COALESCE($8, (SELECT COALESCE(max(sort), 0) + 1 FROM flashcards)), $9, $10, 'manual', $11) RETURNING *`,
      [c.tense, c.subject_id, c.topic, c.kind, c.level, c.front, c.back, c.sort, c.active, req.user.id, c.part]);
    await hist('flashcards', rows[0], 'create', req);
    res.json({ card: rows[0] });
  });

  put('/flashcards/:id', async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã thẻ không hợp lệ.');
    const b = req.body || {};
    let rows;
    if (Object.keys(b).length === 1 && typeof b.active === 'boolean') {
      ({ rows } = await pool.query('UPDATE flashcards SET active=$1, updated_at=now() WHERE id=$2 AND deleted_at IS NULL RETURNING *', [b.active, id]));
    } else {
      const v = validateCard(b);
      if (v.error) return bad(res, v.error);
      const c = await content.fillLegacy(v.value);
      const se = await content.checkSubject(pool, c.subject_id);
      if (se) return bad(res, se);
      ({ rows } = await pool.query(
        `UPDATE flashcards SET tense=$1, subject_id=$2, topic=$3, kind=$4, level=$5, front=$6, back=$7, sort=COALESCE($8, sort), active=$9, part=$11, updated_at=now()
         WHERE id=$10 AND deleted_at IS NULL RETURNING *`,
        [c.tense, c.subject_id, c.topic, c.kind, c.level, c.front, c.back, c.sort, c.active, id, c.part]));
    }
    if (!rows[0]) return bad(res, 'Không tìm thấy thẻ.', 404);
    await hist('flashcards', rows[0], 'update', req);
    res.json({ card: rows[0] });
  });

  // ---------- báo lỗi ----------
  get('/reports', async (req, res) => {
    const q = req.query, w = where();
    w.raw('r.deleted_at IS NULL');
    if (['new', 'doing', 'done', 'rejected'].includes(q.status)) w.add('r.status = ?', q.status);
    if (q.status === 'open') w.raw("r.status IN ('new','doing')");
    if (['question', 'flashcard', 'other'].includes(q.type)) w.add('r.target_type = ?', q.type);
    if (typeof q.q === 'string' && q.q.trim()) w.add('(r.message ILIKE ? OR r.admin_note ILIKE ?)', like(q.q));
    const { rows } = await pool.query(
      `SELECT r.id, r.user_id, r.target_type, r.target_id, r.message, r.status, r.admin_note, r.created_at, r.updated_at,
              u.name AS user_name, u.email AS user_email,
              CASE r.target_type WHEN 'question' THEN qq.data->>'q' WHEN 'flashcard' THEN f.front END AS target_text,
              CASE r.target_type WHEN 'question' THEN qq.id IS NULL OR qq.deleted_at IS NOT NULL
                                 WHEN 'flashcard' THEN f.id IS NULL OR f.deleted_at IS NOT NULL ELSE false END AS target_gone
       FROM reports r
       LEFT JOIN users u ON u.id = r.user_id
       LEFT JOIN questions qq ON r.target_type = 'question' AND qq.id = r.target_id
       LEFT JOIN flashcards f ON r.target_type = 'flashcard' AND f.id = r.target_id
       ${w.sql()}
       ORDER BY array_position(ARRAY['new','doing','done','rejected'], r.status), r.created_at DESC LIMIT 500`, w.args);
    res.json({ reports: rows });
  });

  post('/reports', async (req, res) => {
    const v = validateReport(req.body, { admin: true });
    if (v.error) return bad(res, v.error);
    const r = v.value;
    const { rows } = await pool.query(
      `INSERT INTO reports (user_id, target_type, target_id, message, status, admin_note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [req.user.id, r.target_type, r.target_id, r.message, r.status, r.admin_note]);
    res.json({ report: rows[0] });
  });

  put('/reports/:id', async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã báo lỗi không hợp lệ.');
    const v = validateReport(req.body, { admin: true });
    if (v.error) return bad(res, v.error);
    const r = v.value;
    const { rows } = await pool.query(
      `UPDATE reports SET target_type=$1, target_id=$2, message=$3, status=$4, admin_note=$5, updated_at=now()
       WHERE id=$6 AND deleted_at IS NULL RETURNING *`,
      [r.target_type, r.target_id, r.message, r.status, r.admin_note, id]);
    if (!rows[0]) return bad(res, 'Không tìm thấy báo lỗi.', 404);
    res.json({ report: rows[0] });
  });

  // ---------- xóa mềm (chuyển vào thùng rác), dùng chung cho mọi mục ----------
  del(`/:res(${RES_RE})/:id`, async (req, res) => {
    const t = req.params.res, id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã không hợp lệ.');
    if (t === 'users') {
      if (id === req.user.id) return bad(res, 'Không thể xóa chính tài khoản bạn đang dùng.');
      const { rows } = await pool.query('SELECT email FROM users WHERE id=$1', [id]);
      if (rows[0] && isAdmin(rows[0])) return bad(res, 'Đây là tài khoản quản trị. Hãy bỏ email này khỏi ADMIN_EMAILS trên Railway trước.');
    }
    const { rows } = await pool.query(
      `UPDATE ${t} SET deleted_at=now(), deleted_by=$2 WHERE id=$1 AND deleted_at IS NULL RETURNING *`, [id, req.user.id]);
    if (!rows[0]) return bad(res, `Không tìm thấy ${NAME[t]} này (có thể đã ở trong thùng rác).`, 404);
    if (ITEM[t]) await hist(t, rows[0], 'delete', req);
    res.json({ ok: true });
  });

  // ---------- thùng rác ----------
  const TRASH = {
    questions: `SELECT x.id, x.data->>'q' AS label, json_build_object('kind', x.kind, 'level', x.level, 'tense', x.tense) AS extra,
                       x.deleted_at, d.name AS deleted_by_name FROM questions x`,
    users: `SELECT x.id, COALESCE(x.name, '(chưa đặt tên)') AS label,
                   json_build_object('email', x.email, 'attempts', (SELECT count(*) FROM attempts a WHERE a.user_id = x.id)) AS extra,
                   x.deleted_at, d.name AS deleted_by_name FROM users x`,
    attempts: `SELECT x.id, COALESCE(u.name, u.email) AS label,
                      json_build_object('mode', x.mode, 'level', x.level, 'score', x.score, 'total', x.total, 'pct', x.pct, 'at', x.created_at, 'userDeleted', u.deleted_at IS NOT NULL) AS extra,
                      x.deleted_at, d.name AS deleted_by_name FROM attempts x JOIN users u ON u.id = x.user_id`,
    flashcards: `SELECT x.id, x.front AS label, json_build_object('kind', x.kind, 'tense', x.tense) AS extra,
                        x.deleted_at, d.name AS deleted_by_name FROM flashcards x`,
    reports: `SELECT x.id, x.message AS label, json_build_object('type', x.target_type, 'target', x.target_id, 'status', x.status) AS extra,
                     x.deleted_at, d.name AS deleted_by_name FROM reports x`,
    subjects: `SELECT x.id, x.name AS label, json_build_object('parent', p.name) AS extra,
                      x.deleted_at, d.name AS deleted_by_name FROM subjects x LEFT JOIN subjects p ON p.id = x.parent_id`,
  };
  const typesOf = (t) => (RES.includes(t) ? [t] : RES);

  get('/trash', async (req, res) => {
    const out = [];
    for (const t of typesOf(req.query.type)) {
      const { rows } = await pool.query(
        `${TRASH[t]} LEFT JOIN users d ON d.id = x.deleted_by WHERE x.deleted_at IS NOT NULL ORDER BY x.deleted_at DESC LIMIT 500`);
      rows.forEach((r) => out.push({ type: t, ...r }));
    }
    out.sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
    res.json({ items: out });
  });

  post(`/trash/:res(${RES_RE})/:id/restore`, async (req, res) => {
    const t = req.params.res, id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã không hợp lệ.');
    let rows;
    try {
      ({ rows } = await pool.query(`UPDATE ${t} SET deleted_at=NULL, deleted_by=NULL WHERE id=$1 AND deleted_at IS NOT NULL RETURNING *`, [id]));
    } catch (e) { dup(e, 'Đã có ngành/môn trùng tên đang dùng; hãy đổi tên cái đó trước khi khôi phục.'); }
    if (!rows[0]) return bad(res, `Không có ${NAME[t]} #${id} trong thùng rác.`, 404);
    if (ITEM[t]) await hist(t, rows[0], 'restore', req);
    res.json({ ok: true });
  });

  del(`/trash/:res(${RES_RE})/:id`, async (req, res) => {
    const t = req.params.res, id = idOf(req.params.id);
    if (!id) return bad(res, 'Mã không hợp lệ.');
    const { rowCount } = await pool.query(`DELETE FROM ${t} WHERE id=$1 AND deleted_at IS NOT NULL`, [id]);
    if (!rowCount) return bad(res, `Không có ${NAME[t]} #${id} trong thùng rác.`, 404);
    res.json({ ok: true });
  });

  // Dọn sạch thùng rác (một mục hoặc tất cả). Xóa vĩnh viễn người học sẽ xóa luôn mọi lượt làm của họ.
  del('/trash', async (req, res) => {
    const client = await pool.connect();
    const counts = {};
    try {
      await client.query('BEGIN');
      for (const t of ['attempts', 'reports', 'flashcards', 'questions', 'users', 'subjects'].filter((x) => typesOf(req.query.type).includes(x))) {
        counts[t] = (await client.query(`DELETE FROM ${t} WHERE deleted_at IS NOT NULL`)).rowCount;
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
    res.json({ deleted: counts });
  });
};
