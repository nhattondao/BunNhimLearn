# CLAUDE.md — BunNhimLearn

Web ôn tập mọi môn (flashcard, trắc nghiệm, điền chỗ trống) cho hai người học; bắt đầu từ bộ 12 thì tiếng Anh. Câu hỏi mới chủ yếu do Claude tạo từ ảnh/văn bản qua **connector MCP** rồi lưu thẳng vào ngân hàng (không có bản nháp). Người dùng và chủ repo nói tiếng Việt: trả lời, viết giao diện, thông báo lỗi và commit message bằng tiếng Việt.

## Kiến trúc & deploy

- `server/` — API Node.js (Express 4, `pg`), deploy trên **Railway**: `https://bunnhimlearn-production.up.railway.app` (kiểm tra: `/api/health`). Railway chạy `npm start` ở thư mục gốc, nối Postgres qua `DATABASE_URL`.
  - `index.js` (đăng nhập, đề, lượt làm, xếp hạng, flashcard, báo lỗi), `bank.js` (ngành/môn, ngân hàng, mục "AI mới tạo", lịch sử), `mcp.js` (connector Claude), `admin.js` (quản trị), `content.js` (**lớp nội dung dùng chung** cho web, MCP và sau này Claude API: thêm/sửa/xóa theo dạng "mục", ghi lịch sử, thống kê), `item-schema.js` (khuôn zod của "mục"; `itemsJsonSchema()` để dùng làm structured output khi chuyển sang API), `validate.js`, `db.js`.
- `web/` — giao diện tĩnh (HTML + JS thuần, không build), deploy trên **Vercel** với Root Directory = `web`. `web/vercel.json` chuyển `/api/*` sang Railway nên frontend gọi API cùng origin (`window.API_BASE = ''` trong `web/config.js`). Connector MCP gọi thẳng Railway (`/mcp/...`), không qua Vercel.
- Push lên `main` → Railway và Vercel tự deploy lại; bước chuyển dữ liệu trong `db.js` chạy trên dữ liệu thật khi Railway khởi động.

Biến môi trường (Railway): `DATABASE_URL`, `GOOGLE_CLIENT_ID`, `SESSION_SECRET`, `ADMIN_EMAILS` (Gmail quản trị, ngăn bằng dấu phẩy), `MCP_KEYS` (`khóa:email,…`, khóa ≥24 ký tự — thiếu thì `/mcp` trả 503), tùy chọn `CORS_ORIGIN`. `DEV_LOGIN=true` chỉ dùng khi chạy trên máy (đăng nhập bằng email không cần Google) — không bao giờ bật trên Railway.

## Dữ liệu (PostgreSQL)

Bảng do `server/db.js` tự tạo khi khởi động (`CREATE TABLE IF NOT EXISTS`). Dữ liệu mẫu chỉ nạp khi bảng **chưa từng có dòng nào** (sequence `*_id_seq` chưa dùng): `server/seed-questions.json` (231 câu) → `questions`; thẻ sinh từ `web/tenses.js` (69 thẻ) → `flashcards`. Bước chuyển dữ liệu một lần dùng `once(key, fn)` + bảng `app_meta(key, value)`: `subjects-v1` tạo ngành "Ngoại ngữ" → môn "Tiếng Anh", gán mọi câu/thẻ cũ vào môn này với `topic` = tên thì tiếng Việt (`app_meta['subjects-v1'].subject_id` = id môn Tiếng Anh). `parts-v1` đặt `part = '12 thì'` cho câu/thẻ có `tense` của môn Tiếng Anh, `'Chung'` cho mục còn lại.

**Xóa mềm**: các bảng chính có `deleted_at, deleted_by`. Khác NULL = đang ở thùng rác. Truy vấn công khai và danh sách quản trị luôn lọc `deleted_at IS NULL`. Người học bị xóa không đăng nhập được và biến khỏi bảng xếp hạng; lượt làm bị xóa không tính điểm.

