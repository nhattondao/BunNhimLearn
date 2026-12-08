// API học đa môn: đăng nhập Gmail, lấy đề, nộp bài, bảng xếp hạng, flashcard, báo lỗi.
// Ngân hàng câu hỏi & mục AI ở bank.js, connector Claude ở mcp.js, quản trị ở admin.js.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { pool, migrate } = require('./db');
const { cleanName, validateReport, intIn, text, TENSE_PART, DEFAULT_PART } = require('./validate');
const content = require('./content');

const PORT = process.env.PORT || 3000;
// Client ID hợp lệ có dạng ….apps.googleusercontent.com. Bỏ qua lỗi dán thường gặp (ngoặc kép, khoảng trắng,
// dán cả "GOOGLE_CLIENT_ID=…"). Giá trị khác (ví dụ Client secret "GOCSPX-…") thì coi như chưa cấu hình,
// KHÔNG gửi ra trình duyệt; chỉ báo loại lỗi (không bao giờ in giá trị) ở log và /api/config.
function parseClientId(v) {
  const s = String(v || '').replace(/\s+/g, '').replace(/^GOOGLE_CLIENT_ID=/i, '').replace(/^["'`]+|["'`]+$/g, '');
  if (/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(s)) return { id: s, problem: '' };
  const problem = !s ? 'chưa đặt GOOGLE_CLIENT_ID'
    : /^GOCSPX-/i.test(s) ? 'GOOGLE_CLIENT_ID đang là Client secret (bắt đầu bằng GOCSPX-), cần Client ID'
    : /\.apps\.googleusercontent\.com./i.test(s) ? 'GOOGLE_CLIENT_ID có ký tự thừa sau ".apps.googleusercontent.com"'
    : /^[0-9]+-[a-z0-9]+$/i.test(s) ? 'GOOGLE_CLIENT_ID thiếu đuôi ".apps.googleusercontent.com"'
    : /^https?:/i.test(s) ? 'GOOGLE_CLIENT_ID đang là một đường link, cần Client ID'
    : `GOOGLE_CLIENT_ID không giống Client ID (dài ${s.length} ký tự, Client ID có dạng 123…-abc….apps.googleusercontent.com)`;
  return { id: '', problem };
}
const { id: GOOGLE_CLIENT_ID, problem: LOGIN_PROBLEM } = parseClientId(process.env.GOOGLE_CLIENT_ID);
if (LOGIN_PROBLEM) console.error(`Đăng nhập Google tạm tắt: ${LOGIN_PROBLEM}.`);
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
// /mcp (connector Claude) tự đọc body với giới hạn lớn hơn: một lần thêm tối đa 200 câu hỏi.
const json = express.json({ limit: '300kb' });
app.use((req, res, next) => (req.path === '/mcp' || req.path.startsWith('/mcp/') ? next() : json(req, res, next)));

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
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1 AND deleted_at IS NULL', [uid]);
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

// Đăng nhập lần đầu: nếu quản trị đã tạo sẵn tài khoản cho email này (google_sub = 'pending:<email>') thì nhận luôn tài khoản đó.
// Tài khoản đã bị xóa (đang ở thùng rác) không đăng nhập được.
async function upsertUser(sub, email) {
  await pool.query(
    `UPDATE users SET google_sub=$1 WHERE google_sub=$2 AND NOT EXISTS (SELECT 1 FROM users WHERE google_sub=$1)`,
    [sub, 'pending:' + String(email).toLowerCase()]
  );
  const { rows } = await pool.query(
    `INSERT INTO users (google_sub, email, last_login) VALUES ($1,$2,now())
     ON CONFLICT (google_sub) DO UPDATE SET email=EXCLUDED.email, last_login=now() RETURNING *`,
    [sub, email]
  );
  if (rows[0].deleted_at) { const e = new Error('Tài khoản này đã bị quản trị viên xóa.'); e.status = 403; throw e; }
  return rows[0];
}
const session = (u) => jwt.sign({ uid: u.id }, SECRET, { expiresIn: '90d' });

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/config', (req, res) => res.json({ googleClientId: GOOGLE_CLIENT_ID || null, loginProblem: GOOGLE_CLIENT_ID ? null : LOGIN_PROBLEM, devLogin: DEV_LOGIN }));

app.post('/api/auth/google', wrap(async (req, res) => {
  if (!GOOGLE_CLIENT_ID) return bad(res, `Đăng nhập Google đang tắt: ${LOGIN_PROBLEM}.`, 500);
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
  const name = cleanName(req.body && req.body.name);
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
    `SELECT kind, level, count(*)::int AS n FROM questions WHERE active AND deleted_at IS NULL AND ${SCOPE_SQL}
     GROUP BY kind, level ORDER BY kind, level`, scopeArgs(await scopeOf(req.query)));
  res.json({ stats: rows });
}));

// Phạm vi môn/phần/chủ đề cho đề và flashcard. Không chọn môn = môn Tiếng Anh, phần 12 thì (như bản cũ).
// batch_id: chỉ các mục của một lô AI (mục "AI mới tạo"), bỏ qua môn/chủ đề.
async function scopeOf(src) {
  const batch_id = intIn(src.batch_id, 1, 2 ** 31 - 1);
  const given = intIn(src.subject_id, 1, 2 ** 31 - 1);
  const subject_id = given || await content.englishSubjectId();
  const part = (text(src.part, 80).replace(/\s+/g, ' ') || (given ? '' : TENSE_PART)).toLowerCase() || null;
  let topics = Array.isArray(src.topics) ? src.topics : src.topic ? [src.topic] : [];
  topics = topics.map((t) => text(t, 80).toLowerCase()).filter(Boolean).slice(0, 50);
  return { subject_id, part, topics, batch_id };
}
const SCOPE_SQL = `(CASE WHEN $3::int IS NOT NULL THEN batch_id = $3
  ELSE subject_id = $1 AND ($4::text IS NULL OR lower(COALESCE(part, '${DEFAULT_PART}')) = $4)
       AND (cardinality($2::text[]) = 0 OR lower(topic) = ANY($2::text[])) END)`;
const scopeArgs = (sc) => [sc.subject_id, sc.topics, sc.batch_id, sc.part];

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
  if (mode !== 'mix' && ![0, 1, 2, 3].includes(level)) return bad(res, 'Mức độ không hợp lệ.'); // 0 = cả 3 mức
  const n = Math.max(5, Math.min(20, Number(b.n) || 20));

  const seen = new Map();
  if (req.user) {
    const { rows } = await pool.query(
      `SELECT q AS id, extract(epoch FROM max(a.created_at))::float8 AS t
       FROM attempts a, unnest(a.question_ids) AS q WHERE a.user_id=$1 AND a.deleted_at IS NULL GROUP BY q`,
      [req.user.id]
    );
    rows.forEach((r) => seen.set(r.id, r.t));
  } else if (Array.isArray(b.avoid)) {
    b.avoid.slice(-1000).forEach((id, i) => { if (Number.isInteger(id)) seen.set(id, i + 1); });
  }

  const sc = await scopeOf(b);
  const { rows: all } = await pool.query(
    `SELECT id, kind, level, tense, subject_id, part, topic, data FROM questions
     WHERE active AND deleted_at IS NULL AND ${SCOPE_SQL}`, scopeArgs(sc));
  const bank = (kind, lv) => all.filter((q) => q.kind === kind && (!lv || q.level === lv));

  let items;
  if (mode === 'mix' && sc.batch_id) {
    items = shuffle(pick(all, 20, seen)); // lô AI: mọi câu trong lô (tối đa 20), không chia theo mức
  } else if (mode === 'mix') {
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
  if (mode !== 'mix' && ![0, 1, 2, 3].includes(level)) return bad(res, 'Mức độ không hợp lệ.');
  const items = Array.isArray(b.items) ? b.items : [];
  if (items.length < 1 || items.length > 25) return bad(res, 'Bài làm phải có từ 1 đến 25 câu.');
  const ids = items.map((x) => Number(x && x.id));
  if (!ids.every(Number.isInteger) || new Set(ids).size !== ids.length) return bad(res, 'Danh sách câu không hợp lệ.');
  const { rows } = await pool.query('SELECT id, tense, topic, subject_id FROM questions WHERE id = ANY($1::int[])', [ids]);
  if (rows.length !== ids.length) return bad(res, 'Có câu hỏi không còn trong ngân hàng.');
  const qOf = new Map(rows.map((r) => [r.id, r]));
  const byTense = {}, byTopic = {};
  const bump = (m, k, ok) => { if (!k) return; m[k] = m[k] || [0, 0]; m[k][1]++; if (ok) m[k][0]++; };
  let score = 0;
  items.forEach((x, i) => {
    const q = qOf.get(ids[i]), ok = x.ok === true;
    bump(byTense, q.tense, ok);
    bump(byTopic, q.topic, ok);
    if (ok) score++;
  });
  // Môn của lượt làm: môn gửi lên, nếu không có thì môn chung của các câu (khi tất cả cùng một môn).
  const subs = [...new Set(rows.map((r) => r.subject_id))];
  const subject_id = intIn(b.subject_id, 1, 2 ** 31 - 1) || (subs.length === 1 ? subs[0] : null);
  const topic = text(b.topic, 80) || null;
  const part = text(b.part, 80) || null;
  const total = ids.length;
  const pct = Math.round((score / total) * 100);
  const duration = Math.max(0, Math.min(6 * 3600, Math.round(Number(b.duration) || 0)));
  const attempt = await content.tx(async (c) => {
    const { rows: ins } = await c.query(
      `INSERT INTO attempts (user_id, mode, level, score, total, pct, duration, by_tense, by_topic, question_ids, subject_id, topic, part)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [req.user.id, mode, level, score, total, pct, duration, byTense, byTopic, ids, subject_id, topic, part]);
    for (let i = 0; i < items.length; i++) {
      // answer: chỉ số đáp án đã chọn (trắc nghiệm) hoặc mảng chữ đã điền; giới hạn kích thước để không lưu rác.
      let answer = items[i].answer === undefined ? null : items[i].answer;
      if (answer !== null && JSON.stringify(answer).length > 2000) answer = null;
      await c.query('INSERT INTO attempt_items (attempt_id, pos, question_id, ok, answer) VALUES ($1,$2,$3,$4,$5)',
        [ins[0].id, i, ids[i], items[i].ok === true, JSON.stringify(answer)]);
    }
    return ins[0];
  });
  res.json({ attempt: attemptOut(attempt) });
}));

const attemptOut = (a) => ({
  id: a.id, mode: a.mode, level: a.level, score: a.score, total: a.total, pct: a.pct,
  duration: a.duration, byTense: a.by_tense, byTopic: a.by_topic, subjectId: a.subject_id, part: a.part, topic: a.topic,
  at: new Date(a.created_at).getTime(),
});

// ---------- bảng xếp hạng & lịch sử ----------
function modeLevel(q) {
  const mode = ['quiz', 'essay', 'mix'].includes(q.mode) ? q.mode : 'quiz';
  const level = mode === 'mix' ? 0 : [0, 1, 2, 3].includes(Number(q.level)) ? Number(q.level) : 0;
  return { mode, level };
}

app.get('/api/leaderboard', wrap(async (req, res) => {
  const { mode, level } = modeLevel(req.query);
  const subject = intIn(req.query.subject_id, 1, 2 ** 31 - 1);
  const { rows } = await pool.query(
    `WITH a AS (
       SELECT user_id, pct, created_at,
              row_number() OVER (PARTITION BY user_id ORDER BY created_at) AS rn,
              count(*)     OVER (PARTITION BY user_id) AS cnt
       FROM attempts WHERE deleted_at IS NULL AND mode=$1 AND ($2::int = 0 OR level=$2::int) AND ($3::int IS NULL OR subject_id=$3))
     SELECT u.id, COALESCE(u.name, 'Chưa đặt tên') AS name,
            max(a.cnt)::int AS n, max(a.pct)::int AS best, round(avg(a.pct))::int AS avg,
            max(a.pct) FILTER (WHERE a.rn = a.cnt)::int AS last,
            max(a.pct) FILTER (WHERE a.rn = 1)::int AS first,
            extract(epoch FROM max(a.created_at))*1000 AS last_at
     FROM a JOIN users u ON u.id = a.user_id AND u.deleted_at IS NULL
     GROUP BY u.id, u.name
     ORDER BY best DESC, avg DESC, n DESC`,
    [mode, level, subject]
  );
  res.json({ mode, level, rows: rows.map((r) => ({ ...r, last_at: Number(r.last_at) })) });
}));

app.get('/api/users/:id/attempts', wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return bad(res, 'Mã người dùng không hợp lệ.');
  const { mode, level } = modeLevel(req.query);
  const u = await pool.query('SELECT id, name FROM users WHERE id=$1 AND deleted_at IS NULL', [id]);
  if (!u.rows[0]) return bad(res, 'Không tìm thấy người này.', 404);
  const { rows } = await pool.query(
    `SELECT * FROM (SELECT * FROM attempts WHERE user_id=$1 AND deleted_at IS NULL AND mode=$2 AND ($3::int = 0 OR level=$3::int)
       AND ($4::int IS NULL OR subject_id=$4) ORDER BY created_at DESC LIMIT 300) x ORDER BY created_at`,
    [id, mode, level, intIn(req.query.subject_id, 1, 2 ** 31 - 1)]
  );
  res.json({ user: { id, name: u.rows[0].name }, attempts: rows.map(attemptOut) });
}));

app.get('/api/me/attempts', requireAuth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    'SELECT * FROM (SELECT * FROM attempts WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1000) x ORDER BY created_at',
    [req.user.id]
  );
  res.json({ attempts: rows.map(attemptOut) });
}));

// Xem lại một lượt làm: từng câu (nội dung hiện tại của câu hỏi), đã trả lời gì, đúng hay sai.
app.get('/api/me/attempts/:id', requireAuth, wrap(async (req, res) => {
  const id = intIn(req.params.id, 1, 2 ** 31 - 1);
  if (!id) return bad(res, 'Mã lượt làm không hợp lệ.');
  const { rows: a } = await pool.query('SELECT * FROM attempts WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [id, req.user.id]);
  if (!a[0]) return bad(res, 'Không tìm thấy lượt làm này.', 404);
  const { rows } = await pool.query(
    `SELECT ai.pos, ai.ok, ai.answer, q.* FROM attempt_items ai LEFT JOIN questions q ON q.id = ai.question_id
     WHERE ai.attempt_id=$1 ORDER BY ai.pos`, [id]);
  res.json({
    attempt: attemptOut(a[0]),
    items: rows.map((r) => ({ pos: r.pos, ok: r.ok, answer: r.answer, question: r.id ? content.rowToItem('questions', r) : null })),
  });
}));

// ---------- flashcard & báo lỗi (công khai) ----------
app.get('/api/flashcards', wrap(async (req, res) => {
  const sc = await scopeOf(req.query);
  const { rows } = await pool.query(
    `SELECT id, code, tense, subject_id, part, topic, kind, level, front, back FROM flashcards
     WHERE active AND deleted_at IS NULL AND ${SCOPE_SQL}
     ORDER BY sort, id`, scopeArgs(sc)
  );
  res.json({ cards: rows });
}));

// Mỗi người (hoặc mỗi IP nếu chưa đăng nhập) gửi tối đa 20 báo lỗi/giờ.
const reportHits = new Map();
app.post('/api/reports', optionalAuth, wrap(async (req, res) => {
  const key = req.user ? 'u' + req.user.id : 'ip' + req.ip;
  const now = Date.now();
  const hits = (reportHits.get(key) || []).filter((t) => now - t < 3600e3);
  if (hits.length >= 20) return bad(res, 'Bạn đã gửi nhiều báo lỗi, hãy thử lại sau ít phút.', 429);
  const v = validateReport(req.body);
  if (v.error) return bad(res, v.error);
  const r = v.value;
  if (r.target_type !== 'other') {
    const t = r.target_type === 'question' ? 'questions' : 'flashcards';
    const { rowCount } = await pool.query(`SELECT 1 FROM ${t} WHERE id=$1 AND deleted_at IS NULL`, [r.target_id]);
    if (!rowCount) return bad(res, 'Không tìm thấy câu hỏi/thẻ này.', 404);
  }
  if (reportHits.size > 5000) reportHits.clear();
  hits.push(now);
  reportHits.set(key, hits);
  await pool.query('INSERT INTO reports (user_id, target_type, target_id, message) VALUES ($1,$2,$3,$4)',
    [req.user ? req.user.id : null, r.target_type, r.target_id, r.message]);
  res.json({ ok: true });
}));

// ---------- ngân hàng câu hỏi, mục AI mới tạo, connector Claude, quản trị ----------
require('./bank')(app, { wrap, bad, requireAuth, requireAdmin });
require('./mcp')(app, { pool });
require('./admin')(app, { pool, wrap, bad, requireAdmin, isAdmin });

// ---------- giao diện (để Railway cũng tự phục vụ trang web nếu muốn) ----------
const WEB = path.join(__dirname, '..', 'web');
if (fs.existsSync(WEB)) app.use(express.static(WEB));

app.use('/api', (req, res) => bad(res, 'Không có đường dẫn này.', 404));
app.use((err, req, res, next) => {
  if (!err.status || err.status >= 500) console.error(err);
  if (err.type === 'entity.parse.failed') return bad(res, 'Dữ liệu gửi lên không phải JSON hợp lệ.');
  if (err instanceof content.ContentError || err.status === 403 || err.status === 409) return bad(res, err.message, err.status || 400);
  bad(res, 'Lỗi máy chủ, hãy thử lại.', 500);
});

migrate()
  .then(() => app.listen(PORT, () => console.log(`API đang chạy ở cổng ${PORT}`)))
  .catch((e) => {
    console.error('Không kết nối/khởi tạo được database:', e.message);
    process.exit(1);
  });
