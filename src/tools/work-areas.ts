/**
 * Work Areas tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import { formatPaginationInfo } from '../pagination.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import { createdResponse, noted, readBefore, requireChange, updateNoted } from './saved.js';
import {
  getUnknownRecordNote,
  listWorkAreas,
  getWorkArea,
  createWorkArea,
  updateWorkArea,
  archiveWorkArea,
  unarchiveWorkArea,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';

export function registerWorkAreasTool(server: McpServer) {
  server.registerTool(
    'factorial_work_areas',
    {
      title: 'FactorialHR Work Areas',
      description:
        'Manage work areas within locations. update cannot move a work area to another location. ' +
        'Factorial documents no description for a work area, so check the answer of a write.',
      inputSchema: {
        action: z
          .enum(['list', 'get', 'create', 'update', 'archive', 'unarchive'])
          .describe('Action'),
        id: idParam.optional().describe('Work area ID'),
        location_id: idParam.optional().describe('Location ID'),
        name: z.string().optional().describe('Work area name'),
        description: z.string().optional().describe('Description'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    oneAtATime('factorial_work_areas', async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listWorkAreas({
              location_id: args.location_id,
              page: args.page,
              limit: args.limit,
            });
            const summary = result.data.map(w => ({
              id: w.id,
              name: w.name,
              location_id: w.location_id,
              // The reference does not promise this field, so its absence means no
              archived: Boolean(w.archived_at),
            }));
            return textResponse(
              `Found ${summary.length} work areas${narrowedBy({ location_id: args.location_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}${result.data.length === 0 ? await getUnknownRecordNote({ location: args.location_id }) : ''}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const workArea = await getWorkArea(args.id);
            return textResponse(`Work area details:\n\n${asJson(workArea)}`);
          }

          case 'create': {
            if (!args.location_id || !args.name) {
              return textResponse('Error: location_id and name are required');
            }
            const asked = {
              location_id: args.location_id,
              name: args.name,
              description: args.description,
            };
            const note = await recordAlreadyThere('work area', asked);
            const record = await noted(
              createWorkArea({
                ...asked,
                location_id: args.location_id,
                name: args.name,
              }),
              () => note
            );
            return createdResponse({ what: 'Work area', record, asked, note });
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = { name: args.name, description: args.description };
            requireChange(asked);
            const id = args.id;
            return await updateNoted(
              { what: 'Work area', asked },
              getWorkArea(id, { fresh: true }),
              () => updateWorkArea(id, asked)
            );
          }

          case 'archive': {
            if (!args.id) return textResponse('Error: id is required');
            const before = await readBefore(getWorkArea(args.id, { fresh: true }));
            const already = before?.archived_at ? ' It was archived before as well.' : '';
            const workArea = await noted(archiveWorkArea(args.id), () => already.trim());
            return textResponse(
              `Work area archived${already ? `.${already}` : ':'}\n\n${asJson(workArea)}`
            );
          }

          case 'unarchive': {
            if (!args.id) return textResponse('Error: id is required');
            const before = await readBefore(getWorkArea(args.id, { fresh: true }));
            // Factorial does not promise the field, so only an empty one says it
            const already =
              before?.archived_at === null ? ' It was not archived before either.' : '';
            const workArea = await noted(unarchiveWorkArea(args.id), () => already.trim());
            return textResponse(
              `Work area unarchived${already ? `.${already}` : ':'}\n\n${asJson(workArea)}`
            );
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
