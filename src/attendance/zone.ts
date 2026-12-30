/**
 * What time it is for the person whose attendance is read or written.
 *
 * Factorial gives a time zone to each location and to nothing else about a
 * company or a person, and the computer this server runs on can be in another
 * one: a container is usually in UTC.
 * Whether a day has started, and whether a declared moment has passed, is
 * decided in the zone of the person's own location.
 */

import { getEmployee } from '../api/employees.js';
import { cache, CACHE_TTL } from '../cache.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { fetchOne } from '../http-client.js';
import type { Location } from '../schemas.js';
import { formatLocalIso } from '../api/attendance.js';
import { debug } from '../config.js';
import { type Id, toId, validateId } from '../utils.js';

export interface LocalClock {
  /** YYYY-MM-DD */
  today: string;
  /** HH:MM */
  time: string;
  /** Whose clock it is, for a message */
  zone: string;
  /** True when the zone of the location is not known and this is the computer's */
  fallback: boolean;
}

/** For all of it: a write waits for this answer, and there is a fallback */
const ZONE_TIMEOUT_MS = 5000;
/** How long a location without a usable zone is not asked for again */
const NO_ZONE_TTL_MS = 5 * 60 * 1000;
const NO_ZONE = '';

/** The IANA zone of the employee's location; undefined when it cannot be told */
async function zoneOf(employeeId: Id): Promise<string | undefined> {
  let keep = (_zone: string, _ttl: number): void => {};
  try {
    const { location_id } = await getEmployee(employeeId);
    if (!location_id) return undefined;
    // Under `locations`, so that a change of a location clears it
    const key = `locations:zone:${location_id}`;
    const known = cache.get<string>(key);
    if (known !== undefined) return known || undefined;
    const { generation } = cache;
    keep = (zone, ttl) => {
      // As `cached()` does: not what another login read, or what a write overtook
      cache.checkReader();
      if (cache.generation === generation) cache.set(key, zone, ttl);
    };
    const { timezone } = await fetchOne<Location>(
      endpointWithId(ENDPOINTS.locations, validateId(toId(location_id), 'location')),
      { timeout: ZONE_TIMEOUT_MS, noRetry: true }
    );
    if (timezone) {
      // Throws a RangeError for a name that is not a zone
      new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
      keep(timezone, CACHE_TTL.locations);
      return timezone;
    }
  } catch (error) {
    // The caller still gets an answer, which names the clock it used.
    debug('The time zone of the location could not be read', {
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
  keep(NO_ZONE, NO_ZONE_TTL_MS);
  return undefined;
}

/** The date and time at the employee's location, or else on this computer */
export async function clockOf(employeeId: Id, now: Date = new Date()): Promise<LocalClock> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), ZONE_TIMEOUT_MS);
  });
  const zone = await Promise.race([zoneOf(employeeId), limit]);
  clearTimeout(timer);
  if (zone === undefined) {
    const local = formatLocalIso(now);
    return {
      today: local.slice(0, 10),
      time: local.slice(11, 16),
      zone: `the zone of the machine running the server (UTC${local.slice(19)})`,
      fallback: true,
    };
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return {
    today: `${part('year')}-${part('month')}-${part('day')}`,
    time: `${part('hour')}:${part('minute')}`,
    zone: `${zone}, the zone of the person's location`,
    fallback: false,
  };
}
