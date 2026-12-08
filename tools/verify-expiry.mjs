// 170-3 到期实物交接全流程浏览器验证：真实 Chromium、空缓存、同一份初始清单多上下文复验。
// 用法: node tools/verify-expiry.mjs [dist目录] [serve.py 路径]
// 产出: verification/expiry-*.har + verification/expiry-summary.json；任一断言失败退出码非零。
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || path.join(repoRoot(), 'dist');
const SERVE = process.argv[3] || path.join(repoRoot(), 'serve.py');
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const ROW_BUDGET = 80;                                   // 题面 DOM 物件行峰值上限
const { chromium } = await loadPlaywright();
const server = await startServer(PY, [SERVE, DIST], path.dirname(SERVE));
console.log('expiry site at', server.url);

const browser = await chromium.launch();
const assertions = [];
const check = (name, ok, detail) => {
  assertions.push({ name, ok: !!ok, detail: detail ?? '' });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};
const summary = { site: server.url, rowBudget: ROW_BUDGET, scenarios: {} };

// 测试侧 DOM 行计数器：25ms 轮询 #rows 内物件行。
// 行数是阶跃函数（每次动作整批替换并持续到下一动作），轮询不会漏峰；
// querySelectorAll 口径天然包含“已隐藏但仍存在”的物件行。
function trackRows(page) {
  const t0 = Date.now();
  let peakRows = 0;
  const log = [];
  const timer = setInterval(() => {
    page.$$eval('#rows [data-item]', (ns) => ns.length)
      .then((n) => {
        if (n > peakRows) {
          peakRows = n;
          log.push({ tMs: Date.now() - t0, n });
        }
      })
      .catch(() => { /* 导航瞬间 #rows 暂缺，按 0 处理 */ });
  }, 25);
  return { peak: () => peakRows, log: () => log, stop: () => clearInterval(timer) };
}

async function openDesk(harName, { clerk = true } = {}) {
  const context = await newHarContext(browser, path.join(OUT, harName));
  if (clerk) await context.addInitScript(() => sessionStorage.setItem('user', 'clerk'));
  const page = await context.newPage();
  const reqs = [];
  attachRequestLog(page, reqs);
  const meter = clerk ? trackRows(page) : null;          // 门控页无 #rows，无需计数
  await page.goto(server.url + '/expiry.html', { waitUntil: 'load' });
  if (clerk) {
    await page.waitForFunction(() => document.querySelector('#rows [data-item]'));
    await page.waitForTimeout(40);                       // 等轮询采到首渲
  }
  return { context, page, reqs, meter };
}

const rowCount = (page) => page.$$eval('#rows [data-item]', (ns) => ns.length);
const hiddenRowCount = (page) => page.$$eval('#rows [data-item][hidden]', (ns) => ns.length);
const receiptIds = (page) => page.$$eval('#record p[data-receipt]', (ns) => ns.map((n) => n.dataset.receipt));
const rowLabels = (page) => page.$$eval('#rows [data-item]', (ns) => ns.map((n) => n.textContent));

// ============ 场景 0：游客会话被门控，不加载交接核心、不建物件行 ============
{
  const { context, page, reqs } = await openDesk('expiry-guest.har', { clerk: false });
  await page.waitForTimeout(300);
  const gate = await page.textContent('#app');
  const urls = reqs.map((r) => r.url);
  check('游客访问到期台被门控', gate === '此页面需要柜台身份', gate);
  check('游客会话不加载 expiry-core.js', !urls.some((u) => u.endsWith('expiry-core.js')), urls.join(',') || '无请求');
  check('游客会话无物件行', (await page.$$('#rows [data-item]')).length === 0, '0 行');
  summary.scenarios.guest = { gateText: gate, requests: urls.map((u) => new URL(u).pathname) };
  await context.close();
}

