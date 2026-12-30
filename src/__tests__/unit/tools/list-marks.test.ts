/** A row of a list says when the record is not what it looks like, and only then */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api/index.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerAttendanceTool } from '../../../tools/attendance.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect } from '../../helpers/stand-in.js';

const TOOLS = [
  registerEmployeesTool,
  registerAtsTool,
  registerAttendanceTool,
  registerContractsTool,
  registerDocumentsTool,
  registerTeamsTool,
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

/** Whether Factorial says of a person if they are active */
let activeSent = true;

beforeEach(() => {
  activeSent = true;
  clearCache();
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const answer = async (tool: string, args: object, path: string, records: object[]) => {
  vi.stubGlobal('fetch', async (input: string) => {
    const asked = new URL(input).pathname;
    if (asked.endsWith('/employees/employees') && !asked.endsWith(path)) {
      const person = { id: '5', full_name: 'Invented Person', ...(activeSent && { active: true }) };
      return Response.json({ data: [person], meta: { has_next_page: false } });
    }
    if (/\/\d+$/.test(asked)) return Response.json(records[0]);
    return Response.json({
      data: asked.endsWith(path) ? records : [],
      meta: { has_next_page: false },
    });
  });
  return callText(await connect(...TOOLS), tool, args as Record<string, unknown>);
};

it.each(ROWS)('%s %j marks the record', async (tool, args, path, record, mark, ordinary) => {
  const [field, value] = Object.entries(mark)[0] as [string, unknown];
  const records = [value, ...ordinary].map((v, i) => ({ id: `${i + 71}`, ...record, [field]: v }));
  const text = await answer(tool, args, path, records);
  const lines = text.split('\n').filter(line => /^\s*\{/.test(line));
  expect(lines, text).toHaveLength(records.length);
  expect(JSON.parse(lines[0].replace(/,$/, ''))[field]).toBe(value);
  for (const line of lines.slice(1)) expect(line).not.toContain(`"${field}"`);
});

it.each(ROWS)(
  '%s %j says when Factorial sends no such field',
  async (tool, args, path, record, mark, ordinary) => {
    const [field] = Object.keys(mark);
    // One record that has it, without a value, shows that it is still sent
    for (const [other, said] of [
      [{}, true],
      [{ [field]: ordinary[0] }, false],
    ] as const) {
      clearCache();
      const text = await answer(tool, args, path, [
        { id: '71', ...record },
        { id: '72', ...record, ...other },
      ]);
      // One shift without its fields is an error already
      const refused = tool === 'factorial_attendance';
      const named = new RegExp(
        `^Error: .* ${field}: |No record of this list has: [^.]*\\b${field}\\b.* So nothing here says`
      );
      expect(named.test(text), text).toBe(said || refused);
      expect(text).not.toContain(`which records have ${field}`);
      const gone = /No record of this list has: ([^.]*)/.exec(text)?.[1].split(', ') ?? [];
      expect(gone).toEqual([...new Set(gone)]);
    }
  }
);

it('says it of an application only when both of its marks are gone', async () => {
  const [tool, args, path] = ROWS.find(([, a]) => a.action === 'list_applications')!;
  const list = async (extra: object) => {
    clearCache();
    return answer(tool, args, path, [{ id: '71', ...extra }]);
  };
  expect(await list({})).toMatch(
    /So nothing here says which records were turned down, or were rejected\.$/m
  );
  for (const [gone, still] of [
    ['ats_rejection_reason_id', { qualified: false }],
    ['qualified', { ats_rejection_reason_id: '4' }],
  ] as const) {
    const text = await list(still);
    expect(text).toMatch(new RegExp(`No record of this list has: [^.]*\\b${gone}\\.`));
    expect(text).not.toContain('nothing here says');
  }
});

it('says it when Factorial does not say of a person whether they are active', async () => {
  const search = () =>
    answer(
      'factorial_documents',
      { action: 'search', employee_name: 'Invented' },
      '/documents/documents',
      [{ id: '71', filename: 'A.pdf', employee_id: '5', deleted_at: null }]
    );
  expect(await search()).not.toContain('nothing here says');
  // A team is one record at an address of its own
  let member = '5';
  const team = () =>
    answer('factorial_teams', { action: 'get', id: 1 }, '/teams/teams/1', [
      { id: '1', name: 'A', employee_ids: [member], lead_ids: [] },
    ]);
  expect(await team()).toMatch(
    /Its people \(a member, unless member is false; a lead where lead is true\):\n\[\n.*Invented Person"\}\n\]$/
  );
  activeSent = false;
  clearCache();
  expect(await team()).toMatch(/ has: active\. .* which records are not active\.$/);
  // Without the list of members the leads alone would look like the whole team
  clearCache();
  const unlisted = await answer('factorial_teams', { action: 'get', id: 1 }, '/teams/teams/1', [
    { id: '1', name: 'A', lead_ids: ['5'] },
  ]);
  expect(unlisted).toContain('Factorial sent no members for this team');
  expect(unlisted).toContain('Its leads:');
  expect(unlisted).not.toContain('Its people');
  const withoutPeople = async (lead_ids: string[]) => {
    clearCache();
    const args = { action: 'get', id: 1 };
    return answer('factorial_teams', args, '/teams/teams/1', [{ id: '1', name: 'A', lead_ids }]);
  };
  expect(await withoutPeople([])).toMatch(
    /Factorial sent no members for this team, .* not known\.$/
  );
  // Nobody of the team was read, so nothing is known of any field
  member = '6';
  clearCache();
  expect(await team()).not.toContain('nothing here says');
  expect(await search()).toMatch(
    /, active \(of the employee\)\. .* are of somebody who is not active\.$/
  );
});
