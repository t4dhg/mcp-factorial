/**
 * Shared tool utilities and constants
 */

import { getOperationPolicy, getWarningMessage, type OperationName } from '../write-safety.js';
import { attributionPreviewNote } from '../auth/attribution.js';
import type * as z from 'zod';
import { answersQuestion } from './questions.js';
import { isRequired, TAKEN_ARGUMENTS } from './taken-arguments.js';
import { isCalendarDate, type Id } from '../utils.js';

/**
 * Category definitions for tool discovery
 */
export const CATEGORIES = {
  employees: {
    name: 'Employees',
    description: 'Manage employee records',
    actions: ['list', 'get', 'search', 'create', 'update', 'terminate'],
  },
  teams: {
    name: 'Teams',
    description: 'Manage team structure',
    actions: ['list', 'get', 'create', 'update', 'delete'],
  },
  locations: {
    name: 'Locations',
    description: 'Manage company locations',
    actions: ['list', 'get', 'create', 'update', 'delete'],
  },
  contracts: {
    name: 'Contracts',
    description: 'Employee contract and salary data',
    actions: ['list', 'get_with_employee', 'by_job_role', 'by_job_level'],
  },
  time_off: {
    name: 'Time Off',
    description: 'Leave requests and allowances',
    actions: [
      'list_leaves',
      'get_leave',
      'list_types',
      'get_type',
      'list_allowances',
      'create',
      'update',
      'cancel',
      'approve',
      'reject',
    ],
  },
  attendance: {
    name: 'Attendance',
    description: 'Shift records, live clocking and bulk time entry (registro horario)',
    actions: [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'clock_in',
      'clock_out',
      'status',
      'gaps',
      'audit',
      'log_range',
      'log_days',
      'list_edit_requests',
      'create_edit_request',
    ],
    guide: 'factorial://guides/registro-horario',
    prompts: [
      'attendance_audit',
      'attendance_fill',
      'attendance_today',
      'attendance_reconcile',
      'attendance_fill_days',
    ],
  },
  documents: {
    name: 'Documents',
    description: 'Document management and downloads',
    actions: [
      'list_folders',
      'get_folder',
      'list',
      'get',
      'get_by_employee',
      'search',
      'download_payslips',
      'download',
    ],
  },
  job_catalog: {
    name: 'Job Catalog',
    description: 'Job roles and levels',
    actions: ['list_roles', 'get_role', 'list_levels'],
  },
  projects: {
    name: 'Projects',
    description: 'Project management with tasks, workers, and time tracking',
    actions: [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'list_tasks',
      'create_task',
      'update_task',
      'delete_task',
      'list_workers',
      'assign_worker',
      'remove_worker',
      'list_time',
      'create_time',
      'update_time',
      'delete_time',
    ],
  },
  training: {
    name: 'Training',
    description: 'Training programs, sessions, and enrollments',
    actions: [
      'list',
      'get',
      'create',
      'update',
      'delete',
      'list_sessions',
      'create_session',
      'update_session',
      'delete_session',
      'list_enrollments',
      'enroll',
      'unenroll',
    ],
  },
  work_areas: {
    name: 'Work Areas',
    description: 'Work areas within locations',
    actions: ['list', 'get', 'create', 'update', 'archive', 'unarchive'],
  },
  ats: {
    name: 'ATS (Recruiting)',
    description: 'Applicant tracking: job postings, candidates, applications',
    actions: [
      'list_postings',
      'get_posting',
      'create_posting',
      'update_posting',
      'delete_posting',
      'list_candidates',
      'get_candidate',
      'create_candidate',
      'update_candidate',
      'delete_candidate',
      'list_applications',
      'get_application',
      'create_application',
      'update_application',
      'move_application',
      'delete_application',
      'advance_application',
      'list_stages',
    ],
  },
  payroll: {
    name: 'Payroll',
    description: 'Payroll supplements, tax IDs, family situations (read-only)',
    actions: [
      'list_supplements',
      'get_supplement',
      'list_tax_ids',
      'get_tax_id',
      'list_family',
      'get_family',
    ],
  },
} as const;

/** Actions that are offered and cannot succeed at present, as the description of their tool says */
export const NOT_WORKING = new Set([
  'factorial_training enroll',
  'factorial_ats update_application',
  'factorial_ats advance_application',
]);

/** Actions whose request the reference of Factorial does not describe */
export const NOT_DOCUMENTED = new Set([
  'factorial_employees create',
  'factorial_projects update_time',
  'factorial_payroll get_family',
]);

/** Parameters that an action sends and Factorial does not save, as their descriptions say */
export const NOT_SAVED: Record<string, readonly string[]> = {
  'factorial_projects create_time': ['description'],
  'factorial_training create_session': ['max_attendees'],
  'factorial_training update_session': ['max_attendees'],
};

/**
 * Parameters that an action sends and the reference of Factorial does not have
 * for it: it ignores such a field without an error, or saves it all the same
 */
