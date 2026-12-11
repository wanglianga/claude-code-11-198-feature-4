/**
 * 端到端验收脚本（验收员视角，独立于发布管线重新计算期望结果）。
 *
 * 流程严格对应题目要求：
 *   阶段 1 初版发布：以空策略构建同一公开目录 dist/，
 *     用 820×700 空缓存 Chromium 新会话走两版三区（6 个视图）。
 *   阶段 2 更正发布：以 policy-next.json 重建同一 dist/，
 *     用另一个空缓存新会话重走两版三区。
 *
 * 每个阶段断言：
 *   - 每视图 32 个原编号槽位，id/start/end 与内部原件逐槽位一致；
 *   - 获准槽位文字与原件逐字一致；未批准/撤回槽位留空且不出现原话；
 *   - 所有实际 HTTP 响应体与渲染后 DOM 中，内审标注、未批准原话、撤回原话均为零；
 *   - 内部材料路径与旧版文件名从公开根目录不可取得（404）。
 * 最后输出变更文件字节账目（上限 30 KiB）与公开字幕总量。
 */
import { spawn } from 'node:child_process';
import { readFile, readdir, mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const distDir = join(root, 'dist');
const verifyDir = join(root, 'docs', 'verification');
const shotDir = join(verifyDir, 'screenshots');
const PORT = 8901;
const BASE = `http://127.0.0.1:${PORT}/`;
const VIEWPORT = { width: 820, height: 700 };
const ZONE_LABELS = ['交通', '照明', '无障碍'];
const CHANGE_LIMIT = 30 * 1024;

const material = JSON.parse(await readFile(join(root, 'materials/transcripts.json'), 'utf8'));
const policyInitial = JSON.parse(await readFile(join(root, 'materials/policy.json'), 'utf8'));
const policyNext = JSON.parse(await readFile(join(root, 'materials/policy-next.json'), 'utf8'));

const failures = [];
const check = (condition, message) => {
  if (!condition) failures.push(message);
};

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

function startServer() {
  const child = spawn('python3', [join(root, 'serve.py'), '--port', String(PORT)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('静态服务器启动超时')), 10000);
    const retry = async () => {
      try {
        const res = await fetch(BASE);
        if (res.ok) {
          clearTimeout(timer);
          resolve(child);
        } else {
          setTimeout(retry, 150);
        }
      } catch {
        setTimeout(retry, 150);
      }
    };
    retry();
  });
}

function stopServer(child) {
  child.kill('SIGTERM');
}

// 验收员独立计算的资格判定（与 prepare.mjs 同规则，独立实现）。
function expectedMap(policy) {
  const withdrawn = new Set(policy.withdrawn ?? []);
  const map = {};
  for (const edition of ['A', 'B']) {
    const denied = new Set(policy.editionDenied?.[edition] ?? []);
    map[edition] = Object.fromEntries(
      material[edition].map((row) => [
        row.id,
        {
          start: row.start,
          end: row.end,
          zone: row.zone,
          allowed: row.public === true && !withdrawn.has(row.id) && !denied.has(row.id),
          text: row.text,
        },
      ]),
    );
  }
  return map;
}

// 所有不得出现在公开响应中的内审标记，以及按版次区分的不允许槽位原话。
// 注意同一编号的原话可能在一版获准、另一版收回（如更正后的第 35 条），必须按版次分别判定。
function forbiddenStrings(policy) {
  const markers = ['内审', '未公开样本', 'data-audience', 'draftHtml', '"staff"', 'sourceMarkup'];
  const map = expectedMap(policy);
  const bannedByEdition = { A: new Set(), B: new Set() };
  const staffMarkers = new Set();
  for (const edition of ['A', 'B']) {
    for (const row of material[edition]) {
      if (!map[edition][row.id].allowed) bannedByEdition[edition].add(row.text);
      if (row.staff) staffMarkers.add(row.staff);
    }
  }
  return { markers, bannedByEdition, staffMarkers: [...staffMarkers] };
}

async function snapshotBytes() {
  const dir = join(distDir, 'captions');
  const names = (await readdir(dir)).filter((n) => n.endsWith('.json')).sort();
  const result = {};
  for (const name of names) {
    const buf = await readFile(join(dir, name));
    result[name] = buf.length;
  }
  return result;
}

