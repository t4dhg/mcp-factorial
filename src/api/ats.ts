/**
 * ATS (Applicant Tracking System) API endpoints
 */

import { fetchList, fetchOne, postOne, patchOne, deleteOne, unlessOther } from '../http-client.js';
import { cache, cached, CACHE_TTL } from '../cache.js';
import {
  buildPaginationParams,
  sliceForPagination,
  type PaginatedResponse,
  type PaginationInput,
} from '../pagination.js';
import type {
  JobPosting,
  Candidate,
  Application,
  HiringStage,
  CreateJobPostingInput,
  UpdateJobPostingInput,
  CreateCandidateInput,
  UpdateCandidateInput,
  CreateApplicationInput,
} from '../schemas.js';
import { AuditAction, auditedOperation } from '../audit.js';
import { plainLine, validateId, type Id } from '../utils.js';
import {
  fetchFilteredList,
  type ListFilter,
  NO_OTHER,
  type OtherStatus,
  readFiltered,
  withField,
  withStatus,
} from './filtered-list.js';
import { JobPostingSchema } from '../schemas/ats.js';
import { ENDPOINTS, endpointWithId } from '../endpoints.js';
import { getCompanyId } from './company.js';

/** A candidate as Factorial takes it: the phone is `phone_number` */
function candidateBody({ phone, ...candidate }: UpdateCandidateInput) {
  return { ...candidate, phone_number: phone };
}

// ============================================================================
// ATS - READ endpoints
// ============================================================================

/**
 * List all job postings
 */
export async function listJobPostings(
  options?: PaginationInput & { status?: string }
): Promise<PaginatedResponse<JobPosting> & OtherStatus> {
  const params = buildPaginationParams(options);
  const postings = await cached(
    'job_postings:all',
    () => fetchList<JobPosting>(ENDPOINTS.jobPostings),
    CACHE_TTL.default
  );
  const { status } = options ?? {};
  if (status === undefined) return { ...sliceForPagination(postings, params), ...NO_OTHER };
  const { found, ...other } = withStatus(postings, status, JobPostingSchema.shape.status.options);
  return { ...sliceForPagination(found, params), ...other };
}

/**
 * Get a specific job posting by ID
 */
export async function getJobPosting(id: Id, options?: { fresh?: boolean }): Promise<JobPosting> {
  validateId(id, 'job posting');
  if (options?.fresh) cache.invalidate(`job_posting:${id}`);
  return cached(
    `job_posting:${id}`,
    () => fetchOne<JobPosting>(endpointWithId(ENDPOINTS.jobPostings, id)),
    CACHE_TTL.default
  );
}

const ofPosting = (id?: Id): ListFilter<Application> => ({
  resource: 'job posting',
  id,
  param: 'ats_job_posting_id',
  takes: 'one',
  field: 'ats_job_posting_id',
});

/**
 * List all candidates, or those with an application to a posting. Who applied is
 * read from the applications, because a candidate does not say to which posting.
 * `unlisted` are the IDs of those who applied and are not in the list of candidates,
 * and `unnamed` counts the applications that do not say whose they are.
 */
export async function listCandidates(
  options?: PaginationInput & { email?: string; job_posting_id?: Id }
): Promise<PaginatedResponse<Candidate> & { unlisted: string[]; unnamed: number }> {
  const params = buildPaginationParams(options);
  const email = options?.email?.trim().toLowerCase();
  // Not sent: whether Factorial compares capitals is not known
  const [all, applications] = await Promise.all([
    fetchList<Candidate>(ENDPOINTS.candidates),
    options?.job_posting_id === undefined
      ? undefined
      : readFiltered<Application>(ENDPOINTS.applications, [ofPosting(options.job_posting_id)]),
  ]);
  const named = withField(applications ?? [], 'ats_candidate_id').flatMap(a =>
    a.ats_candidate_id ? [String(a.ats_candidate_id)] : []
  );
  const applied = new Set(named);
  const candidates = applications ? all.filter(({ id }) => applied.has(String(id))) : all;
  const listed = new Set(candidates.map(({ id }) => String(id)));
  return {
    ...sliceForPagination(
      email === undefined
        ? candidates
        : withField(candidates, 'email').filter(
            candidate => candidate.email?.trim().toLowerCase() === email
          ),
      params
    ),
    unlisted: [...applied].filter(id => !listed.has(id)),
    unnamed: (applications?.length ?? 0) - named.length,
  };
}

/**
 * Get a specific candidate by ID
 */
export async function getCandidate(id: Id): Promise<Candidate> {
  validateId(id, 'candidate');
  return fetchOne<Candidate>(endpointWithId(ENDPOINTS.candidates, id));
}

/**
 * List all applications
 */
export async function listApplications(
  jobPostingId?: Id,
  options?: PaginationInput & { candidate_id?: Id }
): Promise<PaginatedResponse<Application>> {
  return fetchFilteredList<Application>(
    ENDPOINTS.applications,
    [
      ofPosting(jobPostingId),
      {
        resource: 'candidate',
        id: options?.candidate_id,
        param: 'ats_candidate_ids',
        takes: 'many',
        field: 'ats_candidate_id',
      },
    ],
    options
  );
}

/**
 * Get a specific application by ID
 */
export async function getApplication(id: Id): Promise<Application> {
  validateId(id, 'application');
  return fetchOne<Application>(endpointWithId(ENDPOINTS.applications, id));
}

/** A phase of a job posting; its `ats_hiring_stage_id` is the kind of phase, for all postings */
export interface ApplicationPhase {
  id: string;
  ats_job_posting_id: string;
  name?: string | null;
  phase_type?: string | null;
  position?: number | null;
}