export const MAY_NOT_BE_SAVED: Record<string, readonly string[]> = {
  'factorial_attendance update': ['half_day', 'workable'],
  'factorial_attendance clock_out': ['location_type', 'workplace_id'],
  'factorial_employees update': ['email'],
  'factorial_teams create': ['employee_ids', 'lead_ids'],
  'factorial_teams update': ['employee_ids', 'lead_ids'],
  'factorial_training update_session': ['description'],
  'factorial_work_areas create': ['description'],
  'factorial_work_areas update': ['description'],
};

/**
 * Render one category for factorial_discover.
 *
 * Lives here rather than in tools/index.ts because that module builds the whole
 * server as an import side effect, which a unit test cannot pull in.
 */
export function formatCategory(asked: string): string {
  // The list of categories gives the name of the tool
  const category = asked.trim().replace(/^factorial_/, '');
  const cat = Object.hasOwn(CATEGORIES, category)
    ? CATEGORIES[category as keyof typeof CATEGORIES]
    : undefined;
  if (!cat) {
    return `Error: Unknown category: "${asked}". Available: ${Object.keys(CATEGORIES).join(', ')}`;
  }
  const guide =
    'guide' in cat && cat.guide
      ? `\n\n**Guide:** read the resource ${cat.guide} before a first bulk write.`
      : '';
  const prompts =
    'prompts' in cat && cat.prompts?.length
      ? `\n\n**Prompts:** ${cat.prompts.join(', ')}. Each one pre-reads the facts its procedure ` +
        'starts from and states the exact calls that follow. Each is also readable as the ' +
        `resource factorial://prompts/<name>, for clients that cannot invoke a prompt directly.`
      : '';
  const parameters = (action: string) => {
    if (NOT_WORKING.has(`factorial_${category} ${action}`)) {
      return ': does not work at present and answers with an error';
    }
    const tool = `factorial_${category}`;
    const taken = (TAKEN_ARGUMENTS[tool]?.[action] ?? []).map(name =>
      isRequired(tool, action, name) ? `${name}*` : name
    );
    const doubt = NOT_DOCUMENTED.has(`factorial_${category} ${action}`)
      ? ' (Factorial does not document this request, so it may stop working)'
      : '';
    const lost = NOT_SAVED[`${tool} ${action}`];
    const unsaved = lost ? ` (Factorial does not save ${lost.join(', ')})` : '';
    const unsure = MAY_NOT_BE_SAVED[`${tool} ${action}`];
    const perhaps = unsure
      ? ` (Factorial does not document ${unsure.join(', ')} here, so it may not save ${unsure.length > 1 ? 'them' : 'it'}: the answer says what it shows)`
      : '';
    return (taken.length > 0 ? `: ${taken.join(', ')}` : '') + unsaved + perhaps + doubt;
  };
  return (
    `## ${cat.name}\n\n${cat.description}\n\n**Available actions**, each with the parameters it takes (* always required; send \`confirm\` only after its preview):\n` +
    `${cat.actions.map(a => `- ${a}${parameters(a)}`).join('\n')}\n\n` +
    `**Usage:** factorial_${category}(action: "${cat.actions[0]}", ...)${guide}${prompts}`
  );
}

/** Why an input cannot be sent. Asked before a preview, so none is given a token in vain. */
export function refusalOf({ error }: { error?: z.ZodError }): string | undefined {
  if (!error) return undefined;
  const [{ path, message }] = error.issues;
  return `Error: ${path.join('.')}: ${message}`;
}

/**
 * Check if confirmation is required for a high-risk operation. `confirm` counts
 * only after the question about this record and this change was shown.
 */
export function checkConfirmation(
  operationName: OperationName,
  confirm: boolean | undefined,
  id: Id | undefined,
  change = ''
): { needsConfirmation: true; message: string } | { needsConfirmation: false } {
  const policy = getOperationPolicy(operationName);
  if (policy.requiresConfirmation && !(confirm && answersQuestion(operationName, id, change))) {
    const warning = getWarningMessage(operationName);
    return {
      needsConfirmation: true,
      message:
        // Whose name the write will carry, before asking
        `${warning}\n\n${attributionPreviewNote()}\n\n` +
        (confirm
          ? '`confirm: true` was given, but not as the answer to this question: it was not shown yet, was about something else or was answered already. '
          : '') +
        'Nothing has been changed. To proceed, call this tool again with the same arguments and `confirm: true`.',
    };
  }
  return { needsConfirmation: false };
}

/** What to say first when a day given for a list is not one, so that the list cannot be checked against it */
export function notDays(given: Record<string, string | undefined>, what: string): string {
  const unread = Object.keys(given).filter(name => given[name] && !isCalendarDate(given[name]));
  return unread.length === 0
    ? ''
    : `Not a real day in the form YYYY-MM-DD: ${unread.join(', ')}. It was sent to Factorial as it is, ` +
        `and this list was not checked against it, so ${what} can be missing or outside it.\n\n`;
}
