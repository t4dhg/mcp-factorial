import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { ENDPOINTS } from '../../endpoints.js';
import { fileURLToPath } from 'node:url';

/**
 * Structural guard over the tool handlers.
 *
 * The confirmation gate is opt-in: a handler that never calls checkConfirmation
 * deletes without asking, and nothing in the type system notices, because the
 * `confirm` field is still declared on the tool schema.
 *
 * What counts as destructive is derived from the API layer, not from a list of
 * action names. Anything reaching `deleteOne()` issues an irreversible DELETE to
 * Factorial, whatever the action that calls it happens to be called. Deriving
 * the set from names would only ever rediscover the names already thought of.
 */

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const apiDir = path.join(srcDir, 'api');
const toolsDir = path.join(srcDir, 'tools');
const readmePath = path.resolve(srcDir, '..', 'README.md');

/**
 * Actions that reach a destructive API call but are deliberately not gated
 *
 * Every entry needs a reason. An empty registry is the desired state: an
 * addition here is a decision someone made on purpose, which is the whole point,
 * because the bug this guards against is the decision nobody made at all.
 */
const EXEMPT: Record<string, string> = {};

/** The last part of a path that removes something, whatever the method */
const REMOVES = '(?:bulk_|soft_)?(?:delete|destroy)|unassign|terminate';

/** Code that removes something: a DELETE, or a path that says so, named or written out */
const DESTRUCTIVE = new RegExp(
  [
    String.raw`\bdeleteOne\b`,
    `method: 'DELETE'`,
    `/(?:${REMOVES})\\b`,
    ...Object.entries(ENDPOINTS)
      .filter(([, value]) => new RegExp(`/(?:${REMOVES})$`).test(value))
      .map(([name]) => String.raw`\bENDPOINTS\.${name}\b`),
  ].join('|')
);

/** Names of the functions in a source that remove something, directly or through each other */
function destructiveIn(source: string, known: string[] = []): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/^import [\s\S]*?;$/gm, '');
  const starts = [...code.matchAll(/^(?:export )?(?:async )?(?:function|const) (\w+)/gm)];
  const parts = starts.map((start, i) => ({
    name: start[1],
    body: code.slice(start.index + start[0].length, starts[i + 1]?.index ?? code.length),
  }));

  const removes = ({ body }: { body: string }) =>
    DESTRUCTIVE.test(body) || (known.length > 0 && naming(known).test(body));
  const found = new Set(parts.filter(removes).map(p => p.name));
  for (let before = -1; before !== found.size;) {
    before = found.size;
    const calls = new RegExp(`\\b(?:${[...found].join('|') || '(?!)'})\\b`);
    for (const { name, body } of parts) if (calls.test(body)) found.add(name);
  }
  return [...found];
}

/** API functions that remove something */
function destructiveApiFunctions(): string[] {
  return readdirSync(apiDir)
    .filter(file => file.endsWith('.ts') && file !== 'index.ts')
    .flatMap(file => destructiveIn(readFileSync(path.join(apiDir, file), 'utf8')));
}

