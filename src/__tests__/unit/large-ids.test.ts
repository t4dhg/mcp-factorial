import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { clearCache } from '../../api/index.js';
import { listSameRecords } from '../../api/same-records.js';
import { getConfiguredEmployeeId } from '../../attendance/identity.js';
import { clockOf } from '../../attendance/zone.js';
import { writeStoredLogin } from '../../auth/token-store.js';
import { writtenId } from '../../schemas/shared.js';
import openFixture from '../fixtures/open-shifts.json' with { type: 'json' };
import shiftsFixture from '../fixtures/shifts.json' with { type: 'json' };
import { server } from '../../tools/index.js';
import {
  callPreviewed,
  callAnswered,
  callText,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../helpers/stand-in.js';

/** As a number this is written 18446744073709550, which is the ID of somebody else */
const LARGE = '18446744073709551';
const ROUNDED = String(Number(LARGE));
/** Somebody else again, who has the same number */
const NEIGHBOUR = '18446744073709553';

const client = new Client({ name: 'test-client', version: '0.0.0' });
let requests: StandInRequest[];

beforeAll(async () => {
  // Importing the server connects it to standard input and output
  await server.close();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
afterAll(() => client.close());

beforeEach(() => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  clearCache();
  requests = [];
  const person = (id: string, full_name: string, timeoff_manager_id = id) => ({
    id,
    full_name,
    first_name: full_name,
    location_id: id,
    timeoff_manager_id,
  });
  const shift = { ...shiftsFixture.data[0], date: '2026-03-02' };
  const open = { ...openFixture.data[0], date: '2026-03-02', clock_in: '2000-01-01T09:00:00.000Z' };
  const team = (id: string, name: string) => ({ id, name, employee_ids: [id], lead_ids: [] });
  const leave = {
    start_on: '2026-03-02',
    finish_on: '2026-03-03',
    approved: null,
    leave_type_id: '5',
    half_day: null,
    description: null,
    deleted_at: null,
  };
  vi.stubGlobal(
    'fetch',
    standInFetch(
      {
        '/employees/employees': [
          person(ROUNDED, 'Other'),
          person(LARGE, 'Right', NEIGHBOUR),
          person(NEIGHBOUR, 'Boss'),
        ],
        '/attendance/shifts': [
          { ...shift, id: '9', employee_id: ROUNDED },
          { ...shift, id: '8', employee_id: LARGE },
        ],
        '/attendance/open_shifts': [{ ...open, id: LARGE, employee_id: LARGE }],
        '/project_management/project_workers': [
          { id: '1', project_id: '3', employee_id: ROUNDED },
          { id: '2', project_id: '3', employee_id: LARGE },
        ],
        '/teams/teams': [team(ROUNDED, 'Other team'), team(LARGE, 'Right team')],
        '/locations/locations': [
          { id: ROUNDED, name: 'Other place', timezone: 'Asia/Tokyo' },
          { id: LARGE, name: 'Right place', timezone: 'Atlantic/Canary' },
        ],
        '/documents/documents': [
          { id: '1', filename: 'a.pdf', folder_id: '4', employee_id: NEIGHBOUR },
          { id: '2', filename: 'b.pdf', folder_id: '4', employee_id: LARGE },
        ],
        '/ats/applications': [
          { id: '1', ats_candidate_id: LARGE, ats_job_posting_id: LARGE },
          { id: '2', ats_candidate_id: NEIGHBOUR, ats_job_posting_id: NEIGHBOUR },
        ],
        '/ats/candidates': [
          { id: LARGE, full_name: 'Ada' },
          { id: NEIGHBOUR, full_name: 'Bea' },
        ],
        '/ats/job_postings': [
          { id: LARGE, title: 'Cook' },
          { id: NEIGHBOUR, title: 'Clerk' },
        ],
        '/timeoff/leaves': [
          { ...leave, id: '1', employee_id: ROUNDED },
          { ...leave, id: '2', employee_id: LARGE },
        ],
      },
      requests
    )
  );
});

describe('an ID that a number cannot hold', () => {
  it('is refused as a number, which may be the ID of another record already', async () => {
    const text = await callText(client, 'factorial_teams', { action: 'get', id: Number(LARGE) });
    expect(text).toContain('id: too large for a number');
    expect(text).toContain('Give it as text, in quotes');
    expect(text).not.toContain('above 0');
    expect(requests).toEqual([]);
  });

  it('is refused as a number in a list too', async () => {
    const args = { action: 'list', employee_ids: [7, Number(LARGE)] };
    const text = await callText(client, 'factorial_attendance', args);
    expect(text).toContain('employee_ids: too large for a number');
    expect(requests).toEqual([]);
  });

  it('finds its own record as text', async () => {
    const text = await callText(client, 'factorial_teams', { action: 'get', id: LARGE });
    expect(text).toContain('Right team');
    expect(text).not.toContain('Other team');
  });

  it('filters by its own record as text', async () => {
    const args = { action: 'list_leaves', employee_id: LARGE };
    const text = await callText(client, 'factorial_time_off', args);
    expect(listedIds(text)).toEqual(['2']);
  });

  it.each([
    [
      'a resource',
      async () =>
        JSON.stringify(await client.readResource({ uri: `factorial://employees/${LARGE}` })),
    ],
    [
      'the prompt on a team',
      async () =>
        JSON.stringify(
          await client.getPrompt({ name: 'summarize_team', arguments: { team_id: LARGE } })
        ),
    ],
    [
      'the prompt on time off',
      async () =>
        JSON.stringify(
          await client.getPrompt({ name: 'time_off_report', arguments: { employee_id: LARGE } })
        ),
    ],
  ])('finds its own record in %s', async (_, ask) => {
    const text = await ask();
    expect(text).toContain('Right');
    expect(text).not.toContain('Other');
  });

  it('gives the clock of its own location', async () => {
    expect((await clockOf(LARGE)).zone).toContain('Atlantic/Canary');
  });

  it('is the caller, as configured', () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', LARGE);
    expect(getConfiguredEmployeeId()).toBe(LARGE);
  });

  it('is the caller, as the login says', () => {
    const dir = mkdtempSync(join(tmpdir(), 'large-ids-'));
    try {
      vi.stubEnv('FACTORIAL_TOKEN_FILE', join(dir, 'login.json'));
      writeStoredLogin({
        version: 1,
        client_id: 'client',
        access_token: 'access',
        refresh_token: 'refresh',
        expires_at: Date.now() + 3_600_000,
        scope: null,
        employee_id: LARGE,
        employee_name: null,
        email: null,
        obtained_at: '2026-01-01T00:00:00Z',
      });
      expect(getConfiguredEmployeeId()).toBe(LARGE);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('does not make another person the caller', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', ROUNDED);
    const text = await callText(client, 'factorial_attendance', {
      action: 'create',
      employee_id: LARGE,
      date: '2026-03-02',
      clock_in: '09:00',
      clock_out: '10:00',
    });
    expect(text).toContain('confirmation_token: ');
    expect(text).toContain('Right');
    expect(requests.filter(({ method }) => method !== 'GET')).toEqual([]);
  });
});

describe('people whose IDs are the same number', () => {
  const writes = () => requests.filter(({ method }) => method !== 'GET');
  const decide = async (caller: string, more = {}) => {
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', caller);
    return callText(client, 'factorial_time_off', { action: 'approve', id: 2, ...more });
  };

  it('are told apart as approvers', async () => {
    expect(await decide(ROUNDED)).toMatch(/^Refused: leave 2 of .*Right.*is routed to .*Boss/);
    expect(writes()).toEqual([]);
    await decide(NEIGHBOUR);
    expect(writes()).toMatchObject([{ path: '/timeoff/leaves/approve', body: { id: '2' } }]);
  });

  it('are told apart when somebody decides for the approver', async () => {
    const more = { override_approver: true, override_reason: 'Away' };
    const text = await decide(ROUNDED, more);
    expect(text).toContain(`on behalf of its approver Boss (employee ${NEIGHBOUR})`);
    expect(text).toContain(`You (Other (employee ${ROUNDED})) are not`);
    expect(writes()).toEqual([]);
  });

  it('are told apart in the question before a leave is cancelled', async () => {
    const text = await callText(client, 'factorial_time_off', { action: 'cancel', id: 2 });
    expect(text).toContain('Right');
    expect(text).not.toContain('Other');
  });

  it('are told apart as the owner of a shift that is to be corrected', async () => {
    const text = await callText(client, 'factorial_attendance', {
      action: 'create_edit_request',
      request_type: 'update_shift',
      employee_id: LARGE,
      attendance_shift_id: 9,
      clock_out: '18:00',
      reason: 'Forgot',
    });
    expect(text).toContain(`belongs to Other (${ROUNDED}), NOT to the person`);
  });

  it.each([
    ['update', { clock_out: '18:00' }],
    ['delete', { confirm: true }],
  ])('are told apart when a shift is to be changed: %s', async (action, args) => {
    const text = await callAnswered(client, 'factorial_attendance', { action, id: 8, ...args });
    expect(text).toContain(`Right (${LARGE})`);
    expect(text).toContain('confirmation_token: ');
    expect(text).not.toContain('Other');
    expect(writes()).toEqual([]);
  });

  it('are told apart in a list', async () => {
    const args = { action: 'list_workers', employee_id: LARGE };
    expect(listedIds(await callText(client, 'factorial_projects', args))).toEqual(['2']);
  });

  it('are told apart in the list of documents', async () => {
    const args = { action: 'list', employee_id: LARGE };
    expect(listedIds(await callText(client, 'factorial_documents', args))).toEqual(['2']);
  });

  it('are told apart by name in a list of applications', async () => {
    const text = await callText(client, 'factorial_ats', { action: 'list_applications' });
    const [first, second] = text.split('\n').filter(line => line.includes('"id"'));
    expect(first).toMatch(/Ada.*Cook|Cook.*Ada/);
    expect(second).toMatch(/Bea.*Clerk|Clerk.*Bea/);
  });

  it('are told apart when a new record is compared with those there are', async () => {
    const wanted = { project_id: 3, employee_id: NEIGHBOUR };
    expect(await listSameRecords('project worker', wanted)).toEqual([]);
    const own = await listSameRecords('project worker', { ...wanted, employee_id: LARGE });
    expect(own.map(({ id }) => id)).toEqual(['2']);
  });

  it.each([
    [LARGE, `"Right" (employee ${LARGE})`],
    [Number(LARGE), 'an employee whom the answer does not name'],
  ])('are told apart in the answer to a changed leave: %s', async (employee_id, named) => {
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const sent = await answer(url, init);
      if ((init?.method ?? 'GET') === 'GET') return sent;
      return Response.json({ ...((await sent.json()) as object), employee_id });
    });
    const args = { action: 'update', id: 2, finish_on: '2026-03-03' };
    const [heading] = (await callPreviewed(client, 'factorial_time_off', args)).split('\n');
    expect(heading).toContain(`Leave 2 of ${named} updated`);
  });

  it('are told apart in a prompt on attendance', async () => {
    const args = { employee_id: LARGE, start_on: '2026-03-01', end_on: '2026-03-02' };
    const prompt = await client.getPrompt({ name: 'attendance_audit', arguments: args });
    expect(JSON.stringify(prompt)).toContain(LARGE);
    expect(JSON.stringify(prompt)).not.toContain(ROUNDED);
  });

  it('have their own shift closed', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', LARGE);
    const args = { action: 'clock_out', employee_id: LARGE, date: '2026-03-02', time: '18:00' };
    await callText(client, 'factorial_attendance', args);
    expect(writes().map(({ path }) => path)).toEqual([`/attendance/shifts/${LARGE}`]);
  });
});

