import {
  createBusinessFixture,
  verifyIsolatedTestEnvironment,
} from './business-fixtures';
import { PrismaClient } from '@prisma/client';
import { PayrollService } from './../src/payroll/payroll.service';
import { FeatureFlagsService } from './../src/common/config/feature-flags';

// Requires an isolated *_test database with payroll parameters, PUC and mappings seeded.
// Every scenario runs real payroll (calculate + post) before the definitive settlement.
const prisma = new PrismaClient();
const enabled = {
  payrollContractTerminationEnabled: true,
} as FeatureFlagsService;

const PROVISION_LINES = ['SEVERANCE', 'SEVERANCE_INTEREST', 'VACATION'];
const PRIMA_LINES = [
  'SERVICE_BONUS_SEMESTER_ONE',
  'SERVICE_BONUS_SEMESTER_TWO',
];

describe('Payroll definitive settlement accounting (Integration)', () => {
  let service: PayrollService;
  const businessIds: string[] = [];
  let docSeq = 0;

  async function newBusiness(label: string) {
    const business = await createBusinessFixture(prisma, {
      data: {
        name: `Settlement ${label}`,
        slug: `settlement-${label}-${Date.now()}`,
        fiscalId: '900123456',
        phoneWhatsapp: '3001234567',
        status: 'ACTIVE',
      },
    });
    businessIds.push(business.id);
    return business.id;
  }

  async function hire(
    businessId: string,
    startDate: string,
    paymentCycle: 'MONTHLY' | 'BIWEEKLY' = 'MONTHLY',
  ) {
    docSeq += 1;
    const employee = await service.createEmployee(businessId, {
      firstName: 'Sintético',
      lastName: `S-${docSeq}`,
      documentNumber: `S-${docSeq}-${Date.now()}`,
    });
    const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({
      where: { isActive: true },
    });
    const contract = await service.createContract(businessId, employee.id, {
      contractType: 'INDEFINITE',
      salaryMonthly: 2_000_000,
      startDate,
      paymentCycle,
      arlRiskClassId: arl.id,
    } as any);
    return { employeeId: employee.id, contractId: contract.id };
  }

  async function payroll(
    businessId: string,
    employeeId: string,
    month: number,
    opts: {
      cycle?: 'MONTHLY' | 'BIWEEKLY';
      installment?: 1 | 2;
      post?: boolean;
    } = {},
  ) {
    const period = await service.createPayrollPeriod(businessId, {
      year: 2026,
      month,
      paymentCycle: opts.cycle ?? 'MONTHLY',
      installmentNumber: opts.installment,
    } as any);
    await service.calculateEmployeePayroll(
      businessId,
      period.id,
      employeeId,
      {},
    );
    if (opts.post !== false) {
      await service.updatePayrollPeriodStatus(businessId, period.id, {
        status: 'POSTED',
      } as any);
    }
    return period;
  }

  async function endContract(contractId: string, endDate: string) {
    // Fixture rule: the contract end date is registered before the final payroll.
    await prisma.employeeContract.update({
      where: { id: contractId },
      data: { endDate: new Date(`${endDate}T00:00:00Z`) },
    });
  }

  function settle(businessId: string, contractId: string, endDate: string) {
    return service.createContractSettlement(businessId, contractId, {
      endDate,
      terminationReason: 'MUTUAL_AGREEMENT',
    } as any) as Promise<any>;
  }

  /**
   * Liability credited for this contract per settlement line, split by source.
   * Run provisions, prima regularizations and paid prima come from real movements.
   */
  async function ledger(businessId: string, settlement: any) {
    const runs = await prisma.payrollRun.findMany({
      where: { businessId, contractId: settlement.contractId },
      select: { id: true, period: { select: { month: true } } },
    });
    const runMovements = await prisma.accountingMovement.findMany({
      where: { businessId, originId: { in: runs.map((run) => run.id) } },
    });
    const settlementMovements = await prisma.accountingMovement.findMany({
      where: {
        businessId,
        originType: 'PAYROLL_SETTLEMENT',
        originId: settlement.id,
      },
    });
    const sum = (items: { amount: unknown }[]) =>
      items.reduce((total, item) => total + Number(item.amount), 0);
    const primaLine = (month: number) =>
      month <= 6 ? PRIMA_LINES[0] : PRIMA_LINES[1];

    const provisioned: Record<string, number> = {};
    for (const run of runs) {
      for (const movement of runMovements.filter(
        (m) => m.originId === run.id,
      )) {
        const role = movement.accountingRole ?? '';
        const code =
          role === 'SERVICE_BONUS_CREDIT'
            ? primaLine(run.period.month)
            : role.replace(/_CREDIT$/, '');
        if (role.endsWith('_CREDIT') && code !== 'NET_PAY') {
          provisioned[code] =
            (provisioned[code] ?? 0) + Number(movement.amount);
        }
      }
    }
    const paidPrima = await prisma.payrollBenefitPayment.findMany({
      where: { businessId, contractId: settlement.contractId, status: 'PAID' },
    });
    const benefitMovements = await prisma.accountingMovement.findMany({
      where: {
        businessId,
        OR: [
          {
            originType: 'PAYROLL_BENEFIT_PAYMENT',
            originId: { in: paidPrima.map((payment) => payment.id) },
            nature: 'DEBIT',
          },
          {
            originType: 'PAYROLL_INITIAL_BALANCE',
            originId: { contains: settlement.contractId },
            nature: 'CREDIT',
          },
        ],
      },
    });
    for (const movement of benefitMovements) {
      const payment = paidPrima.find((item) => item.id === movement.originId);
      const code = payment
        ? PRIMA_LINES[payment.semester! - 1]
        : PRIMA_LINES[Number(movement.originId!.slice(-1)) - 1];
      provisioned[code] =
        (provisioned[code] ?? 0) +
        (payment ? -Number(movement.amount) : Number(movement.amount));
    }

    // Signed: an excess-provision reversal posts the mapped account on the other side.
    const adjustment = (code: string, side: 'DEBIT' | 'CREDIT') =>
      settlementMovements
        .filter((movement) => movement.accountingRole === `${code}_${side}`)
        .reduce(
          (total, movement) =>
            total +
            (movement.nature === side ? 1 : -1) * Number(movement.amount),
          0,
        );
    const obligation = (code: string) =>
      Number(settlement.lines.find((line: any) => line.code === code).amount);
    return { provisioned, adjustment, obligation, settlementMovements, sum };
  }

  /** After the settlement the contract's liability equals the obligation exactly. */
  async function expectNoDuplication(businessId: string, settlement: any) {
    const book = await ledger(businessId, settlement);
    for (const code of [...PROVISION_LINES, ...PRIMA_LINES]) {
      const already = book.provisioned[code] ?? 0;
      const credit = book.adjustment(code, 'CREDIT');
      // Expense and liability move together: the entry is not only balanced but paired.
      expect(book.adjustment(code, 'DEBIT')).toBe(credit);
      expect(already + credit).toBe(book.obligation(code));
    }
    const debit = book.sum(
      book.settlementMovements.filter((m) => m.nature === 'DEBIT'),
    );
    const credit = book.sum(
      book.settlementMovements.filter((m) => m.nature === 'CREDIT'),
    );
    expect(debit).toBe(credit);
    return book;
  }

  async function expectArchived(
    employeeId: string,
    contractId: string,
    settlementId: string,
  ) {
    expect(
      (await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } }))
        .isActive,
    ).toBe(false);
    expect(
      (
        await prisma.employeeContract.findUniqueOrThrow({
          where: { id: contractId },
        })
      ).isActive,
    ).toBe(false);
    const stored = await prisma.payrollContractSettlement.findUniqueOrThrow({
      where: { id: settlementId },
    });
    expect(stored.status).toBe('POSTED');
    expect(
      (stored.usedParameters as any).accountingReconciliation,
    ).toHaveLength(5);
  }

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    service = new PayrollService(prisma as any, enabled);
  });

  afterAll(async () => {
    for (const businessId of businessIds) {
      await prisma.accountingMovement.deleteMany({ where: { businessId } });
      await prisma.payrollPayment.deleteMany({ where: { businessId } });
      await prisma.payrollBenefitPayment.deleteMany({ where: { businessId } });
      await prisma.payrollContractSettlement.deleteMany({
        where: { businessId },
      });
      await prisma.payrollRun.deleteMany({ where: { businessId } });
      await prisma.payrollPeriod.deleteMany({ where: { businessId } });
      await prisma.employeeContract.deleteMany({ where: { businessId } });
      await prisma.employee.deleteMany({ where: { businessId } });
      await prisma.payrollAccountingMapping.deleteMany({
        where: { businessId },
      });
      await prisma.businessSlug.deleteMany({ where: { businessId } });
      await prisma.business.delete({ where: { id: businessId } });
    }
    await prisma.$disconnect();
  });

  it('A. no provisions on the books: recognizes the whole obligation once', async () => {
    const businessId = await newBusiness('a');
    // Before periodic payroll (Jul 2026): no run, so nothing was provisioned.
    const { employeeId, contractId } = await hire(businessId, '2026-01-01');
    const settlement = await settle(businessId, contractId, '2026-05-31');
    const book = await expectNoDuplication(businessId, settlement);
    for (const code of [...PROVISION_LINES, PRIMA_LINES[0]]) {
      expect(book.adjustment(code, 'CREDIT')).toBe(book.obligation(code));
    }
    await expectArchived(employeeId, contractId, settlement.id);
  });

  it('B/O. every month provisioned: no expense or liability is recognized twice', async () => {
    const businessId = await newBusiness('b');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9, 10])
      await payroll(businessId, employeeId, month);
    const settlement = await settle(businessId, contractId, '2026-10-31');
    const book = await expectNoDuplication(businessId, settlement);
    // Before this fix the entry credited every full line again on top of the runs.
    expect(book.adjustment('SEVERANCE', 'CREDIT')).toBeLessThan(1000);
    // Monthly 12% interest provisions exceed the legal days/360 interest: reversed.
    expect(book.adjustment('SEVERANCE_INTEREST', 'CREDIT')).toBeLessThan(0);
    const interestReversal = book.settlementMovements.filter(
      (m) => m.accountingRole === 'SEVERANCE_INTEREST_CREDIT',
    );
    expect(interestReversal.map((m) => m.nature)).toEqual(['DEBIT']);
    await expectArchived(employeeId, contractId, settlement.id);
  });

  it('C. partially provisioned year: only the missing part is recognized', async () => {
    const businessId = await newBusiness('c');
    const { employeeId, contractId } = await hire(businessId, '2026-01-01');
    for (const month of [7, 8, 9, 10])
      await payroll(businessId, employeeId, month);
    const settlement = await settle(businessId, contractId, '2026-10-31');
    const book = await expectNoDuplication(businessId, settlement);
    expect(book.adjustment('SEVERANCE', 'CREDIT')).toBeGreaterThan(0);
    expect(book.provisioned.SEVERANCE).toBeGreaterThan(0);
    // Jan–Jun had no payroll runs: semester one is recognized in full.
    expect(book.adjustment(PRIMA_LINES[0], 'CREDIT')).toBe(
      book.obligation(PRIMA_LINES[0]),
    );
  });

  it('D/E. paid and partially paid prima reduce the liability without duplicating it', async () => {
    const businessId = await newBusiness('d');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9]) await payroll(businessId, employeeId, month);
    const runs = await prisma.payrollRun.findMany({ where: { contractId } });
    const provisioned = runs.reduce((t, r) => t + Number(r.serviceBonus), 0);
    // Partial payment of semester two prima, covered by posted provisions.
    await service.createContractBenefitPayment(businessId, contractId, {
      type: 'PRIMA',
      year: 2026,
      semester: 2,
      amount: Math.round(provisioned / 2),
      paidAt: '2026-09-30',
      paymentMethod: 'BANK_TRANSFER',
    } as any);
    await payroll(businessId, employeeId, 10);
    const settlement = await settle(businessId, contractId, '2026-10-31');
    const book = await expectNoDuplication(businessId, settlement);
    const line = settlement.lines.find((l: any) => l.code === PRIMA_LINES[1]);
    expect(Number(line.metadata.paidAmount)).toBe(Math.round(provisioned / 2));
    expect(book.provisioned[PRIMA_LINES[1]]).toBeGreaterThan(0);
  });

  it('E. prima paid with a provision regularization is not recognized again', async () => {
    const businessId = await newBusiness('e');
    const { employeeId, contractId } = await hire(businessId, '2026-01-01');
    for (const month of [7, 8]) await payroll(businessId, employeeId, month);
    // Semester one had no runs: paying it requires the regularization entry.
    await service.createContractBenefitPayment(businessId, contractId, {
      type: 'PRIMA',
      year: 2026,
      semester: 1,
      amount: 1_000_000,
      paidAt: '2026-08-20',
      paymentMethod: 'BANK_TRANSFER',
      regularizeMissingProvision: true,
    } as any);
    for (const month of [9, 10]) await payroll(businessId, employeeId, month);
    const settlement = await settle(businessId, contractId, '2026-10-31');
    await expectNoDuplication(businessId, settlement);
  });

  it('F. an unposted (replaceable) payroll blocks the confirmation', async () => {
    const businessId = await newBusiness('f');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9]) await payroll(businessId, employeeId, month);
    await payroll(businessId, employeeId, 10, { post: false });
    await expect(
      settle(businessId, contractId, '2026-10-31'),
    ).rejects.toMatchObject({
      response: { code: 'SETTLEMENT_PAYROLL_NOT_POSTED' },
    });
    const preview: any = await service.simulateContractSettlement(
      businessId,
      contractId,
      { endDate: '2026-10-31' } as any,
    );
    expect(preview.confirmationBlocker.code).toBe(
      'SETTLEMENT_PAYROLL_NOT_POSTED',
    );
    expect(
      await prisma.payrollContractSettlement.count({ where: { businessId } }),
    ).toBe(0);
    expect(
      (await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } }))
        .isActive,
    ).toBe(true);
  });

  it('G. a replaced contract with history blocks; a same-day correction does not', async () => {
    const businessId = await newBusiness('g');
    const { employeeId } = await hire(businessId, '2026-07-01');
    await payroll(businessId, employeeId, 7);
    const arl = await prisma.payrollArlRiskClass.findFirstOrThrow({
      where: { isActive: true },
    });
    const replacement = await service.createContract(businessId, employeeId, {
      contractType: 'INDEFINITE',
      salaryMonthly: 2_500_000,
      startDate: '2026-08-01',
      paymentCycle: 'MONTHLY',
      arlRiskClassId: arl.id,
    } as any);
    for (const month of [8, 9, 10])
      await payroll(businessId, employeeId, month);
    await expect(
      settle(businessId, replacement.id, '2026-10-31'),
    ).rejects.toMatchObject({
      response: { code: 'SETTLEMENT_REPLACED_CONTRACT' },
    });

    // Same start date and no history: a data-entry correction, settled normally.
    const fixed = await newBusiness('g2');
    const first = await hire(fixed, '2026-07-01');
    const corrected = await service.createContract(fixed, first.employeeId, {
      contractType: 'INDEFINITE',
      salaryMonthly: 2_100_000,
      startDate: '2026-07-01',
      paymentCycle: 'MONTHLY',
      arlRiskClassId: arl.id,
    } as any);
    for (const month of [7, 8, 9, 10]) {
      await payroll(fixed, first.employeeId, month);
    }
    const settlement = await settle(fixed, corrected.id, '2026-10-31');
    await expectNoDuplication(fixed, settlement);
  });

  it('H. monthly employee settled mid-month', async () => {
    const businessId = await newBusiness('h');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9]) await payroll(businessId, employeeId, month);
    await endContract(contractId, '2026-10-15');
    await payroll(businessId, employeeId, 10);
    const settlement = await settle(businessId, contractId, '2026-10-15');
    await expectNoDuplication(businessId, settlement);
    await expectArchived(employeeId, contractId, settlement.id);
  });

  it('I/J/K. biweekly settled in Q1 and Q2, pending salary payments stay payable', async () => {
    for (const [label, endDate, lastInstallment] of [
      ['i', '2026-10-10', 1],
      ['j', '2026-10-25', 2],
    ] as const) {
      const businessId = await newBusiness(label);
      const { employeeId, contractId } = await hire(
        businessId,
        '2026-07-01',
        'BIWEEKLY',
      );
      for (const month of [7, 8, 9]) {
        for (const installment of [1, 2] as const) {
          await payroll(businessId, employeeId, month, {
            cycle: 'BIWEEKLY',
            installment,
          });
        }
      }
      await endContract(contractId, endDate);
      for (let installment = 1; installment <= lastInstallment; installment++) {
        await payroll(businessId, employeeId, 10, {
          cycle: 'BIWEEKLY',
          installment: installment as 1 | 2,
        });
      }
      const settlement = await settle(businessId, contractId, endDate);
      await expectNoDuplication(businessId, settlement);
      await expectArchived(employeeId, contractId, settlement.id);

      // K: the archived employee's salary payments are kept and can still be paid.
      const pending = await prisma.payrollPayment.findMany({
        where: { businessId, contractId, status: 'PENDING' },
      });
      expect(pending.length).toBe(6 + lastInstallment);
      await service.updatePayrollPaymentStatus(businessId, pending[0].id, {
        status: 'PAID',
        paymentMethod: 'BANK_TRANSFER',
      } as any);
      expect(
        (
          await prisma.payrollPayment.findUniqueOrThrow({
            where: { id: pending[0].id },
          })
        ).status,
      ).toBe('PAID');
    }
  });

  it('L. all payroll already paid: settlement entry unchanged by salary payments', async () => {
    const businessId = await newBusiness('l');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9, 10])
      await payroll(businessId, employeeId, month);
    for (const payment of await prisma.payrollPayment.findMany({
      where: { businessId, contractId },
    })) {
      await service.updatePayrollPaymentStatus(businessId, payment.id, {
        status: 'PAID',
        paymentMethod: 'CASH',
      } as any);
    }
    const settlement = await settle(businessId, contractId, '2026-10-31');
    await expectNoDuplication(businessId, settlement);
  });

  it('M/N. concurrent confirmations with provisions post one entry; a failure rolls back', async () => {
    const businessId = await newBusiness('m');
    const { employeeId, contractId } = await hire(businessId, '2026-07-01');
    for (const month of [7, 8, 9, 10])
      await payroll(businessId, employeeId, month);
    const before = await prisma.accountingMovement.count({
      where: { businessId },
    });

    // Fails inside the settlement entry, after the archive and the reconciliation.
    const failing = jest
      .spyOn(service as any, 'balanceAccountingMovementsForRounding')
      .mockImplementationOnce(() => {
        throw new Error('accounting failure');
      });
    await expect(settle(businessId, contractId, '2026-10-31')).rejects.toThrow(
      'accounting failure',
    );
    failing.mockRestore();
    expect(
      await prisma.accountingMovement.count({ where: { businessId } }),
    ).toBe(before);
    expect(
      (await prisma.employee.findUniqueOrThrow({ where: { id: employeeId } }))
        .isActive,
    ).toBe(true);

    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        settle(businessId, contractId, '2026-10-31'),
      ),
    );
    const fulfilled = results.filter((r) => r.status === 'fulfilled') as any[];
    expect(fulfilled).toHaveLength(1);
    await expectNoDuplication(businessId, fulfilled[0].value);
    // Previous payroll movements are untouched.
    expect(
      await prisma.accountingMovement.count({
        where: { businessId, originType: { not: 'PAYROLL_SETTLEMENT' } },
      }),
    ).toBe(before);
  });
});
