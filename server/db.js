// 数据库：SQLite（Node 内置 node:sqlite），单文件，位于 DATA_DIR/clinic.db
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
export const DB_FILE = path.join(DATA_DIR, 'clinic.db');

const pad = n => String(n).padStart(2, '0');
export const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
export const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };

export function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${h.toString('base64')}`;
}
export function verifyPw(pw, stored) {
  try {
    const [, s, h] = String(stored).split('$');
    const want = Buffer.from(h, 'base64');
    const got = crypto.scryptSync(String(pw), Buffer.from(s, 'base64'), want.length, { N: 16384, r: 8, p: 1 });
    return crypto.timingSafeEqual(want, got);
  } catch { return false; }
}
// 生成易读随机密码（去掉易混淆字符）
export function randomPw(len = 8) {
  const cs = 'abcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.randomBytes(len), b => cs[b % cs.length]).join('');
}

// 只增不删的迁移：旧版本代码也能读新库，方便回滚
const MIGRATIONS = [
  `CREATE TABLE users(
     id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
     role TEXT NOT NULL CHECK(role IN ('admin','staff','viewer')),
     pass_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, must_change INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL);
   CREATE TABLE sessions(token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, ip TEXT);
   CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE resources(
     id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('room','device')), name TEXT NOT NULL, sub TEXT NOT NULL DEFAULT '',
     icon TEXT NOT NULL DEFAULT 'or', sort INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'idle', active INTEGER NOT NULL DEFAULT 1,
     use_project TEXT, use_surgeon_id INTEGER, use_booking_id INTEGER, use_patient TEXT, use_note TEXT, use_since INTEGER, use_by INTEGER);
   CREATE TABLE doctors(id INTEGER PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, is_demo INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE options(id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('s','l')), label TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE bookings(
     id INTEGER PRIMARY KEY, type TEXT NOT NULL CHECK(type IN ('s','l')), project TEXT NOT NULL, resource_id INTEGER NOT NULL,
     doctor_id INTEGER NOT NULL, surgeon_id INTEGER NOT NULL, patient TEXT NOT NULL DEFAULT '', date TEXT NOT NULL, start TEXT NOT NULL,
     dur INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'scheduled',
     actual_start INTEGER, actual_end INTEGER, is_demo INTEGER NOT NULL DEFAULT 0,
     created_by INTEGER, updated_by INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX bookings_date ON bookings(date);
   CREATE TABLE audit(id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, user_id INTEGER, username TEXT, action TEXT NOT NULL, target TEXT, detail TEXT, ip TEXT);
   CREATE INDEX audit_ts ON audit(ts);`,
  // v2：实际使用记录（每次“开始→结束”一条，用于统计）；预约改期去向
  `CREATE TABLE usage(
     id INTEGER PRIMARY KEY, resource_id INTEGER NOT NULL, project TEXT NOT NULL, surgeon_id INTEGER, booking_id INTEGER,
     date TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, auto INTEGER NOT NULL DEFAULT 0, by_user INTEGER, is_demo INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX usage_date ON usage(date);
   ALTER TABLE bookings ADD COLUMN moved_to INTEGER;`,
];

export function openDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  let v = db.prepare('PRAGMA user_version').get().user_version;
  const fresh = v === 0;
  for (; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[v]);
    db.exec(`PRAGMA user_version=${v + 1}`);
    db.exec('COMMIT');
  }
  if (fresh) { seed(db); if (process.env.SEED_DEMO === '1') seedHistory(db); }
  ensureAdmin(db);
  return db;
}

function ensureAdmin(db) {
  if (db.prepare("SELECT COUNT(*) c FROM users WHERE role='admin' AND active=1").get().c) return;
  const username = (process.env.ADMIN_USER || 'admin').trim();
  let pw = process.env.ADMIN_PASSWORD;
  const generated = !pw;
  if (generated) pw = randomPw();
  const ex = db.prepare('SELECT id FROM users WHERE username=?').get(username);
  if (ex) db.prepare("UPDATE users SET role='admin', active=1, pass_hash=?, must_change=1 WHERE id=?").run(hashPw(pw), ex.id);
  else db.prepare("INSERT INTO users(username,name,role,pass_hash,must_change,created_at) VALUES(?,?,?,?,1,?)").run(username, '管理员', 'admin', hashPw(pw), Date.now());
  console.log(`[init] 管理员账号：${username}  初始密码：${generated ? pw : '（见 .env 中 ADMIN_PASSWORD）'}  首次登录需修改密码`);
}

function seed(db) {
  const set = db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)');
  set.run('clinic_name', process.env.CLINIC_NAME || '手术室与光电排班');
  set.run('mask_patients', '1');
  set.run('retention_days', '180');
  const r = db.prepare('INSERT INTO resources(kind,name,sub,icon,sort) VALUES(?,?,?,?,?)');
  [['1号手术间', '百级层流 · 大手术'], ['2号手术间', '千级 · 眼鼻整形'], ['3号手术间', '千级 · 眼鼻整形'],
   ['4号手术间', '吸脂 · 脂肪填充'], ['5号手术间', '局麻小手术'], ['6号手术间', '局麻小手术']]
    .forEach(([n, s], i) => r.run('room', n, s, 'or', i));
  [['超声炮', '光电治疗室 A', 'u'], ['热玛吉', '光电治疗室 A', 'r'], ['皮秒激光', '光电治疗室 B', 'l'],
   ['光子嫩肤', '光电治疗室 B', 'l'], ['黄金微针', '光电治疗室 C', 'r'], ['CO₂点阵激光', '光电治疗室 C', 'l']]
    .forEach(([n, s, ic], i) => r.run('device', n, s, ic, i));
  const o = db.prepare('INSERT INTO options(kind,label,sort) VALUES(?,?,?)');
  ['双眼皮全切', '双眼皮埋线', '开眼角', '隆鼻', '鼻综合', '眼袋', '吸脂', '脂肪填充', '面部提升', '假体取出']
    .forEach((l, i) => o.run('s', l, i));
  ['超声炮 全面部', '超声炮 眼周', '热玛吉 全面部', '热玛吉 眼周', '皮秒祛斑', '光子嫩肤', '黄金微针', '点阵激光']
    .forEach((l, i) => o.run('l', l, i));
  if (process.env.SEED_DEMO !== '1') return;
  // 示例数据（is_demo=1，可在“管理 → 系统设置”一键清除）
  const d = db.prepare('INSERT INTO doctors(name,title,sort,is_demo) VALUES(?,?,?,1)');
  [['张明远', '主任医师'], ['李静', '副主任医师'], ['王浩然', '主治医师'], ['陈悦', '皮肤科医师'], ['刘思琪', '皮肤科医师']]
    .forEach(([n, t], i) => d.run(n, t, i));
  const t0 = today(), t1 = addDays(t0, 1), now = Date.now();
  const b = db.prepare(`INSERT INTO bookings(type,project,resource_id,doctor_id,surgeon_id,patient,date,start,dur,note,is_demo,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,1,?,?)`);
  [['s', '面部提升', 1, 1, 1, '周女士', t0, '08:30', 180, '全麻'], ['s', '双眼皮全切', 3, 2, 2, '林女士', t0, '10:00', 90, ''],
   ['l', '超声炮 全面部', 7, 4, 4, '吴女士', t0, '10:30', 60, '敷麻 40 分钟'], ['s', '隆鼻', 2, 3, 3, '郑先生', t0, '13:30', 120, ''],
   ['l', '热玛吉 全面部', 8, 4, 5, '许女士', t0, '14:00', 90, '复诊'], ['s', '吸脂', 4, 1, 1, '赵女士', t0, '15:00', 150, '腰腹'],
   ['l', '皮秒祛斑', 9, 5, 5, '孙女士', t0, '16:30', 30, ''], ['s', '鼻综合', 2, 3, 3, '钱女士', t1, '09:00', 180, ''],
   ['l', '光子嫩肤', 10, 5, 5, '冯女士', t1, '11:00', 45, '']]
    .forEach(x => b.run(...x, now, now));
}

// 示例历史：过去 20 天的完成记录，让“统计”页一安装就有内容（is_demo=1，可一键清除）
function seedHistory(db) {
  const t0 = today();
  const b = db.prepare(`INSERT INTO bookings(type,project,resource_id,doctor_id,surgeon_id,patient,date,start,dur,note,status,actual_start,actual_end,is_demo,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'',?,?,?,1,?,?)`);
  const u = db.prepare('INSERT INTO usage(resource_id,project,surgeon_id,booking_id,date,start,end,is_demo) VALUES(?,?,?,?,?,?,?,1)');
  const S = [['双眼皮全切', 90], ['隆鼻', 120], ['鼻综合', 180], ['吸脂', 150], ['眼袋', 90], ['开眼角', 60], ['脂肪填充', 120], ['面部提升', 180]];
  const L = [['超声炮 全面部', 60], ['热玛吉 全面部', 90], ['皮秒祛斑', 30], ['光子嫩肤', 45], ['黄金微针', 60], ['热玛吉 眼周', 45]];
  const fam = '周林吴郑许赵孙钱冯陈褚卫蒋沈韩杨朱秦尤何吕施张孔曹严华金魏陶姜';
  let seq = 7;
  const rnd = () => { seq = (seq * 16807) % 2147483647; return seq / 2147483647; };
  for (let k = 20; k >= 1; k--) {
    const date = addDays(t0, -k), [y, m, d] = date.split('-').map(Number);
    if (new Date(y, m - 1, d).getDay() === 1) continue; // 周一休息
    const plan = [];
    for (let room = 1; room <= 5; room++) { let t = 8 * 60 + 30 + Math.floor(rnd() * 4) * 15; const n = 1 + Math.floor(rnd() * 3);
      for (let i = 0; i < n; i++) { const [p, dur] = S[Math.floor(rnd() * S.length)], doc = 1 + Math.floor(rnd() * 3); plan.push(['s', p, room, doc, t, dur]); t += dur + 30 + Math.floor(rnd() * 4) * 15; } }
    for (let dev = 7; dev <= 11; dev++) { let t = 9 * 60 + Math.floor(rnd() * 4) * 30; const n = 1 + Math.floor(rnd() * 4);
      for (let i = 0; i < n; i++) { const [p, dur] = L[Math.floor(rnd() * L.length)], doc = 4 + Math.floor(rnd() * 2); plan.push(['l', p, dev, doc, t, dur]); t += dur + 15 + Math.floor(rnd() * 6) * 15; } }
    for (const [type, p, res, doc, st, dur] of plan) {
      if (st + dur > 20 * 60) continue;
      const r = rnd(), status = r < 0.07 ? 'noshow' : r < 0.1 ? 'cancelled' : 'done';
      const start = new Date(y, m - 1, d, 0, st).getTime(), real = Math.round(dur * (0.8 + rnd() * 0.45)), end = start + real * 60e3;
      const name = fam[Math.floor(rnd() * fam.length)] + (rnd() < 0.85 ? '女士' : '先生');
      const id = b.run(type, p, res, doc, doc, name, date, `${pad(Math.floor(st / 60))}:${pad(st % 60)}`, dur, status,
        status === 'done' ? start : null, status === 'done' ? end : null, start, start).lastInsertRowid;
      if (status === 'done') u.run(res, p, doc, id, date, start, end);
    }
  }
}
