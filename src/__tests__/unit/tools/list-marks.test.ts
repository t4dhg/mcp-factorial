/** A row of a list says when the record is not what it looks like, and only then */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect } from '../../helpers/stand-in.js';

const TOOLS = [
  registerEmployeesTool,
  registerAtsTool,
  registerAttendanceTool,
  registerContractsTool,
  registerDocumentsTool,
  registerTimeOffTool,
  registerTrainingTool,
];
const RANGE = { start_on: '2026-03-02', end_on: '2026-03-03' };
const UNSET = {
  reference_date: null,
  in_source: null,
  out_source: null,
  observations: null,
  location_type: null,
  half_day: null,
  workplace_id: null,
  time_settings_break_configuration_id: null,
};
const shift = {
  ...UNSET,
  employee_id: '5',
  date: '2026-03-02',
  clock_in: '09:00',
  clock_out: '09:30',
};

type Row = [string, Record<string, unknown>, string, object, object, unknown[]];
const ROWS: Row[] = [
  [
    'factorial_employees',
    { action: 'list' },
    '/employees/employees',
    { full_name: 'Invented Person', active: true },
    { terminated_on: '2099-01-31' },
    [null],
  ],
  [
    'factorial_attendance',
    { action: 'list', employee_ids: [5], ...RANGE },
    '/attendance/shifts',
    { ...shift, minutes: 30 },
    { workable: false },
    [true, null],
  ],
  [
    'factorial_attendance',
    { action: 'list', employee_ids: [5], fields: 'compact', ...RANGE },
    '/attendance/shifts',
    { ...shift, minutes: 30 },
    { workable: false },
    [true, null],
  ],
  [
    'factorial_ats',
    { action: 'list_applications' },
    '/ats/applications',
    { ats_job_posting_id: '1', ats_candidate_id: '2', ats_application_phase_id: '3' },
    { ats_rejection_reason_id: '4' },
    [null],
  ],
  [
    'factorial_ats',
    { action: 'list_applications' },
    '/ats/applications',
    { ats_job_posting_id: '1', ats_candidate_id: '2', ats_application_phase_id: '3' },
    { qualified: false },
    [true, null, undefined],
  ],
  [
    'factorial_ats',
    { action: 'list_candidates' },
    '/ats/candidates',
    { first_name: 'A', last_name: 'B' },
    { inactive_since: '2026-01-01' },
    [null],
  ],
  [
    'factorial_contracts',
    { action: 'list' },
    '/contracts/contract-versions',
    { employee_id: '5', effective_on: '2025-01-01' },
    { ends_on: '2025-06-30' },
    [null],
  ],
  [
    'factorial_contracts',
    { action: 'list' },
    '/contracts/contract-versions',
    { employee_id: '5', effective_on: '2025-01-01' },
    { ends_on: '2099-06-30' },
    [null],
  ],
  [
    'factorial_training',
    { action: 'list' },
    '/trainings/trainings',
    { name: 'A' },
    { status: 'deleted' },
    ['active', null],
  ],
  [
    'factorial_training',
    { action: 'list' },
    '/trainings/trainings',
    { name: 'A' },
    { status: 'draft' },
    ['active', null],
  ],
  [
    'factorial_documents',
    { action: 'list' },
    '/documents/documents',
    { filename: 'a.pdf', employee_id: '5' },
    { deleted_at: '2026-01-01T00:00:00Z' },
    [null],
  ],
  [
    'factorial_documents',
    { action: 'get_by_employee', employee_id: 5 },
    '/documents/documents',
    { filename: 'a.pdf', employee_id: '5' },
    { deleted_at: '2026-01-01T00:00:00Z' },
    [null],
  ],
  [
    'factorial_documents',
    { action: 'search', employee_name: 'Invented' },
    '/documents/documents',
    { filename: 'a.pdf', employee_id: '5' },
    { deleted_at: '2026-01-01T00:00:00Z' },
    [null],
  ],
  [
    'factorial_documents',
    { action: 'list_folders' },
    '/documents/folders',
    { name: 'A' },
    { active: false },
    [true],
  ],
  [
    'factorial_time_off',
    { action: 'list_types' },
    '/timeoff/leave-types',
    { name: 'A' },
    { active: false },
    [true, undefined],
  ],
];

beforeEach(() => {
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.each(ROWS)('%s %j marks the record', async (tool, args, path, record, mark, ordinary) => {
  const [field, value] = Object.entries(mark)[0] as [string, unknown];
  const records = [value, ...ordinary].map((v, i) => ({ id: `${i + 71}`, ...record, [field]: v }));
  vi.stubGlobal('fetch', async (input: string) => {
    const asked = new URL(input).pathname;
    if (asked.endsWith('/employees/employees') && !asked.endsWith(path)) {
      const person = { id: '5', full_name: 'Invented Person', active: true };
      return Response.json({ data: [person], meta: { has_next_page: false } });
    }
    return Response.json({
      data: asked.endsWith(path) ? records : [],
      meta: { has_next_page: false },
    });
  });
  const text = await callText(await connect(...TOOLS), tool, args);
  const lines = text.split('\n').filter(line => /^\s*\{/.test(line));
  expect(lines, text).toHaveLength(records.length);
  expect(JSON.parse(lines[0].replace(/,$/, ''))[field]).toBe(value);
  for (const line of lines.slice(1)) expect(line).not.toContain(`"${field}"`);
});
