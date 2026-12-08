// Connector Claude (MCP, Streamable HTTP, không giữ phiên): Claude trên claude.ai đọc ảnh/văn bản người học gửi,
// rồi gọi các công cụ dưới đây để thêm câu hỏi/thẻ thẳng vào ngân hàng (không qua bản nháp), sửa hoặc xóa mục AI đã tạo.
//
// Khóa: biến môi trường MCP_KEYS = "khóa:email,khóa2:email2" — mỗi khóa gắn với một người học (theo email).
// Gửi khóa bằng một trong ba cách: đường dẫn /mcp/<khóa> (dùng cho custom connector của claude.ai),
// header "Authorization: Bearer <khóa>" hoặc "x-api-key: <khóa>".
// Hai người dùng chung một tài khoản Claude nên công cụ có tham số for_user để chọn ai nhận lô câu hỏi.
const crypto = require('crypto');
const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const content = require('./content');
const { z, Item, ItemPatch } = require('./item-schema');

const CALLS_PER_HOUR = 60;

const INSTRUCTIONS = `Connector của BunNhimLearn — web ôn tập của hai người học. Người học gửi ảnh hoặc đoạn văn bản cần ôn; bạn tạo câu hỏi và flashcard rồi lưu thẳng vào web (lưu là dùng được ngay, không có bản nháp).

Quy trình:
1. Gọi list_subjects để xem ngành → môn → phần → chủ đề đã có. Chọn đúng môn; chưa có thì create_subject (ngành trước, rồi môn bên trong ngành).
   Mỗi môn chia thành nhiều phần bài (part), mỗi phần nhiều chủ đề (topic). Ví dụ môn Tiếng Anh: phần "12 thì" (12 chủ đề là 12 thì), phần "Từ vựng" (chủ đề "Unit 1 – Family"…), phần "Câu bị động"… Dùng lại đúng tên phần/chủ đề đã có khi cùng nội dung; nội dung mới thì đặt tên phần ngắn, rõ. Phần "12 thì" chỉ dành cho bài về các thì.
2. Đọc kỹ nội dung, chỉ hỏi điều có trong nội dung (không bịa số liệu). Nếu ảnh mờ hoặc thiếu chữ, nói rõ phần không đọc được.
3. Gọi add_items một lần cho cả bộ (tối đa 200 mục). Nên trộn: flashcard cho khái niệm/định nghĩa, mcq cho phân biệt, fill cho từ khóa/số liệu quan trọng. Mỗi câu có level 1–3 và explain ngắn.
   - mcq: 4 phương án cùng kiểu, độ dài tương đương, chỉ một đáp án đúng; tránh "tất cả đều đúng".
   - fill: chỗ trống là ___; đáp án là từ/cụm ngắn (1–4 từ). Liệt kê mọi cách viết đúng trong mảng của chỗ trống đó (từ đồng nghĩa, viết tắt, có/không dấu cách, số và chữ). Chấm điểm so khớp chính xác sau khi bỏ hoa/thường và dấu câu.
   - flashcard: mặt trước ngắn (một câu hỏi hoặc thuật ngữ), mặt sau đủ ý; [[chữ]] để in đậm.
4. Đọc kết quả: mục nào lỗi thì sửa theo lý do và gửi lại riêng những mục đó. Báo cho người học số mục đã thêm và mã lô (batch_id).
5. Người học muốn chỉnh: dùng list_batches / list_items để tìm id, rồi update_items (sửa tại chỗ) hoặc delete_items (bỏ) và add_items (thêm mới). Chỉ sửa/xóa được mục do AI tạo.

Hai người học dùng chung tài khoản Claude: nếu người đang chat nói tên mình (hoặc bạn không chắc là ai), truyền for_user = tên hoặc email của họ (gọi list_learners để xem). Không truyền thì lô thuộc về chủ khóa connector.
Muốn ôn theo điểm yếu: gọi get_stats (for_user) để xem chủ đề sai nhiều và câu hay sai, rồi tạo thêm câu cho các chủ đề đó.`;

