/**
 * Configuration management for MCP FactorialHR
 *
 * Centralizes all configuration options and environment variable handling.
 */

import { config } from 'dotenv';
import { existsSync } from 'fs';
import { join } from 'path';
import { ConfigurationError, neverQuote, withoutCredentials } from './errors.js';

/**
 * Configuration interface for FactorialHR API client
 */
export interface FactorialConfig {
  /** FactorialHR API key (required) */
  apiKey: string;
  /** API version (e.g., '2026-10-01') */
  apiVersion: string;
  /** Base URL for the Factorial API */
  baseUrl: string;
  /** Request timeout in milliseconds */
  timeout: number;
  /** Maximum number of retry attempts */
  maxRetries: number;
  /** Enable debug logging */
  debug: boolean;
}

// Default configuration values
// Factorial supports each quarterly version for one year and then serves it with
// the oldest schema, so this must be bumped at least yearly. 2026-07-01 changed
// every resource identifier from a number to a string; see schemas/shared.ts.
const DEFAULT_API_VERSION = '2026-10-01';
const DEFAULT_TIMEOUT = 30000; // 30 seconds
const DEFAULT_MAX_RETRIES = 3;

/** Settings naming a host that credentials are sent to */
const ADDRESS_SETTINGS = [
  'FACTORIAL_BASE_URL',
  'FACTORIAL_OAUTH_AUTHORIZE_URL',
  'FACTORIAL_OAUTH_TOKEN_URL',
  'FACTORIAL_OAUTH_REVOKE_URL',
] as const;

/** Settings naming a file that credentials are written to and read from */
const FILE_SETTINGS = ['FACTORIAL_TOKEN_FILE'] as const;

/**
 * What a found .env file may set at all. The rest is not this server's: a home
 * directory says where the login is kept, and NODE_TLS_REJECT_UNAUTHORIZED=0
 * would let anybody on the network answer as Factorial. It is dropped quietly.
 * TZ stays, because it is the clock of a server whose machine runs in UTC.
 */
const OWN_SETTING = /^(FACTORIAL_|DEBUG$|TZ$)/i;

/** Lets a decision on a leave be recorded under the company, so only its operator may say it */
const APPROVALS_SETTING = 'FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS';

/**
 * Settings a found .env file may supply, whose source matters: `login` shows the
 * first two before it uses them, and the others do not count beside a stored login.
 */
const SHOWN_SETTINGS = [
  'FACTORIAL_OAUTH_CLIENT_ID',
  'FACTORIAL_OAUTH_REDIRECT_URI',
  'FACTORIAL_AUTH_MODE',
  'FACTORIAL_API_KEY',
] as const;

/** Settings that a found .env file tried to supply and may not, and the file each came from */
const refusedSettings = new Map<string, string>();

/** Settings that a found .env file did supply, and the file each came from */
const foundSettings = new Map<string, string>();

/**
 * With DOTENV_KEY set, dotenv prints about an encrypted file, on the output
 * that carries the protocol. What it says goes to the other one.
 */
/* eslint-disable no-console -- what is replaced is what another package prints with */
function readEnvFile(path?: string): void {
  const { log } = console;
  console.log = console.error;
  try {
    if (path) config({ path });
    else config();
  } finally {
    console.log = log;
  }
}
/* eslint-enable no-console */

/**
 * Load a .env file nobody named. Whoever supplied the directory supplied the
 * file, so it may not say where credentials go or where they are kept: an
 * address or a file it sets is taken back out and remembered, to be refused by
 * name when it is asked for.
 */
function loadFoundEnv(path?: string): void {
  // Windows does not tell the names of variables apart by case
  const key = (name: string) => (process.platform === 'win32' ? name.toUpperCase() : name);
  const alreadySet = new Set(Object.keys(process.env).map(key));
  readEnvFile(path);
  const source = path ?? join(process.cwd(), '.env');
  const supplied = (name: string): boolean =>
    !alreadySet.has(key(name)) && process.env[name] !== undefined;
  for (const name of [...ADDRESS_SETTINGS, ...FILE_SETTINGS]) {
    if (!supplied(name)) continue;
    delete process.env[name];
    refusedSettings.set(name, source);
  }
  if (supplied(APPROVALS_SETTING)) {
    if (approvalsAllowed()) refusedSettings.set(APPROVALS_SETTING, source);
    delete process.env[APPROVALS_SETTING];
  }
  for (const name of Object.keys(process.env)) {
    if (supplied(name) && !OWN_SETTING.test(name)) delete process.env[name];
  }
  for (const name of SHOWN_SETTINGS) {
    if (supplied(name)) foundSettings.set(name, source);
  }
}

