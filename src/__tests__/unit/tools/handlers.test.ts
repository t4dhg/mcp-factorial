/**
 * Every plain action of the record tools, called the way a client calls it.
 *
 * The table says what each action needs and which address it uses. An action
 * added to a tool and not to the table fails the last test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { clearCache } from '../../../api.js';
import { registerAtsTool } from '../../../tools/ats.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerEmployeesTool } from '../../../tools/employees.js';
import { registerJobCatalogTool } from '../../../tools/job-catalog.js';
import { registerLocationsTool } from '../../../tools/locations.js';
import { registerPayrollTool } from '../../../tools/payroll.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTeamsTool } from '../../../tools/teams.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { registerWorkAreasTool } from '../../../tools/work-areas.js';
import { connect, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

interface ToolTable {
  register: (server: McpServer) => void;
  /** Action and the address it lists */
  lists?: Record<string, string>;
  /** Action and the address it reads one record from */
  gets?: Record<string, string>;
  /** Actions that need something: called with nothing, they send nothing */
  needs?: string[];
  /** Deletes: the request each one sends once confirmed */
  deletes?: Record<string, string>;
}

const TOOLS: Record<string, ToolTable> = {
  factorial_teams: {
    register: registerTeamsTool,
    lists: { list: '/teams/teams' },
    gets: { get: '/teams/teams' },
    needs: ['create', 'update'],
    deletes: { delete: 'DELETE /teams/teams/7' },
  },
  factorial_locations: {
    register: registerLocationsTool,
    lists: { list: '/locations/locations' },
    gets: { get: '/locations/locations' },
    needs: ['create', 'update'],
    deletes: { delete: 'DELETE /locations/locations/7' },
  },
  factorial_work_areas: {
    register: registerWorkAreasTool,
    lists: { list: '/locations/work_areas' },
    gets: { get: '/locations/work_areas' },
    needs: ['create', 'update', 'archive', 'unarchive'],
  },
  factorial_job_catalog: {
    register: registerJobCatalogTool,
    lists: { list_roles: '/job_catalog/roles', list_levels: '/job_catalog/levels' },
    gets: { get_role: '/job_catalog/roles' },
  },
  factorial_employees: {
    register: registerEmployeesTool,
    lists: { list: '/employees/employees' },
    gets: { get: '/employees/employees' },
    needs: ['search', 'create', 'update', 'terminate'],
  },
  factorial_contracts: {
    register: registerContractsTool,
    lists: { list: '/contracts/contract-versions' },
    needs: ['get_with_employee', 'by_job_role', 'by_job_level'],
  },
  factorial_documents: {
    register: registerDocumentsTool,
    lists: { list_folders: '/documents/folders', list: '/documents/documents' },
    gets: { get_folder: '/documents/folders', get: '/documents/documents' },
    needs: ['get_by_employee', 'search', 'download_payslips', 'download'],
  },
  factorial_projects: {
    register: registerProjectsTool,
    lists: {
      list: '/project_management/projects',
      list_tasks: '/project_management/project_tasks',
      list_workers: '/project_management/project_workers',
      list_time: '/project_management/time_records',
    },
    gets: { get: '/project_management/projects' },
    needs: [
      'create',
      'update',
      'create_task',
      'update_task',
      'assign_worker',
      'create_time',
      'update_time',
    ],
    deletes: {
      delete: 'POST /project_management/projects/soft_delete',
      delete_task: 'POST /project_management/project_tasks/bulk_destroy',
      remove_worker: 'POST /project_management/project_workers/unassign',
      delete_time: 'DELETE /project_management/time_records/7',
    },
  },
  factorial_training: {
    register: registerTrainingTool,
    lists: {
      list: '/trainings/trainings',
      list_sessions: '/trainings/sessions',
      list_enrollments: '/trainings/training_memberships',
    },
    gets: { get: '/trainings/trainings' },
    needs: ['create', 'update', 'create_session', 'update_session', 'enroll'],
    deletes: {
      delete: 'DELETE /trainings/trainings/7',
      delete_session: 'DELETE /trainings/sessions/7',
      unenroll: 'POST /trainings/training_memberships/bulk_destroy',
    },
  },
  factorial_ats: {
    register: registerAtsTool,
    lists: {
      list_postings: '/ats/job_postings',
      list_candidates: '/ats/candidates',
      list_applications: '/ats/applications',
      list_stages: '/ats/hiring_stages',
    },
    gets: {
      get_posting: '/ats/job_postings',
      get_candidate: '/ats/candidates',
      get_application: '/ats/applications',
    },
    needs: [
      'create_posting',
      'update_posting',
      'create_candidate',
      'update_candidate',
      'create_application',
      'move_application',
      'update_application',
      'advance_application',
    ],
    deletes: {
      delete_posting: 'DELETE /ats/job_postings/7',
      delete_candidate: 'DELETE /ats/candidates/7',
      delete_application: 'DELETE /ats/applications/7',
    },
  },
  factorial_payroll: {
    register: registerPayrollTool,
    lists: {
      list_supplements: '/payroll/supplements',
      list_tax_ids: '/payroll_employees/identifiers',
      list_family: '/payroll/family_situations',
    },
    gets: {
      get_supplement: '/payroll/supplements',
      get_tax_id: '/payroll_employees/identifiers',
      get_family: '/payroll/family_situations',
    },
  },
};

