// Kết nối PostgreSQL (Railway) + tạo bảng + nạp câu hỏi mẫu lần đầu.
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
const { TENSE_PART, DEFAULT_PART } = require('./validate');

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Thiếu biến môi trường DATABASE_URL (lấy từ dịch vụ Postgres trên Railway).');
  process.exit(1);
}

// Mạng nội bộ Railway (*.railway.internal) và máy cục bộ không cần SSL; URL công khai thì cần.
const needSSL = process.env.PGSSL
  ? process.env.PGSSL === 'true'
  : !/localhost|127\.0\.0\.1|\.railway\.internal/.test(url);

const pool = new Pool({
  connectionString: url,
  ssl: needSSL ? { rejectUnauthorized: false } : false,
  max: 10,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id          SERIAL PRIMARY KEY,
  google_sub  TEXT UNIQUE NOT NULL,
  email       TEXT NOT NULL,
  name        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS users_name_lower ON users (lower(name)) WHERE name IS NOT NULL;

CREATE TABLE IF NOT EXISTS questions (
  id          SERIAL PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('mcq','essay')),
  level       SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 3),
  tense       TEXT NOT NULL,
  data        JSONB NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS questions_kind_level ON questions (kind, level) WHERE active;

CREATE TABLE IF NOT EXISTS attempts (
  id            SERIAL PRIMARY KEY,
  user_id       INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mode          TEXT NOT NULL CHECK (mode IN ('quiz','essay','mix')),
  level         SMALLINT NOT NULL CHECK (level BETWEEN 0 AND 3),
  score         INT NOT NULL,
  total         INT NOT NULL,
  pct           INT NOT NULL,
  duration      INT NOT NULL DEFAULT 0,
  by_tense      JSONB NOT NULL DEFAULT '{}'::jsonb,
  question_ids  INT[] NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS attempts_user ON attempts (user_id, created_at);
CREATE INDEX IF NOT EXISTS attempts_mode ON attempts (mode, level);

-- Xóa mềm: deleted_at khác NULL = đang nằm trong thùng rác.
ALTER TABLE users     ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE users     ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE users     ADD COLUMN IF NOT EXISTS deleted_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS deleted_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE attempts  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE attempts  ADD COLUMN IF NOT EXISTS deleted_by INT REFERENCES users(id) ON DELETE SET NULL;

-- Thẻ flashcard. kind: f công thức, u trường hợp dùng, s dấu hiệu, x thẻ khác. front/back là chữ thường,
-- [[…]] được tô đậm, xuống dòng giữ nguyên. code = mã thẻ nạp sẵn (giữ tiến độ "đã thuộc" cũ).
CREATE TABLE IF NOT EXISTS flashcards (
  id          SERIAL PRIMARY KEY,
  code        TEXT UNIQUE,
  tense       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('f','u','s','x')),
  front       TEXT NOT NULL,
  back        TEXT NOT NULL,
  sort        INT NOT NULL DEFAULT 0,
  active      BOOLEAN NOT NULL DEFAULT true,
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  deleted_by  INT REFERENCES users(id) ON DELETE SET NULL
);

-- Báo lỗi từ người học (hoặc quản trị tự ghi).
CREATE TABLE IF NOT EXISTS reports (
  id           SERIAL PRIMARY KEY,
  user_id      INT REFERENCES users(id) ON DELETE SET NULL,
  target_type  TEXT NOT NULL CHECK (target_type IN ('question','flashcard','other')),
  target_id    INT,
  message      TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','doing','done','rejected')),
  admin_note   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at   TIMESTAMPTZ,
  deleted_by   INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS reports_status ON reports (status, created_at);

-- ===== Ngân hàng đa môn =====
-- Ngành (parent_id NULL) → Môn (parent_id = ngành). Câu hỏi/thẻ gắn vào môn + chủ đề (topic, chữ tự do).
CREATE TABLE IF NOT EXISTS subjects (
  id          SERIAL PRIMARY KEY,
  parent_id   INT REFERENCES subjects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  sort        INT NOT NULL DEFAULT 0,
  created_by  INT REFERENCES users(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at  TIMESTAMPTZ,
  deleted_by  INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS subjects_name ON subjects (COALESCE(parent_id, 0), lower(name)) WHERE deleted_at IS NULL;

-- Mỗi lần AI thêm câu hỏi/thẻ (qua connector Claude, sau này qua API) là một lô; user_id = người sở hữu lô.
CREATE TABLE IF NOT EXISTS ai_batches (
  id          SERIAL PRIMARY KEY,
  user_id     INT REFERENCES users(id) ON DELETE CASCADE,
  subject_id  INT REFERENCES subjects(id) ON DELETE SET NULL,
  via         TEXT NOT NULL DEFAULT 'mcp' CHECK (via IN ('mcp','api')),
  note        TEXT,
  source      TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_batches_user ON ai_batches (user_id, created_at);

-- origin: seed (nạp sẵn) | manual (tạo tay) | import (nhập JSON) | ai. tense chỉ còn dùng cho bộ 12 thì.
ALTER TABLE questions  ADD COLUMN IF NOT EXISTS subject_id INT REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE questions  ADD COLUMN IF NOT EXISTS topic TEXT;
ALTER TABLE questions  ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE questions  ADD COLUMN IF NOT EXISTS batch_id INT REFERENCES ai_batches(id) ON DELETE SET NULL;
ALTER TABLE questions  ALTER COLUMN tense DROP NOT NULL;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS subject_id INT REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS topic TEXT;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS batch_id INT REFERENCES ai_batches(id) ON DELETE SET NULL;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS level SMALLINT;
ALTER TABLE flashcards ALTER COLUMN tense DROP NOT NULL;
ALTER TABLE flashcards DROP CONSTRAINT IF EXISTS flashcards_kind_check;
ALTER TABLE flashcards ADD CONSTRAINT flashcards_kind_check CHECK (kind IN ('f','u','s','x','qa','cloze'));
CREATE INDEX IF NOT EXISTS questions_subject  ON questions  (subject_id, topic) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS flashcards_subject ON flashcards (subject_id, topic) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS questions_batch    ON questions  (batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS flashcards_batch   ON flashcards (batch_id) WHERE batch_id IS NOT NULL;

ALTER TABLE attempts ADD COLUMN IF NOT EXISTS subject_id INT REFERENCES subjects(id) ON DELETE SET NULL;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS topic TEXT;
ALTER TABLE attempts ADD COLUMN IF NOT EXISTS by_topic JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Phần bài: cấp giữa môn và chủ đề (Môn → Phần → Chủ đề), chữ tự do như topic. Bộ 12 thì là phần "12 thì";
-- mục không ghi phần thuộc phần "Chung".
ALTER TABLE questions  ADD COLUMN IF NOT EXISTS part TEXT;
ALTER TABLE flashcards ADD COLUMN IF NOT EXISTS part TEXT;
ALTER TABLE attempts   ADD COLUMN IF NOT EXISTS part TEXT;

-- Từng câu trong một lượt làm: trả lời gì, đúng hay sai (để xem lại bài và thống kê câu hay sai).
CREATE TABLE IF NOT EXISTS attempt_items (
  attempt_id   INT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  pos          SMALLINT NOT NULL,
  question_id  INT REFERENCES questions(id) ON DELETE SET NULL,
  ok           BOOLEAN NOT NULL,
  answer       JSONB,
  PRIMARY KEY (attempt_id, pos)
);
CREATE INDEX IF NOT EXISTS attempt_items_question ON attempt_items (question_id);

-- Lịch sử thay đổi câu hỏi/thẻ: ai, qua đâu, nội dung sau thay đổi (với delete: nội dung trước khi xóa).
CREATE TABLE IF NOT EXISTS item_history (
  id          SERIAL PRIMARY KEY,
  item_type   TEXT NOT NULL CHECK (item_type IN ('question','flashcard')),
  item_id     INT NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('create','update','delete','restore')),
  data        JSONB,
  user_id     INT REFERENCES users(id) ON DELETE SET NULL,
  via         TEXT NOT NULL DEFAULT 'web',
  batch_id    INT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS item_history_item ON item_history (item_type, item_id, created_at);

-- Đánh dấu các bước chuyển dữ liệu đã chạy (mỗi bước chỉ chạy một lần).
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value JSONB, at TIMESTAMPTZ NOT NULL DEFAULT now());
`;

// Lý thuyết 12 thì trong web/tenses.js (dùng để nạp thẻ mẫu và đặt tên chủ đề cho bộ 12 thì).
function loadTenses() {
  const file = path.join(__dirname, '..', 'web', 'tenses.js');
  if (!fs.existsSync(file)) return [];
  const src = fs.readFileSync(file, 'utf8');
  return JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1));
}

// Sinh thẻ flashcard mặc định từ lý thuyết 12 thì.
function seedCards() {
  const cards = [];
  for (const t of loadTenses()) {
    cards.push({ code: t.id + '-f', tense: t.id, kind: 'f', front: `Công thức thì [[${t.vi}]] (${t.en}) ở 3 thể khẳng định, phủ định, nghi vấn?`, back: t.f.join('\n') });
    t.u.forEach((u, i) => cards.push({ code: t.id + '-u' + i, tense: t.id, kind: 'u', front: u[1], back: `Trường hợp ${i + 1}: ${u[0]}\n${u[1]}\n${u[2]}` }));
    cards.push({ code: t.id + '-s', tense: t.id, kind: 's', front: `Dấu hiệu nhận biết thì [[${t.vi}]]?`, back: `${t.s}\n${t.n}` });
  }
  return cards;
}

async function seedTable(table, rows, insert) {
  // Chỉ nạp khi bảng chưa từng có dòng nào (sequence chưa dùng), để dọn sạch thùng rác không làm dữ liệu mẫu quay lại.
  const { rows: c } = await pool.query(`SELECT is_called FROM ${table}_id_seq`);
  if (c[0].is_called || !rows.length) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (let i = 0; i < rows.length; i++) await insert(client, rows[i], i);
    await client.query('COMMIT');
    console.log(`Đã nạp ${rows.length} dòng mẫu vào ${table}.`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Chạy một bước chuyển dữ liệu đúng một lần (đánh dấu trong app_meta, cùng transaction).
async function once(key, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE app_meta IN EXCLUSIVE MODE');
    const { rowCount } = await client.query('SELECT 1 FROM app_meta WHERE key=$1', [key]);
    if (!rowCount) {
      const info = await fn(client);
      await client.query('INSERT INTO app_meta (key, value) VALUES ($1,$2)', [key, info || {}]);
      console.log(`Đã chạy bước chuyển dữ liệu ${key}:`, JSON.stringify(info || {}));
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

// Bộ 12 thì cũ → ngành "Ngoại ngữ" / môn "Tiếng Anh", chủ đề = tên thì. Lượt làm cũ gắn vào môn này.
async function toSubjects(c) {
  const ins = async (parent, name, sort) => (await c.query(
    `INSERT INTO subjects (parent_id, name, sort) VALUES ($1,$2,$3) RETURNING id`, [parent, name, sort])).rows[0].id;
  const nganh = await ins(null, 'Ngoại ngữ', 1);
  const mon = await ins(nganh, 'Tiếng Anh', 1);
  const names = Object.fromEntries(loadTenses().map((t) => [t.id, t.vi]));
  const info = { subject_id: mon };
  for (const t of ['questions', 'flashcards']) {
    info[t] = (await c.query(
      `UPDATE ${t} SET subject_id=$1, topic=COALESCE(($2::jsonb)->>tense, tense),
              origin=CASE WHEN created_by IS NULL THEN 'seed' ELSE 'manual' END
       WHERE subject_id IS NULL AND tense IS NOT NULL`, [mon, names])).rowCount;
  }
  info.attempts = (await c.query(
    `UPDATE attempts a SET subject_id=$1,
            by_topic=COALESCE((SELECT jsonb_object_agg(COALESCE(($2::jsonb)->>k, k), v) FROM jsonb_each(a.by_tense) AS e(k, v)), '{}'::jsonb)
     WHERE subject_id IS NULL`, [mon, names])).rowCount;
  return info;
}

// Thêm cấp "phần": câu/thẻ 12 thì của môn Tiếng Anh vào phần "12 thì", mọi mục khác chưa có phần vào "Chung".
async function toParts(c) {
  const { rows } = await c.query("SELECT value->>'subject_id' AS id FROM app_meta WHERE key='subjects-v1'");
  const en = rows[0] ? Number(rows[0].id) : null;
  const info = {};
  for (const t of ['questions', 'flashcards']) {
    info[t] = (await c.query(
      `UPDATE ${t} SET part = CASE WHEN subject_id = $1 AND tense IS NOT NULL THEN $2 ELSE $3 END WHERE part IS NULL`,
      [en, TENSE_PART, DEFAULT_PART])).rowCount;
  }
  info.attempts = (await c.query('UPDATE attempts SET part=$2 WHERE part IS NULL AND subject_id=$1', [en, TENSE_PART])).rowCount;
  return info;
}

async function migrate() {
  await pool.query(SCHEMA);
  const seedQ = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-questions.json'), 'utf8'));
  await seedTable('questions', seedQ, (c, q) =>
    c.query('INSERT INTO questions (kind, level, tense, data) VALUES ($1,$2,$3,$4)', [q.kind, q.level, q.tense, q.data]));
  await seedTable('flashcards', seedCards(), (c, f, i) =>
    c.query('INSERT INTO flashcards (code, tense, kind, front, back, sort) VALUES ($1,$2,$3,$4,$5,$6)', [f.code, f.tense, f.kind, f.front, f.back, i + 1]));
  await once('subjects-v1', toSubjects);
  await once('parts-v1', toParts);
}

module.exports = { pool, migrate, loadTenses, TENSE_PART, DEFAULT_PART };