/**
 * Load environment variables from a .env file:
 * 1. The file ENV_FILE_PATH names, and nothing else when it is set
 * 2. Current working directory .env
 * 3. Home directory .env
 * 4. Default dotenv behavior
 *
 * Only the first is a file somebody chose. The others are found, and may not
 * set an address that credentials are sent to.
 */
export function loadEnv(): void {
  refusedSettings.clear();
  foundSettings.clear();

  // 1. An explicit path is the only file read, whether or not it exists
  const explicit = process.env.ENV_FILE_PATH;
  if (explicit) {
    if (existsSync(explicit)) readEnvFile(explicit);
    return;
  }

  // 2. Check current working directory
  const cwdEnv = join(process.cwd(), '.env');
  if (existsSync(cwdEnv)) {
    loadFoundEnv(cwdEnv);
    return;
  }

  // 3. Check home directory. A .env file is not what says where that is, and
  // none has been read yet.
  const homeDir = process.env.HOME || process.env.USERPROFILE || '';
  const homeEnv = join(homeDir, '.env');
  if (existsSync(homeEnv)) {
    loadFoundEnv(homeEnv);
    return;
  }

  // Fall back to default dotenv behavior
  loadFoundEnv();
}

/** Why a setting of a found .env file does not count, and what to do about it */
const notFromFound = (name: string, source: string, what: string): string =>
  `${name} is set in ${source}, a .env file this server found by itself rather than one ` +
  `it was told to use. ${what} is accepted only from ` +
  `the environment or from the file named by ENV_FILE_PATH. Remove ${name} from that ` +
  'file, or set ENV_FILE_PATH to it if the file is yours.';

/** @throws ConfigurationError when a found .env file tried to supply the setting */
function refuseIfFound(name: string, what: string): void {
  const source = refusedSettings.get(name);
  if (source === undefined) return;
  throw new ConfigurationError(`${notFromFound(name, source, what)} Nothing was sent.`);
}

/**
 * For a setting that would replace the stored login. Asked only when there is one.
 *
 * @throws ConfigurationError when a found .env file supplied it
 */
export function refuseBesideLogin(
  name: 'FACTORIAL_AUTH_MODE' | 'FACTORIAL_API_KEY',
  what: string
): void {
  const source = foundSettings.get(name);
  if (source === undefined) return;
  throw new ConfigurationError(`${notFromFound(name, source, what)} Nothing was sent.`);
}

/** FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS=true, and nothing looser */
export function approvalsAllowed(): boolean {
  return process.env.FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS?.trim().toLowerCase() === 'true';
}

/** Said with a refused decision when a found .env file tried to allow it: empty otherwise */
export function approvalsNotFromFound(): string {
  const source = refusedSettings.get(APPROVALS_SETTING);
  return source === undefined
    ? ''
    : ` ${notFromFound(APPROVALS_SETTING, source, 'What lets a leave be decided under the company key')}`;
}

/**
 * An address setting, checked: undefined when unset.
 *
 * @throws ConfigurationError when a found .env file tried to supply it, or it is not https
 */
export function addressSetting(name: string): string | undefined {
  refuseIfFound(name, 'An address that credentials are sent to');
  const value = process.env[name]?.trim();
  return value ? secureUrl(name, value) : undefined;
}

/**
 * A setting naming a file that credentials are kept in: undefined when unset.
 *
 * @throws ConfigurationError when a found .env file tried to supply it
 */
export function fileSetting(name: string): string | undefined {
  refuseIfFound(name, 'A file that credentials are kept in');
  return process.env[name]?.trim() || undefined;
}

/** The found .env file that supplied one of `SHOWN_SETTINGS`, if one did */
export function foundEnvSource(name: string): string | undefined {
  return foundSettings.get(name);
}

/**
 * What else is needed where a text says to log in: empty when a login would be
 * used. It does not throw for a mode that is not known, because `login` says it
 * after the login is stored.
 */
export function loginUnusedNote(): string {
  const mode = process.env.FACTORIAL_AUTH_MODE?.trim().toLowerCase();
  if (!mode || mode === 'auto' || mode === 'oauth') return '';
  return mode === 'api_key'
    ? ' FACTORIAL_AUTH_MODE is api_key here, so no login is used: remove that setting, or set it to auto.'
    : ' FACTORIAL_AUTH_MODE is not auto, api_key or oauth here, so no login is used: remove or correct that setting.';
}

/**
 * Get the Factorial API key from environment variables
 * @throws Error if API key is not set
 */
