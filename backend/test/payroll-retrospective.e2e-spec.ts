import { randomUUID } from 'node:crypto';
import { PrismaClient, PayrollPaymentCycle } from '@prisma/client';
import { PayrollService } from '../src/payroll/payroll.service';
import { createBusinessFixture, verifyIsolatedTestEnvironment } from './business-fixtures';

// Run only against a marked, disposable PostgreSQL database with existing payroll seeds.
const prisma = new PrismaClient();
const service = new PayrollService(prisma as any);
const cases = [
  ['A', 'OPEN', 'OPEN', '2026-11-01', '2026-11-30', '2026-10-25', 'BIWEEKLY'],
  ['B', 'OPEN', 'OPEN', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['C', 'CLOSED', 'OPEN', '2026-11-01', '2026-11-28', '2026-11-16', 'BIWEEKLY'],
  ['D', 'CALCULATED', 'CALCULATED', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['E', 'POSTED', 'OPEN', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['F', 'POSTED', 'POSTED', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['G', 'PAID', 'OPEN', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['H', 'OPEN', 'OPEN', '2026-11-01', '2026-11-20', '2026-11-30', 'BIWEEKLY'],
  ['I', 'OPEN', 'OPEN', '2026-11-01', '2026-11-15', '2026-11-30', 'BIWEEKLY'],
  ['J', 'OPEN', 'OPEN', '2026-11-16', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['K', 'CALCULATED', 'OPEN', '2026-11-01', '2026-11-28', '2026-11-30', 'MONTHLY'],
  ['L', 'CLOSED', 'CLOSED', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
  ['M', 'CALCULATED', 'CALCULATED', '2026-11-01', '2026-11-28', '2026-11-30', 'BIWEEKLY'],
] as const;

async function hire(businessId: string, label: string, cycle: PayrollPaymentCycle, start: string, end: string) {
  const employee = await service.createEmployee(businessId, {
    firstName: label, lastName: 'Synthetic', documentNumber: randomUUID(), position: 'Pasante',
  });
  const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({ where: { isActive: true } });
  const contract = await service.createContract(businessId, employee.id, {
    contractType: 'FIXED_TERM', salaryMonthly: 1905750, startDate: start, endDate: end,
    paymentCycle: cycle, arlRiskClassId: arl.id,
  } as any);
  return { employee, contract };
}

async function financial(businessId: string) {
  const [runs, payments, concepts, movements] = await Promise.all([
    prisma.payrollRun.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollPayment.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
    prisma.payrollConceptResult.findMany({ where: { payrollRun: { businessId } }, orderBy: { id: 'asc' } }),
    prisma.accountingMovement.findMany({ where: { businessId }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.parse(JSON.stringify({ runs, payments, concepts, movements })) as Record<string, any[]>;
}

describe('Retrospective payroll A–M (isolated PostgreSQL)', () => {
  beforeAll(async () => { await verifyIsolatedTestEnvironment(); });
  afterAll(async () => { await prisma.$disconnect(); });

  it('serializes concurrent missing-run preparations without replacing runs or creating accounting', async () => {
    const b = await createBusinessFixture(prisma, { data: {
      name: 'Concurrent retro', slug: `retro-race-${randomUUID()}`, fiscalId: 'TEST', phoneWhatsapp: '000', status: 'ACTIVE',
    } });
    const person = await hire(b.id, 'Concurrent', 'BIWEEKLY', '2026-11-01', '2026-11-28');
    const dto = { year: 2026, month: 11, paymentCycle: 'BIWEEKLY' as const, installmentNumber: 1 };
    await Promise.all([1, 2, 3].map(() => service.preparePayrollPeriod(b.id, { ...dto, idempotencyKey: randomUUID() })));
    const result = await financial(b.id);
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0].employeeId).toBe(person.employee.id);
    expect(result.payments).toHaveLength(1);
    expect(result.movements).toHaveLength(0);
    await service.preparePayrollPeriod(b.id, { ...dto, idempotencyKey: randomUUID() });
    expect(await financial(b.id)).toEqual(result);
  });

  it('does not reopen or overwrite a period when posting races with adding an employee', async () => {
    const b = await createBusinessFixture(prisma, { data: {
      name: 'Posting retro', slug: `retro-post-${randomUUID()}`, fiscalId: 'TEST', phoneWhatsapp: '000', status: 'ACTIVE',
    } });
    const prior = await hire(b.id, 'Prior', 'MONTHLY', '2026-11-01', '2026-11-28');
    const period = await service.createPayrollPeriod(b.id, { year: 2026, month: 11, paymentCycle: 'MONTHLY' });
    await service.calculateEmployeePayroll(b.id, period.id, prior.employee.id);
    const retro = await hire(b.id, 'Retro', 'MONTHLY', '2026-11-01', '2026-11-28');
    const results = await Promise.allSettled([
      service.preparePayrollPeriod(b.id, { year: 2026, month: 11, paymentCycle: 'MONTHLY', installmentNumber: null, idempotencyKey: randomUUID() }),
      service.updatePayrollPeriodStatus(b.id, period.id, { status: 'POSTED' }),
    ]);
    expect(results[1].status).toBe('fulfilled');
    expect((await prisma.payrollPeriod.findUniqueOrThrow({ where: { id: period.id } })).status).toBe('POSTED');
    const runs = await service.listPayrollRuns(b.id, period.id);
    expect(runs.every((run) => Boolean(run.postedAt))).toBe(true);
    expect(runs.filter((run) => run.employeeId === retro.employee.id).length).toBeLessThanOrEqual(1);
  });

  it.each(cases)('%s preserves prior records and uses effective contractual dates', async (label, q1State, q2State, start, end, created, cycle) => {
    const business = await createBusinessFixture(prisma, { data: {
      name: `Retro ${label}`, slug: `retro-${label.toLowerCase()}-${randomUUID()}`, fiscalId: 'SYNTHETIC',
      phoneWhatsapp: '000', status: 'ACTIVE',
    } });
    const bid = business.id;
    const prior = await hire(bid, 'Prior', cycle, '2026-11-01', '2026-11-30');
    const periods: any[] = [];
    for (const n of cycle === 'MONTHLY' ? [1] : [1, 2]) {
      const period = await service.createPayrollPeriod(bid, { year: 2026, month: 11, paymentCycle: cycle, installmentNumber: n });
      const state = n === 1 ? q1State : q2State;
      if (state !== 'OPEN') {
        // Q2's existing formula requires Q1's persisted history.
        if (n === 2 && !(await prisma.payrollRun.count({ where: { employeeId: prior.employee.id, payrollPeriodId: periods[0].id } }))) {
          await service.calculateEmployeePayroll(bid, periods[0].id, prior.employee.id);
        }
        await service.calculateEmployeePayroll(bid, period.id, prior.employee.id, { commissions: 12345 });
        if (state !== 'CALCULATED') await service.updatePayrollPeriodStatus(bid, period.id, { status: 'POSTED' });
        if (state === 'PAID') {
          const run = (await service.listPayrollRuns(bid, period.id))[0];
          await service.createPayrollPaymentBatch(bid, period.id, {
            payrollRunIds: [run.id], paymentMethod: 'BANK_TRANSFER', paidAt: '2026-11-30', idempotencyKey: randomUUID(),
          } as any);
        }
        if (state === 'CLOSED') await service.updatePayrollPeriodStatus(bid, period.id, { status: 'CLOSED' });
      }
      periods.push(period);
    }
    const before = await financial(bid);
    const retro = await hire(bid, label, cycle, start, end);
    await prisma.employee.update({ where: { id: retro.employee.id }, data: { createdAt: new Date(`${created}T15:00:00Z`) } });
    const preview = await service.previewMonthlyOverview(bid, { year: 2026, month: 11 });
    expect(preview.runs.some((run: any) => run.employeeId === retro.employee.id)).toBe(true);
    expect(await financial(bid)).toEqual(before); // Registration and GET-like previews have no financial effects.

    const complementaryIds: string[] = [];
    for (const period of periods) {
      const query = { year: 2026, month: 11, paymentCycle: cycle, installmentNumber: cycle === 'MONTHLY' ? null : period.installmentNumber };
      const candidate = (await service.listPayrollPreparationCandidates(bid, query)).candidates.find((c) => c.employeeId === retro.employee.id);
      const applicable = cycle === 'MONTHLY' || (period.installmentNumber === 1 ? start <= '2026-11-15' : end >= '2026-11-16');
      expect(Boolean(candidate)).toBe(applicable);
      if (!candidate) continue;
      const current = await prisma.payrollPeriod.findUniqueOrThrow({ where: { id: period.id } });
      if (candidate.canComplement) {
        const run = await service.createComplementaryPayrollRun(bid, period.id, retro.employee.id, { reason: 'Explicit synthetic regression test' });
        complementaryIds.push(run.id);
        expect((await prisma.payrollPeriod.findUniqueOrThrow({ where: { id: period.id } })).status).toBe(current.status);
      } else if (candidate.eligible) {
        const idempotencyKey = randomUUID();
        await service.preparePayrollPeriod(bid, { ...query, idempotencyKey });
        const once = await financial(bid);
        await service.preparePayrollPeriod(bid, { ...query, idempotencyKey });
        expect(await financial(bid)).toEqual(once);
      } else {
        expect(candidate.blockedReason).toMatch(/cerrado|primera quincena/);
        const frozen = await financial(bid);
        if (current.status === 'CLOSED') {
          await expect(service.calculateEmployeePayroll(bid, period.id, retro.employee.id)).rejects.toThrow();
        } else {
          await expect(service.calculateEmployeePayroll(bid, period.id, retro.employee.id)).rejects.toThrow(/Q1/);
        }
        expect(await financial(bid)).toEqual(frozen);
        continue;
      }
      const runs = await service.listPayrollRuns(bid, period.id);
      const run = runs.find((item) => item.employeeId === retro.employee.id)!;
      expect(run).toBeDefined();
      expect(runs.filter((item) => item.employeeId === retro.employee.id)).toHaveLength(1);
      expect(run.payments).toHaveLength(1);
      expect(run.payments[0].status).toBe('PENDING');
      expect(run.payments[0].payrollRunId).toBe(run.id);
    }
    const after = await financial(bid);
    for (const table of Object.keys(before)) {
      expect(after[table].filter((row) => before[table].some((old) => old.id === row.id))).toEqual(before[table]);
    }
    const addedMovements = after.movements.filter((row) => !before.movements.some((old) => old.id === row.id));
    expect(addedMovements.every((row) => row.originType === 'PAYROLL_COMPLEMENTARY_RUN' && complementaryIds.includes(row.originId))).toBe(true);
    for (const id of complementaryIds) {
      const entries = addedMovements.filter((row) => row.originId === id);
      expect(entries.length).toBeGreaterThan(0);
      const balance = entries.reduce((sum, row) => sum + (row.nature === 'DEBIT' ? 1 : -1) * Number(row.amount), 0);
      expect(balance).toBe(0);
    }
  }, 30000);
});

describe('Automatic payroll generation on contract creation (isolated PostgreSQL)', () => {
  beforeAll(async () => { await verifyIsolatedTestEnvironment(); });
  afterAll(async () => { await prisma.$disconnect(); });
  afterEach(() => jest.restoreAllMocks());

  const business = (label: string) => createBusinessFixture(prisma, { data: {
    name: `Auto ${label}`, slug: `auto-${label.toLowerCase()}-${randomUUID()}`, fiscalId: 'SYNTHETIC', phoneWhatsapp: '000', status: 'ACTIVE',
  } });
  async function hireAuto(businessId: string, label: string, cycle: PayrollPaymentCycle, start: string, end?: string) {
    const employee = await service.createEmployee(businessId, {
      firstName: label, lastName: 'Synthetic', documentNumber: randomUUID(), position: 'Pasante',
    });
    const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({ where: { isActive: true } });
    const contract = await service.createContractWithPayroll(businessId, employee.id, {
      contractType: 'FIXED_TERM', salaryMonthly: 1905750, startDate: start, endDate: end,
      paymentCycle: cycle, arlRiskClassId: arl.id,
    } as any);
    return { employee, contract };
  }

  it('reported case: retrospective biweekly intern gets both calculated fortnights, unposted and unpaid', async () => {
    const b = await business('Exact');
    const { employee, contract } = await hireAuto(b.id, 'Exact', 'BIWEEKLY', '2026-11-01', '2026-11-28');
    expect(contract.payrollGeneration).toMatchObject({ pending: [], error: null });
    expect(contract.payrollGeneration.created.map((item) => item.installmentNumber)).toEqual([1, 2]);
    const runs = await prisma.payrollRun.findMany({
      where: { employeeId: employee.id }, include: { period: true, payments: true }, orderBy: { period: { installmentNumber: 'asc' } },
    });
    // Regression reference from the validated 2026-12-01 run (same contract and seeds).
    expect(runs.map((run) => [run.workedDays, Number(run.netPay)])).toEqual([[15, 1001193], [13, 867700]]);
    expect(runs.every((run) => run.period.status === 'CALCULATED' && !run.postedAt)).toBe(true);
    expect(runs.flatMap((run) => run.payments).every((payment) => payment.status === 'PENDING')).toBe(true);
    expect(await prisma.accountingMovement.count({ where: { businessId: b.id } })).toBe(0);

    const before = await financial(b.id);
    const again = await service.ensureEmployeePayrollRuns(b.id, employee.id);
    expect(again).toEqual({ created: [], pending: [], error: null });
    expect(await financial(b.id)).toEqual(before);
  }, 30000);

  it('concurrent generation for the same employee creates each run once', async () => {
    const b = await business('Race');
    const employee = await service.createEmployee(b.id, { firstName: 'Race', lastName: 'Synthetic', documentNumber: randomUUID() });
    const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({ where: { isActive: true } });
    await service.createContract(b.id, employee.id, {
      contractType: 'FIXED_TERM', salaryMonthly: 1905750, startDate: '2026-11-01', endDate: '2026-11-28',
      paymentCycle: 'BIWEEKLY', arlRiskClassId: arl.id,
    } as any);
    const results = await Promise.all([1, 2, 3].map(() => service.ensureEmployeePayrollRuns(b.id, employee.id)));
    expect(results.every((result) => result.error === null)).toBe(true);
    expect(await prisma.payrollRun.count({ where: { employeeId: employee.id } })).toBe(2);
    expect(await prisma.payrollPeriod.count({ where: { businessId: b.id } })).toBe(2);
  }, 30000);

  it('a failure mid-generation keeps the contract and a retry completes only what is missing', async () => {
    const b = await business('Retry');
    const real = service.calculateEmployeePayroll.bind(service);
    let calls = 0;
    jest.spyOn(service, 'calculateEmployeePayroll').mockImplementation(async (...args: any[]) => {
      calls += 1;
      if (calls === 2) throw new Error('Synthetic database outage');
      return (real as any)(...args);
    });
    const { employee, contract } = await hireAuto(b.id, 'Retry', 'BIWEEKLY', '2026-11-01', '2026-11-28');
    expect(contract.id).toBeDefined();
    expect(contract.payrollGeneration.error).toMatch(/outage/);
    expect(contract.payrollGeneration.created).toHaveLength(1);
    jest.restoreAllMocks();
    const retry = await service.ensureEmployeePayrollRuns(b.id, employee.id);
    expect(retry.created.map((item) => item.installmentNumber)).toEqual([2]);
    expect(await prisma.employeeContract.count({ where: { employeeId: employee.id } })).toBe(1);
    expect(await prisma.payrollRun.count({ where: { employeeId: employee.id } })).toBe(2);
  }, 30000);

  it('does not create obligations for periods that have not started', async () => {
    const b = await business('Future');
    jest.spyOn(service as any, 'operationalPaymentDate').mockReturnValue(new Date(Date.UTC(2026, 11, 3, 12)));
    const { employee, contract } = await hireAuto(b.id, 'Future', 'BIWEEKLY', '2026-12-01');
    expect(contract.payrollGeneration.created.map((item) => [item.month, item.installmentNumber])).toEqual([[12, 1]]);
    expect(await prisma.payrollRun.count({ where: { employeeId: employee.id } })).toBe(1);
  }, 30000);

  it('archived employees get nothing', async () => {
    const b = await business('Archived');
    const employee = await service.createEmployee(b.id, { firstName: 'Archived', lastName: 'Synthetic', documentNumber: randomUUID() });
    await prisma.employee.update({ where: { id: employee.id }, data: { isActive: false } });
    expect(await service.ensureEmployeePayrollRuns(b.id, employee.id)).toEqual({ created: [], pending: [], error: null });
  });

  const expectedCreated: Record<string, number> = { A: 2, B: 2, C: 0, D: 2, E: 0, F: 0, G: 0, H: 2, I: 1, J: 1, K: 1, L: 0, M: 2 };
  it.each(cases)('%s automatic generation respects period state and preserves prior records', async (label, q1State, q2State, start, end, _created, cycle) => {
    const b = await business(label);
    const bid = b.id;
    const prior = await hire(bid, 'Prior', cycle, '2026-11-01', '2026-11-30');
    const periods: any[] = [];
    for (const n of cycle === 'MONTHLY' ? [1] : [1, 2]) {
      const period = await service.createPayrollPeriod(bid, { year: 2026, month: 11, paymentCycle: cycle, installmentNumber: n });
      const state = n === 1 ? q1State : q2State;
      if (state !== 'OPEN') {
        if (n === 2 && !(await prisma.payrollRun.count({ where: { employeeId: prior.employee.id, payrollPeriodId: periods[0].id } }))) {
          await service.calculateEmployeePayroll(bid, periods[0].id, prior.employee.id);
        }
        await service.calculateEmployeePayroll(bid, period.id, prior.employee.id, { commissions: 12345 });
        if (state !== 'CALCULATED') await service.updatePayrollPeriodStatus(bid, period.id, { status: 'POSTED' });
        if (state === 'PAID') {
          const run = (await service.listPayrollRuns(bid, period.id))[0];
          await service.createPayrollPaymentBatch(bid, period.id, {
            payrollRunIds: [run.id], paymentMethod: 'BANK_TRANSFER', paidAt: '2026-11-30', idempotencyKey: randomUUID(),
          } as any);
        }
        if (state === 'CLOSED') await service.updatePayrollPeriodStatus(bid, period.id, { status: 'CLOSED' });
      }
      periods.push(period);
    }
    const before = await financial(bid);
    const statuses = await prisma.payrollPeriod.findMany({ where: { businessId: bid }, orderBy: { id: 'asc' }, select: { id: true, status: true } });

    const { employee, contract } = await hireAuto(bid, label, cycle, start, end);
    const generation = contract.payrollGeneration;
    expect(generation.error).toBeNull();
    expect(generation.created).toHaveLength(expectedCreated[label]);
    const retroRuns = await prisma.payrollRun.findMany({ where: { employeeId: employee.id }, include: { payments: true } });
    expect(retroRuns).toHaveLength(expectedCreated[label]);
    expect(retroRuns.every((run) => !run.postedAt && run.payments.every((payment) => payment.status === 'PENDING'))).toBe(true);
    // Every applicable fortnight without a run reports a concrete impediment.
    const applicable = cycle === 'MONTHLY' ? 1 : Number(start <= '2026-11-15') + Number(end >= '2026-11-16');
    expect(generation.pending).toHaveLength(applicable - expectedCreated[label]);
    expect(generation.pending.every((item) => /contabilizado|cerrado|Q1/.test(item.reason))).toBe(true);

    const after = await financial(bid);
    for (const table of Object.keys(before)) {
      expect(after[table].filter((row) => before[table].some((old) => old.id === row.id))).toEqual(before[table]);
    }
    expect(after.movements).toHaveLength(before.movements.length);
    // Calculating never posts, closes or reopens: only OPEN periods advance to CALCULATED.
    for (const old of statuses) {
      const now = await prisma.payrollPeriod.findUniqueOrThrow({ where: { id: old.id } });
      expect(now.status).toBe(old.status === 'OPEN' && retroRuns.some((run) => run.payrollPeriodId === old.id) ? 'CALCULATED' : old.status);
    }
    const overview = await service.previewMonthlyOverview(bid, { year: 2026, month: 11 });
    expect(overview.runs.some((run: any) => run.employeeId === employee.id)).toBe(true);
    expect(overview.runs.some((run: any) => run.employeeId === prior.employee.id)).toBe(true);
  }, 30000);
});
