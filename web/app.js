/* BunNhimLearn — giao diện ôn tập mọi môn (flashcard, trắc nghiệm, điền chỗ trống). Dữ liệu lấy từ API (Railway + PostgreSQL). */
(() => {
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hl = (s) => s.replace(/\[\[(.+?)\]\]/g, '<b>$1</b>');
const LV = ['Cả 3 mức', 'Dễ', 'Trung bình', 'Khó'];
const MODE = { quiz: 'Trắc nghiệm', essay: 'Tự luận', mix: 'Tổng hợp 20 câu' };
const ROWS = ['Quá khứ', 'Hiện tại', 'Tương lai'], COLS = ['Đơn', 'Tiếp diễn', 'Hoàn thành', 'Hoàn thành tiếp diễn'];
const T = window.TENSES;
const TM = Object.fromEntries(T.map((t) => [t.id, t]));
const API = (window.API_BASE || '').replace(/\/$/, '');

/* ===== lưu cục bộ & gọi API ===== */
const LS = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
let token = LS.get('bn_token', '');
let me = null, cfg = {}, stats = [], myAtt = [], board = [], selFriend = null, friendAtt = null, online = true;
let known = new Set(LS.get('bn_known', [])), guestSeen = LS.get('bn_guest_seen', []);

async function api(path, opt = {}) {
  const r = await fetch(API + '/api' + path, {
    method: opt.method || 'GET',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch {}
  if (r.status === 401 && token) { logout(true); }
  if (!r.ok) { const e = new Error(j.error || 'Không kết nối được máy chủ (' + r.status + ').'); e.status = r.status; throw e; }
  return j;
}

/* ===== chấm tự luận ===== */
const NUM = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight', 9: 'nine', 10: 'ten', 11: 'eleven', 12: 'twelve' };
function clean(s) {
  return String(s).toLowerCase().replace(/[’‘`´]/g, "'").replace(/won't/g, 'will not').replace(/can't/g, 'can not').replace(/cannot/g, 'can not')
    .replace(/n't/g, ' not').replace(/'ve/g, ' have').replace(/'ll/g, ' will').replace(/'re/g, ' are').replace(/'m\b/g, ' am').replace(/'d\b/g, ' had')
    .replace(/[.,!?;:"()–—-]/g, ' ').replace(/\b(\d+)\b/g, (d) => NUM[d] || d).replace(/\s+/g, ' ').trim();
}
function forms(s) { const c = clean(s); return c.includes("'s") ? [c.replace(/'s\b/g, ' is'), c.replace(/'s\b/g, ' has')].map((x) => x.replace(/\s+/g, ' ')) : [c]; }
function same(given, answers) { const g = forms(given); return answers.some((a) => forms(a).some((x) => g.includes(x))); }
// Điền chỗ trống (mọi môn): phải khớp đúng một đáp án sau khi bỏ hoa/thường, dấu câu và khoảng trắng thừa.
// Sai dấu tiếng Việt là sai, trừ câu có loose = true (khi đó bỏ qua dấu).
const unaccent = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
function norm(s, loose) { const x = String(s).normalize('NFC').toLowerCase().replace(/[’‘`´]/g, "'").replace(/[.,!?;:"“”()[\]{}…–—-]/g, ' ').replace(/\s+/g, ' ').trim(); return loose ? unaccent(x) : x; }
const fillOk = (given, answers, loose) => answers.some((a) => norm(a, loose) === norm(given, loose));

/* ===== tài khoản ===== */
function renderMe() {
  const inn = !!me;
  $('#meIn').hidden = !inn; $('#meBtns').hidden = !inn; $('#meOut').hidden = inn;
  if (inn) { $('#meName').textContent = me.name || 'Chưa đặt tên'; $('#meMail').textContent = me.email; }
  else $('#sync').textContent = !online ? 'Không kết nối được máy chủ — vẫn học flashcard được' : cfg.googleClientId ? 'Đăng nhập Gmail để lưu điểm và lên bảng xếp hạng' : (cfg.devLogin ? 'Chế độ chạy thử: đăng nhập bằng email' : 'Chưa đăng nhập được: ' + (cfg.loginProblem || 'máy chủ chưa cấu hình đăng nhập Google'));
  $('#devForm').hidden = inn || !cfg.devLogin;
  $('#adminTab').hidden = !(me && me.isAdmin); $('#aiTab').hidden = !me;
}
async function afterLogin(j) {
  token = j.token; LS.set('bn_token', token); me = j.user; renderMe();
  if (sc.b) { sc.b = null; saveScope(); loadCards(); loadStats(); } // lô AI thuộc về từng tài khoản
  if (me.needsName) openNick(j.suggestedName || '');
  await loadMine(); refreshAll();
}
function logout(silent) {
  token = ''; LS.del('bn_token'); me = null; myAtt = [];
  if (sc.b) { sc.b = null; saveScope(); loadCards(); loadStats(); }
  try { window.google?.accounts.id.disableAutoSelect(); } catch {}
  renderMe(); refreshAll(); initGoogle();
  if (!silent && view === 'quan-tri') location.hash = 'flashcard';
}
$('#outBtn').addEventListener('click', () => logout());
$('#devForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await afterLogin(await api('/auth/dev', { method: 'POST', body: { email: $('#devMail').value } })); } catch (err) { $('#sync').textContent = err.message; }
});
let gInit = false;
function initGoogle() {
  if (!cfg.googleClientId || me) return;
  const go = () => {
    if (!window.google?.accounts?.id) return setTimeout(go, 300);
    if (!gInit) {
      google.accounts.id.initialize({
        client_id: cfg.googleClientId,
        callback: async (resp) => {
          try { await afterLogin(await api('/auth/google', { method: 'POST', body: { credential: resp.credential } })); }
          catch (err) { $('#sync').textContent = err.message; }
        },
      });
      gInit = true;
    }
    $('#gbtn').innerHTML = '';
    google.accounts.id.renderButton($('#gbtn'), { theme: 'outline', size: 'large', shape: 'pill', text: 'signin_with', locale: 'vi' });
  };
  go();
}

/* hộp thoại, thông báo */
let lastFocus = null;
const anyOv = () => !!document.querySelector('.ov.on');
function openOv(sel) { if (!anyOv()) lastFocus = document.activeElement; $(sel).classList.add('on'); }
function closeOv(sel) { $(sel).classList.remove('on'); if (!anyOv()) lastFocus?.focus?.({ preventScroll: true }); }
document.addEventListener('click', (e) => { const c = e.target.closest('[data-close]'); if (c) closeOv('#' + c.closest('.ov').id); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { const o = [...document.querySelectorAll('.ov.on')].pop(); if (o) closeOv('#' + o.id); } });
let toastT;
function toast(msg, undo) {
  $('#toastMsg').textContent = msg; const b = $('#toastUndo'); b.hidden = !undo;
  b.onclick = undo ? async () => { $('#toast').classList.remove('on'); await undo(); } : null;
  $('#toast').classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('#toast').classList.remove('on'), undo ? 9000 : 4000);
}

/* báo lỗi câu hỏi / thẻ */
let rpTarget = null;
function openReport(type, id, what) {
  rpTarget = { type, id }; $('#rpWhat').textContent = what.length > 160 ? what.slice(0, 157) + '…' : what;
  $('#rpMsg').value = ''; $('#rpErr').textContent = ''; openOv('#rpOv'); setTimeout(() => $('#rpMsg').focus(), 30);
}
$('#rpForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api('/reports', { method: 'POST', body: { target_type: rpTarget.type, target_id: rpTarget.id, message: $('#rpMsg').value } }); closeOv('#rpOv'); toast('Đã gửi báo lỗi. Cảm ơn bạn!'); if (me && me.isAdmin) loadSummary(); }
  catch (err) { $('#rpErr').textContent = err.message; }
});

/* tên hiển thị */
function openNick(suggest) { $('#nickIn').value = (me && me.name) || suggest || ''; $('#nickErr').textContent = ''; openOv('#ov'); setTimeout(() => $('#nickIn').focus(), 30); }
const closeNick = () => closeOv('#ov');
$('#nickBtn').addEventListener('click', () => openNick());
$('#nickCancel').addEventListener('click', closeNick);
$('#nickForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { const j = await api('/me', { method: 'PUT', body: { name: $('#nickIn').value } }); me = j.user; closeNick(); renderMe(); refreshAll(); }
  catch (err) { $('#nickErr').textContent = err.message; }
});

/* ===== thống kê của tôi ===== */
async function loadMine() { if (!me) { myAtt = []; return; } try { myAtt = (await api('/me/attempts')).attempts; } catch {} }
function tenseStats(list) { const st = {}; for (const r of list) for (const k in r.byTense) { if (!TM[k]) continue; st[k] = st[k] || [0, 0]; st[k][0] += r.byTense[k][0]; st[k][1] += r.byTense[k][1]; } return st; }

/* ===== ngành / môn / chủ đề đang học ===== */
// sc.s = môn (null = Tiếng Anh như trước), sc.p = phần bài ('' = mọi phần, null = chưa chọn → phần mặc định),
// sc.t = chủ đề ('' = mọi chủ đề), sc.b = lô AI {id, note} đang ôn (bỏ qua môn/phần/chủ đề).
const TENSE_PART = '12 thì', DEFAULT_PART = 'Chung';
let SUBJ = { tree: [], english_id: null };
const sc = Object.assign({ s: null, p: null, t: '', b: null }, LS.get('bn_scope', {}));
const saveScope = () => LS.set('bn_scope', sc);
const subList = () => SUBJ.tree.flatMap((n) => n.subjects.map((s) => ({ ...s, branch: n.name })));
const subOf = (id) => subList().find((s) => s.id === id) || null;
const curSubj = () => sc.s || SUBJ.english_id;
const eqi = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
// Bản đồ 12 thì và lý thuyết thì chỉ hiện ở phần "12 thì" của môn Tiếng Anh.
const isEn = () => !sc.b && (!sc.s || sc.s === SUBJ.english_id) && (sc.p == null || sc.p === TENSE_PART);
const partsOf = (id) => { const s = subOf(id); return s && s.parts ? s.parts : []; };
// Môn có chia phần thật (không chỉ một phần "Chung") thì mới hiện ô chọn phần.
const hasParts = (id) => { const ps = partsOf(id); return ps.length > 1 || (ps.length === 1 && ps[0].name !== DEFAULT_PART); };
// Giữ phần đang chọn nếu còn; không thì: môn một phần → phần đó, Tiếng Anh → 12 thì, còn lại → mọi phần.
function fixPart() {
  if (sc.b || !SUBJ.tree.length) return;
  const ps = partsOf(curSubj());
  if (sc.p && ps.some((x) => eqi(x.name, sc.p))) { sc.p = ps.find((x) => eqi(x.name, sc.p)).name; return; }
  if (sc.p === '' && ps.length > 1) return;
  sc.p = ps.length === 1 ? ps[0].name : curSubj() === SUBJ.english_id && ps.some((x) => x.name === TENSE_PART) ? TENSE_PART : '';
}
// Phần chứa một chủ đề của môn (để nhảy tới chủ đề từ bảng xếp hạng).
// "Phần › chủ đề" để hiển thị; phần mặc định "Chung" thì chỉ ghi chủ đề.
const ptl = (part, topic) => [part !== DEFAULT_PART && part, topic].filter(Boolean).join(' › ');
const partOfTopic = (sid, t) => { const x = (subOf(sid)?.topics || []).find((y) => eqi(y.name, t)); return x ? x.part : null; };
const subjName = (id) => { const s = subOf(id); return s ? s.name : id === SUBJ.english_id || !id ? 'Tiếng Anh' : 'Môn #' + id; };
const subjOpts = (sel) => SUBJ.tree.filter((n) => n.subjects.length).map((n) => `<optgroup label="${esc(n.name)}">${n.subjects.map((s) => `<option value="${s.id}" ${s.id === sel ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</optgroup>`).join('');
const scopeLabel = () => (sc.b ? `lô AI “${sc.b.note}”` : subjName(curSubj()) + (hasParts(curSubj()) ? ' · ' + (sc.p || 'mọi phần') : '') + ' · ' + (sc.t || 'mọi chủ đề'));
// withTopic=false cho flashcard: tải cả phần rồi lọc chủ đề ở trình duyệt.
const scopeQS = (withTopic) => {
  const p = new URLSearchParams();
  if (sc.b) p.set('batch_id', sc.b.id);
  else { if (curSubj()) p.set('subject_id', curSubj()); if (sc.p) p.set('part', sc.p); if (withTopic && sc.t) p.set('topic', sc.t); }
  return p.toString();
};
async function loadSubjects() {
  try { SUBJ = await api('/subjects'); } catch { return; }
  if (sc.s && !subOf(sc.s)) { sc.s = null; sc.p = null; sc.t = ''; }
  fixPart(); saveScope();
}
let scTopics = [];
function renderScope() {
  // Ẩn khi đang làm dở một bài để không đổi môn giữa chừng.
  const show = (view === 'flashcard' || (view === 'lam-bai' && !(run && !run.done))) && SUBJ.tree.length > 0;
  $('#scopeBand').hidden = !show; if (!show) return;
  if (sc.b) { $('#scopeBar').innerHTML = `<div class="lot">Đang ôn lô AI: ${esc(sc.b.note)} <button class="btn" type="button" data-unlot>Thoát lô, chọn môn</button></div>`; return; }
  const s = subOf(curSubj()), ps = partsOf(curSubj()), pc = sc.p ? ps.find((x) => eqi(x.name, sc.p)) : null;
  const n = (x) => `${x.questions} câu, ${x.flashcards} thẻ`;
  scTopics = pc ? pc.topics : s ? s.topics : [];
  const many = !pc && hasParts(curSubj()); // mọi phần: ghi tên phần trước chủ đề
  $('#scopeBar').innerHTML = `<label>Môn <select id="scS">${subjOpts(curSubj())}</select></label>
   ${hasParts(curSubj()) ? `<label>Phần <select id="scP">${ps.length > 1 ? `<option value="">Mọi phần${s ? ' · ' + n(s) : ''}</option>` : ''}${ps.map((x) => `<option value="${esc(x.name)}" ${pc === x ? 'selected' : ''}>${esc(x.name)} · ${n(x)}</option>`).join('')}</select></label>` : ''}
   <label>Chủ đề <select id="scT"><option value="">Mọi chủ đề${pc ? ' · ' + n(pc) : s ? ' · ' + n(s) : ''}</option>${scTopics.map((t, i) => `<option value="${i}" ${eqi(t.name, sc.t) ? 'selected' : ''}>${many ? esc(t.part) + ' › ' : ''}${esc(t.name)} · ${n(t)}</option>`).join('')}</select></label>`;
}
$('#scopeBar').addEventListener('change', (e) => {
  if (e.target.id === 'scS') { sc.s = +e.target.value || null; sc.p = null; sc.t = ''; fixPart(); }
  else if (e.target.id === 'scP') { sc.p = e.target.value; sc.t = ''; }
  else if (e.target.id === 'scT') { const t = scTopics[+e.target.value]; sc.t = t && e.target.value !== '' ? t.name : ''; if (t && sc.t && !sc.p) sc.p = t.part; }
  else return;
  scopeChanged();
});
$('#scopeBar').addEventListener('click', (e) => { if (e.target.closest('[data-unlot]')) { sc.b = null; fixPart(); scopeChanged(); } });
function scopeChanged() {
  saveScope(); renderScope(); fl.i = 0; fl.lv = 0; run = view === 'lam-bai' ? null : run;
  loadCards(); loadStats(); renderGrid();
}

/* ===== bản đồ 12 thì (chỉ ở môn Tiếng Anh) ===== */
function renderGrid() {
  $('#gridBand').hidden = !isEn(); if (!isEn()) return;
  const st = tenseStats(myAtt);
  let h = '<div></div>' + COLS.map((c) => `<div class="gh">${c}</div>`).join('');
  for (let r = 0; r < 3; r++) {
    h += `<div class="rh">${ROWS[r]}</div>`;
    for (let c = 0; c < 4; c++) {
      const t = T.find((x) => x.r === r && x.c === c); const s = st[t.id]; const p = s && s[1] ? Math.round((s[0] / s[1]) * 100) : null;
      const cls = p === null ? '' : p < 50 ? 'lo' : p >= 80 ? 'hi' : '';
      h += `<button class="cell ${cls}" type="button" data-t="${t.id}" aria-pressed="${sc.t === t.vi}"><span class="vi">${t.vi}</span><span class="en">${t.en} · ${LV[t.lv]}</span><code>${esc(t.sh)}</code><span class="m"><span class="bar"><i style="width:${p ?? 0}%"></i></span>${p === null ? (me ? 'chưa làm' : 'đăng nhập để theo dõi') : p + '% đúng'}</span></button>`;
    }
  }
  $('#grid12').innerHTML = h;
}
$('#grid12').addEventListener('click', (e) => {
  const b = e.target.closest('.cell'); if (!b) return; const vi = TM[b.dataset.t].vi;
  sc.t = sc.t === vi ? '' : vi; fl.lv = 0; fl.i = 0; saveScope(); renderScope(); buildDeck(); renderGrid(); loadStats();
});

/* ===== FLASHCARD ===== */
// Thẻ lấy từ API (quản trị và Claude sửa được); thẻ 12 thì khi chưa tải được thì sinh từ tenses.js — cùng dạng với API.
// Chữ trong thẻ là chữ thường: escape trước, rồi [[…]] → in đậm; ___ ở thẻ điền chỗ trống → gạch chân đỏ.
const CK = { qa: 'Hỏi – đáp', cloze: 'Điền chỗ trống', f: 'Công thức', u: 'Trường hợp dùng — đoán thì', s: 'Dấu hiệu nhận biết', x: 'Thẻ ôn tập' };
const rich = (s) => hl(esc(s));
const gapify = (h) => h.replace(/_{3,}/g, '<span class="gap">&emsp;</span>');
function localCards() {
  const out = [];
  for (const t of T) {
    out.push({ code: t.id + '-f', tense: t.id, kind: 'f', front: `Công thức thì [[${t.vi}]] (${t.en}) ở 3 thể khẳng định, phủ định, nghi vấn?`, back: t.f.join('\n') });
    t.u.forEach((u, i) => out.push({ code: t.id + '-u' + i, tense: t.id, kind: 'u', front: u[1], back: `Trường hợp ${i + 1}: ${u[0]}\n${u[1]}\n${u[2]}` }));
    out.push({ code: t.id + '-s', tense: t.id, kind: 's', front: `Dấu hiệu nhận biết thì [[${t.vi}]]?`, back: `${t.s}\n${t.n}` });
  }
  return out;
}
function toCard(c) {
  const t = TM[c.tense], lines = String(c.back).split('\n').filter((x) => x.trim());
  const base = { id: c.code || 'c' + c.id, dbId: c.id || null, t: t ? c.tense : null, topic: c.topic || (t ? t.vi : ''), plain: String(c.front).replace(/\[\[|\]\]/g, '') };
  if (t && 'fusx'.includes(c.kind)) {
    const back = c.kind === 'f' ? lines.map((l) => `<span class="fml">${rich(l)}</span>`).join('')
      : lines.map((l, i) => `<p${i && c.kind === 'u' && i === lines.length - 1 ? ' class="muted"' : i && c.kind === 's' ? ' class="small"' : ''}>${rich(l)}</p>`).join('');
    return { ...base, lv: t.lv, kind: CK[c.kind],
      front: c.kind === 'u' ? `“${rich(c.front)}”<div class="small muted" style="font-weight:400;margin-top:14px">Câu này dùng thì gì, trong trường hợp nào?</div>` : rich(c.front),
      back: `<h4>${t.vi}</h4>${back}` };
  }
  return { ...base, lv: c.level || (t ? t.lv : 0), kind: CK[c.kind] || CK.qa,
    front: c.kind === 'cloze' ? gapify(rich(c.front)) : rich(c.front),
    back: `${base.topic ? `<h4>${esc(base.topic)}</h4>` : ''}${lines.map((l) => `<p>${rich(l)}</p>`).join('')}` };
}
let CARDS = !sc.s && isEn() ? localCards().map(toCard) : [];
async function loadCards() {
  const q = scopeQS(false);
  try { CARDS = (await api('/flashcards' + (q ? '?' + q : ''))).cards.map(toCard); }
  catch { if (isEn()) CARDS = localCards().map(toCard); }
  buildDeck();
}
const fl = { lv: 0, only: false, i: 0, order: null, deck: [] };
$('#flLv').innerHTML = ['Tất cả', 'Dễ', 'Trung bình', 'Khó'].map((x, i) => `<button class="chip" type="button" data-l="${i}" aria-pressed="${i === 0}">${x}</button>`).join('');
const inGroup = (c) => (sc.b || !sc.t || c.topic.toLowerCase() === sc.t.toLowerCase()) && (fl.lv === 0 || c.lv === fl.lv);
function buildDeck() {
  let d = CARDS.filter(inGroup); if (fl.only) d = d.filter((c) => !known.has(c.id));
  if (fl.order) { const o = fl.order; d.sort((a, b) => (o.get(a.id) ?? 0) - (o.get(b.id) ?? 0)); }
  fl.deck = d; if (fl.i >= d.length) fl.i = 0; renderFlash();
}
function renderFlash() {
  $('#flLv').hidden = !CARDS.some((c) => c.lv);
  $('#flLv').querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.l === fl.lv))); $('#flOnly').checked = fl.only;
  $('#fc').classList.remove('flip'); const c = fl.deck[fl.i];
  const allIn = CARDS.filter(inGroup); const k = allIn.filter((x) => known.has(x.id)).length; $('#flProg').style.width = (allIn.length ? (k / allIn.length) * 100 : 0) + '%';
  if (!c) {
    $('#fFront').innerHTML = `<div class="ftxt">${allIn.length ? 'Bạn đã thuộc hết thẻ trong nhóm này. Bỏ chọn “Chỉ thẻ chưa thuộc” để ôn lại.' : 'Chưa có thẻ nào ở đây. Nhờ Claude tạo thêm (xem trang AI mới tạo) hoặc chọn chủ đề khác.'}</div>`;
    $('#fBack').innerHTML = ''; $('#flCount').textContent = `Đã thuộc ${k}/${allIn.length} thẻ`; $('#flKnow').disabled = true; $('#flReport').hidden = true; renderSide(null); return;
  }
  $('#flKnow').disabled = false; $('#flReport').hidden = !c.dbId;
  $('#fFront').innerHTML = `<div class="kind">${c.kind}${c.lv ? ' · ' + LV[c.lv] : ''}${!isEn() && c.topic ? ' · ' + esc(c.topic) : ''}</div><div class="ftxt">${c.front}</div><div class="small muted">Bấm vào thẻ để lật</div>`;
  $('#fBack').innerHTML = `<div class="kind">Đáp án</div><div class="btxt">${c.back}</div>`;
  $('#flKnow').setAttribute('aria-pressed', String(known.has(c.id))); $('#flKnow').textContent = known.has(c.id) ? '✓ Đã thuộc' : 'Đánh dấu đã thuộc';
  $('#flCount').textContent = `Thẻ ${fl.i + 1}/${fl.deck.length} · Đã thuộc ${k}/${allIn.length} thẻ trong nhóm này`;
  renderSide(c);
}
// Cột bên cạnh thẻ: lý thuyết thì (tiếng Anh) hoặc danh sách chủ đề của môn/lô.
function renderSide(c) {
  const tid = c && c.t ? c.t : isEn() ? (T.find((x) => x.vi === sc.t) || T[0]).id : null;
  if (tid && isEn()) return renderRef(tid);
  const by = {}; CARDS.forEach((x) => { const k = x.topic || 'Khác'; by[k] = by[k] || [0, 0]; by[k][1]++; if (known.has(x.id)) by[k][0]++; });
  $('#flRef').innerHTML = `<h3>${esc(sc.b ? sc.b.note : subjName(curSubj()) + (sc.p && hasParts(curSubj()) ? ' · ' + sc.p : ''))}</h3><p class="en">${CARDS.length} thẻ${sc.b ? '' : ' · bấm một chủ đề để chỉ ôn chủ đề đó'}</p>
   <ul class="weak" style="padding-left:20px">${Object.entries(by).map(([k, v]) => `<li>${sc.b ? esc(k) : `<a href="#flashcard" data-topic="${esc(k)}"${k.toLowerCase() === sc.t.toLowerCase() ? ' aria-current="true"' : ''}>${esc(k)}</a>`} — đã thuộc ${v[0]}/${v[1]}</li>`).join('') || '<li class="muted">Chưa có thẻ.</li>'}</ul>
   ${sc.t && !sc.b ? '<button class="btn" type="button" data-topic="">Ôn mọi chủ đề</button>' : ''}`;
}
$('#flRef').addEventListener('click', (e) => { const a = e.target.closest('[data-topic]'); if (!a) return; e.preventDefault(); sc.t = a.dataset.topic; fl.i = 0; saveScope(); renderScope(); buildDeck(); loadStats(); });
function renderRef(id) {
  const t = TM[id];
  $('#flRef').innerHTML = `<h3>${t.vi}</h3><p class="en">${t.en} · mức ${LV[t.lv]}</p>
  <div class="small muted">Công thức</div>${t.f.map((x) => `<span class="fml" style="background:var(--paper)">${esc(x)}</span>`).join('')}
  <div class="small muted" style="margin-top:14px">Các trường hợp dùng</div><ol>${t.u.map((u) => `<li>${u[0]}<span class="ex">${hl(u[1])}</span><em>${u[2]}</em></li>`).join('')}</ol>
  <div class="small muted">Dấu hiệu nhận biết</div><p style="margin:4px 0">${t.s}</p><div class="note"><b>Lưu ý:</b> ${t.n}</div>`;
}
$('#flLv').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (!b) return; fl.lv = +b.dataset.l; fl.i = 0; buildDeck(); });
$('#flOnly').addEventListener('change', (e) => { fl.only = e.target.checked; fl.i = 0; buildDeck(); });
$('#flShuf').addEventListener('click', () => { const o = new Map(); CARDS.forEach((c) => o.set(c.id, Math.random())); fl.order = o; fl.i = 0; buildDeck(); });
const flip = () => $('#fc').classList.toggle('flip');
$('#fc').addEventListener('click', flip); $('#flFlip').addEventListener('click', flip);
const move = (d) => { if (!fl.deck.length) return; fl.i = (fl.i + d + fl.deck.length) % fl.deck.length; renderFlash(); };
$('#flPrev').addEventListener('click', () => move(-1)); $('#flNext').addEventListener('click', () => move(1));
function toggleKnow() { const c = fl.deck[fl.i]; if (!c) return; known.has(c.id) ? known.delete(c.id) : known.add(c.id); LS.set('bn_known', [...known]); if (fl.only && known.has(c.id)) buildDeck(); else renderFlash(); }
$('#flKnow').addEventListener('click', toggleKnow);
$('#flReport').addEventListener('click', () => { const c = fl.deck[fl.i]; if (c && c.dbId) openReport('flashcard', c.dbId, `Thẻ “${c.plain}”`); });
document.addEventListener('keydown', (e) => {
  if (view !== 'flashcard' || e.target.closest('input,select,textarea') || anyOv()) return;
  if (e.key === 'ArrowRight') move(1); else if (e.key === 'ArrowLeft') move(-1); else if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); flip(); } else if (e.key === 'k' || e.key === 'K') toggleKnow();
});

/* ===== LÀM BÀI ===== */
const shuffle = (a) => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const setup = { m: 'quiz', l: 1, n: 20 }; let run = null, busy = false;
const LDESC = {
  quiz: ['Trộn cả Dễ, Trung bình và Khó.', 'Thì đơn & tiếp diễn, dấu hiệu nhận biết rõ ràng.', 'Các thì hoàn thành, phân biệt hai thì trong một câu.', 'Hoàn thành tiếp diễn, tương lai hoàn thành, đảo ngữ, câu ước, động từ trạng thái.'],
  essay: ['Trộn cả Dễ, Trung bình và Khó.', 'Chia động từ cơ bản, sửa lỗi đơn giản, đổi sang phủ định/câu hỏi.', 'Chia hai động từ trong câu, viết lại câu với since/for/the first time.', 'Tương lai hoàn thành (tiếp diễn), đảo ngữ, câu điều kiện loại 3, viết lại câu khó.'],
  any: ['Trộn cả Dễ, Trung bình và Khó.', 'Nhớ kiến thức cơ bản, định nghĩa, thuật ngữ.', 'Hiểu và phân biệt các khái niệm gần nhau.', 'Vận dụng, câu nhiều bước, chi tiết dễ nhầm.'],
};
const MDESC = {
  en: { quiz: 'Chọn 1 trong 4 đáp án, có giải thích ngay sau mỗi câu.', essay: 'Chia động từ, viết lại câu, tìm và sửa lỗi sai — máy tự chấm.', mix: 'Đề 20 câu trộn cả 3 mức (7 Dễ, 7 Trung bình, 6 Khó), gồm 12 trắc nghiệm và 8 tự luận.' },
  any: { quiz: 'Chọn 1 trong 4 đáp án, có giải thích ngay sau mỗi câu.', essay: 'Gõ từ hoặc cụm từ vào chỗ trống — máy tự chấm.', mix: 'Đề tới 20 câu trộn 3 mức, cả trắc nghiệm và điền chỗ trống.' },
  lot: { quiz: 'Các câu trắc nghiệm trong lô.', essay: 'Các câu điền chỗ trống trong lô.', mix: 'Mọi câu trong lô (tối đa 20), trộn thứ tự.' },
};
const MNAME = (m) => (m === 'essay' && !isEn() ? 'Điền chỗ trống' : MODE[m]);
const statN = (kind, l) => stats.filter((s) => s.kind === kind && (!l || s.level === l)).reduce((a, s) => a + s.n, 0);
const sameScope = (x) => !sc.b && x.subjectId === curSubj();
function lastScore(m, l) { const r = myAtt.filter((x) => x.mode === m && x.level === l && sameScope(x)); return r.length ? r[r.length - 1].pct : null; }
const box = () => $('#testBox');
function renderSetup(err) {
  renderScope();
  const s = setup, mix = s.m === 'mix', md = sc.b ? MDESC.lot : isEn() ? MDESC.en : MDESC.any, ld = isEn() ? LDESC[s.m] || LDESC.any : LDESC.any;
  if (sc.b && !mix) s.l = 0;
  const ls = lastScore(s.m, mix ? 0 : s.l);
  box().innerHTML = `<h2>Làm bài</h2>
  <p class="muted" style="margin:6px 0 0">Phạm vi: <b>${esc(scopeLabel())}</b>${SUBJ.tree.length ? ' — đổi ở thanh phía trên.' : ''}</p>
  ${me ? '' : '<p class="save" style="margin-top:12px"><b>Bạn chưa đăng nhập.</b> Vẫn làm bài được, nhưng điểm sẽ không được lưu và không lên bảng xếp hạng. Bấm “Đăng nhập bằng Google” ở trên.</p>'}
  <div class="step">Bước 1 · Chọn phần</div>
  <div class="picks" id="pickM">${['quiz', 'essay', 'mix'].map((m) => `<button class="lvc" type="button" data-m="${m}" aria-pressed="${s.m === m}"><b>${MNAME(m)}</b><span>${md[m]}</span><small>${m === 'mix' ? statN('mcq') + statN('essay') : statN(m === 'quiz' ? 'mcq' : 'essay')} câu</small></button>`).join('')}</div>
  ${mix || sc.b ? '' : `<div class="step">Bước 2 · Chọn mức độ</div>
  <div class="picks four" id="pickL">${[1, 2, 3, 0].map((l) => { const p = lastScore(s.m, l); return `<button class="lvc" type="button" data-l="${l}" aria-pressed="${s.l === l}"><b>${LV[l]}</b><span>${ld[l]}</span><small>${statN(s.m === 'quiz' ? 'mcq' : 'essay', l)} câu${p !== null ? ' · lần trước ' + p + '%' : ''}</small></button>`; }).join('')}</div>`}
  <div class="step">${mix || sc.b ? 'Bước 2' : 'Bước 3'} · Bắt đầu</div>
  <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:10px">
  ${mix ? `<span class="muted">${sc.b ? 'Tối đa 20 câu trong lô' : 'Tối đa 20 câu'}, ưu tiên câu bạn chưa gặp</span>` : `<label for="cnt" class="muted">Số câu</label><select id="cnt">${[10, 15, 20].map((x) => `<option value="${x}" ${x === s.n ? 'selected' : ''}>${x} câu</option>`).join('')}</select>`}
  <button class="btn pri" type="button" data-go ${busy ? 'disabled' : ''}>${busy ? 'Đang lấy đề…' : 'Bắt đầu làm bài'}</button>${ls !== null ? `<span class="small muted">Lần trước: ${ls}%</span>` : ''}</div>
  ${err ? `<p class="msg err" style="margin-top:12px">${esc(err)}</p>` : ''}
  <p class="small muted" style="margin:14px 0 0">Mỗi lượt lấy câu bạn chưa gặp trước, rồi đến câu đã lâu chưa làm, và xáo thứ tự câu lẫn đáp án.</p>`;
  box().querySelector('#pickM').addEventListener('click', (e) => { const b = e.target.closest('.lvc'); if (!b) return; s.m = b.dataset.m; renderSetup(); });
  box().querySelector('#pickL')?.addEventListener('click', (e) => { const b = e.target.closest('.lvc'); if (!b) return; s.l = +b.dataset.l; renderSetup(); });
  box().querySelector('#cnt')?.addEventListener('change', (e) => { s.n = +e.target.value; });
  box().querySelector('[data-go]').addEventListener('click', start);
}
function toItem(q) {
  const d = q.data, base = { id: q.id, l: q.level, t: q.tense, topic: q.topic || '', e: d.explain || '' };
  if (q.kind === 'mcq') { const o = shuffle(d.options.map((x, i) => ({ x, i }))); return { ...base, kind: 'm', q: d.q, o: o.map((z) => z.x), oi: o.map((z) => z.i), a: o.findIndex((z) => z.i === d.answer) }; }
  return { ...base, kind: 'e', k: d.k, q: d.q, a: d.a, p: d.p, hint: d.hint || '', loose: !!d.loose };
}
const tagOf = (q) => q.topic || (TM[q.t] ? TM[q.t].vi : '');
async function start() {
  if (busy) return; busy = true; renderSetup();
  const s = setup;
  const body = { mode: s.m, level: s.m === 'mix' ? 0 : s.l, n: s.n, avoid: me ? undefined : guestSeen };
  if (sc.b) body.batch_id = sc.b.id; else { body.subject_id = curSubj() || undefined; body.part = sc.p || undefined; body.topic = sc.t || undefined; }
  try {
    const j = await api('/tests', { method: 'POST', body });
    if (!me) { guestSeen = [...guestSeen.filter((id) => !j.items.some((q) => q.id === id)), ...j.items.map((q) => q.id)].slice(-1000); LS.set('bn_guest_seen', guestSeen); }
    run = { m: s.m, l: body.level, items: j.items.map(toItem), i: 0, res: [], t0: Date.now(), done: false, subject_id: sc.b ? null : curSubj(), part: sc.b ? null : sc.p || null, topic: sc.b ? null : sc.t || null, label: scopeLabel() };
    busy = false; renderScope(); renderRun(); box().scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { busy = false; renderSetup(err.message); }
}
function head() {
  const n = run.items.length, ok = run.res.filter((r) => r && r.ok).length, q = run.items[run.i];
  return `<div class="qhead"><span>${MNAME(run.m)} · Câu ${run.i + 1}/${n} · ${LV[q.l]}${run.m === 'mix' ? ' · ' + (q.kind === 'm' ? 'Trắc nghiệm' : 'Tự luận') : ''}</span><span>Đúng ${ok}/${run.res.filter(Boolean).length}</span></div><div class="qbar"><i style="width:${(run.i / n) * 100}%"></i></div>`;
}
function renderRun() { if (run.done) return renderEnd(); (run.items[run.i].kind === 'm' ? renderQ : renderE)(); }
const nextBtn = () => `<div class="actions"><button class="btn pri" type="button" data-next>${run.i + 1 < run.items.length ? 'Câu tiếp theo →' : 'Xem kết quả'}</button><button class="btn" type="button" data-quit>Dừng bài</button></div>`;
const REPORT_BTN = '<div><button class="linkbtn" type="button" data-report>Báo lỗi câu này</button></div>';
const tagHTML = (q) => (tagOf(q) ? `<span class="tg">${esc(tagOf(q))}</span>` : '');
function bindNext(el) { el.querySelector('[data-report]')?.addEventListener('click', () => { const q = run.items[run.i]; openReport('question', q.id, `Câu #${q.id}: ${q.q}`); }); const nx = el.querySelector('[data-next]'); if (nx) { nx.addEventListener('click', next); nx.focus({ preventScroll: true }); } el.querySelector('[data-quit]')?.addEventListener('click', quit); }
function quit() { const done = run.res.filter(Boolean).length; if (done && !run.done) { run.items = run.items.slice(0, done); run.res = run.res.slice(0, done); finish(); } else { run = null; renderSetup(); } }
function renderQ() {
  const q = run.items[run.i], r = run.res[run.i]; const el = box();
  el.innerHTML = head() + `<p class="qtext">${esc(q.q).replace(/_{3,}/g, '<u>&emsp;&emsp;&emsp;</u>')}</p><div class="opts">${q.o.map((o, i) => { let c = ''; if (r) { if (i === q.a) c = 'good'; else if (i === r.pick) c = 'bad'; } return `<button class="opt ${c}" type="button" data-i="${i}" ${r ? 'disabled' : ''}><span class="k">${'ABCD'[i]}</span>${esc(o)}</button>`; }).join('')}</div>
  ${r ? `<div class="fb ${r.ok ? '' : 'no'}"><b>${r.ok ? 'Chính xác!' : 'Chưa đúng — đáp án: ' + esc(q.o[q.a])}</b>${tagHTML(q)}${esc(q.e)}${REPORT_BTN}</div>${nextBtn()}` : `<p class="small muted" style="margin-top:14px">Phím tắt: 1–4 hoặc A–D để chọn.</p><div class="actions"><button class="btn" type="button" data-quit>Dừng bài</button></div>`}`;
  el.querySelectorAll('.opt').forEach((b) => b.addEventListener('click', () => pickQ(+b.dataset.i))); bindNext(el);
}
function pickQ(i) { if (run.res[run.i]) return; const q = run.items[run.i]; run.res[run.i] = { ok: i === q.a, pick: i }; renderQ(); }
function next() { run.i++; if (run.i >= run.items.length) finish(); else renderRun(); }
const KL = { v: 'Chia động từ trong ngoặc', r: 'Viết lại câu sao cho nghĩa không đổi', f: 'Tìm lỗi sai và gõ lại phần đã sửa', b: 'Điền vào chỗ trống' };
const blanky = (k) => k === 'v' || k === 'b';
const ansText = (q) => (blanky(q.k) ? q.a.map((x) => x[0]).join(' / ') : q.a[0]);
function renderE() {
  const q = run.items[run.i], r = run.res[run.i]; const el = box(); let body = ''; const ro = (i) => (r ? `value="${esc(r.given[i])}" readonly` : '');
  const attrs = 'autocomplete="off" autocapitalize="off" spellcheck="false"';
  if (blanky(q.k)) { let bi = 0; body = `<p class="esq">${esc(q.q).replace(/_{3,}/g, () => { const i = bi++; const st = r ? (r.parts[i] ? 'good' : 'bad') : ''; return `<input class="inp ${st}" data-b="${i}" ${attrs} aria-label="Chỗ trống ${i + 1}" ${ro(i)}>`; })}</p>${q.hint ? `<p class="small muted" style="margin:0 0 8px">Gợi ý: ${esc(q.hint)}</p>` : ''}`; }
  else if (q.k === 'r') body = `<p class="orig">${esc(q.q)}</p><div class="rw"><span class="pre">${esc(q.p)}</span><input class="inp ${r ? (r.ok ? 'good' : 'bad') : ''}" data-b="0" ${attrs} aria-label="Viết tiếp câu" ${ro(0)}></div>`;
  else body = `<p class="orig">${esc(q.q)}</p><input class="inp wide ${r ? (r.ok ? 'good' : 'bad') : ''}" data-b="0" ${attrs} placeholder="Gõ từ/cụm từ đúng hoặc cả câu đã sửa" aria-label="Phần đã sửa" ${ro(0)}>`;
  el.innerHTML = head() + `<div class="small" style="color:var(--red);font-weight:600;margin-bottom:8px">${KL[q.k] || KL.b}</div>${body}
  ${r ? `<div class="fb ${r.ok ? '' : 'no'}"><b>${r.ok ? 'Chính xác!' : 'Chưa đúng — đáp án: ' + esc(ansText(q))}</b>${tagHTML(q)}${esc(q.e)}${REPORT_BTN}</div>${nextBtn()}`
    : `<div class="actions"><button class="btn pri" type="button" data-check>Kiểm tra</button><button class="btn" type="button" data-skip>Bỏ qua câu này</button><button class="btn" type="button" data-quit>Dừng bài</button></div><p class="small muted">Nhấn Enter để kiểm tra.</p>`}`;
  const ins = [...el.querySelectorAll('input[data-b]')];
  if (!r) {
    ins[0]?.focus({ preventScroll: true });
    ins.forEach((inp, i) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (i < ins.length - 1 && !ins[i + 1].value) ins[i + 1].focus(); else checkE(); } }));
    el.querySelector('[data-check]').addEventListener('click', () => checkE()); el.querySelector('[data-skip]').addEventListener('click', () => checkE(true)); el.querySelector('[data-quit]').addEventListener('click', quit);
  } else bindNext(el);
}
function checkE(skip) {
  const q = run.items[run.i]; const ins = [...box().querySelectorAll('input[data-b]')]; const given = ins.map((x) => (skip === true ? '' : x.value.trim()));
  let parts;
  if (q.k === 'b') parts = given.map((g, i) => !!g && fillOk(g, q.a[i] || [], q.loose));
  else if (q.k === 'v') parts = given.map((g, i) => !!g && same(g, q.a[i]));
  else if (q.k === 'r') { const g = given[0]; parts = [!!g && (same(q.p + ' ' + g, q.a) || same(g, q.a))]; }
  else parts = [!!given[0] && same(given[0], q.a)];
  run.res[run.i] = { ok: parts.every(Boolean), parts, given }; renderE();
}
document.addEventListener('keydown', (e) => {
  if (view !== 'lam-bai' || !run || run.done || e.target.closest('input,select,textarea') || anyOv()) return;
  const q = run.items[run.i]; if (!q || q.kind !== 'm' || run.res[run.i]) return;
  const k = e.key.toUpperCase(); let i = '1234'.indexOf(k); if (i < 0) i = 'ABCD'.indexOf(k); if (i >= 0 && k.length === 1) pickQ(i);
});
async function finish() {
  run.done = true;
  const w = {}; run.items.forEach((q, i) => { const r = run.res[i], k = tagOf(q) || 'Khác'; w[k] = w[k] || [0, 0]; w[k][1]++; if (r && r.ok) w[k][0]++; });
  const s = run.res.filter((r) => r && r.ok).length, n = run.items.length;
  run.rec = { mode: run.m, level: run.l, score: s, total: n, pct: Math.round((s / n) * 100), duration: Math.round((Date.now() - run.t0) / 1000), byTopic: w, at: Date.now() };
  run.saved = me ? null : false; const r0 = run; renderEnd();
  if (me) {
    // answer: chỉ số phương án gốc đã chọn (trắc nghiệm) hoặc các chữ đã điền — để xem lại lượt làm sau này.
    const items = r0.items.map((q, i) => { const r = r0.res[i]; return { id: q.id, ok: !!(r && r.ok), answer: !r ? null : q.kind === 'm' ? q.oi[r.pick] : r.given }; });
    try { await api('/attempts', { method: 'POST', body: { mode: r0.m, level: r0.l, duration: r0.rec.duration, subject_id: r0.subject_id || undefined, part: r0.part || undefined, topic: r0.topic || undefined, items } }); r0.saved = true; await loadMine(); }
    catch (err) { r0.saved = false; r0.err = err.message; }
    if (run === r0) renderSave(); renderGrid();
  }
}
const fmtT = (d) => { const m = Math.floor(d / 60), s = d % 60; return m ? `${m} phút ${s}s` : `${s}s`; };
function renderSave() {
  const el = box().querySelector('.save'); if (!el) return;
  if (run.saved === null) el.textContent = 'Đang lưu kết quả…';
  else if (run.saved) el.innerHTML = '<b style="color:var(--ok)">Đã lưu kết quả.</b> Xem lại lượt này và tiến bộ của bạn ở trang Bảng xếp hạng.';
  else if (!me) el.innerHTML = '<b>Điểm chưa được lưu vì bạn chưa đăng nhập.</b> Đăng nhập Gmail ở đầu trang rồi làm lượt mới để có tên trên bảng xếp hạng.';
  else el.innerHTML = `<b style="color:var(--red)">Chưa lưu được:</b> ${esc(run.err || '')}`;
}
function renderEnd() {
  renderScope();
  const R = run.rec, el = box(); const wrong = run.items.map((q, i) => ({ q, r: run.res[i] })).filter((x) => x.r && !x.r.ok);
  const prev = myAtt.filter((x) => x.mode === R.mode && x.level === R.level && x.subjectId === run.subject_id && x.at < R.at - 1000); const pv = prev.length ? prev[prev.length - 1].pct : null;
  const byL = {}; run.items.forEach((q, i) => { const r = run.res[i]; byL[q.l] = byL[q.l] || [0, 0]; byL[q.l][1]++; if (r && r.ok) byL[q.l][0]++; });
  el.innerHTML = `<h2>Kết quả ${MNAME(R.mode).toLowerCase()}${R.mode === 'mix' || !R.level ? '' : ' · mức ' + LV[R.level]}</h2>
  <p class="muted" style="margin:6px 0 0">${esc(run.label)}</p>
  <div class="score"><span class="big">${R.score}/${R.total}</span><span><b style="font-size:24px">${R.pct}%</b> · ${fmtT(R.duration)}${pv !== null ? ` · lần trước ${pv}% (${R.pct - pv >= 0 ? '+' : ''}${R.pct - pv})` : ''}</span></div>
  <div class="two">
   <table class="stack"><thead><tr><th>Chủ đề</th><th class="n">Đúng</th><th class="n">Tỉ lệ</th></tr></thead><tbody>${Object.entries(R.byTopic).sort((a, b) => a[1][0] / a[1][1] - b[1][0] / b[1][1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${v[0]}/${v[1]}</td><td class="n">${Math.round((v[0] / v[1]) * 100)}%</td></tr>`).join('')}</tbody></table>
   ${R.mode === 'mix' || !R.level ? `<table class="stack"><thead><tr><th>Mức</th><th class="n">Đúng</th><th class="n">Tỉ lệ</th></tr></thead><tbody>${[1, 2, 3].filter((l) => byL[l]).map((l) => `<tr><td>${LV[l]}</td><td class="n">${byL[l][0]}/${byL[l][1]}</td><td class="n">${Math.round((byL[l][0] / byL[l][1]) * 100)}%</td></tr>`).join('')}</tbody></table>` : '<div></div>'}
  </div>
  <p class="save"></p>
  ${wrong.length ? `<h3 style="margin:22px 0 10px">Xem lại câu sai</h3><ol class="rev">${wrong.map(({ q, r }) => (q.kind === 'm'
    ? `<li>${esc(q.q)}<br><span class="y">${esc(q.o[r.pick])}</span> → <span class="c">${esc(q.o[q.a])}</span><br><span class="small muted">${esc(q.e)}</span></li>`
    : `<li>${esc(q.q)}${q.p ? ` <span class="muted">→ ${esc(q.p)} …</span>` : ''}<br>${r.given.some(Boolean) ? `<span class="y">${esc(r.given.join(' / '))}</span> → ` : ''}<span class="c">${esc(ansText(q))}</span><br><span class="small muted">${esc(q.e)}</span></li>`)).join('')}</ol>` : '<p style="color:var(--ok);font-weight:600">Không sai câu nào. Thử mức khó hơn nhé!</p>'}
  <div class="actions"><button class="btn pri" type="button" data-again>Làm lượt mới (đổi câu)</button><button class="btn" type="button" data-setup>Chọn phần khác</button><a class="btn" href="#xep-hang">Xem bảng xếp hạng</a></div>`;
  renderSave(); el.querySelector('[data-again]').addEventListener('click', start); el.querySelector('[data-setup]').addEventListener('click', () => { run = null; renderSetup(); });
}

/* ===== BẢNG XẾP HẠNG ===== */
const rf = { m: 'quiz', l: 0, s: null };
$('#rMode').innerHTML = Object.entries(MODE).map(([k, x]) => `<button class="chip" type="button" data-m="${k}">${x}</button>`).join('');
$('#rLv').innerHTML = ['Mọi mức', 'Dễ', 'Trung bình', 'Khó'].map((x, i) => `<button class="chip" type="button" data-l="${i}">${x}</button>`).join('');
$('#rMode').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b) { rf.m = b.dataset.m; if (rf.m === 'mix') rf.l = 0; loadBoard(); } });
$('#rLv').addEventListener('click', (e) => { const b = e.target.closest('.chip'); if (b && !b.disabled) { rf.l = +b.dataset.l; loadBoard(); } });
$('#rSubj').addEventListener('change', (e) => { rf.s = +e.target.value || null; loadBoard(); });
const filt = (list) => list.filter((r) => r.mode === rf.m && (rf.l === 0 || r.level === rf.l) && (!rf.s || r.subjectId === rf.s));
const subjQ = () => (rf.s ? '&subject_id=' + rf.s : '');
let boardErr = '';
async function loadBoard() {
  renderResults();
  try { board = (await api(`/leaderboard?mode=${rf.m}&level=${rf.l}${subjQ()}`)).rows; boardErr = ''; } catch (err) { boardErr = err.message; }
  if (selFriend) await loadFriend();
  renderResults();
}
async function loadFriend() {
  friendAtt = null; if (!selFriend) return;
  try { friendAtt = (await api(`/users/${selFriend}/attempts?mode=${rf.m}&level=${rf.l}${subjQ()}`)).attempts; } catch {}
}
// Tỉ lệ đúng theo "môn|chủ đề"; lượt cũ chỉ có byTense thì đổi tên thì sang tiếng Việt.
function topicStats(list) {
  const st = {};
  for (const r of list) {
    const src = r.byTopic && Object.keys(r.byTopic).length ? r.byTopic : Object.fromEntries(Object.entries(r.byTense || {}).filter(([k]) => TM[k]).map(([k, v]) => [TM[k].vi, v]));
    for (const k in src) { const key = (r.subjectId || '') + '|' + k; st[key] = st[key] || [0, 0]; st[key][0] += src[k][0]; st[key][1] += src[k][1]; }
  }
  return st;
}
const lvName = (r) => (r.mode === 'mix' ? 'Tổng hợp' : LV[r.level]);
function renderResults() {
  $('#rMode').querySelectorAll('.chip').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === rf.m)));
  $('#rLv').querySelectorAll('.chip').forEach((b) => { b.setAttribute('aria-pressed', String(+b.dataset.l === rf.l)); b.disabled = rf.m === 'mix' && +b.dataset.l !== 0; });
  const mine = filt(myAtt); const ps = mine.map((r) => r.pct); const d = ps.length > 1 ? ps[ps.length - 1] - ps[0] : null;
  $('#tiles').innerHTML = `<div class="tile"><b>${mine.length}</b><span>lần làm</span></div><div class="tile"><b>${ps.length ? ps[ps.length - 1] + '%' : '—'}</b><span>điểm gần nhất</span></div><div class="tile"><b>${ps.length ? Math.max(...ps) + '%' : '—'}</b><span>cao nhất</span></div><div class="tile"><b class="${d > 0 ? 'up' : d < 0 ? 'down' : ''}">${d === null ? '—' : (d > 0 ? '+' : '') + d}</b><span>so với lần đầu</span></div>`;
  const ws = Object.entries(topicStats(myAtt.filter((r) => !rf.s || r.subjectId === rf.s))).map(([k, v]) => [k, Math.round((v[0] / v[1]) * 100), v]).sort((a, b) => a[1] - b[1]).slice(0, 6);
  $('#weak').innerHTML = ws.length ? ws.map(([key, p, v]) => { const i = key.indexOf('|'), sid = +key.slice(0, i) || null, t = key.slice(i + 1); return `<li><a href="#flashcard" data-s="${sid || ''}" data-topic="${esc(t)}">${esc(t)}</a>${rf.s ? '' : ` <span class="small muted">· ${esc(subjName(sid))}</span>`} — ${p}% đúng (${v[0]}/${v[1]} câu)</li>`; }).join('')
    : `<li class="muted" style="list-style:none;margin-left:-20px">${me ? 'Làm vài bài để biết chủ đề nào cần ôn thêm.' : 'Đăng nhập và làm bài để xem chủ đề nào cần ôn thêm.'}</li>`;
  const myIdN = me ? me.id : null;
  $('#board tbody').innerHTML = board.length ? board.map((p, i) => { const mineRow = p.id === myIdN; const delta = p.last - p.first; return `<tr class="${mineRow ? 'mine' : ''} ${p.id === selFriend ? 'sel' : ''}" data-id="${p.id}" tabindex="0"><td>${i + 1}</td><td><b>${esc(p.name)}</b>${mineRow ? ' <span class="small muted">(bạn)</span>' : ''}</td><td class="n">${p.n}</td><td class="n">${p.last}%</td><td class="n">${p.best}%</td><td class="n">${p.avg}%</td><td class="n" style="color:${delta > 0 ? 'var(--ok)' : delta < 0 ? 'var(--red)' : 'inherit'}">${p.n > 1 ? (delta > 0 ? '+' : '') + delta : '—'}</td><td><div class="hb"><i style="width:${p.best}%"></i></div></td></tr>`; }).join('')
    : `<tr><td colspan="8" class="muted">${boardErr ? esc(boardErr) : 'Chưa ai làm phần này. Làm bài đầu tiên để mở bảng xếp hạng!'}</td></tr>`;
  $('#boardNote').textContent = boardErr ? 'Không tải được bảng xếp hạng.' : `${board.length} người đã làm ${MODE[rf.m].toLowerCase()}${rf.l ? ' mức ' + LV[rf.l] : ''}${rf.s ? ' môn ' + subjName(rf.s) : ''}. Bảng tự cập nhật mỗi 30 giây.`;
  const all = myAtt.filter((r) => !rf.s || r.subjectId === rf.s).reverse();
  $('#hist tbody').innerHTML = all.length ? all.slice(0, 80).map((r) => `<tr><td style="white-space:nowrap">${fmtD(r.at)}</td><td>${esc(subjName(r.subjectId))}${ptl(r.part, r.topic) ? `<br><span class="small muted">${esc(ptl(r.part, r.topic))}</span>` : ''}</td><td>${MODE[r.mode]}</td><td>${lvName(r)}</td><td class="n">${r.score}/${r.total}</td><td class="n"><b>${r.pct}%</b></td><td class="n">${fmtT(r.duration)}</td><td><button class="linkbtn" type="button" data-at="${r.id}">Xem lại</button></td></tr>`).join('')
    : `<tr><td colspan="8" class="muted">${me ? 'Chưa có lần làm nào.' : 'Đăng nhập để lưu và xem lịch sử các lần làm.'}</td></tr>`;
  drawChart();
}
$('#board').addEventListener('click', async (e) => { const tr = e.target.closest('tr[data-id]'); if (!tr) return; const id = +tr.dataset.id; selFriend = (me && id === me.id) || selFriend === id ? null : id; await loadFriend(); renderResults(); });
$('#board').addEventListener('keydown', (e) => { if (e.key === 'Enter') { const tr = e.target.closest('tr[data-id]'); if (tr) tr.click(); } });
$('#weak').addEventListener('click', (e) => { const a = e.target.closest('a[data-topic]'); if (!a) return; sc.s = +a.dataset.s || null; sc.t = a.dataset.topic; sc.b = null; sc.p = partOfTopic(curSubj(), sc.t); fixPart(); fl.lv = 0; fl.i = 0; scopeChanged(); });
// Xem lại một lượt làm: từng câu, câu trả lời của mình và đáp án.
$('#hist').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-at]'); if (!b) return;
  try { showAttempt(await api('/me/attempts/' + b.dataset.at)); } catch (err) { toast(err.message); }
});
function showAttempt(j) {
  const a = j.attempt;
  const row = (it) => {
    const q = it.question; if (!q) return '<li class="muted">Câu này đã bị xóa khỏi ngân hàng.</li>';
    let given, right;
    if (q.type === 'mcq') { given = it.answer != null && q.options[it.answer] != null ? q.options[it.answer] : ''; right = q.options[q.answer]; }
    else { given = Array.isArray(it.answer) ? it.answer.filter(Boolean).join(' / ') : ''; right = q.type === 'fill' || q.k === 'v' ? (q.a || []).map((x) => x[0]).join(' / ') : (q.a || [])[0]; }
    return `<li>${it.ok ? '<b style="color:var(--ok)">✓</b>' : '<b style="color:var(--red)">✗</b>'} ${esc(q.q)}${q.p ? ` <span class="muted">→ ${esc(q.p)} …</span>` : ''}<br>
      ${it.ok ? `<span class="c">${esc(given || right)}</span>` : `${given ? `<span class="y">${esc(given)}</span> → ` : '<span class="small muted">(bỏ trống)</span> → '}<span class="c">${esc(right)}</span>`}
      ${q.explain ? `<br><span class="small muted">${esc(q.explain)}</span>` : ''}</li>`;
  };
  $('#atBody').innerHTML = `<h3 id="atT">${MODE[a.mode]} · ${lvName(a)} · ${fmtD(a.at)}</h3>
    <p class="muted" style="margin:4px 0 12px">${esc(subjName(a.subjectId))}${a.part && a.part !== DEFAULT_PART ? ' · ' + esc(a.part) : ''}${a.topic ? ' · ' + esc(a.topic) : ''} · ${a.score}/${a.total} câu đúng (${a.pct}%) · ${fmtT(a.duration)}</p>
    ${j.items.length ? `<ol class="rev">${j.items.map(row).join('')}</ol>` : '<p class="muted">Lượt này không lưu chi tiết từng câu (làm trước khi có tính năng xem lại, hoặc do quản trị nhập tay).</p>'}`;
  openOv('#atOv');
}
const svg = $('#chart');
function drawChart() {
  const W = svg.clientWidth, H = svg.clientHeight; if (!W || !H) return;
  const ser = [{ name: me ? me.name || 'Bạn' : 'Bạn', col: 'var(--blue)', r: filt(myAtt) }];
  if (selFriend && friendAtt) { const f = board.find((b) => b.id === selFriend); ser.push({ name: f ? f.name : 'Bạn bè', col: 'var(--red)', r: friendAtt }); }
  const maxN = Math.max(1, ...ser.map((s) => s.r.length)); $('#chartEmpty').style.display = ser.some((s) => s.r.length) ? 'none' : 'grid';
  $('#chartLg').innerHTML = ser.map((s) => `<span style="--c:${s.col}">${esc(s.name)}</span>`).join('');
  const L = 38, R = 14, Tp = 12, B = 28, iw = W - L - R, ih = H - Tp - B, narrow = W < 520;
  const x = (i) => L + (maxN === 1 ? iw / 2 : (i / (maxN - 1)) * iw), y = (p) => Tp + ih - (p / 100) * ih;
  let g = ''; for (const v of [0, 25, 50, 75, 100]) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" ${v % 50 ? 'stroke-dasharray="3 4"' : ''}/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end" font-size="12" fill="var(--mute)">${v}</text>`;
  const step = Math.max(1, Math.ceil(maxN / (narrow ? 5 : 10))); for (let i = 0; i < maxN; i += step) g += `<text x="${x(i)}" y="${H - 8}" text-anchor="middle" font-size="12" fill="var(--mute)">${narrow ? i + 1 : 'Lần ' + (i + 1)}</text>`;
  for (const s of ser) {
    if (!s.r.length) continue; const pts = s.r.map((r, i) => `${x(i).toFixed(1)},${y(r.pct).toFixed(1)}`).join(' ');
    g += `<polyline points="${pts}" fill="none" stroke="${s.col}" stroke-width="2.5" stroke-linejoin="round"/>`;
    g += s.r.map((r, i) => `<circle cx="${x(i)}" cy="${y(r.pct)}" r="${rf.l ? 4 : 3 + r.level}" fill="var(--card)" stroke="${s.col}" stroke-width="2.5"><title>Lần ${i + 1}: ${r.pct}% · ${LV[r.level]}</title></circle>`).join('');
  }
  svg.innerHTML = g;
}
new ResizeObserver(drawChart).observe(svg);
setInterval(() => { if (view === 'xep-hang' && !document.hidden) loadBoard(); }, 30000);

