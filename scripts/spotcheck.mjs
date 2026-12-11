import { readFile } from 'node:fs/promises';

const mode = process.argv[2]; // initial | corrected
const material = JSON.parse(await readFile('materials/transcripts.json', 'utf8'));
const get = async (file, id) =>
  JSON.parse(await readFile(`dist/captions/${file}.json`, 'utf8')).find((r) => r.id === id);

const a17 = await get('A-0', 17);
const b17 = await get('B-0', 17);
const a35 = await get('A-1', 35);
const b35 = await get('B-1', 35);

if (mode === 'initial') {
  const checks = [
    ['初版 A-17 保留原话', a17.text === material.A.find((r) => r.id === 17).text],
    ['初版 B-17 保留原话', b17.text === material.B.find((r) => r.id === 17).text],
    ['初版 A-35 保留原话', a35.text !== ''],
    ['初版 B-35 保留原话', b35.text === material.B.find((r) => r.id === 35).text],
  ];
  for (const [name, ok] of checks) console.log(ok ? 'PASS' : 'FAIL', name);
  process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
}

const checks = [
  ['更正 A-17 留空', a17.text === ''],
  ['更正 B-17 留空', b17.text === ''],
  ['更正 A-35 保留原批准文字', a35.text === material.A.find((r) => r.id === 35).text],
  ['更正 B-35 留空', b35.text === ''],
  ['A-35 编号/起止不变', a35.id === 35 && a35.start === 68 && a35.end === 70],
];
for (const [name, ok] of checks) console.log(ok ? 'PASS' : 'FAIL', name);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
