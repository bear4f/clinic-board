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
try { const h = location.hash.slice(1); if (['or', 'dev', 'bk', 'doc', 'me'].includes(h)) tab = h; } catch {}

// ---------- API ----------
async function api(method, url, body) {
  const r = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body ? JSON.stringify(body) : undefined });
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
const canEdit = () => S && S.me.role !== 'viewer' && S.me.role !== 'guest';
const isAdmin = () => S && S.me.role === 'admin';
const docName = id => (S.doctors.find(d => d.id === id) || {}).name || '—';
const resName = id => (S.resources.find(r => r.id === id) || {}).name || '已删除';
const activeDocs = () => S.doctors.filter(d => d.active);
async function load() {
  try { S = await api('GET', '/api/state?date=' + date); render(); }
  catch (e) { fail(e); }
}
async function boot() {
  // 已登录 → 正常进入；未登录 → 允许公开查看时以访客身份进入，否则显示登录页
  const r = await fetch('/api/me', { credentials: 'same-origin' }).catch(() => null);
  if (r && r.ok) { const me = await r.json(); if (me.must_change) return showPw(); return startApp(); }
  const st = await fetch('/api/state?date=' + date, { credentials: 'same-origin' }).catch(() => null);
  guestOk = !!(st && st.ok);
  if (guestOk) { S = await st.json(); return startApp(); }
  showLogin();
}
async function startApp() {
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
  if (b.date === S.today && nowMin() > toMin(b.start) + b.dur) return '<span class="tag done">未开始/已超时</span>';
  return '';
}
const opts = (arr, v) => arr.map(o => `<option value="${esc(o.v)}"${String(o.v) === String(v) ? ' selected' : ''}>${esc(o.t)}</option>`).join('');
// 项目选择：下拉选预设项目，选“其他”再手动输入（不用 datalist，手机上它的候选框会挡住输入框）
const OTHER = '__other__';
const projOpts = (labels, v) => '<option value="">请选择</option>' + labels.map(l => `<option value="${esc(l)}"${l === v ? ' selected' : ''}>${esc(l)}</option>`).join('')
  + `<option value="${OTHER}"${v && !labels.includes(v) ? ' selected' : ''}>其他（手动填写）</option>`;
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
// 已用时长：大号数字 + 小号单位
function used(t) { const m = Math.max(0, Math.round((Date.now() - t) / 60000)); return m < 60 ? `<b>${m}</b>分` : `<b>${Math.floor(m / 60)}</b>时<b>${pad(m % 60)}</b>分`; }
function pageHead(title, sub, right) { return `<div class="ph"><div class="ph-t"><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${right || ''}</div>`; }
function board(kind) {
  const list = S.resources.filter(r => r.kind === kind), c = { idle: 0, busy: 0, off: 0 };
  list.forEach(r => c[r.status]++);
  const room = kind === 'room', docLabel = room ? '主刀' : '操作', busyWord = room ? '手术中' : '治疗中';
  const tiles = list.map(r => {
    const nx = nextFor(r.id), u = r.use, no = roomNo(r.name), busy = r.status === 'busy';
    const plate = busy ? `<span>${busyWord}</span><em>已用 ${used(u.since)}</em>` : r.status === 'off' ? '<span>停用 · 维护</span>' : '<span>空闲</span>';
    const body = busy ? `<strong>${esc(u.project)}</strong><span>${docLabel} <b>${esc(docName(u.surgeon_id))}</b>${u.patient ? ` · ${esc(u.patient)}` : ''}</span>` : '';
    // 该房间/仪器今日排程小时间轴（08:00–20:00，有更早/更晚的自动延长）
    const mine = S.todays.filter(b => b.resource_id === r.id);
    let lo = 8 * 60, hi = 20 * 60;
    mine.forEach(b => { lo = Math.min(lo, Math.floor(toMin(b.start) / 60) * 60); hi = Math.max(hi, Math.ceil((toMin(b.start) + b.dur) / 60) * 60); });
    const sp = hi - lo, nm = nowMin();
    const bar = `<span class="tl mini">${mine.map(b => `<span class="blk ${b.type}${b.status === 'done' ? ' done' : ''}${b.status === 'in_progress' ? ' prog' : ''}" data-x="${(toMin(b.start) - lo) / sp * 100}" data-w="${b.dur / sp * 100}"></span>`).join('')}${nm > lo && nm < hi ? `<span class="nowl" data-x="${(nm - lo) / sp * 100}"></span>` : ''}</span>
      <span class="axis"><span>${fromMin(lo)}</span><span>今日 ${mine.length} 个预约</span><span>${fromMin(hi)}</span></span>`;
    return `<button class="tile ${r.status}" data-res="${r.id}" aria-label="${esc(r.name)} ${ST[r.status]}">
      <span class="t-top"><span class="no${no ? '' : ' ic'}">${no || ICON[r.icon] || ICON.l}</span><span class="t-name"><b>${esc(r.name)}</b><small>${esc(r.sub)}</small></span></span>
      <span class="plate">${plate}</span><span class="t-body">${body}<span class="t-sched">${bar}</span></span>
      <span class="t-next">${nx ? `<i>下一台</i><time>${esc(nx.start)}</time>${esc(nx.project)} · ${esc(docName(nx.surgeon_id))}` : '<i>今日无后续预约</i>'}</span></button>`;
  }).join('');
  const stat = `<div class="stat"><div class="u"><b>${c.busy}</b><span>${busyWord}</span></div><div class="f"><b>${c.idle}</b><span>空闲</span></div><div><b>${c.off}</b><span>停用</span></div></div>`;
  const hint = canEdit() ? `点空闲的开始使用；点使用中的可修改当前${room ? '手术' : '项目'}或结束。` : isGuest() ? '访客模式：仅可查看，不显示顾客信息。' : '当前账号为只读。';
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
    const mins = items.filter(it => !it.ghost).reduce((a, it) => a + it.b.dur, 0);
    const blocks = items.map(({ b, ghost, lane }) => {
      const st = b.status === 'in_progress' ? ' prog' : b.status === 'done' ? ' done' : '';
      const line2 = [r.kind === 'doc' ? resName(b.resource_id) : docName(b.surgeon_id), b.patient].filter(Boolean).map(esc).join(' · ');
      return `<button class="g-blk ${b.type}${st}${ghost ? ' ghost' : ''}" data-bk="${b.id}" data-x="${pct(toMin(b.start))}" data-w="${b.dur / span * 100}" data-lane="${lane}"
        title="${esc(b.start)}–${fromMin(toMin(b.start) + b.dur)} ${esc(b.project)} · ${esc(resName(b.resource_id))} · 主诊 ${esc(docName(b.doctor_id))} / ${b.type === 's' ? '手术' : '操作'} ${esc(docName(b.surgeon_id))}">
        <b>${esc(b.start)}${ghost ? ' 主诊' : ''}</b> ${esc(b.project)}<span>${line2}</span></button>`;
    }).join('');
    const busy = isToday && r.busy ? `<em>${esc(r.busy)}</em>` : '';
    return `<div class="g-row"><div class="g-name"><b>${esc(r.label)}</b><span>${items.filter(it => !it.ghost).length}个 ${Math.round(mins / 6) / 10}小时</span>${busy}</div>
      <div class="g-track" data-row="${r.kind}:${r.id}" data-lanes="${lanes}" data-lo="${lo}" data-span="${span}">${hours.slice(1, -1).map(h => `<i class="g-tick" data-x="${pct(h)}"></i>`).join('')}${blocks}${nowLine}</div></div>`;
  }).join('');
  const head = `<div class="g-row g-head"><div class="g-name"></div><div class="g-axis">${hours.slice(0, -1).map(h => `<span data-x="${pct(h)}">${fromMin(h)}</span>`).join('')}</div></div>`;
  return `<div class="g-wrap"><div class="gantt" data-minw="${span / 60 * HOUR_PX + 110}">${head}${body}</div></div>
  <p class="note">${canEdit() ? '点击色块查看/修改预约；点击空白处可直接在该时间新建预约。' : '点击色块查看详情。'}虚线框表示该医生是主诊、由其他医生操作。</p>`;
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
  const n = list.length, mins = list.reduce((a, b) => a + b.dur, 0);
  const seg = (arr, key, cur) => `<div class="seg">${arr.map(([k, t]) => `<button data-${key}="${k}" aria-pressed="${cur === k}">${t}</button>`).join('')}</div>`;
  const sum = `<div class="stat"><div><b>${n}</b><span>${date === S.today ? '今日预约' : '当日预约'}</span></div><div><b>${Math.round(mins / 6) / 10}</b><span>预计小时</span></div></div>`;
  return pageHead('预约排期', dayTitle(), sum) + `<div class="bar">${dayStrip()}</div>
  <div class="bar">${seg([['doc', '按医生'], ['res', '按手术间/仪器'], ['list', '列表']], 'bv', bview)}${seg([['all', '全部'], ['s', '手术'], ['l', '光电']], 'f', flt)}</div>
  ${main}`;
}
function bookingSheet(b, preset) {
  const isNew = !b, ro = !canEdit();
  if (ro && isNew) return;
  b = b || { type: flt === 'l' ? 'l' : 's', project: '', resource_id: '', doctor_id: '', surgeon_id: '', patient: '', date, start: '09:00', dur: 60, note: '', ...preset };
  const docs = activeDocs().map(d => ({ v: d.id, t: d.name + (d.title ? ' · ' + d.title : '') }));
  const durs = [15, 30, 45, 60, 90, 120, 150, 180, 240, 300, 360].concat(b.dur).filter((v, i, a) => a.indexOf(v) === i).sort((x, y) => x - y);
  open(`<h2>${isNew ? '新建预约' : ro ? '预约详情' : '修改预约'}</h2>${b.is_demo ? '<p class="lead">示例数据</p>' : ''}
  <form id="bf"><fieldset ${ro ? 'disabled' : ''}>
  <div class="fld"><label>类型</label><div class="seg" id="fType">${[['s', '手术'], ['l', '光电治疗']].map(([k, t]) => `<button type="button" data-v="${k}" aria-pressed="${b.type === k}">${t}</button>`).join('')}</div></div>
  <div class="fld"><label for="fProjS">项目</label>${projField('fProj', S.options[b.type].map(o => o.label), b.project)}</div>
  <div class="fld"><label for="fRes" id="lRes">手术间</label><select id="fRes" required></select></div>
  <div class="fld"><label for="fDoc">主诊医生</label><select id="fDoc" required><option value="">请选择</option>${opts(docs, b.doctor_id)}</select></div>
  <div class="fld"><label for="fSur" id="lSur">手术医生</label><select id="fSur"><option value="">同主诊医生</option>${opts(docs, b.surgeon_id !== b.doctor_id ? b.surgeon_id : '')}</select></div>
  <div class="fld"><label for="fPat">顾客</label><div class="inl"><input id="fPat" ${isNew ? '' : `placeholder="${isGuest() ? '登录后可见' : esc(b.patient || '未填写') + '（留空保持不变）'}"`} autocomplete="off" maxlength="40">${!isNew && b.masked && !ro ? '<button type="button" class="btn sm" id="fReveal">显示全名</button>' : ''}</div></div>
  <div class="fld"><label for="fDate">日期</label><input id="fDate" type="date" value="${esc(b.date)}" required></div>
  <div class="fld"><label for="fStart">开始时间</label><input id="fStart" type="time" step="300" value="${esc(b.start)}" required></div>
  <div class="fld"><label for="fDur">预估时长</label><select id="fDur">${opts(durs.map(d => ({ v: d, t: d < 60 ? d + ' 分钟' : (d % 60 ? Math.floor(d / 60) + ' 小时 ' + d % 60 + ' 分' : d / 60 + ' 小时') })), b.dur)}</select></div>
  <div class="fld"><label for="fNote">备注</label><textarea id="fNote" maxlength="200" placeholder="麻醉方式、准备事项（请勿填写病情等敏感信息）">${esc(b.note)}</textarea></div>
  </fieldset><p class="err" id="fErr"></p>
  <div class="row">${ro ? '<button type="button" class="btn" data-close>关闭</button>' : (isNew ? '<button type="button" class="btn" data-close>取消</button>' : (b.status === 'scheduled' ? '<button type="button" class="btn d" id="fCancel">取消预约</button>' : '')) + '<button class="btn p" id="fSave">保存</button>'}</div></form>`);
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
  if (!ro) $('bf').onsubmit = e => { e.preventDefault(); save(false); };
  const c = $('fCancel');
  if (c) c.onclick = async () => {
    if (c.dataset.sure !== '1') { c.dataset.sure = '1'; c.textContent = '确认取消？'; return; }
    try { await api('POST', `/api/bookings/${b.id}/cancel`); close(); toast('预约已取消'); load(); } catch (e) { $('fErr').textContent = e.message; }
  };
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
    const ops = mine.filter(b => b.surgeon_id === d.id), mins = ops.reduce((a, b) => a + b.dur, 0);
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

// ---------- 我的 / 管理 ----------
function meView() {
  const me = S.me;
  if (isGuest()) return pageHead('登录', '') + `<div class="cols"><section class="sec"><h3>访客模式<span>版本 ${esc(S.version)}</span></h3>
    <p class="muted">当前未登录，可以查看手术室、光电仪器、预约和医生安排，但不显示顾客信息。工作人员登录后可开始使用、新建和修改预约。</p>
    <div class="row"><button class="btn p" id="goLogin">登录</button></div></section></div>`;
  let h = pageHead(isAdmin() ? '管理' : '我的', isAdmin() ? '手术间、仪器、医生、项目选项、账号与隐私设置' : '') + `<div class="cols"><section class="sec"><h3>我的账号<span>版本 ${esc(S.version)}</span></h3>
    <div class="it"><span>${esc(me.name)} <small>${esc(me.username)} · ${ROLE[me.role]}</small></span></div>
    <div class="row"><button class="btn" id="chgPw">修改密码</button><button class="btn" id="logout">退出登录</button></div>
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
    <label class="switch"><input type="checkbox" id="sPublic"${st.public_view ? ' checked' : ''}> 允许不登录直接查看（访客看不到顾客姓名和备注）</label>
    <label class="switch"><input type="checkbox" id="sMask"${st.mask_patients ? ' checked' : ''}> 列表中脱敏显示顾客姓名（周** ）</label>
    <div class="add"><label class="switch" for="sRet">顾客信息保留天数</label><input id="sRet" type="number" min="0" max="3650" value="${st.retention_days}"><button id="sRetSave">保存</button></div>
    <p class="note">超过保留天数的预约会自动清除顾客姓名和备注（0 = 不清除）。数据库每天自动备份到服务器 data/backups。</p>
    <div class="row"><button class="btn" id="bkNow">立即备份</button>${adm.demo ? `<button class="btn d" id="clrDemo">清除示例数据（${adm.demo}）</button>` : ''}</div>
    ${adm.backups.length ? `<p class="note">最近备份：${adm.backups.map(esc).join('、')}</p>` : ''}</section>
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
  $('clinicName').textContent = S.settings.clinic_name; document.title = S.settings.clinic_name;
  $('meTab').textContent = isAdmin() ? '管理' : isGuest() ? '登录' : '我的';
  const nd = new Date();
  $('clock').textContent = `${nd.getMonth() + 1}月${nd.getDate()}日 周${WK[nd.getDay()]} · ${S.me.name}`;
  $('bigClock').textContent = hm(nd);
  document.querySelectorAll('#tabs button').forEach(b => b.setAttribute('aria-current', b.dataset.t === tab));
  const v = $('view'), y = window.scrollY, gx = v.querySelector('.g-wrap')?.scrollLeft;
  v.innerHTML = tab === 'or' ? board('room') : tab === 'dev' ? board('device') : tab === 'bk' ? bookings() : tab === 'doc' ? doctors() : meView();
  v.querySelectorAll('[data-x]').forEach(el => { el.style.left = el.dataset.x + '%'; if (el.dataset.w) el.style.width = `max(3px, ${el.dataset.w}%)`; });
  v.querySelectorAll('[data-lane]').forEach(el => { el.style.top = (4 + el.dataset.lane * LANE_PX) + 'px'; el.style.height = (LANE_PX - 6) + 'px'; });
  v.querySelectorAll('[data-lanes]').forEach(el => { el.style.minHeight = (el.dataset.lanes * LANE_PX + 4) + 'px'; });
  v.querySelectorAll('[data-minw]').forEach(el => { el.style.minWidth = el.dataset.minw + 'px'; });
  const gw = v.querySelector('.g-wrap');
  if (gw) { // 排班板：切换日期/视图时自动滚到“现在”或第一台；定时刷新时保持原位置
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
  $('fab').hidden = !(canEdit() && (tab === 'bk' || tab === 'doc'));
  const sel = v.querySelector('.days [aria-pressed=true]'); if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  window.scrollTo(0, y);
}
$('tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; tab = b.dataset.t; try { history.replaceState(null, '', '#' + tab); } catch {} window.scrollTo(0, 0); if (tab === 'me') adm = null; render(); if (tab !== 'me') load(); });
$('fab').addEventListener('click', () => bookingSheet());
const findBk = id => S.bookings.find(b => b.id === id) || S.todays.find(b => b.id === id);
const V = $('view');
V.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.bk) bookingSheet(findBk(+e.target.dataset.bk)); });
V.addEventListener('change', async e => {
  const t = e.target;
  if (t.id === 'pickDay' && t.value) { date = t.value; load(); }
  else if (t.dataset.rst) act('PUT', `/api/admin/resources/${t.dataset.rst}`, { status: t.value }, '状态已更新');
  else if (t.dataset.urole) act('PUT', `/api/admin/users/${t.dataset.urole}`, { role: t.value }, '角色已更新');
  else if (t.id === 'sMask') act('PUT', '/api/admin/settings', { mask_patients: t.checked }, '已保存');
  else if (t.id === 'sPublic') act('PUT', '/api/admin/settings', { public_view: t.checked }, '已保存');
});
V.addEventListener('click', async e => {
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
