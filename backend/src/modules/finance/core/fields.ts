/**
 * Fields every finance row stores. There is one legal entity per school for now, but its id is on every row so more can be
 * added later.
 */
export const financeCommon = {
  tenantId: { type: String, required: true, immutable: true },
  schoolId: { type: String, required: true, immutable: true },
  legalEntityId: { type: String, required: true, immutable: true },
} as const;

export interface FinanceCommon {
  tenantId: string;
  schoolId: string;
  legalEntityId: string;
}
