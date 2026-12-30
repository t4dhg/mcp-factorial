import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock fetch globally BEFORE any imports
const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Mock environment BEFORE any imports
vi.stubEnv('FACTORIAL_API_KEY', 'test-api-key');

// Import after mocking
const {
  factorialRequest,
  fetchOne,
  fetchList,
  fetchPage,
  postOne,
  patchOne,
  deleteOne,
  postAction,
  stringifyIdentifiers,
  unwrapRecord,
  extractApiMessage,
  reasonInText,
} = await import('../../http-client.js');

// Import error types for assertions
const {
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  RateLimitError,
  ServerError,
  TimeoutError,
  ValidationError,
  ConflictError,
  UnprocessableEntityError,
} = await import('../../errors.js');

describe('HTTP Client', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('factorialRequest', () => {
    it('should make successful GET request', async () => {
      const mockData = { data: { id: 1, name: 'Test' } };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => mockData,
      });

      const result = await factorialRequest<{ data: { id: number; name: string } }>(
        '/employees/employees/1'
      );

      expect(result).toEqual(mockData);
      expect(mockFetch).toHaveBeenCalledOnce();
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/employees/employees/1'),
        expect.objectContaining({
          method: 'GET',
          headers: expect.objectContaining({
            'x-api-key': 'test-api-key',
            Accept: 'application/json',
          }),
        })
      );
    });

    it('should make successful POST request with body', async () => {
      const mockData = { data: { id: 1, name: 'New Employee' } };
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => mockData,
      });

      const result = await factorialRequest<{ data: { id: number; name: string } }>(
        '/employees/employees',
        {
          method: 'POST',
          body: { first_name: 'John', last_name: 'Doe' },
        }
      );

      expect(result).toEqual(mockData);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('/employees/employees'),
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/json',
          }),
          body: JSON.stringify({ first_name: 'John', last_name: 'Doe' }),
        })
      );
    });

    it('should handle 204 No Content response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      const result = await factorialRequest<void>('/employees/employees/1', { method: 'DELETE' });

      expect(result).toBeUndefined();
    });

    it('should add query parameters to URL', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      });

      await factorialRequest('/employees/employees', {
        params: { page: 1, limit: 50, active: true },
      });

      const calledUrl = mockFetch.mock.calls[0][0] as string;
      expect(calledUrl).toContain('page=1');
      expect(calledUrl).toContain('limit=50');
      expect(calledUrl).toContain('active=true');
    });

    it('should skip undefined query parameters', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      });

      await factorialRequest('/employees/employees', {
        params: { page: 1, limit: undefined },
      });

      const calledUrl = mockFetch.mock.calls[0][0] as string;
      expect(calledUrl).toContain('page=1');
      expect(calledUrl).not.toContain('limit');
    });

    it('should add idempotency key header when provided', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1 } }),
      });

      await factorialRequest('/employees/employees', {
        method: 'POST',
        body: {},
        idempotencyKey: 'unique-key-123',
      });

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            'Idempotency-Key': 'unique-key-123',
          }),
        })
      );
    });
  });

  describe('Error Handling', () => {
    it('should throw AuthenticationError for 401', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => 'Unauthorized',
      });

      await expect(factorialRequest('/test')).rejects.toThrow(AuthenticationError);
    });

    it('should throw AuthorizationError for 403', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: async () => 'Forbidden',
      });

      await expect(factorialRequest('/test')).rejects.toThrow(AuthorizationError);
    });

    it('should throw NotFoundError for 404', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'Not Found',
      });

      await expect(factorialRequest('/test')).rejects.toThrow(NotFoundError);
    });

    it('does not speak of a requested record when a POST is answered 404', async () => {
      const answer = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE') => {
        mockFetch.mockResolvedValueOnce({
          ok: false,
          status: 404,
          text: async () => JSON.stringify({ message: 'No such shift' }),
        });
        const error = await factorialRequest('/test/7', { method }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(NotFoundError);
        return (error as Error).message;
      };
      const created = await answer('POST');
      expect(created).toContain('Factorial does not have a record that this request names');
      expect(created).toContain('No such shift');
      expect(created).not.toContain('may not exist');
      for (const method of ['GET', 'PATCH', 'DELETE'] as const) {
        expect(await answer(method)).toContain('The requested record may not exist.');
      }
    });

    it('should throw ValidationError for 400', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ errors: { email: ['is invalid'] } }),
      });

      await expect(factorialRequest('/test')).rejects.toThrow(ValidationError);
    });

    it('says of a 400 for one record that the ID may be wrong, and of no other', async () => {
      const answer = async (path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE') => {
        mockFetch.mockResolvedValueOnce(
          Response.json({ errors: [{ error: 'It went wrong' }] }, { status: 400 })
        );
        return ((await factorialRequest(path, { method }).catch((e: unknown) => e)) as Error)
          .message;
      };
      const said = 'answers so when none has this ID, so check the ID.';
      expect(await answer('/locations/locations/7', 'GET')).toContain(said);
      expect(await answer('/locations/locations?ids[]=7', 'GET')).not.toContain(said);
      // Seen for a read only, so a deletion does not say that it is the reason
      expect(await answer('/locations/locations/7', 'DELETE')).toContain(
        'a read is answered so when none has this ID, so check the ID.'
      );
      for (const method of ['POST', 'PATCH'] as const) {
        expect(await answer('/locations/locations/7', method)).not.toContain('none has this ID');
      }
    });

    it('should throw ConflictError for 409', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 409,
        text: async () => JSON.stringify({ message: 'Resource already exists' }),
      });

      await expect(factorialRequest('/test')).rejects.toThrow(ConflictError);
    });

    it('should throw UnprocessableEntityError for 422', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 422,
        text: async () => JSON.stringify({ errors: { email: ['is taken'] } }),
      });

      await expect(factorialRequest('/test')).rejects.toThrow(UnprocessableEntityError);
    });

    it('does not wait more than 30 seconds for a read when a 429 asks for it', async () => {
      const answer = () => new Response('{}', { status: 429, headers: { 'Retry-After': '31' } });
      mockFetch.mockImplementation(async () => answer());
      await expect(factorialRequest('/teams/teams', { maxRetries: 3 })).rejects.toThrow(
        'Please wait 31 seconds before trying again.'
      );
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('reads the moment that a 429 gives to wait for', async () => {
      vi.useFakeTimers({ now: new Date('2026-03-02T09:00:00.500Z'), toFake: ['Date'] });
      try {
        const headers = { 'Retry-After': 'Mon, 02 Mar 2026 09:02:00 GMT' };
        mockFetch.mockImplementation(async () => new Response('{}', { status: 429, headers }));
        await expect(factorialRequest('/teams/teams', { maxRetries: 3 })).rejects.toThrow(
          'Please wait 120 seconds before trying again.'
        );
        expect(mockFetch).toHaveBeenCalledTimes(1);
        headers['Retry-After'] = 'Mon, 02 Mar 2026 08:59:00 GMT';
        await expect(factorialRequest('/teams/teams', { noRetry: true })).rejects.toThrow(
          'Please wait a moment'
        );
        headers['Retry-After'] = '2026-03-02T09:02:00Z';
        await expect(factorialRequest('/teams/teams', { noRetry: true })).rejects.toThrow(
          'Please wait a moment'
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('should throw RateLimitError for 429', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
        headers: new Headers({ 'Retry-After': '60' }),
      });

      await expect(factorialRequest('/test', { noRetry: true })).rejects.toThrow(RateLimitError);
    });

    it('should throw RateLimitError with retryAfter value', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => 'Too Many Requests',
        headers: new Headers({ 'Retry-After': '120' }),
      });

      try {
        await factorialRequest('/test', { noRetry: true });
      } catch (error) {
        expect(error).toBeInstanceOf(RateLimitError);
        expect((error as typeof RateLimitError.prototype).retryAfter).toBe(120);
      }
    });

    it('should throw ServerError for 5xx responses', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Internal Server Error',
      });

      await expect(factorialRequest('/test', { noRetry: true })).rejects.toThrow(ServerError);
    });

    it('should throw ServerError for 503 responses', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => 'Service Unavailable',
      });

      await expect(factorialRequest('/test', { noRetry: true })).rejects.toThrow(ServerError);
    });

    it('should throw generic error for unexpected status codes', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 418,
        text: async () => "I'm a teapot",
      });

      await expect(factorialRequest('/test')).rejects.toThrow('FactorialHR API error (418)');
    });
  });

  describe('Retry Logic', () => {
    it('should retry GET requests on server error', async () => {
      // First request fails with 500
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Server Error',
      });

      // Second request succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1 } }),
      });

      const result = await factorialRequest('/test', { maxRetries: 2 });

      expect(result).toEqual({ data: { id: 1 } });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should not retry non-idempotent POST requests by default', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Server Error',
      });

      await expect(
        factorialRequest('/test', {
          method: 'POST',
          body: {},
        })
      ).rejects.toMatchObject({ name: 'WriteOutcomeUnknownError', cause: { name: 'ServerError' } });

      // Should only call once (no retry for non-idempotent POST)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should retry POST requests with idempotency key', async () => {
      // First request fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Server Error',
      });

      // Second request succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1 } }),
      });

      const result = await factorialRequest('/test', {
        method: 'POST',
        body: {},
        idempotencyKey: 'key-123',
      });

      expect(result).toEqual({ data: { id: 1 } });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('should not retry on non-retryable errors', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: async () => 'Unauthorized',
      });

      await expect(factorialRequest('/test', { maxRetries: 3 })).rejects.toThrow(
        AuthenticationError
      );

      // Should only call once (401 is not retryable)
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should respect noRetry option', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'Server Error',
      });

      await expect(factorialRequest('/test', { noRetry: true })).rejects.toThrow(ServerError);

      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('Timeout Handling', () => {
    it('should throw TimeoutError when request times out', async () => {
      mockFetch.mockImplementation(
        () =>
          new Promise((_, reject) => {
            const error = new Error('Aborted');
            error.name = 'AbortError';
            setTimeout(() => reject(error), 10);
          })
      );

      await expect(factorialRequest('/test', { timeout: 5, noRetry: true })).rejects.toThrow(
        TimeoutError
      );
    });
  });

  describe('fetchOne', () => {
    // Factorial returns single records at the top level; only list endpoints
    // wrap in { data, meta }. Verified live on 2026-09-06 against
    // /employees/employees/{id} and /teams/teams/{id} on API 2026-07-01.
    it('returns a bare record as the API sends it', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: '1', name: 'Test Employee', data: null }),
      });

      const result = await fetchOne<{ id: string; name: string }>('/employees/employees/1');

      expect(result).toEqual({ id: '1', name: 'Test Employee', data: null });
    });

    it('should unwrap single item from response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1, name: 'Test Employee' } }),
      });

      const result = await fetchOne<{ id: number; name: string }>('/employees/employees/1');

      expect(result).toEqual({ id: 1, name: 'Test Employee' });
    });
  });

  describe('unwrapRecord', () => {
    it('unwraps a { data: record } envelope', () => {
      expect(unwrapRecord({ data: { id: '1' } })).toEqual({ id: '1' });
    });

    it('returns a bare record untouched, including one that has a data field', () => {
      expect(unwrapRecord({ id: '1', data: null })).toEqual({ id: '1', data: null });
      expect(unwrapRecord({ id: '1', data: 'x' })).toEqual({ id: '1', data: 'x' });
    });

    it('does not treat a list envelope as a record', () => {
      expect(unwrapRecord({ data: [{ id: '1' }] })).toEqual({ data: [{ id: '1' }] });
    });

    it('passes through non-object bodies', () => {
      expect(unwrapRecord(undefined)).toBeUndefined();
      expect(unwrapRecord(null)).toBeNull();
    });
  });

  describe('fetchList', () => {
    it('should unwrap list from response', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { id: 1, name: 'Employee 1' },
            { id: 2, name: 'Employee 2' },
          ],
        }),
      });

      const result = await fetchList<{ id: number; name: string }>('/employees/employees');

      expect(result).toHaveLength(2);
      expect(result[0].name).toBe('Employee 1');
    });

    it.each([[{ errors: null }], [{ data: [] }], [[]]])(
      'reads %j as an empty list',
      async answer => {
        mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => answer });
        expect(await fetchList('/employees/employees')).toEqual([]);
        expect((await fetchPage('/employees/employees')).data).toEqual([]);
      }
    );

    it('reads an array without a wrapper as the list', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => [{ id: '1' }] });
      expect(await fetchList('/employees/employees')).toEqual([{ id: '1' }]);
      expect((await fetchPage('/employees/employees')).data).toEqual([{ id: '1' }]);
    });

    it.each([
      [{}],
      [null],
      ['maintenance'],
      [{ data: null }],
      [{ data: {} }],
      [{ data: { id: '1' }, errors: null }],
      [{ errors: ['The list is not ready'] }],
      [{ errors: null, meta: { total: 3 } }],
      [{ errors: null, meta: { has_next_page: true } }],
    ])('does not read %j as no records', async answer => {
      mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => answer });
      await expect(fetchList('/employees/employees')).rejects.toThrow('holds no list');
      await expect(fetchPage('/employees/employees')).rejects.toThrow('holds no list');
    });

    // Factorial pages list endpoints at 100 items and says so in
    // meta.has_next_page. Reading only the first page made every date-window feature go blind after day 100.
    it('follows meta.has_next_page until every page has been read', async () => {
      const page = (from: number, count: number, hasNext: boolean) => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: Array.from({ length: count }, (_, i) => ({ id: from + i })),
          meta: { has_next_page: hasNext, has_previous_page: from > 0, total: 249, limit: 100 },
        }),
      });
      mockFetch
        // Without a page number the order is another one: these must not be kept.
        .mockResolvedValueOnce(page(120, 100, true))
        .mockResolvedValueOnce(page(0, 100, true))
        .mockResolvedValueOnce(page(100, 100, true))
        .mockResolvedValueOnce(page(200, 49, false));

      const result = await fetchList<{ id: number }>('/attendance/estimated_times', {
        params: { employee_ids: [2], start_on: '2026-01-01', end_on: '2026-09-06' },
      });

      expect(result.map(r => r.id)).toEqual(Array.from({ length: 249 }, (_, i) => i));
      expect(mockFetch).toHaveBeenCalledTimes(4);
      const urls = mockFetch.mock.calls.map(([url]) => new URL(url as string));
      expect(urls.map(u => u.searchParams.get('page'))).toEqual([null, '1', '2', '3']);
      // The filter parameters travel with every page
      expect(urls[2].searchParams.getAll('employee_ids[]')).toEqual(['2']);
      expect(urls[2].searchParams.get('end_on')).toBe('2026-09-06');
    });

    describe('when the pages do not add up', () => {
      const page = (ids: number[], hasNext: boolean, total?: number) => ({
        ok: true,
        status: 200,
        json: async () => ({
          data: ids.map(id => ({ id: String(id) })),
          meta: { has_next_page: hasNext, total },
        }),
      });
      type Page = ReturnType<typeof page>;
      /** Two pages; the first is asked for twice, once without its number */
      const read = (first: Page, second: Page) => [first, first, second];
      const answer = (...pages: Page[]) =>
        pages.forEach(one => mockFetch.mockResolvedValueOnce(one));
      const good = read(page([1, 2], true, 3), page([3], false, 3));

      it.each([
        ['a record came twice', read(page([1, 2], true), page([2], false))],
        ['the number of records changed', read(page([1, 2], true, 4), page([4], false, 3))],
        ['3 records came of 4', read(page([1, 2], true, 4), page([3], false, 4))],
        ['page 2 was empty and not the last', read(page([1, 2], true), page([], true))],
      ])('reads once more, then fails: %s', async (problem, pages) => {
        answer(...pages, ...good);
        const result = await fetchList<{ id: string }>('/teams/teams');
        expect(result.map(r => r.id)).toEqual(['1', '2', '3']);
        expect(mockFetch).toHaveBeenCalledTimes(6);

        answer(...pages, ...pages);
        await expect(fetchList('/teams/teams')).rejects.toThrow(
          `The whole list could not be read from /teams/teams: ${problem}.`
        );
        expect(mockFetch).toHaveBeenCalledTimes(12);
      });

      it('fails for a single page that is short of its total', async () => {
        answer(page([1], false, 2), page([1], false, 2));
        await expect(fetchList('/teams/teams')).rejects.toThrow('1 records came of 2');
      });

      it('fails for more records than the total', async () => {
        answer(page([1, 2], false, 1), page([1, 2], false, 1));
        await expect(fetchList('/teams/teams')).rejects.toThrow('2 records came of 1');
      });

      it('knows a record without an id by its uuid', async () => {
        const nodes = (uuids: string[], more: boolean) => ({
          ok: true,
          status: 200,
          json: async () => ({
            data: uuids.map(uuid => ({ uuid })),
            meta: { has_next_page: more, total: 3 },
          }),
        });
        const pages = [nodes(['a', 'b'], true), nodes(['a', 'b'], true), nodes(['b'], false)];
        [...pages, ...pages].forEach(one => mockFetch.mockResolvedValueOnce(one));
        await expect(fetchList('/job_catalog/tree_nodes')).rejects.toThrow('a record came twice');
      });

      it('asks the same question when it reads again', async () => {
        answer(...read(page([1, 2], true), page([2], false)), ...good);
        await fetchList('/teams/teams', { params: { employee_ids: [7], from: '2026-01-01' } });
        const asked = mockFetch.mock.calls.map(([url]) => {
          const query = new URL(String(url)).searchParams;
          return [query.get('employee_ids[]'), query.get('from'), query.get('page')];
        });
        const once = [null, '1', '2'].map(number => ['7', '2026-01-01', number]);
        expect(asked).toEqual([...once, ...once]);
      });

      it('does not compare the total when the caller starts later', async () => {
        answer(page([3], false, 3));
        expect(await fetchList('/teams/teams', { params: { page: 2 } })).toHaveLength(1);
      });

      it('takes records without an id, as many as the total', async () => {
        const plain = { data: [{ name: 'A' }, { name: 'A' }], meta: { total: 2 } };
        mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => plain });
        expect(await fetchList('/teams/teams')).toHaveLength(2);
      });
    });

    describe('when Factorial does not say whether a page follows', () => {
      const ids = (from: number, count: number) =>
        Array.from({ length: count }, (_, i) => ({ id: String(from + i) }));
      let all: Array<{ id: string }>;
      /** What the paging block of each answer holds, or none */
      let meta: Record<string, unknown> | undefined;
      let pages: boolean;
      const requests = () => mockFetch.mock.calls.length;
      beforeEach(() => {
        pages = true;
        mockFetch.mockImplementation(async (url: string) => {
          const query = new URL(url).searchParams;
          const [page, limit] = [Number(query.get('page') ?? 1), Number(query.get('limit') ?? 100)];
          const data = pages ? all.slice((page - 1) * limit, page * limit) : all;
          return Response.json({ data, meta });
        });
      });

      it.each<[string, Record<string, unknown> | undefined, number]>([
        ['no block', undefined, 250],
        ['an empty block', {}, 200],
        ['a total', { total: 250 }, 250],
        ['a total as text', { total: '250' }, 250],
        ['words that say nothing', { has_next_page: null, total: null }, 101],
        ['the size of a page', { limit: 100 }, 250],
      ])('reads all of it with %s', async (_, block, count) => {
        [all, meta] = [ids(1, count), block];
        expect(await fetchList('/teams/teams')).toEqual(all);
      });

      it('takes the size of a page from the answer, not from what was asked', async () => {
        all = ids(1, 120);
        mockFetch.mockImplementation(async (url: string) => {
          const page = Number(new URL(url).searchParams.get('page') ?? 1);
          return Response.json({
            data: all.slice((page - 1) * 50, page * 50),
            meta: { limit: 50 },
          });
        });
        expect(await fetchList('/teams/teams')).toEqual(all);
        expect(await fetchList('/teams/teams', { params: { limit: 100 } })).toEqual(all);
      });

      it('takes a full page that comes again for a list without pages', async () => {
        [all, meta, pages] = [ids(1, 100), undefined, false];
        expect(await fetchList('/teams/teams')).toEqual(all);
        expect(requests()).toBe(3);
        // With a total it is not the whole list
        meta = { total: 250 };
        await expect(fetchList('/teams/teams')).rejects.toThrow('a record came twice');
      });

      it('does not take a full page that comes again for the whole list when it has pages', async () => {
        [all, meta, pages] = [ids(1, 100), { limit: 100, end_cursor: 'x' }, false];
        await expect(fetchList('/teams/teams')).rejects.toThrow(
          'could not be read from /teams/teams: page 2 was the same as the page before it'
        );
      });

      it.each([{ has_next_page: true }, { total: 150 }, { limit: 100 }])(
        'nor when only an earlier page said that there are pages, by %j',
        async first => {
          mockFetch.mockImplementation(async (url: string) => {
            const page = Number(new URL(url).searchParams.get('page') ?? 1);
            return Response.json({ data: ids(1, 100), ...(page === 1 && { meta: first }) });
          });
          await expect(fetchList('/teams/teams')).rejects.toThrow(
            'could not be read from /teams/teams: page 2 was the same as the page before it'
          );
        }
      );

      it('does not take the limit of the caller for a sign that a list has pages', async () => {
        [all, meta, pages] = [ids(1, 100), undefined, false];
        expect(await fetchList('/teams/teams', { params: { limit: 100 } })).toHaveLength(100);
      });

      it('reads on from the page and with the limit of the caller', async () => {
        [all, meta] = [ids(1, 25), { total: 25 }];
        const params = { page: 2, limit: 10 };
        expect(await fetchList('/teams/teams', { params })).toEqual(ids(11, 15));
        expect(requests()).toBe(2);
        meta = undefined;
        expect(await fetchList('/teams/teams', { params })).toEqual(ids(11, 15));
      });

      it.each<[number, Record<string, unknown> | undefined]>([
        [99, undefined],
        [975, undefined],
        [100, { total: 100 }],
        [100, { paginateable: false }],
        [100, { limit: 200 }],
        [100, { has_next_page: 'false' }],
        [0, { total: 4 }],
      ])('asks once for %d records with %j', async (count, block) => {
        [all, meta, pages] = [ids(1, count), block, false];
        const read = fetchList('/teams/teams');
        if (count === 0) await expect(read).rejects.toThrow('0 records came of 4');
        else expect(await read).toHaveLength(count);
        expect(requests()).toBe(count === 0 ? 2 : 1);
      });

      it('gives the numbers of a single page as numbers', async () => {
        [all, meta] = [ids(1, 3), { total: '250', has_next_page: 'true', limit: 100 }];
        const page = await fetchPage('/teams/teams');
        expect(page.meta).toEqual({ total: 250, has_next_page: true, limit: 100 });
        meta = { total: 'many', has_next_page: 1 };
        expect((await fetchPage('/teams/teams')).meta).toEqual({});
      });
    });

    it('keeps the page a caller starts from', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 2 }], meta: { has_next_page: true } }),
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({ data: [{ id: 3 }], meta: { has_next_page: false } }),
        });
      const result = await fetchList<{ id: number }>('/teams/teams', { params: { page: 2 } });
      expect(result.map(r => r.id)).toEqual([2, 3]);
      const pages = mockFetch.mock.calls.map(([url]) => new URL(url as string));
      expect(pages.map(u => u.searchParams.get('page'))).toEqual(['2', '3']);
    });

    it('stops after one request when the endpoint is not paginateable', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 1 }],
          meta: { has_next_page: false, total: 1, limit: null, paginateable: false },
        }),
      });
      const result = await fetchList('/attendance/shifts');
      expect(result).toHaveLength(1);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('refuses to loop forever when has_next_page never turns false', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: 1 }], meta: { has_next_page: true } }),
      });
      await expect(fetchList('/employees/employees')).rejects.toThrow(/more than 1000 pages/);
    });
  });

  describe('fetchPage', () => {
    it('reads exactly the requested page and returns the meta with it', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: [{ id: 3 }],
          meta: { has_next_page: true, has_previous_page: true, total: 250, limit: 1 },
        }),
      });
      const result = await fetchPage<{ id: number }>('/timeoff/leaves', {
        params: { page: 3, limit: 1 },
      });
      expect(result.data).toEqual([{ id: 3 }]);
      expect(result.meta?.total).toBe(250);
      expect(result.meta?.has_next_page).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('identifiers in request bodies', () => {
    // Since API 2026-07-01 every id and *_id field is a string in request
    // payloads. Tools still take numbers, so the conversion happens here.
    it('converts numeric identifier fields to strings, including arrays and nested objects', () => {
      const body = {
        id: 42,
        employee_id: 7,
        leave_type_id: null,
        team_ids: [1, 2],
        ids: [3],
        nested: { manager_id: 9, items: [{ location_id: 4 }] },
      };

      expect(stringifyIdentifiers(body)).toEqual({
        id: '42',
        employee_id: '7',
        leave_type_id: null,
        team_ids: ['1', '2'],
        ids: ['3'],
        nested: { manager_id: '9', items: [{ location_id: '4' }] },
      });
    });

    it('leaves non-identifier numbers and already-string identifiers alone', () => {
      const body = {
        employee_id: '36893488147419100',
        minutes: 480,
        salary_amount: 3500000,
        video_id_count: 3,
        valid: true,
        description: 'text',
      };

      expect(stringifyIdentifiers(body)).toEqual(body);
    });

    it('sends identifiers as strings on the wire', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: '10' }),
      });

      await postOne('/timeoff/leaves', {
        employee_id: 5,
        leave_type_id: 2,
        start_on: '2025-02-01',
      });

      const sent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
      expect(sent).toEqual({ employee_id: '5', leave_type_id: '2', start_on: '2025-02-01' });
    });
  });

  describe('postOne', () => {
    it('returns a bare created record as the API sends it', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ id: '10', first_name: 'John' }),
      });

      const result = await postOne<{ id: string; first_name: string }>('/employees/employees', {
        first_name: 'John',
      });

      expect(result).toEqual({ id: '10', first_name: 'John' });
    });

    it('should create resource and return data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({ data: { id: 1, first_name: 'John' } }),
      });

      const result = await postOne<{ id: number; first_name: string }>('/employees/employees', {
        first_name: 'John',
        last_name: 'Doe',
      });

      expect(result).toEqual({ id: 1, first_name: 'John' });
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST',
        })
      );
    });
  });

  describe('patchOne', () => {
    it('should update resource and return data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1, first_name: 'Jane' } }),
      });

      const result = await patchOne<{ id: number; first_name: string }>('/employees/employees/1', {
        first_name: 'Jane',
      });

      expect(result).toEqual({ id: 1, first_name: 'Jane' });
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'PATCH',
        })
      );
    });
  });

  describe('deleteOne', () => {
    it('should delete resource and return undefined', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 204,
      });

      const result = await deleteOne('/employees/employees/1');

      expect(result).toBeUndefined();
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'DELETE',
        })
      );
    });
  });

  describe('postAction', () => {
    it('should perform action and return data', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1, status: 'approved' } }),
      });

      const result = await postAction<{ id: number; status: string }>('/leaves/1/approve', {
        comment: 'Approved!',
      });

      expect(result).toEqual({ id: 1, status: 'approved' });
      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ comment: 'Approved!' }),
        })
      );
    });

    it('should send empty body when no body provided', async () => {
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: { id: 1 } }),
      });

      await postAction('/leaves/1/approve');

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({}),
        })
      );
    });
  });
});