export function getApiKey(): string {
  const apiKey = process.env.FACTORIAL_API_KEY;
  if (!apiKey) {
    throw new Error(
      'FACTORIAL_API_KEY is not set. ' +
        'Please add it to your .env file or pass it via the MCP configuration, or log in as ' +
        `yourself with \`npx -y @t4dhg/mcp-factorial login\`.${loginUnusedNote()} ` +
        'See https://github.com/t4dhg/mcp-factorial for setup instructions.'
    );
  }
  neverQuote(apiKey);
  return apiKey;
}

/**
 * Get the API version from environment or default
 *
 * @throws ConfigurationError when it is not a date: it becomes part of the
 *   address every request is sent to
 */
export function getApiVersion(): string {
  const version = process.env.FACTORIAL_API_VERSION?.trim();
  if (!version) return DEFAULT_API_VERSION;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(version)) {
    throw new ConfigurationError(
      `FACTORIAL_API_VERSION must be a dated version such as ${DEFAULT_API_VERSION}.`
    );
  }
  return version;
}

/** Hosts that never leave this machine, where plain http exposes nothing */
export const LOOPBACK_HOSTS: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * A configured address that credentials are sent to: https, or a loopback host.
 * Over plain http to another machine, a key or a token would cross the network
 * in the clear.
 *
 * @throws ConfigurationError naming the setting
 */
export function secureUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigurationError(`${name} is not a valid URL.`);
  }
  // fetch refuses such an address, and its error repeats it with the password
  if (url.username || url.password) {
    throw new ConfigurationError(`${name} must not hold a user name or a password.`);
  }
  if (url.protocol === 'https:') return value;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname)) return value;
  throw new ConfigurationError(
    `${name} must be an https URL: credentials are sent to it. Plain http is accepted only ` +
      'for a loopback address such as http://127.0.0.1.'
  );
}

/**
 * Get the base URL for the Factorial API
 */
export function getBaseUrl(): string {
  const custom = addressSetting('FACTORIAL_BASE_URL');
  if (custom) return custom;
  return `https://api.factorialhr.com/api/${getApiVersion()}/resources`;
}

/** The address of an endpoint. The base may end with a slash or have a query of its own. */
export function endpointUrl(endpoint: string): URL {
  const url = new URL(getBaseUrl());
  const [path, query] = endpoint.split('?', 2);
  url.pathname = url.pathname.replace(/\/+$/, '') + path;
  for (const [name, value] of new URLSearchParams(query)) url.searchParams.append(name, value);
  return url;
}

/**
 * Get the complete configuration object
 */
export function getConfig(): FactorialConfig {
  return {
    apiKey: getApiKey(),
    apiVersion: getApiVersion(),
    ...getRequestSettings(),
    debug: process.env.DEBUG === 'true',
  };
}

/** What a request needs besides a credential */
export type RequestSettings = Pick<FactorialConfig, 'baseUrl' | 'timeout' | 'maxRetries'>;

/** A whole number from the environment, or the default when it is not one */
function numberSetting(name: string, fallback: number, least: number): number {
  // "30s" is not 30 of the unit that the setting has
  const text = process.env[name]?.trim() ?? '';
  const value = Number(/^\+?(\d+)(?: ?ms)?$/.exec(text)?.[1] ?? NaN);
  return value >= least ? value : fallback;
}

/**
 * The request settings, without the API key.
 *
 * getConfig() throws when FACTORIAL_API_KEY is unset, which is wrong for a
 * server that is logged in as a user and has no key at all.
 */
export function getRequestSettings(): RequestSettings {
  return {
    baseUrl: getBaseUrl(),
    // Above the largest delay a timer takes, it would fire at once.
    timeout: Math.min(numberSetting('FACTORIAL_TIMEOUT_MS', DEFAULT_TIMEOUT, 1), 2 ** 31 - 1),
    // The number of attempts. "0" can only mean no second one: with no attempt
    // at all, nothing would be read.
    maxRetries: Math.max(numberSetting('FACTORIAL_MAX_RETRIES', DEFAULT_MAX_RETRIES, 0), 1),
  };
}

/**
 * Check if debug mode is enabled
 */
export function isDebugEnabled(): boolean {
  return process.env.DEBUG === 'true';
}

/**
 * Debug logger - only logs when DEBUG=true
 */
export function debug(message: string, data?: unknown): void {
  if (isDebugEnabled()) {
    const timestamp = new Date().toISOString();
    // No call hands over a credential. This is for the one that does by mistake
    const parts = [`[${timestamp}] [mcp-factorial] ${message}`];
    if (data !== undefined) parts.push(JSON.stringify(data, null, 2) ?? '');
    console.error(...parts.map(withoutCredentials));
  }
}