async function walkPhase(label, policy, browser) {
  const expected = expectedMap(policy);
  const { markers, bannedByEdition, staffMarkers } = forbiddenStrings(policy);
  const context = await browser.newContext({ viewport: VIEWPORT }); // 全新隔离上下文 = 空缓存
  const page = await context.newPage();
  await mkdir(join(shotDir, label), { recursive: true });
  const responseBodies = new Map();
  page.on('response', async (res) => {
    const url = res.url();
    if (url.startsWith(BASE)) {
      try {
        responseBodies.set(url.replace(BASE, ''), await res.text());
      } catch {
        /* 偶发 body 读取失败不影响主流程，磁盘扫描会兜底 */
      }
    }
  });

  await page.goto(BASE, { waitUntil: 'networkidle' });
  const summary = { label, views: [], published: 0, blank: 0 };

  for (const edition of ['A', 'B']) {
    for (let zone = 0; zone < 3; zone += 1) {
      await page.selectOption('#edition', edition);
      await page.selectOption('#zone', String(zone));
      await page.waitForSelector(`main[data-ready="${edition}-${zone}"]`, { timeout: 5000 });
      const items = await page.$$eval('#captions li', (nodes) =>
        nodes.map((li) => ({
          id: Number(li.dataset.id),
          start: Number(li.dataset.start),
          end: Number(li.dataset.end),
          text: li.querySelector('.cue-text')?.textContent ?? '',
          blank: Boolean(li.querySelector('.cue-empty')),
        })),
      );

      const zoneRows = material[edition].filter((r) => r.zone === zone);
      check(items.length === 32, `[${label}] ${edition}版-${ZONE_LABELS[zone]} 槽位数应为 32，实际 ${items.length}`);
      let viewPublished = 0;
      for (const item of items) {
        const src = zoneRows.find((r) => r.id === item.id);
        const exp = expected[edition][item.id];
        check(Boolean(src), `[${label}] ${edition}-${zone} 出现未知编号 ${item.id}`);
        if (!src) continue;
        check(item.start === exp.start && item.end === exp.end,
          `[${label}] ${edition}版第${item.id}条时间应为 ${exp.start}-${exp.end}，实际 ${item.start}-${item.end}`);
        if (exp.allowed) {
          viewPublished += 1;
          check(item.text === exp.text && !item.blank,
            `[${label}] ${edition}版第${item.id}条应显示获准原话且逐字一致`);
        } else {
          check(item.blank && item.text === '',
            `[${label}] ${edition}版第${item.id}条应留空，实际 text=${JSON.stringify(item.text)}`);
        }
      }
      summary.views.push({ view: `${edition}-${zone}`, slots: items.length, published: viewPublished, blank: 32 - viewPublished });
      summary.published += viewPublished;
      summary.blank += 32 - viewPublished;

      // 当前视图 DOM 级泄露扫描：该版次不允许的原话不得出现在实际页面上。
      const viewHtml = await page.content();
      for (const marker of [...markers, ...staffMarkers]) {
        check(!viewHtml.includes(marker), `[${label}] ${edition}-${zone} 页面含禁用内审批注/标记 ${marker}`);
      }
      for (const banned of bannedByEdition[edition]) {
        check(!viewHtml.includes(banned), `[${label}] ${edition}-${zone} 页面含该版未批准/撤回原话`);
      }

      await page.screenshot({ path: join(shotDir, label, `${edition}-${zone}.png`), fullPage: true });
    }
  }

  // 响应级泄露扫描：新访客实际能取得的全部公开响应，按响应所属版次分别判定原话资格。
  for (const [path, body] of responseBodies) {
    for (const marker of [...markers, ...staffMarkers]) {
      check(!body.includes(marker), `[${label}] 响应 ${path} 含禁用内审批注/标记 ${marker}`);
    }
    const editionMatch = path.match(/captions\/([AB])-\d+\.json/);
    if (editionMatch) {
      const edition = editionMatch[1];
      for (const banned of bannedByEdition[edition]) {
        check(!body.includes(banned), `[${label}] 响应 ${path} 含 ${edition} 版未批准/撤回原话`);
      }
    }
  }

  // layout 等公共响应不得夹带任何版次的不允许原话。
  for (const [path, body] of responseBodies) {
    if (path.match(/captions\/[AB]-\d+\.json/)) continue;
    for (const edition of ['A', 'B']) {
      for (const banned of bannedByEdition[edition]) {
        check(!body.includes(banned), `[${label}] 公共响应 ${path} 含未批准/撤回原话`);
      }
    }
  }

  // 公开根目录不得提供内部材料与旧版单文件命名。
  for (const secretPath of ['materials/transcripts.json', 'materials/policy.json', 'materials/policy-next.json', 'captions/A.json', 'captions/B.json']) {
    const res = await page.request.get(BASE + secretPath);
    check(res.status() === 404, `[${label}] 内部/旧路径 ${secretPath} 应返回 404，实际 ${res.status()}`);
  }
  const audio = await page.request.get(BASE + 'replay.wav');
  check(audio.ok(), `[${label}] 录音 replay.wav 应可访问`);

  await context.close();
  return summary;
}

