/**
 * Write operation safety and risk classification
 *
 * Provides risk levels and policies for write operations to help
 * determine which operations require confirmation or special handling.
 */

/**
 * Risk levels for write operations
 */
export enum OperationRisk {
  /** Low risk - minor updates, safe to execute without confirmation */
  LOW = 'low',
  /** Medium risk - creates or significant updates, preview recommended */
  MEDIUM = 'medium',
  /** High risk - deletes, terminates, affects multiple records */
  HIGH = 'high',
  /** Critical risk - irreversible bulk operations, require explicit confirmation */
  CRITICAL = 'critical',
}

/**
 * Policy for a write operation
 */
export interface OperationPolicy {
  /** Risk level of the operation */
  risk: OperationRisk;
  /** Whether explicit confirmation is required */
  requiresConfirmation: boolean;
  /**
   * Whether to show a preview before executing
   *
   * Not currently consumed anywhere: no code path reads this field. It records
   * an intent for a preview step that does not exist yet.
   */
  requiresPreview: boolean;
  /** Maximum number of records that can be affected in batch */
  maxBatchSize?: number;
  /** Cooldown period in ms between repeated operations */
  cooldownMs?: number;
  /** Human-readable description of the operation's impact */
  impactDescription?: string;
}

/**
 * The rule approve and reject share. A pending leave belongs to the approver
 * named on the employee's record, whatever the credential would let through.
 */
const APPROVER_RULE =
  "Only the request's own time-off approver should decide it: a leave routed to someone else " +
  'is refused unless override_approver and override_reason are given, which is gated by a ' +
  'confirmation token';

/**
 * Default policies for write operations
 */
const POLICIES = {
  // Employee operations
  create_employee: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new employee record in the system',
  },
  repeat_employee: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Creates an employee who may be in the system already',
  },
  update_employee: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      'Changes the email or the manager of an employee, and with them who gets their messages and who decides for them',
  },
  terminate_employee: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Terminates employee, revoking access and removing from active lists',
  },

  // Team operations
  create_team: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new team',
  },
  update_team: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Replaces the whole list of members or leads of the team',
  },
  delete_team: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the team and removes all member associations',
  },
  add_team_member: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Adds an employee to the team',
  },
  remove_team_member: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Removes an employee from the team',
  },

  // Location operations
  create_location: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new office location',
  },
  update_location: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Updates location information',
  },
  delete_location: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the location and removes employee associations',
  },

  // Leave operations
  create_leave: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new leave request',
  },
  update_leave: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Updates leave request details',
  },
  cancel_leave: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Cancels the leave request',
  },
  approve_leave: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: `Approves the leave request, deducting from allowance. ${APPROVER_RULE}`,
  },
  reject_leave: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: `Rejects the leave request. ${APPROVER_RULE}`,
  },

  // Shift operations
  create_shift: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Creates an attendance shift record',
  },
  update_shift: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Updates shift clock in/out times',
  },
  delete_shift: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the shift record',
  },
  clock_in: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Opens a shift for an employee at the current time',
  },
  clock_out: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Closes the open shift of an employee at the current time',
  },
  backfill_shifts: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      'Writes many attendance records for one employee at once. Gated by a confirmation token bound ' +
      'to the previewed plan (the preview names the person, the dates and the totals), not by confirm: true.',
  },

  create_edit_request: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription:
      'Files a request to change a timesheet, which notifies whoever approves them. Gated by a ' +
      'confirmation token bound to the previewed request, not by confirm: true.',
  },

  // Document operations
  upload_document: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Uploads a new document',
  },
  update_document: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: false,
    impactDescription: 'Updates document metadata',
  },
  delete_document: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Permanently deletes the document',
  },

  // Project operations
  create_project: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new project',
  },
  update_project: {
    risk: OperationRisk.LOW,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Updates project details',
  },
  delete_project: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      'Deletes the project. Factorial calls it a soft delete and does not say what happens to its tasks and time records',
  },
  delete_task: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the project task',
  },
  create_time_of_two_people: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Records the time of one person for the project work of another',
  },
  delete_time: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the time record',
  },
  remove_project_worker: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      "Ends the employee's assignment to the project. Time records are recorded against this assignment",
  },

  // ATS operations
  create_job_posting: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: false,
    requiresPreview: true,
    impactDescription: 'Creates a new job posting',
  },
  create_public_job_posting: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Makes a job posting that people outside the company can see',
  },
  delete_job_posting: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the job posting and all applications',
  },
  delete_candidate: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Permanently deletes the candidate record',
  },
  move_application: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      'Moves the application to another phase of its job posting. Factorial then runs what is set up for that move, which can send emails to the candidate',
  },
  delete_application: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription:
      "Permanently deletes the application, removing the candidate from the job posting's pipeline",
  },

  // Training operations
  delete_training: {
    risk: OperationRisk.HIGH,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the training program and all enrollments',
  },
  delete_session: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: 'Deletes the training session',
  },
  remove_enrollment: {
    risk: OperationRisk.MEDIUM,
    requiresConfirmation: true,
    requiresPreview: true,
    impactDescription: "Deletes the employee's enrollment record for the training",
  },
} satisfies Record<string, OperationPolicy>;

/**
 * Names of operations that have an explicit policy defined above
 *
 * Confirmation gates take this type rather than a bare string, so gating an
 * operation that has no policy entry is a compile error instead of a silent
 * fall-through to the permissive default policy.
 */
export type OperationName = keyof typeof POLICIES;

export const OPERATION_POLICIES: Record<string, OperationPolicy> = POLICIES;

/**
 * Get the policy for an operation
 */
export function getOperationPolicy(operationName: string): OperationPolicy {
  return (
    OPERATION_POLICIES[operationName] ?? {
      risk: OperationRisk.MEDIUM,
      requiresConfirmation: false,
      requiresPreview: true,
      impactDescription: 'Modifies data in FactorialHR',
    }
  );
}

/**
 * Check if an operation requires confirmation
 */
export function requiresConfirmation(operationName: string): boolean {
  return getOperationPolicy(operationName).requiresConfirmation;
}

/**
 * Get a warning message for high-risk operations, and for any operation that
 * requires confirmation regardless of its risk level
 */
export function getWarningMessage(operationName: string): string | null {
  const policy = getOperationPolicy(operationName);

  const isHighRisk = policy.risk === OperationRisk.HIGH || policy.risk === OperationRisk.CRITICAL;

  if (isHighRisk || policy.requiresConfirmation) {
    return (
      `**Warning:** This is a ${policy.risk}-risk operation. ${policy.impactDescription}. ` +
      (policy.requiresConfirmation
        ? 'Please confirm by setting `confirm: true`.'
        : 'Please review carefully before proceeding.')
    );
  }

  return null;
}
