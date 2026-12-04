import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { PrismaClient, PayrollPaymentCycle } from '@prisma/client';
import { PayrollService } from '../src/payroll/payroll.service';
import { createBusinessFixture, verifyIsolatedTestEnvironment } from './business-fixtures';

// Run only against a marked, disposable PostgreSQL database with existing payroll seeds.
// Dates assume the operational day is in December 2026 (Dec Q1 started, Dec Q2 not yet).
const prisma = new PrismaClient();
const service = new PayrollService(prisma as any);

const business = (label: string) => createBusinessFixture(prisma, { data: {
  name: `Correct ${label}`, slug: `correct-${label.toLowerCase()}-${randomUUID()}`, fiscalId: 'SYNTHETIC', phoneWhatsapp: '000', status: 'ACTIVE',
} });

let arlId: string;
// Same full payload the Nómina contract editor sends on every save.
const terms = (paymentCycle: PayrollPaymentCycle, startDate: string, endDate?: string) => ({
  contractType: 'INDEFINITE', salaryMonthly: 2000000, startDate, endDate, isRemote: false, applyLaw1819: true, paymentCycle, arlRiskClassId: arlId,
}) as any;

async function hire(businessId: string, cycle: PayrollPaymentCycle, start: string, end?: string) {
  const employee = await service.createEmployee(businessId, { firstName: 'Correccion', lastName: 'Synthetic', documentNumber: randomUUID() });
  const contract = await service.createContractWithPayroll(businessId, employee.id, terms(cycle, start, end));
  return { employee, contract };
}

const correct = (businessId: string, contractId: string, cycle: PayrollPaymentCycle, start: string, end?: string) =>
  service.updateContractWithPayroll(businessId, contractId, terms(cycle, start, end));

/** [yyyy-mm, slot, workedDays] of the employee's runs, chronological. */
async function runsOf(employeeId: string) {
  const runs = await prisma.payrollRun.findMany({
    where: { employeeId }, include: { period: true },
    orderBy: [{ period: { year: 'asc' } }, { period: { month: 'asc' } }, { period: { installmentNumber: 'asc' } }],
  });
  return runs.map((run) => [
    `${run.period.year}-${String(run.period.month).padStart(2, '0')}`,
    run.period.paymentCycle === 'MONTHLY' ? 'M' : `Q${run.period.installmentNumber}`,
    run.workedDays,
  ]);
}

/** No month with two payment cycles and no run in a cycle the contract does not have (V). */
async function expectConsistent(employeeId: string) {
  const contract = await prisma.employeeContract.findFirstOrThrow({ where: { employeeId, isActive: true } });
  const runs = await prisma.payrollRun.findMany({ where: { employeeId }, include: { period: true, payments: true } });
  for (const run of runs) {
    expect(run.period.paymentCycle).toBe(contract.paymentCycle);
    expect(run.contractId).toBe(contract.id);
    expect(run.payments).toHaveLength(1);
  }
  expect(contract.installmentsCount).toBe(contract.paymentCycle === 'BIWEEKLY' ? 2 : 1);
  const keys = runs.map((run) => run.payrollPeriodId);
  expect(new Set(keys).size).toBe(keys.length);
}

