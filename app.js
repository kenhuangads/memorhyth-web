/* MemoRhyth 前端（vanilla JS，無建置步驟）
   parser.js 是唯一的產生檔：伺服器那套解析規則的瀏覽器版，打字當下就能預覽、按下去立刻有結果。 */
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
/** 發佈時的版本戳記（?v=…）；延後載入的檔案也要帶，否則會拿到舊快取 */
const V = new URL(document.currentScript?.src ?? location.href).search;

/* ===== 雲端版金鑰（用 ?key= 開啟一次即記住；本機版不需要） =====
   注意：不從網址移除 key——iOS「加入主畫面」以當前網址為進入點，
   保留 key 才能把金鑰一起帶進獨立的 App 容器。 */
{
  const k = new URLSearchParams(location.search).get('key');
  if (k) localStorage.setItem('mr-app-key', k);
}
const APP_KEY = () => localStorage.getItem('mr-app-key') || '';
const authHeaders = () => (APP_KEY() ? { 'X-App-Key': APP_KEY() } : {});
/* API 位置：本機走相對路徑；GitHub Pages 由 <meta name="mr-api-base"> 指定（發佈腳本注入） */
const API_BASE = document.querySelector('meta[name="mr-api-base"]')?.content || '';
const rel = (p) => (p.startsWith('/') ? (API_BASE ? API_BASE + p : '.' + p) : p);
/* <a href> 下載連結帶不了 header → 金鑰改掛在網址上 */
const authedHref = (p) => rel(p) + (APP_KEY() ? `?key=${encodeURIComponent(APP_KEY())}` : '');

/* ===== 小工具 ===== */
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ic = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}" /></svg>`;
const money = (n) => `$${Math.round(n).toLocaleString('zh-TW')}`;
/** 主角數字：把字數交給 CSS，位數多就自己縮小，不會把畫面撐寬 */
const fit = (text) => `style="--n:${text.length}"`;
const sum = (list) => list.reduce((s, e) => s + e.amount, 0);
const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** 區域網路用 http 開本機版時沒有 crypto.randomUUID，自己組一個 */
const uuid = () =>
  crypto.randomUUID?.() ??
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (+c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (+c / 4)))).toString(16));
const store = {
  get(key, fallback) {
    try {
      return JSON.parse(localStorage.getItem(key)) ?? fallback;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 空間滿了就算了，這裡存的都是可以重新抓的東西 */
    }
  },
};

const CATEGORIES = ['餐飲', '飲料', '交通', '購物', '娛樂', '醫療', '美容', '居家', '教育', '其他'];
const CAT_ICON = { 餐飲: 'bowl', 飲料: 'cup', 交通: 'bus', 購物: 'bag', 娛樂: 'ticket', 醫療: 'cross', 美容: 'spark', 居家: 'home', 教育: 'book', 其他: 'more' };
const tile = (cat, cls = '') => `<span class="tile ${cls}" data-cat="${esc(cat)}">${ic(CAT_ICON[cat] ?? 'more')}</span>`;
const plainTile = (icon, cls = '') => `<span class="tile ${cls}">${ic(icon)}</span>`;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { timeout = 20_000, ...init } = {}) {
  const res = await fetch(rel(path), {
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    signal: AbortSignal.timeout(timeout),
    ...init,
  });
  if (res.status === 401) {
    askKey();
    throw new ApiError('需要金鑰', 401);
  }
  if (!res.ok) throw new ApiError((await res.json().catch(() => ({}))).error || `伺服器出錯了（${res.status}）。`, res.status);
  return res.json();
}

const nap = (ms) => new Promise((r) => setTimeout(r, ms));
/** 手機切換基地台、剛出電梯時，舊的連線常常卡死：不回應也不報錯。
    超過平常的時間就換一條連線再送一次，先回來的算數。
    只能用在重送不會重複執行的請求（伺服器認得同一個 id）；「復原」這種指令不行。 */
async function sendTwice(send, ms, onAgain = () => {}) {
  const tries = [send()];
  const answered = tries[0].then(() => true, () => true);
  if (!(await Promise.race([answered, nap(ms)]))) {
    onAgain();
    tries.push(send());
  }
  try {
    return await Promise.any(tries);
  } catch (err) {
    throw err.errors.find((e) => e.status) ?? err.errors[0];
  }
}

/** 把瀏覽器的英文錯誤換成看得懂的話 */
function friendlyError(err) {
  const m = String(err?.message ?? err);
  if (err?.name === 'TimeoutError' || /timeout|aborted/i.test(m)) return '等太久沒有回應。';
  if (/Failed to fetch|NetworkError|load failed/i.test(m)) return navigator.onLine ? '連不上伺服器。' : '現在沒有網路。';
  return m;
}

/* ===== 時間 ===== */
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];
const dateOf = (s) => {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
};
const dayDiff = (s) => {
  const t = new Date();
  return Math.round((dateOf(s) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86_400_000);
};
/** 今天／昨天／12/25（五）；不是今年的要帶年份——每年一次的提醒下一次常常在明年 */
function dayName(s) {
  const near = { 0: '今天', 1: '明天', 2: '後天', '-1': '昨天', '-2': '前天' }[dayDiff(s)];
  if (near) return near;
  const d = dateOf(s);
  return `${d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '/' : ''}${d.getMonth() + 1}/${d.getDate()}（${WEEKDAYS[d.getDay()]}）`;
}
function whenText(s) {
  if (!s) return '';
  const t = s.slice(11, 16);
  return t && t !== '00:00' ? `${dayName(s)} ${t}` : dayName(s);
}
/** 還有多久：遠的講天，近的講時分 */
function untilText(s) {
  const min = Math.round((new Date(s) - Date.now()) / 60_000);
  const abs = Math.abs(min);
  const span = abs < 60 ? `${abs} 分鐘` : abs < 24 * 60 ? `${Math.round(abs / 60)} 小時` : `${Math.round(abs / 1440)} 天`;
  return min >= 0 ? `還有 ${span}` : `過了 ${span}`;
}

/* ===== 週期規則 → 中文標籤 =====
   規則字串是 RRULE 的子集（FREQ=MONTHLY;BYMONTHDAY=5…）。語意以 src/recurrence.ts 的
   describeRule 為準，這裡是同一份邏輯的前端版——改規則格式時兩邊要一起改。 */
const RULE_DAYS = { MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六', SU: '日' };
const RULE_COUNT = ['', '', '兩', '三', '四', '五', '六', '七', '八', '九', '十'];
function lunarDayLabel(d) {
  if (d === 10) return '初十';
  if (d === 20) return '二十';
  if (d === 30) return '三十';
  return ['初', '十', '廿', '三'][Math.floor(d / 10)] + ['十', '一', '二', '三', '四', '五', '六', '七', '八', '九'][d % 10];
}
function repeatLabel(rule) {
  if (!rule) return '';
  const f = Object.fromEntries(rule.split(';').map((p) => p.split('=')));
  const n = Number(f.INTERVAL || 1);
  const cnt = RULE_COUNT[n] || String(n);
  switch (f.FREQ) {
    case 'DAILY':
      return n === 1 ? '每天' : `每${cnt}天`;
    case 'WEEKLY': {
      if (n === 1 && f.BYDAY === 'MO,TU,WE,TH,FR') return '每個平日';
      if (n === 1 && f.BYDAY === 'SA,SU') return '每個週末';
      const days = (f.BYDAY || '').split(',').filter(Boolean).map((d) => RULE_DAYS[d]).join('、');
      return `每${n === 1 ? '' : cnt}週${days}`;
    }
    case 'MONTHLY': {
      const every = n === 1 ? '每月' : n === 3 ? '每季' : n === 6 ? '每半年' : `每${cnt}個月`;
      if (f['X-LUNAR-DAY']) return `${every}農曆${f['X-LUNAR-DAY'].split(',').map((d) => lunarDayLabel(Number(d))).join('、')}`;
      if (!f.BYMONTHDAY) return every;
      if (f.BYMONTHDAY === '-1') return `${every}底`;
      return `${every} ${f.BYMONTHDAY.split(',').map((d) => (d === '-1' ? '月底' : d)).join('、')} 號`;
    }
    case 'YEARLY': {
      const every = n === 1 ? '每年' : `每${cnt}年`;
      if (f['X-LUNAR']) {
        const [m, d] = f['X-LUNAR'].split('-').map(Number);
        return `${every}農曆${['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'][m - 1]}月${lunarDayLabel(d)}`;
      }
      return f.BYMONTH && f.BYMONTHDAY ? `${every} ${f.BYMONTH}/${f.BYMONTHDAY.split(',')[0]}` : every;
    }
    default:
      return '';
  }
}

/* ===== 提示、底部面板、確認 ===== */
let toastTimer = null;
function toast(message, ms = 3200) {
  const el = $('#toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

let onSheetClose = null;
let sheetAbort = new AbortController();
/** 綁在面板內容上的監聽都帶這個訊號，換下一張面板時自動解除 */
const sheetSignal = () => sheetAbort.signal;
function openSheet(title, html) {
  sheetAbort.abort();
  sheetAbort = new AbortController();
  onSheetClose?.();
  onSheetClose = null;
  $('#sheet-title').textContent = title;
  $('#sheet-content').innerHTML = html;
  $('#sheet').hidden = false;
  document.documentElement.style.overflow = 'hidden'; // 面板開著時，底下的頁面不跟著捲
  dressHeadings();
}
function closeSheet() {
  sheetAbort.abort();
  $('#sheet').hidden = true;
  $('#sheet-content').innerHTML = '';
  document.documentElement.style.overflow = '';
  onSheetClose?.();
  onSheetClose = null;
}
$('#sheet').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet();
});

/** 面板裡的表單：存的時候鎖住按鈕，成功就關掉並重抓，失敗留在原地講原因 */
function onSubmit(sel, save, message = '改好了') {
  $(sel).addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button:not([type="button"])', e.target);
    btn.disabled = true;
    try {
      const said = await save(new FormData(e.target));
      closeSheet();
      toast(said || message);
      afterChange(sel === '#spend-form');
    } catch (err) {
      btn.disabled = false;
      toast(`存不了：${friendlyError(err)}`);
    }
  });
}

/** 要使用者點頭的事（刪除救不回來） */
function ask({ title, body = '', ok = '好', danger = false }) {
  return new Promise((resolve) => {
    openSheet(
      title,
      `<p>${body}</p><div class="sheet-actions"><button class="btn second" data-close>先不要</button>
       <button class="btn ${danger ? 'danger' : ''}" id="ask-ok">${esc(ok)}</button></div>`,
    );
    let answer = false;
    onSheetClose = () => resolve(answer);
    $('#ask-ok').addEventListener('click', () => {
      answer = true;
      closeSheet();
    });
  });
}

/** 401：iOS 主畫面 App 的容器是獨立的，貼一次金鑰即可 */
function askKey() {
  if ($('#key-input')) return;
  openSheet(
    '先貼上你的金鑰',
    `<form id="key-form" class="form">
      <label class="field"><span>專屬網址，或 ?key= 後面那一串（在電腦的「私人連結.txt」裡）</span>
        <input id="key-input" type="text" autocomplete="off" autocapitalize="none" /></label>
      <button class="btn">打開我的帳本</button></form>`,
  );
  $('#key-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#key-input').value.trim();
    const key = /[?&]key=([A-Za-z0-9]+)/.exec(v)?.[1] ?? v;
    if (!key) return;
    localStorage.setItem('mr-app-key', key);
    location.reload();
  });
}

/* ===== 標題字體 =====
   粉圓體整套好幾 MB，只抓畫面上標題真的用到的那幾個字（十幾 KB）；
   抓不到就用系統字，不影響使用。
   用到的字會寫在網址裡送給 Google：標題只能放介面文字，店名、品項、筆記內容不可以進 h1／h2。 */
const dressed = { Huninn: new Set(), Rubik: new Set() };
async function loadGlyphs(family, weight, text) {
  const fresh = [...new Set(text)].filter((c) => c.trim() && !dressed[family].has(c)).sort();
  if (fresh.length === 0 || !window.FontFace) return;
  fresh.forEach((c) => dressed[family].add(c));
  try {
    const css = await (
      await fetch(`https://fonts.googleapis.com/css2?family=${family}${weight ? `:wght@${weight}` : ''}&display=swap&text=${encodeURIComponent(fresh.join(''))}`)
    ).text();
    const src = /url\((https:[^)]+)\)/.exec(css)?.[1];
    if (!src) return;
    const face = new FontFace(family, `url(${src})`, {
      weight: String(weight || 400),
      display: 'swap',
      unicodeRange: fresh.map((c) => 'U+' + c.codePointAt(0).toString(16)).join(','),
    });
    document.fonts.add(await face.load());
  } catch {
    /* 離線或連不到字體服務 */
  }
}
let dressTimer = null;
function dressHeadings() {
  clearTimeout(dressTimer);
  dressTimer = setTimeout(() => loadGlyphs('Huninn', 0, $$('h1, h2, .empty b').map((h) => h.textContent).join('')), 30);
}
loadGlyphs('Rubik', 700, '0123456789$,.%+-/:');
loadGlyphs('Huninn', 0, '早安午晚，餐吃了什麼？今天花還沒記帳這個月錢都去哪剛的要做事筆本年0123456789 件等你慢來也好！');

/* ===== 主視覺：天色跟著時間走 ===== */
const SKY_TOP = { morning: '#BFE3F5', day: '#9FD6F2', dusk: '#F7A072', night: '#161B3D' };
const darkMode = matchMedia('(prefers-color-scheme: dark)');
function paintSky() {
  const h = new Date().getHours() + new Date().getMinutes() / 60;
  // 手機設成深色模式的人不想看到亮晃晃的天空：一律夜景
  const sky = darkMode.matches ? 'night' : h >= 5 && h < 10 ? 'morning' : h >= 10 && h < 16 ? 'day' : h >= 16 && h < 18.5 ? 'dusk' : 'night';
  $('#hero').dataset.sky = sky;
  $('meta[name="theme-color"]').content = SKY_TOP[sky];
  const now = new Date();
  $('#today-line').textContent = `${now.getMonth() + 1} 月 ${now.getDate()} 日　星期${WEEKDAYS[now.getDay()]}`;
}
paintSky();
setInterval(paintSky, 5 * 60_000);
darkMode.addEventListener?.('change', paintSky);

const hello = () => {
  const h = new Date().getHours();
  return h >= 5 && h < 11 ? '早安' : h >= 11 && h < 18 ? '午安' : '晚安';
};
const TITLES = { expenses: '記帳本', tasks: '要做的事', notes: '筆記本' };
let homeGreeting = [hello()];
const paintGreeting = (phrases) => ($('#greeting').innerHTML = phrases.map((p) => `<span>${esc(p)}</span>`).join(''));
function setGreeting(phrases) {
  homeGreeting = phrases;
  if (currentTab === 'overview') paintGreeting(phrases);
}
/** 記好一筆，泡泡跳一下 */
function cheer() {
  const b = $('#buddy');
  b.classList.remove('cheer');
  void b.getBoundingClientRect(); // 重新觸發動畫
  b.classList.add('cheer');
}

/* ===== 分頁 ===== */
let currentTab = 'overview';
const renderers = {};

