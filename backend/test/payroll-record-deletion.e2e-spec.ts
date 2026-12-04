import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { PrismaClient, PayrollPaymentCycle } from '@prisma/client';
import { PayrollService } from '../src/payroll/payroll.service';
import { createBusinessFixture, verifyIsolatedTestEnvironment } from './business-fixtures';

// Run only against a marked, disposable PostgreSQL database with existing payroll seeds.
const prisma = new PrismaClient();
const service = new PayrollService(prisma as any);

const business = (label: string) => createBusinessFixture(prisma, { data: {
  name: `Delete ${label}`, slug: `delete-${label.toLowerCase()}-${randomUUID()}`, fiscalId: 'SYNTHETIC', phoneWhatsapp: '000', status: 'ACTIVE',
} });

async function hire(businessId: string, cycle: PayrollPaymentCycle, start: string, end?: string, withPayroll = true) {
  const employee = await service.createEmployee(businessId, {
    firstName: 'Mistaken', lastName: 'Synthetic', documentNumber: randomUUID(), position: 'Pasante',
  });
  const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({ where: { isActive: true } });
  const dto = { contractType: 'FIXED_TERM', salaryMonthly: 1905750, startDate: start, endDate: end, paymentCycle: cycle, arlRiskClassId: arl.id } as any;
  const contract = withPayroll
    ? await service.createContractWithPayroll(businessId, employee.id, dto)
    : await service.createContract(businessId, employee.id, dto);
  return { employee, contract };
}

