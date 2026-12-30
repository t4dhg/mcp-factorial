/**
 * Employee resources: the organization chart and the employee directory.
 *
 * Both read every employee. They must not go through `listEmployees`, which
 * returns one page: a chart built from a page silently loses people, and puts
 * the reports of a manager who is on another page at the top.
 */

import { asJson, onOneLine } from '../tool-utils.js';
import {
  ResourceTemplate,
  type ListResourcesCallback,
  type McpServer,
} from '@modelcontextprotocol/sdk/server/mcp.js';
import { withLogin } from '../auth/attribution.js';
import { debug } from '../config.js';
import { getEmployee, goneWords, leftUnsaid, listAllEmployees } from '../api/index.js';
import { withField } from '../api/filtered-list.js';
import type { Employee } from '../schemas.js';
import { displayName } from '../time-off/approver.js';
import { inTime, plainLine, toId } from '../utils.js';

interface OrgNode {
  id: string;
  name: string | null;
  email: string | null;
  manager_id: string | null;
  /** Only on somebody who is not active, such as one who has left, or null when Factorial does not say it */
  active?: false | null;
  /** Only on somebody whose last day has passed, though Factorial does not say that they are not active */
  has_left?: true;
  reports: OrgNode[];
}

/**
 * Who reports to whom, with every employee in it exactly once.
 *
 * A chain of managers can end in a loop: somebody who is their own manager, or
 * two people who manage each other. Nobody in it, or under it, hangs from the
 * top, so one person of each loop is put there. Their `manager_id` still says
 * what Factorial has.
 */
export function buildOrgChart(
  employees: Array<
    Pick<Employee, 'id' | 'full_name' | 'email' | 'manager_id' | 'active'> &
      Partial<Pick<Employee, 'terminated_on' | 'first_name' | 'last_name'>>
  >
): OrgNode[] {
  const nodes = new Map<string, OrgNode>(
    employees.map(
      ({ id, full_name, first_name, last_name, email, manager_id, active, terminated_on }) => [
        String(id),
        {
          id,
          name: full_name || displayName({ first_name, last_name }),
          email,
          manager_id,
          ...(active !== true && { active: active ?? null }),
          ...(leftUnsaid({ active, terminated_on }) && { has_left: true as const }),
          reports: [],
        },
      ]
    )
  );
  const top = new Set<OrgNode>();
  /** Everybody whose chain of managers is known to end at a root */
  const placed = new Set<OrgNode>();
  for (const start of nodes.values()) {
    const chain = new Set<OrgNode>();
    let node = start;
    while (!placed.has(node)) {
      chain.add(node);
      const manager = nodes.get(String(node.manager_id));
      if (!manager || chain.has(manager)) {
        top.add(node);
        break;
      }
      node = manager;
    }
    for (const member of chain) placed.add(member);
  }
  for (const node of nodes.values()) {
    if (!top.has(node)) nodes.get(String(node.manager_id))?.reports.push(node);
  }
  return [...nodes.values()].filter(node => top.has(node));
}

/** The chart as JSON with a line for each person, further in for each manager above */
export function chartAsJson(nodes: OrgNode[], depth = 1): string {
  if (nodes.length === 0) return '[]';
  const lines = nodes.map(({ reports, ...person }) => {
    const fields = onOneLine(person).slice(0, -1);
    return `${' '.repeat(depth)}${fields},"reports":${chartAsJson(reports, depth + 1)}}`;
  });
  return `[\n${lines.join(',\n')}\n${' '.repeat(depth - 1)}]`;
}

/**
 * Clients give up on the whole list of resources after a minute. A read that
 * takes longer than this goes on, and the next list has it.
 */
const LIST_WAIT_MS = 20_000;

export function registerEmployeeResources(server: McpServer) {
  // Organization chart resource
  server.registerResource(
    'org_chart',
    'factorial://org-chart',
    {
      description:
        'View the organizational hierarchy of employees and their managers. Somebody who is not active, such as one who has left, has active: false, or null when that is not known, and has_left: true when their last day has passed and Factorial does not say it otherwise. When the list of resources holds no employees, they may not have been readable: this one then gives the reason',
      mimeType: 'application/json',
    },
    async () => {
      // Without managers everybody would be at the top, which reads as a flat company
      const employees = withField(await listAllEmployees(), 'manager_id');

      return {
        contents: [
          {
            uri: 'factorial://org-chart',
            mimeType: 'application/json',
            text: chartAsJson(buildOrgChart(employees)),
          },
        ],
      };
    }
  );

  // Employee directory resource template
  server.registerResource(
    'employee_directory',
    new ResourceTemplate('factorial://employees/{id}', {
      list: withLogin(async () => {
        let employees: Awaited<ReturnType<typeof listAllEmployees>>;
        try {
          employees = await inTime(listAllEmployees(), LIST_WAIT_MS);
        } catch (error) {
          // One error here would take every other resource out of the client's
          // list, the guides included. The tools and the chart report it.
          debug('The employee directory could not be listed', {
            error: error instanceof Error ? error.name : 'unknown',
          });
          return { resources: [] };
        }
        return {
          resources: employees.map(e => {
            const name = displayName(e) ?? `Employee ${e.id}`;
            return {
              name,
              uri: `factorial://employees/${e.id}`,
              description: `Employee: ${name} (${plainLine(e.email ?? '') || 'no email'}${e.active === false ? ', not active' : leftUnsaid(e) ? `, ${goneWords(e)}` : e.active ? '' : ', not known whether active'})`,
              mimeType: 'application/json',
            };
          }),
        };
      }, false) as ListResourcesCallback,
    }),
    {
      description: 'Get detailed information about an employee',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const employee = await getEmployee(toId(String(variables.id)));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: asJson(employee),
          },
        ],
      };
    }
  );
}
