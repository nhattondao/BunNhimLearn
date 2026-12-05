# CLAUDE.md — BunNhimLearn

Web ôn 12 thì tiếng Anh cho một nhóm bạn. Người dùng và chủ repo nói tiếng Việt: trả lời, viết giao diện, thông báo lỗi và commit message bằng tiếng Việt.

## Kiến trúc & deploy

- `server/` — API Node.js (Express 4, `pg`), deploy trên **Railway**: `https://bunnhimlearn-production.up.railway.app` (kiểm tra: `/api/health`). Railway chạy `npm start` ở thư mục gốc, nối Postgres qua `DATABASE_URL`.
- `web/` — giao diện tĩnh (HTML + JS thuần, không build), deploy trên **Vercel** với Root Directory = `web`. `web/vercel.json` chuyển `/api/*` sang Railway nên frontend gọi API cùng origin (`window.API_BASE = ''` trong `web/config.js`).
- Push lên `main` → Railway và Vercel tự deploy lại.

Biến môi trường (Railway): `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `SESSION_SECRET`, `ADMIN_EMAILS` (Gmail quản trị, ngăn bằng dấu phẩy), tùy chọn `CORS_ORIGIN`. `DEV_LOGIN=true` chỉ dùng khi chạy trên máy (đăng nhập bằng email không cần Google) — không bao giờ bật trên Railway.

## Dữ liệu (PostgreSQL)

Bảng do `server/db.js` tự tạo khi khởi động (`CREATE TABLE IF NOT EXISTS`); `server/seed-questions.json` (231 câu) chỉ được nạp khi bảng `questions` trống.

- `users(id, google_sub UNIQUE, email, name, created_at, last_login)` — `name` là tên hiển thị tự đặt, duy nhất theo `lower(name)`.
- `questions(id, kind 'mcq'|'essay', level 1–3, tense, data JSONB, active, created_by, ...)`
  - mcq: `data = {q, options[4], answer 0–3, explain}`
  - essay: `data = {k, q, a, explain, p?}` với `k`: `v` chia động từ (mỗi `___` một mảng đáp án: `a = [[...],[...]]`), `r` viết lại câu (`p` = phần mở đầu cho sẵn, `a = [câu đầy đủ…]`), `f` sửa lỗi (`a = [phần sửa hoặc cả câu…]`).
  - `tense` ∈ `ps pc pp ppc pas pac pap papc fs fc fp fpc` (xem `server/validate.js`).
- `attempts(user_id, mode 'quiz'|'essay'|'mix', level 0–3 (0 = đề tổng hợp), score, total, pct, duration, by_tense JSONB {tense:[đúng,tổng]}, question_ids INT[], created_at)`

Thay đổi schema: thêm câu lệnh idempotent (`ALTER TABLE … ADD COLUMN IF NOT EXISTS …`) vào `SCHEMA` trong `server/db.js`; không xóa dữ liệu có sẵn trên Railway.

## Luồng chính

- Đăng nhập: Google Identity Services trên frontend → `POST /api/auth/google {credential}` → server xác minh bằng `google-auth-library`, trả JWT phiên (90 ngày) lưu ở `localStorage['bn_token']`, gửi qua header `Authorization: Bearer`.
- Lấy đề: `POST /api/tests {mode, level, n≤20}` — ưu tiên câu người đó chưa gặp (tính từ `attempts.question_ids`), rồi câu gặp lâu nhất. Đề `mix` = 20 câu: mức 1/2/3 lấy 4+3 / 4+3 / 4+2 (trắc nghiệm + tự luận).
- Chấm điểm diễn ra ở trình duyệt (`same()` trong `web/app.js` chuẩn hóa chữ hoa, dấu câu, viết tắt, số → chữ); `POST /api/attempts {mode, level, duration, items:[{id, ok}]}` lưu kết quả, server tự tính `by_tense`.
- Bảng xếp hạng: `GET /api/leaderboard?mode=&level=`; biểu đồ: `GET /api/users/:id/attempts`, `GET /api/me/attempts`.
- Quản trị (Gmail trong `ADMIN_EMAILS`): `/api/admin/questions` GET (lọc kind/level/tense/active/q), POST, PUT `/:id` (gửi `{active}` một mình để ẩn/hiện), DELETE `/:id`, POST `/import {items:[…]}` (≤500).

## Frontend (`web/`)

- `index.html`: CSS + khung 4 trang theo hash `#flashcard`, `#lam-bai`, `#xep-hang`, `#quan-tri` (chỉ hiện với admin).
- `tenses.js`: lý thuyết 12 thì (`window.TENSES`: công thức, các trường hợp dùng với ví dụ `[[...]]` được tô đậm, dấu hiệu, lưu ý) — nguồn của flashcard.
- `app.js`: toàn bộ logic, một IIFE. Giá trị lấy từ API luôn được `esc()` trước khi chèn vào HTML.
- Giao diện: màu mực xanh `--blue`, bút đỏ `--red`, giấy kẻ `--paper`, font Be Vietnam Pro; có chế độ tối qua `light-dark()`. Kiểm tra bố cục ở bề rộng 360px.

## Chạy & kiểm tra trên máy

```bash
npm install
DATABASE_URL=postgres://… DEV_LOGIN=true ADMIN_EMAILS=a@b.c SESSION_SECRET=dev npm run dev
# mở http://localhost:3000 — server phục vụ luôn thư mục web/
```

Chưa có bộ test tự động; sau khi sửa API hãy thử bằng `curl` với `DEV_LOGIN=true`, sau khi sửa giao diện hãy mở trang và đi hết luồng làm bài → bảng xếp hạng → quản trị.