/* ===== AI MỚI TẠO (riêng từng tài khoản) ===== */
let lots = [], lotEnd = false;
const TYPE_VI = { mcq: 'Trắc nghiệm', fill: 'Điền chỗ trống', flashcard: 'Flashcard', essay: 'Tự luận' };
async function loadLots(more) {
  $('#howName').textContent = (me && me.name) || 'tên bạn';
  if (!me) { $('#lots').innerHTML = '<div class="panel muted">Đăng nhập để xem các lô Claude tạo cho bạn.</div>'; $('#lotMore').hidden = true; return; }
  try {
    const before = more && lots.length ? lots[lots.length - 1].id : 0;
    const j = await api('/me/ai?limit=10' + (before ? '&before=' + before : ''));
    lots = more ? lots.concat(j.batches) : j.batches; lotEnd = j.batches.length < 10;
  } catch (err) { $('#lots').innerHTML = `<p class="msg err">${esc(err.message)}</p>`; return; }
  renderLots();
}
function itemHTML(it) {
  const head = `<div><span class="tag">${TYPE_VI[it.type] || it.type}</span><span class="small muted">#${it.id} · ${esc(ptl(it.part, it.topic))}${it.level ? ' · ' + LV[it.level] : ''}${it.active ? '' : ' · đang ẩn'}</span></div>`;
  let body;
  if (it.type === 'flashcard') body = `<div>${it.kind === 'cloze' ? gapify(rich(it.front)) : rich(it.front)}</div><div class="small back-pre muted">${rich(it.back)}</div>`;
  else if (it.type === 'mcq') body = `<div>${esc(it.q)}</div><div class="small">${(it.options || []).map((o, i) => (i === it.answer ? `<span class="ans">${'ABCD'[i]}. ${esc(o)}</span>` : `${'ABCD'[i]}. ${esc(o)}`)).join(' · ')}</div>`;
  else body = `<div>${esc(it.q)}</div><div class="small">Đáp án: <span class="ans">${esc((it.a || []).map((x) => (Array.isArray(x) ? x.join(' | ') : x)).join(' ; '))}</span>${it.hint ? ` · gợi ý: ${esc(it.hint)}` : ''}</div>`;
  const del = me && me.isAdmin ? `<button class="linkbtn" type="button" data-del="${it.type === 'flashcard' ? 'flashcards' : 'questions'}:${it.id}">Xóa mục này</button>` : '';
  return `<li>${head}${body}${del}</li>`;
}
function renderLots() {
  $('#lotMore').hidden = lotEnd || !lots.length;
  $('#lots').innerHTML = lots.length ? lots.map((b) => {
    const nq = b.items.filter((i) => i.type !== 'flashcard').length, nf = b.items.length - nq;
    return `<article class="lotc"><h3>${esc(b.note || 'Lô #' + b.id)}</h3>
    <div class="meta">${esc(b.subject || '')} · ${fmtD(b.created_at)} · ${nq} câu hỏi, ${nf} thẻ${b.items.length ? '' : ' · đã xóa hết'}</div>
    <div class="actions" style="margin-top:0">${nf ? `<button class="btn" type="button" data-lot="${b.id}" data-go="flashcard">Ôn ${nf} thẻ</button>` : ''}${nq ? `<button class="btn pri" type="button" data-lot="${b.id}" data-go="lam-bai">Làm ${nq} câu</button>` : ''}</div>
    ${b.items.length ? `<details><summary>Xem nội dung lô</summary><ul class="items">${b.items.map(itemHTML).join('')}</ul></details>` : ''}</article>`;
  }).join('') : '<div class="panel muted">Chưa có lô nào. Gửi ảnh hoặc bài cần ôn cho Claude (cách làm ở trên) — lô mới sẽ hiện ở đây.</div>';
}
$('#lots').addEventListener('click', (e) => {
  const g = e.target.closest('[data-lot]');
  if (g) {
    const b = lots.find((x) => x.id === +g.dataset.lot);
    sc.b = { id: b.id, note: b.note || 'Lô #' + b.id }; run = null; fl.lv = 0; fl.i = 0;
    if (g.dataset.go === 'lam-bai') setup.m = 'mix';
    location.hash = g.dataset.go; scopeChanged(); return;
  }
  const d = e.target.closest('[data-del]');
  if (d) { const [res, id] = d.dataset.del.split(':'); softDelete(res, +id, `${res === 'flashcards' ? 'thẻ' : 'câu'} #${id}`, () => loadLots()); }
});
$('#lotMore').addEventListener('click', () => loadLots(true));