/** Everything an action needs: without any one of these it sends nothing */
const COMPLETE: Record<string, Record<string, unknown>> = {
  'factorial_employees create': {
    first_name: 'A',
    last_name: 'B',
    email: 'person@example.com',
  },
  'factorial_employees terminate': { id: 7, terminated_on: '2026-03-02' },
  'factorial_work_areas create': { location_id: 1, name: 'A' },
  'factorial_time_off create': {
    employee_id: 7,
    leave_type_id: 1,
    start_on: '2026-03-02',
    finish_on: '2026-03-02',
  },
  'factorial_documents download': { id: 7, output_dir: '/nonexistent' },
};

type Answer = { text: string; isError: boolean };

/** One row per action: tool, action, and what the table says of it */
const rows = (part: 'lists' | 'gets' | 'deletes') =>
  Object.entries(TOOLS).flatMap(([tool, table]) =>
    Object.entries(table[part] ?? {}).map(([action, detail]) => ({ tool, action, detail }))
  );
const needing = Object.entries(TOOLS).flatMap(([tool, table]) =>
  [
    ...(table.needs ?? []),
    ...Object.keys(table.gets ?? {}),
    ...Object.keys(table.deletes ?? {}),
  ].map(action => ({ tool, action }))
);

describe('the actions of the record tools', () => {
  let records: Record<string, Array<{ id: string } & Record<string, unknown>>>;
  let requests: StandInRequest[];
  let client: Client;

  beforeEach(async () => {
    clearCache();
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    records = {};
    requests = [];
    const read = standInFetch(records, requests);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        const answer = await read(input, init);
        // Whatever is removed comes back as the record that was removed
        if ((init?.method ?? 'GET') === 'GET') return answer;
        const removed = { id: '7', deleted: true, assigned: false };
        return Response.json(String(input).includes('bulk_destroy') ? [removed] : removed);
      })
    );
    client = await connect(
      ...Object.values(TOOLS).map(table => table.register),
      registerTimeOffTool
    );
  });

  const call = async (name: string, args: Record<string, unknown>): Promise<Answer> => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ text: string }>).map(part => part.text).join('\n');
    return { text, isError: result.isError === true };
  };
  const sent = () => requests.map(({ method, path }) => `${method} ${path}`);

  it.each(needing)('$tool $action without what it needs is an error', async ({ tool, action }) => {
    const { text, isError } = await call(tool, { action, confirm: true });
    expect(text).toMatch(/^Error: .*(required|has no)/);
    expect(isError).toBe(true);
    expect(sent()).toEqual([]);
  });

  it.each(rows('gets'))('$tool $action reads that record', async ({ tool, action, detail }) => {
    records[detail] = [
      { id: '6', note: 'another' },
      { id: '7', note: 'the one' },
    ];
    const { text, isError } = await call(tool, { action, id: 7 });
    expect(text).toContain('"id": "7"');
    expect(text).toContain('the one');
    expect(text).not.toContain('another');
    expect(isError).toBe(false);
    // The minutes of a project are only in the list
    const minutes = detail === '/project_management/projects' ? [`GET ${detail}`] : [];
    expect(sent().sort()).toEqual([...minutes, `GET ${detail}/7`]);
  });

  it.each(rows('gets'))('$tool $action says when there is none', async ({ tool, action }) => {
    expect((await call(tool, { action, id: 8 })).isError).toBe(true);
  });

  it.each(rows('lists'))('$tool $action lists the records', async ({ tool, action, detail }) => {
    const three = ['41', '42', '43'];
    // The list of tax identifiers is read once for each country
    records[detail] = three.map((id, i) => ({ id, country: ['pt', 'de', 'it'][i] }));
    const { text, isError } = await call(tool, { action });
    expect(isError).toBe(false);
    for (const id of ['41', '42', '43']) expect(text).toContain(`"id":"${id}"`);
    // The time is added up for each person on each project
    const whose = ['/project_management/project_workers'];
    const read = action === 'list_time' ? [detail, ...whose] : [detail];
    expect(new Set(sent())).toEqual(new Set(read.map(path => `GET ${path}`)));
  });

  it.each(rows('deletes'))('$tool $action asks first', async ({ tool, action, detail }) => {
    const first = await call(tool, { action, id: 7 });
    expect(first.text).toContain('confirm');
    expect(first.isError).toBe(false);
    expect(first.text).not.toMatch(/success|removed\./);
    // It reads what it asks about, and writes nothing
    expect(sent().filter(request => !request.startsWith('GET '))).toEqual([]);
    requests.length = 0;
    const second = await call(tool, { action, id: 7, confirm: true });
    expect(second.isError).toBe(false);
    // It reads once more what it removes, to say it in the answer
    expect(sent().filter(request => !request.startsWith('GET '))).toEqual([detail]);
  });

  it.each(
    Object.entries(COMPLETE).flatMap(([name, args]) =>
      Object.keys(args).map(missing => ({ name, missing }))
    )
  )('$name without $missing is an error', async ({ name, missing }) => {
    const [tool, action] = name.split(' ');
    const args = { ...COMPLETE[name], [missing]: undefined };
    const { text, isError } = await call(tool, { action, confirm: true, ...args });
    expect(text).toMatch(new RegExp(`^Error: .*\\b${missing}\\b.* (is|are) required`));
    expect(isError).toBe(true);
    expect(sent()).toEqual([]);
  });

  it('lists the work areas of one location and the contracts of one employee', async () => {
    const both = [
      { id: '41', location_id: '1', employee_id: '1' },
      { id: '42', location_id: '2', employee_id: '2' },
    ];
    records['/locations/work_areas'] = both;
    records['/contracts/contract-versions'] = both;
    for (const [tool, filter] of [
      ['factorial_work_areas', { location_id: 2 }],
      ['factorial_contracts', { employee_id: 2 }],
    ] as const) {
      const { text } = await call(tool, { action: 'list', ...filter });
      expect(text).toContain('"id":"42"');
      expect(text).not.toContain('"id":"41"');
    }
  });

  it.each(Object.entries(TOOLS))('%s has no action outside this table', async (tool, table) => {
    const { tools } = await client.listTools();
    const schema = tools.find(({ name }) => name === tool)?.inputSchema.properties as {
      action: { enum: string[] };
    };
    const { lists, gets, needs, deletes } = table;
    const known = [lists, gets, deletes].flatMap(part => Object.keys(part ?? {}));
    expect([...known, ...(needs ?? [])].sort()).toEqual([...schema.action.enum].sort());
  });
});
