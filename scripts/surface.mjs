/**
 * Write down what a built server offers, so that a test can tell what a later
 * version takes away. Run it when a version is released, on its build:
 *
 *   node scripts/surface.mjs dist/index.js > src/__tests__/fixtures/released-surface.json
 *   npx prettier --write src/__tests__/fixtures/released-surface.json
 *
 * Nothing leaves this computer: the key is invented and the address is loopback.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** A schema without its descriptions; a parameter that is named "description" stays */
function withoutTexts(schema, names = false) {
  if (Array.isArray(schema)) return schema.map(part => withoutTexts(part));
  if (schema === null || typeof schema !== 'object') return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key]) => names || (key !== 'description' && key !== '$schema'))
      .map(([key, part]) => [key, withoutTexts(part, !names && key === 'properties')])
  );
}

/** The tools, prompts and resources that a client is given, without the descriptions */
export async function surfaceOf(client) {
  const { tools } = await client.listTools();
  const { prompts } = await client.listPrompts();
  const { resources } = await client.listResources();
  const { resourceTemplates } = await client.listResourceTemplates();
  return {
    tools: Object.fromEntries(tools.map(t => [t.name, withoutTexts(t.inputSchema)])),
    prompts: Object.fromEntries(
      prompts.map(prompt => [
        prompt.name,
        // Whether each argument is required
        Object.fromEntries((prompt.arguments ?? []).map(a => [a.name, a.required === true])),
      ])
    ),
    resources: [...resources.map(r => r.uri), ...resourceTemplates.map(r => r.uriTemplate)].sort(),
  };
}

/** The environment variables that the code of a folder reads, not those that it only names in a text */
export function settingsIn(folder, ending) {
  const named = /(?:process\.env\.|(?:Setting|endpoint)\(\s*['"])([A-Z][A-Z_]+[A-Z])\b/g;
  const found = readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter(name => name.endsWith(ending) && !name.includes('__tests__'))
    .flatMap(name => [...readFileSync(path.join(folder, name), 'utf8').matchAll(named)])
    .map(([, setting]) => setting);
  return [...new Set(found)].sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');

  // The list of resources asks for the employees: nobody works here
  const nobody = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ data: [], meta: { has_next_page: false, total: 0 } }));
  });
  await new Promise(ready => nobody.listen(0, '127.0.0.1', ready));

  const entry = path.resolve(process.argv[2] ?? 'dist/index.js');
  const client = new Client({ name: 'surface', version: '0.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      env: {
        PATH: process.env.PATH ?? '',
        ENV_FILE_PATH: '/dev/null',
        FACTORIAL_API_KEY: 'invented',
        FACTORIAL_BASE_URL: `http://127.0.0.1:${nobody.address().port}`,
        FACTORIAL_TOKEN_FILE: '/nonexistent/login.json',
      },
    })
  );
  const surface = await surfaceOf(client).finally(async () => {
    await client.close();
    nobody.close();
  });

  const built = path.dirname(entry);
  const { version } = JSON.parse(readFileSync(path.join(built, '..', 'package.json'), 'utf8'));
  const settings = settingsIn(built, '.js');
  process.stdout.write(`${JSON.stringify({ version, ...surface, settings }, null, 2)}\n`);
}