/* ===== QUẢN TRỊ ===== */
const KIND_VI = { mcq: 'Trắc nghiệm', essay: 'Tự luận' }, EK_VI = { b: 'Điền chỗ trống', v: 'Chia động từ', r: 'Viết lại câu', f: 'Sửa lỗi' };
const RS = { new: 'Mới', doing: 'Đang xử lý', done: 'Đã xử lý', rejected: 'Không phải lỗi' }, RT = { question: 'Câu hỏi', flashcard: 'Flashcard', other: 'Khác' };
const TT = { questions: 'Câu hỏi', users: 'Người học', attempts: 'Lượt làm', flashcards: 'Flashcard', reports: 'Báo lỗi', subjects: 'Ngành/môn' };
const ASUB = { 'cau-hoi': 'Ngân hàng câu hỏi', 'xep-hang': 'Xếp hạng', 'nguoi-hoc': 'Người học', 'bao-loi': 'Báo lỗi', flashcard: 'Flashcard', 'mon-hoc': 'Ngành/môn', 'thung-rac': 'Thùng rác' };
const fmtD = (d) => (d ? new Date(d).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const trunc = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const toLocal = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const tenseOpts = T.map((t) => [t.id, t.vi]);
let asub = 'cau-hoi', summ = {}, armKey = null;

// Bấm hai lần cho thao tác không hoàn tác được: lần đầu "lên cò", 4 giây không bấm lại thì thôi.
function armed(key, rerender) {
  if (armKey === key) { armKey = null; return true; }
  armKey = key; rerender(); setTimeout(() => { if (armKey === key) { armKey = null; rerender(); } }, 4000); return false;
}

function renderATabs() {
  const n = { 'cau-hoi': summ.questions, 'xep-hang': summ.attempts, 'nguoi-hoc': summ.users, 'bao-loi': summ.reports_new, flashcard: summ.flashcards, 'mon-hoc': subList().length, 'thung-rac': summ.trash };
  $('#aTabs').innerHTML = Object.entries(ASUB).map(([k, l]) => `<a href="#quan-tri/${k}" aria-current="${k === asub ? 'page' : 'false'}">${l}${n[k] != null ? `<span class="n ${k === 'bao-loi' && n[k] ? 'hot' : ''}" ${k === 'bao-loi' ? 'title="Báo lỗi mới"' : ''}>${n[k]}</span>` : ''}</a>`).join('');
}
async function loadSummary() { if (!(me && me.isAdmin)) return; try { summ = await api('/admin/summary'); } catch {} renderATabs(); }
const LOADERS = { 'cau-hoi': () => { renderForm(); loadAdmin(); if (pendingEditQ) { editQuestionById(pendingEditQ); pendingEditQ = null; } }, 'xep-hang': () => loadAttempts(), 'nguoi-hoc': () => loadUsers(), 'bao-loi': () => loadReports(), flashcard: () => loadCardsAdmin(), 'mon-hoc': () => renderSubjAdmin(), 'thung-rac': () => loadTrash() };
function showAdmin(sub) {
  asub = ASUB[sub] ? sub : 'cau-hoi';
  Object.keys(ASUB).forEach((k) => { $('#as-' + k).hidden = k !== asub; });
  renderATabs(); loadSummary(); LOADERS[asub]();
}
// Sau khi thêm/sửa/xóa: cập nhật những phần khác của trang dùng chung dữ liệu.
function touched(res) {
  loadSummary();
  if (res === 'questions') loadStats();
  if (res === 'flashcards') loadCards();
  if (['questions', 'flashcards', 'subjects'].includes(res)) reloadSubjects();
  if (res === 'users') allUsers = null;
  if (res === 'attempts' || res === 'users') loadMine().then(renderGrid);
}
async function softDelete(res, ids, label, reload) {
  ids = [].concat(ids);
  try {
    if (res === 'attempts' && ids.length > 1) await api('/admin/attempts/delete', { method: 'POST', body: { ids } });
    else await api(`/admin/${res}/${ids[0]}`, { method: 'DELETE' });
  } catch (err) { toast(err.message); return; }
  reload(); touched(res);
  toast(`Đã chuyển ${label} vào thùng rác.`, async () => {
    let bad = 0; for (const id of ids) { try { await api(`/admin/trash/${res}/${id}/restore`, { method: 'POST' }); } catch { bad++; } }
    reload(); touched(res); toast(bad ? `Khôi phục được ${ids.length - bad}/${ids.length}.` : 'Đã khôi phục.');
  });
}

/* hộp thoại thêm/sửa dùng chung: rows = các hàng ô nhập, mỗi ô {n, l, type, opts, hint, ro, min} */
let ed = null;
function openEditor(cfg) { ed = cfg; renderEditor(); openOv('#edOv'); setTimeout(() => $('#edForm').querySelector('input:not([readonly]),select,textarea')?.focus(), 30); }
function fieldHTML(f, v) {
  const hint = f.hint ? ` <span class="hint">${f.hint}</span>` : '';
  if (f.type === 'checkbox') return `<label class="chk"><input type="checkbox" name="${f.n}" ${v ? 'checked' : ''}> ${f.l}</label>`;
  let input;
  if (f.type === 'select') input = `<select name="${f.n}">${f.opts.map(([k, l]) => `<option value="${esc(k)}" ${String(v ?? '') === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
  else if (f.type === 'textarea') input = `<textarea name="${f.n}" rows="${f.rows || 3}">${esc(v ?? '')}</textarea>`;
  else input = `<input type="${f.type || 'text'}" name="${f.n}" value="${esc(v ?? '')}" ${f.ro ? 'readonly' : ''} ${f.min != null ? `min="${f.min}"` : ''} ${f.type === 'number' ? 'inputmode="numeric" step="1"' : ''} autocomplete="off">`;
  return `<label>${f.l}${hint}${input}</label>`;
}
function renderEditor(err) {
  const v = ed.values;
  $('#edForm').innerHTML = `<h3 id="edT">${esc(ed.title)}</h3>${ed.note ? `<p class="small muted" style="margin:-8px 0 0">${esc(ed.note)}</p>` : ''}
  ${ed.rows.map((row) => (row.length > 1 ? `<div class="grid${row.length === 2 ? 2 : 3}">${row.map((f) => fieldHTML(f, v[f.n])).join('')}</div>` : fieldHTML(row[0], v[row[0].n]))).join('')}
  <p class="msg err" id="edErr" style="margin:0">${err ? esc(err) : ''}</p>
  <div class="actions" style="margin-top:0"><button class="btn pri" type="submit">${ed.isNew ? 'Thêm' : 'Lưu thay đổi'}</button><button class="btn" type="button" data-close>Hủy</button></div>`;
}
function readEditor() { const f = $('#edForm'), out = {}; ed.rows.flat().forEach((fd) => { const el = f.elements[fd.n]; out[fd.n] = fd.type === 'checkbox' ? el.checked : el.value; }); return out; }
$('#edForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const vals = readEditor(), btn = $('#edForm [type=submit]'); btn.disabled = true; $('#edErr').textContent = '';
  try { await ed.save(vals); closeOv('#edOv'); ed.after(); } catch (err) { $('#edErr').textContent = err.message; btn.disabled = false; }
});

/* ---------- ngân hàng câu hỏi ---------- */
$('#aTense').innerHTML = '<option value="">Mọi thì</option>' + T.map((t) => `<option value="${t.id}">${t.vi}</option>`).join('');
$('#bulk').value = JSON.stringify([
  { kind: 'mcq', level: 1, tense: 'ps', data: { q: 'She ___ to school by bike.', options: ['go', 'goes', 'going', 'is go'], answer: 1, explain: 'Thói quen → hiện tại đơn; she → goes.' } },
  { kind: 'essay', level: 2, tense: 'pp', data: { k: 'v', q: 'I (know) ___ him for years.', a: [['have known']], explain: 'For + khoảng thời gian → hiện tại hoàn thành.' } },
  { kind: 'essay', level: 2, tense: 'pp', data: { k: 'r', q: 'I started living here in 2020.', p: 'I have', a: ['i have lived here since 2020'], explain: '…' } },
  { kind: 'essay', level: 1, tense: 'pas', data: { k: 'f', q: 'He buyed a car last year.', a: ['bought'], explain: 'buy → bought.' } },
  { kind: 'essay', level: 1, subject_id: 0, topic: 'Tên chủ đề', data: { k: 'b', q: 'Ti thể tạo ra ___ qua hô hấp ___.', a: [['ATP'], ['tế bào', 'hiếu khí']], hint: 'năng lượng', loose: false, explain: '…' } },
], null, 1);
let edit = null, aList = [], aTimer, pendingEditQ = null;
const blankQ = () => ({ kind: 'mcq', level: 1, tense: 'ps', subject_id: null, part: null, topic: '', data: { q: '', options: ['', '', '', ''], answer: 0, explain: '', k: 'v', a: [], p: '', hint: '', loose: false }, active: true });
const enSubj = (id) => !SUBJ.english_id || !id || id === SUBJ.english_id;
const topicList = (id, part) => { const x = subOf(id); return x ? [...new Set(x.topics.filter((t) => !part || eqi(t.part, part)).map((t) => t.name))] : []; };
const partList = (id) => partsOf(id).map((x) => x.name);
// Phần mặc định của form: phần đang chọn ở thanh trên nếu cùng môn ("mọi phần" → trống), Tiếng Anh → 12 thì, còn lại trống (= "Chung").
const defPartFor = (sid) => (sid === curSubj() && sc.p != null && !sc.b ? sc.p : enSubj(sid) ? TENSE_PART : '');
const partField = (sid, part) => `<label>Phần bài <span class="hint">Chọn phần có sẵn hoặc gõ tên mới; trống = “${DEFAULT_PART}”.</span><input name="part" list="partDL" value="${esc(part || '')}" maxlength="80" autocomplete="off"><datalist id="partDL">${partList(sid).map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>`;
function formHTML(q) {
  const d = q.data, isM = q.kind === 'mcq', sid = q.subject_id || SUBJ.english_id, en = enSubj(sid);
  const part = q.part ?? defPartFor(sid), tm = en && part === TENSE_PART; // tm: phần 12 thì → chọn thì thay cho chủ đề
  const k = en ? d.k : 'b', ek = en ? EK_VI : { b: EK_VI.b }, blk = k === 'v' || k === 'b';
  const ansTxt = q.kind === 'essay' ? (blk ? (d.a || []).map((x) => [].concat(x).join(' | ')).join('\n') : (d.a || []).join('\n')) : '';
  return `<div class="grid3">
   <label>Loại<select name="kind"><option value="mcq" ${isM ? 'selected' : ''}>Trắc nghiệm</option><option value="essay" ${!isM ? 'selected' : ''}>Tự luận</option></select></label>
   <label>Mức độ<select name="level">${[1, 2, 3].map((l) => `<option value="${l}" ${q.level === l ? 'selected' : ''}>${LV[l]}</option>`).join('')}</select></label>
   <label>Môn<select name="subject_id">${subjOpts(sid) || '<option value="">Tiếng Anh</option>'}</select></label>
  </div>
  <div class="grid2">${partField(sid, part)}
  ${tm ? `<label>Thì<select name="tense">${T.map((t) => `<option value="${t.id}" ${q.tense === t.id ? 'selected' : ''}>${t.vi}</option>`).join('')}</select></label>`
    : `<label>Chủ đề <span class="hint">Chọn chủ đề có sẵn hoặc gõ tên mới.</span><input name="topic" list="topicDL" value="${esc(q.topic || '')}" maxlength="80" required autocomplete="off"><datalist id="topicDL">${topicList(sid, part).map((t) => `<option value="${esc(t)}">`).join('')}</datalist></label>`}</div>
  ${isM ? '' : `<label>Dạng tự luận<select name="k">${Object.entries(ek).map(([x, v]) => `<option value="${x}" ${k === x ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`}
  <label>Câu hỏi <span class="hint">${isM ? 'Dùng ___ cho chỗ trống.' : k === 'b' ? 'Mỗi chỗ trống viết ___ (tối đa 5 chỗ).' : k === 'v' ? 'Ghi động từ trong ngoặc và ___ cho mỗi chỗ trống, ví dụ: She (live) ___ here since 2018.' : k === 'r' ? 'Câu gốc cần viết lại.' : 'Câu có lỗi sai.'}</span><textarea name="q" required>${esc(d.q)}</textarea></label>
  ${isM ? `<div><div style="font-weight:600;font-size:14px;margin-bottom:6px">4 đáp án <span class="hint">— chọn nút tròn ở đáp án đúng</span></div>${[0, 1, 2, 3].map((i) => `<div class="optrow" style="margin-bottom:6px"><input type="radio" name="answer" value="${i}" ${d.answer === i ? 'checked' : ''} aria-label="Đáp án ${'ABCD'[i]} đúng"><b>${'ABCD'[i]}</b><input type="text" name="o${i}" value="${esc((d.options || [])[i] || '')}" required></div>`).join('')}</div>`
    : `${k === 'r' ? `<label>Phần mở đầu cho sẵn <span class="hint">Ví dụ: I have</span><input name="p" value="${esc(d.p || '')}" required></label>` : ''}
    <label>Đáp án được chấp nhận <span class="hint">${blk ? 'Mỗi dòng một chỗ trống; nhiều đáp án đúng cho một chỗ thì ngăn bằng dấu | (ví dụ: ti thể | ty thể).' : 'Mỗi dòng một đáp án đúng (viết cả câu). Viết tắt như don\'t, haven\'t được tự hiểu.'}</span><textarea name="a" required>${esc(ansTxt)}</textarea></label>
    ${k === 'b' ? `<label>Gợi ý <span class="hint">Tùy chọn, hiện dưới câu hỏi.</span><input name="hint" value="${esc(d.hint || '')}" maxlength="200"></label>
    <label class="chk"><input type="checkbox" name="loose" ${d.loose ? 'checked' : ''}> Chấp nhận trả lời thiếu hoặc sai dấu tiếng Việt</label>` : ''}`}
  <label>Giải thích <span class="hint">Hiện sau khi trả lời.</span><textarea name="explain">${esc(d.explain || '')}</textarea></label>
  <label class="chk"><input type="checkbox" name="active" ${q.active !== false ? 'checked' : ''}> Đang dùng (bỏ chọn để ẩn khỏi đề)</label>
  <div class="actions" style="margin-top:0"><button class="btn pri" type="submit">${edit ? 'Lưu thay đổi' : 'Thêm vào ngân hàng'}</button>${edit ? '<button class="btn" type="button" data-cancel>Hủy sửa</button>' : ''}<span class="msg" id="fMsg"></span></div>`;
}
let draft = blankQ();
function readForm() {
  const f = $('#qForm'); const g = (n) => f.elements[n]?.value ?? '';
  const kind = g('kind'), subject_id = +g('subject_id') || SUBJ.english_id || null, en = enSubj(subject_id);
  const part = g('part').replace(/\s+/g, ' ').trim(), tm = en && part === TENSE_PART;
  const q = { kind, level: +g('level'), subject_id, part, tense: tm ? g('tense') : null, topic: tm ? '' : g('topic').trim(), data: {}, active: f.elements.active ? f.elements.active.checked : true };
  if (kind === 'mcq') q.data = { q: g('q'), options: [0, 1, 2, 3].map((i) => g('o' + i)), answer: +(f.querySelector('input[name=answer]:checked')?.value ?? 0), explain: g('explain') };
  else {
    const k = en ? g('k') || 'v' : 'b'; const lines = g('a').split('\n').map((x) => x.trim()).filter(Boolean);
    q.data = { k, q: g('q'), explain: g('explain'), a: k === 'v' || k === 'b' ? lines.map((l) => l.split('|').map((x) => x.trim()).filter(Boolean)) : lines };
    if (k === 'r') q.data.p = g('p');
    if (k === 'b') { q.data.hint = g('hint'); q.data.loose = !!f.elements.loose?.checked; }
  }
  return q;
}
function renderForm() { $('#fTitle').textContent = edit ? `Sửa câu #${edit}` : 'Thêm câu hỏi'; $('#qForm').innerHTML = formHTML(draft); $('#qForm [data-cancel]')?.addEventListener('click', () => { edit = null; draft = blankQ(); renderForm(); }); }
async function editQuestionById(id) {
  try {
    const q = (await api('/admin/questions?id=' + id)).questions[0];
    if (!q) return toast(`Câu #${id} không còn trong ngân hàng (có thể đang ở thùng rác).`);
    edit = q.id; draft = JSON.parse(JSON.stringify(q)); draft.data = { ...blankQ().data, ...draft.data }; renderForm();
    $('#qForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) { toast(err.message); }
}
$('#qForm').addEventListener('change', (e) => {
  if (!['kind', 'k', 'subject_id', 'part'].includes(e.target.name)) return;
  const cur = readForm(); draft = { ...cur, tense: cur.tense || 'ps', data: { ...blankQ().data, ...cur.data } };
  if (e.target.name === 'kind' && cur.kind === 'essay') draft.data.k = enSubj(cur.subject_id) ? draft.data.k || 'v' : 'b';
  if (e.target.name === 'subject_id') { draft.topic = ''; draft.part = defPartFor(cur.subject_id); if (!enSubj(cur.subject_id)) draft.data.k = 'b'; }
  if (e.target.name === 'k') draft.data.a = []; renderForm();
});
$('#qForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const q = readForm(); const msg = $('#fMsg'); msg.className = 'msg'; msg.textContent = 'Đang lưu…';
  try {
    if (edit) await api('/admin/questions/' + edit, { method: 'PUT', body: q }); else await api('/admin/questions', { method: 'POST', body: q });
    const wasEdit = edit; edit = null; draft = { ...blankQ(), kind: q.kind, level: q.level, tense: q.tense || 'ps', subject_id: q.subject_id, part: q.part, topic: q.topic, data: { ...blankQ().data, k: q.data.k || 'v' } }; renderForm();
    const m2 = $('#fMsg'); m2.className = 'msg ok'; m2.textContent = wasEdit ? `Đã lưu câu #${wasEdit}.` : 'Đã thêm câu hỏi mới.';
    loadAdmin(); touched('questions');
  } catch (err) { msg.className = 'msg err'; msg.textContent = err.message; }
});
$('#bulkGo').addEventListener('click', async () => {
  const m = $('#bulkMsg'); m.className = 'msg';
  let items; try { items = JSON.parse($('#bulk').value); } catch { m.className = 'msg err'; m.textContent = 'JSON chưa đúng cú pháp.'; return; }
  try { const j = await api('/admin/questions/import', { method: 'POST', body: { items } }); m.className = 'msg ok'; m.textContent = `Đã nhập ${j.added} câu.`; loadAdmin(); touched('questions'); }
  catch (err) { m.className = 'msg err'; m.textContent = err.message; }
});
async function loadAdmin() {
  if (!(me && me.isAdmin)) return;
  const p = new URLSearchParams(); [['kind', '#aKind'], ['level', '#aLevel'], ['subject_id', '#aSubj'], ['tense', '#aTense'], ['origin', '#aOrigin'], ['active', '#aActive'], ['q', '#aQ']].forEach(([k, s]) => { const v = $(s).value.trim(); if (v) p.set(k, v); });
  try { aList = (await api('/admin/questions?' + p)).questions; renderAdmin(); } catch (err) { $('#aCount').textContent = err.message; }
}
function renderAdmin() {
  $('#aStats').textContent = 'Câu đã ẩn không xuất hiện trong đề nhưng vẫn giữ lại; câu bị xóa nằm trong thùng rác. Câu do Claude tạo có nhãn AI.';
  $('#aCount').textContent = `${aList.length} câu${aList.length >= 600 ? ' (hiện tối đa 600, hãy lọc thêm)' : ''}`;
  $('#qTable tbody').innerHTML = aList.map((q) => `<tr class="${q.active ? '' : 'off'}"><td class="n">${q.id}</td><td>${KIND_VI[q.kind]}${q.kind === 'essay' ? '<br><span class="small muted">' + EK_VI[q.data.k] + '</span>' : ''}</td><td>${LV[q.level]}</td><td>${esc(subjName(q.subject_id))}<br><span class="small muted">${esc(ptl(q.part, q.topic || TM[q.tense]?.vi))}</span>${q.origin === 'ai' ? ' <span class="pill">AI</span>' : ''}</td><td class="qq">${esc(q.data.q)}${q.data.p ? ` <span class="muted">→ ${esc(q.data.p)} …</span>` : ''}<br><span class="small muted">Đáp án: ${esc(q.kind === 'mcq' ? q.data.options[q.data.answer] : q.data.k === 'v' || q.data.k === 'b' ? q.data.a.map((x) => x[0]).join(' / ') : q.data.a[0])}</span></td>
   <td><div class="acts"><button class="btn" type="button" data-edit="${q.id}">Sửa</button><button class="btn" type="button" data-tog="${q.id}">${q.active ? 'Ẩn' : 'Hiện lại'}</button><button class="btn danger" type="button" data-del="${q.id}">Xóa</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Không có câu nào khớp bộ lọc.</td></tr>';
}
$('#qTable').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.edit) { const q = aList.find((x) => x.id === +b.dataset.edit); edit = q.id; draft = JSON.parse(JSON.stringify(q)); draft.data = { ...blankQ().data, ...draft.data }; renderForm(); $('#qForm').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (b.dataset.tog) { const q = aList.find((x) => x.id === +b.dataset.tog); try { await api('/admin/questions/' + q.id, { method: 'PUT', body: { active: !q.active } }); loadAdmin(); touched('questions'); } catch (err) { toast(err.message); } return; }
  if (b.dataset.del) { const id = +b.dataset.del; if (edit === id) { edit = null; draft = blankQ(); renderForm(); } softDelete('questions', id, `câu #${id}`, loadAdmin); }
});
['#aKind', '#aLevel', '#aSubj', '#aTense', '#aOrigin', '#aActive'].forEach((s) => $(s).addEventListener('change', loadAdmin));
$('#aQ').addEventListener('input', () => { clearTimeout(aTimer); aTimer = setTimeout(loadAdmin, 300); });

/* ---------- xếp hạng (lượt làm) ---------- */
let atList = [], allUsers = null, atPreset = null;
const userLabel = (u) => (u.name || u.email) + (u.name ? '' : ' (chưa đặt tên)');
async function getUsers() { if (!allUsers) { try { allUsers = (await api('/admin/users')).users; } catch { return []; } } return allUsers; }
async function loadAttempts() {
  const cur = atPreset != null ? String(atPreset) : $('#atUser').value; atPreset = null;
  const users = await getUsers();
  $('#atUser').innerHTML = '<option value="">Mọi người học</option>' + users.map((u) => `<option value="${u.id}">${esc(userLabel(u))}</option>`).join('');
  $('#atUser').value = users.some((u) => String(u.id) === cur) ? cur : '';
  const p = new URLSearchParams(); [['user', '#atUser'], ['mode', '#atMode'], ['level', '#atLevel']].forEach(([k, s]) => { if ($(s).value) p.set(k, $(s).value); });
  try { atList = (await api('/admin/attempts?' + p)).attempts; } catch (err) { $('#atCount').textContent = err.message; return; }
  renderAttempts();
}
function renderAttempts() {
  const filtered = $('#atUser').value || $('#atMode').value || $('#atLevel').value;
  $('#atCount').textContent = `${atList.length} lượt${atList.length >= 500 ? ' (hiện 500 lượt mới nhất, hãy lọc thêm)' : ''}`;
  const bb = $('#atBulk'), on = armKey === 'atBulk'; bb.hidden = !(filtered && atList.length); bb.classList.toggle('armed', on);
  bb.textContent = on ? `Bấm lần nữa để xóa ${atList.length} lượt` : `Xóa ${atList.length} lượt đang hiện`;
  $('#atTable tbody').innerHTML = atList.map((a) => `<tr><td class="n">${a.id}</td><td><b>${esc(a.user_name || a.user_email)}</b>${a.user_deleted ? ' <span class="pill mute">người học đã xóa</span>' : ''}</td><td>${MODE[a.mode]}${a.manual ? ' <span class="pill mute">nhập tay</span>' : ''}</td><td>${LV[a.level]}</td><td class="n">${a.score}/${a.total}</td><td class="n"><b>${a.pct}%</b></td><td class="n">${fmtT(a.duration)}</td><td style="white-space:nowrap">${fmtD(a.created_at)}</td>
   <td><div class="acts"><button class="btn" type="button" data-edit="${a.id}">Sửa</button><button class="btn danger" type="button" data-del="${a.id}">Xóa</button></div></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Không có lượt làm nào khớp bộ lọc.</td></tr>';
}
async function attemptEditor(a) {
  const isNew = !a, users = await getUsers();
  if (!users.length) return toast('Chưa có người học nào. Hãy thêm người học trước.');
  openEditor({
    isNew, title: isNew ? 'Thêm lượt làm' : `Sửa lượt làm #${a.id}`,
    note: isNew ? 'Dùng để ghi điểm thủ công, ví dụ bài làm trên giấy. Lượt nhập tay không có thống kê theo từng thì.' : 'Điểm % được tính lại từ số câu đúng / tổng số câu.',
    values: a ? { user_id: a.user_id, mode: a.mode, level: a.level || 1, score: a.score, total: a.total, duration: a.duration, created_at: toLocal(a.created_at) }
      : { user_id: $('#atUser').value || users[0].id, mode: 'quiz', level: 1, score: '', total: 20, duration: 0, created_at: toLocal(new Date()) },
    rows: [
      [{ n: 'user_id', l: 'Người học', type: 'select', opts: users.map((u) => [u.id, userLabel(u)]) }],
      [{ n: 'mode', l: 'Phần thi', type: 'select', opts: [['quiz', 'Trắc nghiệm'], ['essay', 'Tự luận'], ['mix', 'Tổng hợp']] }, { n: 'level', l: 'Mức độ', hint: 'bỏ qua nếu tổng hợp', type: 'select', opts: [[1, 'Dễ'], [2, 'Trung bình'], [3, 'Khó']] }],
      [{ n: 'score', l: 'Số câu đúng', type: 'number', min: 0 }, { n: 'total', l: 'Tổng số câu', type: 'number', min: 1 }, { n: 'duration', l: 'Thời lượng (giây)', type: 'number', min: 0 }],
      [{ n: 'created_at', l: 'Lúc làm', type: 'datetime-local' }],
    ],
    save: (v) => { const body = { ...v, created_at: v.created_at ? new Date(v.created_at).toISOString() : null }; return isNew ? api('/admin/attempts', { method: 'POST', body }) : api('/admin/attempts/' + a.id, { method: 'PUT', body }); },
    after: () => { loadAttempts(); touched('attempts'); toast(isNew ? 'Đã thêm lượt làm.' : `Đã lưu lượt làm #${a.id}.`); },
  });
}
$('#atNew').addEventListener('click', () => attemptEditor(null));
['#atUser', '#atMode', '#atLevel'].forEach((s) => $(s).addEventListener('change', () => loadAttempts()));
$('#atTable').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const a = atList.find((x) => x.id === +(b.dataset.edit || b.dataset.del)); if (!a) return;
  if (b.dataset.edit) attemptEditor(a);
  else softDelete('attempts', a.id, `lượt làm #${a.id} của ${a.user_name || a.user_email}`, () => loadAttempts());
});
$('#atBulk').addEventListener('click', () => {
  if (!armed('atBulk', renderAttempts)) return;
  const ids = atList.map((a) => a.id); softDelete('attempts', ids, `${ids.length} lượt làm`, () => loadAttempts());
});

/* ---------- người học ---------- */
let usRows = [], usTimer;
async function loadUsers() {
  const p = new URLSearchParams(); if ($('#usQ').value.trim()) p.set('q', $('#usQ').value.trim()); if ($('#usStatus').value) p.set('status', $('#usStatus').value);
  try { usRows = (await api('/admin/users?' + p)).users; } catch (err) { $('#usCount').textContent = err.message; return; }
  if (!p.toString()) allUsers = usRows;
  $('#usCount').textContent = `${usRows.length} người học`;
  $('#usTable tbody').innerHTML = usRows.map((u) => `<tr><td class="n">${u.id}</td><td><b>${esc(u.name || '—')}</b>${u.isAdmin ? ' <span class="pill">quản trị</span>' : ''}${u.pending ? ' <span class="pill mute">chờ đăng nhập</span>' : ''}${me && u.id === me.id ? ' <span class="small muted">(bạn)</span>' : ''}</td><td style="overflow-wrap:anywhere">${esc(u.email)}</td><td class="n">${u.attempts}</td><td class="n">${u.best != null ? u.best + '%' : '—'}</td><td class="n">${u.avg != null ? u.avg + '%' : '—'}</td><td style="white-space:nowrap">${fmtD(u.last_attempt || u.last_login) || '—'}</td><td class="qq small">${esc(u.note || '')}</td>
   <td><div class="acts"><button class="btn" type="button" data-edit="${u.id}">Sửa</button>${u.attempts ? `<button class="btn" type="button" data-att="${u.id}">Lượt làm</button>` : ''}${(me && u.id === me.id) || u.isAdmin ? '' : `<button class="btn danger" type="button" data-del="${u.id}">Xóa</button>`}</div></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Không có người học nào khớp.</td></tr>';
}
function userEditor(u) {
  const isNew = !u, canMail = isNew || u.pending;
  openEditor({
    isNew, title: isNew ? 'Thêm người học' : `Sửa người học #${u.id}`,
    note: isNew ? 'Người này đăng nhập bằng Google với đúng Gmail dưới đây sẽ nhận tài khoản (kèm tên và ghi chú) bạn tạo.' : '',
    values: u ? { email: u.email, name: u.name || '', note: u.note || '' } : { email: '', name: '', note: '' },
    rows: [
      [{ n: 'email', l: 'Gmail', type: 'email', ro: !canMail, hint: canMail ? '' : 'tự cập nhật từ Google khi đăng nhập' }],
      [{ n: 'name', l: 'Tên hiển thị', hint: '2–24 ký tự, không trùng; để trống để người học tự đặt' }],
      [{ n: 'note', l: 'Ghi chú', type: 'textarea', hint: 'chỉ quản trị thấy, ví dụ: lớp, nhóm' }],
    ],
    save: (v) => { const body = { name: v.name, note: v.note }; if (canMail) body.email = v.email; return isNew ? api('/admin/users', { method: 'POST', body }) : api('/admin/users/' + u.id, { method: 'PUT', body }); },
    after: () => { loadUsers(); touched('users'); toast(isNew ? 'Đã thêm người học.' : 'Đã lưu.'); if (!isNew && me && u.id === me.id) api('/me').then((j) => { me = j.user; renderMe(); }).catch(() => {}); },
  });
}
$('#usNew').addEventListener('click', () => userEditor(null));
$('#usStatus').addEventListener('change', loadUsers);
$('#usQ').addEventListener('input', () => { clearTimeout(usTimer); usTimer = setTimeout(loadUsers, 300); });
$('#usTable').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const u = usRows.find((x) => x.id === +(b.dataset.edit || b.dataset.att || b.dataset.del)); if (!u) return;
  if (b.dataset.edit) userEditor(u);
  else if (b.dataset.att) { $('#atMode').value = ''; $('#atLevel').value = ''; atPreset = u.id; location.hash = 'quan-tri/xep-hang'; }
  else softDelete('users', u.id, `người học “${u.name || u.email}”`, loadUsers);
});

