/**
 * Team prompts.
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { getTeam, goneWords, leftUnsaid } from '../api/index.js';
import type { Employee, Team } from '../schemas.js';
import { plainLine, toId } from '../utils.js';
import { displayName, loadEmployeeDirectory } from '../time-off/approver.js';

export function registerTeamPrompts(server: McpServer) {
  server.registerPrompt(
    'summarize_team',
    {
      description: 'Generate a summary of a team including its members and leads',
      argsSchema: {
        team_id: z.string().describe('The team ID to summarize'),
      },
    },
    async ({ team_id }) => {
      // One read of the employees, not one for each member: a member who is not in
      // the list (the key may not see them) is then named by ID, not an error.
      const team: Partial<Team> = await getTeam(toId(team_id));
      const anybody = Boolean(team.lead_ids?.length || team.employee_ids?.length);
      const directory = anybody ? await loadEmployeeDirectory() : new Map<string, Employee>();
      const line = (id: string | number): string => {
        const person = directory.get(String(id));
        if (!person) return `- Employee ${id} (not in the list of employees that can be read)`;
        const gone = goneWords(person);
        const left = person.active === false ? ', no longer active' : gone && `, ${gone}`;
        return `- ${displayName(person) ?? 'No name'} (${plainLine(person.email ?? '') || 'no email'}, employee ${id}${left})`;
      };
      const people = (title: string, ids: Array<string | number> | null | undefined): string =>
        ids
          ? `${title} (${ids.length}):\n${ids.map(line).join('\n') || 'None'}`
          : `${title}: not in Factorial's answer`;

      const unknown = new Set(
        [...(team.lead_ids ?? []), ...(team.employee_ids ?? [])]
          .map(String)
          .filter(
            id =>
              directory.has(id) &&
              directory.get(id)?.active == null &&
              !leftUnsaid(directory.get(id))
          )
      );
      const unsaid = unknown.size
        ? `\n\nWhether these are still active is not in Factorial's answer: employee ${[...unknown].join(', ')}.`
        : '';

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text:
                `Please summarize this team:\n\nTeam: ${plainLine(team.name ?? '') || team_id}\n` +
                `Description: ${plainLine(team.description ?? '') || 'N/A'}\n\n` +
                `${people('Leads', team.lead_ids)}\n\n${people('Members', team.employee_ids)}${unsaid}`,
            },
          },
        ],
      };
    }
  );
}
