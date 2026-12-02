/**
 * Builds m3-pii-personal-email/docs/m3pe-test-cases.xlsx (the M3 PII personal-email smoke suite, for review) from:
 *   - m3-pii-personal-email/scripts/m3pe-cases.data.ts  (cases)
 *   - m3-pii-personal-email/scripts/m3pe-questions.ts   (M3PEQ-xx open points)
 *   - m3-pii-personal-email/scripts/m3pe-apis.data.ts   (API list: writes, reads, exclusions)
 *
 *   npm run m3pe:docs
 *
 * Fails if a case cites an unknown question or an ID repeats.
 */
import ExcelJS from 'exceljs';
import path from 'node:path';
import { M3PE_APIS } from './m3pe-apis.data';
import { M3PE_CASES, titleOf, type PeStatus } from './m3pe-cases.data';
import { M3PE_QUESTIONS } from './m3pe-questions';

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'm3-pii-personal-email/docs/m3pe-test-cases.xlsx');

const C = { headerBg: 'FF1E293B', white: 'FFFFFFFF', border: 'FFE2E8F0', zebra: 'FFF8FAFC', ink: 'FF0F172A' };
const STATUS: Record<PeStatus, { bg: string; ink: string }> = {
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
  const qids = new Set(M3PE_QUESTIONS.map((q) => q.id));
  for (const c of M3PE_CASES) {
    if (ids.has(c.id)) problems.push(`${c.id}: repeated ID`);
    ids.add(c.id);
    for (const q of c.questions) if (!qids.has(q)) problems.push(`${c.id}: unknown question ${q}`);
  }
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = 'PII automation (M3 personal email)';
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
    M3PE_CASES.map((c) => [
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
      ['@m3pe', '@smoke', `@${c.area.toLowerCase()}`].join(' '),
      c.status,
      c.optIn ? `${c.optIn.env}=true — ${c.optIn.reason}` : (c.blockedReason ?? ''),
      c.questions.join(', '),
    ]),
  );
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const cell = row.getCell(statusCol);
    const s = STATUS[cell.value as PeStatus];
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
    M3PE_QUESTIONS.map((q) => [
      q.id,
      q.topic,
      q.kind,
      q.question,
      q.why,
      q.evidence,
      M3PE_CASES.filter((c) => c.questions.includes(q.id))
        .map((c) => c.id)
        .join(', '),
      q.answer ? 'Answered' : 'Open',
      q.answer ? `${q.answer.text} (${q.answer.by}, ${q.answer.on})` : '',
    ]),
  );

  sheet(
    wb,
    'APIs',
    [
      { header: 'Kind', width: 10 },
      { header: 'Method', width: 8 },
      { header: 'Path', width: 42 },
      { header: 'Auth', width: 26 },
      { header: 'Email in / out', width: 40 },
      { header: 'Code ref (aisle_new origin/develop_new 972fa06)', width: 70 },
      { header: 'Cases / why excluded', width: 50 },
    ],
    M3PE_APIS.map((a) => [a.kind, a.method, a.path, a.auth, a.field, a.code, a.cases]),
  );

  await wb.xlsx.writeFile(OUT);
  const by = (s: PeStatus) => M3PE_CASES.filter((c) => c.status === s).length;
  console.log(
    `Wrote ${path.relative(ROOT, OUT)}: ${M3PE_CASES.length} cases (${by('Runnable')} runnable, ${by('Opt-in')} opt-in, ${by('Blocked')} blocked), ${M3PE_CASES.reduce((n, c) => n + c.variants.length, 0)} tests, ${M3PE_QUESTIONS.length} open points`,
  );
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
