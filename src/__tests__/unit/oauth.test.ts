/**
 * Tests for OAuth2 token management
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeStoredLogin } from '../../auth/token-store.js';
import {
  isOAuth2Configured,
  getOAuth2Config,
  getOAuth2AccessToken,
  clearOAuth2Cache,
  getOAuth2Status,
} from '../../oauth.js';

describe('OAuth2 Module', () => {
  // Store original env
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Clear any cached tokens between tests
    clearOAuth2Cache();
    // Reset environment
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    // Restore original env
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  describe('isOAuth2Configured', () => {
    it('should return false when no OAuth2 credentials are set', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', '');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      expect(isOAuth2Configured()).toBe(false);
    });

    it('should return false when only client_id is set', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      expect(isOAuth2Configured()).toBe(false);
    });

    it('should return false when only client_id and client_secret are set', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      expect(isOAuth2Configured()).toBe(false);
    });

    it('should return true when all OAuth2 credentials are set', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      expect(isOAuth2Configured()).toBe(true);
    });
  });

  describe('getOAuth2Config', () => {
    it('should throw error when OAuth2 is not configured', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', '');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      expect(() => getOAuth2Config()).toThrow('OAuth2 credentials not configured');
    });

    it('should return config when all credentials are set', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      const config = getOAuth2Config();

      expect(config.clientId).toBe('test-client-id');
      expect(config.clientSecret).toBe('test-client-secret');
      expect(config.refreshToken).toBe('test-refresh-token');
    });
  });

  describe('getOAuth2Status', () => {
    it('should return not configured status when credentials are missing', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', '');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      const status = getOAuth2Status();

      expect(status.configured).toBe(false);
      expect(status.hasToken).toBe(false);
      expect(status.tokenExpiresAt).toBeNull();
      expect(status.tokenValid).toBe(false);
    });

    it('should return configured status when credentials are set but no token yet', () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      const status = getOAuth2Status();

      expect(status.configured).toBe(true);
      expect(status.hasToken).toBe(false);
      expect(status.tokenExpiresAt).toBeNull();
      expect(status.tokenValid).toBe(false);
    });
  });

  describe('getOAuth2AccessToken', () => {
    it('should throw error when OAuth2 is not configured', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', '');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');

      await expect(getOAuth2AccessToken()).rejects.toThrow('OAuth2 credentials not configured');
    });

    it('should fetch and return access token when credentials are valid', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      // Mock fetch
      const mockResponse = {
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 7200,
        refresh_token: 'new-refresh-token',
        scope: 'read write',
        created_at: Math.floor(Date.now() / 1000),
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve(mockResponse),
        })
      );

      const token = await getOAuth2AccessToken();

      expect(token).toBe('mock-access-token');
      expect(fetch).toHaveBeenCalledWith(
        'https://api.factorialhr.com/oauth/token',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            'Content-Type': 'application/x-www-form-urlencoded',
          }),
        })
      );
    });

    it('should return cached token on subsequent calls', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      const mockResponse = {
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 7200,
        refresh_token: 'new-refresh-token',
        scope: 'read write',
        created_at: Math.floor(Date.now() / 1000),
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      vi.stubGlobal('fetch', mockFetch);

      // First call
      await getOAuth2AccessToken();
      // Second call should use cache
      await getOAuth2AccessToken();

      // Fetch should only be called once
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('should handle refresh token expiry error', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'expired-refresh-token');

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: 'The refresh token has expired',
              })
            ),
        })
      );

      await expect(getOAuth2AccessToken()).rejects.toThrow('OAuth2 refresh token has expired');
      await expect(getOAuth2AccessToken()).rejects.not.toThrow('FACTORIAL_AUTH_MODE');
      vi.stubEnv('FACTORIAL_AUTH_MODE', 'api_key');
      await expect(getOAuth2AccessToken()).rejects.toThrow('FACTORIAL_AUTH_MODE is api_key here');
    });

    it('should handle generic OAuth2 error', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 401,
          text: () =>
            Promise.resolve(
              JSON.stringify({
                error: 'invalid_client',
                error_description: 'Client credentials are invalid',
              })
            ),
        })
      );

      await expect(getOAuth2AccessToken()).rejects.toThrow(
        'OAuth2 error: Client credentials are invalid'
      );
    });

    it('keeps a long reason short', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');
      const body = { error: 'invalid_scope', error_description: 'x'.repeat(5000) };
      vi.stubGlobal('fetch', () => Promise.resolve(Response.json(body, { status: 400 })));
      const error = (await getOAuth2AccessToken().catch((e: unknown) => e)) as Error;
      expect(error.message).toMatch(/^OAuth2 error: x{500}\.\.\.$/);
    });
  });

  it.each([
    [
      Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }),
      'it could not be reached (ENOTFOUND)',
    ],
    [new DOMException('aborted', 'TimeoutError'), 'it did not answer within 30 seconds'],
  ])('says why no token came: %s', async (error, reason) => {
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
    vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
    vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');
    const fetch = vi.fn(() => Promise.reject(error));
    vi.stubGlobal('fetch', fetch);
    await expect(getOAuth2AccessToken()).rejects.toThrow(
      `Factorial gave no access token: ${reason}. Please try again later.`
    );
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  describe('clearOAuth2Cache', () => {
    it('should clear cached token', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'test-client-id');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'test-client-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'test-refresh-token');

      const mockResponse = {
        access_token: 'mock-access-token',
        token_type: 'Bearer',
        expires_in: 7200,
        refresh_token: 'new-refresh-token',
        scope: 'read write',
        created_at: Math.floor(Date.now() / 1000),
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      });

      vi.stubGlobal('fetch', mockFetch);

      // First call
      await getOAuth2AccessToken();

      // Clear cache
      clearOAuth2Cache();

      // Second call should fetch again
      await getOAuth2AccessToken();

      // Fetch should be called twice
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });
  });
  describe('refresh token rotation', () => {
    it('refreshes with the rotated token, not the one from the environment', async () => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-1');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh-from-env');
      const sent: string[] = [];
      let issued = 0;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: RequestInit) => {
          sent.push(new URLSearchParams(init.body as string).get('refresh_token') ?? '');
          issued += 1;
          return {
            ok: true,
            json: async () => ({
              access_token: `access-${issued}`,
              refresh_token: `refresh-rotated-${issued}`,
              // Already inside the refresh margin, so the next call refreshes again.
              expires_in: 1,
              token_type: 'Bearer',
              scope: 'read',
              created_at: 0,
            }),
          } as Response;
        })
      );

      expect(await getOAuth2AccessToken()).toBe('access-1');
      expect(await getOAuth2AccessToken()).toBe('access-2');
      // Factorial retires a refresh token once it has been used.
      expect(sent).toEqual(['refresh-from-env', 'refresh-rotated-1']);
    });

    const answering = (next: (n: number) => object) => {
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', 'client-1');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', 'placeholder-secret');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', 'refresh-from-env');
      const sent: string[] = [];
      vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(new URLSearchParams(init.body as string).get('refresh_token') ?? '');
        const n = sent.length;
        await new Promise(resolve => setTimeout(resolve, 5));
        return Response.json({ access_token: `access-${n}`, expires_in: 3600, ...next(n) });
      });
      return sent;
    };

    it('spends the refresh token once when two calls need a token at the same moment', async () => {
      const sent = answering(n => ({ refresh_token: `rotated-${n}` }));
      const two = () => Promise.all([getOAuth2AccessToken(), getOAuth2AccessToken()]);
      expect(await two()).toEqual(['access-1', 'access-1']);
      expect(sent).toEqual(['refresh-from-env']);
    });

    it('renews a token that was refused, once for all that were sent with it', async () => {
      const sent = answering(n => ({ refresh_token: `rotated-${n}` }));
      const old = await getOAuth2AccessToken();
      const again = () => getOAuth2AccessToken(undefined, old);
      expect(await Promise.all([again(), again()])).toEqual(['access-2', 'access-2']);
      // One that is told of the refusal later gets the new token
      expect(await again()).toBe('access-2');
      expect(sent).toEqual(['refresh-from-env', 'rotated-1']);
    });

    it('keeps the rotated token when an answer brings no new one', async () => {
      const sent = answering(n => ({
        expires_in: 1,
        ...(n === 1 && { refresh_token: 'rotated-1' }),
      }));
      for (let i = 0; i < 3; i++) await getOAuth2AccessToken();
      expect(sent).toEqual(['refresh-from-env', 'rotated-1', 'rotated-1']);
    });

    it('tries again after a renewal that failed', async () => {
      answering(n => (n === 1 ? { access_token: undefined } : {}));
      await expect(getOAuth2AccessToken()).rejects.toThrow('without a readable access token');
      expect(await getOAuth2AccessToken()).toBe('access-2');
    });
  });

  describe('with a user login', () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'mcp-factorial-oauth-'));
      vi.stubEnv('FACTORIAL_TOKEN_FILE', join(dir, 'login.json'));
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_ID', '');
      vi.stubEnv('FACTORIAL_OAUTH_CLIENT_SECRET', '');
      vi.stubEnv('FACTORIAL_OAUTH_REFRESH_TOKEN', '');
      writeStoredLogin({
        version: 1,
        client_id: 'client-1',
        access_token: 'user-access-token',
        refresh_token: 'user-refresh-token',
        expires_at: Date.now() + 30 * 60 * 1000,
        scope: 'read documents',
        employee_id: '2',
        employee_name: null,
        email: null,
        obtained_at: '2026-01-01T00:00:00.000Z',
      });
    });

    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('counts as configured without the three variables', () => {
      expect(isOAuth2Configured()).toBe(true);
    });

    it('downloads with the login’s token', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      expect(await getOAuth2AccessToken()).toBe('user-access-token');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('is not configured in api_key mode without the three variables', () => {
      vi.stubEnv('FACTORIAL_AUTH_MODE', 'api_key');
      expect(isOAuth2Configured()).toBe(false);
    });
  });
});
