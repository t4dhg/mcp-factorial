/**
 * Every request the server can send, compared with the published reference.
 *
 * Factorial ignores a parameter or a field it does not know, without an error,
 * so a wrong name is a filter that does nothing or a value that is lost.
 * One call per function is compared: a branch that is not taken, an optional
 * parameter that is no longer sent, and a path that belongs to another request
 * go unnoticed here.
 * `fixtures/reference.json` is written by `scripts/reference.mjs`.
 */
import { readFileSync } from 'node:fs';
import type * as z from 'zod';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { getApiVersion } from '../../config.js';
import { api, CALLS } from '../helpers/api-calls.js';
import * as schemas from '../../schemas.js';
import { registerAttendanceTool } from '../../tools/attendance.js';
import { MAY_NOT_BE_SAVED, NOT_SAVED } from '../../tools/shared.js';
import { TAKEN_ARGUMENTS } from '../../tools/taken-arguments.js';
import { connect, standInFetch, type StandInRequest } from '../helpers/stand-in.js';

interface Operation {
  query: Record<string, string>;
  body: Record<string, string>;
  required: string[];
  /** The fields of a record of a list; `?` at the end when the reference does not promise it */
  answer?: Record<string, string>;
}
const reference = JSON.parse(
  readFileSync(new URL('../fixtures/reference.json', import.meta.url), 'utf8')
) as { version: string; operations: Record<string, Operation> };

/** Functions of the same files that send nothing */
const SILENT = [
  'clearCache',
  'contractState',
  'formatLocalIso',
  'hasHalfDay',
  'hasLeft',
  'leftUnsaid',
  'goneWords',
  'invalidateCache',
  'localToday',
];

/**
 * What the server sends and the reference does not have. A line that is no
 * longer true fails the test, like a difference that is not here.
 *
 * Only PUT is documented for an update. PATCH is sent, and whether Factorial
 * minds has not been observed.
 */
const PATCH = 'PATCH where the reference has PUT';
const KNOWN: Record<string, string[]> = {
  approveLeave: ['field reason'],
  clockOut: ['field location_type', 'field workplace_id'],
  createCandidate: ['field linkedin_url'],
  // The reference has `create_with_contract`
  createEmployee: ['not in the reference'],
  createJobPosting: ['field department', 'field employment_type', 'field remote_status'],
  createShift: ['field workplace_id'],
  createTeam: ['field lead_ids', 'field employee_ids'],
  createTimeRecord: ['field minutes', 'field date', 'field description'],
  createTraining: ['field category_id', 'field subsidized'],
  createTrainingSession: ['field max_attendees'],
  createWorkArea: ['field description'],
  // The documented request takes access ids, and this one answers 404
  enrollInTraining: ['not in the reference'],
  getFamilySituation: ['not in the reference'],
  updateCandidate: [PATCH, 'field source', 'field linkedin_url'],
  updateEmployee: [
    PATCH,
    'field email',
    'field hired_on',
    'field start_date',
    'field role',
    'field team_ids',
  ],
  updateJobPosting: [PATCH, 'field department', 'field employment_type', 'field remote_status'],
  updateLeave: [PATCH],
  updateLocation: [PATCH],
  updateProject: [PATCH, 'field employees_assignment'],
  updateProjectTask: [PATCH, 'without project_id'],
  updateShift: [PATCH, 'field half_day', 'field workable'],
  updateTeam: [PATCH, 'field lead_ids', 'field employee_ids'],
  updateTimeRecord: ['not in the reference'],
  updateTraining: [
    PATCH,
    'field category_id',
    'field subsidized',
    'without external',
    'without year',
  ],
  updateTrainingSession: [PATCH, 'field description', 'field max_attendees'],
  updateWorkArea: [PATCH, 'field description', 'field location_id'],
};

/** Whether a value sent as JSON fits the type in the reference */
function fits(value: unknown, type: string): boolean {
  const allowed = /\(([^)]*)\)/.exec(type)?.[1].split('|');
  if (Array.isArray(value)) {
    const items = /^array<(.*)>/.exec(type)?.[1];
    return items !== undefined && value.every(item => fits(item, items));
  }
  if (allowed) return allowed.includes(String(value));
  const kind = Number.isInteger(value) ? '(integer|number)' : typeof value;
  return new RegExp(`(^|/)(any|${kind})\\b`).test(type);
}

/** The same for a value in an address, where everything is text */
function written(value: string, type: string): boolean {
  if (type === 'boolean') return value === 'true' || value === 'false';
  if (type === 'integer') return /^-?\d+$/.test(value);
  return !type.includes('(') || fits(value, type);
}

