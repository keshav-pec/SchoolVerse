import { createHash, randomUUID } from 'node:crypto';
import { ZodError } from 'zod';
import {
  createEmployeeSchema,
  EMPLOYEE_CATEGORIES,
  EMPLOYEE_CATEGORY_LABELS,
  EMPLOYEE_CODE_FORMAT_MESSAGE,
  EMPLOYEE_CODE_PATTERN,
  EMPLOYEE_CODE_PREFIXES,
  IMPORT_COMMIT_BATCH,
  IMPORT_MAX_ROWS,
  normalizePhone,
  optionalEmailSchema,
  STAFF_IMPORT_BULK_FIELDS,
  STAFF_IMPORT_FIELD_LABELS,
  STAFF_IMPORT_FIELDS,
  STAFF_IMPORT_REQUIRED_FIELDS,
  type BulkFixStaffImportData,
  type CommitImportData,
  type CreateStaffImportFields,
  type ExcludeImportRowsData,
  type FixStaffImportRowData,
  type ImportBulkFixResultDTO,
  type ImportCommitResultDTO,
  type ImportIssueLevel,
  type ImportRowIdsData,
  type ImportRowsChangedDTO,
  type ImportRowsQuery,
  type ImportSummaryDTO,
  type MapStaffImportData,
  type MasterLocationDTO,
  type StaffImportBulkField,
  type StaffImportDTO,
  type StaffImportField,
  type StaffImportIssueCode,
  type StaffImportIssueDTO,
  type StaffImportIssuesDTO,
  type StaffImportIssueValueDTO,
  type StaffImportPreviewDTO,
  type StaffImportRowDTO,
  type StaffImportRowListDTO,
} from '@shared';
import { logger } from '../../core/logger';
import { AppError } from '../../core/errors';
import { toIso } from '../../core/objects';
import { duplicateKeyFields } from '../../db/errors';
import { withTransaction } from '../../db/transaction';
import { toCsv } from '../../platform/identity/csv';
import { scanFile } from '../../platform/identity/file-checks';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { masterService } from '../master/master.service';
import { getCurrentSchool } from '../school/school.service';
import { auditScopeOf, recordStaffAudit } from './audit';
import { Employee, LIVE_EMPLOYEE_STATUSES } from './employee.model';
import { createEmployee, nextFreeCode } from './employee.service';
import { StaffImport, StaffImportRow, type StaffImportDoc, type StaffImportRowDoc } from './import.models';
import { closest, isExcelNumber, matchKey, norm, parseCategory, parseJoiningDate, readEmploymentType, readName, readPhone, readStaffFile, suggestStaffMapping } from './import-rules';
import { applyEmployeeStatus } from './lifecycle.service';
import { Department, Designation, type StaffMasterDoc } from './master.model';
import { Person, type PersonDoc } from './person.model';
import { todayFor } from './status';

/**
 * Importing staff from a CSV file. It works like the student import: the file is read once and its rows kept, the admin matches
 * columns, every row is checked, and only READY rows are added. Each person goes through `createEmployee`, so the rules are exactly
 * those of Add Employee, and the row is marked imported in the same transaction: a person can never be added twice or half.
 * No login is created. No person's value is logged or audited.
 */

// ───────────────────────────────────────────────────────────── messages

const ISSUES: Record<StaffImportIssueCode, { level: ImportIssueLevel; title: string; fix: string }> = {
  SAMPLE_ROW: { level: 'ERROR', title: 'Example row from the sample file', fix: 'Leave this row out. It is only there to show how to fill the sheet.' },
  NAME_MISSING: { level: 'ERROR', title: 'Name is missing', fix: 'Press Fix Row and type the name.' },
  LAST_NAME_MISSING: { level: 'ERROR', title: 'Last name is missing', fix: 'Press Fix Row and add the last name.' },
  CATEGORY_UNKNOWN: { level: 'ERROR', title: 'Category is missing or not known', fix: 'Choose Teaching staff or Non-teaching staff.' },
  DEPARTMENT_UNKNOWN: { level: 'ERROR', title: 'Department is missing or not on your list', fix: 'Choose one from your list, or add it as a new department.' },
  DESIGNATION_UNKNOWN: { level: 'ERROR', title: 'Designation is missing or not on your list', fix: 'Choose one from your list, or add it as a new designation.' },
  MASTER_OFF: { level: 'ERROR', title: 'Department or designation is inactive', fix: 'Choose another one, or activate it in Departments & Designations and press Check Again.' },
  LOCATION_UNKNOWN: { level: 'ERROR', title: 'Location not found', fix: 'Choose one of your active locations.' },
  JOINING_DATE_INVALID: { level: 'ERROR', title: 'Joining date is missing or not a real date', fix: 'Write the day first, for example 01/04/2019.' },
  CODE_INVALID: { level: 'ERROR', title: 'Employee code has characters we cannot use', fix: 'Use letters, numbers, hyphens or slashes. Or leave it empty and we will make one.' },
  CODE_TWICE_IN_FILE: { level: 'ERROR', title: 'The same employee code is used twice in the file', fix: 'Give each person their own code. Or leave it empty and we will make one.' },
  CODE_TAKEN: { level: 'ERROR', title: 'Employee code is already used in your school', fix: 'If this person is already added, leave the row out. If not, change the code or leave it empty.' },
  POSSIBLE_DUPLICATE_PERSON: { level: 'ERROR', title: 'Looks like someone who is already added', fix: 'If it is the same person, leave the row out. If it is someone else with the same name, press Different Person.' },
  EMAIL_INVALID: { level: 'ERROR', title: 'Email is not valid', fix: 'Write it like name@school.edu.in, or leave it empty.' },
  PHONE_INVALID: { level: 'ERROR', title: 'Phone number is not valid', fix: 'Write 10 digits, for example 98765 43210, or leave it empty.' },
  COULD_NOT_ADD: { level: 'ERROR', title: 'This person could not be added', fix: 'Fix the row, then press Check Again.' },
  WORK_EMAIL_USED: { level: 'WARNING', title: 'Official email is used by more than one person', fix: 'You can still import. Each person needs their own email before you create their login.' },
  JOINS_LATER: { level: 'INFO', title: 'Joins on a later date', fix: 'Nothing to do. They are added as Onboarding. Activate them when they join.' },
  CODE_WILL_BE_MADE: { level: 'INFO', title: 'No employee code, so we will make one', fix: 'Nothing to do. Each person gets the next free code, such as FAC-015 or STF-008.' },
};