async function snapshot(businessId: string) {
  const [employees, contracts, runs, payments, concepts, movements, periods] = await Promise.all([
    prisma.employee.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.employeeContract.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollRun.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollPayment.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollConceptResult.findMany({ where: { payrollRun: { businessId } }, orderBy: { id: 'asc' } }),
    prisma.accountingMovement.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollPeriod.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.parse(JSON.stringify({ employees, contracts, runs, payments, concepts, movements, periods }));
}

async function expectGone(businessId: string, employeeId: string) {
  expect(await prisma.employee.count({ where: { id: employeeId } })).toBe(0);
  expect(await prisma.employeeContract.count({ where: { employeeId } })).toBe(0);
  expect(await prisma.payrollRun.count({ where: { employeeId } })).toBe(0);
  expect(await prisma.payrollPayment.count({ where: { employeeId } })).toBe(0);
  expect(await prisma.payrollConceptResult.count({ where: { payrollRun: { employeeId } } })).toBe(0);
  expect(await prisma.accountingMovement.count({ where: { businessId } })).toBe(0);
}

async function expectBlocked(businessId: string, employeeId: string, code: string) {
  const check = await service.getEmployeeDeletionCheck(businessId, employeeId);
  expect(check.canDelete).toBe(false);
  expect(check.checks.find((item) => item.code === code)!.count).toBeGreaterThan(0);
  // The real reason only: an unposted run is never reported as posted.
  if (!['POSTED_RUNS', 'CLOSED_PERIODS'].includes(code) && code !== 'PAYMENTS') {
    expect(check.checks.find((item) => item.code === 'POSTED_RUNS')!.count).toBe(0);
  }
  const before = await snapshot(businessId);
  await expect(service.deleteEmployeeRecord(businessId, employeeId)).rejects.toMatchObject({ response: { code: 'EMPLOYEE_HAS_HISTORY' } });
  expect(await snapshot(businessId)).toEqual(before);
}

const runsOf = (employeeId: string) => prisma.payrollRun.findMany({
  where: { employeeId }, include: { period: true }, orderBy: [{ period: { month: 'asc' } }, { period: { installmentNumber: 'asc' } }],
});

describe('Deleting mistaken employee records with automatic payroll drafts (isolated PostgreSQL)', () => {
  beforeAll(async () => { await verifyIsolatedTestEnvironment(); });
  afterAll(async () => { await prisma.$disconnect(); });
  afterEach(() => jest.restoreAllMocks());

  it('A: employee without contract', async () => {
    const b = await business('A');
    const employee = await service.createEmployee(b.id, { firstName: 'A', lastName: 'Synthetic', documentNumber: randomUUID() });
    expect(await service.getEmployeeDeletionCheck(b.id, employee.id)).toMatchObject({ canDelete: true, draftPayrollRuns: 0 });
    await expect(service.deleteEmployeeRecord(b.id, employee.id)).resolves.toEqual({ ok: true, deletedPayrollRuns: 0 });
    await expectGone(b.id, employee.id);
  });

  it.each([
    ['B monthly', 'MONTHLY', '2026-11-01', '2026-11-28', 1],
    ['C biweekly', 'BIWEEKLY', '2026-11-01', '2026-11-28', 2],
    ['D retrospective', 'BIWEEKLY', '2026-09-01', '2026-11-28', 6],
  ] as const)('%s: automatic drafts and their pending payments are removed with the employee (E)', async (label, cycle, start, end, drafts) => {
    const b = await business(label.split(' ')[0]);
    const other = await hire(b.id, cycle, '2026-09-01', '2026-11-30');
    const otherBefore = await snapshot(b.id);
    const { employee } = await hire(b.id, cycle, start, end);
    const payments = await prisma.payrollPayment.findMany({ where: { employeeId: employee.id } });
    expect(payments).toHaveLength(drafts);
    expect(payments.every((payment) => payment.status === 'PENDING' && !payment.paidAt && !payment.batchId)).toBe(true);
    expect(await service.getEmployeeDeletionCheck(b.id, employee.id)).toMatchObject({ canDelete: true, draftPayrollRuns: drafts });

    await expect(service.deleteEmployeeRecord(b.id, employee.id)).resolves.toEqual({ ok: true, deletedPayrollRuns: drafts });
    await expectGone(b.id, employee.id);
    const after = await snapshot(b.id);
    // Other employees and shared periods are untouched (periods keep id; status of shared periods unchanged).
    for (const table of ['employees', 'contracts', 'runs', 'payments', 'concepts', 'movements']) {
      expect(after[table]).toEqual(otherBefore[table]);
    }
    expect(after.periods.map((period: any) => [period.id, period.status]))
      .toEqual(expect.arrayContaining(otherBefore.periods.map((period: any) => [period.id, period.status])));
    expect(other.employee.id).toBeDefined();
  }, 60000);

  it('F: novelties block deletion (event, edited amounts or edited worked days)', async () => {
    const b = await business('F');
    const viaEvent = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const [q1] = await runsOf(viaEvent.employee.id);
    await service.createPayrollEvent(b.id, q1.payrollPeriodId, {
      employeeId: viaEvent.employee.id, type: 'COMMISSION', startDate: '2026-11-05', amountOverride: 50000,
    } as any);
    await expectBlocked(b.id, viaEvent.employee.id, 'PAYROLL_EVENTS');

    const viaAmounts = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const [q1b] = await runsOf(viaAmounts.employee.id);
    await service.calculateEmployeePayroll(b.id, q1b.payrollPeriodId, viaAmounts.employee.id, { commissions: 50000 });
    await expectBlocked(b.id, viaAmounts.employee.id, 'NEWS_RUNS');

    const viaDays = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const [q1c] = await runsOf(viaDays.employee.id);
    await service.calculateEmployeePayroll(b.id, q1c.payrollPeriodId, viaDays.employee.id, { workedDays: 10 });
    await expectBlocked(b.id, viaDays.employee.id, 'NEWS_RUNS');
  }, 60000);

  it('G: manual adjustments block deletion', async () => {
    const b = await business('G');
    const { employee } = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const [q1] = await runsOf(employee.id);
    await service.createPayrollAdjustment(b.id, q1.id, { type: 'LOAN_DEDUCTION', amount: 1000, description: 'Synthetic' } as any);
    await expectBlocked(b.id, employee.id, 'ADJUSTED_RUNS');
  }, 60000);

  it('H/I/J/M: posted, paid, partially paid and closed history block deletion', async () => {
    const b = await business('HIJM');
    const posted = await hire(b.id, 'MONTHLY', '2026-10-01', '2026-10-31');
    const [run] = await runsOf(posted.employee.id);
    await service.updatePayrollPeriodStatus(b.id, run.payrollPeriodId, { status: 'POSTED' });
    await expectBlocked(b.id, posted.employee.id, 'POSTED_RUNS'); // H

    await service.createPayrollPaymentBatch(b.id, run.payrollPeriodId, {
      payrollRunIds: [run.id], paymentMethod: 'BANK_TRANSFER', paidAt: '2026-10-31', idempotencyKey: randomUUID(),
    } as any);
    await expectBlocked(b.id, posted.employee.id, 'PAYMENTS'); // I

    // J: Q1 paid, Q2 still an untouched draft: the employee has partial payment history.
    const partial = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const [q1] = await runsOf(partial.employee.id);
    await service.updatePayrollPeriodStatus(b.id, q1.payrollPeriodId, { status: 'POSTED' });
    await service.createPayrollPaymentBatch(b.id, q1.payrollPeriodId, {
      payrollRunIds: [q1.id], paymentMethod: 'CASH', paidAt: '2026-11-15', idempotencyKey: randomUUID(),
    } as any);
    await expectBlocked(b.id, partial.employee.id, 'PAYMENTS');
    // A PENDING payment that already carries payment data is not a pristine draft either.
    const touched = await hire(b.id, 'MONTHLY', '2026-11-01', '2026-11-28');
    await prisma.payrollPayment.updateMany({ where: { employeeId: touched.employee.id }, data: { paymentMethod: 'CASH' } });
    await expectBlocked(b.id, touched.employee.id, 'PAYMENT_ACTIVITY');

    await service.updatePayrollPeriodStatus(b.id, run.payrollPeriodId, { status: 'CLOSED' });
    await expectBlocked(b.id, posted.employee.id, 'CLOSED_PERIODS'); // M
  }, 60000);

  it('K/L: settlements and related accounting movements block deletion', async () => {
    const b = await business('KL');
    const settled = await hire(b.id, 'MONTHLY', '2026-11-01', '2026-11-28');
    await prisma.payrollContractSettlement.create({ data: {
      businessId: b.id, employeeId: settled.employee.id, contractId: settled.contract.id, type: 'REAL_TERMINATION',
      startDate: new Date('2026-11-01'), endDate: new Date('2026-11-28'), usedParameters: {},
    } });
    await expectBlocked(b.id, settled.employee.id, 'SETTLEMENTS');

    const booked = await hire(b.id, 'MONTHLY', '2026-11-01', '2026-11-28');
    const [run] = await runsOf(booked.employee.id);
    await prisma.accountingMovement.create({ data: {
      businessId: b.id, pucCuentaCode: '5105', amount: 1, date: new Date('2026-11-30'), originType: 'PAYROLL_RUN', originId: run.id,
    } });
    await expectBlocked(b.id, booked.employee.id, 'ACCOUNTING_MOVEMENTS');
  }, 60000);

  it('N: deletion racing automatic generation never leaves orphans or duplicates', async () => {
    for (let i = 0; i < 3; i += 1) {
      const b = await business(`N${i}`);
      const { employee } = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28', false);
      const [deleted, generated] = await Promise.allSettled([
        service.deleteEmployeeRecord(b.id, employee.id),
        service.ensureEmployeePayrollRuns(b.id, employee.id),
      ]);
      const exists = await prisma.employee.count({ where: { id: employee.id } });
      if (exists) {
        expect(deleted.status).toBe('rejected');
        expect(await prisma.payrollRun.count({ where: { employeeId: employee.id } })).toBeLessThanOrEqual(2);
      } else {
        expect(deleted.status).toBe('fulfilled');
        await expectGone(b.id, employee.id);
      }
      expect(['fulfilled', 'rejected']).toContain(generated.status);
    }
  }, 60000);

  it('O: deletion racing posting either deletes untouched drafts or is blocked by the posting', async () => {
    for (let i = 0; i < 3; i += 1) {
      const b = await business(`O${i}`);
      const { employee } = await hire(b.id, 'MONTHLY', '2026-11-01', '2026-11-28');
      const [run] = await runsOf(employee.id);
      const [deleted, posting] = await Promise.allSettled([
        service.deleteEmployeeRecord(b.id, employee.id),
        service.updatePayrollPeriodStatus(b.id, run.payrollPeriodId, { status: 'POSTED' }),
      ]);
      const movements = await prisma.accountingMovement.findMany({ where: { businessId: b.id } });
      if (deleted.status === 'fulfilled') {
        expect(await prisma.payrollRun.count({ where: { employeeId: employee.id } })).toBe(0);
        expect(movements.some((movement) => movement.originId === run.id)).toBe(false);
      } else {
        expect(posting.status).toBe('fulfilled');
        expect(deleted.reason.response?.code ?? deleted.reason.message).toMatch(/EMPLOYEE_HAS_HISTORY|Volvé a intentarlo/);
        expect((await prisma.payrollRun.findUniqueOrThrow({ where: { id: run.id } })).postedAt).not.toBeNull();
      }
    }
  }, 60000);

  it('P: a failure inside the delete transaction rolls everything back', async () => {
    const b = await business('P');
    const { employee } = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const before = await snapshot(b.id);
    const original = prisma.$transaction.bind(prisma);
    jest.spyOn(prisma, '$transaction').mockImplementationOnce(((fn: any) => original((tx: any) => fn(new Proxy(tx, {
      get: (target, key) => key === 'employee'
        ? new Proxy(target.employee, { get: (model, method) => method === 'delete'
          ? async () => { throw new Error('Synthetic failure after drafts were deleted'); }
          : Reflect.get(model, method) })
        : Reflect.get(target, key),
    })))) as any);
    await expect(service.deleteEmployeeRecord(b.id, employee.id)).rejects.toThrow(/Synthetic failure/);
    expect(await snapshot(b.id)).toEqual(before);
  }, 60000);

  it('Q: another business cannot delete or inspect the employee', async () => {
    const owner = await business('Qowner');
    const intruder = await business('Qintruder');
    const { employee } = await hire(owner.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const before = await snapshot(owner.id);
    await expect(service.deleteEmployeeRecord(intruder.id, employee.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.getEmployeeDeletionCheck(intruder.id, employee.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(await snapshot(owner.id)).toEqual(before);
  }, 60000);

  it('reported case: the monthly overview returns exactly to its pre-creation amounts after deletion', async () => {
    const b = await business('Overview');
    const prior = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-30');
    const overviewBefore = await service.previewMonthlyOverview(b.id, { year: 2026, month: 11 });
    const otherRunsBefore = await snapshot(b.id);

    const { employee } = await hire(b.id, 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const runs = await runsOf(employee.id);
    expect(runs.map((run) => [run.workedDays, Number(run.netPay)])).toEqual([[15, 1001193], [13, 867700]]);
    const withEmployee = await service.previewMonthlyOverview(b.id, { year: 2026, month: 11 });
    expect(withEmployee.runs.some((run: any) => run.employeeId === employee.id)).toBe(true);

    await service.deleteEmployeeRecord(b.id, employee.id);
    const overviewAfter = await service.previewMonthlyOverview(b.id, { year: 2026, month: 11 });
    expect(JSON.parse(JSON.stringify(overviewAfter))).toEqual(JSON.parse(JSON.stringify(overviewBefore)));
    const after = await snapshot(b.id);
    for (const table of ['runs', 'payments', 'concepts', 'movements']) expect(after[table]).toEqual(otherRunsBefore[table]);
    expect(after.movements).toHaveLength(0);
    expect(prior.employee.id).toBeDefined();
  }, 60000);
});
