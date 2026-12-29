import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  clearCache,
  createEmployee,
  downloadDocument,
  downloadEmployeePayslips,
  listTeams,
  terminateEmployee,
} from '../../api.js';
import { auditLogger } from '../../audit.js';

/** Everything a person typed or Factorial holds about them in these tests */
const PRIVATE = /invented|1990-02-03/i;

describe('the debug log', () => {
  let answer: () => Response;
  let written: string[];

  beforeEach(() => {
    clearCache();
    auditLogger.clear();
    written = [];
    vi.stubEnv('DEBUG', 'true');
    vi.stubEnv('FACTORIAL_API_KEY', 'test-key');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '2');
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      written.push(args.map(String).join(' '));
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => answer())
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const json =
    (body: unknown, status = 200) =>
    () =>
      new Response(JSON.stringify(body), { status });

  const person = {
    first_name: 'Invented',
    last_name: 'Invented-Name',
    email: 'invented@example.com',
    birthday_on: '1990-02-03',
  };

  it('names the fields of a new employee, without their values', async () => {
    answer = json({ id: '2', full_name: 'Invented Name', ...person });
    await createEmployee(person);

    const log = written.join('\n');
    expect(log).toContain('[AUDIT] SUCCESS CREATE employee');
    for (const field of Object.keys(person)) expect(log).toContain(`"${field}"`);
    expect(log).not.toMatch(PRIVATE);
  });

  it('names the fields Factorial refused, without its text', async () => {
    answer = json(
      { errors: { email: ['is taken'], base: ['invented@example.com is taken'] } },
      422
    );
    await expect(createEmployee(person)).rejects.toThrow('invented@example.com is taken');

    const log = written.join('\n');
    expect(log).toContain('API error (422)');
    const audit = written.find(line => line.includes('[AUDIT] FAILED CREATE employee'));
    expect(audit).toContain('"email"');
    expect(log).not.toMatch(PRIVATE);
  });

  it('does not hold the reason of a termination', async () => {
    answer = json({ id: '2', full_name: 'Invented Name', terminated_on: '2026-03-31' });
    await terminateEmployee(2, '2026-03-31', 'Invented reason');

    const log = written.join('\n');
    expect(log).toContain('[AUDIT] SUCCESS TERMINATE employee #2');
    expect(log).toContain('"reason"');
    expect(log).not.toMatch(PRIVATE);
  });

  it('does not hold the name of a downloaded document', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh');
    vi.mocked(fetch).mockImplementation(async input => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })();
      }
      if (url.includes('download_urls')) {
        return json([{ id: '7', url: 'https://files.example.com/signed-invented' }])();
      }
      return new Response('%PDF');
    });
    try {
      await downloadDocument({ id: 7, filename: 'Invented Name.pdf' } as never, folder);
      expect(readdirSync(folder)).toEqual(['Invented Name.pdf']);
    } finally {
      rmSync(folder, { recursive: true });
    }

    const log = written.join('\n');
    expect(log).toContain('Downloaded document 7');
    expect(log).not.toMatch(PRIVATE);
    expect(log).not.toContain(folder);
  });

  it('says why it tries again, without the text of the answer', async () => {
    vi.useFakeTimers();
    answer = () => new Response('Invented Name could not be read', { status: 500 });
    const reading = expect(listTeams()).rejects.toThrow();
    await vi.runAllTimersAsync();
    await reading;

    const log = written.join('\n');
    expect(log).toMatch(/Retry attempt 1\/2 .*ServerError/s);
    expect(log).not.toMatch(PRIVATE);
  });

  it('keeps the values and the error in memory, where nothing outside the process reads them', async () => {
    answer = json(
      { errors: { email: ['is taken'], base: ['invented@example.com is taken'] } },
      422
    );
    await expect(createEmployee(person)).rejects.toThrow();

    const [entry] = auditLogger.getRecentLogs(1);
    expect(entry.changes?.email).toEqual({ to: 'invented@example.com' });
    expect(entry.error).toContain('invented@example.com is taken');
    expect(entry.errorType).toBe('UnprocessableEntityError');
  });

  it('does not hold the reason a payslip could not be downloaded', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'debug-log-'));
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh');
    const payslip = (id: string) => ({
      id,
      folder_id: '1',
      employee_id: '2',
      filename: `Invented payslip ${id}.pdf`,
      content_type: 'application/pdf',
      is_payslip: true,
    });
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return json({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600 })();
      }
      if (url.includes('download_urls')) {
        return String(init?.body).includes('"7"')
          ? json([{ id: '7', url: 'https://files.example.com/signed-invented' }])()
          : json({ errors: ['Invented Name has no access'] }, 422)();
      }
      if (url.includes('files.example.com')) return new Response('%PDF');
      if (url.includes('/documents/folders')) {
        return json({
          data: [{ id: '1', name: 'Nómina', parent_folder_id: null }],
          meta: { has_next_page: false },
        })();
      }
      return json({ data: [payslip('7'), payslip('8')], meta: { has_next_page: false } })();
    });
    try {
      const { downloaded, failures } = await downloadEmployeePayslips(2, folder);
      expect(downloaded).toHaveLength(1);
      expect(failures.join()).toContain('Invented Name has no access');
    } finally {
      rmSync(folder, { recursive: true });
    }

    const log = written.join('\n');
    expect(log).toContain('Failed to download payslip 8');
    expect(log).toContain('Partial payslip download');
    expect(log).not.toMatch(PRIVATE);
  });

  it('does not hold what was read', async () => {
    answer = json({ data: [{ id: '1', name: 'Invented team' }], meta: { has_next_page: false } });
    expect((await listTeams()).data).toHaveLength(1);

    expect(written.join('\n')).toContain('Cache set');
    expect(written.join('\n')).not.toMatch(PRIVATE);
  });
});
