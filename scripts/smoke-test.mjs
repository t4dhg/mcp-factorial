import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const directory = mkdtempSync(join(tmpdir(), 'mcp-factorial-smoke-'));
const entry = resolve(process.argv[2] ?? 'dist/index.js');
// Never load the developer's .env, read a real login or contact a real Factorial tenant.
const env = {
  PATH: process.env.PATH,
  FACTORIAL_API_KEY: 'test-placeholder',
  FACTORIAL_BASE_URL: 'http://127.0.0.1:1',
  FACTORIAL_MAX_RETRIES: '0',
  FACTORIAL_TOKEN_FILE: join(directory, 'login.json'),
};
const server = spawn(process.execPath, [entry], {
  cwd: directory,
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
});
const exited = new Promise(resolveExit => server.once('exit', resolveExit));
const pending = new Map();
let nextId = 0;
let stderr = '';
server.stderr.on('data', data => {
  stderr = (stderr + data.toString()).slice(-4000);
});
const lines = createInterface({ input: server.stdout });
lines.on('line', line => {
  const response = JSON.parse(line);
  pending.get(response.id)?.(response);
});

function request(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolveResponse, reject) => {
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${method} timed out: ${stderr}`));
    }, 10000);
    pending.set(id, response => {
      clearTimeout(timeout);
      pending.delete(id);
      resolveResponse(response);
    });
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

try {
  const initialized = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'package-smoke-test', version: '1.0.0' },
  });
  assert.equal(initialized.result?.serverInfo.name, 'factorial-hr');
  server.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`
  );
  const listed = await request('tools/list');
  assert.equal(listed.result?.tools.length, 14);
  // Every conversation pays for the list. More than this is a decision, not an accident.
  const size = JSON.stringify(listed.result.tools).length;
  assert(size < 33_000, `The tool list has ${size} characters`);
  const actions = listed.result.tools.flatMap(
    tool => tool.inputSchema.properties.action?.enum ?? []
  );
  const overview = await request('tools/call', { name: 'factorial_discover', arguments: {} });
  const text = overview.result.content[0].text;
  assert.match(text, new RegExp(`Total: 13 category tools covering ${actions.length} actions`));
  const counts = [...text.matchAll(/^- \*\*(\w+)\*\*.*\((\d+) actions\)$/gm)];
  assert.deepEqual(
    Object.fromEntries(counts.map(match => [match[1], Number(match[2])])),
    Object.fromEntries(
      listed.result.tools
        .filter(tool => tool.inputSchema.properties.action)
        .map(tool => [tool.name, tool.inputSchema.properties.action.enum.length])
    )
  );
  const teams = listed.result.tools.find(tool => tool.name === 'factorial_teams');
  assert.equal(teams.inputSchema.properties.employee_ids.maxItems, 1000);
  // A tool that can write says who the write is recorded under; one that cannot does not.
  assert.match(
    teams.description,
    /one with a company API key under the key's account, not under you/
  );
  const discover = listed.result.tools.find(tool => tool.name === 'factorial_discover');
  assert.doesNotMatch(discover.description, /Attribution:/);
  const rejected = await request('tools/call', {
    name: 'factorial_teams',
    arguments: {
      action: 'create',
      name: 'Validation check',
      employee_ids: Array(1001).fill('invalid'),
    },
  });
  assert(rejected.error || rejected.result?.isError, 'Oversized tool call was accepted');
  assert.match(JSON.stringify(rejected), /1000/);
  assert(JSON.stringify(rejected).length < 3000, 'Validation accumulated an issue per element');
  const discovered = await request('tools/call', {
    name: 'factorial_discover',
    arguments: { category: 'teams' },
  });
  assert.equal(discovered.result?.isError ?? false, false);
  assert.match(discovered.result?.content[0].text ?? '', /Available actions/);
  server.stdin.end();
  server.kill('SIGTERM');
  const shutdownTimeout = setTimeout(() => server.kill('SIGKILL'), 5000);
  const exitCode = await exited;
  clearTimeout(shutdownTimeout);
  assert.equal(exitCode, 0, `Server shutdown failed: ${stderr}`);
  // The same executable answers `whoami` in a terminal, and must exit by itself.
  const whoami = spawnSync(process.execPath, [entry, 'whoami'], {
    cwd: directory,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(whoami.status, 0, `whoami did not exit cleanly: ${whoami.stderr}`);
  assert.match(whoami.stdout, /Not logged in/);
  assert.match(whoami.stdout, /under the company API key's account/);
  // The settings of the file that the client names are read by the server and by a command
  const settings = join(directory, 'settings.env');
  writeFileSync(settings, 'FACTORIAL_AUTH_MODE=oauth\nDEBUG=true\n');
  const named = input =>
    spawnSync(process.execPath, input ? [entry] : [entry, 'whoami'], {
      cwd: directory,
      env: { ...env, ENV_FILE_PATH: settings },
      input,
      encoding: 'utf8',
      timeout: 10000,
    });
  assert.match(named().stdout, /Nothing can be written until you run/);
  const listTeams = { name: 'factorial_teams', arguments: { action: 'list' } };
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: listTeams };
  assert.match(named(`${JSON.stringify(call)}\n`).stderr, /GET .*teams/);
  // A refresh token is spent once it is used: a client that stops the server, or that goes
  // away and leaves an answer unread, may not lose the one that follows
  for (const [signal, answers] of [
    ['SIGTERM', true],
    ['SIGINT', true],
    ['SIGHUP', true],
    ['closed output', true],
    ['SIGTERM', false],
  ]) {
    const renewal = createServer((_request, response) => {
      if (signal === 'closed output') {
        refreshing.stdout.destroy();
        refreshing.stderr.destroy();
        send({ id: 3, method: 'tools/list' });
      } else refreshing.kill(signal);
      signalled = performance.now();
      if (!answers) return;
      setTimeout(() => {
        response.setHeader('content-type', 'application/json');
        response.end('{"access_token":"next","refresh_token":"next-refresh","expires_in":3600}');
      }, 300);
    });
    await new Promise(resolveListen => renewal.listen(0, '127.0.0.1', resolveListen));
    const address = `http://127.0.0.1:${renewal.address().port}`;
    const login = {
      version: 1,
      client_id: 'test-id',
      access_token: 'old',
      refresh_token: 'old-refresh',
      expires_at: 1,
      scope: null,
      employee_id: '1',
      employee_name: null,
      email: null,
      obtained_at: '2026-01-01T00:00:00.000Z',
      token_origin: address,
      api_origin: address,
    };
    const loginFile = join(directory, 'refreshed.json');
    writeFileSync(loginFile, JSON.stringify(login), { mode: 0o600 });
    const refreshing = spawn(process.execPath, [entry], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        FACTORIAL_BASE_URL: address,
        FACTORIAL_OAUTH_TOKEN_URL: `${address}/token`,
        FACTORIAL_TOKEN_FILE: loginFile,
        // What it logs goes to a closed pipe too
        DEBUG: String(signal === 'closed output'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    refreshing.stdout.resume();
    refreshing.stderr.pipe(process.stderr);
    const refreshed = new Promise(resolveExit => refreshing.once('exit', resolveExit));
    const tooLong = setTimeout(() => refreshing.kill('SIGKILL'), 10000);
    let signalled;
    const send = message =>
      refreshing.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'a', version: '1' },
      },
    });
    send({ method: 'notifications/initialized' });
    send({
      id: 2,
      method: 'tools/call',
      params: { name: 'factorial_teams', arguments: { action: 'list' } },
    });
    const refreshedCode = await refreshed;
    clearTimeout(tooLong);
    // Clients kill a server about two seconds after its signal; the rest is for a slow machine
    assert(performance.now() - signalled < 3000, `The server ended too late after ${signal}`);
    renewal.close();
    renewal.closeAllConnections();
    assert.equal(refreshedCode, 0, 'The server did not end during a refresh');
    assert.equal(
      JSON.parse(readFileSync(loginFile, 'utf8')).refresh_token,
      answers ? 'next-refresh' : 'old-refresh'
    );
    assert(!existsSync(`${loginFile}.lock`), 'A refresh left its lock behind');
  }
  // A write that is under way when the client stops the server may have been made: it is told so
  for (const answers of [true, false]) {
    let stopped;
    const saving = createServer((asked, response) => {
      response.setHeader('content-type', 'application/json');
      if (asked.method === 'GET')
        return void response.end('{"data":[],"meta":{"has_next_page":false}}');
      stopped = performance.now();
      writing.kill('SIGTERM');
      if (answers) setTimeout(() => response.end('{"id":"7","name":"Smoke"}'), 300);
    });
    await new Promise(resolveListen => saving.listen(0, '127.0.0.1', resolveListen));
    const writing = spawn(process.execPath, [entry], {
      cwd: directory,
      env: { ...env, FACTORIAL_BASE_URL: `http://127.0.0.1:${saving.address().port}` },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let told = '';
    writing.stdout.on('data', data => (told += data));
    const stoppedCode = new Promise(resolveExit => writing.once('close', resolveExit));
    const tooLong = setTimeout(() => writing.kill('SIGKILL'), 10000);
    const create = { name: 'factorial_teams', arguments: { action: 'create', name: 'Smoke' } };
    writing.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: create })}\n`
    );
    assert.equal(await stoppedCode, 0, 'The server did not end well during a write');
    clearTimeout(tooLong);
    assert(performance.now() - stopped < 3000, 'The server ended too late during a write');
    if (answers) assert.match(told, /Team created/);
    else assert.equal(told, '');
    saving.close();
    saving.closeAllConnections();
  }
  // A client that goes away without a signal closes only the pipe
  const abandoned = spawnSync(process.execPath, [entry], {
    cwd: directory,
    env,
    encoding: 'utf8',
    input: '',
    timeout: 10000,
    // The server ends well on SIGTERM, which would hide that it went on
    killSignal: 'SIGKILL',
  });
  assert.equal(abandoned.status, 0, 'The server went on after its client had closed the pipe');
  // It asks about the loopback address first, before a browser would open
  const unanswered = spawnSync(process.execPath, [entry, 'login'], {
    cwd: directory,
    env: {
      ...env,
      // Should it get past the question, there is no browser to find and no real address
      PATH: directory,
      FACTORIAL_OAUTH_AUTHORIZE_URL: 'http://127.0.0.1:1/authorize',
      FACTORIAL_OAUTH_CLIENT_ID: 'test-id',
      FACTORIAL_OAUTH_CLIENT_SECRET: 'test',
    },
    encoding: 'utf8',
    input: '',
    timeout: 10000,
    killSignal: 'SIGKILL',
  });
  assert.equal(unanswered.status, 1, 'A login without an answer did not fail');
  assert.match(unanswered.stdout, /input was closed before an answer/);
  assert.doesNotMatch(unanswered.stdout, /Open this address|Opening Factorial/);
  console.log(
    `MCP smoke test passed on ${process.version}: initialize, 14 tools, bounded validation, discovery, shutdown, shutdown during a refresh and a write, closed pipe, whoami`
  );
} finally {
  server.kill();
  lines.close();
  rmSync(directory, { recursive: true, force: true });
}
