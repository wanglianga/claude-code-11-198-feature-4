/**
 * 独立播放器端到端验收（验收员视角，独立于前端与发布管线重新计算期望）。
 *
 * 严格对应题目要求：
 *   - 820×700 空缓存 Chromium 新会话，从导航开始依次完成
 *     A 版交通下载与 0.25/2.25/4.25/4.75/6.25 秒定位，
 *     再切到 B 版照明下载并定位 64.25/68.25/72.25/74.25 秒；
 *   - 以实际活动字幕核对空白、单条、重叠时段的文字与各自起止时间，
 *     原话中作为文字读出的 < > & 必须在 DOM 中原样显示；
 *   - 两份 WebVTT 通过浏览器下载事件落盘，再用全新页面交给 Chromium
 *     原生 WebVTT 解析器独立加载，证明离开本站仍可独立使用；
 *   - 未批准补充（3-s2）、撤回原话、内审材料不得出现在任何响应、文件与活动字幕；
 *   - 记录各文件大小、WebVTT 生成等待与浏览器实收字幕资料，
 *     字幕 JSON 响应体与两份 WebVTT 合计须 ≤ 46 KiB（音轨另计）。
 */
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(root, 'dist');
const verifyDir = join(root, 'docs', 'verification', 'player');
const downloadDir = join(verifyDir, 'downloads');
const shotDir = join(verifyDir, 'screenshots');
const standaloneDir = join(verifyDir, 'standalone');
const reportPath = join(verifyDir, 'player-report.json');
const PORT = 8902;
const STANDALONE_PORT = 8903;
const BASE = `http://127.0.0.1:${PORT}/`;
const STANDALONE_BASE = `http://127.0.0.1:${STANDALONE_PORT}/`;
const VIEWPORT = { width: 820, height: 700 };
const BUDGET_BYTES = 46 * 1024;

const policyPath = process.env.CAPTION_POLICY ?? 'materials/policy-next.json';
const material = JSON.parse(await readFile(join(root, 'materials/transcripts.json'), 'utf8'));
const policy = JSON.parse(await readFile(join(root, policyPath), 'utf8'));

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

const ZONE_LABELS = ['交通', '照明', '无障碍'];
const BANNED_MARKERS = ['内审', '未公开样本', 'data-audience', 'draftHtml', '"staff"', 'sourceMarkup', '内部安排', '3-s2'];

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) =>
      code === 0 ? resolve(out) : reject(new Error(`${command} ${args.join(' ')} 失败(${code})\n${out}`)),
    );
  });
}