/** The two example people in the sample file. A row with one of these names is the example itself, never a real person. */
const SAMPLE_PEOPLE = [
  { first: 'Example', last: 'Teacher' },
  { first: 'Example', last: 'Accountant' },
] as const;

const emailOf = (value: string) => optionalEmailSchema.safeParse(value);

// ───────────────────────────────────────────────────────────── helpers

async function loadImport(ctx: ServiceContext, importId: string): Promise<StaffImportDoc> {
  const doc = await StaffImport.findOne({ _id: importId, tenantId: ctx.tenantId }).lean<StaffImportDoc>();
  if (!doc) throw AppError.notFound('Import not found.');
  return doc;
}

type RowCells = Pick<StaffImportRowDoc, 'raw' | 'fixes'>;
type ColumnMap = Pick<StaffImportDoc, 'mapping'>;

/** The value a row will use for a field: a correction made in the app wins over the file's own cell. */
function valueOf(doc: ColumnMap, row: RowCells, field: StaffImportField): string {
  const fixed = row.fixes?.[field];
  if (fixed !== undefined) return fixed.trim();
  const header = doc.mapping?.[field];
  return header ? (row.raw?.[header] ?? '').trim() : '';
}

function valuesOf(doc: ColumnMap, row: RowCells): Partial<Record<StaffImportField, string>> {
  return Object.fromEntries(STAFF_IMPORT_FIELDS.map((f) => [f, valueOf(doc, row, f)] as const).filter(([, v]) => v !== ''));
}

const missingRequired = (mapping: StaffImportDoc['mapping']): StaffImportField[] => STAFF_IMPORT_REQUIRED_FIELDS.filter((f) => !mapping?.[f]);
const nameOf = (doc: ColumnMap, row: RowCells) => readName(valueOf(doc, row, 'firstName'), valueOf(doc, row, 'lastName'));
const personKey = (n: { first: string; middle?: string | null; last: string }) => norm([n.first, n.middle, n.last].filter(Boolean).join(' '));
const acceptedKey = (key: string) => `POSSIBLE_DUPLICATE_PERSON:${key}`;
const isBulkField = (f: StaffImportField): f is StaffImportBulkField => (STAFF_IMPORT_BULK_FIELDS as readonly string[]).includes(f);