function switchTab(name, { top = false } = {}) {
  if (name !== currentTab) clearDoneCards();
  if (top) window.scrollTo(0, 0);
  currentTab = name;
  $$('.tab').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
    if (b.dataset.tab === name) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
  $('#hero').dataset.mode = name === 'overview' ? 'home' : 'slim';
  paintGreeting(TITLES[name] ? [TITLES[name]] : homeGreeting);
  dressHeadings();
  return renderers[name]?.();
}
$$('.tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab, { top: true })));
/** 重新整理目前這一頁的資料 */
const refresh = () => renderers[currentTab]?.();

/** 每個分頁現在畫的是哪一份：一樣就不重畫，切回 App 時畫面不會閃、展開的也不會收起來。
    記到「小時」是因為「今天」「還有 3 小時」會隨時間變，放著過夜要重畫。 */
const shown = {};
/**
 * 先用上次的資料把畫面撐起來，再拿新的：App 一打開就有東西看，不必等網路。
 */
async function load(panelId, path, paint, { keep = true } = {}) {
  const key = `mr-cache:${path}`;
  const panel = $(panelId);
  const draw = (data) => {
    const sign = `${stamp(new Date()).slice(0, 13)} ${JSON.stringify({ ...data, now: 0 })}`;
    if (shown[panelId]?.path === path && shown[panelId].sign === sign) return;
    shown[panelId] = { path, sign };
    paint(data);
  };
  const old = keep ? store.get(key, null) : null;
  if (old) draw(old);
  else if (!panel.childElementCount) panel.innerHTML = skeletonHtml;
  panel.setAttribute('aria-busy', String(!old));
  try {
    const fresh = await api(path);
    if (keep) store.set(key, fresh);
    draw(fresh);
    return fresh;
  } catch (err) {
    // 剛記好一筆、重抓時剛好斷線：存著的那份已經作廢，但畫面上原本的還在，留著比「打不開」好
    if (old || shown[panelId]?.path === path) {
      if (err.status !== 401) toast(`${friendlyError(err)}\n先給你看上次的資料。`);
      return old;
    }
    delete shown[panelId];
    panel.innerHTML = `<section class="panel empty">${emptyArt}<b>打不開</b><p class="sub">${esc(friendlyError(err))}</p>
      <button class="btn second small" data-reload>重新載入</button></section>`;
    dressHeadings();
    return null;
  } finally {
    panel.removeAttribute('aria-busy');
  }
}
const skeletonHtml = '<section class="panel" aria-hidden="true"><p><span class="skeleton"></span></p><p><span class="skeleton" style="width:82%;height:44px"></span></p><p><span class="skeleton" style="width:40%"></span></p></section>'.repeat(2);
const emptyArt = `<img src="./art/empty.svg${V}" alt="" width="168" height="126" />`;

/* ===== 一筆支出怎麼顯示 ===== */
const MEALS = /^(?:早午餐|早餐|午餐|中餐|晚餐|宵夜|消夜|下午茶|點心|飲料)$/;
const splitLabel = (note, merchant) => window.MRParser?.splitLabel(note, merchant) ?? { note, merchant: merchant || null };
/** 吃的看店名（麥味登），其他看品項（網路費） */
function spendText(e) {
  const s = splitLabel(e.note, e.merchant);
  if (/^統編 ?\d{8}$/.test(s.merchant ?? '')) s.merchant = null; // 發票 QR 只有統編沒有店名，印出來也看不懂
  return s.merchant && MEALS.test(s.note) ? { title: s.merchant, sub: s.note } : { title: s.note, sub: s.merchant ?? '' };
}
/** 畫面上出現過的支出，點開編輯時要用 */
const spendById = new Map();
function spendRow(e, { day = false, flag = '' } = {}) {
  spendById.set(e.id, e);
  const t = spendText(e);
  const time = e.occurred_at.slice(11, 16);
  // 只說「晚餐 619」沒說幾點的，存的是 12:00；照著印出來像是真的中午吃晚餐
  const clock = time && !['00:00', '12:00'].includes(time) ? time : '';
  const meta = [t.sub, day ? `${dayName(e.occurred_at)} ${clock}`.trim() : clock].filter(Boolean).join('　');
  return `<button class="row" data-spend="${esc(e.id)}">${tile(e.category)}
    <span class="grow"><span class="title">${esc(t.title)}</span>${meta ? `<span class="sub" style="display:block">${esc(meta)}</span>` : ''}${flag}</span>
    <span class="amount">${money(e.amount)}</span></button>`;
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-reload]')) return location.reload();
  const row = e.target.closest('[data-spend]');
  if (row && spendById.has(row.dataset.spend)) editSpend(spendById.get(row.dataset.spend));
});

/** 大大的金額欄：寬度跟著字數走，數字才會真的在正中間 */
const amountField = (value, attrs) =>
  `<label class="amount-field" style="--n:${String(value).length}"><span>$</span><input ${attrs} value="${esc(value)}" aria-label="金額" /></label>`;
document.addEventListener('input', (e) => e.target.closest?.('.amount-field')?.style.setProperty('--n', Math.max(1, e.target.value.length)));

const catPickerHtml = (current, name) =>
  `<div class="cats">${CATEGORIES.map((c) =>
    name
      ? `<label data-cat="${c}"><input type="radio" name="${name}" value="${c}" ${c === current ? 'checked' : ''} />${tile(c)}${c}</label>`
      : `<button type="button" data-cat="${c}" data-pick="${c}">${tile(c)}${c}</button>`,
  ).join('')}</div>`;

function editSpend(e) {
  const s = splitLabel(e.note, e.merchant);
  openSheet(
    '改這一筆',
    `<form id="spend-form" class="form">
      ${['auto', 'suspect'].includes(e.dedup_status) ? `<p class="hint-box">這筆好像跟另一筆重複。<br /><button type="button" class="text-btn" id="spend-ok">不是重複，別再提醒${ic('next')}</button></p>` : ''}
      ${amountField(e.amount, 'name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required')}
      <div class="field two">
        <label class="field"><span>品項</span><input name="note" value="${esc(s.note)}" required /></label>
        <label class="field"><span>店家</span><input name="merchant" value="${esc(s.merchant ?? '')}" placeholder="可以空著" /></label>
      </div>
      <fieldset class="field"><span>分類</span>${catPickerHtml(e.category, 'category')}</fieldset>
      <label class="field"><span>什麼時候</span><input name="occurred_at" type="datetime-local" value="${esc(e.occurred_at)}" required /></label>
      <div class="sheet-actions"><button type="button" class="btn danger" id="spend-del" title="刪掉這筆">${ic('trash')}刪掉</button><button class="btn">存起來</button></div>
    </form>`,
  );
  onSubmit('#spend-form', async (f) => {
    const patch = {
      amount: Number(f.get('amount')),
      note: f.get('note'),
      merchant: f.get('merchant'),
      category: f.get('category'),
      occurred_at: f.get('occurred_at'),
    };
    await api(`/api/expenses/${e.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    recordChanged('expenses', e.id, { ...patch, merchant: patch.merchant || undefined });
    if (patch.category !== e.category) return learnedText(patch, patch.category);
  });
  $('#spend-ok')?.addEventListener('click', () => {
    closeSheet();
    keepBoth([e.id], '好，不再提醒');
  });
  $('#spend-del').addEventListener('click', () => removeRecord('expenses', e.id, `「${esc(spendText(e).title)}」${money(e.amount)}`));
}

async function removeRecord(table, id, name) {
  if (!(await ask({ title: '要刪掉嗎？', body: `${name}<br /><span class="sub">刪掉就救不回來了。</span>`, ok: '刪掉', danger: true }))) return false;
  try {
    await api(`/api/${table}/${id}`, { method: 'DELETE' });
    recordChanged(table, id, null);
    toast('刪掉了');
    afterChange(table === 'expenses');
    return true;
  } catch (err) {
    toast(`刪不掉：${friendlyError(err)}`);
    return false;
  }
}
/** 資料改過之後：存著的舊畫面都作廢，目前這頁重抓；relearn 代表分類也改了 */
function afterChange(relearn = false) {
  for (const k of Object.keys(localStorage)) if (k.startsWith('mr-cache:')) localStorage.removeItem(k);
  refresh();
  if (relearn) refreshMemory(true);
}

/* ===== 記一筆 =====
   一句話從按下去到「記好了」不必等，靠三件事：
   1. 解析規則在瀏覽器也有一份（parser.js），九成的句子當下就知道會記成什麼
   2. 每次輸入有自己的 id，先存在手機再送；斷線、逾時都用同一個 id 自動補送，不會變成兩筆
   3. 規則沒把握的才問 AI，卡片先出現、結果到了再補上 */
const composer = $('#composer');
const input = $('#capture-input');
const sendBtn = $('#send-btn');
const previewBox = $('#preview');
const resultsBox = $('#capture-results');

/** 以前怎麼分類（品項、店家、分類）：預覽照這份猜，才會跟伺服器記下來的一樣 */
let memoryRows = store.get('mr-memory', []);
let memoryAt = 0;
async function refreshMemory(force = false) {
  if (!force && Date.now() - memoryAt < 10 * 60_000) return;
  memoryAt = Date.now();
  try {
    memoryRows = (await api('/api/memory')).items;
    store.set('mr-memory', memoryRows);
  } catch {
    memoryAt = 0; // 下次再抓
  }
}

/** 今天已經記過的：同一天、同金額、同一件事 → 幾點記的 */
const logged = new Map();
const spendKey = (a) =>
  window.MRParser?.repeatKey({ amount: a.amount, note: a.note, merchant: a.merchant ?? null, occurred_at: a.occurred_at ?? stamp(new Date()) });
function rememberSpends(rows) {
  for (const r of rows) logged.set(spendKey(r), r.created_at ?? stamp(new Date()));
}
function repeatNote(actions) {
  for (const a of actions) {
    const at = a.type === 'log_expense' && !a.currency && logged.get(spendKey(a));
    if (at) return `<p class="note">${ic('alert')}<span>一樣的這筆，${esc(whenText(at))} 記過了。</span></p>`;
  }
  return '';
}

/** 一個動作怎麼顯示（預覽和記好的卡片共用） */
function actionView(a, { guessing = false } = {}) {
  switch (a.type) {
    case 'log_expense': {
      const t = spendText(a);
      const day = a.occurred_at && dayDiff(a.occurred_at) !== 0 ? dayName(a.occurred_at) : '';
      return {
        icon: guessing ? plainTile('spark') : tile(a.category),
        title: t.title,
        sub: [t.sub, guessing ? '分類讓 AI 判斷' : a.category, day].filter(Boolean).join('・'),
        amount: a.currency ? `${a.currency} ${a.amount.toLocaleString('zh-TW')}` : money(a.amount),
      };
    }
    case 'create_task':
      return { icon: plainTile('calendar'), title: a.title, sub: [whenText(a.remind_at) || '沒有定時間', repeatLabel(a.repeat)].filter(Boolean).join('・') };
    case 'create_project':
      return { icon: plainTile('folder'), title: a.name, sub: '專案' };
    default:
      return { icon: plainTile('doc'), title: a.content.length > 60 ? `${a.content.slice(0, 60)}…` : a.content, sub: '筆記' };
  }
}

const look = (text) => (window.MRParser ? MRParser.preview(text, new Date(), memoryRows) : Promise.resolve({ kind: text.trim() ? 'ai' : 'empty' }));

let previewSeq = 0;
let aiHintTimer = null;
async function paintPreview() {
  const text = input.value;
  const mine = ++previewSeq;
  clearTimeout(aiHintTimer);
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight}px`;
  if (!text.trim()) {
    sendBtn.textContent = '記下來';
    previewBox.innerHTML = '';
    return;
  }
  const p = await look(text);
  if (mine !== previewSeq) return; // 又打了新的字
  sendBtn.textContent = p.kind === 'command' ? '送出' : '記下來';
  if (p.kind === 'ready' || p.kind === 'ask') {
    previewBox.innerHTML =
      p.actions
        .map((a) => {
          const v = actionView(a, { guessing: p.kind === 'ask' && a.type === 'log_expense' });
          return `<div class="pv">${v.icon}<span class="what">${esc(v.title)}<small>${esc(v.sub)}</small></span>${v.amount ? `<span class="num">${esc(v.amount)}</span>` : ''}</div>`;
        })
        .join('') + repeatNote(p.actions);
    return;
  }
  previewBox.innerHTML = '';
  // 還在打字時不插嘴；停下來了、句子也夠長，才說會怎麼處理
  if (p.kind === 'command' || text.trim().length >= 8) {
    aiHintTimer = setTimeout(() => {
      if (mine !== previewSeq) return;
      previewBox.innerHTML =
        p.kind === 'command'
          ? `<p class="note">${ic('next')}<span>送出就照做，或直接回答你。</span></p>`
          : `<p class="note">${ic('spark')}<span>這句交給 AI 看，大約一秒。</span></p>`;
    }, 500);
  }
}
input.addEventListener('input', paintPreview);

function fillInput(text) {
  leavePick();
  input.value = text;
  paintPreview();
  input.focus();
}

/* ----- 常去的店 -----
   同一家店再去時，八成金額跟上次不同，所以點下去直接跳數字鍵盤、上次的金額整個選起來，
   打新的就蓋掉。補記前幾天的帳也不少（將近兩成），日期一併放在旁邊。 */
let picks = [];
let pick = null;
function paintPicks(list) {
  picks = list ?? [];
  const names = picks.map((p) => spendText(p));
  // 同一家店早餐、午餐都去：名字一樣，補上是哪一餐
  const label = (t) => (t.sub && names.filter((x) => x.title === t.title).length > 1 ? `${t.title} ${t.sub}` : t.title);
  $('#quick-picks').innerHTML = picks.map((p, i) => `<button class="pick" data-i="${i}">${tile(p.category, 's')}<span>${esc(label(names[i]))}</span></button>`).join('');
}
$('#quick-picks').addEventListener('click', (e) => {
  const b = e.target.closest('.pick');
  if (b) startPick(picks[Number(b.dataset.i)]);
});

/** 全形數字、逗號、$ 都收 */
const pickAmount = () => $('#pick-amount').value.normalize('NFKC').replace(/[,\s$]/g, '');
const pickText = () => `${['', '昨天 ', '前天 '][pick.day]}${pick.merchant ? `${pick.note}:${pick.merchant}` : pick.note} ${pickAmount()}`;

function startPick(p) {
  pick = { ...p, day: 0 };
  const t = spendText(p);
  composer.dataset.mode = 'pick';
  sendBtn.textContent = '記下來';
  $('#pick-form').innerHTML = `
    <div class="pv">${tile(p.category)}<span class="what">${esc(t.title)}<small>${esc([t.sub, p.category].filter(Boolean).join('・'))}</small></span>
      <button type="button" class="round-btn plain" id="pick-cancel" title="改用打字">${ic('close')}</button></div>
    ${amountField(Math.round(p.amount), 'id="pick-amount" type="text" inputmode="decimal" autocomplete="off" enterkeyhint="done" maxlength="9"')}
    <div class="seg-ctrl" role="group" aria-label="哪一天">${['今天', '昨天', '前天'].map((d, i) => `<button type="button" data-day="${i}" aria-pressed="${i === 0}">${d}</button>`).join('')}</div>
    <div id="pick-note"></div>`;
  const box = $('#pick-amount');
  box.focus();
  box.setSelectionRange(0, box.value.length);
  checkPick();
}
function leavePick() {
  pick = null;
  delete composer.dataset.mode;
  $('#pick-form').innerHTML = '';
}
/** 金額打到一半就先看有沒有記過一樣的 */
async function checkPick() {
  const mine = pick;
  if (!mine) return;
  const p = await look(pickText());
  if (pick === mine && $('#pick-note')) $('#pick-note').innerHTML = p.actions ? repeatNote(p.actions) : '';
}
$('#pick-form').addEventListener('input', checkPick);
$('#pick-form').addEventListener('click', (e) => {
  if (e.target.closest('#pick-cancel')) return leavePick();
  const d = e.target.closest('[data-day]');
  if (!d) return;
  pick.day = Number(d.dataset.day);
  $$('[data-day]', $('#pick-form')).forEach((b) => b.setAttribute('aria-pressed', String(b === d)));
  checkPick();
});

/* ----- 送出 ----- */
const QUEUE = 'mr-queue';
const queue = {
  all: () => store.get(QUEUE, []),
  put: (job) => store.set(QUEUE, [...queue.all().filter((j) => j.id !== job.id), job]),
  drop: (id) => store.set(QUEUE, queue.all().filter((j) => j.id !== id)),
};
const jobs = new Map(); // 畫面上每一張卡對應的輸入（含伺服器回來的結果）
const sending = new Set();

function submitCurrent() {
  if (pick) {
    if (!(Number(pickAmount()) > 0)) return $('#pick-amount').focus();
    const text = pickText();
    leavePick();
    document.activeElement?.blur();
    return submitText(text);
  }
  const text = input.value.trim();
  if (!text) return input.focus();
  input.value = '';
  paintPreview();
  // 手機鍵盤蓋住半個畫面，收起來才看得到結果；電腦上留著游標，方便連續記
  if (matchMedia('(pointer: coarse)').matches) input.blur();
  return submitText(text);
}
sendBtn.addEventListener('click', submitCurrent);
composer.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return; // 229：注音還在選字
  if (e.target !== input && e.target.id !== 'pick-amount') return;
  e.preventDefault();
  submitCurrent();
});

async function submitText(text) {
  const p = await look(text);
  const job = { id: uuid(), at: Date.now(), text, kind: p.kind, actions: p.actions ?? [] };
  // 指令（復原、改金額）重送會重複執行，不放進自動補送的佇列
  if (job.kind !== 'command') queue.put(job);
  paintCard(job);
  return deliver(job);
}

async function deliver(job) {
  if (sending.has(job.id)) return 'busy';
  sending.add(job.id);
  const t0 = Date.now();
  const send = () =>
    api('/api/capture', {
      method: 'POST',
      body: JSON.stringify({ text: job.text, source: 'web', id: job.id, at: job.at }),
      timeout: 14_000 - (Date.now() - t0), // 伺服器問 AI 最多 9 秒；超過就是連線斷了，排隊補送
    });
  try {
    const data = await (job.kind === 'command' || !window.MRParser ? send() : sendTwice(send, 5000));
    queue.drop(job.id);
    settle(job, data);
    return 'ok';
  } catch (err) {
    const rejected = err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429;
    if (rejected) queue.drop(job.id);
    else if (job.kind !== 'command') {
      job.tries = (job.tries ?? 0) + 1;
      queue.put({ ...job, data: undefined });
      flushLater(job.tries);
    }
    paintCard({ ...job, failed: rejected ? 'rejected' : job.kind === 'command' ? 'unsure' : 'waiting', error: friendlyError(err) });
    return err.status ? 'rejected' : 'offline';
  } finally {
    sending.delete(job.id);
  }
}

/** 還沒送出去的，用原本的 id 補送；伺服器認得出是同一次，重複到也只會有一筆 */
let flushTimer = null;
function flushLater(tries) {
  clearTimeout(flushTimer);
  if (tries > 12) return; // 一直不行就不再自己試，卡片上還有「現在送」
  flushTimer = setTimeout(flush, [4, 10, 30, 60][Math.min(tries, 4) - 1] * 1000);
}
async function flush() {
  if (!navigator.onLine || document.hidden) return;
  for (const job of queue.all()) {
    if (!jobs.has(job.id)) paintCard(job);
    if ((await deliver(job)) === 'offline') return; // 網路不通，後面的也先別試
  }
  for (const job of [...jobs.values()]) if (job.file && job.failed === 'waiting' && job.offline) await resend(job);
}
function resend(job) {
  job.failed = null;
  return job.codes ? sendInvoice(job) : job.file ? sendPhoto(job) : deliver(job);
}
window.addEventListener('online', flush);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  paintSky();
  flush();
  refresh();
});