/* ---------- báo lỗi ---------- */
let rpList = [], rpTimer;
async function loadReports() {
  const p = new URLSearchParams(); [['status', '#rpStatus'], ['type', '#rpType'], ['q', '#rpQ']].forEach(([k, s]) => { const v = $(s).value.trim(); if (v) p.set(k, v); });
  try { rpList = (await api('/admin/reports?' + p)).reports; } catch (err) { $('#rpCount').textContent = err.message; return; }
  $('#rpCount').textContent = `${rpList.length} báo lỗi`;
  $('#rpTable tbody').innerHTML = rpList.map((r) => `<tr><td class="n">${r.id}</td>
   <td><select data-st="${r.id}" aria-label="Trạng thái báo lỗi #${r.id}">${Object.entries(RS).map(([k, l]) => `<option value="${k}" ${r.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td>
   <td>${RT[r.target_type]}${r.target_id ? ' #' + r.target_id : ''}${r.target_gone ? ' <span class="pill mute">đã xóa</span>' : ''}${r.target_text ? `<br><span class="small muted">${esc(trunc(r.target_text.replace(/\[\[|\]\]/g, ''), 90))}</span>` : ''}</td>
   <td class="qq">${r.status === 'new' ? '<span class="pill new">mới</span> ' : ''}${esc(r.message)}${r.admin_note ? `<br><span class="small muted">Ghi chú: ${esc(r.admin_note)}</span>` : ''}</td>
   <td>${esc(r.user_name || r.user_email || 'Khách')}</td><td style="white-space:nowrap">${fmtD(r.created_at)}</td>
   <td><div class="acts"><button class="btn" type="button" data-edit="${r.id}">Sửa</button>${r.target_id && !r.target_gone ? `<button class="btn" type="button" data-open="${r.id}">Mở ${r.target_type === 'question' ? 'câu' : 'thẻ'}</button>` : ''}<button class="btn danger" type="button" data-del="${r.id}">Xóa</button></div></td></tr>`).join('') || '<tr><td colspan="7" class="muted">Không có báo lỗi nào khớp bộ lọc.</td></tr>';
}
const reportBody = (r) => ({ target_type: r.target_type, target_id: r.target_id ?? '', message: r.message, status: r.status, admin_note: r.admin_note || '' });
function reportEditor(r) {
  const isNew = !r;
  openEditor({
    isNew, title: isNew ? 'Ghi lỗi mới' : `Sửa báo lỗi #${r.id}`, note: '',
    values: r ? reportBody(r) : { target_type: 'question', target_id: '', message: '', status: 'new', admin_note: '' },
    rows: [
      [{ n: 'target_type', l: 'Về', type: 'select', opts: Object.entries(RT) }, { n: 'target_id', l: 'Mã câu/thẻ', type: 'number', min: 1, hint: 'bỏ trống nếu “Khác”' }, { n: 'status', l: 'Trạng thái', type: 'select', opts: Object.entries(RS) }],
      [{ n: 'message', l: 'Nội dung lỗi', type: 'textarea', rows: 3 }],
      [{ n: 'admin_note', l: 'Ghi chú xử lý', type: 'textarea', rows: 2, hint: 'chỉ quản trị thấy' }],
    ],
    save: (v) => (isNew ? api('/admin/reports', { method: 'POST', body: v }) : api('/admin/reports/' + r.id, { method: 'PUT', body: v })),
    after: () => { loadReports(); touched('reports'); toast(isNew ? 'Đã ghi lỗi mới.' : 'Đã lưu.'); },
  });
}
async function openTarget(type, id) {
  if (type === 'question') { pendingEditQ = id; location.hash = 'quan-tri/cau-hoi'; return; }
  try { const c = (await api('/admin/flashcards?id=' + id)).cards[0]; if (c) cardEditor(c); else toast(`Thẻ #${id} không còn (có thể đang ở thùng rác).`); } catch (err) { toast(err.message); }
}
$('#rpNew').addEventListener('click', () => reportEditor(null));
['#rpStatus', '#rpType'].forEach((s) => $(s).addEventListener('change', loadReports));
$('#rpQ').addEventListener('input', () => { clearTimeout(rpTimer); rpTimer = setTimeout(loadReports, 300); });
$('#rpTable').addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-st]'); if (!sel) return; const r = rpList.find((x) => x.id === +sel.dataset.st);
  try { await api('/admin/reports/' + r.id, { method: 'PUT', body: { ...reportBody(r), status: sel.value } }); toast(`Báo lỗi #${r.id}: ${RS[sel.value]}.`); loadReports(); touched('reports'); }
  catch (err) { toast(err.message); sel.value = r.status; }
});
$('#rpTable').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const r = rpList.find((x) => x.id === +(b.dataset.edit || b.dataset.open || b.dataset.del)); if (!r) return;
  if (b.dataset.edit) reportEditor(r);
  else if (b.dataset.open) openTarget(r.target_type, r.target_id);
  else softDelete('reports', r.id, `báo lỗi #${r.id}`, loadReports);
});

