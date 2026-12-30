/**
 * What the server sends to Factorial when nobody has confirmed anything.
 *
 * Every action of every tool is called without the two parameters that confirm:
 * with everything else, with each option left out or alone, with each value of each list,
 * by the person concerned, by their approver and by somebody else. Whatever is
 * sent, by whatever way the code reaches Factorial, must be in the list below.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { clearCache } from '../../../api.js';
import { server } from '../../../tools/index.js';
import estimated from '../../fixtures/estimated-times.json' with { type: 'json' };
import leaves from '../../fixtures/leaves.json' with { type: 'json' };
import openShifts from '../../fixtures/open-shifts.json' with { type: 'json' };
import shifts from '../../fixtures/shifts.json' with { type: 'json' };
import worked from '../../fixtures/worked-times.json' with { type: 'json' };

/** Records with a shape of their own, by the end of their address */
const SHAPES: Array<[RegExp, object]> = [
  [/estimated_times/, estimated.data[0]],
  [/worked_times/, { ...worked.data[0], day_type: 'workday' }],
  [/open_shifts/, { ...openShifts.data[0], clock_in: '08:00' }],
  [/shifts/, shifts.data[0]],
  [/leaves/, { ...leaves.data[0], approved: null }],
  [/ats\/applications/, { ats_job_posting_id: '7', ats_application_phase_id: '6' }],
  [/application_phases/, { ats_job_posting_id: '7', name: 'Offer' }],
];

interface Property {
  type?: string;
  enum?: unknown[];
  anyOf?: Property[];
  items?: Property;
  properties?: Record<string, Property>;
  pattern?: string;
}

/** A value the parameter accepts */
function valueFor(action: string, name: string, schema: Property): unknown {
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return valueFor(action, name, schema.anyOf[0]);
  if (schema.type === 'array') return [valueFor(action, name, schema.items ?? {})];
  if (schema.type === 'object') return fill(action, schema.properties ?? {});
  if (schema.type === 'boolean') return true;
  if (schema.type === 'integer' || schema.type === 'number') return 7;
  if (name === 'status') return action.includes('task') ? 'todo' : 'active';
  if (/email/.test(name)) return 'person@example.com';
  if (/clock_out|time_to/.test(name)) return '10:00';
  if (/clock_in|^time/.test(name)) return '09:00';
  if (/exclude/.test(name) || name === 'end_on') return '2026-03-03';
  if (/date|_on$|_at$|^from$|^to$|^joined_|^left_/.test(name)) return '2026-03-02';
  if (/dir$/.test(name)) return '/nonexistent/folder';
  return 'Placeholder';
}
const fill = (action: string, properties: Record<string, Property>) =>
  Object.fromEntries(
    Object.entries(properties).map(([name, p]) => [name, valueFor(action, name, p)])
  );

/**
 * What each action that is not a read does: a request, a question first, or either.
 * An empty row is an action that Factorial has no request for.
 */