function startServer(port) {
  // serve.py 固定托管项目 dist/。
  const child = spawn('python3', [join(root, 'serve.py'), '--port', String(port)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

function startStaticServer(port, directory) {
  // 专用主机为 .vtt 返回 text/vtt，避免标准库 http.server 的 MIME 缺省导致原生轨道加载失败。
  const child = spawn(
    '/opt/python-3.12/bin/python3',
    [join(root, 'scripts', 'standalone_host.py'), '--port', String(port), '--dir', directory],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return child;
}

async function waitForUrl(url, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* 服务器尚未起来 */
    }
    if (Date.now() > deadline) throw new Error(`服务器启动超时：${url}`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

function stop(child) {
  child.kill('SIGTERM');
}

// ---- 验收员独立重算公开资格与期望活动字幕（不引用前端代码） ----
const withdrawn = new Set(policy.withdrawn ?? []);
const deniedByEdition = Object.fromEntries(
  Object.entries(policy.editionDenied ?? {}).map(([k, v]) => [k, new Set(v ?? [])]),
);
const eligible = (row, edition) =>
  row.public === true &&
  !withdrawn.has(row.id) &&
  !(deniedByEdition[edition]?.has(row.id) ?? false);

function expectedCues(edition, zone) {
  const cues = [];
  for (const row of material[edition].filter((r) => r.zone === zone)) {
    if (eligible(row, edition)) {
      cues.push({ id: String(row.id), start: row.start, end: row.end, text: row.text, kind: '原句' });
      for (const sup of row.supplements ?? []) {
        if (sup.public === true) {
          cues.push({ id: sup.id, start: sup.start, end: sup.end, text: sup.text, kind: '补充' });
        }
      }
    }
  }
  return cues;
}

function activeAt(cues, time) {
  // VTTCue 活动区间为左闭右开 [startTime, endTime)。
  return cues.filter((c) => c.start <= time && time < c.end);
}

async function waitForActiveCaptions(page, time) {
  // 定位后 cuechange 略晚于 seeking（无头环境约 100ms）。
  // 在页面内用轨道自身的 cue 边界与 currentTime 推导期望，轮询到原生 activeCues
  // 与自定义面板同时符合期望为止，避免把“滞后一拍”的状态当成结果。
  const deadline = Date.now() + 8000;
  for (;;) {
    const observed = await page.evaluate((expectedTime) => {
      const video = document.querySelector('#replay');
      const box = document.querySelector('#active-captions');
      const track = video?.textTracks[0];
      const allCues = Array.from(track?.cues ?? []);
      // TextTrack 活动区间为左闭右开 [startTime, endTime)。
      const expectedIds = allCues
        .filter((c) => c.startTime <= expectedTime && expectedTime < c.endTime)
        .map((c) => c.id);
      const nativeIds = Array.from(track?.activeCues ?? []).map((c) => c.id);
      const cues = Array.from(document.querySelectorAll('.active-cue')).map((li) => ({
        id: li.dataset.id,
        start: Number(li.dataset.start),
        end: Number(li.dataset.end),
        text: li.textContent ?? '',
      }));
      const panelIds = cues.map((c) => c.id);
      const same = (a, b) => a.length === b.length && a.every((id, index) => id === b[index]);
      const settled =
        Math.abs(video.currentTime - expectedTime) < 0.05 &&
        same(nativeIds, expectedIds) &&
        same(panelIds, expectedIds);
      return {
        dataTime: Number(box.dataset.time),
        settled,
        isBlank: Boolean(document.querySelector('#caption-blank')),
        cues,
        nativeIds,
        expectedIds,
      };
    }, time);
    if (observed.settled) return observed;
    if (Date.now() > deadline) {
      throw new Error(`定位 ${time} 秒后活动字幕未收敛：${JSON.stringify(observed)}`);
    }
    await new Promise((r) => setTimeout(r, 80));
  }
}

async function main() {
  await rm(verifyDir, { recursive: true, force: true });
  await mkdir(downloadDir, { recursive: true });
  await mkdir(shotDir, { recursive: true });
  await mkdir(standaloneDir, { recursive: true });

  console.log(`▶ 按策略 ${policyPath} 构建公开目录`);
  await run('npm', ['run', 'build'], { CAPTION_POLICY: policyPath });

  const server = startServer(PORT);
  await waitForUrl(BASE);

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: VIEWPORT }); // 全新隔离上下文 = 空缓存
  const page = await context.newPage();

  // 实收字幕资料记账：仅统计 captions 下的 JSON 响应体（音轨、页面资源不计）。
  const received = [];
  const responseBodies = new Map();
  page.on('response', async (res) => {
    const url = res.url();
    if (url.startsWith(BASE) && url.includes('/captions/')) {
      const body = await res.text();
      received.push({ path: url.replace(BASE, ''), bytes: Buffer.byteLength(body) });
      responseBodies.set(url.replace(BASE, ''), body);
    }
  });

  const checkpointReport = [];
  const downloads = [];
  const generationWaits = [];

  async function runView(edition, zone, checkpoints) {
    const key = `${edition}-${zone}`;
    console.log(`▶ 视图 ${key}（${ZONE_LABELS[zone]}）`);
    await page.selectOption('#edition', edition);
    await page.selectOption('#zone', String(zone));
    await page.waitForSelector(`main[data-ready="${key}"]`, { timeout: 5000 });
    await page.waitForSelector('#vtt-meta', { timeout: 5000 });

    const meta = await page.$eval('#vtt-meta', (node) => node.textContent ?? '');
    const waitMs = Number((await page.textContent('#vtt-wait')).match(/([\d.]+)/)[1]);
    generationWaits.push({ view: key, waitMs, meta: meta.replace(/\s+/g, ' ').trim() });

    // 原生 TextTrack 已挂载并处于 showing。
    const trackInfo = await page.$eval('#replay', (video) => {
      const track = video.textTracks[0];
      return {
        kind: track?.kind,
        mode: track?.mode,
        cueCount: track?.cues?.length ?? 0,
      };
    });
    check(trackInfo.kind === 'captions', `${key} 原生轨道 kind 应为 captions`);
    check(trackInfo.mode === 'showing', `${key} 原生轨道应处于 showing`);

    // 浏览器下载事件落盘，验证 download 属性与文件名。
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.click('#download'),
    ]);
    const fileName = download.suggestedFilename();
    check(fileName === `${key}.vtt`, `${key} 下载文件名应为 ${key}.vtt，实际 ${fileName}`);
    const savePath = join(downloadDir, fileName);
    await download.saveAs(savePath);
    const vttBytes = (await readFile(savePath)).length;
    downloads.push({ view: key, fileName, path: join('docs/verification/player/downloads', fileName), bytes: vttBytes, nativeCueCount: trackInfo.cueCount });

    const expected = expectedCues(edition, zone);
    check(trackInfo.cueCount === expected.length, `${key} 原生 cue 数应为 ${expected.length}，实际 ${trackInfo.cueCount}`);

    for (const time of checkpoints) {
      await page.fill('#seek-time', String(time));
      await page.click('#seek');
      const observed = await waitForActiveCaptions(page, time);
      const want = activeAt(expected, time);

      // 原生活动 cue 交叉核对（与自定义面板同源）。
      const nativeActive = await page.$eval('#replay', (video) => {
        const track = video.textTracks[0];
        return Array.from(track.activeCues ?? []).map((cue) => ({
          id: cue.id,
          start: cue.startTime,
          end: cue.endTime,
          text: cue.text,
        }));
      });

      check(observed.cues.length === want.length,
        `${key}@${time}s 活动字幕条数应为 ${want.length}，实际 ${observed.cues.length}`);
      check(nativeActive.length === want.length,
        `${key}@${time}s 原生 activeCues 条数应为 ${want.length}，实际 ${nativeActive.length}`);
      check(observed.isBlank === (want.length === 0),
        `${key}@${time}s 空白状态应为 ${want.length === 0}`);

      for (const exp of want) {
        const got = observed.cues.find((c) => c.id === exp.id);
        check(Boolean(got), `${key}@${time}s 缺少活动 cue ${exp.id}`);
        if (got) {
          check(got.start === exp.start && got.end === exp.end,
            `${key}@${time}s cue ${exp.id} 起止应为 ${exp.start}-${exp.end}，实际 ${got.start}-${got.end}`);
          check(got.text === exp.text,
            `${key}@${time}s cue ${exp.id} 文字应逐字一致（含字面符号），实际 ${JSON.stringify(got.text)}`);
        }
        const nativeGot = nativeActive.find((c) => c.id === exp.id);
        check(Boolean(nativeGot), `${key}@${time}s 原生轨道缺少 cue ${exp.id}`);
      }
      checkpointReport.push({
        view: key,
        time,
        expectedCount: want.length,
        observed: observed.cues,
        blank: observed.isBlank,
        nativeCueIds: nativeActive.map((c) => c.id),
      });
      await page.screenshot({ path: join(shotDir, `${key}-${time}s.png`) });
    }
  }

  // ---- A 版交通：空白 / 单条 / 字面符号 / 重叠 ----
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await runView('A', 0, [0.25, 2.25, 4.25, 4.75, 6.25]);
  // ---- B 版照明 ----
  await runView('B', 1, [64.25, 68.25, 72.25, 74.25]);

  // ---- 响应级与 DOM 级泄露扫描 ----
  for (const [path, body] of responseBodies) {
    for (const marker of BANNED_MARKERS) {
      check(!body.includes(marker), `响应 ${path} 含禁用内容 ${marker}`);
    }
  }
  const domHtml = await page.content();
  for (const marker of BANNED_MARKERS) {
    check(!domHtml.includes(marker), `页面 DOM 含禁用内容 ${marker}`);
  }
  for (const secretPath of [
    'materials/transcripts.json',
    'materials/policy.json',
    'materials/policy-next.json',
    'captions/A.json',
    'captions/B.json',
  ]) {
    const res = await page.request.get(BASE + secretPath);
    check(res.status() === 404, `${secretPath} 应返回 404，实际 ${res.status()}`);
  }

  await context.close();
  await browser.close();

  // ---- 下载文件内容审计（按文件内容分别断言） ----
  const fileAudits = [];
  for (const item of downloads) {
    const full = join(downloadDir, item.fileName);
    const content = await readFile(full, 'utf8');
    const isTraffic = item.fileName === 'A-0.vtt';
    const audit = { file: item.fileName, bytes: item.bytes, checks: {} };
    audit.checks.startsWebVtt = content.startsWith('WEBVTT\n');
    audit.checks.noRawAngleInText = !/[<>]/.test(
      content.split('\n').filter((l) => !l.includes('-->')).join('\n'),
    );
    if (isTraffic) {
      // A 版交通含字面符号原句与获准重叠补充，是本题核心修订点。
      audit.checks.hasCue3 = /\n3\n00:00:04\.000 --> 00:00:06\.000\n/.test(content);
      audit.checks.literalEscaped = content.includes('&lt;东厅&gt;') && content.includes('A &amp; B');
      audit.checks.hasSupplement = content.includes('3-s1\n00:00:04.500 --> 00:00:06.500');
      audit.checks.noUnapprovedSupplement = !content.includes('3-s2');
    } else {
      // B 版照明不应夹带交通议程的补充或其他议程内容。
      audit.checks.noSupplement = !content.includes('3-s1');
    }
    audit.leakMarkers = BANNED_MARKERS.filter((m) => content.includes(m));
    for (const [name, ok] of Object.entries(audit.checks)) {
      check(ok === true, `下载文件 ${item.fileName} 审计失败：${name}`);
    }
    check(audit.leakMarkers.length === 0, `下载文件 ${item.fileName} 含禁用内容 ${audit.leakMarkers.join(',')}`);
    fileAudits.push(audit);
  }

  // ---- 独立可用性：新页面 + 原生 WebVTT 解析器加载下载后的文件（与本站完全隔离的目录） ----
  for (const item of downloads) {
    await copyFile(join(downloadDir, item.fileName), join(standaloneDir, item.fileName));
  }
  // 音轨仅用于驱动原生 TextTrack 的时间轴，预算另计；与 VTT 同目录模拟独立分发。
  await copyFile(join(distDir, 'replay.wav'), join(standaloneDir, 'replay.wav'));
  const harness = `<!doctype html>
<meta charset="utf-8">
<title>standalone-vtt-check</title>
<style>
  #overlay { margin-top: 12px; min-height: 64px; padding: 12px 16px; background: #1d2a2e; color: #f4f8f8;
             font: 18px system-ui, sans-serif; border-radius: 6px; max-width: 720px; white-space: pre-line; }
</style>
<video id="v" controls preload="metadata" src="./replay.wav" style="width:720px">
  <track id="t" kind="captions" src="./A-0.vtt" srcLang="zh" default>
  <track id="t2" kind="captions" src="./B-1.vtt" srcLang="zh">
</video>
<div id="overlay">（等待定位）</div>
<script>
window.__probe = (trackId, time) => new Promise((resolve) => {
  const video = document.getElementById('v');
  const node = document.getElementById(trackId);
  const track = node.track;
  const overlay = document.getElementById('overlay');
  const finish = (extra) => resolve(Object.assign({
    readyState: track.readyState,
    cueCount: track.cues ? track.cues.length : 0,
    // text 为规范定义的原始 cue 文本（保留实体）；getCueAsHTML 才是浏览器实际渲染结果。
    active: Array.from(track.activeCues || []).map((c) => ({
      id: c.id,
      start: c.startTime,
      end: c.endTime,
      text: c.text,
      rendered: c.getCueAsHTML().textContent,
    })),
  }, extra || {}));
  const timer = setTimeout(() => finish({ timedOut: true }), 8000);
  node.addEventListener('error', () => { clearTimeout(timer); finish({ error: 'track-error' }); }, { once: true });
  // 必须先切 showing，非 default 轨道才会发起加载。
  track.mode = 'showing';
  const start = () => {
    video.currentTime = time;
    setTimeout(() => {
      // 可见层直接使用原生解析结果的渲染 DOM，与浏览器字幕渲染同源。
      overlay.textContent = Array.from(track.activeCues || [])
        .map((c) => c.getCueAsHTML().textContent).join('\\n') || '本时段无公开字幕';
      clearTimeout(timer);
      finish();
    }, 600);
  };
  // 无头环境 readyState/load 事件可能缺失，直接轮询 cues 是否已装载。
  if (track.cues && track.cues.length > 0) start();
  else {
    const poll = setInterval(() => {
      if (track.cues && track.cues.length > 0) { clearInterval(poll); start(); }
    }, 50);
  }
});
</script>`;
  await writeFile(join(standaloneDir, 'harness.html'), harness);
  const standaloneServer = startStaticServer(STANDALONE_PORT, standaloneDir);
  await waitForUrl(STANDALONE_BASE + 'harness.html');
  const standaloneBrowser = await chromium.launch();
  const standaloneContext = await standaloneBrowser.newContext({ viewport: VIEWPORT });
  const standalonePage = await standaloneContext.newPage();
  const failedRequests = [];
  standalonePage.on('requestfailed', (req) => failedRequests.push(`${req.url()} ${req.failure()?.errorText}`));
  await standalonePage.goto(STANDALONE_BASE + 'harness.html', { waitUntil: 'networkidle' });

  const probeA = await standalonePage.evaluate(() => window.__probe('t', 4.75));
  check(!probeA.timedOut && !probeA.error, `独立页面 A-0.vtt 探测异常：${JSON.stringify(probeA)}`);
  check(probeA.cueCount === expectedCues('A', 0).length, '独立页面 A-0.vtt 原生解析后 cue 数应与发布资料一致');
  check(probeA.active.length === 2, '独立页面 4.75s 应有两条重叠活动 cue');
  const literalCue = probeA.active.find((c) => c.id === '3');
  check(
    Boolean(literalCue) &&
      literalCue.rendered.includes('<东厅>') &&
      literalCue.rendered.includes('A & B'),
    '独立页面原生解析后字面 < > & 必须实际显示（getCueAsHTML 渲染结果）',
  );
  const supplementCue = probeA.active.find((c) => c.id === '3-s1');
  check(Boolean(supplementCue) && supplementCue.start === 4.5 && supplementCue.end === 6.5,
    '独立页面获准补充的重叠时段须正确');
  await standalonePage.screenshot({ path: join(shotDir, 'standalone-A-4.75s.png') });

  const probeB = await standalonePage.evaluate(() => window.__probe('t2', 64.25));
  check(!probeB.timedOut && !probeB.error, `独立页面 B-1.vtt 探测异常：${JSON.stringify(probeB)}`);
  check(probeB.cueCount === expectedCues('B', 1).length, '独立页面 B-1.vtt 原生解析后 cue 数应与发布资料一致');
  check(probeB.active.length === 1 && probeB.active[0].id === '33', '独立页面 64.25s 应仅有第 33 条');
  // 媒体管线对预载音轨的 ERR_ABORTED 属正常行为；字幕文件本身不得有失败请求。
  const captionFailures = failedRequests.filter((u) => u.includes('.vtt'));
  check(captionFailures.length === 0, `独立页面字幕文件存在失败请求：${captionFailures.join('；')}`);
  await standaloneContext.close();
  await standaloneBrowser.close();
  stop(standaloneServer);
  stop(server);

  // ---- 传输预算：字幕 JSON 响应体 + 两份 WebVTT，音轨另计 ----
  const jsonTotal = received.reduce((sum, r) => sum + r.bytes, 0);
  const vttTotal = downloads.reduce((sum, d) => sum + d.bytes, 0);
  const combined = jsonTotal + vttTotal;
  const budget = {
    limitBytes: BUDGET_BYTES,
    jsonResponseBytes: jsonTotal,
    vttBytes: vttTotal,
    combinedBytes: combined,
    combinedKiB: Number((combined / 1024).toFixed(2)),
    withinLimit: combined <= BUDGET_BYTES,
    received,
  };
  check(budget.withinLimit, `字幕 JSON + WebVTT 合计 ${combined} B 超过 46 KiB 预算`);

  const report = {
    policyPath,
    viewport: VIEWPORT,
    generationWaits,
    downloads,
    fileAudits,
    checkpoints: checkpointReport,
    budget,
    standalone: {
      probeA475: probeA,
      probeB6425: probeB,
      failedRequests,
    },
    failures,
  };
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

  console.log('\n===== 独立播放器验收摘要 =====');
  console.log('生成等待：', generationWaits.map((g) => `${g.view}=${g.waitMs}ms`).join('，'));
  for (const d of downloads) console.log(`下载 ${d.fileName}：${d.bytes} B，原生 cue ${d.nativeCueCount} 条`);
  console.log(`JSON 响应体合计 ${jsonTotal} B；WebVTT 合计 ${vttTotal} B；总计 ${combined} B = ${budget.combinedKiB} KiB（上限 46 KiB）`);
  if (failures.length) {
    console.error(`\n验收失败 ${failures.length} 项：`);
    for (const f of failures) console.error(' -', f);
    process.exit(1);
  }
  console.log('\n全部断言通过：字面符号、重叠时段、空白/单条、独立下载与公开边界均符合要求。');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