/* ---------- flashcard ---------- */
let fcList = [], fcTimer;
$('#fcTense').innerHTML = '<option value="">Mọi thì</option>' + T.map((t) => `<option value="${t.id}">${t.vi}</option>`).join('');
$('#fcKind').innerHTML = '<option value="">Mọi loại thẻ</option>' + Object.entries(CK).map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
async function loadCardsAdmin() {
  const p = new URLSearchParams(); [['subject_id', '#fcSubj'], ['tense', '#fcTense'], ['kind', '#fcKind'], ['active', '#fcActive'], ['q', '#fcQ']].forEach(([k, s]) => { const v = $(s).value.trim(); if (v) p.set(k, v); });
  try { fcList = (await api('/admin/flashcards?' + p)).cards; } catch (err) { $('#fcCount').textContent = err.message; return; }
  $('#fcCount').textContent = `${fcList.length} thẻ · người học thấy thẻ theo thứ tự tăng dần`;
  $('#fcTable tbody').innerHTML = fcList.map((c) => `<tr class="${c.active ? '' : 'off'}"><td class="n">${c.sort}<br><span class="small muted">#${c.id}</span></td><td>${esc(subjName(c.subject_id))}<br><span class="small muted">${esc(ptl(c.part, c.topic || TM[c.tense]?.vi))}</span>${c.origin === 'ai' ? ' <span class="pill">AI</span>' : ''}</td><td>${CK[c.kind]}${c.level ? '<br><span class="small muted">' + LV[c.level] + '</span>' : ''}</td><td class="qq">${c.kind === 'cloze' ? gapify(rich(c.front)) : rich(c.front)}</td><td class="qq small back-pre">${rich(trunc(c.back, 220))}</td>
   <td><div class="acts"><button class="btn" type="button" data-edit="${c.id}">Sửa</button><button class="btn" type="button" data-tog="${c.id}">${c.active ? 'Ẩn' : 'Hiện lại'}</button><button class="btn danger" type="button" data-del="${c.id}">Xóa</button></div></td></tr>`).join('') || '<tr><td colspan="6" class="muted">Không có thẻ nào khớp bộ lọc.</td></tr>';
}
function cardEditor(c) {
  const isNew = !c;
  openEditor({
    isNew, title: isNew ? 'Thêm thẻ flashcard' : `Sửa thẻ #${c.id}`,
    note: 'Viết [[chữ]] để tô đậm, xuống dòng được giữ nguyên. Thẻ điền chỗ trống: mặt trước có ___, mặt sau là câu đầy đủ. Thẻ 12 thì (công thức, trường hợp dùng, dấu hiệu) chỉ dùng với môn Tiếng Anh và cần chọn thì.',
    values: c ? { subject_id: c.subject_id || SUBJ.english_id, part: c.part || '', topic: c.topic || '', tense: c.tense || '', kind: c.kind, level: c.level || '', sort: c.sort, active: c.active, front: c.front, back: c.back }
      : { subject_id: +$('#fcSubj').value || curSubj(), part: defPartFor(+$('#fcSubj').value || curSubj()), topic: '', tense: '', kind: $('#fcKind').value || 'qa', level: '', sort: '', active: true, front: '', back: '' },
    rows: [
      [{ n: 'subject_id', l: 'Môn', type: 'select', opts: subList().map((x) => [x.id, x.branch + ' › ' + x.name]) }],
      [{ n: 'part', l: 'Phần bài', hint: `trống = ${DEFAULT_PART}; thẻ thì dùng ${TENSE_PART}` }, { n: 'topic', l: 'Chủ đề', hint: 'bỏ trống nếu chọn thì' }, { n: 'tense', l: 'Thì', type: 'select', hint: 'chỉ với tiếng Anh', opts: [['', '—'], ...tenseOpts] }],
      [{ n: 'kind', l: 'Loại thẻ', type: 'select', opts: Object.entries(CK) }, { n: 'level', l: 'Mức', type: 'select', opts: [['', '—'], [1, 'Dễ'], [2, 'Trung bình'], [3, 'Khó']] }, { n: 'sort', l: 'Thứ tự', type: 'number', hint: 'trống = cuối' }],
      [{ n: 'front', l: 'Mặt trước', type: 'textarea', rows: 2 }],
      [{ n: 'back', l: 'Mặt sau', type: 'textarea', rows: 5 }],
      [{ n: 'active', l: 'Đang dùng (bỏ chọn để ẩn với người học)', type: 'checkbox' }],
    ],
    save: (v) => { const body = { ...v, subject_id: +v.subject_id || null, tense: v.tense || null, part: v.part.trim(), topic: v.topic.trim(), level: v.level ? +v.level : null }; return isNew ? api('/admin/flashcards', { method: 'POST', body }) : api('/admin/flashcards/' + c.id, { method: 'PUT', body }); },
    after: () => { if (asub === 'flashcard') loadCardsAdmin(); touched('flashcards'); toast(isNew ? 'Đã thêm thẻ.' : `Đã lưu thẻ #${c.id}.`); },
  });
}
$('#fcNew').addEventListener('click', () => cardEditor(null));
['#fcSubj', '#fcTense', '#fcKind', '#fcActive'].forEach((s) => $(s).addEventListener('change', loadCardsAdmin));
$('#fcQ').addEventListener('input', () => { clearTimeout(fcTimer); fcTimer = setTimeout(loadCardsAdmin, 300); });
$('#fcTable').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const c = fcList.find((x) => x.id === +(b.dataset.edit || b.dataset.tog || b.dataset.del)); if (!c) return;
  if (b.dataset.edit) cardEditor(c);
  else if (b.dataset.tog) { try { await api('/admin/flashcards/' + c.id, { method: 'PUT', body: { active: !c.active } }); loadCardsAdmin(); touched('flashcards'); } catch (err) { toast(err.message); } }
  else softDelete('flashcards', c.id, `thẻ #${c.id}`, loadCardsAdmin);
});

