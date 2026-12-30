import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearCache } from '../../../api.js';
import { listSameTasks } from '../../../api/same-records.js';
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
/** What a read of the names answers instead, if anything */
let named: ((ids: string[]) => Response) | undefined;
/** The tasks of projects that a new one is compared with */
let links: Json[];
/** Whether a write is answered with an error of the server, and whether the task is gone after it */
let refusesWrites: number | undefined;
let vanishes: boolean;
let client: Awaited<ReturnType<typeof connect>>;

beforeEach(async () => {
  clearCache();
  writes = [];
  links = [];
  named = undefined;
  refusesWrites = undefined;
  vanishes = false;
  task = { id: '9', name: 'Old', content: 'Before', due_on: '2026-03-02', status: 'todo' };
  saves = body => body;
  vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const path = new URL(input).pathname.replace(/^.*\/resources/, '');
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      const body = JSON.parse(init.body as string) as Json;
      writes.push({ method, path, body });
      if (refusesWrites) return new Response('{}', { status: refusesWrites });
      const { name, content, due_on, status } = { ...task, ...saves(body) } as Json;
      if (task) task = { id: '9', name, content, due_on, status };
      if (vanishes) task = undefined;
      return Response.json(link);
    }
    if (path === '/tasks/tasks') {
      const ids = new URL(input).searchParams.getAll('ids[]');
      if (named) return named(ids);
      // Somebody else's task too, as when the filter is not applied
      const other = { id: '99', name: 'Other', content: 'Other', due_on: null, status: 'done' };
      return Response.json({ data: [other, ...(task ? [task] : [])], meta: {} });
    }
    if (path === '/project_management/project_tasks')
      return Response.json({ data: links, meta: { has_next_page: false } });
    if (path === '/project_management/project_tasks/7') return Response.json(link);
    if (path === '/project_management/project_tasks/8') return Response.json({}, { status: 403 });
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
    for (const [description, content] of [
      [NEW.description, '<p>Something else</p>'],
      ['<b>What to do</b>', '<p>What to do</p>'],
      ['Pay 10 500 euros', '<p>Pay 10500 euros</p>'],
      ['Do not pay', '<p>Do <s>not</s> pay</p>'],
      ['&euro;5', '<p>&euro;5</p>'],
      ['One\ntwo', '<p>Onetwo</p>'],
      ['Keep if x < 5 and y > 3', '<p>Keep if x  3</p>'],
      ['Write &amp; so', '<p>Write &amp; so</p>'],
      ['See it', '<p>See <a href="https://other.test">it</a></p>'],
      ['See it', '<p>See it<img src="https://other.test/x"></p>'],
      ['See it', '<p title="not">See it</p>'],
      ['All files', '<p>All <!-- but one --> files</p>'],
    ]) {
      saves = body => ({ ...body, content });
      const { text } = await call('create_task', { ...NEW, description });
      expect(text).toMatch(/^Task created\. The desc/);
      expect(text).toContain('The description has formatting tags');
    }
  });

  it('asks nobody to compare a description that differs in its tags only', async () => {
    for (const [description, content] of [
      [NEW.description, `<p>${NEW.description}</p>`],
      [
        '1 < 2 > 0 & "so"\n\non',
        '<p>1 &lt; 2 &gt; 0 &amp; &quot;so&quot;</p><p><b>o</b>n&nbsp;</p>',
      ],
      ['a\nb', 'a<br>b<br />'],
      ['&lt;', '<p>&amp;lt;</p>'],
    ]) {
      saves = body => ({ ...body, content });
      const { text } = await call('create_task', { ...NEW, description });
      expect(text).not.toContain('formatting tags');
      expect(text.split('\n')[0]).not.toContain('description');
    }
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

describe('a task that is there already', () => {
  const there = { id: '5', project_id: '6', task_id: '99', follow_up: false };

  it('is named by the answer to a new one, which is still made', async () => {
    links = [there, { ...there, id: '4', project_id: '8' }];
    const { text, isError } = await call('create_task', { ...NEW, name: ' other' });
    expect(isError).toBe(false);
    expect(text).toContain(
      'There was already one with this name in this project: task 5, "Other", shown as done.'
    );
    expect(writes).toHaveLength(1);
  });

  it('is not a task of another project, or one with another name', async () => {
    links = [{ ...there, project_id: '8' }];
    expect((await call('create_task', { ...NEW, name: 'Other' })).text).not.toContain('already');
    links = [there];
    expect((await call('create_task', NEW)).text).not.toContain('already');
  });

  it('is looked for in every task, a page of names at a time', async () => {
    links = Array.from({ length: 250 }, (_, i) => ({ ...there, id: `${i}`, task_id: `t${i}` }));
    const asked: number[] = [];
    named = ids => {
      asked.push(ids.length);
      return Response.json({ data: ids.map(id => ({ id, name: id === 't240' ? 'New' : 'x' })) });
    };
    expect((await call('create_task', NEW)).text).toContain('in this project: task 240, "New".');
    expect(asked.slice(0, 3)).toEqual([100, 100, 50]);
  });

  it('may be one of several when a page of names cannot be read, and no more are asked for', async () => {
    links = Array.from({ length: 250 }, (_, i) => ({ ...there, id: `${i}`, task_id: `t${i}` }));
    let reads = 0;
    named = ids => {
      reads += 1;
      if (reads > 1) return Response.json({}, { status: 503 });
      return Response.json({ data: ids.map(id => ({ id, name: id === 't3' ? 'New' : 'x' })) });
    };
    const { text } = await call('create_task', { ...NEW });
    expect(text).toContain('in this project: task 3, "New". Not every task could be read');
    // One more is the read of the new task itself, which is tried again
    expect(writes).toHaveLength(1);
    expect(text).toMatch(/^Task created\. .*could not be read afterwards/);
  });

  it('is not looked for past the time that the new one can wait', async () => {
    links = Array.from({ length: 250 }, (_, i) => ({ ...there, id: `${i}`, task_id: `t${i}` }));
    let reads = 0;
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + reads * 5_000);
    named = ids => {
      reads += 1;
      return Response.json({ data: ids.map(id => ({ id, name: 'x' })) });
    };
    const result = await listSameTasks({ project_id: 6, name: 'New' });
    clock.mockRestore();
    expect(result).toEqual({ same: [], complete: false });
    expect(reads).toBe(1);
  });

  it('is asked for once, also when Factorial fails', async () => {
    const answer = globalThis.fetch;
    let reads = 0;
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) => {
      const list = new URL(input).pathname.endsWith('/project_tasks');
      if (!list || (init.method ?? 'GET') !== 'GET') return answer(input, init);
      reads += 1;
      return Promise.resolve(Response.json({}, { status: 503 }));
    });
    expect((await call('create_task', NEW)).text).toContain('could not be read: look at the list');
    expect(reads).toBe(1);
    expect(writes).toHaveLength(1);
  });

  it('is said when nobody knows whether the new one was made', async () => {
    links = [{ ...there, task_id: '9' }];
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init: RequestInit = {}) =>
      init.method === 'POST'
        ? Promise.resolve(Response.json({}, { status: 502 }))
        : answer(input, init)
    );
    const { text } = await call('create_task', { ...NEW, name: 'Old' });
    expect(text).toContain('There was already one with this name in this project: task 5, "Old".');
    expect(text).not.toMatch(/^Task created/);
  });

  it('is not a task that points to nothing', async () => {
    links = [{ ...there, task_id: null }];
    expect((await call('create_task', NEW)).text).not.toMatch(/already/);
    expect((await call('create_task', { ...NEW, name: ' ' })).text).not.toMatch(/already/);
  });

  it('may be one whose name cannot be read', async () => {
    links = [{ ...there, task_id: '50' }];
    const { text } = await call('create_task', NEW);
    expect(text).toMatch(/^Task created/);
    expect(text).toContain('Whether there was already a task with this name in this project could');
    expect(writes).toHaveLength(1);
    // Read, but without a name that can be compared
    links = [there];
    named = ids => Response.json({ data: ids.map(id => ({ id, name: '', status: 'done' })) });
    expect((await call('create_task', NEW)).text).toContain('Whether there was already a task');
  });
});