const WITHOUT_CONFIRMATION: Record<string, string[]> = {
  'factorial_ats advance_application': [],
  'factorial_ats create_application': ['POST /ats/applications'],
  'factorial_ats create_candidate': ['POST /ats/candidates'],
  'factorial_ats create_posting': [
    'POST /ats/job_postings "archived"',
    'POST /ats/job_postings "cancelled"',
    'POST /ats/job_postings "draft"',
    'asks',
  ],
  'factorial_ats delete_application': ['asks'],
  'factorial_ats delete_candidate': ['asks'],
  'factorial_ats delete_posting': ['asks'],
  'factorial_ats move_application': ['asks'],
  'factorial_ats update_application': [],
  'factorial_ats update_candidate': ['PATCH /ats/candidates/7'],
  'factorial_ats update_posting': [
    'PATCH /ats/job_postings/7',
    'PATCH /ats/job_postings/7 "archived"',
    'PATCH /ats/job_postings/7 "cancelled"',
    'PATCH /ats/job_postings/7 "draft"',
    'asks',
  ],
  'factorial_attendance clock_in': [
    'POST /attendance/shifts (own record)',
    'POST /attendance/shifts/clock_in (own record)',
    'asks',
  ],
  'factorial_attendance clock_out': [
    'PATCH /attendance/shifts/7 (own record)',
    'POST /attendance/shifts/clock_out (own record)',
    'asks',
  ],
  'factorial_attendance create': ['POST /attendance/shifts (own record)', 'asks'],
  'factorial_attendance create_edit_request': ['asks'],
  'factorial_attendance delete': ['asks'],
  'factorial_attendance log_days': ['asks'],
  'factorial_attendance log_range': ['asks'],
  'factorial_attendance update': ['PATCH /attendance/shifts/7 (own record)', 'asks'],
  'factorial_employees create': ['asks'],
  'factorial_employees terminate': ['asks'],
  'factorial_employees update': ['PATCH /employees/employees/7', 'asks'],
  'factorial_locations create': ['POST /locations/locations'],
  'factorial_locations delete': ['asks'],
  'factorial_locations update': ['PATCH /locations/locations/7'],
  'factorial_projects assign_worker': ['POST /project_management/project_workers'],
  'factorial_projects create': ['POST /project_management/projects'],
  'factorial_projects create_task': ['POST /project_management/project_tasks'],
  'factorial_projects create_time': ['POST /project_management/time_records'],
  'factorial_projects delete': ['asks'],
  'factorial_projects delete_task': ['asks'],
  'factorial_projects delete_time': ['asks'],
  'factorial_projects remove_worker': ['asks'],
  'factorial_projects update': [
    'PATCH /project_management/projects/7',
    'PATCH /project_management/projects/7, POST /project_management/projects/change_status',
    'POST /project_management/projects/change_status',
  ],
  'factorial_projects update_task': ['PATCH /project_management/project_tasks/7'],
  'factorial_projects update_time': ['PATCH /project_management/time_records/7'],
  'factorial_teams create': ['POST /teams/teams'],
  'factorial_teams delete': ['asks'],
  'factorial_teams update': ['PATCH /teams/teams/7', 'asks'],
  'factorial_time_off approve': ['POST /timeoff/leaves/approve (by the approver)', 'asks'],
  'factorial_time_off cancel': ['asks'],
  'factorial_time_off create': ['POST /timeoff/leaves (own record)', 'asks'],
  'factorial_time_off reject': ['asks'],
  'factorial_time_off update': ['PATCH /timeoff/leaves/7 (own record)', 'asks'],
  'factorial_training create': ['POST /trainings/trainings'],
  'factorial_training create_session': ['POST /trainings/sessions'],
  'factorial_training delete': ['asks'],
  'factorial_training delete_session': ['asks'],
  'factorial_training enroll': ['POST /trainings/memberships'],
  'factorial_training unenroll': ['asks'],
  'factorial_training update': ['PATCH /trainings/trainings/7'],
  'factorial_training update_session': ['PATCH /trainings/sessions/7'],
  'factorial_work_areas archive': ['POST /locations/work_areas/archive'],
  'factorial_work_areas create': ['POST /locations/work_areas'],
  'factorial_work_areas unarchive': ['POST /locations/work_areas/unarchive'],
  'factorial_work_areas update': ['PATCH /locations/work_areas/7'],
};

/** Who calls, and who decides on the leaves of the person written about, 7 */
const SITUATIONS = [
  { caller: '8', approver: '9' },
  { caller: '8', approver: '8' },
  { caller: '7', approver: '9' },
];
let situation = SITUATIONS[0];

let client: Client;
const sent: string[] = [];

beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const method = init?.method ?? 'GET';
    const record = {
      ...SHAPES.find(([address]) => address.test(path))?.[1],
      id: '7',
      full_name: 'Placeholder Person',
      employee_id: '7',
      timeoff_manager_id: situation.approver,
      company_id: '1',
      date: '2026-03-02',
    };
    if (method === 'GET') {
      if (/\/\d+$/.test(path)) return Response.json(record);
      // Nothing is on record for the day and nobody signed it off, so it can be filled
      const data = /shifts$|review/.test(path) && !path.endsWith('open_shifts') ? [] : [record];
      return Response.json({ data, meta: { total: data.length } });
    }
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    // Where the rule depends on who asks or on a value, the request says which
    const { caller, approver } = situation;
    const own = String(body.employee_id ?? record.employee_id) === caller ? ' (own record)' : '';
    const decided = caller === approver ? ' (by the approver)' : '';
    const status = body.status ? ` ${JSON.stringify(body.status)}` : '';
    const note = /shifts|leaves(\/\d+)?$/.test(path)
      ? own
      : /approve|reject/.test(path)
        ? decided
        : /job_postings/.test(path)
          ? status
          : '';
    sent.push(`${method} ${path}${note}`);
    return Response.json({ ...record, ...body });
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await client.close();
});

type Arguments = Record<string, unknown>;

/**
 * The calls tried for one action: everything given, no yes-or-no option given,
 * no date or time, each other option left out in turn and given alone, and each value of each list of values.
 */
function variants(action: string, properties: Record<string, Property>): Arguments[] {
  const all = fill(action, properties);
  const plain = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== true));
  const without = Object.keys(plain).map(name =>
    Object.fromEntries(Object.entries(plain).filter(([key]) => key !== name))
  );
  const each = Object.entries(properties).flatMap(([name, { enum: values = [] }]) =>
    values.map(value => ({ ...plain, [name]: value }))
  );
  // One change at a time: a rule can ask because of another one that is given with it
  const alone = Object.keys(plain).map(name => ({ id: plain.id, [name]: plain[name] }));
  // Neither date nor time means now
  const now = Object.fromEntries(
    Object.entries(plain).filter(([key]) => !/date|time|^clock_/.test(key))
  );
  return [all, plain, now, ...without, ...alone, ...each];
}

it('sends only these requests without a confirmation', async () => {
  const { tools } = await client.listTools();
  const found: Record<string, string[]> = {};
  const withoutActions: string[] = [];
  for (const tool of tools) {
    const { action, ...rest } = tool.inputSchema.properties as Record<string, Property>;
    delete rest.confirm;
    delete rest.confirmation_token;
    if (!action?.enum) withoutActions.push(tool.name);
    for (const name of (action?.enum ?? [undefined]) as Array<string | undefined>) {
      const outcomes = new Set<string>();
      const read = /^(list|get|search|by|status|gaps|audit|download)(_|$)/.test(name ?? 'get');
      for (situation of SITUATIONS) {
        vi.stubEnv('FACTORIAL_EMPLOYEE_ID', situation.caller);
        // A write of hours refuses it, whatever else is given
        const { employee_ids: people, ...given } = rest;
        const hoursOfOne = tool.name === 'factorial_attendance' && !read;
        const properties = hoursOfOne || !people ? given : rest;
        for (const args of variants(name ?? '', properties)) {
          clearCache();
          sent.length = 0;
          const result = await client.callTool({
            name: tool.name,
            arguments: name ? { action: name, ...args } : args,
          });
          const text = (result.content as Array<{ text: string }>).map(c => c.text).join('\n');
          if (sent.length > 0) outcomes.add(sent.join(', '));
          else if (/`confirm: true`|confirmation_token: /.test(text)) outcomes.add('asks');
        }
      }
      const listed = [...outcomes].sort();
      if (listed.length > 0 || !read) found[`${tool.name} ${name}`] = listed;
    }
  }
  expect(withoutActions).toEqual(['factorial_discover']);
  expect(found).toEqual(WITHOUT_CONFIRMATION);
}, 60_000);
