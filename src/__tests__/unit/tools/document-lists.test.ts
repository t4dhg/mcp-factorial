import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callText,
  connect,
  inventEmployees,
  listedIds,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { clearCache } from '../../../api.js';

const document = (id: number, employee: number | null, folder: string) => ({
  id: String(id),
  filename: id % 2 === 0 ? `Contract ${id}.pdf` : `Payslip ${id}.pdf`,
  content_type: 'application/pdf',
  employee_id: employee === null ? null : String(employee),
  folder_id: folder,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('factorial_documents lists', () => {
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    // The stand-in applies no filter, so each answer shows what the server checks.
    vi.stubGlobal(
      'fetch',
      standInFetch(
        {
          '/employees/employees': inventEmployees(60),
          '/documents/folders': [
            { id: '9', name: 'People', parent_folder_id: null, active: true },
            { id: '10', name: 'Payslips', parent_folder_id: '9', active: true },
          ],
          '/documents/documents': [
            ...Array.from({ length: 150 }, (_, i) => document(i + 1, 1, '10')),
            // One document for each of the employees 2 to 60, in another folder.
            ...Array.from({ length: 59 }, (_, i) => document(i + 151, i + 2, '11')),
            document(210, null, '11'),
          ],
        },
        requests
      )
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const call = async (args: Record<string, unknown>) =>
    callText(await connect(registerDocumentsTool), 'factorial_documents', args);

  it('search names a person without a full name by the first and the last one', async () => {
    const people = inventEmployees(1);
    Object.assign(people[0], { full_name: null, first_name: 'Ann', last_name: 'Other' });
    const records = {
      '/employees/employees': people,
      '/documents/folders': [],
      '/documents/documents': [document(1, 1, '10')],
    };
    vi.stubGlobal('fetch', standInFetch(records, []));
    expect(await call({ action: 'search', employee_name: 'ann other' })).toMatch(
      /"employee": ?"Ann Other"/
    );
  });

  it('get_by_employee says how many documents there are and returns the next page', async () => {
    const first = await call({ action: 'get_by_employee', employee_id: 1 });
    expect(listedIds(first)).toEqual(range(1, 100));
    expect(first).toContain('Page 1 of 2 (150 total items) - More pages available');
    expect(listedIds(await call({ action: 'get_by_employee', employee_id: 1, page: 2 }))).toEqual(
      range(101, 150)
    );
  });

  it('get_by_employee returns nobody else’s documents', async () => {
    expect(listedIds(await call({ action: 'get_by_employee', employee_id: 3 }))).toEqual(['152']);
    expect(requests.every(r => r.query.getAll('employee_ids[]').join() === '3')).toBe(true);
  });

  it('list applies the folder and the employee together', async () => {
    const both = { action: 'list', folder_id: 11, employee_id: 3 };
    expect(listedIds(await call(both))).toEqual(['152']);
    expect(requests[0].query.get('folder_id')).toBe('11');
    expect(listedIds(await call({ action: 'list', folder_id: 11 }))).toEqual(range(151, 210));
  });

  it.each([
    [{ action: 'get_by_employee', employee_id: 3 }, 'for employee 3 in folder'],
    [{ action: 'search', employee_name: 'Person 3' }, 'Found 1 documents in folder'],
  ])('%o keeps to the folder, and says so', async (args, heading) => {
    const named = await call({ ...args, folder_id: 11, limit: 1 });
    expect(named).toContain(`${heading} 11 (`);
    const other = await call({ ...args, folder_id: 10 });
    expect(listedIds(other)).toEqual([]);
    expect(other).toContain('in folder 10 (');
    expect(await call({ ...args, folder_id: 0 })).toMatch(/Invalid folder ID/);
    expect(await call(args)).not.toContain('in folder');
  });

  it('list_folders says which folder each one is in', async () => {
    const text = await call({ action: 'list_folders' });
    expect(JSON.parse(text.slice(text.indexOf('[')))).toEqual([
      { id: '9', name: 'People', parent_folder_id: null },
      { id: '10', name: 'Payslips', parent_folder_id: '9' },
    ]);
  });

  it('list_folders gives only the folders directly inside the one named', async () => {
    const folders = [
      ...range(1, 120).map(id => ({ id, name: `Folder ${id}`, parent_folder_id: '200' })),
      { id: '200', name: 'People', parent_folder_id: null },
      { id: '130', name: 'Inside Folder 1', parent_folder_id: '1' },
    ];
    vi.stubGlobal('fetch', standInFetch({ '/documents/folders': folders }));
    const inside = await call({ action: 'list_folders', folder_id: 200 });
    expect(listedIds(inside)).toEqual(range(1, 120));
    expect(inside).toContain('Found 120 folders in folder 200:');
    expect(inside).not.toContain('Not used');
    expect(listedIds(await call({ action: 'list_folders', folder_id: 1 }))).toEqual(['130']);
    const empty = await call({ action: 'list_folders', folder_id: 130 });
    expect(empty).toContain('Found 0 folders in folder 130:');
    expect(empty).not.toContain('There is no folder');
    expect(await call({ action: 'list_folders' })).toContain('Found 122 folders:');
  });

  it('list_folders refuses a folder ID that cannot be one', async () => {
    expect(await call({ action: 'list_folders', folder_id: 0 })).toMatch(/Invalid folder ID/);
  });

  it('list_folders does not take an empty list for a folder that is not there', async () => {
    expect(await call({ action: 'list_folders', folder_id: 77 })).toContain(
      'There is no folder 77 in the list'
    );
  });

  it.each([
    { action: 'list' },
    { action: 'get_by_employee', employee_id: 1 },
    { action: 'search', employee_name: 'Person' },
  ])('$action does not take an empty list for a folder that is not there', async args => {
    const said = 'There is no folder';
    expect(await call({ ...args, folder_id: 77 })).toContain(`${said} 77 in the list.`);
    // One that is there and empty, and one with documents
    expect(await call({ ...args, folder_id: 9 })).toMatch(/Found 0 documents(?![^]*There is no)/);
    expect(await call({ ...args, folder_id: 10 })).not.toContain(said);
    // Not known to be missing when the folders have no ID, do not come or cannot be read
    const real = globalThis.fetch;
    const nothing = /Found 0 documents(?![^]*There is no)/;
    const folders = (answer: () => Promise<Response>) => {
      clearCache();
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
        url.includes('/documents/folders') ? answer() : real(url, init)
      );
    };
    folders(() => Promise.resolve(Response.json({ data: [{ uuid: '77' }], meta: {} })));
    expect(await call({ ...args, folder_id: 77 })).toMatch(nothing);
    folders(() => new Promise(() => undefined));
    vi.useFakeTimers();
    const pending = call({ ...args, folder_id: 77 });
    await vi.advanceTimersByTimeAsync(5_001);
    vi.useRealTimers();
    expect(await pending).toMatch(nothing);
    clearCache();
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.includes('/documents/folders')
        ? Promise.resolve(Response.json({}, { status: 403 }))
        : real(url, init)
    );
    expect(await call({ ...args, folder_id: 77 })).toMatch(/Found 0 documents(?![^]*There is no)/);
  });

  it('list_folders gives the folders of every page', async () => {
    const folders = range(1, 130).map(id => ({ id, name: `Folder ${id}`, parent_folder_id: null }));
    vi.stubGlobal('fetch', standInFetch({ '/documents/folders': folders }));
    expect(listedIds(await call({ action: 'list_folders' }))).toEqual(range(1, 130));
  });

  it('list without a filter reads one page and gives the total', async () => {
    const text = await call({ action: 'list', limit: 20, page: 2 });
    expect(listedIds(text)).toEqual(range(21, 40));
    expect(text).toContain('Page 2 of 11 (210 total items)');
    expect(requests).toHaveLength(1);
  });

  it.each([{ employee_id: 0 }, { folder_id: 0 }])('list refuses %o', async filter => {
    expect(await call({ action: 'list', ...filter })).toMatch(/Invalid .* ID/);
    expect(requests).toEqual([]);
  });

  it('search looks at everybody whose name matches', async () => {
    const text = await call({ action: 'search', employee_name: 'Person', page: 3 });
    expect(listedIds(text)).toEqual(range(201, 209));
    expect(text).toContain('60 employees match "Person"');
    expect(text).toContain('(209 total items)');
  });

  it('search says whose documents are of somebody who is not active', async () => {
    const people = inventEmployees(3).map((one, i) => ({ ...one, active: [true, false, null][i] }));
    const documents = [1, 2, 3].map(id => ({ id, filename: 'a.pdf', employee_id: String(id) }));
    vi.stubGlobal(
      'fetch',
      standInFetch({ '/employees/employees': people, '/documents/documents': documents } as never)
    );
    const text = await call({ action: 'search', employee_name: 'Person' });
    const rows = JSON.parse(/\[\n[^]*\n\]/.exec(text)![0]) as Array<{ employee_active?: false }>;
    expect(rows.map(row => row.employee_active)).toEqual([undefined, false, undefined]);
    expect(text).not.toContain('employee_has_left');
    Object.assign(people[0], { terminated_on: '2020-01-31' });
    clearCache();
    const later = await call({ action: 'search', employee_name: 'Person' });
    expect(later.match(/"employee_id":"1".*"employee_has_left":true/g)).toHaveLength(1);
    expect(later.match(/employee_has_left/g)).toHaveLength(1);
  });

  it('search applies the pattern before it counts', async () => {
    const text = await call({
      action: 'search',
      employee_name: 'Person 60',
      document_pattern: 'PAYSLIP',
    });
    expect(listedIds(text)).toEqual(['209']);
    expect(text).toContain('"employee":"Person 60"');
    expect(text).toContain('"employee_id":"60"');
    expect(
      listedIds(
        await call({
          action: 'search',
          employee_name: 'Person 60',
          document_pattern: 'contract',
        })
      )
    ).toEqual([]);
  });

  it('search finds a name with or without its accents', async () => {
    const search = (document_pattern: string) =>
      call({ action: 'search', employee_name: 'Person 60', document_pattern });
    expect(listedIds(await search('PÁYSLIP'))).toEqual(['209']);
  });

  it('search does not say that nothing matches when Factorial sends no file names', async () => {
    const serve = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const answer = await serve(input, init);
      const { data, meta } = (await answer.json()) as { data: object[]; meta: object };
      return Response.json({ data: data.map(d => ({ ...d, filename: undefined })), meta });
    });
    const search = { action: 'search', employee_name: 'Person 60' };
    expect(await call({ ...search, document_pattern: 'x' })).toContain('without filename');
    expect(await call(search)).toContain('Found');
  });

  it('writes no document record to the debug log', async () => {
    vi.stubEnv('DEBUG', 'true');
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await call({ action: 'list' });
    await call({ action: 'get_by_employee', employee_id: 3 });
    const lines = JSON.stringify(log.mock.calls);
    log.mockRestore();
    expect(lines).toContain('documents');
    expect(lines).not.toContain('.pdf');
  });
});

