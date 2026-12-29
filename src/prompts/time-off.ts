/**
 * Time off prompts.
 */

import { displayName } from '../time-off/approver.js';
import { asJson } from '../tool-utils.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { BALANCE_NOTE } from '../tools/time-off.js';
import { getEmployee, listAllowanceBalances, listLeavesInRange } from '../api/index.js';

/** Leaves given to the report, the latest first */
const LEAVES_IN_REPORT = 10;

export function registerTimeOffPrompts(server: McpServer) {
  server.registerPrompt(
    'time_off_report',
    {
      description: 'Generate a time off report for an employee',
      argsSchema: {
        employee_id: z.string().describe('The employee ID'),
      },
    },
    async ({ employee_id }) => {
      const id = Number(employee_id);
      const [employee, balances, all] = await Promise.all([
        getEmployee(id),
        listAllowanceBalances(id),
        listLeavesInRange([id]),
      ]);
      const leaves = all
        .filter(leave => leave.employee_id === String(id) && leave.deleted_at === null)
        .sort((a, b) => b.start_on.localeCompare(a.start_on));
      const shown = leaves.slice(0, LEAVES_IN_REPORT);

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Generate a time off report for ${displayName(employee) ?? 'employee'} (employee ${id}):\n\n` +
                `Balances today. ${BALANCE_NOTE}\n${asJson(balances)}\n\n` +
                `Leaves, latest start first (${shown.length} of ${leaves.length}; approved is null while a leave is pending):\n${asJson(shown)}`,
            },
          },
        ],
      };
    }
  );
}
