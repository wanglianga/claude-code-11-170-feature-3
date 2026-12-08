# 异常请求出自哪次导航 —— 浏览器记录分析

## 结论

异常请求（柜台指引资产 `handover.js`、`inventory.js`）出现在**第一次导航：公众公告页 `GET /`**。
公众只是打开公告查询编号，浏览器却在该次导航内随 `public.js` 一并拉取了约 255.5 KiB 的柜台资源。

## 证据（original-release.har / original-release.json）

记录方式：真实 Chromium 159（Playwright 1.65），全新上下文（空缓存），附件 `lab.py` 为附件 `dist` 提供服务
（`Cache-Control: no-store`，`handover.js`/`inventory.js` 各 220ms 延迟）。同一会话两次导航：

| 序 | 导航 | 该次导航内出现的请求 |
| --- | --- | --- |
| 1 | `GET /`（公众公告，查询 LF-014） | `/`、`/public.js`、**`/handover.js`（128,818 B）**、**`/inventory.js`（130,618 B）** |
| 2 | `GET /clerk.html`（游客会话） | `/clerk.html`、`/clerk.js`、`/handover.js`、`/inventory.js`（再次拉取） |

- HAR `log.pages` 记录页面（标签页）及其导航时间线，`entries[].startedDateTime` 与
  `original-release.json` 的 `requestOrder`（按导航边界标注）共同把每个请求归属到具体导航。
- 导航 1 的脚本合计 **261,682 B（255.5 KiB）**，其中 99% 是柜台指引数据。
- 导航 2 即便是不具备柜台身份的游客会话（页面显示“此页面需要柜台身份”），柜台指引仍被下载到公众会话。

## 根因

附件 `dist` 中 `public.js` 与 `clerk.js` 是**同一个文件**（SHA-256 相同：
`22b04c06…f125b5464`），文件首行静态导入了柜台数据：

```js
import{instructions as H}from'/handover.js';import{instructions as I}from'/inventory.js';
```

因此无论公众入口（`index.html → public.js`）还是柜台入口（`clerk.html → clerk.js`），
浏览器都必须在执行前取回整棵静态模块图——柜台指引在第一次（公众）导航即落地。

## 修订后对照（revised-*.har）

| 场景（HAR） | 该会话实际脚本请求 | 压缩后脚本字节 |
| --- | --- | --- |
| 公众查 LF-014（revised-public.har，导航1） | `public.js` | **704 B ≤ 28 KiB** |
| 公众点柜台入口/直访（revised-public.har 导航2、revised-public-direct-clerk.har） | `clerk.js`（门控，无柜台资产） | — |
| 柜台只移交（revised-clerk-transfer.har） | `clerk.js → staff-core.js → handover.js` | 7,797 B（7.61 KiB） |
| 柜台移交+查历史（revised-clerk-transfer-history.har） | 上述 + 点击后 `inventory.js` | 点击到指引可读 257 ms |

修订要点：`public.js` 不再静态导入任何柜台资产；`clerk.js` 先过本地角色门控再动态
`import('/staff-core.js')`；`handover.js` / `inventory.js` 仅在柜台员点击对应按钮时动态导入。
同一套资产（冻结文件 SHA-256 与附件一致）、同一份 `lab.json` 延迟配置。

---

# 170-3 到期实物交接：原版两处缺陷与修订对照

## 缺陷 1：DOM 物件行膨胀（expiry-original.har / expiry-original.json）

附件 `dist/app.js` 冷开即对全部 480 件各建一个 `<button>` 物件行，切库位只切换 `hidden`
属性、不销毁行。真实 Chromium 实测（`querySelectorAll('#items [data-item]')`，含隐藏行）：

| 时机 | DOM 物件行总数 | 其中 hidden |
| --- | --- | --- |
| Chromium 冷开 | **480** | 420 |
| 切到 2 号库位 | 480 | 420 |
| 跨库扫 A480 后 | 480 | 420 |

峰值 480 > 题面预算 80（隐藏行同样计入）。根因是 `render()` 对 `source` 全量 `map` 建行，
`visible()` 直接返回全量数组，库位过滤仅靠 `item.hidden`。

## 缺陷 2：在途旧清单覆盖本地新认领（同一 HAR）

附件“刷新交接清单”的处理是 `claimed.clear()` 后用响应体重建集合，没有版本概念。
实测时序：点刷新（`/dispatch.json` 延迟 400ms，在途）→ 响应落地前点“收到认领”，
A001 立即变 `认领待核` → 旧清单（`claimed: []`）到达后 A001 被退回 `待接收` →
点“确认实收”成功，接收簿写入 A001。题面要求该场景**不得**生成实收记录。

## 修订方案与实测结果（expiry-*.har / expiry-summary.json，66 项断言全过）

1. **窗口化渲染**：每库位 60 件分 3 页、每页 20 行，切库位/翻页/扫码均 `replaceChildren`
   整批替换，DOM 不保留任何其他库位或其他页的行（hidden 行恒为 0）。25ms 轮询计数
   （阶跃行数不会漏采）实测冷开、切库位、连续核货、跨库扫码、8 库位×3 页全量遍历，
   DOM 物件行**峰值恒为 20 ≤ 80**，共 26 个检查点每个均为 20 行。
2. **版本化事实合并**（`expiry-core.js`）：认领事实带 `rev`，本地“收到认领”版本号前进；
   在途旧清单（rev 不高于本地）只补入本地未知认领，绝不撤销本地新认领。实测旧清单到达后
   A001 保持 `认领待核`，点实收被阻止且接收簿 0 条记录。
3. **接收簿只追加**：`receive()` 对认领态返回 `claimed` 不写入；重复实收返回 `duplicate`
   幂等忽略。A001 正常场景仅 1 条 A001 收讫；认领场景接续扫 A480 实收后，接收簿仅 1 条 A480。
4. **角色门控与按需加载**：`expiry.js` 先校验 `sessionStorage.user==='clerk'`，通过后才动态
   `import('/expiry-core.js')`；游客会话显示“此页面需要柜台身份”，不请求核心、不建物件行。

### 交付指标（同一份初始清单，2026-12-08 本容器真实 Chromium 159 实测）

- 同库核货过程中可直接点选的条目数：**20 条/页**（2 号库位第 1 页 A061–A080）。
- 继续核货所需的额外操作：**点击“下一页”1 次**——A083/A084/A085 位于第 2 页（A081–A100），
  期间不重新输入件号、不离开 2 号库位。
- 远端扫码（跨库扫 A480）后的 DOM 物件行数：**20 行**（自动切到 8 号库位对应页）。
- 全流程 DOM 物件行峰值：**20**（预算 80），隐藏残留行恒为 0。
