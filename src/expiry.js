// 到期实物交接接收台：库位窗口化渲染，任何时刻 DOM 中只保留当前库位当前页的物件行。
// 8 个库位 × 每库位 60 件，每页 20 行（每库位 3 页），DOM 物件行峰值恒为 20（≤80）；
// 切库位、翻页、扫码定位都是替换同一批行，不累积、不靠 hidden 隐藏另外 460 行。
const app = document.querySelector('#app');

// 与柜台页一致的本地角色门控：游客会话不加载交接核心、不建物件行。
if (sessionStorage.getItem('user') !== 'clerk') {
  app.textContent = '此页面需要柜台身份';
} else {
  const core = await import('/expiry-core.js');
  bootDesk(app, core);
}

async function bootDesk(app, { SOURCE, ExpiryDesk, rowOf, stationIds }) {
const PAGE_SIZE = 20;                                   // 每页物件行数（DOM 行数上限）
const PAGES_PER_STATION = 60 / PAGE_SIZE;               // 每库位 3 页

app.innerHTML = '<h1>到期实物交接</h1>'
  + '<label>库位 <select id=station></select></label>'
  + '<label>扫描件号 <input id=lookup></label><button id=scan>核对</button>'
  + '<button id=refresh>刷新交接清单</button><button id=claim>收到认领</button>'
  + '<button id=receive>确认实收</button>'
  + '<output></output><p id=sync></p><p id=total></p>'
  + '<section id=rows></section>'
  + '<div id=pager><button id=prev>上一页</button><span id=pageinfo></span><button id=next>下一页</button></div>'
  + '<aside id=record><b>接收簿</b></aside>';

const stationSel = app.querySelector('#station');
const lookup = app.querySelector('#lookup');
const rowsBox = app.querySelector('#rows');
const output = app.querySelector('output');
const sync = app.querySelector('#sync');
const total = app.querySelector('#total');
const pageInfo = app.querySelector('#pageinfo');
const recordBox = app.querySelector('#record');

stationSel.innerHTML = Array.from({ length: 8 }, (_, i) => `<option>${i + 1}</option>`).join('');

const desk = new ExpiryDesk();
let activeStation = '1';
let page = 1;
let selectedId = null;

const idsOfPage = (station, p) => stationIds(station).slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE);
const pageOfShelf = (shelfIndex) => Math.floor((shelfIndex - 1) / PAGE_SIZE) + 1;

function chooseStation(value) {
  activeStation = String(value);
  stationSel.value = activeStation;
  page = 1;
  selectedId = null;
}

function selectRow(id) {
  selectedId = id;
  output.textContent = `${id} · ${desk.state(id)}`;
  renderRows();
}

// 只渲染当前库位当前页的 20 行；切库位/翻页/扫码都是整批替换，DOM 不保留其他库位的行。
function renderRows() {
  rowsBox.replaceChildren(...idsOfPage(activeStation, page).map((id) => {
    const btn = document.createElement('button');
    btn.dataset.item = id;
    btn.textContent = `${id} · ${desk.state(id)}`;
    if (id === selectedId) btn.classList.add('selected');
    btn.onclick = () => selectRow(id);
    return btn;
  }));
  const start = (page - 1) * PAGE_SIZE + 1;
  const end = page * PAGE_SIZE;
  pageInfo.textContent = `库位 ${activeStation} · 货架顺序 ${start}–${end}/60（第 ${page}/${PAGES_PER_STATION} 页）`;
  app.querySelector('#prev').disabled = page <= 1;
  app.querySelector('#next').disabled = page >= PAGES_PER_STATION;
  total.textContent = `清单 ${SOURCE.length} 件 · 本库位 60 件 · 当前 DOM 物件行 ${rowsBox.children.length} 行`;
}

function renderRecord() {
  recordBox.replaceChildren();
  const title = document.createElement('b');
  title.textContent = '接收簿';
  recordBox.append(title);
  for (const r of desk.record()) {
    const line = document.createElement('p');
    line.dataset.receipt = r.id;
    line.textContent = `${r.id} 收讫 · ${r.at}`;
    recordBox.append(line);
  }
}

function render() {
  renderRows();
  renderRecord();
  if (selectedId) output.textContent = `${selectedId} · ${desk.state(selectedId)}`;
}

stationSel.onchange = () => { chooseStation(stationSel.value); render(); };
app.querySelector('#prev').onclick = () => { if (page > 1) { page -= 1; renderRows(); } };
app.querySelector('#next').onclick = () => { if (page < PAGES_PER_STATION) { page += 1; renderRows(); } };

function scan() {
  const id = lookup.value.trim();
  const row = rowOf(id);
  if (!row) { selectedId = null; output.textContent = '无此物件'; return; }
  chooseStation(row.station);                         // 扫码自动切到物件所在库位
  page = pageOfShelf(row.shelfIndex);                 // 翻到包含该件的那一页
  selectRow(row.id);
}
app.querySelector('#scan').onclick = scan;
lookup.onkeydown = (e) => { if (e.key === 'Enter') scan(); };

app.querySelector('#refresh').onclick = async () => {
  sync.textContent = '清单刷新中';
  try {
    const snapshot = await (await fetch('/dispatch.json')).json();
    const merged = desk.mergeManifest(snapshot);      // 版本化合并：旧清单不覆盖本地新认领
    sync.textContent = `${snapshot.label}（rev=${merged.rev}${merged.stale ? '，在途旧清单仅补缺' : ''}）`;
  } catch (err) {
    sync.textContent = '清单刷新失败：' + err.message;
  }
  render();
};

app.querySelector('#claim').onclick = () => {
  desk.addLocalClaim('A001');
  output.textContent = 'A001 · 认领待核';
  render();
};

app.querySelector('#receive').onclick = () => {
  if (!selectedId) { output.textContent = '请先扫描或点选物件'; return; }
  const r = desk.receive(selectedId);
  if (r.ok) {
    output.textContent = `${selectedId} · 已实收`;
  } else if (r.reason === 'claimed') {
    output.textContent = `${selectedId} · 认领待核`;  // 阻止实收，接收簿不增加任何记录
  } else if (r.reason === 'duplicate') {
    output.textContent = `${selectedId} · 已实收（重复操作，已忽略）`;
  }
  render();
};

render();

// 供浏览器验证脚本读取的内部句柄。
window.__desk = {
  desk,
  PAGE_SIZE,
  rowCount: () => rowsBox.querySelectorAll('[data-item]').length,
  state: (id) => desk.state(id),
};
}
