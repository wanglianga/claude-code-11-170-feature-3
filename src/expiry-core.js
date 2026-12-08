// 到期实物交接领域核心：480 件普通失物的到期接收台逻辑（与界面无关，可独立验证）。
// 沿用现有物件编号（A001-A480）、保管地点（8 个库位，每库位 60 件）与取得记录。
//
// 事实分两类且互不覆盖：
//   1) 认领事实：远端清单按版本号（rev）合并；本地新认领始终高于任何在途旧清单，
//      旧清单后到只能补入清单自带、且本地尚不知道的认领，不能撤销本地已知认领。
//   2) 实收事实：接收簿只追加；已被认领（认领待核）的物件禁止实收，不产生任何记录。
// 状态优先级：已实收 > 认领待核 > 待接收。
const TOTAL = 480;
const PER_STATION = 60;
const STATION_COUNT = 8;
const STORE_KEY = 'expiry-desk-v1';

// 初始清单：编号、库位与取得记录在整个会话内固定（同一份初始清单可反复冷开复验）。
export const SOURCE = Array.from({ length: TOTAL }, (_, i) => {
  const seq = i + 1;
  const id = 'A' + String(seq).padStart(3, '0');
  return {
    id,
    station: String(Math.floor(i / PER_STATION) + 1),
    shelfIndex: (i % PER_STATION) + 1,                 // 库位内货架顺序，1..60
    acquiredAt: `2026-09-${String((i % 28) + 1).padStart(2, '0')} 取得登记`,
  };
});

const byId = new Map(SOURCE.map((r) => [r.id, r]));

export function rowOf(id) { return byId.get(id) || null; }
export function stationOf(id) { return byId.get(id)?.station || null; }
export function stationIds(station) {
  return SOURCE.filter((r) => r.station === String(station)).map((r) => r.id);
}

// 持久化形态：{ rev, claims: {id: 事实}, receipts: [{id, at}] }
function load() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') return saved;
  } catch { /* 损坏的本地记录按空态起步 */ }
  return { rev: 0, claims: {}, receipts: [] };
}

export class ExpiryDesk {
  constructor() {
    const saved = load();
    this.rev = saved.rev || 0;
    this.claims = new Map(Object.entries(saved.claims || {}));
    this.receipts = Array.isArray(saved.receipts) ? saved.receipts : [];
    this._received = new Set(this.receipts.map((r) => r.id));
  }

  persist() {
    sessionStorage.setItem(STORE_KEY, JSON.stringify({
      rev: this.rev,
      claims: Object.fromEntries(this.claims),
      receipts: this.receipts,
    }));
  }

  // 远端清单回传：按版本合并。rev 不高于本地版本时视为在途旧清单，
  // 仅补入本地未知的认领事实，绝不清除本地已有的新认领。
  mergeManifest(manifest) {
    const incomingRev = Number(manifest?.rev || 0);
    const incomingClaimed = Array.isArray(manifest?.claimed) ? manifest.claimed : [];
    const stale = incomingRev <= this.rev;
    for (const id of incomingClaimed) {
      if (!byId.has(id)) continue;
      if (!this.claims.has(id)) {
        this.claims.set(id, { source: stale ? 'stale-manifest' : 'manifest', rev: incomingRev });
      }
    }
    this.rev = Math.max(this.rev, incomingRev);
    this.persist();
    return { rev: this.rev, stale, claimed: [...incomingClaimed] };
  }

  // 本地收到新认领（题面“收到认领”按钮）：即时生效，版本号前进一步，
  // 此后任何在途旧清单都不能把它撤销。
  addLocalClaim(id) {
    if (!byId.has(id)) return false;
    this.rev += 1;
    this.claims.set(id, { source: 'local', rev: this.rev });
    this.persist();
    return true;
  }

  state(id) {
    if (this._received.has(id)) return '已实收';
    if (this.claims.has(id)) return '认领待核';
    return '待接收';
  }

  isClaimed(id) { return this.claims.has(id); }
  isReceived(id) { return this._received.has(id); }

  // 确认实收：认领待核直接阻止且不留任何记录；重复实收幂等处理（不重复追加）。
  // 返回 { ok, reason }，由界面决定提示文案。
  receive(id, at) {
    if (!byId.has(id)) return { ok: false, reason: 'unknown' };
    if (this.claims.has(id)) return { ok: false, reason: 'claimed' };
    if (this._received.has(id)) return { ok: false, reason: 'duplicate' };
    this.receipts.push({ id, at: at || new Date().toISOString() });
    this._received.add(id);
    this.persist();
    return { ok: true, reason: 'received' };
  }

  // 接收簿（只追加的收讫记录）。
  record() { return this.receipts.map((r) => ({ ...r })); }
}
