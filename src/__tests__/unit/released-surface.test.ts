/**
 * What the last released version offers, compared with what this one does: a tool,
 * parameter, value, prompt, resource or setting that goes away, or a tool call that
 * its schema newly refuses, breaks whoever updates. One that is meant goes on the
 * list below, and into "Before you update" of the changelog. What a handler or a
 * custom check of a schema refuses, and which text a prompt accepts, is not in what
 * a client is given, so it is not seen here.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { settingsIn, surfaceOf } from '../../../scripts/surface.mjs';
import { server } from '../../tools/index.js';

interface Schema {
  type?: string | string[];
  enum?: unknown[];
  pattern?: string;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: unknown;
  items?: Schema;
  anyOf?: Schema[];
  [limit: string]: unknown;
}
interface Surface {
  tools: Record<string, Schema>;
  prompts: Record<string, Record<string, boolean>>;
  resources: string[];
  settings: string[];
}

/** Breaking on purpose, as `breaks` words it */
const MEANT: string[] = [
  // New ones that take only a date or some words. They were ignored before, whatever
  // they held. One that takes everything of its type does not count
  ...[
    'factorial_employees joined_from',
    'factorial_employees joined_to',
    'factorial_employees left_from',
    'factorial_employees left_to',
    'factorial_contracts fields',
    'factorial_contracts ends_from',
    'factorial_contracts ends_to',
    'factorial_time_off fields',
    'factorial_training status',
    'factorial_payroll country',
    'factorial_payroll starts_on',
    'factorial_payroll ends_on',
    'factorial_payroll fields',
  ].map(name => `${name} is new and does not take every string`),
  'factorial_employees birthday_month is new and does not take every integer',
  'factorial_time_off employee_ids is new and does not take every array',
];

const released = JSON.parse(
  readFileSync('src/__tests__/fixtures/released-surface.json', 'utf-8')
) as Surface & { version: string };

const LOWEST = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems'];
const HIGHEST = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems'];
/** What `narrower` compares; anything else that a schema says has to stay as it is */
const COMPARED = ['type', 'enum', 'properties', 'required', 'items', 'anyOf'];

const missing = (what: string, before: string[], after: string[]) =>
  before.filter(name => !after.includes(name)).map(name => `${what} ${name} is gone`);

/** What a schema took and the next one refuses, or takes in another way */
function narrower(what: string, old: Schema, next: Schema): string[] {
  const found: string[] = [];
  if (old.anyOf || next.anyOf) {
    // Each form that was taken has to be taken by one of the forms now
    const forms = next.anyOf ?? [next];
    found.push(
      ...(old.anyOf ?? [{ ...old, default: undefined }])
        .filter(form => !forms.some(other => narrower(what, form, other).length === 0))
        .map(form => `${what} no longer takes the form ${form.type}`)
    );
  } else if (next.type) {
    const types = [next.type].flat();
    found.push(
      ...(old.type ? [old.type].flat() : ['any'])
        .filter(type => !types.includes(type) && !(type === 'integer' && types.includes('number')))
        .map(type => `${what} is no longer of type ${type}`)
    );
  }
  if (next.enum) {
    found.push(
      ...(old.enum
        ? missing(what, old.enum.map(String), next.enum.map(String))
        : [`${what} takes only some values`])
    );
  }
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const [before, after] = [old[key], next[key]];
    if (COMPARED.includes(key) || JSON.stringify(before) === JSON.stringify(after)) continue;
    const wider =
      LOWEST.includes(key) || HIGHEST.includes(key)
        ? after === undefined ||
          (before !== undefined &&
            (LOWEST.includes(key)
              ? Number(after) < Number(before)
              : Number(after) > Number(before)))
        : key === 'pattern' && after === undefined;
    if (!wider) found.push(`${what} has another ${key}`);
  }
  if (old.items && next.items) found.push(...narrower(`${what}[]`, old.items, next.items));
  const [before, after] = [old.properties ?? {}, next.properties ?? {}];
  found.push(
    ...missing(what, Object.keys(before), Object.keys(after)),
    ...(next.required ?? [])
      .filter(name => !old.required?.includes(name))
      .map(name => `${what} ${name} is required`)
  );
  for (const [name, schema] of Object.entries(after)) {
    if (before[name]) {
      found.push(...narrower(`${what} ${name}`, before[name], schema));
    } else if (narrower('', { type: schema.type }, { ...schema, default: undefined }).length > 0) {
      // It was ignored whatever it held
      found.push(`${what} ${name} is new and does not take every ${schema.type}`);
    }
  }
  return found;
}

/** What worked with `old` and does not with `now` */
function breaks(old: Surface, now: Surface): string[] {
  const found = [
    ...missing('tool', Object.keys(old.tools), Object.keys(now.tools)),
    ...missing('prompt', Object.keys(old.prompts), Object.keys(now.prompts)),
    ...missing('resource', old.resources, now.resources),
    ...missing('setting', old.settings, now.settings),
  ];
  for (const [name, schema] of Object.entries(old.tools)) {
    if (now.tools[name]) found.push(...narrower(name, schema, now.tools[name]));
  }
  for (const [name, taken] of Object.entries(old.prompts)) {
    const next = now.prompts[name];
    if (!next) continue;
    found.push(
      ...missing(`prompt ${name}`, Object.keys(taken), Object.keys(next)),
      ...Object.keys(next)
        .filter(argument => next[argument] && !taken[argument])
        .map(argument => `prompt ${name} ${argument} is required`)
    );
  }
  return found;
}