function differences({ method, path, query, body }: StandInRequest): string[] {
  const resource = path.replaceAll('-', '_').replace(/\/\d+(?=\/|$)/, '/{id}');
  const names = [`${method} ${resource}`];
  if (method === 'PATCH') names.push(`PUT ${resource}`);
  const name = names.find(candidate => candidate in reference.operations);
  if (!name) return ['not in the reference'];
  const { query: parameters, body: fields, required } = reference.operations[name];
  const found = name === names[0] ? [] : ['PATCH where the reference has PUT'];
  const sent = (body ?? {}) as Record<string, unknown>;
  for (const parameter of new Set(query.keys())) {
    // Every list takes these two, and no page of the reference names them
    if (parameter === 'page' || parameter === 'limit') continue;
    const type = parameters[parameter];
    if (!type) found.push(`parameter ${parameter}`);
    else if (!query.getAll(parameter).every(v => written(v, type.replace(/^array<(.*)>$/, '$1')))) {
      found.push(`value of ${parameter}`);
    }
  }
  for (const [field, value] of Object.entries(sent)) {
    if (!fields[field]) found.push(`field ${field}`);
    else if (!fits(value, fields[field])) found.push(`value of ${field}`);
  }
  for (const field of required) {
    if (!(field in sent) && !(field === 'id' && resource.includes('{id}')))
      found.push(`without ${field}`);
  }
  return found;
}

describe('requests and the published reference', () => {
  const sent = new Map<string, StandInRequest[]>();

  beforeAll(async () => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    // Only the older route: the links of a document are asked for with a token
    for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN']) {
      vi.stubEnv(`FACTORIAL_OAUTH_${name}`, 'placeholder');
    }
    const records = {
      '/api_public/credentials': [{ id: '1', company_id: '1' }],
      '/employees/employees': [{ id: '7', full_name: 'Ann B', timeoff_manager_id: '3' }],
      '/documents/documents': [{ id: '7', employee_id: '7', filename: 'a.pdf' }],
      '/timeoff/leaves': [
        {
          id: '7',
          employee_id: '7',
          leave_type_id: '3',
          start_on: '2026-03-02',
          finish_on: '2026-03-02',
          approved: null,
        },
      ],
    };
    for (const [name, call] of Object.entries(CALLS)) {
      const requests: StandInRequest[] = [];
      const answer = standInFetch(records, requests);
      vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
        String(input).endsWith('/oauth/token')
          ? Promise.resolve(Response.json({ access_token: 'placeholder', expires_in: 3600 }))
          : answer(input, init)
      );
      api.clearCache();
      // The stand-in knows no answer to a write: only what was asked matters here
      await call().catch(() => undefined);
      sent.set(name, requests);
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('are about the version the server asks for', () => {
    expect(getApiVersion()).toBe(reference.version);
  });

  it('are the same, except for what is known', () => {
    const found = Object.fromEntries(
      [...sent]
        .map(([name, requests]) => [name, [...new Set(requests.flatMap(differences))]] as const)
        .filter(([, list]) => list.length > 0)
    );
    expect(found).toEqual(KNOWN);
  });

  it('were all seen', () => {
    const functions = Object.entries(api).filter(([, value]) => typeof value === 'function');
    expect([...Object.keys(CALLS), ...SILENT].sort()).toEqual(functions.map(([n]) => n).sort());
    const none = [...sent].filter(([, requests]) => requests.length === 0).map(([name]) => name);
    expect(none).toEqual([]);
    // A write that stopped at its first read was not compared
    const reads = [...sent]
      .filter(([, requests]) => requests.every(({ method }) => method === 'GET'))
      .map(([name]) => name);
    expect(reads.filter(name => !/^(list|get|search|count|download)/.test(name))).toEqual([]);
  });
});

it('a parameter of a shift that the reference lacks for some writes says so before the call', async () => {
  const client = await connect(registerAttendanceTool);
  const { properties } = (await client.listTools()).tools[0].inputSchema;
  const says = (name: string) => (properties?.[name] as { description: string }).description;
  expect(says('workable')).toContain('An update may not save it');
  expect(says('half_day')).toContain('An update may not save it');
  expect(says('location_type')).toContain('A clock_out now may not save it');
  expect(says('workplace_id')).toContain(
    'A create, a declared clock_in and a clock_out now may not save it'
  );
  // When one of these leaves the list, its sentence goes too
  expect(KNOWN.updateShift).toEqual(expect.arrayContaining(['field half_day', 'field workable']));
  expect(KNOWN.clockOut).toEqual(['field location_type', 'field workplace_id']);
  expect(KNOWN.createShift).toEqual(['field workplace_id']);
});

