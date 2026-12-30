/**
 * One call for each function of the API that sends something, with every input
 * it takes. Tests that hold for all of them walk this list, and
 * `reference.test.ts` fails when a function is not in it.
 */
import * as ats from '../../api/ats.js';
import * as attendance from '../../api/attendance.js';
import * as company from '../../api/company.js';
import * as contracts from '../../api/contracts.js';
import * as documents from '../../api/documents.js';
import * as employees from '../../api/employees.js';
import * as jobCatalog from '../../api/job-catalog.js';
import * as locations from '../../api/locations.js';
import * as payroll from '../../api/payroll.js';
import * as projects from '../../api/projects.js';
import * as sameRecords from '../../api/same-records.js';
import * as names from '../../api/names.js';
import * as shared from '../../api/shared.js';
import * as teams from '../../api/teams.js';
import * as timeOff from '../../api/time-off.js';
import * as trainings from '../../api/training.js';
import * as workAreas from '../../api/work-areas.js';

export const api = {
  ...ats,
  ...attendance,
  ...company,
  ...contracts,
  ...documents,
  ...employees,
  ...jobCatalog,
  ...locations,
  ...payroll,
  ...names,
  ...projects,
  ...sameRecords,
  ...shared,
  ...teams,
  ...timeOff,
  ...trainings,
  ...workAreas,
};

/** The page that the calls of lists ask for; a test can ask for another */
export const page = { page: 2, limit: 5 };
const range = { employee_ids: [7], start_on: '2026-03-02', end_on: '2026-03-03' };
const task = { name: 'A', description: 'B', starts_on: '2026-03-02', due_on: '2026-03-03' };
const project = {
  name: 'A',
  code: 'B',
  description: 'C',
  employees_assignment: 'manual' as const,
  start_date: '2026-03-02',
  due_date: '2026-03-03',
};
const training = { name: 'A', description: 'B', category_id: 3, subsidized: true };
const session = {
  name: 'A',
  description: 'B',
  starts_at: '2026-03-02',
  ends_at: '2026-03-03',
  location: 'C',
  max_attendees: 4,
};
const posting = {
  title: 'A',
  description: 'B',
  department: 'C',
  location_id: 3,
  team_id: 4,
  employment_type: 'D',
  remote_status: 'E',
  status: 'draft' as const,
};
const candidate = {
  first_name: 'A',
  last_name: 'B',
  email: 'a@example.com',
  phone: '1',
  source: 'C',
  linkedin_url: 'https://example.com/a',
};
const employee = {
  first_name: 'A',
  last_name: 'B',
  email: 'a@example.com',
  birthday_on: '1990-01-01',
  hired_on: '2026-03-02',
  start_date: '2026-03-02',
  gender: 'female' as const,
  nationality: 'es',
  manager_id: 3,
  role: 'C',
  team_ids: [4],
  location_id: 5,
};
const location = {
  name: 'A',
  country: 'es',
  state: 'B',
  city: 'C',
  address_line_1: 'D',
  address_line_2: 'E',
  postal_code: '1',
  phone_number: '2',
  timezone: 'Europe/Madrid',
};
const team = { name: 'A', description: 'B', lead_ids: [3], employee_ids: [4] };
const leave = {
  leave_type_id: 3,
  start_on: '2026-03-02',
  finish_on: '2026-03-02',
  half_day: 'start' as const,
  description: 'A',
};
const shift = {
  date: '2026-03-02',
  clock_in: '09:00',
  clock_out: '10:00',
  reference_date: '2026-03-02',
  observations: 'A',
  location_type: 'office' as const,
  workplace_id: 3,
  half_day: 'end_of_day' as const,
  workable: true,
};
const clock = {
  employee_id: 7,
  location_type: 'office' as const,
  workplace_id: 3,
  observations: 'A',
};

