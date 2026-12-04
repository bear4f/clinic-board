// 手术室与光电排班 —— 零依赖 Node 服务（node:http + node:sqlite）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, hashPw, verifyPw, randomPw, today, addDays, ymd, DATA_DIR } from './db.js';
import { xlsx } from './xlsx.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUB = path.join(ROOT, '..', 'public');
const PORT = +process.env.PORT || 8080;
const VERSION = process.env.APP_VERSION || 'dev';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const COOKIE_SECURE = process.env.COOKIE_SECURE === '1';
const SESSION_MS = (+process.env.SESSION_HOURS || 12) * 3600e3;
const COOKIE = 'cb_sid';
const STARTED = Date.now().toString(36);
const db = openDb();

// ---------- 工具 ----------
class HttpErr extends Error { constructor(code, msg, extra) { super(msg); this.code = code; this.extra = extra; } }
const bad = (msg, code = 400, extra) => { throw new HttpErr(code, msg, extra); };
const q = (sql, ...a) => db.prepare(sql).all(...a);
const q1 = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const str = (v, max, name, req = false) => {
  const s = v == null ? '' : String(v).trim();
  if (req && !s) bad(`请填写${name}`);
  if (s.length > max) bad(`${name}过长（最多 ${max} 字）`);
  return s;
};
const int = v => { const n = Number(v); return Number.isInteger(n) ? n : null; };
const getSetting = (k, d = '') => q1('SELECT value FROM settings WHERE key=?', k)?.value ?? d;
const setSetting = (k, v) => run('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)', k, String(v));

// 患者姓名脱敏：周雨晴 → 周**；周女士 → 周女士；病历号 A123456 → ***3456
export function mask(s) {
  s = String(s || '').trim();
  if (!s) return '';
  if (/^[\x00-\x7f]+$/.test(s) && /\d/.test(s)) return '***' + s.slice(-4);
  if (/(先生|女士|小姐|阿姨|叔叔)$/.test(s) && s.length <= 5) return s[0] + s.slice(-2);
  return s[0] + '*'.repeat(Math.min(s.length - 1, 2) || 1);
}

function audit(req, action, target, detail) {
  run('INSERT INTO audit(ts,user_id,username,action,target,detail,ip) VALUES(?,?,?,?,?,?,?)',
    Date.now(), req.user?.id ?? null, req.user?.username ?? null, action, target ?? null,
    detail == null ? null : (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 500), req.ip);
}

// ---------- 会话 ----------
function parseCookies(h = '') {
  const o = {};
  h.split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return o;
}
function setCookie(res, val, maxAgeSec) {
  res.setHeader('Set-Cookie', `${COOKIE}=${val}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSec}${COOKIE_SECURE ? '; Secure' : ''}`);
}
function loadUser(req) {
  const tok = parseCookies(req.headers.cookie)[COOKIE];
  if (!tok) return null;
  const th = sha(tok), now = Date.now();
  const row = q1(`SELECT u.id,u.username,u.name,u.role,u.must_change,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id
                  WHERE s.token_hash=? AND u.active=1`, th);
  if (!row || row.expires_at < now) return null;
  if (row.expires_at - now < SESSION_MS - 60e3) run('UPDATE sessions SET expires_at=? WHERE token_hash=?', now + SESSION_MS, th);
  row.token_hash = th;
  return row;
}
const fails = new Map(); // ip -> {n, until}
function loginLimited(ip) { const f = fails.get(ip); return f && f.until > Date.now() && f.n >= 8; }
function loginFailed(ip) {
  const f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until < Date.now()) { f.n = 0; }
  f.n++; f.until = Date.now() + 15 * 60e3; fails.set(ip, f);
}

// ---------- 数据组装 ----------
const ROLE = { guest: -1, kiosk: -1, viewer: 0, staff: 1, admin: 2 };
const GUEST = { id: 0, username: 'guest', name: '访客', role: 'guest' };
const KIOSK = { id: 0, username: 'kiosk', name: '大屏', role: 'kiosk' };
const publicView = () => getSetting('public_view', '1') === '1';
const maskOn = u => u.role === 'viewer' || u.role === 'guest' || u.role === 'kiosk' || getSetting('mask_patients', '1') === '1';
const hide = u => u.role === 'guest' || u.role === 'kiosk'; // 访客 / 大屏：不返回任何顾客信息和备注
const LIVE = "status NOT IN ('cancelled','rescheduled')"; // 改期的旧预约由新预约代替显示
// 大屏链接：网址里带的密钥（#tv=…），由浏览器放在请求头里发来
function kioskOk(req) {
  const k = String(req.headers['x-kiosk-key'] || ''), want = getSetting('kiosk_key', '');
  return !!(k && want && crypto.timingSafeEqual(Buffer.from(sha(k)), Buffer.from(sha(want))));
}
function bookingOut(b, u) {
  const m = maskOn(u);
  return { id: b.id, type: b.type, project: b.project, resource_id: b.resource_id, doctor_id: b.doctor_id, surgeon_id: b.surgeon_id,
    patient: hide(u) ? '' : m ? mask(b.patient) : b.patient, masked: m && !!b.patient && !hide(u), date: b.date, start: b.start, dur: b.dur, note: hide(u) ? '' : b.note,
    status: b.status, actual_start: b.actual_start, actual_end: b.actual_end, is_demo: !!b.is_demo };
}
function state(req, date) {
  const u = req.user, t = today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) date = t;
  const m = maskOn(u), lim = u.role === 'guest'; // 访客只看手术间/仪器是否在用
  const resources = q('SELECT * FROM resources WHERE active=1 ORDER BY kind,sort,id').map(r => {
    const expect = r.use_booking_id ? q1('SELECT dur FROM bookings WHERE id=?', r.use_booking_id)?.dur ?? null : null;
    return { id: r.id, kind: r.kind, name: r.name, sub: r.sub, icon: r.icon, status: r.status,
      use: r.status !== 'busy' ? null : lim ? { since: r.use_since, expect } : { project: r.use_project, surgeon_id: r.use_surgeon_id, booking_id: r.use_booking_id,
        patient: hide(u) ? '' : m ? mask(r.use_patient) : (r.use_patient || ''), note: hide(u) ? '' : (r.use_note || ''), since: r.use_since, expect } };
  });
  const base = {
    version: VERSION, today: t, date, now: Date.now(),
    me: { id: u.id, username: u.username, name: u.name, role: u.role },
    settings: { clinic_name: getSetting('clinic_name', '手术室与光电排班'), mask: m, public_view: publicView() },
    resources,
  };
  if (lim) return { ...base, limited: true, doctors: [], options: { s: [], l: [] }, bookings: [], todays: [], marks: {} };
  const live = q(`SELECT * FROM bookings WHERE ${LIVE} AND date IN (?,?) ORDER BY start`, date, t);
  const marks = Object.fromEntries(q(`SELECT date,COUNT(*) c FROM bookings WHERE status IN ('scheduled','in_progress','done') AND date BETWEEN ? AND ? GROUP BY date`,
    t, addDays(t, 20)).map(r => [r.date, r.c]));
  return {
    ...base,
    doctors: q('SELECT id,name,title,active FROM doctors ORDER BY sort,id'),
    options: { s: q("SELECT id,label FROM options WHERE kind='s' ORDER BY sort,id"), l: q("SELECT id,label FROM options WHERE kind='l' ORDER BY sort,id") },
    bookings: live.filter(b => b.date === date).map(b => bookingOut(b, u)),
    todays: live.filter(b => b.date === t).map(b => bookingOut(b, u)),
    marks,
  };
}

