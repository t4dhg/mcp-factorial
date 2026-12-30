/**
 * TypeScript types for MCP FactorialHR
 *
 * Re-exports types from schemas for backward compatibility
 * and adds additional utility types.
 */
import { type Id } from './utils.js';

// Re-export all types from schemas
export type {
  Employee,
  Team,
  Location,
  Contract,
  ContractSummary,
  Leave,
  LeaveType,
  Allowance,
  Shift,
  Folder,
  Document,
  JobRole,
  JobLevel,
} from './schemas.js';

// Re-export pagination types
export type {
  PaginationInput,
  PaginationParams,
  PaginationMeta,
  PaginatedResponse,
} from './pagination.js';

/**
 * Half day values as the API serialises them (Factorial's spelling)
 */
export type HalfDay = 'beggining_of_day' | 'end_of_day';

/**
 * Options for listing employees
 */
export interface ListEmployeesOptions {
  /** Words of a name or an email */
  query?: string;
  team_id?: Id;
  location_id?: Id;
  manager_id?: Id;
  page?: number;
  limit?: number;
  /** First and last day, YYYY-MM-DD, of the date that seniority counts from */
  joined_from?: string;
  joined_to?: string;
  left_from?: string;
  left_to?: string;
  /** Leave out who is not active, whose last day has passed, or of whom it is not known */
  only_active?: boolean;
  /** 1 to 12: whose birthday is in that month, the first day first */
  birthday_month?: number;
}

/**
 * Options for listing leaves
 */
export interface ListLeavesOptions {
  leave_type_id?: Id;
  /** Filter by employee IDs (employee_ids[]) */
  employee_ids?: Id[];
  /** Only requests that nobody has decided or cancelled */
  pending?: boolean;
  /** Leaves overlapping the window starting on this date (YYYY-MM-DD) */
  from?: string;
  /** Leaves overlapping the window ending on this date (YYYY-MM-DD) */
  to?: string;
  page?: number;
  limit?: number;
}

/**
 * Options for listing shifts
 *
 * Only filters the API honours are listed. /attendance/shifts ignores
 * `employee_id` (singular), `clock_in_gte`, `clock_in_lte`, `page` and
 * `limit`, and returns every matching record with `paginateable: false`, so
 * page and limit are applied client-side.
 */
export interface ListShiftsOptions {
  employee_ids?: Id[];
  start_on?: string;
  end_on?: string;
  ids?: Id[];
  updated_at?: string;
  workable?: boolean;
  half_day?: HalfDay;
  page?: number;
  limit?: number;
}

/**
 * Options for the per-day attendance summaries (estimated_times, worked_times)
 */
export interface DailyTimesOptions {
  employee_ids: Id[];
  start_on: string;
  end_on: string;
}

/**
 * Options for listing documents
 */
export interface ListDocumentsOptions {
  folder_id?: Id;
  employee_id?: Id;
  page?: number;
  limit?: number;
}

/**
 * Legacy ApiError type (for backward compatibility)
 */
export interface ApiError {
  error: string;
  message: string;
  status: number;
}
