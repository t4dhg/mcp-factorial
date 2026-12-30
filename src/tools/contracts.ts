/**
 * Contracts tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { ownEmployeeHint } from '../attendance/identity.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import { inTime, plainLine } from '../utils.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  listContracts,
  listContractsEnding,
  getEmployeeWithContract,
  listEmployeesByJobRole,
  listEmployeesByJobLevel,
  contractState,
  countContractsInForce,
  hasLeft,
  localToday,
  type EmployeesByJob,
  type EmployeeWithContract,
  getUnknownIdNote,
} from '../api/index.js';
import { dateString, idParam } from '../schemas/shared.js';
import { displayName, loadEmployeeDirectory } from '../time-off/approver.js';

/** Longest wait for what only helps the reader */
const EXTRA_READ_MS = 5_000;

const FREQUENCIES = new Set(['yearly', 'monthly', 'weekly', 'daily', 'hourly']);

/** Factorial gives pay in cents, which reads as a hundred times the pay */
const CENTS = 'salary_amount is in cents: divide it by 100.';
/** Its reference says hours, and it sends hundredths of them */
const HOURS = 'working_hours is in hundredths of an hour: 4000 is 40 hours.';

/** Who somebody is, and their pay with the hours that it is for */
const shortRow = ({ employee, contract, contracts_in_force }: EmployeeWithContract) => ({
  employee_id: employee.id,
  name: displayName(employee),
  ...(employee.terminated_on && { terminated_on: employee.terminated_on }),
  ...(employee.active === false && { active: false }),
  contract_id: contract?.id,
  effective_on: contract?.effective_on,
  ends_on: contract?.ends_on,
  // Which of the levels of a role; a newer contract has the node instead
  ...(contract?.job_catalog_level_id
    ? { job_catalog_level_id: contract.job_catalog_level_id }
    : contract?.job_catalog_tree_node_uuid && {
        job_catalog_tree_node_uuid: contract.job_catalog_tree_node_uuid,
      }),
  salary_amount: contract?.salary_amount,
  ...(contract?.salary_currency && { salary_currency: contract.salary_currency }),
  salary_frequency: contract?.salary_frequency,
  working_hours: contract?.working_hours,
  working_hours_frequency: contract?.working_hours_frequency,
  ...(contracts_in_force && { contracts_in_force }),
});

function describeByJob(job: string, result: EmployeesByJob, compact: boolean): string {
  const list = asJson(compact ? result.data.map(shortRow) : result.data);
  const note =
    result.undetermined > 0
      ? `\n\nNot complete: ${result.undetermined} more present employees have no contract in force, or none that settles whether this applies to them.`
      : '';
  const several = result.data.some(row => row.contracts_in_force)
    ? '\n\nNot certain where contracts_in_force is given: that many contracts could be the one in force, and the contract, pay and hours are of one of them. Use list with employee_id to see their days.'
    : '';
  const inactive =
    result.notActive > 0
      ? `\n\nLeft out, whatever their job: ${result.notActive} who are not active, though Factorial gives no last day of theirs.`
      : '';
  const unsent =
    result.unsent.length > 0
      ? `\n\nNot certain that everybody here is still in the company: Factorial did not send ${result.unsent.join(' or ')} of anybody, and may have renamed it.`
      : '';
  return (
    `Found ${result.meta.total ?? result.data.length} present employees ${job} by their contract in force on ${localToday()} ` +
    `(${formatPaginationInfo(result.meta)}). ${CENTS} ${HOURS}${compact && result.data.length > 0 ? ' These are short rows: fields "full" gives everything about each employee and contract.' : ''}\n\n${list}${several}${note}${inactive}${unsent}`
  );
}