// ---------- 校验 ----------
function resourceOr404(id) { const r = q1('SELECT * FROM resources WHERE id=? AND active=1', id); if (!r) bad('手术间/仪器不存在', 404); return r; }
function doctorOk(id, name) { const d = q1('SELECT id FROM doctors WHERE id=? AND active=1', id); if (!d) bad(`请选择${name}`); return d.id; }
function checkConflicts(n, excludeId, force) {
  const s = toMin(n.start), e = s + n.dur;
  const rows = q("SELECT b.*, r.name rname FROM bookings b JOIN resources r ON r.id=b.resource_id WHERE b.date=? AND b.status IN ('scheduled','in_progress') AND b.id!=?",
    n.date, excludeId || 0).filter(x => toMin(x.start) < e && s < toMin(x.start) + x.dur);
  const fmt = x => `${x.start}–${minStr(toMin(x.start) + x.dur)}「${x.project}」`;
  const r = rows.find(x => x.resource_id === n.resource_id);
  if (r) bad(`时间冲突：${r.rname} 在 ${fmt(r)} 已有预约`, 409);
  const d = rows.find(x => x.surgeon_id === n.surgeon_id);
  if (d && !force) {
    const dn = q1('SELECT name FROM doctors WHERE id=?', n.surgeon_id)?.name;
    bad(`${dn} 医生在 ${fmt(d)} 已有安排（${d.rname}）`, 409, { soft: true });
  }
}
const minStr = m => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
function bookingInput(body, old) {
  const type = body.type === 'l' ? 'l' : 's';
  const n = {
    type, project: str(body.project, 60, '项目', true), resource_id: int(body.resource_id), doctor_id: int(body.doctor_id),
    surgeon_id: int(body.surgeon_id) || int(body.doctor_id),
    patient: body.patient == null ? (old?.patient ?? '') : str(body.patient, 40, '顾客'),
    date: String(body.date || ''), start: String(body.start || ''), dur: int(body.dur), note: str(body.note, 200, '备注'),
  };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(n.date)) bad('日期格式不正确');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(n.start)) bad('开始时间格式不正确');
  if (!n.dur || n.dur < 5 || n.dur > 720) bad('预估时长需在 5–720 分钟之间');
  const r = resourceOr404(n.resource_id);
  if (r.kind !== (type === 's' ? 'room' : 'device')) bad(type === 's' ? '请选择手术间' : '请选择仪器');
  doctorOk(n.doctor_id, '主诊医生');
  doctorOk(n.surgeon_id, type === 's' ? '手术医生' : '操作医生');
  return n;
}
function useInput(body, r) {
  const project = str(body.project, 60, '当前项目', true);
  const surgeon_id = doctorOk(int(body.surgeon_id), r.kind === 'room' ? '手术医生' : '操作医生');
  let booking_id = int(body.booking_id) || null, patient = body.patient == null ? null : str(body.patient, 40, '顾客');
  if (booking_id) {
    const b = q1("SELECT * FROM bookings WHERE id=? AND status IN ('scheduled','in_progress')", booking_id);
    if (!b) bad('关联的预约不存在或已结束');
    if (b.status === 'in_progress' && r.use_booking_id !== b.id) bad('该预约已在其他地方进行中');
    if (patient == null || patient === '') patient = b.patient;
  }
  return { project, surgeon_id, booking_id, patient, note: str(body.note, 200, '备注') };
}

// ---------- 路由 ----------
const routes = [];
const on = (method, pattern, role, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:id/g, '(\\d+)') + '$'), role, fn });

on('GET', '/healthz', null, () => ({ ok: true, version: VERSION }));

