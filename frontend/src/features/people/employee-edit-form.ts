import { useState } from 'react';
import type { EmployeeProfileDTO } from '@shared';
import { api, ApiError } from '@/lib/api';
import { messageFor } from '@/lib/errors';
import { changedFields } from '@/lib/utils';
import { usePeopleMutation } from './api';

/**
 * State for a drawer that edits some of an employee's fields. Only the changed fields are sent; a field error lands on its field,
 * anything else shows once at the top of the form.
 */
export function useEmployeeEditForm<T extends { [K in keyof T]: string }>(employee: EmployeeProfileDTO, initial: T, success: string, onClose: () => void) {
  const [form, setForm] = useState<T>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const save = usePeopleMutation((patch: object) => api.patch(`/employees/${employee.employeeId}`, patch), { quiet: true, success });
  const set = (key: keyof T) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const submit = async () => {
    setErrors({});
    setFormError(null);
    const patch = changedFields(form, initial);
    if (Object.keys(patch).length === 0) return onClose();
    try {
      await save.mutateAsync(patch);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fieldErrors).length > 0) setErrors(err.fieldErrors);
      else setFormError(messageFor(err));
    }
  };
  return { form, setForm, set, errors, formError, save, submit };
}
