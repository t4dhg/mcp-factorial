import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ATTRIBUTION_RULE } from '../../auth/attribution.js';
import { server } from '../../tools/index.js';

/** Actions that only read start with one of these; any other counts as a write */
const READS = /^(list|get|search|by)(_|$)/;

describe('tool annotations', () => {
  it('tell a client which tools write', async () => {
    // Importing the server connects it to standard input and output
    await server.close();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(14);

    const marked = (wanted: object) =>
      tools
        .filter(t => JSON.stringify(t.annotations) === JSON.stringify(wanted))
        .map(t => t.name)
        .sort();
    expect(marked({ readOnlyHint: true })).toEqual([
      'factorial_contracts',
      'factorial_discover',
      'factorial_job_catalog',
      'factorial_payroll',
    ]);
    expect(marked({ readOnlyHint: false, destructiveHint: false })).toEqual([
      'factorial_documents',
    ]);
    expect(marked({ readOnlyHint: false, destructiveHint: true })).toHaveLength(9);
    // Whose name a write is recorded under is said by those nine, and only by them
    const saysWhose = tools.filter(t => t.description?.endsWith(ATTRIBUTION_RULE)).map(t => t.name);
    expect(saysWhose.sort()).toEqual(marked({ readOnlyHint: false, destructiveHint: true }));

    const writes = (name: string) => {
      const tool = tools.find(t => t.name === name);
      const { enum: actions } = tool?.inputSchema.properties?.action as { enum: string[] };
      return actions.filter(a => !READS.test(a));
    };
    for (const name of marked({ readOnlyHint: true }).filter(n => n !== 'factorial_discover')) {
      expect(writes(name), name).toEqual([]);
    }
    // Reads Factorial, but saves files on the computer it runs on.
    expect(writes('factorial_documents').every(a => a.startsWith('download'))).toBe(true);
    for (const name of marked({ readOnlyHint: false, destructiveHint: true })) {
      expect(writes(name), name).not.toEqual([]);
    }
  });
});