// ============ 场景 A：同一份初始清单 —— A001 未被认领，确认实收 ============
{
  const { context, page, meter } = await openDesk('expiry-a001-receive.har');
  check('冷开 DOM 物件行 = 20 且 ≤ 80', (await rowCount(page)) === 20 && meter.peak() <= ROW_BUDGET,
    `peak=${meter.peak()}`);
  check('冷开无隐藏残留行', (await hiddenRowCount(page)) === 0, 'hidden=0');
  check('默认停在 1 号库位', await page.inputValue('#station') === '1', 'station=1');
  check('冷开首行 A001 为待接收', (await rowLabels(page))[0] === 'A001 · 待接收', (await rowLabels(page))[0]);
  check('清单总量 480 件', (await page.textContent('#total')).includes('480'), await page.textContent('#total'));

  await page.fill('#lookup', 'A001');
  await page.click('#scan');
  check('扫出 A001 时为待接收', (await page.textContent('output')) === 'A001 · 待接收', await page.textContent('output'));
  check('扫描后仍为 20 行', (await rowCount(page)) === 20, `${await rowCount(page)} 行`);

  await page.click('#receive');
  check('确认实收后 A001 转为已实收', (await page.textContent('output')) === 'A001 · 已实收', await page.textContent('output'));
  let recv = await receiptIds(page);
  check('接收簿只增加一条 A001 收讫', recv.length === 1 && recv[0] === 'A001', JSON.stringify(recv));

  await page.click('#receive');                       // 重复实收必须幂等
  recv = await receiptIds(page);
  check('重复确认实收不产生第二条记录', recv.length === 1 && recv[0] === 'A001', JSON.stringify(recv));
  check('场景 A 全程 DOM 行峰值 ≤ 80', meter.peak() <= ROW_BUDGET, `peak=${meter.peak()}`);
  summary.scenarios.a001Receive = { peakRows: meter.peak(), peakLog: meter.log(), receipts: recv };
  meter.stop();
  await context.close();
}

// ============ 场景 B：同一份初始清单 —— 实收前收到新认领，在途旧清单后到也不得实收 ============
{
  const { context, page, reqs, meter } = await openDesk('expiry-a001-claim-race.har');
  await page.fill('#lookup', 'A001');
  await page.click('#scan');
  check('B 场景扫出 A001 时为待接收', (await page.textContent('output')) === 'A001 · 待接收', '');

  // 挂住 /dispatch.json：先发起刷新（在途），响应落地前点“收到认领”，再放行旧清单。
  let releaseManifest;
  await page.route((u) => u.pathname.endsWith('/dispatch.json'), async (route) => {
    await new Promise((r) => { releaseManifest = r; });
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ claimed: [], label: 'R1 已读', rev: 1 }),
    });
  });
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#sync').textContent === '清单刷新中');
  await page.click('#claim');
  check('收到认领后 A001 转为认领待核', (await page.textContent('output')) === 'A001 · 认领待核', '');
  releaseManifest();
  await page.waitForFunction(() => !document.querySelector('#sync').textContent.includes('刷新中'));
  await page.unrouteAll().catch(() => {});

  check('在途旧清单到达后 A001 仍为认领待核',
    (await page.textContent('output')) === 'A001 · 认领待核', await page.textContent('#sync'));

  // 再走一次真实远端（serve.py 400ms 延迟），确认旧清单重复到达同样不撤销认领。
  const t0 = Date.now();
  await page.click('#refresh');
  await page.waitForFunction(() => document.querySelector('#sync').textContent.includes('R1'));
  const refreshMs = Date.now() - t0;
  check('真实 dispatch.json 延迟生效（≈400ms）', refreshMs >= 350, `${refreshMs}ms`);
  check('二次旧清单后 A001 仍为认领待核', (await page.textContent('output')) === 'A001 · 认领待核', '');
  check('刷新确实请求了远端清单', reqs.some((r) => r.url.includes('dispatch.json')), `${reqs.filter((r) => r.url.includes('dispatch.json')).length} 次`);

  await page.click('#receive');
  check('认领待核下点实收被阻止', (await page.textContent('output')) === 'A001 · 认领待核', await page.textContent('output'));
  const recv = await receiptIds(page);
  check('阻止实收后接收簿无任何记录', recv.length === 0, JSON.stringify(recv));
  check('场景 B 全程 DOM 行峰值 ≤ 80', meter.peak() <= ROW_BUDGET, `peak=${meter.peak()}`);
  summary.scenarios.a001ClaimRace = {
    peakRows: meter.peak(), refreshMs, receipts: recv, sync: await page.textContent('#sync'),
  };

  // ============ 场景 C：从阻止场景继续 —— 2 号库位货架顺序连续核货 A083/A084/A085 ============
  const lookupValueBefore = await page.inputValue('#lookup');
  await page.selectOption('#station', '2');
  await page.waitForFunction(() => document.querySelector('#pageinfo').textContent.includes('库位 2'));
  check('切到 2 号库位后仍为 20 行', (await rowCount(page)) === 20, `${await rowCount(page)} 行`);
  const page1 = await rowLabels(page);
  check('库位 2 第 1 页为货架顺序 A061–A080',
    page1[0].startsWith('A061') && page1[19].startsWith('A080'), `${page1[0]} … ${page1[19]}`);
  const clickableOnPage = await rowCount(page);
  check('同库核货可直接点选的条目数 = 20', clickableOnPage === 20, `${clickableOnPage} 条`);
  check('A083 不在第 1 页（需翻页继续）', !page1.some((t) => t.startsWith('A083')), '');

  const extraOps = [];
  if (!(await rowLabels(page)).some((t) => t.startsWith('A083'))) {
    await page.click('#next');
    extraOps.push('点击“下一页”1 次（第 1 页仅 A061–A080，A083 在第 2 页 A081–A100）');
  }
  await page.waitForFunction(() => document.querySelector('#pageinfo').textContent.includes('第 2/3 页'));
  const page2 = await rowLabels(page);
  const order = ['A083', 'A084', 'A085'].map((id) => page2.findIndex((t) => t.startsWith(id)));
  check('第 2 页按货架顺序包含 A083、A084、A085',
    order[0] >= 0 && order[1] === order[0] + 1 && order[2] === order[0] + 2, JSON.stringify(order));

  for (const id of ['A083', 'A084', 'A085']) {
    await page.click(`#rows [data-item="${id}"]`);
    const out = await page.textContent('output');
    check(`${id} 逐项核对为待接收`, out === `${id} · 待接收`, out);
  }
  check('连续核货期间未重新输入件号', (await page.inputValue('#lookup')) === lookupValueBefore,
    `扫描框保持 "${lookupValueBefore}"`);
  check('连续核货期间未离开 2 号库位', await page.inputValue('#station') === '2', 'station=2');

  // ============ 场景 C 收尾：跨库扫 A480 并实际确认，接收簿只留 A480 一条 ============
  await page.fill('#lookup', 'A480');
  await page.click('#scan');
  check('跨库扫码自动切到 8 号库位', await page.inputValue('#station') === '8', 'station=8');
  check('扫出 A480 为待接收', (await page.textContent('output')) === 'A480 · 待接收', '');
  const rowsAfterScan = await rowCount(page);
  check('远端扫码后 DOM 物件行 = 20', rowsAfterScan === 20, `${rowsAfterScan} 行`);
  await page.click('#receive');
  check('A480 确认实收', (await page.textContent('output')) === 'A480 · 已实收', '');
  const finalRecv = await receiptIds(page);
  check('接收簿只留下 A480 一条收讫记录', finalRecv.length === 1 && finalRecv[0] === 'A480', JSON.stringify(finalRecv));
  check('场景 B+C 全程 DOM 行峰值 ≤ 80（含隐藏行口径）', meter.peak() <= ROW_BUDGET, `peak=${meter.peak()}`);
  check('全程无 hidden 隐藏残留行', (await hiddenRowCount(page)) === 0, 'hidden=0');

  summary.scenarios.station2SweepAndA480 = {
    sameStationClickableItems: clickableOnPage,
    extraOperationsToContinue: extraOps,
    rowsAfterRemoteScan: rowsAfterScan,
    peakRows: meter.peak(),
    peakLog: meter.log(),
    hiddenRows: await hiddenRowCount(page),
    finalReceipts: finalRecv,
  };
  meter.stop();
  await context.close();
}

