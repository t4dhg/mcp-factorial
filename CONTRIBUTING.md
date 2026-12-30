# Contributing to MCP FactorialHR

We welcome contributions! This project embraces AI-assisted development—we expect and encourage contributors to use AI tools like Claude, GitHub Copilot, or ChatGPT to help write code, tests, and documentation.

## 🤖 AI-Assisted Contributions

### Using AI Tools

- **Encouraged**: Using AI to write code, tests, docs, or understand the codebase
- **Required**: Review AI-generated code before submitting
- **Best Practice**: Test AI-generated code thoroughly
- **Transparency**: No need to disclose AI usage in PRs (we assume it!)

### Tips for AI-Assisted Development

1. Provide AI with context from this file and README.md
2. Ask AI to follow existing code patterns in `src/`
3. Have AI write tests alongside new features
4. Use AI to explain unfamiliar FactorialHR API concepts
5. Let AI help you understand TypeScript types and MCP protocol details

## Development Setup

### Prerequisites

- Node.js 22 or 24 for development (`nvm use` selects Node 24). The installed server requires Node.js 20+; the patched test tooling requires a newer development runtime.
- npm
- A FactorialHR account with API access

### Initial Setup

```bash
git clone https://github.com/t4dhg/mcp-factorial.git
cd mcp-factorial
npm ci
npm run setup:hooks
cp .env.example .env
# Add your FACTORIAL_API_KEY to .env
```

`setup:hooks` installs Husky's local Git hooks. Run it once in each clone, and again after reinstalling dependencies. It is explicit so the npm distribution has no install lifecycle scripts. The pre-commit scan and lint-staged checks remain in `.husky/pre-commit`.

### Development Workflow

```bash
npm run build        # Compile TypeScript
npm run dev          # Watch mode
npm run test         # Run tests
npm run test:watch   # Test watch mode
npm run lint         # Check code quality
npm run format       # Format code
npm run audit        # Audit runtime and development dependencies
npm run check:package # Inspect the actual npm tarball (run build first)
```

## Making Changes

### Before You Start

1. Check existing issues and PRs
2. For major changes, open an issue first to discuss
3. Fork the repository
4. Create a feature branch: `git checkout -b feature/your-feature`

### Coding Standards

- **TypeScript**: Strict mode, explicit types preferred
- **Formatting**: Prettier (runs on commit)
- **Linting**: ESLint (runs on commit)
- **Tests**: Required for new features and bug fixes

### Commit Messages

Follow conventional commits:

- `feat: Add time off balance endpoint`
- `fix: Handle null birthday_on fields`
- `docs: Update API key setup instructions`
- `test: Add coverage for team filtering`
- `chore: Update dependencies`

### Testing Requirements

- **API functions** (`src/api/`) and **tool handlers** (`src/tools/`) both have their tests in `src/__tests__/unit/`. A handler is tested through a client that is connected to the server in memory, with the helpers of `src/__tests__/helpers/stand-in.ts`
- **Coverage**: Aim for >80% on new code
- **Fixtures**: Use mock data in `src/__tests__/fixtures/`
- **Requests**: `src/__tests__/unit/reference.test.ts` compares one request of every API function with the published Factorial reference. For another API version, run `node scripts/reference.mjs YYYY-MM-DD` and read the diff of the file it writes. A difference that is meant goes on the list in that test
- **Upgrades**: `src/__tests__/unit/released-surface.test.ts` fails when a tool, action, parameter, prompt, resource or environment variable of the last released version is gone, or when the schema of a tool refuses what it took. It does not see what a handler or a custom check of a schema (`refine`) refuses. A break that is meant goes on the list in that test and under "Before you update" in the changelog. After a release, write the new list from its build with the two commands at the top of `scripts/surface.mjs`, and empty the list in the test

Example test structure:

