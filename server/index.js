// API ôn 12 thì: đăng nhập Gmail, lấy đề, nộp bài, bảng xếp hạng, quản trị câu hỏi.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { pool, migrate } = require('./db');
const { TENSES, validateQuestion } = require('./validate');

const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const ADMIN_EMAILS = (process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const DEV_LOGIN = process.env.DEV_LOGIN === 'true'; // chỉ để chạy thử trên máy, KHÔNG bật trên Railway
let SECRET = process.env.SESSION_SECRET;
if (!SECRET) {
  SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('Chưa đặt SESSION_SECRET: mọi người sẽ bị đăng xuất mỗi khi server khởi động lại.');
}
const google = new OAuth2Client(GOOGLE_CLIENT_ID);

const app = express();
app.set('trust proxy', 1);
const origins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : true }));
app.use(express.json({ limit: '300kb' }));

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const isAdmin = (u) => !!u && ADMIN_EMAILS.includes(String(u.email).toLowerCase());
const pub = (u) => ({ id: u.id, name: u.name, email: u.email, isAdmin: isAdmin(u), needsName: !u.name });

// ---------- xác thực ----------
async function loadUser(req) {
  const h = req.get('authorization') || '';
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  try {
    const { uid } = jwt.verify(m[1], SECRET);
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [uid]);
    return rows[0] || null;
  } catch {
    return null;
  }
}
const optionalAuth = wrap(async (req, res, next) => { req.user = await loadUser(req); next(); });
const requireAuth = wrap(async (req, res, next) => {
  req.user = await loadUser(req);
  if (!req.user) return bad(res, 'Bạn cần đăng nhập.', 401);
  next();
});
const requireAdmin = wrap(async (req, res, next) => {
  req.user = await loadUser(req);
  if (!req.user) return bad(res, 'Bạn cần đăng nhập.', 401);
  if (!isAdmin(req.user)) return bad(res, 'Chỉ quản trị viên mới làm được việc này.', 403);
  next();
});

async function upsertUser(sub, email) {
  const { rows } = await pool.query(
    `INSERT INTO users (google_sub, email, last_login) VALUES ($1,$2,now())
     ON CONFLICT (google_sub) DO UPDATE SET email=EXCLUDED.email, last_login=now() RETURNING *`,
    [sub, email]
  );
  return rows[0];
}
const session = (u) => jwt.sign({ uid: u.id }, SECRET, { expiresIn: '90d' });

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/config', (req, res) => res.json({ googleClientId: GOOGLE_CLIENT_ID || null, devLogin: DEV_LOGIN }));

app.post('/api/auth/google', wrap(async (req, res) => {
  if (!GOOGLE_CLIENT_ID) return bad(res, 'Server chưa cấu hình GOOGLE_CLIENT_ID.', 500);
  const credential = req.body && req.body.credential;
  if (typeof credential !== 'string') return bad(res, 'Thiếu thông tin đăng nhập Google.');
  let p;
  try {
    const ticket = await google.verifyIdToken({ idToken: credential, audience: GOOGLE_CLIENT_ID });
    p = ticket.getPayload();
  } catch {
    return bad(res, 'Không xác minh được tài khoản Google. Hãy thử đăng nhập lại.', 401);
  }
  if (!p || !p.sub || !p.email || p.email_verified === false) return bad(res, 'Tài khoản Google chưa xác minh email.', 401);
  const u = await upsertUser(p.sub, p.email);
  res.json({ token: session(u), user: pub(u), suggestedName: p.name || p.given_name || '' });
}));

if (DEV_LOGIN) {
  app.post('/api/auth/dev', wrap(async (req, res) => {
    const email = String((req.body && req.body.email) || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(email)) return bad(res, 'Email không hợp lệ.');
    const u = await upsertUser('dev:' + email, email);
    res.json({ token: session(u), user: pub(u), suggestedName: email.split('@')[0] });
  }));
}

app.get('/api/me', requireAuth, (req, res) => res.json({ user: pub(req.user) }));