function settle(job, data) {
  job.data = data;
  job.failed = null;
  const spends = (data.results ?? []).filter((r) => r.action.type === 'log_expense').map((r) => r.action);
  rememberSpends(spends);
  memoryRows = [...spends.map((a) => [a.note, a.merchant ?? null, a.category]), ...memoryRows];
  paintCard(job);
  if (data.results?.length) cheer();
  if (data.results?.length || data.command) afterChange();
}

/* ----- 卡片 ----- */
/** 伺服器的回覆也給 LINE 用，行首帶 emoji；網頁上有自己的圖示，拿掉比較好讀 */
const plain = (s) => String(s).replace(/^[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+\s*/gmu, '');

const DONE_TEXT = {
  log_expense: () => '記好了',
  create_task: (a) => (a.remind_at ? '排好了，到時候叫你' : '放進待辦了'),
  create_note: () => '存進筆記了',
  create_project: () => '專案建好了',
};

function lineHtml(r, guessing) {
  const v = actionView(r.action, { guessing });
  const { table, id } = r.record ?? {};
  const a = r.action;
  if (table === 'expenses') spendById.set(id, { id, amount: a.amount, category: a.category, note: a.note, merchant: a.merchant ?? null, occurred_at: a.occurred_at ?? stamp(new Date()) });
  if (table === 'tasks') taskById.set(id, { id, title: a.title, remind_at: a.remind_at ?? null, repeat_rule: a.repeat ?? null, project: a.project ?? null, lead_plan: null, nag: null });
  if (table === 'notes') noteById.set(id, { id, content: a.content });
  const open = { expenses: 'spend', tasks: 'task', notes: 'note' }[table];
  const extra = [
    a.learned ? '照你以前的分類' : '',
    a.original ? `1 ${a.original.currency} 約 ${a.original.rate >= 1 ? a.original.rate.toFixed(2) : a.original.rate.toPrecision(3)} 元${a.original.approx ? '（匯率是估的）' : ''}` : '',
  ].filter(Boolean);
  return `<${open ? 'button' : 'div'} class="line"${open ? ` data-${open}="${esc(id)}" title="點一下可以改"` : ''}>${v.icon}
    <span class="grow"><b>${esc(v.title)}</b><span class="sub">${esc([v.sub, ...extra].join('・'))}</span></span>
    ${v.amount ? `<span class="num">${esc(v.amount)}</span>` : ''}</${open ? 'button' : 'div'}>`;
}

const act = (name, label, cls = 'second', attrs = '') => `<button class="btn small ${cls}" data-act="${name}" ${attrs}>${label}</button>`;

function paintCard(job) {
  const isNew = !jobs.has(job.id);
  jobs.set(job.id, job);
  let el = document.getElementById(`c-${job.id}`);
  if (!el) {
    clearDoneCards(job.id); // 上一次記好的收起來，輸入框下面才不會越疊越長
    el = document.createElement('div');
    el.id = `c-${job.id}`;
    el.dataset.job = job.id;
    resultsBox.prepend(el);
  }
  const c = cardBody(job);
  el.className = `done ${c.cls ?? ''}${isNew ? ' pop' : ''}`;
  el.innerHTML = c.html;
}
function closeCard(id) {
  const job = jobs.get(id);
  if (job?.thumb) URL.revokeObjectURL(job.thumb);
  jobs.delete(id);
  document.getElementById(`c-${id}`)?.remove();
}
/** 記好的卡片換頁就收掉；還沒送出去的留著 */
function clearDoneCards(except) {
  for (const [id, j] of jobs) if (id !== except && (j.data || j.failed === 'rejected')) closeCard(id);
}

function cardBody(job) {
  const raw = job.thumb
    ? `<div class="line"><img class="thumb" src="${job.thumb}" alt="你拍的照片" /><span class="grow"><b>${esc(job.title ?? '看照片裡寫什麼')}</b><span class="sub">${esc(job.step ?? '')}</span></span></div>`
    : `<div class="line">${plainTile(job.kind === 'command' ? 'next' : 'spark')}<span class="grow"><b>${esc(job.text)}</b><span class="skeleton"></span></span></div>`;

  if (job.failed) {
    const msg = [
      job.error,
      { unsure: '可能已經照做了，先看一下紀錄再決定要不要重送。', waiting: job.thumb ? (job.offline ? '照片留在這一頁，連上會自己再送，不會記成兩筆。' : '') : '先存在這台裝置，連上就自動補送，不會記成兩筆。' }[job.failed],
    ];
    return {
      cls: job.failed === 'rejected' ? 'bad' : 'notice',
      html: `<div class="line">${plainTile('alert')}<span class="grow"><b>${esc(job.text)}</b><span class="sub">${msg.filter(Boolean).map(esc).join('<br />')}</span></span></div>
        <div class="acts">${job.failed === 'rejected' ? (job.thumb ? act('photo', '換一張照片') : act('rewrite', '放回去改')) : act('resend', job.failed === 'unsure' ? '再送一次' : '現在送')}${act('forget', '不要了', 'quiet')}</div>`,
    };
  }

  if (!job.data) {
    if (job.thumb) return { html: raw };
    if (job.kind === 'ai' || job.kind === 'command') return { html: `${raw}<p class="state">${job.kind === 'command' ? '處理中' : 'AI 正在看'}</p>` };
    return {
      html: `${job.actions.map((a) => lineHtml({ action: a }, job.kind === 'ask' && a.type === 'log_expense')).join('')}
        <p class="state">${job.kind === 'ask' ? '分類判斷中' : '存檔中'}</p>`,
    };
  }

  const { results = [], answers = [], hint, alert, engine } = job.data;
  if (!results.length && !answers.length && !job.data.message) {
    return {
      cls: 'notice',
      html: `<div class="line">${plainTile('alert')}<span class="grow"><b>${esc(job.text)}</b><span class="sub">這句我看不懂，換個說法試試。</span></span></div>
        <div class="acts">${act('rewrite', '放回去改')}</div>`,
    };
  }
  const kinds = new Set(results.map((r) => r.action.type));
  const spends = results.filter((r) => r.action.type === 'log_expense');
  const byAi = engine && engine !== 'rules' && !job.data.replayed;
  const state = results.length
    ? `<p class="state ok">${ic('check')}${kinds.size === 1 ? DONE_TEXT[results[0].action.type](results[0].action) : `${results.length} 件都記好了`}${byAi ? '<span class="sub">　AI 判讀的，看一下對不對</span>' : ''}</p>`
    : '';
  const repeat = spends.find((r) => r.repeatOf);
  return {
    html: `${job.data.message ?? ''}
      ${answers.map((a) => `<div class="line"><span class="grow say">${esc(plain(a))}</span></div>`).join('')}
      ${results.map((r) => lineHtml(r)).join('')}${state}
      ${job.data.about ? `<p class="sub">${esc(job.data.about)}</p>` : ''}
      ${repeat ? `<p class="hint-box">一樣的這筆，${esc(whenText(repeat.repeatOf.created_at))} 記過了。</p>` : ''}
      ${job.data.twin ? `<p class="hint-box">${esc(job.data.twin)}</p>` : ''}
      ${hint ? `<p class="hint-box">看起來像一筆支出，但金額我不確定，先存成筆記了。</p>` : ''}
      ${alert ? `<p class="hint-box">${esc(plain(alert))}</p>` : ''}
      <div class="acts">
        ${repeat ? act('undo', '刪掉這筆') + act('both', '兩筆都對', 'quiet') : ''}
        ${hint ? act('as-expense', '改成記帳') : ''}
        ${!repeat && spends.length === 1 ? act('category', '改分類') : ''}
        ${!repeat && results.some((r) => r.record.table !== 'projects') ? act('undo', `${ic('undo')}復原`) : ''}
        ${!results.length ? act('close', '知道了') : ''}
      </div>`,
  };
}

/** 別的地方改了或刪了某一筆 → 卡片跟著改（patch 是 null 代表刪掉了） */
function recordChanged(table, id, patch) {
  if (table === 'expenses' && !patch && spendById.has(id)) logged.delete(spendKey(spendById.get(id))); // 刪掉了就能重記
  for (const [jobId, job] of jobs) {
    const list = job.data?.results;
    const i = list ? list.findIndex((r) => r.record.table === table && r.record.id === id) : -1;
    if (i < 0) continue;
    if (patch) list[i].action = { ...list[i].action, ...patch, learned: false };
    else list.splice(i, 1);
    if (list.length) paintCard(job);
    else closeCard(jobId);
  }
}

resultsBox.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const job = jobs.get(b.closest('[data-job]').dataset.job);
  const results = job?.data?.results ?? [];
  switch (b.dataset.act) {
    case 'close':
      return closeCard(job.id);
    case 'forget':
      queue.drop(job.id);
      return closeCard(job.id);
    case 'rewrite':
      closeCard(job.id);
      return fillInput(job.text);
    case 'photo':
      closeCard(job.id);
      return takePhoto();
    case 'resend':
      paintCard({ ...job, failed: null });
      return resend(jobs.get(job.id));
    case 'category':
      return pickCategory(results.find((r) => r.record.table === 'expenses'));
    case 'undo': {
      b.disabled = true;
      const gone = results.filter((r) => r.record.table !== 'projects');
      try {
        for (const r of gone) await api(`/api/${r.record.table}/${r.record.id}`, { method: 'DELETE' });
        for (const r of gone) if (r.action.type === 'log_expense') logged.delete(spendKey(r.action)); // 才能重記一次
        closeCard(job.id);
        toast('拿掉了');
        afterChange();
      } catch (err) {
        b.disabled = false;
        toast(`拿不掉：${friendlyError(err)}`);
      }
      return;
    }
    case 'both': {
      const r = results.find((x) => x.repeatOf);
      await keepBoth([r.record.id, r.repeatOf.id]);
      delete r.repeatOf;
      return paintCard(job);
    }
    case 'as-expense':
      for (const r of results) if (r.record.table === 'notes') await api(`/api/notes/${r.record.id}`, { method: 'DELETE' }).catch(() => {});
      closeCard(job.id);
      return submitText(`記帳：${job.text}`);
  }
});

/** 使用者說兩筆都對：兩筆都做記號，以後不再提醒 */
async function keepBoth(ids, message = '好，兩筆都留著') {
  try {
    await Promise.all(ids.map((id) => api(`/api/expenses/${id}`, { method: 'PATCH', body: JSON.stringify({ dedup_status: 'ok' }) })));
    toast(message);
    afterChange();
  } catch (err) {
    toast(`存不了：${friendlyError(err)}`);
  }
}

/**
 * 改完分類要說什麼：拿同樣的東西再問一次解析器，真的會照新的分才說「以後都算」。
 * （寫明「午餐」的一定算餐飲；其他字面很明確的，要改過兩次以上才會推翻）
 */
async function learnedText(e, category) {
  await refreshMemory(true);
  const s = splitLabel(e.note, e.merchant);
  const p = await look(`${s.merchant ? `${s.note}:${s.merchant}` : s.note} 100`);
  return p.kind === 'ready' && p.actions[0]?.category === category ? `改好了，以後「${spendText(e).title}」都算${category}` : `改成${category}了`;
}

function pickCategory(r) {
  openSheet(
    '算哪一類？',
    `<p class="sheet-item">${esc(spendText(r.action).title)}<span class="amount">${money(r.action.amount)}</span></p>
     ${catPickerHtml(r.action.category)}<p class="sub" style="margin-top:12px">下次會參考你這次的選擇。</p>`,
  );
  $('#sheet-content').addEventListener(
    'click',
    async (e) => {
      const b = e.target.closest('[data-pick]');
      if (!b) return;
      closeSheet();
      try {
        await api(`/api/expenses/${r.record.id}`, { method: 'PATCH', body: JSON.stringify({ category: b.dataset.pick }) });
        recordChanged('expenses', r.record.id, { category: b.dataset.pick });
        afterChange();
        toast(await learnedText(r.action, b.dataset.pick));
      } catch (err) {
        toast(`改不了：${friendlyError(err)}`);
      }
    },
    { signal: sheetSignal() },
  );
}

/* ----- 用說的（Web Speech API：Android Chrome、電腦的 Chrome 與 Edge） ----- */
{
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const micBtn = $('#mic-btn');
  if (SR) {
    micBtn.hidden = false;
    const rec = new SR();
    rec.lang = 'zh-TW';
    rec.interimResults = true;
    rec.continuous = false;
    let recording = false;
    let base = '';
    const stop = () => {
      recording = false;
      micBtn.classList.remove('recording');
      micBtn.title = '用說的';
    };
    micBtn.addEventListener('click', () => {
      if (recording) return rec.stop();
      base = input.value;
      try {
        rec.start();
      } catch {
        /* 已經在聽了 */
      }
    });
    rec.onstart = () => {
      recording = true;
      micBtn.classList.add('recording');
      micBtn.title = '說完了';
    };
    rec.onresult = (e) => {
      input.value = base + [...e.results].map((r) => r[0].transcript).join('');
      paintPreview();
    };
    rec.onend = stop;
    rec.onerror = (e) => {
      stop();
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      if (e.error === 'not-allowed') return toast('麥克風沒有開放，到系統設定裡允許後再試。');
      // iPhone 從主畫面打開時不給網頁聽寫，但鍵盤自己的聽寫可以用
      toast('這裡不能直接聽，改用鍵盤上的麥克風說也一樣。', 4500);
      input.focus();
    };
  }
}

