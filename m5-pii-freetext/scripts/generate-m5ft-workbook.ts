/**
 * Builds m5-pii-freetext/docs/m5ft-test-cases.xlsx (the M5 PII free-text smoke suite, for review) from:
 *   - m5-pii-freetext/scripts/m5ft-cases.data.ts  (cases)
 *   - m5-pii-freetext/scripts/m5ft-questions.ts   (M5FTQ-xx open points)
 *   - m5-pii-freetext/src/free-text-crypto.ts     (field / table map)
 *
 *   npm run m5ft:docs
 *
 * Fails if a case cites an unknown question or an ID repeats.
 */
import ExcelJS from 'exceljs';
import path from 'node:path';
import { FT_FIELDS } from '../src/free-text-crypto';
import { piiKey } from '../src/redis-keys';
import { M5FT_CASES, titleOf, type FtStatus } from './m5ft-cases.data';
import { M5FT_QUESTIONS } from './m5ft-questions';

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'm5-pii-freetext/docs/m5ft-test-cases.xlsx');

const C = { headerBg: 'FF1E293B', white: 'FFFFFFFF', border: 'FFE2E8F0', zebra: 'FFF8FAFC', ink: 'FF0F172A' };
const STATUS: Record<FtStatus, { bg: string; ink: string }> = {
  Runnable: { bg: 'FFE5E7EB', ink: 'FF4B5563' },
  'Opt-in': { bg: 'FFDBEAFE', ink: 'FF1E40AF' },
  Blocked: { bg: 'FFFFEB9C', ink: 'FF9C5700' },
};
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { style: 'thin' as const, color: { argb: C.border } };

function sheet(
  wb: ExcelJS.Workbook,
  name: string,
  cols: { header: string; width: number }[],
  rows: unknown[][],
) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
  const head = ws.getRow(1);
  head.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: C.white }, name: 'Calibri' };
    cell.fill = fill(C.headerBg);
    cell.alignment = { vertical: 'middle', wrapText: true };
  });
  head.height = 22;
  rows.forEach((r, i) => {
    const row = ws.addRow(r);
    row.eachCell({ includeEmpty: true }, (cell) => {
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = { top: thin, left: thin, bottom: thin, right: thin };
      cell.font = { name: 'Calibri', color: { argb: C.ink } };
      if (i % 2 === 1) cell.fill = fill(C.zebra);
    });
  });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
}

async function main(): Promise<void> {
  const problems: string[] = [];
  const ids = new Set<string>();
  const qids = new Set(M5FT_QUESTIONS.map((q) => q.id));
  for (const c of M5FT_CASES) {
    if (ids.has(c.id)) problems.push(`${c.id}: repeated ID`);
    ids.add(c.id);
    for (const q of c.questions) if (!qids.has(q)) problems.push(`${c.id}: unknown question ${q}`);
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'PII automation (M5 free text)';
  const statusCol = 13;
  const ws = sheet(
    wb,
    'Test Cases',
    [
      { header: 'ID', width: 15 },
      { header: 'Area', width: 7 },
      { header: 'Name', width: 34 },
      { header: 'Tests (variants)', width: 40 },
      { header: 'Check', width: 13 },
      { header: 'Auth', width: 22 },
      { header: 'APIs', width: 40 },
      { header: 'Preconditions', width: 40 },
      { header: 'Steps', width: 60 },
      { header: 'Expected result', width: 50 },
      { header: 'Expected-result source', width: 45 },
      { header: 'Tags', width: 18 },
      { header: 'Status', width: 11 },
      { header: 'Reason / opt-in', width: 40 },
      { header: 'Open points', width: 22 },
    ],
    M5FT_CASES.map((c) => [
      c.id,
      c.area,
      c.name,
      c.variants.map((v) => titleOf(c, v)).join('\n'),
      c.check,
      c.auth,
      c.apis.join('\n'),
      c.pre,
      c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n'),
      c.expected,
      c.source,
      ['@m5ft', '@smoke', `@${c.area.toLowerCase()}`].join(' '),
      c.status,
      c.optIn ? `${c.optIn.env}=true — ${c.optIn.reason}` : (c.blockedReason ?? ''),
      c.questions.join(', '),
    ]),
  );
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const cell = row.getCell(statusCol);
    const s = STATUS[cell.value as FtStatus];
    if (s) {
      cell.fill = fill(s.bg);
      cell.font = { name: 'Calibri', bold: true, color: { argb: s.ink } };
    }
  });

  sheet(
    wb,
    'Dev Review - Questions',
    [
      { header: 'ID', width: 11 },
      { header: 'Topic', width: 30 },
      { header: 'Kind', width: 24 },
      { header: 'Question', width: 70 },
      { header: 'Why it matters', width: 50 },
      { header: 'Evidence', width: 50 },
      { header: 'Cited by', width: 30 },
      { header: 'Status', width: 10 },
      { header: 'Dev response', width: 40 },
    ],
    M5FT_QUESTIONS.map((q) => [
      q.id,
      q.topic,
      q.kind,
      q.question,
      q.why,
      q.evidence,
      M5FT_CASES.filter((c) => c.questions.includes(q.id))
        .map((c) => c.id)
        .join(', '),
      q.answer ? 'Answered' : 'Open',
      q.answer ? `${q.answer.text} (${q.answer.by}, ${q.answer.on})` : '',
    ]),
  );

  sheet(
    wb,
    'Field map',
    [
      { header: 'Table', width: 20 },
      { header: 'Plain column', width: 18 },
      { header: 'Encrypted column', width: 36 },
      { header: 'resource_type', width: 20 },
      { header: 'field (AAD + cache)', width: 32 },
      { header: 'pii:v1 key', width: 60 },
    ],
    Object.entries(FT_FIELDS).map(([n, f]) => [
      f.table,
      f.plain,
      f.encrypted,
      f.resourceType,
      f.field,
      piiKey(n as keyof typeof FT_FIELDS, '<id>'),
    ]),
  );

  await wb.xlsx.writeFile(OUT);
  const by = (s: FtStatus) => M5FT_CASES.filter((c) => c.status === s).length;
  console.log(
    `Wrote ${path.relative(ROOT, OUT)}: ${M5FT_CASES.length} cases (${by('Runnable')} runnable, ${by('Opt-in')} opt-in, ${by('Blocked')} blocked), ${M5FT_CASES.reduce((n, c) => n + c.variants.length, 0)} tests, ${M5FT_QUESTIONS.length} open points`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
