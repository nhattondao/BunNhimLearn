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
`;

async function migrate() {
  await pool.query(SCHEMA);
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM questions');
  if (rows[0].n === 0) {
    const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed-questions.json'), 'utf8'));
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const q of seed) {
        await client.query(
          'INSERT INTO questions (kind, level, tense, data) VALUES ($1,$2,$3,$4)',
          [q.kind, q.level, q.tense, q.data]
        );
      }
      await client.query('COMMIT');
      console.log(`Đã nạp ${seed.length} câu hỏi mẫu vào ngân hàng.`);
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}

module.exports = { pool, migrate };
