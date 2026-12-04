// 前端：原生 JS，无外部依赖（不加载任何 CDN，数据不出院内服务器）
(() => {
'use strict';
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toMin = s => { const [a, b] = s.split(':').map(Number); return a * 60 + b; };
const fromMin = m => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WK = '日一二三四五六';
const ST = { idle: '空闲', busy: '使用中', off: '停用 / 维护' };
const ROLE = { admin: '管理员', staff: '工作人员', viewer: '只读', guest: '访客' };
const ICON = {
  or: '<svg viewBox="0 0 30 30"><path d="M4 18h22M7 18v6M23 18v6"/><circle cx="15" cy="7" r="4"/><path d="M11 7h8"/></svg>',
  u: '<svg viewBox="0 0 30 30"><rect x="6" y="3" width="14" height="16" rx="3"/><path d="M13 19v4M9 26h8M20 9h4v8"/><path d="M10 9c1.5 1.5 1.5 3 0 4.5M14 8c2.5 2.5 2.5 5 0 7"/></svg>',
  r: '<svg viewBox="0 0 30 30"><rect x="6" y="3" width="14" height="16" rx="3"/><path d="M13 19v4M9 26h8M20 9h4v8"/><rect x="9" y="7" width="8" height="5" rx="1"/></svg>',
  l: '<svg viewBox="0 0 30 30"><rect x="6" y="3" width="14" height="16" rx="3"/><path d="M13 19v4M9 26h8M20 11l7-4M20 11l7 0M20 11l7 4"/></svg>' };

let S = null, adm = null, tab = 'or', date = ymd(new Date()), flt = 'all', poll = null;
try { const h = location.hash.slice(1); if (['or', 'dev', 'bk', 'doc', 'st', 'me'].includes(h)) tab = h; } catch {}
// 大屏模式：网址 #tv（已登录的电脑）或 #tv=密钥（护士站电视，无需登录）
const KIOSK = /^#tv\b/.test(location.hash);
const KEY = KIOSK ? ((location.hash.match(/tv=([\w-]+)/) || [])[1] || '') : '';

// ---------- API ----------
async function api(method, url, body) {
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' };
  if (KEY) headers['X-Kiosk-Key'] = KEY;
  const r = await fetch(url, { method, credentials: 'same-origin', headers, body: body ? JSON.stringify(body) : undefined });
  let j = {}; try { j = await r.json(); } catch {}
  if (r.status === 401 && !url.endsWith('/login')) { if (url.startsWith('/api/state')) guestOk = false; showLogin(); throw Object.assign(new Error('请先登录'), { quiet: true }); }
  if (r.status === 403 && j.must_change) { showPw(); throw Object.assign(new Error(j.error), { quiet: true }); }
  if (!r.ok) throw Object.assign(new Error(j.error || '操作失败'), { status: r.status, data: j });
  return j;
}
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), 2600); }
const fail = e => { if (!e.quiet) toast(e.message); };

// ---------- 登录 / 改密 ----------
function screen(id) { ['login', 'pwPage', 'app'].forEach(x => $(x).hidden = x !== id); }
let guestOk = false;
function showLogin() { clearInterval(poll); $('lBack').hidden = !guestOk; screen('login'); $('lUser').focus(); }
$('lBack').onclick = () => { $('lErr').textContent = ''; startApp(); };
function showPw() { clearInterval(poll); screen('pwPage'); $('pOld').focus(); }
$('loginForm').onsubmit = async e => {
  e.preventDefault(); $('lErr').textContent = '';
  try { const r = await api('POST', '/api/login', { username: $('lUser').value, password: $('lPass').value }); $('lPass').value = ''; r.must_change ? showPw() : boot(); }
  catch (err) { $('lErr').textContent = err.message; }
};
$('pwForm').onsubmit = async e => {
  e.preventDefault(); $('pErr').textContent = '';
  if ($('pNew').value !== $('pNew2').value) { $('pErr').textContent = '两次输入的新密码不一致'; return; }
  try { await api('POST', '/api/me/password', { old: $('pOld').value, new: $('pNew').value }); ['pOld', 'pNew', 'pNew2'].forEach(i => $(i).value = ''); toast('密码已更新'); boot(); }
  catch (err) { $('pErr').textContent = err.message; }
};

// ---------- 数据 ----------
const isGuest = () => S && S.me.role === 'guest';
const canEdit = () => S && !KIOSK && ['staff', 'admin'].includes(S.me.role);
const anon = () => S && (S.me.role === 'guest' || S.me.role === 'kiosk'); // 未登录（访客 / 大屏链接）
const isAdmin = () => S && S.me.role === 'admin';
const docName = id => (S.doctors.find(d => d.id === id) || {}).name || '—';
const resName = id => (S.resources.find(r => r.id === id) || {}).name || '已删除';
const activeDocs = () => S.doctors.filter(d => d.active);
async function load() {
  if (KIOSK) date = ymd(new Date()); // 大屏始终显示今天（跨夜也会自动换到新的一天）
  try { S = await api('GET', '/api/state?date=' + date); render(); }
  catch (e) { fail(e); }
}
async function boot() {
  if (KEY) return startApp(); // 大屏链接：不需要登录
  // 已登录 → 正常进入；未登录 → 允许公开查看时以访客身份进入，否则显示登录页
  const r = await fetch('/api/me', { credentials: 'same-origin' }).catch(() => null);
  if (r && r.ok) { const me = await r.json(); if (me.must_change) return showPw(); return startApp(); }
  const st = await fetch('/api/state?date=' + date, { credentials: 'same-origin' }).catch(() => null);
  guestOk = !!(st && st.ok);
  if (guestOk) { S = await st.json(); return startApp(); }
  showLogin();
}
// 大屏：保持屏幕常亮（浏览器支持时）
let wake = null;
async function keepAwake() {
  try { if (KIOSK && !wake && !document.hidden && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } } catch {}
}
document.addEventListener('visibilitychange', keepAwake);
document.addEventListener('fullscreenchange', () => render());
async function startApp() {
  if (KIOSK) { document.body.classList.add('kiosk'); keepAwake(); }
  screen('app'); await load();
  clearInterval(poll); poll = setInterval(() => { if (!$('sheet').classList.contains('on') && !document.hidden) load(); }, 15000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S && !$('app').hidden) load(); });

