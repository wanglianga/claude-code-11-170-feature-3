# 多站失物招领与保管交还 · 修订版前端发布

公众公告 + 工作人员柜台 + **到期实物交接接收台（170-3 新增）** 的前端发布构建。
除上一批次修订（公众公告不再拉取柜台资源、拟移交不得当作已接收）外，本次新增 480 件普通
失物的到期实物交接，并解决附件参照实现的两处缺陷：**DOM 物件行膨胀（480 行，峰值超 80）**
与 **在途旧清单覆盖本地新认领（A001 被错误实收）**。

## 170-3 到期实物交接 · 新增点

1. **沿用现有编号/保管地点/取得记录**：480 件 `A001`–`A480`，8 个库位每库位 60 件
   （库位 k 为 A(60k−59)–A(60k)），每件带货架顺序与取得登记，清单在会话内固定、可冷开复验。
2. **窗口化渲染，DOM 物件行峰值恒为 20（预算 80）**：每库位 60 件分 3 页、每页 20 行；
   切库位、翻页、扫码定位都整批 `replaceChildren` 替换，不累积、不靠 `hidden` 隐藏另外 460 行
   （实测隐藏残留行恒为 0；计数口径包含已隐藏但仍存在的行）。
3. **认领事实版本化合并，杜绝在途旧清单覆盖**：本地“收到认领”使版本号前进；远端清单按
   `rev` 合并，旧清单只补入本地未知认领，绝不撤销本地新认领。认领待核下点“确认实收”被阻止，
   接收簿不增加任何记录。
4. **接收簿只追加**：正常确认实收追加一条收讫；重复实收幂等忽略。状态优先级
   已实收 > 认领待核 > 待接收。
5. **角色门控与按需加载**：`expiry.js` 先校验本地柜台角色，通过后才动态
   `import('/expiry-core.js')`；游客会话显示“此页面需要柜台身份”，不加载核心、不建物件行。

## 上一批次修订点（保持有效）

1. **公众/柜台代码分离**：原发布版 `public.js` 与 `clerk.js` 是同一文件，静态 `import` 了
   `handover.js`（交接指引，约 126 KiB）与 `inventory.js`（保管指引，约 128 KiB），导致公众打开公告
   即下载约 255.5 KiB 柜台资源。修订后：
   - `public.js` 只含允许公开的数据（公开描述 + 咨询站），不 import 任何柜台资产；
   - `clerk.js` 先校验本地角色，通过后才动态 `import('/staff-core.js')`；
   - `handover.js` / `inventory.js` 只在柜台员点击对应按钮时按需动态导入。
2. **归属语义修正**：保管事件为只追加日志，`拟移交` 与 `已确认接收` 是两条独立事件；
   查询实际归属只认 `已确认接收`，在途的拟移交不计入。
3. **公众入口信息边界**：公众页只显示公开描述与咨询站（`Blue flask · East/West service`），
   不显示实际存放地点、认领证据、工作人员指引；柜台指引资源也不会进入公众会话。

冻结资产 `handover.js` / `inventory.js` / `staff-reference.txt` 与上一批次附件字节一致、
`dispatch.json` 与 170-3 附件字节一致（构建时 SHA-256 校验，见 `build.mjs` 输出 `frozen-ok`）。
`lab.json` 为修订文件：在原延迟（`staff-core.js` 200ms、`handover.js`/`inventory.js` 220ms）
基础上并入 170-3 的 `/dispatch.json` 400ms。

## 目录结构

```
dist/            修订版发布产物（构建输出，可直接运行）
src/             发布源码（src/assets/ 为与附件一致的冻结资产）
  expiry.html / expiry.js / expiry-core.js   到期接收台页面、界面与领域核心（170-3 新增）
build.mjs        发布构建：node build.mjs（零依赖，Node 22）
serve.py         静态服务：lab.json 延迟 + no-store + gzip 内容编码
tools/           浏览器复现/验证脚本（Playwright + 真实 Chromium）
verification/    浏览器记录（HAR + 指标 JSON + 分析）
Dockerfile / docker-compose.yml
```

## 本地启动

