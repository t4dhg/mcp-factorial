/**
 * Teams tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { goneAmong, peopleAsNamed, unknownAmong } from './people-named.js';
import { inputArray, idParam } from '../schemas/shared.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, askedFor, whatItWas } from './targets.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import { createdResponse, noted, requireChange, updateNoted } from './saved.js';
import { formatPaginationInfo } from '../pagination.js';
import type { Employee, Team } from '../schemas.js';
import { inTime, type Id } from '../utils.js';
import { displayName } from '../time-off/approver.js';
import {
  listTeams,
  getPeople,
  getTeam,
  createTeam,
  updateTeam,
  deleteTeam,
  goneWords,
  leftUnsaid,
  getUnknownIdNote,
} from '../api/index.js';

/**
 * A team with who its members and leads are, a line each. Their IDs are in those
 * lines, so the lists of IDs are left out, unless the names could not be read.
 */
async function teamInFull(team: Team): Promise<string> {
  const whole = asJson(team);
  // Undefined when Factorial did not send the field, so that nothing is said about it
  const [members, leads] = [team.employee_ids, team.lead_ids].map(ids =>
    Array.isArray(ids) ? ids.map(String) : undefined
  );
  const unsent =
    (members ? '' : '\n\nFactorial sent no members for this team, so who is in it is not known.') +
    (leads ? '' : '\n\nFactorial sent no leads for this team, so who leads it is not known.');
  const ids = [...new Set([...(members ?? []), ...(leads ?? [])])];
  if (ids.length === 0) return whole + unsent;
  const people = await getPeople();
  if (people.size === 0) return `${whole}${unsent}\n\nThe names of its people could not be read.`;
  const rows = ids.map(id => {
    const person = people.get(id);
    return {
      id,
      name: displayName(person),
      ...(leads?.includes(id) && { lead: true }),
      ...(members && !members.includes(id) && { member: false }),
      ...(person?.active === false && { active: false }),
      ...(leftUnsaid(person) && { has_left: true }),
    };
  });
  const unlisted = ids.filter(id => !people.has(id)).join(', ');
  const unknown = unlisted ? `\n\nNot in the list of employees: ${unlisted}.` : '';
  const listed = ids.flatMap(id => people.get(id) ?? []);
  const marks = { of: listed, fields: listed.length > 0 ? ['active'] : [] };
  const rest = { ...team, employee_ids: undefined, lead_ids: undefined };
  const which = !members
    ? 'Its leads'
    : !leads
      ? 'Its members'
      : 'Its people (a member, unless member is false; a lead where lead is true)';
  return `${asJson(rest)}${unsent}\n\n${which}:\n${asJson(rows, marks)}${unknown}`;
}

/** How long a question waits for the team, so that it comes before the client gives up */
const TEAM_WAIT_MS = 12_000;

/** Who a new list of members or leads takes out of the team and who comes in, with their names */
async function whoComesAndGoes(
  id: Id,
  asked: { employee_ids?: Id[]; lead_ids?: Id[] }
): Promise<string> {
  const [team, names] = await Promise.all([
    inTime(getTeam(id, { fresh: true }), TEAM_WAIT_MS).catch(() => undefined),
    peopleAsNamed(),
  ]);
  const people = (ids: string[]) =>
    ids.length === 0
      ? 'nobody'
      : ids.map(one => `${one} ${names.get(one) ?? ''}`.trim()).join('; ');
  const lines = (['employee_ids', 'lead_ids'] as const).flatMap(field => {
    const wanted = asked[field]?.map(String);
    if (!wanted) return [];
    // The same people in another order are no other question
    const now = team?.[field]
      ?.map(String)
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const what = field === 'employee_ids' ? 'members' : 'leads';
    return now
      ? `Of the ${what}, taken out: ${people(now.filter(one => !wanted.includes(one)))}. New: ${people(wanted.filter(one => !now.includes(one)))}.`
      : `Who the ${what} are now could not be read, so who is taken out is not known.`;
  });
  return lines.join('\n');
}