/* ===== 拍照記帳 =====
   先找電子發票的 QR 碼（免費、金額一定對、還帶發票號碼可以對獎），沒有才交給 AI 看圖。 */
const loaded = new Map();
/** 用到才載入的程式（QR 解碼 250 KB，九成的時候用不到） */
function loadScript(path) {
  if (!loaded.has(path)) {
    loaded.set(
      path,
      new Promise((ok, no) => {
        const s = document.createElement('script');
        s.src = path + V;
        s.onload = ok;
        s.onerror = () => {
          loaded.delete(path);
          no(new Error('load failed'));
        };
        document.head.append(s);
      }),
    );
  }
  return loaded.get(path);
}

/** 手機原圖動輒 3～5 MB；縮到最長邊 1600 約 200～400 KB，收據上的小字還是讀得清楚 */
async function shrinkImage(img, file) {
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.8));
  return blob && blob.size < file.size ? blob : file; // 小圖轉檔有可能反而變大
}

/** 找發票 QR 的程式（兩百多 KB）：按下相機就先載，拍好的時候已經在了 */
const loadQr = () => Promise.all([loadScript('./vendor/jsQR.js'), loadScript('./qr.js')]);
function takePhoto() {
  loadQr().catch(() => {});
  $('#photo-file').click();
}
$('#photo-btn').addEventListener('click', takePhoto);
$('#photo-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const job = { id: uuid(), at: Date.now(), kind: 'photo', text: '這張照片', file, caption: input.value.trim(), thumb: URL.createObjectURL(file), step: '先看有沒有發票 QR 碼' };
  input.value = '';
  paintPreview();
  paintCard(job);
  window.scrollTo({ top: 0, behavior: 'smooth' });
  // 有些手機的原檔瀏覽器解不開（例如 HEIC），那就原檔上傳，交給伺服器處理
  const img = await createImageBitmap(file).catch(() => null);
  if (img) {
    const codes = await loadQr()
      .then(() => InvoiceQr.find(img))
      .catch(() => null);
    if (codes) return sendInvoice(Object.assign(job, { codes }));
    job.file = await shrinkImage(img, file).catch(() => file);
    img.close();
  }
  return sendPhoto(job);
});

async function sendPhoto(job) {
  const step = (text) => {
    job.step = text;
    paintCard(job);
  };
  step('AI 正在看，大約三秒');
  try {
    settle(job, await uploadPhoto(job, step));
  } catch (err) {
    photoFailed(job, err);
  }
}

/** 傳照片。斷線時瀏覽器不會馬上說（自己悶著重試十幾秒），所以超過平常的時間就主動查：
    6 秒沒回應先問伺服器在不在，不在就別等了；在的話 10.5 秒換一條連線再送一次。 */
