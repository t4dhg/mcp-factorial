import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Inspect the actual distribution, including npm's mandatory package.json.
const directory = mkdtempSync(join(tmpdir(), 'mcp-factorial-package-'));
try {
  const [packed] = JSON.parse(
    execFileSync(
      'npm',
      [
        'pack',
        '--ignore-scripts',
        '--json',
        '--cache',
        join(directory, 'cache'),
        '--pack-destination',
        directory,
      ],
      {
        encoding: 'utf8',
      }
    )
  );
  const manifest = JSON.parse(
    execFileSync('tar', ['-xOf', join(directory, packed.filename), 'package/package.json'], {
      encoding: 'utf8',
    })
  );
  for (const lifecycle of [
    'preinstall',
    'install',
    'postinstall',
    'preprepare',
    'prepare',
    'postprepare',
  ]) {
    assert.equal(
      manifest.scripts?.[lifecycle],
      undefined,
      `Published lifecycle script: ${lifecycle}`
    );
  }
  // npm takes a registry, a tag or an access from here when it publishes the file
  assert.equal(manifest.publishConfig, undefined, 'The package says how it is to be published');
  const paths = new Set(packed.files.map(file => file.path));
  for (const entry of [
    manifest.main,
    ...Object.values(manifest.bin),
    manifest.exports['.'].types,
  ]) {
    assert(paths.has(entry.replace(/^\.\//, '')), `Missing package entry: ${entry}`);
  }
  // A list of what may be there: a folder added to `files` by mistake is not on
  // it, nor is a file in dist that no source file was compiled to.
  const documents = ['LICENSE', 'README.md', 'llms.txt', 'package.json'];
  for (const document of documents) {
    assert(paths.has(document), `Missing from package: ${document}`);
  }
  for (const path of paths) {
    const compiled = /^dist\/(.+?)(?:\.js|\.d\.ts)(?:\.map)?$/.exec(path)?.[1];
    assert(
      documents.includes(path) || (compiled && existsSync(`src/${compiled}.ts`)),
      `Not meant to be in the package: ${path}`
    );
    assert(!path.includes('__tests__/'), `Test material in package: ${path}`);
  }
  console.log(
    `Package verified: ${packed.name}@${packed.version}, ${paths.size} files, no install lifecycle scripts`
  );
  if (process.argv[2]) {
    const destination = resolve(process.argv[2]);
    mkdirSync(destination, { recursive: true });
    copyFileSync(join(directory, packed.filename), join(destination, packed.filename));
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}