app.put('/api/me', requireAuth, wrap(async (req, res) => {
  const name = String((req.body && req.body.name) || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 24) return bad(res, 'Tên cần từ 2 đến 24 ký tự.');
  try {
    const { rows } = await pool.query('UPDATE users SET name=$1 WHERE id=$2 RETURNING *', [name, req.user.id]);
    res.json({ user: pub(rows[0]) });
  } catch (e) {
    if (e.code === '23505') return bad(res, 'Tên này đã có người dùng, hãy chọn tên khác.', 409);
    throw e;
  }
}));

// ---------- câu hỏi & đề ----------
app.get('/api/questions/stats', wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT kind, level, count(*)::int AS n FROM questions WHERE active GROUP BY kind, level ORDER BY kind, level'
  );
  res.json({ stats: rows });
}));

const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };

// Ưu tiên câu chưa gặp, rồi đến câu gặp lâu nhất; cùng hạng thì ngẫu nhiên.
function pick(list, n, seen) {
  return list
    .map((q) => ({ q, k: (seen.get(q.id) || 0) + Math.random() }))
    .sort((a, b) => a.k - b.k)
    .slice(0, n)
    .map((x) => x.q);
}

app.post('/api/tests', optionalAuth, wrap(async (req, res) => {
  const b = req.body || {};
  const mode = b.mode;
  if (!['quiz', 'essay', 'mix'].includes(mode)) return bad(res, 'Phần thi không hợp lệ.');
  const level = Number(b.level);
  if (mode !== 'mix' && ![1, 2, 3].includes(level)) return bad(res, 'Mức độ không hợp lệ.');
  const n = Math.max(5, Math.min(20, Number(b.n) || 20));

  const seen = new Map();
  if (req.user) {
    const { rows } = await pool.query(
      `SELECT q AS id, extract(epoch FROM max(a.created_at))::float8 AS t
       FROM attempts a, unnest(a.question_ids) AS q WHERE a.user_id=$1 GROUP BY q`,
      [req.user.id]
    );
    rows.forEach((r) => seen.set(r.id, r.t));
  } else if (Array.isArray(b.avoid)) {
    b.avoid.slice(-1000).forEach((id, i) => { if (Number.isInteger(id)) seen.set(id, i + 1); });
  }

  const { rows: all } = await pool.query('SELECT id, kind, level, tense, data FROM questions WHERE active');
  const bank = (kind, lv) => all.filter((q) => q.kind === kind && q.level === lv);

  let items;
  if (mode === 'mix') {
    const plan = { 1: [4, 3], 2: [4, 3], 3: [4, 2] };
    items = [];
    for (const lv of [1, 2, 3]) {
      const es = pick(bank('essay', lv), plan[lv][1], seen);
      const mq = pick(bank('mcq', lv), plan[lv][0] + (plan[lv][1] - es.length), seen);
      items.push(...shuffle([...mq, ...es]));
    }
  } else {
    items = shuffle(pick(bank(mode === 'quiz' ? 'mcq' : 'essay', level), n, seen));
  }
  if (!items.length) return bad(res, 'Ngân hàng chưa có câu hỏi cho lựa chọn này.', 404);
  res.json({ items });
}));

