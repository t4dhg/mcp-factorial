import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { registerProjectsTool } from '../../../tools/projects.js';
import { connect } from '../../helpers/stand-in.js';

type Json = Record<string, unknown>;

/** The project task, which holds only IDs */
const link = { id: '7', project_id: '6', task_id: '9', follow_up: false };
/** The task that it points to, as Factorial has it now */
let task: Json | undefined;
/** What a write changes in it */
let saves: (body: Json) => Json;
let writes: Array<{ method: string; path: string; body: Json }>;
let client: Awaited<ReturnType<typeof connect>>;

beforeEach(async () => {
  clearCache();
  writes = [];
  task = { id: '9', name: 'Old', content: 'Before', due_on: '2026-03-02', status: 'todo' };
  saves = body => body;
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(init.body as string) as Json;
      writes.push({ method, path, body });
      const { name, content, due_on, status } = { ...task, ...saves(body) } as Json;
      if (task) task = { id: '9', name, content, due_on, status };
      return Response.json(link);
    }
    if (path === '/tasks/tasks') {
      // Somebody else's task too, as when the filter is not applied
      const other = { id: '99', name: 'Other', content: 'Other', due_on: null, status: 'done' };
      return Response.json({ data: [other, ...(task ? [task] : [])], meta: {} });
    }
    if (path === '/project_management/project_tasks/7') return Response.json(link);
    return Response.json({ data: [], meta: { has_next_page: false } });
  });
  client = await connect(registerProjectsTool);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function call(action: string, args: Json) {
  const result = await client.callTool({
    name: 'factorial_projects',
    arguments: { action, ...args },
  });
  return {
    text: (result.content as Array<{ text: string }>).map(({ text }) => text).join('\n'),
    isError: result.isError === true,
  };
}

const NEW = { project_id: 6, name: 'New', description: 'What to do', ends_on: '2026-03-09' };

describe('a new task', () => {
  it('is compared with the task that Factorial saved', async () => {
    const { text, isError } = await call('create_task', NEW);
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task created:/);
    expect(text).toContain('What to do');
    expect(text).not.toMatch(/Other|not confirmed|did not/);
  });

  it('names a value that was not saved, and is not an error', async () => {
    saves = body => ({ ...body, due_on: null });
    const { text, isError } = await call('create_task', NEW);
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task created/);
    expect(text.split('\n')[0]).toContain('ends_on');
    expect(text.split('\n')[0]).not.toContain('description');
  });

  it('does not confirm its start date, which Factorial does not show', async () => {
    const { text } = await call('create_task', { ...NEW, starts_on: '2026-03-01' });
    expect(text).toContain('starts_on is not confirmed');
  });

  it('does not call a description with tags another one', async () => {
    saves = body => ({ ...body, content: '<p>What to do</p>' });
    const { text } = await call('create_task', NEW);
    expect(text).toMatch(/^Task created\. The desc/);
    expect(text).toContain('The description has formatting tags');
  });

  it('is said to be created when it cannot be read', async () => {
    task = undefined;
    const { text, isError } = await call('create_task', NEW);
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task created\. .*could not be read afterwards/);
    expect(text).not.toContain('Other');
    expect(writes).toHaveLength(1);
  });
});

describe('a changed task', () => {
  it('says what it held before', async () => {
    const { text, isError } = await call('update_task', { id: 7, name: 'New', status: 'done' });
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task updated/);
    expect(text).toMatch(/Before.*Old/);
    expect(text).toMatch(/Before.*todo/);
    expect(text).not.toMatch(/Before.*2026-03-02/);
    expect(writes).toHaveLength(1);
  });

  it('is an error when Factorial changed nothing', async () => {
    saves = () => ({});
    const { text, isError } = await call('update_task', { id: 7, name: 'New' });
    expect(isError).toBe(true);
    expect(text).not.toMatch(/^Task updated/);
    expect(text).toContain('name');
    expect(text).toContain('Old');
  });

  it('names the one value that was not saved', async () => {
    saves = ({ name }) => ({ name });
    const { text } = await call('update_task', { id: 7, name: 'New', ends_on: '2026-03-09' });
    expect(text.split('\n\n')[0]).toContain('ends_on');
  });

  it.each(['in_progress', 'discarded'])(
    'is not an error when its status %s is not one that Factorial shows',
    async status => {
      saves = ({ status: _, ...body }) => body;
      const alone = await call('update_task', { id: 7, status });
      expect(alone.isError).toBe(false);
      expect(alone.text).toMatch(/^Task update sent\./);
      expect(alone.text).toContain(`this one as todo, so the status ${status} is not confirmed`);
      const both = await call('update_task', { id: 7, name: 'New', status });
      expect(both.isError).toBe(false);
      expect(both.text).toMatch(/^Task updated/);
      expect(both.text).toContain(`the status ${status} is not confirmed`);
      const made = await call('create_task', { ...NEW, status });
      expect(made.text).toMatch(/^Task created/);
      expect(made.text).toContain(`the status ${status} is not confirmed`);
    }
  );

  it('does not take a shown status for the exact one, before or after', async () => {
    const doubt = 'its status, before and now, may be another than the one shown';
    saves = ({ status: _, ...body }) => body;
    const same = await call('update_task', { id: 7, status: 'todo' });
    expect(same.text).toContain(doubt);
    saves = body => body;
    expect((await call('update_task', { id: 7, status: 'done' })).text).toContain(doubt);
    expect((await call('update_task', { id: 7, name: 'New' })).text).not.toContain(doubt);
    expect((await call('create_task', { ...NEW, status: 'todo' })).text).not.toContain(doubt);
  });

  it('confirms such a status when Factorial does show it', async () => {
    const { text } = await call('update_task', { id: 7, status: 'in_progress' });
    expect(text).toMatch(/^Task updated/);
    expect(text).not.toContain('not confirmed');
  });

  it('is an error when a status that Factorial shows was not saved', async () => {
    saves = () => ({});
    expect((await call('update_task', { id: 7, status: 'done' })).isError).toBe(true);
  });

  it('repeats the description only when it was changed', async () => {
    const { text } = await call('update_task', { id: 7, status: 'done' });
    expect(text).not.toContain('Before"');
    expect(text).not.toContain('"content"');
  });

  it('is not called updated when only a start date was sent', async () => {
    const { text } = await call('update_task', { id: 7, starts_on: '2026-03-01' });
    expect(text).toMatch(/^Task update sent\. .*starts_on is not confirmed/);
  });

  it('is not called updated when it cannot be read', async () => {
    task = undefined;
    const { text, isError } = await call('update_task', { id: 7, name: 'New' });
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task update sent\. .*could not be read afterwards/);
    expect(text).not.toContain('Other');
    expect(writes).toHaveLength(1);
  });
});
