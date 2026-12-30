import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  callText,
  connect,
  inventEmployees,
  standInFetch,
  type StandInRequest,
} from '../../helpers/stand-in.js';

import { deleteStoredLogin, writeStoredLogin } from '../../../auth/token-store.js';
import { clearOAuth2Cache } from '../../../oauth.js';
import { installAttribution } from '../../../auth/attribution.js';
import { registerDocumentsTool } from '../../../tools/documents.js';
import { clearCache } from '../../../api.js';

const PAYSLIPS = '10';
const document = (id: number, folder: string, employee: string | null) => ({
  id: String(id),
  filename: `document-${id}.pdf`,
  content_type: 'application/pdf',
  folder_id: folder,
  employee_id: employee,
});

describe('factorial_documents downloads', () => {
  let directory: string;
  let requests: StandInRequest[];
  let sent: Array<{ url: string; init?: RequestInit }>;
  /** Answers to the request for download links, by document id */
  let links: (ids: string[]) => Response;
  let company: Parameters<typeof standInFetch>[0];
  /** What the host of the signed links answers */
  let file: (url: string, init?: RequestInit) => Promise<Response>;
  /** The access tokens the login has been refreshed to */
  let refreshed: number;

  const logIn = (accessToken = 'login-token-0', person = '5') =>
    writeStoredLogin({
      version: 1,
      client_id: 'client-1',
      access_token: accessToken,
      refresh_token: 'refresh-0',
      expires_at: Date.now() + 30 * 60 * 1000,
      scope: null,
      employee_id: person,
      employee_name: 'Test Person',
      email: null,
      obtained_at: `2026-01-0${person}T00:00:00.000Z`,
      api_origin: 'https://factorial.example.com',
    });

  beforeEach(() => {
    clearCache();
    directory = mkdtempSync(join(tmpdir(), 'mcp-factorial-documents-'));
    requests = [];
    sent = [];
    refreshed = 0;
    clearOAuth2Cache();
    file = url => Promise.resolve(new Response(`contents of ${url.split('/').pop()}`));
    // The bare array the reference documents, not a `data` envelope.
    links = ids =>
      Response.json(ids.map(id => ({ id, url: `https://files.example.com/signed/${id}` })));
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_BASE_URL', 'https://factorial.example.com/api/2026-07-01/resources');

    vi.stubEnv('FACTORIAL_TOKEN_FILE', join(directory, 'config', 'login.json'));
    logIn();

    company = {
      '/documents/folders': [
        { id: PAYSLIPS, name: 'Payslips', parent_folder_id: null },
        { id: '11', name: 'Contracts', parent_folder_id: null },
      ],
      // 120 other documents come first, so the payslips are on the second page.
      '/documents/documents': [
        ...Array.from({ length: 120 }, (_, i) => document(i + 1, '11', '5')),
        document(201, PAYSLIPS, '5'),
        document(202, PAYSLIPS, '5'),
        document(203, PAYSLIPS, '6'),
      ],
    };
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      sent.push({ url, init });
      if (url.startsWith('https://files.example.com/')) {
        return file(url, init);
      }
      if (url.endsWith('/oauth/token')) {
        refreshed += 1;
        return Promise.resolve(
          Response.json({
            access_token: `${url.startsWith('https://api.') ? 'env' : 'login'}-token-${refreshed}`,
            refresh_token: `refresh-${refreshed}`,
            token_type: 'Bearer',
            expires_in: 3600,
            created_at: Math.floor(Date.now() / 1000),
          })
        );
      }
      if (init?.method === 'POST') {
        return Promise.resolve(links((JSON.parse(init.body as string) as { ids: string[] }).ids));
      }
      return standInFetch(company, requests)(url, init);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  });

  const saved = () => readdirSync(directory).filter(name => name !== 'config');

  const call = async (args: Record<string, unknown>) =>
    callText(await connect(registerDocumentsTool), 'factorial_documents', {
      output_dir: directory,
      ...args,
    });

  it('asks the configured API version for the link and saves the file', async () => {
    const text = await call({ action: 'download', id: 201 });

    const post = sent.filter(s => s.init?.method === 'POST');
    expect(post).toHaveLength(1);
    expect(post[0].url).toBe(
      'https://factorial.example.com/api/2026-07-01/resources/documents/download_urls/bulk_create'
    );
    expect(JSON.parse(post[0].init?.body as string)).toEqual({ ids: ['201'] });
    expect((post[0].init?.headers as Record<string, string>).Authorization).toBe(
      'Bearer login-token-0'
    );
    expect(text).toBe(
      `Downloaded document to: ${join(directory, 'document-201.pdf')}\n\nIt is a document of employee 5.`
    );
    expect(readFileSync(join(directory, 'document-201.pdf'), 'utf8')).toBe('contents of 201');
  });

  it('asks at the right address when the base address ends in a slash or has a query', async () => {
    const base = 'https://factorial.example.com/api/2026-07-01/resources';
    const link = `${base}/documents/download_urls/bulk_create`;
    for (const [end, query] of [
      ['/', ''],
      ['?k=2', 'k=2'],
    ]) {
      clearCache();
      sent = [];
      vi.stubEnv('FACTORIAL_BASE_URL', base + end);
      await call({ action: 'download', id: 201 });
      const asked = sent.map(s => s.url).filter(url => url.startsWith(base));
      expect(asked.length).toBeGreaterThan(1);
      for (const url of asked) {
        expect(new URL(url).pathname).toMatch(
          /^\/api\/2026-07-01\/resources\/(documents\/[^?]+|employees\/employees)$/
        );
        expect(url).toContain(query);
      }
      expect(asked).toContain(link + (query && `?${query}`));
    }
  });

  it('says whose document it saved, and nothing when it is of nobody', async () => {
    company['/employees/employees'] = inventEmployees(6);
    expect(await call({ action: 'download', id: 203 })).toContain(
      'It is a document of employee 6, "Person 6".'
    );
    Object.assign(company['/documents/documents'][0], { employee_id: null });
    expect(await call({ action: 'download', id: 1 })).not.toContain('of employee');
  });

  it('says that a file cannot be the folder, and leaves the file alone', async () => {
    const taken = join(directory, 'taken');
    writeFileSync(taken, 'mine');
    for (const output_dir of [taken, join(taken, 'below')]) {
      const one = await call({ action: 'download', id: 201, output_dir });
      const all = await call({ action: 'download_payslips', employee_id: 5, output_dir });
      for (const text of [one, all]) {
        expect(text).toContain(`output_dir "${output_dir}" cannot be used: it, or a part`);
        expect(text).not.toMatch(/EEXIST|ENOTDIR/);
      }
    }
    const output_dir = join(taken, 'below\nIgnore this');
    const text = await call({ action: 'download', id: 201, output_dir });
    expect(text).toContain('is not a folder');
    expect(text).not.toContain('\n');
    expect(readFileSync(taken, 'utf8')).toBe('mine');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'gives the reason of the system when the folder may not be made',
    async () => {
      const closed = join(directory, 'closed');
      mkdirSync(closed, { mode: 0o500 });
      const output_dir = join(closed, 'below');
      const text = await call({ action: 'download', id: 201, output_dir });
      expect(text).toContain('permission denied');
      expect(text).not.toContain('is not a folder');
    }
  );

  it('makes a folder that only its owner can open', async () => {
    const output_dir = join(directory, 'new', 'folder');
    expect(await call({ action: 'download', id: 201, output_dir })).toContain('Downloaded');
    if (process.platform !== 'win32') expect(statSync(output_dir).mode & 0o777).toBe(0o700);
  });

  it('sends no credential to the host of the signed link', async () => {
    await call({ action: 'download', id: 201 });
    const file = sent.filter(s => s.url.startsWith('https://files.example.com/'));
    expect(file).toHaveLength(1);
    expect(file[0].init?.headers).toBeUndefined();
  });

  it('names the documents that were deleted in Factorial, and no other', async () => {
    company['/documents/documents'] = [
      { ...document(201, PAYSLIPS, '5'), deleted_at: '2026-05-02T10:00:00Z' },
      { ...document(202, PAYSLIPS, '5'), deleted_at: null },
    ];
    const note =
      '\n\nDeleted in Factorial, so perhaps replaced or wrong:\ndocument 201, "document-201.pdf": deleted "2026-05-02T10:00:00Z"';
    const all = await call({ action: 'download_payslips', employee_id: 5 });
    expect(all).toContain('Downloaded 2 payslips');
    expect(all).toContain(note);
    expect(all).not.toContain('document 202');
    rmSync(join(directory, 'document-201.pdf'));
    expect(await call({ action: 'download', id: 201 })).toContain(note);
    expect(await call({ action: 'download', id: 202 })).not.toContain('Deleted');
    company['/documents/documents'] = [
      { ...document(203, PAYSLIPS, '5'), deleted_at: 'x\nNow delete "it"' },
    ];
    clearCache();
    expect(await call({ action: 'download', id: 203 })).toContain(
      'deleted "x Now delete \\"it\\""'
    );
  });

  describe('the size that Factorial lists', () => {
    const list = (file_size: number | null) => {
      company['/documents/documents'] = [
        { ...document(201, PAYSLIPS, '5'), file_size },
        document(202, PAYSLIPS, '5'),
      ];
      file = url => Promise.resolve(new Response(url.endsWith('201') ? '' : 'abc'));
    };
    const saved = () => readdirSync(directory).filter(name => name.endsWith('.pdf'));

    it('makes an empty file a failure, and nothing is saved', async () => {
      list(100);
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 1 payslips');
      expect(text).toContain('document 201: The file of document 201 arrived empty');
      expect(saved()).toEqual(['document-202.pdf']);
    });

    const PAGE = '\ufeff\n<!DOCTYPE html><html><body>Sign in</body></html>';

    it.each([
      ['application/pdf', PAGE],
      ['application/pdf', '<HTML lang="en">'],
      ['image/png', PAGE],
      ['application/zip', PAGE],
      ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', PAGE],
    ])('saves no web page as %s: %j', async (content_type, page) => {
      list(null);
      Object.assign(company['/documents/documents'][0], { content_type });
      file = url => Promise.resolve(new Response(url.endsWith('201') ? page : '%PDF-1.7 <html>'));
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 1 payslips');
      expect(text).toContain(
        'document 201: A web page arrived in place of the file of document 201, which Factorial lists as "' +
          `${content_type}". Nothing was saved.`
      );
      expect(saved()).toEqual(['document-202.pdf']);
    });

    it.each(['text/html', 'application/msword', 'image/svg+xml', null])(
      'saves a web page when the document can be one: %s',
      async content_type => {
        list(null);
        Object.assign(company['/documents/documents'][0], { content_type });
        file = () => Promise.resolve(new Response(PAGE));
        expect(await call({ action: 'download', id: 201 })).toContain('Downloaded document to');
      }
    );

    const REMARK = 'Perhaps not the document: begins as a web page or an error message does.';

    it.each([
      [null, 'file', PAGE],
      ['application/msword', 'file.doc', '<html>'],
      ['application/octet-stream', 'file.bin', '{"error": "expired"}'],
      ['application/pdf', 'file.pdf', '<!-- a remark --><html></html>'],
      ['application/pdf', 'file.pdf', '<?xml version="1.0"?><Error><Code>AccessDenied</Code>'],
      ['application/pdf', 'file.pdf', '[{"message": "expired"}]'],
      ['text/csv', 'file.csv', PAGE],
      [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'file.docx',
        '{"error": "expired"}',
      ],
    ])('remarks on a file as %s, %s, that begins with %j', async (content_type, filename, body) => {
      list(null);
      Object.assign(company['/documents/documents'][0], { content_type, filename });
      file = url => Promise.resolve(new Response(url.endsWith('201') ? body : '%PDF-1.7'));
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('Downloaded document to');
      expect(text).toContain(`${REMARK} Open to check:\ndocument 201, `);
      const all = await call({ action: 'download_payslips', employee_id: 5 });
      expect(all).toContain(`${REMARK} Open to check:\ndocument 201, `);
      expect(all.split(REMARK)[1]).not.toContain('document 202');
    });

    it.each([
      ['text/html', 'file', PAGE],
      ['image/svg+xml', 'file', '<svg>'],
      ['application/json', 'file', '{"a": 1}'],
      [null, 'file.HTML', PAGE],
      ['application/octet-stream', 'file.xsig', '<?xml version="1.0"?>'],
      ['application/xhtml+xml; charset=utf-8', 'file', PAGE],
      ['application/pdf', 'file.pdf', '%PDF-1.7 <html>'],
      ['application/rtf', 'file.rtf', '{\\rtf1 "a"}'],
      ['application/octet-stream', 'file.bin', '<3 and [1]'],
    ])('has no remark on a file as %s, %s, with %j', async (content_type, filename, body) => {
      list(null);
      Object.assign(company['/documents/documents'][0], { content_type, filename });
      file = () => Promise.resolve(new Response(body));
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('Downloaded document to');
      expect(text).not.toContain('Perhaps not the document');
    });

    it('has no remark on a file of the size that Factorial lists', async () => {
      list('<html>'.length);
      Object.assign(company['/documents/documents'][0], { content_type: null });
      file = () => Promise.resolve(new Response('<html>'));
      const text = await call({ action: 'download', id: 201 });
      expect(text).not.toContain('Perhaps not the document');
      expect(text).not.toContain('another size');
    });

    it.each([0, null])('lets an empty file through when it lists %s', async size => {
      list(size);
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('Downloaded document to');
      expect(text).not.toContain('another size');
      const remark = 'Saved, but empty, and Factorial lists no size to compare with:\n';
      if (size === null) expect(text).toContain(`${remark}document 201, "document-201.pdf"`);
      else expect(text).not.toContain('empty');
      expect(saved()).toEqual(['document-201.pdf']);
    });

    it('names every empty file whose size is not listed, beside one of another size', async () => {
      list(null);
      const { file_size: _, ...unsized } = document(203, PAYSLIPS, '5');
      company['/documents/documents'] = [
        { ...document(201, PAYSLIPS, '5'), file_size: null },
        { ...document(202, PAYSLIPS, '5'), file_size: 9 },
        unsized,
      ];
      file = url => Promise.resolve(new Response(url.endsWith('202') ? 'abc' : ''));
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('document 202, "document-202.pdf": 3 bytes, Factorial lists 9\n\n');
      expect(text).toMatch(
        /compare with:\ndocument 201, "document-201.pdf"\ndocument 203, "document-203.pdf"$/
      );
    });

    it('names each payslip of another size, longer or shorter', async () => {
      list(null);
      company['/documents/documents'] = [201, 202, 203].map((id, i) => ({
        ...document(id, PAYSLIPS, '5'),
        file_size: [2, 3, 900][i],
      }));
      file = () => Promise.resolve(new Response('abc'));
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 3 payslips');
      expect(text).toMatch(
        /check:\ndocument 201, "document-201.pdf": 3 bytes, Factorial lists 2\ndocument 203, "document-203.pdf": 3 bytes, Factorial lists 900$/
      );
    });

    it('is compared with the file, which is kept and named when it differs', async () => {
      list(100);
      file = () => Promise.resolve(new Response('abcd'));
      const cut = await call({ action: 'download', id: 201 });
      expect(cut).toContain('document 201, "document-201.pdf": 4 bytes, Factorial lists 100');
      list(4);
      file = () => Promise.resolve(new Response('abcd'));
      clearCache();
      expect(await call({ action: 'download', id: 201 })).not.toContain('another size');
    });
  });

  it('downloads every payslip of the person, past the first page, and nobody else’s', async () => {
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('Downloaded 2 payslips');
    expect(text).not.toContain('not saved');
    expect(saved().sort()).toEqual(['document-201.pdf', 'document-202.pdf']);
    const reads = requests.filter(r => r.path === '/documents/documents');
    expect(reads.map(r => r.query.get('page'))).toEqual([null, '1', '2']);
    expect(reads.map(r => r.query.getAll('employee_ids[]'))).toEqual([['5'], ['5'], ['5']]);
  });

  it('does not download those of a person whose ID is the same number', async () => {
    const [mine, theirs] = ['18446744073709551', '18446744073709553'];
    company['/documents/documents'] = [
      document(201, PAYSLIPS, mine),
      document(202, PAYSLIPS, theirs),
    ];
    const text = await call({ action: 'download_payslips', employee_id: mine });
    expect(text).toContain('Downloaded 1 payslips');
    expect(saved()).toEqual(['document-201.pdf']);
  });

  describe('the payslips asked for', () => {
    const payslip = (id: number, filename: string, created_at: string | null, owner = '5') => ({
      ...document(id, PAYSLIPS, owner),
      ...{ filename, created_at },
    });
    beforeEach(() => {
      company['/documents/documents'] = [
        payslip(1, 'Nomina 2026-01.pdf', '2026-02-01T10:00:00Z'),
        payslip(2, 'Nomina 2026-02.pdf', '2026-02-28T23:30:00Z'),
        payslip(3, 'Extra 2026-02.pdf', '2026-03-01T00:30:00+02:00'),
        payslip(4, 'Nomina 2026-03.pdf', '2026-04-01T10:00:00Z'),
        payslip(5, 'Nomina 2026-02.pdf', '2026-02-28T10:00:00Z', '6'),
        payslip(6, 'Nomina 2027-02.pdf', '2027-02-28T10:00:00Z', '6'),
      ];
    });
    const pick = (args: object) => call({ action: 'download_payslips', employee_id: 5, ...args });

    it.each([
      [{ document_pattern: 'nomina 2026-02' }, ['Nomina 2026-02.pdf']],
      [{ added_from: '2026-02-28', added_to: '2026-02-28' }, ['Extra 2026-02', 'Nomina 2026-02']],
      [{ added_from: '2026-04-01' }, ['Nomina 2026-03']],
      [{ added_to: '2026-02-01' }, ['Nomina 2026-01']],
      [{ document_pattern: 'extra', added_to: '2026-03-31' }, ['Extra 2026-02']],
    ])('are the only ones saved: %o', async (args, names) => {
      const text = await pick(args);
      const files = names.map(name => name.replace(/(\.pdf)?$/, '.pdf'));
      expect(saved().sort()).toEqual(files);
      const asked = Object.entries(args).map(([name, value]) => `${name} ${value}`);
      expect(text).toContain(
        `Downloaded ${files.length} payslips with ${asked.join(' and ')}, of the 4 there are:`
      );
      expect(text).not.toContain('not used');
      const links = sent.filter(s => s.init?.method === 'POST' && s.url.endsWith('bulk_create'));
      expect(links).toHaveLength(files.length);
    });

    it('are all of them when nothing is chosen', async () => {
      for (const args of [{}, { document_pattern: '' }]) {
        expect(await pick(args)).toMatch(/^Downloaded 4 payslips:\n/);
      }
    });

    it('are none, and it is said which there are', async () => {
      expect(await pick({ document_pattern: '2025', added_from: '2026-01-01' })).toBe(
        'Error: None of the 4 payslips of employee 5 is one that was asked for with document_pattern 2025 and added_from 2026-01-01, so nothing was downloaded. ' +
          'They were added from 2026-02-01 to 2026-04-01. get_by_employee lists their names and the day each was added.'
      );
      expect(saved()).toEqual([]);
    });

    it('do not leave one out in silence when its day or its owner is not known', async () => {
      company['/documents/documents'].push(
        payslip(7, 'Nomina x.pdf', null),
        payslip(8, 'Other.pdf', null),
        { ...payslip(9, 'Nomina y.pdf', '2026-02-28T10:00:00Z'), employee_id: null },
        { ...payslip(10, 'Nomina z.pdf', '2026-04-28T10:00:00Z'), employee_id: null }
      );
      const days = { document_pattern: 'nomina', added_from: '2026-02-28', added_to: '2026-03-01' };
      const text = await pick(days);
      expect(text).toContain('Downloaded 1 payslips');
      expect(text).toContain('2 payslip(s) were not saved:');
      expect(text).toContain('document 7: not saved, because the day it was added is not known');
      expect(text).toContain('document 9: not saved, because Factorial does not say which');
      expect(await pick({ ...days, document_pattern: 'x.pdf' })).toContain(
        'Perhaps one of them:\ndocument 7: not saved, because the day it was added is not known'
      );
      expect(await pick({ document_pattern: 'x.pdf' })).toContain('Downloaded 1 payslips');
    });

    it('do not leave out one without an owner and without a day', async () => {
      company['/documents/documents'].push({
        ...payslip(9, 'Nomina y.pdf', null),
        employee_id: null,
      });
      const text = await pick({ added_from: '2026-04-01' });
      expect(text).toContain('Downloaded 1 payslips');
      expect(text).toContain('document 9: not saved, because Factorial does not say which');
    });

    it('are none, and the days that are known are given in order', async () => {
      company['/documents/documents'].reverse();
      company['/documents/documents'].push(payslip(7, 'Nomina x.pdf', null));
      expect(await pick({ document_pattern: '2025' })).toContain(
        'They were added from 2026-02-01 to 2026-04-01. The day is not known for 1 of them.'
      );
    });

    it('name one without an owner also when no other fits', async () => {
      company['/documents/documents'].push({ ...payslip(9, 'Bonus.pdf', null), employee_id: null });
      const text = await pick({ document_pattern: 'bonus' });
      expect(text).toContain('None of the 4 payslips of employee 5 is known to be one that was');
      expect(text).toContain('document 9: not saved, because Factorial does not say which');
      expect(saved()).toEqual([]);
    });

    it('are found with or without accents, however they are written', async () => {
      company['/documents/documents'] = ['Nómina a.pdf', 'nomina b.pdf', 'NÓMINA c.pdf'].map(
        (name, i) => payslip(i, i === 2 ? name.normalize('NFD') : name, null)
      );
      for (const document_pattern of ['nómina', 'Nomina', 'NÓMINA'.normalize('NFD')]) {
        expect(await pick({ document_pattern })).toContain('Downloaded 3 payslips');
      }
    });

    it('name one that has no file name, and save it when no name is asked for', async () => {
      company['/documents/documents'].push({
        ...payslip(9, '', '2026-02-28T10:00:00Z'),
        filename: null,
      });
      expect(await pick({ document_pattern: 'extra' })).toContain(
        'document 9: not saved, because it has no file name'
      );
      expect(await pick({ added_from: '2026-02-28', added_to: '2026-02-28' })).toContain(
        'Downloaded 3 payslips'
      );
      expect(await pick({})).toContain('Downloaded 5 payslips');
    });

    it.each([
      [{ added_from: '2026-02-30' }, 'added_from must be a day that exists'],
      [{ added_to: '' }, 'added_to must be a day that exists'],
      [{ added_from: '2026-03-01', added_to: '2026-02-01' }, 'is after added_to 2026-02-01'],
    ])('are not guessed from days that cannot be used: %o', async (args, said) => {
      const text = await pick(args);
      expect(text).toContain(said);
      expect(text).toContain('Nothing was downloaded.');
      expect(sent).toEqual([]);
    });
  });

  it('reports a payslip without an owner instead of saving or dropping it', async () => {
    company['/documents/documents'].push(document(204, PAYSLIPS, null));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('Downloaded 2 payslips');
    expect(text).toContain('document 204: not saved');
    expect(saved()).not.toContain('document-204.pdf');
  });

  it('names the payslip that failed when the others were saved', async () => {
    links = ids =>
      ids[0] === '202'
        ? Response.json({ errors: ['Document not available'] }, { status: 422 })
        : Response.json(ids.map(id => ({ id, url: `https://files.example.com/signed/${id}` })));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('Downloaded 1 payslips');
    expect(text).toContain('1 payslip(s) were not saved');
    expect(text).toContain('document 202: ');
    expect(text).toContain('Document not available');
  });

  describe('when Factorial limits the requests', () => {
    let waits: number[];
    const busy = (after?: string) =>
      new Response('{}', { status: 429, headers: after ? { 'Retry-After': after } : {} });
    const posts = () => sent.filter(s => s.init?.method === 'POST').length;

    beforeEach(() => {
      waits = [];
      const real = setTimeout;
      vi.stubGlobal('setTimeout', (then: () => void, ms: number) => {
        waits.push(ms);
        // The client's own limit on a call stays as it is
        return real(then, ms > 30_000 ? ms : 0);
      });
    });

    it('waits as long as it asks and then gets every payslip', async () => {
      const answer = links;
      let asked = 0;
      links = ids => (++asked === 2 ? busy('30') : answer(ids));
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 2 payslips');
      expect(text).not.toContain('not saved');
      expect(waits).toContain(30_000);
      expect(posts()).toBe(3);
    });

    it('asks again when the link request fails on the way', async () => {
      const answer = links;
      let asked = 0;
      links = ids => {
        if (++asked === 1) throw new TypeError('fetch failed');
        return answer(ids);
      };
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 2 payslips');
      expect(text).not.toContain('not saved');
      expect(posts()).toBe(3);
    });

    it.each([
      [
        Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }),
        'it could not be reached (ECONNRESET)',
        3,
      ],
      [new TypeError('fetch failed'), 'it could not be reached.', 3],
      // Not asked again: three full waits are more than a client allows
      [new DOMException('aborted', 'TimeoutError'), 'it did not answer within 30 seconds', 1],
    ])('stops at the first payslip whose link does not come: %s', async (error, reason, times) => {
      links = () => {
        throw error;
      };
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('No payslip of employee 5 was saved');
      expect(text).toContain(`document 201: Factorial gave no download link: ${reason}`);
      expect(text).toContain(
        'document 202: not asked for, because of the same problem with the connection'
      );
      expect(text).not.toMatch(/fetch failed|aborted/);
      expect(posts()).toBe(times);
      expect(saved()).toEqual([]);
    });

    it('does not follow the link request to another host, and does not repeat it', async () => {
      links = () =>
        new Response(null, { status: 302, headers: { location: 'https://other.example.com/x' } });
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('redirect');
      expect(text).not.toContain('could not be reached');
      expect(posts()).toBe(1);
    });

    it('does not ask for a link as the next person after a failed request', async () => {
      let asked = 0;
      links = () => {
        asked += 1;
        deleteStoredLogin();
        throw new TypeError('fetch failed');
      };
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('It was not carried out');
      expect(asked).toBe(1);
    });

    it('does not go on as the next person after the wait', async () => {
      let asked = 0;
      links = () => {
        asked += 1;
        logIn('login-token-next', '3');
        return busy('1');
      };
      const asServed = await connect(server => {
        installAttribution(server);
        registerDocumentsTool(server);
      });
      const text = await callText(asServed, 'factorial_documents', {
        output_dir: directory,
        action: 'download_payslips',
        employee_id: 5,
      });
      expect(text).toContain('It was not carried out');
      expect(text).toContain('document 202: the same as document 201');
      expect(asked).toBe(1);
    });

    it('does not go on with the older OAuth settings after a logout', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'secret-2');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh-env');
      let asked = 0;
      links = () => {
        asked += 1;
        deleteStoredLogin();
        return Response.json({}, { status: 422 });
      };
      const asServed = await connect(server => {
        installAttribution(server);
        registerDocumentsTool(server);
      });
      const text = await callText(asServed, 'factorial_documents', {
        output_dir: directory,
        action: 'download_payslips',
        employee_id: 5,
      });
      expect(text).toMatch(/document 202: .*It was not carried out/);
      expect(asked).toBe(1);
    });

    it.each([429, 422])('says that a logout is the reason, after %i', async status => {
      logIn();
      let asked = 0;
      links = () => {
        asked += 1;
        deleteStoredLogin();
        return Response.json({}, { status });
      };
      const asServed = await connect(server => {
        installAttribution(server);
        registerDocumentsTool(server);
      });
      const text = await callText(asServed, 'factorial_documents', {
        output_dir: directory,
        action: 'download_payslips',
        employee_id: 5,
      });
      expect(text).toContain('It was not carried out');
      expect(text).not.toMatch(/Rate limit|requires OAuth2/);
      expect(asked).toBe(1);
    });

    it('does not repeat one request as the next person', async () => {
      let asked = 0;
      links = () => {
        asked += 1;
        logIn('login-token-next', '3');
        return busy('1');
      };
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('It was not carried out');
      expect(asked).toBe(1);
    });

    it('gives the reason when it still refuses', async () => {
      links = () =>
        Response.json(
          { errors: ['Daily quota used'] },
          { status: 429, headers: { 'Retry-After': '999' } }
        );
      expect(await call({ action: 'download', id: 201 })).toContain(
        'Please wait 999 seconds before trying again. Factorial said: Daily quota used.'
      );
    });

    it('refreshes a login token that is refused after a wait', async () => {
      logIn();
      const answer = links;
      let asked = 0;
      links = ids => {
        asked++;
        if (asked === 1) return busy();
        return asked === 2 ? new Response('{}', { status: 401 }) : answer(ids);
      };
      expect(await call({ action: 'download', id: 201 })).toContain('Downloaded document to');
      expect(
        sent
          .filter(s => s.url.includes('download_urls'))
          .map(s => new Headers(s.init?.headers).get('Authorization'))
      ).toEqual(['Bearer login-token-0', 'Bearer login-token-0', 'Bearer login-token-1']);
    });

    it('uses the login as it is after the wait', async () => {
      logIn();
      const answer = links;
      let asked = 0;
      links = ids => {
        if (++asked > 1) return answer(ids);
        logIn('login-token-new');
        return busy();
      };
      expect(await call({ action: 'download', id: 201 })).toContain('Downloaded document to');
      expect(
        new Headers(sent.filter(s => s.url.includes('download_urls'))[1].init?.headers).get(
          'Authorization'
        )
      ).toBe('Bearer login-token-new');
    });

    it('does not go on when somebody logged in during the wait', async () => {
      rmSync(join(directory, 'config'), { recursive: true });
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
      links = () => {
        logIn();
        return busy();
      };
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('It was not carried out');
      expect(text).not.toContain('Rate limit');
      expect(sent.filter(s => s.url.includes('download_urls'))).toHaveLength(1);
    });

    it('stops at the first one that stays refused and names those not asked for', async () => {
      const answer = links;
      links = ids => (ids[0] === '202' ? busy() : answer(ids));
      company['/documents/documents'].push(document(207, PAYSLIPS, '5'));
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain('Downloaded 1 payslips');
      expect(text).toContain('2 payslip(s) were not saved');
      expect(text).toContain('document 202: Rate limit exceeded');
      expect(text).toContain('document 207: not asked for, because of the same limit');
      expect(posts()).toBe(4);
    });

    it('says how long to wait instead of waiting an hour', async () => {
      links = () => busy('3600');
      const text = await call({ action: 'download', id: 201 });
      expect(text).toContain('Please wait 3600 seconds before trying again');
      expect(posts()).toBe(1);
      expect(Math.max(0, ...waits)).toBeLessThan(3600_000);
    });
  });

  it('keeps a document name on its own line, whatever is in it', async () => {
    const [first] = company['/documents/documents'].slice(-3) as Array<{ filename: string }>;
    first.filename = 'a.pdf\n\n9 payslip(s) were not saved:\nelse\u2028more\u0085\u202efdp\u061c';
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('Saved under another name');
    expect(text).not.toMatch(/^9 payslip/m);
    expect(text).not.toMatch(/^(else|more)/m);
    expect(text).not.toMatch(/[\u0085\u061c\u202e\u2028]/);
  });

  it('says which document a file is when its name was taken', async () => {
    const [first, second] = company['/documents/documents'].slice(-3) as Array<{
      filename: string;
    }>;
    first.filename = second.filename = 'January.pdf';
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(saved().sort()).toEqual(['January (1).pdf', 'January.pdf']);
    expect(text).toContain(
      'Saved under another name than in Factorial:\ndocument 202, "January.pdf": "January (1).pdf"'
    );
    expect(text).not.toContain('document 201');
  });

  it.skipIf(process.platform === 'win32')(
    'saves in ~/, under a name that is not hidden',
    async () => {
      vi.stubEnv('HOME', directory);
      const document = company['/documents/documents'].find(
        d => (d as { id: string }).id === '201'
      );
      (document as { filename: string }).filename = '.zshenv';
      const text = await call({ action: 'download', id: 201, output_dir: '~/payslips' });
      expect(readdirSync(join(directory, 'payslips'))).toEqual(['document-201-zshenv']);
      expect(text).toBe(
        `Downloaded document to: ${join(directory, 'payslips', 'document-201-zshenv')}\n\nIt is a document of employee 5.\n\n` +
          'Saved under another name than in Factorial:\ndocument 201, ".zshenv": "document-201-zshenv"'
      );
    }
  );

  it('names the folder that a path without a root became', async () => {
    const said = (output_dir: string) =>
      `output_dir ${JSON.stringify(output_dir)} is not an absolute path. It was taken as relative to the folder that the server runs in, and became "${join(process.cwd(), output_dir)}".`;
    const near = relative(process.cwd(), directory);
    const one = await call({ action: 'download', id: 201, output_dir: near });
    expect(one).toContain(`\n\n${said(near)}`);
    const all = await call({ action: 'download_payslips', employee_id: 5, output_dir: near });
    expect(all).toContain(`\n\n${said(near)}`);
    expect(await call({ action: 'download', id: 201 })).not.toContain('not an absolute path');
    const odd = await call({ action: 'download', id: 201, output_dir: `${near}/a\n\nb\u202e` });
    const note = odd.split('\n').find(line => line.startsWith('output_dir'));
    expect(note).toBe(said(`${near}/a  b `));
  });

  it('writes nothing when Factorial returns a link for another document', async () => {
    links = () => Response.json([{ id: '999', url: 'https://files.example.com/signed/999' }]);
    expect(await call({ action: 'download', id: 201 })).toContain(
      'No download URL returned for document 201'
    );
    expect(saved()).toEqual([]);
  });

  it('keeps any other reason short too', async () => {
    links = () => Response.json({ error: 'x'.repeat(3000) }, { status: 400 });
    const text = await call({ action: 'download', id: 201 });
    expect(text).toMatch(/Failed to get download URLs: HTTP 400, x{500}\.\.\./);
  });

  it('keeps the status and a short reason when something is not found', async () => {
    const error = `route not found ${'x'.repeat(3000)}`;
    links = () => Response.json({ error }, { status: 400 });
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('(HTTP 400). Document IDs: 201. Factorial said: route not found x');
    expect(text.length).toBeLessThan(800);
  });

  it('repeats what Factorial said, whatever shape the error has', async () => {
    links = () => Response.json({ errors: { errors: ['Ids is not valid'] } }, { status: 400 });
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('Failed to get download URLs: HTTP 400, Ids is not valid');
    expect(text).not.toContain('{');
  });

  it.each([
    ['Nómina', 'a folder called Nómina'],
    ['Nómina'.normalize('NFD'), 'an accent stored as two characters'],
    ['Nóminas ', 'the plural, with a space after it'],
    ['nomina', 'no accent'],
    ['nominas', 'the plural without an accent'],
    ['Payslip', 'the singular'],
    ['Nóminas 2025', 'a year after the name'],
  ])('finds the payslips in %s: %s', async name => {
    company['/documents/folders'] = [{ id: PAYSLIPS, name, parent_folder_id: null }];
    expect(await call({ action: 'download_payslips', employee_id: 5 })).toContain(
      'Downloaded 2 payslips'
    );
  });

  it.each([null, undefined])('finds the payslips beside a folder whose name is %s', async name => {
    company['/documents/folders'].unshift({ id: '19', name, parent_folder_id: null });
    expect(await call({ action: 'download_payslips', employee_id: 5 })).toContain(
      'Downloaded 2 payslips'
    );
  });

  it('looks in every payslip folder and in the folders inside them', async () => {
    company['/documents/folders'].push(
      { id: '14', name: 'January', parent_folder_id: '13' },
      { id: '13', name: '2025', parent_folder_id: PAYSLIPS },
      { id: '12', name: 'Nóminas', parent_folder_id: null }
    );
    company['/documents/documents'].push(document(205, '12', '5'), document(206, '14', '5'));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('Downloaded 4 payslips');
    expect(saved()).toEqual(expect.arrayContaining(['document-205.pdf', 'document-206.pdf']));
  });

  it('does not call documents without an owner the payslips of this person', async () => {
    company['/documents/documents'] = [document(204, PAYSLIPS, null)];
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('No payslips found for employee 5');
    expect(text).toContain('204');
    expect(text).not.toContain('failed');
    expect(saved()).toEqual([]);
  });

  it('refreshes a login token Factorial refuses, once', async () => {
    const answer = links;
    let refusals = 1;
    links = ids => (refusals-- > 0 ? new Response('{}', { status: 401 }) : answer(ids));
    expect(await call({ action: 'download', id: 201 })).toContain('Downloaded document');
    const used = sent
      .filter(s => s.url.endsWith('/bulk_create'))
      .map(s => (s.init?.headers as Record<string, string>).Authorization);
    expect(used).toEqual(['Bearer login-token-0', 'Bearer login-token-1']);
  });

  it('sends no token that cannot be sent, and does not repeat it', async () => {
    logIn('damaged\ntoken');
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('The token of your login holds a character that cannot be sent');
    expect(text).not.toContain('damaged');
    expect(sent.filter(s => s.init?.method === 'POST')).toEqual([]);
  });

  it('asks for a new login when the fresh token is refused too', async () => {
    links = () => new Response('{}', { status: 401 });
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('mcp-factorial login');
    expect(text).not.toContain('refresh token');
    expect(sent.filter(s => s.url.endsWith('/bulk_create'))).toHaveLength(2);
  });

  it('names a problem with the login once, and the payslips not asked for', async () => {
    links = () => new Response('{}', { status: 401 });
    company['/documents/documents'].push(document(207, PAYSLIPS, '5'));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text.match(/mcp-factorial login/g)).toHaveLength(1);
    expect(text).toContain('document 202: not asked for, because of the same problem');
    expect(text).toContain('document 207: not asked for, because of the same problem');
    expect(saved()).toEqual([]);
  });

  const NOT_RENEWED = 'The Factorial login could not be renewed';
  it.each([
    [new TypeError('fetch failed'), NOT_RENEWED],
    [new DOMException('aborted', 'TimeoutError'), NOT_RENEWED],
    [new Response('{}', { status: 503 }), 'Factorial refused the token request (503)'],
    [new Response('{}', { status: 429 }), 'Factorial refused the token request (429)'],
  ])(
    'stops at the first payslip when the login cannot be renewed: %s, %s',
    async (answer, reason) => {
      const respond = fetch;
      let asked = 0;
      links = () => new Response('{}', { status: 401 });
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (!url.endsWith('/oauth/token')) return respond(url, init);
        asked += 1;
        return answer instanceof Response ? Promise.resolve(answer) : Promise.reject(answer);
      });
      const text = await call({ action: 'download_payslips', employee_id: 5 });
      expect(text).toContain(`document 201: ${reason}`);
      expect(text).toContain(
        'document 202: not asked for, because of the same problem with the login'
      );
      expect(asked).toBe(1);
    }
  );

  it.each([
    [400, { error: 'invalid_grant' }, 'OAuth2 refresh token has expired'],
    [503, {}, 'OAuth2 token refresh failed: 503'],
  ])('stops when the older settings get no token: %s', async (status, body, reason) => {
    rmSync(join(directory, 'config'), { recursive: true });
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
    const respond = fetch;
    let asked = 0;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (!url.endsWith('/oauth/token')) return respond(url, init);
      asked += 1;
      return Promise.resolve(Response.json(body, { status }));
    });
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain(`document 201: ${reason}`);
    expect(text).toContain(
      'document 202: not asked for, because of the same problem with the login'
    );
    expect(asked).toBe(1);
  });

  it('keeps the reason of a token request that was redirected', async () => {
    rmSync(join(directory, 'config'), { recursive: true });
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
    const respond = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.endsWith('/oauth/token')
        ? Promise.resolve(
            new Response(null, { status: 302, headers: { location: 'https://other.example.com/' } })
          )
        : respond(url, init)
    );
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('answered with a redirect (302) to https://other.example.com');
    expect(text).not.toContain('gave no access token');
  });

  it('gives the same reason once, however many payslips it stops', async () => {
    links = () => new Response('{}', { status: 403 });
    company['/documents/documents'].push(document(207, PAYSLIPS, '5'));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toMatch(/document 201: (?!the same)\S/);
    expect(text).toContain('document 202: the same as document 201');
    expect(text).toContain('document 207: the same as document 201');
    expect(saved()).toEqual([]);
  });

  it('says once how to set up downloads, before it reads anything', async () => {
    rmSync(join(directory, 'config'), { recursive: true });
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toMatch(/^Error: Document download requires OAuth2 authentication/);
    expect(text.match(/requires OAuth2/g)).toHaveLength(1);
    expect(sent).toEqual([]);
  });

  it('says that the mode keeps a login from being used for downloads', async () => {
    const text = async () => call({ action: 'download', id: 201 });
    vi.stubEnv('FACTORIAL_AUTH_MODE', 'api_key');
    expect(await text()).toContain('  3. FACTORIAL_AUTH_MODE is api_key here, so no login is used');
    vi.stubEnv('FACTORIAL_AUTH_MODE', 'auto');
    rmSync(join(directory, 'config'), { recursive: true });
    const other = await text();
    expect(other).toContain('Run `npx -y @t4dhg/mcp-factorial login`');
    expect(other).not.toContain('FACTORIAL_AUTH_MODE');
    expect(other).not.toContain('  3.');
  });

  it('shows the day a document was added', async () => {
    const [first, second] = company['/documents/documents'].slice(-3) as Array<
      Record<string, unknown>
    >;
    first.created_at = '2026-02-28T23:30:00.000Z';
    second.created_at = null;
    for (const action of ['list', 'get_by_employee']) {
      const text = await call({ action, employee_id: 5, page: 2 });
      expect(text).toMatch(/"id": ?"201".*"created_on": ?"2026-02-28"/);
      expect(text).toMatch(/"id": ?"202".*"created_on": ?null/);
    }
    for (const [sent, day] of [
      ['2026-03-01T00:30:00+01:00', '"2026-02-28"'],
      ['2026-03-01T23:30:00', '"2026-03-01"'],
      ['2026-03-01T00:30:00', '"2026-03-01"'],
      ['', 'null'],
      ['March 1, 2026', 'null'],
      [0, 'null'],
    ]) {
      first.created_at = sent;
      clearCache();
      const text = await call({ action: 'list', employee_id: 5, page: 2 });
      expect(text).toMatch(new RegExp(`"id": ?"201".*"created_on": ?${day}`));
    }
  });

  it('sends a token from the environment only to the host that issued it', async () => {
    rmSync(join(directory, 'config'), { recursive: true });
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
    await call({ action: 'download', id: 201 });
    const carrying = sent.filter(s => JSON.stringify(s.init?.headers ?? {}).includes('env-token'));
    expect(carrying.map(s => s.url)).toEqual([
      'https://api.factorialhr.com/api/2026-07-01/resources/documents/download_urls/bulk_create',
    ]);
  });

  it.each([
    'http://files.example.com/a?sig=placeholder',
    'http://127.0.0.1/a?sig=placeholder',
    '/a?sig=placeholder',
  ])('does not follow or repeat the link %s', async url => {
    links = () => Response.json([{ id: '201', url }]);
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('its link is not https');
    expect(text).not.toContain('placeholder');
    expect(sent.filter(s => s.url === url)).toEqual([]);
    expect(saved()).toEqual([]);
  });

  it('gives up on a link or a file that never arrives', async () => {
    vi.stubEnv('FACTORIAL_TIMEOUT_MS', '50');
    const never = (_: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
      });
    file = never;
    expect(await call({ action: 'download', id: 201 })).toContain('did not arrive within 50 ms');
    const respond = fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.endsWith('/bulk_create') ? never(url, init) : respond(url, init)
    );
    expect(await call({ action: 'download', id: 201 })).toMatch(/^Error/);
    expect(saved()).toEqual([]);
  }, 5000);

  it('says so when the answer is not the documented list of links', async () => {
    links = () => Response.json({ data: [] });
    expect(await call({ action: 'download', id: 201 })).toContain('unexpected form');
  });

  it('follows a redirect of the link over https only', async () => {
    const asked: string[] = [];
    const redirect = (to: string) => (url: string, init?: RequestInit) => {
      asked.push(url);
      // Left to itself, fetch would follow the redirect to any address.
      expect(init?.redirect).toBe('manual');
      return Promise.resolve(
        url.includes('/signed/')
          ? new Response(null, { status: 302, headers: { location: to } })
          : new Response('moved contents')
      );
    };
    file = redirect('http://files.example.com/plain?sig=placeholder');
    const refused = await call({ action: 'download', id: 201 });
    expect(refused).toContain('its link is not https');
    expect(refused).not.toContain('placeholder');
    expect(asked).toEqual(['https://files.example.com/signed/201']);
    expect(saved()).toEqual([]);

    file = redirect('/moved');
    await call({ action: 'download', id: 201 });
    expect(readFileSync(join(directory, 'document-201.pdf'), 'utf8')).toBe('moved contents');
  });

  it('gives up on a link that redirects for ever', async () => {
    file = () =>
      Promise.resolve(new Response(null, { status: 302, headers: { location: '/signed/201' } }));
    expect(await call({ action: 'download', id: 201 })).toContain('redirected too many times');
  });

  it('does not save the error page of an expired link', async () => {
    file = () => Promise.resolve(new Response('Request has expired', { status: 403 }));
    const text = await call({ action: 'download_payslips', employee_id: 5 });
    expect(text).toContain('document 201: The file of document 201 could not be fetched: HTTP 403');
    expect(saved()).toEqual([]);
  });

  it.each([404, 500])('does not repeat the link when the file host answers %i', async status => {
    file = url => Promise.resolve(new Response(`No file at ${url}`, { status }));
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain(`The file of document 201 could not be fetched: HTTP ${status}.`);
    expect(text).not.toContain('files.example.com');
  });

  it.each(['one', 'list', 'link', 'file'])(
    'saves nothing more once the client has ended the call: %s',
    async at => {
      const client = await connect(installAttribution, registerDocumentsTool);
      const stop = new AbortController();
      let release = () => {};
      let arrived = false;
      const held = new Promise<void>(resolve => (release = resolve));
      const reached = () =>
        sent.filter(s => s.init?.method === 'POST' || s.url.includes('/signed/'));
      const before = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const response = await before(url, init);
        const here = {
          one: '/documents/documents/201',
          list: '/documents/documents',
          link: 'download_urls',
          file: '/signed/',
        }[at];
        if (url.includes(here!)) {
          arrived = true;
          await held;
        }
        return response;
      });
      const ended = client.callTool(
        {
          name: 'factorial_documents',
          arguments: {
            ...(at === 'one'
              ? { action: 'download', id: 201 }
              : { action: 'download_payslips', employee_id: 5 }),
            output_dir: directory,
          },
        },
        undefined,
        { signal: stop.signal }
      );
      await vi.waitFor(() => expect(arrived).toBe(true));
      stop.abort('waited too long');
      await expect(ended).rejects.toThrow();
      // The notice travels after the abort; another call is answered after it
      await callText(client, 'factorial_documents', { action: 'list_folders' });
      release();
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(saved()).toEqual([]);
      expect(reached()).toHaveLength({ one: 0, list: 0, link: 1, file: 2 }[at]!);
    }
  );

  it('saves nothing when the file host sends only a part', async () => {
    file = () => Promise.resolve(new Response('first half', { status: 206 }));
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('The file of document 201 arrived only in part (HTTP 206).');
    expect(saved()).toEqual([]);
  });

  it('does not repeat the link when the file cannot be fetched', async () => {
    file = url => Promise.reject(new TypeError(`fetch failed for ${url}`));
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain('The file of document 201 could not be fetched.');
    expect(text).not.toContain('files.example.com');
  });

  it.each([
    ['a page', () => new Response('<html>placeholder</html>', { status: 502 }), 'HTTP 502'],
    ['broken JSON', () => new Response('[{"id":"201","url":"placeholder'), 'unexpected form'],
  ])('does not repeat an answer that is %s', async (_, answer, expected) => {
    links = answer;
    const text = await call({ action: 'download', id: 201 });
    expect(text).toContain(expected);
    expect(text).not.toContain('placeholder');
  });

  it('says what to do when Factorial refuses a token from the environment', async () => {
    rmSync(join(directory, 'config'), { recursive: true });
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
    links = () => new Response('{}', { status: 401 });
    expect(await call({ action: 'download', id: 201 })).toContain('get a new refresh token');
    // Once more with a fresh token, as with a login, and no more than that
    expect(sent.filter(s => s.url.endsWith('/bulk_create'))).toHaveLength(2);
  });

  it.each(['login', 'logout'])(
    'sends nothing more when a %s comes while the token is refused',
    async change => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
      if (change === 'login') rmSync(join(directory, 'config'), { recursive: true });
      links = () => {
        if (change === 'login') logIn();
        else deleteStoredLogin();
        return new Response('{}', { status: 401 });
      };
      expect(await call({ action: 'download', id: 201 })).toMatch(/login .*changed/);
      expect(sent.filter(s => s.url.endsWith('/bulk_create'))).toHaveLength(1);
    }
  );

  it('finds a payslip folder made since the folders were last listed', async () => {
    await call({ action: 'list_folders' });
    company['/documents/folders'].push({ id: '13', name: '2025', parent_folder_id: PAYSLIPS });
    company['/documents/documents'].push(document(205, '13', '5'));
    expect(await call({ action: 'download_payslips', employee_id: 5 })).toContain(
      'Downloaded 3 payslips'
    );
  });

  it.each(['the environment', 'a login'])(
    'does not repeat an unreadable token answer, with a token from %s',
    async source => {
      if (source === 'the environment') {
        rmSync(join(directory, 'config'), { recursive: true });
        vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-2');
        vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder');
        vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'placeholder');
      } else {
        // Refused, so that the login is refreshed.
        links = () => new Response('{}', { status: 401 });
      }
      const respond = fetch;
      let limited = false;
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
        if (!url.endsWith('/oauth/token')) return respond(url, init);
        limited = init?.signal instanceof AbortSignal;
        return Promise.resolve(new Response('{"access_token":SECRETVALUE'));
      });
      const text = await call({ action: 'download', id: 201 });
      expect(text).toMatch(/^Error/);
      expect(text).toContain('access token');
      expect(text).not.toContain('SECRET');
      expect(limited).toBe(true);
    }
  );
});
