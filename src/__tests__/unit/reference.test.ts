/**
 * Every request the server can send, compared with the published reference.
 *
 * Factorial ignores a parameter or a field it does not know, without an error,
 * so a wrong name is a filter that does nothing or a value that is lost.
 * One call per function is compared: a branch that is not taken, an optional
 * parameter that is no longer sent, and a path that belongs to another request
 * go unnoticed here.
 * `fixtures/reference.json` is written by `scripts/reference.mjs`.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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
import * as shared from '../../api/shared.js';
import * as teams from '../../api/teams.js';
import * as timeOff from '../../api/time-off.js';
import * as trainings from '../../api/training.js';
import * as workAreas from '../../api/work-areas.js';
import { getApiVersion } from '../../config.js';
import { standInFetch, type StandInRequest } from '../helpers/stand-in.js';

interface Operation {
  query: Record<string, string>;
  body: Record<string, string>;
  required: string[];
}
const reference = JSON.parse(
  readFileSync(new URL('../fixtures/reference.json', import.meta.url), 'utf8')
) as { version: string; operations: Record<string, Operation> };

const api = {
  ...ats,
  ...attendance,
  ...company,
  ...contracts,
  ...documents,
  ...employees,
  ...jobCatalog,
  ...locations,
  ...payroll,
  ...projects,
  ...shared,
  ...teams,
  ...timeOff,
  ...trainings,
  ...workAreas,
};

const page = { page: 2, limit: 5 };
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
const CALLS: Record<string, () => Promise<unknown>> = {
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
  getApplication: () => api.getApplication(7),
  createApplication: () =>
    api.createApplication({ job_posting_id: 3, candidate_id: 4, notes: 'A' }),
  deleteApplication: () => api.deleteApplication(7),
  listHiringStages: () => api.listHiringStages(),
  getHiringStage: () => api.getHiringStage(7),
  listContracts: () => api.listContracts(7, page),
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
  listAllEmployees: () => api.listAllEmployees(),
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
  createProject: () => api.createProject({ ...project, status: 'active' }),
  updateProject: () => api.updateProject(7, project),
  changeProjectStatus: () => api.changeProjectStatus(7, 'closed'),
  deleteProject: () => api.deleteProject(7),
  listProjectTasks: () => api.listProjectTasks(3, page),
  getProjectTask: () => api.getProjectTask(7),
  getTaskNames: () => api.getTaskNames([{ task_id: '8' }]),
  createProjectTask: () => api.createProjectTask({ project_id: 3, ...task, status: 'todo' }),
  updateProjectTask: () => api.updateProjectTask(7, { ...task, status: 'done' }),
  deleteProjectTask: () => api.deleteProjectTask(7),
  listProjectWorkers: () => api.listProjectWorkers(3, page),
  getProjectWorker: () => api.getProjectWorker(7),
  assignProjectWorker: () => api.assignProjectWorker({ project_id: 3, employee_id: 7 }),
  removeProjectWorker: () => api.removeProjectWorker(7),
  listTimeRecords: () => api.listTimeRecords(3, page),
  getTimeRecord: () => api.getTimeRecord(7),
  createTimeRecord: () => api.createTimeRecord({ project_worker_id: 3, attendance_shift_id: 4 }),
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
  getLeaveType: () => api.getLeaveType(7),
  listAllowances: () => api.listAllowances(page),
  listAllowanceBalances: () => api.listAllowanceBalances(7),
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

/** Functions of the same files that send nothing */
const SILENT = [
  'clearCache',
  'contractState',
  'formatLocalIso',
  'hasHalfDay',
  'hasLeft',
  'invalidateCache',
  'localToday',
];

/**
 * What the server sends and the reference does not have. A line that is no
 * longer true fails the test, like a difference that is not here.
 *
 * Only PUT is documented for an update. PATCH is sent, and whether Factorial
 * minds has not been observed.
 */
const PATCH = 'PATCH where the reference has PUT';
const KNOWN: Record<string, string[]> = {
  approveLeave: ['field reason'],
  clockOut: ['field location_type', 'field workplace_id'],
  createCandidate: ['field linkedin_url'],
  // The reference has `create_with_contract`
  createEmployee: ['not in the reference'],
  createJobPosting: ['field department', 'field employment_type', 'field remote_status'],
  createShift: ['field workplace_id'],
  createTeam: ['field lead_ids', 'field employee_ids'],
  createTraining: ['field category_id', 'field subsidized'],
  createTrainingSession: ['field max_attendees'],
  createWorkArea: ['field description'],
  // The documented request takes access ids, and this one answers 404
  enrollInTraining: ['not in the reference'],
  getFamilySituation: ['not in the reference'],
  // In the reference of 2026-10-01, and answered by 2026-07-01 too
  getTaskNames: ['not in the reference'],
  updateCandidate: [PATCH, 'field source', 'field linkedin_url'],
  updateEmployee: [
    PATCH,
    'field email',
    'field hired_on',
    'field start_date',
    'field role',
    'field team_ids',
  ],
  updateJobPosting: [PATCH, 'field department', 'field employment_type', 'field remote_status'],
  updateLeave: [PATCH],
  updateLocation: [PATCH],
  updateProject: [PATCH, 'field employees_assignment'],
  updateProjectTask: [PATCH, 'without project_id'],
  updateShift: [PATCH, 'field half_day', 'field workable'],
  updateTeam: [PATCH, 'field lead_ids', 'field employee_ids'],
  updateTimeRecord: ['not in the reference'],
  updateTraining: [
    PATCH,
    'field category_id',
    'field subsidized',
    'without external',
    'without year',
  ],
  updateTrainingSession: [PATCH, 'field description', 'field max_attendees'],
  updateWorkArea: [PATCH, 'field description', 'field location_id'],
};

