# CLAUDE.md — BunNhimLearn

Web ôn 12 thì tiếng Anh cho một nhóm bạn. Người dùng và chủ repo nói tiếng Việt: trả lời, viết giao diện, thông báo lỗi và commit message bằng tiếng Việt.

## Kiến trúc & deploy

- `server/` — API Node.js (Express 4, `pg`), deploy trên **Railway**: `https://bunnhimlearn-production.up.railway.app` (kiểm tra: `/api/health`). Railway chạy `npm start` ở thư mục gốc, nối Postgres qua `DATABASE_URL`.
- `web/` — giao diện tĩnh (HTML + JS thuần, không build), deploy trên **Vercel** với Root Directory = `web`. `web/vercel.json` chuyển `/api/*` sang Railway nên frontend gọi API cùng origin (`window.API_BASE = ''` trong `web/config.js`).
- Push lên `main` → Railway và Vercel tự deploy lại.

Biến môi trường (Railway): `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `SESSION_SECRET`, `ADMIN_EMAILS` (Gmail quản trị, ngăn bằng dấu phẩy), tùy chọn `CORS_ORIGIN`. `DEV_LOGIN=true` chỉ dùng khi chạy trên máy (đăng nhập bằng email không cần Google) — không bao giờ bật trên Railway.

## Dữ liệu (PostgreSQL)

Bảng do `server/db.js` tự tạo khi khởi động (`CREATE TABLE IF NOT EXISTS`). Dữ liệu mẫu chỉ nạp khi bảng **chưa từng có dòng nào** (sequence `*_id_seq` chưa dùng), để dọn sạch thùng rác không làm dữ liệu mẫu quay lại: `server/seed-questions.json` (231 câu) → `questions`; thẻ sinh từ `web/tenses.js` (69 thẻ) → `flashcards`.

**Xóa mềm**: mọi bảng dưới đây (trừ khi ghi khác) có `deleted_at, deleted_by`. Khác NULL = đang ở thùng rác. Truy vấn công khai và danh sách quản trị luôn lọc `deleted_at IS NULL`. Người học bị xóa không đăng nhập được và biến khỏi bảng xếp hạng; lượt làm bị xóa không tính điểm.

- `users(id, google_sub UNIQUE, email, name, note, created_at, last_login)` — `name` là tên hiển thị tự đặt, duy nhất theo `lower(name)` (kể cả người trong thùng rác). Tài khoản do quản trị tạo sẵn có `google_sub = 'pending:<email>'`; lần đăng nhập đầu bằng Gmail đó sẽ nhận tài khoản này (`upsertUser` trong `server/index.js`).
- `questions(id, kind 'mcq'|'essay', level 1–3, tense, data JSONB, active, created_by, ...)`
  - mcq: `data = {q, options[4], answer 0–3, explain}`
  - essay: `data = {k, q, a, explain, p?}` với `k`: `v` chia động từ (mỗi `___` một mảng đáp án: `a = [[...],[...]]`), `r` viết lại câu (`p` = phần mở đầu cho sẵn, `a = [câu đầy đủ…]`), `f` sửa lỗi (`a = [phần sửa hoặc cả câu…]`).
  - `tense` ∈ `ps pc pp ppc pas pac pap papc fs fc fp fpc` (xem `server/validate.js`).
- `attempts(user_id, mode 'quiz'|'essay'|'mix', level 0–3 (0 = đề tổng hợp), score, total, pct, duration, by_tense JSONB {tense:[đúng,tổng]}, question_ids INT[], created_at)` — lượt quản trị nhập tay có `question_ids = '{}'`, `by_tense = {}`.
- `flashcards(id, code UNIQUE?, tense, kind 'f'|'u'|'s'|'x', front, back, sort, active, ...)` — chữ thường, `[[…]]` = in đậm, xuống dòng giữ nguyên. `code` (vd. `ps-u0`) chỉ có ở thẻ nạp sẵn, là khóa "đã thuộc" trong `localStorage['bn_known']`; thẻ mới dùng `'c' + id`.
- `reports(id, user_id?, target_type 'question'|'flashcard'|'other', target_id?, message, status 'new'|'doing'|'done'|'rejected', admin_note, ...)` — báo lỗi từ người học.

Thay đổi schema: thêm câu lệnh idempotent (`ALTER TABLE … ADD COLUMN IF NOT EXISTS …`) vào `SCHEMA` trong `server/db.js`; không xóa dữ liệu có sẵn trên Railway.

## Luồng chính

- Đăng nhập: Google Identity Services trên frontend → `POST /api/auth/google {credential}` → server xác minh bằng `google-auth-library`, trả JWT phiên (90 ngày) lưu ở `localStorage['bn_token']`, gửi qua header `Authorization: Bearer`.
- Lấy đề: `POST /api/tests {mode, level, n≤20}` — ưu tiên câu người đó chưa gặp (tính từ `attempts.question_ids`), rồi câu gặp lâu nhất. Đề `mix` = 20 câu: mức 1/2/3 lấy 4+3 / 4+3 / 4+2 (trắc nghiệm + tự luận).
- Chấm điểm diễn ra ở trình duyệt (`same()` trong `web/app.js` chuẩn hóa chữ hoa, dấu câu, viết tắt, số → chữ); `POST /api/attempts {mode, level, duration, items:[{id, ok}]}` lưu kết quả, server tự tính `by_tense`.
- Bảng xếp hạng: `GET /api/leaderboard?mode=&level=`; biểu đồ: `GET /api/users/:id/attempts`, `GET /api/me/attempts`.
- Flashcard: `GET /api/flashcards` (thẻ đang dùng). Báo lỗi: `POST /api/reports {target_type, target_id, message}` (không cần đăng nhập, ≤20 lần/giờ mỗi người/IP).
- Quản trị (Gmail trong `ADMIN_EMAILS`) — toàn bộ ở `server/admin.js`, kiểm tra dữ liệu ở `server/validate.js`:
  - `GET /api/admin/summary` (số đếm trên các thẻ mục).
  - CRUD `/api/admin/{questions|users|attempts|flashcards|reports}`: GET (có bộ lọc), POST, PUT `/:id`, DELETE `/:id` = **xóa mềm** (vào thùng rác). Câu hỏi và thẻ: PUT `{active}` một mình để ẩn/hiện. Thêm: `POST /questions/import {items}` (≤500), `POST /attempts/delete {ids}` (xóa mềm nhiều lượt).
  - Thùng rác: `GET /api/admin/trash?type=`, `POST /api/admin/trash/:res/:id/restore`, `DELETE /api/admin/trash/:res/:id` (xóa vĩnh viễn, chỉ với dòng đã ở thùng rác), `DELETE /api/admin/trash?type=` (dọn sạch). Xóa vĩnh viễn người học kéo theo mọi lượt làm của họ (`ON DELETE CASCADE`).
  - Không xóa được chính mình hoặc tài khoản có email trong `ADMIN_EMAILS`.

## Frontend (`web/`)

- `index.html`: CSS + khung 4 trang theo hash `#flashcard`, `#lam-bai`, `#xep-hang`, `#quan-tri` (chỉ hiện với admin). Trang quản trị có 6 mục con theo hash `#quan-tri/{cau-hoi|xep-hang|nguoi-hoc|bao-loi|flashcard|thung-rac}`; thêm/sửa (trừ câu hỏi) dùng hộp thoại chung `openEditor()`; xóa hiện thông báo kèm "Hoàn tác" (`softDelete()`); thao tác không hoàn tác được (xóa vĩnh viễn, dọn thùng rác, xóa nhiều lượt) phải bấm hai lần (`armed()`).
- `tenses.js`: lý thuyết 12 thì (`window.TENSES`: công thức, các trường hợp dùng với ví dụ `[[...]]` được tô đậm, dấu hiệu, lưu ý) — dùng cho bảng lý thuyết cạnh thẻ, để nạp thẻ mẫu lần đầu và làm thẻ dự phòng khi không gọi được API. Thẻ người học thấy lấy từ `GET /api/flashcards`.
- `app.js`: toàn bộ logic, một IIFE. Giá trị lấy từ API luôn được `esc()` trước khi chèn vào HTML (chữ flashcard dùng `rich()` = `esc` rồi `[[…]]` → `<b>`).
- Giao diện: màu mực xanh `--blue`, bút đỏ `--red`, giấy kẻ `--paper`, font Be Vietnam Pro; có chế độ tối qua `light-dark()`. Kiểm tra bố cục ở bề rộng 360px.

## Chạy & kiểm tra trên máy

```bash
npm install
DATABASE_URL=postgres://… DEV_LOGIN=true ADMIN_EMAILS=a@b.c SESSION_SECRET=dev npm run dev
# mở http://localhost:3000 — server phục vụ luôn thư mục web/
```

Chưa có bộ test tự động; sau khi sửa API hãy thử bằng `curl` với `DEV_LOGIN=true`, sau khi sửa giao diện hãy mở trang và đi hết luồng làm bài → bảng xếp hạng → quản trị (6 mục và thùng rác). Postgres tạm trên máy: `docker run -d --rm --name bn-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=bn -p 54329:5432 postgres:16-alpine` rồi `DATABASE_URL=postgres://postgres:dev@localhost:54329/bn`.