it('factorial_discover marks every parameter that the reference lacks', () => {
  const ACTIONS: Record<string, string> = {
    createShift: 'factorial_attendance create',
    updateShift: 'factorial_attendance update',
    clockOut: 'factorial_attendance clock_out',
    updateEmployee: 'factorial_employees update',
    createTeam: 'factorial_teams create',
    updateTeam: 'factorial_teams update',
    createTimeRecord: 'factorial_projects create_time',
    createTraining: 'factorial_training create',
    updateTraining: 'factorial_training update',
    createTrainingSession: 'factorial_training create_session',
    updateTrainingSession: 'factorial_training update_session',
    createWorkArea: 'factorial_work_areas create',
    updateWorkArea: 'factorial_work_areas update',
    createCandidate: 'factorial_ats create_candidate',
    updateCandidate: 'factorial_ats update_candidate',
    createJobPosting: 'factorial_ats create_posting',
    updateJobPosting: 'factorial_ats update_posting',
    updateProject: 'factorial_projects update',
    approveLeave: 'factorial_time_off approve',
  };
  const lacking = Object.entries(KNOWN).filter(([, says]) =>
    says.some(s => s.startsWith('field '))
  );
  expect(Object.keys(ACTIONS).sort()).toEqual(lacking.map(([name]) => name).sort());
  const marked: Record<string, string[]> = {};
  const pairs = lacking.map(([name, says]) => [ACTIONS[name], says] as const);
  // A declared clock_in is a create too
  pairs.push(['factorial_attendance clock_in', KNOWN.createShift]);
  for (const [name, says] of pairs) {
    const [tool, action] = name.split(' ');
    const taken = TAKEN_ARGUMENTS[tool]?.[action];
    expect(taken, name).toBeDefined();
    const fields = says.map(s => s.replace('field ', '')).filter(field => taken?.includes(field));
    const lost = NOT_SAVED[name] ?? [];
    const unsure = fields.filter(field => !lost.includes(field)).sort();
    if (unsure.length > 0) marked[name] = unsure;
  }
  expect(MAY_NOT_BE_SAVED).toEqual(marked);
});

/**
 * A list with a value that its schema does not know is an error, for every
 * record of it. So each value that the reference gives has to be known.
 */
describe('the values of the published reference', () => {
  const of: Array<[string, { shape: object }, number]> = [
    ['POST /ats/job_postings', schemas.JobPostingSchema, 12],
    ['POST /contracts/contract_versions', schemas.ContractSchema, 2],
    ['POST /payroll/family_situations', schemas.FamilySituationSchema, 1],
    ['POST /payroll_employees/identifiers', schemas.TaxIdentifierSchema, 1],
    ['POST /timeoff/allowances', schemas.AllowanceSchema, 12],
    ['POST /trainings/sessions', schemas.TrainingSessionSchema, 2],
  ];

  it.each(of)('are accepted in an answer: %s', (operation, { shape }, fields) => {
    const known = shape as Record<string, z.ZodType | undefined>;
    const { body } = reference.operations[operation];
    const listed = Object.entries(body)
      .map(([field, type]) => [known[field], /\((.+)\)/.exec(type)?.[1]?.split('|')] as const)
      .filter(([schema, values]) => schema && values);
    expect(listed).toHaveLength(fields);
    for (const [schema, values] of listed) {
      const refused = values?.filter(value => !schema?.safeParse(value).success);
      expect(refused).toEqual([]);
    }
  });

  it('are the statuses that a job posting is given, but for the two that are known', () => {
    const type = reference.operations['POST /ats/job_postings'].body.status;
    const documented = /\((.+)\)/.exec(type)?.[1].split('|') ?? [];
    const given = schemas.CreateJobPostingInputSchema.shape.status.unwrap().options;
    expect(given.filter(value => !documented.includes(value))).toEqual(['closed']);
    // A posting is deleted with its own action
    expect(documented.filter(value => !given.some(one => one === value))).toEqual(['deleted']);
  });
});