- `subjects(id, parent_id, name, sort, created_by)` — cây 2 cấp: ngành (`parent_id` NULL) → môn. Câu hỏi/thẻ luôn thuộc một **môn**. Tên duy nhất trong cùng cấp (không tính dòng đã xóa).
- **Phần bài** (`part`, chữ tự do ≤80 ký tự trên `questions`, `flashcards`, `attempts`): cấp giữa môn và chủ đề — Môn → Phần → Chủ đề. Không ghi phần = `'Chung'` (`DEFAULT_PART`); bộ 12 thì là phần `'12 thì'` (`TENSE_PART`, hằng ở `validate.js` và đầu `web/app.js`). Không có bảng riêng: danh sách phần lấy từ dữ liệu (`subjectTree()` trả `parts[{name, topics[]}]` và `topics[]` phẳng kèm `part`); đổi tên/gộp phần bằng `PUT /api/subjects/:id/part {from, to}`.
- `users(id, google_sub UNIQUE, email, name, note, created_at, last_login)` — `name` là tên hiển thị tự đặt, duy nhất theo `lower(name)`. Tài khoản do quản trị tạo sẵn có `google_sub = 'pending:<email>'` (`upsertUser` trong `server/index.js`).
- `questions(id, kind 'mcq'|'essay', level 1–3, subject_id, topic, tense?, data JSONB, active, origin 'seed'|'manual'|'import'|'ai', batch_id?, created_by, ...)`
  - mcq: `data = {q, options[4], answer 0–3, explain}`
  - essay: `data = {k, q, a, explain, …}` với `k`: `b` **điền chỗ trống** (mọi môn; mỗi `___` một mảng đáp án `a = [[...],[...]]`, tùy chọn `hint`, `loose`), và 3 dạng chỉ dùng cho tiếng Anh: `v` chia động từ (như `b`), `r` viết lại câu (`p` = phần mở đầu, `a = [câu đầy đủ…]`), `f` sửa lỗi.
  - `tense` (∈ `ps pc pp ppc pas pac pap papc fs fc fp fpc`) chỉ còn cho bộ 12 thì; câu mới dùng `subject_id + topic`. `validate.js` chấp nhận một trong hai cách (`classify`).
- `flashcards(id, code?, subject_id, topic, tense?, kind, level?, front, back, sort, active, origin, batch_id?, ...)` — `kind`: `qa` hỏi–đáp, `cloze` điền chỗ trống (mặt trước có `___`), và `f u s x` của bộ 12 thì. Chữ thường, `[[…]]` = in đậm, xuống dòng giữ nguyên. `code` (vd. `ps-u0`) chỉ có ở thẻ nạp sẵn, là khóa "đã thuộc" trong `localStorage['bn_known']`; thẻ khác dùng `'c' + id`.
- `ai_batches(id, user_id, subject_id, via 'mcp'|'api', note, source)` — một lần Claude thêm = một lô, thuộc về một người học (mục "AI mới tạo").
- `item_history(item_type, item_id, action create|update|delete|restore, data, user_id, via, batch_id)` — lịch sử mọi thay đổi câu hỏi/thẻ (web, admin, mcp).
- `attempts(user_id, mode 'quiz'|'essay'|'mix', level 0–3 (0 = cả 3 mức / tổng hợp), score, total, pct, duration, subject_id, topic, by_topic JSONB {chủ đề:[đúng,tổng]}, by_tense, question_ids INT[], created_at)` và `attempt_items(attempt_id, pos, question_id, ok, answer JSONB)` — câu trả lời từng câu để xem lại (trắc nghiệm lưu chỉ số phương án gốc). Lượt quản trị nhập tay không có `attempt_items`.
- `reports(id, user_id?, target_type 'question'|'flashcard'|'other', target_id?, message, status, admin_note, ...)` — báo lỗi từ người học.

