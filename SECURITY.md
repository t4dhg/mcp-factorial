# Security Policy

## Supported versions

Security fixes are released for the latest published version of `@t4dhg/mcp-factorial`. Older versions are not patched; please upgrade before reporting.

## Reporting a vulnerability

Please report vulnerabilities privately through [GitHub Security Advisories](https://github.com/t4dhg/mcp-factorial/security/advisories/new). That opens a private thread and lets the fix and the advisory be published together.

If you cannot use GitHub Security Advisories, open a regular issue that says only that you have a security report and asks for a private channel. Do not include details in a public issue.

Useful things to include:

- The affected file and line, and the version or commit you looked at
- What an attacker can do, and what they need in order to do it
- A minimal reproduction, if you have one

What to expect:

- Acknowledgement within a few days
- An assessment of the report, including where we disagree and why
- Coordination with you on disclosure timing, and credit by name in the advisory and changelog unless you prefer otherwise

## Scope

This project is an MCP server that talks to the FactorialHR API on behalf of whoever runs it. The following are in scope:

- Operations that change or delete Factorial data without the confirmation the tool schema advertises
- Anything that causes the server to read or write files outside a path the caller asked for
- Leaking API keys, OAuth tokens, or employee data into logs, error messages, or tool responses
- Flaws in the OAuth2 token handling used for the user login and for document downloads, including the login's redirect page

Out of scope:

- Vulnerabilities in the FactorialHR API itself. Report those to Factorial.
- The server acting on instructions from whoever controls the MCP client. The client is trusted by design; run this server only with a client and a Factorial API key you control.
- The in-memory audit log not being durable. This is documented behaviour, not a defect. See [Audit Logging](README.md#audit-logging).

## Operational notes

- The API key grants whatever the Factorial API grants it. Scope it to the least you need, keep it in `.env` or your MCP client's `env` block, and never commit it.
- Settings are read from the file named by `ENV_FILE_PATH`, or else from a `.env` file found in the directory the server is started in or in the home directory. A found file may supply the API key and other `FACTORIAL_*` settings, `DEBUG` and `TZ`, and nothing else of the environment, but not an address that credentials are sent to (`FACTORIAL_BASE_URL` and the `FACTORIAL_OAUTH_*_URL` settings) or the place the login is kept (`FACTORIAL_TOKEN_FILE`): those are accepted only from the environment or from the file `ENV_FILE_PATH` names. Nor may it allow approvals under the company key (`FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS`). While a login is stored, it may not have that login ignored (`FACTORIAL_AUTH_MODE=api_key`), and with an API key that it brings (`FACTORIAL_API_KEY`) nothing is read or written, because the key can be of another company than the one that the login writes to, unless the environment or the file that `ENV_FILE_PATH` names sets `FACTORIAL_AUTH_MODE=api_key`. Without a login a found file can still say who the caller is (`FACTORIAL_EMPLOYEE_ID`) and bring the key itself, which can be the key of another company, whose account then gives the answers and gets the writes: start the server in a folder whose `.env` you wrote, or name the file with `ENV_FILE_PATH`. A stored login is used only with the hosts it was issued for, and `login` asks before using a login page, a token endpoint or an API on a host other than Factorial's own, or a redirect address that a found file supplied.
- A key, a token and the body of a request are never sent on to another host by a redirect. A redirect is followed on the same scheme, host and port only, and by a write only when it keeps the method and the body.
- The login file is trusted exactly as the tokens in it are. Anyone who can change it can already read the tokens, so the employee it names is not checked again against Factorial.
- Write operations are real and, for deletes, irreversible. Confirmation gating reduces accidents; it is not an authorization boundary.
