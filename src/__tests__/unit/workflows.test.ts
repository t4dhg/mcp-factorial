import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

it('the package runs nothing on the computer of whoever installs it', () => {
  const { scripts } = JSON.parse(
    readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
  ) as { scripts: Record<string, string> };
  expect(scripts).toHaveProperty('build');
  expect(Object.keys(scripts).filter(name => /^(pre|post)?(install|prepare)$/.test(name))).toEqual(
    []
  );
});

const directory = new URL('../../../.github/workflows/', import.meta.url);
const workflows = readdirSync(directory)
  .filter(name => /\.ya?ml$/.test(name))
  .map(name => [name, readFileSync(new URL(name, directory), 'utf8')] as const);

/** What a workflow has that this repository does not want, line by line */
function problems(workflow: string): string[] {
  const found: string[] = [];
  let verified = 0;
  let downloads = 0;
  for (const raw of workflow.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#')) continue;
    const used = /["']?\buses["']?\s*:\s*(.*)$/.exec(line)?.[1];
    if (used !== undefined && !/^\.\//.test(used)) {
      if (!/^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(used)) found.push(`not pinned: ${line}`);
    }
    if (/releases\/latest|@latest|:latest\b/.test(line)) found.push(`latest: ${line}`);
    if (/\bnpx\s+(-y|--yes)\b/.test(line)) found.push(`runs a package by name: ${line}`);
    if (/\b(curl|wget|gh release download)\b/.test(line)) {
      downloads += 1;
      if (/\||\$\(|\\$/.test(line)) found.push(`download not kept as a file: ${line}`);
    }
    if (/\bsha256sum -c\b/.test(line)) verified += 1;
    // Only the token that proves which workflow runs
    if (/^[\w"'-]+:\s*["']?write(-all)?\b/.test(line) && !/^id-token: write\b/.test(line)) {
      found.push(`may write: ${line}`);
    }
    // An input belongs in `env`, never inside a script
    if (/\$\{\{[^}]*\binputs\b/.test(line) && !/^[\w-]+:\s*\$\{\{[^}]*\}\}$/.test(line)) {
      found.push(`input inside a script: ${line}`);
    }
  }
  const [, jobs = ''] = workflow.split(/^jobs:.*$/m);
  if (!/^permissions:/m.test(workflow)) {
    for (const job of jobs.split(/^ {2}(?=[\w"'])/m).slice(1)) {
      if (!/^ {4}permissions:/m.test(job)) found.push(`the default token: ${job.split(':')[0]}`);
    }
  }
  if (downloads > verified) found.push('a download without a checksum');
  return found;
}

const SHA = 'a'.repeat(40);

const READ = 'permissions:\n      contents: read';
const text = (name: string) => workflows.find(([file]) => file === name)?.[1] ?? '';
/** The commands of a workflow in their order, of steps that nothing skips */
const commands = (workflow: string): string[] =>
  [...workflow.matchAll(/^ +(?:- )?run: (.+)$/gm)].map(([, command]) =>
    command.replace('${{ runner.temp }}', '$RUNNER_TEMP')
  );

describe('a release', () => {
  const release = text('publish.yml');
  const [verify, publish] = release.split(/^jobs:$/m)[1].split(/^ {2}publish:$/m);

  it('is staged only after every check that a pull request gets', () => {
    const checks = commands(text('ci.yml'));
    const before = commands(verify);
    expect(checks).toEqual(expect.arrayContaining(['npm run lint', 'npm run audit']));
    expect(checks.length).toBeGreaterThanOrEqual(11);
    expect(before).toEqual(expect.arrayContaining(checks));
  });

  it('skips no step, forgives none and has two jobs, one after the other', () => {
    expect(release).not.toMatch(/^[ -]*["']?(if|continue-on-error|shell)["']?\s*:/m);
    const jobs = release.split(/^jobs:$/m)[1].match(/^ {2}\w.*$/gm);
    expect(jobs).toEqual(['  verify:', '  publish:']);
    expect(publish).toMatch(/^ {4}needs: verify$/m);
  });

  /** Without its comments and empty lines */
  const plain = (workflow: string): string =>
    workflow
      .split('\n')
      .map(line => line.replace(/(^|\s)#.*$/, '').trimEnd())
      .filter(Boolean)
      .join('\n');

  // Whole, because a step or a permission more is what must not go unseen
  it('is sent by a job that only takes the file, compares it and stages it', () => {
    expect(plain(publish).replace(/@[0-9a-f]{40}$/gm, '')).toBe(
      `    name: Publish Package
    needs: verify
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - name: Setup Node.js
        uses: actions/setup-node
        with:
          node-version: '24'
          registry-url: 'https://registry.npmjs.org'
          package-manager-cache: false
      - uses: actions/download-artifact
        with:
          name: factorial-package
          path: \${{ runner.temp }}/factorial-package
      - name: Check that it is the package whose checksum was noted
        env:
          SHA256: \${{ needs.verify.outputs.sha256 }}
        run: echo "$SHA256  $RUNNER_TEMP/factorial-package/t4dhg-mcp-factorial-\${GITHUB_REF_NAME#v}.tgz" | sha256sum -c -
      - name: Stage the release
        run: npm stage publish "$RUNNER_TEMP/factorial-package/t4dhg-mcp-factorial-\${GITHUB_REF_NAME#v}.tgz" --access public`
    );
  });

  it('is checked by a job that cannot publish', () => {
    expect(plain(release.split(/^jobs:$/m)[0])).toBe(
      "name: Publish to npm\non:\n  push:\n    tags:\n      - 'v*'"
    );
    expect(plain(verify)).toContain(`  verify:
    name: Verify Package
    runs-on: ubuntu-latest
    permissions:
      contents: read
    outputs:
      sha256: \${{ steps.package.outputs.sha256 }}
    steps:
`);
    expect(verify.match(/permissions["']?:/g)).toHaveLength(1);
  });

  it('has its checksum noted before the package is installed and run, and is handed over', () => {
    const steps = plain(verify);
    expect(steps).toContain(`
        run: npm run check:package -- "$RUNNER_TEMP/factorial-package"
      - name: Note the checksum of the package
        id: package
        working-directory: \${{ runner.temp }}/factorial-package
        run: |
          set -euo pipefail
          sha256sum ./*.tgz
          echo "sha256=$(sha256sum ./*.tgz | cut -d ' ' -f 1)" >> "$GITHUB_OUTPUT"
      - name: Install release candidate as a consumer
`);
    expect(steps.replace(/@[0-9a-f]{40}$/gm, '')).toMatch(
      /\n {6}- uses: actions\/upload-artifact\n {8}with:\n {10}name: factorial-package\n {10}path: \$\{\{ runner\.temp \}\}\/factorial-package\/\*\.tgz\n {10}if-no-files-found: error$/
    );
  });

  // Whole up to here, because a step before or another commit would undo the checks
  it('is of a commit on main and of the version that its tag names, before any code of it runs', () => {
    const steps = plain(verify).replace(/@[0-9a-f]{40}$/gm, '');
    expect(steps.split('    steps:\n')[1].split('      - name: Audit all dependencies')[0]).toBe(
      `      - uses: actions/checkout
        with:
          fetch-depth: 0
      - name: Setup Node.js
        uses: actions/setup-node
        with:
          node-version: '24'
          package-manager-cache: false
      - name: Check that the tag is on main
        run: |
          set -euo pipefail
          if ! git merge-base --is-ancestor HEAD origin/main; then
            echo "The commit of the tag $GITHUB_REF_NAME is not on main."
            exit 1
          fi
      - name: Check that the tag names the version
        run: |
          set -euo pipefail
          VERSION=$(node -p "require('./package.json').version")
          if [ "$GITHUB_REF_NAME" != "v$VERSION" ]; then
            echo "The tag $GITHUB_REF_NAME does not name version $VERSION of package.json."
            exit 1
          fi
      - name: Install dependencies
        run: npm ci
`
    );
  });
});

describe('the weekly check', () => {
  const weekly = text('weekly.yml');

  it('looks at the dependencies and the reference, skips nothing and holds no secret', () => {
    expect(weekly).toMatch(/^ {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \d'$/m);
    expect(commands(weekly)).toEqual(['npm run audit', 'npm ci', '|']);
    // To the end of the file, so that nothing forgives a difference or writes the fixture first
    expect(weekly.split('      - name: Install dependencies\n')[1].replace(/^ +#.*\n/gm, '')).toBe(
      `        run: npm ci
      - name: Compare the published reference with the one the tests use
        run: |
          set -euo pipefail
          KNOWN=src/__tests__/fixtures/reference.json
          VERSION=$(node -p "require('./$KNOWN').version")
          node scripts/reference.mjs "$VERSION" "$RUNNER_TEMP/reference.json"
          diff -u "$KNOWN" "$RUNNER_TEMP/reference.json"
`
    );
    expect(weekly).not.toMatch(/secrets\.|^[ -]*["']?(if|continue-on-error|shell)["']?\s*:/m);
  });
});

describe('the workflows run code that was chosen', () => {
  it('has workflows to check', () => {
    expect(workflows.length).toBeGreaterThanOrEqual(3);
  });

  it.each(workflows)('%s', (_, text) => {
    expect(problems(text)).toEqual([]);
  });

  it.each([
    ['a tag', '- uses: someone/thing@v4'],
    ['a branch inside braces', '- { uses: someone/thing@main }'],
    ['a quoted key', '- "uses": someone/thing@main'],
    ['a commit without its version', `- uses: someone/thing@${SHA}`],
    ['the latest release', 'curl -fsSLo f https://example.com/releases/latest/f\nsha256sum -c -'],
    ['a floating image', 'container: node:latest'],
    ['a package by name', 'npx -y some-tool'],
    ['a download into a shell', 'curl -s https://example.com | bash\nsha256sum -c -'],
    ['the same over two lines', 'curl -s https://example.com \\\n  | bash\nsha256sum -c -'],
    ['the same in a substitution', 'bash -c "$(curl -s https://example.com)"\nsha256sum -c -'],
    ['a download nobody checks', 'gh release download v1'],
    ['the default token', 'jobs:\n  test:\n    runs-on: ubuntu-latest'],
    ['a second job with the default token', `jobs:\n  a:\n    ${READ}\n  b:\n    steps: []`],
    ['a token that can write everything', 'permissions: write-all'],
    ['the same in quotes', 'permissions: "write-all"'],
    ['a job with a comment and the default token', `jobs:\n  a:\n    ${READ}\n  b: # packed`],
    ['a token that can write in quotes', "permissions:\n  contents: 'write'"],
    ['a token that can write contents', 'permissions:\n  contents: write'],
    ['an input in a script', 'echo "${{ inputs.version }}"'],
    ['the long form of an input', 'V="${{github.event.inputs.version}}"'],
  ])('sees %s', (_, text) => {
    expect(problems(text)).not.toEqual([]);
  });

  it.each([
    ['a pinned action', `- uses: someone/thing@${SHA} # v1.2.3`],
    ['an action of this repository', '- uses: ./.github/actions/local'],
    ['an input passed on', 'VERSION: ${{ github.event.inputs.version }}'],
    ['a comment', '# curl is not used here'],
    ['a comment about a token', '# contents: write is not given'],
    ['a name with the word', '- name: "Quality: write reports"'],
    ['the token below the jobs', 'jobs:\n  a:\n    steps: []\npermissions:\n  contents: read'],
    ['a checked download', 'curl -fsSLo f https://example.com/v1/f\necho "h  f" | sha256sum -c -'],
  ])('allows %s', (_, text) => {
    expect(problems(text)).toEqual([]);
  });
});
