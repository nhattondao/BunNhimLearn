# BunNhimLearn — Ôn 12 thì tiếng Anh

Web học 12 thì tiếng Anh: flashcard theo từng trường hợp dùng, trắc nghiệm, tự luận và đề tổng hợp 20 câu ở 3 mức Dễ / Trung bình / Khó. Đăng nhập bằng Gmail, mỗi lần làm bài được lưu để xem tiến bộ và so điểm trên bảng xếp hạng. Quản trị viên thêm, sửa, ẩn, xóa câu hỏi ngay trên web.

```
BunNhimLearn/
├── server/              API Node.js (Express) → deploy lên Railway
│   ├── index.js         các đường dẫn /api/...
│   ├── db.js            kết nối PostgreSQL, tự tạo bảng, nạp 231 câu mẫu lần đầu
│   ├── validate.js      kiểm tra dữ liệu câu hỏi
│   └── seed-questions.json
├── web/                 giao diện tĩnh → deploy lên Vercel
│   ├── index.html, app.js, tenses.js (lý thuyết 12 thì cho flashcard)
│   ├── config.js        địa chỉ API (để trống nếu dùng rewrite)
│   └── vercel.json      chuyển /api/* sang Railway
└── package.json
```

Ngân hàng ban đầu: 126 câu trắc nghiệm + 105 câu tự luận (mỗi mức 42 + 35). Mỗi lượt làm tối đa 20 câu, ưu tiên câu người đó chưa gặp, xáo thứ tự câu và đáp án.

---

## 1. Tạo OAuth Client ID của Google (để đăng nhập Gmail)

1. Vào <https://console.cloud.google.com/> → tạo project (ví dụ `BunNhimLearn`).
2. **APIs & Services → OAuth consent screen**: chọn *External*, điền tên app, email hỗ trợ → lưu. Ở mục *Audience/Publishing status* bấm **Publish app** để ai có Gmail cũng đăng nhập được (nếu để *Testing* thì phải thêm từng Gmail vào *Test users*).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID** → *Web application*.
4. **Authorized JavaScript origins**: thêm domain web của anh, ví dụ `https://bunnhimlearn.vercel.app` (thêm sau khi có domain Vercel ở bước 3 cũng được). Không cần *redirect URI*.
5. Sao chép **Client ID** (dạng `xxxx.apps.googleusercontent.com`).

## 2. Deploy API lên Railway (nối với Postgres anh đã tạo)

1. Mở project Railway đang chứa dịch vụ **Postgres** → **+ New → GitHub Repo → nhattondao/BunNhimLearn**.
2. Tab **Variables** của dịch vụ vừa tạo, thêm:

   | Biến | Giá trị |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` (chọn *Add Reference* → Postgres → DATABASE_URL). Nếu Postgres nằm ở project khác thì dán `DATABASE_PUBLIC_URL` của nó. |
   | `GOOGLE_CLIENT_ID` | **Client ID** ở bước 1 (dạng `…apps.googleusercontent.com`, KHÔNG phải Client secret `GOCSPX-…`) |
   | `SESSION_SECRET` | một chuỗi ngẫu nhiên dài (ví dụ gõ bừa 40 ký tự) |
   | `ADMIN_EMAILS` | Gmail của anh (nhiều người thì ngăn bằng dấu phẩy) |

3. **Settings → Networking → Generate Domain** → được địa chỉ kiểu `https://bunnhimlearn-production.up.railway.app`.
4. Mở `https://<domain-railway>/api/health` thấy `{"ok":true}` là xong. Lần chạy đầu server tự tạo bảng `users`, `questions`, `attempts` và nạp 231 câu mẫu (chỉ nạp khi bảng câu hỏi đang trống).

Railway tự chạy `npm start`. Railway cũng phục vụ luôn giao diện ở domain của nó, có thể dùng để thử trước khi lên Vercel.

## 3. Deploy giao diện lên Vercel