async function summaryOf(ctx: ServiceContext, importId: string, total: number): Promise<ImportSummaryDTO> {
  const grouped = await StaffImportRow.aggregate<{ _id: string; n: number }>([{ $match: { tenantId: ctx.tenantId, importId } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
  const n = (s: string) => grouped.find((g) => g._id === s)?.n ?? 0;
  const text = (value: number) => value.toLocaleString('en-IN');
  const needs = n('NEEDS_ATTENTION');
  const message = `${text(total)} row${total === 1 ? '' : 's'}: ${text(n('READY'))} ready, ${text(needs)} need${needs === 1 ? 's' : ''} attention${n('IMPORTED') > 0 ? `, ${text(n('IMPORTED'))} imported` : ''}${n('EXCLUDED') > 0 ? `, ${text(n('EXCLUDED'))} left out` : ''}`;
  return { total, ready: n('READY'), needsAttention: needs, imported: n('IMPORTED'), skipped: n('SKIPPED'), excluded: n('EXCLUDED'), message };
}

async function toImportDTO(ctx: ServiceContext, doc: StaffImportDoc): Promise<StaffImportDTO> {
  return {
    importId: doc._id,
    fileName: doc.fileName,
    mode: doc.mode,
    status: doc.status,
    locationId: doc.locationId,
    headers: doc.headers,
    ignoredHeaders: doc.ignoredHeaders ?? [],
    mapping: doc.mapping ?? {},
    missingRequired: missingRequired(doc.mapping),
    summary: await summaryOf(ctx, doc._id, doc.rowCount),
    createdAt: toIso(doc.createdAt)!,
  };
}

const audit = (ctx: ServiceContext, db: import('mongoose').ClientSession, importId: string, action: string, metadata: Record<string, unknown>) =>
  recordStaffAudit(auditScopeOf(ctx), db, { entityType: 'staff_import', entityId: importId, action: `staff_import.${action}`, employeeId: null, metadata });

// ───────────────────────────────────────────────────────────── the sample file

/** Two example rows that use this school's own departments, designations and campus, so the file imports as it is written. */
export async function templateCsv(ctx: ServiceContext): Promise<string> {
  const [departments, designations, primary] = await Promise.all([activeMasters(ctx, 'department'), activeMasters(ctx, 'designation'), masterService.getPrimaryLocation(ctx)]);
  const pick = (list: StaffMasterDoc[], wanted: RegExp, fallback: string) => list.find((m) => wanted.test(m.name))?.name ?? list[0]?.name ?? fallback;
  const campus = primary?.displayName ?? '';
  const [teacher, accountant] = SAMPLE_PEOPLE;
  const rows = [
    [teacher.first, teacher.last, EMPLOYEE_CATEGORY_LABELS.FACULTY, '', '01/04/2019', pick(departments, /academic/i, 'Academics'), pick(designations, /^(pgt|tgt|prt)$/i, 'PGT'), campus, 'Permanent', 'teacher@example.com', '98765 43210', '', ''],
    [accountant.first, accountant.last, EMPLOYEE_CATEGORY_LABELS.NON_TEACHING_STAFF, '', '15/06/2022', pick(departments, /account/i, 'Accounts'), pick(designations, /account/i, 'Accountant'), campus, 'Contract', 'accounts@example.com', '98765 43211', '', ''],
  ];
  return `\uFEFF${toCsv(STAFF_IMPORT_FIELDS.map((f) => STAFF_IMPORT_FIELD_LABELS[f]), rows)}`;
}

// ───────────────────────────────────────────────────────────── upload and column matching

export async function createImport(ctx: ServiceContext, file: { buffer: Buffer; originalname?: string } | undefined, fields: CreateStaffImportFields): Promise<StaffImportDTO> {
  if (!file || file.buffer.length === 0) throw new AppError('FILE_REQUIRED');
  if (!(await scanFile(file.buffer)).clean) throw new AppError('FILE_REJECTED');
  const school = await getCurrentSchool(ctx);
  if (!school) throw AppError.notFound('Set up the school profile before adding staff.');
  await masterService.assertOperationalLocation(ctx, fields.locationId);
  const { headers, ignoredHeaders, rows } = readStaffFile(file.buffer, IMPORT_MAX_ROWS);
  const mapping = suggestStaffMapping(headers);
  const fileHash = createHash('sha256').update(file.buffer).digest('hex');
  const name = (file.originalname ?? 'staff.csv').replace(/[^\w .-]+/g, '_').slice(0, 120) || 'staff.csv';

  const id = await withTransaction(async (db) => {
    const [doc] = await StaffImport.create(
      [{ tenantId: ctx.tenantId, schoolId: school._id, fileName: name, fileHash, mode: fields.mode, status: missingRequired(mapping).length === 0 ? 'MAPPED' : 'UPLOADED', locationId: fields.locationId, headers, ignoredHeaders, mapping, rowCount: rows.length, createdBy: ctx.userId, updatedBy: ctx.userId }],
      { session: db },
    );
    await StaffImportRow.insertMany(
      rows.map((raw, i) => ({ _id: randomUUID(), tenantId: ctx.tenantId, importId: doc!._id, rowNumber: i + 2, raw, fixes: {}, status: 'NEEDS_ATTENTION', issues: [] })),
      { session: db },
    );
    await audit(ctx, db, doc!._id, 'created', { mode: fields.mode, rows: rows.length, ignoredColumns: ignoredHeaders.length });
    return doc!._id;
  });
  return getImport(ctx, id);
}

export async function listImports(ctx: ServiceContext): Promise<StaffImportDTO[]> {
  const docs = await StaffImport.find({ tenantId: ctx.tenantId }).sort({ createdAt: -1 }).limit(20).lean<StaffImportDoc[]>();
  return Promise.all(docs.map((d) => toImportDTO(ctx, d)));
}

export async function getImport(ctx: ServiceContext, importId: string): Promise<StaffImportDTO> {
  return toImportDTO(ctx, await loadImport(ctx, importId));
}

export async function mapImport(ctx: ServiceContext, importId: string, data: MapStaffImportData): Promise<StaffImportDTO> {
  const doc = await loadImport(ctx, importId);
  if (doc.status === 'COMMITTED') throw new AppError('IMPORT_NOT_READY', 'This file has already been imported.');
  const mapping: StaffImportDoc['mapping'] = {};
  const used = new Map<string, StaffImportField>();
  for (const [field, header] of Object.entries(data.mapping) as [StaffImportField, string | null][]) {
    if (!header) {
      mapping[field] = null;
      continue;
    }
    const label = STAFF_IMPORT_FIELD_LABELS[field];
    if (!doc.headers.includes(header)) throw new AppError('VALIDATION_FAILED', `The column chosen for ${label} is not in the file.`, { fields: { [field]: 'This column is not in the file.' } });
    const other = used.get(header);
    if (other) throw new AppError('VALIDATION_FAILED', `“${header}” is chosen for both ${STAFF_IMPORT_FIELD_LABELS[other]} and ${label}. Choose a different column for one of them.`, { fields: { [field]: 'This column is already used for another field.' } });
    used.set(header, field);
    mapping[field] = header;
  }
  await withTransaction(async (db) => {
    await StaffImport.updateOne({ _id: importId, tenantId: ctx.tenantId }, { $set: { mapping, status: missingRequired(mapping).length === 0 ? 'MAPPED' : 'UPLOADED', updatedBy: ctx.userId } }, { session: db });
    // A new match changes what every row means, so rows go back to "to be checked".
    await StaffImportRow.updateMany({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] } }, { $set: { status: 'NEEDS_ATTENTION', issues: [] } }, { session: db });
    await audit(ctx, db, importId, 'mapped', { mapped: used.size });
  });
  return getImport(ctx, importId);
}

// ───────────────────────────────────────────────────────────── checking the rows

/** A list a cell is matched against, by name or by code, ignoring case, spaces and punctuation. */
interface Lookup<T> {
  byKey: Map<string, T>;
  names: string[];
}

interface World {
  today: string;
  departments: Lookup<StaffMasterDoc>;
  designations: Lookup<StaffMasterDoc>;
  locations: Lookup<MasterLocationDTO>;
  defaultLocation: MasterLocationDTO | undefined;
  takenCodes: Set<string>;
  /** Name → employee code of someone who works here now. */
  people: Map<string, string>;
  workEmails: Set<string>;
}

const activeMasters = (ctx: ServiceContext, kind: 'department' | 'designation') =>
  (kind === 'department' ? Department : Designation).find({ tenantId: ctx.tenantId, status: 'ACTIVE' }).collation({ locale: 'en', strength: 2 }).sort({ name: 1 }).lean<StaffMasterDoc[]>();

function lookup<T>(items: readonly T[], keys: (item: T) => string[], label: (item: T) => string, usable: (item: T) => boolean = () => true): Lookup<T> {
  const byKey = new Map<string, T>();
  // Names before codes, and usable entries before switched-off ones, so the best match wins when two share a spelling.
  for (const item of [...items].sort((a, b) => Number(usable(b)) - Number(usable(a)))) for (const k of keys(item).slice(0, 1)) if (!byKey.has(matchKey(k))) byKey.set(matchKey(k), item);
  for (const item of items) for (const k of keys(item).slice(1)) if (!byKey.has(matchKey(k))) byKey.set(matchKey(k), item);
  return { byKey, names: items.filter(usable).map(label) };
}

const isActive = (m: StaffMasterDoc) => m.status === 'ACTIVE';

/** The word a location's name often ends with, which people leave out in a sheet. */
const LOCATION_SUFFIX = /\s+(campus|branch|wing|site|school)$/i;

async function buildLookups(ctx: ServiceContext, doc: Pick<StaffImportDoc, 'locationId'>) {
  const [departments, designations, locations] = await Promise.all([
    Department.find({ tenantId: ctx.tenantId }).lean<StaffMasterDoc[]>(),
    Designation.find({ tenantId: ctx.tenantId }).lean<StaffMasterDoc[]>(),
    masterService.listLocations(ctx, 'operational'),
  ]);
  const masters = (list: StaffMasterDoc[]) => lookup(list, (m) => [m.name, m.code], (m) => m.name, isActive);
  // People write "Mohali" for "Mohali Campus". The short name counts only when no other location has the same one.
  const shortName = (l: MasterLocationDTO) => matchKey(l.displayName.replace(LOCATION_SUFFIX, ''));
  const shortCount = new Map<string, number>();
  for (const l of locations) shortCount.set(shortName(l), (shortCount.get(shortName(l)) ?? 0) + 1);
  const locationKeys = (l: MasterLocationDTO) => [l.displayName, l.locationCode, ...(shortName(l) && shortCount.get(shortName(l)) === 1 ? [shortName(l)] : [])];
  return {
    departments: masters(departments),
    designations: masters(designations),
    locations: lookup(locations, locationKeys, (l) => l.displayName),
    defaultLocation: locations.find((l) => l.locationId === doc.locationId),
  };
}

async function buildWorld(ctx: ServiceContext, doc: StaffImportDoc): Promise<World> {
  const [lookups, today, employees] = await Promise.all([
    buildLookups(ctx, doc),
    todayFor(ctx),
    Employee.find({ tenantId: ctx.tenantId, schoolId: doc.schoolId }).select('personId employeeCode status officialEmail').lean<{ personId: string; employeeCode: string; status: string; officialEmail: string | null }[]>(),
  ]);
  const live = employees.filter((e) => (LIVE_EMPLOYEE_STATUSES as readonly string[]).includes(e.status));
  const codeOfPerson = new Map(live.map((e) => [e.personId, e.employeeCode]));
  const people = await Person.find({ tenantId: ctx.tenantId, _id: { $in: [...codeOfPerson.keys()] } }).select('legalFirstName legalMiddleName legalLastName').lean<PersonDoc[]>();
  return {
    ...lookups,
    today,
    takenCodes: new Set(employees.map((e) => e.employeeCode.toUpperCase())),
    people: new Map(people.map((p) => [personKey({ first: p.legalFirstName, middle: p.legalMiddleName, last: p.legalLastName }), codeOfPerson.get(p._id)!])),
    workEmails: new Set(live.flatMap((e) => (e.officialEmail ? [e.officialEmail] : []))),
  };
}

interface Trackers {
  codes: Map<string, number>;
  people: Map<string, number>;
  emails: Map<string, number>;
}

function checkRow(doc: StaffImportDoc, row: StaffImportRowDoc, world: World, seen: Trackers): StaffImportIssueDTO[] {
  const issues: StaffImportIssueDTO[] = [];
  const add = (code: StaffImportIssueCode, field: StaffImportField | null, message?: string, extra: Partial<StaffImportIssueDTO> = {}) =>
    issues.push({ code, level: ISSUES[code].level, field, message: message ?? `${ISSUES[code].title}.`, suggestedFix: ISSUES[code].fix, ...extra });
  const v = (f: StaffImportField) => valueOf(doc, row, f);

  // The example rows of the sample file: one clear problem instead of a list of small ones.
  const name = nameOf(doc, row);
  const key = personKey(name);
  if (SAMPLE_PEOPLE.some((p) => personKey(p) === key)) {
    add('SAMPLE_ROW', null, 'This is an example row from the sample file.');
    return issues;
  }

  // Name.
  if (!name.first) add('NAME_MISSING', 'firstName');
  else if (!name.last) add('LAST_NAME_MISSING', 'lastName', `“${name.first}” has no last name.`);
  else {
    const earlier = seen.people.get(key);
    const code = world.people.get(key);
    const message = code ? `Someone with this name already works here (${code}).` : earlier ? `Same name as row ${earlier}.` : null;
    if (!message) seen.people.set(key, row.rowNumber);
    else if (row.acknowledged?.includes(acceptedKey(key))) add('POSSIBLE_DUPLICATE_PERSON', 'firstName', `Accepted as a different person. ${message}`, { level: 'WARNING', suggestedFix: '' });
    else add('POSSIBLE_DUPLICATE_PERSON', 'firstName', message, { ignorable: true });
  }

  // The pick-one fields.
  const category = parseCategory(v('employeeCategory'));
  if (!category) add('CATEGORY_UNKNOWN', 'employeeCategory', v('employeeCategory') ? `“${v('employeeCategory')}” is not a category.` : 'The category is empty.');
  for (const [field, list, code, noun] of [
    ['departmentName', world.departments, 'DEPARTMENT_UNKNOWN', 'department'],
    ['designationName', world.designations, 'DESIGNATION_UNKNOWN', 'designation'],
  ] as const) {
    const text = v(field);
    const hit = text ? list.byKey.get(matchKey(text)) : undefined;
    if (!text) add(code, field, `The ${noun} is empty.`);
    else if (!hit) add(code, field, `“${text}” is not on your list of ${noun}s.`);
    else if (!isActive(hit)) add('MASTER_OFF', field, `The ${noun} “${hit.name}” is inactive.`);
  }
  const place = v('locationName');
  if (place && !world.locations.byKey.has(matchKey(place))) add('LOCATION_UNKNOWN', 'locationName', `“${place}” is not one of your active locations.`);
  else if (!place && !world.defaultLocation) add('LOCATION_UNKNOWN', 'locationName', 'The location is empty, and the one chosen for this file is no longer active.');

  // Joining date.
  const joinText = v('joiningDate');
  const joins = parseJoiningDate(joinText);
  if (!joins) add('JOINING_DATE_INVALID', 'joiningDate', joinText ? `“${joinText}” is not a date we can read.` : 'The joining date is empty.');
  else if (doc.mode === 'EXISTING_STAFF' && joins > world.today) add('JOINS_LATER', 'joiningDate');

  // Employee code.
  const code = v('employeeCode').toUpperCase();
  if (!code) add('CODE_WILL_BE_MADE', 'employeeCode');
  else if (!EMPLOYEE_CODE_PATTERN.test(code)) add('CODE_INVALID', 'employeeCode', `“${v('employeeCode')}” cannot be used. ${EMPLOYEE_CODE_FORMAT_MESSAGE}`);
  else {
    const first = seen.codes.get(code);
    if (world.takenCodes.has(code)) add('CODE_TAKEN', 'employeeCode', `${code} already belongs to someone in your school.`);
    else if (first) add('CODE_TWICE_IN_FILE', 'employeeCode', `Row ${first} already uses ${code}.`);
    else seen.codes.set(code, row.rowNumber);
  }

  // Contact.
  for (const field of ['officialEmail', 'personalEmail'] as const) {
    const parsed = emailOf(v(field));
    if (!parsed.success) add('EMAIL_INVALID', field, `${STAFF_IMPORT_FIELD_LABELS[field]} “${v(field)}” is not valid.`);
    else if (field === 'officialEmail' && parsed.data) {
      const earlier = seen.emails.get(parsed.data);
      if (world.workEmails.has(parsed.data)) add('WORK_EMAIL_USED', field, 'Someone in your school already has this official email.');
      else if (earlier) add('WORK_EMAIL_USED', field, `Row ${earlier} has the same official email.`);
      else seen.emails.set(parsed.data, row.rowNumber);
    }
  }
  for (const field of ['officialPhone', 'personalPhone'] as const) {
    const text = readPhone(v(field));
    if (!text || normalizePhone(text)) continue;
    if (isExcelNumber(text)) add('PHONE_INVALID', field, `Excel shortened the ${STAFF_IMPORT_FIELD_LABELS[field].toLowerCase()} to “${text}”, so some digits are lost.`, { suggestedFix: 'Press Fix Row and type the full number. To avoid this, format the column as Text in Excel.' });
    else add('PHONE_INVALID', field, `${STAFF_IMPORT_FIELD_LABELS[field]} “${text}” is not valid.`);
  }
  return issues;
}

/** Checks every row that has not been imported or left out. Each becomes READY (no must-fix problem) or NEEDS_ATTENTION. Nobody is added. */
export async function validateImport(ctx: ServiceContext, importId: string): Promise<StaffImportDTO> {
  const doc = await loadImport(ctx, importId);
  if (doc.status === 'UPLOADED') throw new AppError('IMPORT_MAPPING_INCOMPLETE', undefined, { missing: missingRequired(doc.mapping) });
  const rows = await StaffImportRow.find({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] } }).sort({ rowNumber: 1 }).lean<StaffImportRowDoc[]>();
  const world = await buildWorld(ctx, doc);
  const seen: Trackers = { codes: new Map(), people: new Map(), emails: new Map() };
  const updates = rows.map((row) => {
    const issues = checkRow(doc, row, world, seen);
    return { updateOne: { filter: { _id: row._id, tenantId: ctx.tenantId, status: { $in: ['READY', 'NEEDS_ATTENTION'] as ('READY' | 'NEEDS_ATTENTION')[] } }, update: { $set: { status: issues.some((i) => i.level === 'ERROR') ? ('NEEDS_ATTENTION' as const) : ('READY' as const), issues } } } };
  });
  await withTransaction(async (db) => {
    if (updates.length > 0) await StaffImportRow.bulkWrite(updates, { session: db });
    // A file that was imported stays "imported" when its leftover rows are checked again.
    await StaffImport.updateOne({ _id: importId, tenantId: ctx.tenantId }, { $set: { ...(doc.status === 'COMMITTED' ? {} : { status: 'VALIDATED' }), updatedBy: ctx.userId } }, { session: db });
    await audit(ctx, db, importId, 'validated', { rows: rows.length });
  });
  return getImport(ctx, importId);
}