/* ---------- ngành / môn ---------- */
function fillSubjSelects() {
  for (const [sel, all] of [['#rSubj', 'Mọi môn'], ['#aSubj', 'Mọi môn'], ['#fcSubj', 'Mọi môn']]) {
    const el = $(sel), cur = el.value; el.innerHTML = `<option value="">${all}</option>` + subjOpts(+cur || null);
  }
}
async function reloadSubjects() { await loadSubjects(); fillSubjSelects(); renderScope(); if (view === 'quan-tri' && asub === 'mon-hoc') renderSubjAdmin(); if (view === 'quan-tri') renderATabs(); }
function renderSubjAdmin() {
  const btns = (x, add) => `${add ? `<button class="btn" type="button" data-sj-add="${x.id}">+ Môn</button>` : ''}<button class="btn" type="button" data-sj-ren="${x.id}">Đổi tên</button>${x.id === SUBJ.english_id || (add && x.subjects.some((y) => y.id === SUBJ.english_id)) ? '' : `<button class="btn danger" type="button" data-sj-del="${x.id}">Xóa</button>`}`;
  $('#sjTree').innerHTML = SUBJ.tree.map((n) => `<div class="sjn"><div class="ahead"><h3>${esc(n.name)}</h3><div class="sjs"><span class="acts">${btns(n, true)}</span></div></div>
    <ul class="sjs">${n.subjects.map((x) => `<li><span><b>${esc(x.name)}</b> <span class="small muted">${x.questions} câu · ${x.flashcards} thẻ · ${x.topics.length} chủ đề${x.id === SUBJ.english_id ? ' · phần 12 thì có bản đồ thì' : ''}</span>${(x.parts || []).length ? `<span class="sjp">${x.parts.map((pp) => `<span class="pill">${esc(pp.name)} · ${pp.topics.length} chủ đề, ${pp.questions} câu, ${pp.flashcards} thẻ <button class="linkbtn" type="button" data-pt-ren="${x.id}" data-pt="${esc(pp.name)}">đổi tên</button></span>`).join('')}</span>` : ''}</span><span class="acts">${btns(x, false)}</span></li>`).join('') || '<li class="muted">Chưa có môn nào.</li>'}</ul></div>`).join('')
    || '<p class="muted">Chưa có ngành nào. Bấm “+ Thêm ngành”, hoặc để Claude tự tạo khi bạn gửi bài cần ôn.</p>';
}
const findSj = (id) => SUBJ.tree.find((n) => n.id === id) || subOf(id);
function subjEditor({ id, parent }) {
  const cur = id ? findSj(id) : null, par = parent ? findSj(parent) : null;
  openEditor({
    isNew: !id, title: id ? `Đổi tên “${cur.name}”` : par ? `Thêm môn vào ngành ${par.name}` : 'Thêm ngành',
    note: id || par ? '' : 'Ví dụ: Y dược, Công nghệ thông tin, Ngoại ngữ. Sau đó thêm các môn vào ngành.',
    values: { name: cur ? cur.name : '' }, rows: [[{ n: 'name', l: id ? 'Tên mới' : par ? 'Tên môn' : 'Tên ngành', hint: '2–80 ký tự' }]],
    save: async (v) => { const j = id ? await api('/subjects/' + id, { method: 'PUT', body: { name: v.name } }) : await api('/subjects', { method: 'POST', body: { name: v.name, parent_id: parent || undefined } }); ed.existed = j.subject && j.subject.existed; },
    after: () => { reloadSubjects(); toast(ed.existed ? 'Tên này đã có sẵn, không tạo thêm.' : 'Đã lưu.'); },
  });
}
// Đổi tên phần bài: mọi câu hỏi/thẻ của phần chuyển sang tên mới (trùng tên phần khác = gộp hai phần).
function partEditor(sid, name) {
  openEditor({
    isNew: false, title: `Đổi tên phần “${name}” (${subjName(sid)})`,
    note: name === TENSE_PART && sid === SUBJ.english_id ? `Bản đồ 12 thì chỉ hiện ở phần tên “${TENSE_PART}”.` : 'Gõ tên một phần đã có để gộp hai phần làm một.',
    values: { name }, rows: [[{ n: 'name', l: 'Tên mới', hint: '1–80 ký tự' }]],
    save: async (v) => { const j = await api(`/subjects/${sid}/part`, { method: 'PUT', body: { from: name, to: v.name } }); ed.n = j.updated; if (eqi(sc.p, name)) { sc.p = v.name.trim(); saveScope(); } },
    after: () => { reloadSubjects(); loadCards(); toast(`Đã chuyển ${ed.n} câu hỏi/thẻ sang phần mới.`); },
  });
}
$('#sjNew').addEventListener('click', () => subjEditor({}));
$('#sjTree').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.sjAdd) subjEditor({ parent: +b.dataset.sjAdd });
  else if (b.dataset.sjRen) subjEditor({ id: +b.dataset.sjRen });
  else if (b.dataset.ptRen) partEditor(+b.dataset.ptRen, b.dataset.pt);
  else if (b.dataset.sjDel) { const x = findSj(+b.dataset.sjDel); softDelete('subjects', x.id, `“${x.name}”`, reloadSubjects); }
});

