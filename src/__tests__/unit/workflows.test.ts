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

  it('is staged only after every check that a pull request gets', () => {
    const checks = commands(text('ci.yml'));
    const before = commands(release);
    expect(before.pop()).toBe('npm stage publish --access public');
    expect(checks).toEqual(expect.arrayContaining(['npm run lint', 'npm run audit']));
    expect(checks.length).toBeGreaterThanOrEqual(11);
    expect(before).toEqual(expect.arrayContaining(checks));
  });

  it('skips no step, forgives none and has one job', () => {
    expect(release).not.toMatch(/^[ -]*["']?(if|continue-on-error)["']?:/m);
    expect(release.split(/^jobs:$/m)[1].match(/^ {2}\S.*$/gm)).toEqual(['  publish:']);
  });

  it('is of the version that its tag names', () => {
    const check = [
      '      - name: Check that the tag names the version',
      '        run: |',
      '          set -euo pipefail',
      '          VERSION=$(node -p "require(\'./package.json\').version")',
      '          if [ "$GITHUB_REF_NAME" != "v$VERSION" ]; then',
      '            echo "The tag $GITHUB_REF_NAME does not name version $VERSION of package.json."',
      '            exit 1',
      '          fi',
      '',
    ].join('\n');
    expect(release).toContain(check);
    expect(release.indexOf(check)).toBeLessThan(release.indexOf('run: npm ci'));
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
