// Khuôn "mục" (câu hỏi/thẻ) mà AI tạo ra — dùng chung cho connector Claude (MCP) và sau này Claude API
// (structured outputs: itemsJsonSchema()). Khuôn chỉ ràng buộc kiểu dữ liệu; giới hạn (độ dài, số phương án, khoảng
// giá trị) ghi trong mô tả và do validate.js kiểm tra qua content.js — để một mục sai chỉ làm hỏng mục đó, không cả lô.
const { z } = require('zod');

const level = z.number().int().describe('Mức độ: 1 dễ, 2 trung bình, 3 khó.');
const topic = z.string()
  .describe('Chủ đề tối đa 80 ký tự trong môn (ví dụ "Hô hấp tế bào"). Dùng lại đúng tên chủ đề đã có nếu cùng nội dung.');

// Một mục; trường dùng tùy theo type (server kiểm tra lại và báo lỗi từng mục).
const Item = z.object({
  type: z.enum(['mcq', 'fill', 'flashcard']).describe('mcq = trắc nghiệm 4 đáp án; fill = điền chỗ trống; flashcard = thẻ ghi nhớ.'),
  part: z.string().optional()
    .describe('Phần bài (≤80 ký tự) trong môn, nằm trên chủ đề — ví dụ môn Tiếng Anh có phần "12 thì", "Từ vựng", "Câu bị động". Bỏ trống = phần mặc định của lô (tham số part của add_items) hoặc "Chung".'),
  topic,
  level: level.optional().describe('Bắt buộc với mcq và fill; tùy chọn với flashcard.'),
  q: z.string().optional()
    .describe('mcq/fill: nội dung câu hỏi (≤1000 ký tự). Với fill, mỗi chỗ trống viết là ___ (3 dấu gạch dưới), tối đa 5 chỗ.'),
  options: z.array(z.string()).optional().describe('mcq: đúng 4 phương án (mỗi cái ≤200 ký tự), không trùng nhau.'),
  answer: z.number().int().optional().describe('mcq: chỉ số phương án đúng (0 = A … 3 = D).'),
  a: z.array(z.array(z.string())).optional()
    .describe('fill: mỗi chỗ trống một mảng 1–10 các đáp án được chấp nhận (từ đồng nghĩa, viết tắt, có/không đơn vị). Ví dụ [["ti thể","ty thể"],["ATP"]].'),
  hint: z.string().optional().describe('fill: gợi ý ngắn (≤200 ký tự) (nên có ở mức 1).'),
  loose: z.boolean().optional().describe('fill: true = chấp nhận trả lời thiếu/sai dấu tiếng Việt.'),
  explain: z.string().optional().describe('mcq/fill: giải thích ngắn (≤1500 ký tự) vì sao đúng.'),
  kind: z.enum(['qa', 'cloze']).optional()
    .describe('flashcard: qa = hỏi–đáp; cloze = mặt trước có ___, mặt sau là câu đầy đủ. Mặc định qa.'),
  front: z.string().optional().describe('flashcard: mặt trước (2–1000 ký tự). [[chữ]] để in đậm.'),
  back: z.string().optional().describe('flashcard: mặt sau (≤3000 ký tự). [[chữ]] để in đậm, xuống dòng được.'),
});

// Bản sửa: chỉ cần type (question|flashcard), id và các trường muốn đổi.
const ItemPatch = Item.partial().omit({ type: true }).extend({
  type: z.enum(['question', 'flashcard']).describe('question cho mcq/fill (đổi được nội dung, không đổi loại); flashcard cho thẻ.'),
  id: z.number().int().positive(),
  subject_id: z.number().int().positive().optional().describe('Chuyển sang môn khác.'),
  active: z.boolean().optional().describe('false = ẩn khỏi bài học (không xóa).'),
});

const itemsJsonSchema = () => z.toJSONSchema(z.object({ items: z.array(Item) }));

module.exports = { z, Item, ItemPatch, itemsJsonSchema };