async function uploadPhoto(job, step) {
  const quit = new AbortController();
  const late = setTimeout(() => quit.abort(new DOMException('timeout', 'TimeoutError')), 40_000);
  const post = () =>
    api(`/api/capture/image?id=${job.id}${job.caption ? `&caption=${encodeURIComponent(job.caption)}` : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': job.file.type || 'image/jpeg', ...authHeaders() },
      body: job.file,
      signal: quit.signal,
    });
  const never = new Promise(() => {});
  const lost = nap(6000).then(() => {
    if (quit.signal.aborted) return never;
    step('比平常久，再等一下');
    return api('/api/memory', { timeout: 4000 }).then(
      () => never,
      (err) => (err.status ? never : Promise.reject(new TypeError('Failed to fetch'))),
    );
  });
  try {
    return await Promise.race([sendTwice(post, 10_500, () => step('網路不太穩，再送一次')), lost]);
  } finally {
    clearTimeout(late);
    quit.abort();
  }
}

/** 照片太大，不放進補送佇列，只留在這一頁；斷線就自己再試，不用重拍。伺服器說不行的才要人決定 */
function photoFailed(job, err) {
  const rejected = err.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429;
  if (!err.status) flushLater((job.tries = (job.tries ?? 0) + 1));
  paintCard({ ...job, failed: rejected ? 'rejected' : 'waiting', offline: !err.status, error: friendlyError(err) });
}

async function sendInvoice(job) {
  const { left, right } = job.codes;
  job.step = '讀到發票了，存檔中';
  paintCard(job);
  try {
    const data = await api('/api/invoice/scan', {
      method: 'POST',
      body: JSON.stringify({ left: Array.from(left), right: right ? Array.from(right) : undefined }),
      timeout: 10_000,
    });
    const v = data.invoice;
    if (data.status === 'duplicate-invoice') {
      job.data = {
        message: `<div class="line">${tile(v.category)}<span class="grow"><b>這張發票之前記過了</b><span class="sub">${esc(`發票 ${v.number}`)}</span></span><span class="num">${money(v.amount)}</span></div>
          <p class="state ok">${ic('check')}沒有重複記</p>`,
      };
      return paintCard(job);
    }
    settle(job, {
      engine: 'rules',
      results: data.results,
      about: `發票 ${v.number}`,
      ...(data.dedup ? { twin: '跟你之前記的一筆很像。如果是同一筆，按復原就不會算兩次。' } : {}),
    });
  } catch (err) {
    photoFailed(job, err);
  }
}

/* ===== 財政部消費明細 CSV ===== */
$('#csv-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const job = { id: uuid(), kind: 'ai', text: `匯入 ${file.name}`, actions: [] };
  paintCard(job);
  try {
    const d = await api('/api/invoice/import-csv', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
      body: await file.arrayBuffer(),
      timeout: 120_000, // 一整個月的發票要逐張去重
    });
    const more = [
      d.duplicates ? `${d.duplicates} 筆之前就有了` : '',
      d.skipped ? `${d.skipped} 張作廢的跳過` : '',
      d.flagged ? `${d.flagged} 筆跟手動記的很像，到「記帳」看一下` : '',
    ].filter(Boolean);
    job.data = {
      message: `<div class="line">${plainTile('receipt')}<span class="grow"><b>匯入了 ${d.imported} 筆</b><span class="sub">${esc([`檔案裡共 ${d.total} 張發票`, ...more].join('，'))}</span></span></div>`,
    };
    paintCard(job);
    afterChange();
  } catch (err) {
    paintCard({ ...job, failed: 'rejected', error: friendlyError(err) });
  }
});

/* ===== 錢花去哪：占比 =====
   算法與 src/spend-share.ts 相同（LINE 的「花費比例」走那一份），改了兩邊一起改。 */

/** 單筆這個金額以上算「大額」：不到一成的筆數就占了總額一半以上，會把日常比例壓扁 */
const BIG_EXPENSE = 3000;

function byCategory(items) {
  const map = new Map();
  for (const e of items) {
    const c = map.get(e.category) ?? { category: e.category, total: 0, count: 0 };
    c.total += e.amount;
    c.count++;
    map.set(e.category, c);
  }
  return [...map.values()];
}

/** 由大到小並算占比；百分比用最大餘數法湊滿 100（各自四捨五入常加起來變 99 或 101） */
function withShares(cats) {
  const rows = cats.filter((c) => c.total > 0).sort((a, b) => b.total - a.total);
  const total = rows.reduce((s, c) => s + c.total, 0);
  if (total <= 0) return [];
  const exact = rows.map((c) => (c.total / total) * 100);
  const pct = exact.map(Math.floor);
  let left = 100 - pct.reduce((s, x) => s + x, 0);
  for (const i of exact.map((_, k) => k).sort((a, b) => exact[b] - pct[b] - (exact[a] - pct[a]))) {
    if (left-- <= 0) break;
    pct[i]++;
  }
  return rows.map((c, i) => ({ ...c, name: c.category, share: c.total / total, pct: pct[i], pctLabel: pct[i] === 0 ? '<1%' : `${pct[i]}%` }));
}

/** 段數太多就分不出顏色了：排在後面的併成「其餘 N 類」（灰色） */
function foldTail(rows, max) {
  if (rows.length <= max) return rows;
  const tail = rows.slice(max - 1);
  const pct = tail.reduce((s, r) => s + r.pct, 0);
  return [
    ...rows.slice(0, max - 1),
    {
      category: null,
      name: `其餘 ${tail.length} 類`,
      members: tail.map((r) => r.category),
      total: sum(tail.map((r) => ({ amount: r.total }))),
      share: tail.reduce((s, r) => s + r.share, 0),
      pct,
      pctLabel: pct === 0 ? '<1%' : `${pct}%`,
    },
  ];
}

const DONUT_R = 42;
const DONUT_C = 2 * Math.PI * DONUT_R;
const inSegment = (seg, cat) => Boolean(cat) && (seg.category === cat || Boolean(seg.members?.includes(cat)));

/** 圓心：預設講花最多的那一類，點了哪一類就講那一類 */
function donutCenterHtml(rows, sel, sub) {
  const r = sel ? rows.find((x) => x.category === sel) : rows[0];
  return `<div class="donut-center"><span class="c-name">${esc(r?.name ?? sel ?? '')}</span>
    <span class="c-pct">${esc(r?.pctLabel ?? '0%')}</span><span class="c-sub">${esc(sub)}</span></div>`;
}

/** 甜甜圈：每一類一段圓弧，十二點鐘方向起順時針由大到小，段與段之間留 2px */
function donutHtml(rows, { size, max, sel = null, sub = '', animate = false }) {
  const segs = foldTail(rows, max);
  const gap = segs.length > 1 ? 200 / size : 0;
  let at = 0;
  const arcs = segs
    .map((r) => {
      const len = r.share * DONUT_C;
      const vis = Math.max(0.8, len - gap); // 再小的一類也留一點點看得到
      const dash = segs.length > 1 ? ` stroke-dasharray="${vis.toFixed(2)} ${(DONUT_C - vis).toFixed(2)}" stroke-dashoffset="${(-(at + gap / 2)).toFixed(2)}"` : '';
      at += len;
      return `<circle class="seg${inSegment(r, sel) ? ' on' : ''}" ${r.category ? `data-cat="${esc(r.category)}"` : 'data-rest="1"'} cx="50" cy="50" r="${DONUT_R}"${dash} transform="rotate(-90 50 50)"><title>${esc(r.name)} ${esc(r.pctLabel)}，${money(r.total)}</title></circle>`;
    })
    .join('');
  return `<div class="donut${animate ? ' animate' : ''}${sel ? ' has-sel' : ''}" style="--size:${size}px">
    <svg viewBox="0 0 100 100" role="img" aria-label="${esc(`分類占比：${segs.map((r) => `${r.name} ${r.pctLabel}`).join('、')}`)}">${arcs}</svg>
    ${donutCenterHtml(rows, sel, sub)}</div>`;
}

const legendRow = (r, { sel = null, full = false } = {}) => `<button class="legend-row" ${r.category ? `data-cat="${esc(r.category)}"` : 'data-rest="1"'} aria-pressed="${Boolean(sel) && r.category === sel}">
  ${r.category ? tile(r.category, 's') : plainTile('more', 's')}
  <span class="name">${esc(r.name)}${full ? `<span class="count">${r.count} 筆</span>` : `<small>${money(r.total)}</small>`}</span>
  ${full ? `<span class="amt">${money(r.total)}</span>` : ''}<span class="pct">${esc(r.pctLabel)}</span>
  ${full ? `<span class="bar"><i style="width:${Math.max(1, r.share * 100).toFixed(1)}%"></i></span>` : ''}</button>`;

/* ===== 總覽 ===== */
const greetSpend = (month) => {
  const h = new Date().getHours();
  if (month.todaySpent > 0) return [`${hello()}，`, `今天花了 ${money(month.todaySpent)}`];
  if (h >= 11 && h < 15) return ['午安，', '午餐吃了什麼？'];
  if (h >= 17 && h < 21) return ['晚安，', '晚餐吃了什麼？'];
  if (h >= 5 && h < 11) return ['早安，', '早餐吃了什麼？'];
  return [`${hello()}，`, '今天還沒記帳'];
};

/** 跟上個月「同樣過了幾天」比；拿整月比到一半的月份不公平 */
function compareText({ total, prevToDate: prev }) {
  if (!prev || prev <= 0) return '';
  const diff = total - prev;
  if (Math.abs(diff) / prev < 0.01) return '跟上個月同期差不多';
  return `比上個月同期${diff > 0 ? '多' : '少'} <b>${money(Math.abs(diff))}</b>`;
}

function moneyPanel(m) {
  const b = m.budget;
  const cmp = compareText(m);
  const big = `<h2>${Number(m.month.slice(5))} 月花了</h2><b class="num big" ${fit(money(m.total))}><small>$</small>${Math.round(m.total).toLocaleString('zh-TW')}</b>`;
  if (!b) {
    return `<section class="panel money">${big}${cmp ? `<p class="verdict">${cmp}</p>` : ''}
      <button class="text-btn" data-go="settings">設定每月預算，看每天還能花多少${ic('next')}</button></section>`;
  }
  const at = (v) => Math.min(100, Math.max(0, (v / b.budget) * 100)).toFixed(1);
  const verdict =
    b.pace === 'over' ? `超過預算 <b>${money(-b.remaining)}</b>` : `還剩 <b>${money(b.remaining)}</b>，每天可以花 <b>${money(b.dailyAllowance)}</b>`;
  const pace = { ahead: '花得比進度慢', 'on-track': '步調剛好', tight: '花得比進度快', over: '' }[b.pace];
  return `<section class="panel money">${big}<p class="verdict">${verdict}</p>
    <div class="meter ${{ over: 'over', tight: 'tight' }[b.pace] ?? ''}" role="img" aria-label="預算用了 ${b.pct}%"><i style="width:${at(b.spent)}%"></i><span class="mark" style="left:calc(${at(b.expected)}% - 1.5px)"></span></div>
    <div class="meter-scale"><span style="left:clamp(14px, ${at(b.expected)}%, calc(100% - 14px))">今天</span></div>
    <p class="sub">${[`預算 ${money(b.budget)}，用了 ${b.pct}%`, pace, cmp.replace(/<\/?b>/g, ''), `還有 ${b.daysLeft} 天`].filter(Boolean).join('。')}。</p>
    <button class="text-btn" data-go="settings">改預算${ic('next')}</button></section>`;
}

/** 可能記了兩次：讓人一眼看到、一步處理，而不是默默讓總額多出來 */
let repeatGroups = [];
function repeatsPanel(groups) {
  repeatGroups = groups;
  if (!groups.length) return '';
  const extra = groups.reduce((s, g) => s + g.extra.reduce((t, e) => t + e.amount, 0), 0);
  return `<details class="panel fold repeats" ${$('#tab-overview .repeats')?.open ? 'open' : ''}><summary>${plainTile('receipt')}<span class="grow"><b>${groups.length} 筆好像記了兩次</b>
      <span class="sub">加起來多算了 ${money(extra)}</span></span>${ic('next')}</summary>
    <div class="rows">${groups
      .slice(0, 5)
      .map((g, i) => {
        const t = spendText(g.keep);
        return `<div class="dup"><div class="row">${tile(g.keep.category)}<span class="grow"><span class="title">${esc(t.title)}</span>
            <span class="sub">${esc([t.sub, dayName(g.keep.occurred_at), `記了 ${g.extra.length + 1} 次`].filter(Boolean).join('・'))}</span></span>
            <span class="amount">${money(g.keep.amount)}</span></div>
          <div class="acts"><button class="btn small second" data-dup="${i}" data-do="drop">留一筆就好</button><button class="btn small quiet" data-dup="${i}" data-do="keep">都對，留著</button></div></div>`;
      })
      .join('')}</div></details>`;
}

function paintOverview(data) {
  const panel = $('#tab-overview');
  const share = withShares(data.month.categories);
  rememberSpends(data.latest);
  paintPicks(data.picks);
  // 先畫出來的可能是昨天存的資料：「今天花了」只在同一天才算數
  setGreeting(greetSpend(data.now?.slice(0, 10) === stamp(new Date()).slice(0, 10) ? data.month : { todaySpent: 0 }));
  const latest = data.latest.length
    ? `<section class="panel o4"><h2>剛記的</h2><div class="rows">${data.latest.map((e) => spendRow(e, { day: true })).join('')}</div>
        <button class="text-btn" data-go="ledger">看整個月${ic('next')}</button></section>`
    : `<section class="panel empty o4">${emptyArt}<b>還沒有任何一筆</b><p class="sub">上面打「午餐 便當 100」，按記下來就好。</p></section>`;
  panel.innerHTML = `${repeatsPanel(data.repeats ?? [])}
    <div class="col">${moneyPanel(data.month)}${latest}</div>
    <div class="col">
      ${data.reminders.length ? `<section class="panel o1"><h2>這兩天要做的事</h2><div class="rows">${data.reminders.map((t) => taskRow(t)).join('')}</div></section>` : ''}
      ${
        share.length
          ? `<section class="panel o3" id="ov-share"><h2>錢花去哪</h2>
              <div class="share">${donutHtml(share, { size: 132, max: 5, sub: '花最多', animate: !$('#ov-share') })}
                <div class="legend">${foldTail(share, 5).map((r) => legendRow(r)).join('')}</div></div>
              <button class="text-btn" data-go="share">看每一筆、扣掉大額、看全年${ic('next')}</button></section>`
          : ''
      }
      ${
        data.recent.length
          ? `<details class="panel fold o5"><summary><h2>最近說過的話</h2>${ic('next')}</summary><div class="rows">${data.recent
              .map((r) => `<button class="row" data-again="${esc(r.raw_text)}"><span class="grow"><span class="title">${esc(r.raw_text)}</span><span class="sub">${esc(whenText(r.created_at))}</span></span></button>`)
              .join('')}</div></details>`
          : ''
      }
    </div>`;
  dressHeadings();
}
renderers.overview = () => load('#tab-overview', '/api/overview', paintOverview);

$('#tab-overview').addEventListener('click', async (e) => {
  const go = e.target.closest('[data-go]')?.dataset.go;
  if (go === 'settings') return openSettings();
  if (go === 'ledger') {
    showLedger(null);
    return window.scrollTo(0, 0);
  }
  if (go === 'share') return openShare(null);
  const again = e.target.closest('[data-again]');
  if (again) {
    window.scrollTo(0, 0);
    return fillInput(again.dataset.again);
  }
  // 點圖或圖例 → 記帳本，點的是哪一類就直接看那一類的明細
  const seg = e.target.closest('#ov-share .legend-row, #ov-share .seg');
  if (seg) return openShare(seg.dataset.cat ?? null);
  const dup = e.target.closest('[data-dup]');
  if (!dup) return;
  const g = repeatGroups[Number(dup.dataset.dup)];
  if (dup.dataset.do === 'keep') return keepBoth([g.keep, ...g.extra].map((r) => r.id));
  const name = `${esc(spendText(g.keep).title)} ${money(g.keep.amount)}`;
  if (!(await ask({ title: '只留一筆？', body: `${name}<br /><span class="sub">留下最早記的那筆，其他 ${g.extra.length} 筆刪掉，刪了救不回來。</span>`, ok: '刪掉多的', danger: true }))) return;
  try {
    for (const r of g.extra) {
      await api(`/api/expenses/${r.id}`, { method: 'DELETE' });
      recordChanged('expenses', r.id, null);
    }
    toast('好了，只剩一筆');
  } catch (err) {
    toast(`刪不掉：${friendlyError(err)}`);
  }
  afterChange();
});

/** 從首頁點進記帳本：數字要對得上首頁，所以一律是含大額的這個月，不帶上次的篩選 */
function showLedger(cat) {
  Object.assign(ledger, { period: ym(new Date()), category: cat, everyday: false });
  delete shown['#tab-expenses'];
  return switchTab('expenses');
}
const openShare = (cat) => showLedger(cat).then(() => $('#share-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));

/* ===== 記帳本 ===== */
const ym = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
/** period：'YYYY-MM'＝單月、'YYYY'＝全年（API 的 month 參數本來就是前綴比對）。
    category、everyday 切月份時保留，方便比較同一類在不同月份花多少 */
const ledger = { period: ym(new Date()), category: null, everyday: false, items: [], rows: [] };
const isYear = () => ledger.period.length === 4;
const periodLabel = () => (isYear() ? `${ledger.period} 年` : `${ledger.period.slice(0, 4)} 年 ${Number(ledger.period.slice(5))} 月`);

renderers.expenses = () => {
  const period = ledger.period;
  return load(
    '#tab-expenses',
    `/api/expenses?month=${period}`,
    (data) => {
      if (period === ledger.period) paintLedger(data.items); // 連按上個月時，晚回來的舊資料不要蓋掉新的
    },
    { keep: period === ym(new Date()) },
  );
};

/** 平均一天（全年看平均一個月）；還沒過完的月份只除已經過的天數 */
function averageText(items) {
  if (!items.length) return '';
  const now = new Date();
  const [y, m] = ledger.period.split('-').map(Number);
  const current = y === now.getFullYear();
  const n = isYear()
    ? new Set(items.map((e) => e.occurred_at.slice(0, 7))).size
    : current && m === now.getMonth() + 1 ? now.getDate() : new Date(y, m, 0).getDate();
  return `，平均一${isYear() ? '個月' : '天'} ${money(sum(items) / n)}`;
}

const toolBtn = (id, icon, label) => `<button id="${id}">${plainTile(icon)}${label}</button>`;

function paintLedger(items) {
  const panel = $('#tab-expenses');
  const year = isYear();
  ledger.items = items;
  panel.innerHTML = `<section class="panel">
      <div class="month-nav"><button class="round-btn plain" data-shift="-1" title="${year ? '前一年' : '上個月'}">${ic('prev')}</button><h2>${periodLabel()}</h2>
        <button class="round-btn plain" data-shift="1" title="${year ? '下一年' : '下個月'}">${ic('next')}</button></div>
      <div class="ledger-sum"><span><b class="num" ${fit(money(sum(items)))}>${money(sum(items))}</b><span class="sub">${items.length} 筆${averageText(items)}</span></span>
        <span class="seg-ctrl" role="group" aria-label="看單月或全年"><button data-kind="month" aria-pressed="${!year}">月</button><button data-kind="year" aria-pressed="${year}">年</button></span></div>
      <div class="tools">${toolBtn('scan-invoice', 'camera', '拍照')}${toolBtn('carrier-btn', 'barcode', '載具')}${toolBtn('lottery-btn', 'ticket', '對獎')}${toolBtn('csv-import', 'upload', '匯入')}${year ? '' : toolBtn('insight-btn', 'chart', '月報')}</div>
      <div id="insight-box"></div></section>
    ${
      items.length
        ? `<section class="panel" id="share-card"><h2>錢花去哪</h2><div id="share-body"></div></section>
           <section class="panel"><h2 id="trend-title"></h2><div id="trend-body" class="trend"></div></section>
           <section class="panel" id="detail-card"><h2 id="detail-title"></h2><div id="detail-body"></div></section>`
        : `<section class="panel empty">${emptyArt}<b>${year ? '這一年' : '這個月'}還沒有支出</b><p class="sub">按下面的加號記一筆，或把載具發票匯進來。</p></section>`
    }`;
  if (items.length) {
    paintShare(true);
    paintDetail();
  }
  dressHeadings();
}

$('#tab-expenses').addEventListener('click', (e) => {
  const hit = (sel) => e.target.closest(sel);
  if (hit('[data-shift]')) {
    const d = Number(hit('[data-shift]').dataset.shift);
    if (isYear()) ledger.period = String(Number(ledger.period) + d);
    else {
      const [y, m] = ledger.period.split('-').map(Number);
      ledger.period = ym(new Date(y, m - 1 + d, 1));
    }
    return renderers.expenses();
  }
  if (hit('[data-kind]')) {
    const now = new Date();
    if (hit('[data-kind]').dataset.kind === 'year') ledger.period = ledger.period.slice(0, 4);
    // 切回單月：今年就回到這個月，其他年份回到那年 12 月
    else if (isYear()) ledger.period = Number(ledger.period) === now.getFullYear() ? ym(now) : `${ledger.period}-12`;
    return renderers.expenses();
  }
  if (hit('#scan-invoice')) return takePhoto();
  if (hit('#carrier-btn')) return showCarrier();
  if (hit('#lottery-btn')) return showLottery();
  if (hit('#csv-import')) return $('#csv-file').click();
  if (hit('#insight-btn')) return showInsight();
  const seg = hit('#share-body .legend-row, #share-body .seg');
  if (seg?.dataset.cat) return setCategory(ledger.category === seg.dataset.cat ? null : seg.dataset.cat);
  if (hit('#toggle-big')) {
    ledger.everyday = !ledger.everyday;
    paintShare(true);
    return paintDetail();
  }
  if (hit('#clear-filter')) {
    if (!ledger.everyday) return setCategory(null);
    ledger.everyday = false;
    ledger.category = null;
    paintShare();
    return paintDetail();
  }
});

/** 扣掉大額後剩下的日常支出；沒開扣大額就是全部 */
const viewPool = () => (ledger.everyday ? ledger.items.filter((e) => e.amount < BIG_EXPENSE) : ledger.items);

function centerSub(sel) {
  if (!sel) return ledger.everyday ? '日常花最多' : '花最多';
  const r = ledger.rows.find((x) => x.category === sel);
  return r ? money(r.total) : '這段時間沒有';
}

/** 品項的第一個詞（「住宿 2026/9/26-9/30」→「住宿」）；發票品項常是一長串，硬截會截在日期中間 */
function shortNote(s) {
  const word = s.split(/[\s、,，(（+＋]/).find((w) => w && !/^[\d./-]+$/.test(w)) ?? s;
  return word.length > 8 ? `${word.slice(0, 8)}…` : word;
}

/** 比例被一兩筆大額撐大時給一鍵扣掉；扣掉時講清楚扣了哪些 */
function bigHintHtml() {
  const big = ledger.items.filter((e) => e.amount >= BIG_EXPENSE).sort((a, b) => b.amount - a.amount);
  const all = sum(ledger.items);
  const bigSum = sum(big);
  const names = big.slice(0, 3).map((e) => `${esc(shortNote(e.note))} ${money(e.amount)}`).join('、') + (big.length > 3 ? '…' : '');
  const btn = (text) => `<button class="text-btn" id="toggle-big">${text}${ic('next')}</button>`;
  if (ledger.everyday) {
    return `<div class="hint-box">${
      big.length ? `已經扣掉 ${big.length} 筆大額（${names}）。日常花費是 <b>${money(all - bigSum)}</b>。` : `這段時間沒有單筆 ${money(BIG_EXPENSE)} 以上的大額。`
    }<br />${btn('看全部的比例')}</div>`;
  }
  if (!big.length || bigSum / all < 0.2) return '';
  return `<div class="hint-box">${big.length} 筆大額（${names}）就占了 ${Math.round((bigSum / all) * 100)}%。<br />${btn('扣掉大額，看日常的比例')}</div>`;
}

function paintShare(animate = false) {
  const box = $('#share-body');
  if (!box) return;
  ledger.rows = withShares(byCategory(viewPool()));
  const { rows, category: sel } = ledger;
  box.innerHTML =
    (rows.length
      ? `<div class="share full${sel ? ' has-sel' : ''}">${donutHtml(rows, { size: 184, max: 6, sel, sub: centerSub(sel), animate })}
          <div class="legend">${rows.map((r) => legendRow(r, { sel, full: true })).join('')}</div></div>`
      : '<p class="sub">扣掉大額之後，這段時間沒有其他支出。</p>') + bigHintHtml();
}

/** 點分類：圖上標出那一類、下面的趨勢與明細只看那一類（原地改樣式，切換才有過場） */
function setCategory(cat) {
  ledger.category = cat;
  const box = $('#share-body');
  const donut = box && $('.donut', box);
  if (donut) {
    $('.share', box).classList.toggle('has-sel', Boolean(cat));
    donut.classList.toggle('has-sel', Boolean(cat));
    donut.classList.remove('animate');
    const segs = foldTail(ledger.rows, 6);
    $$('.seg', donut).forEach((s, i) => s.classList.toggle('on', inSegment(segs[i], cat)));
    $$('.legend-row', box).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === cat)));
    $('.donut-center', donut).outerHTML = donutCenterHtml(ledger.rows, cat, centerSub(cat));
  }
  paintDetail();
}

/* ----- 每天／每月的長條 ----- */
function trendBuckets(items) {
  if (isYear()) {
    const v = new Array(12).fill(0);
    for (const e of items) v[Number(e.occurred_at.slice(5, 7)) - 1] += e.amount;
    return v.map((value, i) => ({ tick: `${i + 1}`, name: `${i + 1} 月`, value }));
  }
  const [y, m] = ledger.period.split('-').map(Number);
  const v = new Array(new Date(y, m, 0).getDate()).fill(0);
  for (const e of items) v[Number(e.occurred_at.slice(8, 10)) - 1] += e.amount;
  return v.map((value, i) => ({ tick: i % 7 === 0 ? `${m}/${i + 1}` : '', name: dayName(`${y}-${pad(m)}-${pad(i + 1)}`), value }));
}

/** 用實際的像素寬度畫：固定 viewBox 再縮到手機上，字會小到看不見 */
function trendSvg(buckets, W, cat) {
  const H = 156;
  const top = 26;
  const base = H - 24;
  const step = W / buckets.length;
  const w = Math.min(24, Math.max(3, step - 2));
  const max = Math.max(1, ...buckets.map((b) => b.value));
  const peak = buckets.findIndex((b) => b.value === max);
  const bars = buckets
    .map((b, i) => {
      if (b.value <= 0) return '';
      const h = Math.max(3, (b.value / max) * (base - top));
      const x = i * step + (step - w) / 2;
      const r = Math.min(4, h, w / 2);
      return `<path class="bar" data-i="${i}" d="M${x.toFixed(1)} ${base}V${(base - h + r).toFixed(1)}q0-${r} ${r}-${r}h${(w - 2 * r).toFixed(1)}q${r} 0 ${r} ${r}V${base}z" />`;
    })
    .join('');
  const peakX = Math.min(W - 26, Math.max(26, (peak + 0.5) * step));
  const ticks = buckets.map((b, i) => (b.tick ? `<text x="${((i + 0.5) * step).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 && !isYear() ? 'start' : 'middle'}" ${i === 0 && !isYear() ? 'dx="-4"' : ''}>${b.tick}</text>` : '')).join('');
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc($('#trend-title').textContent)}，最高 ${esc(buckets[peak].name)} ${money(max)}" ${cat ? `data-cat="${esc(cat)}"` : ''}>
    <g fill="${cat ? 'var(--cat)' : 'var(--buddy)'}">${bars}</g><line x1="0" y1="${base}" x2="${W}" y2="${base}" stroke="var(--line)" />
    <g class="axis">${ticks}<text class="peak" x="${peakX.toFixed(1)}" y="${top - 9}" text-anchor="middle">${money(max)}</text></g></svg><div class="trend-tip" hidden></div>`;
}

let trend = [];
function paintTrend() {
  const box = $('#trend-body');
  if (!box) return;
  const pool = viewPool();
  trend = trendBuckets(ledger.category ? pool.filter((e) => e.category === ledger.category) : pool);
  box.innerHTML = trend.some((b) => b.value > 0) ? trendSvg(trend, box.clientWidth || 320, ledger.category) : '<p class="sub">沒有支出。</p>';
}
/** 手指或滑鼠停在哪一根，就講那一天花多少 */
function trendHover(e) {
  const box = e.target.closest('#trend-body');
  const tip = box && $('.trend-tip', box);
  if (!tip) return;
  const rect = box.getBoundingClientRect();
  const i = Math.min(trend.length - 1, Math.max(0, Math.floor(((e.clientX - rect.left) / rect.width) * trend.length)));
  box.classList.add('active');
  $$('.bar', box).forEach((b) => b.classList.toggle('on', Number(b.dataset.i) === i));
  tip.textContent = `${trend[i].name}　${trend[i].value ? money(trend[i].value) : '沒花錢'}`;
  tip.hidden = false;
  const half = tip.offsetWidth / 2;
  tip.style.left = `${Math.min(rect.width - half, Math.max(half, ((i + 0.5) / trend.length) * rect.width))}px`;
}
function trendLeave() {
  const box = $('#trend-body');
  if (!box) return;
  box.classList.remove('active');
  const tip = $('.trend-tip', box);
  if (tip) tip.hidden = true;
}
for (const ev of ['pointerdown', 'pointermove']) $('#tab-expenses').addEventListener(ev, trendHover);
document.addEventListener('pointerdown', (e) => !e.target.closest('#trend-body') && trendLeave());
$('#tab-expenses').addEventListener('pointerout', (e) => e.pointerType === 'mouse' && e.target.closest('#trend-body') && !e.relatedTarget?.closest?.('#trend-body') && trendLeave());
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => currentTab === 'expenses' && paintTrend(), 150);
});

