import { Router, type Response } from 'express';
import {
  bulkFixStaffImportSchema,
  changeEmployeeStatusSchema,
  commitImportSchema,
  createAcademicAssignmentsSchema,
  createEmployeeSchema,
  createLocationAssignmentSchema,
  createMasterSchema,
  createResponsibilitySchema,
  createStaffImportFieldsSchema,
  employeeCodeAvailabilityQuerySchema,
  employeeHistoryQuerySchema,
  endAssignmentSchema,
  excludeImportRowsSchema,
  exitEmployeeSchema,
  fixStaffImportRowSchema,
  IMPORT_MAX_BYTES,
  importRowIdsSchema,
  importRowsQuerySchema,
  listEmployeesQuerySchema,
  listMastersQuerySchema,
  mapStaffImportSchema,
  transferSchema,
  updateEmployeeSchema,
  updateMasterSchema,
  uuidSchema,
} from '@shared';
import { z } from 'zod';
import { created, mount, noContent, ok } from '../../core/http';
import { singleCsvUpload } from '../../core/upload';
import { parseOrThrow, validate } from '../../core/validate';
import { authenticate } from '../../platform/auth/authenticate';
import { limiter } from '../../platform/identity/rate-limit';
import { requirePermission } from '../../platform/rbac/require-permission';
import { contextOf } from '../../platform/rbac/tenant-context';
import * as academic from './academic-assignment.service';
import * as employees from './employee.service';
import { getEmployeeHistory } from './history.service';
import { identityRouter } from './identity.routes';
import * as imports from './import.service';
import * as lifecycle from './lifecycle.service';
import * as locations from './location-assignment.service';
import { departmentService, designationService } from './master.service';
import * as responsibilities from './responsibility.service';

/**
 * Module 3 — Faculty & Staff. Mounted at the API root; paths follow the Epic. Permission checks come first, so a caller
 * without access learns nothing (not even whether an id exists).
 */
export const staffRouter = Router();
// Mounted at the API root, so authentication is applied per path (it must not catch unrelated routes such as /dev).
staffRouter.use(
  ['/departments', '/designations', '/employees', '/location-assignments', '/academic-assignments', '/responsibilities', '/me', '/profile-change-requests', '/employee-documents'],
  authenticate,
);
// Restricted data, logins, documents, exports, self-service and change approval (Part 2). The export route must be matched before `/employees/:id`.
mount(staffRouter, '', identityRouter);

const idParams = z.object({ id: uuidSchema });

// ───────────────────────────────────────────────────────────── departments & designations (FSM-02)

function mastersRouter(service: typeof departmentService) {
  const router = Router();
  // Anyone who can use the directory can read the lists (filters need them); only managers change them.
  router.get('/', requirePermission('employee:directory'), validate({ query: listMastersQuerySchema }), async (req, res) => {
    ok(res, await service.list(contextOf(req), res.locals.query));
  });
  router.post('/', requirePermission('employee:manage'), validate({ body: createMasterSchema }), async (req, res) => {
    created(res, await service.create(contextOf(req), req.body));
  });
  router.post('/suggested', requirePermission('employee:manage'), async (req, res) => {
    created(res, await service.addSuggested(contextOf(req)));
  });
  router.patch('/:id', requirePermission('employee:manage'), validate({ params: idParams, body: updateMasterSchema }), async (req, res) => {
    ok(res, await service.update(contextOf(req), req.params.id as string, req.body));
  });
  return router;
}
mount(staffRouter, '/departments', mastersRouter(departmentService));
mount(staffRouter, '/designations', mastersRouter(designationService as unknown as typeof departmentService));

// ───────────────────────────────────────────────────────────── employees (FSM-01)

staffRouter.get('/employees', requirePermission('employee:directory'), validate({ query: listEmployeesQuerySchema }), async (req, res) => {
  ok(res, await employees.listEmployees(contextOf(req), res.locals.query));
});

staffRouter.post('/employees', requirePermission('employee:manage'), validate({ body: createEmployeeSchema }), async (req, res) => {
  created(res, await employees.createEmployee(contextOf(req), req.body));
});

// Before `/employees/:id`, which would otherwise read "code-availability" as an id.
staffRouter.get('/employees/code-availability', requirePermission('employee:manage'), validate({ query: employeeCodeAvailabilityQuerySchema }), async (req, res) => {
  ok(res, await employees.checkEmployeeCodeAvailability(contextOf(req), res.locals.query));
});

// ───────────────────────────────────────────────────────────── import from a file (before `/employees/:id`, like the code check)

