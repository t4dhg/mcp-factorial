import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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
    // An input belongs in `env`, never inside a script
    if (/\$\{\{[^}]*\binputs\b/.test(line) && !/^[\w-]+:\s*\$\{\{[^}]*\}\}$/.test(line)) {
      found.push(`input inside a script: ${line}`);
    }
  }
  if (downloads > verified) found.push('a download without a checksum');
  return found;
}

const SHA = 'a'.repeat(40);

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
    ['a checked download', 'curl -fsSLo f https://example.com/v1/f\necho "h  f" | sha256sum -c -'],
  ])('allows %s', (_, text) => {
    expect(problems(text)).toEqual([]);
  });
});