// ───────────────────────────────────────────────────────────── review

function toRowDTO(doc: StaffImportDoc, row: StaffImportRowDoc): StaffImportRowDTO {
  return { rowId: row._id, rowNumber: row.rowNumber, status: row.status, values: valuesOf(doc, row), source: row.raw ?? {}, issues: row.issues ?? [], employeeId: row.employeeId ?? null };
}

/** Only the rows that need attention unless a status (or `ALL`) is asked for. A search looks in every cell, the file's and the corrected ones. */
export async function listRows(ctx: ServiceContext, importId: string, query: ImportRowsQuery): Promise<StaffImportRowListDTO> {
  const doc = await loadImport(ctx, importId);
  const status = query.status ?? 'NEEDS_ATTENTION';
  const all = await StaffImportRow.find({ tenantId: ctx.tenantId, importId, ...(status === 'ALL' ? {} : { status }) }).sort({ rowNumber: 1 }).lean<StaffImportRowDoc[]>();
  const needle = query.search?.toLowerCase();
  const hits = needle ? all.filter((r) => [String(r.rowNumber), ...Object.values(r.raw ?? {}), ...Object.values(r.fixes ?? {})].some((cell) => cell.toLowerCase().includes(needle))) : all;
  return { items: hits.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map((r) => toRowDTO(doc, r)), page: query.page, pageSize: query.pageSize, total: hits.length };
}

