// expiry-core 领域逻辑单元测试（Node 直跑，无需浏览器；用内存桩代替 sessionStorage）。
// 用法: node tools/test-expiry-core.mjs；任一断言失败退出码非零。
const storage = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  clear: () => storage.clear(),
};
const { ExpiryDesk, SOURCE, stationIds, rowOf } = await import('../src/expiry-core.js');

let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed += 1;
};

check('初始清单 480 件、8 库位各 60 件', SOURCE.length === 480
  && Array.from({ length: 8 }, (_, i) => stationIds(String(i + 1)).length).every((n) => n === 60));
check('编号与库位沿用现有规则（A001→库位1，A480→库位8，A083→库位2）',
  rowOf('A001').station === '1' && rowOf('A480').station === '8' && rowOf('A083').station === '2');
check('2 号库位货架顺序 A061..A120',
  JSON.stringify(stationIds('2').slice(0, 3)) === JSON.stringify(['A061', 'A062', 'A063'])
  && stationIds('2')[59] === 'A120');

// 远端新版本清单带来 A010 的认领
let desk = new ExpiryDesk();
let r = desk.mergeManifest({ rev: 1, claimed: ['A010'], label: 'R1' });
check('R1 清单合并后 A010 认领待核', desk.state('A010') === '认领待核' && r.stale === false);
check('A001 默认待接收', desk.state('A001') === '待接收');

// 本地新认领 A001（rev 前进到 2），在途旧清单（rev=1，空认领）后到
check('本地新认领生效', desk.addLocalClaim('A001') && desk.state('A001') === '认领待核');
r = desk.mergeManifest({ rev: 1, claimed: [], label: 'R1 旧清单' });
check('在途旧清单不撤销本地新认领（竞态防护）', desk.state('A001') === '认领待核' && r.stale === true);
check('旧清单到达后认领待核仍阻止实收', desk.receive('A001').reason === 'claimed');
check('被阻止的实收不写入接收簿', desk.record().length === 0);

// 旧清单若带有本地未知认领，只能补缺、不能影响 A001/A010
r = desk.mergeManifest({ rev: 1, claimed: ['A020'], label: 'R1 旧清单补发' });
check('旧清单仅补入本地未知认领 A020', desk.state('A020') === '认领待核'
  && desk.state('A001') === '认领待核' && desk.state('A010') === '认领待核');

// 正常实收：只追加一条，重复实收幂等
check('未认领件可实收', desk.receive('A002').ok === true && desk.state('A002') === '已实收');
check('接收簿只追加一条 A002', JSON.stringify(desk.record().map((x) => x.id)) === JSON.stringify(['A002']));
check('重复实收被忽略', desk.receive('A002').reason === 'duplicate' && desk.record().length === 1);
check('已实收件优先级高于后续认领事实', (desk.addLocalClaim('A002'), desk.state('A002') === '已实收'));

// 持久化：新实例从 sessionStorage 恢复，事实不丢失
const desk2 = new ExpiryDesk();
check('刷新后状态与接收簿保持', desk2.state('A001') === '认领待核'
  && desk2.state('A002') === '已实收' && desk2.record().length === 1 && desk2.rev >= 2);
check('未知件号被拒绝', desk2.receive('A999').reason === 'unknown' && !desk2.addLocalClaim('X1'));

console.log(failed ? `\n${failed} 项失败` : '\n expiry-core 单元测试全部通过');
process.exitCode = failed ? 1 : 0;
