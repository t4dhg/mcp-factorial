/**
 * Simple in-memory TTL cache for MCP FactorialHR
 *
 * Reduces API calls by caching frequently accessed data.
 */

import { callLogin } from './auth/attribution.js';
import { readerKey } from './auth/mode.js';
import { isOver } from './clock.js';
import { debug } from './config.js';
import { WriteOutcomeUnknownError } from './errors.js';

/**
 * Cache entry with data and expiration
 */
interface CacheEntry<T> {
  data: T;
  at: number;
  ttlMs: number;
}

/**
 * TTL values for different resource types (in milliseconds)
 */
export const CACHE_TTL = {
  employees: 5 * 60 * 1000, // 5 minutes
  teams: 10 * 60 * 1000, // 10 minutes
  locations: 15 * 60 * 1000, // 15 minutes
  contracts: 3 * 60 * 1000, // 3 minutes
  leaves: 2 * 60 * 1000, // 2 minutes
  shifts: 1 * 60 * 1000, // 1 minute
  default: 5 * 60 * 1000, // 5 minutes default
} as const;

/**
 * Resource types for TTL lookup
 */
export type ResourceType = keyof typeof CACHE_TTL;

/**
 * Simple TTL-based cache manager
 */
export class CacheManager {
  private cache = new Map<string, CacheEntry<unknown>>();
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;
  /** Grows each time something is invalidated, so a read that began before is not kept */
  generation = 0;
  private reader: string | undefined;

  constructor() {
    // Run cleanup every minute
    this.cleanupInterval = setInterval(() => this.cleanup(), 60000);
    // Else it alone would keep the server running after its client has gone
    this.cleanupInterval.unref();
  }

  /**
   * Generate a cache key from resource type and parameters
   */
  static key(resource: string, params?: object): string {
    if (!params || Object.keys(params).length === 0) {
      return resource;
    }
    // Sort params for consistent key generation
    const record = params as Record<string, unknown>;
    const sortedParams = Object.keys(record)
      .sort()
      .filter(k => record[k] !== undefined)
      .map(k => `${k}=${JSON.stringify(record[k])}`)
      .join('&');
    return `${resource}:${sortedParams}`;
  }

  /** Forget everything when the reads are made with another login than before */
  checkReader(): void {
    const reader = readerKey();
    if (this.reader !== undefined && this.reader !== reader) this.clear();
    this.reader = reader;
  }

  /**
   * Get a value from the cache
   * @returns The cached value or undefined if not found/expired
   */
  get<T>(key: string): T | undefined {
    this.checkReader();
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }

    if (isOver(entry.at, entry.ttlMs)) {
      this.cache.delete(key);
      debug(`Cache miss (expired): ${key}`);
      return undefined;
    }

    debug(`Cache hit: ${key}`);
    return entry.data as T;
  }

  /**
   * Set a value in the cache
   * @param key - Cache key
   * @param data - Data to cache
   * @param ttlMs - Time to live in milliseconds
   */
  set<T>(key: string, data: T, ttlMs: number = CACHE_TTL.default): void {
    this.checkReader();
    this.cache.set(key, {
      data,
      at: Date.now(),
      ttlMs,
    });
    debug(`Cache set: ${key} (TTL: ${ttlMs}ms)`);
  }

  /**
   * Invalidate a specific cache entry
   */
  invalidate(key: string): boolean {
    this.generation++;
    const deleted = this.cache.delete(key);
    if (deleted) {
      debug(`Cache invalidated: ${key}`);
    }
    return deleted;
  }

  /**
   * Invalidate all cache entries matching a prefix
   */
  invalidatePrefix(prefix: string): number {
    this.generation++;
    let count = 0;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        count++;
      }
    }
    if (count > 0) {
      debug(`Cache invalidated ${count} entries with prefix: ${prefix}`);
    }
    return count;
  }

  /**
   * Clear all cache entries
   */
  clear(): void {
    this.generation++;
    const size = this.cache.size;
    this.cache.clear();
    debug(`Cache cleared (${size} entries)`);
  }

  /**
   * Get cache statistics
   */
  stats(): { size: number; keys: string[] } {
    return {
      size: this.cache.size,
      keys: Array.from(this.cache.keys()),
    };
  }

  /**
   * Remove expired entries
   */
  private cleanup(): void {
    let removed = 0;
    for (const [key, entry] of this.cache.entries()) {
      if (isOver(entry.at, entry.ttlMs)) {
        this.cache.delete(key);
        removed++;
      }
    }
    if (removed > 0) {
      debug(`Cache cleanup: removed ${removed} expired entries`);
    }
  }

  /**
   * Stop the cleanup interval (for testing/cleanup)
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
  }
}

/**
 * Global cache instance
 */
export const cache = new CacheManager();

/**
 * The error of a write whose result is not known. It asks for the record to be
 * read again, so nothing read before the write may answer that.
 */
export function unknownOutcome(cause: Error): WriteOutcomeUnknownError {
  cache.clear();
  return new WriteOutcomeUnknownError(cause);
}

/** The reads that are under way, so that several who ask at the same moment share one */
const beingRead = new Map<string, Promise<unknown>>();

/**
 * Helper to get cached data or fetch it
 * @param key - Cache key
 * @param fetcher - Function to fetch data if not cached
 * @param ttlMs - Time to live in milliseconds
 * @param shared - Whether others may wait for this read. Not when it can fail
 *   for a reason that is not theirs.
 */
export async function cached<T>(
  key: string,
  fetcher: () => Promise<T>,
  ttlMs: number = CACHE_TTL.default,
  shared = true
): Promise<T> {
  const cachedValue = cache.get<T>(key);
  if (cachedValue !== undefined) {
    return cachedValue;
  }
  if (!shared) return readAndKeep(key, fetcher, ttlMs);

  // Not with who asks after a write, or in a call that began with another login
  const of = `${cache.generation} ${callLogin()} ${key}`;
  let reading = beingRead.get(of) as Promise<T> | undefined;
  if (!reading) {
    reading = readAndKeep(key, fetcher, ttlMs).finally(() => beingRead.delete(of));
    beingRead.set(of, reading);
  }
  return reading;
}

async function readAndKeep<T>(key: string, fetcher: () => Promise<T>, ttlMs: number): Promise<T> {
  const { generation } = cache;
  const data = await fetcher();
  cache.checkReader();
  // A write finished meanwhile, or the login changed: this answer may be from before
  if (cache.generation === generation) cache.set(key, data, ttlMs);
  return data;
}

/**
 * Get the TTL for a resource type
 */
export function getTTL(resourceType: ResourceType): number {
  return CACHE_TTL[resourceType] ?? CACHE_TTL.default;
}