describe('a changed task', () => {
  it('sends a project and a task whose ID is too large for a number as they were given', async () => {
    const project_id = '9007199254740993';
    // Its number is the one that the other rounds to
    links = [
      { ...link, id: '70', project_id: '9007199254740992' },
      { ...link, project_id },
    ];
    task = { ...task, name: 'New' };
    const made = await call('create_task', { ...NEW, project_id });
    expect(made.text).toMatch(/^Task created/);
    expect(made.text).toMatch(/There was already one[^.]*: task 7,/);
    await call('update_task', { id: '9007199254740995', name: 'New' });
    expect(writes.map(({ path, body }) => [path, body.project_id])).toEqual([
      ['/project_management/project_tasks', project_id],
      ['/project_management/project_tasks/9007199254740995', undefined],
    ]);
  });

  it('says what it held before', async () => {
    const { text, isError } = await call('update_task', { id: 7, name: 'New', status: 'done' });
    expect(isError).toBe(false);
    expect(text).toMatch(/^Task updated/);
    expect(text).toMatch(/Before.*Old/);
    expect(text).toMatch(/Before.*todo/);
    expect(text).not.toMatch(/Before.*2026-03-02/);
    expect(writes).toHaveLength(1);
  });

  it('is not given another ID when Factorial does not find what was just read', async () => {
    refusesWrites = 404;
    const { text, isError } = await call('update_task', { id: 7, name: 'New' });
    expect(isError).toBe(true);
    expect(text).toContain('was read just before, so the ID of the task is right');
    expect(text).toContain('Do not look for another ID for the task.');
    // The link was read, and what it points to was not
    task = undefined;
    clearCache();
    expect((await call('update_task', { id: 7, name: 'New' })).text).toContain('is right');
    // Not read before: the ID may be wrong
    expect((await call('update_task', { id: 8, name: 'New' })).text).not.toContain('is right');
  });

  it('is an error when Factorial changed nothing', async () => {
    saves = () => ({});
    const { text, isError } = await call('update_task', { id: 7, name: 'New' });
    expect(isError).toBe(true);
    expect(text).not.toMatch(/^Task updated/);
    expect(text).toContain('name');
    expect(text).toContain('Old');
  });

  it('is an error when it only holds a value that it held before', async () => {
    saves = () => ({});
    const { text, isError } = await call('update_task', {
      id: 7,
      name: 'Old',
      ends_on: NEW.ends_on,
    });
    expect(isError).toBe(true);
    expect(text).toMatch(/^Error: Nothing shows that the task was updated\. .* of: ends_on\. /);
    // Factorial has the day under another name
    const day = await call('update_task', { id: 7, name: 'New', ends_on: '2026-03-02' });
    expect(day.text).toMatch(/^Error: Nothing shows that the task was updated\. .* of: name\. /);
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
    expect(same.text).not.toContain('held these values before');
    const both = await call('update_task', { id: 7, name: 'Old', status: 'todo' });
    expect(both.text).toContain(doubt);
    expect(both.text).not.toContain('held these values before');
    refusesWrites = 500;
    const unknown = await call('update_task', { id: 7, status: 'done' });
    expect(unknown.text).toMatch(/may have made this change.*Before: status "todo"\. A task/s);
    expect(unknown.text).toContain(doubt);
    refusesWrites = false;
    vanishes = true;
    const unread = await call('update_task', { id: 7, status: 'done' });
    expect(unread.text).toContain('could not be read afterwards');
    expect(unread.text).toContain(doubt);
    vanishes = false;
    task = { id: '9', name: 'Old', content: null, due_on: null, status: 'todo' };
    saves = body => body;
    expect((await call('update_task', { id: 7, status: 'done' })).text).toContain(doubt);
    expect((await call('update_task', { id: 7, name: 'New' })).text).not.toContain(doubt);
    writes = [];
    named = () => Response.json({ data: writes.length > 0 ? [task] : [], meta: {} });
    const unseen = await call('update_task', { id: 7, status: 'done' });
    expect(unseen.text).toContain('What it held before could not be read. A task');
    expect(unseen.text).toContain(doubt);
    writes = [];
    refusesWrites = 500;
    expect((await call('update_task', { id: 7, status: 'done' })).text).toContain(doubt);
    refusesWrites = false;
    named = undefined;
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
