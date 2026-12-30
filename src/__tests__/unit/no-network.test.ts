import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';

it.each(['https://api.factorialhr.com/oauth/token', new URL('https://example.com')])(
  'refuses a request of a test to %s',
  async address => {
    await expect(fetch(address)).rejects.toThrow('which no test may reach');
    await expect(fetch(new Request(address))).rejects.toThrow('which no test may reach');
  }
);

it('lets a test ask a server on this machine', async () => {
  const server = createServer((_, response) => response.end('here'));
  await new Promise<void>(ready => server.listen(0, '127.0.0.1', ready));
  const { port } = server.address() as AddressInfo;
  try {
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('here');
  } finally {
    server.close();
  }
});
