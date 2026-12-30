/**
 * Contracts tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { ownEmployeeHint } from '../attendance/identity.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import { plainLine } from '../utils.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  listContracts,
  getEmployeeWithContract,
  listEmployeesByJobRole,
  listEmployeesByJobLevel,
  contractState,
  countContractsInForce,
  hasLeft,
  localToday,
  type EmployeesByJob,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';

const FREQUENCIES = new Set(['yearly', 'monthly', 'weekly', 'daily', 'hourly']);

/** Factorial gives pay in cents, which reads as a hundred times the pay */
const CENTS = 'salary_amount is in cents: divide it by 100.';

function describeByJob(job: string, result: EmployeesByJob): string {
  const note =
    result.undetermined > 0
      ? `\n\nNot complete: ${result.undetermined} more present employees have no contract in force that says whether this applies to them.`
      : '';
  const inactive =
    result.notActive > 0
      ? `\n\nLeft out, whatever their job: ${result.notActive} who are not active, though Factorial gives no last day of theirs.`
      : '';
  return (
    `Found ${result.meta.total ?? result.data.length} present employees ${job} by their contract in force on ${localToday()} ` +
    `(${formatPaginationInfo(result.meta)}). ${CENTS}\n\n${asJson(result.data)}${note}${inactive}`
  );
}

export function registerContractsTool(server: McpServer) {
  server.registerTool(
    'factorial_contracts',
    {
      title: 'FactorialHR Contracts',
      description:
        'Contracts and pay: list (IDs and the day each contract took effect, no pay), get_with_employee (one person with their contract and pay), by_job_role and by_job_level (present employees, each with their contract and pay)',
      inputSchema: {
        action: z
          .enum(['list', 'get_with_employee', 'by_job_role', 'by_job_level'])
          .describe('Action'),
        employee_id: idParam
          .optional()
          .describe(
            'Employee ID (for list/get_with_employee). get_with_employee without it says which is yours, if the server knows'
          ),
        job_role_id: idParam.optional().describe('Job role ID from list_roles (for by_job_role)'),
        job_level_id: idParam
          .optional()
          .describe('Job level ID from list_levels (for by_job_level)'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listContracts(args.employee_id, {
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(c => ({
              id: c.id,
              employee_id: c.employee_id,
              job_title: c.job_title,
              effective_on: c.effective_on,
              ...(c.ends_on && { ends_on: c.ends_on }),
            }));
            return textResponse(
              `Found ${result.data.length} contracts${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['ends_on'] })}`
            );
          }

          case 'get_with_employee': {
            if (!args.employee_id)
              return textResponse(
                `Error: employee_id is required.${ownEmployeeHint(args.employee_id)}`
              );
            const data = await getEmployeeWithContract(args.employee_id);
            const state = data.contract && contractState(data.contract);
            const heading =
              state === null
                ? 'Employee, with no contract on record'
                : state === 'in force'
                  ? hasLeft(data.employee) === true
                    ? 'Employee with their last contract'
                    : 'Employee with contract'
                  : `Employee with no contract in force today (${localToday()}). The contract shown has ${state}`;
            const gone = hasLeft(data.employee);
            const left = gone
              ? gone === 'not active'
                ? 'This person is not active, and Factorial gives no last day of theirs.\n\n'
                : `This person left the company on ${plainLine(data.employee.terminated_on ?? '')}.${data.contract && state !== 'not started' ? ' The contract below is their last, not one in force today.' : ''}\n\n`
              : '';
            const candidates = await countContractsInForce(args.employee_id);
            const note =
              candidates > 1
                ? `Not certain: ${candidates} contracts could be ${gone === true ? 'their last one' : 'the one in force'}, and this is one of them. Use list with employee_id to see them all.\n\n`
                : '';
            const amount = data.contract?.salary_amount;
            const pay =
              typeof amount === 'number'
                ? `\n\n${CENTS} Here it is ${(amount / 100).toFixed(2)}${FREQUENCIES.has(String(data.contract?.salary_frequency)) ? ` ${data.contract?.salary_frequency}` : ''}.`
                : '';
            return textResponse(`${left}${note}${heading}:${pay}\n\n${asJson(data)}`);
          }

          case 'by_job_role': {
            if (!args.job_role_id) return textResponse('Error: job_role_id is required');
            const result = await listEmployeesByJobRole(args.job_role_id, {
              page: args.page,
              limit: args.limit,
            });
            return textResponse(describeByJob(`with job role ${args.job_role_id}`, result));
          }

          case 'by_job_level': {
            if (!args.job_level_id) return textResponse('Error: job_level_id is required');
            const result = await listEmployeesByJobLevel(args.job_level_id, {
              page: args.page,
              limit: args.limit,
            });
            return textResponse(describeByJob(`at job level ${args.job_level_id}`, result));
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