const importRowParams = z.object({ id: uuidSchema, rowId: uuidSchema });
const csvUpload = singleCsvUpload('file', IMPORT_MAX_BYTES);
const sendCsv = (res: Response, name: string, body: string) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(body);
};
// Adding many people is the same right as adding one.
const mayImport = requirePermission('employee:manage');
const importPath = '/employees/imports/:id';

staffRouter.get('/employees/imports/template.csv', mayImport, async (req, res) => {
  sendCsv(res, 'staff-import-sample.csv', await imports.templateCsv(contextOf(req)));
});

staffRouter.get('/employees/imports', mayImport, async (req, res) => {
  ok(res, await imports.listImports(contextOf(req)));
});

staffRouter.post('/employees/imports', mayImport, limiter(30), csvUpload, async (req, res) => {
  created(res, await imports.createImport(contextOf(req), req.file, parseOrThrow(createStaffImportFieldsSchema, req.body)));
});

staffRouter.get(importPath, mayImport, validate({ params: idParams }), async (req, res) => {
  ok(res, await imports.getImport(contextOf(req), req.params.id as string));
});

staffRouter.post(`${importPath}/map`, mayImport, validate({ params: idParams, body: mapStaffImportSchema }), async (req, res) => {
  ok(res, await imports.mapImport(contextOf(req), req.params.id as string, req.body));
});

// Every fix on the review screen checks the file again, so someone fixing rows one by one needs a generous limit.
staffRouter.post(`${importPath}/validate`, mayImport, limiter(300), validate({ params: idParams }), async (req, res) => {
  ok(res, await imports.validateImport(contextOf(req), req.params.id as string));
});

staffRouter.get(`${importPath}/rows`, mayImport, validate({ params: idParams, query: importRowsQuerySchema }), async (req, res) => {
  ok(res, await imports.listRows(contextOf(req), req.params.id as string, res.locals.query));
});

staffRouter.patch(`${importPath}/rows/:rowId`, mayImport, validate({ params: importRowParams, body: fixStaffImportRowSchema }), async (req, res) => {
  ok(res, await imports.fixRow(contextOf(req), req.params.id as string, req.params.rowId as string, req.body));
});

