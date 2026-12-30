import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { cache } from '../../../cache.js';
import { callText, connect } from '../../helpers/stand-in.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerLocationsTool } from '../../../tools/locations.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { shows } from '../../../tools/saved.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';

type Json = Record<string, unknown>;

let requests: Array<{ path: string; method: string; body: Json | undefined }>;
/** What Factorial answers to each write, in order; the last one repeats */
let answers: unknown[];
let credentials: unknown[];
/** What a record holds when an update reads it first; not readable when undefined */
let held: unknown;
let updating: boolean;
/** A status other than 200 for a path */
let failing: Record<string, number>;

beforeEach(() => {
  cache.clear();
  requests = [];
  answers = [];
  held = undefined;
  failing = {};
  credentials = [{ id: '1', company_id: '1' }];
  vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname.replace(/^.*\/resources/, '');
    if (path === '/api_public/credentials') {
      return Promise.resolve(Response.json({ data: credentials }));
    }
    if (updating && (init.method ?? 'GET') === 'GET') {
      return Promise.resolve(Response.json(held ?? {}, { status: held ? 200 : 403 }));
    }
    // The list that a creation looks at for the same record
    if (!updating && (init.method ?? 'GET') === 'GET' && !/\/\d+$/.test(path)) {
      return Promise.resolve(Response.json({ data: [] }));
    }
    requests.push({
      path,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Json) : undefined,
    });
    if (failing[path]) {
      return Promise.resolve(Response.json({ errors: ['Refused'] }, { status: failing[path] }));
    }
    return Promise.resolve(Response.json(answers.length > 1 ? answers.shift() : answers[0]));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const using =
  (register: (server: McpServer) => void, tool: string) => async (action: string, args: Json) => {
    updating = action.startsWith('update');
    return callText(await connect(register), tool, { action, ...args });
  };

const ats = using(registerAtsTool, 'factorial_ats');
const locations = using(registerLocationsTool, 'factorial_locations');
const projects = using(registerProjectsTool, 'factorial_projects');
const teams = using(registerTeamsTool, 'factorial_teams');
/** An update of who is in a team, which asks first */
const teamsAnswered = async (args: Json) => {
  expect(await teams('update', args)).toContain('`confirm: true`');
  expect(requests).toEqual([]);
  return teams('update', { ...args, confirm: true });
};
const training = using(registerTrainingTool, 'factorial_training');
const workAreas = using(registerWorkAreasTool, 'factorial_work_areas');

describe('a creation whose answer holds no new record', () => {
  const creations: Array<[string, () => Promise<string>]> = [
    ['a team', () => teams('create', { name: 'Crew' })],
    ['a location', () => locations('create', { name: 'Office' })],
    ['a project', () => projects('create', { name: 'Bridge' })],
    ['a training', () => training('create', { name: 'Safety' })],
    ['a job posting', () => ats('create_posting', { title: 'Builder' })],
  ];
  const empty = [
    {},
    [],
    null,
    'saved',
    { data: {} },
    { data: null },
    { name: 'Crew' },
    { id: null },
  ];

  it.each(creations)('%s: is not called created, nor failed', async (_what, create) => {
    for (const answer of empty) {
      requests = [];
      answers = [answer];
      const text = await create();
      expect(text).toMatch(/^Error: Factorial accepted the request, but its answer does not hold/);
      expect(text).toContain('Do not repeat it before reading the record or its list again');
      expect(text).not.toMatch(/created/);
      expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
    }
  });

  it.each(creations)('%s: is created when the answer has its ID', async (_what, create) => {
    for (const answer of [{ id: '7' }, { data: { id: 7 } }]) {
      answers = [answer];
      expect(await create()).toMatch(/created, but Factorial's answer does not show/);
    }
  });
});

describe('requests use the documented fields', () => {
  it('creates a location with its address, time zone and company', async () => {
    answers = [
      {
        id: '3',
        name: 'Office',
        country: 'es',
        timezone: 'Europe/Madrid',
        address_line_1: 'Example street 1',
        address_line_2: 'Floor 2',
      },
    ];
    const text = await locations('create', {
      name: 'Office',
      country: 'ES',
      timezone: 'Europe/Madrid',
      address_line_1: 'Example street 1',
      address_line_2: 'Floor 2',
    });
    expect(text).toMatch(/^Location created:/);
    expect(requests).toEqual([
      {
        path: '/locations/locations',
        method: 'POST',
        body: {
          name: 'Office',
          country: 'ES',
          timezone: 'Europe/Madrid',
          address_line_one: 'Example street 1',
          address_line_two: 'Floor 2',
          company_id: '1',
        },
      },
    ]);
  });

  it('reads a location again after it changed', async () => {
    answers = [
      { id: '3', name: 'Before' },
      { id: '3', name: 'After' },
    ];
    await locations('get', { id: 3 });
    await locations('update', { id: 3, name: 'After' });
    expect(await locations('get', { id: 3 })).toContain('After');
  });

  it('updates only the address line that was given', async () => {
    answers = [{ id: '3', name: 'Office', address_line_1: 'Example street 9' }];
    expect(await locations('update', { id: 3, address_line_1: 'Example street 9' })).toMatch(
      /^Location updated\. What it held before/
    );
    expect(requests[0].body).toEqual({ address_line_one: 'Example street 9' });
  });

  it('creates nothing when the company of the key is not known', async () => {
    credentials = [{ id: '1' }];
    expect(await locations('create', { name: 'Office' })).toMatch(
      /^Error: Factorial does not say which company/
    );
    expect(requests).toEqual([]);
  });

  it('creates and updates a candidate with the phone', async () => {
    answers = [
      {
        id: '4',
        first_name: 'Test',
        last_name: 'Candidate',
        email: 'candidate@example.com',
        phone_number: '555 0100',
      },
    ];
    const values = {
      first_name: 'Test',
      last_name: 'Candidate',
      email: 'candidate@example.com',
      phone: '555 0100',
    };
    expect(await ats('create_candidate', values)).toMatch(/^Candidate created:/);
    expect(await ats('update_candidate', { id: 4, phone: '555 0100' })).toMatch(
      /^Candidate updated\. What it held before/
    );
    expect(requests.map(r => r.body)).toEqual([
      {
        first_name: 'Test',
        last_name: 'Candidate',
        email: 'candidate@example.com',
        phone_number: '555 0100',
        company_id: '1',
      },
      { phone_number: '555 0100' },
    ]);
  });

  it('creates an application for the posting and the candidate', async () => {
    answers = [{ id: '5', ats_job_posting_id: '8', ats_candidate_id: '4' }];
    expect(await ats('create_application', { job_posting_id: 8, candidate_id: 4 })).toMatch(
      /^Application created:/
    );
    expect(requests[0].body).toEqual({ ats_job_posting_id: '8', ats_candidate_id: '4' });
  });

  it('creates a job posting as a draft unless a status is given', async () => {
    answers = [{ id: '8', title: 'Tester', status: 'draft' }];
    await ats('create_posting', { title: 'Tester' });
    answers = [{ id: '8', title: 'Tester', status: 'unlisted' }];
    await ats('create_posting', { title: 'Tester', status: 'unlisted' });
    await ats('create_posting', { title: 'Tester', status: 'unlisted', confirm: true });
    expect(requests[0].body).toEqual({
      title: 'Tester',
      status: 'draft',
      cv_requirement: 'optional',
      cover_letter_requirement: 'optional',
      phone_requirement: 'optional',
      photo_requirement: 'optional',
      personal_url_requirement: 'optional',
    });
    expect(requests[1].body).toMatchObject({ status: 'unlisted' });
  });

  it('creates a project with its dates', async () => {
    answers = [{ id: '6', name: 'Project', start_date: '2026-03-01', due_date: '2026-04-30' }];
    expect(
      await projects('create', { name: 'Project', starts_on: '2026-03-01', ends_on: '2026-04-30' })
    ).toMatch(/^Project created:/);
    expect(requests[0].body).toEqual({
      name: 'Project',
      start_date: '2026-03-01',
      due_date: '2026-04-30',
    });
  });

  it('creates a task with its description and a status', async () => {
    answers = [{ id: '7', project_id: '6', task_id: '9', follow_up: false }];
    const text = await projects('create_task', {
      project_id: 6,
      name: 'Task',
      description: 'What to do',
      starts_on: '2026-03-01',
      ends_on: '2026-03-02',
    });
    expect(text).toContain('could not be read afterwards, so the other values are not confirmed');
    expect(text).not.toContain('does not confirm the other values');
    expect(requests[0].body).toEqual({
      project_id: '6',
      name: 'Task',
      content: 'What to do',
      starts_on: '2026-03-01',
      due_on: '2026-03-02',
      status: 'todo',
    });
  });

  it('updates a task without resetting its status', async () => {
    answers = [{ id: '7', project_id: '6', task_id: '9', follow_up: false }];
    await projects('update_task', { id: 7, description: 'Changed' });
    expect(requests[0].body).toEqual({ content: 'Changed' });
  });

  it('creates a training with what the reference requires', async () => {
    answers = [{ id: '2', name: 'Course', description: '' }];
    expect(await training('create', { name: 'Course' })).toMatch(/^Training created:/);
    expect(requests[0].body).toEqual({
      name: 'Course',
      description: '',
      external: false,
      year: new Date().getFullYear(),
      attachments: [],
    });
  });

  it('creates and updates a session with its name and times', async () => {
    answers = [
      { id: '3', training_id: '2', name: 'Day one', starts_at: '2026-03-01T00:00:00.000Z' },
    ];
    expect(
      await training('create_session', { training_id: 2, name: 'Day one', starts_on: '2026-03-01' })
    ).toMatch(/^Session created:/);
    expect(await training('update_session', { id: 3, starts_on: '2026-03-01' })).toMatch(
      /^Session updated\. What it held before/
    );
    expect(requests.map(r => r.body)).toEqual([
      { training_id: '2', name: 'Day one', starts_at: '2026-03-01' },
      { starts_at: '2026-03-01' },
    ]);
  });
});

describe('dates', () => {
  it('of a project, a task and a session are changed under their documented names', async () => {
    answers = [{ id: '6', name: 'P', start_date: '2026-03-01', due_date: '2026-03-31' }];
    const dates = { starts_on: '2026-03-01', ends_on: '2026-03-31' };
    expect(await projects('update', { id: 6, ...dates })).toMatch(
      /^Project updated\. What it held before/
    );
    await projects('update_task', { id: 7, project_id: 6, ...dates });
    answers = [{ id: '3', starts_at: '2026-03-01', ends_at: '2026-03-31' }];
    expect(await training('update_session', { id: 3, ...dates })).toMatch(
      /^Session updated\. What it held before/
    );
    expect(requests.map(r => r.body)).toEqual([
      { start_date: '2026-03-01', due_date: '2026-03-31' },
      { project_id: '6', starts_on: '2026-03-01', due_on: '2026-03-31' },
      { starts_at: '2026-03-01', ends_at: '2026-03-31' },
    ]);
  });
});

describe('a posting people outside can see', () => {
  it('is made unlisted by an update only when confirmed', async () => {
    held = { id: '8', title: 'Pilot', status: 'draft' };
    const question = await ats('update_posting', { id: 8, status: 'unlisted' });
    expect(question).toMatch(/^Job posting 8: "Pilot", now draft\.\nAsked: status unlisted/);
    expect(requests).toEqual([]);
    answers = [{ id: '8', title: 'Pilot', status: 'unlisted' }];
    expect(await ats('update_posting', { id: 8, status: 'unlisted', confirm: true })).toMatch(
      /^Job posting updated\. Before: status "draft"\./
    );
  });

  it('is asked about again for another change, and said to be another posting', async () => {
    held = { id: '8', title: 'Pilot', status: 'draft' };
    const update = { id: 8, status: 'unlisted' };
    await ats('update_posting', { ...update, title: 'Captain' });
    const other = await ats('update_posting', { ...update, title: 'Boss', confirm: true });
    expect(other).toContain('New title: "Boss".');
    expect(other).toContain('but not as the answer to this question');
    expect(requests).toEqual([]);

    await ats('update_posting', update);
    held = { id: '8', title: 'Renamed', status: 'draft' };
    answers = [{ id: '8', title: 'Renamed', status: 'unlisted' }];
    expect(await ats('update_posting', { ...update, confirm: true })).toContain(
      'It was: "Renamed", now draft. The question showed: "Pilot", now draft.'
    );
  });

  it.each(['published', 'unlisted'])('is created as %s only when confirmed', async status => {
    answers = [{ id: '1', title: 'Pilot', status }];
    expect(await ats('create_posting', { title: 'Pilot', status })).toMatch(
      new RegExp(`^Job posting to create, .*: "Pilot", ${status}\\.`)
    );
    expect(requests).toEqual([]);
    expect(await ats('create_posting', { title: 'Pilot', status, confirm: true })).toMatch(
      /^Job posting created:/
    );
    expect(requests[0].body).toMatchObject({ status });
  });
});

describe('project status', () => {
  const project = (changes = {}) => ({
    id: '6',
    name: 'Project',
    description: 'Old',
    status: 'active',
    ...changes,
  });

  it('goes through its own request', async () => {
    answers = [project({ status: 'closed' })];
    expect(await projects('update', { id: 6, status: 'closed' })).toMatch(
      /^Project updated\. What it held before/
    );
    expect(requests).toEqual([
      {
        path: '/project_management/projects/change_status',
        method: 'POST',
        body: { id: '6', status: 'closed' },
      },
    ]);
  });

  it('is changed after the other fields, and both are checked', async () => {
    answers = [project({ description: 'New' }), project({ description: 'New', status: 'closed' })];
    const text = await projects('update', { id: 6, description: 'New', status: 'closed' });
    expect(text).toMatch(/^Project updated\. What it held before/);
    expect(requests.map(r => [r.path, r.body])).toEqual([
      ['/project_management/projects/6', { description: 'New' }],
      ['/project_management/projects/change_status', { id: '6', status: 'closed' }],
    ]);
  });

  it('says the other changes were sent when it is refused', async () => {
    answers = [project({ description: 'New' })];
    failing['/project_management/projects/change_status'] = 403;
    const text = await projects('update', { id: 6, description: 'New', status: 'closed' });
    expect(text).toMatch(/^Error: The request to change the status gave an error: /);
    expect(text).not.toContain('..');
    expect(text).toContain('The other changes were sent before it');
  });

  it.each(['archived', ''])('sends nothing when it is %j', async status => {
    expect(await projects('update', { id: 6, name: 'New', status })).toBe(
      'Error: a project status is one of active, closed, draft'
    );
    expect(requests).toEqual([]);
  });

  it('does not hide the other changes when its answer is empty', async () => {
    answers = [project({ description: 'New' }), null];
    expect(await projects('update', { id: 6, description: 'New', status: 'closed' })).toMatch(
      /^Project updated in part\. .* of: status\./
    );
  });

  it('is read again after it changed', async () => {
    answers = [project(), project({ status: 'closed' }), project({ status: 'closed' })];
    await projects('get', { id: 6 });
    await projects('update', { id: 6, status: 'closed' });
    expect(await projects('get', { id: 6 })).toContain('"status": "closed"');
  });

  it('cannot be one a new project does not have', async () => {
    expect(await projects('create', { name: 'Project', status: 'archived' })).toContain(
      'active or closed'
    );
    expect(await projects('create_task', { project_id: 6, name: 'T', status: 'closed' })).toContain(
      'todo, in_progress, done, discarded'
    );
    expect(requests).toEqual([]);
  });
});

describe('values Factorial did not take', () => {
  it('are named after a create, which must not be repeated', async () => {
    answers = [{ id: '1', name: 'Team', description: null, lead_ids: [], employee_ids: [] }];
    const text = await teams('create', { name: 'Team', employee_ids: [5, 6] });
    expect(text).toMatch(/^Team created, but .* for: employee_ids\. Do not create it again/);
  });

  it('are not named when the members are the same in another order', async () => {
    held = { id: '1', name: 'Team', employee_ids: ['10', '9'] };
    answers = [held];
    expect(await teamsAnswered({ id: 1, employee_ids: [9, 10] })).toMatch(
      /^Team updated\. It held these values before as well\./
    );
  });

  it('are not named when only the way of writing them differs', async () => {
    answers = [{ id: '1', email: 'some.person@example.com', phone_number: '+34600000000' }];
    expect(
      await ats('update_candidate', {
        id: 1,
        email: 'Some.Person@example.com',
        phone: '+34 600-000-000',
      })
    ).toMatch(/^Candidate updated\. What it held before/);
  });

  it('are not named for a date given with its time', async () => {
    answers = [{ id: '3', starts_at: '2027-03-01T09:00:00Z' }];
    expect(await training('update_session', { id: 3, starts_on: '2027-03-01T09:00:00Z' })).toMatch(
      /^Session updated\. What it held before/
    );
    expect(await training('update_session', { id: 3, starts_on: '2027-03-01T10:00:00Z' })).toMatch(
      /^Error: Nothing shows/
    );
  });

  it('are named when a name only starts like the date that was asked for', async () => {
    answers = [{ id: '1', name: '2026-12-24 cover shift' }];
    expect(await teams('update', { id: 1, name: '2026-12-24' })).toMatch(/^Error: Nothing shows/);
  });

  it('are named when the record has no such field, an empty value included', async () => {
    answers = [{ id: '9', name: 'Lab' }];
    expect(await workAreas('update', { id: 9, description: '' })).toMatch(/^Error: Nothing shows/);
  });

  it('are named for a time record and the status of a posting', async () => {
    answers = [{ id: '1', imputed_minutes: 30 }];
    expect(await projects('update_time', { id: 1, minutes: 60 })).toMatch(/^Error: Nothing shows/);
    answers = [{ id: '1', title: 'Pilot', status: 'draft' }];
    expect(await ats('update_posting', { id: 1, title: 'Pilot', status: 'archived' })).toMatch(
      /^Job posting updated in part\. .* of: status\./
    );
  });

  it('are named when only some of an update was saved', async () => {
    answers = [{ id: '1', name: 'New', lead_ids: ['5'] }];
    expect(await teamsAnswered({ id: 1, name: 'New', lead_ids: [6] })).toMatch(
      /^Team updated in part\. .* of: lead_ids\./
    );
  });

  it('make the update an error when none was saved', async () => {
    answers = [{ id: '1', name: 'Team', lead_ids: ['5'] }];
    expect(await teamsAnswered({ id: 1, lead_ids: [6] })).toMatch(
      /^Error: Nothing shows that the team was updated/
    );
  });

  it('are the minutes and the day of a time record, which needs no shift then', async () => {
    const some = { project_worker_id: 4, minutes: 60 };
    for (const part of [some, { project_worker_id: 4, date: '2026-03-02' }])
      expect(await projects('create_time', part)).toMatch(
        /^Error: give attendance_shift_id, .* or both date and minutes\. Nothing was sent\.$/
      );
    expect(requests).toEqual([]);

    const saved = { id: '2', project_worker_id: '4', date: '2026-03-02', imputed_minutes: 60 };
    answers = [saved];
    const said = await projects('create_time', { ...some, date: '2026-03-02' });
    expect(said).toMatch(/^Time record created/);
    expect(said).not.toMatch(/CHECK THIS|does not show|could not be read|same person/);
    expect(requests.find(({ method }) => method === 'POST')?.body).toEqual({
      project_worker_id: '4',
      date: '2026-03-02',
      imputed_minutes: 60,
    });
    answers = [{ ...saved, imputed_minutes: 45 }];
    expect(await projects('create_time', { ...some, date: '2026-03-02' })).toMatch(/minutes/);
  });

  it.each([
    { date: '2026-02-30' },
    { date: 'yesterday' },
    { minutes: -5 },
    { minutes: 1.5 },
    { minutes: 1441 },
  ])('are refused for a time record when they cannot be right: %j', async wrong => {
    const [name] = Object.keys(wrong);
    const refused = new RegExp(`^Error: ${name}: .*\\. Nothing was sent\\.$`);
    const given = { project_worker_id: 4, date: '2026-03-02', minutes: 60, ...wrong };
    expect(await projects('create_time', given)).toMatch(refused);
    expect(await projects('create_time', { ...given, attendance_shift_id: 5 })).toMatch(refused);
    expect(await projects('update_time', { id: 1, ...wrong })).toMatch(refused);
    expect(requests).toEqual([]);
  });

  it.each([
    ['FACTORIAL_API_VERSION', '2026-07-01'],
    ['FACTORIAL_BASE_URL', 'https://factorial.example.com/api/2026-07-01/resources'],
  ])('need a shift in a version of the API that has no field for them: %s', async (...setting) => {
    const given = { project_worker_id: 4, date: '2026-03-02', minutes: 60 };
    vi.stubEnv(...setting);
    expect(await projects('create_time', given)).toMatch(
      /^Error: version 2026-07-01 of .* use version 2026-10-01 or later\. Nothing was sent\.$/
    );
    expect(requests).toEqual([]);
    answers = [{ id: '2', project_worker_id: '4', attendance_shift_id: '12' }];
    const shift = { project_worker_id: 4, attendance_shift_id: 12 };
    expect(await projects('create_time', shift)).toMatch(/^Time record created/);
    vi.stubEnv(setting[0], setting[1].replace('2026-07-01', '2027-01-01'));
    answers = [{ id: '2', project_worker_id: '4', date: '2026-03-02', imputed_minutes: 60 }];
    expect(await projects('create_time', given)).toMatch(/^Time record created/);
  });

  it('are not sent for a time record of a shift, which has them already', async () => {
    answers = [{ id: '2', project_worker_id: '4', attendance_shift_id: '12' }];
    expect(
      await projects('create_time', { project_worker_id: 4, attendance_shift_id: 12 })
    ).toMatch(/^Time record created\. Whether .* could not be read\./);
    expect(requests.find(({ method }) => method === 'POST')?.body).toEqual({
      project_worker_id: '4',
      attendance_shift_id: '12',
    });
  });

  it('include the attendees of a session and the description of a work area', async () => {
    answers = [{ id: '3', training_id: '2', name: 'Day one' }];
    expect(
      await training('create_session', { training_id: 2, name: 'Day one', max_attendees: 5 })
    ).toContain('for: max_attendees.');
    answers = [{ id: '9', location_id: '3', name: 'Lab' }];
    expect(
      await workAreas('create', { location_id: 3, name: 'Lab', description: 'Upstairs' })
    ).toContain('for: description.');
  });
});

describe('an update that cannot do anything', () => {
  it.each([
    ['team', () => teams('update', { id: 1 })],
    ['location', () => locations('update', { id: 1 })],
    ['work area', () => workAreas('update', { id: 1 })],
    ['posting', () => ats('update_posting', { id: 1 })],
    ['candidate', () => ats('update_candidate', { id: 1 })],
    ['project', () => projects('update', { id: 1 })],
    ['task', () => projects('update_task', { id: 1 })],
    ['time record', () => projects('update_time', { id: 1 })],
    ['training', () => training('update', { id: 1 })],
    ['session', () => training('update_session', { id: 1 })],
  ])('sends nothing for a %s without a change', async (_what, update) => {
    expect(await update()).toMatch(/^Error: nothing to update\. Give at least one of: /);
    expect(requests).toEqual([]);
  });

  it.each(['update_application', 'advance_application'])('%s moves nothing', async action => {
    expect(await ats(action, { id: 5, hiring_stage_id: 2 })).toMatch(
      /^Error: the application was not changed, and nothing was sent/
    );
    expect(requests).toEqual([]);
  });
});

it('takes an answer without an ID for no record', () => {
  expect(shows({ id: '1', name: 'Team' }, 'name', 'Team')).toBe(true);
  expect(shows({ name: 'Team' }, 'name', 'Team')).toBe(false);
});
