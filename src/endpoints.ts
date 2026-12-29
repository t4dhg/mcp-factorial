/**
 * API Endpoint constants for FactorialHR
 *
 * Centralizes all API endpoint strings to prevent typos, improve refactoring safety,
 * and provide better IDE support.
 */

/**
 * All FactorialHR API endpoints organized by category
 */
export const ENDPOINTS = {
  // The credential in use and its company
  credentials: '/api_public/credentials',

  // Employee endpoints
  employees: '/employees/employees',
  terminateEmployee: '/employees/employees/terminate',

  // Team endpoints
  teams: '/teams/teams',

  // Location endpoints
  locations: '/locations/locations',
  workAreas: '/locations/work_areas',

  // Contract endpoints
  contracts: '/contracts/contract-versions',

  // Time Off endpoints
  leaves: '/timeoff/leaves',
  approveLeave: '/timeoff/leaves/approve',
  rejectLeave: '/timeoff/leaves/reject',
  leaveTypes: '/timeoff/leave-types',
  allowances: '/timeoff/allowances',
  allowanceStats: '/timeoff/allowance_stats',

  // Attendance endpoints
  shifts: '/attendance/shifts',
  openShifts: '/attendance/open_shifts',
  estimatedTimes: '/attendance/estimated_times',
  workedTimes: '/attendance/worked_times',
  clockIn: '/attendance/shifts/clock_in',
  clockOut: '/attendance/shifts/clock_out',
  reviews: '/attendance/reviews',
  editTimesheetRequests: '/attendance/edit_timesheet_requests',

  // Document endpoints
  folders: '/documents/folders',
  documents: '/documents/documents',
  documentDownloadUrls: '/documents/download_urls/bulk_create',

  // Job Catalog endpoints
  jobRoles: '/job_catalog/roles',
  jobLevels: '/job_catalog/levels',
  jobTreeNodes: '/job_catalog/tree_nodes',

  // Project Management endpoints
  projects: '/project_management/projects',
  projectStatus: '/project_management/projects/change_status',
  projectTasks: '/project_management/project_tasks',
  projectWorkers: '/project_management/project_workers',
  timeRecords: '/project_management/time_records',

  // Training endpoints
  trainings: '/trainings/trainings',
  trainingSessions: '/trainings/sessions',
  trainingMemberships: '/trainings/training_memberships',
  // Not in the reference, and answers 404: see enrollInTraining
  trainingEnroll: '/trainings/memberships',
  trainingMembershipsDestroy: '/trainings/training_memberships/bulk_destroy',

  // ATS (Recruiting) endpoints
  jobPostings: '/ats/job_postings',
  candidates: '/ats/candidates',
  applications: '/ats/applications',
  hiringStages: '/ats/hiring_stages',

  // Payroll endpoints
  payrollSupplements: '/payroll/supplements',
  taxIdentifiers: '/payroll_employees/identifiers',
  familySituations: '/payroll/family_situations',
} as const;

/**
 * Type for endpoint keys
 */
export type EndpointKey = keyof typeof ENDPOINTS;

/**
 * Helper to build an endpoint path with an ID
 */
export function endpointWithId(endpoint: string, id: number): string {
  return `${endpoint}/${id}`;
}

/**
 * Helper to build an action endpoint path (e.g., /work_areas/:id/archive)
 */
export function endpointWithAction(endpoint: string, id: number, action: string): string {
  return `${endpoint}/${id}/${action}`;
}