on('POST', '/api/login', null, (req, body, res) => {
  if (loginLimited(req.ip)) bad('尝试次数过多，请 15 分钟后再试', 429);
  const u = q1('SELECT * FROM users WHERE username=? AND active=1', String(body.username || '').trim());
  if (!u || !verifyPw(body.password || '', u.pass_hash)) { loginFailed(req.ip); req.user = null; audit(req, '登录失败', String(body.username || '').slice(0, 40)); bad('账号或密码错误', 401); }
  fails.delete(req.ip);
  const tok = crypto.randomBytes(32).toString('base64url');
  run('DELETE FROM sessions WHERE expires_at<?', Date.now());
  run('INSERT INTO sessions(token_hash,user_id,expires_at,created_at,ip) VALUES(?,?,?,?,?)', sha(tok), u.id, Date.now() + SESSION_MS, Date.now(), req.ip);
  setCookie(res, tok, Math.floor(SESSION_MS / 1000));
  req.user = u; audit(req, '登录');
  return { ok: true, must_change: !!u.must_change };
});
on('POST', '/api/logout', 'any', (req, body, res) => {
  run('DELETE FROM sessions WHERE token_hash=?', req.user.token_hash); setCookie(res, '', 0); return { ok: true };
});
on('GET', '/api/me', 'any', req => ({ id: req.user.id, username: req.user.username, name: req.user.name, role: req.user.role, must_change: !!req.user.must_change, version: VERSION }));
on('POST', '/api/me/password', 'any', req => {
  const b = req.body, u = q1('SELECT * FROM users WHERE id=?', req.user.id);
  if (!verifyPw(b.old || '', u.pass_hash)) bad('原密码不正确');
  const pw = String(b.new || '');
  if (pw.length < 6) bad('新密码至少 6 位');
  run('UPDATE users SET pass_hash=?, must_change=0 WHERE id=?', hashPw(pw), u.id);
  run('DELETE FROM sessions WHERE user_id=? AND token_hash!=?', u.id, req.user.token_hash);
  audit(req, '修改密码'); return { ok: true };
});
// 查看看板：已登录用户，或在允许公开查看时以访客身份（不含顾客信息）
on('GET', '/api/state', null, req => {
  req.user = loadUser(req);
  if (req.user?.must_change) bad('请先修改初始密码', 403, { must_change: true });
  if (!req.user && kioskOk(req)) req.user = KIOSK;
  if (!req.user) { if (!publicView()) bad('请先登录', 401); req.user = GUEST; }
  return state(req, req.query.get('date'));
});

