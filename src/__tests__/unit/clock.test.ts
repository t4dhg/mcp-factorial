/** What is kept for a time does not outlive it when the clock of the computer is set back */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheManager } from '../../cache.js';
import { isOver } from '../../clock.js';
import { confirmationManager } from '../../confirmation.js';

const NOW = Date.UTC(2026, 2, 2, 12);
const HOUR = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('isOver', () => {
  it.each([
    ['at once', 0, false],
    ['at the end', 1000, false],
    ['after it', 1001, true],
    ['after a correction of a few seconds', -5_000, false],
    ['after the clock was set back', -HOUR, true],
  ])('%s', (_when, passed, over) => {
    vi.setSystemTime(NOW + passed);
    expect(isOver(NOW, 1000)).toBe(over);
  });
});

describe('when the clock is set back by an hour', () => {
  it('reads again what was kept', () => {
    const cache = new CacheManager();
    cache.set('kept', 'old', 60_000);
    vi.setSystemTime(NOW - HOUR);
    expect(cache.get('kept')).toBeUndefined();
    cache.destroy();
  });

  it('forgets it without being asked', async () => {
    const cache = new CacheManager();
    cache.set('kept', 'old', 10 * HOUR);
    vi.setSystemTime(NOW - HOUR);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(cache.stats().size).toBe(0);
    cache.destroy();
  });

  it('no longer takes the token of a preview', () => {
    const token = confirmationManager.createConfirmation(
      'delete_team',
      { id: 1 },
      { operation: 'delete', entityType: 'team', entityId: 1, warnings: [] }
    );
    expect(confirmationManager.isValid(token)).toBe(true);
    vi.setSystemTime(NOW - HOUR);
    expect(() => confirmationManager.confirm(token)).toThrow(/expired/i);
  });
});
