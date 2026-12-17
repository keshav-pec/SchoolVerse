import { EMPLOYMENT_TYPE_SUGGESTIONS, isRealDate, STAFF_IMPORT_FIELDS, type EmployeeCategory, type StaffImportField } from '@shared';
import { AppError } from '../../core/errors';
import { parseCsv } from '../../platform/identity/csv';

/**
 * Pure helpers for the staff import: reading the file, matching its headers to our fields, and reading the cells the way school
 * offices write them. No database here, so every rule can be tested on its own.
 */

/** Lower case, letters and digits only (any script), words split by one space. */
export const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
/** For comparing names of departments, people…: "Vice-Principal" and "vice principal" are the same. */
export const matchKey = (s: string) => norm(s).replace(/ /g, '');

// ───────────────────────────────────────────────────────────── the file

const isExcel = (b: Buffer) => (b[0] === 0x50 && b[1] === 0x4b) || (b[0] === 0xd0 && b[1] === 0xcf);

/**
 * Columns that must not arrive in a plain file: they are encrypted on the IDs & Bank tab (or belong to Payroll). They are dropped
 * before anything is stored; only their names are kept, to tell the person.
 */
const PRIVATE_COLUMN = /\b(aadhaa?r|adhaa?r|uidai|pan|passport|voter|licen[cs]e|bank|ifsc|a c|account (no|number)|acc no|uan|pf|epf|esic?|salary|ctc|basic pay|password|dob|d o b|birth|birthday|birthdate)\b/;

export interface StaffFile {
  headers: string[];
  ignoredHeaders: string[];
  rows: Record<string, string>[];
}

/** Reads the uploaded bytes. Each refusal says what is wrong with this file and how to put it right. */
export function readStaffFile(buffer: Buffer, maxRows: number): StaffFile {
  const bad = (message: string) => new AppError('IMPORT_FILE_INVALID', message);
  if (isExcel(buffer)) throw bad('This is an Excel file. Open it in Excel, choose File, then Save As, pick “CSV (Comma delimited)”, and upload that file.');
  if (buffer.includes(0)) throw bad('This is not a CSV file. Download the sample file, fill it in and upload that.');
  const utf8 = buffer.toString('utf8');
  // Older versions of Excel save accented letters in the Windows character set.
  const rows = parseCsv(utf8.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(buffer) : utf8);
  if (rows.length === 0) throw bad('This file is empty. Download the sample file, fill it in and upload that.');
  if (rows.length === 1) throw bad('This file has headings but no people under them. Add one row for each person.');
  const body = rows.slice(1);
  if (body.length > maxRows) throw bad(`This file has more than ${maxRows.toLocaleString('en-IN')} rows. Split it into smaller files.`);

  const width = Math.max(...rows.map((r) => r.length));
  const headers: string[] = [];
  const ignoredHeaders: string[] = [];
  const columns: { header: string; index: number }[] = [];
  for (let index = 0; index < width; index += 1) {
    const header = (rows[0]![index] ?? '').trim();
    if (!header) {
      // Excel often saves empty columns at the end. One that holds something needs a heading.
      if (body.some((r) => (r[index] ?? '') !== '')) throw bad(`Column ${index + 1} has values but no heading in the first row. Give it a heading, or delete the column.`);
      continue;
    }
    if (headers.includes(header) || ignoredHeaders.includes(header)) throw bad(`Two columns are both called “${header}”. Give each column its own heading.`);
    if (PRIVATE_COLUMN.test(norm(header))) {
      ignoredHeaders.push(header);
      continue;
    }
    headers.push(header);
    columns.push({ header, index });
  }
  return { headers, ignoredHeaders, rows: body.map((r) => Object.fromEntries(columns.map((c) => [c.header, r[c.index] ?? '']))) };
}

// ───────────────────────────────────────────────────────────── headers

const SYNONYMS: Record<StaffImportField, string[]> = {
  firstName: ['first name', 'name', 'full name', 'employee name', 'staff name', 'teacher name', 'faculty name', 'legal first name', 'name of employee', 'name of staff', 'name of teacher'],
  lastName: ['last name', 'surname', 'family name', 'legal last name'],
  employeeCategory: ['category', 'employee category', 'staff category', 'staff type', 'type', 'teaching non teaching', 'employee type'],
  employeeCode: ['employee code', 'emp code', 'code', 'employee id', 'emp id', 'staff id', 'staff code', 'employee no', 'emp no', 'employee number', 'id'],
  joiningDate: ['joining date', 'date of joining', 'doj', 'joined on', 'join date', 'start date'],
  departmentName: ['department', 'dept', 'department name', 'team'],
  designationName: ['designation', 'job title', 'title', 'post', 'position', 'designation name'],
  locationName: ['location', 'campus', 'branch', 'primary location', 'location name', 'campus name'],
  employmentType: ['employment type', 'contract type', 'nature of employment', 'job type', 'employment'],
  officialEmail: ['official email', 'work email', 'email', 'school email', 'email id', 'e mail', 'office email', 'email address'],
  officialPhone: ['official phone', 'work phone', 'phone', 'mobile', 'mobile no', 'phone no', 'contact no', 'phone number', 'mobile number', 'contact', 'contact number', 'office phone'],
  personalEmail: ['personal email', 'personal email id', 'private email'],
  personalPhone: ['personal phone', 'personal mobile', 'personal mobile no', 'home phone', 'private phone'],
};

