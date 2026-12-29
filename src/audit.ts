/**
 * Audit logging for write operations
 *
 * Records every write operation with its entity, changes, outcome and duration.
 *
 * Scope: the trail is held in memory in this process, capped at the most recent
 * 1000 entries, and is not exposed through any tool or resource. It is lost when
 * the process exits. With DEBUG=true each entry is also written to stderr, which
 * is currently the only way to retain it. Treat this as a debugging aid, not a
 * compliance record; FactorialHR's own activity log is the system of record.
 */

import { debug } from './config.js';
import { type Id } from './utils.js';

/**
 * Audit action types for write operations
 */
export enum AuditAction {
  CREATE = 'CREATE',
  UPDATE = 'UPDATE',
  DELETE = 'DELETE',
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
  TERMINATE = 'TERMINATE',
  ARCHIVE = 'ARCHIVE',
  UNARCHIVE = 'UNARCHIVE',
  ASSIGN = 'ASSIGN',
  UNASSIGN = 'UNASSIGN',
}

/**
 * Audit log entry structure
 */
export interface AuditEntry {
  timestamp: string;
  action: AuditAction;
  entityType: string;
  entityId?: Id;
  changes?: Record<string, { from?: unknown; to: unknown }>;
  success: boolean;
  error?: string;
  /** The class of the error, which holds no value of the record */
  errorType?: string;
  durationMs: number;
  idempotencyKey?: string;
}

/**
 * Audit logger class
 *
 * Maintains an in-memory log of recent write operations for debugging.
 * See the note on scope at the top of this file before relying on it.
 */
class AuditLogger {
  private logs: AuditEntry[] = [];
  private readonly maxEntries = 1000; // Keep last 1000 entries in memory

  /**
   * Log an audit entry
   */
  log(entry: AuditEntry): void {
    this.logs.push(entry);

    // Trim old entries
    if (this.logs.length > this.maxEntries) {
      this.logs = this.logs.slice(-this.maxEntries);
    }

    // The debug log leaves this process, so it gets the names of the fields that
    // changed and never their values, which are somebody's personal data. The
    // text of an error can quote them too.
    const status = entry.success ? 'SUCCESS' : 'FAILED';
    const entityRef = entry.entityId ? ` #${entry.entityId}` : '';
    debug(
      `[AUDIT] ${status} ${entry.action} ${entry.entityType}${entityRef} (${entry.durationMs}ms)`,
      {
        fields: entry.changes && Object.keys(entry.changes),
        error: entry.errorType,
      }
    );
  }

  /**
   * Get recent audit logs
   */
  getRecentLogs(limit = 100): AuditEntry[] {
    return this.logs.slice(-limit);
  }

  /**
   * Get logs for a specific entity type
   */
  getLogsByEntityType(entityType: string): AuditEntry[] {
    return this.logs.filter(log => log.entityType === entityType);
  }

  /**
   * Get logs for a specific entity
   */
  getLogsByEntity(entityType: string, entityId: Id): AuditEntry[] {
    return this.logs.filter(log => log.entityType === entityType && log.entityId === entityId);
  }

  /**
   * Clear all logs (useful for testing)
   */
  clear(): void {
    this.logs = [];
  }
}

// Singleton instance
export const auditLogger = new AuditLogger();

/**
 * Helper to wrap write operations with audit logging
 *
 * @param action - The audit action type
 * @param entityType - The type of entity being modified
 * @param entityId - Optional ID of the entity
 * @param operation - The async operation to execute
 * @param changes - Optional changes being made
 * @param idempotencyKey - Optional idempotency key
 * @returns The result of the operation
 */
export async function auditedOperation<T>(
  action: AuditAction,
  entityType: string,
  entityId: Id | undefined,
  operation: () => Promise<T>,
  changes?: Record<string, { from?: unknown; to: unknown }>,
  idempotencyKey?: string
): Promise<T> {
  const startTime = Date.now();

  try {
    const result = await operation();

    auditLogger.log({
      timestamp: new Date().toISOString(),
      action,
      entityType,
      entityId,
      changes,
      success: true,
      durationMs: Date.now() - startTime,
      idempotencyKey,
    });

    return result;
  } catch (error) {
    auditLogger.log({
      timestamp: new Date().toISOString(),
      action,
      entityType,
      entityId,
      changes,
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      errorType: error instanceof Error ? error.name : 'unknown',
      durationMs: Date.now() - startTime,
      idempotencyKey,
    });

    throw error;
  }
}