/** A field that is no longer in the reference is one that an answer may have lost */
describe('the fields of the published reference', () => {
  const records: Array<[string, { shape: object }]> = [
    ['/ats/applications', schemas.ApplicationSchema],
    ['/ats/candidates', schemas.CandidateSchema],
    ['/ats/hiring_stages', schemas.HiringStageSchema],
    ['/ats/job_postings', schemas.JobPostingSchema],
    ['/attendance/edit_timesheet_requests', schemas.EditTimesheetRequestSchema],
    ['/attendance/estimated_times', schemas.EstimatedTimeSchema],
    ['/attendance/open_shifts', schemas.OpenShiftSchema],
    ['/attendance/reviews', schemas.AttendanceReviewSchema],
    ['/attendance/shifts', schemas.ShiftSchema],
    ['/attendance/worked_times', schemas.WorkedTimeSchema],
    ['/contracts/contract_versions', schemas.ContractSchema],
    ['/documents/documents', schemas.DocumentSchema],
    ['/documents/folders', schemas.FolderSchema],
    ['/employees/employees', schemas.EmployeeSchema],
    ['/job_catalog/levels', schemas.JobLevelSchema],
    ['/job_catalog/roles', schemas.JobRoleSchema],
    ['/job_catalog/tree_nodes', schemas.JobTreeNodeSchema],
    ['/locations/locations', schemas.LocationSchema],
    ['/locations/work_areas', schemas.WorkAreaSchema],
    ['/payroll/family_situations', schemas.FamilySituationSchema],
    ['/payroll/supplements', schemas.PayrollSupplementSchema],
    ['/payroll_employees/identifiers', schemas.TaxIdentifierSchema],
    ['/project_management/project_tasks', schemas.ProjectTaskSchema],
    ['/project_management/project_workers', schemas.ProjectWorkerSchema],
    ['/project_management/projects', schemas.ProjectSchema],
    ['/project_management/time_records', schemas.TimeRecordSchema],
    ['/teams/teams', schemas.TeamSchema],
    ['/timeoff/allowance_stats', schemas.AllowanceStatSchema],
    ['/timeoff/allowances', schemas.AllowanceSchema],
    ['/timeoff/leave_types', schemas.LeaveTypeSchema],
    ['/timeoff/leaves', schemas.LeaveSchema],
    ['/trainings/sessions', schemas.TrainingSessionSchema],
    ['/trainings/training_memberships', schemas.TrainingMembershipSchema],
    ['/trainings/trainings', schemas.TrainingSchema],
  ];
  const answered = (path: string) => reference.operations[`GET ${path}`].answer ?? {};
  const byPath = (of: (path: string, shape: Record<string, z.ZodType>) => string[]) =>
    Object.fromEntries(
      records
        .map(([path, { shape }]) => [path, of(path, shape as Record<string, z.ZodType>)] as const)
        .filter(([, found]) => found.length > 0)
    );

  it('are all that the schemas name, but for those that are known', () => {
    expect(
      byPath((path, shape) => Object.keys(shape).filter(field => !(field in answered(path))))
    ).toEqual({
      // Every live leave type has it
      '/timeoff/leave_types': ['eau_eligible'],
    });
  });

  /** The lists that are compared with their schema when they are read */
  const compared = /^\/(attendance\/|timeoff\/(leaves|allowance_stats)$)/;

  it('that are not promised are read when they are null', () => {
    expect(
      byPath((path, shape) =>
        Object.keys(shape).filter(
          field =>
            compared.test(path) &&
            answered(path)[field]?.endsWith('?') &&
            !shape[field].safeParse(null).success
        )
      )
    ).toEqual({});
  });

  it('have no value that a schema refuses', () => {
    expect(
      byPath((path, shape) =>
        Object.entries(answered(path)).flatMap(([field, type]) =>
          (/\((.+)\)/.exec(type)?.[1].split('|') ?? [])
            .filter(
              value =>
                shape[field] && !type.startsWith('array') && !shape[field].safeParse(value).success
            )
            .map(value => `${field}: ${value}`)
        )
      )
    ).toEqual({});
  });

  /**
   * Attendance, leaves and balances are compared with their schema when they are read, so one record
   * without such a field is an error for the whole list.
   */
  it('that an answer cannot be read without are promised, but for those that are known', () => {
    expect(
      byPath((path, shape) =>
        Object.keys(shape).filter(
          field =>
            compared.test(path) &&
            answered(path)[field]?.endsWith('?') &&
            !shape[field].safeParse(undefined).success
        )
      )
    ).toEqual({
      // Live records have them all, as null when empty. One that is not there is
      // refused and not read as empty: an open shift would look closed, or a
      // rejected leave pending.
      '/attendance/open_shifts': [
        'clock_out',
        'location_type',
        'workplace_id',
        'time_settings_break_configuration_id',
      ],
      '/attendance/shifts': [
        'clock_in',
        'clock_out',
        'in_source',
        'out_source',
        'observations',
        'location_type',
        'half_day',
        'workable',
        'workplace_id',
        'time_settings_break_configuration_id',
      ],
      '/timeoff/leaves': [
        'leave_type_id',
        'finish_on',
        'half_day',
        'approved',
        'description',
        'deleted_at',
      ],
    });
  });

  it('are compared for every list, also for the three without a schema', () => {
    const byHand: Record<string, string[]> = {
      '/api_public/credentials': ['company_id'],
      '/ats/application_phases': ['id', 'name'],
      '/tasks/tasks': ['id', 'name', 'content', 'due_on', 'status', 'assignee_ids'],
    };
    for (const [path, fields] of Object.entries(byHand)) {
      expect(fields.filter(field => !(field in answered(path)))).toEqual([]);
    }
    const lists = Object.keys(reference.operations).filter(
      name => name.startsWith('GET ') && !name.includes('{')
    );
    const compared = [...records.map(([path]) => path), ...Object.keys(byHand)];
    expect(lists.sort()).toEqual(compared.map(path => `GET ${path}`).sort());
  });
});