/** Suggests which file column fills which field, from common headings. A column is used once. */
export function suggestStaffMapping(headers: readonly string[]): Partial<Record<StaffImportField, string>> {
  const mapping: Partial<Record<StaffImportField, string>> = {};
  const used = new Set<string>();
  for (const field of STAFF_IMPORT_FIELDS) {
    // The first matching synonym wins, so "First Name" is preferred over "Name" when a file has both.
    const hit = SYNONYMS[field].map((s) => headers.find((h) => !used.has(h) && norm(h) === s)).find(Boolean);
    if (hit) {
      mapping[field] = hit;
      used.add(hit);
    }
  }
  return mapping;
}

// ───────────────────────────────────────────────────────────── cells

/** The two name cells as the record needs them. With no last name, the first cell is read as the full name ("Priya R. Sharma"). */
export function readName(firstCell: string, lastCell: string): { first: string; middle: string | null; last: string } {
  const first = firstCell.trim().replace(/\s+/g, ' ');
  const last = lastCell.trim().replace(/\s+/g, ' ');
  if (last || !first) return { first, middle: null, last };
  const parts = first.split(' ');
  if (parts.length === 1) return { first, middle: null, last: '' };
  return { first: parts[0]!, middle: parts.length > 2 ? parts.slice(1, -1).join(' ') : null, last: parts.at(-1)! };
}

export function parseCategory(value: string): EmployeeCategory | null {
  const key = matchKey(value);
  if (!key) return null;
  if (key.startsWith('non') || ['nts', 'staff', 'support', 'supportstaff', 'admin', 'adminstaff', 'office', 'officestaff'].includes(key)) return 'NON_TEACHING_STAFF';
  if (/^(teaching|teachingstaff|teacher|teachers|faculty|ts|academic|lecturer)$/.test(key)) return 'FACULTY';
  return null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Day first, as in India: `01/04/2019`, `1-4-2019`, `01.04.19`, `1 Apr 2019`, `01-Apr-19`, and `2019-04-01`. Null when it is not a real date. */
export function parseJoiningDate(value: string): string | null {
  const text = value.trim();
  const ymd = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(text);
  const dmy = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{2}|\d{4})$/.exec(text);
  const named = /^(\d{1,2})[/. -]?([a-z]{3,9})[/. ,-]*(\d{2}|\d{4})$/i.exec(text);
  let parts: [string, number, string] | null = null;
  if (ymd) parts = [ymd[1]!, Number(ymd[2]), ymd[3]!];
  else if (dmy) parts = [dmy[3]!, Number(dmy[2]), dmy[1]!];
  else if (named) parts = [named[3]!, MONTHS.indexOf(named[2]!.slice(0, 3).toLowerCase()) + 1, named[1]!];
  if (!parts) return null;
  // Two digits: 00–49 is 2000–2049, 50–99 is 1950–1999.
  const year = parts[0].length === 2 ? (Number(parts[0]) < 50 ? `20${parts[0]}` : `19${parts[0]}`) : parts[0];
  const iso = `${year}-${String(parts[1]).padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
  return isRealDate(iso) && iso >= '1950-01-01' ? iso : null;
}

/** "permanent" → "Permanent". Anything that is not on the list is kept as written: the field is free text. */
export function readEmploymentType(value: string): string {
  return EMPLOYMENT_TYPE_SUGGESTIONS.find((s) => matchKey(s) === matchKey(value)) ?? value.trim();
}

/** Excel turns long numbers into "9.87654E+09". The digits are lost, so the person has to know why. */
export const isExcelNumber = (value: string) => /^\d+(\.\d+)?e\+?\d+$/i.test(value.trim());

/** Our own exports put an apostrophe before "+91…" so a spreadsheet does not run it as a formula. */
export const readPhone = (value: string) => value.trim().replace(/^'/, '');

// ───────────────────────────────────────────────────────────── "did you mean"

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) row.push(Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    prev = row;
  }
  return prev[b.length]!;
}

/** The allowed value a wrong one is probably meant to be, or null. Only a suggestion: a person always confirms it. */
export function closest(value: string, allowed: readonly string[]): string | null {
  const key = matchKey(value);
  if (key.length < 3) return null;
  let best: { name: string; d: number } | null = null;
  for (const name of allowed) {
    const other = matchKey(name);
    // "Accounts Department" for "Accounts", or a slip of one or two letters.
    const d = other.length >= 4 && key.length >= 4 && (key.startsWith(other) || other.startsWith(key)) ? 1 : distance(key, other);
    if (d <= (key.length >= 6 ? 2 : 1) && (!best || d < best.d)) best = { name, d };
  }
  return best?.name ?? null;
}