staffRouter.post(`${importPath}/rows/exclude`, mayImport, validate({ params: idParams, body: excludeImportRowsSchema }), async (req, res) => {
  ok(res, await imports.excludeRows(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post(`${importPath}/rows/restore`, mayImport, validate({ params: idParams, body: importRowIdsSchema }), async (req, res) => {
  ok(res, await imports.restoreRows(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post(`${importPath}/rows/acknowledge`, mayImport, validate({ params: idParams, body: importRowIdsSchema }), async (req, res) => {
  ok(res, await imports.acknowledgeRows(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post(`${importPath}/bulk-fix`, mayImport, limiter(150), validate({ params: idParams, body: bulkFixStaffImportSchema }), async (req, res) => {
  ok(res, await imports.bulkFix(contextOf(req), req.params.id as string, req.body));
});

staffRouter.get(`${importPath}/issues`, mayImport, validate({ params: idParams }), async (req, res) => {
  ok(res, await imports.getIssues(contextOf(req), req.params.id as string));
});

staffRouter.get(`${importPath}/issues.csv`, mayImport, validate({ params: idParams }), async (req, res) => {
  sendCsv(res, 'staff-import-errors.csv', await imports.issuesCsv(contextOf(req), req.params.id as string));
});

staffRouter.get(`${importPath}/report.csv`, mayImport, validate({ params: idParams }), async (req, res) => {
  sendCsv(res, 'staff-import-report.csv', await imports.reportCsv(contextOf(req), req.params.id as string));
});

staffRouter.get(`${importPath}/preview`, mayImport, validate({ params: idParams }), async (req, res) => {
  ok(res, await imports.getPreview(contextOf(req), req.params.id as string));
});

// One request per batch of IMPORT_COMMIT_BATCH people: a full 2,000-row file is 40 requests.
staffRouter.post(`${importPath}/commit`, mayImport, limiter(100), validate({ params: idParams, body: commitImportSchema }), async (req, res) => {
  ok(res, await imports.commitImport(contextOf(req), req.params.id as string, req.body));
});

staffRouter.get('/employees/:id', requirePermission('employee:directory'), validate({ params: idParams }), async (req, res) => {
  ok(res, await employees.getEmployee(contextOf(req), req.params.id as string));
});

staffRouter.patch('/employees/:id', requirePermission('employee:manage'), validate({ params: idParams, body: updateEmployeeSchema }), async (req, res) => {
  ok(res, await employees.updateEmployee(contextOf(req), req.params.id as string, req.body));
});

staffRouter.delete('/employees/:id', requirePermission('employee:manage'), validate({ params: idParams }), async (req, res) => {
  await employees.deleteEmployee(contextOf(req), req.params.id as string);
  noContent(res);
});

staffRouter.get('/employees/:id/history', requirePermission('employee:view'), validate({ params: idParams, query: employeeHistoryQuerySchema }), async (req, res) => {
  ok(res, await getEmployeeHistory(contextOf(req), req.params.id as string, res.locals.query.limit));
});

// ───────────────────────────────────────────────────────────── lifecycle

staffRouter.post('/employees/:id/status', requirePermission('employee:manage'), validate({ params: idParams, body: changeEmployeeStatusSchema }), async (req, res) => {
  ok(res, await lifecycle.changeEmployeeStatus(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/employees/:id/exit', requirePermission('employee:manage'), validate({ params: idParams, body: exitEmployeeSchema }), async (req, res) => {
  ok(res, await lifecycle.exitEmployee(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/employees/:id/cancel-exit', requirePermission('employee:manage'), validate({ params: idParams }), async (req, res) => {
  ok(res, await lifecycle.cancelExit(contextOf(req), req.params.id as string));
});

// ───────────────────────────────────────────────────────────── location assignments (FSM-03)

staffRouter.get('/employees/:id/location-assignments', requirePermission('employee:view'), validate({ params: idParams }), async (req, res) => {
  ok(res, await locations.listLocationAssignments(contextOf(req), req.params.id as string));
});

staffRouter.post('/employees/:id/location-assignments', requirePermission('employee:manage'), validate({ params: idParams, body: createLocationAssignmentSchema }), async (req, res) => {
  created(res, await locations.addLocationAssignment(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/employees/:id/transfer', requirePermission('employee:manage'), validate({ params: idParams, body: transferSchema }), async (req, res) => {
  ok(res, await locations.transferEmployee(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/location-assignments/:id/end', requirePermission('employee:manage'), validate({ params: idParams, body: endAssignmentSchema }), async (req, res) => {
  ok(res, await locations.endLocationAssignment(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/location-assignments/:id/cancel', requirePermission('employee:manage'), validate({ params: idParams }), async (req, res) => {
  ok(res, await locations.cancelLocationAssignment(contextOf(req), req.params.id as string));
});

// ───────────────────────────────────────────────────────────── faculty academic assignments (FSM-04)

staffRouter.get(
  '/employees/:id/academic-assignments',
  requirePermission('employee:view'),
  validate({ params: idParams, query: z.object({ academicSessionId: uuidSchema.optional() }) }),
  async (req, res) => {
    ok(res, await academic.listAcademicAssignments(contextOf(req), req.params.id as string, res.locals.query));
  },
);

staffRouter.post('/employees/:id/academic-assignments', requirePermission('employee:manage'), validate({ params: idParams, body: createAcademicAssignmentsSchema }), async (req, res) => {
  created(res, await academic.createAcademicAssignments(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/academic-assignments/:id/end', requirePermission('employee:manage'), validate({ params: idParams, body: endAssignmentSchema }), async (req, res) => {
  ok(res, await academic.endAcademicAssignment(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/academic-assignments/:id/cancel', requirePermission('employee:manage'), validate({ params: idParams }), async (req, res) => {
  ok(res, await academic.cancelAcademicAssignment(contextOf(req), req.params.id as string));
});

// ───────────────────────────────────────────────────────────── staff responsibilities (FSM-05)

staffRouter.get('/employees/:id/responsibilities', requirePermission('employee:view'), validate({ params: idParams }), async (req, res) => {
  ok(res, await responsibilities.listResponsibilities(contextOf(req), req.params.id as string));
});

staffRouter.post('/employees/:id/responsibilities', requirePermission('employee:manage'), validate({ params: idParams, body: createResponsibilitySchema }), async (req, res) => {
  created(res, await responsibilities.createResponsibility(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/responsibilities/:id/end', requirePermission('employee:manage'), validate({ params: idParams, body: endAssignmentSchema }), async (req, res) => {
  ok(res, await responsibilities.endResponsibility(contextOf(req), req.params.id as string, req.body));
});

staffRouter.post('/responsibilities/:id/cancel', requirePermission('employee:manage'), validate({ params: idParams }), async (req, res) => {
  ok(res, await responsibilities.cancelResponsibility(contextOf(req), req.params.id as string));
});
