/**
 * Write down what the published Factorial reference says about each request
 * this server can send, for `src/__tests__/unit/reference.test.ts`.
 *
 *   node scripts/reference.mjs 2026-10-01
 *   node scripts/reference.mjs 2027-01-01 /tmp/next.json
 *
 * Reads only the public documentation, without a credential. Run it with the
 * next API version and look at the diff of the file to see what a version bump
 * changes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { format } from 'prettier';

const version = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(version ?? '')) {
  console.error('Usage: node scripts/reference.mjs YYYY-MM-DD [output file]');
  process.exit(1);
}
const root = new URL('../', import.meta.url);
const output = process.argv[3] ?? new URL('src/__tests__/fixtures/reference.json', root);
const site = 'https://apidoc.factorialhr.com';

async function get(address, attempt = 1) {
  let problem;
  try {
    const response = await fetch(address, { signal: AbortSignal.timeout(30_000) });
    if (response.ok) return await response.text();
    problem = response.status;
  } catch (error) {
    problem = error.cause?.code ?? error.name;
  }
  if (attempt < 4 && !(problem >= 400 && problem < 500 && problem !== 429)) {
    await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    return get(address, attempt + 1);
  }
  throw new Error(`${problem} for ${address}`);
}

/** The paths of `src/endpoints.ts`, the only place the server names one */
const paths = new Set(
  [...readFileSync(new URL('src/endpoints.ts', root), 'utf8').matchAll(/: '(\/[\w/-]+)'/g)].map(
    match => match[1].replaceAll('-', '_')
  )
);
if (paths.size === 0) throw new Error('No path found in src/endpoints.ts');

/** `{ $ref }` followed to what it names */
function follow(document, schema) {
  let found = schema ?? {};
  for (let depth = 0; found.$ref && depth < 10; depth++) {
    found = found.$ref
      .slice(2)
      .split('/')
      .reduce((value, key) => value[key], document);
  }
  return found;
}

/** A schema in one line: `string`, `string(a|b)`, `array<integer>`, `string/null` */
function describe(document, schema) {
  const found = follow(document, schema);
  const choices = found.anyOf ?? found.oneOf;
  if (choices) return choices.map(choice => describe(document, choice)).join('/');
  const type = [found.type ?? 'any'].flat().join('/');
  if (found.items) return type.replace('array', `array<${describe(document, found.items)}>`);
  return found.enum ? `${type}(${found.enum.join('|')})` : type;
}

const sorted = entries => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)));

/** The operations of one page of the reference */
function operationsOf(page) {
  const found = [];
  for (const [, block] of page.matchAll(/```json\n([\s\S]*?)\n```/g)) {
    const document = JSON.parse(block);
    for (const [path, methods] of Object.entries(document.paths ?? {})) {
      const resource = path.replace(/^.*\/resources/, '');
      for (const [method, operation] of Object.entries(methods)) {
        if (!/^(get|post|put|patch|delete)$/.test(method)) continue;
        const query = (operation.parameters ?? [])
          .map(parameter => follow(document, parameter))
          .filter(parameter => parameter.in === 'query');
        const content = Object.values(operation.requestBody?.content ?? {})[0];
        const body = follow(document, content?.schema);
        const answered = Object.values(operation.responses?.['200']?.content ?? {})[0]?.schema;
        const whole = follow(document, answered);
        // A list wraps its records; every other answer is the record
        const record = follow(document, follow(document, whole.properties?.data).items ?? whole);
        found.push([
          `${method.toUpperCase()} ${resource}`,
          {
            query: sorted(query.map(({ name, schema }) => [name, describe(document, schema)])),
            body: sorted(
              Object.entries(body.properties ?? {}).map(([name, schema]) => [
                name,
                describe(document, schema),
              ])
            ),
            // Of the body only: live lists answer without the parameters marked required
            required: [...(body.required ?? [])].sort(),
            // Of lists only, to keep the file small
            ...(method === 'get' &&
              !resource.includes('{') && {
                answer: sorted(
                  Object.entries(record.properties ?? {}).map(([name, schema]) => [
                    name,
                    describe(document, schema) + (record.required?.includes(name) ? '' : '?'),
                  ])
                ),
              }),
          },
        ]);
      }
    }
  }
  return found;
}

const index = await get(`${site}/v${version}/llms.txt`);
const wanted = new Set([...paths].map(path => path.slice(1).replace(/[/_]/g, '-')));
const pages = [
  ...new Set(
    index.match(new RegExp(`https://[^)\\s]+_api-${version}-resources-[\\w-]+\\.md`, 'g'))
  ),
].filter(address => {
  const name = address.replace(/^.*-resources-/, '').replace(/\.md$/, '');
  return wanted.has(name) || wanted.has(name.replace(/-id$/, ''));
});
if (pages.length === 0) throw new Error(`The index has no page for ${version}`);

const operations = [];
const queue = [...pages];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let address = queue.shift(); address; address = queue.shift()) {
      const found = operationsOf(await get(address));
      if (found.length === 0) throw new Error(`No operation in ${address}`);
      operations.push(...found);
    }
  })
);
const text = JSON.stringify({ version, operations: sorted(operations) });
writeFileSync(output, await format(text, { parser: 'json', printWidth: 100 }));
console.log(`${operations.length} operations of ${version}`);