/* ---------- thùng rác ---------- */
let trList = [];
function trInfo(x) {
  const e = x.extra || {};
  if (x.type === 'subjects') return e.parent ? `Môn trong ngành ${esc(e.parent)}` : 'Ngành';
  if (x.type === 'questions') return `${KIND_VI[e.kind] || ''} · ${LV[e.level] || ''}${e.tense ? ' · ' + (TM[e.tense]?.vi || e.tense) : ''}`;
  if (x.type === 'users') return `${esc(e.email)} · ${e.attempts} lượt làm`;
  if (x.type === 'attempts') return `${MODE[e.mode]} · ${LV[e.level]} · ${e.score}/${e.total} (${e.pct}%) · ${fmtD(e.at)}${e.userDeleted ? ' · <b>người học cũng đang ở thùng rác</b>' : ''}`;
  if (x.type === 'flashcards') return `${CK[e.kind] || ''}${e.tense ? ' · ' + (TM[e.tense]?.vi || e.tense) : ''}`;
  return `${RT[e.type] || ''}${e.target ? ' #' + e.target : ''} · ${RS[e.status] || ''}`;
}
async function loadTrash() {
  const t = $('#trType').value;
  try { trList = (await api('/admin/trash' + (t ? '?type=' + t : ''))).items; } catch (err) { $('#trCount').textContent = err.message; return; }
  renderTrash();
}
function renderTrash() {
  $('#trCount').textContent = trList.length ? `${trList.length} mục` : '';
  const eb = $('#trEmpty'), on = armKey === 'trEmpty'; eb.disabled = !trList.length; eb.classList.toggle('armed', on);
  eb.textContent = on ? `Bấm lần nữa: xóa vĩnh viễn ${trList.length} mục` : $('#trType').value ? `Dọn sạch mục “${TT[$('#trType').value]}”` : 'Dọn sạch thùng rác';
  $('#trTable tbody').innerHTML = trList.map((x) => { const k = x.type + ':' + x.id, on2 = armKey === 'p' + k; return `<tr><td><span class="pill">${TT[x.type]}</span> <span class="small muted">#${x.id}</span></td><td class="qq">${esc(trunc(String(x.label || '').replace(/\[\[|\]\]/g, ''), 140))}</td><td class="small">${trInfo(x)}</td><td style="white-space:nowrap">${fmtD(x.deleted_at)}</td><td>${esc(x.deleted_by_name || '—')}</td>
   <td><div class="acts"><button class="btn" type="button" data-restore="${k}">Khôi phục</button><button class="btn danger ${on2 ? 'armed' : ''}" type="button" data-purge="${k}">${on2 ? 'Bấm lần nữa — mất hẳn' : 'Xóa vĩnh viễn'}</button></div></td></tr>`; }).join('')
    || '<tr><td colspan="6" class="muted">Thùng rác trống.</td></tr>';
}
$('#trType').addEventListener('change', loadTrash);
$('#trTable').addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const [type, id] = (b.dataset.restore || b.dataset.purge).split(':');
  if (b.dataset.restore) {
    try { await api(`/admin/trash/${type}/${id}/restore`, { method: 'POST' }); toast(`Đã khôi phục ${TT[type].toLowerCase()} #${id}.`); loadTrash(); touched(type); } catch (err) { toast(err.message); }
  } else {
    if (!armed('p' + type + ':' + id, renderTrash)) return;
    try { await api(`/admin/trash/${type}/${id}`, { method: 'DELETE' }); toast(`Đã xóa vĩnh viễn ${TT[type].toLowerCase()} #${id}.`); loadTrash(); touched(type); } catch (err) { toast(err.message); }
  }
});
$('#trEmpty').addEventListener('click', async () => {
  if (!armed('trEmpty', renderTrash)) return;
  const t = $('#trType').value;
  try { const j = await api('/admin/trash' + (t ? '?type=' + t : ''), { method: 'DELETE' }); const n = Object.values(j.deleted).reduce((a, b) => a + b, 0); toast(`Đã xóa vĩnh viễn ${n} mục.`); loadTrash(); loadSummary(); }
  catch (err) { toast(err.message); }
});

