/**
 * Error-code catalog. Every API error response has the shape
 *   { error: { code, message, details?, requestId } }
 * The web app maps `code` → friendly copy, so codes must stay stable.
 */
export const ERROR_CODES = {
  // Generic
  VALIDATION_FAILED: { status: 400, message: 'Some fields need your attention.' },
  INVALID_JSON: { status: 400, message: 'The request body is not valid JSON.' },
  NOT_FOUND: { status: 404, message: "We couldn't find what you were looking for." },
  ROUTE_NOT_FOUND: { status: 404, message: 'This API route does not exist.' },
  CONFLICT: { status: 409, message: 'This change conflicts with existing data.' },
  RATE_LIMITED: { status: 429, message: 'Too many attempts. Please wait a moment and try again.' },
  INTERNAL_ERROR: { status: 500, message: 'Something went wrong on our side. Please try again.' },
  TENANT_SCOPE_MISSING: { status: 500, message: 'Something went wrong on our side. Please try again.' },

  // Auth
  UNAUTHENTICATED: { status: 401, message: 'Please sign in to continue.' },
  SESSION_EXPIRED: { status: 401, message: 'Your session has expired. Please sign in again.' },
  INVALID_CREDENTIALS: { status: 401, message: 'That email and password combination is not right.' },
  ACCOUNT_DISABLED: { status: 403, message: 'This account has been disabled. Contact your school admin.' },
  EMAIL_TAKEN: { status: 409, message: 'An account with this email already exists.' },
  ACCOUNT_SUSPENDED: { status: 403, message: 'This account is suspended. Contact your school admin.' },
  TOKEN_INVALID: { status: 400, message: 'This link is not valid any more. Ask your school admin for a new one.' },
  STEP_UP_REQUIRED: { status: 403, message: 'Confirm your password to continue.' },

  // Authorization
  FORBIDDEN: { status: 403, message: "You don't have permission to do that." },

  // School master
  SCHOOL_ALREADY_EXISTS: { status: 409, message: 'This workspace already has a school profile.' },
  SCHOOL_CODE_TAKEN: { status: 409, message: 'This School code is already taken' },
  UNSUPPORTED_FILE_TYPE: { status: 415, message: 'Upload a PNG, JPEG or WebP image.' },
  FILE_TOO_LARGE: { status: 413, message: 'This file is too large. The maximum size is 2 MB.' },
  FILE_REQUIRED: { status: 400, message: 'Choose a file to upload.' },

  // School locations
  LOCATION_CODE_TAKEN: { status: 409, message: 'This location code is already in use.' },
  LOCATION_CODE_LOCKED: {
    status: 409,
    message: 'This location code can no longer be changed because other records already reference this location.',
  },
  LOCATION_ARCHIVED: { status: 409, message: 'Archived locations are kept for history only and cannot be changed.' },
  FIELD_NOT_EDITABLE: { status: 400, message: 'Some of these fields cannot be edited directly.' },
  INVALID_STATUS_TRANSITION: { status: 409, message: 'This status change is not allowed.' },
  LOCATION_INCOMPLETE: { status: 422, message: 'Complete the required details before activating this location.' },
  PRIMARY_LOCATION_REQUIRED: {
    status: 409,
    message: 'Set another active location as Primary before deactivating this location.',
  },
  PRIMARY_REQUIRES_ACTIVE: { status: 409, message: 'Only an active location can be the Primary Location.' },
  LOCATION_HAS_DEPENDENCIES: {
    status: 409,
    message: 'This location cannot be archived because active records are still associated with it.',
  },
  LOCATION_NOT_ACTIVE: { status: 409, message: 'This location is not active, so it cannot be used for new records.' },
  SETUP_INCOMPLETE: { status: 422, message: 'Finish the required setup details before completing School Setup.' },
  USE_ARCHIVE_INSTEAD: {
    status: 409,
    message: 'Only draft locations that were never used can be deleted. Archive this location instead.',
  },

  // Academic structure (Module 2)
  BOARD_CODE_TAKEN: { status: 409, message: 'This board code is already in use.' },
  BOARD_READ_ONLY: { status: 403, message: 'Built-in boards and rule versions cannot be changed. Create your own board instead.' },
  RULE_VERSION_INVALID: { status: 400, message: 'Choose a published rule version that belongs to the selected board.' },
  SESSION_CODE_TAKEN: { status: 409, message: 'This session code is already in use.' },
  SESSION_DATES_INVALID: { status: 400, message: 'The session start date must be before its end date.' },
  SESSION_READ_ONLY: { status: 409, message: 'Closed and archived sessions are read-only. Plan the change in the next session instead.' },
  SESSION_NOT_DRAFT: { status: 409, message: 'Only a draft session can be deleted.' },
  LOCATION_NOT_IN_SESSION: { status: 409, message: 'Add this location to the academic session first.' },
  CLASS_OFFERING_EXISTS: { status: 409, message: 'One or more of these classes are already set up for this location in this session.' },
  SECTION_CODE_TAKEN: { status: 409, message: 'A section with this code already exists for this class.' },
  SUBJECT_CODE_TAKEN: { status: 409, message: 'This subject code is already in use.' },
  SUBJECT_ALREADY_OFFERED: { status: 409, message: 'One or more of these subjects are already offered for this class.' },
  SUBJECT_INACTIVE: { status: 409, message: 'Inactive subjects cannot be offered.' },
  BOARD_MAPPING_INVALID: { status: 400, message: "This board subject mapping does not belong to the session location's board rule version." },
  TERM_CODE_TAKEN: { status: 409, message: 'A term with this code already exists in this scope.' },
  TERM_OUTSIDE_SESSION: { status: 400, message: 'Term dates must sit inside the academic session.' },
  TERM_OVERLAP: { status: 409, message: 'This term overlaps another term in the same scope.' },
  ACADEMIC_HAS_DEPENDENCIES: {
    status: 409,
    message: 'This change cannot be made because other records already depend on it. Make the change in the next session instead.',
  },
  USE_DEACTIVATE_INSTEAD: {
    status: 409,
    message: 'Records can only be deleted while the session is a draft. Deactivate this one instead.',
  },
  ANOTHER_SESSION_ACTIVE: { status: 409, message: 'Another academic session is already active. Close it before activating this one.' },
  SUBJECT_IN_ANOTHER_GROUP: { status: 409, message: 'A subject can belong to only one choice group per class.' },
  MANDATORY_IN_CHOICE_GROUP: { status: 400, message: 'Mandatory subjects cannot be part of a choice rule.' },
  CONSTRAINT_EXISTS: { status: 409, message: 'This subject rule already exists.' },
  PROGRAMME_CODE_TAKEN: { status: 409, message: 'A programme with this code already exists for this location in this session.' },
  ACADEMIC_NOT_USABLE: { status: 409, message: 'This academic record cannot be used for new assignments.' },

  // Faculty & Staff (Module 3)
  EMPLOYEE_CODE_TAKEN: { status: 409, message: 'This employee code is already in use.' },
  PERSON_HAS_ACTIVE_EMPLOYMENT: { status: 409, message: 'This person already has a current employment record.' },
  DEPARTMENT_CODE_TAKEN: { status: 409, message: 'This department code is already in use.' },
  DESIGNATION_CODE_TAKEN: { status: 409, message: 'This designation code is already in use.' },
  MASTER_INACTIVE: { status: 409, message: 'Inactive departments and designations cannot be used for new employees.' },
  PRIMARY_LOCATION_OVERLAP: { status: 409, message: 'This employee already has a primary location for those dates.' },
  EMPLOYEE_PRIMARY_REQUIRED: { status: 409, message: 'An employee always needs a primary location. Use Transfer to move them.' },
  LOCATION_NOT_ASSIGNED: { status: 409, message: 'This employee is not assigned to that location for those dates.' },
  LOCATION_ASSIGNMENT_IN_USE: {
    status: 409,
    message: 'Class or responsibility assignments at this location run past that date. End them first.',
  },
  EMPLOYEE_CATEGORY_MISMATCH: { status: 409, message: 'Teaching staff get classes and subjects; non-teaching staff get responsibilities. This doesn’t match the employee’s category.' },
  ASSIGNMENT_OUTSIDE_SESSION: { status: 400, message: 'Assignment dates must sit inside the academic session.' },
  ASSIGNMENT_DUPLICATE: { status: 409, message: 'This employee already has the same assignment for those dates.' },
  CLASS_TEACHER_EXISTS: { status: 409, message: 'This section already has a class teacher for those dates.' },
  EMPLOYEE_READ_ONLY: { status: 409, message: 'Exited employees are kept for history and cannot be changed.' },
  EMPLOYEE_NOT_USABLE: { status: 409, message: 'This employee is suspended or leaving, so they can’t get new classes, locations or responsibilities. Return them to Active first.' },
  REPORTING_CYCLE: { status: 409, message: 'That reporting line would make people report to each other in a loop.' },
  EMPLOYEE_HAS_HISTORY: {
    status: 409,
    message: 'This employee already has history and cannot be deleted. Exit the employee instead.',
  },
  ASSIGNMENT_NOT_PLANNED: { status: 409, message: 'Only assignments that have not started yet can be cancelled. End this one instead.' },
  ASSIGNMENT_CLOSED: { status: 409, message: 'This assignment has already ended or been cancelled.' },

  // Identity, restricted data and documents (Module 3, Part 2)
  ACCOUNT_EXISTS: { status: 409, message: 'This person already has a login.' },
  LAST_ADMIN: { status: 409, message: 'This is the last active School Admin. Make someone else an admin first.' },
  CANNOT_ACT_ON_SELF: { status: 409, message: 'You cannot do that to your own account.' },
  NO_EMPLOYEE_PROFILE: { status: 404, message: 'Your login is not linked to an employee profile.' },
  CHANGE_REQUEST_PENDING: { status: 409, message: 'You already have a pending request for this detail.' },
  CHANGE_REQUEST_CLOSED: { status: 409, message: 'This request has already been decided or cancelled.' },
  CANNOT_DECIDE_OWN_REQUEST: { status: 409, message: 'Another admin has to decide a request about your own details.' },
  FILE_REJECTED: { status: 422, message: 'This file was rejected. Upload a clean PDF, PNG or JPEG.' },
  UNSUPPORTED_DOCUMENT_TYPE: { status: 415, message: 'Upload a PDF, PNG or JPEG file.' },
  DOCUMENT_TOO_LARGE: { status: 413, message: 'This file is too large. The maximum size is 5 MB.' },

  // Students and parents (Module 4)
  ADMISSION_NUMBER_TAKEN: { status: 409, message: 'This admission number is already used by another student.' },
  POSSIBLE_DUPLICATE_STUDENT: { status: 409, message: 'This looks like a student who is already in the school. Check the matches, then confirm.' },
  ADMISSION_NUMBER_MODE_MANUAL: { status: 422, message: 'This school types admission numbers by hand. Enter the admission number.' },
  EXTERNAL_ID_TAKEN: { status: 409, message: 'This outside ID already belongs to another student.' },
  ADMISSION_ALREADY_RECORDED: { status: 409, message: 'This student already has an admission record.' },
  STUDENT_ALREADY_EXISTS: { status: 409, message: 'This person is already a student here. Use readmission instead.' },
  STUDENT_READ_ONLY: { status: 409, message: 'This student has left the school. The record is kept for history and cannot be changed.' },
  STUDENT_HAS_HISTORY: { status: 409, message: 'This student already has history and cannot be deleted.' },
  STUDENT_INCOMPLETE: { status: 422, message: 'Finish the missing details before confirming this admission.' },
  GUARDIAN_PRIMARY_EXISTS: { status: 409, message: 'This student already has a primary guardian. Make another guardian primary instead.' },
  GUARDIAN_LINK_DUPLICATE: { status: 409, message: 'This person is already linked to the student for those dates.' },
  GUARDIAN_LINK_CLOSED: { status: 409, message: 'This link has already ended.' },
  ENROLLMENT_ALREADY_OPEN: { status: 409, message: 'This student is already enrolled in this session. Complete or move the current enrollment first.' },
  ENROLLMENT_CLOSED: { status: 409, message: 'This enrollment is no longer open.' },
  CLASS_NOT_OFFERED_AT_LOCATION: { status: 409, message: 'This class is not offered at this location in this session.' },
  SECTION_CLASS_MISMATCH: { status: 409, message: 'This section does not belong to the student’s class.' },
  SECTION_ALREADY_ASSIGNED: { status: 409, message: 'This student already has a section. Use Change Section instead.' },
  SECTION_FULL: { status: 409, message: 'This section is full.' },
  ROLL_NUMBER_TAKEN: { status: 409, message: 'Another student in this section already has this roll number.' },
  SUBJECT_CHOICE_INVALID: { status: 422, message: 'This subject choice does not follow the class rules.' },
  PROGRAMME_NOT_FOR_CLASS: { status: 409, message: 'This programme is not available for the student’s class.' },
  VERSION_CONFLICT: { status: 409, message: 'Someone else changed this record. Reload it and try again.' },

  // Parent access, documents, lifecycle and import (Module 4, Part 3)
  GUARDIAN_EMAIL_REQUIRED: { status: 422, message: 'This parent needs an email address before they can be invited. Parents sign in with their email.' },
  PARENT_EMAIL_IN_USE: { status: 409, message: 'This email already belongs to a login that is not a parent login. Use a different email for this parent.' },
  PORTAL_ALREADY_ENABLED: { status: 409, message: 'This parent already has access to this child.' },
  PORTAL_NOT_ENABLED: { status: 409, message: 'This parent does not have access to this child.' },
  GUARDIAN_LINK_NOT_ACTIVE: { status: 409, message: 'This parent is no longer linked to the child, so they cannot be invited.' },
  SUBJECT_MAPPING_REQUIRED: { status: 409, message: 'The new campus follows a different board. Choose the student’s subjects again for the new class.' },
  TRANSFER_NOT_POSSIBLE: { status: 409, message: 'This move is not possible. Check the details and try again.' },
  PROMOTION_TARGET_NOT_OPEN: { status: 409, message: 'The next session must be published or active before students can be promoted into it.' },
  PROMOTION_SESSIONS_INVALID: { status: 409, message: 'Choose two different sessions, with the next one starting after the first.' },
  WITHDRAWAL_ALREADY_STARTED: { status: 409, message: 'A withdrawal has already been started for this student.' },
  WITHDRAWAL_NOT_STARTED: { status: 409, message: 'No withdrawal has been started for this student.' },
  WITHDRAWAL_NOT_DUE: { status: 409, message: 'The leaving date has not come yet. The student stays active until then.' },
  STUDENT_NOT_EXITED: { status: 409, message: 'Only a student who has left can be readmitted.' },
  TC_ISSUED_LOCKED: { status: 409, message: 'This transfer certificate has been issued and can no longer be changed. Issue a duplicate instead.' },
  DUES_NOT_CLEAR: { status: 409, message: 'Finance shows fees still owed or payments waiting for this student. Clear them first, or write a reason to mark the dues as cleared anyway.' },
  TC_NOT_READY: { status: 409, message: 'This transfer certificate is not ready for that step yet.' },
  TC_ALREADY_OPEN: { status: 409, message: 'This student already has a transfer certificate in progress.' },
  IMPORT_FILE_INVALID: { status: 422, message: 'This file could not be read. Upload a CSV file with a header row.' },
  IMPORT_NOT_READY: { status: 409, message: 'Check the file first. It has not been validated yet.' },
  IMPORT_MAPPING_INCOMPLETE: { status: 422, message: 'Match the required columns before checking the file.' },
  IMPORT_PREVIEW_STALE: { status: 409, message: 'The rows changed since you reviewed them. Look at the numbers again, then import.' },
  EXPORT_TOO_LARGE: { status: 413, message: 'This export has too many rows. Narrow the filters and try again.' },

  // Buildings, floors and rooms (Module 5)
  BUILDING_CODE_TAKEN: { status: 409, message: 'Another building at this campus already uses this code.' },
  FLOOR_CODE_TAKEN: { status: 409, message: 'Another floor in this building already uses this code.' },
  SPACE_CODE_TAKEN: { status: 409, message: 'Another room at this campus already uses this code.' },
  SPACE_TYPE_CODE_TAKEN: { status: 409, message: 'Another room type already uses this code.' },
  INDOOR_SPACE_NEEDS_FLOOR: { status: 422, message: 'A room inside a building needs a building and a floor. Choose where it is.' },
  OUTDOOR_SPACE_NO_FLOOR: { status: 422, message: 'This kind of space is outdoors, so it does not belong to a building or floor.' },
  CAPACITY_INVALID: { status: 422, message: 'Capacity must be a whole number above zero.' },
  SPACE_TYPE_IN_USE: { status: 409, message: 'Active rooms still use this type. Change their type first.' },
  SPACE_TYPE_SYSTEM: { status: 409, message: 'The built-in types cannot be deactivated or have their kind changed.' },
  HAS_DEPENDENCIES: { status: 409, message: 'Other records depend on this, so it cannot be deleted. Archive it instead.' },
  GUARDED_MOVE_REQUIRED: { status: 409, message: 'This room has history, so it cannot be moved. Archive this room and create a new one so history stays correct.' },
  BLOCK_OVERLAP_INVALID: { status: 409, message: 'This room is already unavailable for part of that time.' },
  USE_INACTIVE_FOR_INDEFINITE: { status: 422, message: 'For a long closure, mark the room Inactive instead of making it unavailable for dates.' },
  CONFIRMATION_REQUIRED: { status: 409, message: 'Please confirm this change first. It affects how the room is used.' },
  SPACE_NOT_ACTIVE: { status: 409, message: 'This room is not active, so it cannot be changed this way.' },
  SPACE_ARCHIVED: { status: 409, message: 'Archived rooms are kept for history and cannot be changed.' },
  STRUCTURE_ARCHIVED: { status: 409, message: 'Archived buildings and floors are kept for history and cannot be changed.' },
  SPACE_LOCATION_MISMATCH: { status: 409, message: 'The building, floor and room must all be at the same campus.' },
  SPACE_IMPORT_NOT_READY: { status: 409, message: 'Check the file first. It has not been checked yet.' },
  SPACE_IMPORT_MAPPING_INCOMPLETE: { status: 422, message: 'Match the required columns before checking the file.' },
  SPACE_IMPORT_DONE: { status: 409, message: 'This file has already been imported.' },

  // Home Classrooms (Module 5, Part 3)
  ROOM_NOT_ACTIVE: { status: 409, message: 'This room is not active, so it cannot be a Home Classroom.' },
  ROOM_PARENT_INACTIVE: { status: 409, message: 'The floor or building this room is in is not active.' },
  ROOM_OTHER_CAMPUS: { status: 409, message: 'The section and the room must be at the same campus.' },
  ROOM_NOT_ELIGIBLE: { status: 409, message: 'This kind of room cannot be a Home Classroom.' },
  ROOM_ALREADY_ASSIGNED: { status: 409, message: 'Another section already uses this room for these dates.' },
  ROOM_TOO_SMALL: { status: 409, message: 'This room has fewer seats than the section has students.' },
  ROOM_ARCHIVING: { status: 409, message: 'This room is due to be archived before these dates end.' },
  SECTION_NOT_IN_SESSION: { status: 409, message: 'This section does not belong to that academic session.' },
  SECTION_NOT_ACTIVE: { status: 409, message: 'This section is not active.' },
  ASSIGNMENT_DATES_INVALID: { status: 422, message: 'The dates must be inside the academic session, and the end must not be before the start.' },
  HOME_CLASSROOM_EXISTS: { status: 409, message: 'This section already has a Home Classroom for these dates. Replace it instead.' },
  ASSIGNMENT_NOT_ACTIVE: { status: 409, message: 'This assignment has already ended or was cancelled, so it cannot be changed.' },
  REPLACEMENT_INVALID: { status: 409, message: 'The replacement room cannot take over every section. Nothing was moved.' },
  ROLLOVER_SESSIONS_INVALID: { status: 422, message: 'Choose two different academic sessions to carry Home Classrooms from and to.' },

  // Finance (Module 7)
  PERIOD_CLOSED: { status: 409, message: 'This date falls in a period that is closed or has no open accounting period.' },
  JOURNAL_UNBALANCED: { status: 422, message: 'The entry does not balance: money in must equal money out.' },
  SOURCE_ALREADY_POSTED: { status: 409, message: 'This event was already posted to the books with different details.' },
  ACCOUNT_NOT_POSTABLE: { status: 409, message: 'This account cannot take entries. Choose a detail account that is active.' },
  PLAN_CONFLICT: { status: 409, message: 'Two fee plans match the same students. Change one of them first.' },
  PLAN_VERSION_FROZEN: { status: 409, message: 'A published fee plan cannot be changed. Make a new version instead.' },
  TAX_CODE_MISSING: { status: 422, message: 'This fee has no tax setting yet. Add a tax code to the fee head.' },
  BILL_ALREADY_ISSUED: { status: 409, message: 'This bill was already issued. Issued bills never change; use a credit note.' },
  APPROVAL_REQUIRED: { status: 409, message: 'This needs approval from another person first.' },
  SELF_APPROVAL_BLOCKED: { status: 403, message: 'A different person has to approve your request.' },
  FINANCE_CODE_TAKEN: { status: 409, message: 'This code is already in use.' },
  FINANCE_RECORD_LOCKED: { status: 409, message: 'This record has been used, so this part of it cannot be changed. End or replace it instead.' },
  IMMUTABLE_RECORD: { status: 500, message: 'This record can never be changed after it is saved.' },
  PREVIEW_CHANGED: { status: 409, message: 'The numbers changed since you checked them. Check again before issuing.' },
  IDEMPOTENCY_KEY_REQUIRED: { status: 400, message: 'Send an Idempotency-Key header so a retry cannot repeat this action.' },
  FINANCE_NOT_READY: { status: 409, message: 'Finish the finance setup first (financial year, chart of accounts and fee heads).' },
  ADJUSTMENT_INVALID: { status: 422, message: 'This adjustment is not valid for this bill.' },

  // Finance, Part 3: collections, banking, payroll, expenses, close
  NO_OPEN_SHIFT: { status: 409, message: 'Open your cash shift first. Go to Cashier Shift and choose Open Shift, then take the payment.' },
  SHIFT_ALREADY_OPEN: { status: 409, message: 'You already have a cash shift open. Close it before opening another.' },
  ALLOCATION_CONFLICT: { status: 409, message: 'Someone else just changed this bill or payment. Check the amounts and try again.' },
  ALLOCATION_INVALID: { status: 422, message: 'This payment cannot be applied that way.' },
  AMOUNT_MISMATCH: { status: 409, message: 'The amount you saw is not the amount that was reported. Choose which amount is right.' },
  DUPLICATE_REFERENCE: { status: 409, message: 'This payment reference was already used on another payment.' },
  COLLECTION_STATE_INVALID: { status: 409, message: 'This payment is not in a state where that can be done.' },
  REFUND_EXCEEDS_CREDIT: { status: 422, message: 'A refund cannot be more than the money the school owes back to this student.' },
  RECEIPT_ALREADY_CANCELLED: { status: 409, message: 'This receipt was already cancelled.' },
  VARIANCE_NOTE_REQUIRED: { status: 422, message: 'The cash count does not match. Write a short note to explain the difference.' },
  STATEMENT_ALREADY_IMPORTED: { status: 409, message: 'This bank statement was already imported.' },
  STATEMENT_INVALID: { status: 422, message: 'This bank statement file could not be read or does not add up.' },
  MATCH_INVALID: { status: 422, message: 'These items cannot be matched together.' },
  PAYROLL_STATE_INVALID: { status: 409, message: 'This payroll run is not in a state where that can be done.' },
  PAYROLL_BLOCKED: { status: 409, message: 'Fix the payroll exceptions first.' },
  STATUTORY_RULE_UNAPPROVED: { status: 409, message: 'The PF, ESI or tax rules for this month are not approved yet. Your accountant must approve them first.' },
  PAYOUT_EXCEEDS_PAYABLE: { status: 422, message: 'This payment is more than what is still payable to the employee.' },
  PAYSLIP_NOT_PUBLISHED: { status: 404, message: 'This payslip is not available.' },
  ITC_REVIEW_REQUIRED: { status: 409, message: 'Decide whether input tax can be claimed on this before approving it.' },
  CLOSE_BLOCKED: { status: 409, message: 'This month cannot be closed yet. Fix the blockers first.' },
  OPENING_ALREADY_POSTED: { status: 409, message: 'Opening balances were already posted. They can only be posted once.' },
  PERIOD_NOT_CLOSED: { status: 409, message: 'This month is not closed.' },
  PERIOD_LOCKED: { status: 409, message: 'This month is locked and cannot be reopened.' },
  IMPORT_INVALID: { status: 422, message: 'This file has problems. Fix them and upload it again.' },

  // Timetable (Module 6)
  PLAN_EXISTS: { status: 409, message: 'This campus already has a timetable plan for this session.' },
  PLAN_READ_ONLY: { status: 409, message: 'This timetable plan is archived. Restore it before changing it.' },
  PLAN_DATES_INVALID: { status: 422, message: 'The plan dates must be inside the session, and the end must not be before the start.' },
  OPERATING_DAY_IN_USE: { status: 409, message: 'Lessons are already placed on this day. Clear them first.' },
  PERIOD_OVERLAP: { status: 409, message: 'This period overlaps another period of the same day.' },
  PERIOD_INVALID: { status: 422, message: 'This period is not valid.' },
  BELL_IN_USE: { status: 409, message: 'This is already used by lessons or classes, so it cannot be removed.' },
  BELL_NAME_TAKEN: { status: 409, message: 'Another set of Daily Periods already has this name.' },
  REQUIREMENT_INVALID: { status: 422, message: 'These Subject Needs are not valid.' },
  AVAILABILITY_INVALID: { status: 422, message: 'These times are not valid.' },
  GROUP_NAME_TAKEN: { status: 409, message: 'Another Teaching Group in this plan already has this name.' },
  GROUP_INVALID: { status: 422, message: 'This Teaching Group is not valid.' },
  NOT_READY: { status: 409, message: 'The timetable setup is not ready yet. Finish the missing steps first.' },
  WRONG_CAMPUS: { status: 409, message: 'This belongs to a different campus than the timetable plan.' },
  TIMETABLE_CLASH: { status: 409, message: 'This change clashes with something already in the timetable, so it was not saved.' },
  STALE_TIMETABLE: { status: 409, message: 'Someone just changed this period. We refreshed it.' },
  VERSION_PUBLISHED: { status: 409, message: 'This timetable is published and cannot be edited. Create a revision to change it.' },
  DRAFT_EXISTS: { status: 409, message: 'This plan already has a draft timetable. Open it, or finish it first.' },
  OVERRIDE_NOT_ALLOWED: { status: 403, message: 'This clash cannot be overridden.' },
  UNDO_NOT_POSSIBLE: { status: 409, message: 'This change cannot be undone any more.' },
  SMART_DRAFT_BUSY: { status: 409, message: 'Someone is editing. Try again.' },
  ENTRY_FIXED: { status: 409, message: 'This is a fixed period. Unlock it first.' },
  ENTRY_INVALID: { status: 422, message: 'This lesson is not valid.' },
  PUBLISH_BLOCKED: { status: 409, message: 'This timetable still has clashes, so it cannot be published yet. Fix them first.' },
  ACKNOWLEDGE_REQUIRED: { status: 409, message: 'Some periods are not placed or have warnings. Tick the box to publish anyway.' },
  EFFECTIVE_DATE_INVALID: { status: 422, message: 'This start date is not allowed.' },
  OVERRIDE_INVALID: { status: 422, message: 'This one-day change is not valid.' },
  NO_PUBLISHED_TIMETABLE: { status: 409, message: 'There is no published timetable for this date.' },
  // Student attendance (Module 9)
  NO_ATTENDANCE_RULES: { status: 409, message: 'Attendance rules are not published for this campus yet. Ask your admin to publish them.' },
  NOT_A_SCHOOL_DAY: { status: 422, message: 'This is not a school day, so there is no attendance to take.' },
  DATE_IN_FUTURE: { status: 422, message: "This day hasn't come yet. Attendance can only be taken on the day or after it." },
  CUT_OFF_PASSED: { status: 409, message: 'It is too late to mark this day. Ask your admin to mark it or to make a correction.' },
  WRONG_ATTENDANCE_MODE: { status: 409, message: 'This campus does not take attendance this way. Check the Attendance Rules.' },
  NOT_AUTHORIZED: { status: 403, message: "You can't take attendance for this class. Ask the class teacher or your admin." },
  OCCURRENCE_CANCELLED: { status: 409, message: 'This lesson is not held on this day, so there is no attendance to take.' },
  ROSTER_CHANGED: { status: 409, message: 'The class list changed while you were marking. Refresh the roster and check the new names.' },
  ALREADY_SUBMITTED: { status: 409, message: 'Attendance for this class is already submitted.' },
  REVISION_CONFLICT: { status: 409, message: 'This register was changed on another screen. We loaded the latest copy.' },
  REGISTER_LOCKED: { status: 409, message: 'This register is locked. Use a correction to change a mark.' },
  POLICY_NOT_EDITABLE: { status: 409, message: 'Published rules cannot be changed. Make a new version with a start date.' },
  NO_SCHOOL_DAY_HAS_REGISTERS: { status: 409, message: 'Attendance was already submitted on this day. Correct those registers first.' },
  COPY_NOT_AVAILABLE: { status: 409, message: "There is no published timetable from the last session at this campus to copy." },
} as const;

export type ErrorCode = keyof typeof ERROR_CODES;

export interface ApiErrorBody {
  error: {
    code: ErrorCode | (string & {});
    message: string;
    details?: ApiErrorDetails;
    requestId?: string;
  };
}

export interface ApiErrorDetails {
  /** Field path → human message (for VALIDATION_FAILED and field-specific conflicts). */
  fields?: Record<string, string>;
  [key: string]: unknown;
}

export function defaultMessageFor(code: string): string {
  return (ERROR_CODES as Record<string, { message: string }>)[code]?.message ?? ERROR_CODES.INTERNAL_ERROR.message;
}
