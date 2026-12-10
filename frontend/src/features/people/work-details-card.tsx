import { useState } from 'react';
import {
  EMPLOYEE_CATEGORY_LABELS,
  EMPLOYMENT_TYPE_SUGGESTIONS,
  EXIT_REASON_LABELS,
  type EmployeeProfileDTO,
} from '@shared';
import { Pencil, Save } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter } from '@/components/ui/drawer';
import { ComboboxField, TextField } from '@/components/ui/field';
import { InfoTip } from '@/components/ui/tooltip';
import { Can } from '@/components/sv/can';
import { InfoGrid, InfoItem } from '@/components/sv/info-grid';
import { formatDateOnly } from '@/lib/format';
import { useDepartments, useDesignations, useEmployees } from './api';
import { EmployeeCodeField } from './employee-code-field';
import { useEmployeeEditForm } from './employee-edit-form';
import { DESIGNATION_HELP } from './help-copy';

interface FormState {
  employeeCode: string;
  employmentType: string;
  joiningDate: string;
  confirmationDate: string;
  departmentId: string;
  designationId: string;
  reportingManagerId: string;
  maxWorkloadHours: string;
}

/** Teaching staff only, and left out when the teacher is the one looking (the server sends nothing then). */
const hasWorkload = (employee: EmployeeProfileDTO) =>
  employee.employeeCategory === 'FACULTY' && employee.maxWorkloadHours !== undefined;

function EditDrawer({ employee, onClose }: { employee: EmployeeProfileDTO; onClose: () => void }) {
  const showWorkload = hasWorkload(employee);
  const departments = useDepartments();
  const designations = useDesignations();
  const managers = useEmployees({ pageSize: 100 });
  const initial: FormState = {
    employeeCode: employee.employeeCode,
    employmentType: employee.employmentType ?? '',
    joiningDate: employee.joiningDate,
    confirmationDate: employee.confirmationDate ?? '',
    departmentId: employee.department.departmentId,
    designationId: employee.designation.designationId,
    reportingManagerId: employee.reportingManager?.employeeId ?? '',
    maxWorkloadHours: employee.maxWorkloadHours == null ? '' : String(employee.maxWorkloadHours),
  };
  const { form, setForm, set, errors, formError, save, submit } = useEmployeeEditForm(employee, initial, 'Work details saved.', onClose);
  return (
    <Drawer open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DrawerContent
        title="Edit work details"
        description={`${employee.fullName} · ${employee.employeeCode}`}
      >
        <form
          className="flex min-h-0 flex-1 flex-col"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <DrawerBody className="space-y-5">
            {formError && <Alert tone="danger">{formError}</Alert>}
            <EmployeeCodeField
              value={form.employeeCode}
              onChange={(employeeCode) => setForm((f) => ({ ...f, employeeCode }))}
              employeeId={employee.employeeId}
              currentCode={employee.employeeCode}
              error={errors.employeeCode}
            />
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField
                label="Joining date"
                type="date"
                required
                value={form.joiningDate}
                onChange={set('joiningDate')}
                error={errors.joiningDate}
              />
              <TextField
                label="Confirmed on"
                type="date"
                hint="The day their probation ended. Leave blank while they are still on probation."
                value={form.confirmationDate}
                onChange={set('confirmationDate')}
                error={errors.confirmationDate}
              />
            </div>
            <TextField
              label="Employment type"
              list="edit-employment-types"
              hint="Optional. Pick from the list or type your own."
              value={form.employmentType}
              onChange={set('employmentType')}
              error={errors.employmentType}
            />
            <datalist id="edit-employment-types">
              {EMPLOYMENT_TYPE_SUGGESTIONS.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <div className="grid gap-5 sm:grid-cols-2">
              <ComboboxField
                label="Department"
                required
                value={form.departmentId}
                onChange={(departmentId) => setForm((f) => ({ ...f, departmentId }))}
                options={(departments.data ?? [])
                  .filter((d) => d.status === 'ACTIVE' || d.departmentId === initial.departmentId)
                  .map((d) => ({ value: d.departmentId, label: d.name }))}
                searchPlaceholder="Search departments…"
                error={errors.departmentId}
              />
              <ComboboxField
                label="Designation"
                required
                labelAside={<InfoTip label="About the designation">{DESIGNATION_HELP}</InfoTip>}
                value={form.designationId}
                onChange={(designationId) => setForm((f) => ({ ...f, designationId }))}
                options={(designations.data ?? [])
                  .filter((d) => d.status === 'ACTIVE' || d.designationId === initial.designationId)
                  .map((d) => ({ value: d.designationId, label: d.name }))}
                searchPlaceholder="Search designations…"
                error={errors.designationId}
              />
            </div>
            <ComboboxField
              label="Reports to"
              hint="Optional. The person they answer to."
              value={form.reportingManagerId}
              onChange={(reportingManagerId) => setForm((f) => ({ ...f, reportingManagerId }))}
              options={[
                { value: '', label: 'No one' },
                ...(managers.data?.items ?? [])
                  .filter((m) => m.employeeId !== employee.employeeId)
                  .map((m) => ({ value: m.employeeId, label: m.fullName, hint: m.employeeCode })),
              ]}
              searchPlaceholder="Search people…"
              error={errors.reportingManagerId}
            />
            {showWorkload && (
              <TextField
                label="Maximum workload (hours a week)"
                type="number"
                inputMode="decimal"
                min={0.5}
                max={80}
                step={0.5}
                hint="Optional. The most teaching hours a week they should be given, e.g. 24."
                value={form.maxWorkloadHours}
                onChange={set('maxWorkloadHours')}
                error={errors.maxWorkloadHours}
              />
            )}
          </DrawerBody>
          <DrawerFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending} loadingText="Saving…">
              <Save /> Save Changes
            </Button>
          </DrawerFooter>
        </form>
      </DrawerContent>
    </Drawer>
  );
}