/* ===== điều hướng ===== */
let view = 'flashcard'; const VIEWS = ['flashcard', 'lam-bai', 'ai-moi', 'xep-hang', 'quan-tri'];
function route() {
  const [h, sub] = location.hash.slice(1).split('/'); view = VIEWS.includes(h) ? h : 'flashcard';
  if (view === 'quan-tri' && !(me && me.isAdmin)) view = 'flashcard';
  VIEWS.forEach((v) => $('#v-' + v).classList.toggle('on', v === view));
  document.querySelectorAll('.tabs a').forEach((a) => a.setAttribute('aria-current', a.getAttribute('href') === '#' + view ? 'page' : 'false'));
  if (view === 'lam-bai') { if (run) renderRun(); else renderSetup(); }
  if (view === 'xep-hang') loadBoard();
  if (view === 'flashcard') renderGrid();
  if (view === 'ai-moi') loadLots();
  if (view === 'quan-tri') showAdmin(sub);
  renderScope();
}
addEventListener('hashchange', route);
function refreshAll() { renderGrid(); if (view === 'lam-bai' && !run) renderSetup(); if (view === 'xep-hang') loadBoard(); if (view === 'ai-moi') loadLots(); if (view === 'quan-tri') { if (!(me && me.isAdmin)) location.hash = 'flashcard'; else showAdmin(asub); } }
async function loadStats() { const q = scopeQS(true); try { stats = (await api('/questions/stats' + (q ? '?' + q : ''))).stats; } catch {} if (view === 'lam-bai' && !run) renderSetup(); if (view === 'quan-tri') renderAdmin(); }

/* ===== khởi động ===== */
renderMe(); renderGrid(); buildDeck(); route();
(async () => {
  try { cfg = await api('/config'); online = true; } catch { online = false; }
  if (token) { try { me = (await api('/me')).user; } catch { me = null; } }
  renderMe(); initGoogle();
  await loadSubjects(); fillSubjSelects();
  await Promise.all([loadStats(), loadMine(), loadCards()]);
  route();
})();
})();
