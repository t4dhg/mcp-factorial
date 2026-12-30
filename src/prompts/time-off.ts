/**
 * Time off prompts.
 */

import { displayName } from '../time-off/approver.js';
import { hoursOf } from '../attendance/planner.js';
import { asJson } from '../tool-utils.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { balanceNote, hoursNotSaid, whoseBalance } from '../tools/time-off.js';
import { getUserMessage } from '../errors.js';
import { inTime, plainLine, PROMPT_WAIT_MS, toId, validateId } from '../utils.js';
import {
  getEmployee,
  getLeaveTypeNames,
  goneWords,
  leftUnsaid,
  listAllowanceBalances,
  listLeavesInRange,
} from '../api/index.js';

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
      // Before the reads: a filter by nothing could be read as no filter
      const id = validateId(toId(employee_id), 'employee');
      const [employee, balances, all] = await Promise.all([
        inTime(getEmployee(id), PROMPT_WAIT_MS, 'the employee'),
        inTime(listAllowanceBalances([id]), PROMPT_WAIT_MS).catch(getUserMessage),
        inTime(listLeavesInRange([id]), PROMPT_WAIT_MS, 'the leaves').catch((e: unknown) => ({
          e,
        })),
      ]);
      const missing = 'e' in all ? getUserMessage(all.e) : undefined;
      // With neither of them read there is nothing to report
      if ('e' in all && typeof balances === 'string') throw all.e;
      const leaves = ('e' in all ? [] : all)
        .filter(leave => leave.employee_id === String(id) && leave.deleted_at === null)
        .sort((a, b) => b.start_on.localeCompare(a.start_on));
      const latest = leaves.slice(0, LEAVES_IN_REPORT);
      const typeNames = latest.length > 0 ? await getLeaveTypeNames(latest) : [];
      const shown = latest.map((leave, i) => ({
        ...leave,
        ...hoursOf(leave),
        leave_type_name: typeNames[i],
      }));

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Generate a time off report for ${displayName(employee) ?? 'employee'} (employee ${id}${employee.active === false ? ', no longer active' : leftUnsaid(employee) ? `, ${goneWords(employee)}` : employee.active ? '' : ', not known whether active'}):\n\n` +
                (typeof balances === 'string'
                  ? `The balances could not be read, so say that they are missing: ${plainLine(balances)}\n\n`
                  : balances.length === 0
                    ? 'Factorial gives no balance of this person, which is not a balance of 0.\n\n'
                    : `Balances today. ${[whoseBalance(employee), balanceNote(balances)].filter(Boolean).join(' ')}\n${asJson(balances)}\n\n`) +
                (missing !== undefined
                  ? `The leaves could not be read, so say that they are missing, and not that there are none: ${plainLine(missing)}`
                  : `Leaves, latest start first (${shown.length} of ${leaves.length}; approved is null while a leave is pending and false when it was not granted, so do not count it as time off; leave_type_name is null when there is no type or it could not be read, finish_on while a leave has no end):\n${asJson(shown)}${hoursNotSaid(latest)}`),
            },
          },
        ],
      };
    }
  );
}