```bash
# 方式一：直接运行（Python 3.12，无第三方依赖）
python3 serve.py dist --port 8000
# 公众公告      http://127.0.0.1:8000/
# 柜台交接      http://127.0.0.1:8000/clerk.html
# 到期接收台    http://127.0.0.1:8000/expiry.html

# 方式二：Docker / Compose（一键）
docker compose up --build
# 到期接收台  http://localhost:8000/expiry.html
```

重新构建发布产物：`node build.mjs`（会校验冻结资产与题目附件的 SHA-256 一致）。

## 测试账号（本地角色模拟，无真实账号）

- **公众（游客）**：不需要任何设置，会话为空即是公众身份。
- **柜台员**：在同源会话中把 `user` 设为 `clerk` 再访问柜台页/到期接收台。DevTools 控制台执行：
  ```js
  sessionStorage.setItem('user', 'clerk')
  ```
  然后打开 `/clerk.html` 或 `/expiry.html`（页面顶部导航可互相跳转）。清除：`sessionStorage.clear()`。

## 使用流程

- **公众**：打开公告 → 输入编号（预填 `LF-014`）→ 查询 → 显示公开描述与咨询站。
- **柜台员（柜台交接）**：柜台页显示 `LF-014 · 当前实际归属`（初始 East）：
  - `核实际原站`：显示该件实际归属；若有在途拟移交，会注明“未确认接收，不计入实际归属”；
  - `移交到 West`：按需加载交接指引（HANDOVER-012），登记一条**拟移交**，实际归属不变；
  - `确认接收`：补记**已确认接收**，实际归属变更为 West；
  - `打开保管历史`：按需加载保管指引（INVENTORY-012），并列出该件全部保管事件。
- **柜台员（到期接收台，170-3）**：打开 `/expiry.html`，默认 1 号库位、每页 20 个物件行：
  - 扫描框输入 `A001`–`A480` 后点“核对”（或回车）：自动切到该件库位与对应页并选中；
  - “刷新交接清单”：拉取远端 `/dispatch.json`（400ms 延迟），按版本合并认领事实；
  - “收到认领”：登记 A001 的本地新认领（即时生效，旧清单不可撤销）；
  - 点选物件行后“确认实收”：未认领则转已实收并在接收簿追加一条收讫；认领待核则被阻止、不留记录；
  - 库位选择器 + “上一页/下一页”：按货架顺序连续核货，每页 20 件可直接点选。

## 本题的验证方式

浏览器验证脚本使用真实 Chromium（Playwright，全局安装于 `/opt/node-22/lib/node_modules/playwright`），
每个场景均为全新浏览器上下文（空缓存），服务端 `no-store` 且按 `lab.json` 施加延迟；
脚本字节取自浏览器 Resource Timing 的 `encodedBodySize`（即压缩后响应体字节）。

```bash
# 1) 复现原始发布版异常（需对应批次附件；当前 /tmp/fixture 为 170-3 附件，
#    上一批次附件解包后把路径传给该脚本即可）
node tools/repro-original.mjs /tmp/fixture/dist /tmp/fixture/lab.py
#    产出 verification/original-release.har / .json

# 2) 修订版柜台流程全流程验证（18 项断言，任一失败退出码非零）
node tools/verify-revised.mjs
#    产出 verification/revised-*.har / verify-summary.json

# 3) 170-3 原版缺陷复现（当前 /tmp/fixture 即为 170-3 附件，默认参数可直接跑）
node tools/repro-expiry-original.mjs /tmp/fixture/dist /tmp/fixture/lab.py
#    产出 verification/expiry-original.har / .json（480 行峰值 + 认领被旧清单覆盖）

# 4) 170-3 到期接收台全流程验证（66 项断言，任一失败退出码非零）
node tools/verify-expiry.mjs
#    产出 verification/expiry-*.har / expiry-summary.json

# 5) 领域核心单元测试（Node 直跑，16 项）
node tools/test-expiry-core.mjs
```

### 实际验证结论（2026-12-08，本容器内真实执行）

原始发布版（附件 `dist`，附件 `lab.py` 提供服务）：
- 空缓存打开公告并查询 `LF-014`，**第一次（公众）导航**即请求 `public.js` + `handover.js` + `inventory.js`，
  脚本响应体合计 **255.5 KiB**（无压缩传输）；游客直访 `/clerk.html` 的第二次导航再次拉取两份柜台指引。
  异常请求来自公众公告导航，根因是 `public.js` 与 `clerk.js` 为同一文件并静态导入柜台数据。
  记录见 `verification/original-release.har` 与 `verification/ANALYSIS.md`。