/** The problems grouped by kind. For pick-one fields each wrong value comes with its row count and the allowed value it probably means. */
export async function getIssues(ctx: ServiceContext, importId: string): Promise<StaffImportIssuesDTO> {
  const doc = await loadImport(ctx, importId);
  const [rows, lists] = await Promise.all([
    StaffImportRow.find({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] }, 'issues.0': { $exists: true } }).sort({ rowNumber: 1 }).lean<StaffImportRowDoc[]>(),
    buildLookups(ctx, doc),
  ]);
  const allowed: Record<StaffImportBulkField, string[]> = {
    employeeCategory: EMPLOYEE_CATEGORIES.map((c) => EMPLOYEE_CATEGORY_LABELS[c]),
    departmentName: lists.departments.names,
    designationName: lists.designations.names,
    locationName: lists.locations.names,
  };
  const groups = new Map<StaffImportIssueCode, { level: ImportIssueLevel; rowNumbers: number[]; ignorable: boolean; values: Map<string, StaffImportIssueValueDTO> }>();
  for (const row of rows) {
    for (const issue of row.issues) {
      const g = groups.get(issue.code) ?? { level: issue.level, rowNumbers: [], ignorable: false, values: new Map<string, StaffImportIssueValueDTO>() };
      if (!g.rowNumbers.includes(row.rowNumber)) g.rowNumbers.push(row.rowNumber);
      if (issue.ignorable) g.ignorable = true;
      // A group with both must-fix and accepted rows is shown as must-fix.
      if (issue.level === 'ERROR') g.level = 'ERROR';
      if (issue.field && issue.level === 'ERROR' && isBulkField(issue.field)) {
        const value = valueOf(doc, row, issue.field);
        const id = `${issue.field}\u0000${value}`;
        const known = g.values.get(id) ?? { field: issue.field, value, count: 0, suggestion: closest(value, allowed[issue.field]) };
        g.values.set(id, { ...known, count: known.count + 1 });
      }
      groups.set(issue.code, g);
    }
  }
  const order: Record<ImportIssueLevel, number> = { ERROR: 0, WARNING: 1, INFO: 2 };
  return {
    summary: await summaryOf(ctx, importId, doc.rowCount),
    groups: [...groups.entries()]
      .map(([code, g]) => ({ code, level: g.level, title: ISSUES[code].title, suggestedFix: ISSUES[code].fix, count: g.rowNumbers.length, rowNumbers: g.rowNumbers.slice(0, 200), ignorable: g.ignorable, values: [...g.values.values()].sort((a, b) => b.count - a.count).slice(0, 25) }))
      .sort((a, b) => order[a.level] - order[b.level] || b.count - a.count),
  };
}