```typescript
import { describe, it, expect, vi } from 'vitest';
import { listEmployees } from '../../../api/index.js';

describe('listEmployees', () => {
  it('should fetch all employees', async () => {
    // Your test here
  });
});
```

### Pull Request Process

1. Update documentation (README, CHANGELOG)
2. Add tests for new functionality
3. Ensure all tests pass: `npm run test`
4. Ensure linting passes: `npm run lint`
5. Update CHANGELOG.md under "Unreleased"
6. Submit PR with clear description

Before submitting dependency changes, also run `npm run typecheck`, `npm run format:check`, `npm run test:coverage`, `npm run build`, `npm run audit`, and `npm run check:package`. The package check rejects install lifecycle scripts and missing entry points in the actual tarball. CI and release staging run both the dependency audit and the package check.

The scoped minimatch overrides move ESLint's config matching and typescript-eslint's project matching from vulnerable 10.x releases to patched 11.x releases, from 11.0.25 on (GHSA-g3hv-75wg-m249, GHSA-p9q2-3w37-w9wr). These consumers use the named `Minimatch` API, retained in 11.x. Keep lint/typecheck validation when changing the overrides, and remove them once upstream dependency ranges accept a patched version. Do not apply this override to older minimatch consumers that expect its former default-function export.

## Project Structure

```
mcp-factorial/
├── src/
│   ├── index.ts             # Entry point, re-exports `tools/`
│   ├── cli.ts               # `login`, `logout` and `whoami`
│   ├── tools/               # MCP server and one file per category tool
│   ├── prompts/             # Prompts, and the attendance guide resource
│   ├── resources/           # Employee resources
│   ├── api/                 # One file per Factorial area
│   ├── schemas/             # Zod schemas
│   ├── attendance/          # Planning, audit and the target confirmation gate
│   ├── time-off/            # Who may decide a leave
│   ├── auth/                # User login and who a write is recorded under
│   ├── endpoints.ts         # Every API path
│   ├── http-client.ts       # HTTP with retry logic
│   ├── config.ts            # Settings and where they may come from
│   ├── write-safety.ts      # Which operations need confirmation
│   ├── audit.ts             # In-memory log of writes
│   ├── cache.ts             # Caching layer
│   ├── errors.ts            # Error types
│   ├── pagination.ts        # Pagination utilities
│   └── __tests__/           # Tests, helpers and fixtures
├── dist/                     # Compiled output
└── README.md
```

## Code Review

- PRs require at least one approval
- CI must pass (tests, linting, build)
- Be responsive to feedback
- Small, focused PRs are preferred

## Security & Privacy

This project is security-focused:

- **No sensitive data in tests**: Use mock data only
- **API keys**: Never commit .env files
- **Destructive operations are gated**: every action that deletes a record, or terminates an employee, requires `confirm: true`. Adding one means adding both a `checkConfirmation` call and an `OPERATION_POLICIES` entry; a structural test fails the build if either is missing.

## Releasing

Releases are **staged by CI and promoted by a human**. Pushing a tag does not put anything in front of users.

1. Update the version in `package.json`, twice in `server.json` and in `SERVER_VERSION` of `src/tools/index.ts` (a test compares them), run `npm install --package-lock-only`, and give the `CHANGELOG.md` heading a version and date.
2. Commit, then tag and push:

   ```bash
   git tag vX.Y.Z
   git push origin main vX.Y.Z
   ```

3. The `Publish to npm` workflow checks that the tag is on `main` and names the version in `package.json`, and runs the checks of CI on Node 24, those on the packed package included. A second job, which installs nothing and runs no code of the repository or its dependencies, then runs `npm stage publish` on the file that the first job packed, after comparing its checksum with the one noted before the package was installed and run. Only that job has the token that can publish. It authenticates over OIDC as a trusted publisher, so there is no npm token anywhere in the repository or its secrets. The tarball is uploaded but **is not installable yet**.