/** Each function that sends something of its own, with every input it takes */
export const CALLS: Record<string, () => Promise<unknown>> = {
  getCompanyId: () => api.getCompanyId(),
  listShifts: () =>
    api.listShifts({
      ...range,
      ids: [1],
      updated_at: '2026-03-02',
      workable: true,
      half_day: 'end_of_day',
    }),
  listShiftsInRange: () => api.listShiftsInRange([7], '2026-03-02', '2026-03-03'),
  getShift: () => api.getShift(7),
  createShift: () => api.createShift({ employee_id: 7, ...shift }),
  updateShift: () => api.updateShift(7, shift),
  deleteShift: () => api.deleteShift(7),
  listOpenShifts: () => api.listOpenShifts(7),
  listEstimatedTimes: () => api.listEstimatedTimes(range),
  listWorkedTimes: () => api.listWorkedTimes(range),
  listReviews: () => api.listReviews(range),
  listEditTimesheetRequests: () => api.listEditTimesheetRequests([7]),
  createEditTimesheetRequest: () =>
    api.createEditTimesheetRequest({
      employee_id: 7,
      request_type: 'update_shift',
      date: '2026-03-02',
      clock_in: '09:00',
      clock_out: '10:00',
      reason: 'A',
      workable: true,
      attendance_shift_id: 3,
      reference_date: '2026-03-02',
      location_type: 'office',
      observations: 'B',
    }),
  clockIn: () => api.clockIn(clock),
  clockOut: () => api.clockOut(clock),
  listJobPostings: () => api.listJobPostings(page),
  getJobPosting: () => api.getJobPosting(7),
  createJobPosting: () => api.createJobPosting(posting),
  updateJobPosting: () => api.updateJobPosting(7, posting),
  deleteJobPosting: () => api.deleteJobPosting(7),
  listCandidates: () => api.listCandidates(page),
  getCandidate: () => api.getCandidate(7),
  createCandidate: () => api.createCandidate(candidate),
  updateCandidate: () => api.updateCandidate(7, candidate),
  deleteCandidate: () => api.deleteCandidate(7),
  listApplications: () => api.listApplications(3, page),
  getNames: () =>
    Promise.all([
      api.getNames('candidate', ['8']),
      api.getNames('job posting', ['8']),
      api.getNames('application phase', ['8']),
    ]),
  getPeople: () => api.getPeople(),
  getUnknownIdNote: () => api.getUnknownIdNote('8'),
  getUnknownRecordNote: () => api.getUnknownRecordNote({ project: '8', location: '9' }),
  getApplication: () => api.getApplication(7),
  createApplication: () =>
    api.createApplication({ job_posting_id: 3, candidate_id: 4, notes: 'A' }),
  moveApplication: () => api.moveApplication(7, 8),
  listApplicationPhases: () => api.listApplicationPhases(7),
  deleteApplication: () => api.deleteApplication(7),
  listHiringStages: () => api.listHiringStages(),
  getHiringStage: () => api.getHiringStage(7),
  listContracts: () => api.listContracts(7, page),
  listContractsEnding: () => api.listContractsEnding({ from: '2026-01-01' }, page),
  getLatestContract: () => api.getLatestContract(7),
  countContractsInForce: () => api.countContractsInForce(7),
  getEmployeeWithContract: () => api.getEmployeeWithContract(7),
  listEmployeesByJobRole: () => api.listEmployeesByJobRole(3, page),
  listEmployeesByJobLevel: () => api.listEmployeesByJobLevel(3, page),
  listFolders: () => api.listFolders(),
  getFolder: () => api.getFolder(7),
  listEmployeeDocuments: () => api.listEmployeeDocuments([7]),
  listDocuments: () => api.listDocuments({ employee_ids: [7], ...page }),
  getDocument: () => api.getDocument(7),
  getDocumentDownloadUrls: () => api.getDocumentDownloadUrls(['7']),
  downloadDocument: () => api.downloadDocument(7, '/nonexistent/folder'),
  downloadEmployeePayslips: () => api.downloadEmployeePayslips(7, '/nonexistent/folder'),
  downloadEmployeeDocument: () => api.downloadEmployeeDocument(7, '/nonexistent/folder'),
  listEmployees: () => api.listEmployees({ team_id: 3, location_id: 4, ...page }),
  searchEmployees: () => api.searchEmployees('Ann'),
  searchSamePerson: () =>
    api.searchSamePerson({ first_name: 'Ann', last_name: 'Example', email: 'ann@example.com' }),
  listSameTasks: () => api.listSameTasks({ project_id: 7, name: 'Example' }),
  listSameRecords: () =>
    Promise.all([
      ...(['team', 'location', 'project', 'training'] as const).map(kind =>
        api.listSameRecords(kind, { name: 'Example' })
      ),
      api.listSameRecords('work area', { name: 'Example', location_id: 7 }),
      api.listSameRecords('session', { training_id: 7, name: 'Example', starts_at: '2026-03-02' }),
      api.listSameRecords('job posting', { title: 'Example' }),
      api.listSameRecords('candidate', { email: 'ann@example.com' }),
      api.listSameRecords('project worker', { project_id: 7, employee_id: 7 }),
      api.listSameRecords('application', { ats_job_posting_id: 7, ats_candidate_id: 7 }),
      api.listSameRecords('time record', { project_worker_id: 7, attendance_shift_id: 7 }),
    ]),
  listAllEmployees: () => api.listAllEmployees(),
  getEmployeesTogether: () => api.getEmployeesTogether([2, 3, 4, 5, 6, 7]),
  getEmployee: () => api.getEmployee(7),
  createEmployee: () => api.createEmployee(employee),
  updateEmployee: () => api.updateEmployee(7, employee),
  terminateEmployee: () => api.terminateEmployee(7, '2026-03-02', 'A'),
  listJobRoles: () => api.listJobRoles(),
  getJobRole: () => api.getJobRole(7),
  listJobLevels: () => api.listJobLevels(),
  getJobLevel: () => api.getJobLevel(7),
  listJobTreeNodes: () => api.listJobTreeNodes('level'),
  listLocations: () => api.listLocations(page),
  getLocation: () => api.getLocation(7),
  createLocation: () => api.createLocation(location),
  updateLocation: () => api.updateLocation(7, location),
  deleteLocation: () => api.deleteLocation(7),
  listPayrollSupplements: () => api.listPayrollSupplements(7, page),
  getPayrollSupplement: () => api.getPayrollSupplement(7),
  listTaxIdentifiers: () => api.listTaxIdentifiers(7, page, 'pt'),
  getTaxIdentifier: () => api.getTaxIdentifier(7),
  listFamilySituations: () => api.listFamilySituations(7, page),
  getFamilySituation: () => api.getFamilySituation(7),
  listProjects: () => api.listProjects(page),
  getProject: () => api.getProject(7),
  getRecordedMinutes: () => api.getRecordedMinutes('projects', [7]),
  createProject: () => api.createProject({ ...project, status: 'active' }),
  updateProject: () => api.updateProject(7, project),
  changeProjectStatus: () => api.changeProjectStatus(7, 'closed'),
  deleteProject: () => api.deleteProject(7),
  listProjectTasks: () => api.listProjectTasks(3, page),
  getProjectTask: () => api.getProjectTask(7),
  getTaskNames: () => api.getTaskNames([{ task_id: '8' }]),
  getTaskValues: () => api.getTaskValues({ task_id: '8' }),
  createProjectTask: () => api.createProjectTask({ project_id: 3, ...task, status: 'todo' }),
  updateProjectTask: () => api.updateProjectTask(7, { ...task, status: 'done' }),
  deleteProjectTask: () => api.deleteProjectTask(7),
  listProjectWorkers: () => api.listProjectWorkers(3, page),
  getProjectWorker: () => api.getProjectWorker(7),
  assignProjectWorker: () => api.assignProjectWorker({ project_id: 3, employee_id: 7 }),
  removeProjectWorker: () => api.removeProjectWorker(7),
  listTimeRecords: () => api.listTimeRecords(3, page),
  getTimeRecord: () => api.getTimeRecord(7),
  createTimeRecord: () =>
    api.createTimeRecord({
      project_worker_id: 3,
      attendance_shift_id: 4,
      minutes: 60,
      date: '2026-03-02',
      description: 'A',
    }),
  updateTimeRecord: () => api.updateTimeRecord(7, { attendance_shift_id: 4 }),
  deleteTimeRecord: () => api.deleteTimeRecord(7),
  listTeams: () => api.listTeams(page),
  getTeam: () => api.getTeam(7),
  createTeam: () => api.createTeam(team),
  updateTeam: () => api.updateTeam(7, team),
  deleteTeam: () => api.deleteTeam(7),
  listLeaves: () => api.listLeaves({ employee_id: 7, status: 'pending', ...page }),
  listLeavesInRange: () => api.listLeavesInRange([7], '2026-03-02', '2026-03-03'),
  listPendingLeaves: () => api.listPendingLeaves([7], '2026-03-02', '2026-03-03'),
  getLeave: () => api.getLeave(7),
  listLeaveTypes: () => api.listLeaveTypes(),
  getLeaveTypeNames: () => api.getLeaveTypeNames([{ leave_type_id: '1', leave_type_name: null }]),
  getWorkableLeaveTypes: () =>
    api.getWorkableLeaveTypes(Promise.resolve([{ approved: true } as never])),
  getLeaveType: () => api.getLeaveType(7),
  listAllowances: () => api.listAllowances(page),
  listAllowanceBalances: () => api.listAllowanceBalances([7]),
  createLeave: () => api.createLeave({ employee_id: 7, ...leave }),
  updateLeave: () => api.updateLeave(7, leave),
  cancelLeave: () => api.cancelLeave(7),
  approveLeave: () => api.approveLeave(7, { reason: 'A' }),
  rejectLeave: () => api.rejectLeave(7, { reason: 'A' }),
  listTrainings: () => api.listTrainings(page),
  getTraining: () => api.getTraining(7),
  createTraining: () => api.createTraining(training),
  updateTraining: () => api.updateTraining(7, training),
  deleteTraining: () => api.deleteTraining(7),
  listTrainingSessions: () => api.listTrainingSessions(3, page),
  getTrainingSession: () => api.getTrainingSession(7),
  createTrainingSession: () => api.createTrainingSession({ training_id: 3, ...session }),
  updateTrainingSession: () => api.updateTrainingSession(7, session),
  deleteTrainingSession: () => api.deleteTrainingSession(7),
  listTrainingEnrollments: () => api.listTrainingEnrollments(3, page),
  getTrainingEnrollment: () => api.getTrainingEnrollment(7),
  enrollInTraining: () => api.enrollInTraining({ training_id: 3, employee_id: 7, session_id: 4 }),
  unenrollFromTraining: () => api.unenrollFromTraining(7),
  listWorkAreas: () => api.listWorkAreas(page),
  getWorkArea: () => api.getWorkArea(7),
  createWorkArea: () => api.createWorkArea({ name: 'A', description: 'B', location_id: 3 }),
  updateWorkArea: () => api.updateWorkArea(7, { name: 'A', description: 'B', location_id: 3 }),
  archiveWorkArea: () => api.archiveWorkArea(7),
  unarchiveWorkArea: () => api.unarchiveWorkArea(7),
};
