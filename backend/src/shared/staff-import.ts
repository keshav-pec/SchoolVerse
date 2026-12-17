import type { ImportIssueLevel, ImportRowStatus, ImportStatus } from './enums';
import type { PaginatedDTO } from './dto';
import type { ImportSummaryDTO } from './student-lifecycle-dto';

/**
 * Importing teaching and non-teaching staff from a CSV file (Module 3). The statuses, limits and summary are the ones the student
 * import uses (`IMPORT_*` in `enums.ts`); only the fields and the problems are its own.
 */

/** `EXISTING_STAFF` are made Active straight away. `NEW_JOINERS` start as Onboarding, like Add Employee. */
export const STAFF_IMPORT_MODES = ['EXISTING_STAFF', 'NEW_JOINERS'] as const;
export type StaffImportMode = (typeof STAFF_IMPORT_MODES)[number];

export const STAFF_IMPORT_FIELDS = [
  'firstName',
  'lastName',
  'employeeCategory',
  'employeeCode',
  'joiningDate',
  'departmentName',
  'designationName',
  'locationName',
  'employmentType',
  'officialEmail',
  'officialPhone',
  'personalEmail',
  'personalPhone',
] as const;
export type StaffImportField = (typeof STAFF_IMPORT_FIELDS)[number];

export const STAFF_IMPORT_FIELD_LABELS: Record<StaffImportField, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  employeeCategory: 'Category',
  employeeCode: 'Employee code',
  joiningDate: 'Joining date',
  departmentName: 'Department',
  designationName: 'Designation',
  locationName: 'Location',
  employmentType: 'Employment type',
  officialEmail: 'Official email',
  officialPhone: 'Official phone',
  personalEmail: 'Personal email',
  personalPhone: 'Personal phone',
};

/** Columns the file must have. Category, department and designation can also be set for everyone on the review screen. */
export const STAFF_IMPORT_REQUIRED_FIELDS: readonly StaffImportField[] = ['firstName', 'joiningDate'];

/** Pick-one fields: they have a list of allowed values, and one wrong value can be changed for every row at once. */
export const STAFF_IMPORT_BULK_FIELDS = ['employeeCategory', 'departmentName', 'designationName', 'locationName'] as const satisfies readonly StaffImportField[];
export type StaffImportBulkField = (typeof STAFF_IMPORT_BULK_FIELDS)[number];

export const STAFF_IMPORT_ISSUE_CODES = [
  'SAMPLE_ROW',
  'NAME_MISSING',
  'LAST_NAME_MISSING',
  'CATEGORY_UNKNOWN',
  'DEPARTMENT_UNKNOWN',
  'DESIGNATION_UNKNOWN',
  'MASTER_OFF',
  'LOCATION_UNKNOWN',
  'JOINING_DATE_INVALID',
  'CODE_INVALID',
  'CODE_TWICE_IN_FILE',
  'CODE_TAKEN',
  'POSSIBLE_DUPLICATE_PERSON',
  'EMAIL_INVALID',
  'PHONE_INVALID',
  'COULD_NOT_ADD',
  'WORK_EMAIL_USED',
  'JOINS_LATER',
  'CODE_WILL_BE_MADE',
] as const;
export type StaffImportIssueCode = (typeof STAFF_IMPORT_ISSUE_CODES)[number];

export interface StaffImportIssueDTO {
  code: StaffImportIssueCode;
  level: ImportIssueLevel;
  field: StaffImportField | null;
  message: string;
  suggestedFix: string;
  /** A must-fix problem the person may decide is fine ("different person"). */
  ignorable?: boolean;
}

export interface StaffImportDTO {
  importId: string;
  fileName: string;
  mode: StaffImportMode;
  status: ImportStatus;
  /** Where a person is placed when their Location cell is empty. */
  locationId: string;
  headers: string[];
  /** Private columns (Aadhaar, PAN, bank, salary, date of birth…) that were not read or kept. */
  ignoredHeaders: string[];
  mapping: Partial<Record<StaffImportField, string | null>>;
  missingRequired: StaffImportField[];
  summary: ImportSummaryDTO;
  createdAt: string;
}

export interface StaffImportRowDTO {
  rowId: string;
  rowNumber: number;
  status: ImportRowStatus;
  values: Partial<Record<StaffImportField, string>>;
  source: Record<string, string>;
  issues: StaffImportIssueDTO[];
  employeeId: string | null;
}
export type StaffImportRowListDTO = PaginatedDTO<StaffImportRowDTO>;

export interface StaffImportIssueValueDTO {
  field: StaffImportBulkField;
  /** What the file says. Empty when the cell is blank. */
  value: string;
  count: number;
  /** The allowed value it is probably meant to be ("Acadmics" → "Academics"). */
  suggestion: string | null;
}

export interface StaffImportIssueGroupDTO {
  code: StaffImportIssueCode;
  level: ImportIssueLevel;
  title: string;
  suggestedFix: string;
  count: number;
  rowNumbers: number[];
  ignorable: boolean;
  values: StaffImportIssueValueDTO[];
}

export interface StaffImportIssuesDTO {
  summary: ImportSummaryDTO;
  groups: StaffImportIssueGroupDTO[];
}

export interface StaffImportPreviewDTO {
  total: number;
  /** Ready rows: the ones that will be imported. */
  eligible: number;
  excluded: number;
  needsAttention: number;
  imported: number;
  correctedRows: number;
  /** Ready rows without a code: each gets the next free one. */
  codesToMake: number;
  mode: StaffImportMode;
  byCategory: { name: string; count: number }[];
  byLocation: { name: string; count: number }[];
}