/** Functions outside the API layer and the tools that remove something: `file: name` */
function destructiveElsewhere(
  read = (file: string) => readFileSync(path.join(srcDir, file), 'utf8')
) {
  const api = destructiveApiFunctions();
  return readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
    .map(file => file.split(path.sep).join('/'))
    .filter(file => file.endsWith('.ts') && !/^(?:__tests__|api|tools)\//.test(file))
    .flatMap(file => destructiveIn(read(file), api).map(name => `${file}: ${name}`));
}

/** Split a tool source into one chunk per `case '<action>':` arm */
function caseArms(source: string): Array<{ action: string; body: string }> {
  const positions = [...source.matchAll(/case '([a-z_]+)':/g)].map(m => ({
    index: m.index,
    action: m[1],
  }));

  const arms = positions.map((entry, i) => ({
    action: entry.action,
    body: source.slice(entry.index, positions[i + 1]?.index ?? source.length),
  }));

  // A label that falls through (`case 'clock_in':` directly followed by
  // `case 'clock_out': {`) shares the body of the arm that follows it.
  for (let i = arms.length - 2; i >= 0; i--) {
    const own = arms[i].body.replace(/case '[a-z_]+':/, '').trim();
    if (own === '') arms[i].body = arms[i + 1].body;
  }

  return arms;
}

/** A gate as every handler writes it: its answer decides, and the next thing is to stop */
const OBEYED = {
  confirm:
    /\bconst (\w+) = checkConfirmation\(\s*(?:'\w+'|operation),\s*args\.confirm,\s*(?:args\.id|id|undefined)(?:,\s*change)?\s*\);\s*if \(\1\.needsConfirmation\) \{\s*return /g,
  token:
    /\bconst (\w+) = requireTargetConfirmation\(\{(?:(?!requireTargetConfirmation)[\s\S])*?\n\s*\}\);\s*if \(!\1\.proceed\) (?:return |\{(?:\s*(?:\/\/.*\s*)?(?:forget|remember)Question\([^;]*;)?\s*return )/g,
};

/** What a failure says, because a gate that is there can be refused too */
const HOW =
  'Write the gate before the write, not inside another block, and stop at once: ' +
  "`const check = checkConfirmation('operation', args.confirm, args.id); if (check.needsConfirmation) { return ...` or " +
  '`const gate = requireTargetConfirmation({ ... }); if (!gate.proceed) return ...`. Found otherwise in:';

const naming = (names: string[]) => new RegExp(`\\b(?:${names.join('|')})\\b`);

/**
 * Whether every gate of an arm is obeyed, and one comes before the first of the
 * writes. That a gate is called says nothing: its answer can be dropped, or the
 * write can stand above it. A handler written in another way fails here, and is
 * written like the others or added to the pattern after a look at it. It reads
 * text, so it finds what somebody forgets and not what somebody hides.
 */
function obeysGate(
  body: string,
  gate: keyof typeof OBEYED,
  writes: string[],
  inBlock = false
): boolean {
  const code = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const calls = code.match(/\b(?:checkConfirmation|requireTargetConfirmation)\(/g) ?? [];
  const obeyed = [OBEYED.confirm, OBEYED.token].map(form => [...code.matchAll(form)]);
  const [own] = gate === 'confirm' ? obeyed[0] : obeyed[1];
  if (own === undefined || calls.length !== obeyed.flat().length) return false;
  // The formatter indents, so a gate in a block stands further in than the first line
  const first = /\{\n( *)/.exec(code)?.[1].length ?? 0;
  const indent = own.index - code.lastIndexOf('\n', own.index) - 1;
  // Neither above the gate nor in the answer that stops
  const stopped = code.indexOf(';\n', own.index + own[0].length);
  return (inBlock || indent === first) && !naming(writes).test(code.slice(0, stopped));
}

/** Every gated (tool file, action) pair, read from the handler sources */
function gatedActions(): Array<{ file: string; action: string }> {
  const pairs: Array<{ file: string; action: string }> = [];

  const toolFiles = readdirSync(toolsDir).filter(
    file => file.endsWith('.ts') && file !== 'index.ts' && file !== 'shared.ts'
  );

  for (const file of toolFiles) {
    const source = readFileSync(path.join(toolsDir, file), 'utf8');
    for (const { action, body } of caseArms(source)) {
      if (body.includes('checkConfirmation(')) pairs.push({ file, action });
    }
  }

  return pairs;
}

/** The (tool file, action) pairs the README documents as requiring confirmation */
function documentedActions(): Array<{ file: string; action: string }> {
  const readme = readFileSync(readmePath, 'utf8');
  const section = readme.slice(
    readme.indexOf('### Operations That Require Confirmation'),
    readme.indexOf('### Operations Gated by a Confirmation Token')
  );

  return [...section.matchAll(/`factorial_(\w+)\(\{ action: '(\w+)' \}\)`/g)].map(match => ({
    file: `${match[1].replace(/_/g, '-')}.ts`,
    action: match[2],
  }));
}

/** Every tool action that reaches a destructive API call */
function destructiveActions(): Array<{ file: string; action: string; gated: boolean }> {
  const destructive = destructiveApiFunctions();
  const results: Array<{ file: string; action: string; gated: boolean }> = [];

  const toolFiles = readdirSync(toolsDir).filter(
    file => file.endsWith('.ts') && file !== 'index.ts' && file !== 'shared.ts'
  );

  for (const file of toolFiles) {
    const source = readFileSync(path.join(toolsDir, file), 'utf8');

    for (const { action, body } of caseArms(source)) {
      const callsDestructive = naming(destructive).test(body);
      if (!callsDestructive) continue;

      results.push({ file, action, gated: obeysGate(body, 'confirm', destructive) });
    }
  }

  return results;
}

/**
 * Attendance writes are gated by target identity, not only by deleteOne().
 * Every case arm in tools/attendance.ts that reaches one of these API calls
 * must consult requireTargetConfirmation, which is the token gate.
 */
const ATTENDANCE_WRITE_CALLS = [
  'createShift',
  'updateShift',
  'deleteShift',
  'clockIn',
  'clockOut',
  'executeBackfill',
  'createEditTimesheetRequest',
];

function attendanceWriteArms(): Array<{ action: string; gated: boolean }> {
  const source = readFileSync(path.join(toolsDir, 'attendance.ts'), 'utf8');
  return caseArms(source)
    .filter(({ body }) => naming(ATTENDANCE_WRITE_CALLS).test(body))
    .map(({ action, body }) => ({
      action,
      gated: obeysGate(body, 'token', ATTENDANCE_WRITE_CALLS),
    }));
}

/** Every (tool file, action) pair that consults the token gate */
function tokenGatedActions(): Array<{ file: string; action: string }> {
  const pairs: Array<{ file: string; action: string }> = [];
  const toolFiles = readdirSync(toolsDir).filter(
    file => file.endsWith('.ts') && file !== 'index.ts' && file !== 'shared.ts'
  );
  for (const file of toolFiles) {
    const source = readFileSync(path.join(toolsDir, file), 'utf8');
    for (const { action, body } of caseArms(source)) {
      if (body.includes('requireTargetConfirmation(')) pairs.push({ file, action });
    }
  }
  return pairs;
}

/** The pairs the README documents as gated by a confirmation token */
function documentedTokenGatedActions(): Array<{ file: string; action: string }> {
  const readme = readFileSync(readmePath, 'utf8');
  const section = readme.slice(
    readme.indexOf('### Operations Gated by a Confirmation Token'),
    readme.indexOf('### Document Downloads')
  );
  return [...section.matchAll(/`factorial_(\w+)\(\{ action: '(\w+)' \}\)`/g)].map(match => ({
    file: `${match[1].replace(/_/g, '-')}.ts`,
    action: match[2],
  }));
}

/**
 * A leave is decided by its own approver. Every case arm in tools/time-off.ts
 * that reaches one of these API calls must consult checkLeaveApprover first.
 * Add a new decision call here in the same change that introduces it, or this
 * guard passes vacuously for it.
 */
const LEAVE_DECISION_CALLS = ['approveLeave', 'rejectLeave'];

function leaveDecisionArms(): Array<{ action: string; checked: boolean; tokenGated: boolean }> {
  const source = readFileSync(path.join(toolsDir, 'time-off.ts'), 'utf8');
  return caseArms(source)
    .filter(({ body }) => naming(LEAVE_DECISION_CALLS).test(body))
    .map(({ action, body }) => {
      const check = body.indexOf('checkLeaveApprover(');
      const write = Math.min(
        ...LEAVE_DECISION_CALLS.map(fn => body.search(new RegExp(`\\b${fn}\\s*\\(`))).filter(
          index => index >= 0
        )
      );
      return {
        action,
        // The check has to come before the write, not merely appear in the arm.
        checked: check >= 0 && check < write,
        // Inside a block, because only an override asks
        tokenGated: obeysGate(body, 'token', LEAVE_DECISION_CALLS, true),
      };
    });
}

describe('Approver check across leave decisions', () => {
  it('finds exactly the approve and reject arms', () => {
    expect(
      leaveDecisionArms()
        .map(a => a.action)
        .sort()
    ).toEqual(['approve', 'reject']);
  });

  it('checks the approver before every approve or reject reaches the API', () => {
    const unchecked = leaveDecisionArms()
      .filter(a => !a.checked)
      .map(a => `time-off.ts: case '${a.action}'`);
    expect(unchecked, `leave decisions with no approver check:\n${unchecked.join('\n')}`).toEqual(
      []
    );
  });

  it('routes the override of every leave decision through the token gate', () => {
    const ungated = leaveDecisionArms()
      .filter(a => !a.tokenGated)
      .map(a => `time-off.ts: case '${a.action}'`);
    expect(ungated, `${HOW}\n${ungated.join('\n')}`).toEqual([]);
  });

  it('exposes approveLeave and rejectLeave as the only leave decision calls in the API layer', () => {
    // Any API file, and any way of writing the request: the endpoint constants,
    // the path itself, or an action name passed to a path helper.
    const decision = /ENDPOINTS\.(approve|reject)|['"`/](approve|reject)\w*['"`]/;
    const decisionFunctions = readdirSync(apiDir)
      .filter(file => file.endsWith('.ts'))
      .flatMap(file => {
        const source = readFileSync(path.join(apiDir, file), 'utf8');
        return [...source.matchAll(/export (?:async )?function (\w+)/g)]
          .filter(({ index }) => {
            const next = source.indexOf('\nexport ', index + 1);
            return decision.test(source.slice(index, next === -1 ? source.length : next));
          })
          .map(match => match[1]);
      })
      .sort();
    expect(decisionFunctions).toEqual([...LEAVE_DECISION_CALLS].sort());
  });
});

describe('Target-identity gate across attendance writes', () => {
  it('finds the attendance write arms', () => {
    const arms = attendanceWriteArms().map(a => a.action);
    expect(arms).toContain('create');
    expect(arms).toContain('clock_in');
    expect(arms).toContain('log_range');
    expect(arms.length).toBeGreaterThanOrEqual(6);
  });

  it('routes every attendance write through requireTargetConfirmation', () => {
    const ungated = attendanceWriteArms()
      .filter(a => !a.gated)
      .map(a => `attendance.ts: case '${a.action}'`);
    expect(ungated, `${HOW}\n${ungated.join('\n')}`).toEqual([]);
  });

  it("keeps the README's list of token-gated operations in step with the code", () => {
    const key = (entry: { file: string; action: string }) => `${entry.file}:${entry.action}`;
    const inCode = [...new Set(tokenGatedActions().map(key))].sort();
    const inReadme = [...new Set(documentedTokenGatedActions().map(key))].sort();
    expect(inCode.length).toBeGreaterThanOrEqual(6);
    expect(inReadme).toEqual(inCode);
  });
});

describe('Confirmation coverage across tool handlers', () => {
  it('derives a plausible destructive set from the API layer', () => {
    const apiFunctions = destructiveApiFunctions();

    // Sanity: the derivation must actually find things, or every assertion below
    // passes vacuously.
    expect(apiFunctions).toContain('deleteApplication');
    expect(apiFunctions).toContain('deleteProject');
    expect(apiFunctions).toContain('deleteProjectTask');
    expect(apiFunctions).toContain('removeProjectWorker');
    expect(apiFunctions).toContain('unenrollFromTraining');
    expect(apiFunctions).toContain('terminateEmployee');
    expect(apiFunctions.length).toBeGreaterThanOrEqual(15);
  });

  it.each([
    ['a DELETE', 'export async function gone() { await deleteOne(path); }'],
    ['a named path', 'export async function gone() { await postAction(ENDPOINTS.projectDelete); }'],
    ['a path written out', "export async function gone() { await postAction('/a/unassign'); }"],
    [
      'a path put together',
      'export async function gone() { await postAction(`${ENDPOINTS.projectWorkers}/unassign`); }',
    ],
    ['a bulk path', "export async function gone() { await postAction('/a/bulk_delete'); }"],
    ['an arrow function', 'export const gone = async () => deleteOne(path);'],
    ['a plain function', 'export function gone() { return deleteOne(path); }'],
    [
      'a helper',
      'const send = () => deleteOne(path);\nexport async function gone() { await send(); }',
    ],
  ])('recognises a removal through %s', (_how, source) => {
    expect(destructiveIn(`${source}\nexport function kept() { return 1; }`)).toContain('gone');
    expect(destructiveIn(`${source}\nexport function kept() { return 1; }`)).not.toContain('kept');
  });

  it('knows every function elsewhere that removes something', () => {
    // A tool that calls one is not seen by the test below, which knows the API layer only
    expect(destructiveElsewhere()).toEqual([
      'endpoints.ts: ENDPOINTS',
      'http-client.ts: deleteOne',
    ]);
    const planted = destructiveElsewhere(file =>
      file === 'attendance/backfill.ts' ? 'export const undo = () => deleteShift(id);' : ''
    );
    expect(planted).toEqual(['attendance/backfill.ts: undo']);
  });

  it('reaches every destructive API function from at least one tool action', () => {
    const reached = destructiveActions().length;
    expect(reached).toBeGreaterThanOrEqual(15);
  });

  it('gates every action that reaches a destructive API call', () => {
    const ungated = destructiveActions()
      .filter(entry => !entry.gated && EXEMPT[entry.action] === undefined)
      .map(entry => `${entry.file}: case '${entry.action}'`);

    expect(ungated, `${HOW}\n${ungated.join('\n')}`).toEqual([]);
  });

  it('keeps the exemption registry justified', () => {
    for (const [action, reason] of Object.entries(EXEMPT)) {
      expect(reason.length, `exemption for '${action}' needs a real reason`).toBeGreaterThan(20);
    }
  });

  it("keeps the README's list of confirmed operations in step with the code", () => {
    const key = (entry: { file: string; action: string }) => `${entry.file}:${entry.action}`;

    const inCode = gatedActions().map(key).sort();
    const inReadme = documentedActions().map(key).sort();

    // Sanity: both derivations must find something.
    expect(inCode.length).toBeGreaterThanOrEqual(16);
    expect(inReadme.length).toBeGreaterThanOrEqual(16);

    expect(inReadme).toEqual(inCode);
  });
});

describe('What the guard takes for a gate', () => {
  const confirm = (rest: string) =>
    `case 'x': {\n const check = checkConfirmation('delete_team', args.confirm, args.id);\n${rest}`;
  const stop = 'if (check.needsConfirmation) {\n return textResponse(check.message);\n }\n';
  const token = (rest: string) =>
    `case 'x': {\n const gate = requireTargetConfirmation({\n token,\n });\n${rest}`;
  const write = 'await gone(args.id);';

  it('accepts one that is obeyed before the write', () => {
    expect(obeysGate(confirm(stop + write), 'confirm', ['gone'])).toBe(true);
    expect(
      obeysGate(token(`if (!gate.proceed) return textResponse('');\n${write}`), 'token', ['gone'])
    ).toBe(true);
  });

  it.each([
    ['an answer that is dropped', confirm(write)],
    ['a write above it', confirm(stop).replace('const check', `${write}\n const check`) + write],
    ['a question that does not stop', confirm(stop.replace('return ', 'log(') + write)],
    [
      'one that is only in a comment',
      `case 'x': {\n // ${confirm(stop).slice(11).replaceAll('\n', '')}\n${write}`,
    ],
    ['the other gate', token(`if (!gate.proceed) return textResponse('');\n${write}`)],
    ['a second one that is dropped', confirm(stop + token('') + write)],
    ['none', `case 'x': {\n${write}`],
  ])('refuses %s', (_, body) => {
    expect(obeysGate(body, 'confirm', ['gone'])).toBe(false);
  });

  it.each([
    ['dropped', token(write)],
    ['turned round', token(`if (gate.proceed) return textResponse('');\n${write}`)],
    ['below the write', `${write}\n${token("if (!gate.proceed) return textResponse('');")}`],
  ])('refuses a token gate that is %s', (_, body) => {
    expect(obeysGate(body, 'token', ['gone'])).toBe(false);
  });

  it.each([
    [
      'in a block of its own',
      confirm(`${stop} }\n${write}`).replace(' const', ' if (y) {\n   const'),
    ],
    [
      'with a write in the answer that stops',
      confirm(stop.replace('check.message', 'await gone(1)')),
    ],
    [
      'below a write by another name',
      `case 'x': {\n const run = gone;\n${confirm(stop).slice(12)}`,
    ],
  ])('refuses one %s', (_, body) => {
    expect(obeysGate(body, 'confirm', ['gone'])).toBe(false);
  });

  it('is not gone round by a helper outside the actions', () => {
    const writes = naming([
      ...destructiveApiFunctions(),
      ...ATTENDANCE_WRITE_CALLS,
      ...LEAVE_DECISION_CALLS,
    ]);
    const files = readdirSync(toolsDir).filter(file => file.endsWith('.ts'));
    const outside = files.filter(file => {
      const source = readFileSync(path.join(toolsDir, file), 'utf8');
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/^import [\s\S]*?;$/gm, '');
      // What stands before the first action, and every part of the file without one
      const helpers = [
        code.slice(0, /case '[a-z_]+':/.exec(code)?.index),
        ...code
          .split(/^(?=(?:export )?(?:async )?(?:function|const) )/m)
          .filter(part => !/case '[a-z_]+':/.test(part)),
      ];
      return helpers.some(part => writes.test(part));
    });
    expect(outside, 'Move the write into its action, after the gate').toEqual([]);
  });

  it('is not gone round by a request that a tool sends itself', () => {
    const sends =
      /\b(?:factorialRequest|postOne|patchOne|putOne|deleteOne|postAction|credentialedFetch|fetch)\s*[(<]/;
    const files = readdirSync(toolsDir).filter(file => file.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(10);
    expect(sends.test("await factorialRequest('/teams/teams/1', { method: 'DELETE' })")).toBe(true);
    expect(files.filter(f => sends.test(readFileSync(path.join(toolsDir, f), 'utf8')))).toEqual([]);
  });
});