1. Sửa file `web/vercel.json`: thay `THAY-BANG-DOMAIN-RAILWAY.up.railway.app` bằng domain Railway ở bước 2 → commit & push.
2. Vào <https://vercel.com/new> → Import **nhattondao/BunNhimLearn**.
3. **Root Directory: `web`**, Framework Preset: **Other**, không cần Build Command → **Deploy**.
4. Lấy domain Vercel (ví dụ `https://bunnhimlearn.vercel.app`) → thêm vào **Authorized JavaScript origins** ở Google (bước 1.4). Google có thể mất vài phút để nhận.
5. (Tùy chọn) Trên Railway thêm biến `CORS_ORIGIN=https://bunnhimlearn.vercel.app`.

Mọi lời gọi `/api/...` trên Vercel được chuyển sang Railway nhờ `vercel.json`, nên không phải cấu hình gì thêm ở trình duyệt.

## 4. Dùng

- Mọi người mở link Vercel → **Đăng nhập bằng Google** → tự đặt tên hiển thị (không trùng người khác, đổi lại được).
- Chưa đăng nhập vẫn học flashcard và làm bài được, nhưng điểm không được lưu.
- Gmail nằm trong `ADMIN_EMAILS` sẽ thấy tab **Quản trị**: thêm câu từng câu bằng form, nhập nhiều câu bằng JSON, lọc / tìm / sửa / ẩn / xóa câu.

### Định dạng câu hỏi (dùng cho “Nhập nhiều câu cùng lúc”)

```json
[
  { "kind": "mcq", "level": 1, "tense": "ps",
    "data": { "q": "She ___ to school by bike.", "options": ["go","goes","going","is go"], "answer": 1, "explain": "..." } },
  { "kind": "essay", "level": 2, "tense": "pp",
    "data": { "k": "v", "q": "She (live) ___ here since 2018.", "a": [["has lived","has been living"]], "explain": "..." } },
  { "kind": "essay", "level": 2, "tense": "pp",
    "data": { "k": "r", "q": "I started living here in 2020.", "p": "I have", "a": ["i have lived here since 2020"], "explain": "..." } },
  { "kind": "essay", "level": 1, "tense": "pas",
    "data": { "k": "f", "q": "He buyed a car last year.", "a": ["bought"], "explain": "..." } }
]
```

- `level`: 1 Dễ, 2 Trung bình, 3 Khó.
- `tense`: `ps` HTĐ, `pc` HTTD, `pp` HTHT, `ppc` HTHTTD, `pas` QKĐ, `pac` QKTD, `pap` QKHT, `papc` QKHTTD, `fs` TLĐ, `fc` TLTD, `fp` TLHT, `fpc` TLHTTD.
- Tự luận: `k` = `v` chia động từ (mỗi `___` một mảng đáp án), `r` viết lại câu (`p` là phần mở đầu cho sẵn), `f` tìm và sửa lỗi. Máy chấm không phân biệt hoa thường, dấu câu, và tự hiểu viết tắt (don't, haven't, I've…).

## 5. Chạy trên máy

```bash
cp .env.example .env   # điền DATABASE_URL (dùng DATABASE_PUBLIC_URL của Railway), GOOGLE_CLIENT_ID…
npm install
export $(grep -v '^#' .env | xargs) && npm run dev
# mở http://localhost:3000  (nhớ thêm http://localhost:3000 vào Authorized JavaScript origins)
```

Muốn thử nhanh không cần Google: đặt `DEV_LOGIN=true` để đăng nhập bằng email bất kỳ. **Không bật biến này trên Railway.**

## API

| Phương thức | Đường dẫn | Ghi chú |
|---|---|---|
| GET | `/api/health`, `/api/config` | kiểm tra, lấy Client ID |
| POST | `/api/auth/google` | `{credential}` từ Google → token phiên |
| GET/PUT | `/api/me` | thông tin, đổi tên |
| GET | `/api/questions/stats` | số câu theo loại/mức |
| POST | `/api/tests` | `{mode: quiz\|essay\|mix, level, n≤20}` → đề |
| POST | `/api/attempts` | nộp bài (cần đăng nhập) |
| GET | `/api/leaderboard?mode=&level=` | bảng xếp hạng |
| GET | `/api/users/:id/attempts`, `/api/me/attempts` | lịch sử để vẽ biểu đồ |
| GET/POST/PUT/DELETE | `/api/admin/questions[...]` | quản trị (Gmail trong `ADMIN_EMAILS`) |