Thay đổi schema: thêm câu lệnh idempotent (`ALTER TABLE … ADD COLUMN IF NOT EXISTS …`) vào `SCHEMA` trong `server/db.js`, chuyển dữ liệu thì dùng `once()`; không xóa dữ liệu có sẵn trên Railway.

## Connector Claude (MCP) — `server/mcp.js`

- Streamable HTTP, không giữ phiên (mỗi POST một `McpServer` mới), `POST /mcp` hoặc `/mcp/<khóa>`; khóa cũng nhận qua `Authorization: Bearer` hoặc `x-api-key`. Khóa → email trong `MCP_KEYS` → người học. Giới hạn 60 lần gọi công cụ/giờ mỗi khóa.
- Công cụ: `list_learners`, `list_subjects`, `create_subject`, `add_items` (có `part` mặc định cho cả lô, mỗi mục ghi đè được), `update_items`, `delete_items`, `list_items`, `list_batches`, `get_stats`. Hướng dẫn cho Claude nằm ở `INSTRUCTIONS`. Mẫu lời nhắn (MCP prompts, chọn ở nút "+" trên claude.ai): `tao_bo_on_tap`, `on_diem_yeu`, `sua_lo_vua_tao`.
- Hai người dùng chung **một tài khoản Claude**: tham số `for_user` (tên hoặc email) chọn ai nhận lô; không có thì là chủ khóa. `created_by` vẫn lưu nhưng giao diện **không hiện người tạo** (chỉ hiện nhãn "AI").
- Qua connector chỉ sửa/xóa được mục `origin = 'ai'`. Mục lỗi được trả lại kèm lý do, mục đúng vẫn lưu (khuôn zod chỉ ràng buộc kiểu; giới hạn chi tiết do `validate.js` kiểm tra).
- Trên claude.ai: Settings → Connectors → thêm custom connector với URL `https://bunnhimlearn-production.up.railway.app/mcp/<khóa>`.

## Luồng chính (API web)

- Đăng nhập: Google Identity Services → `POST /api/auth/google {credential}` → JWT phiên (90 ngày) ở `localStorage['bn_token']`, gửi qua `Authorization: Bearer`.
- Phạm vi học: `subject_id` + `part` + `topic`/`topics`, hoặc `batch_id` (một lô AI). Không có `part` = mọi phần; không có `subject_id` = môn Tiếng Anh, phần 12 thì (tương thích bản cũ). Dùng ở `POST /api/tests`, `GET /api/flashcards`, `GET /api/questions/stats`.
- Lấy đề: `POST /api/tests {mode, level 0–3, n≤20, subject_id?, topic?, batch_id?}` — ưu tiên câu chưa gặp, rồi câu gặp lâu nhất. `mix` = tới 20 câu: mức 1/2/3 lấy 4+3 / 4+3 / 4+2; với `batch_id` thì lấy mọi câu trong lô.
- Chấm điểm ở trình duyệt: `fillOk()` cho `k='b'` (khớp đúng sau chuẩn hóa NFC, bỏ hoa/thường, dấu câu; sai dấu tiếng Việt là sai trừ khi `loose`), `same()` cho các dạng tiếng Anh. `POST /api/attempts {mode, level, duration, subject_id?, topic?, items:[{id, ok, answer}]}`; server tự tính `by_topic`, `by_tense`.
- Xếp hạng & lịch sử: `GET /api/leaderboard?mode=&level=&subject_id=`, `GET /api/users/:id/attempts`, `GET /api/me/attempts`, `GET /api/me/attempts/:id` (từng câu để xem lại).
- Ngân hàng (`bank.js`): `GET /api/subjects` (cây + `english_id`, công khai), `POST/PUT /api/subjects` (admin), `GET /api/bank` (lọc), `POST /api/bank/items|import`, `PUT /api/bank/items`, `POST /api/bank/delete`, `GET /api/bank/history/:type/:id`, `GET /api/me/ai` (các lô AI của mình).
- Báo lỗi: `POST /api/reports` (không cần đăng nhập, ≤20 lần/giờ mỗi người/IP).
- Quản trị (Gmail trong `ADMIN_EMAILS`) — `server/admin.js`: CRUD `/api/admin/{questions|users|attempts|flashcards|reports}` (lọc thêm `subject_id`, `topic`, `origin`), DELETE `/:id` = xóa mềm cả `subjects`; thùng rác `GET/DELETE /api/admin/trash?type=`, `POST /api/admin/trash/:res/:id/restore`, `DELETE /api/admin/trash/:res/:id`. Không xóa được chính mình hoặc tài khoản trong `ADMIN_EMAILS`.

