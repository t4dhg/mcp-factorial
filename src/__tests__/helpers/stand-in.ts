/**
 * A stand-in Factorial for tests that go through the MCP protocol.
 *
 * `standInFetch` answers list endpoints the way Factorial does: at most 100
 * records a page, honouring `page` and `limit`, with a `meta` block, and in
 * another order when the request has no `page`. Every
 * record is invented. `connect` gives a real MCP client talking to a server
 * that has only the given registrations on it, so a test sees the text a model
 * would read.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export interface StandInRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body?: unknown;
}

type Records = Record<string, Array<{ id: string } & Record<string, unknown>>>;

/** Employees 1..count. Everyone but the first reports to employee 1. */
export function inventEmployees(count: number): Records[string] {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i + 1),
    full_name: `Person ${i + 1}`,
    email: `person${i + 1}@example.com`,
    identifier: null,
    location_id: (i + 1) % 2 === 0 ? '2' : '1',
    manager_id: i === 0 ? null : '1',
    active: true,
    seniority_calculation_date: null,
    terminated_on: null,
  }));
}

/** A `fetch` that serves `records` by resource path, noting each request */
export function standInFetch(records: Records, requests: StandInRequest[] = []) {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const path = url.pathname.replace(/^.*\/resources/, '');
    requests.push({
      method: init?.method ?? 'GET',
      path,
      query: url.searchParams,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));

    const all = records[path];
    if (all) {
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), 100);
      const page = Number(url.searchParams.get('page') ?? 1);
      // Like Factorial on some lists: without `page` the order is another one.
      // Kept to lists of several pages, where it decides which records are read.
      const ordered =
        url.searchParams.has('page') || all.length <= limit ? all : [...all].reverse();
      return json({
        data: ordered.slice((page - 1) * limit, page * limit),
        meta: {
          has_next_page: page * limit < all.length,
          has_previous_page: page > 1,
          total: all.length,
          limit,
        },
      });
    }
    const [, collection, id] = /^(.*)\/([^/]+)$/.exec(path) ?? [];
    const record = records[collection]?.find(r => r.id === id);
    return record ? json(record) : json({ errors: ['Not found'] }, 404);
  };
}

/** Connect an MCP client to a server carrying the given registrations */
export async function connect(...register: Array<(server: McpServer) => void>): Promise<Client> {
  const server = new McpServer({ name: 'test', version: '0.0.0' });
  for (const fn of register) fn(server);
  const client = new Client({ name: 'test-client', version: '0.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/**
 * Call a tool and return the text of its answer. A client treats an error as something that did not
 * happen, so an answer that says a record was saved, or that asks for a
 * confirmation, must never be marked as one.
 */
export async function callText(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ text: string }>).map(c => c.text).join('\n');
  const happened = /^[\w ]+ (created|updated|deleted|removed|archived|unarchived)\b/.test(text);
  if (result.isError && (happened || /confirm: true|confirmation_token:/.test(text))) {
    throw new Error(`Marked as an error: ${text}`);
  }
  return text;
}

/**
 * Call an action the way a client has to: `confirm: true` is sent as the answer
 * to a question. An answer that asks nothing is given back as it is, and a token is
 * an answer already.
 */
export async function callAnswered(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  if (args.confirm !== true || args.confirmation_token) return callText(client, name, args);
  const question = await callText(client, name, { ...args, confirm: undefined });
  return question.includes('`confirm: true`') ? callText(client, name, args) : question;
}

/**
 * Call an action and, when it answers with a preview, once more with the token of
 * that preview, as a client does after the person has said yes
 */
export async function callPreviewed(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<string> {
  const answer = await callText(client, name, args);
  const token = /confirmation_token: (\S+)/.exec(answer)?.[1];
  return token ? callText(client, name, { ...args, confirmation_token: token }) : answer;
}

/** The JSON array printed after the heading of a list answer */
export function listedIds(text: string): string[] {
  const [list] = /^\[(\]|[^]*?\n\])/m.exec(text) ?? [];
  return (JSON.parse(list ?? '') as Array<{ id: string }>).map(r => r.id);
}
