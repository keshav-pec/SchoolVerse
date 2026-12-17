import { Schema, model } from 'mongoose';
import { IMPORT_ROW_STATUSES, IMPORT_STATUSES, STAFF_IMPORT_MODES, type ImportRowStatus, type ImportStatus, type StaffImportField, type StaffImportIssueDTO, type StaffImportMode } from '@shared';
import { auditFields, baseSchemaOptions, uuidPrimaryKey, type AuditFields, type BaseDoc } from '../../db/plugins/base';
import { tenantScopePlugin } from '../../db/plugins/tenant-scope';

/** An uploaded staff file and its rows. Same shape as the student import (`students/records.models.ts`). */
export interface StaffImportDoc extends BaseDoc, AuditFields {
  tenantId: string;
  schoolId: string;
  fileName: string;
  /** SHA-256 of the file. With the row number it makes a row's idempotency key. */
  fileHash: string;
  mode: StaffImportMode;
  status: ImportStatus;
  /** Where a person is placed when their Location cell is empty. */
  locationId: string;
  headers: string[];
  /** Private columns that were dropped on upload. Only their names are kept. */
  ignoredHeaders: string[];
  mapping: Partial<Record<StaffImportField, string | null>>;
  rowCount: number;
  committedAt: Date | null;
  /** Set while a commit request runs, so a second one for the same file waits. Expires on its own if the server stops mid-way. */
  commitLockUntil: Date | null;
}

const importSchema = new Schema<StaffImportDoc>(
  {
    ...uuidPrimaryKey,
    tenantId: { type: String, required: true, immutable: true },
    schoolId: { type: String, required: true, immutable: true },
    fileName: { type: String, required: true, maxlength: 120 },
    fileHash: { type: String, required: true },
    mode: { type: String, enum: STAFF_IMPORT_MODES, required: true },
    status: { type: String, enum: IMPORT_STATUSES, default: 'UPLOADED', required: true },
    locationId: { type: String, required: true },
    headers: { type: [String], default: [] },
    ignoredHeaders: { type: [String], default: [] },
    mapping: { type: Schema.Types.Mixed, default: {} },
    rowCount: { type: Number, default: 0 },
    committedAt: { type: Date, default: null },
    commitLockUntil: { type: Date, default: null },
    ...auditFields,
  },
  { ...baseSchemaOptions('staff_imports'), minimize: false },
);
importSchema.index({ tenantId: 1, createdAt: -1 });
importSchema.plugin(tenantScopePlugin);

export const StaffImport = model<StaffImportDoc>('StaffImport', importSchema);

export interface StaffImportRowDoc extends BaseDoc {
  tenantId: string;
  importId: string;
  rowNumber: number;
  /** The file's own cells, by header. */
  raw: Record<string, string>;
  /** Corrections made in the app, by field. They win over the file. */
  fixes: Partial<Record<StaffImportField, string>>;
  status: ImportRowStatus;
  issues: StaffImportIssueDTO[];
  /** "Different person", tied to the name it was accepted for, so a changed name asks again. */
  acknowledged: string[];
  employeeId: string | null;
  /** File hash + row number. Set in the transaction that adds the employee, so a retry skips the row. */
  idempotencyKey: string | null;
}

const rowSchema = new Schema<StaffImportRowDoc>(
  {
    ...uuidPrimaryKey,
    tenantId: { type: String, required: true, immutable: true },
    importId: { type: String, required: true, immutable: true },
    rowNumber: { type: Number, required: true, immutable: true },
    raw: { type: Schema.Types.Mixed, default: {} },
    fixes: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: IMPORT_ROW_STATUSES, default: 'NEEDS_ATTENTION', required: true },
    issues: { type: Schema.Types.Mixed, default: [] },
    acknowledged: { type: [String], default: [] },
    employeeId: { type: String, default: null },
    idempotencyKey: { type: String, default: null },
  },
  { ...baseSchemaOptions('staff_import_rows'), minimize: false },
);
rowSchema.index({ tenantId: 1, importId: 1, rowNumber: 1 }, { unique: true });
rowSchema.index({ tenantId: 1, importId: 1, status: 1 });
rowSchema.index({ tenantId: 1, idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }, name: 'one_staff_import_per_row_key' });
rowSchema.plugin(tenantScopePlugin);

export const StaffImportRow = model<StaffImportRowDoc>('StaffImportRow', rowSchema);