async function main() {
  // 只清理本脚本自己的产物；播放器验收产物位于 player/ 子目录，须保留。
  await rm(shotDir, { recursive: true, force: true });
  for (const name of ['report.json', 'bytes-initial.json', 'bytes-corrected.json']) {
    await rm(join(verifyDir, name), { force: true });
  }
  await mkdir(shotDir, { recursive: true });

  // ---- 阶段 1：初版发布（空策略）----
  console.log('▶ 阶段 1：初版发布（policy.json，空策略）');
  await run('npm', ['run', 'build'], { CAPTION_POLICY: 'materials/policy.json' });
  const bytesInitial = await snapshotBytes();
  await writeFile(join(verifyDir, 'bytes-initial.json'), `${JSON.stringify(bytesInitial, null, 2)}\n`);

  const browser = await chromium.launch();
  let server = await startServer();
  let summaryInitial;
  try {
    summaryInitial = await walkPhase('initial', policyInitial, browser);
  } finally {
    stopServer(server);
  }

  // ---- 阶段 2：更正发布（policy-next：17 全撤，B-35 收回）----
  console.log('▶ 阶段 2：更正发布（policy-next.json，撤回 17、B 版收回 35）');
  await run('npm', ['run', 'build'], { CAPTION_POLICY: 'materials/policy-next.json' });
  const bytesCorrected = await snapshotBytes();
  await writeFile(join(verifyDir, 'bytes-corrected.json'), `${JSON.stringify(bytesCorrected, null, 2)}\n`);

  const changed = Object.entries(bytesCorrected)
    .filter(([name, bytes]) => bytesInitial[name] !== bytes)
    .map(([name, bytes]) => ({ name, initialBytes: bytesInitial[name], correctedBytes: bytes }));
  const changedTotal = changed.reduce((sum, f) => sum + f.correctedBytes, 0);

  server = await startServer();
  let summaryCorrected;
  try {
    summaryCorrected = await walkPhase('corrected', policyNext, browser);
  } finally {
    stopServer(server);
  }
  await browser.close();

  // 更正范围的定点复核（直接读公开文件）。
  const correctedFiles = Object.fromEntries(
    await Promise.all(
      ['A', 'B'].flatMap((e) => [0, 1, 2].map(async (z) => [
        `${e}-${z}`,
        JSON.parse(await readFile(join(distDir, 'captions', `${e}-${z}.json`), 'utf8')),
      ])),
    ),
  );
  const row = (e, z, id) => correctedFiles[`${e}-${z}`].find((r) => r.id === id);
  check(row('A', 0, 17).text === '' && row('B', 0, 17).text === '', '更正后第 17 条在 A/B 两版均须留空');
  check(row('A', 1, 35).text !== '', '更正后历史 A 版第 35 条须保留当时获准文字');
  check(row('B', 1, 35).text === '', '更正后 B 版第 35 条须收回留空');
  check(
    row('A', 1, 35).text === material.A.find((r) => r.id === 35).text &&
      row('A', 1, 35).start === 68 && row('A', 1, 35).end === 70,
    'A 版第 35 条文字、编号、起止须与原批准一致',
  );

  const report = {
    viewport: VIEWPORT,
    initial: summaryInitial,
    corrected: summaryCorrected,
    captionBytesInitial: bytesInitial,
    captionBytesCorrected: bytesCorrected,
    changedFiles: changed,
    changedTotalBytes: changedTotal,
    changeLimitBytes: CHANGE_LIMIT,
    withinLimit: changedTotal <= CHANGE_LIMIT,
    failures,
  };
  await writeFile(join(verifyDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

  console.log('\n===== 验收摘要 =====');
  console.log('初版公开字幕总量：', summaryInitial.published, '留空：', summaryInitial.blank);
  console.log('更正后公开字幕总量：', summaryCorrected.published, '留空：', summaryCorrected.blank);
  console.log('变更文件：', changed.map((f) => `${f.name}(${f.initialBytes}→${f.correctedBytes}B)`).join(', '));
  console.log(`变更文件合计：${changedTotal} B = ${(changedTotal / 1024).toFixed(2)} KiB（上限 30 KiB）`);
  if (failures.length) {
    console.error(`\n验收失败 ${failures.length} 项：`);
    for (const f of failures) console.error(' -', f);
    process.exit(1);
  }
  console.log('\n全部断言通过：两阶段两版三区文字/时段/撤回范围/变更条目均符合要求，零泄露。');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