// "khóa:email,…" → Map(khóa → email). Khóa ngắn dễ bị đoán nên bỏ qua.
function parseKeys(s) {
  const keys = new Map();
  for (const part of String(s || '').split(',')) {
    const i = part.lastIndexOf(':');
    if (i < 0) continue;
    const key = part.slice(0, i).trim(), email = part.slice(i + 1).trim().toLowerCase();
    if (!key || !email) continue;
    if (key.length < 24) { console.error('MCP_KEYS: bỏ qua một khóa ngắn hơn 24 ký tự.'); continue; }
    keys.set(key, email);
  }
  return keys;
}

const sha = (s) => crypto.createHash('sha256').update(s).digest();
function emailForKey(keys, key) {
  if (!key) return null;
  const h = sha(key);
  let found = null;
  for (const [k, email] of keys) if (crypto.timingSafeEqual(sha(k), h)) found = email;
  return found;
}

function rpcError(res, status, message) {
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
}

module.exports = function mcp(app, { pool }) {
  const keys = parseKeys(process.env.MCP_KEYS);
  if (keys.size) console.log(`Connector Claude (MCP) bật cho ${keys.size} khóa ở /mcp/<khóa>.`);
  const calls = new Map(); // khóa → [thời điểm gọi công cụ trong 1 giờ qua]

  function allowCall(key) {
    const now = Date.now();
    const list = (calls.get(key) || []).filter((t) => now - t < 3600e3);
    if (list.length >= CALLS_PER_HOUR) { calls.set(key, list); return false; }
    list.push(now);
    calls.set(key, list);
    return true;
  }

  async function findUser(who) {
    const { rows } = await pool.query(
      'SELECT id, name, email FROM users WHERE deleted_at IS NULL AND (lower(email)=lower($1) OR lower(name)=lower($1)) ORDER BY id LIMIT 1',
      [String(who).trim()]);
    return rows[0] || null;
  }

  function buildServer(ctx) {
    const server = new McpServer({ name: 'bunnhimlearn', version: '1.0.0' }, { instructions: INSTRUCTIONS });

    // Bọc mỗi công cụ: giới hạn số lần gọi, đổi lỗi thành thông báo cho Claude đọc, trả kết quả dạng JSON.
    const tool = (name, config, fn) => server.registerTool(name, config, async (args) => {
      if (!allowCall(ctx.key)) return fail(`Đã gọi quá ${CALLS_PER_HOUR} lần trong một giờ, hãy thử lại sau.`);
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await fn(args || {})) }] };
      } catch (e) {
        if (e instanceof content.ContentError) return fail(e.message);
        console.error('MCP', name, e);
        return fail('Lỗi máy chủ khi chạy công cụ, hãy thử lại.');
      }
    });
    const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

    // for_user (tên hoặc email) → người học; không có thì là chủ khóa.
    const owner = async (forUser) => {
      if (!forUser) return ctx.user;
      const u = await findUser(forUser);
      if (!u) {
        const { rows } = await pool.query('SELECT name, email FROM users WHERE deleted_at IS NULL ORDER BY id');
        throw new content.ContentError(`Không có người học "${forUser}". Hiện có: ${rows.map((r) => r.name || r.email).join(', ')}.`);
      }
      return u;
    };
    const forUser = z.string().max(120).optional()
      .describe('Tên hoặc email người học nhận/xem (hai người dùng chung tài khoản Claude). Bỏ trống = chủ khóa connector.');
    const id = z.number().int().positive();

    tool('list_learners', {
      title: 'Danh sách người học',
      description: 'Tên và email những người học trên web, và ai là chủ khóa connector này. Dùng để chọn for_user.',
      annotations: { readOnlyHint: true },
    }, async () => {
      const { rows } = await pool.query('SELECT id, name, email FROM users WHERE deleted_at IS NULL ORDER BY id');
      return { key_owner: ctx.user.name || ctx.user.email, learners: rows.map((r) => ({ name: r.name, email: r.email })) };
    });

    tool('list_subjects', {
      title: 'Xem ngành, môn, chủ đề',
      description: 'Cây ngành → môn (có id) → phần bài → chủ đề, kèm số câu hỏi và số thẻ. Gọi trước khi thêm câu hỏi.',
      annotations: { readOnlyHint: true },
    }, async () => ({
      tree: (await content.subjectTree()).map((n) => ({ ...n, subjects: n.subjects.map(({ topics, ...s }) => ({
        ...s, parts: s.parts.map((p) => ({ ...p, topics: p.topics.map(({ part, ...t }) => t) })) })) })),
    }));

    tool('create_subject', {
      title: 'Tạo ngành hoặc môn',
      description: 'Không có parent_id = tạo ngành (vd. "Y dược"); có parent_id = id ngành → tạo môn trong ngành đó (vd. "Sinh lý học"). Trùng tên thì trả về cái đã có.',
      inputSchema: { name: z.string().min(2).max(80), parent_id: id.optional().describe('id ngành chứa môn này.') },
    }, async (a) => ({ subject: await content.createSubject({ name: a.name, parentId: a.parent_id || null, actorId: ctx.user.id }) }));

    tool('add_items', {
      title: 'Thêm câu hỏi và flashcard',
      description: 'Lưu thẳng các mục vào ngân hàng của môn subject_id (dùng được ngay), gom thành một lô trong mục "AI mới tạo" của người học. '
        + 'Trả về id từng mục đã thêm và lỗi của mục không hợp lệ (mục lỗi không được lưu — sửa rồi gửi lại riêng chúng).',
      inputSchema: {
        subject_id: id.describe('id môn (không phải ngành) lấy từ list_subjects.'),
        part: z.string().max(80).optional().describe('Phần bài mặc định cho mọi mục của lô (mục có part riêng thì dùng part của mục). Bỏ trống = "Chung".'),
        items: z.array(Item).min(1).max(200),
        for_user: forUser,
        note: z.string().max(200).optional().describe('Tên lô ngắn, vd. "Chương 3 – Hô hấp tế bào (ảnh trang 45–46)".'),
        source_text: z.string().max(20000).optional().describe('Văn bản gốc đã đọc được (để sau này xem lại / tạo thêm).'),
      },
    }, async (a) => {
      const u = await owner(a.for_user);
      const out = await content.addItems({ ownerId: u.id, subjectId: a.subject_id, part: a.part || null, items: a.items, via: 'mcp', origin: 'ai',
        note: a.note || null, source: a.source_text || null });
      return { ...out, owner: u.name || u.email, added: out.created.length, failed: out.errors.length };
    });

    tool('update_items', {
      title: 'Sửa câu hỏi/thẻ AI đã tạo',
      description: 'Sửa tại chỗ: mỗi phần tử gồm type ("question" cho mcq/fill, "flashcard"), id và chỉ những trường cần đổi. '
        + 'Không đổi được giữa mcq và fill (muốn vậy thì xóa rồi thêm mới). Chỉ sửa được mục do AI tạo.',
      inputSchema: { items: z.array(ItemPatch).min(1).max(200) },
    }, async (a) => content.updateItems({ actorId: ctx.user.id, items: a.items, via: 'mcp', onlyAi: true }));

    tool('delete_items', {
      title: 'Xóa câu hỏi/thẻ AI đã tạo',
      description: 'Bỏ các mục do AI tạo khỏi bài học (vào thùng rác; quản trị khôi phục được). questions = id câu mcq/fill, flashcards = id thẻ.',
      inputSchema: { questions: z.array(id).max(500).optional(), flashcards: z.array(id).max(500).optional() },
      annotations: { destructiveHint: true },
    }, async (a) => content.deleteItems({ actorId: ctx.user.id, questions: a.questions || [], flashcards: a.flashcards || [], via: 'mcp', onlyAi: true }));

    tool('list_items', {
      title: 'Tìm câu hỏi và thẻ',
      description: 'Đọc ngân hàng theo bộ lọc (mới nhất trước). Dùng để tìm id trước khi sửa/xóa, hoặc xem đã có gì để tránh tạo trùng.',
      inputSchema: {
        type: z.enum(['question', 'flashcard']).optional(),
        subject_id: id.optional(), part: z.string().max(80).optional(), topic: z.string().max(80).optional(), batch_id: id.optional(),
        origin: z.enum(['seed', 'manual', 'import', 'ai']).optional(),
        search: z.string().max(100).optional().describe('Tìm theo chữ trong câu hỏi/thẻ.'),
        mine_only: z.boolean().optional().describe('Chỉ mục của for_user (hoặc chủ khóa).'), for_user: forUser,
        limit: z.number().int().min(1).max(200).optional().describe('Mặc định 50.'),
      },
      annotations: { readOnlyHint: true },
    }, async (a) => {
      const u = a.mine_only ? await owner(a.for_user) : null;
      const items = await content.listItems({ type: a.type, subject_id: a.subject_id, part: a.part, topic: a.topic, batch_id: a.batch_id,
        origin: a.origin, q: a.search, owner_id: u ? u.id : undefined, includeInactive: true, limit: a.limit || 50 });
      return { count: items.length, items: items.map(({ created_by, ...it }) => it) };
    });

    tool('list_batches', {
      title: 'Các lô AI mới tạo',
      description: 'Những lô câu hỏi/thẻ AI đã tạo cho một người học (mới nhất trước), kèm toàn bộ mục còn lại trong mỗi lô.',
      inputSchema: { for_user: forUser, limit: z.number().int().min(1).max(20).optional().describe('Số lô, mặc định 5.'), before: id.optional().describe('Lấy các lô có id nhỏ hơn số này.') },
      annotations: { readOnlyHint: true },
    }, async (a) => {
      const u = await owner(a.for_user);
      return { owner: u.name || u.email, batches: await content.myBatches(u.id, { limit: a.limit || 5, before: a.before || null }) };
    });

    tool('get_stats', {
      title: 'Kết quả học',
      description: 'Tỉ lệ đúng theo chủ đề (thấp nhất trước), 20 câu hay sai nhất và 10 lượt làm gần nhất của một người học.',
      inputSchema: { for_user: forUser, subject_id: id.optional() },
      annotations: { readOnlyHint: true },
    }, async (a) => {
      const u = await owner(a.for_user);
      return { learner: u.name || u.email, ...(await content.userStats(u.id, { subjectId: a.subject_id || null })) };
    });

    // ---------- mẫu lời nhắn: trên claude.ai chọn ở nút "+" → BunNhimLearn, điền vài ô rồi gửi kèm ảnh/văn bản ----------
    const opt = (d) => z.string().max(200).optional().describe(d);
    const msg = (text) => ({ messages: [{ role: 'user', content: { type: 'text', text } }] });
    const who = (n) => (n ? `cho người học "${n}" (truyền for_user = "${n}")` : 'cho tôi (hỏi tên tôi nếu chưa rõ ai đang học)');

    server.registerPrompt('tao_bo_on_tap', {
      title: 'Tạo bộ ôn tập từ ảnh/bài',
      description: 'Đọc ảnh hoặc văn bản gửi kèm, tạo flashcard + trắc nghiệm + điền chỗ trống và lưu thẳng vào web.',
      argsSchema: {
        nguoi_hoc: opt('Tên của bạn trên web (Bun hoặc Nhím).'),
        mon: opt('Môn học, ví dụ "Sinh học tế bào". Bỏ trống để Claude tự chọn hoặc tạo môn.'),
        phan: opt('Phần bài trong môn, ví dụ "Từ vựng" hay "Chương 3". Bỏ trống để Claude tự đặt.'),
        so_luong: opt('Số mục, ví dụ "10 thẻ, 8 trắc nghiệm, 6 điền chỗ trống". Bỏ trống = tùy nội dung.'),
        muc_do: opt('Dễ / trung bình / khó / trộn. Bỏ trống = trộn.'),
      },
    }, (a) => msg(`Hãy tạo bộ ôn tập ${who(a.nguoi_hoc)} từ ảnh hoặc văn bản tôi gửi kèm.
- Môn: ${a.mon || 'tự chọn môn phù hợp trong list_subjects; nếu chưa có thì tạo ngành/môn mới'}.
- Phần bài: ${a.phan ? `"${a.phan}"` : 'dùng phần đã có nếu hợp, không thì đặt tên phần mới ngắn gọn'} (truyền part trong add_items).
- Số lượng: ${a.so_luong || 'tùy độ dài nội dung, khoảng 1 mục cho mỗi ý quan trọng'}; trộn flashcard, trắc nghiệm (mcq) và điền chỗ trống (fill).
- Mức độ: ${a.muc_do || 'trộn cả 3 mức'}.
Làm theo hướng dẫn của connector: list_subjects → (create_subject nếu cần) → add_items một lần, ghi note là tên bài/trang, kèm source_text là phần chữ đọc được.
Sau đó báo tôi: số mục đã thêm theo từng loại, các chủ đề, mã lô và vài câu tiêu biểu. Nếu ảnh có chỗ không đọc được thì nói rõ.`));

    server.registerPrompt('on_diem_yeu', {
      title: 'Tạo thêm câu cho phần hay sai',
      description: 'Xem kết quả làm bài, tìm chủ đề và câu hay sai rồi tạo thêm câu luyện đúng chỗ yếu.',
      argsSchema: { nguoi_hoc: opt('Tên của bạn trên web.'), mon: opt('Chỉ xét một môn (bỏ trống = mọi môn).') },
    }, (a) => msg(`Gọi get_stats ${who(a.nguoi_hoc)}${a.mon ? `, chỉ môn "${a.mon}" (tìm subject_id bằng list_subjects)` : ''}.
Tóm tắt ngắn: 3 chủ đề yếu nhất (kèm phần bài, tỉ lệ đúng) và các câu hay sai. Rồi tạo 10–15 mục mới (add_items, giữ đúng phần và chủ đề của chỗ yếu) tập trung vào đúng các ý đó — cách hỏi khác với câu cũ, ưu tiên điền chỗ trống và flashcard giải thích chỗ hay nhầm. Ghi note "Ôn điểm yếu …".`));

    server.registerPrompt('sua_lo_vua_tao', {
      title: 'Sửa lô câu hỏi vừa tạo',
      description: 'Xem lô AI mới nhất và sửa theo yêu cầu (dễ hơn, khó hơn, bỏ câu sai, thêm câu).',
      argsSchema: { nguoi_hoc: opt('Tên của bạn trên web.'), yeu_cau: opt('Muốn sửa thế nào, ví dụ "câu khó hơn, bỏ câu #240".') },
    }, (a) => msg(`Gọi list_batches ${who(a.nguoi_hoc)} với limit 1 để xem lô mới nhất. Yêu cầu sửa: ${a.yeu_cau || 'kiểm tra lại đáp án, sửa câu mơ hồ hoặc sai'}.
Sửa tại chỗ bằng update_items; câu cần đổi loại (mcq ↔ fill) hoặc bỏ hẳn thì delete_items rồi add_items mới. Báo lại những gì đã đổi theo id.`));

    return server;
  }

  const body = express.json({ limit: '2mb' });
  const auth = async (req, res, next) => {
    if (!keys.size) return rpcError(res, 503, 'Connector chưa bật trên máy chủ (thiếu MCP_KEYS).');
    const h = req.get('authorization') || '';
    const key = req.params.key || (h.match(/^Bearer (.+)$/) || [])[1] || req.get('x-api-key');
    const email = emailForKey(keys, key);
    if (!email) return rpcError(res, 401, 'Khóa connector không đúng.');
    try {
      const { rows } = await pool.query('SELECT id, name, email FROM users WHERE lower(email)=$1 AND deleted_at IS NULL ORDER BY id LIMIT 1', [email]);
      if (!rows[0]) return rpcError(res, 403, `Chưa có người học với email của khóa này (${email}). Hãy đăng nhập web một lần hoặc nhờ quản trị tạo tài khoản.`);
      req.mcp = { key, user: rows[0] };
      next();
    } catch (e) { next(e); }
  };

  app.post(['/mcp', '/mcp/:key'], body, auth, async (req, res) => {
    const server = buildServer(req.mcp);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('MCP', e);
      if (!res.headersSent) rpcError(res, 500, 'Lỗi máy chủ.');
    }
  });
  // Không giữ phiên nên không có luồng GET (SSE) hay DELETE.
  app.all(['/mcp', '/mcp/:key'], (req, res) => rpcError(res, 405, 'Chỉ nhận POST.'));
};
