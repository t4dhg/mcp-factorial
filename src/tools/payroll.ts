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
  getUnknownIdNote,
} from '../api/index.js';
import { dateString, idParam } from '../schemas/shared.js';
import { withPeople } from './with-people.js';

/** The short form of a supplement. A name that is null is explained below the list. */
const SHORT = { drop: ['company_id', 'created_at', 'updated_at'], keep: ['employee_name'] };

const SHORT_ROWS =
  '\n\nThese are short rows, without what is empty, company_id, created_at and updated_at: fields "full" gives them.';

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
        country: z.enum(['pt', 'de', 'it']).optional().describe('list_tax_ids: default all three'),
        starts_on: dateString
          .optional()
          .describe('list_supplements: only with effective_on this day or later'),
        ends_on: dateString
          .optional()
          .describe('list_supplements: only with effective_on up to this day'),
        fields: z
          .enum(['full', 'compact'])
          .optional()
          .default('compact')
          .describe('list_supplements: "compact" leaves out what is empty'),
        page: z.number().optional().default(1).describe('Page number'),
        limit: z.number().optional().default(100).describe('Items per page'),
      },
    },
    async args => {
      try {
        switch (args.action) {
          case 'list_supplements': {
            const { employee_id, starts_on, ends_on } = args;
            if (starts_on && ends_on && starts_on > ends_on) {
              return textResponse(
                `Error: starts_on ${starts_on} is after ends_on ${ends_on}. Nothing was read.`
              );
            }
            const result = await listPayrollSupplements(employee_id, {
              starts_on,
              ends_on,
              page: args.page,
              limit: args.limit,
            });
            const { rows, marks, note } = await withPeople(result.data);
            const undated =
              result.undated > 0
                ? `Left out because Factorial gives them no day (effective_on): ${result.undated}.\n\n`
                : '';
            return textResponse(
              `${undated}Found ${result.data.length} payroll supplements${narrowedBy({ employee_id, starts_on, ends_on })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks, args.fields === 'compact' ? SHORT : undefined)}${args.fields === 'compact' && rows.length > 0 ? SHORT_ROWS : ''}${note}${result.data.length === 0 ? await getUnknownIdNote(employee_id) : ''}`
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
              `Found ${result.data.length} tax identifiers${narrowedBy({ employee_id: args.employee_id, country: args.country })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}${result.data.length === 0 ? await getUnknownIdNote(args.employee_id) : ''}\n\n` +
                'This list only ever holds identifiers of Portugal, Germany and Italy. That somebody is not in it does not mean that they have none: see identifier in factorial_employees get.'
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
              `Found ${result.data.length} family situations${narrowedBy({ employee_id: args.employee_id })} (${formatPaginationInfo(result.meta)}):\n\n${asJson(rows, marks)}${note}${result.data.length === 0 ? await getUnknownIdNote(args.employee_id) : ''}`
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