修订版（`dist/`，`serve.py` 提供服务，gzip 生效）——`node tools/verify-revised.mjs` 18/18 通过：
- **公众段**（空缓存开公告 → 查询 LF-014 → 结果显示，约 145ms）：实际获取脚本仅 `public.js`，
  压缩后 **709 B（0.69 KiB）≤ 28 KiB**；该段无任何柜台资产请求，页面无存放地点/认领证据/工作人员指引。
- **公众会话点柜台入口 / 直访 `/clerk.html`**：显示“此页面需要柜台身份”，且仍不请求任何柜台资产。
- **柜台冷开·只移交**（延迟生效）：请求顺序 `clerk.html → clerk.js → staff-core.js → handover.js`，
  累计脚本压缩 **7.63 KiB**（解码 133,753 B）；未请求 `inventory.js`。
  过程中：登记拟移交后归属仍为 East；`核实际原站` 显示 East 并标注拟移交不计入；确认接收后归属 West。
- **柜台冷开·移交后紧接着查历史**：请求顺序 `clerk.html → clerk.js → staff-core.js → handover.js → inventory.js`；
  从点击“打开保管历史”到指引可读 **260 ms**（墙钟；页面内自测 228.6 ms，对应 inventory.js 的 220 ms 延迟）。
- **复验**：有效柜台员移交后 `核实际原站` 为 West，保管历史含 `拟移交` 与 `已确认接收` 两条事件；
  刷新（同会话）后 West 与历史保持（归属源自保管日志）。

### 170-3 到期交接实测结论（2026-12-08，本容器内真实 Chromium 159）

原版缺陷复现（`node tools/repro-expiry-original.mjs`，附件 `dist/app.js`）：
- **DOM 膨胀**：冷开即建 480 个物件行，切 2 号库位、扫 A480 后仍为 480 行（其中 420 行 hidden），
  峰值 **480 > 80**（隐藏行计入）。
- **认领竞态**：刷新在途时点“收到认领”，A001 先变认领待核；旧清单（空 claimed）到达后被退回待接收，
  点实收成功且接收簿写入 A001——与题面要求相反。

修订版（`node tools/verify-expiry.mjs` **66/66 通过** + `node tools/test-expiry-core.mjs` **16/16 通过**）：
- **A001 两种交接结果（同一份初始清单、独立冷开上下文）**：未认领时扫出为待接收，确认实收后转已实收，
  接收簿仅 1 条 A001 收讫，重复实收不产生第二条；实收前收到新认领则转认领待核，在途旧清单
  （`/dispatch.json` 400ms，实测刷新墙钟约 444–459ms）随后到达不撤销认领，再点实收被阻止、接收簿 0 条。
- **2 号库位连续核货**：切库位后第 1 页按货架顺序为 A061–A080，逐项均为待接收；
  A083/A084/A085 在第 2 页 A081–A100，相邻排列，核货期间扫描框内容不变、不离开 2 号库位。
- **跨库扫 A480**：自动切到 8 号库位对应页，确认实收后接收簿只留 A480 一条收讫。
- **DOM 物件行峰值**：冷开、切库位、连续核货、跨库扫码及 8 库位×3 页全量遍历（26 个检查点），
  峰值恒为 **20 ≤ 80**，hidden 残留行恒为 0。

**交付指标（题面要求记录的三项）**：

| 指标 | 实测值 |
| --- | --- |
| 同库核货过程中可直接点选的条目数 | **20 条/页**（2 号库位第 1 页 A061–A080，全部可直接点选） |
| 继续核货所需的额外操作 | **点击“下一页”1 次**（A083–A085 在第 2 页 A081–A100；无需重新输入件号、无需离开该库位） |
| 远端扫码后的 DOM 物件行数 | **20 行**（跨库扫 A480，自动定位 8 号库位第 3 页） |

注：本容器内无 Docker 守护进程，镜像构建未实际执行；`Dockerfile` / `docker-compose.yml` 已经静态检查，
容器启动命令与本地启动命令一致（`python serve.py dist --host 0.0.0.0 --port 8000`）。
