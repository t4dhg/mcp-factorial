/**
 * Employee resources: the organization chart and the employee directory.
 *
 * Both read every employee. They must not go through `listEmployees`, which
 * returns one page: a chart built from a page silently loses people, and puts
 * the reports of a manager who is on another page at the top.
 */

import { ResourceTemplate, type McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { debug } from '../config.js';
import { getEmployee, listAllEmployees } from '../api/index.js';

export function registerEmployeeResources(server: McpServer) {
  // Organization chart resource
  server.registerResource(
    'org_chart',
    'factorial://org-chart',
    {
      description: 'View the organizational hierarchy of employees and their managers',
      mimeType: 'application/json',
    },
    async () => {
      const employees = await listAllEmployees();

      interface OrgNode {
        id: string;
        name: string | null;
        email: string | null;
        manager_id: string | null;
        reports: OrgNode[];
      }

      const buildOrgChart = (): OrgNode[] => {
        const employeeMap = new Map<string, OrgNode>();
        employees.forEach(e => {
          employeeMap.set(e.id, {
            id: e.id,
            name: e.full_name,
            email: e.email,
            manager_id: e.manager_id,
            reports: [],
          });
        });

        const roots: OrgNode[] = [];
        employeeMap.forEach(node => {
          if (node.manager_id && employeeMap.has(node.manager_id)) {
            employeeMap.get(node.manager_id)!.reports.push(node);
          } else {
            roots.push(node);
          }
        });

        return roots;
      };

      return {
        contents: [
          {
            uri: 'factorial://org-chart',
            mimeType: 'application/json',
            text: JSON.stringify(buildOrgChart(), null, 2),
          },
        ],
      };
    }
  );

  // Employee directory resource template
  server.registerResource(
    'employee_directory',
    new ResourceTemplate('factorial://employees/{id}', {
      list: async () => {
        let employees: Awaited<ReturnType<typeof listAllEmployees>>;
        try {
          employees = await listAllEmployees();
        } catch (error) {
          // One error here would take every other resource out of the client's
          // list, the guides included. The tools and the chart report it.
          debug('The employee directory could not be listed', {
            error: error instanceof Error ? error.name : 'unknown',
          });
          return { resources: [] };
        }
        return {
          resources: employees.map(e => ({
            name: e.full_name || `Employee ${e.id}`,
            uri: `factorial://employees/${e.id}`,
            description: `Employee: ${e.full_name} (${e.email})`,
            mimeType: 'application/json',
          })),
        };
      },
    }),
    {
      description: 'Get detailed information about an employee',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const employee = await getEmployee(Number(variables.id));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(employee, null, 2),
          },
        ],
      };
    }
  );
}
