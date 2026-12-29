import { describe, it, expect } from 'vitest';
import { checkConfirmation } from '../../tools/shared.js';
import {
  type OperationName,
  OperationRisk,
  OPERATION_POLICIES,
  requiresConfirmation,
  getWarningMessage,
} from '../../write-safety.js';

describe('Write Safety Module', () => {
  describe('OperationRisk enum', () => {
    it('should have all risk levels', () => {
      expect(OperationRisk.LOW).toBe('low');
      expect(OperationRisk.MEDIUM).toBe('medium');
      expect(OperationRisk.HIGH).toBe('high');
      expect(OperationRisk.CRITICAL).toBe('critical');
    });
  });

  describe('OPERATION_POLICIES', () => {
    it('should require confirmation for every destructive operation tools gate', () => {
      // Regression guard: a delete handler that calls checkConfirmation() with a
      // name missing from OPERATION_POLICIES silently falls through to the
      // permissive default policy, making its `confirm` parameter inert.
      const gatedOperations = [
        'terminate_employee',
        'delete_team',
        'delete_location',
        'delete_shift',
        'delete_project',
        'delete_task',
        'delete_time',
        'delete_job_posting',
        'delete_candidate',
        'delete_application',
        'delete_training',
        'delete_session',
      ];

      for (const operation of gatedOperations) {
        expect(OPERATION_POLICIES[operation], `missing policy for ${operation}`).toBeDefined();
        expect(requiresConfirmation(operation), `${operation} is not gated`).toBe(true);
      }
    });

    it('should have policies for high-risk operations', () => {
      expect(OPERATION_POLICIES.terminate_employee).toBeDefined();
      expect(OPERATION_POLICIES.terminate_employee.risk).toBe(OperationRisk.HIGH);
      expect(OPERATION_POLICIES.terminate_employee.requiresConfirmation).toBe(true);
      expect(OPERATION_POLICIES.terminate_employee.requiresPreview).toBe(true);
    });

    it('should have policies for delete operations', () => {
      expect(OPERATION_POLICIES.delete_team).toBeDefined();
      expect(OPERATION_POLICIES.delete_team.risk).toBe(OperationRisk.HIGH);
      expect(OPERATION_POLICIES.delete_team.requiresConfirmation).toBe(true);

      expect(OPERATION_POLICIES.delete_location).toBeDefined();
      expect(OPERATION_POLICIES.delete_project).toBeDefined();
      expect(OPERATION_POLICIES.delete_candidate).toBeDefined();
    });

    it('should have policies for medium-risk operations', () => {
      expect(OPERATION_POLICIES.create_employee).toBeDefined();
      expect(OPERATION_POLICIES.create_employee.risk).toBe(OperationRisk.MEDIUM);
      expect(OPERATION_POLICIES.create_employee.requiresConfirmation).toBe(false);

      expect(OPERATION_POLICIES.create_team).toBeDefined();
      expect(OPERATION_POLICIES.create_team.risk).toBe(OperationRisk.MEDIUM);
    });

    it('should have policies for low-risk operations', () => {
      expect(OPERATION_POLICIES.update_employee).toBeDefined();
      expect(OPERATION_POLICIES.update_employee.risk).toBe(OperationRisk.LOW);
      expect(OPERATION_POLICIES.update_employee.requiresConfirmation).toBe(false);

      expect(OPERATION_POLICIES.update_team).toBeDefined();
      expect(OPERATION_POLICIES.update_team.risk).toBe(OperationRisk.LOW);
    });

    it('should include impactDescription for each policy', () => {
      const policy = OPERATION_POLICIES.terminate_employee;
      expect(policy.impactDescription).toBeDefined();
      expect(typeof policy.impactDescription).toBe('string');
      expect(policy.impactDescription!.length).toBeGreaterThan(0);
    });

    it('should have policies for core write operations', () => {
      // Employee operations
      expect(OPERATION_POLICIES.create_employee).toBeDefined();
      expect(OPERATION_POLICIES.update_employee).toBeDefined();

      // Team operations
      expect(OPERATION_POLICIES.create_team).toBeDefined();
      expect(OPERATION_POLICIES.update_team).toBeDefined();
      expect(OPERATION_POLICIES.delete_team).toBeDefined();

      // Location operations
      expect(OPERATION_POLICIES.create_location).toBeDefined();
      expect(OPERATION_POLICIES.update_location).toBeDefined();
      expect(OPERATION_POLICIES.delete_location).toBeDefined();

      // Leave operations
      expect(OPERATION_POLICIES.create_leave).toBeDefined();
      expect(OPERATION_POLICIES.update_leave).toBeDefined();
      expect(OPERATION_POLICIES.cancel_leave).toBeDefined();
      expect(OPERATION_POLICIES.approve_leave).toBeDefined();
      expect(OPERATION_POLICIES.reject_leave).toBeDefined();

      // Shift operations
      expect(OPERATION_POLICIES.create_shift).toBeDefined();
      expect(OPERATION_POLICIES.update_shift).toBeDefined();
      expect(OPERATION_POLICIES.delete_shift).toBeDefined();

      // Project operations
      expect(OPERATION_POLICIES.create_project).toBeDefined();
      expect(OPERATION_POLICIES.update_project).toBeDefined();
      expect(OPERATION_POLICIES.delete_project).toBeDefined();

      // Job posting operations
      expect(OPERATION_POLICIES.create_job_posting).toBeDefined();
      expect(OPERATION_POLICIES.delete_job_posting).toBeDefined();

      // Candidate operations
      expect(OPERATION_POLICIES.delete_candidate).toBeDefined();

      // Training operations
      expect(OPERATION_POLICIES.delete_training).toBeDefined();

      // Document operations
      expect(OPERATION_POLICIES.update_document).toBeDefined();
      expect(OPERATION_POLICIES.delete_document).toBeDefined();
    });

    it('should have consistent policy structure', () => {
      for (const [key, policy] of Object.entries(OPERATION_POLICIES)) {
        expect(policy.risk).toBeDefined();
        expect([
          OperationRisk.LOW,
          OperationRisk.MEDIUM,
          OperationRisk.HIGH,
          OperationRisk.CRITICAL,
        ]).toContain(policy.risk);

        expect(typeof policy.requiresConfirmation).toBe('boolean');
        expect(typeof policy.requiresPreview).toBe('boolean');

        // impactDescription is optional but if present should be a string
        if (policy.impactDescription !== undefined) {
          expect(typeof policy.impactDescription).toBe('string');
        }
      }
    });

    it('should require confirmation for all HIGH and CRITICAL risk operations', () => {
      for (const [key, policy] of Object.entries(OPERATION_POLICIES)) {
        if (policy.risk === OperationRisk.HIGH || policy.risk === OperationRisk.CRITICAL) {
          expect(policy.requiresConfirmation).toBe(true);
        }
      }
    });

    it('should require preview for operations that need confirmation', () => {
      for (const [key, policy] of Object.entries(OPERATION_POLICIES)) {
        if (policy.requiresConfirmation) {
          expect(policy.requiresPreview).toBe(true);
        }
      }
    });

    it('should have at least 20 operation policies defined', () => {
      const policyCount = Object.keys(OPERATION_POLICIES).length;
      expect(policyCount).toBeGreaterThanOrEqual(20);
    });

    it('should have proper naming convention for operations', () => {
      for (const key of Object.keys(OPERATION_POLICIES)) {
        // Operation names should be verb_entity format
        expect(key).toMatch(
          /^(create|update|delete|cancel|approve|reject|assign|archive|enroll|advance|terminate|add|remove|upload|clock|backfill)_[a-z_]+$/
        );
      }
    });

    it('should mark delete and terminate operations as high risk', () => {
      // Deletes of small child records are medium risk, but still confirmed.
      const mediumRiskDeletes = ['delete_shift', 'delete_task', 'delete_time', 'delete_session'];

      for (const [key, policy] of Object.entries(OPERATION_POLICIES)) {
        if (!key.startsWith('delete_') && key !== 'terminate_employee') continue;

        if (!mediumRiskDeletes.includes(key)) {
          expect(policy.risk, key).toBe(OperationRisk.HIGH);
        }
        expect(policy.requiresConfirmation, key).toBe(true);
      }
    });
  });

  describe('requiresConfirmation', () => {
    it('should return true for high-risk operations', () => {
      expect(requiresConfirmation('terminate_employee')).toBe(true);
      expect(requiresConfirmation('delete_team')).toBe(true);
      expect(requiresConfirmation('delete_location')).toBe(true);
      expect(requiresConfirmation('delete_project')).toBe(true);
    });

    it('should return false for low-risk operations', () => {
      expect(requiresConfirmation('update_employee')).toBe(false);
      expect(requiresConfirmation('update_team')).toBe(false);
      expect(requiresConfirmation('create_shift')).toBe(false);
    });

    it('should return false for medium-risk operations', () => {
      expect(requiresConfirmation('create_employee')).toBe(false);
      expect(requiresConfirmation('create_team')).toBe(false);
    });

    it('should return false for unknown operations (default policy)', () => {
      expect(requiresConfirmation('unknown_operation')).toBe(false);
    });
  });

  describe('getWarningMessage', () => {
    it('should return warning message for high-risk operations', () => {
      const message = getWarningMessage('terminate_employee');

      expect(message).toBeTruthy();
      expect(message).toContain('**Warning:**');
      expect(message).toContain('high-risk');
      expect(message).toContain('confirm: true');
    });

    it('should return warning message for critical-risk operations', () => {
      const message = getWarningMessage('delete_team');

      expect(message).toBeTruthy();
      expect(message).toContain('**Warning:**');
    });

    it('should return null for low-risk operations', () => {
      const message = getWarningMessage('update_employee');
      expect(message).toBeNull();
    });

    it('should return null for medium-risk operations that need no confirmation', () => {
      const message = getWarningMessage('create_employee');
      expect(message).toBeNull();
    });

    it('should return a real message for medium-risk operations that require confirmation', () => {
      for (const operation of ['delete_shift', 'delete_task', 'delete_time', 'delete_session']) {
        const message = getWarningMessage(operation);
        expect(message, operation).toBeTruthy();
        expect(message, operation).toContain('**Warning:**');
        expect(message, operation).toContain('confirm: true');
      }
    });

    it('should include impact description in message', () => {
      const message = getWarningMessage('terminate_employee');

      expect(message).toBeTruthy();
      const policy = OPERATION_POLICIES.terminate_employee;
      if (policy.impactDescription) {
        expect(message).toContain(policy.impactDescription);
      }
    });

    it('should include confirmation instruction for operations requiring confirmation', () => {
      const message = getWarningMessage('delete_team');

      expect(message).toBeTruthy();
      expect(message).toContain('confirm: true');
    });

    it('should return null for unknown operations (default policy)', () => {
      const message = getWarningMessage('unknown_operation');
      expect(message).toBeNull();
    });
  });
});

describe('checkConfirmation', () => {
  const gated = Object.entries(OPERATION_POLICIES).filter(([, p]) => p.requiresConfirmation);

  it.each(gated.map(([name]) => name as OperationName))('%s asks unless confirm is true', name => {
    expect(checkConfirmation(name).needsConfirmation).toBe(true);
    expect(checkConfirmation(name, false).needsConfirmation).toBe(true);
    expect(checkConfirmation(name, true).needsConfirmation).toBe(false);
  });
});
