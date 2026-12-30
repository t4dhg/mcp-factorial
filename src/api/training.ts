/**
 * Training API endpoints: Trainings, Sessions, Enrollments
 */

import {
  fetchList,
  fetchOne,
  postOne,
  patchOne,
  postAction,
  deleteOne,
  unlessRemoved,
  listsRecord,
} from '../http-client.js';
import { cache, cached, CACHE_TTL, CacheManager } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type {
  Training,
  TrainingSession,
  TrainingMembership,
  CreateTrainingInput,
  UpdateTrainingInput,
  CreateTrainingSessionInput,
  UpdateTrainingSessionInput,
  EnrollTrainingInput,
} from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { validateId, type Id } from '../utils.js';
import {
  fetchFilteredList,
  NO_OTHER,
  type OtherStatus,
  readFiltered,
  withField,
  withStatus,
} from './filtered-list.js';
import { ENROLLMENT_STATUSES } from '../schemas/training.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';

// ============================================================================
// Training - READ endpoints
// ============================================================================

/**
 * List all trainings
 */
export async function listTrainings(
  options?: PaginationInput
): Promise<PaginatedResponse<Training>> {
  const params = buildPaginationParams(options);
  const trainings = await cached(
    CacheManager.key('trainings', options),
    () => fetchList<Training>(ENDPOINTS.trainings),
    CACHE_TTL.default
  );
  return sliceForPagination(trainings, params);
}

/**
 * Get a specific training by ID
 */
export async function getTraining(id: Id, options?: { fresh?: boolean }): Promise<Training> {
  validateId(id, 'training');
  if (options?.fresh) cache.invalidate(`training:${id}`);
  return cached(
    `training:${id}`,
    () => fetchOne<Training>(endpointWithId(ENDPOINTS.trainings, id)),
    CACHE_TTL.default
  );
}

/**
 * List training sessions
 */
export async function listTrainingSessions(
  trainingId?: Id,
  options?: PaginationInput
): Promise<PaginatedResponse<TrainingSession>> {
  return fetchFilteredList<TrainingSession>(
    ENDPOINTS.trainingSessions,
    [
      {
        resource: 'training',
        id: trainingId,
        param: 'training_ids',
        takes: 'many',
        field: 'training_id',
      },
    ],
    options
  );
}

/**
 * Get a specific training session by ID
 */
export async function getTrainingSession(id: Id): Promise<TrainingSession> {
  validateId(id, 'session');
  return fetchOne<TrainingSession>(endpointWithId(ENDPOINTS.trainingSessions, id));
}

/**
 * List training enrollments
 */
export async function listTrainingEnrollments(
  trainingId?: Id,
  options?: PaginationInput & { employee_id?: Id; status?: string }
): Promise<PaginatedResponse<TrainingMembership> & OtherStatus & { withoutStatus: number }> {
  const asked = await readFiltered<TrainingMembership>(ENDPOINTS.trainingMemberships, [
    {
      resource: 'training',
      id: trainingId,
      param: 'training_id',
      takes: 'one',
      field: 'training_id',
    },
    {
      resource: 'employee',
      id: options?.employee_id,
      param: 'employee_id',
      takes: 'one',
      field: 'employee_id',
    },
  ]);
  const status = options?.status;
  const page = buildPaginationParams(options);
  if (status === undefined)
    return { ...sliceForPagination(asked, page), withoutStatus: 0, ...NO_OTHER };
  const known = withField(asked, 'status').filter(one => one.status != null);
  const { found, ...other } = withStatus(known, status, ENROLLMENT_STATUSES);
  const withoutStatus = asked.length - known.length;
  return { ...sliceForPagination(found, page), withoutStatus, ...other };
}

/**
 * Get a specific training enrollment by ID
 */
export async function getTrainingEnrollment(id: Id): Promise<TrainingMembership> {
  validateId(id, 'enrollment');
  return fetchOne<TrainingMembership>(endpointWithId(ENDPOINTS.trainingMemberships, id));
}

// ============================================================================
// Training - WRITE endpoints
// ============================================================================

/**
 * Create a training program
 */
export async function createTraining(input: CreateTrainingInput): Promise<Training> {
  return auditedOperation(AuditAction.CREATE, 'training', undefined, async () => {
    // The reference requires all of these
    const training = await postOne<Training>(ENDPOINTS.trainings, {
      external: false,
      year: new Date().getFullYear(),
      attachments: [],
      ...input,
      description: input.description ?? '',
    });
    cache.invalidatePrefix('trainings');
    return training;
  });
}

/**
 * Update a training program
 */
export async function updateTraining(id: Id, input: UpdateTrainingInput): Promise<Training> {
  validateId(id, 'training');

  return auditedOperation(AuditAction.UPDATE, 'training', id, async () => {
    const training = await patchOne<Training>(endpointWithId(ENDPOINTS.trainings, id), input);
    cache.invalidate(`training:${id}`);
    cache.invalidatePrefix('trainings');
    return training;
  });
}

/**
 * Delete a training program
 */
export async function deleteTraining(id: Id): Promise<void> {
  validateId(id, 'training');

  return auditedOperation(AuditAction.DELETE, 'training', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.trainings, id));
    cache.invalidate(`training:${id}`);
    cache.invalidatePrefix('trainings');
  });
}

/**
 * Create a training session
 */
export async function createTrainingSession(
  input: CreateTrainingSessionInput
): Promise<TrainingSession> {
  return auditedOperation(AuditAction.CREATE, 'training_session', undefined, async () => {
    return postOne<TrainingSession>(ENDPOINTS.trainingSessions, input);
  });
}

/**
 * Update a training session
 */
export async function updateTrainingSession(
  id: Id,
  input: UpdateTrainingSessionInput
): Promise<TrainingSession> {
  validateId(id, 'session');

  return auditedOperation(AuditAction.UPDATE, 'training_session', id, async () => {
    return patchOne<TrainingSession>(endpointWithId(ENDPOINTS.trainingSessions, id), input);
  });
}

/**
 * Delete a training session
 */
export async function deleteTrainingSession(id: Id): Promise<void> {
  validateId(id, 'session');

  return auditedOperation(AuditAction.DELETE, 'training_session', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.trainingSessions, id));
  });
}

/**
 * Enroll an employee in a training
 *
 * This does not work: the path does not exist and answers 404. The documented
 * request takes ids it describes as those of accesses, not of employees, so
 * sending an employee's id there could enroll somebody else.
 */
export async function enrollInTraining(input: EnrollTrainingInput): Promise<TrainingMembership> {
  return auditedOperation(AuditAction.ASSIGN, 'training_enrollment', undefined, async () => {
    return postOne<TrainingMembership>(ENDPOINTS.trainingEnroll, input);
  });
}

/**
 * Remove enrollment from a training
 *
 * The API deletes enrollments in bulk only. Its body also takes `all`, which
 * turns `ids` into the ones to keep and empties the training: never send it.
 */
export async function unenrollFromTraining(id: Id): Promise<void> {
  validateId(id, 'enrollment');

  return auditedOperation(AuditAction.UNASSIGN, 'training_enrollment', id, async () => {
    await postAction(
      ENDPOINTS.trainingMembershipsDestroy,
      { ids: [String(id)] },
      {
        doubt: unlessRemoved(
          listsRecord(id),
          `enrollment ${id}`,
          'Check with list_enrollments whether it is still there'
        ),
      }
    );
    // A training holds how many take part
    cache.invalidatePrefix('training:');
    cache.invalidatePrefix('trainings');
  });
}
