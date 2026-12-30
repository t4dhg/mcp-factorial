import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { isCliCommand, readLine, runCli } from '../../../cli.js';

describe('command line', () => {
  let dir: string;
  const saved = { ...process.env };
  let out: string[];
  const io = {
    print: (line: string) => out.push(line),
    openBrowser: () => undefined,
    readLine: async () => '',
  };

  beforeEach(() => {
    out = [];
    dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-cli-'));
    process.env.FACTORIAL_TOKEN_FILE = join(dir, 'login.json');
    process.env.FACTORIAL_API_KEY = 'test-api-key';
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    process.env = { ...saved };
  });

  it('takes a line, and refuses an input that ends before one', async () => {
    const ask = (...sent: string[]) => {
      const input = new PassThrough();
      const answer = readLine('Address: ', input, new PassThrough());
      sent.forEach(text => input.write(text));
      input.end();
      return { input, answer };
    };
    expect(await ask('https://example.com/?code=1\n').answer).toBe('https://example.com/?code=1');
    const closed = ask();
    await expect(closed.answer).rejects.toThrow('closed before an answer');
    // Asked again of the same input
    await expect(readLine('Again: ', closed.input, new PassThrough())).rejects.toThrow('closed');
  });

  it.each(['logn', 'LOGIN', 'serve', 'toString'])('ends with an error for %s', async word => {
    expect(isCliCommand(word)).toBe(true);
    const errors: string[] = [];
    expect(await runCli([word], io, line => errors.push(line))).toBe(1);
    expect(errors.join()).toContain(`Error: there is no command "${word}".\n\nUsage: `);
    // What a client reads as messages stays empty
    expect(out).toEqual([]);
  });

  it('writes that error on stderr when nothing else is asked for', async () => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const code = await runCli(['serve'], io);
    const lines = written.mock.calls.map(([line]) => String(line));
    written.mockRestore();
    expect(code).toBe(1);
    expect(lines.join('')).toMatch(/^Error: there is no command "serve"/);
    expect(out).toEqual([]);
  });

  it.each(['placeholder0123', 'placeholderplaceh'])(
    'does not repeat what can be a key: %s',
    async word => {
      const errors: string[] = [];
      expect(await runCli([word], io, line => errors.push(line))).toBe(1);
      expect(errors.join()).toMatch(/^Error: there is no such command\./);
      expect(errors.join()).not.toContain(word);
    }
  );

  it('recognises its commands and leaves the rest to the server', () => {
    for (const command of ['login', 'logout', 'whoami', 'help', '--help']) {
      expect(isCliCommand(command), command).toBe(true);
    }
    // No argument, or an option, starts the MCP server as before.
    for (const other of [undefined, '', '--stdio', '-v']) {
      expect(isCliCommand(other), String(other)).toBe(false);
    }
  });

  it('prints who writes are recorded under for whoami', async () => {
    expect(await runCli(['whoami'], io)).toBe(0);
    expect(out.join('\n')).toContain('Not logged in');
  });

  it('lists the commands for help', async () => {
    expect(await runCli(['help'], io)).toBe(0);
    const text = out.join('\n');
    for (const command of ['login', 'logout', 'whoami']) expect(text).toContain(command);
  });

  it('reports a failed login as an error and a non-zero exit, without a stack', async () => {
    delete process.env.FACTORIAL_OAUTH_CLIENT_ID;
    expect(await runCli(['login'], io)).toBe(1);
    expect(out.join('\n')).toContain('FACTORIAL_OAUTH_CLIENT_ID is not set');
    expect(out.join('\n')).not.toContain('    at ');
  });

  it.each([
    ['logout', '--help'],
    ['login', '-h'],
    ['whoami', 'x', '--help'],
  ])('only explains itself when asked for help: %s %s', async (...args) => {
    expect(await runCli(args, io)).toBe(0);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^Usage: /);
  });

  it('says how a login comes into use when the mode ignores it and there is no key', async () => {
    delete process.env.FACTORIAL_API_KEY;
    process.env.FACTORIAL_AUTH_MODE = 'api_key';
    expect(await runCli(['whoami'], io)).toBe(0);
    expect(out[0]).toContain(
      'Set FACTORIAL_API_KEY or run `npx -y @t4dhg/mcp-factorial login`. FACTORIAL_AUTH_MODE is api_key here, so no login is used'
    );
  });

  it('logs out', async () => {
    // Another argument is no question for help
    expect(await runCli(['logout', 'now'], io)).toBe(0);
    expect(out.join('\n')).toContain('No login to remove');
  });
});