/** The error report: row, field, problem and how to fix it. It opens in Excel next to the original file. */
export async function issuesCsv(ctx: ServiceContext, importId: string): Promise<string> {
  await loadImport(ctx, importId);
  const rows = await StaffImportRow.find({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] }, 'issues.0': { $exists: true } }).sort({ rowNumber: 1 }).lean<StaffImportRowDoc[]>();
  const cells = rows.flatMap((r) => r.issues.filter((i) => i.level !== 'INFO').map((i) => [r.rowNumber, i.field ? STAFF_IMPORT_FIELD_LABELS[i.field] : '', i.message, i.suggestedFix]));
  return `\uFEFF${toCsv(['Row', 'Column', 'Problem', 'How to fix it'], cells)}`;
}

const OUTCOME_TEXT: Record<StaffImportRowDoc['status'], string> = { IMPORTED: 'Imported', EXCLUDED: 'Left out', READY: 'Ready, not imported yet', NEEDS_ATTENTION: 'Not imported', SKIPPED: 'Already imported' };

/** Every row with what happened to it, and the employee code each imported person was given. */
export async function reportCsv(ctx: ServiceContext, importId: string): Promise<string> {
  const doc = await loadImport(ctx, importId);
  const rows = await StaffImportRow.find({ tenantId: ctx.tenantId, importId }).sort({ rowNumber: 1 }).lean<StaffImportRowDoc[]>();
  const added = await Employee.find({ tenantId: ctx.tenantId, _id: { $in: rows.flatMap((r) => (r.employeeId ? [r.employeeId] : [])) } }).select('employeeCode').lean<{ _id: string; employeeCode: string }[]>();
  const codes = new Map(added.map((e) => [e._id, e.employeeCode]));
  const cells = rows.map((r) => {
    const n = nameOf(doc, r);
    return [
      r.rowNumber,
      [n.first, n.middle, n.last].filter(Boolean).join(' '),
      (r.employeeId ? codes.get(r.employeeId) : undefined) ?? valueOf(doc, r, 'employeeCode').toUpperCase(),
      valueOf(doc, r, 'departmentName'),
      valueOf(doc, r, 'designationName'),
      OUTCOME_TEXT[r.status],
      (r.issues ?? []).filter((i) => i.level !== 'INFO').map((i) => i.message).join(' '),
    ];
  });
  return `\uFEFF${toCsv(['Row', 'Name', 'Employee code', 'Department', 'Designation', 'Result', 'Notes'], cells)}`;
}

/** What "Import" will do, in numbers. Nobody is added here. */
export async function getPreview(ctx: ServiceContext, importId: string): Promise<StaffImportPreviewDTO> {
  const doc = await loadImport(ctx, importId);
  const [rows, lists] = await Promise.all([StaffImportRow.find({ tenantId: ctx.tenantId, importId }).select('raw fixes status').lean<StaffImportRowDoc[]>(), buildLookups(ctx, doc)]);
  const count = (status: string) => rows.filter((r) => r.status === status).length;
  const ready = rows.filter((r) => r.status === 'READY');
  const tally = (nameFor: (r: StaffImportRowDoc) => string) => {
    const counts = new Map<string, number>();
    for (const r of ready) counts.set(nameFor(r), (counts.get(nameFor(r)) ?? 0) + 1);
    return [...counts.entries()].map(([name, n]) => ({ name, count: n })).sort((a, b) => b.count - a.count);
  };
  return {
    total: rows.length,
    eligible: ready.length,
    excluded: count('EXCLUDED'),
    needsAttention: count('NEEDS_ATTENTION'),
    imported: count('IMPORTED'),
    correctedRows: ready.filter((r) => Object.keys(r.fixes ?? {}).length > 0).length,
    codesToMake: ready.filter((r) => !valueOf(doc, r, 'employeeCode')).length,
    mode: doc.mode,
    byCategory: tally((r) => EMPLOYEE_CATEGORY_LABELS[parseCategory(valueOf(doc, r, 'employeeCategory')) ?? 'NON_TEACHING_STAFF']),
    byLocation: tally((r) => locationFor(doc, r, lists)?.displayName ?? 'Unknown location'),
  };
}

function locationFor(doc: StaffImportDoc, row: RowCells, lists: Pick<World, 'locations' | 'defaultLocation'>): MasterLocationDTO | undefined {
  const text = valueOf(doc, row, 'locationName');
  return text ? lists.locations.byKey.get(matchKey(text)) : lists.defaultLocation;
}

// ───────────────────────────────────────────────────────────── fixing rows

