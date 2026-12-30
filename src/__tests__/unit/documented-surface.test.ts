import { beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { connect } from '../helpers/stand-in.js';
import { CATEGORIES, formatCategory, NOT_WORKING } from '../../tools/shared.js';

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
  'src/prompts/teams.ts',
  'src/prompts/time-off.ts',
  'src/resources/employees.ts',
];

/** The `action` values each tool accepts, from the schema a client receives */
const actions = new Map<string, string[]>();
const descriptions = new Map<string, string>();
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
    descriptions.set(tool.name, tool.description ?? '');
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

  it('that do not work are named as such wherever their actions are listed', () => {
    const readme = section(read('README.md'), '### Actions by Category');
    const words = 'not work at present';
    // Every sentence that says so, with the actions it names
    const said = (text: string): string[] =>
      text
        .split(/\n|\. /)
        .filter(sentence => sentence.includes(words))
        .flatMap(sentence => [...sentence.matchAll(/\b(enroll|\w+_application)\b/g)])
        .map(m => m[1])
        .sort();
    const failing = [...NOT_WORKING].map(name => name.split(' ')[1]).sort();
    expect(failing).toHaveLength(3);
    expect(said([...descriptions.values()].join('\n'))).toEqual(failing);
    expect(said(readme)).toEqual(failing);
    expect(said(read('llms.txt'))).toEqual(failing);
    expect(said(Object.keys(CATEGORIES).map(formatCategory).join('\n'))).toEqual(failing);
  });

  it('are marked in factorial_discover when Factorial does not document their request', () => {
    const marked = Object.keys(CATEGORIES).flatMap(category =>
      [...formatCategory(category).matchAll(/^- (\w+).*Factorial does not document this/gm)].map(
        ([, action]) => `factorial_${category} ${action}`
      )
    );
    expect(marked.sort()).toEqual([
      'factorial_employees create',
      'factorial_payroll get_family',
      'factorial_projects update_time',
    ]);
    for (const name of marked) {
      const [tool, action] = name.split(' ');
      expect(actions.get(tool), name).toContain(action);
    }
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
    const [, section] = read('llms.txt').split(/^### Attendance .*\n/m);
    const named = section
      .split('\n')
      .slice(0, 4)
      .flatMap(line => {
        const plain = line.replace(/^- /, '').replace(/\([^)]*\)/g, '');
        return plain.split(/[.:]/)[0].split(',');
      })
      .map(name => name.trim());
    expect(named.sort()).toEqual([...(actions.get('factorial_attendance') ?? [])].sort());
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

describe('the settings', () => {
  /** Where a computer keeps its configuration; not settings of this server */
  const OF_THE_SYSTEM = ['APPDATA', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'];

  /** Every variable the source reads, in the environment or by a name given to a helper */
  const readBySource = (): string[] => {
    const files = readdirSync(path.join(root, 'src'), { recursive: true, encoding: 'utf8' });
    const code = files
      .filter(file => file.endsWith('.ts') && !file.includes('__tests__'))
      .map(file => read(path.join('src', file)))
      .join('\n');
    const names = code.matchAll(/process\.env\.([A-Z_]+)|'(FACTORIAL_[A-Z_]+)'/g);
    return [...new Set([...names].map(match => match[1] ?? match[2]))]
      .filter(name => !OF_THE_SYSTEM.includes(name))
      .sort();
  };

  const declared = () =>
    (
      JSON.parse(read('server.json')) as {
        packages: Array<{
          environmentVariables: Array<{
            name: string;
            isRequired: boolean;
            isSecret: boolean;
            default?: string;
            choices?: string[];
          }>;
        }>;
      }
    ).packages[0].environmentVariables;

  it('are the ones in README.md and in server.json', () => {
    const table = section(read('README.md'), '## Configuration Options');
    const documented = [...table.matchAll(/^\| `([A-Z_]+)`/gm)].map(match => match[1]).sort();
    const settings = readBySource();
    expect(settings).toContain('FACTORIAL_TIMEOUT_MS');
    expect(documented).toEqual(settings);
    expect(
      declared()
        .map(({ name }) => name)
        .sort()
    ).toEqual(settings);
  });

  it('have in server.json the defaults that README.md gives', () => {
    const table = section(read('README.md'), '## Configuration Options');
    const given = declared().filter(setting => setting.default !== undefined);
    expect(given.map(({ name }) => name).sort()).toEqual([
      'DEBUG',
      'FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS',
      'FACTORIAL_AUTH_MODE',
      'FACTORIAL_MAX_RETRIES',
      'FACTORIAL_TIMEOUT_MS',
    ]);
    for (const setting of given) {
      const row = table.split('\n').find(line => line.startsWith(`| \`${setting.name}\``));
      expect(row?.split('|').at(-2)?.trim(), setting.name).toBe(`\`${setting.default}\``);
    }
    const mode = declared().find(({ name }) => name === 'FACTORIAL_AUTH_MODE');
    expect(mode?.choices).toEqual(['auto', 'oauth', 'api_key']);
  });

  it('are secret where they hold a credential, and none is required, because a login is enough', () => {
    const secret = declared().filter(({ isSecret }) => isSecret);
    expect(secret.map(({ name }) => name).sort()).toEqual([
      'FACTORIAL_API_KEY',
      'FACTORIAL_OAUTH_CLIENT_SECRET',
      'FACTORIAL_OAUTH_REFRESH_TOKEN',
    ]);
    expect(declared().filter(({ isRequired }) => isRequired)).toEqual([]);
  });
});