/* ----- 明細：按天分組 ----- */
function groupBy(rows, keyOf) {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return [...map];
}
const DUP_TAG = `<span class="tags"><span class="tag red">${ic('alert')}好像重複</span></span>`;
const daysHtml = (rows) =>
  groupBy(rows, (e) => e.occurred_at.slice(0, 10))
    .map(
      ([day, list]) => `<div class="day-head"><b>${dayName(day)}</b><span class="sum">${money(sum(list))}</span></div>
        <div class="rows">${list.map((e) => spendRow(e, { flag: ['auto', 'suspect'].includes(e.dedup_status) ? DUP_TAG : '' })).join('')}</div>`,
    )
    .join('');

function paintDetail() {
  const { category: sel, everyday } = ledger;
  const pool = viewPool();
  const shown = sel ? pool.filter((e) => e.category === sel) : pool;
  $('#trend-title').textContent = `${sel ?? ''}${isYear() ? '每個月' : '每天'}花多少`;
  $('#detail-title').textContent = sel ? `${sel}的每一筆` : '每一筆';
  paintTrend();
  const filter =
    sel || everyday
      ? `<div class="filter-bar"${sel ? ` data-cat="${esc(sel)}"` : ''}><span>${[sel ? `只看${esc(sel)}` : '', everyday ? '不含大額' : ''].filter(Boolean).join('，')}：${shown.length} 筆，<b>${money(sum(shown))}</b></span>
          <button class="btn small second" id="clear-filter">看全部</button></div>`
      : '';
  // 全年動輒三四百筆：一個月收成一段，先開最近的
  const body = !shown.length
    ? `<p class="sub">這段時間沒有${sel ? `「${esc(sel)}」的` : ''}支出。</p>`
    : isYear()
      ? groupBy(shown, (e) => e.occurred_at.slice(0, 7))
          .map(([m, list], i) => `<details class="fold month" ${i === 0 ? 'open' : ''}><summary><h2>${Number(m.slice(5))} 月</h2><span class="amount">${money(sum(list))}</span>${ic('next')}</summary>${daysHtml(list)}</details>`)
          .join('')
      : daysHtml(shown);
  $('#detail-body').innerHTML = filter + body;
  dressHeadings();
}

/* ----- 月報 ----- */
async function showInsight() {
  const box = $('#insight-box');
  const month = ledger.period;
  box.innerHTML = '<p class="hint-box">在看這個月的帳，大約十秒<br /><span class="skeleton"></span></p>';
  try {
    const d = await api(`/api/insight?month=${month}`, { timeout: 60_000 });
    if (month !== ledger.period || !box.isConnected) return;
    box.innerHTML = `<div class="hint-box say">${esc(plain(d.report))}</div>`;
  } catch (err) {
    box.innerHTML = `<p class="hint-box">月報做不出來：${esc(friendlyError(err))}</p>`;
  }
}

/* ===== 待辦 ===== */
/* 提醒節奏：value 是逗號分隔的「提前幾分鐘」清單。
   遠期的事只在前一天通知等於沒用——換護照、報稅、繳年費都要好幾天才辦得完，
   所以提供階梯式組合。空字串＝依距離自動決定。 */
const LEAD_OPTIONS = [
  ['', '自動（看還有多久決定）'],
  ['0', '不提前'],
  ['30', '30 分鐘前'],
  ['60', '1 小時前'],
  ['1440', '前一天'],
  ['4320,1440', '前 3 天＋前一天'],
  ['10080,4320,1440', '前 1 週＋3 天＋1 天'],
  ['43200,10080,4320,1440', '前 1 個月＋1 週＋3 天＋1 天'],
];
/* 重複：選的是骨架（每週、每月…），星期幾／幾號／時刻由伺服器依提醒時間補上。
   已經有規則的待辦多一個「維持」選項，才不會一打開表單就把「每週一三五」洗成「每週」。 */
const REPEAT_OPTIONS = [
  ['', '不重複'],
  ['FREQ=DAILY', '每天'],
  ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '平日（週一到週五）'],
  ['FREQ=WEEKLY', '每週（同一個星期幾）'],
  ['FREQ=WEEKLY;INTERVAL=2', '每兩週'],
  ['FREQ=MONTHLY', '每月（同一天）'],
  ['FREQ=MONTHLY;BYMONTHDAY=-1', '每月底'],
  ['FREQ=MONTHLY;INTERVAL=2', '每兩個月（水電費）'],
  ['FREQ=YEARLY', '每年（國曆同月同日）'],
  ['LUNAR-YEARLY', '每年（農曆同月同日）'],
];
const NAG_OPTIONS = [
  ['', '標準（催 3 次）'],
  ['0', '不催'],
  ['2', '盯緊（催 5 次）'],
];
const optionsHtml = (opts, current) =>
  opts.map(([v, label]) => `<option value="${v}" ${String(current ?? '') === v ? 'selected' : ''}>${label}</option>`).join('');

/** 把提前清單轉成可讀的標籤；沒特別指定就不顯示，列表才清爽 */
function leadLabel(t) {
  const plan = t.lead_plan ?? (t.lead_minutes != null ? String(t.lead_minutes) : null);
  if (plan == null) return '';
  const parts = plan.split(',').map(Number).filter((n) => n > 0).sort((a, b) => b - a);
  if (!parts.length) return '不提前';
  const one = (m) => (m >= 10080 ? `${Math.round(m / 10080)} 週` : m >= 1440 ? `${Math.round(m / 1440)} 天` : m >= 60 ? `${m / 60} 小時` : `${m} 分`);
  return `${parts.map(one).join('＋')}前`;
}

const taskById = new Map();
function taskRow(t) {
  taskById.set(t.id, t);
  const done = t.status === 'done';
  const late = !done && t.remind_at && t.remind_at < stamp(new Date());
  const lead = leadLabel(t);
  const tags = [
    t.repeat_rule ? `<span class="tag">${ic('repeat')}${esc(repeatLabel(t.repeat_rule))}</span>` : '',
    lead ? `<span class="tag">${ic('bell')}${esc(lead)}</span>` : '',
    t.nag == null ? '' : `<span class="tag">${t.nag === 0 ? '不催' : '盯緊'}</span>`,
    t.project ? `<span class="tag">${ic('folder')}${esc(t.project)}</span>` : '',
  ].join('');
  const when = t.remind_at ? `${whenText(t.remind_at)}${done ? '' : `・${untilText(t.remind_at)}`}` : '';
  return `<div class="row${done ? ' off' : ''}"><button class="check${done ? ' on' : ''}" data-check="${esc(t.id)}" title="${done ? '改回還沒做' : '做完了'}">${ic('check')}</button>
    <button class="grow" data-task="${esc(t.id)}" title="點一下可以改"><span class="title">${esc(t.title)}</span>
      ${when ? `<span class="sub${late ? ' late' : ''}">${esc(when)}</span>` : ''}${tags ? `<span class="tags">${tags}</span>` : ''}</button></div>`;
}

document.addEventListener('click', async (e) => {
  const open = e.target.closest('[data-task]');
  if (open && taskById.has(open.dataset.task)) return editTask(taskById.get(open.dataset.task));
  const box = e.target.closest('[data-check]');
  if (!box || box.disabled) return;
  box.disabled = true;
  box.classList.toggle('on'); // 先打勾，不必等伺服器
  try {
    const r = await api(`/api/tasks/${box.dataset.check}/toggle`, { method: 'POST' });
    // 週期待辦按完成是「推到下一次」而不是消失，要講清楚，否則看起來像沒按到
    if (r.tooEarly) toast(`下一次是 ${whenText(r.next)}，還沒到，到時候再勾就好`, 4200);
    else if (r.next) toast(`這次完成了，下一次是 ${whenText(r.next)}`);
    else if (box.classList.contains('on')) cheer();
    setTimeout(afterChange, 350);
  } catch (err) {
    box.classList.toggle('on');
    box.disabled = false;
    toast(`改不了：${friendlyError(err)}`);
  }
});

const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;

function editTask(t) {
  const keep = t.repeat_rule ? `<option value="${esc(t.repeat_rule)}" selected>維持${esc(repeatLabel(t.repeat_rule))}</option>` : '';
  openSheet(
    '改待辦',
    `<form id="task-form" class="form">
      ${field('要做什麼', `<input name="title" value="${esc(t.title)}" required />`)}
      ${field('什麼時候提醒（清空就不提醒）', `<input name="remind_at" type="datetime-local" value="${esc(t.remind_at ?? '')}" />`)}
      ${field('多久重複一次', `<select name="repeat_rule">${keep}${optionsHtml(REPEAT_OPTIONS, t.repeat_rule ? null : '')}</select>`)}
      <div class="field two">
        ${field('提前提醒', `<select name="lead_plan">${optionsHtml(LEAD_OPTIONS, t.lead_plan ?? (t.lead_minutes != null ? String(t.lead_minutes) : ''))}</select>`)}
        ${field('到了還沒做', `<select name="nag">${optionsHtml(NAG_OPTIONS, t.nag)}</select>`)}
      </div>
      ${field('專案', `<input name="project" value="${esc(t.project ?? '')}" placeholder="可以空著" />`)}
      <div class="sheet-actions"><button type="button" class="btn danger" id="task-del">${ic('trash')}刪掉</button><button class="btn">存起來</button></div>
    </form>`,
  );
  if (keep) $('#task-form').repeat_rule.selectedIndex = 0;
  onSubmit('#task-form', async (f) => {
    const patch = {
      title: f.get('title'),
      remind_at: f.get('remind_at') || null,
      project: f.get('project'),
      // 空字串＝自動（null）；'0' 是「不提前」，不能被當成空的
      lead_plan: f.get('lead_plan') === '' ? null : f.get('lead_plan'),
      nag: f.get('nag') === '' ? null : Number(f.get('nag')),
      repeat_rule: f.get('repeat_rule') || null,
    };
    const { task } = await api(`/api/tasks/${t.id}`, { method: 'PATCH', body: JSON.stringify(patch) });
    recordChanged('tasks', t.id, { title: task.title, remind_at: task.remind_at, repeat: task.repeat_rule ?? undefined });
  });
  $('#task-del').addEventListener('click', () => removeRecord('tasks', t.id, `「${esc(t.title)}」`));
}

function paintTasks(items) {
  const now = stamp(new Date());
  const todos = items.filter((t) => t.status === 'todo');
  const dones = items.filter((t) => t.status === 'done').sort((a, b) => ((a.completed_at ?? '') < (b.completed_at ?? '') ? 1 : -1));
  const groups = [
    ['過期了', todos.filter((t) => t.remind_at && t.remind_at < now), 'late'],
    ['今天', todos.filter((t) => t.remind_at >= now && dayDiff(t.remind_at) === 0)],
    ['接下來', todos.filter((t) => t.remind_at >= now && dayDiff(t.remind_at) > 0)],
    ['沒有定時間', todos.filter((t) => !t.remind_at)],
  ].filter(([, list]) => list.length);
  const wasOpen = new Set($$('#tab-tasks details[open]').map((d) => d.id));
  const open = (id) => (wasOpen.has(id) ? 'open' : '');
  const askPush = 'Notification' in window && Notification.permission === 'default' && todos.some((t) => t.remind_at);
  $('#tab-tasks').innerHTML = `
    ${askPush ? `<section class="hint-box">通知還沒開，時間到了手機不會響。<br /><button class="text-btn" id="ask-push">打開通知${ic('next')}</button></section>` : ''}
    ${
      todos.length
        ? `<section class="panel">${groups.map(([name, list, cls]) => `<div class="day-head"><b class="${cls ?? ''}">${name}</b><span class="sum">${list.length} 件</span></div><div class="rows">${list.map(taskRow).join('')}</div>`).join('')}</section>`
        : `<section class="panel empty">${emptyArt}<b>沒有要做的事</b><p class="sub">說「明天早上九點提醒我開會」，時間到就叫你。</p><button class="btn second small" id="task-demo">試試看</button></section>`
    }
    <section class="panel folds">${dones.length ? `<details class="fold" id="fold-done" ${open('fold-done')}><summary><h2>做完的</h2><span class="sub">${dones.length} 件</span>${ic('next')}</summary><div class="rows">${dones.slice(0, 20).map(taskRow).join('')}</div></details>` : ''}
    <details class="fold" id="fold-meeting" ${liveSession ? 'open' : open('fold-meeting')}><summary><h2>會議旁聽</h2>${ic('next')}</summary><div id="meetings-card"></div></details>
    <details class="fold" id="fold-cal" ${open('fold-cal')}><summary><h2>放進手機行事曆</h2>${ic('next')}</summary>
      <p class="sub">把訂閱網址貼到 Google 日曆的「透過網址新增」，或 iPhone 的「加入已訂閱的行事曆」，以後會自己同步。</p>
      <div class="acts" id="calendar-link-box"><a class="btn small second" href="${authedHref('/api/calendar.ics')}" download>下載 .ics 檔</a></div></details></section>`;
  renderMeetings();
  renderCalendarLink();
  dressHeadings();
}
renderers.tasks = () => load('#tab-tasks', '/api/tasks', (d) => paintTasks(d.items));
$('#tab-tasks').addEventListener('click', (e) => {
  if (e.target.closest('#ask-push')) return enablePush().then(refresh);
  if (e.target.closest('#task-demo')) {
    goCapture();
    fillInput('明天早上九點提醒我開會');
  }
});

/** 行事曆訂閱網址由伺服器組（裡面有密鑰），這裡只負責複製 */
async function renderCalendarLink() {
  const links = await api('/api/links').catch(() => ({}));
  if (!links.calendarFeed || !$('#calendar-link-box') || $('#copy-cal')) return;
  $('#calendar-link-box').insertAdjacentHTML('afterbegin', `<button class="btn small" id="copy-cal">${ic('copy')}複製訂閱網址</button>`);
  $('#copy-cal').addEventListener('click', () => copyText(links.calendarFeed));
}

/* ===== 筆記 ===== */
const URL_RE = /https?:\/\/[^\s<>"']+/g;
const noteById = new Map();

/** 網址做成一張卡：只露網域和路徑。有些網址帶著金鑰（?key=…），畫面上絕不能印出來 */
function linkCard(raw) {
  let host = raw;
  let path = '';
  try {
    const u = new URL(raw);
    host = u.hostname.replace(/^www\./, '');
    path = u.pathname === '/' ? '' : u.pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      /* 不是 UTF-8 編碼就照原樣 */
    }
  } catch {
    /* 不是完整網址就照原樣顯示 */
  }
  return `<a class="link-card" href="${esc(raw)}" target="_blank" rel="noopener noreferrer">${plainTile('link', 's')}<span class="grow"><b>${esc(host)}</b>${path ? `<span class="sub">${esc(path)}</span>` : ''}</span>${ic('next')}</a>`;
}

