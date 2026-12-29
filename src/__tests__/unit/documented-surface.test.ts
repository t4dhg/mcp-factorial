import { beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { connect } from '../helpers/stand-in.js';
import { CATEGORIES } from '../../tools/shared.js';

/**
 * What README.md, llms.txt, package.json, CONTRIBUTING.md and factorial_discover
 * say the server offers, compared with what it registers.
 */
const root = path.resolve(__dirname, '..', '..', '..');
const read = (file: string): string => readFileSync(path.join(root, file), 'utf8');
const section = (text: string, heading: string): string => {
  const start = text.indexOf(`${heading}\n`);
  expect(start, `no section "${heading}"`).toBeGreaterThan(-1);
  const level = heading.split(' ')[0].length;
  const rest = text.slice(start + heading.length);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end === -1 ? rest : rest.slice(0, end);
};
const sources = [
  'src/tools/index.ts',
  'src/prompts/attendance.ts',
  'src/prompts/time-off.ts',
  'src/resources/employees.ts',
];

/** The `action` values each tool accepts, from the schema a client receives */
const actions = new Map<string, string[]>();
let total = 0;

beforeAll(async () => {
  const register: Array<(server: McpServer) => void> = [];
  const directory = path.join(root, 'src/tools');
  for (const file of readdirSync(directory).filter(f => !['index.ts', 'shared.ts'].includes(f))) {
    const module = (await import(path.join(directory, file))) as Record<string, unknown>;
    for (const [name, value] of Object.entries(module)) {
      if (/^register\w+Tool$/.test(name)) register.push(value as (server: McpServer) => void);
    }
  }
  const { tools } = await (await connect(...register)).listTools();
  for (const tool of tools) {
    const { action } = tool.inputSchema.properties as { action: { enum: string[] } };
    actions.set(tool.name, action.enum);
    total += action.enum.length;
  }
});

describe('the documented tools', () => {
  it('are the ones factorial_discover lists', () => {
    expect(actions.size).toBeGreaterThan(0);
    const listed = Object.entries(CATEGORIES).map(([key, c]) => [`factorial_${key}`, c.actions]);
    expect(new Map(listed as Array<[string, string[]]>)).toEqual(new Map(actions));
  });

  it('have every action named in the README', () => {
    const table = section(read('README.md'), '### Actions by Category');
    const rows = [...table.matchAll(/^\| `(factorial_\w+)` +\| ([^|]+?) +\|$/gm)];
    expect(new Map(rows.map(r => [r[1], r[2].split(', ')]))).toEqual(new Map(actions));
  });

  it('have the right number of actions in the README overview', () => {
    const table = section(read('README.md'), '### Hierarchical Tool Discovery (v8.0.0+)');
    const rows = [...table.matchAll(/^\| `(factorial_\w+)` +\|[^|]+\| ([^|]+?) +\|$/gm)];
    expect(rows.map(r => r[1]).sort()).toEqual([...actions.keys(), 'factorial_discover'].sort());
    for (const [, tool, text] of rows.filter(r => r[1] !== 'factorial_discover')) {
      const count = /^(\d+) actions/.exec(text);
      if (count) expect(Number(count[1]), tool).toBe(actions.get(tool)?.length);
      else expect(text.split(', '), tool).toEqual(actions.get(tool));
    }
  });

  it('have the right number and names of actions in llms.txt', () => {
    const headings = [
      ...read('llms.txt').matchAll(/^### .+ \(`(factorial_\w+)`, (\d+) actions[^)]*\)\n- (.+)$/gm),
    ];
    expect(headings.map(h => h[1]).sort()).toEqual([...actions.keys()].sort());
    for (const [, tool, count, names] of headings) {
      expect(Number(count), tool).toBe(actions.get(tool)?.length);
      // Attendance explains its actions line by line instead of listing them.
      if (tool !== 'factorial_attendance') {
        expect(names.split(', '), tool).toEqual(actions.get(tool));
      }
    }
  });

  it.each(['README.md', 'llms.txt', 'package.json'])('add up to the total in %s', file => {
    const text = read(file);
    const totals = [
      ...text.matchAll(/\((\d+) actions(?: in total)?\)/g),
      ...text.matchAll(/each of its (\d+) actions/g),
    ].map(m => Number(m[1]));
    expect(totals.length).toBeGreaterThan(0);
    expect(new Set(totals)).toEqual(new Set([total]));
    expect(text).not.toMatch(/\b\d+\+? operations\b/i);
    const tools = [...text.matchAll(/(\d+) (?:hierarchical )?tools\b/g)].map(m => Number(m[1]));
    expect(new Set(tools)).toEqual(new Set([actions.size + 1]));
  });
});

describe('the documented resources and prompts', () => {
  const code = sources.map(read).join('\n');
  const names = (text: string, pattern: RegExp): string[] =>
    [...new Set([...text.matchAll(pattern)].map(m => m[1]))].sort();

  it.each(['README.md', 'llms.txt'])('are the registered resources in %s', file => {
    const documented = names(
      section(read(file), `${file === 'README.md' ? '###' : '##'} MCP Resources`),
      /(factorial:\/\/[^\s`]+)/g
    );
    const registered = names(
      code.replace(/factorial:\/\/prompts\/(?:<name>|\$\{name\})/g, 'factorial://prompts/{name}'),
      /['`](factorial:\/\/[^\s'`$]+)['`]/g
    );
    expect(registered.length).toBeGreaterThan(0);
    expect(documented).toEqual(registered);
  });

  it.each(['README.md', 'llms.txt'])('are the registered prompts in %s', file => {
    const registered = names(code, /registerPrompt\(\s*'(\w+)'/g);
    expect(registered.length).toBeGreaterThan(0);
    const text = section(read(file), `${file === 'README.md' ? '###' : '##'} MCP Prompts`);
    const documented =
      file === 'README.md'
        ? names(text, /^\| `(\w+)`/gm)
        : names([...text.matchAll(/^- (.+?) - /gm)].map(m => m[1]).join(', '), /(\w+)/g);
    expect(documented).toEqual(registered);
  });
});

it('CONTRIBUTING.md shows files and folders that exist, and every folder of src', () => {
  const tree = section(read('CONTRIBUTING.md'), '## Project Structure');
  const shown = [...tree.matchAll(/^│ {3}[├└]── ([\w.-]+\/?)/gm)].map(m => m[1]);
  expect(shown.length).toBeGreaterThan(0);
  for (const name of shown) expect(existsSync(path.join(root, 'src', name)), name).toBe(true);
  const folders = readdirSync(path.join(root, 'src'), { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => `${e.name}/`);
  expect(shown.filter(n => n.endsWith('/')).sort()).toEqual(folders.sort());
});