export function registerTeamsTool(server: McpServer) {
  server.registerTool(
    'factorial_teams',
    {
      title: 'FactorialHR Teams',
      description:
        'Manage teams: list, get, create, update, delete. list with employee_id gives the teams ' +
        'that count one person as a member (a lead only if also a member), and get the members and leads of one team, with their names. Factorial does not document lead_ids ' +
        'and employee_ids for create and update, so check the answer.',
      inputSchema: {
        action: z.enum(['list', 'get', 'create', 'update', 'delete']).describe('Action'),
        id: idParam.optional().describe('Team ID (for get/update/delete)'),
        employee_id: idParam.optional().describe('Only the teams this employee is in (list)'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        name: z.string().optional().describe('Team name'),
        description: z.string().optional().describe('Team description'),
        lead_ids: inputArray(idParam)
          .optional()
          .describe('Team lead employee IDs. An update replaces the whole list: include who stays'),
        employee_ids: inputArray(idParam)
          .optional()
          .describe('Member employee IDs. An update replaces the whole list: include who stays'),
        confirm: z
          .boolean()
          .optional()
          .describe('After its question: delete, or an update of who is in it'),
      },
    },
    oneAtATime('factorial_teams', async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listTeams({
              employee_id: args.employee_id,
              page: args.page,
              limit: args.limit,
            });
            // Factorial keeps people who have left in their team (verified live)
            const anybody = result.data.some(t => t.employee_ids?.length || t.lead_ids?.length);
            const people = anybody ? await getPeople() : new Map<string, Employee>();
            const notActive = (ids: Team['employee_ids'] | null | undefined) =>
              (ids ?? []).filter(id => goneWords(people.get(String(id))) !== '');
            const summary = result.data.map(t => {
              const [gone, leads] = [notActive(t.employee_ids), notActive(t.lead_ids)];
              return {
                id: t.id,
                name: t.name,
                lead_ids: t.lead_ids,
                ...(leads.length > 0 && { inactive_lead_ids: leads }),
                employee_count: t.employee_ids?.length ?? null,
                ...(gone.length > 0 && { inactive_count: gone.length }),
              };
            });
            const unread = new Set(
              result.data
                .flatMap(t => [...(t.employee_ids ?? []), ...(t.lead_ids ?? [])])
                .map(String)
                .filter(
                  id => typeof people.get(id)?.active !== 'boolean' && !leftUnsaid(people.get(id))
                )
            ).size;
            const counted =
              (summary.some(t => 'inactive_count' in t)
                ? '\n\nemployee_count is everybody on record in the team. inactive_count of them are not active, or their last day has passed.'
                : '') +
              (unread > 0
                ? `\n\nNo answer from Factorial says of ${unread} of the people and leads of these teams whether they are active, so inactive_count and inactive_lead_ids may leave somebody out.`
                : '');
            const unsure =
              result.membersUnknown.length > 0
                ? `\n\nFactorial sent no members for team(s) ${result.membersUnknown.join(', ')}, so ` +
                  (args.employee_id === undefined
                    ? 'how many people are in them is not known.'
                    : `whether employee ${args.employee_id} is in them is not known.`)
                : '';
            return textResponse(
              `Found ${result.data.length} teams${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}${counted}${unsure}${result.data.length === 0 ? await getUnknownIdNote(args.employee_id) : ''}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const team = await getTeam(args.id);
            return textResponse(`Team details:\n\n${await teamInFull(team)}`);
          }

          case 'create': {
            if (!args.name) return textResponse('Error: name is required');
            const asked = {
              name: args.name,
              description: args.description,
              lead_ids: args.lead_ids,
              employee_ids: args.employee_ids,
            };
            const notes = await Promise.all([
              recordAlreadyThere('team', asked),
              goneAmong(args.lead_ids, args.employee_ids),
              unknownAmong(args.lead_ids, args.employee_ids),
            ]);
            const note = notes.filter(Boolean).join(' ');
            const record = await noted(createTeam({ ...asked, name: args.name }), () => note);
            return createdResponse({ what: 'Team', record, asked, note });
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = {
              name: args.name,
              description: args.description,
              lead_ids: args.lead_ids,
              employee_ids: args.employee_ids,
            };
            requireChange(asked);
            const id = args.id;
            const lists = args.employee_ids ?? args.lead_ids;
            if (lists) {
              // Who goes is part of the question: it is another one when the team is another by then
              const change = `${askedFor(asked)}\n${await whoComesAndGoes(id, asked)}`;
              const check = checkConfirmation('update_team', args.confirm, id, change);
              if (check.needsConfirmation) {
                const note = await unknownAmong(args.lead_ids, args.employee_ids);
                return textResponse(
                  await aboutTarget('update_team', id, check.message, change, note)
                );
              }
            }
            return await updateNoted(
              { what: 'Team', asked },
              getTeam(id, { fresh: true }),
              () => updateTeam(id, asked),
              {
                which: unknownAmong(args.lead_ids, args.employee_ids),
                names: lists && peopleAsNamed(),
              }
            );
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_team', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_team', args.id, check.message));
            }
            const was = await whatItWas('delete_team', args.id);
            await deleteTeam(args.id);
            return textResponse(`Team ${args.id} deleted successfully. ${was}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