/**
 * The phases of a job posting, in their order
 */
export async function listApplicationPhases(jobPostingId: Id): Promise<ApplicationPhase[]> {
  const phases = await readFiltered<ApplicationPhase>(ENDPOINTS.applicationPhases, [
    {
      resource: 'job posting',
      id: jobPostingId,
      param: 'ats_job_posting_ids',
      takes: 'many',
      field: 'ats_job_posting_id',
    },
  ]);
  return phases.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || 0);
}

/**
 * List all hiring stages
 */
export async function listHiringStages(): Promise<HiringStage[]> {
  return cached(
    'hiring_stages:all',
    () => fetchList<HiringStage>(ENDPOINTS.hiringStages),
    CACHE_TTL.default
  );
}

/**
 * Get a specific hiring stage by ID
 */
export async function getHiringStage(id: Id): Promise<HiringStage> {
  validateId(id, 'hiring stage');
  return fetchOne<HiringStage>(endpointWithId(ENDPOINTS.hiringStages, id));
}

// ============================================================================
// ATS - WRITE endpoints
// ============================================================================

/**
 * Create a job posting
 */
export async function createJobPosting(input: CreateJobPostingInput): Promise<JobPosting> {
  return auditedOperation(AuditAction.CREATE, 'job_posting', undefined, async () => {
    // The reference requires a status and what to ask of a candidate. A draft is
    // seen by nobody outside until somebody publishes it.
    const posting = await postOne<JobPosting>(ENDPOINTS.jobPostings, {
      cv_requirement: 'optional',
      cover_letter_requirement: 'optional',
      phone_requirement: 'optional',
      photo_requirement: 'optional',
      personal_url_requirement: 'optional',
      ...input,
      status: input.status ?? 'draft',
    });
    cache.invalidatePrefix('job_postings');
    return posting;
  });
}

/**
 * Update a job posting
 */
export async function updateJobPosting(id: Id, input: UpdateJobPostingInput): Promise<JobPosting> {
  validateId(id, 'job posting');

  return auditedOperation(AuditAction.UPDATE, 'job_posting', id, async () => {
    const posting = await patchOne<JobPosting>(endpointWithId(ENDPOINTS.jobPostings, id), input);
    cache.invalidate(`job_posting:${id}`);
    cache.invalidatePrefix('job_postings');
    return posting;
  });
}

/**
 * Delete a job posting
 */
export async function deleteJobPosting(id: Id): Promise<void> {
  validateId(id, 'job posting');

  return auditedOperation(AuditAction.DELETE, 'job_posting', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.jobPostings, id));
    cache.invalidate(`job_posting:${id}`);
    cache.invalidatePrefix('job_postings');
  });
}

/**
 * Create a candidate
 */
export async function createCandidate(input: CreateCandidateInput): Promise<Candidate> {
  return auditedOperation(AuditAction.CREATE, 'candidate', undefined, async () => {
    return postOne<Candidate>(ENDPOINTS.candidates, {
      ...candidateBody(input),
      company_id: await getCompanyId(),
    });
  });
}

/**
 * Update a candidate
 */
export async function updateCandidate(id: Id, input: UpdateCandidateInput): Promise<Candidate> {
  validateId(id, 'candidate');

  return auditedOperation(AuditAction.UPDATE, 'candidate', id, async () => {
    return patchOne<Candidate>(endpointWithId(ENDPOINTS.candidates, id), candidateBody(input));
  });
}

/**
 * Delete a candidate
 */
export async function deleteCandidate(id: Id): Promise<void> {
  validateId(id, 'candidate');

  return auditedOperation(AuditAction.DELETE, 'candidate', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.candidates, id));
  });
}

/**
 * Create an application
 */
export async function createApplication(input: CreateApplicationInput): Promise<Application> {
  return auditedOperation(AuditAction.CREATE, 'application', undefined, async () => {
    return postOne<Application>(ENDPOINTS.applications, {
      ats_job_posting_id: String(input.job_posting_id),
      ats_candidate_id: String(input.candidate_id),
    });
  });
}

/**
 * Move an application to another phase of its job posting. Factorial then does
 * what is set up for that move, which can send emails to the candidate.
 */
export async function moveApplication(id: Id, phaseId: Id): Promise<Application> {
  validateId(id, 'application');
  validateId(phaseId, 'application phase');

  return auditedOperation(AuditAction.UPDATE, 'application', id, async () => {
    return postOne<Application>(
      ENDPOINTS.moveApplication,
      { id: String(id), ats_application_phase_id: String(phaseId) },
      { doubt: unlessMoved(id, phaseId) }
    );
  });
}

/**
 * For `doubt`: an answer that does not show the phase leaves open whether the move,
 * and what goes with it, was done: sent again, the candidate could get a second email
 */
const unlessMoved = (id: Id, phaseId: Id) => (answer: unknown) => {
  const other = unlessOther(id, 'application')(answer);
  if (other) return other;
  const phase = (answer as Partial<Application> | null | undefined)?.ats_application_phase_id;
  if (String(phase) === String(phaseId)) return false;
  const shown = phase
    ? `shows the application in the phase with ID ${plainLine(String(phase))}, not ${phaseId}`
    : 'does not show in which phase the application is';
  return `Factorial accepted the request, but its answer ${shown}. An email to the candidate may have gone out.`;
};

/**
 * Delete an application
 */
export async function deleteApplication(id: Id): Promise<void> {
  validateId(id, 'application');

  return auditedOperation(AuditAction.DELETE, 'application', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.applications, id));
  });
}
