/**
 * Teams tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { inputArray } from '../schemas/shared.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, whatItWas } from './targets.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import { createdResponse, noted, requireChange, updateNoted } from './saved.js';
import { formatPaginationInfo } from '../pagination.js';
import { listTeams, getTeam, createTeam, updateTeam, deleteTeam } from '../api/index.js';

export function registerTeamsTool(server: McpServer) {
  server.registerTool(
    'factorial_teams',
    {
      title: 'FactorialHR Teams',
      description:
        'Manage teams: list, get, create, update, delete. list with employee_id gives the teams ' +
        'that count one person as a member (a lead only if also a member), and get the members of one team. Factorial does not document lead_ids ' +
        'and employee_ids for create and update, so check the answer.',
      inputSchema: {
        action: z.enum(['list', 'get', 'create', 'update', 'delete']).describe('Action'),
        id: z.number().optional().describe('Team ID (for get/update/delete)'),
        employee_id: z.number().optional().describe('Only the teams this employee is in (list)'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        name: z.string().optional().describe('Team name'),
        description: z.string().optional().describe('Team description'),
        lead_ids: inputArray(z.number())
          .optional()
          .describe(
            'Team lead employee IDs. An update sends them as the whole list, so include who stays'
          ),
        employee_ids: inputArray(z.number())
          .optional()
          .describe(
            'Member employee IDs. An update sends them as the whole list, so include who stays'
          ),
        confirm: z.boolean().optional().describe('Confirm delete'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listTeams({
              employee_id: args.employee_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(t => ({
              id: t.id,
              name: t.name,
              lead_ids: t.lead_ids,
              employee_count: t.employee_ids?.length ?? null,
            }));
            const unsure =
              result.membersUnknown.length > 0
                ? `\n\nFactorial sent no members for team(s) ${result.membersUnknown.join(', ')}, so whether employee ${args.employee_id} is in them is not known.`
                : '';
            return textResponse(
              `Found ${result.data.length} teams${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}${unsure}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const team = await getTeam(args.id);
            return textResponse(`Team details:\n\n${asJson(team)}`);
          }

          case 'create': {
            if (!args.name) return textResponse('Error: name is required');
            const asked = {
              name: args.name,
              description: args.description,
              lead_ids: args.lead_ids,
              employee_ids: args.employee_ids,
            };
            const note = await recordAlreadyThere('team', asked);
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
            return await updateNoted({ what: 'Team', asked }, getTeam(id, { fresh: true }), () =>
              updateTeam(id, asked)
            );
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_team', args.confirm);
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
    }
  );
}