/** Their job at the school: code, category, team, title, manager and dates (what used to be the Employment tab). */
export function WorkDetailsCard({ employee }: { employee: EmployeeProfileDTO }) {
  const [editing, setEditing] = useState(false);
  const showWorkload = hasWorkload(employee);
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Work details</CardTitle>
          <CardDescription>Their job at the school. Colleagues see the code, team and title.</CardDescription>
        </div>
        <Can permission="employee:manage">
          {!employee.readOnly && (
            <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
              <Pencil /> Edit
            </Button>
          )}
        </Can>
      </CardHeader>
      <InfoGrid>
        <InfoItem label="Employee code">
          <span className="font-mono">{employee.employeeCode}</span>
        </InfoItem>
        <InfoItem label="Category">{EMPLOYEE_CATEGORY_LABELS[employee.employeeCategory]}</InfoItem>
        <InfoItem label="Employment type">{employee.employmentType}</InfoItem>
        <InfoItem label="Department">{employee.department.name}</InfoItem>
        <InfoItem label="Designation">{employee.designation.name}</InfoItem>
        <InfoItem label="Reports to">
          {employee.reportingManager
            ? `${employee.reportingManager.fullName} (${employee.reportingManager.employeeCode})`
            : null}
        </InfoItem>
        {showWorkload && (
          <InfoItem label="Maximum workload">
            {employee.maxWorkloadHours == null ? null : `${employee.maxWorkloadHours} hours a week`}
          </InfoItem>
        )}
        <InfoItem label="Joining date">{formatDateOnly(employee.joiningDate)}</InfoItem>
        <InfoItem label="Confirmed on">
          {employee.confirmationDate ? formatDateOnly(employee.confirmationDate) : null}
        </InfoItem>
        {employee.exit && (
          <>
            <InfoItem label="Exit date">{formatDateOnly(employee.exit.exitDate)}</InfoItem>
            <InfoItem label="Exit reason">
              {EXIT_REASON_LABELS[employee.exit.exitReasonCategory]}
            </InfoItem>
            {employee.exit.note ? (
              <InfoItem label="Exit note">{employee.exit.note}</InfoItem>
            ) : null}
          </>
        )}
      </InfoGrid>
      {editing && <EditDrawer employee={employee} onClose={() => setEditing(false)} />}
    </Card>
  );
}
