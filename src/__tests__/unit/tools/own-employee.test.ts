import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerContractsTool } from '../../../tools/contracts.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { registerTimeOffTool } from '../../../tools/time-off.js';
import { registerTrainingTool } from '../../../tools/training.js';
import { callText, connect, standInFetch, type StandInRequest } from '../../helpers/stand-in.js';

const login = vi.hoisted(() => ({ employee_id: undefined as string | undefined }));
vi.mock('../../../auth/mode.js', async original => {
  const actual = await original<typeof import('../../../auth/mode.js')>();
  return {
    ...actual,
    getUserLogin: () => (login.employee_id ? { employee_id: login.employee_id } : undefined),
  };
});

/** Actions that need an employee, called without one */
const ACTIONS: Array<[string, (server: McpServer) => void, Record<string, unknown>]> = [
  ['factorial_contracts', registerContractsTool, { action: 'get_with_employee' }],
  ['factorial_documents', registerDocumentsTool, { action: 'get_by_employee' }],
  ['factorial_documents', registerDocumentsTool, { action: 'download_payslips', output_dir: 'x' }],
  ['factorial_projects', registerProjectsTool, { action: 'assign_worker', project_id: 1 }],
  ['factorial_training', registerTrainingTool, { action: 'enroll', training_id: 1 }],
  [
    'factorial_time_off',
    registerTimeOffTool,
    { action: 'create', leave_type_id: 1, start_on: '2026-06-15', finish_on: '2026-06-15' },
  ],
];

describe('an action that needs an employee and gets none', () => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    login.employee_id = undefined;
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/timeoff/allowances': [{ id: '1' }],
          '/timeoff/allowance_stats': [{ id: '1', allowance_id: '1', employee_id: '8' }],
        },
        requests
      )
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(ACTIONS)('%s names the ID of the caller and sends nothing', async (tool, add, args) => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '42');
    const text = await callText(await connect(add), tool, args);
    expect(text).toMatch(
      /^Error: .*employee_id.* required\. This server is set up with 42 as your own employee ID; for any/
    );
    expect(requests).toEqual([]);
  });

  it.each(ACTIONS.filter(([, , args]) => Object.keys(args).length > 1 && !('output_dir' in args)))(
    '%s does not name it beside an employee who was given',
    async (tool, add, args) => {
      vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '42');
      const text = await callText(await connect(add), tool, {
        action: args.action,
        employee_id: 7,
      });
      expect(text).toMatch(/^Error: .*required\.$/);
      expect(requests).toEqual([]);
    }
  );

  it('goes by the login and not by the setting', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '42');
    login.employee_id = '9';
    for (const [tool, add, args] of ACTIONS) {
      const text = await callText(await connect(add), tool, args);
      expect(text).toContain('with 9 as your own');
      expect(text).not.toContain('42');
    }
  });

  it.each([
    ['', ''],
    ['nobody', ' (FACTORIAL_EMPLOYEE_ID must be a positive integer employee id, got "nobody")'],
  ])('says that it does not know the caller, and why, when that is %j', async (id, why) => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', id);
    const [tool, add, args] = ACTIONS[0];
    for (const text of [
      await callText(await connect(add), tool, args),
      await callText(await connect(registerTimeOffTool), 'factorial_time_off', {
        action: 'list_allowances',
      }),
    ]) {
      expect(text).toContain(`This server does not know which employee you are${why}`);
      expect(text).toContain(': find the ID with factorial_employees search.');
    }
  });

  it('says it beside the rules, and not beside the balances of somebody', async () => {
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '42');
    const client = await connect(registerTimeOffTool);
    const ask = (more: object) =>
      callText(client, 'factorial_time_off', { action: 'list_allowances', ...more });
    const rules = await ask({});
    expect(rules).toContain('with 42 as your own employee ID;');
    expect(rules).toContain('Found 1 ');
    for (const [employee_id, answer] of [
      [7, 'Factorial returned no time-off balance for employee 7.'],
      [8, 'Time-off balances of employee 8 today (1).'],
    ]) {
      const balances = await ask({ employee_id });
      expect(balances).toContain(answer);
      expect(balances).not.toContain('42');
    }
  });
});