/** Saves corrections for one row. It goes back to "to be checked" until the file is checked again; a left-out row stays left out. */
export async function fixRow(ctx: ServiceContext, importId: string, rowId: string, data: FixStaffImportRowData): Promise<StaffImportRowDTO> {
  const doc = await loadImport(ctx, importId);
  const row = await StaffImportRow.findOne({ _id: rowId, importId, tenantId: ctx.tenantId }).lean<StaffImportRowDoc>();
  if (!row) throw AppError.notFound('Row not found.');
  if (row.status === 'IMPORTED' || row.status === 'SKIPPED') throw new AppError('IMPORT_NOT_READY', 'This row has already been imported. Change the person on their profile.');
  await withTransaction(async (db) => {
    await StaffImportRow.updateOne(
      { _id: rowId, tenantId: ctx.tenantId, status: row.status },
      { $set: { fixes: { ...row.fixes, ...data.values }, status: row.status === 'EXCLUDED' ? 'EXCLUDED' : 'NEEDS_ATTENTION', issues: [] } },
      { session: db },
    );
    // Which fields changed is audited, never the values.
    await audit(ctx, db, importId, 'row_fixed', { row: row.rowNumber, fields: Object.keys(data.values) });
  });
  return toRowDTO(doc, (await StaffImportRow.findOne({ _id: rowId, tenantId: ctx.tenantId }).lean<StaffImportRowDoc>())!);
}

/** Changes one repeated value in one field for every row that has it ("Acadmics" → "Academics"). The rows are checked again afterwards. */
export async function bulkFix(ctx: ServiceContext, importId: string, data: BulkFixStaffImportData): Promise<ImportBulkFixResultDTO> {
  const doc = await loadImport(ctx, importId);
  const open = { tenantId: ctx.tenantId, status: { $in: ['READY', 'NEEDS_ATTENTION'] as ('READY' | 'NEEDS_ATTENTION')[] } };
  const rows = await StaffImportRow.find({ ...open, importId }).lean<StaffImportRowDoc[]>();
  const hits = rows.filter((r) => valueOf(doc, r, data.field) === data.from);
  if (hits.length === 0) return { matched: 0, changed: 0 };
  await withTransaction(async (db) => {
    await StaffImportRow.bulkWrite(
      hits.map((r) => ({ updateOne: { filter: { ...open, _id: r._id }, update: { $set: { [`fixes.${data.field}`]: data.to, status: 'NEEDS_ATTENTION' as const, issues: [] } } } })),
      { session: db },
    );
    await audit(ctx, db, importId, 'value_changed', { field: data.field, rows: hits.length });
  });
  return { matched: hits.length, changed: hits.length };
}

/** Leaves rows out (they are kept and can be brought back): the chosen ones, or every row with a must-fix problem. */
export async function excludeRows(ctx: ServiceContext, importId: string, data: ExcludeImportRowsData): Promise<ImportRowsChangedDTO> {
  await loadImport(ctx, importId);
  const which = 'rowIds' in data ? { _id: { $in: data.rowIds } } : { issues: { $elemMatch: { level: 'ERROR' } } };
  return withTransaction(async (db) => {
    const res = await StaffImportRow.updateMany({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] }, ...which }, { $set: { status: 'EXCLUDED' } }, { session: db });
    await audit(ctx, db, importId, 'rows_excluded', { rows: res.modifiedCount, all: !('rowIds' in data) });
    return { changed: res.modifiedCount };
  });
}

/** Brings left-out rows back for checking. They are never marked ready by this: the next check decides. */
export async function restoreRows(ctx: ServiceContext, importId: string, data: ImportRowIdsData): Promise<ImportRowsChangedDTO> {
  await loadImport(ctx, importId);
  return withTransaction(async (db) => {
    const res = await StaffImportRow.updateMany({ tenantId: ctx.tenantId, importId, _id: { $in: data.rowIds }, status: 'EXCLUDED' }, { $set: { status: 'NEEDS_ATTENTION', issues: [] } }, { session: db });
    await audit(ctx, db, importId, 'rows_restored', { rows: res.modifiedCount });
    return { changed: res.modifiedCount };
  });
}

/** "Different person": accepts the same-name problem for these rows, and only that problem. Changing the name asks again. */
export async function acknowledgeRows(ctx: ServiceContext, importId: string, data: ImportRowIdsData): Promise<ImportRowsChangedDTO> {
  const doc = await loadImport(ctx, importId);
  const rows = await StaffImportRow.find({ tenantId: ctx.tenantId, importId, _id: { $in: data.rowIds }, status: { $in: ['READY', 'NEEDS_ATTENTION'] }, issues: { $elemMatch: { code: 'POSSIBLE_DUPLICATE_PERSON', ignorable: true } } }).lean<StaffImportRowDoc[]>();
  if (rows.length === 0) return { changed: 0 };
  await withTransaction(async (db) => {
    await StaffImportRow.bulkWrite(
      rows.map((r) => ({ updateOne: { filter: { _id: r._id, tenantId: ctx.tenantId }, update: { $addToSet: { acknowledged: acceptedKey(personKey(nameOf(doc, r))) } } } })),
      { session: db },
    );
    await audit(ctx, db, importId, 'warning_accepted', { rows: rows.length, rowNumbers: rows.map((r) => r.rowNumber).slice(0, 50) });
  });
  return { changed: rows.length };
}

// ───────────────────────────────────────────────────────────── commit

/** How long one commit request holds the file. Far longer than a batch takes; if the server stops mid-way, the hold ends on its own. */
const COMMIT_LOCK_MS = 5 * 60 * 1000;

/**
 * Adds the next READY rows (at most IMPORT_COMMIT_BATCH), one person per transaction, and says how many are still ready. The screen
 * asks again until none are left, so no request runs long enough to be cut off.
 */
export async function commitImport(ctx: ServiceContext, importId: string, data: CommitImportData = {}): Promise<ImportCommitResultDTO> {
  const doc = await loadImport(ctx, importId);
  if (doc.status !== 'VALIDATED' && doc.status !== 'COMMITTED') throw new AppError('IMPORT_NOT_READY');
  const now = new Date();
  const until = new Date(now.getTime() + COMMIT_LOCK_MS);
  const held = await StaffImport.updateOne({ _id: importId, tenantId: ctx.tenantId, $or: [{ commitLockUntil: null }, { commitLockUntil: { $lt: now } }] }, { $set: { commitLockUntil: until } });
  if (held.matchedCount === 0) throw new AppError('IMPORT_IN_PROGRESS');
  try {
    return await commitBatch(ctx, doc, data);
  } finally {
    // Only our own hold is released: if it ran out and another request took the file, that one keeps it.
    await StaffImport.updateOne({ _id: importId, tenantId: ctx.tenantId, commitLockUntil: until }, { $set: { commitLockUntil: null } });
  }
}