export function registerContractsTool(server: McpServer) {
  server.registerTool(
    'factorial_contracts',
    {
      title: 'FactorialHR Contracts',
      description:
        'Contracts and pay: list (IDs and the day each contract took effect, no pay; with ends_from or ends_to whose contract ends in those days), get_with_employee (one person with their contract and pay), by_job_role and by_job_level (present employees, each with their contract and pay)',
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
        fields: z
          .enum(['full', 'compact'])
          .optional()
          .default('compact')
          .describe('by_job_role/by_job_level: "compact" is name, level, dates, pay and hours'),
        ends_from: dateString
          .optional()
          .describe('list: only contracts whose last day (ends_on) is this day or later'),
        ends_to: dateString
          .optional()
          .describe('list: only contracts whose last day is up to this day'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list': {
            const { ends_from, ends_to, employee_id } = args;
            if (ends_from ?? ends_to) {
              if (ends_from && ends_to && ends_from > ends_to) {
                return textResponse(
                  `Error: ends_from ${ends_from} is after ends_to ${ends_to}. Nothing was read.`
                );
              }
              const [ending, directory] = await Promise.all([
                listContractsEnding(
                  { from: ends_from, to: ends_to, employeeId: employee_id },
                  { page: args.page, limit: args.limit }
                ),
                inTime(loadEmployeeDirectory(), EXTRA_READ_MS).catch(() => null),
              ]);
              const rows = ending.data.map(({ contract, replaced_by, followed_by }) => {
                const person = directory?.get(String(contract.employee_id));
                return {
                  id: contract.id,
                  employee_id: contract.employee_id,
                  employee_name: displayName(person),
                  ...(person?.active === false && { active: false }),
                  ...(person?.terminated_on && { terminated_on: person.terminated_on }),
                  job_title: contract.job_title,
                  effective_on: contract.effective_on,
                  ends_on: contract.ends_on,
                  ...(replaced_by && { replaced_by }),
                  ...(followed_by && { followed_by }),
                };
              });
              const names = directory
                ? ''
                : 'The employees could not be read, so whose contracts these are is given by the ID alone, and not who has left.\n\n';
              return textResponse(
                `${names}Found ${rows.length} contracts${narrowedBy({ employee_id, ends_from, ends_to })} (${formatPaginationInfo(ending.meta)}), the first to end first. ` +
                  'A contract without a last day in Factorial is not here. replaced_by is a later contract of the same person that took effect by that day (of several from the same day, the one that ends last), so go by its ends_on, not by that of this row; null is no last day. followed_by is the contract of the same person that is in force on the day after.' +
                  `\n\n${asJson(rows)}${rows.length === 0 ? await getUnknownIdNote(employee_id) : ''}`
              );
            }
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
              `Found ${result.data.length} contracts${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['ends_on'] })}${result.data.length === 0 ? await getUnknownIdNote(args.employee_id) : ''}`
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
                ? `\n\n${CENTS} Here it is ${(amount / 100).toFixed(2)}${FREQUENCIES.has(String(data.contract?.salary_frequency)) ? ` ${data.contract?.salary_frequency}.` : `.${data.contract?.salary_frequency === undefined ? ' Factorial did not send how often it is paid (salary_frequency).' : ''}`}`
                : '';
            const time = typeof data.contract?.working_hours === 'number' ? `\n\n${HOURS}` : '';
            // A number under another name can count in another unit
            const contract = data.contract as Record<string, unknown> | undefined | null;
            const lost = ['salary_amount', 'working_hours'].filter(
              field => contract && contract[field] === undefined
            );
            const units =
              lost.length > 0
                ? `\n\nFactorial did not send ${lost.join(' or ')} of this contract, and may have renamed it. In which unit a number under another name counts is not known.`
                : '';
            return textResponse(
              `${left}${note}${heading}:${pay}${time}${units}\n\n${asJson(data)}`
            );
          }

          case 'by_job_role': {
            if (!args.job_role_id) return textResponse('Error: job_role_id is required');
            const result = await listEmployeesByJobRole(args.job_role_id, {
              page: args.page,
              limit: args.limit,
            });
            const compact = args.fields === 'compact';
            return textResponse(
              describeByJob(`with job role ${args.job_role_id}`, result, compact)
            );
          }

          case 'by_job_level': {
            if (!args.job_level_id) return textResponse('Error: job_level_id is required');
            const result = await listEmployeesByJobLevel(args.job_level_id, {
              page: args.page,
              limit: args.limit,
            });
            const compact = args.fields === 'compact';
            return textResponse(
              describeByJob(`at job level ${args.job_level_id}`, result, compact)
            );
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
