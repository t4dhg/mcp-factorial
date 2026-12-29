/**
 * Work Areas API endpoints
 */

import { withField } from './filtered-list.js';
import { fetchList, fetchOne, postOne, patchOne, postAction } from '../http-client.js';
import { cache, cached, CACHE_TTL, CacheManager } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type { WorkArea, CreateWorkAreaInput, UpdateWorkAreaInput } from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { validateId } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';

/**
 * List work areas, all or those of one location. Factorial has no filter for
 * the location, so it is applied to the whole list, before the paging.
 */
export async function listWorkAreas(
  options?: PaginationInput & { location_id?: number }
): Promise<PaginatedResponse<WorkArea>> {
  const params = buildPaginationParams(options);
  const workAreas = await cached(
    CacheManager.key('work_areas'),
    () => fetchList<WorkArea>(ENDPOINTS.workAreas),
    CACHE_TTL.locations
  );
  const asked = options?.location_id;
  return sliceForPagination(
    asked === undefined
      ? workAreas
      : withField(workAreas, 'location_id').filter(
          area => String(area.location_id) === String(asked)
        ),
    params
  );
}

/**
 * Get a specific work area by ID
 */
export async function getWorkArea(id: number, options?: { fresh?: boolean }): Promise<WorkArea> {
  validateId(id, 'work area');
  if (options?.fresh) cache.invalidate(`work_area:${id}`);
  return cached(
    `work_area:${id}`,
    () => fetchOne<WorkArea>(endpointWithId(ENDPOINTS.workAreas, id)),
    CACHE_TTL.locations
  );
}

/**
 * Create a work area
 */
export async function createWorkArea(input: CreateWorkAreaInput): Promise<WorkArea> {
  return auditedOperation(AuditAction.CREATE, 'work_area', undefined, async () => {
    const workArea = await postOne<WorkArea>(ENDPOINTS.workAreas, input);
    cache.invalidatePrefix('work_areas');
    return workArea;
  });
}

/**
 * Update a work area
 */
export async function updateWorkArea(id: number, input: UpdateWorkAreaInput): Promise<WorkArea> {
  validateId(id, 'work area');

  return auditedOperation(AuditAction.UPDATE, 'work_area', id, async () => {
    const workArea = await patchOne<WorkArea>(endpointWithId(ENDPOINTS.workAreas, id), input);
    cache.invalidate(`work_area:${id}`);
    cache.invalidatePrefix('work_areas');
    return workArea;
  });
}

/** The answer to an archiving has to show it */
const unlessState = (id: number, archived: boolean) => (answer: unknown) => {
  const area = answer as WorkArea | null | undefined;
  // Factorial may leave archived_at out of an active work area
  const shown = String(area?.id) === String(id) && Boolean(area?.archived_at) === archived;
  return (
    !shown &&
    `Factorial's answer does not show that work area ${id} is ${archived ? 'archived' : 'unarchived'}.`
  );
};

/**
 * Archive a work area
 */
export async function archiveWorkArea(id: number): Promise<WorkArea> {
  validateId(id, 'work area');

  return auditedOperation(AuditAction.ARCHIVE, 'work_area', id, async () => {
    const workArea = await postAction<WorkArea>(
      ENDPOINTS.workAreaArchive,
      { id: String(id) },
      { doubt: unlessState(id, true) }
    );
    cache.invalidate(`work_area:${id}`);
    cache.invalidatePrefix('work_areas');
    return workArea;
  });
}

/**
 * Unarchive a work area
 */
export async function unarchiveWorkArea(id: number): Promise<WorkArea> {
  validateId(id, 'work area');

  return auditedOperation(AuditAction.UNARCHIVE, 'work_area', id, async () => {
    const workArea = await postAction<WorkArea>(
      ENDPOINTS.workAreaUnarchive,
      { id: String(id) },
      { doubt: unlessState(id, false) }
    );
    cache.invalidate(`work_area:${id}`);
    cache.invalidatePrefix('work_areas');
    return workArea;
  });
}
