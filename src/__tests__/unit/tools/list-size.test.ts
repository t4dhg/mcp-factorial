import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { asJson, formatJson } from '../../../tool-utils.js';

describe('the JSON of an answer', () => {
  const records = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    name: `Person ${i}`,
    nested: { ids: ['1', '2'], none: null },
  }));

  it('gives each record of a list one line, and keeps every value', () => {
    const text = asJson(records);
    expect(text.split('\n')).toHaveLength(records.length + 2);
    expect(JSON.parse(text)).toEqual(records);
    expect(text.length).toBeLessThan(JSON.stringify(records, null, 2).length * 0.7);
    expect(formatJson(records, 'Found:')).toBe(`Found:\n\n${text}`);
  });

  it('has no other character that ends a line inside a record', () => {
    const list = [{ name: 'a\u2028{"id":"2"}\u2029b\u0085c\r\nd' }];
    const text = asJson(list);
    expect(text.split(/\r\n|[\n\r\u0085\u2028\u2029]/)).toHaveLength(3);
    expect(JSON.parse(text)).toEqual(list);
  });

  it('keeps a line for each field of one record', () => {
    expect(asJson(records[1])).toBe(JSON.stringify(records[1], null, 2));
  });

  it.each([[[]], [null], [[null, undefined]], [['a\nb']], [{}]])(
    'stays valid JSON for %j',
    value => {
      expect(JSON.parse(asJson(value))).toEqual(JSON.parse(JSON.stringify(value)));
    }
  );

  it('does not take a renamed field for an empty one in the short form', () => {
    const none = { of: [], fields: [] };
    const text = asJson([{ id: '1', renamed: undefined, empty: null, zero: 0 }], none, {
      drop: ['id'],
      keep: [],
    });
    expect(text).toMatch(/^\[\n\{"zero":0\}\n\]\n\nNo record of this list has: renamed\./);
  });

  it.each(['tools', 'resources', 'prompts'])('is written one way in %s', folder => {
    const directory = new URL(`../../../${folder}/`, import.meta.url);
    const files = readdirSync(directory).filter(name => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(new URL(file, directory), 'utf8'), file).not.toMatch(/null,\s*2\s*\)/);
    }
  });
});
