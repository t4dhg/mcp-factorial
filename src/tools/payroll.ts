/**
 * Payroll tool registration (Read-only)
 */

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { formatPaginationInfo } from '../pagination.js';
import { asJson, textResponse, formatToolError, narrowedBy } from '../tool-utils.js';
import {
  listPayrollSupplements,
  getPayrollSupplement,
  listTaxIdentifiers,
  getTaxIdentifier,
  listFamilySituations,
  getFamilySituation,
} from '../api/index.js';
import { idParam } from '../schemas/shared.js';
import { withPeople } from './with-people.js';

export function registerPayrollTool(server: McpServer) {
  server.registerTool(
    'factorial_payroll',
    {
      title: 'FactorialHR Payroll',
      description:
        'View payroll data: supplements, tax identifiers, family situations (read-only). Factorial ' +
        'documents no request for one family situation, so prefer list_family to get_family.',
      inputSchema: {
        action: z
          .enum([
            'list_supplements',
            'get_supplement',
            'list_tax_ids',
            'get_tax_id',
            'list_family',
            'get_family',
          ])
          .describe('Action'),
        id: idParam.optional().describe('Item ID'),
        employee_id: idParam.optional().describe('Employee ID filter'),
        country: z
          .enum(['pt', 'de', 'it'])
          .optional()
          .describe('Country of the tax identifiers (list_tax_ids; default: all three)'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list_supplements': {
            const result = await listPayrollSupplements(args.employee_id, {
              page: args.page,
              limit: args.limit,
            });
            const { rows, marks, note } = await withPeople(result.data);
            return textResponse(
              `Found ${result.data.length} payroll supplements${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}`
            );
          }

          case 'get_supplement': {
            if (!args.id) return textResponse('Error: id is required');
            const supplement = await getPayrollSupplement(args.id);
            return textResponse(`Payroll supplement:\n\n${asJson(supplement)}`);
          }

          case 'list_tax_ids': {
            const result = await listTaxIdentifiers(
              args.employee_id,
              {
                page: args.page,
                limit: args.limit,
              },
              args.country
            );
            const { rows, marks, note } = await withPeople(result.data);
            return textResponse(
              `Found ${result.data.length} tax identifiers${narrowedBy({ employee_id: args.employee_id, country: args.country })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}`
            );
          }

          case 'get_tax_id': {
            if (!args.id) return textResponse('Error: id is required');
            const taxId = await getTaxIdentifier(args.id);
            return textResponse(`Tax identifier:\n\n${asJson(taxId)}`);
          }

          case 'list_family': {
            const result = await listFamilySituations(args.employee_id, {
              page: args.page,
              limit: args.limit,
            });
            const { rows, marks, note } = await withPeople(result.data);
            return textResponse(
              `Found ${result.data.length} family situations${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}`
            );
          }

          case 'get_family': {
            if (!args.id) return textResponse('Error: id is required');
            const family = await getFamilySituation(args.id);
            return textResponse(`Family situation:\n\n${asJson(family)}`);
          }
        }
      } catch (error) {
        return formatToolError(error);
      }
    }
  );
}
