/** Every e-mail address in the code, its tests and the documents is at a domain that nobody can own */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const ADDRESS = /[\w.%+-]+@([a-z\d-]+(?:\.[a-z\d-]+)*\.[a-z]{2,})\b/gi;
/** Kept for examples and tests by RFC 2606 and RFC 6761 */
const RESERVED = /(?:^|\.)(?:example\.(?:com|net|org)|example|test|invalid)$/i;

const strangers = (text: string) =>
  [...text.matchAll(ADDRESS)].filter(([, domain]) => !RESERVED.test(domain)).map(([all]) => all);

it('holds no address of a real domain', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf-8' })
    .filter(name => /\.(?:ts|json|md)$/.test(name))
    .map(name => path.join('src', name));
  expect(files.length).toBeGreaterThan(100);
  const texts = [
    ...files,
    'README.md',
    'llms.txt',
    'CHANGELOG.md',
    'SECURITY.md',
    'CONTRIBUTING.md',
  ];
  const found = texts.flatMap(file => strangers(readFileSync(file, 'utf-8')).map(a => [file, a]));
  // The name of a picture for sharp screens looks like one
  expect(found.filter(([, a]) => !a.endsWith('@2x.png'))).toEqual([]);
});

it('knows a real domain from one for examples', () => {
  const real = ['someone', 'company.com'].join('@');
  const lookalike = ['someone', 'notexample.com'].join('@');
  expect(strangers(`a@example.com ${real} b@mail.example.org ${lookalike} c@x.test`)).toEqual([
    real,
    lookalike,
  ]);
});
