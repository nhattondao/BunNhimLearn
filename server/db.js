// Kết nối PostgreSQL (Railway) + tạo bảng + nạp câu hỏi mẫu lần đầu.
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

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
`;

// Sinh thẻ flashcard mặc định từ lý thuyết trong web/tenses.js.
function seedCards() {
  const file = path.join(__dirname, '..', 'web', 'tenses.js');
  if (!fs.existsSync(file)) return [];
  const src = fs.readFileSync(file, 'utf8');
  const T = JSON.parse(src.slice(src.indexOf('['), src.lastIndexOf(']') + 1));
  const cards = [];
  for (const t of T) {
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

async function migrate() {
  await pool.query(SCHEMA);
  const seedQ = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-questions.json'), 'utf8'));
  await seedTable('questions', seedQ, (c, q) =>
    c.query('INSERT INTO questions (kind, level, tense, data) VALUES ($1,$2,$3,$4)', [q.kind, q.level, q.tense, q.data]));
  await seedTable('flashcards', seedCards(), (c, f, i) =>
    c.query('INSERT INTO flashcards (code, tense, kind, front, back, sort) VALUES ($1,$2,$3,$4,$5,$6)', [f.code, f.tense, f.kind, f.front, f.back, i + 1]));
}

module.exports = { pool, migrate };
