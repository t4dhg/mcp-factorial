/**
 * ATS (Applicant Tracking System) API endpoints
 */

import { fetchList, fetchOne, postOne, patchOne, deleteOne } from '../http-client.js';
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
import { validateId } from '../utils.js';
import { fetchFilteredList, withField } from './filtered-list.js';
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
): Promise<PaginatedResponse<JobPosting>> {
  const params = buildPaginationParams(options);
  const postings = await cached(
    'job_postings:all',
    () => fetchList<JobPosting>(ENDPOINTS.jobPostings),
    CACHE_TTL.default
  );
  const { status } = options ?? {};
  return sliceForPagination(
    status === undefined
      ? postings
      : withField(postings, 'status').filter(posting => posting.status === status),
    params
  );
}

/**
 * Get a specific job posting by ID
 */
export async function getJobPosting(
  id: number,
  options?: { fresh?: boolean }
): Promise<JobPosting> {
  validateId(id, 'job posting');
  if (options?.fresh) cache.invalidate(`job_posting:${id}`);
  return cached(
    `job_posting:${id}`,
    () => fetchOne<JobPosting>(endpointWithId(ENDPOINTS.jobPostings, id)),
    CACHE_TTL.default
  );
}

/**
 * List all candidates
 */
export async function listCandidates(
  options?: PaginationInput & { email?: string }
): Promise<PaginatedResponse<Candidate>> {
  const params = buildPaginationParams(options);
  const email = options?.email?.trim().toLowerCase();
  // Not sent: whether Factorial compares capitals is not known
  const candidates = await fetchList<Candidate>(ENDPOINTS.candidates);
  return sliceForPagination(
    email === undefined
      ? candidates
      : withField(candidates, 'email').filter(
          candidate => candidate.email?.trim().toLowerCase() === email
        ),
    params
  );
}

/**
 * Get a specific candidate by ID
 */
export async function getCandidate(id: number): Promise<Candidate> {
  validateId(id, 'candidate');
  return fetchOne<Candidate>(endpointWithId(ENDPOINTS.candidates, id));
}

/**
 * List all applications
 */
export async function listApplications(
  jobPostingId?: number,
  options?: PaginationInput & { candidate_id?: number }
): Promise<PaginatedResponse<Application>> {
  return fetchFilteredList<Application>(
    ENDPOINTS.applications,
    [
      {
        resource: 'job posting',
        id: jobPostingId,
        param: 'ats_job_posting_id',
        takes: 'one',
        field: 'ats_job_posting_id',
      },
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
export async function getApplication(id: number): Promise<Application> {
  validateId(id, 'application');
  return fetchOne<Application>(endpointWithId(ENDPOINTS.applications, id));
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
export async function getHiringStage(id: number): Promise<HiringStage> {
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
export async function updateJobPosting(
  id: number,
  input: UpdateJobPostingInput
): Promise<JobPosting> {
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
export async function deleteJobPosting(id: number): Promise<void> {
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
export async function updateCandidate(id: number, input: UpdateCandidateInput): Promise<Candidate> {
  validateId(id, 'candidate');

  return auditedOperation(AuditAction.UPDATE, 'candidate', id, async () => {
    return patchOne<Candidate>(endpointWithId(ENDPOINTS.candidates, id), candidateBody(input));
  });
}

/**
 * Delete a candidate
 */
export async function deleteCandidate(id: number): Promise<void> {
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
 * Delete an application
 */
export async function deleteApplication(id: number): Promise<void> {
  validateId(id, 'application');

  return auditedOperation(AuditAction.DELETE, 'application', id, async () => {
    await deleteOne(endpointWithId(ENDPOINTS.applications, id));
  });
}
