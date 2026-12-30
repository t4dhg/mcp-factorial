/**
 * Employees tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { whoIs } from './people-named.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, askAboutNew, askedFor, whatItWas } from './targets.js';
import { displayName } from '../time-off/approver.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import {
  createdResponse,
  noted,
  notShown,
  requireChange,
  requireDays,
  updateNoted,
} from './saved.js';
import { employeeAlreadyThere } from '../already-there.js';
import { isCalendarDate, monthAndDay, exactValue } from '../utils.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  getUnknownRecordNote,
  listEmployees,
  getEmployee,
  createEmployee,
  updateEmployee,
  terminateEmployee,
} from '../api/index.js';
import { dateString, idParam } from '../schemas/shared.js';

export function registerEmployeesTool(server: McpServer) {
  server.registerTool(
    'factorial_employees',
    {
      title: 'FactorialHR Employees',
      description:
        'Manage employees: list, get, search, create, update, terminate. ' +
        'Search for the person before create: a second create can make a second employee. ' +
        'Factorial documents creating an employee only together with a contract, which this server ' +
        'does not send, so create can be refused',
      inputSchema: {
        action: z
          .enum(['list', 'get', 'search', 'create', 'update', 'terminate'])
          .describe('Action'),
        id: idParam.optional().describe('Employee ID (for get/update/terminate)'),
        query: z
          .string()
          .optional()
          .describe(
            'Words of a name, in any order, with or without accents, or an email or a part of one. ' +
              'The domain counts only with its @ (search, list)'
          ),
        team_id: idParam.optional().describe('Only this team (list, search)'),
        location_id: idParam
          .optional()
          .describe('Location ID. list, search: only the people there'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page (max 100)'),
        first_name: z.string().optional().describe('First name'),
        last_name: z.string().optional().describe('Last name'),
        email: z.string().optional().describe('Email address'),
        birthday_on: z.string().optional().describe('Birthday (YYYY-MM-DD)'),
        gender: z.enum(['male', 'female', 'other']).optional().describe('Gender'),
        nationality: z.string().optional().describe('Nationality'),
        manager_id: idParam.optional().describe('Manager ID. list, search: only their people'),
        joined_from: dateString
          .optional()
          .describe(
            'list, search: only who joined on this day or later, by seniority date, which can precede the contract'
          ),
        joined_to: dateString.optional().describe('list, search: only who joined up to this day'),
        left_from: dateString
          .optional()
          .describe('list, search: only whose last day (terminated_on) is this day or later'),
        left_to: dateString
          .optional()
          .describe('list, search: only whose last day is up to this day'),
        only_active: z
          .boolean()
          .optional()
          .describe('list, search: without those who are not active, such as who has left'),
        birthday_month: z
          .number()
          .int()
          .min(1)
          .max(12)
          .optional()
          .describe('list, search: only whose birthday is in this month'),
        terminated_on: z.string().optional().describe('Last day at the company (YYYY-MM-DD)'),
        termination_reason: z.string().optional().describe('Reason for termination'),
        confirm: z
          .boolean()
          .optional()
          .describe(
            'After its question: terminate, a new email or manager, somebody who may be there already'
          ),
      },
    },
    oneAtATime('factorial_employees', async args => {
      try {
        switch (args.action) {
          case 'list':
          case 'search': {
            if (args.action === 'search' && !args.query) {
              return textResponse('Error: query is required for search action');
            }
            const { joined_from, joined_to, left_from, left_to, birthday_month } = args;
            if (joined_from && joined_to && joined_from > joined_to) {
              return textResponse(
                `Error: joined_from ${joined_from} is after joined_to ${joined_to}. Nothing was read.`
              );
            }
            if (left_from && left_to && left_from > left_to) {
              return textResponse(
                `Error: left_from ${left_from} is after left_to ${left_to}. Nothing was read.`
              );
            }
            const result = await listEmployees({
              joined_from,
              joined_to,
              left_from,
              left_to,
              birthday_month,
              only_active: args.only_active,
              query: args.query || undefined,
              team_id: args.team_id,
              location_id: args.location_id,
              manager_id: args.manager_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(e => ({
              id: e.id,
              name: e.full_name || (displayName(e) ?? e.full_name),
              // Somebody can be found by a name that the full one does not have
              ...(args.query && e.preferred_name && { preferred_name: e.preferred_name }),
              email: e.email,
              // Undefined, so that the answer says when Factorial no longer sends it
              identifier: e.identifier === '' ? null : e.identifier,
              location_id: e.location_id,
              manager_id: e.manager_id,
              active: e.active,
              ...((joined_from ?? joined_to) && {
                seniority_calculation_date: e.seniority_calculation_date,
              }),
              ...(birthday_month && { birthday: monthAndDay(e.birthday_on) }),
              ...(e.terminated_on && { terminated_on: e.terminated_on }),
            }));
            const hidden = result.unlistedTeamMembers;
            const note =
              hidden > 0
                ? `Note: ${hidden} member${hidden === 1 ? '' : 's'} of this team ${hidden === 1 ? 'is' : 'are'} not in the employee list this server can read, so this answer is not the whole team.\n\n`
                : '';
            // The total holds everybody who has left, and reads as how many work here
            const total = result.meta.total;
            const active =
              (result.notActive > 0
                ? `Not active, such as somebody who has left: ${result.notActive} of the ${total} found in all.\n\n`
                : '') +
              (result.activeUnknown > 0
                ? args.only_active
                  ? `Factorial does not say of ${result.activeUnknown} of the people looked at whether they are active, so they are not in this answer.\n\n`
                  : `Factorial does not say of ${result.activeUnknown} of the ${total} found in all whether they are active.\n\n`
                : '') +
              (result.notStarted.length > 0
                ? `Perhaps not working here yet, because their seniority counts from a day that has not come: ${result.notStarted.length} of the ${total} found in all, employee ${result.notStarted.slice(0, 20).join(', ')}${result.notStarted.length > 20 ? ' and others' : ''}.\n\n`
                : '') +
              (result.undated > 0
                ? `Factorial has no readable date that seniority counts from (seniority_calculation_date) for ${result.undated} of the people looked at, so they are not in this answer.\n\n`
                : '') +
              (result.withoutLastDay > 0
                ? `Factorial gives no last day (terminated_on) that can be read for ${result.withoutLastDay} of the people looked at who have left or may have, so they are not in this answer.\n\n`
                : '') +
              (result.withoutBirthday > 0
                ? `Factorial gives no birthday that can be read for ${result.withoutBirthday} of the people looked at, so they are not in this answer.\n\n`
                : '');
            const { team_id, location_id, manager_id } = args;
            const filters = narrowedBy({
              team_id,
              location_id,
              manager_id,
              joined_from,
              joined_to,
              left_from,
              left_to,
              birthday_month,
              only_active: args.only_active || undefined,
            });
            const matching = (args.query ? ` matching "${args.query}"` : '') + filters;
            if (args.query && result.meta.total === 0) {
              const elsewhere =
                filters && `.${filters.replace(' with', ' Without')} there may be somebody.`;
              return textResponse(
                `${note}${active}No employees found${matching}${elsewhere}${await getUnknownRecordNote({ employee: manager_id, location: location_id })}`
              );
            }
            return textResponse(
              `${note}${active}Found ${result.data.length} employees${matching} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary, { of: result.data, fields: ['terminated_on'] })}${result.data.length === 0 ? await getUnknownRecordNote({ employee: manager_id, location: location_id }) : ''}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required for get action');
            const employee = await getEmployee(args.id);
            return textResponse(`Employee details:\n\n${asJson(employee)}`);
          }

          case 'create': {
            if (!args.first_name || !args.last_name || !args.email) {
              return textResponse(
                'Error: first_name, last_name, and email are required for create'
              );
            }
            requireDays({ birthday_on: args.birthday_on });
            const required = {
              first_name: args.first_name,
              last_name: args.last_name,
              email: args.email,
            };
            const optional = {
              birthday_on: args.birthday_on,
              gender: args.gender,
              nationality: args.nationality,
              manager_id: args.manager_id,
              location_id: args.location_id,
            };
            const [there, manager] = await Promise.all([
              employeeAlreadyThere(required),
              whoIs('manager_id', args.manager_id),
            ]);
            const note = [there, manager].filter(Boolean).join(' ');
            if (there) {
              const change = askedFor({ ...required, ...optional });
              const check = checkConfirmation('repeat_employee', args.confirm, undefined, change);
              if (check.needsConfirmation) {
                return textResponse(askAboutNew('repeat_employee', check.message, change, note));
              }
            }
            const record = await noted(createEmployee({ ...required, ...optional }), () => note);
            return createdResponse({
              what: 'Employee',
              record,
              asked: { ...required, ...optional },
              note,
            });
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required for update action');
            const changes = {
              first_name: args.first_name,
              last_name: args.last_name,
              email: args.email,
              birthday_on: args.birthday_on,
              gender: args.gender,
              nationality: args.nationality,
              manager_id: args.manager_id,
              location_id: args.location_id,
            };
            requireChange(changes);
            requireDays({ birthday_on: args.birthday_on });
            const id = args.id;
            const which = whoIs('manager_id', args.manager_id, id);
            if (args.email !== undefined || args.manager_id !== undefined) {
              const change = askedFor(changes);
              const check = checkConfirmation('update_employee', args.confirm, id, change);
              if (check.needsConfirmation) {
                const note = await which;
                return textResponse(
                  await aboutTarget('update_employee', id, check.message, change, note)
                );
              }
            }
            return await updateNoted(
              { what: 'Employee', asked: changes },
              getEmployee(id, { fresh: true }),
              () => updateEmployee(id, changes),
              { which }
            );
          }

          case 'terminate': {
            if (!args.id) return textResponse('Error: id is required for terminate action');
            if (!args.terminated_on) return textResponse('Error: terminated_on is required');
            if (!isCalendarDate(args.terminated_on)) {
              return textResponse(
                'Error: terminated_on must be a date that exists, written YYYY-MM-DD'
              );
            }
            const change =
              `Asked: end the employment on ${args.terminated_on}` +
              (args.termination_reason !== undefined
                ? `, with the reason ${exactValue(args.termination_reason)}.`
                : '.');
            const check = checkConfirmation('terminate_employee', args.confirm, args.id, change);
            if (check.needsConfirmation) {
              return textResponse(
                await aboutTarget('terminate_employee', args.id, check.message, change)
              );
            }
            const was = await whatItWas('terminate_employee', args.id, change);
            const employee = await noted(
              terminateEmployee(args.id, args.terminated_on, args.termination_reason),
              () => was
            );
            const reason = args.termination_reason
              ? notShown({
                  record: employee,
                  asked: { termination_reason: args.termination_reason },
                })
              : [];
            const unsaved =
              reason.length > 0
                ? " Factorial's answer does not show the reason that was given. The end of the employment is recorded all the same: do not send it again."
                : '';
            return textResponse(`Employee terminated.${unsaved} ${was}\n\n${asJson(employee)}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
