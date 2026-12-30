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
import { withoutCredentials } from '../errors.js';

// Imports are hoisted above this call, so no module may read the environment
// while it is being loaded: settings are read when they are used.
loadEnv();

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';
import { cache } from '../cache.js';
import { textResponse } from '../tool-utils.js';
import { registerTeamPrompts } from '../prompts/teams.js';
import { registerTimeOffPrompts } from '../prompts/time-off.js';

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
import { installUnusedArguments } from './unused-arguments.js';
import { finishWrites, installAttribution } from '../auth/attribution.js';
import { finishRefreshes } from '../auth/user-token.js';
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
installUnusedArguments(server);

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

registerTeamPrompts(server);
registerTimeOffPrompts(server);

// Attendance (registro horario): its prompts and resources
registerAttendancePrompts(server);

// ============================================================================
// Start Server
// ============================================================================

/** Clients kill a server that has not ended about two seconds after they asked it to */
const SHUTDOWN_WAIT_MS = 1_500;

async function main() {
  // `mcp-factorial login` and its siblings are run by a person in a terminal;
  // anything else, including no argument at all, serves MCP on stdio.
  if (isCliCommand(process.argv[2])) {
    // Should nothing be left to wait for before the command ends, it has failed
    process.exitCode = 1;
    const code = await runCli(process.argv.slice(2));
    // Flush, then leave, whatever is still open
    process.stdout.write('', () => process.exit(code));
    return;
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Clear cache on shutdown
  const shutDown = () => {
    cache.clear();
    const exit = () => process.exit(0);
    // Also when nobody reads what is written below
    setTimeout(exit, SHUTDOWN_WAIT_MS);
    void Promise.allSettled([
      finishRefreshes(SHUTDOWN_WAIT_MS),
      finishWrites(SHUTDOWN_WAIT_MS),
    ]).then(() =>
      // An answer that is ready is sent after this, and has to leave the program
      setImmediate(() => process.stdout.write('', exit))
    );
  };
  process.on('SIGINT', shutDown);
  process.on('SIGTERM', shutDown);
  process.on('SIGHUP', shutDown);
  // A client that has gone away can no longer read an answer
  process.stdout.on('error', shutDown);
}

main().catch(error => {
  const reason = error instanceof Error ? error.message : 'unknown';
  console.error(`Fatal error: ${withoutCredentials(reason)}`);
  process.exit(1);
});

// Export server for testing
export { server };
