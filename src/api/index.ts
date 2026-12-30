/**
 * FactorialHR API Client
 *
 * Provides access to FactorialHR API endpoints with caching, pagination, and retry logic.
 *
 * This module re-exports all API functions from domain-specific files.
 */

// Shared utilities
export { clearCache, invalidateCache } from './shared.js';

// Employees
export {
  listEmployees,
  getEmployee,
  listAllEmployees,
  getEmployeesTogether,
  searchEmployees,
  createEmployee,
  updateEmployee,
  terminateEmployee,
} from './employees.js';

// Teams
export { listTeams, getTeam, createTeam, updateTeam, deleteTeam } from './teams.js';

// Locations
export {
  listLocations,
  getLocation,
  createLocation,
  updateLocation,
  deleteLocation,
} from './locations.js';

// Contracts
export {
  listContracts,
  listContractsEnding,
  getLatestContract,
  contractState,
  countContractsInForce,
  hasLeft,
  leftUnsaid,
  goneWords,
  getEmployeeWithContract,
  listEmployeesByJobRole,
  listEmployeesByJobLevel,
  type EmployeesByJob,
  type EmployeeWithContract,
} from './contracts.js';

// Time Off
export {
  listLeaves,
  listLeavesInRange,
  listPendingLeaves,
  getLeave,
  listLeaveTypes,
  getLeaveType,
  getLeaveTypeNames,
  listAllowances,
  listAllowanceBalances,
  type AllowanceBalance,
  hasHalfDay,
  createLeave,
  updateLeave,
  cancelLeave,
  approveLeave,
  rejectLeave,
  type ApproverOverride,
} from './time-off.js';

// Attendance
export {
  listShifts,
  listShiftsInRange,
  getShift,
  createShift,
  updateShift,
  deleteShift,
  listOpenShifts,
  listEstimatedTimes,
  listWorkedTimes,
  clockIn,
  clockOut,
  formatLocalIso,
  localToday,
  listEditTimesheetRequests,
  createEditTimesheetRequest,
} from './attendance.js';

// Documents
export {
  listFolders,
  getFolder,
  listDocuments,
  listEmployeeDocuments,
  getDocument,
  getDocumentDownloadUrls,
  downloadDocument,
  downloadEmployeePayslips,
  downloadEmployeeDocument,
  type DownloadedDocument,
} from './documents.js';

// Job Catalog
export { listJobRoles, getJobRole, listJobLevels, getJobLevel } from './job-catalog.js';

// Projects
export {
  listProjects,
  getProject,
  getRecordedMinutes,
  listProjectTasks,
  getProjectTask,
  getTaskNames,
  type NamedTask,
  getTaskValues,
  listProjectWorkers,
  getProjectWorker,
  listTimeRecords,
  type WorkerTime,
  getTimeRecord,
  createProject,
  updateProject,
  changeProjectStatus,
  deleteProject,
  createProjectTask,
  updateProjectTask,
  deleteProjectTask,
  assignProjectWorker,
  removeProjectWorker,
  createTimeRecord,
  updateTimeRecord,
  deleteTimeRecord,
} from './projects.js';

// Training
export {
  listTrainings,
  getTraining,
  listTrainingSessions,
  getTrainingSession,
  listTrainingEnrollments,
  getTrainingEnrollment,
  createTraining,
  updateTraining,
  deleteTraining,
  createTrainingSession,
  updateTrainingSession,
  deleteTrainingSession,
  enrollInTraining,
  unenrollFromTraining,
} from './training.js';

// Work Areas
export {
  listWorkAreas,
  getWorkArea,
  createWorkArea,
  updateWorkArea,
  archiveWorkArea,
  unarchiveWorkArea,
} from './work-areas.js';

// ATS (Recruiting)
export {
  listJobPostings,
  getJobPosting,
  listCandidates,
  getCandidate,
  listApplications,
  getApplication,
  listHiringStages,
  getHiringStage,
  createJobPosting,
  updateJobPosting,
  deleteJobPosting,
  createCandidate,
  updateCandidate,
  deleteCandidate,
  createApplication,
  moveApplication,
  listApplicationPhases,
  type ApplicationPhase,
  deleteApplication,
} from './ats.js';

// Payroll
export {
  listPayrollSupplements,
  getPayrollSupplement,
  listTaxIdentifiers,
  getTaxIdentifier,
  listFamilySituations,
  getFamilySituation,
} from './payroll.js';

// Names
export { getNames, getPeople, getUnknownIdNote, getUnknownRecordNote } from './names.js';