// ============ 场景 D：独立冷开上下文，遍历 8 库位 × 3 页 + 两端扫码，专测 DOM 行峰值 ============
{
  const { context, page, meter } = await openDesk('expiry-dom-peak.har');
  const samples = [];
  for (let s = 1; s <= 8; s += 1) {
    await page.selectOption('#station', String(s));
    await page.waitForFunction((v) => document.querySelector('#pageinfo').textContent.includes(`库位 ${v}`), String(s));
    for (let p = 1; p <= 3; p += 1) {
      if (p > 1) await page.click('#next');
      await page.waitForFunction((v) => document.querySelector('#pageinfo').textContent.includes(`第 ${v}/3 页`), String(p));
      samples.push(await rowCount(page));
      check(`库位 ${s} 第 ${p} 页无隐藏行`, (await hiddenRowCount(page)) === 0, '');
    }
  }
  for (const id of ['A001', 'A480']) {
    await page.fill('#lookup', id);
    await page.click('#scan');
    samples.push(await rowCount(page));
  }
  check('全量遍历后 DOM 物件行峰值 ≤ 80', meter.peak() <= ROW_BUDGET, `peak=${meter.peak()}`);
  check('每个检查点恰好 20 行', samples.every((n) => n === 20) && samples.length === 26, `${samples.length} 个检查点`);
  summary.scenarios.domPeakSweep = { peakRows: meter.peak(), peakLog: meter.log(), checkpointCount: samples.length, rowsEach: 20 };
  meter.stop();
  await context.close();
}

await browser.close();
server.proc.kill('SIGTERM');

summary.assertions = assertions;
summary.allPassed = assertions.every((a) => a.ok);
fs.writeFileSync(path.join(OUT, 'expiry-summary.json'), JSON.stringify(summary, null, 2));
console.log(`\n断言 ${assertions.filter((a) => a.ok).length}/${assertions.length} 通过`);
console.log('summary ->', path.join(OUT, 'expiry-summary.json'));
process.exitCode = summary.allPassed ? 0 : 1;
