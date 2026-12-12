import type { ClientSession } from 'mongoose';
import type { PersonRefDTO } from '@shared';
import type { ServiceContext } from '../../platform/rbac/tenant-context';
import { User } from '../../platform/users/user.model';
import { ClassOffering, SectionOffering, SubjectOffering } from '../academic/offering.model';
import { Subject } from '../academic/subject.model';
import { Employee } from '../staff/employee.model';
import { Person, type PersonDoc } from '../staff/person.model';
import { displayNameOf } from '../students/directory';
import { Student } from '../students/student.models';

/** Labels for ids. Attendance stores ids only, so every screen name is looked up here. */

export interface SectionFacts {
  sectionOfferingId: string;
  classOfferingId: string;
  locationId: string;
  sessionId: string;
  label: string;
  status: string;
}

/** "8-A" for each section (the class code and the section code, as the timetable writes it). */
export async function sectionFacts(ctx: ServiceContext, sectionIds: string[], db?: ClientSession): Promise<Map<string, SectionFacts>> {
  const ids = [...new Set(sectionIds)];
  if (ids.length === 0) return new Map();
  const sections = await SectionOffering.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).session(db ?? null).lean();
  const classes = await ClassOffering.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(sections.map((s) => s.classOfferingId))] } }).select('displayCode').session(db ?? null).lean<{ _id: string; displayCode: string }[]>();
  const codeOf = new Map(classes.map((c) => [c._id, c.displayCode]));
  return new Map(
    sections.map((s) => [
      s._id,
      { sectionOfferingId: s._id, classOfferingId: s.classOfferingId, locationId: s.locationId, sessionId: s.sessionId, label: `${codeOf.get(s.classOfferingId) ?? '?'}-${s.sectionCode}`, status: s.status },
    ]),
  );
}

export const joinLabels = (labels: string[]) => [...labels].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', ');

export async function subjectName(ctx: ServiceContext, subjectOfferingId: string | null): Promise<string | null> {
  if (!subjectOfferingId) return null;
  const offering = await SubjectOffering.findOne({ tenantId: ctx.tenantId, _id: subjectOfferingId }).select('subjectId').lean<{ subjectId: string }>();
  const subject = offering ? await Subject.findOne({ tenantId: ctx.tenantId, _id: offering.subjectId }).select('name').lean<{ name: string }>() : null;
  return subject?.name ?? null;
}

const peopleById = async (ctx: ServiceContext, personIds: string[], db?: ClientSession) =>
  new Map((await Person.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(personIds)] } }).select('legalFirstName legalLastName preferredName').session(db ?? null).lean<PersonDoc[]>()).map((p) => [p._id, p]));

/** Student id → the name shown in lists. */
export async function studentNames(ctx: ServiceContext, studentIds: string[], db?: ClientSession): Promise<Map<string, string>> {
  if (studentIds.length === 0) return new Map();
  const students = await Student.find({ tenantId: ctx.tenantId, _id: { $in: [...new Set(studentIds)] } }).select('personId').session(db ?? null).lean<{ _id: string; personId: string }[]>();
  const people = await peopleById(ctx, students.map((s) => s.personId), db);
  return new Map(students.map((s) => [s._id, people.get(s.personId) ? displayNameOf(people.get(s.personId)!) : 'Student']));
}

/** Employee id → name. */
export async function employeeNames(ctx: ServiceContext, employeeIds: string[], db?: ClientSession): Promise<Map<string, string>> {
  const ids = [...new Set(employeeIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const employees = await Employee.find({ tenantId: ctx.tenantId, _id: { $in: ids } }).select('personId').session(db ?? null).lean<{ _id: string; personId: string }[]>();
  const people = await peopleById(ctx, employees.map((e) => e.personId), db);
  return new Map(employees.map((e) => [e._id, people.get(e.personId) ? displayNameOf(people.get(e.personId)!) : 'Unknown']));
}

/** A person reference from a login and, when known, their employee record. */
export async function personRef(ctx: ServiceContext, userId: string | null, employeeId: string | null): Promise<PersonRefDTO | null> {
  if (!userId && !employeeId) return null;
  if (employeeId) {
    const name = (await employeeNames(ctx, [employeeId])).get(employeeId);
    if (name) return { userId, employeeId, fullName: name };
  }
  const user = userId ? await User.findOne({ tenantId: ctx.tenantId, _id: userId }).select('fullName').lean<{ fullName: string }>() : null;
  return { userId, employeeId, fullName: user?.fullName ?? 'Someone' };
}