/** Whether a value sent as JSON fits the type in the reference */
function fits(value: unknown, type: string): boolean {
  const allowed = /\(([^)]*)\)/.exec(type)?.[1].split('|');
  if (Array.isArray(value)) {
    const items = /^array<(.*)>/.exec(type)?.[1];
    return items !== undefined && value.every(item => fits(item, items));
  }
  if (allowed) return allowed.includes(String(value));
  const kind = Number.isInteger(value) ? '(integer|number)' : typeof value;
  return new RegExp(`(^|/)(any|${kind})\\b`).test(type);
}

/** The same for a value in an address, where everything is text */
function written(value: string, type: string): boolean {
  if (type === 'boolean') return value === 'true' || value === 'false';
  if (type === 'integer') return /^-?\d+$/.test(value);
  return !type.includes('(') || fits(value, type);
}

function differences({ method, path, query, body }: StandInRequest): string[] {
  const resource = path.replaceAll('-', '_').replace(/\/\d+(?=\/|$)/, '/{id}');
  const names = [`${method} ${resource}`];
  if (method === 'PATCH') names.push(`PUT ${resource}`);
  const name = names.find(candidate => candidate in reference.operations);
  if (!name) return ['not in the reference'];
  const { query: parameters, body: fields, required } = reference.operations[name];
  const found = name === names[0] ? [] : ['PATCH where the reference has PUT'];
  const sent = (body ?? {}) as Record<string, unknown>;
  for (const parameter of new Set(query.keys())) {
    // Every list takes these two, and no page of the reference names them
    if (parameter === 'page' || parameter === 'limit') continue;
    const type = parameters[parameter];
    if (!type) found.push(`parameter ${parameter}`);
    else if (!query.getAll(parameter).every(v => written(v, type.replace(/^array<(.*)>$/, '$1')))) {
      found.push(`value of ${parameter}`);
    }
  }
  for (const [field, value] of Object.entries(sent)) {
    if (!fields[field]) found.push(`field ${field}`);
    else if (!fits(value, fields[field])) found.push(`value of ${field}`);
  }
  for (const field of required) {
    if (!(field in sent) && !(field === 'id' && resource.includes('{id}')))
      found.push(`without ${field}`);
  }
  return found;
}

describe('requests and the published reference', () => {
  const sent = new Map<string, StandInRequest[]>();

  beforeAll(async () => {
    vi.stubEnv('FACTORIAL_API_KEY', 'test-placeholder');
    vi.stubEnv('FACTORIAL_MAX_RETRIES', '1');
    vi.stubEnv('FACTORIAL_EMPLOYEE_ID', '3');
    vi.stubEnv('FACTORIAL_ALLOW_COMPANY_KEY_APPROVALS', 'true');
    // Only the older route: the links of a document are asked for with a token
    for (const name of ['CLIENT_ID', 'CLIENT_SECRET', 'REFRESH_TOKEN']) {
      vi.stubEnv(`FACTORIAL_OAUTH_${name}`, 'placeholder');
    }
    const records = {
      '/api_public/credentials': [{ id: '1', company_id: '1' }],
      '/employees/employees': [{ id: '7', full_name: 'Ann B', timeoff_manager_id: '3' }],
      '/documents/documents': [{ id: '7', employee_id: '7', filename: 'a.pdf' }],
      '/timeoff/leaves': [
        {
          id: '7',
          employee_id: '7',
          leave_type_id: '3',
          start_on: '2026-03-02',
          finish_on: '2026-03-02',
          approved: null,
        },
      ],
    };
    for (const [name, call] of Object.entries(CALLS)) {
      const requests: StandInRequest[] = [];
      const answer = standInFetch(records, requests);
      vi.stubGlobal('fetch', (input: string | URL, init?: RequestInit) =>
        String(input).endsWith('/oauth/token')
          ? Promise.resolve(Response.json({ access_token: 'placeholder', expires_in: 3600 }))
          : answer(input, init)
      );
      api.clearCache();
      // The stand-in knows no answer to a write: only what was asked matters here
      await call().catch(() => undefined);
      sent.set(name, requests);
    }
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('are about the version the server asks for', () => {
    expect(getApiVersion()).toBe(reference.version);
  });

  it('are the same, except for what is known', () => {
    const found = Object.fromEntries(
      [...sent]
        .map(([name, requests]) => [name, [...new Set(requests.flatMap(differences))]] as const)
        .filter(([, list]) => list.length > 0)
    );
    expect(found).toEqual(KNOWN);
  });

  it('were all seen', () => {
    const functions = Object.entries(api).filter(([, value]) => typeof value === 'function');
    expect([...Object.keys(CALLS), ...SILENT].sort()).toEqual(functions.map(([n]) => n).sort());
    const none = [...sent].filter(([, requests]) => requests.length === 0).map(([name]) => name);
    expect(none).toEqual([]);
    // A write that stopped at its first read was not compared
    const reads = [...sent]
      .filter(([, requests]) => requests.every(({ method }) => method === 'GET'))
      .map(([name]) => name);
    expect(reads.filter(name => !/^(list|get|search|count|download)/.test(name))).toEqual([]);
  });
});