/** The reason a person could not be added, in the words Add Employee would use. Unknown errors are logged, not shown. */
function reasonFor(err: unknown, rowId: string): string {
  if (err instanceof AppError) return err.details?.fields ? Object.values(err.details.fields as Record<string, string>).join(' ') : err.message;
  if (err instanceof ZodError) return err.issues[0]?.message ?? 'Some details are not valid.';
  logger.error({ err, rowId }, 'a staff import row could not be added');
  return 'Something went wrong while adding this person.';
}

async function commitBatch(ctx: ServiceContext, doc: StaffImportDoc, data: CommitImportData): Promise<ImportCommitResultDTO> {
  const importId = doc._id;
  const readyFilter = { tenantId: ctx.tenantId, importId, status: 'READY' as const };
  const ready = await StaffImportRow.countDocuments(readyFilter);
  // The person confirmed an exact number. If the rows changed since, nobody is added until they look again.
  if (data.expectedCount !== undefined && data.expectedCount !== ready) throw new AppError('IMPORT_PREVIEW_STALE', undefined, { expected: data.expectedCount, actual: ready });

  const [rows, others, lists, today] = await Promise.all([
    StaffImportRow.find(readyFilter).sort({ rowNumber: 1 }).limit(IMPORT_COMMIT_BATCH).lean<StaffImportRowDoc[]>(),
    StaffImportRow.find({ tenantId: ctx.tenantId, importId, status: { $in: ['READY', 'NEEDS_ATTENTION'] } }).select('raw fixes').lean<StaffImportRowDoc[]>(),
    buildLookups(ctx, doc),
    todayFor(ctx),
  ]);
  // A code we make must not be one that another row of this file is waiting to use.
  const typedCodes = new Set(others.map((r) => valueOf(doc, r, 'employeeCode').toUpperCase()).filter(Boolean));
  const counts = { imported: 0, skipped: 0, failed: 0 };

  for (const row of rows) {
    const v = (f: StaffImportField) => valueOf(doc, row, f);
    const key = `${doc.fileHash}:${row.rowNumber}`;
    try {
      await releaseDeletedKey(ctx, key, row._id);
      const name = nameOf(doc, row);
      const employeeCategory = parseCategory(v('employeeCategory'));
      const body = createEmployeeSchema.parse({
        legalFirstName: name.first,
        legalMiddleName: name.middle,
        legalLastName: name.last,
        employeeCategory,
        employeeCode: v('employeeCode') || (employeeCategory ? await nextFreeCode(ctx, doc.schoolId, EMPLOYEE_CODE_PREFIXES[employeeCategory], typedCodes) : ''),
        joiningDate: parseJoiningDate(v('joiningDate')) ?? '',
        departmentId: lists.departments.byKey.get(matchKey(v('departmentName')))?._id,
        designationId: lists.designations.byKey.get(matchKey(v('designationName')))?._id,
        primaryLocationId: locationFor(doc, row, lists)?.locationId,
        employmentType: readEmploymentType(v('employmentType')),
        officialEmail: v('officialEmail'),
        officialPhone: readPhone(v('officialPhone')),
        personalEmail: v('personalEmail'),
        personalPhone: readPhone(v('personalPhone')),
      });
      await createEmployee(ctx, body, async (employeeId, db) => {
        // Same transaction as the person: either both happen or neither does.
        const marked = await StaffImportRow.updateOne({ _id: row._id, tenantId: ctx.tenantId, status: 'READY' }, { $set: { status: 'IMPORTED', employeeId, idempotencyKey: key } }, { session: db });
        if (marked.matchedCount === 0) throw new AppError('IMPORT_PREVIEW_STALE');
        if (doc.mode === 'EXISTING_STAFF' && body.joiningDate <= today) await applyEmployeeStatus(ctx, employeeId, { to: 'ACTIVE' }, db);
      });
      counts.imported += 1;
    } catch (err) {
      if (duplicateKeyFields(err)?.includes('idempotencyKey')) {
        await StaffImportRow.updateOne({ _id: row._id, tenantId: ctx.tenantId, status: 'READY' }, { $set: { status: 'SKIPPED', issues: [{ code: 'CODE_TAKEN', level: 'INFO', field: null, message: 'Already imported from this same file.', suggestedFix: 'Nothing to do.' }] } });
        counts.skipped += 1;
        continue;
      }
      // Back to "needs attention" with the reason, so it can be fixed and checked again. The other rows carry on.
      await StaffImportRow.updateOne(
        { _id: row._id, tenantId: ctx.tenantId, status: 'READY' },
        { $set: { status: 'NEEDS_ATTENTION', issues: [{ code: 'COULD_NOT_ADD', level: 'ERROR', field: null, message: reasonFor(err, row._id), suggestedFix: ISSUES.COULD_NOT_ADD.fix }] } },
      );
      counts.failed += 1;
    }
  }

  await withTransaction(async (db) => {
    await StaffImport.updateOne({ _id: importId, tenantId: ctx.tenantId }, { $set: { status: 'COMMITTED', committedAt: new Date(), updatedBy: ctx.userId } }, { session: db });
    await audit(ctx, db, importId, 'committed', { fileName: doc.fileName, mode: doc.mode, ...counts });
  });
  return { ...counts, remaining: await StaffImportRow.countDocuments(readyFilter), summary: await summaryOf(ctx, importId, doc.rowCount) };
}

/** Someone imported by mistake and then discarded can be imported again from the same file: their old row gives up its key. */
async function releaseDeletedKey(ctx: ServiceContext, idempotencyKey: string, rowId: string): Promise<void> {
  const earlier = await StaffImportRow.findOne({ tenantId: ctx.tenantId, idempotencyKey, _id: { $ne: rowId } }).select('employeeId').lean<{ _id: string; employeeId: string | null }>();
  if (!earlier || (earlier.employeeId && (await Employee.exists({ _id: earlier.employeeId, tenantId: ctx.tenantId })))) return;
  await StaffImportRow.updateOne({ _id: earlier._id, tenantId: ctx.tenantId }, { $set: { idempotencyKey: null } });
}
