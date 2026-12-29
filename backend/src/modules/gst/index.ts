import { determine } from './determine';
import { getMonthSummary } from './records.service';
import { getProfile } from './setup.service';

/** What the rest of the app may use from GST. Inside a bulk job, load the setup once with `loadGstBook` and ask `determineWith`. */
export const gstService = { determine, getSetup: getProfile, getMonthSummary };
export { determineWith, loadGstBook, registrationFor, type GstBook, type GstInput } from './determine';
export { registerGstSource } from './sources';