4. Inspect what CI produced, then promote it. This step needs npm 11.19.0 or later locally (`npm install -g npm@latest`):

   ```bash
   npm stage list @t4dhg/mcp-factorial   # find the stage id
   npm stage view <stage-id>             # inspect the metadata
   npm stage download <stage-id>         # optional: fetch the exact tarball
   npm stage approve <stage-id>          # publish it, proving 2FA here
   ```

   `npm stage reject <stage-id>` discards it instead.

   Check the `shasum` reported by `npm stage view` against the `shasum` in the log of the job `Publish Package`. The checksum in the log of `Verify Package` is a SHA-256, which is another number. Matching means the artifact being approved is the one that workflow built.

   **Run `approve` from a real terminal.** It needs a TTY to open the browser authentication flow, and fails with `EOTP` from a non-interactive shell such as an editor's task runner. With an authenticator app you can pass the code instead and it will work anywhere:

   ```bash
   npm stage approve <stage-id> --otp=123456
   ```

   A failed approve is harmless: the release stays staged and can be approved again.

5. Confirm it landed:

   ```bash
   npm view @t4dhg/mcp-factorial version
   ```

6. Only then publish it to the MCP registry, by starting the `Publish to MCP Registry` workflow by hand with the version. The registry reads the published npm package to see who owns the name, so it refuses a version that is not live yet.

7. Write down what the release offers, with the two commands at the top of `scripts/surface.mjs`, and empty `MEANT` in `src/__tests__/unit/released-surface.test.ts`. That test then says when a later change takes something away.

Two-factor authentication is proved at the approve step, not in CI. That is the point of the arrangement: the workflow can build and stage a release, but it cannot ship one, so a compromised workflow cannot reach users without a maintainer approving the exact artifact.

If a tag was pushed and the version turns out to be wrong, delete the tag before re-tagging, so the repository does not accumulate tags with no published release behind them:

```bash
git tag -d vX.Y.Z && git push origin --delete vX.Y.Z
```

## Getting Help

- **Issues**: GitHub Issues for bugs and feature requests
- **Discussions**: GitHub Discussions for questions
- **AI**: Ask Claude or your AI assistant about this project!

## Architecture Guidelines

### When Adding New Tools

1. Add the path to `src/endpoints.ts`, as Factorial's reference has it
2. Add the Zod schema to `src/schemas/`
3. Add the API function to the file of its area in `src/api/`
4. Add the action to the category's file in `src/tools/` and to `CATEGORIES` in `src/tools/shared.ts`
5. For a delete or another destructive action, call `checkConfirmation` and add its policy to `src/write-safety.ts`
6. Add tests in `src/__tests__/`
7. Update README.md and llms.txt; a test compares their lists with the server

### Error Handling

A handler catches everything, waits for what it returns (a promise returned bare escapes the `catch`) and hands an error to `formatToolError` of `src/tool-utils.ts`. What a refusal of Factorial says is made safe earlier, where the error is made (`src/errors.ts`): text from Factorial goes into an error through `quote()`, which takes out credentials.

```typescript
async args => {
  try {
    switch (args.action) {
      case 'get': {
        if (!args.id) return textResponse('Error: id is required');
        return textResponse(asJson(await getItem(args.id)));
      }
    }
  } catch (error) {
    return formatToolError(error);
  }
};
```

### Pagination Best Practices

`fetchList` reads every page of a list, and `sliceForPagination` cuts the page that was asked for. A filter that Factorial does not apply is applied in between, never on one page alone:

```typescript
export async function listItems(options?: PaginationInput): Promise<PaginatedResponse<Item>> {
  const params = buildPaginationParams(options);
  const items = await fetchList<Item>(ENDPOINTS.items);
  return sliceForPagination(items, params);
}
```

`fetchPage` reads a single page. Use it only where the endpoint is known to apply `page` and `limit`: some ignore both without an error and answer with everything.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.

---

Thank you for contributing! Your AI-assisted improvements make this project better for everyone. 🚀