function attachmentsHtml(list = []) {
  const isPic = (a) => (a.mime_type || '').startsWith('image/');
  const del = (a, cls) => `<button class="${cls}" data-unattach="${esc(a.id)}" title="移除這個附件">${ic('close')}</button>`;
  const href = (a) => authedHref(`/api/attachments/${a.id}`);
  const pics = list.filter(isPic);
  const files = list.filter((a) => !isPic(a));
  return (
    (pics.length
      ? `<div class="shots">${pics.map((a) => `<span class="shot"><a href="${href(a)}" target="_blank" rel="noopener"><img src="${href(a)}" alt="${esc(a.file_name)}" loading="lazy" /></a>${del(a, 'x')}</span>`).join('')}</div>`
      : '') +
    files
      .map(
        (a) => `<span class="file-chip">${ic('clip')}<a href="${href(a)}" target="_blank" rel="noopener" download="${esc(a.file_name)}">${esc(a.file_name)}</a>
          <span class="sub">${a.size ? `${Math.max(1, Math.round(a.size / 1024)).toLocaleString('zh-TW')} KB` : ''}</span>${del(a, 'round-btn plain')}</span>`,
      )
      .join('')
  );
}

/** 便利貼的顏色跟著內容走：會議綠、照片粉、網址藍、文字黃 */
function noteKind(n) {
  if (n.content.startsWith('📻')) return ['meeting', 'headset']; // 會議報告固定用這個開頭（meeting-report.ts）
  if ((n.attachments ?? []).some((a) => (a.mime_type || '').startsWith('image/'))) return ['photo', 'image'];
  return /https?:\/\//.test(n.content) ? ['link', 'link'] : ['text', 'doc'];
}
function noteCard(n) {
  noteById.set(n.id, n);
  const [kind, icon] = noteKind(n);
  const urls = n.content.match(URL_RE) ?? [];
  const text = n.content.replace(URL_RE, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  // 第一行短的話當標題；整段都很長就照一般內文排
  const [first, ...rest] = text.split('\n');
  const head = first.length <= 40 ? first : '';
  const body = head ? rest.join('\n').trim() : text;
  const long = body.length > 150 || body.split('\n').length > 5;
  return `<article class="panel note-card" data-kind="${kind}">
    ${head ? `<b class="head">${esc(kind === 'meeting' ? plain(head) : head)}</b>` : ''}
    ${body ? `<p class="body${long ? ' clamp' : ''}">${esc(body)}</p>${long ? '<button class="text-btn" data-more>看全部</button>' : ''}` : ''}
    ${urls.map(linkCard).join('')}${attachmentsHtml(n.attachments)}
    <div class="meta">${plainTile(icon, 's')}<span class="push-r">${esc(whenText(n.created_at))}</span>
      <button class="round-btn" data-attach="${esc(n.id)}" title="加照片或檔案">${ic('clip')}</button>
      <button class="round-btn" data-note="${esc(n.id)}" title="修改">${ic('edit')}</button></div></article>`;
}

renderers.notes = () =>
  load('#tab-notes', '/api/notes', (d) => {
    $('#tab-notes').innerHTML = d.items.length
      ? d.items.map(noteCard).join('')
      : `<section class="panel empty">${emptyArt}<b>還沒有筆記</b><p class="sub">想到什麼就丟進來，網址、照片都可以。</p></section>`;
    dressHeadings();
  });

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-note]');
  if (b && noteById.has(b.dataset.note)) editNote(noteById.get(b.dataset.note));
});
$('#tab-notes').addEventListener('click', async (e) => {
  const more = e.target.closest('[data-more]');
  if (more) {
    more.textContent = more.previousElementSibling.classList.toggle('clamp') ? '看全部' : '收起來';
    return;
  }
  const add = e.target.closest('[data-attach]');
  if (add) {
    $('#attach-file').dataset.noteId = add.dataset.attach;
    return $('#attach-file').click();
  }
  const gone = e.target.closest('[data-unattach]');
  if (gone) return removeRecord('attachments', gone.dataset.unattach, '這個附件');
});

function editNote(n) {
  openSheet(
    '改筆記',
    `<form id="note-form" class="form">${field('內容', `<textarea name="content" rows="8" required>${esc(n.content)}</textarea>`)}
      <div class="sheet-actions"><button type="button" class="btn danger" id="note-del">${ic('trash')}刪掉</button><button class="btn">存起來</button></div></form>`,
  );
  onSubmit('#note-form', async (f) => {
    const content = f.get('content');
    await api(`/api/notes/${n.id}`, { method: 'PATCH', body: JSON.stringify({ content }) });
    recordChanged('notes', n.id, { content });
  });
  $('#note-del').addEventListener('click', () => removeRecord('notes', n.id, `「${esc(n.content.replace(URL_RE, '').trim().slice(0, 30) || '這則筆記')}」`));
}

$('#attach-file').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  const noteId = e.target.dataset.noteId;
  e.target.value = '';
  if (!file || !noteId) return;
  if (file.size > 10 * 1024 * 1024) return toast(`檔案太大（${(file.size / 1048576).toFixed(1)} MB），最多 10 MB。`);
  toast(`上傳 ${file.name} 中`, 60_000);
  try {
    await api(`/api/attachments?note=${encodeURIComponent(noteId)}`, {
      method: 'POST',
      headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), ...authHeaders() },
      body: await file.arrayBuffer(),
      timeout: 120_000,
    });
    toast('放進筆記了');
    afterChange();
  } catch (err) {
    toast(`傳不上去：${friendlyError(err)}`);
  }
});

/* ===== 會議旁聽 ===== */
const MEETING_STATUS = {
  scheduled: '等時間到',
  testing: '測試錄音中',
  recording: '錄音中',
  transcribing: '整理成文字中',
  done: '完成',
  failed: '沒成功',
  cancelled: '取消了',
};

async function renderMeetings() {
  const box = $('#meetings-card');
  if (!box) return;
  const items = (await api('/api/meetings').catch(() => ({ items: [] }))).items ?? [];
  if (!box.isConnected) return;
  box.innerHTML = `<p class="sub">對我說「旁聽 明天下午2點 會議網址 主題」，電腦到時候會自己錄，結束後把重點整理成筆記。也可以用下面的按鈕，直接聽電腦上某個分頁的聲音。</p>
    ${
      items.length
        ? `<div class="rows">${items
            .map(
              (m) => `<div class="row">${plainTile('headset')}<span class="grow"><span class="title">${esc(m.title)}</span>
                <span class="sub" style="display:block">${esc([whenText(m.start_at), `${m.duration_min} 分鐘`, MEETING_STATUS[m.status] ?? m.status, m.detail].filter(Boolean).join('・'))}</span></span>
                ${m.url ? `<a class="round-btn plain" href="${esc(m.url)}" target="_blank" rel="noopener" title="開會議室">${ic('link')}</a>` : ''}
                <button class="round-btn plain" data-meeting="${esc(m.id)}" data-name="${esc(m.title)}" title="刪掉">${ic('trash')}</button></div>`,
            )
            .join('')}</div>`
        : ''
    }
    <div class="acts"><button id="live-listen" class="btn small second"></button><button id="live-schedule" class="btn small second">先授權，到時間再錄</button></div>
    <div id="live-status"></div>
    <p class="sub">按下後選會議的分頁，要勾「分享分頁音訊」。預約的話人可以先走，但這個分頁要一直開著，電腦也不能睡著。</p>`;
  bindLiveListen();
}
$('#tab-tasks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-meeting]');
  if (b) removeRecord('meetings', b.dataset.meeting, `「${esc(b.dataset.name)}」的旁聽紀錄`);
});

/* ----- 分頁聲音旁聽（零安裝：瀏覽器擷取分頁音訊） -----
   公司電腦裝不了虛擬音源驅動時的路線。每段 10 分鐘送到伺服器轉文字：
   段落邊界會切斷句子，段數越少越好；但太長的話，分頁中途關掉會損失最後一段。 */
const CHUNK_MINUTES = 10;
let liveSession = null;

function liveStatus(html) {
  const box = $('#live-status');
  if (box) box.innerHTML = html ? `<p class="hint-box">${html}</p>` : '';
}

function bindLiveListen() {
  const now = $('#live-listen');
  const later = $('#live-schedule');
  if (!now) return;
  later.hidden = Boolean(liveSession);
  if (liveSession) {
    const armed = liveSession.phase === 'armed';
    now.textContent = armed ? '取消預約' : '結束，產生報告';
    now.onclick = () => (armed ? cancelArmed() : stopLiveListen());
    return liveStatus(liveSession.statusHtml || '');
  }
  now.textContent = '現在開始聽';
  now.onclick = () => askListen(false);
  later.onclick = () => askListen(true);
}

function askListen(scheduled) {
  if (!navigator.mediaDevices?.getDisplayMedia || typeof MediaRecorder === 'undefined') {
    return liveStatus('這個瀏覽器不能錄分頁的聲音，請用電腦的 Chrome 或 Edge。');
  }
  const soon = new Date(Date.now() + 30 * 60_000);
  openSheet(
    scheduled ? '到時間再開始錄' : '現在開始聽',
    `<form id="listen-form" class="form">
      ${field('會議主題（報告的標題）', '<input name="title" value="線上會議" required />')}
      ${scheduled ? field('幾點開始', `<input name="start" type="datetime-local" value="${stamp(soon)}" required />`) : ''}
      ${field('大概多久（分鐘），時間到自動結束', '<input name="minutes" type="number" inputmode="numeric" min="1" max="600" value="90" required />')}
      <p class="sub">下一步會跳出分享視窗：選會議那個分頁，記得勾「分享分頁音訊」。</p>
      <button class="btn">選分頁</button></form>`,
  );
  $('#listen-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    closeSheet();
    startLiveListen(scheduled, String(f.get('title')).trim() || '線上會議', scheduled ? new Date(f.get('start')) : new Date(), Math.min(600, Math.max(1, Number(f.get('minutes')) || 90)));
  });
}

/** 取得分頁音訊授權（使用者必須在分享對話框勾「分享分頁音訊」） */
async function grabTabAudio() {
  // Chrome 要同時要求視訊才會提供「分享分頁音訊」選項；拿到後立刻關掉視訊軌
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  stream.getVideoTracks().forEach((t) => t.stop());
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('no-audio');
  }
  return stream;
}

async function startLiveListen(scheduled, title, startAt, durationMin) {
  let stream;
  try {
    stream = await grabTabAudio();
  } catch (err) {
    return liveStatus(err?.message === 'no-audio' ? '沒有收到聲音。再按一次，選「分頁」，並勾選「分享分頁音訊」。' : '取消了。');
  }
  let meeting;
  try {
    ({ meeting } = await api('/api/meetings', {
      method: 'POST',
      body: JSON.stringify({ title, duration_min: durationMin, start_at: stamp(startAt), status: scheduled ? 'scheduled' : 'recording' }),
    }));
  } catch (err) {
    stream.getTracks().forEach((t) => t.stop());
    return liveStatus(`開始不了：${esc(friendlyError(err))}`);
  }
  liveSession = {
    meeting, stream, durationMin, startAt,
    phase: scheduled ? 'armed' : 'recording',
    index: 0, startedAt: Date.now(), transcribed: 0, recorder: null, rotateTimer: null, stopping: false, statusHtml: '',
  };
  // 分享來源結束（按了瀏覽器的「停止共用」或關掉會議分頁）→ 收尾／取消
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    if (!liveSession) return;
    if (liveSession.phase === 'armed') cancelArmed('分享的分頁被關掉了，預約取消了。');
    else stopLiveListen();
  });
  if (scheduled) {
    liveSession.armTimer = setTimeout(beginRecording, Math.max(0, startAt.getTime() - Date.now()));
    liveSession.tick = setInterval(updateLiveStatus, 20_000);
    updateLiveStatus();
  } else beginRecording();
  bindLiveListen();
}

function cancelArmed(message) {
  if (!liveSession) return;
  clearTimeout(liveSession.armTimer);
  clearInterval(liveSession.tick);
  liveSession.stream.getTracks().forEach((t) => t.stop());
  const { id } = liveSession.meeting;
  liveSession = null;
  api(`/api/meetings/${id}`, { method: 'DELETE' })
    .catch(() => {})
    .then(renderMeetings)
    .then(() => liveStatus(esc(message || '預約取消了。')));
}

/** 真正開始錄（立即模式馬上呼叫；預約模式由計時器到點呼叫） */
function beginRecording() {
  if (!liveSession) return;
  liveSession.phase = 'recording';
  liveSession.startedAt = Date.now();
  clearInterval(liveSession.tick);
  api(`/api/meetings/${liveSession.meeting.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'recording' }) }).catch(() => {});
  const audioStream = new MediaStream(liveSession.stream.getAudioTracks());
  watchSilence(audioStream);
  rotateRecorder(audioStream);
  // 到預計時長就收尾（人不在電腦前也會自己結束）
  liveSession.hardStop = setTimeout(stopLiveListen, liveSession.durationMin * 60_000);
  liveSession.tick = setInterval(updateLiveStatus, 15_000);
  updateLiveStatus();
  bindLiveListen();
}

/** 連續靜音達門檻就提早收尾（會議提前結束時不必空等） */
function watchSilence(audioStream) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(audioStream).connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    const quietStopMs = Math.min(6, Math.max(2, Math.round(liveSession.durationMin * 0.1))) * 60_000;
    let quietSince = null;
    liveSession.audioCtx = ctx;
    liveSession.silenceTimer = setInterval(() => {
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      if (peak > 3) quietSince = null; // 128 為靜音基準，一點點雜訊不算
      else if (quietSince === null) quietSince = Date.now();
      else if (Date.now() - quietSince > quietStopMs && Date.now() - liveSession.startedAt > 3 * 60_000) stopLiveListen();
    }, 5_000);
  } catch {
    /* 沒有 AudioContext 就只靠時長收尾 */
  }
}

/** 每 CHUNK_MINUTES 停一次再開，讓每段都是可獨立解碼的完整檔案 */
function rotateRecorder(audioStream) {
  if (!liveSession || liveSession.stopping) return;
  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const rec = new MediaRecorder(audioStream, { mimeType: mime, audioBitsPerSecond: 32000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data.size > 0 && parts.push(e.data);
  rec.onstop = () => {
    const blob = new Blob(parts, { type: mime });
    const idx = liveSession ? liveSession.index++ : 0;
    if (blob.size > 2000) uploadChunk(blob, idx);
    if (liveSession && !liveSession.stopping) rotateRecorder(audioStream);
  };
  rec.start();
  liveSession.recorder = rec;
  liveSession.rotateTimer = setTimeout(() => rec.state === 'recording' && rec.stop(), CHUNK_MINUTES * 60_000);
}

async function uploadChunk(blob, index) {
  const id = liveSession?.meeting?.id;
  if (!id) return;
  try {
    const data = await api(`/api/meetings/${id}/chunk?i=${index}&min=${CHUNK_MINUTES}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm', ...authHeaders() },
      body: await blob.arrayBuffer(),
      timeout: 180_000,
    });
    if (liveSession) liveSession.transcribed = data.totalChars || 0;
  } catch {
    /* 單段失敗不中斷整場 */
  }
  updateLiveStatus();
}

function updateLiveStatus() {
  if (!liveSession) return;
  if (liveSession.phase === 'armed') {
    liveSession.statusHtml = `<b>約好了，${esc(whenText(stamp(liveSession.startAt)))} 開始錄</b>，錄 ${liveSession.durationMin} 分鐘。你可以先離開，但這個分頁要開著，電腦不能睡著。`;
  } else {
    const mins = Math.floor((Date.now() - liveSession.startedAt) / 60_000);
    liveSession.statusHtml = `<b>正在聽，${mins} 分鐘了</b>，已經整理 ${liveSession.transcribed} 個字。可以切到別的分頁做事，但不要關掉這一頁。`;
  }
  liveStatus(liveSession.statusHtml);
}

