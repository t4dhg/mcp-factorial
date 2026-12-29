#!/usr/bin/env node

/**
 * MCP Server for FactorialHR - Hierarchical Tool Discovery
 *
 * v8.0.0 introduces hierarchical tool discovery to reduce context usage.
 * Instead of one tool per operation, there is one tool per category.
 *
 * Usage:
 * 1. Use `factorial_discover` to list available categories and their actions
 * 2. Use category tools like `factorial_employees` with an `action` parameter
 */

import { loadEnv } from '../config.js';

// Imports are hoisted above this call, so no module may read the environment
// while it is being loaded: settings are read when they are used.
loadEnv();

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';
import { cache } from '../cache.js';
import { textResponse } from '../tool-utils.js';
import { getEmployee, getTeam, listLeaves, listAllowances } from '../api/index.js';

// Tool registration imports
import { CATEGORIES, formatCategory } from './shared.js';
import { registerEmployeesTool } from './employees.js';
import { registerTeamsTool } from './teams.js';
import { registerLocationsTool } from './locations.js';
import { registerContractsTool } from './contracts.js';
import { registerTimeOffTool } from './time-off.js';
import { registerAttendanceTool } from './attendance.js';
import { registerDocumentsTool } from './documents.js';
import { registerJobCatalogTool } from './job-catalog.js';
import { registerProjectsTool } from './projects.js';
import { registerTrainingTool } from './training.js';
import { registerWorkAreasTool } from './work-areas.js';
import { registerAtsTool } from './ats.js';
import { registerPayrollTool } from './payroll.js';
import { registerEmployeeResources } from '../resources/employees.js';
import { registerAttendancePrompts, GUIDE_URI } from '../prompts/attendance.js';
import { installAttribution } from '../auth/attribution.js';
import { isCliCommand, runCli } from '../cli.js';

// Keep in step with package.json and server.json; a unit test asserts all three agree.
export const SERVER_VERSION = '13.0.2';

// Create server instance
const server = new McpServer({
  name: 'factorial-hr',
  version: SERVER_VERSION,
});

// Every tool registered below states who a write is recorded under in its
// description, and says so in the result of a write made with a company API
// key. This has to come before the first registerTool.
installAttribution(server);

// ============================================================================
// Discovery Tool
// ============================================================================

server.registerTool(
  'factorial_discover',
  {
    title: 'Discover FactorialHR Tools',
    description:
      'List available FactorialHR tool categories and their actions. Use this first to understand what operations are available.',
    inputSchema: {
      category: z
        .string()
        .optional()
        .describe('Get details for a specific category (e.g., "employees", "time_off")'),
    },
  },
  ({ category }) => {
    if (category) {
      return textResponse(formatCategory(category));
    }

    const categoryList = Object.entries(CATEGORIES)
      .map(
        ([key, cat]) => `- **factorial_${key}**: ${cat.description} (${cat.actions.length} actions)`
      )
      .join('\n');

    const categories = Object.values(CATEGORIES);
    const actions = categories.reduce((total, cat) => total + cat.actions.length, 0);

    return textResponse(
      `# FactorialHR Tool Categories\n\nUse \`factorial_discover(category: "name")\` for action details.\n\n${categoryList}\n\n**Total: ${categories.length} category tools covering ${actions} actions**\n\nFor the registro horario (attendance record) workflows, read the guide resource ${GUIDE_URI} or use the prompts attendance_audit, attendance_fill, attendance_today, attendance_reconcile and attendance_fill_days.`
    );
  }
);

// ============================================================================
// Register All Domain Tools
// ============================================================================

registerEmployeesTool(server);
registerTeamsTool(server);
registerLocationsTool(server);
registerContractsTool(server);
registerTimeOffTool(server);
registerAttendanceTool(server);
registerDocumentsTool(server);
registerJobCatalogTool(server);
registerProjectsTool(server);
registerTrainingTool(server);
registerWorkAreasTool(server);
registerAtsTool(server);
registerPayrollTool(server);

// ============================================================================
// Resources
// ============================================================================

registerEmployeeResources(server);

// ============================================================================
// Prompts
// ============================================================================

server.registerPrompt(
  'summarize_team',
  {
    description: 'Generate a summary of a team including its members and leads',
    argsSchema: {
      team_id: z.string().describe('The team ID to summarize'),
    },
  },
  async ({ team_id }) => {
    const team = await getTeam(Number(team_id));
    const members = team.employee_ids || [];
    const employeeDetails = await Promise.all(members.map(id => getEmployee(Number(id))));

    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Please summarize this team:\n\nTeam: ${team.name}\nDescription: ${team.description || 'N/A'}\nLead IDs: ${team.lead_ids?.join(', ') || 'None'}\n\nMembers (${members.length}):\n${employeeDetails.map(e => `- ${e.full_name} (${e.email})`).join('\n')}`,
          },
        },
      ],
    };
  }
);

server.registerPrompt(
  'time_off_report',
  {
    description: 'Generate a time off report for an employee',
    argsSchema: {
      employee_id: z.string().describe('The employee ID'),
    },
  },
  async ({ employee_id }) => {
    const employee = await getEmployee(Number(employee_id));
    const leaves = await listLeaves({ employee_ids: [Number(employee_id)] });
    const allowances = await listAllowances({ employee_id: Number(employee_id) });

    return {
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Generate a time off report for ${employee.full_name}:\n\nAllowances:\n${JSON.stringify(allowances.data, null, 2)}\n\nRecent Leaves:\n${JSON.stringify(leaves.data.slice(0, 10), null, 2)}`,
          },
        },
      ],
    };
  }
);

// Attendance (registro horario): its prompts and resources
registerAttendancePrompts(server);

// ============================================================================
// Start Server
// ============================================================================

async function main() {
  // `mcp-factorial login` and its siblings are run by a person in a terminal;
  // anything else, including no argument at all, serves MCP on stdio.
  if (isCliCommand(process.argv[2])) {
    const code = await runCli(process.argv.slice(2));
    // The cache's cleanup timer would hold the process open: flush, then leave.
    process.stdout.write('', () => process.exit(code));
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Clear cache on shutdown
  process.on('SIGINT', () => {
    cache.clear();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    cache.clear();
    process.exit(0);
  });
}

main().catch(error => {
  console.error('Fatal error:', error);
  process.exit(1);
});

// Export server for testing
export { server };