describe('extractApiMessage', () => {
  it('reads the nested errors array Factorial returns for DTO failures', () => {
    expect(extractApiMessage({ errors: { errors: ['Missing required prop `employee_id`'] } })).toBe(
      'Missing required prop `employee_id`'
    );
  });

  it('reads a flat errors array', () => {
    expect(extractApiMessage({ errors: ['Resource # not found'] })).toBe('Resource # not found');
  });

  it('reads a plain message', () => {
    expect(extractApiMessage({ message: 'Nope' })).toBe('Nope');
  });

  it('reads an error body that is the list of errors itself', () => {
    const reason = (body: unknown) => reasonInText(JSON.stringify(body));
    expect(reason(['Not yours', 'Other'])).toBe('Not yours');
    expect(reason([{ message: 'Not yours' }])).toBe('Not yours');
    expect(reason([])).toBeUndefined();
    expect(reason([null])).toBeUndefined();
    // Records are no errors
    const record = { id: 5, employee_id: 7, message: 'Is ill', created_at: '2026-01-01' };
    expect(reason([record])).toBeUndefined();
    // Outside an error a list holds records, of which the first says nothing of the failed one
    expect(extractApiMessage([{ message: 'Saved' }, { errors: ['Overlaps'] }])).toBeUndefined();
  });

  it('reads what an OAuth error means beside its code', () => {
    const error = 'invalid_token';
    expect(extractApiMessage({ error, error_description: 'It expired' })).toBe(
      'invalid_token: It expired'
    );
    const message = 'Log in again';
    expect(extractApiMessage({ message, error, error_description: 'It expired' })).toBe(message);
    for (const error_description of ['', ' ', null, 5, { a: 1 }])
      expect(extractApiMessage({ error, error_description })).toBe(error);
    expect(
      extractApiMessage({ id: 5, employee_id: 7, error, error_description: 'Is ill' })
    ).toBeUndefined();
  });

  it('returns undefined when there is nothing to quote', () => {
    expect(extractApiMessage(null)).toBeUndefined();
    expect(extractApiMessage({})).toBeUndefined();
  });
});
