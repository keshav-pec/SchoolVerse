import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { useWatch } from 'react-hook-form';
import { type LocationDTO, type SchoolDTO, type Weekday } from '@shared';
import { toast } from 'sonner';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DayPicker } from '@/components/sv/day-picker';
import { HelpHeading } from '@/components/sv/help';
import { Modal } from '@/components/sv/modal';
import { messageFor } from '@/lib/errors';
import { formatWeekdays } from '@/lib/format';
import { useLocations, useUpdateLocation } from '../locations/api';
import type { SchoolForm } from './school-fields';

/** The school's own days. Every campus follows them unless it has days of its own. */
export function SchoolDaysField({ form }: { form: SchoolForm }) {
  const days = useWatch({ control: form.control, name: 'defaultSchoolDays' }) ?? [];
  // An array error can sit on the field or on one of its items; only the field's own message is shown.
  const error = (form.formState.errors.defaultSchoolDays as { message?: string } | undefined)?.message;
  return (
    <div className="space-y-1.5">
      <DayPicker label="School days" value={days} invalid={!!error} onChange={(v) => form.setValue('defaultSchoolDays', v, { shouldDirty: true, shouldValidate: true })} />
      {error && (
        <p role="alert" className="text-[13px] font-medium text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function CampusDaysDialog({ campus, schoolDays, onClose }: { campus: LocationDTO; schoolDays: Weekday[]; onClose: () => void }) {
  const [own, setOwn] = useState(campus.schoolDaysOverride !== null);
  const [days, setDays] = useState<Weekday[]>(campus.schoolDaysOverride ?? schoolDays);
  const save = useUpdateLocation(campus.locationId);
  const next = own ? days : null;
  const changed = JSON.stringify(next) !== JSON.stringify(campus.schoolDaysOverride);
  return (
    <Modal
      open
      onOpenChange={(o) => !o && !save.isPending && onClose()}
      title={`School days for ${campus.displayName}`}
      footer={
        <>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!changed || (own && days.length === 0)}
            loading={save.isPending}
            loadingText="Saving…"
            onClick={() =>
              save.mutate(
                { schoolDaysOverride: next },
                {
                  onSuccess: () => {
                    toast.success(`School days saved for ${campus.displayName}.`);
                    onClose();
                  },
                },
              )
            }
          >
            Save School Days
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Alert tone="danger">{messageFor(save.error)}</Alert>}
        <label className="flex items-start gap-2.5 text-sm font-semibold">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={!own} onChange={(e) => setOwn(!e.target.checked)} />
          <span>
            Same as the school <span className="font-normal text-muted">({formatWeekdays(schoolDays)})</span>
          </span>
        </label>
        {own && (
          <div className="space-y-1.5">
            <DayPicker label={`School days for ${campus.displayName}`} value={days} onChange={setDays} />
            {days.length === 0 && <p className="text-[13px] font-medium text-danger">Choose at least one school day.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** One line for each campus: the school's days, or its own. */
function CampusDays({ school }: { school: SchoolDTO }) {
  const q = useLocations(school.schoolId, { pageSize: 100 });
  const [editing, setEditing] = useState<LocationDTO | null>(null);
  const campuses = q.data?.items ?? [];
  // With one campus the school's days are its days, so there is nothing more to choose.
  if (campuses.length < 2 && !campuses.some((c) => c.schoolDaysOverride)) return null;
  return (
    <div className="mt-4">
      <h3 className="mb-2 text-sm font-semibold text-ink">Days for each campus</h3>
      <ul className="divide-y divide-line rounded-xl border border-line" aria-label="Days for each campus">
        {campuses.map((c) => (
          <li key={c.locationId} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm">
            <span>
              <span className="font-semibold">{c.displayName}</span>
              <span className="text-muted"> · {c.schoolDaysOverride ? formatWeekdays(c.schoolDaysOverride) : 'Same as the school'}</span>
            </span>
            <Button variant="ghost" size="sm" aria-label={`Change school days for ${c.displayName}`} onClick={() => setEditing(c)}>
              Change
            </Button>
          </li>
        ))}
      </ul>
      {editing && <CampusDaysDialog campus={editing} schoolDays={school.defaultSchoolDays} onClose={() => setEditing(null)} />}
    </div>
  );
}

/** School Profile → School days. The timetable, attendance and exams all read the days from here. */
export function SchoolDaysCard({ form, school }: { form: SchoolForm; school: SchoolDTO | null }) {
  // The timetable links here with #school-days.
  const asked = useLocation().hash === '#school-days';
  const card = useRef<HTMLElement>(null);
  useEffect(() => {
    if (asked) card.current?.scrollIntoView?.({ block: 'center' });
  }, [asked]);
  return (
    <Card id="school-days" ref={card}>
      <div className="mb-3">
        <HelpHeading
          title={
            <span>
              School days
              <span aria-hidden="true" className="ml-0.5 text-danger">
                *
              </span>
            </span>
          }
          helpLabel="About school days"
          help={
            <>
              <p>The days your school is open. Example: Monday to Saturday.</p>
              <p>The timetable, attendance and exams all use these days. To close a day that has lessons, take the lessons out of the timetable first.</p>
            </>
          }
        />
        <p className="mt-0.5 text-sm text-muted">Every campus follows these days, unless you give it its own.</p>
      </div>
      <SchoolDaysField form={form} />
      {school && <CampusDays school={school} />}
    </Card>
  );
}