describe('factorial_documents get', () => {
  const [ann, bob] = inventEmployees(2);
  let company: Parameters<typeof standInFetch>[0];
  let requests: StandInRequest[];

  beforeEach(() => {
    clearCache();
    requests = [];
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    company = {
      '/employees/employees': [
        { ...ann, id: '1', access_id: '52', full_name: 'Ann Example', active: true },
        // The access of Ann is the employee ID of nobody, that of Bob is the ID of Ann
        { ...bob, id: '2', access_id: '1', full_name: 'Bob Example', active: false },
      ],
      '/documents/documents': [
        { ...document(5, 2, '9'), author_id: '1', signees: ['52', '2'] },
        document(6, null, '9'),
      ],
    };
    vi.stubGlobal('fetch', standInFetch(company, requests));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const get = async (id: number) =>
    callText(await connect(registerDocumentsTool), 'factorial_documents', { action: 'get', id });
  const whom = (text: string) =>
    JSON.parse(text.slice(text.lastIndexOf('\n\n{'))) as Record<string, unknown>;

  it('names the owner by the employee ID, and the author and signees by the access ID', async () => {
    const text = await get(5);
    expect(text).toContain('"author_id": "1"');
    expect(whom(text)).toEqual({
      employee: { employee_id: '2', name: 'Bob Example', active: false },
      author: { employee_id: '2', name: 'Bob Example', active: false },
      signees: [
        { employee_id: '1', name: 'Ann Example' },
        { access_id: '2', name: null },
      ],
    });
    expect(text).toContain('which is not their employee ID');
  });

  it('gives the document when nobody can be read', async () => {
    delete company['/employees/employees'];
    const text = await get(5);
    expect(text).toMatch(/^Document details:/);
    expect(whom(text)).toEqual({
      employee: { employee_id: '2', name: null },
      author: { access_id: '1', name: null },
      signees: [
        { access_id: '52', name: null },
        { access_id: '2', name: null },
      ],
    });
  });

  it.each([
    [{ author_id: '1' }, { author: { employee_id: '2', name: 'Bob Example', active: false } }],
    [{ signees: ['52'] }, { signees: [{ employee_id: '1', name: 'Ann Example' }] }],
    [{ employee_id: '1' }, { employee: { employee_id: '1', name: 'Ann Example' } }],
  ])('names whom a document has when it holds only %j', async (only, expected) => {
    (company['/documents/documents'] as object[]).push({ ...document(7, null, '9'), ...only });
    expect(whom(await get(7))).toEqual(expected);
  });

  it('names a person without a full name by the first and the last one', async () => {
    const [ann] = company['/employees/employees'] as Array<Record<string, unknown>>;
    Object.assign(ann, { full_name: null, first_name: 'Ann', last_name: 'Other' });
    expect(await get(5)).toContain('"name": "Ann Other"');
  });

  it('reads nobody for a document that names nobody', async () => {
    expect(await get(6)).not.toContain('Who the IDs are');
    expect(JSON.stringify(requests)).not.toContain('/employees/employees');
  });
});