// 手术间 / 仪器：开始、修改、结束
on('POST', '/api/resources/:id/start', 'staff', (req, b, res, id) => {
  const r = resourceOr404(id);
  if (r.status === 'off') bad('已停用，请联系管理员恢复');
  if (r.status === 'busy') bad('正在使用中，请刷新');
  const u = useInput(b, r), now = Date.now();
  db.exec('BEGIN');
  try {
    if (u.booking_id) run("UPDATE bookings SET status='in_progress', actual_start=?, resource_id=?, updated_by=?, updated_at=? WHERE id=?", now, r.id, req.user.id, now, u.booking_id);
    run("UPDATE resources SET status='busy', use_project=?, use_surgeon_id=?, use_booking_id=?, use_patient=?, use_note=?, use_since=?, use_by=? WHERE id=?",
      u.project, u.surgeon_id, u.booking_id, u.patient || '', u.note, now, req.user.id, r.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(req, '开始使用', r.name, { project: u.project, booking: u.booking_id }); return { ok: true };
});
on('POST', '/api/resources/:id/update', 'staff', (req, b, res, id) => {
  const r = resourceOr404(id);
  if (r.status !== 'busy') bad('当前不在使用中');
  const u = useInput(b, r), now = Date.now();
  db.exec('BEGIN');
  try {
    if (r.use_booking_id && r.use_booking_id !== u.booking_id) run("UPDATE bookings SET status='scheduled', actual_start=NULL WHERE id=? AND status='in_progress'", r.use_booking_id);
    if (u.booking_id && u.booking_id !== r.use_booking_id) run("UPDATE bookings SET status='in_progress', actual_start=?, resource_id=?, updated_at=? WHERE id=?", r.use_since, r.id, now, u.booking_id);
    run('UPDATE resources SET use_project=?, use_surgeon_id=?, use_booking_id=?, use_patient=COALESCE(NULLIF(?,\'\'),use_patient), use_note=? WHERE id=?',
      u.project, u.surgeon_id, u.booking_id, u.patient || '', u.note, r.id);
    if (u.booking_id && !u.patient) run("UPDATE resources SET use_patient=(SELECT patient FROM bookings WHERE id=?) WHERE id=?", u.booking_id, r.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(req, '修改当前手术', r.name, { project: u.project, surgeon: u.surgeon_id }); return { ok: true };
});
// 结束使用：写一条使用记录（统计用），关联的预约标记为完成
function endUse(r, end, byUser, auto = 0) {
  db.exec('BEGIN');
  try {
    if (r.use_booking_id) run("UPDATE bookings SET status='done', actual_end=?, updated_by=?, updated_at=? WHERE id=? AND status='in_progress'", end, byUser, Date.now(), r.use_booking_id);
    run('INSERT INTO usage(resource_id,project,surgeon_id,booking_id,date,start,end,auto,by_user) VALUES(?,?,?,?,?,?,?,?,?)',
      r.id, r.use_project || '', r.use_surgeon_id, r.use_booking_id, ymd(new Date(r.use_since)), r.use_since, Math.max(end, r.use_since), auto, byUser);
    run("UPDATE resources SET status='idle', use_project=NULL, use_surgeon_id=NULL, use_booking_id=NULL, use_patient=NULL, use_note=NULL, use_since=NULL, use_by=NULL WHERE id=?", r.id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
on('POST', '/api/resources/:id/end', 'staff', (req, b, res, id) => {
  const r = resourceOr404(id), now = Date.now();
  if (r.status !== 'busy') bad('当前不在使用中');
  endUse(r, now, req.user.id);
  audit(req, '结束使用', r.name, { project: r.use_project, minutes: Math.round((now - r.use_since) / 60e3) }); return { ok: true };
});

// 预约
on('POST', '/api/bookings', 'staff', req => {
  const n = bookingInput(req.body); checkConflicts(n, 0, req.body.force);
  const now = Date.now();
  const id = run(`INSERT INTO bookings(type,project,resource_id,doctor_id,surgeon_id,patient,date,start,dur,note,created_by,updated_by,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, n.type, n.project, n.resource_id, n.doctor_id, n.surgeon_id, n.patient, n.date, n.start, n.dur, n.note,
    req.user.id, req.user.id, now, now).lastInsertRowid;
  audit(req, '新建预约', `#${id}`, `${n.date} ${n.start} ${n.project}`); return { ok: true, id: Number(id) };
});
on('PUT', '/api/bookings/:id', 'staff', (req, b, res, id) => {
  const old = q1('SELECT * FROM bookings WHERE id=?', id); if (!old || old.status === 'cancelled' || old.status === 'rescheduled') bad('预约不存在', 404);
  if (old.status === 'noshow') bad('该预约已标记为顾客未到，请先撤销');
  const n = bookingInput(b, old);
  if (old.status === 'scheduled') checkConflicts(n, id, b.force);
  run(`UPDATE bookings SET type=?,project=?,resource_id=?,doctor_id=?,surgeon_id=?,patient=?,date=?,start=?,dur=?,note=?,updated_by=?,updated_at=? WHERE id=?`,
    n.type, n.project, n.resource_id, n.doctor_id, n.surgeon_id, n.patient, n.date, n.start, n.dur, n.note, req.user.id, Date.now(), id);
  audit(req, '修改预约', `#${id}`, `${n.date} ${n.start} ${n.project}`); return { ok: true };
});
on('POST', '/api/bookings/:id/cancel', 'staff', (req, b, res, id) => {
  const old = q1('SELECT * FROM bookings WHERE id=?', id); if (!old) bad('预约不存在', 404);
  if (old.status === 'in_progress') bad('该预约正在进行中，请先在手术间/仪器处结束使用');
  if (!['scheduled', 'noshow'].includes(old.status)) bad('该预约已完成或已改期，不能取消');
  run("UPDATE bookings SET status='cancelled', updated_by=?, updated_at=? WHERE id=?", req.user.id, Date.now(), id);
  audit(req, '取消预约', `#${id}`, `${old.date} ${old.start} ${old.project}`); return { ok: true };
});
// 顾客未到：释放时段，计入爽约统计；可恢复
on('POST', '/api/bookings/:id/noshow', 'staff', (req, b, res, id) => {
  const old = q1('SELECT * FROM bookings WHERE id=?', id); if (!old) bad('预约不存在', 404);
  if (old.status !== 'scheduled') bad('只有未开始的预约可以标记为未到');
  run("UPDATE bookings SET status='noshow', updated_by=?, updated_at=? WHERE id=?", req.user.id, Date.now(), id);
  audit(req, '标记顾客未到', `#${id}`, `${old.date} ${old.start} ${old.project}`); return { ok: true };
});
on('POST', '/api/bookings/:id/restore', 'staff', (req, b, res, id) => {
  const old = q1('SELECT * FROM bookings WHERE id=?', id); if (!old) bad('预约不存在', 404);
  if (old.status !== 'noshow') bad('该预约不是“未到”状态');
  checkConflicts(old, id, true);
  run("UPDATE bookings SET status='scheduled', updated_by=?, updated_at=? WHERE id=?", req.user.id, Date.now(), id);
  audit(req, '撤销未到', `#${id}`); return { ok: true };
});
// 改期：原预约标记“已改期”（计入统计），按新日期时间生成一条新预约
on('POST', '/api/bookings/:id/reschedule', 'staff', (req, b, res, id) => {
  const old = q1('SELECT * FROM bookings WHERE id=?', id); if (!old) bad('预约不存在', 404);
  if (!['scheduled', 'noshow'].includes(old.status)) bad('只有未开始或未到的预约可以改期');
  const n = bookingInput({ ...old, patient: null, resource_id: b.resource_id ?? old.resource_id, date: b.date, start: b.start, dur: b.dur ?? old.dur }, old);
  if (n.date === old.date && n.start === old.start && n.resource_id === old.resource_id) bad('请选择新的日期或时间');
  checkConflicts(n, id, b.force);
  const now = Date.now();
  db.exec('BEGIN');
  let nid;
  try {
    nid = Number(run(`INSERT INTO bookings(type,project,resource_id,doctor_id,surgeon_id,patient,date,start,dur,note,is_demo,created_by,updated_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, n.type, n.project, n.resource_id, n.doctor_id, n.surgeon_id, n.patient, n.date, n.start, n.dur, n.note,
      old.is_demo, req.user.id, req.user.id, now, now).lastInsertRowid);
    run("UPDATE bookings SET status='rescheduled', moved_to=?, updated_by=?, updated_at=? WHERE id=?", nid, req.user.id, now, id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(req, '预约改期', `#${id} → #${nid}`, `${old.date} ${old.start} → ${n.date} ${n.start} ${n.project}`); return { ok: true, id: nid };
});
on('GET', '/api/bookings/:id/patient', 'staff', (req, b, res, id) => {
  const x = q1('SELECT patient FROM bookings WHERE id=?', id); if (!x) bad('预约不存在', 404);
  audit(req, '查看顾客信息', `#${id}`); return { patient: x.patient };
});

// ---------- 统计 ----------
const nowMinSrv = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
function rangeDays(from, to) {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from || '') || !re.test(to || '') || from > to) bad('日期范围不正确');
  const days = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5) + 1;
  if (days > 366) bad('统计范围最多一年');
  return days;
}
const useMin = x => Math.max(0, Math.round((x.end - x.start) / 60e3));
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
function stats(from, to) {
  const days = rangeDays(from, to), t = today(), nm = nowMinSrv(), openH = +getSetting('open_hours', '10') || 10;
  const bks = q('SELECT * FROM bookings WHERE date BETWEEN ? AND ?', from, to);
  const use = q('SELECT * FROM usage WHERE date BETWEEN ? AND ?', from, to);
  const valid = b => b.status !== 'cancelled' && b.status !== 'rescheduled';
  const cnt = st => bks.filter(b => b.status === st).length;
  const done = cnt('done'), noshow = cnt('noshow');
  const summary = {
    days, open_hours: openH, booked: bks.filter(valid).length, done, noshow, rescheduled: cnt('rescheduled'), cancelled: cnt('cancelled'),
    pending: bks.filter(b => b.status === 'scheduled' && (b.date < t || (b.date === t && toMin(b.start) + b.dur < nm))).length,
    uses: use.length, minutes: sum(use, useMin), auto: use.filter(x => x.auto).length, noshow_rate: done + noshow ? noshow / (done + noshow) : 0,
  };
  const resources = q('SELECT id,kind,name,active FROM resources ORDER BY kind DESC,sort,id').map(r => {
    const us = use.filter(x => x.resource_id === r.id), m = sum(us, useMin);
    return { id: r.id, kind: r.kind, name: r.name, active: r.active, uses: us.length, minutes: m, util: m / (days * openH * 60),
      booked: bks.filter(b => b.resource_id === r.id && valid(b)).length };
  }).filter(r => r.active || r.uses);
  const doctors = q('SELECT id,name,title,active FROM doctors ORDER BY sort,id').map(d => {
    const us = use.filter(x => x.surgeon_id === d.id);
    return { id: d.id, name: d.name, title: d.title, active: d.active, ops: us.length, minutes: sum(us, useMin),
      main: bks.filter(b => b.doctor_id === d.id && valid(b)).length, noshow: bks.filter(b => b.doctor_id === d.id && b.status === 'noshow').length };
  }).filter(d => d.active || d.ops || d.main);
  const kindOf = Object.fromEntries(q('SELECT id,kind FROM resources').map(r => [r.id, r.kind]));
  const pm = new Map();
  use.forEach(x => { const k = x.project || '（未填）'; const o = pm.get(k) || { project: k, kind: kindOf[x.resource_id], count: 0, minutes: 0 }; o.count++; o.minutes += useMin(x); pm.set(k, o); });
  const projects = [...pm.values()].sort((a, b) => b.count - a.count || b.minutes - a.minutes);
  const daily = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const us = use.filter(x => x.date === d);
    daily.push({ date: d, uses: us.length, minutes: sum(us, useMin), noshow: bks.filter(b => b.date === d && b.status === 'noshow').length });
  }
  return { from, to, summary, resources, doctors, projects, daily };
}
on('GET', '/api/stats', 'viewer', req => stats(req.query.get('from'), req.query.get('to')));
const ST_CN = { scheduled: '已预约', in_progress: '进行中', done: '已完成', cancelled: '已取消', noshow: '顾客未到', rescheduled: '已改期' };
on('GET', '/api/stats.xlsx', 'viewer', (req, b, res) => {
  const from = req.query.get('from'), to = req.query.get('to'), s = stats(from, to), u = req.user, m = maskOn(u);
  const docN = Object.fromEntries(q('SELECT id,name FROM doctors').map(d => [d.id, d.name]));
  const resN = Object.fromEntries(q('SELECT id,name FROM resources').map(r => [r.id, r.name]));
  const pct = x => Math.round(x * 1000) / 10, hrs = x => Math.round(x / 6) / 10;
  const tm = ms => { const d = new Date(ms); return `${ymd(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const S0 = s.summary;
  const sheets = [
    { name: '汇总', widths: [22, 16], rows: [['项目', '数值'], ['统计范围', `${from} 至 ${to}`], ['天数', S0.days], ['有效预约（不含取消/改期）', S0.booked],
      ['已完成', S0.done], ['顾客未到', S0.noshow], ['爽约率 %', pct(S0.noshow_rate)], ['改期', S0.rescheduled], ['取消', S0.cancelled],
      ['已过时间未处理', S0.pending], ['实际使用次数', S0.uses], ['实际使用小时', hrs(S0.minutes)], ['其中自动结束（忘记点结束）', S0.auto], ['每日开放时长（小时，计算利用率用）', S0.open_hours]] },
    { name: '手术间与仪器', widths: [16, 10, 10, 12, 12, 12], rows: [['名称', '类型', '预约数', '使用次数', '使用小时', '利用率 %'],
      ...s.resources.map(r => [r.name, r.kind === 'room' ? '手术间' : '光电仪器', r.booked, r.uses, hrs(r.minutes), pct(r.util)])] },
    { name: '医生', widths: [12, 12, 14, 14, 12, 10], rows: [['医生', '职称', '主刀/操作台数', '主刀/操作小时', '主诊预约数', '未到'],
      ...s.doctors.map(d => [d.name, d.title, d.ops, hrs(d.minutes), d.main, d.noshow])] },
    { name: '项目排行', widths: [6, 18, 10, 10, 12], rows: [['排名', '项目', '类型', '次数', '小时'],
      ...s.projects.map((p, i) => [i + 1, p.project, p.kind === 'device' ? '光电' : '手术', p.count, hrs(p.minutes)])] },
    { name: '每日', widths: [12, 10, 10, 10], rows: [['日期', '使用次数', '使用小时', '未到'], ...s.daily.map(d => [d.date, d.uses, hrs(d.minutes), d.noshow])] },
    { name: '使用记录', widths: [12, 14, 16, 10, 18, 18, 8, 10], rows: [['日期', '手术间/仪器', '项目', '医生', '开始', '结束', '分钟', '备注'],
      ...q('SELECT * FROM usage WHERE date BETWEEN ? AND ? ORDER BY start', from, to).map(x => [x.date, resN[x.resource_id] || '', x.project, docN[x.surgeon_id] || '', tm(x.start), tm(x.end), useMin(x), x.auto ? '自动结束' : ''])] },
    { name: '预约明细', widths: [12, 7, 7, 6, 16, 14, 10, 10, 10, 10, 24], rows: [['日期', '开始', '分钟', '类型', '项目', '手术间/仪器', '主诊', '手术/操作', '顾客', '状态', '备注'],
      ...q('SELECT * FROM bookings WHERE date BETWEEN ? AND ? ORDER BY date,start', from, to).map(x => [x.date, x.start, x.dur, x.type === 's' ? '手术' : '光电', x.project,
        resN[x.resource_id] || '', docN[x.doctor_id] || '', docN[x.surgeon_id] || '', m ? mask(x.patient) : x.patient, ST_CN[x.status] || x.status, x.note])] },
  ];
  const buf = xlsx(sheets);
  audit(req, '导出统计', `${from} 至 ${to}`);
  res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="stats.xlsx"; filename*=UTF-8''${encodeURIComponent(`排班统计_${from}_${to}.xlsx`)}` });
  res.end(buf);
});
// 打印排班表：工作人员打印时显示顾客全名（记录日志），只读账号仍脱敏
on('GET', '/api/print', 'viewer', req => {
  const date = req.query.get('date') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) bad('日期格式不正确');
  const full = ROLE[req.user.role] >= ROLE.staff;
  const rows = q("SELECT * FROM bookings WHERE date=? AND status IN ('scheduled','in_progress','done') ORDER BY start", date)
    .map(b => ({ ...bookingOut(b, req.user), patient: full ? b.patient : mask(b.patient) }));
  if (full) audit(req, '打印排班表', date, `${rows.length} 条`);
  return { date, rows };
});

// ---------- 管理员 ----------
on('GET', '/api/admin/overview', 'admin', () => ({
  users: q('SELECT id,username,name,role,active,must_change,created_at FROM users ORDER BY id'),
  resources: q('SELECT id,kind,name,sub,icon,status,sort FROM resources WHERE active=1 ORDER BY kind,sort,id'),
  settings: { clinic_name: getSetting('clinic_name'), mask_patients: getSetting('mask_patients', '1') === '1', public_view: publicView(), retention_days: +getSetting('retention_days', '180'),
    open_hours: +getSetting('open_hours', '10'), kiosk_key: getSetting('kiosk_key', '') },
  demo: q1('SELECT (SELECT COUNT(*) FROM bookings WHERE is_demo=1)+(SELECT COUNT(*) FROM doctors WHERE is_demo=1 AND active=1) c').c,
  backups: listBackups().slice(0, 5),
}));
on('GET', '/api/admin/audit', 'admin', () => q('SELECT ts,username,action,target,detail,ip FROM audit ORDER BY id DESC LIMIT 300'));
on('POST', '/api/admin/resources', 'admin', req => {
  const b = req.body, kind = b.kind === 'device' ? 'device' : 'room';
  const name = str(b.name, 30, '名称', true), icon = ['or', 'u', 'r', 'l'].includes(b.icon) ? b.icon : (kind === 'room' ? 'or' : 'l');
  const sort = (q1('SELECT MAX(sort) m FROM resources WHERE kind=?', kind).m ?? 0) + 1;
  run('INSERT INTO resources(kind,name,sub,icon,sort) VALUES(?,?,?,?,?)', kind, name, str(b.sub, 40, '说明'), icon, sort);
  audit(req, kind === 'room' ? '新增手术间' : '新增仪器', name); return { ok: true };
});
on('PUT', '/api/admin/resources/:id', 'admin', (req, b, res, id) => {
  const r = resourceOr404(id);
  const name = b.name == null ? r.name : str(b.name, 30, '名称', true), sub = b.sub == null ? r.sub : str(b.sub, 40, '说明');
  let status = r.status;
  if (b.status === 'off' || b.status === 'idle') { if (r.status === 'busy') bad('使用中，不能直接改状态，请先结束使用'); status = b.status; }
  run('UPDATE resources SET name=?, sub=?, status=?, sort=COALESCE(?,sort) WHERE id=?', name, sub, status, int(b.sort), id);
  audit(req, '修改手术间/仪器', name, { status }); return { ok: true };
});
on('DELETE', '/api/admin/resources/:id', 'admin', (req, b, res, id) => {
  const r = resourceOr404(id); if (r.status === 'busy') bad('使用中，不能删除');
  const n = q1("SELECT COUNT(*) c FROM bookings WHERE resource_id=? AND status='scheduled' AND date>=?", id, today()).c;
  if (n && !b.force) bad(`还有 ${n} 个未来预约使用它，请先调整这些预约`, 409);
  run('UPDATE resources SET active=0 WHERE id=?', id); audit(req, '删除手术间/仪器', r.name); return { ok: true };
});
on('POST', '/api/admin/doctors', 'admin', req => {
  const name = str(req.body.name, 20, '医生姓名', true), title = str(req.body.title, 20, '职称');
  run('INSERT INTO doctors(name,title,sort) VALUES(?,?,?)', name, title, (q1('SELECT MAX(sort) m FROM doctors').m ?? 0) + 1);
  audit(req, '新增医生', name); return { ok: true };
});
on('PUT', '/api/admin/doctors/:id', 'admin', (req, b, res, id) => {
  const d = q1('SELECT * FROM doctors WHERE id=?', id); if (!d) bad('医生不存在', 404);
  run('UPDATE doctors SET name=?, title=? WHERE id=?', str(b.name ?? d.name, 20, '医生姓名', true), str(b.title ?? d.title, 20, '职称'), id);
  audit(req, '修改医生', d.name); return { ok: true };
});
// 拖动排序：按传入的 id 顺序重写 sort
on('PUT', '/api/admin/order', 'admin', req => {
  const kind = req.body.kind, ids = Array.isArray(req.body.ids) ? req.body.ids.map(int) : [];
  if (!['doctor', 'room', 'device'].includes(kind) || !ids.length || ids.some(x => !x) || ids.length > 500) bad('排序参数错误');
  const stmt = kind === 'doctor' ? db.prepare('UPDATE doctors SET sort=? WHERE id=?') : db.prepare('UPDATE resources SET sort=? WHERE id=? AND kind=?');
  db.exec('BEGIN');
  try { ids.forEach((id, i) => kind === 'doctor' ? stmt.run(i, id) : stmt.run(i, id, kind)); db.exec('COMMIT'); }
  catch (e) { db.exec('ROLLBACK'); throw e; }
  audit(req, '调整顺序', { doctor: '医生', room: '手术间', device: '光电仪器' }[kind]); return { ok: true };
});
on('DELETE', '/api/admin/doctors/:id', 'admin', (req, b, res, id) => {
  const d = q1('SELECT * FROM doctors WHERE id=?', id); if (!d) bad('医生不存在', 404);
  run('UPDATE doctors SET active=0 WHERE id=?', id); audit(req, '停用医生', d.name); return { ok: true };
});
on('POST', '/api/admin/options', 'admin', req => {
  const kind = req.body.kind === 'l' ? 'l' : 's', label = str(req.body.label, 30, '项目名称', true);
  run('INSERT INTO options(kind,label,sort) VALUES(?,?,?)', kind, label, (q1('SELECT MAX(sort) m FROM options WHERE kind=?', kind).m ?? 0) + 1);
  audit(req, '新增项目选项', label); return { ok: true };
});
on('DELETE', '/api/admin/options/:id', 'admin', (req, b, res, id) => {
  const o = q1('SELECT * FROM options WHERE id=?', id); run('DELETE FROM options WHERE id=?', id);
  audit(req, '删除项目选项', o?.label); return { ok: true };
});
on('POST', '/api/admin/users', 'admin', req => {
  const b = req.body, username = str(b.username, 30, '登录账号', true);
  if (!/^[A-Za-z0-9_.-]{2,30}$/.test(username)) bad('登录账号只能用字母、数字、下划线、点和横线');
  if (q1('SELECT id FROM users WHERE username=?', username)) bad('该账号已存在');
  const role = ['admin', 'staff', 'viewer'].includes(b.role) ? b.role : 'staff', pw = randomPw();
  run('INSERT INTO users(username,name,role,pass_hash,must_change,created_at) VALUES(?,?,?,?,1,?)', username, str(b.name, 20, '姓名', true), role, hashPw(pw), Date.now());
  audit(req, '新增账号', username, { role }); return { ok: true, password: pw };
});
function guardLastAdmin(id, nextRole, nextActive) {
  const u = q1('SELECT * FROM users WHERE id=?', id); if (!u) bad('账号不存在', 404);
  if (u.role === 'admin' && (nextRole !== 'admin' || !nextActive) && q1("SELECT COUNT(*) c FROM users WHERE role='admin' AND active=1").c <= 1) bad('至少保留一个启用的管理员');
  return u;
}
on('PUT', '/api/admin/users/:id', 'admin', (req, b, res, id) => {
  const cur = q1('SELECT * FROM users WHERE id=?', id); if (!cur) bad('账号不存在', 404);
  const role = ['admin', 'staff', 'viewer'].includes(b.role) ? b.role : cur.role, active = b.active == null ? cur.active : (b.active ? 1 : 0);
  guardLastAdmin(id, role, active);
  run('UPDATE users SET name=?, role=?, active=? WHERE id=?', str(b.name ?? cur.name, 20, '姓名', true), role, active, id);
  if (!active) run('DELETE FROM sessions WHERE user_id=?', id);
  audit(req, '修改账号', cur.username, { role, active }); return { ok: true };
});
on('POST', '/api/admin/users/:id/reset', 'admin', (req, b, res, id) => {
  const u = q1('SELECT * FROM users WHERE id=?', id); if (!u) bad('账号不存在', 404);
  const pw = randomPw(); run('UPDATE users SET pass_hash=?, must_change=1 WHERE id=?', hashPw(pw), id);
  run('DELETE FROM sessions WHERE user_id=?', id); audit(req, '重置密码', u.username); return { ok: true, password: pw };
});
on('PUT', '/api/admin/settings', 'admin', req => {
  const b = req.body;
  if (b.clinic_name != null) setSetting('clinic_name', str(b.clinic_name, 30, '机构名称', true));
  if (b.mask_patients != null) setSetting('mask_patients', b.mask_patients ? '1' : '0');
  if (b.public_view != null) setSetting('public_view', b.public_view ? '1' : '0');
  if (b.open_hours != null) { const n = Number(b.open_hours); if (!(n >= 1 && n <= 24)) bad('每日开放时长需在 1–24 小时之间'); setSetting('open_hours', n); }
  if (b.retention_days != null) { const n = int(b.retention_days); if (n == null || n < 0 || n > 3650) bad('保留天数需在 0–3650 之间'); setSetting('retention_days', n); }
  audit(req, '修改系统设置', null, b); return { ok: true };
});
on('POST', '/api/admin/kiosk', 'admin', req => {
  const on = !!req.body.on, key = on ? crypto.randomBytes(18).toString('base64url') : '';
  setSetting('kiosk_key', key); audit(req, on ? '生成大屏链接' : '关闭大屏链接'); return { ok: true, kiosk_key: key };
});
on('POST', '/api/admin/clear-demo', 'admin', req => {
  run("DELETE FROM bookings WHERE is_demo=1 AND status!='in_progress'");
  run('DELETE FROM usage WHERE is_demo=1');
  run('UPDATE doctors SET active=0 WHERE is_demo=1');
  audit(req, '清除示例数据'); return { ok: true };
});
on('POST', '/api/admin/backup', 'admin', req => { const f = backup('manual'); audit(req, '手动备份', f); return { ok: true, file: f }; });

// ---------- 维护任务：自动备份 + 过期患者信息匿名化 ----------
const BK_DIR = path.join(DATA_DIR, 'backups');
function listBackups() { try { return fs.readdirSync(BK_DIR).filter(f => f.endsWith('.db')).sort().reverse(); } catch { return []; } }
export function backup(tag = 'auto') {
  fs.mkdirSync(BK_DIR, { recursive: true });
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const f = `clinic-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${tag}.db`;
  db.exec(`VACUUM INTO '${path.join(BK_DIR, f).replace(/'/g, "''")}'`);
  const keep = +process.env.BACKUP_KEEP || 30;
  listBackups().filter(x => x.endsWith('-auto.db')).slice(keep).forEach(x => fs.rmSync(path.join(BK_DIR, x), { force: true }));
  return f;
}
function maintenance() {
  try {
    const days = +getSetting('retention_days', '180');
    if (days > 0) {
      const cut = addDays(today(), -days);
      const n = run("UPDATE bookings SET patient='', note='' WHERE date<? AND (patient!='' OR note!='')", cut).changes;
      if (n) { audit({ ip: 'system' }, '自动匿名化', null, `${n} 条 ${cut} 之前的预约`); }
    }
    run('DELETE FROM sessions WHERE expires_at<?', Date.now());
    // 隔天还没点“结束使用”的手术间/仪器：按预估时长自动结束，并记日志
    const now = Date.now(), t = today();
    q("SELECT * FROM resources WHERE status='busy'").forEach(r => {
      if (!r.use_since || ymd(new Date(r.use_since)) >= t || now - r.use_since < 4 * 3600e3) return;
      const dur = (r.use_booking_id && q1('SELECT dur FROM bookings WHERE id=?', r.use_booking_id)?.dur) || 120;
      endUse(r, Math.min(now, r.use_since + dur * 60e3), null, 1);
      audit({ ip: 'system' }, '自动结束使用', r.name, `${r.use_project}（前一天未点结束，按预估 ${dur} 分钟记录）`);
    });
    const last = getSetting('last_backup_day', '');
    if (last !== today()) { backup('auto'); setSetting('last_backup_day', today()); }
  } catch (e) { console.error('[maintenance]', e); }
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
function security(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (COOKIE_SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}
function sendJson(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(s);
}
function serveStatic(req, res, p) {
  if (p === '/') p = '/index.html';
  const f = path.normalize(path.join(PUB, p));
  if (!f.startsWith(PUB + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(f, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found'); }
    // 缓存策略：页面每次都向服务器确认；脚本和样式带版本号（?v=），更新后网址变化，
    // 不会被浏览器或 Cloudflare 缓存住旧版本
    let cache = 'no-cache';
    if (p === '/index.html') {
      const v = encodeURIComponent(VERSION === 'dev' ? STARTED : VERSION);
      buf = Buffer.from(buf.toString('utf8').replace(/(src|href)="(app\.js|app\.css)"/g, `$1="$2?v=${v}"`));
      cache = 'no-cache, no-store';
    } else if (req.url.includes('?v=')) cache = 'public, max-age=31536000, immutable';
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': cache });
    res.end(buf);
  });
}
function readBody(req) {
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > 65536) { no(new HttpErr(413, '请求过大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!chunks.length) return ok({}); try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { no(new HttpErr(400, '请求格式错误')); } });
    req.on('error', no);
  });
}

const server = http.createServer(async (req, res) => {
  security(res);
  const url = new URL(req.url, 'http://x');
  // 经 Caddy 反代时用它给出的真实访客 IP（已识别 Cloudflare 的 CF-Connecting-IP）
  req.ip = (TRUST_PROXY && (String(req.headers['x-real-ip'] || '').trim() || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim())) || req.socket.remoteAddress;
  req.query = url.searchParams;
  const p = url.pathname;
  if (!p.startsWith('/api/') && p !== '/healthz') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, p);
  }
  try {
    let m, route = null;
    for (const r of routes) if (r.method === req.method && (m = p.match(r.re))) { route = r; break; }
    if (!route) bad('接口不存在', 404);
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') bad('请求被拒绝', 403); // 防 CSRF
    req.body = req.method === 'GET' ? {} : await readBody(req);
    if (route.role) {
      req.user = loadUser(req);
      if (!req.user) bad('请先登录', 401);
      if (route.role !== 'any') {
        if (req.user.must_change) bad('请先修改初始密码', 403, { must_change: true });
        if (ROLE[req.user.role] < ROLE[route.role]) bad(route.role === 'admin' ? '仅管理员可操作' : '当前账号只能查看，不能修改', 403);
      }
    }
    const out = await route.fn(req, req.body, res, m[1] ? Number(m[1]) : undefined);
    if (!res.headersSent) sendJson(res, 200, out ?? { ok: true });
  } catch (e) {
    if (e instanceof HttpErr) return sendJson(res, e.code, { error: e.message, ...(e.extra || {}) });
    console.error(e); sendJson(res, 500, { error: '服务器内部错误' });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  maintenance();
  const mt = setInterval(maintenance, 3600e3); mt.unref();
  server.listen(PORT, () => console.log(`[clinic-board ${VERSION}] listening on :${PORT}, data=${DATA_DIR}`));
  const stop = () => { server.close(); try { db.close(); } catch {} process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
