// 170-3 原版缺陷复现：附件 dist/app.js 的两处问题。
//   1) DOM 膨胀：冷开即建 480 个物件行，切库位只加 hidden 不销毁，峰值 480（>80，含隐藏行）；
//   2) 认领竞态：在途旧清单回传后 claimed.clear() 覆盖本地新认领，A001 被错误实收并写入接收簿。
// 用法: node tools/repro-expiry-original.mjs [原始dist目录] [fixture lab.py 路径]
// 产出: verification/expiry-original.har + verification/expiry-original.json
import path from 'node:path';
import fs from 'node:fs';
import {
  loadPlaywright, startServer, attachRequestLog, newHarContext, repoRoot,
} from './common.mjs';

const DIST = process.argv[2] || '/tmp/fixture/dist';
const LAB = process.argv[3] || '/tmp/fixture/lab.py';
const PY = process.env.PYTHON || '/opt/python-3.12/bin/python3';
const OUT = path.join(repoRoot(), 'verification');
fs.mkdirSync(OUT, { recursive: true });

const { chromium } = await loadPlaywright();
const server = await startServer(PY, [LAB, DIST], path.dirname(LAB));
console.log('original expiry site at', server.url);

const browser = await chromium.launch();
const context = await newHarContext(browser, path.join(OUT, 'expiry-original.har'));
const page = await context.newPage();
attachRequestLog(page, []);

await page.goto(server.url + '/', { waitUntil: 'load' });
await page.waitForFunction(() => document.querySelector('#items [data-item]'));

const countAll = () => page.$$eval('#items [data-item]', (ns) => ns.length);
const countHidden = () => page.$$eval('#items [data-item][hidden]', (ns) => ns.length);
const rowText = (id) => page.textContent(`#items [data-item="${id}"]`);

// ---- 缺陷 1：DOM 物件行规模 ----
const coldRows = await countAll();
const coldHidden = await countHidden();
await page.selectOption('#station', '2');
await page.waitForTimeout(50);
const station2Rows = await countAll();
const station2Hidden = await countHidden();
await page.fill('#lookup', 'A480');
await page.click('#scan');
await page.waitForTimeout(50);
const afterScanRows = await countAll();
const afterScanHidden = await countHidden();
const domPeak = Math.max(coldRows, station2Rows, afterScanRows);

// ---- 缺陷 2：认领被在途旧清单覆盖 ----
await page.fill('#lookup', 'A001');
await page.click('#scan');
const beforeClaim = await rowText('A001');
await page.click('#refresh');                       // /dispatch.json 有 400ms 延迟，先进入在途
await page.waitForTimeout(120);
await page.click('#claim');                         // 响应落地前收到 A001 新认领
const claimImmediately = await rowText('A001');
await page.waitForResponse((r) => r.url().includes('dispatch.json'));
await page.waitForTimeout(50);
const afterStaleManifest = await rowText('A001');   // 原版 claimed.clear() 后认领被撤销
await page.click('#receive');
await page.waitForTimeout(50);
const recordText = await page.textContent('#record');
const outputText = await page.textContent('output');

await context.close();
await browser.close();
server.proc.kill('SIGTERM');

const report = {
  site: server.url,
  scenario: '附件原版到期交接：DOM 行峰值与认领竞态复现',
  domBloat: {
    coldOpenRows: coldRows,
    coldOpenHiddenRows: coldHidden,
    afterSwitchStation2: { total: station2Rows, hidden: station2Hidden },
    afterScanA480: { total: afterScanRows, hidden: afterScanHidden },
    domPeakRows: domPeak,
    budget: 80,
    exceedsBudget: domPeak > 80,
  },
  claimRace: {
    beforeClaim,
    claimImmediately,
    afterStaleManifestArrived: afterStaleManifest,
    outputAfterReceive: outputText,
    recordBook: recordText,
    receiptGenerated: recordText.includes('A001'),
  },
  conclusion: '原版冷开即建 480 个物件行（切库位仅 hidden 隐藏，峰值仍 480 > 80）；'
    + '刷新清单的 claimed.clear() 会让在途旧清单覆盖本地新认领，A001 被错误实收并写入接收簿。',
};
fs.writeFileSync(path.join(OUT, 'expiry-original.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log('HAR ->', path.join(OUT, 'expiry-original.har'));