async function snapshot(businessId: string) {
  const [contracts, runs, payments, concepts, movements] = await Promise.all([
    prisma.employeeContract.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollRun.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollPayment.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollConceptResult.findMany({ where: { payrollRun: { businessId } }, orderBy: { id: 'asc' } }),
    prisma.accountingMovement.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.parse(JSON.stringify({ contracts, runs, payments, concepts, movements }));
}

async function firstRun(employeeId: string) {
  return prisma.payrollRun.findFirstOrThrow({
    where: { employeeId }, include: { period: true },
    orderBy: [{ period: { month: 'asc' } }, { period: { installmentNumber: 'asc' } }],
  });
}

describe('Correcting contracts reconciles automatic payroll drafts (isolated PostgreSQL)', () => {
  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    arlId = (await prisma.payrollArlRiskClass.findFirstOrThrow({ where: { isActive: true } })).id;
  });
  afterAll(async () => { await prisma.$disconnect(); });
  afterEach(() => jest.restoreAllMocks());

  it('A (Victoria): monthly -> biweekly replaces the monthly drafts, keeps dates, no overlap', async () => {
    const b = await business('A');
    const { employee, contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'M', 30], ['2026-12', 'M', 30]]);
    const result = await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    expect(result).toMatchObject({ paymentCycle: 'BIWEEKLY', replacedPayrollRuns: 2, payrollGeneration: { error: null } });
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
    await expectConsistent(employee.id);
  }, 60000);

  it('B: biweekly -> monthly replaces both fortnights', async () => {
    const b = await business('B');
    const { employee, contract } = await hire(b.id, 'BIWEEKLY', '2026-11-01');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
    await correct(b.id, contract.id, 'MONTHLY', '2026-11-01');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'M', 30], ['2026-12', 'M', 30]]);
    await expectConsistent(employee.id);
  }, 60000);

  it.each([
    ['C novelties', 'news'], ['D posted', 'posted'], ['E paid', 'paid'],
  ] as const)('%s: protected runs block both cycle changes and nothing changes', async (label, kind) => {
    for (const [from, to] of [['MONTHLY', 'BIWEEKLY'], ['BIWEEKLY', 'MONTHLY']] as const) {
      const b = await business(`${label.split(' ')[0]}${from}`);
      const { employee, contract } = await hire(b.id, from, '2026-11-01');
      const run = await firstRun(employee.id);
      if (kind === 'news') {
        await service.calculateEmployeePayroll(b.id, run.payrollPeriodId, employee.id, { commissions: 50000 });
      } else {
        await service.updatePayrollPeriodStatus(b.id, run.payrollPeriodId, { status: 'POSTED' });
        if (kind === 'paid') {
          await service.createPayrollPaymentBatch(b.id, run.payrollPeriodId, {
            payrollRunIds: [run.id], paymentMethod: 'CASH', paidAt: '2026-11-30', idempotencyKey: randomUUID(),
          } as any);
        }
      }
      const before = await snapshot(b.id);
      const attempt = correct(b.id, contract.id, to, '2026-11-01');
      await expect(attempt).rejects.toBeInstanceOf(BadRequestException);
      if (kind === 'news') {
        // O: the real reason and the period, never "contabilizada" for an unposted run.
        await expect(attempt).rejects.toThrow(/nóminas con novedades \(2026-11 (mensual|primera quincena)\)/);
        await expect(attempt).rejects.not.toThrow(/contabilizad/);
      }
      expect(await snapshot(b.id)).toEqual(before);
    }
  }, 120000);

  it('F/G (Santiago): start 03/12 -> 01/11 -> 03/12 keeps one coherent set of drafts and stays deletable', async () => {
    const b = await business('FG');
    const { employee, contract } = await hire(b.id, 'BIWEEKLY', '2026-12-03');
    expect(await runsOf(employee.id)).toEqual([['2026-12', 'Q1', 13]]);

    await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
    await expectConsistent(employee.id);

    await correct(b.id, contract.id, 'BIWEEKLY', '2026-12-03');
    expect(await runsOf(employee.id)).toEqual([['2026-12', 'Q1', 13]]);
    await expectConsistent(employee.id);
    // C: no false block after the corrections.
    expect(await service.getEmployeeDeletionCheck(b.id, employee.id)).toMatchObject({ canDelete: true, draftPayrollRuns: 1 });
  }, 60000);

  it('H: moving the start date inside the same fortnight recalculates that draft only', async () => {
    const b = await business('H');
    const { employee, contract } = await hire(b.id, 'BIWEEKLY', '2026-11-01');
    const notQ1 = { employeeId: employee.id, NOT: { period: { month: 11, installmentNumber: 1 } } };
    const untouched = await prisma.payrollRun.findMany({ where: notQ1, orderBy: { id: 'asc' } });
    const result = await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-05');
    expect(result.replacedPayrollRuns).toBe(1);
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 11], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
    expect(await prisma.payrollRun.findMany({ where: notQ1, orderBy: { id: 'asc' } })).toEqual(untouched);
  }, 60000);

  it('I: an end date trims the affected drafts and creates nothing after it', async () => {
    const b = await business('I');
    const { employee, contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
    await correct(b.id, contract.id, 'MONTHLY', '2026-11-01', '2026-11-20');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'M', 20]]);
  }, 60000);

  it('J: date changes touching protected runs are blocked; changes that do not affect them pass', async () => {
    const b = await business('J');
    const { employee, contract } = await hire(b.id, 'BIWEEKLY', '2026-11-01');
    const q1 = await firstRun(employee.id);
    await service.calculateEmployeePayroll(b.id, q1.payrollPeriodId, employee.id, { commissions: 50000 });
    const before = await snapshot(b.id);
    await expect(correct(b.id, contract.id, 'BIWEEKLY', '2026-11-10')).rejects.toThrow(/primera quincena/);
    await expect(correct(b.id, contract.id, 'BIWEEKLY', '2026-12-03')).rejects.toBeInstanceOf(BadRequestException);
    expect(await snapshot(b.id)).toEqual(before);
    // An end date after the protected fortnight only trims later drafts.
    await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01', '2026-11-30');
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15]]);
    expect(Number((await prisma.payrollRun.findUniqueOrThrow({ where: { id: q1.id } })).commissions)).toBe(50000);
  }, 60000);

  it('K/L/M: employees corrected by cycle or by dates are deleted with all their drafts', async () => {
    const b = await business('KL');
    const byCycle = await hire(b.id, 'MONTHLY', '2026-11-01');
    await correct(b.id, byCycle.contract.id, 'BIWEEKLY', '2026-11-01');
    const byDate = await hire(b.id, 'BIWEEKLY', '2026-12-03');
    await correct(b.id, byDate.contract.id, 'BIWEEKLY', '2026-11-01');
    await expect(service.deleteEmployeeRecord(b.id, byCycle.employee.id)).resolves.toEqual({ ok: true, deletedPayrollRuns: 3 });
    await expect(service.deleteEmployeeRecord(b.id, byDate.employee.id)).resolves.toEqual({ ok: true, deletedPayrollRuns: 3 });
    expect(await prisma.payrollRun.count({ where: { businessId: b.id } })).toBe(0);
    expect(await prisma.payrollPayment.count({ where: { businessId: b.id } })).toBe(0);
  }, 60000);

  it('N/O: drafts generated before a correction made elsewhere stay verifiable by their own snapshot', async () => {
    const b = await business('N');
    const { employee, contract } = await hire(b.id, 'BIWEEKLY', '2026-12-03');
    // Legacy path: the contract changed without reconciling (what happened to the reported records).
    await prisma.employeeContract.update({ where: { id: contract.id }, data: { startDate: new Date('2026-11-01') } });
    expect(await service.getEmployeeDeletionCheck(b.id, employee.id)).toMatchObject({ canDelete: true, draftPayrollRuns: 1 });
    // Without a snapshot the origin cannot be proven: blocked with that exact reason.
    await prisma.payrollRun.updateMany({ where: { employeeId: employee.id }, data: { usedParameters: {} } });
    const check = await service.getEmployeeDeletionCheck(b.id, employee.id);
    expect(check.canDelete).toBe(false);
    expect(check.checks.filter((item) => item.count).map((item) => item.code)).toEqual(['UNVERIFIED_RUNS']);
  }, 60000);

  it('P: simultaneous corrections and generation end in one coherent set, without duplicates', async () => {
    for (let i = 0; i < 3; i += 1) {
      const b = await business(`P${i}`);
      const { employee, contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
      const results = await Promise.allSettled([
        correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01'),
        correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01'),
        service.ensureEmployeePayrollRuns(b.id, employee.id),
        service.getEmployeeDeletionCheck(b.id, employee.id),
      ]);
      expect(results.slice(0, 2).some((result) => result.status === 'fulfilled')).toBe(true);
      await service.ensureEmployeePayrollRuns(b.id, employee.id);
      expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
      await expectConsistent(employee.id);
    }
  }, 120000);

  it('Q: a failure during reconciliation keeps the original contract and drafts', async () => {
    const b = await business('Q');
    const { contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
    const before = await snapshot(b.id);
    const original = prisma.$transaction.bind(prisma);
    jest.spyOn(prisma, '$transaction').mockImplementationOnce(((fn: any) => original((tx: any) => fn(new Proxy(tx, {
      get: (target, key) => key === 'payrollRun'
        ? new Proxy(target.payrollRun, { get: (model, method) => method === 'deleteMany'
          ? async () => { throw new Error('Synthetic failure while replacing drafts'); }
          : Reflect.get(model, method) })
        : Reflect.get(target, key),
    })))) as any);
    await expect(correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01')).rejects.toThrow(/Synthetic failure/);
    expect(await snapshot(b.id)).toEqual(before);
  }, 60000);

  it('R: a retried correction is a no-op, and a failed regeneration is completed by the retry', async () => {
    const b = await business('R');
    const { employee, contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
    const calculate = service.calculateEmployeePayroll.bind(service);
    jest.spyOn(service, 'calculateEmployeePayroll')
      .mockImplementationOnce(async () => { throw new Error('Synthetic generation failure'); })
      .mockImplementation(calculate);
    const failed = await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    expect((failed as any).payrollGeneration?.error).toMatch(/Synthetic generation failure/);
    // Missing, never incompatible: no monthly draft survives the corrected contract.
    await expectConsistent(employee.id);
    const retry = await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    expect(retry.replacedPayrollRuns).toBe(0);
    const ids = (await prisma.payrollRun.findMany({ where: { employeeId: employee.id }, orderBy: { id: 'asc' } })).map((run) => run.id);
    expect(await runsOf(employee.id)).toEqual([['2026-11', 'Q1', 15], ['2026-11', 'Q2', 15], ['2026-12', 'Q1', 15]]);
    await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    expect((await prisma.payrollRun.findMany({ where: { employeeId: employee.id }, orderBy: { id: 'asc' } })).map((run) => run.id)).toEqual(ids);
  }, 60000);

  it('S/T/U: other employees, accounting and the monthly overview match a direct registration', async () => {
    const b = await business('STU');
    const other = await hire(b.id, 'MONTHLY', '2026-10-01');
    const octRun = await firstRun(other.employee.id);
    await service.updatePayrollPeriodStatus(b.id, octRun.payrollPeriodId, { status: 'POSTED' });
    const otherBefore = await snapshot(b.id);

    const { employee, contract } = await hire(b.id, 'MONTHLY', '2026-11-01');
    await correct(b.id, contract.id, 'BIWEEKLY', '2026-11-01');
    const after = await snapshot(b.id);
    const othersOnly = (rows: any[]) => rows.filter((row) => row.employeeId !== employee.id);
    for (const table of ['runs', 'payments']) expect(othersOnly(after[table])).toEqual(otherBefore[table]);
    expect(after.movements).toEqual(otherBefore.movements);
    expect(after.movements.length).toBeGreaterThan(0);

    // U: same overview as registering the corrected terms directly.
    const direct = await business('STUdirect');
    await hire(direct.id, 'MONTHLY', '2026-10-01');
    await hire(direct.id, 'BIWEEKLY', '2026-11-01');
    const amounts = (overview: any) => overview.runs
      .map((run: any) => [run.workedDays, String(run.netPay), String(run.realEmployerCost)]).sort();
    expect(amounts(await service.previewMonthlyOverview(b.id, { year: 2026, month: 11 })))
      .toEqual(amounts(await service.previewMonthlyOverview(direct.id, { year: 2026, month: 11 })));
  }, 60000);
});
