# 公开听证字幕发行（React + TypeScript + Vite）

面向公众的听证字幕静态发行站。历史 **A 版**与当前 **B 版**各含 **交通 / 照明 / 无障碍**三个议程，每议程 **32 个原编号时段**（全版 96 个），每条保留原编号与 2 秒起止区间。发布管线依据内部来稿的 `public` 资格与现行公开策略生成公开目录，**未批准、被撤回的位置一律留空，内审标注及其子内容永不进入公开根目录**。

同刻获准的**补充说明**（可与原句时段重叠、可跨到下一条）由独立的 supplements 文件发布，前端据此在浏览器本地合成**可独立下载的 WebVTT** 并接入浏览器原生 `<track>` 播放器；原句中作为文字读出的字面 `&`、`<`、`>` 按 WebVTT 规范转义，实际渲染原样显示。

## 1. 目录与数据流

```
materials/                     # 内部材料（保留内审原件，不发布、不打进 dist）
  transcripts.json             # 合成内部来稿：public 标记、staff 内审批注、draftHtml 原稿、supplements 同刻补充
  policy.json                  # 现行策略（初版：无撤回、无版次收回）
  policy-next.json             # 更正策略：withdrawn=[17]，B 版 editionDenied=[35]
prepare.mjs                    # 唯一发布管线：资格过滤 + 内审剥离 → public/captions/
public/
  captions/*.json              # 生成产物（每次重建前清空），随 vite 构建拷入 dist/
  captions/*-supplements.json  # 获准同刻补充说明（无获准条目时为 []）
  replay.wav                   # 听证录音（音轨，不计入字幕传输预算）
src/                           # React + TS 前端，只读取公开 JSON，不接触内部字段
  vtt.ts                       # WebVTT 合成：时间戳、实体转义、重叠 cue 排序
scripts/verify.mjs             # 两阶段 Playwright 验收（820×700 空缓存新会话）
scripts/verify-player.mjs      # 独立播放器/下载/活动字幕/传输预算端到端验收
dist/                          # 独立静态托管的发布版（构建产物，可整体上传任意静态主机）
```

公开数据布局（`dist/captions/`）：

| 文件 | 内容 |
| --- | --- |
| `layout.json` | `{"split":true,"zones":[0,1,2]}` |
| `A-0/A-1/A-2.json`、`B-0/B-1/B-2.json` | 每版每议程 32 个槽位数组，元素仅 `{id,start,end,text}`，不允许的槽位 `text:""` |
| `A-0/…/B-2-supplements.json` | 每版每议程获准的同刻补充说明，元素仅 `{id,parent,start,end,text}`；无获准条目时为 `[]` |

**资格规则**（`prepare.mjs` 实现，验收脚本独立重算）：槽位同时满足 ① 原件 `public===true`、② `id` 不在策略 `withdrawn`、③ `id` 不在该版 `editionDenied` 时才写入原话；否则该槽位只保留编号与起止、文字留空。补充说明须同时满足**所属原话槽位具备公开资格**且**补充自身 `public===true`** 才发布——原话被撤回/未批准时其补充一并扣留。`staff`、`draftHtml`、`public` 标记、未批准补充等内部字段不出现在任何输出中。

### WebVTT 与原生播放器（`src/vtt.ts`、`src/App.tsx`）

- 每个议程视图由公开的槽位 JSON + supplements JSON 在浏览器本地合成一份 WebVTT（blob，不产生额外网络响应），通过 `<a download>` 提供**独立下载**（文件名如 `A-0.vtt`），并挂到 `<video><track kind="captions" default>` 由浏览器原生解析渲染；
- 留空槽位不产生 cue（对应时段无字幕）；获准补充作为独立 cue 保留各自起止，允许与原句及相邻条目时段**重叠**；
- 文本中的 `&`、`<`、`>` 转义为 `&amp;`/`&lt;`/`&gt;`，浏览器解析后作为**字面字符**显示；
- 页面内活动字幕面板与原生 `TextTrack.activeCues` 同源，支持输入秒数定位并实时显示当前活动 cue 与各自起止。

