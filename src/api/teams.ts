/**
 * Team API endpoints
 */

import { fetchList, fetchOne, postOne, patchOne, deleteOne } from '../http-client.js';
import { cache, cached, CACHE_TTL, CacheManager } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type { Team, CreateTeamInput, UpdateTeamInput } from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { validateId, type Id } from '../utils.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { withField } from './filtered-list.js';

/**
 * List the teams, or only those that an employee is in. `membersUnknown` holds
 * the teams that came without a list of members: those of the page, or, for one
 * employee, all of them, because any could be a team of that person
 */
export async function listTeams(
  options?: PaginationInput & { employee_id?: Id }
): Promise<PaginatedResponse<Team> & { membersUnknown: Team['id'][] }> {
  const { employee_id, ...paging } = options ?? {};
  if (employee_id !== undefined) validateId(employee_id, 'employee');
  const params = buildPaginationParams(paging);
  const cacheKey = CacheManager.key('teams', paging);

  const teams = await cached(cacheKey, () => fetchList<Team>(ENDPOINTS.teams), CACHE_TTL.teams);

  const withoutMembers = (some: Team[]) =>
    some.filter(team => !Array.isArray(team.employee_ids)).map(team => team.id);

  if (employee_id === undefined) {
    const page = sliceForPagination(teams, params);
    return { ...page, membersUnknown: withoutMembers(page.data) };
  }
  const members = withField(teams, 'employee_ids').filter(team =>
    team.employee_ids?.some(id => String(id) === String(employee_id))
  );
  return {
    ...sliceForPagination(members, params),
    membersUnknown: withoutMembers(teams),
  };
}

/**
 * Get a specific team by ID
 */
export async function getTeam(id: Id, options?: { fresh?: boolean }): Promise<Team> {
  validateId(id, 'team');
  if (options?.fresh) cache.invalidate(`team:${id}`);

  return cached(
    `team:${id}`,
    () => fetchOne<Team>(endpointWithId(ENDPOINTS.teams, id)),
    CACHE_TTL.teams
  );
}

/**
 * Create a new team
 */
export async function createTeam(input: CreateTeamInput): Promise<Team> {
  return auditedOperation(AuditAction.CREATE, 'team', undefined, async () => {
    const team = await postOne<Team>(ENDPOINTS.teams, input);
    cache.invalidatePrefix('teams');
    return team;
  });
}

/**
 * Update an existing team
 */
export async function updateTeam(id: Id, input: UpdateTeamInput): Promise<Team> {
  validateId(id, 'team');

  return auditedOperation(AuditAction.UPDATE, 'team', id, async () => {
    const team = await patchOne<Team>(endpointWithId(ENDPOINTS.teams, id), input);
    cache.invalidate(`team:${id}`);
    cache.invalidatePrefix('teams');
    return team;
  });
}

/**
 * Delete a team
 */
export async function deleteTeam(id: Id): Promise<void> {
  validateId(id, 'team');

  return auditedOperation(AuditAction.DELETE, 'team', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.teams, id));
    cache.invalidate(`team:${id}`);
    cache.invalidatePrefix('teams');
  });
}
