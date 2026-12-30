/**
 * Locations tool registration
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { recordAlreadyThere } from '../already-there.js';
import * as z from 'zod';
import { oneAtATime } from './one-at-a-time.js';
import { checkConfirmation } from './shared.js';
import { aboutTarget, whatItWas } from './targets.js';
import { asJson, textResponse, formatToolError } from '../tool-utils.js';
import { createdResponse, noted, requireChange, updateNoted } from './saved.js';
import { formatPaginationInfo } from '../pagination.js';
import {
  listLocations,
  getLocation,
  createLocation,
  updateLocation,
  deleteLocation,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';

export function registerLocationsTool(server: McpServer) {
  server.registerTool(
    'factorial_locations',
    {
      title: 'FactorialHR Locations',
      description: 'Manage locations: list, get, create, update, delete',
      inputSchema: {
        action: z.enum(['list', 'get', 'create', 'update', 'delete']).describe('Action'),
        id: idParam.optional().describe('Location ID (for get/update/delete)'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
        name: z.string().optional().describe('Location name'),
        address_line_1: z.string().optional().describe('Address line 1'),
        address_line_2: z.string().optional().describe('Address line 2'),
        city: z.string().optional().describe('City'),
        state: z.string().optional().describe('State/province'),
        postal_code: z.string().optional().describe('Postal code'),
        country: z.string().optional().describe('Country code (e.g., ES, US)'),
        phone_number: z.string().optional().describe('Phone number'),
        timezone: z
          .string()
          .optional()
          .describe(
            'Time zone, e.g. Europe/Madrid. To create, Factorial requires it and the country'
          ),
        confirm: z.boolean().optional().describe('Confirm delete'),
      },
    },
    oneAtATime('factorial_locations', async args => {
      try {
        switch (args.action) {
          case 'list': {
            const result = await listLocations({ page: args.page, limit: args.limit });
            const summary = result.data.map(l => ({
              id: l.id,
              name: l.name,
              city: l.city,
              country: l.country,
            }));
            return textResponse(
              `Found ${result.data.length} locations (${formatPaginationInfo(result.meta)}):\n\n${asJson(summary)}`
            );
          }

          case 'get': {
            if (!args.id) return textResponse('Error: id is required');
            const location = await getLocation(args.id);
            return textResponse(`Location details:\n\n${asJson(location)}`);
          }

          case 'create': {
            if (!args.name) return textResponse('Error: name is required');
            const asked = {
              name: args.name,
              address_line_1: args.address_line_1,
              address_line_2: args.address_line_2,
              city: args.city,
              state: args.state,
              postal_code: args.postal_code,
              country: args.country,
              phone_number: args.phone_number,
              timezone: args.timezone,
            };
            const note = await recordAlreadyThere('location', asked);
            const record = await noted(createLocation({ ...asked, name: args.name }), () => note);
            return createdResponse({ what: 'Location', record, asked, note });
          }

          case 'update': {
            if (!args.id) return textResponse('Error: id is required');
            const asked = {
              name: args.name,
              address_line_1: args.address_line_1,
              address_line_2: args.address_line_2,
              city: args.city,
              state: args.state,
              postal_code: args.postal_code,
              country: args.country,
              phone_number: args.phone_number,
              timezone: args.timezone,
            };
            requireChange(asked);
            const id = args.id;
            return await updateNoted(
              { what: 'Location', asked },
              getLocation(id, { fresh: true }),
              () => updateLocation(id, asked)
            );
          }

          case 'delete': {
            if (!args.id) return textResponse('Error: id is required');
            const check = checkConfirmation('delete_location', args.confirm, args.id);
            if (check.needsConfirmation) {
              return textResponse(await aboutTarget('delete_location', args.id, check.message));
            }
            const was = await whatItWas('delete_location', args.id);
            await deleteLocation(args.id);
            return textResponse(`Location ${args.id} deleted successfully. ${was}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    })
  );
}