async function stopLiveListen() {
  if (!liveSession || liveSession.stopping) return;
  const session = liveSession;
  session.stopping = true;
  for (const t of [session.rotateTimer, session.hardStop, session.armTimer]) clearTimeout(t);
  for (const t of [session.tick, session.silenceTimer]) clearInterval(t);
  session.audioCtx?.close().catch(() => {});
  liveStatus('收尾中：整理最後一段，寫報告。');
  await new Promise((resolve) => {
    const rec = session.recorder;
    if (!rec || rec.state === 'inactive') return resolve();
    rec.addEventListener('stop', () => setTimeout(resolve, 500), { once: true });
    rec.stop();
  });
  session.stream.getTracks().forEach((t) => t.stop());
  await new Promise((r) => setTimeout(r, 1500)); // 等最後一段上傳完
  try {
    const data = await api(`/api/meetings/${session.meeting.id}/finish`, { method: 'POST', timeout: 180_000 });
    liveSession = null;
    const job = { id: uuid(), kind: 'ai', text: session.meeting.title, actions: [] };
    job.data = { message: `<div class="line">${plainTile('headset')}<span class="grow"><b>聽完了，報告放在筆記裡</b><span class="sub">${esc(plain(data.report).slice(0, 120))}…</span></span></div>`, answers: [], results: [] };
    paintCard(job);
  } catch (err) {
    liveSession = null;
    toast(`報告做不出來：${friendlyError(err)}`, 6000);
  }
  afterChange();
}

/* ===== 設定 =====
   存在伺服器的 settings 表，跟著同步引擎走——手機設一次，電腦也看得到。 */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('複製好了');
  } catch {
    toast('這個瀏覽器不能自動複製，請長按網址自己選。');
  }
}

async function openSettings() {
  openSheet('設定', '<p class="sub"><span class="skeleton"></span></p>');
  let settings;
  try {
    ({ settings } = await api('/api/settings'));
  } catch (err) {
    return openSheet('設定', `<p>${esc(friendlyError(err))}</p>`);
  }
  const captureUrl = new URL(rel('/api/capture'), location.href).href;
  const build = document.querySelector('meta[name="mr-build"]')?.content;
  openSheet(
    '設定',
    `<form id="settings-form" class="form">
      ${field('每個月的預算（元），留空就不算', `<input name="budget_monthly" type="number" inputmode="numeric" min="0" step="1" value="${esc(settings.budget_monthly)}" placeholder="例如 20000" />`)}
      ${field('手機條碼（載具），結帳時在記帳本出示', `<input name="carrier_barcode" type="text" autocapitalize="characters" autocomplete="off" maxlength="8" value="${esc(settings.carrier_barcode)}" placeholder="斜線開頭加 7 碼，例如 /ABC+123" />`)}
      <label class="field inline"><input name="expense_nudge" type="checkbox" ${settings.expense_nudge === '1' ? 'checked' : ''} /><span>晚上九點還沒記帳就提醒我一次</span></label>
      <button class="btn">存起來</button>
    </form>
    <div class="set-row"><span class="grow"><b>手機通知</b><span class="sub" id="push-state">查詢中</span></span><button class="btn small second" id="notify-btn">打開</button></div>
    <div class="set-row"><span class="grow"><b>匯出資料</b><span class="sub">每天會自動備份到雲端。想自己留一份再按這裡。</span></span></div>
    <div class="acts"><a class="btn small second" href="${authedHref('/api/export/expenses.csv')}" download>支出（Excel 可開）</a><a class="btn small second" href="${authedHref('/api/export/json')}" download>全部資料</a></div>
    <details class="fold howto" style="margin-top:16px"><summary><h2>刷 Apple Pay 自動記帳</h2>${ic('next')}</summary>
      <p>在「捷徑」App 新增自動化，選「交易」和你的卡片，動作選「取得 URL 內容」。</p>
      <p>網址：<code>${esc(captureUrl)}</code><br />方法選 POST，內文選 JSON，加一個欄位 <code>text</code>，內容是「記帳：」加商家加金額。${APP_KEY() ? '<br />標頭加一個 <code>X-App-Key</code>，內容是你的金鑰。' : ''}</p>
      <div class="acts"><button class="btn small second" id="copy-capture-url">${ic('copy')}複製網址</button>${APP_KEY() ? `<button class="btn small second" id="copy-app-key">${ic('copy')}複製金鑰</button>` : ''}</div>
      <p class="sub">完整步驟和 Android 的做法在專案的 docs/shortcuts-setup.md。</p></details>
    ${build ? `<p class="sub" style="margin-top:14px">版本 ${esc(build)}</p>` : ''}`,
  );
  $('#copy-capture-url').addEventListener('click', () => copyText(captureUrl));
  $('#copy-app-key')?.addEventListener('click', () => copyText(APP_KEY()));
  $('#notify-btn').addEventListener('click', async (e) => {
    e.target.disabled = true;
    await enablePush();
    e.target.disabled = false;
    paintPushState();
  });
  paintPushState();
  onSubmit(
    '#settings-form',
    async (f) => {
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          budget_monthly: String(f.get('budget_monthly') ?? '').trim(),
          carrier_barcode: String(f.get('carrier_barcode') ?? '').trim().toUpperCase(),
          expense_nudge: f.get('expense_nudge') ? '1' : '',
        }),
      });
    },
    '設定存好了',
  );
}
$('#settings-btn').addEventListener('click', openSettings);

/* ===== 手機通知 ===== */
async function pushSubscription() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    return (await reg?.pushManager?.getSubscription()) ?? null;
  } catch {
    return null;
  }
}
async function paintPushState() {
  const on = Boolean(await pushSubscription()) && window.Notification?.permission === 'granted';
  if (!$('#push-state')) return;
  $('#push-state').textContent = on ? '開著，時間到了這台會響' : '還沒開，時間到了這台不會響';
  $('#notify-btn').textContent = on ? '試響一次' : '打開';
}

/** 開啟手機推播：要權限 → 訂閱 → 存到伺服器 → 立刻試送一則 */
async function enablePush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return toast('iPhone 要先「加入主畫面」，再從主畫面打開才能開通知。', 5000);
  }
  try {
    if ((await Notification.requestPermission()) !== 'granted') return toast('手機沒有允許通知，到系統設定裡打開後再試。', 5000);
    const reg = await navigator.serviceWorker.ready;
    if (!(await reg.pushManager.getSubscription())) {
      const { publicKey } = await api('/api/push/key');
      if (!publicKey) return toast('伺服器還沒設定推播金鑰，請重跑 npm run deploy:line。', 5000);
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToUint8(publicKey) });
      await api('/api/push/subscribe', { method: 'POST', body: JSON.stringify({ ...sub.toJSON(), label: navigator.userAgent.slice(0, 60) }) });
    }
    const r = await api('/api/push/test', { method: 'POST' });
    toast(`通知開好了，剛剛試響了 ${r.sent} 台裝置。`);
  } catch (err) {
    toast(`通知打不開：${friendlyError(err)}`, 5000);
  }
}
function b64urlToUint8(s) {
  const b64 = (s + '==='.slice((s.length + 3) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/* 沒訂閱推播的裝置（例如電腦上開著的分頁），由頁面自己看時間到了沒 */
if ('Notification' in window) {
  const fired = new Set(store.get('mr-fired', []));
  const checkReminders = async () => {
    if (Notification.permission !== 'granted' || (await pushSubscription())) return;
    try {
      const data = await api('/api/overview');
      for (const t of data.reminders) {
        // 用「id＋時間」當鍵：週期待辦每一輪是同一個 id，只記 id 的話第二輪起就不響了
        const key = `${t.id}@${t.remind_at}`;
        if (t.remind_at <= data.now && !fired.has(key)) {
          fired.add(key);
          new Notification('MemoRhyth 提醒', { body: t.title, tag: t.id, icon: './icon-192.png' });
        }
      }
      store.set('mr-fired', [...fired].slice(-200));
    } catch {
      /* 離線時略過 */
    }
  };
  setInterval(checkReminders, 60_000);
  setTimeout(checkReminders, 3000);
}

/* ===== 載具條碼（Code 39）=====
   手機條碼的規格就是 Code 39：每個字 9 條（5 黑 4 白），其中 3 條是寬的。
   寬窄的位置由兩張小表組合而成——直接照規格算出來，不手抄 44 個字的編碼表。 */
const C39_BARS = ['10001', '01001', '11000', '00101', '10100', '01100', '00011', '10010', '01010', '00110'];
const C39_GROUPS = [
  ['1234567890', '0100'],
  ['ABCDEFGHIJ', '0010'],
  ['KLMNOPQRST', '0001'],
  ['UVWXYZ-. *', '1000'],
];
const C39_SPECIAL = { $: '1110', '/': '1101', '+': '1011', '%': '0111' };

/** 一個字 → 9 個寬窄旗標（黑白交錯，從黑開始）；不支援的字回 null */
function code39Pattern(ch) {
  let bars = '00000';
  let spaces = C39_SPECIAL[ch];
  if (!spaces) {
    for (const [chars, sp] of C39_GROUPS) {
      const i = chars.indexOf(ch);
      if (i >= 0) {
        bars = C39_BARS[i];
        spaces = sp;
        break;
      }
    }
  }
  if (!spaces) return null;
  const out = [];
  for (let i = 0; i < 5; i++) {
    out.push(bars[i] === '1');
    if (i < 4) out.push(spaces[i] === '1');
  }
  return out;
}

function code39Svg(text) {
  const NARROW = 2;
  const WIDE = 6; // 寬窄比 1:3，翻拍螢幕時容錯最好
  const QUIET = 20;
  const H = 110;
  let x = QUIET;
  let rects = '';
  for (const ch of `*${text}*`) {
    const pattern = code39Pattern(ch);
    if (!pattern) return null;
    pattern.forEach((wide, i) => {
      const w = wide ? WIDE : NARROW;
      if (i % 2 === 0) rects += `<rect x="${x}" y="0" width="${w}" height="${H}" />`;
      x += w;
    });
    x += NARROW; // 字與字之間的間隔
  }
  const width = x - NARROW + QUIET;
  return `<svg viewBox="0 0 ${width} ${H}" role="img" aria-label="手機條碼 ${esc(text)}" preserveAspectRatio="none">
    <rect x="0" y="0" width="${width}" height="${H}" fill="#fff" /><g fill="#000">${rects}</g></svg>`;
}

async function showCarrier() {
  // 結帳時最怕等：條碼存在手機上，沒網路也秀得出來
  const show = (code) => {
    const svg = code ? code39Svg(code) : null;
    openSheet(
      '載具條碼',
      svg
        ? `<div class="barcode-box">${svg}<p class="code">${esc(code)}</p></div><p class="sub" style="margin-top:12px">給店員掃。掃不到的話，把螢幕亮度調到最高。</p>`
        : `<p>還沒設定手機條碼。設好之後結帳時秀這裡，發票就會進載具，月底一次匯進來。</p><div class="sheet-actions"><button class="btn" id="go-settings">去設定</button></div>`,
    );
    $('#go-settings')?.addEventListener('click', openSettings);
  };
  const saved = store.get('mr-carrier', '');
  if (saved) show(saved);
  else openSheet('載具條碼', '<p><span class="skeleton"></span></p>');
  try {
    const code = (await api('/api/settings')).settings.carrier_barcode;
    store.set('mr-carrier', code);
    if ($('#sheet').hidden) return; // 等的時候已經關掉了
    if (code !== saved || !saved) show(code);
  } catch (err) {
    if (!saved) openSheet('載具條碼', `<p>${esc(friendlyError(err))}</p>`);
  }
}

/* ===== 統一發票對獎 ===== */
async function showLottery() {
  openSheet('發票對獎', '<p class="sub">跟財政部拿開獎號碼<br /><span class="skeleton"></span></p>');
  try {
    const data = await api('/api/lottery', { timeout: 30_000 });
    openSheet(
      '發票對獎',
      `${data.results
        .map(
          (r) => `<section class="lottery"><h2>${esc(r.label)}</h2>
            <p class="hint-box say">${esc(plain(r.message))}</p>
            <dl class="lottery-nums"><dt>特別獎</dt><dd>${esc(r.numbers.special)}</dd><dt>特獎</dt><dd>${esc(r.numbers.grand)}</dd><dt>頭獎</dt><dd>${r.numbers.first.map(esc).join('　')}</dd></dl></section>`,
        )
        .join('')}<p class="sub">對的是掃描和匯入時存下的發票號碼。雲端發票專屬獎是另外抽的，以財政部通知為準。</p>`,
    );
  } catch (err) {
    openSheet('發票對獎', `<p>${esc(friendlyError(err))}</p>`);
  }
}

/* ===== 搜尋 ===== */
{
  const panel = $('#search-panel');
  const box = $('#search-input');
  const out = $('#search-results');
  let timer = null;
  let seq = 0;
  const group = (title, rows) => (rows.length ? `<div class="day-head"><b>${title}</b></div><div class="rows">${rows.join('')}</div>` : '');

  const runSearch = async () => {
    const q = box.value.trim();
    const mine = ++seq;
    if (!q) return (out.innerHTML = '');
    try {
      const d = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (mine !== seq) return; // 已經打了更新的字，這份結果過時了
      out.innerHTML =
        group(`支出 ${d.expenses.length} 筆，共 ${money(sum(d.expenses))}`, d.expenses.map((e) => spendRow(e, { day: true }))) +
          group(`待辦 ${d.tasks.length} 件`, d.tasks.map((t) => taskRow({ status: 'todo', ...t }))) +
          group(
            `筆記 ${d.notes.length} 則`,
            d.notes.map((n) => {
              noteById.set(n.id, n);
              const text = n.content.replace(URL_RE, '').trim() || linkHost(n.content);
              return `<button class="row" data-note="${esc(n.id)}">${plainTile('doc')}<span class="grow"><span class="title clamp2">${esc(text)}</span><span class="sub">${esc(whenText(n.created_at))}</span></span></button>`;
            }),
          ) || `<p class="sub" style="margin-top:12px">找不到「${esc(q)}」。</p>`;
    } catch (err) {
      out.innerHTML = `<p class="sub" style="margin-top:12px">${esc(friendlyError(err))}</p>`;
    }
  };

  $('#search-btn').addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    if (!panel.hidden) return box.focus();
    box.value = '';
    out.innerHTML = '';
  });
  box.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(runSearch, 250);
  });
}
/** 只有網址的筆記：列表上秀網域就好（網址裡可能有金鑰） */
function linkHost(content) {
  try {
    return new URL(content.match(URL_RE)?.[0] ?? '').hostname.replace(/^www\./, '');
  } catch {
    return '筆記';
  }
}

/* ===== 底部選單 ===== */
function goCapture() {
  if (currentTab !== 'overview') switchTab('overview');
  window.scrollTo(0, 0);
  leavePick();
  input.focus(); // 要在點擊當下就聚焦，iPhone 才會跳出鍵盤
}
$('#dock-add').addEventListener('click', goCapture);
/* 手機鍵盤彈出來時收起選單，不然會浮在鍵盤上面擋住內容 */
const isTyping = (el) => el instanceof HTMLElement && el.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"])');
document.addEventListener('focusin', (e) => document.body.classList.toggle('typing', isTyping(e.target)));
document.addEventListener('focusout', () => document.body.classList.remove('typing'));

/* ===== 啟動 ===== */
// updateViaCache:'none' → SW 本身永不從 HTTP 快取取得；每次載入主動檢查更新
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update())
    .catch(() => {});
}
paintPicks(store.get('mr-cache:/api/overview', null)?.picks);
renderers.overview();
refreshMemory();
flush(); // 上次沒送出去的，現在補送