app.post('/api/attempts', requireAuth, wrap(async (req, res) => {
  const b = req.body || {};
  const mode = b.mode;
  if (!['quiz', 'essay', 'mix'].includes(mode)) return bad(res, 'Phần thi không hợp lệ.');
  const level = mode === 'mix' ? 0 : Number(b.level);
  if (mode !== 'mix' && ![1, 2, 3].includes(level)) return bad(res, 'Mức độ không hợp lệ.');
  const items = Array.isArray(b.items) ? b.items : [];
  if (items.length < 1 || items.length > 25) return bad(res, 'Bài làm phải có từ 1 đến 25 câu.');
  const ids = items.map((x) => Number(x && x.id));
  if (!ids.every(Number.isInteger) || new Set(ids).size !== ids.length) return bad(res, 'Danh sách câu không hợp lệ.');
  const { rows } = await pool.query('SELECT id, tense FROM questions WHERE id = ANY($1::int[])', [ids]);
  if (rows.length !== ids.length) return bad(res, 'Có câu hỏi không còn trong ngân hàng.');
  const tenseOf = new Map(rows.map((r) => [r.id, r.tense]));
  const byTense = {};
  let score = 0;
  items.forEach((x, i) => {
    const t = tenseOf.get(ids[i]);
    byTense[t] = byTense[t] || [0, 0];
    byTense[t][1]++;
    if (x.ok === true) { byTense[t][0]++; score++; }
  });
  const total = ids.length;
  const pct = Math.round((score / total) * 100);
  const duration = Math.max(0, Math.min(6 * 3600, Math.round(Number(b.duration) || 0)));
  const { rows: ins } = await pool.query(
    `INSERT INTO attempts (user_id, mode, level, score, total, pct, duration, by_tense, question_ids)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [req.user.id, mode, level, score, total, pct, duration, byTense, ids]
  );
  res.json({ attempt: attemptOut(ins[0]) });
}));

const attemptOut = (a) => ({
  id: a.id, mode: a.mode, level: a.level, score: a.score, total: a.total, pct: a.pct,
  duration: a.duration, byTense: a.by_tense, at: new Date(a.created_at).getTime(),
});

// ---------- bảng xếp hạng & lịch sử ----------
function modeLevel(q) {
  const mode = ['quiz', 'essay', 'mix'].includes(q.mode) ? q.mode : 'quiz';
  const level = mode === 'mix' ? 0 : [0, 1, 2, 3].includes(Number(q.level)) ? Number(q.level) : 0;
  return { mode, level };
}

app.get('/api/leaderboard', wrap(async (req, res) => {
  const { mode, level } = modeLevel(req.query);
  const { rows } = await pool.query(
    `WITH a AS (
       SELECT user_id, pct, created_at,
              row_number() OVER (PARTITION BY user_id ORDER BY created_at) AS rn,
              count(*)     OVER (PARTITION BY user_id) AS cnt
       FROM attempts WHERE mode=$1 AND ($2::int = 0 OR level=$2::int))
     SELECT u.id, COALESCE(u.name, 'Chưa đặt tên') AS name,
            max(a.cnt)::int AS n, max(a.pct)::int AS best, round(avg(a.pct))::int AS avg,
            max(a.pct) FILTER (WHERE a.rn = a.cnt)::int AS last,
            max(a.pct) FILTER (WHERE a.rn = 1)::int AS first,
            extract(epoch FROM max(a.created_at))*1000 AS last_at
     FROM a JOIN users u ON u.id = a.user_id
     GROUP BY u.id, u.name
     ORDER BY best DESC, avg DESC, n DESC`,
    [mode, level]
  );
  res.json({ mode, level, rows: rows.map((r) => ({ ...r, last_at: Number(r.last_at) })) });
}));

app.get('/api/users/:id/attempts', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return bad(res, 'Mã người dùng không hợp lệ.');
  const { mode, level } = modeLevel(req.query);
  const u = await pool.query('SELECT id, name FROM users WHERE id=$1', [id]);
  if (!u.rows[0]) return bad(res, 'Không tìm thấy người này.', 404);
  const { rows } = await pool.query(
    `SELECT * FROM (SELECT * FROM attempts WHERE user_id=$1 AND mode=$2 AND ($3::int = 0 OR level=$3::int)
       ORDER BY created_at DESC LIMIT 300) x ORDER BY created_at`,
    [id, mode, level]
  );
  res.json({ user: { id, name: u.rows[0].name }, attempts: rows.map(attemptOut) });
}));

app.get('/api/me/attempts', requireAuth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM (SELECT * FROM attempts WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1000) x ORDER BY created_at',
    [req.user.id]
  );
  res.json({ attempts: rows.map(attemptOut) });
}));

// ---------- quản trị câu hỏi ----------
app.get('/api/admin/questions', requireAdmin, wrap(async (req, res) => {
  const q = req.query;
  const where = [];
  const args = [];
  if (['mcq', 'essay'].includes(q.kind)) { args.push(q.kind); where.push(`kind=$${args.length}`); }
  if ([1, 2, 3].includes(Number(q.level))) { args.push(Number(q.level)); where.push(`level=$${args.length}`); }
  if (TENSES.includes(q.tense)) { args.push(q.tense); where.push(`tense=$${args.length}`); }
  if (q.active === 'true' || q.active === 'false') { args.push(q.active === 'true'); where.push(`active=$${args.length}`); }
  if (typeof q.q === 'string' && q.q.trim()) { args.push('%' + q.q.trim() + '%'); where.push(`data::text ILIKE $${args.length}`); }
  const { rows } = await pool.query(
    `SELECT id, kind, level, tense, data, active, updated_at FROM questions
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 600`,
    args
  );
  res.json({ questions: rows });
}));

app.post('/api/admin/questions', requireAdmin, wrap(async (req, res) => {
  const v = validateQuestion(req.body);
  if (v.error) return bad(res, v.error);
  const { kind, level, tense, data } = v.value;
  const { rows } = await pool.query(
    'INSERT INTO questions (kind, level, tense, data, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [kind, level, tense, data, req.user.id]
  );
  res.json({ question: rows[0] });
}));

app.post('/api/admin/questions/import', requireAdmin, wrap(async (req, res) => {
  const list = Array.isArray(req.body && req.body.items) ? req.body.items : null;
  if (!list || !list.length || list.length > 500) return bad(res, 'Cần một mảng items gồm 1–500 câu hỏi.');
  const vals = [];
  for (let i = 0; i < list.length; i++) {
    const v = validateQuestion(list[i]);
    if (v.error) return bad(res, `Câu thứ ${i + 1}: ${v.error}`);
    vals.push(v.value);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const v of vals) {
      await client.query('INSERT INTO questions (kind, level, tense, data, created_by) VALUES ($1,$2,$3,$4,$5)',
        [v.kind, v.level, v.tense, v.data, req.user.id]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  res.json({ added: vals.length });
}));

app.put('/api/admin/questions/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return bad(res, 'Mã câu hỏi không hợp lệ.');
  if (req.body && Object.keys(req.body).length === 1 && typeof req.body.active === 'boolean') {
    const { rows } = await pool.query('UPDATE questions SET active=$1, updated_at=now() WHERE id=$2 RETURNING *', [req.body.active, id]);
    if (!rows[0]) return bad(res, 'Không tìm thấy câu hỏi.', 404);
    return res.json({ question: rows[0] });
  }
  const v = validateQuestion(req.body);
  if (v.error) return bad(res, v.error);
  const { kind, level, tense, data } = v.value;
  const active = req.body.active !== false;
  const { rows } = await pool.query(
    'UPDATE questions SET kind=$1, level=$2, tense=$3, data=$4, active=$5, updated_at=now() WHERE id=$6 RETURNING *',
    [kind, level, tense, data, active, id]
  );
  if (!rows[0]) return bad(res, 'Không tìm thấy câu hỏi.', 404);
  res.json({ question: rows[0] });
}));

app.delete('/api/admin/questions/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return bad(res, 'Mã câu hỏi không hợp lệ.');
  const { rowCount } = await pool.query('DELETE FROM questions WHERE id=$1', [id]);
  if (!rowCount) return bad(res, 'Không tìm thấy câu hỏi.', 404);
  res.json({ ok: true });
}));

// ---------- giao diện (để Railway cũng tự phục vụ trang web nếu muốn) ----------
const WEB = path.join(__dirname, '..', 'web');
if (fs.existsSync(WEB)) app.use(express.static(WEB));

app.use('/api', (req, res) => bad(res, 'Không có đường dẫn này.', 404));
app.use((err, req, res, next) => {
  console.error(err);
  if (err.type === 'entity.parse.failed') return bad(res, 'Dữ liệu gửi lên không phải JSON hợp lệ.');
  bad(res, 'Lỗi máy chủ, hãy thử lại.', 500);
});

migrate()
  .then(() => app.listen(PORT, () => console.log(`API đang chạy ở cổng ${PORT}`)))
  .catch((e) => {
    console.error('Không kết nối/khởi tạo được database:', e.message);
    process.exit(1);
  });