## Frontend (`web/`)

- `index.html`: CSS + 5 trang theo hash `#flashcard`, `#lam-bai`, `#ai-moi` (khi đăng nhập), `#xep-hang`, `#quan-tri` (admin; 7 mục `#quan-tri/{cau-hoi|xep-hang|nguoi-hoc|bao-loi|flashcard|mon-hoc|thung-rac}`). Thanh chọn môn/chủ đề (`#scopeBar`) dùng chung cho flashcard và làm bài, ẩn khi đang làm dở bài.
- `app.js`: toàn bộ logic, một IIFE. Phạm vi đang học ở `sc = {s, p, t, b}` (`localStorage['bn_scope']`; `p` = phần, `''` = mọi phần, `null` = chưa chọn → `fixPart()` chọn mặc định; `b` = lô AI, xóa khi đăng nhập/đăng xuất). Ô chọn Phần chỉ hiện khi môn có phần khác "Chung". Bản đồ 12 thì, bảng lý thuyết từ `tenses.js` và ô chọn thì trong form quản trị chỉ có ở phần "12 thì" của môn Tiếng Anh (`isEn()`); nơi khác hiện danh sách chủ đề. Giá trị từ API luôn `esc()` trước khi chèn HTML (`rich()` = `esc` rồi `[[…]]` → `<b>`; `gapify()` vẽ `___`). Thêm/sửa (trừ câu hỏi) dùng `openEditor()`; xóa hiện "Hoàn tác" (`softDelete()`); thao tác không hoàn tác được phải bấm hai lần (`armed()`).
- Giao diện: màu mực xanh `--blue`, bút đỏ `--red`, giấy kẻ `--paper`, font Be Vietnam Pro; có chế độ tối qua `light-dark()`. Kiểm tra bố cục ở bề rộng 360px.

## Chạy & kiểm tra trên máy

```bash
npm install
DATABASE_URL=postgres://… DEV_LOGIN=true ADMIN_EMAILS=a@b.c SESSION_SECRET=dev MCP_KEYS="khoa-thu-dai-it-nhat-24-ky-tu:a@b.c" npm run dev
# mở http://localhost:3000 — server phục vụ luôn thư mục web/; connector ở http://localhost:3000/mcp/<khóa>
```

Chưa có bộ test tự động; sau khi sửa API hãy thử bằng `curl` với `DEV_LOGIN=true` (connector: client của `@modelcontextprotocol/sdk` hoặc `curl` JSON-RPC với header `accept: application/json, text/event-stream`), sau khi sửa giao diện hãy mở trang và đi hết luồng flashcard → làm bài → AI mới tạo → bảng xếp hạng → quản trị (7 mục và thùng rác). Trong zsh viết `"${KEY}:email"` (không phải `$KEY:email` — `:a` bị hiểu là phép biến đổi). Postgres tạm trên máy: `docker run -d --rm --name bn-pg -e POSTGRES_PASSWORD=dev -e POSTGRES_DB=bn -p 54329:5432 postgres:16-alpine` rồi `DATABASE_URL=postgres://postgres:dev@localhost:54329/bn`.