## 2. 本地开发与构建

要求 Node 22（随题环境为 `/opt/node-22`），依赖已锁定在 `package-lock.json`。

```bash
npm ci                       # 安装依赖
npm run dev                  # 本地开发（http://127.0.0.1:5173）
npm run typecheck            # TypeScript 严格检查
npm run build                # 先跑 prepare.mjs 再 vite build，产物在 dist/
npm run serve:dist           # 用 Python 静态服务器托管 dist/（http://127.0.0.1:8765）
npm run verify               # 公开发行两阶段端到端验收
npm run verify:player        # 独立播放器/WebVTT 下载与活动字幕端到端验收
```

策略文件由环境变量 `CAPTION_POLICY` 选择，默认 `materials/policy.json`：

```bash
# 初版发行（空策略）
CAPTION_POLICY=materials/policy.json npm run build
# 更正发行（撤回 17；B 版收回 35）——重建同一个 dist/ 目录
CAPTION_POLICY=materials/policy-next.json npm run build
```

构建是确定性的：输出不含时间戳/随机字段，同一策略连续两次构建产物 SHA-256 完全一致（已实测，见 `docs/VERIFICATION.md`）。

## 3. 更正流程（发布员操作）

1. 以新决定替换策略：`cp materials/policy-next.json materials/policy.json`（或直接用 `CAPTION_POLICY` 指定，二者等价）。
2. 在同一仓库执行 `npm run build`，**重建同一公开目录 `dist/`**；`prepare.mjs` 会先清空 `public/captions/` 再重新生成，旧文件不会残留。
3. 将 `dist/` 整体发布到静态主机；Nginx 配置对 `/captions/` 发送 `Cache-Control: no-store`，保证撤回立即生效。

本次更正的语义：

- 第 **17** 条被撤回 → A、B 两版的任何历史/当前版本都不再提供原话（两版交通议程槽位 17 留空）。
- 第 **35** 条仅由 **B 版**收回 → B 版照明议程槽位 35 留空；历史 **A 版**槽位 35 仍以当时获准的文字、编号（35）与起止（68–70 秒）服务。

## 4. 验收方式与实际结论

### 4.1 公开发行两阶段验收

一键复现两阶段验收（自动完成两次构建、各起一个空缓存 820×700 Chromium 新会话走两版三区共 12 个视图）：

```bash
npm run verify
```

实际执行结果（2026-12-11，本容器内 Playwright 1.65.1 + Chromium）：**全部断言通过，零泄露**。明细与截图见 `docs/VERIFICATION.md` 与 `docs/verification/`（`report.json`、`bytes-*.json`、12 张全页截图）。

核对覆盖：

- 每个视图 32 个原编号槽位齐全，`id/start/end` 与内部原件逐槽位一致；
- 获准槽位文字与原件逐字一致；未批准/撤回槽位留空且页面不出现原话；
- 新访客实际收到的全部 HTTP 响应体与渲染后 DOM 中，内审批注（`内审`、`未公开样本`、`data-audience`、`draftHtml`、`staff` 等）及该版不允许原话均为零；
- `materials/*` 与旧版单文件命名 `captions/A.json`、`captions/B.json` 在公开根目录均返回 404；
- 定点：初版 17（A/B）、35（A/B）均可见；更正后 17 两版留空、B-35 留空、A-35 保留原批准文字且编号起止不变。

### 4.2 独立播放器与 WebVTT 端到端验收

```bash
npm run verify:player
```