describe('an ID that was rounded', () => {
  it('is never written', () => {
    expect(writtenId.safeParse(LARGE).success).toBe(true);
    expect(writtenId.safeParse(7).success).toBe(true);
    expect(writtenId.safeParse(Number(LARGE)).success).toBe(false);
  });
});

describe('an ID that a number holds', () => {
  it('is the same as text and as a number', async () => {
    const asked = [];
    for (const id of [7, '7', ' 7 ', '007']) {
      clearCache();
      requests.length = 0;
      await callText(client, 'factorial_teams', { action: 'get', id });
      asked.push(requests.map(({ path }) => path));
    }
    expect(asked[0]).toContain('/teams/teams/7');
    expect(asked[1]).toEqual(asked[0]);
    expect(asked[2]).toEqual(asked[0]);
    expect(asked[3]).toEqual(asked[0]);
  });

  it('is a number up to the largest exact one', () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '9007199254740991');
    expect(getConfiguredEmployeeId()).toBe(9007199254740991);
  });

  it.each(['1e1', '0x10', '-7', '0', '7.5', ''])('is not read out of "%s"', async id => {
    await callText(client, 'factorial_teams', { action: 'get', id }).catch(() => '');
    expect(requests).toEqual([]);
    const uri = `factorial://employees/${id}`;
    if (id) await expect(client.readResource({ uri })).rejects.toThrow('Invalid employee ID');
    expect(requests).toEqual([]);
  });
});