// ---------- 通用 ----------
function elapsed(t) { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`; }
const nowMin = () => { const n = new Date(); return n.getHours() * 60 + n.getMinutes(); };
function bkState(b) {
  if (b.status === 'in_progress') return '<span class="tag now">进行中</span>';
  if (b.status === 'done') return '<span class="tag done">已完成</span>';
  if (b.status === 'noshow') return '<span class="tag nos">顾客未到</span>';
  if (b.status === 'scheduled' && (b.date < S.today || (b.date === S.today && nowMin() > toMin(b.start) + b.dur))) return '<span class="tag due">超时未开始</span>';
  return '';
}
const opts = (arr, v) => arr.map(o => `<option value="${esc(o.v)}"${String(o.v) === String(v) ? ' selected' : ''}>${esc(o.t)}</option>`).join('');
// 项目选择：下拉选预设项目，选“其他”再手动输入（不用 datalist，手机上它的候选框会挡住输入框）
const OTHER = '__other__';
const projOpts = (labels, v) => '<option value="">请选择</option>' + labels.map(l => `<option value="${esc(l)}"${l === v ? ' selected' : ''}>${esc(l)}</option>`).join('')
  + `<option disabled>──────────</option><option value="${OTHER}"${v && !labels.includes(v) ? ' selected' : ''}>其他（手动填写）</option>`;
const projField = (id, labels, v) => `<div class="pk"><select id="${id}S" required>${projOpts(labels, v)}</select><input id="${id}" value="${esc(v)}" placeholder="输入项目名称" maxlength="40" autocomplete="off"${v && !labels.includes(v) ? '' : ' hidden'}></div>`;
function projBind(id) {
  const s = $(id + 'S'), i = $(id);
  s.onchange = () => { const o = s.value === OTHER; i.hidden = !o; if (o) { if (s.dataset.last !== OTHER) i.value = ''; i.focus(); } else i.value = s.value; s.dataset.last = s.value; };
  s.dataset.last = s.value;
}
function projSet(id, labels, v) { const s = $(id + 'S'), i = $(id); s.innerHTML = projOpts(labels, v); i.value = v; i.hidden = !(v && !labels.includes(v)); s.dataset.last = s.value; }
const projVal = id => $(id).value.trim();
function open(html) { $('panel').innerHTML = html; $('sheet').classList.add('on'); const f = $('panel').querySelector('input,select,button'); f && f.focus({ preventScroll: true }); }
function close() { $('sheet').classList.remove('on'); }
$('sheet').addEventListener('click', e => { if (e.target === $('sheet') || e.target.closest('[data-close]')) close(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
function nextFor(id) {
  return S.todays.filter(b => b.resource_id === id && b.status === 'scheduled' && toMin(b.start) + b.dur > nowMin()).sort((a, b) => toMin(a.start) - toMin(b.start))[0];
}
function dayTitle() { const d = new Date(date + 'T00:00:00'); return `${d.getMonth() + 1}月${d.getDate()}日 周${WK[d.getDay()]}${date === S.today ? ' · 今天' : ''}`; }
function dayStrip() {
  const base = new Date(S.today + 'T00:00:00'), days = [...Array(14)].map((_, i) => { const d = new Date(base); d.setDate(d.getDate() + i); return d; });
  const btns = days.map((d, i) => { const k = ymd(d);
    return `<button data-day="${k}" aria-pressed="${k === date}"><span>${i === 0 ? '今天' : '周' + WK[d.getDay()]}</span><b>${d.getDate()}</b>${S.marks[k] ? '<i></i>' : ''}</button>`; }).join('');
  return `<div class="days">${btns}<input type="date" id="pickDay" value="${esc(date)}" aria-label="选择其他日期"></div>`;
}

// ---------- 手术室 / 仪器 ----------
const roomNo = name => { const m = String(name).match(/\d+/); return m ? m[0].padStart(2, '0') : ''; };
// 超过预估时长 1 小时还没点“结束使用”（未关联预约的按 3 小时算）
const isOver = r => r.status === 'busy' && Date.now() - r.use.since > ((r.use.expect || 180) + 60) * 60000;
// 已用时长：大号数字 + 小号单位
function used(t) { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `<b>${m}</b>分` : `<b>${Math.floor(m / 60)}</b>时<b>${pad(m % 60)}</b>分`; }
function pageHead(title, sub, right) { return `<div class="ph"><div class="ph-t"><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${right || ''}</div>`; }
function board(kind) {
  const list = S.resources.filter(r => r.kind === kind), c = { idle: 0, busy: 0, off: 0 };
  list.forEach(r => c[r.status]++);
  const room = kind === 'room', docLabel = room ? '主刀' : '操作', busyWord = room ? '手术中' : '治疗中';
  const lim = S.limited;
  const tiles = list.map(r => {
    const nx = nextFor(r.id), u = r.use, no = roomNo(r.name), busy = r.status === 'busy', over = isOver(r);
    const plate = busy ? `<span>${over ? '超时未结束' : busyWord}</span><em>已用 ${used(u.since)}</em>` : r.status === 'off' ? '<span>停用 · 维护</span>' : '<span>空闲</span>';
    if (lim) return `<div class="tile ${r.status} lim"><span class="t-top"><span class="no${no ? '' : ' ic'}">${no || ICON[r.icon] || ICON.l}</span><span class="t-name"><b>${esc(r.name)}</b><small>${esc(r.sub)}</small></span></span><span class="plate">${plate}</span></div>`;
    const body = busy ? `<strong>${esc(u.project)}</strong><span>${docLabel} <b>${esc(docName(u.surgeon_id))}</b>${u.patient ? ` · ${esc(u.patient)}` : ''}</span>` : '';
    // 该房间/仪器今日排程小时间轴（08:00–20:00，有更早/更晚的自动延长）
    const mine = S.todays.filter(b => b.resource_id === r.id && b.status !== 'noshow');
    let lo = 8 * 60, hi = 20 * 60;
    mine.forEach(b => { lo = Math.min(lo, Math.floor(toMin(b.start) / 60) * 60); hi = Math.max(hi, Math.ceil((toMin(b.start) + b.dur) / 60) * 60); });
    const sp = hi - lo, nm = nowMin();
    const bar = `<span class="tl mini">${mine.map(b => `<span class="blk ${b.type}${b.status === 'done' ? ' done' : ''}${b.status === 'in_progress' ? ' prog' : ''}" data-x="${(toMin(b.start) - lo) / sp * 100}" data-w="${b.dur / sp * 100}"></span>`).join('')}${nm > lo && nm < hi ? `<span class="nowl" data-x="${(nm - lo) / sp * 100}"></span>` : ''}</span>
      <span class="axis"><span>${fromMin(lo)}</span><span>今日 ${mine.length} 个预约</span><span>${fromMin(hi)}</span></span>`;
    return `<button class="tile ${r.status}${over ? ' over' : ''}" data-res="${r.id}" aria-label="${esc(r.name)} ${ST[r.status]}">
      <span class="t-top"><span class="no${no ? '' : ' ic'}">${no || ICON[r.icon] || ICON.l}</span><span class="t-name"><b>${esc(r.name)}</b><small>${esc(r.sub)}</small></span></span>
      <span class="plate">${plate}</span><span class="t-body">${body}<span class="t-sched">${bar}</span></span>
      <span class="t-next">${nx ? `<i>下一台</i><time>${esc(nx.start)}</time>${esc(nx.project)} · ${esc(docName(nx.surgeon_id))}` : '<i>今日无后续预约</i>'}</span></button>`;
  }).join('');
  const stat = `<div class="stat"><div class="u"><b>${c.busy}</b><span>${busyWord}</span></div><div class="f"><b>${c.idle}</b><span>空闲</span></div><div><b>${c.off}</b><span>停用</span></div></div>`;
  const hint = canEdit() ? `点空闲的开始使用；点使用中的可修改当前${room ? '手术' : '项目'}或结束。超过预估时长 1 小时会显示橙色“超时未结束”。` : lim ? '访客模式：只显示是否在使用。工作人员请到“登录”登录后查看排班。' : '当前账号为只读。';
  return pageHead(room ? '手术室' : '光电仪器', hint, stat) +
    `<div class="grid">${tiles || `<p class="empty">还没有${room ? '手术间' : '仪器'}${isAdmin() ? '，到“管理”里添加' : ''}</p>`}</div>`;
}
function useSheet(id) {
  const r = S.resources.find(x => x.id === id); if (!r) return;
  if (isGuest()) return toast('登录后才能操作，请到“我的”页面登录');
  if (!canEdit()) return toast('当前账号只能查看');
  if (r.status === 'off') return open(`<h2>${esc(r.name)} 已停用</h2><p class="lead">维护中。管理员可在“管理”里恢复为空闲。</p><div class="row"><button class="btn" data-close>知道了</button></div>`);
  const busy = r.status === 'busy', u = r.use || {}, type = r.kind === 'room' ? 's' : 'l';
  const dl = r.kind === 'room' ? '手术医生' : '操作医生';
  // 可关联的今日预约：本资源优先，其次同类型其他
  const cands = S.todays.filter(b => b.type === type && (b.status === 'scheduled' || b.id === u.booking_id))
    .sort((a, b) => (b.resource_id === r.id) - (a.resource_id === r.id) || toMin(a.start) - toMin(b.start));
  const nx = !busy && cands.find(b => b.resource_id === r.id && Math.abs(toMin(b.start) - nowMin()) <= 90);
  const pre = busy ? { booking_id: u.booking_id || '', project: u.project, surgeon_id: u.surgeon_id, note: u.note }
    : nx ? { booking_id: nx.id, project: nx.project, surgeon_id: nx.surgeon_id, note: '' } : { booking_id: '', project: '', surgeon_id: '', note: '' };
  open(`<h2>${esc(r.name)}${busy ? ' · 使用中' : ''}</h2>
  <p class="lead">${busy ? `${hm(new Date(u.since))} 开始，已用 ${elapsed(u.since)}` : '选择当前要做的手术，然后开始使用'}</p>
  <form id="uf">
   <div class="fld"><label for="uBk">关联预约</label><select id="uBk"><option value="">不关联（临时安排）</option>${cands.map(b =>
     `<option value="${b.id}"${b.id === pre.booking_id ? ' selected' : ''}>${esc(b.start)} ${esc(b.project)} · ${esc(docName(b.surgeon_id))} · ${esc(b.patient || '未填顾客')}${b.resource_id !== r.id ? '（原定' + esc(resName(b.resource_id)) + '）' : ''}</option>`).join('')}</select></div>
   <div class="fld"><label for="uProjS">当前项目</label>${projField('uProj', S.options[type].map(o => o.label), pre.project)}</div>
   <div class="fld"><label for="uDoc">${dl}</label><select id="uDoc" required><option value="">请选择</option>${opts(activeDocs().map(d => ({ v: d.id, t: d.name + (d.title ? ' · ' + d.title : '') })), pre.surgeon_id)}</select></div>
   <div class="fld"><label for="uPat">顾客</label><input id="uPat" placeholder="${busy && u.patient ? '已登记：' + esc(u.patient) + '（留空不变）' : '关联预约时自动带入，可留空'}" autocomplete="off"></div>
   <div class="fld"><label for="uNote">备注</label><input id="uNote" value="${esc(pre.note)}" placeholder="如：局麻、加台" autocomplete="off"></div>
   <p class="err" id="uErr"></p>
   <div class="row">${busy ? `<button type="button" class="btn d" id="uEnd">结束使用</button><button class="btn p">保存修改</button>` : `<button type="button" class="btn" data-close>取消</button><button class="btn p">开始使用</button>`}</div>
  </form>`);
  projBind('uProj');
  $('uBk').onchange = () => { const b = cands.find(x => x.id === +$('uBk').value); if (b) { projSet('uProj', S.options[type].map(o => o.label), b.project); $('uDoc').value = b.surgeon_id; } };
  $('uf').onsubmit = async e => {
    e.preventDefault();
    if (!projVal('uProj')) { $('uErr').textContent = '请选择或填写当前项目'; return; }
    const body = { booking_id: +$('uBk').value || null, project: projVal('uProj'), surgeon_id: +$('uDoc').value, note: $('uNote').value };
    if ($('uPat').value.trim()) body.patient = $('uPat').value.trim();
    try { await api('POST', `/api/resources/${r.id}/${busy ? 'update' : 'start'}`, body); close(); toast(busy ? '已更新当前手术' : `${r.name} 已开始使用`); load(); }
    catch (err) { $('uErr').textContent = err.message; }
  };
  if (busy) $('uEnd').onclick = async () => {
    if ($('uEnd').dataset.sure !== '1') { $('uEnd').dataset.sure = '1'; $('uEnd').textContent = '确认结束？'; return; }
    try { await api('POST', `/api/resources/${r.id}/end`); close(); toast(`${r.name} 已恢复空闲`); load(); } catch (err) { $('uErr').textContent = err.message; }
  };
}

// ---------- 预约 ----------
let gKey = '', bview = 'doc'; // 预约视图：doc 按医生 | res 按手术间/仪器 | list 列表
try { const v = localStorage.getItem('bview'); if (['doc', 'res', 'list'].includes(v)) bview = v; } catch {}
const HOUR_PX = 84, LANE_PX = 56;
// 时间轴排班板：每行一个医生（或手术间），预约按时间画成色块
function gantt(rows, list, emptyMsg) {
  if (!list.length && !rows.some(r => r.always)) return `<p class="empty">${emptyMsg}</p>`;
  let lo = 8 * 60, hi = 20 * 60;
  list.forEach(b => { lo = Math.min(lo, Math.floor(toMin(b.start) / 60) * 60); hi = Math.max(hi, Math.ceil((toMin(b.start) + b.dur) / 60) * 60); });
  const span = hi - lo, isToday = date === S.today, nm = nowMin();
  const pct = m => (m - lo) / span * 100;
  const hours = []; for (let h = lo; h <= hi; h += 60) hours.push(h);
  const nowLine = isToday && nm > lo && nm < hi ? `<span class="g-now" data-x="${pct(nm)}"></span>` : '';
  const body = rows.map(r => {
    // 分道：同一行里时间重叠的预约错开显示
    const items = r.items.slice().sort((a, b) => toMin(a.b.start) - toMin(b.b.start)), ends = [];
    items.forEach(it => { const s0 = toMin(it.b.start); let k = ends.findIndex(e => e <= s0); if (k < 0) { k = ends.length; ends.push(0); } ends[k] = s0 + it.b.dur; it.lane = k; });
    const lanes = Math.max(1, ends.length);
    const real = items.filter(it => !it.ghost && it.b.status !== 'noshow'), mins = real.reduce((a, it) => a + it.b.dur, 0);
    const blocks = items.map(({ b, ghost, lane }) => {
      const st = b.status === 'in_progress' ? ' prog' : b.status === 'done' ? ' done' : b.status === 'noshow' ? ' nos' : '';
      const line2 = [r.kind === 'doc' ? resName(b.resource_id) : docName(b.surgeon_id), b.patient].filter(Boolean).map(esc).join(' · ');
      return `<button class="g-blk ${b.type}${st}${ghost ? ' ghost' : ''}" data-bk="${b.id}" data-x="${pct(toMin(b.start))}" data-w="${b.dur / span * 100}" data-lane="${lane}"
        title="${esc(b.start)}–${fromMin(toMin(b.start) + b.dur)} ${esc(b.project)} · ${esc(resName(b.resource_id))} · 主诊 ${esc(docName(b.doctor_id))} / ${b.type === 's' ? '手术' : '操作'} ${esc(docName(b.surgeon_id))}">
        <b>${esc(b.start)}${ghost ? ' 主诊' : ''}</b> ${esc(b.project)}<span>${line2}</span></button>`;
    }).join('');
    const busy = isToday && r.busy ? `<em>${esc(r.busy)}</em>` : '';
    return `<div class="g-row"><div class="g-name"><b>${esc(r.label)}</b><span>${real.length}个 ${Math.round(mins / 6) / 10}小时</span>${busy}</div>
      <div class="g-track" data-row="${r.kind}:${r.id}" data-lanes="${lanes}" data-lo="${lo}" data-span="${span}">${hours.slice(1, -1).map(h => `<i class="g-tick" data-x="${pct(h)}"></i>`).join('')}${blocks}${nowLine}</div></div>`;
  }).join('');
  const head = `<div class="g-row g-head"><div class="g-name"></div><div class="g-axis">${hours.slice(0, -1).map(h => `<span data-x="${pct(h)}">${fromMin(h)}</span>`).join('')}</div></div>`;
  return `<div class="g-wrap"><div class="gantt" data-minw="${span / 60 * HOUR_PX + 110}">${head}${body}</div></div>
  <p class="note g-note">${canEdit() ? '点击色块查看/修改预约；点击空白处可直接在该时间新建预约。' : '点击色块查看详情。'}虚线框表示该医生是主诊、由其他医生操作。</p>`;
}
function bookings() {
  const list = S.bookings.filter(b => flt === 'all' || b.type === flt);
  let main;
  if (bview === 'doc') {
    const rows = S.doctors.map(d => {
      const items = list.filter(b => b.surgeon_id === d.id).map(b => ({ b }))
        .concat(list.filter(b => b.doctor_id === d.id && b.surgeon_id !== d.id).map(b => ({ b, ghost: true })));
      const using = S.resources.filter(r => r.status === 'busy' && r.use.surgeon_id === d.id);
      return { kind: 'doc', id: d.id, label: d.name, items, always: !!d.active,
        busy: using.length ? `正在 ${using.map(r => r.name).join('、')}` : '' };
    }).filter(r => r.always || r.items.length); // 按管理里设置的顺序排列
    main = gantt(rows, list, '还没有医生');
  } else if (bview === 'res') {
    const kinds = flt === 's' ? ['room'] : flt === 'l' ? ['device'] : ['room', 'device'];
    const rows = S.resources.filter(r => kinds.includes(r.kind)).map(r => ({ kind: 'res', id: r.id, label: r.name, items: list.filter(b => b.resource_id === r.id).map(b => ({ b })), always: true,
      busy: r.status === 'busy' ? '使用中' : r.status === 'off' ? '停用' : '' }));
    main = gantt(rows, list, '还没有手术间或仪器');
  } else {
    const rows = list.slice().sort((a, b) => toMin(a.start) - toMin(b.start)).map(b => {
      const e = toMin(b.start) + b.dur, same = b.doctor_id === b.surgeon_id;
      return `<div class="bk" data-bk="${b.id}" tabindex="0"><div class="tm"><b>${esc(b.start)}</b><span>至 ${fromMin(e)}</span></div>
      <div><h4>${esc(b.project)}<span class="tag ${b.type}">${b.type === 's' ? '手术' : '光电'}</span>${bkState(b)}${b.is_demo ? '<span class="tag demo">示例</span>' : ''}</h4>
      <div class="kv"><div><span>${b.type === 's' ? '手术间' : '仪器'}</span>${esc(resName(b.resource_id))}</div>
      <div><span>主诊</span>${esc(docName(b.doctor_id))}</div><div><span>${b.type === 's' ? '手术' : '操作'}</span>${same ? '同主诊' : esc(docName(b.surgeon_id))}</div>
      <div><span>顾客</span>${esc(b.patient || '—')}</div><div><span>预估</span>${b.dur} 分钟</div>${b.note ? `<div><span>备注</span>${esc(b.note)}</div>` : ''}</div></div></div>`;
    }).join('');
    main = `<div class="list">${rows || '<p class="empty">这一天还没有预约</p>'}</div>`;
  }
  const act = list.filter(b => b.status !== 'noshow'), n = act.length, mins = act.reduce((a, b) => a + b.dur, 0);
  const seg = (arr, key, cur) => `<div class="seg">${arr.map(([k, t]) => `<button data-${key}="${k}" aria-pressed="${cur === k}">${t}</button>`).join('')}</div>`;
  const sum = `<div class="stat"><div><b>${n}</b><span>${date === S.today ? '今日预约' : '当日预约'}</span></div><div><b>${Math.round(mins / 6) / 10}</b><span>预计小时</span></div></div>`;
  return pageHead('预约排期', dayTitle(), sum) + `<div class="bar">${dayStrip()}</div>
  <div class="bar">${seg([['doc', '按医生'], ['res', '按手术间/仪器'], ['list', '列表']], 'bv', bview)}${seg([['all', '全部'], ['s', '手术'], ['l', '光电']], 'f', flt)}<button class="btn sm pr" id="printBtn">打印排班表</button></div>
  ${main}`;
}
function bookingSheet(b, preset) {
  const isNew = !b, ro = !canEdit();
  if (ro && isNew) return;
  b = b || { type: flt === 'l' ? 'l' : 's', project: '', resource_id: '', doctor_id: '', surgeon_id: '', patient: '', date, start: '09:00', dur: 60, note: '', ...preset };
  const docs = activeDocs().map(d => ({ v: d.id, t: d.name + (d.title ? ' · ' + d.title : '') }));
  const nos = !isNew && b.status === 'noshow', sch = !isNew && b.status === 'scheduled';
  const lock = ro || nos;
  const extra = !ro && (sch || nos) ? `<div class="row">${nos ? '<button type="button" class="btn" id="fRestore">撤销“未到”</button>' : '<button type="button" class="btn" id="fNoshow">顾客未到</button>'}<button type="button" class="btn" id="fMove">改期</button></div>` : '';
  open(`<h2>${isNew ? '新建预约' : lock ? '预约详情' : '修改预约'} ${isNew ? '' : bkState(b)}</h2>${b.is_demo ? '<p class="lead">示例数据</p>' : ''}${nos ? '<p class="lead">已标记为顾客未到，时段已释放。可撤销或改期。</p>' : ''}
  <form id="bf"><fieldset ${lock ? 'disabled' : ''}>
  <div class="fld"><label>类型</label><div class="seg" id="fType">${[['s', '手术'], ['l', '光电治疗']].map(([k, t]) => `<button type="button" data-v="${k}" aria-pressed="${b.type === k}">${t}</button>`).join('')}</div></div>
  <div class="fld"><label for="fProjS">项目</label>${projField('fProj', S.options[b.type].map(o => o.label), b.project)}</div>
  <div class="fld"><label for="fRes" id="lRes">手术间</label><select id="fRes" required></select></div>
  <div class="fld"><label for="fDoc">主诊医生</label><select id="fDoc" required><option value="">请选择</option>${opts(docs, b.doctor_id)}</select></div>
  <div class="fld"><label for="fSur" id="lSur">手术医生</label><select id="fSur"><option value="">同主诊医生</option>${opts(docs, b.surgeon_id !== b.doctor_id ? b.surgeon_id : '')}</select></div>
  <div class="fld"><label for="fPat">顾客</label><div class="inl"><input id="fPat" ${isNew ? '' : `placeholder="${isGuest() ? '登录后可见' : esc(b.patient || '未填写') + '（留空保持不变）'}"`} autocomplete="off" maxlength="40">${!isNew && b.masked && !ro ? '<button type="button" class="btn sm" id="fReveal">显示全名</button>' : ''}</div></div>
  <div class="fld"><label for="fDate">日期</label><input id="fDate" type="date" value="${esc(b.date)}" required></div>
  <div class="fld"><label for="fStart">开始时间</label><input id="fStart" type="time" step="300" value="${esc(b.start)}" required></div>
  <div class="fld"><label for="fDur">预估时长</label><select id="fDur">${durOpts(b.dur)}</select></div>
  <div class="fld"><label for="fNote">备注</label><textarea id="fNote" maxlength="200" placeholder="麻醉方式、准备事项（请勿填写病情等敏感信息）">${esc(b.note)}</textarea></div>
  </fieldset><p class="err" id="fErr"></p>
  <div class="row">${ro ? '<button type="button" class="btn" data-close>关闭</button>' : nos ? '<button type="button" class="btn d" id="fCancel">取消预约</button><button type="button" class="btn" data-close>关闭</button>'
    : (isNew ? '<button type="button" class="btn" data-close>取消</button>' : (sch ? '<button type="button" class="btn d" id="fCancel">取消预约</button>' : '')) + '<button class="btn p" id="fSave">保存</button>'}</div>${extra}</form>`);
  let type = b.type;
  const draw = () => {
    $('fType').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === type));
    const res = S.resources.filter(r => r.kind === (type === 's' ? 'room' : 'device')).map(r => ({ v: r.id, t: r.name + (r.status === 'off' ? '（停用）' : '') }));
    $('fRes').innerHTML = '<option value="">请选择</option>' + opts(res, type === b.type ? b.resource_id : '');
    const L = S.options[type].map(o => o.label), pv = projVal('fProj');
    projSet('fProj', L, type === b.type || L.includes(pv) ? pv : '');
    $('lRes').textContent = type === 's' ? '手术间' : '仪器'; $('lSur').textContent = type === 's' ? '手术医生' : '操作医生';
  };
  draw(); projBind('fProj');
  $('fType').onclick = e => { const v = e.target.closest('button')?.dataset.v; if (v && !ro) { type = v; draw(); } };
  const reveal = $('fReveal');
  if (reveal) reveal.onclick = async () => { try { const r = await api('GET', `/api/bookings/${b.id}/patient`); $('fPat').value = r.patient; reveal.remove(); } catch (e) { $('fErr').textContent = e.message; } };
  const save = async force => {
    if (!projVal('fProj')) { $('fErr').textContent = '请选择或填写项目'; return; }
    const body = { type, project: projVal('fProj'), resource_id: +$('fRes').value, doctor_id: +$('fDoc').value, surgeon_id: +$('fSur').value || +$('fDoc').value,
      date: $('fDate').value, start: $('fStart').value, dur: +$('fDur').value, note: $('fNote').value, force };
    const p = $('fPat').value.trim(); if (isNew || p) body.patient = p;
    try { await api(isNew ? 'POST' : 'PUT', isNew ? '/api/bookings' : `/api/bookings/${b.id}`, body); date = body.date; close(); toast('预约已保存'); load(); }
    catch (err) {
      $('fErr').textContent = err.message;
      if (err.data?.soft) { $('fSave').textContent = '仍然保存'; $('fSave').onclick = ev => { ev.preventDefault(); save(true); }; }
    }
  };
  if (!ro) $('bf').onsubmit = e => { e.preventDefault(); if (!nos) save(false); };
  const twice = (el, label, fn) => { if (el) el.onclick = () => { if (el.dataset.sure !== '1') { el.dataset.sure = '1'; el.textContent = label; return; } fn(); }; };
  twice($('fNoshow'), '确认顾客未到？', async () => { try { await api('POST', `/api/bookings/${b.id}/noshow`); close(); toast('已标记顾客未到'); load(); } catch (e) { $('fErr').textContent = e.message; } });
  if ($('fRestore')) $('fRestore').onclick = async () => { try { await api('POST', `/api/bookings/${b.id}/restore`); close(); toast('已恢复为待做'); load(); } catch (e) { $('fErr').textContent = e.message; } };
  if ($('fMove')) $('fMove').onclick = () => moveSheet(b);
  const c = $('fCancel');
  if (c) c.onclick = async () => {
    if (c.dataset.sure !== '1') { c.dataset.sure = '1'; c.textContent = '确认取消？'; return; }
    try { await api('POST', `/api/bookings/${b.id}/cancel`); close(); toast('预约已取消'); load(); } catch (e) { $('fErr').textContent = e.message; }
  };
}

const durOpts = cur => opts([15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360].concat(cur).filter((v, i, a) => a.indexOf(v) === i).sort((x, y) => x - y)
  .map(d => ({ v: d, t: d < 60 ? d + ' 分钟' : (d % 60 ? Math.floor(d / 60) + ' 小时 ' + d % 60 + ' 分' : d / 60 + ' 小时') })), cur);
// 改期：原预约记为“已改期”，按新时间生成新预约
function moveSheet(b) {
  const room = b.type === 's';
  const res = S.resources.filter(r => r.kind === (room ? 'room' : 'device')).map(r => ({ v: r.id, t: r.name + (r.status === 'off' ? '（停用）' : '') }));
  open(`<h2>预约改期</h2><p class="lead">原定 ${esc(b.date)} ${esc(b.start)} · ${esc(b.project)}${b.patient ? ' · ' + esc(b.patient) : ''}<br>原预约会记为“已改期”（计入统计），并按新时间生成一条预约。</p>
  <form id="mvf"><div class="fld"><label for="mDate">新日期</label><input id="mDate" type="date" value="${esc(b.date)}" required></div>
  <div class="fld"><label for="mStart">开始时间</label><input id="mStart" type="time" step="300" value="${esc(b.start)}" required></div>
  <div class="fld"><label for="mRes">${room ? '手术间' : '仪器'}</label><select id="mRes">${opts(res, b.resource_id)}</select></div>
  <div class="fld"><label for="mDur">预估时长</label><select id="mDur">${durOpts(b.dur)}</select></div>
  <p class="err" id="mErr"></p><div class="row"><button type="button" class="btn" data-close>取消</button><button class="btn p" id="mSave">确认改期</button></div></form>`);
  const go = async force => {
    const body = { date: $('mDate').value, start: $('mStart').value, resource_id: +$('mRes').value, dur: +$('mDur').value, force };
    try { await api('POST', `/api/bookings/${b.id}/reschedule`, body); date = body.date; close(); toast(`已改期到 ${body.date.slice(5).replace('-', '月')}日 ${body.start}`); load(); }
    catch (err) {
      $('mErr').textContent = err.message;
      if (err.data?.soft) { $('mSave').textContent = '仍然改期'; $('mSave').onclick = ev => { ev.preventDefault(); go(true); }; }
    }
  };
  $('mvf').onsubmit = e => { e.preventDefault(); go(false); };
}

// ---------- 医生 ----------
function doctors() {
  const day = S.bookings, isToday = date === S.today;
  let lo = 8 * 60, hi = 20 * 60;
  day.forEach(b => { lo = Math.min(lo, Math.floor(toMin(b.start) / 60) * 60); hi = Math.max(hi, Math.ceil((toMin(b.start) + b.dur) / 60) * 60); });
  const span = hi - lo, nm = nowMin();
  const cards = activeDocs().map(d => {
    const mine = day.filter(b => b.doctor_id === d.id || b.surgeon_id === d.id).sort((a, b) => toMin(a.start) - toMin(b.start));
    const using = isToday ? S.resources.filter(r => r.status === 'busy' && r.use.surgeon_id === d.id) : [];
    const ops = mine.filter(b => b.surgeon_id === d.id && b.status !== 'noshow'), mins = ops.reduce((a, b) => a + b.dur, 0);
    const next = isToday && mine.find(b => b.status === 'scheduled' && toMin(b.start) >= nm);
    let now;
    if (using.length) now = `<div class="now on"><i>${using[0].kind === 'room' ? '手术中' : '治疗中'}</i>${using.map(r => `${esc(r.name)} · ${esc(r.use.project)}`).join('；')} <em>已用 ${used(using[0].use.since)}</em></div>`;
    else if (isToday) now = `<div class="now">当前空闲${next ? ` · 下一台 ${esc(next.start)} ${esc(next.project)}（${esc(resName(next.resource_id))}）` : mine.length ? ' · 今日安排已结束' : ' · 今日无安排'}</div>`;
    else now = `<div class="now">${mine.length ? `首台 ${esc(mine[0].start)} ${esc(mine[0].project)}` : '当日无安排'}</div>`;
    const blocks = ops.map(b => `<span class="blk ${b.type}${b.status === 'done' ? ' done' : ''}${b.status === 'in_progress' ? ' prog' : ''}" data-x="${(toMin(b.start) - lo) / span * 100}" data-w="${b.dur / span * 100}" title="${esc(b.start)} ${esc(b.project)}"></span>`).join('');
    const rows = mine.map(b => `<div class="drow" data-bk="${b.id}"><span class="t">${esc(b.start)}</span>
      <span class="d">${esc(b.project)} <span>· ${esc(resName(b.resource_id))} · ${b.surgeon_id === d.id ? (b.doctor_id === d.id ? '主诊+主刀' : '主刀') : '主诊'} · ${esc(b.patient || '—')}</span></span>${bkState(b) || `<span class="muted">${b.dur}分</span>`}</div>`).join('');
    return { busy: using.length, n: mine.length, html: `<article class="doc${using.length ? ' on' : ''}"><header><span class="mono">${esc(d.name.slice(0, 1))}</span><h3>${esc(d.name)}<small>${esc(d.title)}</small></h3>
      <span class="cnt"><b>${ops.length}</b>台 <b>${Math.round(mins / 6) / 10}</b>小时</span></header>${now}
      ${mine.length ? `<div class="tl">${blocks}${isToday && nm > lo && nm < hi ? `<span class="nowl" data-x="${(nm - lo) / span * 100}"></span>` : ''}</div>
      <div class="axis"><span>${fromMin(lo)}</span><span>${fromMin(lo + span / 2)}</span><span>${fromMin(hi)}</span></div>${rows}` : ''}</article>` };
  }); // 按管理里设置的顺序排列
  const busyN = cards.filter(c => c.busy).length;
  return pageHead('医生', dayTitle() + ' · 时间轴为主刀/操作的项目，红色为进行中', isToday ? `<div class="stat"><div class="u"><b>${busyN}</b><span>手术中</span></div><div><b>${cards.length - busyN}</b><span>未在手术</span></div></div>` : '') + `<div class="bar">${dayStrip()}</div>
  <div class="docs">${cards.map(c => c.html).join('') || `<p class="empty">还没有医生${isAdmin() ? '，到“管理”里添加' : ''}</p>`}</div>`;
}


// ---------- 统计 ----------
let stat = null, stR = '7', stF = '', stT = '', stBusy = false;
function stRange() {
  const t = new Date(S.today + 'T00:00:00'), y = t.getFullYear(), m = t.getMonth();
  const back = n => { const d = new Date(t); d.setDate(d.getDate() - n); return ymd(d); };
  if (stR === 'd') return [S.today, S.today];
  if (stR === '30') return [back(29), S.today];
  if (stR === 'm') return [ymd(new Date(y, m, 1)), S.today];
  if (stR === 'pm') return [ymd(new Date(y, m - 1, 1)), ymd(new Date(y, m, 0))];
  if (stR === 'c' && stF && stT) return [stF, stT];
  return [back(6), S.today];
}
async function loadStats() {
  if (stBusy) return; stBusy = true;
  const [f, t] = stRange();
  try { stat = await api('GET', `/api/stats?from=${f}&to=${t}`); } catch (e) { fail(e); stat = { error: e.message }; }
  stBusy = false; if (tab === 'st') render();
}
const hrs = m => Math.round(m / 6) / 10;
const md = d => { const x = new Date(d + 'T00:00:00'); return `${x.getMonth() + 1}月${x.getDate()}日`; };
// 横条：名称 | 条 | 数值（数值用正文颜色，条的颜色只表示类别）
const hbar = (name, w, val, cls, tip) => `<div class="hb" title="${esc(tip || '')}"><span class="hb-n">${name}</span><span class="hb-t"><i class="${cls || ''}" data-w="${Math.max(0, Math.min(100, w))}"></i></span><span class="hb-v">${val}</span></div>`;
function statsView() {
  const seg = `<div class="seg">${[['d', '今天'], ['7', '近7天'], ['30', '近30天'], ['m', '本月'], ['pm', '上月'], ['c', '自定义']].map(([k, t]) => `<button data-sr="${k}" aria-pressed="${stR === k}">${t}</button>`).join('')}</div>`;
  const [f0, t0] = stRange();
  const custom = stR === 'c' ? `<div class="add st-c"><input type="date" id="stF" value="${esc(stF || f0)}" aria-label="开始日期"><input type="date" id="stT" value="${esc(stT || t0)}" aria-label="结束日期"><button id="stGo">查询</button></div>` : '';
  const bar = `<div class="bar">${seg}${custom}</div>`;
  if (!stat) { loadStats(); return pageHead('统计', '正在统计…') + bar + '<p class="empty">正在统计…</p>'; }
  if (stat.error) return pageHead('统计', '') + bar + `<p class="empty">${esc(stat.error)}</p>`;
  const st = stat, s = st.summary;
  const xl = `<a class="btn sm" href="/api/stats.xlsx?from=${st.from}&amp;to=${st.to}" download>导出 Excel</a>`;
  const kpi = (label, v, unit, sub, cls) => `<div class="kpi ${cls || ''}"><span>${label}</span><b>${v}<small>${unit}</small></b>${sub ? `<em>${sub}</em>` : ''}</div>`;
  const kpis = `<div class="kpis">${kpi('实际使用', s.uses, '次', `共 ${hrs(s.minutes)} 小时`)}${kpi('完成预约', s.done, '台')}
    ${kpi('顾客未到', s.noshow, '人', `爽约率 ${Math.round(s.noshow_rate * 1000) / 10}%`, s.noshow ? 'warn' : '')}${kpi('改期', s.rescheduled, '次')}${kpi('取消', s.cancelled, '次')}
    ${s.pending ? kpi('超时未开始', s.pending, '个', '请到预约里标记未到或改期', 'warn') : ''}${s.auto ? kpi('忘记点结束', s.auto, '次', '已按预估时长自动结束', 'warn') : ''}</div>`;
  // 每日柱：单一系列（使用小时），悬停看当天明细
  let daily = '';
  if (st.daily.length > 1 && st.daily.length <= 62) {
    const mx = Math.max(1, ...st.daily.map(d => d.minutes)), step = Math.ceil(st.daily.length / 12), top = st.daily.reduce((a, d) => d.minutes > a.minutes ? d : a, st.daily[0]);
    daily = `<section class="sec st-wide"><h3>每日使用时长<span>手术间与仪器合计 · 最高 ${md(top.date)} ${hrs(top.minutes)} 小时</span></h3>
      <div class="vc">${st.daily.map((d, i) => { const x = new Date(d.date + 'T00:00:00');
        return `<div class="vc-c" title="${md(d.date)} 周${WK[x.getDay()]} · ${d.uses} 次 · ${hrs(d.minutes)} 小时${d.noshow ? ' · 未到 ' + d.noshow : ''}"><span class="vc-t"><i data-h="${d.minutes / mx * 100}"></i></span><span class="vc-l">${i % step === 0 ? `${x.getMonth() + 1}/${x.getDate()}` : ''}</span></div>`; }).join('')}</div></section>`;
  }
  const resSec = (kind, title) => {
    const rs = st.resources.filter(r => r.kind === kind);
    if (!rs.length) return '';
    return `<section class="sec"><h3>${title}<span>利用率按每天 ${s.open_hours} 小时计</span></h3>${rs.map(r => hbar(esc(r.name), r.util * 100,
      `<b>${Math.round(r.util * 100)}%</b> ${hrs(r.minutes)}时 · ${r.uses}次`, kind === 'device' ? 'l' : '', `${r.name}：使用 ${r.uses} 次，${hrs(r.minutes)} 小时；预约 ${r.booked} 个`)).join('')}</section>`;
  };
  const dmx = Math.max(1, ...st.doctors.map(d => d.ops));
  const docSec = `<section class="sec"><h3>医生<span>主刀/操作台数</span></h3>${st.doctors.map(d => hbar(esc(d.name), d.ops / dmx * 100,
    `<b>${d.ops}</b>台 ${hrs(d.minutes)}时${d.noshow ? ` · <span class="w">未到${d.noshow}</span>` : ''}`, '', `${d.name}：主刀/操作 ${d.ops} 台 ${hrs(d.minutes)} 小时；主诊预约 ${d.main} 个；顾客未到 ${d.noshow}`)).join('') || '<p class="empty">暂无</p>'}</section>`;
  const top = st.projects.slice(0, 10), pmx = Math.max(1, ...top.map(p => p.count));
  const projSec = `<section class="sec"><h3>项目排行<span>前 10 · 按实际次数</span></h3>${top.map((p, i) => hbar(`<i class="rk">${i + 1}</i>${esc(p.project)}`, p.count / pmx * 100,
    `<b>${p.count}</b>次 ${hrs(p.minutes)}时`, p.kind === 'device' ? 'l' : '', `${p.project}（${p.kind === 'device' ? '光电' : '手术'}）：${p.count} 次，${hrs(p.minutes)} 小时`)).join('') || '<p class="empty">这段时间还没有使用记录</p>'}</section>`;
  return pageHead('统计', `${md(st.from)}${st.from !== st.to ? ' – ' + md(st.to) : ''} · 共 ${s.days} 天`, xl) + bar + kpis +
    `<div class="st-grid">${daily}${resSec('room', '手术间')}${resSec('device', '光电仪器')}${docSec}${projSec}</div>
    <p class="note">数据来自每次“开始使用 → 结束使用”的实际记录（临时安排也计入）；顾客未到、改期、取消按预约日期统计。条形颜色：绿色为手术、蓝色为光电。导出的 Excel 含明细表。</p>`;
}

// ---------- 打印排班表 ----------
const PRINT = { or: ['手术室版', '仅手术，按手术间分组：时间、项目、主刀、主诊、顾客、备注，并留实际开始/结束填写栏。'],
  an: ['麻醉版', '仅手术，按时间排序，留“麻醉方式 / 麻醉医生”填写栏。'],
  fd: ['前台版', '手术和光电全部，按时间排序，带“到院”勾选框，方便前台核对。'] };
function printSheet() {
  const t = new Date(S.today + 'T00:00:00'); t.setDate(t.getDate() + 1);
  let kind = 'or';
  open(`<h2>打印排班表</h2><p class="lead">在打印窗口里可直接打印，或选择“另存为 PDF”。</p><form id="prf">
    <div class="fld"><label for="prDate">日期</label><input id="prDate" type="date" value="${date !== S.today ? esc(date) : ymd(t)}" required></div>
    <div class="fld"><label>版本</label><div class="seg" id="prKind">${Object.entries(PRINT).map(([k, v]) => `<button type="button" data-v="${k}" aria-pressed="${k === kind}">${v[0]}</button>`).join('')}</div></div>
    <p class="note" id="prDesc">${PRINT[kind][1]}</p>${canEdit() ? '<p class="note">打印件包含顾客全名，会记录在操作日志中，用后请妥善保管。</p>' : ''}
    <p class="err" id="prErr"></p><div class="row"><button type="button" class="btn" data-close>取消</button><button class="btn p">打印</button></div></form>`);
  $('prKind').onclick = e => { const v = e.target.closest('button')?.dataset.v; if (!v) return; kind = v;
    $('prKind').querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x.dataset.v === kind)); $('prDesc').textContent = PRINT[kind][1]; };
  $('prf').onsubmit = async e => {
    e.preventDefault();
    try { const d = await api('GET', '/api/print?date=' + $('prDate').value); $('printArea').innerHTML = printHtml(kind, d); close();
      document.body.classList.add('printing'); setTimeout(() => window.print(), 60); }
    catch (err) { $('prErr').textContent = err.message; }
  };
}
window.addEventListener('afterprint', () => document.body.classList.remove('printing'));
function printHtml(kind, d) {
  const x = new Date(d.date + 'T00:00:00'), end = b => fromMin(toMin(b.start) + b.dur), now = new Date();
  const rows = kind === 'fd' ? d.rows : d.rows.filter(b => b.type === 's');
  const td = v => `<td>${esc(v)}</td>`, blank = '<td class="w"></td>';
  let head, body;
  if (kind === 'or') {
    head = ['时间', '项目', '主刀', '主诊', '顾客', '备注', '实际开始', '实际结束'];
    body = S.resources.filter(r => r.kind === 'room').map(r => { const list = rows.filter(b => b.resource_id === r.id);
      return list.length ? `<tr class="grp"><td colspan="8">${esc(r.name)}　${list.length} 台</td></tr>` + list.map(b => `<tr>${td(b.start + '–' + end(b))}${td(b.project)}${td(docName(b.surgeon_id))}${td(docName(b.doctor_id))}${td(b.patient)}${td(b.note)}${blank}${blank}</tr>`).join('') : ''; }).join('');
    const orphan = rows.filter(b => !S.resources.some(r => r.id === b.resource_id));
    body += orphan.map(b => `<tr>${td(b.start + '–' + end(b))}${td(b.project)}${td(docName(b.surgeon_id))}${td(docName(b.doctor_id))}${td(b.patient)}${td(b.note)}${blank}${blank}</tr>`).join('');
  } else if (kind === 'an') {
    head = ['时间', '手术间', '项目', '时长', '主刀', '顾客', '备注', '麻醉方式', '麻醉医生'];
    body = rows.map(b => `<tr>${td(b.start + '–' + end(b))}${td(resName(b.resource_id))}${td(b.project)}${td(b.dur + '分')}${td(docName(b.surgeon_id))}${td(b.patient)}${td(b.note)}${blank}${blank}</tr>`).join('');
  } else {
    head = ['到院', '时间', '顾客', '项目', '地点', '医生', '备注'];
    body = rows.map(b => `<tr><td class="ck">□</td>${td(b.start + '–' + end(b))}${td(b.patient)}${td((b.type === 's' ? '手术 · ' : '光电 · ') + b.project)}${td(resName(b.resource_id))}${td(docName(b.surgeon_id))}${td(b.note)}</tr>`).join('');
  }
  return `<div class="pt pt-${kind}"><header><h1>${esc(S.settings.clinic_name)}</h1><h2>${x.getMonth() + 1}月${x.getDate()}日 周${WK[x.getDay()]} 排班表 · ${PRINT[kind][0]}</h2><p>共 ${rows.length} ${kind === 'fd' ? '个预约' : '台手术'}</p></header>
    <table><thead><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody>${body || `<tr><td colspan="${head.length}" class="none">当天没有预约</td></tr>`}</tbody></table>
    <footer>打印：${esc(S.me.name)} ${ymd(now)} ${hm(now)}　·　含顾客信息，仅限院内使用，用后请妥善保管或销毁</footer></div>`;
}

// ---------- 大屏看板（护士站电视 / 平板） ----------
function kioskView() {
  if (KEY && S.me.role !== 'kiosk') return `<div class="k-err"><h1>大屏链接已失效</h1><p>请管理员在“管理 → 大屏看板”重新生成链接。</p></div>`;
  const nd = new Date(), lim = S.limited;
  const tile = r => {
    const busy = r.status === 'busy', u = r.use, over = isOver(r), no = roomNo(r.name), nx = nextFor(r.id), room = r.kind === 'room';
    const plate = busy ? `<span>${over ? '超时未结束' : room ? '手术中' : '治疗中'}</span><em>已用 ${used(u.since)}</em>` : r.status === 'off' ? '<span>停用</span>' : '<span>空闲</span>';
    const info = lim ? '' : busy ? `<strong>${esc(u.project)}</strong><span>${room ? '主刀' : '操作'} <b>${esc(docName(u.surgeon_id))}</b></span>`
      : nx ? `<span>下一台 <time>${esc(nx.start)}</time> ${esc(nx.project)}</span>` : r.status === 'off' ? '' : '<span>今日无后续预约</span>';
    return `<div class="tile kt ${r.status}${over ? ' over' : ''}"><span class="t-top"><span class="no${no ? '' : ' ic'}">${no || ICON[r.icon] || ICON.l}</span><span class="t-name"><b>${esc(r.name)}</b></span></span><span class="plate">${plate}</span><span class="t-body">${info}</span></div>`;
  };
  const rooms = S.resources.filter(r => r.kind === 'room'), devs = S.resources.filter(r => r.kind === 'device');
  const busyN = S.resources.filter(r => r.status === 'busy').length, idleN = S.resources.filter(r => r.status === 'idle').length;
  const sched = lim ? '' : `<section class="k-sec"><h2>今日排班</h2>${gantt(rooms.concat(devs).map(r => ({ kind: 'res', id: r.id, label: r.name, always: true,
    items: S.bookings.filter(b => b.resource_id === r.id && b.status !== 'noshow').map(b => ({ b })), busy: '' })), S.bookings, '')}</section>`;
  return `<header class="k-top"><div class="k-brand"><b>${esc(S.settings.clinic_name)}</b><span>${nd.getMonth() + 1}月${nd.getDate()}日 周${WK[nd.getDay()]}</span></div>
    <div class="stat"><div class="u"><b>${busyN}</b><span>使用中</span></div><div class="f"><b>${idleN}</b><span>空闲</span></div></div>
    <time class="k-clock">${hm(nd)}</time>${document.fullscreenElement ? '' : '<button class="k-btn" id="kFull">全屏</button>'}${KEY ? '' : '<button class="k-btn" id="kExit">退出大屏</button>'}</header>
    <div class="k-body${lim ? ' solo' : ''}"><div class="k-left"><section class="k-sec"><h2>手术室</h2><div class="k-grid">${rooms.map(tile).join('')}</div></section>
    ${devs.length ? `<section class="k-sec"><h2>光电仪器</h2><div class="k-grid">${devs.map(tile).join('')}</div></section>` : ''}</div><div class="k-right">${sched}</div></div>`;
}

// ---------- 我的 / 管理 ----------
function meView() {
  const me = S.me;
  if (isGuest()) return pageHead('登录', '') + `<div class="cols"><section class="sec"><h3>访客模式<span>版本 ${esc(S.version)}</span></h3>
    <p class="muted">当前未登录，只能看到手术间和光电仪器是否在使用。工作人员登录后可查看预约、医生安排和统计，并开始使用、新建和修改预约。</p>
    <div class="row"><button class="btn p" id="goLogin">登录</button></div></section></div>`;
  let h = pageHead(isAdmin() ? '管理' : '我的', isAdmin() ? '手术间、仪器、医生、项目选项、账号与隐私设置' : '') + `<div class="cols"><section class="sec"><h3>我的账号<span>版本 ${esc(S.version)}</span></h3>
    <div class="it"><span>${esc(me.name)} <small>${esc(me.username)} · ${ROLE[me.role]}</small></span></div>
    <div class="row"><button class="btn" id="chgPw">修改密码</button><button class="btn" id="logout">退出登录</button></div>
    <div class="row"><button class="btn" id="kSelf">本机切换到大屏模式</button></div>
    <p class="note">顾客信息仅供院内工作使用。查看全名、修改预约等操作都会记录在日志中。</p></section>`;
  if (!isAdmin()) return h + '</div>';
  if (!adm) { loadAdmin(); return h + '<section class="sec"><p class="empty">正在加载管理数据…</p></section></div>'; }
  const DRAG = '<button type="button" class="drag" aria-label="拖动排序（也可用上下方向键）" title="按住拖动排序">⠿</button>';
  const resList = kind => adm.resources.filter(r => r.kind === kind).map(r => `<div class="it" data-sort="${kind}" data-id="${r.id}">${DRAG}<span>${esc(r.name)} <small>${esc(r.sub)}</small></span>
    ${r.status === 'busy' ? '<small>使用中</small>' : `<select data-rst="${r.id}" aria-label="状态"><option value="idle"${r.status === 'idle' ? ' selected' : ''}>可用</option><option value="off"${r.status === 'off' ? ' selected' : ''}>停用</option></select>`}
    <button class="x" data-redit="${r.id}">改名</button><button class="x" data-rdel="${r.id}" aria-label="删除">删除</button></div>`).join('');
  const optList = k => S.options[k].map(o => `<div class="it"><span>${esc(o.label)}</span><button class="x" data-odel="${o.id}">删除</button></div>`).join('');
  const st = adm.settings;
  h += `<section class="sec"><h3>手术间<span>${adm.resources.filter(r => r.kind === 'room').length} 间</span></h3>${resList('room')}
    <form class="add" data-add="room"><input name="name" placeholder="名称，如 7号手术间" required maxlength="30"><input name="sub" placeholder="说明（可选）" maxlength="40"><button>添加</button></form></section>
  <section class="sec"><h3>光电仪器<span>${adm.resources.filter(r => r.kind === 'device').length} 台</span></h3>${resList('device')}
    <form class="add" data-add="device"><select name="icon" aria-label="类型"><option value="u">超声</option><option value="r">射频</option><option value="l">激光/光</option></select><input name="name" placeholder="名称，如 Fotona 4D" required maxlength="30"><input name="sub" placeholder="所在治疗室" maxlength="40"><button>添加</button></form></section>
  <section class="sec"><h3>医生<span>按住 ⠿ 拖动调整顺序</span></h3>${activeDocs().map(d => `<div class="it" data-sort="doctor" data-id="${d.id}">${DRAG}<span>${esc(d.name)} <small>${esc(d.title)}</small></span><button class="x" data-dedit="${d.id}">修改</button><button class="x" data-ddel="${d.id}">停用</button></div>`).join('')}
    <form class="add" data-add="doctor"><input name="name" placeholder="姓名" required maxlength="20"><input name="title" placeholder="职称（可选）" maxlength="20"><button>添加</button></form></section>
  <section class="sec"><h3>手术项目选项</h3>${optList('s')}<form class="add" data-add="opt-s"><input name="label" placeholder="新增手术项目" required maxlength="30"><button>添加</button></form></section>
  <section class="sec"><h3>光电项目选项</h3>${optList('l')}<form class="add" data-add="opt-l"><input name="label" placeholder="新增光电项目" required maxlength="30"><button>添加</button></form></section>
  <section class="sec"><h3>账号与权限<span>管理员 / 工作人员 / 只读</span></h3>${adm.users.map(u => `<div class="it"><span>${esc(u.name)} <small>${esc(u.username)}${u.active ? '' : ' · 已停用'}${u.must_change ? ' · 未改初始密码' : ''}</small></span>
    <select data-urole="${u.id}" aria-label="角色">${opts(Object.entries(ROLE).filter(([v]) => v !== 'guest').map(([v, t]) => ({ v, t })), u.role)}</select>
    <button class="x" data-ureset="${u.id}">重置密码</button><button class="x" data-uact="${u.id}" data-on="${u.active ? 0 : 1}">${u.active ? '停用' : '启用'}</button></div>`).join('')}
    <form class="add" data-add="user"><input name="name" placeholder="姓名" required maxlength="20"><input name="username" placeholder="登录账号（字母数字）" required maxlength="30" pattern="[A-Za-z0-9_.\\-]{2,30}"><select name="role"><option value="staff">工作人员</option><option value="viewer">只读</option><option value="admin">管理员</option></select><button>添加</button></form>
    <p class="note">工作人员：可开始/结束手术间、增改预约。只读：只能查看，顾客姓名始终脱敏。</p></section>
  <section class="sec"><h3>隐私与系统</h3>
    <div class="add"><input id="sName" value="${esc(st.clinic_name)}" maxlength="30" aria-label="机构名称"><button id="sNameSave">保存名称</button></div>
    <label class="switch"><input type="checkbox" id="sPublic"${st.public_view ? ' checked' : ''}> 允许不登录查看手术间/仪器是否在使用（看不到预约、医生安排和顾客信息）</label>
    <label class="switch"><input type="checkbox" id="sMask"${st.mask_patients ? ' checked' : ''}> 列表中脱敏显示顾客姓名（周** ）</label>
    <div class="add"><label class="switch" for="sRet">顾客信息保留天数</label><input id="sRet" type="number" min="0" max="3650" value="${st.retention_days}"><button id="sRetSave">保存</button></div>
    <div class="add"><label class="switch" for="sOpen">每日开放时长（小时）</label><input id="sOpen" type="number" min="1" max="24" step="0.5" value="${st.open_hours}"><button id="sOpenSave">保存</button></div>
    <p class="note">开放时长用于“统计”里计算手术间/仪器利用率。超过保留天数的预约会自动清除顾客姓名和备注（0 = 不清除）。数据库每天自动备份到服务器 data/backups。</p>
    <div class="row"><button class="btn" id="bkNow">立即备份</button>${adm.demo ? `<button class="btn d" id="clrDemo">清除示例数据（${adm.demo}）</button>` : ''}</div>
    ${adm.backups.length ? `<p class="note">最近备份：${adm.backups.map(esc).join('、')}</p>` : ''}</section>
  <section class="sec"><h3>大屏看板<span>护士站电视 / 平板</span></h3>
    ${st.kiosk_key ? `<p class="note">在电视或平板的浏览器打开下面的链接即可（无需登录，不显示顾客信息）。链接外泄时点“重新生成”，旧链接立即失效。</p>
      <div class="pw link" id="kLink">${esc(location.origin)}/#tv=${esc(st.kiosk_key)}</div>
      <div class="row"><button class="btn" id="kCopy">复制链接</button><a class="btn" href="/#tv=${esc(st.kiosk_key)}" target="_blank" rel="noopener">打开看看</a></div>
      <div class="row"><button class="btn" id="kNew">重新生成</button><button class="btn d" id="kOff">关闭链接</button></div>`
    : `<p class="note">生成一个专用链接，放在护士站电视上全屏显示手术间、仪器状态和今日排班，自动刷新、屏幕常亮，无需登录，不显示顾客信息。</p><div class="row"><button class="btn p" id="kNew">生成大屏链接</button></div>`}</section>
  <section class="sec"><h3>操作日志<button class="btn sm" id="showLog">查看</button></h3><div class="log" id="log"></div></section></div>`;
  return h;
}
async function loadAdmin() { try { adm = await api('GET', '/api/admin/overview'); if (tab === 'me') render(); } catch (e) { fail(e); } }
async function act(method, url, body, msg) { try { const r = await api(method, url, body); if (msg) toast(msg); adm = null; await load(); return r; } catch (e) { fail(e); return null; } }
function showPassword(title, user, pw) {
  open(`<h2>${esc(title)}</h2><p class="lead">请把以下信息告知 ${esc(user)}，对方首次登录时需要改密码。此密码只显示这一次。</p>
  <div class="pw">${esc(pw)}</div><div class="row"><button class="btn" id="cpPw">复制</button><button class="btn p" data-close>完成</button></div>`);
  $('cpPw').onclick = () => navigator.clipboard?.writeText(pw).then(() => toast('已复制'), () => toast('请手动复制'));
}
function editSheet(title, fields, onSave) {
  open(`<h2>${esc(title)}</h2><form id="ef">${fields.map(f => `<div class="fld"><label for="e_${f.k}">${esc(f.t)}</label><input id="e_${f.k}" value="${esc(f.v)}" maxlength="${f.max || 30}"${f.req ? ' required' : ''}></div>`).join('')}
  <p class="err" id="eErr"></p><div class="row"><button type="button" class="btn" data-close>取消</button><button class="btn p">保存</button></div></form>`);
  $('ef').onsubmit = async e => { e.preventDefault(); const v = Object.fromEntries(fields.map(f => [f.k, $('e_' + f.k).value]));
    try { await onSave(v); close(); } catch (err) { $('eErr').textContent = err.message; } };
}
function pwSheet() {
  open(`<h2>修改密码</h2><form id="mf"><div class="fld"><label for="mOld">当前密码</label><input id="mOld" type="password" autocomplete="current-password" required></div>
  <div class="fld"><label for="mNew">新密码</label><input id="mNew" type="password" autocomplete="new-password" minlength="6" required></div>
  <p class="err" id="mErr"></p><div class="row"><button type="button" class="btn" data-close>取消</button><button class="btn p">保存</button></div></form>`);
  $('mf').onsubmit = async e => { e.preventDefault(); try { await api('POST', '/api/me/password', { old: $('mOld').value, new: $('mNew').value }); close(); toast('密码已更新'); } catch (err) { $('mErr').textContent = err.message; } };
}

// ---------- 渲染 / 事件 ----------
const TITLES = { or: '手术室', dev: '光电仪器', bk: '预约', doc: '医生', me: '我的' };
function render() {
  if (!S || dragging) return;
  // 访客只看手术间/仪器状态；统计仅限登录账号
  const lim = !!S.limited, ro = anon();
  const hideTab = t => (lim && (t === 'bk' || t === 'doc')) || (t === 'st' && ro);
  document.querySelectorAll('#tabs button').forEach(b => { b.hidden = hideTab(b.dataset.t); });
  if (hideTab(tab)) tab = 'or';
  $('clinicName').textContent = S.settings.clinic_name; document.title = S.settings.clinic_name;
  $('meTab').textContent = isAdmin() ? '管理' : isGuest() ? '登录' : '我的';
  const nd = new Date();
  $('clock').textContent = `${nd.getMonth() + 1}月${nd.getDate()}日 周${WK[nd.getDay()]} · ${S.me.name}`;
  $('bigClock').textContent = hm(nd);
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.t === tab));
  const v = $('view'), y = window.scrollY, gx = v.querySelector('.g-wrap')?.scrollLeft;
  v.innerHTML = KIOSK ? kioskView() : tab === 'or' ? board('room') : tab === 'dev' ? board('device') : tab === 'bk' ? bookings() : tab === 'doc' ? doctors() : tab === 'st' ? statsView() : meView();
  v.querySelectorAll('[data-h]').forEach(el => { el.style.height = el.dataset.h + '%'; });
  v.querySelectorAll('.hb-t i[data-w]').forEach(el => { el.style.width = el.dataset.w + '%'; });
  v.querySelectorAll('[data-x]').forEach(el => { el.style.left = el.dataset.x + '%'; if (el.dataset.w) el.style.width = `max(3px, ${el.dataset.w}%)`; });
  v.querySelectorAll('[data-lane]').forEach(el => { el.style.top = (4 + el.dataset.lane * LANE_PX) + 'px'; el.style.height = (LANE_PX - 6) + 'px'; });
  v.querySelectorAll('[data-lanes]').forEach(el => { el.style.minHeight = (el.dataset.lanes * LANE_PX + 4) + 'px'; });
  v.querySelectorAll('[data-minw]').forEach(el => { el.style.minWidth = el.dataset.minw + 'px'; });
  const gw = v.querySelector('.g-wrap');
  if (gw && !KIOSK) { // 排班板：切换日期/视图时自动滚到“现在”或第一台；定时刷新时保持原位置
    const key = date + bview + flt;
    const tr = gw.querySelector('.g-track');
    if (key !== gKey && tr) {
      gKey = key;
      const lo = +tr.dataset.lo, pxm = tr.offsetWidth / +tr.dataset.span, visMin = (gw.clientWidth - gw.querySelector('.g-name').offsetWidth) / pxm;
      const starts = b => toMin(b.start), nm = nowMin();
      let target = null;
      if (date === S.today) { // 从仍未结束的最早一台开始显示，同时保证“现在”线在屏幕内
        const left = S.bookings.filter(b => starts(b) + b.dur > nm).map(starts);
        target = Math.max(Math.min(nm, ...left), nm - visMin * 0.7);
      } else if (S.bookings.length) target = Math.min(...S.bookings.map(starts));
      if (target != null) gw.scrollLeft = Math.max(0, (target - 10 - lo) * pxm);
    }
    else if (gx != null) gw.scrollLeft = gx;
  }
  $('fab').hidden = KIOSK || !(canEdit() && (tab === 'bk' || tab === 'doc'));
  const sel = v.querySelector('.days [aria-pressed=true]'); if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  window.scrollTo(0, y);
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.t; try { history.replaceState(null, '', '#' + tab); } catch {} window.scrollTo(0, 0); if (tab === 'me') adm = null; if (tab === 'st') stat = null; render(); if (tab !== 'me' && tab !== 'st') load(); });
$('fab').addEventListener('click', () => bookingSheet());
const findBk = id => S.bookings.find(b => b.id === id) || S.todays.find(b => b.id === id);
const V = $('view');
V.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.bk && !KIOSK) bookingSheet(findBk(+e.target.dataset.bk)); });
V.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'pickDay' && t.value) { date = t.value; load(); }
  else if (t.dataset.rst) act('PUT', `/api/admin/resources/${t.dataset.rst}`, { status: t.value }, '状态已更新');
  else if (t.dataset.urole) act('PUT', `/api/admin/users/${t.dataset.urole}`, { role: t.value }, '角色已更新');
  else if (t.id === 'sMask') act('PUT', '/api/admin/settings', { mask_patients: t.checked }, '已保存');
  else if (t.id === 'sPublic') act('PUT', '/api/admin/settings', { public_view: t.checked }, '已保存');
});
V.addEventListener('click', async e => {
  if (KIOSK) { // 大屏只看不点
    if (e.target.id === 'kFull') document.documentElement.requestFullscreen?.().catch(() => {});
    else if (e.target.id === 'kExit') { location.hash = 'or'; location.reload(); }
    return;
  }
  const tr = e.target.closest('.g-track');
  if (tr && !e.target.closest('[data-bk]')) { // 点击排班板空白处：在该时间新建预约
    if (!canEdit()) return;
    const rect = tr.getBoundingClientRect(), m = +tr.dataset.lo + (e.clientX - rect.left) / rect.width * +tr.dataset.span;
    const start = fromMin(Math.max(0, Math.min(23 * 60 + 45, Math.floor(m / 15) * 15)));
    const [kind, id] = tr.dataset.row.split(':');
    if (kind === 'doc') return bookingSheet(null, { doctor_id: +id, start });
    const r = S.resources.find(x => x.id === +id);
    return bookingSheet(null, { resource_id: +id, type: r && r.kind === 'device' ? 'l' : 's', start });
  }
  const t = e.target.closest('button,[data-bk]'); if (!t) return;
  const d = t.dataset;
  if (d.res) useSheet(+d.res);
  else if (d.day) { date = d.day; load(); }
  else if (d.f) { flt = d.f; render(); }
  else if (d.bv) { bview = d.bv; try { localStorage.setItem('bview', bview); } catch {} render(); }
  else if (d.bk) bookingSheet(findBk(+d.bk));
  else if (t.id === 'logout') { try { await api('POST', '/api/logout'); } catch {} S = null; adm = null; boot(); }
  else if (t.id === 'chgPw') pwSheet();
  else if (t.id === 'goLogin') showLogin();
  else if (t.id === 'printBtn') printSheet();
  else if (d.sr) { stR = d.sr; if (stR !== 'c') { stat = null; } render(); }
  else if (t.id === 'stGo') { if ($('stF').value && $('stT').value) { stF = $('stF').value; stT = $('stT').value; stat = null; render(); } }
  else if (t.id === 'kSelf') { location.hash = 'tv'; location.reload(); }
  else if (t.id === 'kNew') { if (adm.settings.kiosk_key && t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认？旧链接会失效'; return; } act('POST', '/api/admin/kiosk', { on: true }, '大屏链接已生成'); }
  else if (t.id === 'kOff') { if (t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认关闭？'; return; } act('POST', '/api/admin/kiosk', { on: false }, '大屏链接已关闭'); }
  else if (t.id === 'kCopy') navigator.clipboard?.writeText($('kLink').textContent).then(() => toast('已复制'), () => toast('请长按链接手动复制'));
  else if (t.id === 'sOpenSave') act('PUT', '/api/admin/settings', { open_hours: +$('sOpen').value }, '已保存');
  else if (d.rdel) { const r = adm.resources.find(x => x.id === +d.rdel); if (t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认？'; return; } act('DELETE', `/api/admin/resources/${d.rdel}`, null, `已删除 ${r.name}`); }
  else if (d.redit) { const r = adm.resources.find(x => x.id === +d.redit); editSheet('修改 ' + r.name, [{ k: 'name', t: '名称', v: r.name, req: 1 }, { k: 'sub', t: '说明', v: r.sub, max: 40 }], v => api('PUT', `/api/admin/resources/${r.id}`, v).then(() => { adm = null; load(); })); }
  else if (d.ddel) { if (t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认？'; return; } act('DELETE', `/api/admin/doctors/${d.ddel}`, null, '已停用'); }
  else if (d.dedit) { const x = S.doctors.find(y => y.id === +d.dedit); editSheet('修改医生', [{ k: 'name', t: '姓名', v: x.name, req: 1, max: 20 }, { k: 'title', t: '职称', v: x.title, max: 20 }], v => api('PUT', `/api/admin/doctors/${x.id}`, v).then(() => { adm = null; load(); })); }
  else if (d.odel) act('DELETE', `/api/admin/options/${d.odel}`, null, '已删除');
  else if (d.ureset) { if (t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认重置？'; return; } const u = adm.users.find(x => x.id === +d.ureset); const r = await act('POST', `/api/admin/users/${u.id}/reset`); if (r) showPassword('密码已重置', u.name, r.password); }
  else if (d.uact) act('PUT', `/api/admin/users/${d.uact}`, { active: d.on === '1' }, '已更新');
  else if (t.id === 'sNameSave') act('PUT', '/api/admin/settings', { clinic_name: $('sName').value }, '已保存');
  else if (t.id === 'sRetSave') act('PUT', '/api/admin/settings', { retention_days: +$('sRet').value }, '已保存');
  else if (t.id === 'bkNow') { const r = await act('POST', '/api/admin/backup'); if (r) toast('已备份：' + r.file); }
  else if (t.id === 'clrDemo') { if (t.dataset.sure !== '1') { t.dataset.sure = '1'; t.textContent = '确认清除全部示例？'; return; } act('POST', '/api/admin/clear-demo', null, '示例数据已清除'); }
  else if (t.id === 'showLog') {
    try { const rows = await api('GET', '/api/admin/audit');
      $('log').innerHTML = rows.map(r => { const dt = new Date(r.ts); return `<div><time>${dt.getMonth() + 1}/${dt.getDate()} ${hm(dt)}</time><b>${esc(r.username || '系统')}</b> ${esc(r.action)} ${esc(r.target || '')} <span class="muted">${esc(r.detail || '')}</span></div>`; }).join('') || '<p class="empty">暂无</p>';
    } catch (err) { fail(err); }
  }
});
V.addEventListener('submit', async e => {
  e.preventDefault(); const f = e.target, k = f.dataset.add, v = Object.fromEntries(new FormData(f));
  let r;
  if (k === 'room' || k === 'device') r = await act('POST', '/api/admin/resources', { ...v, kind: k }, '已添加');
  else if (k === 'doctor') r = await act('POST', '/api/admin/doctors', v, '已添加');
  else if (k === 'opt-s' || k === 'opt-l') r = await act('POST', '/api/admin/options', { kind: k.slice(-1), label: v.label }, '已添加');
  else if (k === 'user') { r = await act('POST', '/api/admin/users', v); if (r) showPassword('账号已创建', v.name, `账号 ${v.username}　密码 ${r.password}`); }
});
// ---------- 拖动排序（医生 / 手术间 / 仪器），鼠标和手指都可用 ----------
let dragging = false;
function sortIds(row) { return [...row.parentElement.querySelectorAll(`[data-sort="${row.dataset.sort}"]`)].map(x => +x.dataset.id); }
async function saveOrder(row, before) {
  const ids = sortIds(row);
  if (ids.join() === before.join()) return;
  const r = await act('PUT', '/api/admin/order', { kind: row.dataset.sort, ids }, '顺序已保存');
  if (!r) render();
}
V.addEventListener('pointerdown', e => {
  const h = e.target.closest('.drag'); if (!h || e.button > 0) return;
  e.preventDefault();
  const row = h.closest('[data-sort]'), list = row.parentElement, before = sortIds(row);
  dragging = true; row.classList.add('dragging');
  const move = ev => {
    const sibs = [...list.querySelectorAll(`[data-sort="${row.dataset.sort}"]`)].filter(x => x !== row);
    const tgt = sibs.find(x => { const r = x.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
    if (tgt) { if (row.nextElementSibling !== tgt) list.insertBefore(row, tgt); }
    else if (sibs.length && sibs[sibs.length - 1].nextElementSibling !== row) sibs[sibs.length - 1].after(row);
  };
  const up = () => {
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
    row.classList.remove('dragging'); dragging = false; saveOrder(row, before);
  };
  // 监听整个窗口：行在列表里移动位置后仍能继续跟随手指/鼠标
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
});
V.addEventListener('keydown', e => {
  const h = e.target.closest('.drag'); if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const row = h.closest('[data-sort]'), before = sortIds(row), sel = `[data-sort="${row.dataset.sort}"]`;
  if (e.key === 'ArrowUp' && row.previousElementSibling?.matches(sel)) row.previousElementSibling.before(row);
  else if (e.key === 'ArrowDown' && row.nextElementSibling?.matches(sel)) row.nextElementSibling.after(row);
  h.focus(); saveOrder(row, before);
});
setInterval(() => { if (S && !$('app').hidden && !$('sheet').classList.contains('on') && tab !== 'me') render(); }, 30000);
boot();
})();