let client: Client;
let now: Surface;
beforeAll(async () => {
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubGlobal('fetch', async () => Response.json({ data: [], meta: { has_next_page: false } }));
  // Importing the server connects it to standard input and output
  await server.close();
  client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  now = { ...((await surfaceOf(client)) as Surface), settings: settingsIn('src', '.ts') };
});
afterAll(async () => {
  await client.close();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('takes nothing away that the released version offers', () => {
  expect(breaks(released, now).sort()).toEqual([...MEANT].sort());
});

it('holds a version that was released, with its settings', () => {
  expect(readFileSync('CHANGELOG.md', 'utf-8')).toContain(`\n## [${released.version}] - `);
  expect(Object.keys(released.tools).length).toBeGreaterThanOrEqual(14);
  expect(released.settings).toEqual(
    expect.arrayContaining(['FACTORIAL_BASE_URL', 'FACTORIAL_TOKEN_FILE', 'DEBUG', 'ENV_FILE_PATH'])
  );
  expect(released.settings.filter(name => name.startsWith('FACTORIAL_')).length).toBeGreaterThan(
    16
  );
});

const of = (surface: Surface, tool: string, parameter: string): Schema =>
  surface.tools[tool].properties![parameter];
const team = (surface: Surface, parameter: string) => of(surface, 'factorial_teams', parameter);
const segment = (surface: Surface) => of(surface, 'factorial_attendance', 'segments').items!;
const without = (list: string[], name: string) => list.splice(list.indexOf(name), 1);

it.each<[string, (surface: Surface) => unknown]>([
  ['tool factorial_teams is gone', s => delete s.tools.factorial_teams],
  ['prompt attendance_fill is gone', s => delete s.prompts.attendance_fill],
  ['resource factorial://org-chart is gone', s => without(s.resources, 'factorial://org-chart')],
  ['setting DEBUG is gone', s => without(s.settings, 'DEBUG')],
  ['factorial_teams name is gone', s => delete s.tools.factorial_teams.properties!.name],
  ['factorial_teams name is required', s => s.tools.factorial_teams.required!.push('name')],
  [
    'factorial_teams has another additionalProperties',
    s => (s.tools.factorial_teams.additionalProperties = false),
  ],
  ['factorial_teams action delete is gone', s => team(s, 'action').enum!.splice(-1)],
  ['factorial_teams name takes only some values', s => (team(s, 'name').enum = ['A'])],
  ['factorial_teams name is no longer of type string', s => (team(s, 'name').type = 'number')],
  ['factorial_teams limit has another default', s => (team(s, 'limit').default = 20)],
  [
    'factorial_attendance clock_in has another default',
    s => (of(s, 'factorial_attendance', 'clock_in').default = '09:00'),
  ],
  [
    'factorial_attendance clock_in no longer takes the form string',
    s => of(s, 'factorial_attendance', 'clock_in').anyOf!.splice(-1),
  ],
  ['factorial_teams name has another maxLength', s => (team(s, 'name').maxLength = 5)],
  ['factorial_teams name has another pattern', s => (team(s, 'name').pattern = '^a')],
  [
    'factorial_attendance jitter_minutes has another maximum',
    s => (of(s, 'factorial_attendance', 'jitter_minutes').maximum = 10),
  ],
  ['factorial_attendance segments[] note is required', s => segment(s).required!.push('note')],
  [
    'factorial_attendance segments[] clock_in is gone',
    s => {
      delete segment(s).properties!.clock_in;
      without(segment(s).required!, 'clock_in');
    },
  ],
  [
    'factorial_teams new is new and does not take every string',
    s => (s.tools.factorial_teams.properties!.new = { type: 'string', enum: ['a'] }),
  ],
  ['prompt attendance_fill start_on is gone', s => delete s.prompts.attendance_fill.start_on],
  ['prompt attendance_fill start_on is required', s => (s.prompts.attendance_fill.start_on = true)],
])('would say: %s', (said, change) => {
  const changed = structuredClone(now);
  change(changed);
  expect(breaks(now, changed)).toEqual([said]);
});

it('says nothing of what is new or wider', () => {
  const more = structuredClone(now);
  more.tools.factorial_new = { type: 'object', required: ['action'], properties: {} };
  more.tools.factorial_teams.properties!.new = { type: 'string', default: 'a' };
  team(more, 'action').enum!.push('new');
  team(more, 'limit').type = ['number', 'string'];
  const { type, ...name } = team(more, 'name');
  more.tools.factorial_teams.properties!.name = { ...name, anyOf: [{ type }, { type: 'number' }] };
  of(more, 'factorial_attendance', 'jitter_minutes').maximum = 60;
  segment(more).properties = {
    new: { type: 'string' },
    ...Object.fromEntries(Object.entries(segment(more).properties!).reverse()),
  };
  more.prompts.attendance_fill.new = false;
  expect(breaks(now, more)).toEqual([]);
});
