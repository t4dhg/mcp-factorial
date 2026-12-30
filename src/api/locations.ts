/**
 * Location API endpoints
 */

import { fetchList, fetchOne, postOne, patchOne, deleteOne } from '../http-client.js';
import { cache, cached, CACHE_TTL, CacheManager } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type { Location, CreateLocationInput, UpdateLocationInput } from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { validateId, type Id } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { getCompanyId } from './company.js';

/** A location as Factorial takes it: it answers `address_line_1` and asks for `address_line_one` */
function locationBody({ address_line_1, address_line_2, ...location }: UpdateLocationInput) {
  return { ...location, address_line_one: address_line_1, address_line_two: address_line_2 };
}

/**
 * List all locations
 */
export async function listLocations(
  options?: PaginationInput
): Promise<PaginatedResponse<Location>> {
  const params = buildPaginationParams(options);
  const cacheKey = CacheManager.key('locations', options);

  const locations = await cached(
    cacheKey,
    () => fetchList<Location>(ENDPOINTS.locations),
    CACHE_TTL.locations
  );

  return sliceForPagination(locations, params);
}

/**
 * Get a specific location by ID
 */
export async function getLocation(id: Id, options?: { fresh?: boolean }): Promise<Location> {
  validateId(id, 'location');
  if (options?.fresh) cache.invalidate(`location:${id}`);

  return cached(
    `location:${id}`,
    () => fetchOne<Location>(endpointWithId(ENDPOINTS.locations, id)),
    CACHE_TTL.locations
  );
}

/**
 * Create a new location
 */
export async function createLocation(input: CreateLocationInput): Promise<Location> {
  return auditedOperation(AuditAction.CREATE, 'location', undefined, async () => {
    const location = await postOne<Location>(ENDPOINTS.locations, {
      ...locationBody(input),
      company_id: await getCompanyId(),
    });
    cache.invalidatePrefix('locations');
    return location;
  });
}

/**
 * Update an existing location
 */
export async function updateLocation(id: Id, input: UpdateLocationInput): Promise<Location> {
  validateId(id, 'location');

  return auditedOperation(AuditAction.UPDATE, 'location', id, async () => {
    const location = await patchOne<Location>(
      endpointWithId(ENDPOINTS.locations, id),
      locationBody(input)
    );
    cache.invalidate(`location:${id}`);
    cache.invalidatePrefix('locations');
    return location;
  });
}

/**
 * Delete a location
 */
export async function deleteLocation(id: Id): Promise<void> {
  validateId(id, 'location');

  return auditedOperation(AuditAction.DELETE, 'location', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.locations, id));
    cache.invalidate(`location:${id}`);
    cache.invalidatePrefix('locations');
    // Its work areas may be gone with it
    cache.invalidatePrefix('work_area');
  });
}
