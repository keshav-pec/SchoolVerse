import { Bus } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/sv/empty-state';

/** Placeholder until the Transport and Hostel modules are built. */
export function TransportHostelTab() {
  return (
    <Card>
      <EmptyState
        illustration={<Bus className="size-12 text-brand" aria-hidden="true" />}
        title="Transport & Hostel is coming soon"
        description="Bus route, pick-up stop and hostel room for this student will show here once those modules are ready."
      />
    </Card>
  );
}