单一空缓存 820×700 Chromium 新会话，从导航开始：下载 A 版交通字幕并定位 0.25/2.25/4.25/4.75/6.25 秒，再下载 B 版照明字幕并定位 64.25/68.25/72.25/74.25 秒；以**实际活动字幕**核对空白、单条与重叠时段的文字和各自起止；两份下载文件再放入隔离目录由原生 `<track>` 独立加载验证。实际结果（2026-12-11）：**全部断言通过**，要点：

| 定位 | 实测活动字幕 |
| --- | --- |
| A-0 0.25s | 单条第 1 条 |
| A-0 2.25s | 空白（第 2 条未批准） |
| A-0 4.25s | 单条第 3 条，字面 `<东厅>`、`A & B` 原样显示 |
| A-0 4.75s | 重叠：第 3 条（4–6s）+ 获准补充 3-s1（4.5–6.5s） |
| A-0 6.25s | 重叠：补充 3-s1（持续至 6.5s）+ 第 4 条（6–8s） |
| B-1 64.25s | 单条第 33 条 |
| B-1 68.25s | 空白（第 35 条 B 版已收回） |
| B-1 72.25s | 空白（第 37 条未批准） |
| B-1 74.25s | 单条第 38 条 |

- 下载文件：`A-0.vtt` 5271 B（28 cue）、`B-1.vtt` 5083 B（26 cue），隔离目录原生解析成功、字面符号经 `getCueAsHTML()` 实际显示，**两份文件独立可用**；
- 未批准补充 3-s2、撤回原话、内部材料在全部响应、下载文件、DOM、活动字幕中零命中；
- 生成等待实测 0.8 ms / 0.5 ms；
- **传输预算**：字幕 JSON 响应体 16 770 B + 两份 WebVTT 10 354 B = **27 124 B = 26.49 KiB ≤ 46 KiB**（音轨另计）。

明细见 `docs/verification/player/player-report.json`、`docs/verification/player/downloads/` 与 `docs/verification/player/screenshots/`。

## 5. 字幕变更量账目（更正时）

以变更后文件内容字节计，仅统计实际新增或内容变化的**字幕数据文件**；应用代码、录音不计。

| 文件 | 初版字节 | 更正后字节 | 是否变化 |
| --- | ---: | ---: | --- |
| A-0.json | 5664 | 5510 | 是（槽位 17 留空） |
| A-1.json | 5796 | 5796 | 否 |
| A-2.json | 5867 | 5867 | 否 |
| B-0.json | 5664 | 5510 | 是（槽位 17 留空） |
| B-1.json | 5639 | 5476 | 是（槽位 35 留空） |
| B-2.json | 5867 | 5867 | 否 |
| layout.json / 全部 supplements | 30 / 91、2 | 同左 | 否 |

**变化文件合计 5510 + 5510 + 5476 = 16 496 B = 16.11 KiB ≤ 30 KiB。**

公开字幕总量：初版 167 条（A 84 + B 83），更正后 164 条（A 83 + B 81）；槽位总数两阶段均为 192（2 版 × 3 议程 × 32）。获准补充共 2 条（A-0、B-0 各 1 条 3-s1）。

## 6. Docker 一键启动

```bash
# 更正版（默认策略 policy-next.json）
docker compose up --build -d          # http://127.0.0.1:8765

# 初版
CAPTION_POLICY=materials/policy.json docker compose up --build -d
# 或：docker build --build-arg CAPTION_POLICY=materials/policy.json -t hearing-caption .
```

多阶段构建：Node 阶段生成 `dist/`，Nginx 阶段仅托管静态文件（见 `Dockerfile`、`nginx.conf`、`docker-compose.yml`）。

## 7. 测试账号

无。本站为公开静态资料，不需要登录，也没有任何测试账号。

## 8. 独立静态托管

`dist/` 为纯静态产物（HTML + 带哈希的 JS/CSS + JSON + WAV，相对路径 `base: './'`），可直接上传 Nginx、OSS、CDN 等任意静态主机；建议对 `/captions/` 配置 `no-store` 以便更正即时生效。
