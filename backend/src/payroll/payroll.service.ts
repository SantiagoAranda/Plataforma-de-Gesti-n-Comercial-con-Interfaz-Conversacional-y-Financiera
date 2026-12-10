import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AccountingMovementOriginType,
  LegalPersonType,
  MovementNature,
  PaymentMethod,
  PayrollAccountingSide,
  PayrollAdjustmentType,
  PayrollConceptCategory,
  PayrollContractType,
  PayrollEventStatus,
  PayrollEventType,
  PayrollEventUnit,
  PayrollPaymentStatus,
  PayrollPaymentType,
  PayrollPaymentCycle,
  PayrollPeriodStatus,
  PayrollSettlementStatus,
  PayrollSettlementType,
  PayrollTerminationReason,
  Prisma,
} from '@prisma/client';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { FeatureFlagsService } from '../common/config/feature-flags';
import { parsePayrollAccountingMappingTemplate } from '../common/payroll/payroll-accounting-mapping-template';
import { businessDateAtCurrentTime } from '../common/date/accounting-date';
import { UpdateGlobalConfigDto } from './dto/update-global-config.dto';
import { UpdateBusinessConfigDto } from './dto/update-business-config.dto';
import { CreateEmployeeDto, UpdateEmployeeDto } from './dto/employee.dto';
import {
  CreateEmployeeContractDto,
  UpdateEmployeeContractDto,
} from './dto/contract.dto';
import { CreatePayrollPeriodDto } from './dto/create-payroll-period.dto';
import { CreateComplementaryPayrollRunDto } from './dto/create-complementary-payroll-run.dto';
import { UpdatePayrollPeriodStatusDto } from './dto/update-payroll-period-status.dto';
import { CreatePayrollAdjustmentDto } from './dto/create-payroll-adjustment.dto';
import { CalculatePayrollDto } from './dto/calculate-payroll.dto';
import {
  CreatePayrollEventDto,
  UpdatePayrollEventDto,
} from './dto/payroll-event.dto';
import { CreateContractSettlementDto } from './dto/create-contract-settlement.dto';
import { SimulateContractSettlementDto } from './dto/simulate-contract-settlement.dto';
import { QueryContractSettlementsDto } from './dto/query-contract-settlements.dto';
import {
  CreatePayrollBenefitPaymentDto,
  CreatePayrollPaymentBatchDto,
  PreparePayrollPeriodDto,
  QueryPayrollPreparationCandidatesDto,
  PreviewPayrollDto,
  ConfirmPayrollPaymentDto,
  MonthlyPayrollOverviewDto,
  CreatePayrollPaymentDto,
  UpdatePayrollPaymentStatusDto,
} from './dto/payroll-payment.dto';

type PayrollTx = Prisma.TransactionClient | PrismaService;

type PayrollPeriodRef = {
  year: number;
  month: number;
  paymentCycle?: PayrollPaymentCycle;
  installmentNumber?: number | null;
};

type SolidarityPreviousInstallment = {
  ibcAmount: Prisma.Decimal;
  solidarityFund: Prisma.Decimal;
  source: 'PERSISTED_Q1' | 'PREVIEW_Q1' | 'NOT_APPLICABLE_Q1';
};

type PreviewPayrollOptions = {
  useExistingPeriodId?: boolean;
  /** Only monthly overview may supply Q1 preview history instead of persisted Q1. */
  usePreviewQ1History?: boolean;
};

const PERIODIC_PAYROLL_MINIMUM = { year: 2026, month: 7 } as const;
/** Real reason a payroll run is history (shown when deleting or correcting a record). */
const PAYROLL_RUN_PROTECTION_LABELS = {
  POSTED_RUNS: 'Nóminas contabilizadas',
  CLOSED_PERIODS: 'Nóminas en períodos cerrados',
  PAID_PAYMENTS: 'Pagos realizados',
  PAYMENT_ACTIVITY: 'Pagos con datos registrados',
  ADJUSTED_RUNS: 'Ajustes manuales',
  COMPLEMENTARY_RUNS: 'Nóminas complementarias',
  NEWS_RUNS: 'Nóminas con novedades',
  OTHER_DEPENDENCIES: 'Otras dependencias financieras',
  UNVERIFIED_RUNS: 'Nóminas cuya procedencia no puede verificarse',
} as const;
const TERMINATION_FLOW_REQUIRED_MESSAGE =
  'Este contrato tiene nóminas registradas. Para retirar al empleado usá «Desvincular empleado → Finalizar contrato laboral». Para cambiar sus condiciones, creá un nuevo contrato.';
const CONTRACT_TERMINATION_DISABLED_MESSAGE =
  'La confirmación definitiva de desvinculaciones está bloqueada hasta resolver el riesgo contable de provisiones duplicadas. Podés simular la liquidación.';
const DATED_OVERTIME_REQUIRED_MESSAGE =
  'Las horas extra deben registrarse como una novedad fechada del período.';
const PERIODIC_PAYROLL_DAILY_VALIDITY_MESSAGE =
  'Las nóminas anteriores a agosto de 2026 requieren cálculo por vigencias diarias y todavía no están habilitadas.';

type SettlementScope = 'CURRENT_YEAR' | 'CURRENT_SEMESTER_CUTOFF';

const EARNING_CODES_WITHOUT_CREDIT = new Set([
  'SALARY',
  'TRANSPORT_ALLOWANCE',
  'CONNECTIVITY_ALLOWANCE',
  'COMMISSIONS',
  'NON_SALARY_BONUS',
  'OVERTIME_TOTAL',
]);

const DAILY_BASIS_BENEFIT_PROFILE = 'DAYS_360_720';

const OVERTIME_RATE_CODE_TO_ADJUSTMENT_TYPE: Record<
  string,
  PayrollAdjustmentType
> = {
  HORA_ORDINARIA_NOCTURNA: PayrollAdjustmentType.NIGHT_SURCHARGE,
  HORA_EXTRA_DIURNA: PayrollAdjustmentType.OVERTIME_DAY,
  HORA_EXTRA_NOCTURNO: PayrollAdjustmentType.OVERTIME_NIGHT,
  HORA_DOMINICAL_FESTIVO: PayrollAdjustmentType.SUNDAY_HOLIDAY_DAY,
  HORA_EXTRA_DOM_FESTIVO: PayrollAdjustmentType.SUNDAY_HOLIDAY_EXTRA_DAY,
  HORA_DOM_FESTIVO_NOCTURNO: PayrollAdjustmentType.SUNDAY_HOLIDAY_NIGHT,
  HORA_EXTRA_NOCTURNO_DOM_FESTIVO:
    PayrollAdjustmentType.SUNDAY_HOLIDAY_EXTRA_NIGHT,
};

const SUPPLEMENTARY_ADJUSTMENT_TYPES = new Set<PayrollAdjustmentType>([
  PayrollAdjustmentType.NIGHT_SURCHARGE,
  PayrollAdjustmentType.OVERTIME_DAY,
  PayrollAdjustmentType.OVERTIME_NIGHT,
  PayrollAdjustmentType.SUNDAY_HOLIDAY_DAY,
  PayrollAdjustmentType.SUNDAY_HOLIDAY_EXTRA_DAY,
  PayrollAdjustmentType.SUNDAY_HOLIDAY_NIGHT,
  PayrollAdjustmentType.SUNDAY_HOLIDAY_EXTRA_NIGHT,
]);
type PayrollAccountingMappingRequirement = {
  role: string;
  requiredSide: PayrollAccountingSide;
  paymentMethod?: PaymentMethod | null;
};

type MissingPayrollAccountingMapping = PayrollAccountingMappingRequirement & {
  reason: 'MISSING' | 'INACTIVE' | 'ACCOUNT_NOT_FOUND' | 'ACCOUNT_INACTIVE';
};

@Injectable()
export class PayrollService {
  private readonly logger = new Logger(PayrollService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    // Typed with the class (not Pick<>) so Nest emits the right injection token.
    private readonly featureFlags: FeatureFlagsService = {
      payrollContractTerminationEnabled: false,
    } as FeatureFlagsService,
  ) {}

  private parseYear(year: string) {
    const parsed = Number(year);
    if (!Number.isInteger(parsed) || parsed < 1900) {
      throw new BadRequestException('Invalid year');
    }
    return parsed;
  }

  private parseDate(value: string, fieldName: string) {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${fieldName} is invalid`);
    }
    return parsed;
  }

  /** Date-only payroll inputs are Colombian operational days, stored at noon UTC
   * so serialization cannot move them to the preceding day in America/Bogota. */
  private operationalPaymentDate(value?: string) {
    if (!value) {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/Bogota',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).formatToParts(new Date());
      const valueFor = (type: string) =>
        Number(parts.find((part) => part.type === type)?.value);
      return new Date(
        Date.UTC(valueFor('year'), valueFor('month') - 1, valueFor('day'), 12),
      );
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) throw new BadRequestException('paidAt is invalid');
    const [, year, month, day] = match;
    const date = new Date(
      Date.UTC(Number(year), Number(month) - 1, Number(day), 12),
    );
    if (
      date.getUTCFullYear() !== Number(year) ||
      date.getUTCMonth() !== Number(month) - 1 ||
      date.getUTCDate() !== Number(day)
    )
      throw new BadRequestException('paidAt is invalid');
    return date;
  }

  private loadPayrollAccountingMappingTemplate() {
    const filePath = path.join(
      process.cwd(),
      'prisma',
      'seed-data',
      'payroll_accounting_mapping.csv',
    );

    if (!fs.existsSync(filePath)) {
      throw new BadRequestException(
        'No se encontro la plantilla de cuentas contables de nomina.',
      );
    }

    return parsePayrollAccountingMappingTemplate(
      fs.readFileSync(filePath, 'utf8'),
    );
  }

  private async assertPayrollPucAccountExists(
    tx: PayrollTx,
    accountCode: string,
  ) {
    const code = accountCode.trim();

    if (code.length === 4) {
      const account = await tx.pucCuenta.findUnique({
        where: { code },
        select: { code: true },
      });
      if (account) return;
    }

    if (code.length === 6) {
      const subaccount = await tx.pucSubcuenta.findFirst({
        where: { code, active: true },
        select: { code: true },
      });
      if (subaccount) return;
    }

    throw new BadRequestException(
      `Cuenta PUC de nomina no existe o esta inactiva: ${code}`,
    );
  }

  private async ensureDefaultPayrollAccountingMappingsForBusiness(
    businessId: string,
    tx: PayrollTx = this.prisma,
  ) {
    const rows = this.loadPayrollAccountingMappingTemplate();

    for (const row of rows) {
      await this.assertPayrollPucAccountExists(tx, row.account_code);
      await tx.payrollAccountingMapping.upsert({
        where: {
          businessId_conceptCode_side: {
            businessId,
            conceptCode: row.concept_code,
            side: row.side,
          },
        },
        update: {
          conceptName: row.concept_name,
          accountCode: row.account_code,
          accountName: row.account_name,
          isActive: true,
        },
        create: {
          businessId,
          conceptCode: row.concept_code,
          conceptName: row.concept_name,
          accountCode: row.account_code,
          accountName: row.account_name,
          side: row.side,
          isActive: true,
        },
      });
    }

    return rows.length;
  }

  private normalizeText(value?: string | null) {
    if (value == null) return undefined;
    const normalized = value?.trim();
    return normalized ? normalized : undefined;
  }

  private normalizeNullableText(value?: string | null) {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const normalized = value.trim();
    return normalized ? normalized : null;
  }

  private isUniqueError(error: unknown) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
  }

  private referenceDateForYear(year: number, value?: string) {
    if (value) {
      const parsed = this.parseDate(value, 'referenceDate');
      if (parsed.getUTCFullYear() !== year) {
        throw new BadRequestException(
          'referenceDate must belong to the requested year',
        );
      }
      return this.startOfUtcDay(parsed);
    }
    const today = this.startOfUtcDay(new Date());
    return today.getUTCFullYear() === year
      ? today
      : new Date(Date.UTC(year, 11, 31));
  }

  private payrollPeriodReferenceDate(period: PayrollPeriodRef) {
    if (
      period.paymentCycle === PayrollPaymentCycle.BIWEEKLY &&
      period.installmentNumber === 1
    ) {
      return new Date(Date.UTC(period.year, period.month - 1, 15));
    }
    return new Date(Date.UTC(period.year, period.month, 0));
  }

  private payrollMonthIndex(year: number, month: number) {
    return year * 12 + month - 1;
  }

  private assertPeriodicPayrollEnabled(
    period: Pick<PayrollPeriodRef, 'year' | 'month'>,
  ) {
    if (
      this.payrollMonthIndex(period.year, period.month) <
      this.payrollMonthIndex(
        PERIODIC_PAYROLL_MINIMUM.year,
        PERIODIC_PAYROLL_MINIMUM.month,
      )
    ) {
      throw new BadRequestException(PERIODIC_PAYROLL_DAILY_VALIDITY_MESSAGE);
    }
  }

  private assertPayrollPreparationWindow(
    period: Pick<PayrollPeriodRef, 'year' | 'month'>,
    now = new Date(),
  ) {
    this.assertPeriodicPayrollEnabled(period);
    const requested = this.payrollMonthIndex(period.year, period.month);
    const current = this.payrollMonthIndex(
      now.getUTCFullYear(),
      now.getUTCMonth() + 1,
    );
    if (requested > current + 1) {
      throw new BadRequestException(
        'Solo se permite preparar el mes actual o el mes inmediatamente siguiente.',
      );
    }
  }

  private async findActiveGlobalParameter(
    referenceDate: Date,
    tx: PayrollTx = this.prisma,
  ) {
    return tx.payrollGlobalParameter.findFirst({
      where: {
        isActive: true,
        effectiveFrom: { lte: referenceDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: referenceDate } }],
      },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
    });
  }

  private async getActiveGlobalParameterOrThrow(
    referenceDate: Date,
    tx: PayrollTx = this.prisma,
  ) {
    const globalParameter = await this.findActiveGlobalParameter(
      referenceDate,
      tx,
    );
    if (!globalParameter) {
      throw new NotFoundException('Payroll global parameter not found');
    }
    return globalParameter;
  }

  private async getConfiguredSmmlv(
    businessId: string,
    referenceDate: Date,
    tx: PayrollTx = this.prisma,
  ) {
    const globalParameter = await this.getActiveGlobalParameterOrThrow(
      referenceDate,
      tx,
    );
    return globalParameter.smmlv;
  }

  private async assertMinimumSalary(
    businessId: string,
    startDate: Date,
    salaryMonthly: number | Prisma.Decimal,
    tx: PayrollTx = this.prisma,
  ) {
    const smmlv = await this.getConfiguredSmmlv(businessId, startDate, tx);
    if (new Prisma.Decimal(salaryMonthly).lessThan(smmlv)) {
      throw new BadRequestException(
        'El salario mensual no puede ser inferior al salario mínimo legal vigente.',
      );
    }
  }

  private async assertEmployeeBelongsToBusiness(
    businessId: string,
    employeeId: string,
    tx: PayrollTx = this.prisma,
  ) {
    const employee = await tx.employee.findFirst({
      where: { id: employeeId, businessId },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    return employee;
  }

  private async assertCatalogReferences(
    arlRiskClassId?: string | null,
    tx: PayrollTx = this.prisma,
  ) {
    if (arlRiskClassId) {
      const arl = await tx.payrollArlRiskClass.findFirst({
        where: { id: arlRiskClassId, isActive: true },
      });
      if (!arl) throw new BadRequestException('arlRiskClassId is invalid');
    }
  }

  async getGlobalConfig(yearParam: string, referenceDateParam?: string) {
    const year = this.parseYear(yearParam);
    const referenceDate = this.referenceDateForYear(year, referenceDateParam);
    const globalParameter = await this.prisma.payrollGlobalParameter.findFirst({
      where: {
        isActive: true,
        effectiveFrom: { lte: referenceDate },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: referenceDate } }],
      },
      orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
      include: {
        overtimeRates: { where: { isActive: true }, orderBy: { code: 'asc' } },
        solidarityBrackets: { orderBy: { fromSmmlv: 'asc' } },
      },
    });
    if (!globalParameter) {
      throw new NotFoundException('Payroll global parameter not found');
    }
    return globalParameter;
  }

  async updateGlobalConfig(
    yearParam: string,
    userId: string | undefined,
    dto: UpdateGlobalConfigDto,
  ) {
    const year = this.parseYear(yearParam);
    const keys = Object.keys(dto) as (keyof UpdateGlobalConfigDto)[];
    if (!keys.length) throw new BadRequestException('No fields to update');

    return this.prisma.$transaction(async (tx) => {
      const existing = await this.getActiveGlobalParameterOrThrow(
        this.referenceDateForYear(year),
        tx,
      );

      const changedFields: Record<
        string,
        { previous: string | null; next: string | number | boolean | null }
      > = {};
      for (const key of keys) {
        const current = existing[key as keyof typeof existing] as unknown;
        const previous =
          current === null || current === undefined ? null : String(current);
        const next = dto[key];
        if (previous !== String(next)) {
          changedFields[key] = { previous, next: next ?? null };
        }
      }

      const updated = await tx.payrollGlobalParameter.update({
        where: { id: existing.id },
        data: dto as Prisma.PayrollGlobalParameterUpdateInput,
        include: {
          overtimeRates: {
            where: { isActive: true },
            orderBy: { code: 'asc' },
          },
          solidarityBrackets: { orderBy: { fromSmmlv: 'asc' } },
        },
      });

      if (Object.keys(changedFields).length) {
        await tx.payrollLegalUpdateNotice.create({
          data: {
            globalParameterId: existing.id,
            year,
            title: `Payroll legal parameters updated for ${year}`,
            description: 'Active payroll global parameters were updated.',
            changedFields: changedFields as Prisma.InputJsonObject,
            createdByUserId: userId,
          },
        });
      }

      return updated;
    });
  }

  async getBusinessConfig(
    businessId: string,
    yearParam: string,
    referenceDateParam?: string,
  ) {
    const year = this.parseYear(yearParam);
    const referenceDate = this.referenceDateForYear(year, referenceDateParam);
    const [businessParameter, globalFallback] = await Promise.all([
      this.prisma.payrollBusinessParameter.findUnique({
        where: { businessId_year: { businessId, year } },
        include: { globalParameter: true },
      }),
      this.prisma.payrollGlobalParameter.findFirst({
        where: {
          isActive: true,
          effectiveFrom: { lte: referenceDate },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: referenceDate } }],
        },
        orderBy: [{ effectiveFrom: 'desc' }, { version: 'desc' }],
        include: {
          overtimeRates: {
            where: { isActive: true },
            orderBy: { code: 'asc' },
          },
        },
      }),
    ]);

    return {
      businessParameter,
      globalFallback,
      ignoredLegacyLegalOverrides: businessParameter
        ? [
            'weeklyHours',
            'monthlyHours',
            'customSmmlv',
            'customTransportAllowance',
          ].filter(
            (field) =>
              businessParameter[field as keyof typeof businessParameter] !==
              null,
          )
        : [],
    };
  }

  async updateBusinessConfig(
    businessId: string,
    yearParam: string,
    dto: UpdateBusinessConfigDto,
  ) {
    const year = this.parseYear(yearParam);
    const forbiddenLegalOverrides = [
      'weeklyHours',
      'monthlyHours',
      'customSmmlv',
      'customTransportAllowance',
    ].filter(
      (field) => dto[field as keyof UpdateBusinessConfigDto] !== undefined,
    );
    if (forbiddenLegalOverrides.length) {
      throw new BadRequestException(
        `Los parámetros legales globales no admiten overrides por negocio: ${forbiddenLegalOverrides.join(', ')}`,
      );
    }
    const globalParameter = await this.findActiveGlobalParameter(
      this.referenceDateForYear(year),
    );

    return this.prisma.payrollBusinessParameter.upsert({
      where: { businessId_year: { businessId, year } },
      create: {
        businessId,
        year,
        globalParameterId: globalParameter?.id,
        ...dto,
      },
      update: {
        globalParameterId: globalParameter?.id,
        ...dto,
      },
      include: { globalParameter: true },
    });
  }

  async listCiiu(q?: string, limitParam?: string) {
    const limit = Math.min(Math.max(Number(limitParam) || 50, 1), 100);
    const search = q?.trim();
    return this.prisma.economicActivityCiiu.findMany({
      where: {
        isActive: true,
        ...(search
          ? {
              OR: [
                { code: { contains: search, mode: 'insensitive' } },
                { description: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { code: 'asc' },
      take: limit,
    });
  }

  async listArlRisks() {
    return this.prisma.payrollArlRiskClass.findMany({
      where: { isActive: true },
      orderBy: { level: 'asc' },
    });
  }

  async listOvertimeRates(yearParam: string, referenceDateParam?: string) {
    const year = this.parseYear(yearParam);
    const globalParameter = await this.getActiveGlobalParameterOrThrow(
      this.referenceDateForYear(year, referenceDateParam),
    );
    return this.prisma.payrollOvertimeRate.findMany({
      where: { globalParameterId: globalParameter.id, isActive: true },
      orderBy: { code: 'asc' },
    });
  }

  async listSolidarityBrackets(yearParam: string, referenceDateParam?: string) {
    const year = this.parseYear(yearParam);
    const globalParameter = await this.getActiveGlobalParameterOrThrow(
      this.referenceDateForYear(year, referenceDateParam),
    );
    return this.prisma.payrollSolidarityBracket.findMany({
      where: { globalParameterId: globalParameter.id },
      orderBy: { fromSmmlv: 'asc' },
    });
  }

  async createEmployee(businessId: string, dto: CreateEmployeeDto) {
    const documentNumber = this.normalizeText(dto.documentNumber);
    if (!documentNumber) {
      throw new BadRequestException('documentNumber is required');
    }

    try {
      return await this.prisma.employee.create({
        data: {
          businessId,
          firstName: dto.firstName.trim(),
          lastName: dto.lastName.trim(),
          documentType: this.normalizeNullableText(dto.documentType),
          documentNumber,
          position: this.normalizeNullableText(dto.position),
          email: this.normalizeNullableText(dto.email),
          phone: this.normalizeNullableText(dto.phone),
        },
      });
    } catch (error) {
      if (this.isUniqueError(error)) {
        throw new ConflictException('Employee documentNumber already exists');
      }
      throw error;
    }
  }

  async listEmployees(businessId: string, q?: string, isActiveParam?: string) {
    const search = q?.trim();
    if (
      isActiveParam !== undefined &&
      isActiveParam !== 'true' &&
      isActiveParam !== 'false'
    ) {
      throw new BadRequestException('isActive must be true or false');
    }
    const isActive =
      isActiveParam === undefined ? undefined : isActiveParam === 'true';

    return this.prisma.employee.findMany({
      where: {
        businessId,
        ...(isActive === undefined ? {} : { isActive }),
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: 'insensitive' } },
                { lastName: { contains: search, mode: 'insensitive' } },
                { documentNumber: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
                { phone: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async getEmployee(businessId: string, id: string) {
    const employee = await this.prisma.employee.findFirst({
      where: { id, businessId },
      include: { contracts: { orderBy: { startDate: 'desc' } } },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    return employee;
  }

  async updateEmployee(businessId: string, id: string, dto: UpdateEmployeeDto) {
    const existing = await this.assertEmployeeBelongsToBusiness(businessId, id);
    const nextDocumentNumber = this.normalizeText(dto.documentNumber);

    if (nextDocumentNumber && nextDocumentNumber !== existing.documentNumber) {
      const duplicated = await this.prisma.employee.findFirst({
        where: {
          businessId,
          documentNumber: nextDocumentNumber,
          NOT: { id },
        },
      });
      if (duplicated) {
        throw new ConflictException('Employee documentNumber already exists');
      }
    }

    return this.prisma.employee.update({
      where: { id },
      data: {
        firstName: dto.firstName?.trim(),
        lastName: dto.lastName?.trim(),
        documentType: this.normalizeNullableText(dto.documentType),
        documentNumber: nextDocumentNumber,
        position: this.normalizeNullableText(dto.position),
        email: this.normalizeNullableText(dto.email),
        phone: this.normalizeNullableText(dto.phone),
      },
    });
  }

  async deleteEmployee(businessId: string, id: string) {
    await this.assertEmployeeBelongsToBusiness(businessId, id);
    const activeContract = await this.prisma.employeeContract.findFirst({
      where: { businessId, employeeId: id, isActive: true },
    });
    if (activeContract) {
      throw new BadRequestException(
        'Employee has an active contract. Terminate or settle the contract before inactivating.',
      );
    }
    // Every contract is checked, so superseding an old contract with history by an
    // empty one cannot skip the termination flow. Contracts superseded before a
    // definitive settlement are covered by it (condition changes, not terminations).
    const contracts = await this.prisma.employeeContract.findMany({
      where: { businessId, employeeId: id },
      select: { id: true, startDate: true },
    });
    const settled = await this.prisma.payrollContractSettlement.findMany({
      where: {
        businessId,
        employeeId: id,
        type: PayrollSettlementType.REAL_TERMINATION,
        status: {
          in: [
            PayrollSettlementStatus.CALCULATED,
            PayrollSettlementStatus.POSTED,
          ],
        },
      },
      select: { contract: { select: { startDate: true } } },
    });
    const lastSettledStart = Math.max(
      -Infinity,
      ...settled.map((item) => item.contract.startDate.getTime()),
    );
    for (const contract of contracts) {
      if (contract.startDate.getTime() <= lastSettledStart) continue;
      if (
        await this.contractNeedsTerminationFlow(
          businessId,
          contract.id,
          this.prisma,
        )
      ) {
        throw new BadRequestException(TERMINATION_FLOW_REQUIRED_MESSAGE);
      }
    }
    await this.prisma.employee.update({
      where: { id },
      data: { isActive: false },
    });
    return { ok: true };
  }

  /** True when the contract has payroll history but no definitive settlement. */
  private async contractNeedsTerminationFlow(
    businessId: string,
    contractId: string,
    tx: PayrollTx,
  ) {
    const [runs, settlement] = await Promise.all([
      tx.payrollRun.count({ where: { businessId, contractId } }),
      tx.payrollContractSettlement.findFirst({
        where: {
          businessId,
          contractId,
          type: PayrollSettlementType.REAL_TERMINATION,
          status: {
            in: [
              PayrollSettlementStatus.CALCULATED,
              PayrollSettlementStatus.POSTED,
            ],
          },
        },
        select: { id: true },
      }),
    ]);
    return runs > 0 && !settlement;
  }

  /**
   * Why a run is payroll history (null = discardable automatic draft: calculated, not
   * posted, no novelties/adjustments/benefits/accounting, the worked days its own
   * generation produced and only its untouched automatic PENDING salary payment).
   * Worked days are checked against the contract snapshot stored with the run, so a
   * later contract correction does not turn an untouched draft into "history".
   */
  private payrollRunProtection(run: {
    contractId: string;
    postedAt: Date | null;
    workedDays: number;
    commissions: unknown;
    nonSalaryBonus: unknown;
    overtimeAmount: unknown;
    otherDeductions: unknown;
    usedParameters: unknown;
    period: PayrollPeriodRef & { status: PayrollPeriodStatus };
    contract: { startDate: Date; endDate: Date | null };
    payments: Array<{ type: PayrollPaymentType; status: PayrollPaymentStatus; paidAt: Date | null; batchId: string | null; paymentMethod: unknown }>;
    _count: { adjustments: number; withholdingTaxResults: number; benefitPayments: number; payrollEvents: number };
  }, hasAccountingMovements = false): keyof typeof PAYROLL_RUN_PROTECTION_LABELS | null {
    const params = (run.usedParameters ?? {}) as Record<string, unknown>;
    if (run.period.status === PayrollPeriodStatus.CLOSED) return 'CLOSED_PERIODS';
    if (run.postedAt || run.period.status !== PayrollPeriodStatus.OPEN && run.period.status !== PayrollPeriodStatus.CALCULATED) return 'POSTED_RUNS';
    if (run.payments.some((payment) => payment.status === PayrollPaymentStatus.PAID || payment.paidAt)) return 'PAID_PAYMENTS';
    if (run.payments.some((payment) =>
      payment.type !== PayrollPaymentType.SALARY_PAYMENT ||
      payment.status !== PayrollPaymentStatus.PENDING ||
      payment.batchId || payment.paymentMethod)) return 'PAYMENT_ACTIVITY';
    if (run._count.adjustments) return 'ADJUSTED_RUNS';
    if (params.isComplementary) return 'COMPLEMENTARY_RUNS';
    if (
      run._count.payrollEvents ||
      (Array.isArray(params.events) && params.events.length) ||
      [run.commissions, run.nonSalaryBonus, run.overtimeAmount, run.otherDeductions]
        .some((value) => !this.decimal(value).isZero())
    ) return 'NEWS_RUNS';
    if (run._count.benefitPayments || run._count.withholdingTaxResults || hasAccountingMovements) return 'OTHER_DEPENDENCIES';
    const snapshot = params.contractSnapshot as { id?: unknown; startDate?: unknown; endDate?: unknown } | undefined;
    const generatedWith = snapshot?.id === run.contractId && typeof snapshot.startDate === 'string'
      ? { startDate: new Date(snapshot.startDate), endDate: typeof snapshot.endDate === 'string' ? new Date(snapshot.endDate) : null }
      : null;
    if (run.workedDays !== this.calculateEffectiveWorkedDays(generatedWith ?? run.contract, run.period)) {
      // With its own snapshot a different value was typed in Novedades; without one the origin is unknown.
      return generatedWith ? 'NEWS_RUNS' : 'UNVERIFIED_RUNS';
    }
    return null;
  }

  /** Employee runs with everything payrollRunProtection needs, classified. */
  private async classifiedEmployeeRuns(businessId: string, employeeId: string, tx: PayrollTx) {
    const runs = await tx.payrollRun.findMany({
      where: { businessId, employeeId },
      include: {
        period: true,
        contract: true,
        payments: true,
        _count: { select: { adjustments: true, withholdingTaxResults: true, benefitPayments: true, payrollEvents: true } },
      },
    });
    // Payroll accounting uses the run or payment id as originId.
    const originIds = runs.flatMap((run) => [run.id, ...run.payments.map((payment) => payment.id)]);
    const movements = originIds.length
      ? await tx.accountingMovement.findMany({ where: { businessId, originId: { in: originIds } }, select: { originId: true } })
      : [];
    const movementOrigins = new Set(movements.map((movement) => movement.originId));
    return runs.map((run) => ({
      ...run,
      protection: this.payrollRunProtection(
        run,
        movementOrigins.has(run.id) || run.payments.some((payment) => movementOrigins.has(payment.id)),
      ),
    }));
  }

  /**
   * Locks an employee's payroll rows in the order posting and generation use
   * (periods, then employee) so concurrent writers serialize instead of deadlocking.
   */
  private async lockEmployeePayrollRecords(tx: PayrollTx, businessId: string, employeeId: string) {
    const knownPeriods = await tx.payrollRun.findMany({
      where: { businessId, employeeId },
      select: { payrollPeriodId: true },
    });
    const lockedPeriodIds = [...new Set((knownPeriods ?? []).map((run) => run.payrollPeriodId))].sort();
    if (lockedPeriodIds.length) {
      await tx.$queryRaw`
        SELECT "id" FROM "PayrollPeriod"
        WHERE "id" IN (${Prisma.join(lockedPeriodIds)}) AND "businessId" = ${businessId}
        ORDER BY "id" FOR SHARE`;
    }
    const employee = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Employee"
      WHERE "id" = ${employeeId} AND "businessId" = ${businessId}
      FOR UPDATE`;
    const contracts = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "EmployeeContract"
      WHERE "employeeId" = ${employeeId} AND "businessId" = ${businessId}
      ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`
      SELECT "id" FROM "PayrollRun"
      WHERE "employeeId" = ${employeeId} AND "businessId" = ${businessId}
      ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`
      SELECT "id" FROM "PayrollPayment"
      WHERE "employeeId" = ${employeeId} AND "businessId" = ${businessId}
      ORDER BY "id" FOR UPDATE`;
    return { employeeFound: Boolean(employee?.length), contracts: contracts ?? [], lockedPeriodIds };
  }

  /** Removes untouched automatic drafts of one employee (never periods or other employees' rows). */
  private async deletePayrollDrafts(tx: PayrollTx, businessId: string, employeeId: string, draftRunIds: string[]) {
    if (!draftRunIds.length) return;
    await tx.payrollConceptResult.deleteMany({ where: { payrollRunId: { in: draftRunIds } } });
    await tx.payrollPayment.deleteMany({ where: { businessId, employeeId, payrollRunId: { in: draftRunIds } } });
    const removed = await tx.payrollRun.deleteMany({ where: { businessId, employeeId, id: { in: draftRunIds } } });
    if (removed.count !== draftRunIds.length) throw new ConflictException('Las nóminas cambiaron durante la operación. Volvé a intentarlo.');
  }

  /** Dependencies that make an employee record part of payroll/accounting history. */
  private async employeeRecordDependencies(
    businessId: string,
    employeeId: string,
    contractIds: string[],
    tx: PayrollTx,
  ) {
    const runs = await this.classifiedEmployeeRuns(businessId, employeeId, tx);
    const draftRunIds = runs.filter((run) => !run.protection).map((run) => run.id);
    const originIds = runs.flatMap((run) => [run.id, ...run.payments.map((payment) => payment.id)]);
    const activity = [
      { status: { not: PayrollPaymentStatus.PENDING } }, { paidAt: { not: null } }, { batchId: { not: null } },
      { paymentMethod: { not: null } }, { type: { not: PayrollPaymentType.SALARY_PAYMENT } },
    ];
    const paid = [{ status: PayrollPaymentStatus.PAID }, { paidAt: { not: null } }];
    const [settlements, paidPayments, otherPayments, benefitPayments, events, movements] =
      await Promise.all([
        tx.payrollContractSettlement.count({
          where: { businessId, employeeId },
        }),
        tx.payrollPayment.count({ where: { businessId, employeeId, OR: paid } }),
        // Other payment activity; untouched PENDING rows follow their run's check.
        tx.payrollPayment.count({ where: { businessId, employeeId, OR: activity, NOT: { OR: paid } } }),
        tx.payrollBenefitPayment.count({ where: { businessId, employeeId } }),
        tx.payrollEvent.count({ where: { businessId, employeeId } }),
        // Regularization origins embed employee/contract ids in originId.
        tx.accountingMovement.count({
          where: {
            businessId,
            OR: [
              ...[employeeId, ...contractIds].map((value) => ({ originId: { contains: value } })),
              { originId: { in: originIds } },
            ],
          },
        }),
      ]);
    // Payment reasons are reported by the payment counts below, not twice per run.
    const runChecks = (Object.keys(PAYROLL_RUN_PROTECTION_LABELS) as Array<keyof typeof PAYROLL_RUN_PROTECTION_LABELS>)
      .filter((code) => code !== 'PAID_PAYMENTS' && code !== 'PAYMENT_ACTIVITY')
      .map((code) => ({ code, label: PAYROLL_RUN_PROTECTION_LABELS[code], count: runs.filter((run) => run.protection === code).length }));
    const checks = [
      ...runChecks,
      { code: 'SETTLEMENTS', label: 'Liquidaciones', count: settlements },
      { code: 'PAYMENTS', label: PAYROLL_RUN_PROTECTION_LABELS.PAID_PAYMENTS, count: paidPayments },
      { code: 'PAYMENT_ACTIVITY', label: PAYROLL_RUN_PROTECTION_LABELS.PAYMENT_ACTIVITY, count: otherPayments },
      {
        code: 'BENEFIT_PAYMENTS',
        label: 'Pagos de prestaciones',
        count: benefitPayments,
      },
      { code: 'PAYROLL_EVENTS', label: 'Novedades registradas', count: events },
      {
        code: 'ACCOUNTING_MOVEMENTS',
        label: 'Movimientos contables',
        count: movements,
      },
    ];
    return { checks, draftRunIds, periodIds: [...new Set(runs.map((run) => run.payrollPeriodId))] };
  }

  /** Read-only check shown before deleting an employee registered by mistake. */
  async getEmployeeDeletionCheck(businessId: string, id: string) {
    const employee = await this.assertEmployeeBelongsToBusiness(businessId, id);
    const contracts = await this.prisma.employeeContract.findMany({
      where: { businessId, employeeId: id },
      select: { id: true },
    });
    const { checks, draftRunIds } = await this.employeeRecordDependencies(
      businessId,
      id,
      contracts.map((contract) => contract.id),
      this.prisma,
    );
    return {
      employeeId: employee.id,
      contractsCount: contracts.length,
      checks,
      draftPayrollRuns: draftRunIds.length,
      canDelete: checks.every((check) => check.count === 0),
    };
  }

  /**
   * Deletes an employee registered by mistake together with its contracts and its
   * untouched automatic payroll drafts, only when nothing else references them.
   * Lock order matches posting and generation (period, then employee) so they
   * serialize with this delete instead of deadlocking; everything is re-validated
   * after the locks are held.
   */
  async deleteEmployeeRecord(businessId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const { employeeFound, contracts, lockedPeriodIds } = await this.lockEmployeePayrollRecords(tx, businessId, id);
      if (!employeeFound) throw new NotFoundException('Employee not found');
      const { checks, draftRunIds, periodIds } = await this.employeeRecordDependencies(
        businessId,
        id,
        contracts.map((contract) => contract.id),
        tx,
      );
      if (periodIds.some((periodId) => !lockedPeriodIds.includes(periodId))) {
        throw new ConflictException('Se generó una nómina mientras se eliminaba el registro. Volvé a intentarlo.');
      }
      const blocking = checks.filter((check) => check.count > 0);
      if (blocking.length) {
        throw new ConflictException({
          code: 'EMPLOYEE_HAS_HISTORY',
          message: `No se puede eliminar: el empleado tiene ${blocking
            .map((check) => `${check.label.toLowerCase()} (${check.count})`)
            .join(
              ', ',
            )}. Usá «Finalizar contrato laboral» para conservar el historial.`,
          checks,
        });
      }
      await this.deletePayrollDrafts(tx, businessId, id, draftRunIds);
      await tx.employeeContract.deleteMany({
        where: { businessId, employeeId: id },
      });
      await tx.employee.delete({ where: { id } });
      return { ok: true, deletedPayrollRuns: draftRunIds.length };
    });
  }

  private getInstallmentsCount(
    paymentCycle: PayrollPaymentCycle,
    installmentsCount?: number,
  ) {
    if (installmentsCount !== undefined) return installmentsCount;
    return paymentCycle === PayrollPaymentCycle.BIWEEKLY ? 2 : 1;
  }

  private decimal(value: unknown) {
    return new Prisma.Decimal((value ?? 0) as Prisma.Decimal.Value);
  }

  private money(value: Prisma.Decimal) {
    return value.toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP);
  }

  private reconcileBenefitsProvision(
    provisioned: {
      severance: Prisma.Decimal;
      severanceInterest: Prisma.Decimal;
      serviceBonus: Prisma.Decimal;
      vacation: Prisma.Decimal;
    },
    calculated: {
      severance: Prisma.Decimal;
      severanceInterest: Prisma.Decimal;
      serviceBonus: Prisma.Decimal;
      vacation: Prisma.Decimal;
    },
  ) {
    const reconcile = (
      provisionedAmount: Prisma.Decimal,
      calculatedAmount: Prisma.Decimal,
    ) => {
      const differenceAmount = calculatedAmount.sub(provisionedAmount);
      const differencePercent = calculatedAmount.equals(0)
        ? this.decimal(0)
        : differenceAmount.abs().div(calculatedAmount).mul(100);
      const status = differencePercent.lessThanOrEqualTo(1)
        ? 'OK'
        : differencePercent.lessThanOrEqualTo(5)
          ? 'WARNING'
          : 'ERROR';

      return {
        provisioned: this.money(provisionedAmount).toString(),
        calculated: this.money(calculatedAmount).toString(),
        differenceAmount: this.money(differenceAmount).toString(),
        differencePercent: differencePercent.toDecimalPlaces(4).toString(),
        status,
      };
    };

    const serviceBonus = calculated.serviceBonus;
    const result = {
      severance: reconcile(provisioned.severance, calculated.severance),
      severanceInterest: reconcile(
        provisioned.severanceInterest,
        calculated.severanceInterest,
      ),
      serviceBonus: reconcile(provisioned.serviceBonus, serviceBonus),
      vacation: reconcile(provisioned.vacation, calculated.vacation),
    };
    const provisionedTotal = provisioned.severance
      .add(provisioned.severanceInterest)
      .add(provisioned.serviceBonus)
      .add(provisioned.vacation);
    const calculatedTotal = calculated.severance
      .add(calculated.severanceInterest)
      .add(calculated.serviceBonus)
      .add(calculated.vacation);

    return {
      ...result,
      total: reconcile(provisionedTotal, calculatedTotal),
    };
  }

  private async payrollProvisionSumsUntilDate(
    businessId: string,
    contractId: string,
    endDate: Date,
    tx: PayrollTx,
  ) {
    const end = this.startOfUtcDay(endDate);
    const aggregate = await tx.payrollRun.aggregate({
      where: {
        businessId,
        contractId,
        period: {
          OR: [
            { year: { lt: end.getUTCFullYear() } },
            {
              year: end.getUTCFullYear(),
              month: { lt: end.getUTCMonth() + 1 },
            },
          ],
        },
      },
      _sum: {
        severance: true,
        severanceInterest: true,
        serviceBonus: true,
        vacation: true,
        salaryEarned: true,
        netPay: true,
      },
    });

    return {
      severance: this.decimal(aggregate._sum.severance),
      severanceInterest: this.decimal(aggregate._sum.severanceInterest),
      serviceBonus: this.decimal(aggregate._sum.serviceBonus),
      vacation: this.decimal(aggregate._sum.vacation),
      grossSalaryAccrued: this.decimal(aggregate._sum.salaryEarned),
      netSalaryAccrued: this.decimal(aggregate._sum.netPay),
    };
  }

  private paymentMethodCreditConcept(paymentMethod?: PaymentMethod | null) {
    if (paymentMethod === PaymentMethod.BANK_TRANSFER) {
      return 'PAYROLL_PAYMENT_BANK';
    }
    if (paymentMethod === PaymentMethod.OTHER) {
      return 'PAYROLL_PAYMENT_OTHER';
    }
    return 'PAYROLL_PAYMENT_CASH';
  }

  private payrollMovementDescription(
    prefix: 'Nómina' | 'Pago nómina',
    period: {
      year: number;
      month: number;
      paymentCycle?: PayrollPaymentCycle;
      installmentNumber?: number | null;
    },
    employeeName: string,
  ) {
    const month = String(period.month).padStart(2, '0');
    const installment =
      period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
        ? period.installmentNumber === 1
          ? ' Primera quincena'
          : ' Segunda quincena'
        : '';
    return `${prefix} ${period.year}-${month}${installment} — ${employeeName}`;
  }

  private paymentMappingRequirements(paymentMethod: PaymentMethod) {
    return [
      { role: 'NET_PAY', requiredSide: PayrollAccountingSide.DEBIT },
      {
        role: this.paymentMethodCreditConcept(paymentMethod),
        requiredSide: PayrollAccountingSide.CREDIT,
        paymentMethod,
      },
    ] satisfies PayrollAccountingMappingRequirement[];
  }

  /**
   * Uses the same mapping rows that will later produce the accounting lines.
   * Inactive mappings are deliberately reported, never silently reactivated.
   */
  private async resolvePayrollAccountingMappings(
    businessId: string,
    requirements: PayrollAccountingMappingRequirement[],
    stage: 'ACCRUAL' | 'PAYMENT' | 'BOTH',
    tx: PayrollTx = this.prisma,
  ) {
    const conceptCodes = Array.from(
      new Set(requirements.map((item) => item.role)),
    );
    const mappings = await tx.payrollAccountingMapping.findMany({
      where: { businessId, conceptCode: { in: conceptCodes } },
    });
    const missing: MissingPayrollAccountingMapping[] = [];
    const resolved = new Map<string, (typeof mappings)[number]>();

    for (const requirement of requirements) {
      const matching = mappings.find(
        (mapping) =>
          mapping.conceptCode === requirement.role &&
          mapping.side === requirement.requiredSide,
      );
      if (!matching) {
        missing.push({ ...requirement, reason: 'MISSING' });
        continue;
      }
      if (!matching.isActive) {
        missing.push({ ...requirement, reason: 'INACTIVE' });
        continue;
      }

      const code = matching.accountCode.trim();
      if (code.length === 4) {
        const account = await tx.pucCuenta.findUnique({
          where: { code },
          select: { code: true },
        });
        if (!account) {
          missing.push({ ...requirement, reason: 'ACCOUNT_NOT_FOUND' });
          continue;
        }
      } else if (code.length === 6) {
        const subaccount = await tx.pucSubcuenta.findFirst({
          where: { code },
          select: { code: true, active: true },
        });
        if (!subaccount) {
          missing.push({ ...requirement, reason: 'ACCOUNT_NOT_FOUND' });
          continue;
        }
        if (!subaccount.active) {
          missing.push({ ...requirement, reason: 'ACCOUNT_INACTIVE' });
          continue;
        }
      } else {
        missing.push({ ...requirement, reason: 'ACCOUNT_NOT_FOUND' });
        continue;
      }
      resolved.set(`${requirement.role}:${requirement.requiredSide}`, matching);
    }

    if (missing.length) {
      throw new BadRequestException({
        code: 'MISSING_PAYROLL_ACCOUNTING_MAPPINGS',
        message: 'Faltan mapeos contables requeridos para el pago de nómina.',
        stage,
        missingMappings: missing,
      });
    }
    return resolved;
  }

  private async ensurePayrollRunPayments(
    run: {
      id: string;
      businessId: string;
      employeeId: string;
      contractId: string;
      netPay: Prisma.Decimal;
      period: { paymentCycle: PayrollPaymentCycle; installmentNumber: number };
    },
    tx: PayrollTx = this.prisma,
  ) {
    const existing = await tx.payrollPayment.findMany({
      where: {
        payrollRunId: run.id,
        type: PayrollPaymentType.SALARY_PAYMENT,
      },
    });
    if (existing.length) return existing;

    await tx.payrollPayment.createMany({
      data: [
        {
          businessId: run.businessId,
          payrollRunId: run.id,
          employeeId: run.employeeId,
          contractId: run.contractId,
          installmentNumber:
            run.period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
              ? run.period.installmentNumber
              : null,
          paymentCycle: run.period.paymentCycle,
          type: PayrollPaymentType.SALARY_PAYMENT,
          status: PayrollPaymentStatus.PENDING,
          amount: this.money(this.decimal(run.netPay)),
        },
      ],
    });

    return tx.payrollPayment.findMany({
      where: { payrollRunId: run.id },
      orderBy: [{ installmentNumber: 'asc' }, { createdAt: 'asc' }],
    });
  }

  private async recreatePayrollPaymentAccountingMovements(
    businessId: string,
    payment: {
      id: string;
      amount: Prisma.Decimal;
      paidAt: Date | null;
      paymentMethod: PaymentMethod | null;
      batchId?: string | null;
      payrollRun: {
        id: string;
        payrollPeriodId: string;
        employeeId: string;
        period: {
          year: number;
          month: number;
          paymentCycle: PayrollPaymentCycle;
          installmentNumber: number;
        };
        employee: { firstName: string; lastName: string };
      };
    },
    tx: PayrollTx,
  ) {
    /* const mappings = await tx.payrollAccountingMapping.findMany({
      where: {
        businessId,
        isActive: true,
        conceptCode: {
          in: [
            'NET_PAY',
            this.paymentMethodCreditConcept(payment.paymentMethod),
          ],
        },
      },
    });
    const debitMapping = mappings.find(
      (mapping) =>
        mapping.conceptCode === 'NET_PAY' &&
        mapping.side === PayrollAccountingSide.DEBIT,
    );
    const creditMapping = mappings.find(
      (mapping) =>
        mapping.conceptCode ===
          this.paymentMethodCreditConcept(payment.paymentMethod) &&
        mapping.side === PayrollAccountingSide.CREDIT,
    );

    if (!debitMapping || !creditMapping) {
      throw new BadRequestException('Faltan mapeos contables requeridos para el pago de nómina.');
    } */
    const paymentMethod = payment.paymentMethod ?? PaymentMethod.CASH;
    const resolvedMappings = await this.resolvePayrollAccountingMappings(
      businessId,
      this.paymentMappingRequirements(paymentMethod),
      'PAYMENT',
      tx,
    );
    const debitMapping = resolvedMappings.get(
      `NET_PAY:${PayrollAccountingSide.DEBIT}`,
    );
    const creditMapping = resolvedMappings.get(
      `${this.paymentMethodCreditConcept(paymentMethod)}:${PayrollAccountingSide.CREDIT}`,
    );

    const existingMovements = await tx.accountingMovement.findMany({
      where: {
        businessId,
        originType: AccountingMovementOriginType.PAYROLL_PAYMENT,
        originId: payment.id,
      },
    });
    const expectedPaymentRoles = [
      'NET_PAY_DEBIT',
      paymentMethod === PaymentMethod.BANK_TRANSFER
        ? 'PAYMENT_BANK_CREDIT'
        : 'PAYMENT_CASH_CREDIT',
    ];
    if (existingMovements.length) {
      const expectedAmount = this.money(payment.amount);
      const valid =
        existingMovements.length === 2 &&
        new Set(
          existingMovements.map(
            (movement) =>
              movement.accountingRole ??
              (movement.metadata as any)?.accountingRole,
          ),
        ).size === 2 &&
        existingMovements.every((movement) => {
          const role =
            movement.accountingRole ??
            (movement.metadata as any)?.accountingRole;
          const expectedMapping =
            role === 'NET_PAY_DEBIT' ? debitMapping : creditMapping;
          const accountCode = expectedMapping.accountCode.trim();
          return (
            expectedPaymentRoles.includes(role) &&
            movement.nature ===
              (role === 'NET_PAY_DEBIT'
                ? MovementNature.DEBIT
                : MovementNature.CREDIT) &&
            this.decimal(movement.amount).equals(expectedAmount) &&
            (accountCode.length === 4
              ? movement.pucCuentaCode === accountCode
              : movement.pucSubcuentaId === accountCode)
          );
        });
      if (!valid) {
        throw new ConflictException('PAYROLL_PAYMENT_ACCOUNTING_INCONSISTENT');
      }
      return;
    }

    const employeeName = `${payment.payrollRun.employee.firstName} ${payment.payrollRun.employee.lastName}`;
    if (!payment.paidAt) {
      throw new BadRequestException(
        'Payroll payment requires an effective payment date',
      );
    }
    const date = payment.paidAt;
    const movements: Prisma.AccountingMovementCreateManyInput[] = [];
    for (const mapping of [debitMapping, creditMapping]) {
      const accountCode = mapping.accountCode.trim();
      if (accountCode.length !== 4 && accountCode.length !== 6) continue;
      movements.push({
        businessId,
        pucCuentaCode: accountCode.length === 4 ? accountCode : undefined,
        pucSubcuentaId: accountCode.length === 6 ? accountCode : undefined,
        amount: this.money(payment.amount),
        nature:
          mapping.side === PayrollAccountingSide.DEBIT
            ? MovementNature.DEBIT
            : MovementNature.CREDIT,
        date,
        detail: `${this.payrollMovementDescription('Pago nómina', payment.payrollRun.period, employeeName)}`,
        originType: AccountingMovementOriginType.PAYROLL_PAYMENT,
        originId: payment.id,
        accountingRole:
          mapping.side === PayrollAccountingSide.DEBIT
            ? 'NET_PAY_DEBIT'
            : paymentMethod === PaymentMethod.BANK_TRANSFER
              ? 'PAYMENT_BANK_CREDIT'
              : 'PAYMENT_CASH_CREDIT',
        metadata: {
          payrollRunId: payment.payrollRun.id,
          payrollPeriodId: payment.payrollRun.payrollPeriodId,
          payrollPaymentId: payment.id,
          payrollPaymentBatchId: payment.batchId ?? null,
          employeeId: payment.payrollRun.employeeId,
          employeeName,
          paymentCycle: payment.payrollRun.period.paymentCycle,
          installmentNumber: payment.payrollRun.period.installmentNumber,
          paymentMethod,
          accountingStage: 'PAYMENT',
          accountingRole:
            mapping.side === PayrollAccountingSide.DEBIT
              ? 'NET_PAY_DEBIT'
              : paymentMethod === PaymentMethod.BANK_TRANSFER
                ? 'PAYMENT_BANK_CREDIT'
                : 'PAYMENT_CASH_CREDIT',
        },
      });
    }

    if (movements.length === 2) {
      await tx.accountingMovement.createMany({ data: movements });
    }
  }

  private isSupplementaryHourType(type: PayrollAdjustmentType | string) {
    const value = String(type);
    return (
      SUPPLEMENTARY_ADJUSTMENT_TYPES.has(value as PayrollAdjustmentType) ||
      Object.prototype.hasOwnProperty.call(
        OVERTIME_RATE_CODE_TO_ADJUSTMENT_TYPE,
        value,
      )
    );
  }

  private normalizeOvertimeCode(type: string) {
    return String(type ?? '').trim();
  }

  private findOvertimeRate(
    rates: Array<{
      code: string;
      name?: string | null;
      legalPercentage: unknown;
      totalFactor: unknown;
      payableMultiplier: unknown;
      calculationMode: string;
    }>,
    code: string,
  ) {
    const rate = rates.find((entry) => entry.code === code);
    if (!rate) {
      const availableCodes = rates.map((entry) => entry.code).filter(Boolean);
      const suffix = availableCodes.length
        ? ` Codigos disponibles: ${availableCodes.join(', ')}`
        : '';
      throw new BadRequestException(
        `Tipo de hora extra no configurado: ${code}.${suffix}`,
      );
    }
    return rate;
  }

  private getPayableOvertimeMultiplier(rate: { payableMultiplier: unknown }) {
    return this.decimal(rate.payableMultiplier);
  }

  private adjustmentTypeForOvertimeRateCode(code: string) {
    const adjustmentType = OVERTIME_RATE_CODE_TO_ADJUSTMENT_TYPE[code];
    if (!adjustmentType) {
      throw new BadRequestException(
        `Tipo de hora extra no soportado para novedades: ${code}`,
      );
    }
    return adjustmentType;
  }

  private periodAccountingDate(
    year: number,
    month: number,
    referenceDate?: Date,
  ) {
    const periodEnd = new Date(Date.UTC(year, month, 0, 12, 0, 0));
    if (referenceDate && referenceDate < periodEnd) {
      return referenceDate;
    }
    const now = new Date();
    if (now < periodEnd) {
      return now;
    }
    return periodEnd;
  }

  private startOfUtcDay(date: Date) {
    return new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
  }

  private inclusiveCalendarDays(startDate: Date, endDate: Date) {
    const start = this.startOfUtcDay(startDate);
    const end = this.startOfUtcDay(endDate);
    const diff = end.getTime() - start.getTime();
    if (diff < 0) return -1;
    return Math.floor(diff / 86_400_000) + 1;
  }

  private overlapInclusiveDays(
    startDate: Date,
    endDate: Date,
    rangeStart: Date,
    rangeEnd: Date,
  ) {
    const start = new Date(
      Math.max(this.startOfUtcDay(startDate).getTime(), rangeStart.getTime()),
    );
    const end = new Date(
      Math.min(this.startOfUtcDay(endDate).getTime(), rangeEnd.getTime()),
    );
    return this.inclusiveCalendarDays(start, end) < 0
      ? 0
      : this.inclusiveCalendarDays(start, end);
  }

  private dayForLaborDays30_360(date: Date) {
    return date.getUTCDate() === 31 ? 30 : date.getUTCDate();
  }

  private calculateLaborDays30_360(startDate: Date, endDate: Date) {
    const start = this.startOfUtcDay(startDate);
    const end = this.startOfUtcDay(endDate);
    if (end.getTime() < start.getTime()) return -1;

    const startDay = this.dayForLaborDays30_360(start);
    const endDay = this.dayForLaborDays30_360(end);
    const inclusiveAdjustment = start.getUTCDate() === 31 ? 0 : 1;

    return (
      (end.getUTCFullYear() - start.getUTCFullYear()) * 360 +
      (end.getUTCMonth() - start.getUTCMonth()) * 30 +
      (endDay - startDay) +
      inclusiveAdjustment
    );
  }

  private calculateLaborDaysIntersection30_360(
    startDate: Date,
    endDate: Date,
    periodStart: Date,
    periodEnd: Date,
  ) {
    const start = new Date(
      Math.max(
        this.startOfUtcDay(startDate).getTime(),
        this.startOfUtcDay(periodStart).getTime(),
      ),
    );
    const end = new Date(
      Math.min(
        this.startOfUtcDay(endDate).getTime(),
        this.startOfUtcDay(periodEnd).getTime(),
      ),
    );
    const days = this.calculateLaborDays30_360(start, end);
    return days < 0 ? 0 : days;
  }

  private normalizeInclusiveSettlementEndDate(endDate: Date) {
    return this.startOfUtcDay(endDate);
  }

  private async assertPeriodIsEditable(
    periodId: string,
    tx: PayrollTx = this.prisma,
  ) {
    const period = await tx.payrollPeriod.findUnique({
      where: { id: periodId },
    });
    if (!period) throw new NotFoundException('Payroll period not found');
    if (
      period.status === PayrollPeriodStatus.POSTED ||
      period.status === PayrollPeriodStatus.CLOSED
    ) {
      throw new BadRequestException(
        'Este periodo ya fue liquidado. No se pueden modificar novedades.',
      );
    }
    return period;
  }

  private async getPeriodForBusiness(
    businessId: string,
    periodId: string,
    tx: PayrollTx = this.prisma,
  ) {
    const period = await tx.payrollPeriod.findFirst({
      where: { id: periodId, businessId },
    });
    if (!period) throw new NotFoundException('Payroll period not found');
    return period;
  }

  async createContract(
    businessId: string,
    employeeId: string,
    dto: CreateEmployeeContractDto,
  ) {
    if (!Object.values(PayrollContractType).includes(dto.contractType)) {
      throw new BadRequestException('contractType is invalid');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.assertEmployeeBelongsToBusiness(businessId, employeeId, tx);
      await this.assertCatalogReferences(dto.arlRiskClassId, tx);

      const startDate = this.parseDate(dto.startDate, 'startDate');
      const endDate = dto.endDate
        ? this.parseDate(dto.endDate, 'endDate')
        : undefined;
      if (
        endDate &&
        this.startOfUtcDay(endDate).getTime() <
          this.startOfUtcDay(startDate).getTime()
      ) {
        throw new BadRequestException(
          'La fecha de finalización no puede ser anterior a la fecha de ingreso.',
        );
      }
      await this.assertMinimumSalary(
        businessId,
        startDate,
        dto.salaryMonthly,
        tx,
      );

      await tx.employeeContract.updateMany({
        where: { businessId, employeeId, isActive: true },
        data: { isActive: false },
      });

      return tx.employeeContract.create({
        data: {
          businessId,
          employeeId,
          contractType: dto.contractType,
          salaryMonthly: dto.salaryMonthly,
          startDate,
          endDate,
          isRemote: dto.isRemote ?? false,
          applyLaw1819: dto.applyLaw1819 ?? true,
          paymentCycle: dto.paymentCycle,
          installmentsCount: this.getInstallmentsCount(
            dto.paymentCycle,
            dto.installmentsCount,
          ),
          arlRiskClassId: dto.arlRiskClassId,
        },
      });
    });
  }

  async listContracts(businessId: string, employeeId: string) {
    await this.assertEmployeeBelongsToBusiness(businessId, employeeId);
    return this.prisma.employeeContract.findMany({
      where: { businessId, employeeId },
      orderBy: { startDate: 'desc' },
      include: { arlRiskClass: true },
    });
  }

  async getContract(businessId: string, contractId: string) {
    const contract = await this.prisma.employeeContract.findFirst({
      where: { id: contractId, businessId },
      include: { employee: true, arlRiskClass: true },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    return contract;
  }

  async updateContract(
    businessId: string,
    contractId: string,
    dto: UpdateEmployeeContractDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.employeeContract.findFirst({
        where: { id: contractId, businessId },
      });
      if (!existing) throw new NotFoundException('Contract not found');

      await this.assertCatalogReferences(dto.arlRiskClassId, tx);
      const criticalFields: (keyof UpdateEmployeeContractDto)[] = [
        'salaryMonthly',
        'startDate',
        'paymentCycle',
        'arlRiskClassId',
        'applyLaw1819',
        'isRemote',
      ];
      const changesCriticalField = criticalFields.some(
        (field) => dto[field] !== undefined,
      );
      if (changesCriticalField) {
        const postedRun = await tx.payrollRun.findFirst({
          where: {
            businessId,
            contractId,
            period: {
              status: {
                in: [PayrollPeriodStatus.POSTED, PayrollPeriodStatus.CLOSED],
              },
            },
          },
        });
        if (postedRun) {
          throw new BadRequestException(
            'Contract has posted payroll history. Create a new contract version for critical changes.',
          );
        }
      }

      const startDate = dto.startDate
        ? this.parseDate(dto.startDate, 'startDate')
        : existing.startDate;
      const endDate = dto.endDate
        ? this.parseDate(dto.endDate, 'endDate')
        : undefined;
      const resultingEndDate = endDate ?? existing.endDate;
      if (
        resultingEndDate &&
        this.startOfUtcDay(resultingEndDate).getTime() <
          this.startOfUtcDay(startDate).getTime()
      ) {
        throw new BadRequestException(
          'La fecha de finalización no puede ser anterior a la fecha de ingreso.',
        );
      }
      if (
        dto.isActive === false &&
        existing.isActive &&
        (await this.contractNeedsTerminationFlow(businessId, contractId, tx))
      ) {
        throw new BadRequestException(TERMINATION_FLOW_REQUIRED_MESSAGE);
      }
      const salaryMonthly = dto.salaryMonthly ?? existing.salaryMonthly;

      if (dto.salaryMonthly !== undefined || dto.startDate !== undefined) {
        const today = this.startOfUtcDay(new Date());
        const remainsActive = dto.isActive ?? existing.isActive;
        const isCurrentlyEffective =
          remainsActive &&
          (!existing.endDate ||
            this.startOfUtcDay(existing.endDate).getTime() >= today.getTime());
        await this.assertMinimumSalary(
          businessId,
          isCurrentlyEffective ? today : startDate,
          salaryMonthly,
          tx,
        );
      }

      // Drafts generated with the old terms; identified before the contract changes.
      const replacedRunIds = await this.contractDraftsToReplace(tx, businessId, existing, dto, {
        startDate,
        endDate: resultingEndDate,
      });

      if (dto.isActive === true) {
        await tx.employeeContract.updateMany({
          where: {
            businessId,
            employeeId: existing.employeeId,
            isActive: true,
            NOT: { id: contractId },
          },
          data: { isActive: false },
        });
      }

      const updated = await tx.employeeContract.update({
        where: { id: contractId },
        data: {
          contractType: dto.contractType,
          salaryMonthly: dto.salaryMonthly,
          startDate: dto.startDate ? startDate : undefined,
          endDate,
          isRemote: dto.isRemote,
          applyLaw1819: dto.applyLaw1819,
          paymentCycle: dto.paymentCycle,
          // Keep installments consistent with a corrected cycle (2 for biweekly, 1 for monthly).
          installmentsCount: dto.installmentsCount ??
            (dto.paymentCycle && dto.paymentCycle !== existing.paymentCycle
              ? this.getInstallmentsCount(dto.paymentCycle)
              : undefined),
          arlRiskClassId: dto.arlRiskClassId,
          isActive: dto.isActive,
        },
      });
      await this.deletePayrollDrafts(tx, businessId, existing.employeeId, replacedRunIds);
      return Object.assign(updated, { replacedPayrollRuns: replacedRunIds.length });
    });
  }

  /**
   * Administrative correction of a contract: the runs whose result depends on the
   * changed terms are replaced only when they are untouched automatic drafts.  Any
   * affected run with history (posted, paid, novelties, adjustments...) blocks the
   * correction, so history is never rewritten and no obligation is duplicated.
   */
  private async contractDraftsToReplace(
    tx: PayrollTx,
    businessId: string,
    existing: { id: string; employeeId: string; startDate: Date; endDate: Date | null; paymentCycle: PayrollPaymentCycle; salaryMonthly: unknown; isRemote: boolean; applyLaw1819: boolean; arlRiskClassId: string | null },
    dto: UpdateEmployeeContractDto,
    next: { startDate: Date; endDate: Date | null },
  ) {
    const termsChanged =
      (dto.paymentCycle !== undefined && dto.paymentCycle !== existing.paymentCycle) ||
      (dto.salaryMonthly !== undefined && !this.decimal(dto.salaryMonthly).equals(this.decimal(existing.salaryMonthly))) ||
      (dto.isRemote !== undefined && dto.isRemote !== existing.isRemote) ||
      (dto.applyLaw1819 !== undefined && dto.applyLaw1819 !== existing.applyLaw1819) ||
      (dto.arlRiskClassId !== undefined && dto.arlRiskClassId !== existing.arlRiskClassId);
    const sameDay = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);
    if (!termsChanged && sameDay(existing.startDate, next.startDate) && sameDay(existing.endDate, next.endDate)) return [];

    const { lockedPeriodIds } = await this.lockEmployeePayrollRecords(tx, businessId, existing.employeeId);
    const runs = (await this.classifiedEmployeeRuns(businessId, existing.employeeId, tx))
      .filter((run) => run.contractId === existing.id);
    if (runs.some((run) => !lockedPeriodIds.includes(run.payrollPeriodId))) {
      throw new ConflictException('Se generó una nómina mientras se modificaba el contrato. Volvé a intentarlo.');
    }
    const affected = runs.filter((run) =>
      termsChanged ||
      this.calculateEffectiveWorkedDays(existing, run.period) !== this.calculateEffectiveWorkedDays(next, run.period));
    const blocked = new Map<string, string[]>();
    for (const run of affected) {
      if (!run.protection) continue;
      const label = PAYROLL_RUN_PROTECTION_LABELS[run.protection];
      const period = `${run.period.year}-${String(run.period.month).padStart(2, '0')} ${run.period.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? `${run.period.installmentNumber === 1 ? 'primera' : 'segunda'} quincena` : 'mensual'}`;
      blocked.set(label, [...(blocked.get(label) ?? []), period]);
    }
    if (blocked.size) {
      throw new BadRequestException(
        `No se puede corregir el contrato: ${[...blocked].map(([label, periods]) => `${label.toLowerCase()} (${periods.join(', ')})`).join('; ')}. ` +
        'Esas nóminas se conservan; para un cambio con vigencia desde una fecha, creá un nuevo contrato.',
      );
    }
    return affected.map((run) => run.id);
  }

  /** Endpoint path: corrects the contract and its drafts, then regenerates what is missing. */
  async updateContractWithPayroll(businessId: string, contractId: string, dto: UpdateEmployeeContractDto) {
    const contract = await this.updateContract(businessId, contractId, dto);
    if (!contract.isActive) return contract;
    return {
      ...contract,
      payrollGeneration: await this.ensureEmployeePayrollRuns(businessId, contract.employeeId),
    };
  }

  async deleteContract(businessId: string, contractId: string) {
    const existing = await this.prisma.employeeContract.findFirst({
      where: { id: contractId, businessId },
    });
    if (!existing) throw new NotFoundException('Contract not found');
    if (
      existing.isActive &&
      (await this.contractNeedsTerminationFlow(
        businessId,
        contractId,
        this.prisma,
      ))
    ) {
      throw new BadRequestException(TERMINATION_FLOW_REQUIRED_MESSAGE);
    }

    await this.prisma.employeeContract.update({
      where: { id: contractId },
      data: { isActive: false },
    });
    return { ok: true };
  }

  async createPayrollPeriod(businessId: string, dto: CreatePayrollPeriodDto) {
    const installmentNumber =
      dto.paymentCycle === PayrollPaymentCycle.BIWEEKLY
        ? (dto.installmentNumber ?? 1)
        : 1;

    if (
      dto.paymentCycle === PayrollPaymentCycle.BIWEEKLY &&
      ![1, 2].includes(installmentNumber)
    ) {
      throw new BadRequestException('installmentNumber must be 1 or 2');
    }

    const periodKey = {
      businessId,
      year: dto.year,
      month: dto.month,
      paymentCycle: dto.paymentCycle,
      installmentNumber,
    };

    const existing = await this.prisma.payrollPeriod.findUnique({
      where: {
        businessId_year_month_paymentCycle_installmentNumber: periodKey,
      },
    });
    if (existing) return existing;

    this.assertPayrollPreparationWindow(dto);

    try {
      return await this.prisma.payrollPeriod.create({
        data: {
          ...periodKey,
          status: PayrollPeriodStatus.OPEN,
        },
      });
    } catch (error) {
      if (this.isUniqueError(error)) {
        const existing = await this.prisma.payrollPeriod.findUnique({
          where: {
            businessId_year_month_paymentCycle_installmentNumber: periodKey,
          },
        });
        if (existing) return existing;
      }
      throw error;
    }
  }

  async listPayrollPeriods(
    businessId: string,
    filters: { year?: string; month?: string; status?: string },
  ) {
    const year = filters.year ? Number(filters.year) : undefined;
    const month = filters.month ? Number(filters.month) : undefined;
    if (filters.year && !Number.isInteger(year)) {
      throw new BadRequestException('year is invalid');
    }
    if (
      filters.month &&
      (month === undefined ||
        !Number.isInteger(month) ||
        month < 1 ||
        month > 12)
    ) {
      throw new BadRequestException('month is invalid');
    }
    if (
      filters.status &&
      !Object.values(PayrollPeriodStatus).includes(
        filters.status as PayrollPeriodStatus,
      )
    ) {
      throw new BadRequestException('status is invalid');
    }

    return this.prisma.payrollPeriod.findMany({
      where: {
        businessId,
        ...(year ? { year } : {}),
        ...(month !== undefined ? { month } : {}),
        ...(filters.status
          ? { status: filters.status as PayrollPeriodStatus }
          : {}),
      },
      orderBy: [
        { year: 'desc' },
        { month: 'desc' },
        { installmentNumber: 'desc' },
      ],
    });
  }

  async getPayrollPeriod(businessId: string, id: string) {
    const period = await this.prisma.payrollPeriod.findFirst({
      where: { id, businessId },
      include: {
        runs: {
          orderBy: { calculatedAt: 'desc' },
          include: { employee: true, contract: true },
        },
      },
    });
    if (!period) throw new NotFoundException('Payroll period not found');
    return period;
  }

  async updatePayrollPeriodStatus(
    businessId: string,
    id: string,
    dto: UpdatePayrollPeriodStatusDto,
  ) {
    const period = await this.getPeriodForBusiness(businessId, id);
    if (period.status === PayrollPeriodStatus.CLOSED) {
      throw new BadRequestException(
        'Closed payroll periods cannot be modified',
      );
    }
    // Posting is the explicit, irreversible accounting confirmation.  A
    // retry is intentionally a no-op: it must not recreate causation or move
    // postedAt while the caller is retrying the same confirmation.
    if (
      dto.status === PayrollPeriodStatus.POSTED &&
      period.status === PayrollPeriodStatus.POSTED
    ) {
      return period;
    }
    if (
      dto.status === PayrollPeriodStatus.POSTED &&
      period.status !== PayrollPeriodStatus.CALCULATED
    ) {
      throw new BadRequestException(
        'Solo una liquidación calculada puede confirmarse contablemente.',
      );
    }
    if (
      dto.status === PayrollPeriodStatus.CLOSED &&
      period.status !== PayrollPeriodStatus.POSTED
    ) {
      throw new BadRequestException('Only POSTED periods can be closed');
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PayrollPeriod" WHERE id = ${id} AND "businessId" = ${businessId} FOR UPDATE`;
      const current = await this.getPeriodForBusiness(businessId, id, tx);
      if (current.status === PayrollPeriodStatus.CLOSED) {
        throw new BadRequestException('Closed payroll periods cannot be modified');
      }
      if (dto.status === PayrollPeriodStatus.POSTED && current.status === PayrollPeriodStatus.POSTED) return current;
      if (current.status !== period.status) {
        throw new ConflictException('El estado del período cambió. Actualiza antes de continuar.');
      }

      if (dto.status === PayrollPeriodStatus.POSTED) {
        await this.ensureDefaultPayrollAccountingMappingsForBusiness(
          businessId,
          tx,
        );

        const runs = await tx.payrollRun.findMany({
          where: { businessId, payrollPeriodId: id },
          include: {
            employee: true,
            conceptResults: true,
          },
        });

        for (const run of runs) {
          await this.recreateAccountingMovements(
            businessId,
            period,
            run,
            `${run.employee.firstName} ${run.employee.lastName}`,
            run.conceptResults,
            tx,
          );
          if (typeof tx.payrollRun.update === 'function') {
            await tx.payrollRun.update({
              where: { id: run.id },
              data: { postedAt: new Date() },
            });
          }

          const paidPayments = await tx.payrollPayment.findMany({
            where: { payrollRunId: run.id, status: PayrollPaymentStatus.PAID },
            include: {
              payrollRun: {
                include: { period: true, employee: true },
              },
            },
          });
          for (const payment of paidPayments) {
            await this.recreatePayrollPaymentAccountingMovements(
              businessId,
              payment,
              tx,
            );
          }
        }
      }

      return tx.payrollPeriod.update({
        where: { id },
        data: {
          status: dto.status,
          calculatedAt:
            dto.status === PayrollPeriodStatus.CALCULATED
              ? new Date()
              : undefined,
          postedAt:
            dto.status === PayrollPeriodStatus.POSTED ? new Date() : undefined,
          closedAt:
            dto.status === PayrollPeriodStatus.CLOSED ? new Date() : undefined,
        },
      });
    });
  }

  async createPayrollAdjustment(
    businessId: string,
    runId: string,
    dto: CreatePayrollAdjustmentDto,
  ) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, businessId },
      include: { period: true },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    if (
      run.period.status === PayrollPeriodStatus.POSTED ||
      run.period.status === PayrollPeriodStatus.CLOSED
    ) {
      throw new BadRequestException('Payroll period is not editable');
    }
    if (
      this.isSupplementaryHourType(dto.type) &&
      (!dto.quantity || dto.quantity <= 0)
    ) {
      throw new BadRequestException('quantity must be greater than 0');
    }

    const maxSupplementaryHours = Number(
      (run.usedParameters as any)?.maxSupplementaryHours ?? 720,
    );
    if (this.isSupplementaryHourType(dto.type)) {
      const existing = await this.prisma.payrollAdjustment.findMany({
        where: { payrollRunId: runId },
        select: { type: true, quantity: true },
      });
      const currentHours = existing
        .filter((item) => this.isSupplementaryHourType(item.type))
        .reduce((sum, item) => sum + Number(item.quantity ?? 0), 0);
      if (currentHours + (dto.quantity ?? 0) > maxSupplementaryHours) {
        throw new BadRequestException('maxSupplementaryHours exceeded');
      }
    }

    return this.prisma.payrollAdjustment.create({
      data: {
        payrollRunId: runId,
        type: dto.type,
        quantity: dto.quantity,
        rate: dto.rate,
        amount: dto.amount,
        description: this.normalizeNullableText(dto.description),
      },
    });
  }

  async deletePayrollAdjustment(businessId: string, id: string) {
    const adjustment = await this.prisma.payrollAdjustment.findFirst({
      where: { id, payrollRun: { businessId } },
      include: { payrollRun: { include: { period: true } } },
    });
    if (!adjustment)
      throw new NotFoundException('Payroll adjustment not found');
    if (
      adjustment.payrollRun.period.status === PayrollPeriodStatus.POSTED ||
      adjustment.payrollRun.period.status === PayrollPeriodStatus.CLOSED
    ) {
      throw new BadRequestException('Payroll period is not editable');
    }
    await this.prisma.payrollAdjustment.delete({ where: { id } });
    return { ok: true };
  }

  async listPayrollEvents(
    businessId: string,
    periodId: string,
    employeeId?: string,
  ) {
    await this.getPeriodForBusiness(businessId, periodId);
    return this.prisma.payrollEvent.findMany({
      where: {
        businessId,
        payrollPeriodId: periodId,
        ...(employeeId ? { employeeId } : {}),
      },
      orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
      include: {
        employee: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  private validatePayrollEvent(
    event: Pick<
      CreatePayrollEventDto,
      | 'type'
      | 'startDate'
      | 'endDate'
      | 'quantity'
      | 'unit'
      | 'overtimeCode'
      | 'status'
    >,
  ) {
    const startDate = this.startOfUtcDay(
      this.parseDate(event.startDate, 'startDate'),
    );
    const endDate = event.endDate
      ? this.startOfUtcDay(this.parseDate(event.endDate, 'endDate'))
      : null;
    if (endDate && endDate < startDate) {
      throw new BadRequestException(
        'endDate must be greater than or equal to startDate',
      );
    }
    if (event.type === PayrollEventType.OVERTIME) {
      if (
        event.unit !== PayrollEventUnit.HOURS ||
        !event.quantity ||
        event.quantity <= 0
      ) {
        throw new BadRequestException(
          'OVERTIME requires unit HOURS and a positive quantity',
        );
      }
      if (!event.overtimeCode)
        throw new BadRequestException('OVERTIME requires overtimeCode');
      if (endDate && endDate.getTime() !== startDate.getTime()) {
        throw new BadRequestException(
          'OVERTIME cannot span multiple operational days',
        );
      }
    }
    return { startDate, endDate };
  }

  async createPayrollEvent(
    businessId: string,
    periodId: string,
    dto: CreatePayrollEventDto,
    createdById?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const period = await this.getPeriodForBusiness(businessId, periodId, tx);
      await this.assertPeriodIsEditable(period.id, tx);
      const paid = await tx.payrollPayment.count({
        where: {
          status: PayrollPaymentStatus.PAID,
          payrollRun: { payrollPeriodId: period.id },
        },
      });
      if (paid)
        throw new ConflictException(
          'La nómina tiene pagos realizados y no permite novedades.',
        );
      await this.assertEmployeeBelongsToBusiness(
        businessId,
        dto.employeeId,
        tx,
      );
      const { startDate, endDate } = this.validatePayrollEvent(dto);
      const bounds = this.periodBounds(period);
      if (
        startDate < bounds.from ||
        startDate >= bounds.to ||
        (endDate && endDate >= bounds.to)
      ) {
        throw new BadRequestException(
          'La novedad debe estar dentro del período de nómina.',
        );
      }
      if (dto.type === PayrollEventType.OVERTIME) {
        const params = await this.resolveLegalParametersForDate(
          businessId,
          startDate,
          tx,
        );
        this.findOvertimeRate(
          params.overtimeRates,
          this.normalizeOvertimeCode(dto.overtimeCode) ?? '',
        );
      }
      await this.invalidateCalculatedPeriodForEvents(businessId, period, tx);
      return tx.payrollEvent.create({
        data: {
          businessId,
          employeeId: dto.employeeId,
          payrollPeriodId: period.id,
          type: dto.type,
          status: dto.status ?? PayrollEventStatus.DRAFT,
          startDate,
          endDate,
          quantity: dto.quantity,
          unit: dto.unit,
          overtimeCode: this.normalizeOvertimeCode(dto.overtimeCode),
          amountOverride: dto.amountOverride,
          notes: this.normalizeNullableText(dto.notes),
          createdById,
        },
      });
    });
  }

  async updatePayrollEvent(
    businessId: string,
    eventId: string,
    dto: UpdatePayrollEventDto,
  ) {
    const current = await this.prisma.payrollEvent.findFirst({
      where: { id: eventId, businessId },
    });
    if (!current || !current.payrollPeriodId)
      throw new NotFoundException('Payroll event not found');
    const currentPeriod = await this.getPeriodForBusiness(
      businessId,
      current.payrollPeriodId,
    );
    await this.assertPeriodIsEditable(current.payrollPeriodId, this.prisma);
    const paid = await this.prisma.payrollPayment.count({
      where: {
        status: PayrollPaymentStatus.PAID,
        payrollRun: { payrollPeriodId: current.payrollPeriodId },
      },
    });
    if (paid)
      throw new ConflictException(
        'La nómina tiene pagos realizados y no permite novedades.',
      );
    const merged = {
      ...current,
      ...dto,
      startDate: dto.startDate ?? current.startDate.toISOString(),
      endDate:
        dto.endDate === undefined
          ? current.endDate?.toISOString()
          : dto.endDate,
    } as CreatePayrollEventDto;
    const { startDate, endDate } = this.validatePayrollEvent(merged);
    const period = await this.getPeriodForBusiness(
      businessId,
      current.payrollPeriodId,
    );
    const bounds = this.periodBounds(period);
    if (
      startDate < bounds.from ||
      startDate >= bounds.to ||
      (endDate && endDate >= bounds.to)
    )
      throw new BadRequestException(
        'La novedad debe estar dentro del período de nómina.',
      );
    return this.prisma.$transaction(async (tx) => {
      await this.invalidateCalculatedPeriodForEvents(
        businessId,
        currentPeriod,
        tx,
      );
      return tx.payrollEvent.update({
        where: { id: eventId },
        data: {
          ...dto,
          startDate,
          endDate,
          overtimeCode:
            dto.overtimeCode === undefined
              ? undefined
              : this.normalizeOvertimeCode(dto.overtimeCode),
          notes:
            dto.notes === undefined
              ? undefined
              : this.normalizeNullableText(dto.notes),
        },
      });
    });
  }

  /**
   * A CALCULATED run is a replaceable draft. Event edits remove it (and its
   * dependent adjustments/payments/concepts), detach its applied events and
   * return them to APPROVED. POSTED/CLOSED/PAID are rejected before this point.
   */
  private async invalidateCalculatedPeriodForEvents(
    businessId: string,
    period: { id: string; status: PayrollPeriodStatus },
    tx: PayrollTx,
  ) {
    if (period.status !== PayrollPeriodStatus.CALCULATED) return;
    const runs = await tx.payrollRun.findMany({
      where: { businessId, payrollPeriodId: period.id },
      select: { id: true },
    });
    if (!runs.length) return;
    const runIds = runs.map((run) => run.id);
    const paid = await tx.payrollPayment.count({
      where: {
        payrollRunId: { in: runIds },
        status: PayrollPaymentStatus.PAID,
      },
    });
    if (paid)
      throw new ConflictException(
        'La nómina tiene pagos realizados y no permite novedades.',
      );
    await tx.payrollEvent.updateMany({
      where: {
        payrollRunId: { in: runIds },
        status: PayrollEventStatus.APPLIED,
      },
      data: { status: PayrollEventStatus.APPROVED, payrollRunId: null },
    });
    await tx.accountingMovement.deleteMany({
      where: {
        businessId,
        originType: AccountingMovementOriginType.PAYROLL_RUN,
        originId: { in: runIds },
      },
    });
    await tx.payrollRun.deleteMany({ where: { id: { in: runIds } } });
    await tx.payrollPeriod.update({
      where: { id: period.id },
      data: { status: PayrollPeriodStatus.OPEN, calculatedAt: null },
    });
  }

  private async resolvePayrollParameters(
    businessId: string,
    referenceDate: Date,
    tx: PayrollTx,
  ) {
    const normalizedReferenceDate = this.startOfUtcDay(referenceDate);
    const year = normalizedReferenceDate.getUTCFullYear();
    const [businessParameter, globalParameter] = await Promise.all([
      tx.payrollBusinessParameter.findUnique({
        where: { businessId_year: { businessId, year } },
      }),
      this.findActiveGlobalParameter(normalizedReferenceDate, tx),
    ]);

    if (!globalParameter) {
      throw new NotFoundException(
        `No existe configuración legal de nómina vigente para ${normalizedReferenceDate.toISOString().slice(0, 10)}`,
      );
    }

    const globalParameterId = globalParameter.id;
    const [overtimeRates, solidarityBrackets] = await Promise.all([
      tx.payrollOvertimeRate.findMany({
        where: { globalParameterId, isActive: true },
        orderBy: { code: 'asc' },
      }),
      tx.payrollSolidarityBracket.findMany({
        where: { globalParameterId },
        orderBy: { fromSmmlv: 'asc' },
      }),
    ]);
    const overtimeRate = (code: string) =>
      this.findOvertimeRate(overtimeRates, code);

    return {
      globalParameterId,
      legalParameterId: globalParameterId,
      legalCode: globalParameter.legalCode,
      legalVersion: globalParameter.version,
      effectiveFrom: globalParameter.effectiveFrom,
      effectiveTo: globalParameter.effectiveTo,
      referenceDate: normalizedReferenceDate,
      smmlv: this.decimal(globalParameter.smmlv),
      transportAllowance: this.decimal(globalParameter.transportAllowance),
      weeklyHours: this.decimal(globalParameter.weeklyHours),
      monthlyHours: this.decimal(globalParameter.monthlyHours),
      nightSurcharge: this.decimal(
        overtimeRate('HORA_ORDINARIA_NOCTURNA').payableMultiplier,
      ),
      dayOvertimeFactor: this.decimal(
        overtimeRate('HORA_EXTRA_DIURNA').totalFactor,
      ),
      nightOvertimeFactor: this.decimal(
        overtimeRate('HORA_EXTRA_NOCTURNO').totalFactor,
      ),
      sundayHolidaySurcharge: this.decimal(
        overtimeRate('HORA_DOMINICAL_FESTIVO').payableMultiplier,
      ),
      sundayHolidayFactor: this.decimal(
        overtimeRate('HORA_DOMINICAL_FESTIVO').totalFactor,
      ),
      sundayHolidayNightFactor: this.decimal(
        overtimeRate('HORA_DOM_FESTIVO_NOCTURNO').totalFactor,
      ),
      sundayHolidayDayOvertimeFactor: this.decimal(
        overtimeRate('HORA_EXTRA_DOM_FESTIVO').totalFactor,
      ),
      sundayHolidayNightOvertimeFactor: this.decimal(
        overtimeRate('HORA_EXTRA_NOCTURNO_DOM_FESTIVO').totalFactor,
      ),
      dailyHours: this.decimal(
        businessParameter?.dailyHours ?? globalParameter.dailyHours,
      ),
      maxWorkedDaysMonth:
        businessParameter?.maxWorkedDaysMonth ??
        globalParameter.maxWorkedDaysMonth,
      maxSupplementaryHours:
        businessParameter?.maxSupplementaryHours ??
        globalParameter.maxSupplementaryHours,
      healthEmployeeRate: this.decimal(globalParameter.healthEmployeeRate),
      pensionEmployeeRate: this.decimal(globalParameter.pensionEmployeeRate),
      healthEmployerRate: this.decimal(globalParameter.healthEmployerRate),
      pensionEmployerRate: this.decimal(globalParameter.pensionEmployerRate),
      compensationFundRate: this.decimal(globalParameter.compensationFundRate),
      senaRate: this.decimal(globalParameter.senaRate),
      icbfRate: this.decimal(globalParameter.icbfRate),
      severanceRate: this.decimal(globalParameter.severanceRate),
      severanceInterestRate: this.decimal(
        globalParameter.severanceInterestRate,
      ),
      serviceBonusRate: this.decimal(globalParameter.serviceBonusRate),
      vacationRate: this.decimal(globalParameter.vacationRate),
      law1819ThresholdSmmlv: this.decimal(
        globalParameter.law1819ThresholdSmmlv,
      ),
      transportLimitSmmlv: this.decimal(globalParameter.transportLimitSmmlv),
      applyLaw1819: businessParameter?.applyLaw1819 ?? true,
      exemptEmployerHealthLaw1819:
        businessParameter?.exemptEmployerHealthLaw1819 ?? true,
      isIncomeTaxFiler: businessParameter?.isIncomeTaxFiler ?? false,
      legalPersonType:
        businessParameter?.legalPersonType ?? LegalPersonType.LEGAL_ENTITY,
      employeeCountForExemption:
        businessParameter?.employeeCountForExemption ?? null,
      applySolidarityFund: businessParameter?.applySolidarityFund ?? true,
      applyIncomeTax: businessParameter?.applyIncomeTax ?? false,
      withholdingStatus: globalParameter.withholdingStatus,
      overtimeRates,
      solidarityBrackets,
    };
  }

  /** Legal source of truth for a concrete operational day (America/Bogota). */
  private async resolveLegalParametersForDate(
    businessId: string,
    referenceDate: Date,
    tx: PayrollTx = this.prisma,
  ) {
    return this.resolvePayrollParameters(businessId, referenceDate, tx);
  }

  private periodBounds(period: PayrollPeriodRef) {
    const from = new Date(Date.UTC(period.year, period.month - 1, 1));
    const to = new Date(Date.UTC(period.year, period.month, 1));
    if (
      period.paymentCycle === PayrollPaymentCycle.BIWEEKLY &&
      period.installmentNumber === 1
    ) {
      return {
        from,
        to: new Date(Date.UTC(period.year, period.month - 1, 16)),
      };
    }
    if (period.paymentCycle === PayrollPaymentCycle.BIWEEKLY) {
      return {
        from: new Date(Date.UTC(period.year, period.month - 1, 16)),
        to,
      };
    }
    return { from, to };
  }

  private biweeklyFullAllowance(
    period: PayrollPeriodRef,
    monthlyAllowance: Prisma.Decimal,
    workedDays: Prisma.Decimal,
    maxDays: Prisma.Decimal,
  ) {
    const proportional = monthlyAllowance.mul(workedDays).div(maxDays);
    if (
      period.paymentCycle !== PayrollPaymentCycle.BIWEEKLY ||
      !workedDays.equals(15) ||
      !maxDays.equals(30)
    )
      return proportional;

    const firstHalf = this.money(monthlyAllowance.div(2));
    return period.installmentNumber === 2
      ? monthlyAllowance.sub(firstHalf)
      : firstHalf;
  }

  /**
   * Calculates effective worked days for a contract within a payroll period,
   * considering contract start/end dates vs period boundaries.
   * Uses Colombian 30/360 labor day convention.
   */
  private calculateEffectiveWorkedDays(
    contract: { startDate: Date; endDate?: Date | null },
    period: PayrollPeriodRef,
  ): number {
    const bounds = this.periodBounds(period);
    const maxDays =
      period.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? 15 : 30;

    // bounds.to is exclusive (first day of next period); convert to inclusive
    const periodEndInclusive = new Date(bounds.to.getTime() - 86_400_000);
    const contractEnd = contract.endDate ?? periodEndInclusive;

    const effectiveDays = this.calculateLaborDaysIntersection30_360(
      contract.startDate,
      contractEnd,
      bounds.from,
      periodEndInclusive,
    );

    return Math.min(effectiveDays, maxDays);
  }

  /**
   * Calculates the solidarity fund as a monthly obligation. BIWEEKLY Q1 uses
   * the contractual fixed monthly component plus known Q1 variables to select
   * a provisional bracket; Q2 closes the month using Q1's persisted IBC.
   */
  private async calculateSolidarityFund(input: {
    businessId: string;
    employeeId: string;
    contract: {
      id: string;
      salaryMonthly: Prisma.Decimal;
      startDate: Date;
      endDate?: Date | null;
    };
    period: PayrollPeriodRef;
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>;
    ibcAmount: Prisma.Decimal;
    commissions: Prisma.Decimal;
    overtimeAmount: Prisma.Decimal;
    tx: PayrollTx;
    previousInstallment?: SolidarityPreviousInstallment;
    monthlyOverviewPreview?: boolean;
  }) {
    const contributionBase = input.ibcAmount;
    const zero = this.decimal(0);
    const selectBracket = (thresholdBase: Prisma.Decimal) => {
      const salaryInSmmlv = input.params.smmlv.equals(0)
        ? zero
        : thresholdBase.div(input.params.smmlv);
      const bracket = input.params.solidarityBrackets.find((item) => {
        const from = this.decimal(item.fromSmmlv);
        const to = item.toSmmlv ? this.decimal(item.toSmmlv) : null;
        return (
          salaryInSmmlv.greaterThanOrEqualTo(from) &&
          (!to || salaryInSmmlv.lessThan(to))
        );
      });
      return {
        salaryInSmmlv,
        bracket,
        rate: bracket ? this.decimal(bracket.rate) : zero,
      };
    };

    if (input.period.paymentCycle !== PayrollPaymentCycle.BIWEEKLY) {
      const selected = selectBracket(contributionBase);
      return {
        thresholdBase: contributionBase,
        contributionBase,
        monthlyIbc: contributionBase,
        monthlyAmount: input.params.applySolidarityFund
          ? contributionBase.mul(selected.rate)
          : zero,
        previousInstallmentAmount: zero,
        amount: input.params.applySolidarityFund
          ? contributionBase.mul(selected.rate)
          : zero,
        ...selected,
        status: 'MONTHLY_FINAL',
        warning: null as string | null,
        previousInstallmentSource: null as
          | SolidarityPreviousInstallment['source']
          | null,
      };
    }

    if (input.period.installmentNumber === 1) {
      const monthlyPeriod: PayrollPeriodRef = {
        year: input.period.year,
        month: input.period.month,
        paymentCycle: PayrollPaymentCycle.MONTHLY,
        installmentNumber: 1,
      };
      const contractualMonthlyDays = this.calculateEffectiveWorkedDays(
        input.contract,
        monthlyPeriod,
      );
      const fixedMonthlyComponent = this.decimal(input.contract.salaryMonthly)
        .mul(contractualMonthlyDays)
        .div(input.params.maxWorkedDaysMonth);
      const thresholdBase = fixedMonthlyComponent
        .add(input.commissions)
        .add(input.overtimeAmount);
      const selected = selectBracket(thresholdBase);
      const amount = input.params.applySolidarityFund
        ? contributionBase.mul(selected.rate)
        : zero;
      return {
        thresholdBase,
        contributionBase,
        monthlyIbc: null as Prisma.Decimal | null,
        monthlyAmount: null as Prisma.Decimal | null,
        previousInstallmentAmount: zero,
        amount,
        ...selected,
        status: 'BIWEEKLY_Q1_PROVISIONAL',
        warning: null as string | null,
        previousInstallmentSource: null as
          | SolidarityPreviousInstallment['source']
          | null,
      };
    }

    let previous = input.previousInstallment;
    if (!previous) {
      const q1Period: PayrollPeriodRef = {
        year: input.period.year,
        month: input.period.month,
        paymentCycle: PayrollPaymentCycle.BIWEEKLY,
        installmentNumber: 1,
      };
      const effectiveQ1Days = this.calculateEffectiveWorkedDays(
        input.contract,
        q1Period,
      );
      if (effectiveQ1Days === 0) {
        previous = {
          ibcAmount: zero,
          solidarityFund: zero,
          source: 'NOT_APPLICABLE_Q1',
        };
      } else if (input.monthlyOverviewPreview) {
        throw new BadRequestException(
          'BIWEEKLY monthly overview is missing its applicable Q1 preview result.',
        );
      } else {
        const q1 = await input.tx.payrollRun.findFirst({
        where: {
          businessId: input.businessId,
          employeeId: input.employeeId,
          contractId: input.contract.id,
          period: {
            year: input.period.year,
            month: input.period.month,
            paymentCycle: PayrollPaymentCycle.BIWEEKLY,
            installmentNumber: 1,
          },
        },
        select: { ibcAmount: true, solidarityFund: true },
      });
      if (!q1?.ibcAmount || q1.solidarityFund == null) {
        throw new BadRequestException(
          'BIWEEKLY Q2 requires the persisted Q1 IBC and solidarity fund to close the monthly solidarity obligation.',
        );
      }
      previous = {
        ibcAmount: this.decimal(q1.ibcAmount),
        solidarityFund: this.decimal(q1.solidarityFund),
        source: 'PERSISTED_Q1',
        };
      }
    }
    const monthlyIbc = previous.ibcAmount.add(contributionBase);
    const selected = selectBracket(monthlyIbc);
    const monthlyAmount = input.params.applySolidarityFund
      ? monthlyIbc.mul(selected.rate)
      : zero;
    const rawAmount = monthlyAmount.sub(previous.solidarityFund);
    const overDeducted = rawAmount.lessThan(0);
    return {
      thresholdBase: monthlyIbc,
      contributionBase,
      monthlyIbc,
      monthlyAmount,
      previousInstallmentAmount: previous.solidarityFund,
      amount: overDeducted ? zero : rawAmount,
      ...selected,
      status: overDeducted
        ? 'BIWEEKLY_Q2_OVERDEDUCTION_NO_REFUND'
        : 'BIWEEKLY_Q2_MONTHLY_CLOSE',
      warning: overDeducted
        ? 'Q1 solidarity deduction exceeds the definitive monthly amount; Q2 solidarity fund was set to zero and no refund was created.'
        : null,
      previousInstallmentSource: previous.source,
    };
  }

  private async buildLegalSegments(
    businessId: string,
    period: PayrollPeriodRef,
    tx: PayrollTx = this.prisma,
  ) {
    const bounds = this.periodBounds(period);
    if (typeof tx.payrollGlobalParameter.findMany !== 'function') {
      const params = await this.resolveLegalParametersForDate(
        businessId,
        bounds.from,
        tx,
      );
      return [{ from: bounds.from, to: bounds.to, params }];
    }
    const candidates = await tx.payrollGlobalParameter.findMany({
      where: {
        isActive: true,
        effectiveFrom: { lt: bounds.to },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: bounds.from } }],
      },
      select: { effectiveFrom: true, effectiveTo: true },
      orderBy: { effectiveFrom: 'asc' },
    });
    const points = [bounds.from];
    for (const candidate of candidates) {
      if (
        candidate.effectiveFrom > bounds.from &&
        candidate.effectiveFrom < bounds.to
      ) {
        points.push(candidate.effectiveFrom);
      }
      if (
        candidate.effectiveTo &&
        candidate.effectiveTo > bounds.from &&
        candidate.effectiveTo < bounds.to
      ) {
        points.push(candidate.effectiveTo);
      }
    }
    points.push(bounds.to);
    const ordered = [
      ...new Map(points.map((date) => [date.getTime(), date])).values(),
    ].sort((a, b) => a.getTime() - b.getTime());
    return Promise.all(
      ordered.slice(0, -1).map(async (from, index) => ({
        from,
        to: ordered[index + 1],
        params: await this.resolveLegalParametersForDate(businessId, from, tx),
      })),
    );
  }

  private assertNoLegacyOvertime(dto: CalculatePayrollDto) {
    if (dto.overtimeHours?.length) {
      throw new BadRequestException(DATED_OVERTIME_REQUIRED_MESSAGE);
    }
  }

  private async calculateDatedOvertime(
    businessId: string,
    period: PayrollPeriodRef & { id: string },
    employeeId: string,
    salaryMonthly: Prisma.Decimal,
    tx: PayrollTx,
  ) {
    const bounds = this.periodBounds(period);
    // Compatibility for pre-event unit-test fixtures; production Prisma always has
    // this delegate after the formal migration.
    const events = tx.payrollEvent
      ? await tx.payrollEvent.findMany({
          where: {
            businessId,
            payrollPeriodId: period.id,
            employeeId,
            type: PayrollEventType.OVERTIME,
            status: {
              in: [PayrollEventStatus.APPROVED, PayrollEventStatus.APPLIED],
            },
            startDate: { gte: bounds.from, lt: bounds.to },
          },
          orderBy: { startDate: 'asc' },
        })
      : [];
    let amount = this.decimal(0);
    const snapshots: any[] = [];
    const adjustments: Prisma.PayrollAdjustmentCreateManyInput[] = [];
    for (const event of events) {
      const params = await this.resolveLegalParametersForDate(
        businessId,
        event.startDate,
        tx,
      );
      const rate = this.findOvertimeRate(
        params.overtimeRates,
        event.overtimeCode ?? '',
      );
      const quantity = this.decimal(event.quantity ?? 0);
      if (quantity.lessThanOrEqualTo(0)) continue;
      const multiplier = this.getPayableOvertimeMultiplier(rate);
      const hourlyRate = salaryMonthly.div(params.monthlyHours);
      const eventAmount =
        event.amountOverride == null
          ? hourlyRate.mul(quantity).mul(multiplier)
          : this.decimal(event.amountOverride);
      amount = amount.add(eventAmount);
      snapshots.push({
        eventId: event.id,
        type: event.type,
        occurredAt: event.startDate.toISOString(),
        startDate: event.startDate.toISOString(),
        endDate: event.endDate?.toISOString() ?? null,
        legalCode: params.legalCode,
        legalVersion: params.legalVersion,
        monthlyHours: params.monthlyHours.toString(),
        quantity: quantity.toString(),
        unit: event.unit,
        overtimeCode: rate.code,
        legalPercentage: rate.legalPercentage.toString(),
        totalFactor: rate.totalFactor.toString(),
        payableMultiplier: multiplier.toString(),
        calculationMode: rate.calculationMode,
        hourlyRate: hourlyRate.toString(),
        amount: this.money(eventAmount).toString(),
        amountOverride: event.amountOverride?.toString() ?? null,
      });
      adjustments.push({
        payrollRunId: '',
        type: this.adjustmentTypeForOvertimeRateCode(rate.code),
        quantity,
        rate: multiplier,
        amount: this.money(eventAmount),
        description: rate.name,
      });
    }
    return { events, amount, snapshots, adjustments };
  }

  private parametersSnapshot(
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>,
  ) {
    return {
      globalParameterId: params.globalParameterId,
      legalParameterId: params.legalParameterId,
      legalCode: params.legalCode,
      legalVersion: params.legalVersion,
      effectiveFrom: params.effectiveFrom.toISOString(),
      effectiveTo: params.effectiveTo?.toISOString() ?? null,
      referenceDate: params.referenceDate.toISOString(),
      smmlv: params.smmlv.toString(),
      transportAllowance: params.transportAllowance.toString(),
      weeklyHours: params.weeklyHours.toString(),
      monthlyHours: params.monthlyHours.toString(),
      nightSurcharge: params.nightSurcharge.toString(),
      dayOvertimeFactor: params.dayOvertimeFactor.toString(),
      nightOvertimeFactor: params.nightOvertimeFactor.toString(),
      sundayHolidaySurcharge: params.sundayHolidaySurcharge.toString(),
      sundayHolidayFactor: params.sundayHolidayFactor.toString(),
      sundayHolidayNightFactor: params.sundayHolidayNightFactor.toString(),
      sundayHolidayDayOvertimeFactor:
        params.sundayHolidayDayOvertimeFactor.toString(),
      sundayHolidayNightOvertimeFactor:
        params.sundayHolidayNightOvertimeFactor.toString(),
      overtimeRates: params.overtimeRates.map((rate) => ({
        code: rate.code,
        name: rate.name,
        legalPercentage: rate.legalPercentage.toString(),
        totalFactor: rate.totalFactor.toString(),
        payableMultiplier: rate.payableMultiplier.toString(),
        calculationMode: rate.calculationMode,
      })),
      dailyHours: params.dailyHours.toString(),
      maxWorkedDaysMonth: params.maxWorkedDaysMonth,
      maxSupplementaryHours: params.maxSupplementaryHours,
      healthEmployeeRate: params.healthEmployeeRate.toString(),
      pensionEmployeeRate: params.pensionEmployeeRate.toString(),
      healthEmployerRate: params.healthEmployerRate.toString(),
      pensionEmployerRate: params.pensionEmployerRate.toString(),
      compensationFundRate: params.compensationFundRate.toString(),
      senaRate: params.senaRate.toString(),
      icbfRate: params.icbfRate.toString(),
      severanceRate: params.severanceRate.toString(),
      severanceInterestRate: params.severanceInterestRate.toString(),
      serviceBonusRate: params.serviceBonusRate.toString(),
      vacationRate: params.vacationRate.toString(),
      law1819ThresholdSmmlv: params.law1819ThresholdSmmlv.toString(),
      transportLimitSmmlv: params.transportLimitSmmlv.toString(),
      applyLaw1819: params.applyLaw1819,
      exemptEmployerHealthLaw1819: params.exemptEmployerHealthLaw1819,
      isIncomeTaxFiler: params.isIncomeTaxFiler,
      legalPersonType: params.legalPersonType,
      employeeCountForExemption: params.employeeCountForExemption,
      applySolidarityFund: params.applySolidarityFund,
      applyIncomeTax: params.applyIncomeTax,
      withholdingStatus: params.withholdingStatus,
    } as Prisma.InputJsonObject;
  }

  private concept(
    code: string,
    name: string,
    category: PayrollConceptCategory,
    amount: Prisma.Decimal,
    extra: Partial<Prisma.PayrollConceptResultCreateManyInput> = {},
  ): Prisma.PayrollConceptResultCreateManyInput {
    return {
      payrollRunId: '',
      code,
      name,
      category,
      amount: this.money(amount),
      ...extra,
    };
  }

  private payrollCostBreakdown(values: {
    totalAccrued: Prisma.Decimal;
    netPay: Prisma.Decimal;
    employeeDeductions: Prisma.Decimal;
    employerContributions: Prisma.Decimal;
    socialBenefits: Prisma.Decimal;
    parafiscals: Prisma.Decimal;
    law1819Applied: boolean;
    exemptEmployerHealthLaw1819: boolean;
  }) {
    const realEmployerCost = values.totalAccrued
      .add(values.employerContributions)
      .add(values.parafiscals)
      .add(values.socialBenefits);

    return {
      realEmployerCost,
      breakdown: {
        costFormula: 'TOTAL_ACCRUED_PLUS_EMPLOYER_CONTRIBUTIONS_AND_PROVISIONS',
        roundingStrategy: 'DECIMAL_FULL_PRECISION_ROUND_FINAL',
        totalAccrued: this.money(values.totalAccrued).toString(),
        netPay: this.money(values.netPay).toString(),
        employeeDeductions: this.money(values.employeeDeductions).toString(),
        employerContributions: this.money(
          values.employerContributions,
        ).toString(),
        socialBenefits: this.money(values.socialBenefits).toString(),
        parafiscals: this.money(values.parafiscals).toString(),
        law1819Applied: values.law1819Applied,
        exemptEmployerHealthLaw1819: values.exemptEmployerHealthLaw1819,
      },
    };
  }

  private accountingMovementTotals(
    movements: Prisma.AccountingMovementCreateManyInput[],
  ) {
    return movements.reduce(
      (acc, movement) => {
        const amount = this.decimal(movement.amount);
        if (movement.nature === MovementNature.DEBIT) {
          acc.debit = acc.debit.plus(amount);
        } else {
          acc.credit = acc.credit.plus(amount);
        }
        return acc;
      },
      { debit: this.decimal(0), credit: this.decimal(0) },
    );
  }

  private balanceAccountingMovementsForRounding(
    movements: Prisma.AccountingMovementCreateManyInput[],
    preferredTarget: 'NET_PAY' | 'AUTO' = 'AUTO',
  ) {
    const totals = this.accountingMovementTotals(movements);
    const difference = totals.debit.minus(totals.credit);
    if (difference.equals(0)) {
      return { movements, totals, roundingAdjustment: this.decimal(0) };
    }
    if (difference.abs().gt(1)) {
      return { movements, totals, roundingAdjustment: difference };
    }

    const adjustment = difference.abs();
    const detailSuffix = ` Ajuste redondeo contable ${difference.toString()}`;
    const netPayTarget =
      preferredTarget === 'NET_PAY'
        ? movements.find(
            (movement) =>
              movement.nature === MovementNature.CREDIT &&
              String(movement.detail ?? '')
                .toLowerCase()
                .includes('neto a pagar'),
          )
        : undefined;

    if (netPayTarget && difference.gt(0)) {
      netPayTarget.amount = this.decimal(netPayTarget.amount).add(adjustment);
      netPayTarget.detail = `${netPayTarget.detail ?? ''}${detailSuffix}`;
      return {
        movements,
        totals: this.accountingMovementTotals(movements),
        roundingAdjustment: difference,
        roundingAdjustmentTarget: preferredTarget,
      };
    }

    if (
      netPayTarget &&
      difference.lt(0) &&
      this.decimal(netPayTarget.amount).greaterThan(adjustment)
    ) {
      netPayTarget.amount = this.decimal(netPayTarget.amount).sub(adjustment);
      netPayTarget.detail = `${netPayTarget.detail ?? ''}${detailSuffix}`;
      return {
        movements,
        totals: this.accountingMovementTotals(movements),
        roundingAdjustment: difference,
        roundingAdjustmentTarget: preferredTarget,
      };
    }

    const target = difference.gt(0)
      ? movements.find((movement) => movement.nature === MovementNature.CREDIT)
      : movements.find((movement) => movement.nature === MovementNature.DEBIT);

    if (!target) {
      return { movements, totals, roundingAdjustment: difference };
    }

    target.amount = this.decimal(target.amount).add(adjustment);
    target.detail = `${target.detail ?? ''}${detailSuffix}`;

    return {
      movements,
      totals: this.accountingMovementTotals(movements),
      roundingAdjustment: difference,
      roundingAdjustmentTarget: preferredTarget,
    };
  }

  private monthlyBenefitProfile(
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>,
  ) {
    return {
      benefitProfile: 'DATAICO_TRUNCATED_MONTHLY',
      severanceRate: params.severanceRate,
      serviceBonusRate: params.serviceBonusRate,
      vacationRate: params.vacationRate,
      severanceFormula: 'benefitBase * severanceRate',
      serviceBonusFormula: 'benefitBase * serviceBonusRate',
      vacationFormula: 'vacationBase * vacationRate',
      severanceInterestRate: params.severanceInterestRate,
      severanceInterestFormula: 'MONTHLY_SEVERANCE_X_SEVERANCE_INTEREST_RATE',
    };
  }

  private async getEmployeeCountForLaw1819(
    businessId: string,
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>,
    tx: PayrollTx,
  ) {
    if (
      params.employeeCountForExemption !== null &&
      params.employeeCountForExemption !== undefined
    ) {
      return params.employeeCountForExemption;
    }
    return tx.employeeContract.count({
      where: { businessId, isActive: true },
    });
  }

  private qualifiesForLaw1819Exemption(values: {
    contractApplyLaw1819: boolean;
    salaryMonthly: Prisma.Decimal;
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>;
    employeeCountForExemption: number;
  }) {
    const belowSalaryThreshold = values.salaryMonthly.lessThan(
      values.params.smmlv.mul(values.params.law1819ThresholdSmmlv),
    );

    return (
      values.contractApplyLaw1819 &&
      values.params.applyLaw1819 &&
      values.params.exemptEmployerHealthLaw1819 &&
      belowSalaryThreshold
    );
  }

  private salaryBelowLaw1819Threshold(
    salaryMonthly: Prisma.Decimal,
    params: Awaited<ReturnType<PayrollService['resolvePayrollParameters']>>,
  ) {
    return salaryMonthly.lessThan(
      params.smmlv.mul(params.law1819ThresholdSmmlv),
    );
  }

  private async recreateAccountingMovements(
    businessId: string,
    period: {
      year: number;
      month: number;
      paymentCycle?: PayrollPaymentCycle;
      installmentNumber?: number | null;
    },
    run: {
      id: string;
      employeeId: string;
      payrollPeriodId: string;
      netPay: Prisma.Decimal;
    },
    employeeName: string,
    concepts: Prisma.PayrollConceptResultCreateManyInput[],
    tx: PayrollTx,
    originType: AccountingMovementOriginType = AccountingMovementOriginType.PAYROLL_RUN,
    detailPrefix = 'Nomina',
  ) {
    const existingMovements = await tx.accountingMovement.findMany({
      where: { businessId, originType, originId: run.id },
    });

    const conceptCodes = Array.from(
      new Set([...concepts.map((concept) => concept.code), 'NET_PAY']),
    );

    const mappings = await tx.payrollAccountingMapping.findMany({
      where: {
        businessId,
        isActive: true,
        conceptCode: { in: conceptCodes },
      },
    });

    const movements: Prisma.AccountingMovementCreateManyInput[] = [];
    const missingMappings = new Set<string>();
    for (const concept of concepts) {
      if (this.decimal(concept.amount).equals(0)) continue;

      const conceptMappings = mappings.filter(
        (mapping) => mapping.conceptCode === concept.code,
      );
      if (!conceptMappings.length) {
        missingMappings.add(concept.code);
        continue;
      }

      let createdMovementForConcept = false;
      for (const mapping of conceptMappings) {
        if (
          mapping.side === PayrollAccountingSide.CREDIT &&
          EARNING_CODES_WITHOUT_CREDIT.has(concept.code)
        ) {
          continue;
        }

        const accountCode = mapping.accountCode.trim();
        if (accountCode.length !== 4 && accountCode.length !== 6) {
          missingMappings.add(concept.code);
          continue;
        }
        createdMovementForConcept = true;
        movements.push({
          businessId,
          pucCuentaCode: accountCode.length === 4 ? accountCode : undefined,
          pucSubcuentaId: accountCode.length === 6 ? accountCode : undefined,
          amount: this.money(this.decimal(concept.amount)),
          nature:
            mapping.side === PayrollAccountingSide.DEBIT
              ? MovementNature.DEBIT
              : MovementNature.CREDIT,
          date: this.periodAccountingDate(period.year, period.month),
          detail: this.payrollMovementDescription(
            'Nómina',
            period,
            employeeName,
          ),
          originType,
          originId: run.id,
          accountingRole: `${concept.code}_${mapping.side}`,
          metadata: {
            employeeId: run.employeeId,
            employeeName,
            payrollRunId: run.id,
            payrollPeriodId: run.payrollPeriodId,
            paymentCycle: period.paymentCycle ?? PayrollPaymentCycle.MONTHLY,
            installmentNumber:
              period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
                ? period.installmentNumber
                : null,
            accountingStage: 'ACCRUAL',
            accountingRole: `${concept.code}_${mapping.side}`,
          },
        });
      }
      if (!createdMovementForConcept) {
        missingMappings.add(concept.code);
      }
    }

    const netPay = this.decimal(run.netPay);
    const netPayMapping = mappings.find(
      (mapping) =>
        mapping.conceptCode === 'NET_PAY' &&
        mapping.side === PayrollAccountingSide.CREDIT,
    );

    if (netPay.gt(0) && !netPayMapping) {
      missingMappings.add('NET_PAY');
    }

    if (netPay.gt(0) && netPayMapping) {
      const accountCode = netPayMapping.accountCode.trim();
      if (accountCode.length === 4 || accountCode.length === 6) {
        movements.push({
          businessId,
          pucCuentaCode: accountCode.length === 4 ? accountCode : undefined,
          pucSubcuentaId: accountCode.length === 6 ? accountCode : undefined,
          amount: this.money(netPay),
          nature: MovementNature.CREDIT,
          date: this.periodAccountingDate(period.year, period.month),
          detail: this.payrollMovementDescription(
            'Nómina',
            period,
            employeeName,
          ),
          originType,
          originId: run.id,
          accountingRole: 'NET_PAY_CREDIT',
          metadata: {
            employeeId: run.employeeId,
            employeeName,
            payrollRunId: run.id,
            payrollPeriodId: run.payrollPeriodId,
            paymentCycle: period.paymentCycle ?? PayrollPaymentCycle.MONTHLY,
            installmentNumber:
              period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
                ? period.installmentNumber
                : null,
            accountingStage: 'ACCRUAL',
            accountingRole: 'NET_PAY_CREDIT',
          },
        });
      } else {
        missingMappings.add('NET_PAY');
      }
    }

    if (missingMappings.size) {
      const missingRoles = Array.from(missingMappings).sort();
      throw new BadRequestException({
        code: 'MISSING_PAYROLL_ACCOUNTING_MAPPINGS',
        message: `No hay cuentas contables configuradas para nomina: ${missingRoles.join(', ')}`,
        stage: 'ACCRUAL',
        missingMappings: missingRoles.map((role) => ({
          role,
          requiredSide:
            role === 'NET_PAY' ? PayrollAccountingSide.CREDIT : null,
          paymentMethod: null,
          reason: 'MISSING',
        })),
      });
    }

    const balanced = this.balanceAccountingMovementsForRounding(
      movements,
      'NET_PAY',
    );
    const totals = balanced.totals;

    if (!totals.debit.equals(totals.credit)) {
      throw new BadRequestException(
        `El asiento contable de nomina no esta balanceado. Debitos=${totals.debit.toFixed(2)} Creditos=${totals.credit.toFixed(2)}`,
      );
    }

    if (existingMovements.length) {
      const expectedByRole = new Map(
        movements.map((movement) => [movement.accountingRole, movement]),
      );
      const isConsistent =
        existingMovements.length === movements.length &&
        existingMovements.every((movement) => {
          const expected = expectedByRole.get(
            movement.accountingRole ??
              (movement.metadata as any)?.accountingRole,
          );
          return (
            !!expected &&
            movement.nature === expected.nature &&
            this.decimal(movement.amount).equals(
              this.decimal(expected.amount),
            ) &&
            movement.pucCuentaCode === expected.pucCuentaCode &&
            movement.pucSubcuentaId === expected.pucSubcuentaId
          );
        });
      if (!isConsistent) {
        throw new ConflictException('PAYROLL_ACCRUAL_ACCOUNTING_INCONSISTENT');
      }
      return;
    }

    if (movements.length) {
      await tx.accountingMovement.createMany({ data: movements });
    }
  }

  async previewEmployeePayroll(
    businessId: string,
    periodId: string,
    employeeId: string,
    dto: CalculatePayrollDto = {},
    periodOverride?: any,
    previousSolidarityInstallment?: SolidarityPreviousInstallment,
    monthlyOverviewPreview = false,
  ) {
    const period =
      periodOverride ?? (await this.getPeriodForBusiness(businessId, periodId));
    this.assertPeriodicPayrollEnabled(period);
    const employee = await this.assertEmployeeBelongsToBusiness(
      businessId,
      employeeId,
    );
    const bounds = this.periodBounds(period);
    const contract = await this.prisma.employeeContract.findFirst({
      where: {
        businessId, employeeId, isActive: true, paymentCycle: period.paymentCycle,
        startDate: { lt: bounds.to },
        OR: [{ endDate: null }, { endDate: { gte: bounds.from } }],
      },
      include: { arlRiskClass: true },
      orderBy: { startDate: 'desc' },
    });
    if (!contract) {
      throw new NotFoundException(
        'El empleado no tiene contrato activo para este periodo.',
      );
    }

    const params = await this.resolvePayrollParameters(
      businessId,
      this.payrollPeriodReferenceDate(period),
      this.prisma,
    );
    const workedDays =
      dto.workedDays ?? this.calculateEffectiveWorkedDays(contract, period);
    if (workedDays > params.maxWorkedDaysMonth) {
      throw new BadRequestException('workedDays exceeds maxWorkedDaysMonth');
    }

    const salaryMonthly = this.decimal(contract.salaryMonthly);
    const workedDaysDecimal = this.decimal(workedDays);
    const maxDays = this.decimal(params.maxWorkedDaysMonth);
    const salaryEarned = salaryMonthly.mul(workedDaysDecimal).div(maxDays);
    const qualifiesForTransport = salaryMonthly.lessThanOrEqualTo(
      params.smmlv.mul(params.transportLimitSmmlv),
    );
    const proportionalAllowance = qualifiesForTransport
      ? this.biweeklyFullAllowance(
          period,
          params.transportAllowance,
          workedDaysDecimal,
          maxDays,
        )
      : this.decimal(0);
    const transportAllowance = contract.isRemote
      ? this.decimal(0)
      : proportionalAllowance;
    const connectivityAllowance = contract.isRemote
      ? proportionalAllowance
      : this.decimal(0);
    const commissions = this.decimal(dto.commissions);
    const nonSalaryBonus = this.decimal(dto.nonSalaryBonus);
    const loanDeduction = this.decimal(dto.loanDeduction);
    const otherDeductions = this.decimal(dto.otherDeductions);
    this.assertNoLegacyOvertime(dto);
    const datedOvertime = await this.calculateDatedOvertime(
      businessId,
      period,
      employeeId,
      salaryMonthly,
      this.prisma,
    );
    const overtimeAmount = datedOvertime.amount;
    const overtimeHoursSnapshot = datedOvertime.snapshots;
    const legalSegments = await this.buildLegalSegments(
      businessId,
      period,
      this.prisma,
    );

    const grossIncome = salaryEarned
      .add(transportAllowance)
      .add(connectivityAllowance)
      .add(commissions)
      .add(nonSalaryBonus)
      .add(overtimeAmount);
    const ibcAmount = salaryEarned.add(commissions).add(overtimeAmount);
    const employeeHealth = ibcAmount.mul(params.healthEmployeeRate);
    const employeePension = ibcAmount.mul(params.pensionEmployeeRate);
    const solidarity = await this.calculateSolidarityFund({
      businessId,
      employeeId,
      contract,
      period,
      params,
      ibcAmount,
      commissions,
      overtimeAmount,
      tx: this.prisma,
      previousInstallment: previousSolidarityInstallment,
      monthlyOverviewPreview,
    });
    const solidarityFund = solidarity.amount;
    const withholdingTax = this.decimal(0);
    const totalEmployeeDeductions = employeeHealth
      .add(employeePension)
      .add(solidarityFund)
      .add(withholdingTax)
      .add(loanDeduction)
      .add(otherDeductions);
    const netPay = grossIncome.sub(totalEmployeeDeductions);

    const employeeCountForExemption = await this.getEmployeeCountForLaw1819(
      businessId,
      params,
      this.prisma,
    );
    const law1819Applies = this.qualifiesForLaw1819Exemption({
      contractApplyLaw1819: contract.applyLaw1819,
      salaryMonthly,
      params,
      employeeCountForExemption,
    });
    const salaryBelowLaw1819Threshold = this.salaryBelowLaw1819Threshold(
      salaryMonthly,
      params,
    );
    const employerHealth = law1819Applies
      ? this.decimal(0)
      : ibcAmount.mul(params.healthEmployerRate);
    const employerPension = ibcAmount.mul(params.pensionEmployerRate);
    const employerArl = ibcAmount.mul(contract.arlRiskClass?.rate ?? 0);
    const compensationFund = ibcAmount.mul(params.compensationFundRate);
    const sena = salaryBelowLaw1819Threshold
      ? this.decimal(0)
      : ibcAmount.mul(params.senaRate);
    const icbf = salaryBelowLaw1819Threshold
      ? this.decimal(0)
      : ibcAmount.mul(params.icbfRate);

    const benefitBaseWithTransport = salaryEarned
      .add(transportAllowance)
      .add(connectivityAllowance)
      .add(commissions)
      .add(overtimeAmount);
    const vacationBase = salaryEarned.add(commissions);
    const benefitProfile = this.monthlyBenefitProfile(params);
    const severance = benefitBaseWithTransport.mul(
      benefitProfile.severanceRate,
    );
    const monthlySeveranceInterestRate = benefitProfile.severanceInterestRate;
    const monthlySeveranceInterestProvision = severance.mul(
      monthlySeveranceInterestRate,
    );
    const severanceInterest = monthlySeveranceInterestProvision;
    const serviceBonus = benefitBaseWithTransport.mul(
      benefitProfile.serviceBonusRate,
    );
    const vacation = vacationBase.mul(benefitProfile.vacationRate);
    const totalEmployerContributions = employerHealth
      .add(employerPension)
      .add(employerArl);
    const totalParafiscals = compensationFund.add(sena).add(icbf);
    const totalBenefits = severance
      .add(severanceInterest)
      .add(serviceBonus)
      .add(vacation);
    const { realEmployerCost, breakdown: costBreakdown } =
      this.payrollCostBreakdown({
        totalAccrued: grossIncome,
        netPay,
        employeeDeductions: totalEmployeeDeductions,
        employerContributions: totalEmployerContributions,
        socialBenefits: totalBenefits,
        parafiscals: totalParafiscals,
        law1819Applied: law1819Applies,
        exemptEmployerHealthLaw1819: params.exemptEmployerHealthLaw1819,
      });

    return {
      id: `preview-${period.id}-${employee.id}`,
      businessId,
      payrollPeriodId: period.id,
      employeeId,
      contractId: contract.id,
      employee,
      contract,
      workedDays,
      baseSalary: this.money(salaryMonthly),
      salaryEarned: this.money(salaryEarned),
      transportAllowance: this.money(transportAllowance),
      connectivityAllowance: this.money(connectivityAllowance),
      commissions: this.money(commissions),
      nonSalaryBonus: this.money(nonSalaryBonus),
      overtimeAmount: this.money(overtimeAmount),
      grossIncome: this.money(grossIncome),
      ibcAmount: this.money(ibcAmount),
      employeeHealth: this.money(employeeHealth),
      employeePension: this.money(employeePension),
      solidarityFund: this.money(solidarityFund),
      withholdingTax: this.money(withholdingTax),
      loanDeduction: this.money(loanDeduction),
      otherDeductions: this.money(otherDeductions),
      totalEmployeeDeductions: this.money(totalEmployeeDeductions),
      netPay: this.money(netPay),
      employerHealth: this.money(employerHealth),
      employerPension: this.money(employerPension),
      employerArl: this.money(employerArl),
      compensationFund: this.money(compensationFund),
      sena: this.money(sena),
      icbf: this.money(icbf),
      severance: this.money(severance),
      severanceInterest: this.money(severanceInterest),
      serviceBonus: this.money(serviceBonus),
      serviceBonusPreview: this.money(serviceBonus.mul(6)),
      vacation: this.money(vacation),
      totalEmployerContributions: this.money(totalEmployerContributions),
      totalParafiscals: this.money(totalParafiscals),
      totalBenefits: this.money(totalBenefits),
      realEmployerCost: this.money(realEmployerCost),
      payments: [],
      adjustments: [],
      conceptResults: [],
      usedParameters: {
        ...this.parametersSnapshot(params),
        periodStart: this.periodBounds(period).from.toISOString(),
        periodEnd: this.periodBounds(period).to.toISOString(),
        legalSegments: legalSegments.map((segment) => ({
          legalCode: segment.params.legalCode,
          legalVersion: segment.params.legalVersion,
          from: segment.from.toISOString(),
          to: segment.to.toISOString(),
          weeklyHours: segment.params.weeklyHours.toString(),
          monthlyHours: segment.params.monthlyHours.toString(),
        })),
        events: overtimeHoursSnapshot,
        costFormula: costBreakdown.costFormula,
        costRoundingStrategy: costBreakdown.roundingStrategy,
        costBreakdown,
        benefitProfile: benefitProfile.benefitProfile,
        severanceFormulaApplied: benefitProfile.severanceFormula,
        severanceRateApplied: benefitProfile.severanceRate.toString(),
        serviceBonusFormulaApplied: benefitProfile.serviceBonusFormula,
        serviceBonusRateApplied: benefitProfile.serviceBonusRate.toString(),
        vacationFormulaApplied: benefitProfile.vacationFormula,
        vacationRateApplied: benefitProfile.vacationRate.toString(),
        severanceInterestFormula: benefitProfile.severanceInterestFormula,
        monthlySeveranceInterestRate: monthlySeveranceInterestRate.toString(),
        monthlySeveranceInterestProvision:
          monthlySeveranceInterestProvision.toString(),
        totalAccrued: costBreakdown.totalAccrued,
        netPay: costBreakdown.netPay,
        employeeDeductions: costBreakdown.employeeDeductions,
        employerContributions: costBreakdown.employerContributions,
        socialBenefits: costBreakdown.socialBenefits,
        parafiscals: costBreakdown.parafiscals,
        law1819Applied: law1819Applies,
        law1819EmployeeCountForExemption: employeeCountForExemption,
        overtimeHours: overtimeHoursSnapshot,
        overtimeAmount: this.money(overtimeAmount).toString(),
        ibcBasePolicy:
          'SALARY_EARNED_PLUS_COMMISSIONS_PLUS_OVERTIME_EXCLUDES_TRANSPORT_AND_NON_SALARY_BONUS',
        ibcBase: ibcAmount.toString(),
        solidarityThresholdBase: solidarity.thresholdBase.toString(),
        solidarityContributionBase: solidarity.contributionBase.toString(),
        solidarityMonthlyIbc: solidarity.monthlyIbc?.toString() ?? null,
        solidaritySalaryInSmmlv: solidarity.salaryInSmmlv.toString(),
        solidarityRate: solidarity.rate.toString(),
        solidarityMonthlyAmount: solidarity.monthlyAmount?.toString() ?? null,
        solidarityPreviousInstallmentAmount:
          solidarity.previousInstallmentAmount.toString(),
        solidarityBracket: solidarity.bracket
          ? {
              fromSmmlv: String(solidarity.bracket.fromSmmlv),
              toSmmlv:
                solidarity.bracket.toSmmlv == null
                  ? null
                  : String(solidarity.bracket.toSmmlv),
              rate: solidarity.rate.toString(),
            }
          : null,
        solidarityStatus: solidarity.status,
        solidarityPreviousInstallmentSource:
          solidarity.previousInstallmentSource ?? null,
        overtimeIncludedInIbc: true,
        overtimeIncludedInBenefits: true,
        overtimeIncludedInVacation: false,
        loanDeduction: this.money(loanDeduction).toString(),
        otherDeductions: this.money(otherDeductions).toString(),
        deductionsBreakdown: {
          loanDeduction: this.money(loanDeduction).toString(),
          otherDeductions: this.money(otherDeductions).toString(),
        },
        benefitBaseWithTransport: benefitBaseWithTransport.toString(),
        benefitBaseWithTransportPolicy:
          'DATAICO_MONTHLY_SEVERANCE_AND_SERVICE_BONUS_INCLUDE_TRANSPORT_CONNECTIVITY_COMMISSIONS_AND_OVERTIME',
        vacationBase: vacationBase.toString(),
        vacationBasePolicy:
          'DATAICO_MONTHLY_VACATION_EXCLUDES_TRANSPORT_CONNECTIVITY_AND_OVERTIME',
        exemptEmployerHealthLaw1819: params.exemptEmployerHealthLaw1819,
      },
      preview: true,
      warnings: [
        ...(period.status === PayrollPeriodStatus.POSTED ||
        period.status === PayrollPeriodStatus.CLOSED
          ? ['Vista previa, no modifica el periodo posteado.']
          : []),
        ...(solidarity.warning ? [solidarity.warning] : []),
      ],
    };
  }

  async previewPayroll(
    businessId: string,
    dto: PreviewPayrollDto,
    previousSolidarityByEmployee = new Map<
      string,
      SolidarityPreviousInstallment
    >(),
    options: PreviewPayrollOptions = {},
  ) {
    const isMonthly = dto.paymentCycle === PayrollPaymentCycle.MONTHLY;
    const installmentNumber = isMonthly ? 1 : dto.installmentNumber;
    if (
      (isMonthly && dto.installmentNumber !== null) ||
      (!isMonthly && ![1, 2].includes(installmentNumber ?? 0))
    ) {
      throw new BadRequestException(
        'MONTHLY exige installmentNumber null y BIWEEKLY exige installmentNumber 1 o 2.',
      );
    }
    // Dated events belong to the original period. An unsaved month still uses a virtual period.
    const existing = options.useExistingPeriodId
      ? await this.prisma.payrollPeriod.findFirst({
          where: {
            businessId,
            year: dto.year,
            month: dto.month,
            paymentCycle: dto.paymentCycle,
            installmentNumber,
          },
          select: { id: true },
        })
      : null;
    const period: any = {
      id:
        existing?.id ??
        `preview:${dto.year}:${dto.month}:${dto.paymentCycle}:${installmentNumber}`,
      businessId,
      year: dto.year,
      month: dto.month,
      paymentCycle: dto.paymentCycle,
      installmentNumber,
      status: PayrollPeriodStatus.OPEN,
    };
    const bounds = this.periodBounds(period);
    const employees = await this.prisma.employee.findMany({
      where: {
        businessId,
        isActive: true,
        contracts: {
          some: {
            isActive: true,
            paymentCycle: dto.paymentCycle,
            startDate: { lt: bounds.to },
            OR: [{ endDate: null }, { endDate: { gte: bounds.from } }],
          },
        },
      },
    });
    const runs = await Promise.all(
      employees.map((employee) =>
        this.previewEmployeePayroll(
          businessId,
          period.id,
          employee.id,
          {},
          period,
          previousSolidarityByEmployee.get(employee.id),
          options.usePreviewQ1History ?? false,
        ),
      ),
    );
    return {
      year: dto.year,
      month: dto.month,
      paymentCycle: dto.paymentCycle,
      installmentNumber: isMonthly ? null : installmentNumber,
      status: 'PREVIEW',
      runs,
      totals: {
        netPay: this.money(
          runs.reduce(
            (total, run: any) => total.add(this.decimal(run.netPay)),
            this.decimal(0),
          ),
        ),
        realEmployerCost: this.money(
          runs.reduce(
            (total, run: any) => total.add(this.decimal(run.realEmployerCost)),
            this.decimal(0),
          ),
        ),
      },
    };
  }

  async previewMonthlyOverview(
    businessId: string,
    dto: MonthlyPayrollOverviewDto,
  ) {
    const [monthly, firstHalf] = await Promise.all([
      this.previewPayroll(
        businessId,
        {
          ...dto,
          paymentCycle: PayrollPaymentCycle.MONTHLY,
          installmentNumber: null,
        },
        undefined,
        { useExistingPeriodId: true },
      ),
      this.previewPayroll(
        businessId,
        {
          ...dto,
          paymentCycle: PayrollPaymentCycle.BIWEEKLY,
          installmentNumber: 1,
        },
        undefined,
        { useExistingPeriodId: true },
      ),
    ]);
    const q1History = new Map<string, SolidarityPreviousInstallment>(
      firstHalf.runs.map((run: any) => [
        run.employeeId,
        {
          ibcAmount: this.decimal(run.ibcAmount),
          solidarityFund: this.decimal(run.solidarityFund),
          source: 'PREVIEW_Q1' as const,
        },
      ]),
    );
    const secondHalf = await this.previewPayroll(
      businessId,
      {
        ...dto,
        paymentCycle: PayrollPaymentCycle.BIWEEKLY,
        installmentNumber: 2,
      },
      q1History,
      { usePreviewQ1History: true, useExistingPeriodId: true },
    );
    const key = (run: { employeeId: string; contractId: string }) =>
      `${run.employeeId}:${run.contractId}`;
    const firstByContract = new Map(
      firstHalf.runs.map((run) => [key(run), run]),
    );
    const secondByContract = new Map(
      secondHalf.runs.map((run) => [key(run), run]),
    );
    const keys = new Set([
      ...firstByContract.keys(),
      ...secondByContract.keys(),
    ]);
    const monetaryFields = [
      'salaryEarned',
      'grossIncome',
      'transportAllowance',
      'connectivityAllowance',
      'commissions',
      'overtimeAmount',
      'employeeHealth',
      'employeePension',
      'solidarityFund',
      'withholdingTax',
      'totalEmployeeDeductions',
      'employerHealth',
      'employerPension',
      'employerArl',
      'compensationFund',
      'sena',
      'icbf',
      'severance',
      'severanceInterest',
      'serviceBonus',
      'vacation',
      'totalBenefits',
      'netPay',
      'realEmployerCost',
    ];
    const biweeklyRuns = [...keys].map((contractKey) => {
      const first = firstByContract.get(contractKey);
      const second = secondByContract.get(contractKey);
      const consolidated: any = {
        ...(first ?? second),
        id: `preview:${contractKey}:monthly-overview`,
        preview: true,
        contractPaymentCycle: PayrollPaymentCycle.BIWEEKLY,
        q1Applicable: Boolean(first),
        installments: [
          { installmentNumber: 1, netPay: first?.netPay ?? '0' },
          { installmentNumber: 2, netPay: second?.netPay ?? '0' },
        ],
        estimatedSegments: [
          ...(first
            ? [
                {
                  slot: 'Q1',
                  netPay: first.netPay,
                  realEmployerCost: first.realEmployerCost,
                },
              ]
            : []),
          ...(second
            ? [
                {
                  slot: 'Q2',
                  netPay: second.netPay,
                  realEmployerCost: second.realEmployerCost,
                },
              ]
            : []),
        ],
      };
      if (first && second) {
        for (const field of monetaryFields) {
          consolidated[field] = this.money(
            this.decimal(first[field]).add(this.decimal(second[field])),
          ).toString();
        }
      }
      return consolidated;
    });
    const runs = [
      ...monthly.runs.map((run: any) => ({
        ...run,
        id: `preview:${run.employeeId}:monthly-overview`,
        preview: true,
        contractPaymentCycle: PayrollPaymentCycle.MONTHLY,
        installments: [],
      })),
      ...biweeklyRuns,
    ];
    return {
      year: dto.year,
      month: dto.month,
      status: 'PREVIEW',
      runs,
      totals: {
        netPay: this.money(
          runs.reduce(
            (total: Prisma.Decimal, run: any) =>
              total.add(this.decimal(run.netPay)),
            this.decimal(0),
          ),
        ).toString(),
        realEmployerCost: this.money(
          runs.reduce(
            (total: Prisma.Decimal, run: any) =>
              total.add(this.decimal(run.realEmployerCost)),
            this.decimal(0),
          ),
        ).toString(),
      },
    };
  }

  async confirmPayrollPayment(
    businessId: string,
    dto: ConfirmPayrollPaymentDto,
  ) {
    // Payment is deliberately separate from calculation and accrual. It must
    // never prepare or publish a period as a side effect.
    await this.resolvePayrollAccountingMappings(
      businessId,
      this.paymentMappingRequirements(dto.paymentMethod as PaymentMethod),
      'PAYMENT',
    );
    const isMonthly = dto.paymentCycle === PayrollPaymentCycle.MONTHLY;
    const period = await this.prisma.payrollPeriod.findUnique({
      where: {
        businessId_year_month_paymentCycle_installmentNumber: {
          businessId,
          year: dto.year,
          month: dto.month,
          paymentCycle: dto.paymentCycle,
          installmentNumber: isMonthly ? 1 : dto.installmentNumber,
        },
      },
    });
    if (!period) {
      throw new BadRequestException(
        'Primero debes calcular y confirmar la liquidación de nómina.',
      );
    }
    if (period.status !== PayrollPeriodStatus.POSTED) {
      throw new BadRequestException(
        period.status === PayrollPeriodStatus.CALCULATED
          ? 'Primero debes confirmar la liquidación de nómina.'
          : 'La nómina debe estar liquidada y contabilizada antes de pagar.',
      );
    }
    const runs = await this.prisma.payrollRun.findMany({
      where: {
        businessId,
        payrollPeriodId: period.id,
        employeeId: { in: dto.employeeIds },
      },
      select: { id: true },
    });
    const payrollRunIds = runs.map((run) => run.id);
    if (!payrollRunIds.length)
      throw new BadRequestException('No applicable employees selected');
    return this.createPayrollPaymentBatch(
      businessId,
      period.id,
      {
        payrollRunIds,
        paymentMethod: dto.paymentMethod,
        paidAt: this.operationalPaymentDate().toISOString().slice(0, 10),
        idempotencyKey: dto.idempotencyKey,
      },
    );
  }

  async calculateEmployeePayroll(
    businessId: string,
    periodId: string,
    employeeId: string,
    dto: CalculatePayrollDto = {},
    options: {
      allowPostedPeriod?: boolean;
      createOnlyIfMissing?: boolean;
      skipPeriodStatusUpdate?: boolean;
      postAccountingOriginType?: AccountingMovementOriginType;
      accountingDetailPrefix?: string;
      complementaryReason?: string;
    } = {},
  ) {
    return this.prisma.$transaction(async (tx) => {
      if (options.createOnlyIfMissing) {
        await tx.$queryRaw`SELECT id FROM "PayrollPeriod" WHERE id = ${periodId} AND "businessId" = ${businessId} FOR UPDATE`;
      }

      const period = await this.getPeriodForBusiness(businessId, periodId, tx);
      this.assertPeriodicPayrollEnabled(period);
      if (!options.allowPostedPeriod) {
        await this.assertPeriodIsEditable(period.id, tx);
      }
      const paidPayments = await tx.payrollPayment.count({
        where: {
          status: PayrollPaymentStatus.PAID,
          payrollRun: {
            payrollPeriodId: period.id,
            employeeId,
          },
        },
      });
      if (paidPayments > 0) {
        throw new ConflictException(
          'La nómina tiene pagos realizados y no puede recalcularse.',
        );
      }
      const employee = await this.assertEmployeeBelongsToBusiness(
        businessId,
        employeeId,
        tx,
      );
      if (options.createOnlyIfMissing) {
        const existingRun = await tx.payrollRun.findUnique({
          where: {
            payrollPeriodId_employeeId: {
              payrollPeriodId: period.id,
              employeeId,
            },
          },
          select: { id: true },
        });
        if (existingRun) {
          throw new ConflictException(
            'Este empleado ya tiene nomina liquidada en este periodo.',
          );
        }
      }
      const bounds = this.periodBounds(period);
      if (employee.isActive === false) {
        throw new BadRequestException('El empleado está archivado y no admite nuevos cálculos.');
      }
      const contract = await tx.employeeContract.findFirst({
        where: {
          businessId, employeeId, isActive: true, paymentCycle: period.paymentCycle,
          startDate: { lt: bounds.to },
          OR: [{ endDate: null }, { endDate: { gte: bounds.from } }],
        },
        include: { arlRiskClass: true },
        orderBy: { startDate: 'desc' },
      });
      if (!contract) {
        throw new NotFoundException(
          'El empleado no tiene contrato activo para este periodo.',
        );
      }

      const params = await this.resolvePayrollParameters(
        businessId,
        this.payrollPeriodReferenceDate(period),
        tx,
      );
      const workedDays =
        dto.workedDays ?? this.calculateEffectiveWorkedDays(contract, period);
      if (workedDays > params.maxWorkedDaysMonth) {
        throw new BadRequestException('workedDays exceeds maxWorkedDaysMonth');
      }

      const salaryMonthly = this.decimal(contract.salaryMonthly);
      const workedDaysDecimal = this.decimal(workedDays);
      const maxDays = this.decimal(params.maxWorkedDaysMonth);
      const salaryEarned = salaryMonthly.mul(workedDaysDecimal).div(maxDays);
      const qualifiesForTransport = salaryMonthly.lessThanOrEqualTo(
        params.smmlv.mul(params.transportLimitSmmlv),
      );
      const proportionalAllowance = qualifiesForTransport
        ? this.biweeklyFullAllowance(
            period,
            params.transportAllowance,
            workedDaysDecimal,
            maxDays,
          )
        : this.decimal(0);
      const transportAllowance = contract.isRemote
        ? this.decimal(0)
        : proportionalAllowance;
      const connectivityAllowance = contract.isRemote
        ? proportionalAllowance
        : this.decimal(0);
      const commissions = this.decimal(dto.commissions);
      const nonSalaryBonus = this.decimal(dto.nonSalaryBonus);
      const loanDeduction = this.decimal(dto.loanDeduction);
      const otherDeductions = this.decimal(dto.otherDeductions);
      this.assertNoLegacyOvertime(dto);
      const datedOvertime = await this.calculateDatedOvertime(
        businessId,
        period,
        employeeId,
        salaryMonthly,
        tx,
      );
      const overtimeAmount = datedOvertime.amount;
      const overtimeHoursSnapshot = datedOvertime.snapshots;
      const overtimeAdjustments = datedOvertime.adjustments;
      const legalSegments = await this.buildLegalSegments(
        businessId,
        period,
        tx,
      );
      const hourlyRate = salaryMonthly.div(params.monthlyHours);

      const grossIncome = salaryEarned
        .add(transportAllowance)
        .add(connectivityAllowance)
        .add(commissions)
        .add(nonSalaryBonus)
        .add(overtimeAmount);
      const ibcAmount = salaryEarned.add(commissions).add(overtimeAmount);
      const employeeHealth = ibcAmount.mul(params.healthEmployeeRate);
      const employeePension = ibcAmount.mul(params.pensionEmployeeRate);
      const solidarity = await this.calculateSolidarityFund({
        businessId,
        employeeId,
        contract,
        period,
        params,
        ibcAmount,
        commissions,
        overtimeAmount,
        tx,
      });
      const solidarityFund = solidarity.amount;
      const withholdingTax = this.decimal(0);
      const totalEmployeeDeductions = employeeHealth
        .add(employeePension)
        .add(solidarityFund)
        .add(withholdingTax)
        .add(loanDeduction)
        .add(otherDeductions);
      const netPay = grossIncome.sub(totalEmployeeDeductions);

      const employeeCountForExemption = await this.getEmployeeCountForLaw1819(
        businessId,
        params,
        tx,
      );
      const law1819Applies = this.qualifiesForLaw1819Exemption({
        contractApplyLaw1819: contract.applyLaw1819,
        salaryMonthly,
        params,
        employeeCountForExemption,
      });
      const salaryBelowLaw1819Threshold = this.salaryBelowLaw1819Threshold(
        salaryMonthly,
        params,
      );
      const employerHealth = law1819Applies
        ? this.decimal(0)
        : ibcAmount.mul(params.healthEmployerRate);
      const employerPension = ibcAmount.mul(params.pensionEmployerRate);
      const employerArl = ibcAmount.mul(contract.arlRiskClass?.rate ?? 0);
      const compensationFund = ibcAmount.mul(params.compensationFundRate);
      const sena = salaryBelowLaw1819Threshold
        ? this.decimal(0)
        : ibcAmount.mul(params.senaRate);
      const icbf = salaryBelowLaw1819Threshold
        ? this.decimal(0)
        : ibcAmount.mul(params.icbfRate);

      const benefitBaseWithTransport = salaryEarned
        .add(transportAllowance)
        .add(connectivityAllowance)
        .add(commissions)
        .add(overtimeAmount);
      const vacationBase = salaryEarned.add(commissions);
      const benefitProfile = this.monthlyBenefitProfile(params);
      const severance = benefitBaseWithTransport.mul(
        benefitProfile.severanceRate,
      );
      const monthlySeveranceInterestRate = benefitProfile.severanceInterestRate;
      const monthlySeveranceInterestProvision = severance.mul(
        monthlySeveranceInterestRate,
      );
      const severanceInterest = monthlySeveranceInterestProvision;
      const serviceBonus = benefitBaseWithTransport.mul(
        benefitProfile.serviceBonusRate,
      );
      const vacation = vacationBase.mul(benefitProfile.vacationRate);
      const totalEmployerContributions = employerHealth
        .add(employerPension)
        .add(employerArl);
      const totalParafiscals = compensationFund.add(sena).add(icbf);
      const totalBenefits = severance
        .add(severanceInterest)
        .add(serviceBonus)
        .add(vacation);
      const { realEmployerCost, breakdown: costBreakdown } =
        this.payrollCostBreakdown({
          totalAccrued: grossIncome,
          netPay,
          employeeDeductions: totalEmployeeDeductions,
          employerContributions: totalEmployerContributions,
          socialBenefits: totalBenefits,
          parafiscals: totalParafiscals,
          law1819Applied: law1819Applies,
          exemptEmployerHealthLaw1819: params.exemptEmployerHealthLaw1819,
        });

      const runData = {
        businessId,
        payrollPeriodId: period.id,
        employeeId,
        contractId: contract.id,
        workedDays,
        baseSalary: this.money(salaryMonthly),
        salaryEarned: this.money(salaryEarned),
        transportAllowance: this.money(transportAllowance),
        connectivityAllowance: this.money(connectivityAllowance),
        commissions: this.money(commissions),
        nonSalaryBonus: this.money(nonSalaryBonus),
        overtimeAmount: this.money(overtimeAmount),
        grossIncome: this.money(grossIncome),
        ibcAmount: this.money(ibcAmount),
        employeeHealth: this.money(employeeHealth),
        employeePension: this.money(employeePension),
        solidarityFund: this.money(solidarityFund),
        withholdingTax: this.money(withholdingTax),
        otherDeductions: this.money(otherDeductions),
        totalEmployeeDeductions: this.money(totalEmployeeDeductions),
        netPay: this.money(netPay),
        employerHealth: this.money(employerHealth),
        employerPension: this.money(employerPension),
        employerArl: this.money(employerArl),
        compensationFund: this.money(compensationFund),
        sena: this.money(sena),
        icbf: this.money(icbf),
        severance: this.money(severance),
        severanceInterest: this.money(severanceInterest),
        serviceBonus: this.money(serviceBonus),
        vacation: this.money(vacation),
        totalEmployerContributions: this.money(totalEmployerContributions),
        totalParafiscals: this.money(totalParafiscals),
        totalBenefits: this.money(totalBenefits),
        realEmployerCost: this.money(realEmployerCost),
        usedParameters: {
          ...this.parametersSnapshot(params),
          periodStart: this.periodBounds(period).from.toISOString(),
          periodEnd: this.periodBounds(period).to.toISOString(),
          legalSegments: legalSegments.map((segment) => ({
            legalCode: segment.params.legalCode,
            legalVersion: segment.params.legalVersion,
            from: segment.from.toISOString(),
            to: segment.to.toISOString(),
            weeklyHours: segment.params.weeklyHours.toString(),
            monthlyHours: segment.params.monthlyHours.toString(),
          })),
          events: overtimeHoursSnapshot,
          ...(options.postAccountingOriginType ===
          ('PAYROLL_COMPLEMENTARY_RUN' as AccountingMovementOriginType)
            ? {
                isComplementary: true,
                complementaryReason:
                  options.complementaryReason ??
                  'Empleado cargado después de liquidar período',
                originalPeriodStatus: period.status,
              }
            : {}),
          employeeSnapshot: {
            id: employee.id,
            firstName: employee.firstName,
            lastName: employee.lastName,
            documentType: employee.documentType,
            documentNumber: employee.documentNumber,
            position: employee.position,
          },
          contractSnapshot: {
            id: contract.id,
            contractType: contract.contractType,
            salaryMonthly: contract.salaryMonthly.toString(),
            startDate: contract.startDate.toISOString(),
            endDate: contract.endDate?.toISOString() ?? null,
            paymentCycle: contract.paymentCycle,
            installmentsCount: contract.installmentsCount,
            arlRiskClassId: contract.arlRiskClassId,
            arlRate: String(contract.arlRiskClass?.rate ?? 0),
            applyLaw1819: contract.applyLaw1819,
            isRemote: contract.isRemote,
          },
          hourlyRate: hourlyRate.toString(),
          law1819Applies,
          law1819Applied: law1819Applies,
          exemptEmployerHealthLaw1819: params.exemptEmployerHealthLaw1819,
          arlRate: String(contract.arlRiskClass?.rate ?? 0),
          costFormula: costBreakdown.costFormula,
          costRoundingStrategy: costBreakdown.roundingStrategy,
          costBreakdown,
          benefitProfile: benefitProfile.benefitProfile,
          severanceFormulaApplied: benefitProfile.severanceFormula,
          severanceRateApplied: benefitProfile.severanceRate.toString(),
          serviceBonusFormulaApplied: benefitProfile.serviceBonusFormula,
          serviceBonusRateApplied: benefitProfile.serviceBonusRate.toString(),
          serviceBonusPreview: this.money(serviceBonus.mul(6)).toString(),
          serviceBonusProjected: this.money(serviceBonus.mul(6)).toString(),
          overtimeHours: overtimeHoursSnapshot,
          overtimeAmount: this.money(overtimeAmount).toString(),
          ibcBasePolicy:
            'SALARY_EARNED_PLUS_COMMISSIONS_PLUS_OVERTIME_EXCLUDES_TRANSPORT_AND_NON_SALARY_BONUS',
          ibcBase: ibcAmount.toString(),
          solidarityThresholdBase: solidarity.thresholdBase.toString(),
          solidarityContributionBase: solidarity.contributionBase.toString(),
          solidarityMonthlyIbc: solidarity.monthlyIbc?.toString() ?? null,
          solidaritySalaryInSmmlv: solidarity.salaryInSmmlv.toString(),
          solidarityRate: solidarity.rate.toString(),
          solidarityMonthlyAmount: solidarity.monthlyAmount?.toString() ?? null,
          solidarityPreviousInstallmentAmount:
            solidarity.previousInstallmentAmount.toString(),
          solidarityBracket: solidarity.bracket
            ? {
                fromSmmlv: String(solidarity.bracket.fromSmmlv),
                toSmmlv:
                  solidarity.bracket.toSmmlv == null
                    ? null
                    : String(solidarity.bracket.toSmmlv),
                rate: solidarity.rate.toString(),
              }
            : null,
          solidarityStatus: solidarity.status,
          solidarityPreviousInstallmentSource:
            solidarity.previousInstallmentSource ?? null,
          overtimeIncludedInIbc: true,
          overtimeIncludedInBenefits: true,
          overtimeIncludedInVacation: false,
          loanDeduction: this.money(loanDeduction).toString(),
          otherDeductions: this.money(otherDeductions).toString(),
          deductionsBreakdown: {
            loanDeduction: this.money(loanDeduction).toString(),
            otherDeductions: this.money(otherDeductions).toString(),
          },
          vacationFormulaApplied: benefitProfile.vacationFormula,
          vacationRateApplied: benefitProfile.vacationRate.toString(),
          severanceInterestFormula: benefitProfile.severanceInterestFormula,
          monthlySeveranceInterestProvision:
            monthlySeveranceInterestProvision.toString(),
          totalAccrued: costBreakdown.totalAccrued,
          netPay: costBreakdown.netPay,
          employeeDeductions: costBreakdown.employeeDeductions,
          employerContributions: costBreakdown.employerContributions,
          socialBenefits: costBreakdown.socialBenefits,
          parafiscals: costBreakdown.parafiscals,
          law1819EmployeeCountForExemption: employeeCountForExemption,
          benefitBaseWithTransport: benefitBaseWithTransport.toString(),
          benefitBaseWithTransportPolicy:
            'DATAICO_MONTHLY_SEVERANCE_AND_SERVICE_BONUS_INCLUDE_TRANSPORT_CONNECTIVITY_COMMISSIONS_AND_OVERTIME',
          vacationBase: vacationBase.toString(),
          vacationBasePolicy:
            'DATAICO_MONTHLY_VACATION_EXCLUDES_TRANSPORT_CONNECTIVITY_AND_OVERTIME',
          monthlySeveranceInterestRate: monthlySeveranceInterestRate.toString(),
          monthlySeveranceInterestPolicy:
            'MONTHLY_SEVERANCE_X_SEVERANCE_INTEREST_RATE',
        },
        calculatedAt: new Date(),
      };

      const run = options.createOnlyIfMissing
        ? await tx.payrollRun.create({ data: runData })
        : await tx.payrollRun.upsert({
            where: {
              payrollPeriodId_employeeId: {
                payrollPeriodId: period.id,
                employeeId,
              },
            },
            create: runData,
            update: runData,
          });

      await tx.payrollConceptResult.deleteMany({
        where: { payrollRunId: run.id },
      });
      await tx.payrollAdjustment.deleteMany({
        where: { payrollRunId: run.id },
      });
      await tx.accountingMovement.deleteMany({
        where: {
          businessId,
          originType:
            options.postAccountingOriginType ??
            AccountingMovementOriginType.PAYROLL_RUN,
          originId: run.id,
        },
      });

      if (overtimeAdjustments.length) {
        await tx.payrollAdjustment.createMany({
          data: overtimeAdjustments.map((item) => ({
            ...item,
            payrollRunId: run.id,
          })),
        });
        await tx.payrollEvent.updateMany({
          where: { id: { in: datedOvertime.events.map((event) => event.id) } },
          data: { status: PayrollEventStatus.APPLIED, payrollRunId: run.id },
        });
      }

      if (loanDeduction.gt(0)) {
        await tx.payrollAdjustment.createMany({
          data: [
            {
              payrollRunId: run.id,
              type: PayrollAdjustmentType.LOAN_DEDUCTION,
              amount: this.money(loanDeduction),
              description: 'Prestamos',
            },
          ],
        });
      }

      const concepts = [
        this.concept(
          'SALARY',
          'Salary',
          PayrollConceptCategory.EARNING,
          salaryEarned,
          { quantity: workedDays, baseAmount: salaryMonthly },
        ),
        this.concept(
          'TRANSPORT_ALLOWANCE',
          'Transport allowance',
          PayrollConceptCategory.EARNING,
          transportAllowance,
        ),
        this.concept(
          'CONNECTIVITY_ALLOWANCE',
          'Connectivity allowance',
          PayrollConceptCategory.EARNING,
          connectivityAllowance,
        ),
        this.concept(
          'COMMISSIONS',
          'Commissions',
          PayrollConceptCategory.EARNING,
          commissions,
        ),
        this.concept(
          'NON_SALARY_BONUS',
          'Non salary bonus',
          PayrollConceptCategory.EARNING,
          nonSalaryBonus,
        ),
        this.concept(
          'OVERTIME_TOTAL',
          'Overtime total',
          PayrollConceptCategory.EARNING,
          overtimeAmount,
        ),
        this.concept(
          'EMPLOYEE_HEALTH',
          'Employee health',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          employeeHealth,
          { baseAmount: ibcAmount, rate: params.healthEmployeeRate },
        ),
        this.concept(
          'EMPLOYEE_PENSION',
          'Employee pension',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          employeePension,
          { baseAmount: ibcAmount, rate: params.pensionEmployeeRate },
        ),
        this.concept(
          'SOLIDARITY_FUND',
          'Solidarity fund',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          solidarityFund,
          {
            baseAmount: ibcAmount,
            rate: solidarity.rate,
            metadata: {
              thresholdBase: solidarity.thresholdBase.toString(),
              contributionBase: solidarity.contributionBase.toString(),
              monthlyIbc: solidarity.monthlyIbc?.toString() ?? null,
              monthlyAmount: solidarity.monthlyAmount?.toString() ?? null,
              previousInstallmentAmount:
                solidarity.previousInstallmentAmount.toString(),
              status: solidarity.status,
              previousInstallmentSource:
                solidarity.previousInstallmentSource ?? null,
            },
          },
        ),
        this.concept(
          'WITHHOLDING_TAX',
          'Withholding tax',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          withholdingTax,
        ),
        this.concept(
          'LOAN_DEDUCTION',
          'Loan deduction',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          loanDeduction,
        ),
        this.concept(
          'OTHER_DEDUCTIONS',
          'Other deductions',
          PayrollConceptCategory.EMPLOYEE_DEDUCTION,
          otherDeductions,
        ),
        this.concept(
          'EMPLOYER_HEALTH',
          'Employer health',
          PayrollConceptCategory.EMPLOYER_CONTRIBUTION,
          employerHealth,
          { baseAmount: ibcAmount, rate: params.healthEmployerRate },
        ),
        this.concept(
          'EMPLOYER_PENSION',
          'Employer pension',
          PayrollConceptCategory.EMPLOYER_CONTRIBUTION,
          employerPension,
          { baseAmount: ibcAmount, rate: params.pensionEmployerRate },
        ),
        this.concept(
          'EMPLOYER_ARL',
          'Employer ARL',
          PayrollConceptCategory.EMPLOYER_CONTRIBUTION,
          employerArl,
          { baseAmount: ibcAmount, rate: contract.arlRiskClass?.rate },
        ),
        this.concept(
          'COMPENSATION_FUND',
          'Compensation fund',
          PayrollConceptCategory.PARAFISCAL,
          compensationFund,
          { baseAmount: ibcAmount, rate: params.compensationFundRate },
        ),
        this.concept('SENA', 'SENA', PayrollConceptCategory.PARAFISCAL, sena, {
          baseAmount: ibcAmount,
          rate: params.senaRate,
        }),
        this.concept('ICBF', 'ICBF', PayrollConceptCategory.PARAFISCAL, icbf, {
          baseAmount: ibcAmount,
          rate: params.icbfRate,
        }),
        this.concept(
          'SEVERANCE',
          'Severance',
          PayrollConceptCategory.BENEFIT_PROVISION,
          severance,
          {
            baseAmount: benefitBaseWithTransport,
            rate: benefitProfile.severanceRate,
          },
        ),
        this.concept(
          'SEVERANCE_INTEREST',
          'Severance interest',
          PayrollConceptCategory.BENEFIT_PROVISION,
          severanceInterest,
          { baseAmount: severance, rate: monthlySeveranceInterestRate },
        ),
        this.concept(
          'SERVICE_BONUS',
          'Service bonus',
          PayrollConceptCategory.BENEFIT_PROVISION,
          serviceBonus,
          {
            baseAmount: benefitBaseWithTransport,
            rate: benefitProfile.serviceBonusRate,
          },
        ),
        this.concept(
          'VACATION',
          'Vacation',
          PayrollConceptCategory.BENEFIT_PROVISION,
          vacation,
          { baseAmount: vacationBase, rate: benefitProfile.vacationRate },
        ),
      ].map((concept) => ({ ...concept, payrollRunId: run.id }));

      await tx.payrollConceptResult.createMany({ data: concepts });
      await this.ensurePayrollRunPayments(
        {
          id: run.id,
          businessId,
          employeeId,
          contractId: contract.id,
          netPay: run.netPay,
          period: {
            paymentCycle: period.paymentCycle,
            installmentNumber: period.installmentNumber,
          },
        },
        tx,
      );
      if (options.postAccountingOriginType) {
        await this.ensureDefaultPayrollAccountingMappingsForBusiness(
          businessId,
          tx,
        );
        await this.recreateAccountingMovements(
          businessId,
          period,
          run,
          `${employee.firstName} ${employee.lastName}`,
          concepts,
          tx,
          options.postAccountingOriginType,
          options.accountingDetailPrefix ?? 'Nomina',
        );
      }

      if (!options.skipPeriodStatusUpdate) {
        await tx.payrollPeriod.update({
          where: { id: period.id },
          data: {
            status: PayrollPeriodStatus.CALCULATED,
            calculatedAt: new Date(),
          },
        });
      }

      const persistedRun = await tx.payrollRun.findUnique({
        where: { id: run.id },
        include: {
          employee: true,
          contract: true,
          adjustments: true,
          conceptResults: true,
          payments: true,
        },
      });
      return this.withPayrollRunComputedFields(persistedRun);
    });
  }

  async calculatePeriodPayroll(businessId: string, periodId: string) {
    const period = await this.getPeriodForBusiness(businessId, periodId);
    this.assertPeriodicPayrollEnabled(period);
    await this.assertPeriodIsEditable(period.id);
    const bounds = this.periodBounds(period);
    const employees = await this.prisma.employee.findMany({
      where: { businessId, isActive: true },
      orderBy: { createdAt: 'desc' },
    });

    let calculatedRuns = 0;
    const skippedEmployees: { employeeId: string; reason: string }[] = [];

    for (const employee of employees) {
      const activeContract = await this.prisma.employeeContract.findFirst({
        where: {
          businessId,
          employeeId: employee.id,
          isActive: true,
          paymentCycle: period.paymentCycle,
          startDate: { lt: bounds.to },
          OR: [{ endDate: null }, { endDate: { gte: bounds.from } }],
        },
      });
      if (!activeContract) {
        skippedEmployees.push({
          employeeId: employee.id,
          reason: 'Active contract not found',
        });
        continue;
      }
      await this.calculateEmployeePayroll(
        businessId,
        periodId,
        employee.id,
        {},
      );
      calculatedRuns += 1;
    }

    return {
      totalEmployees: employees.length,
      calculatedRuns,
      skippedEmployees,
    };
  }

  async liquidatePeriodPayroll(businessId: string, periodId: string) {
    const period = await this.getPeriodForBusiness(businessId, periodId);
    if (
      period.status === PayrollPeriodStatus.POSTED ||
      period.status === PayrollPeriodStatus.CLOSED
    ) {
      throw new ConflictException(
        'La nomina de este periodo ya fue liquidada.',
      );
    }
    if (period.status !== PayrollPeriodStatus.CALCULATED) {
      throw new BadRequestException(
        'Primero debes calcular la nómina antes de confirmar la liquidación.',
      );
    }

    const postedPeriod = await this.updatePayrollPeriodStatus(
      businessId,
      periodId,
      { status: PayrollPeriodStatus.POSTED },
    );
    const runs = await this.listPayrollRuns(businessId, periodId);

    return {
      period: postedPeriod,
      runs,
    };
  }

  async createComplementaryPayrollRun(
    businessId: string,
    periodId: string,
    employeeId: string,
    dto: CreateComplementaryPayrollRunDto = {},
  ) {
    const period = await this.getPeriodForBusiness(businessId, periodId);
    if (
      period.status !== PayrollPeriodStatus.POSTED &&
      period.status !== PayrollPeriodStatus.CLOSED
    ) {
      throw new BadRequestException(
        'La complementaria solo aplica a periodos ya liquidados.',
      );
    }

    const existingRun = await this.prisma.payrollRun.findUnique({
      where: {
        payrollPeriodId_employeeId: {
          payrollPeriodId: periodId,
          employeeId,
        },
      },
      select: { id: true },
    });
    if (existingRun) {
      throw new ConflictException(
        'Este empleado ya tiene nomina liquidada en este periodo.',
      );
    }

    return this.calculateEmployeePayroll(
      businessId,
      periodId,
      employeeId,
      {},
      {
        allowPostedPeriod: true,
        createOnlyIfMissing: true,
        skipPeriodStatusUpdate: true,
        postAccountingOriginType:
          'PAYROLL_COMPLEMENTARY_RUN' as AccountingMovementOriginType,
        accountingDetailPrefix: 'Nomina complementaria',
        complementaryReason:
          dto.reason ?? 'Empleado cargado después de liquidar período',
      },
    );
  }

  async getPayrollRun(businessId: string, runId: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, businessId },
      include: {
        employee: true,
        contract: true,
        adjustments: true,
        conceptResults: true,
        payments: true,
      },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    return this.withPayrollRunComputedFields(run);
  }

  async listPayrollRuns(businessId: string, periodId: string) {
    await this.getPeriodForBusiness(businessId, periodId);
    const runs = await this.prisma.payrollRun.findMany({
      where: { businessId, payrollPeriodId: periodId },
      orderBy: { calculatedAt: 'desc' },
      include: {
        employee: true,
        contract: true,
        adjustments: true,
        conceptResults: true,
        payments: true,
      },
    });
    return runs.map((run) => this.withPayrollRunComputedFields(run));
  }

  async listPayrollRunPayments(businessId: string, runId: string) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, businessId },
      include: { period: true },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    await this.ensurePayrollRunPayments(run);
    return this.prisma.payrollPayment.findMany({
      where: { businessId, payrollRunId: runId },
      orderBy: [{ installmentNumber: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createPayrollRunPayment(
    businessId: string,
    runId: string,
    dto: CreatePayrollPaymentDto,
  ) {
    const run = await this.prisma.payrollRun.findFirst({
      where: { id: runId, businessId },
      include: { contract: true },
    });
    if (!run) throw new NotFoundException('Payroll run not found');
    const amount = dto.amount === undefined ? run.netPay : dto.amount;
    if (this.decimal(amount).lessThanOrEqualTo(0)) {
      throw new BadRequestException('amount must be greater than 0');
    }

    return this.prisma.payrollPayment.create({
      data: {
        businessId,
        payrollRunId: run.id,
        employeeId: run.employeeId,
        contractId: run.contractId,
        installmentNumber: dto.installmentNumber ?? null,
        paymentCycle: run.contract.paymentCycle,
        type: dto.type ?? PayrollPaymentType.ADJUSTMENT,
        status: dto.paidAt
          ? PayrollPaymentStatus.PAID
          : PayrollPaymentStatus.PENDING,
        amount,
        paidAt: dto.paidAt ? this.parseDate(dto.paidAt, 'paidAt') : undefined,
        paymentMethod: dto.paymentMethod,
        notes: this.normalizeNullableText(dto.notes),
      },
    });
  }

  async updatePayrollPaymentStatus(
    businessId: string,
    paymentId: string,
    dto: UpdatePayrollPaymentStatusDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.payrollPayment.findFirst({
        where: { id: paymentId, businessId },
        include: {
          payrollRun: {
            include: {
              period: true,
              employee: true,
            },
          },
        },
      });
      if (!existing) throw new NotFoundException('Payroll payment not found');
      if (existing.batchId) {
        throw new ConflictException(
          'Este pago pertenece a un lote y no puede modificarse individualmente.',
        );
      }
      if (existing.status === PayrollPaymentStatus.PAID) {
        throw new ConflictException(
          'Este pago ya fue registrado y no puede modificarse.',
        );
      }
      if (existing.status === PayrollPaymentStatus.CANCELLED) {
        throw new BadRequestException(
          'Cancelled payroll payments cannot be modified',
        );
      }

      if (
        dto.status === PayrollPaymentStatus.PAID &&
        (existing.payrollRun.period.status !== PayrollPeriodStatus.POSTED ||
          (!existing.payrollRun.postedAt &&
            !existing.payrollRun.period.postedAt))
      ) {
        throw new BadRequestException(
          'El pago solo puede registrarse para una nómina contabilizada.',
        );
      }
      const paidAt =
        dto.status === PayrollPaymentStatus.PAID
          ? this.operationalPaymentDate(dto.paidAt)
          : null;
      if (
        paidAt &&
        paidAt < this.periodBounds(existing.payrollRun.period).from
      ) {
        throw new BadRequestException(
          'La fecha de pago no puede ser anterior al inicio del período.',
        );
      }

      const updateResult = await tx.payrollPayment.updateMany({
        where: {
          id: paymentId,
          status: PayrollPaymentStatus.PENDING,
          batchId: null,
        },
        data: {
          status: dto.status,
          paidAt,
          paymentMethod: dto.paymentMethod ?? existing.paymentMethod,
          notes: this.normalizeNullableText(dto.notes) ?? existing.notes,
        },
      });
      if (updateResult.count !== 1) {
        throw new ConflictException(
          'Este pago ya fue procesado por otra operación.',
        );
      }
      const payment = await tx.payrollPayment.findUniqueOrThrow({
        where: { id: paymentId },
        include: { payrollRun: { include: { period: true, employee: true } } },
      });

      if (payment.status === PayrollPaymentStatus.PAID) {
        await this.recreatePayrollPaymentAccountingMovements(
          businessId,
          payment,
          tx,
        );
      } else {
        await tx.accountingMovement.deleteMany({
          where: {
            businessId,
            originType: AccountingMovementOriginType.PAYROLL_PAYMENT,
            originId: payment.id,
          },
        });
      }

      return payment;
    });
  }

  /** Endpoint path: the contract is committed first; payroll generation never rolls it back. */
  async createContractWithPayroll(
    businessId: string,
    employeeId: string,
    dto: CreateEmployeeContractDto,
  ) {
    const contract = await this.createContract(businessId, employeeId, dto);
    return {
      ...contract,
      payrollGeneration: await this.ensureEmployeePayrollRuns(businessId, employeeId),
    };
  }

  /**
   * Calculates the employee's missing runs (CALCULATED only) in already started,
   * enabled periods covered by the active contract.  Reuses calculateEmployeePayroll
   * with createOnlyIfMissing: never recalculates, posts, pays, or touches other employees.
   * Idempotent: existing runs are skipped, so a retry only completes what is missing.
   */
  async ensureEmployeePayrollRuns(
    businessId: string,
    employeeId: string,
    only?: { year: number; month: number },
  ) {
    const result = {
      created: [] as Array<{ runId: string; payrollPeriodId: string; year: number; month: number; paymentCycle: PayrollPaymentCycle; installmentNumber: number | null }>,
      pending: [] as Array<{ year: number; month: number; paymentCycle: PayrollPaymentCycle; installmentNumber: number | null; reason: string }>,
      error: null as string | null,
    };
    const employee = await this.assertEmployeeBelongsToBusiness(businessId, employeeId);
    if (employee.isActive === false) return result;
    const contract = await this.prisma.employeeContract.findFirst({
      where: { businessId, employeeId, isActive: true },
      orderBy: { startDate: 'desc' },
    });
    if (!contract) return result;

    const today = this.operationalPaymentDate();
    const minimum = this.payrollMonthIndex(PERIODIC_PAYROLL_MINIMUM.year, PERIODIC_PAYROLL_MINIMUM.month);
    const monthIndex = (date: Date) => this.payrollMonthIndex(date.getUTCFullYear(), date.getUTCMonth() + 1);
    let first = Math.max(minimum, monthIndex(contract.startDate));
    let last = Math.min(monthIndex(today), contract.endDate ? monthIndex(contract.endDate) : Infinity);
    if (only) {
      const requested = this.payrollMonthIndex(only.year, only.month);
      first = Math.max(first, requested);
      last = Math.min(last, requested);
    }
    const installments = contract.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? [1, 2] : [1];

    for (let index = first; index <= last; index += 1) {
      // Q1 is processed before Q2, so Q2 finds the persisted Q1 it depends on.
      for (const installmentNumber of installments) {
        const ref = {
          year: Math.floor(index / 12), month: (index % 12) + 1,
          paymentCycle: contract.paymentCycle, installmentNumber,
        };
        const publicRef = { ...ref, installmentNumber: ref.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? installmentNumber : null };
        // No obligations for periods that have not started or outside the contract.
        if (this.periodBounds(ref).from.getTime() > today.getTime()) continue;
        if (this.calculateEffectiveWorkedDays(contract, ref) <= 0) continue;
        try {
          // Never a monthly and a biweekly obligation for the same days.
          const otherCycle = await this.prisma.payrollRun.findFirst({
            where: { businessId, employeeId, period: { year: ref.year, month: ref.month, paymentCycle: { not: ref.paymentCycle } } },
            select: { id: true },
          });
          if (otherCycle) {
            result.pending.push({ ...publicRef, reason: 'Ya existe una nómina con otra modalidad de pago en este mes.' });
            continue;
          }
          let period = await this.prisma.payrollPeriod.findUnique({
            where: { businessId_year_month_paymentCycle_installmentNumber: { businessId, ...ref } },
          });
          if (period) {
            const existing = await this.prisma.payrollRun.findUnique({
              where: { payrollPeriodId_employeeId: { payrollPeriodId: period.id, employeeId } },
              select: { id: true },
            });
            if (existing) continue;
            if (period.status === PayrollPeriodStatus.POSTED) {
              result.pending.push({ ...publicRef, reason: 'Período contabilizado: requiere nómina complementaria con confirmación contable.' });
              continue;
            }
            if (period.status === PayrollPeriodStatus.CLOSED) {
              result.pending.push({ ...publicRef, reason: 'Período cerrado: requiere regularización autorizada.' });
              continue;
            }
          } else {
            period = await this.createPayrollPeriod(businessId, ref);
          }
          const run = await this.calculateEmployeePayroll(businessId, period.id, employeeId, {}, { createOnlyIfMissing: true });
          result.created.push({ runId: run.id, payrollPeriodId: period.id, ...publicRef });
        } catch (error) {
          // A concurrent request created the same run: nothing is missing anymore.
          if (this.isUniqueError(error) || error instanceof ConflictException) continue;
          if (error instanceof BadRequestException) {
            result.pending.push({ ...publicRef, reason: error.message });
            continue;
          }
          result.error = error instanceof Error ? error.message : 'No se pudo generar la nómina.';
          return result;
        }
      }
    }
    return result;
  }

  /**
   * Prepares an entire payroll obligation.  This operation deliberately never
   * touches cash/bank: payment is only performed by createPayrollPaymentBatch.
   */
  async preparePayrollPeriod(businessId: string, dto: PreparePayrollPeriodDto) {
    const isMonthly = dto.paymentCycle === PayrollPaymentCycle.MONTHLY;
    if (
      (isMonthly &&
        dto.installmentNumber !== null &&
        dto.installmentNumber !== undefined) ||
      (!isMonthly && ![1, 2].includes(dto.installmentNumber ?? 0))
    ) {
      throw new BadRequestException(
        'MONTHLY exige installmentNumber null y BIWEEKLY exige installmentNumber 1 o 2.',
      );
    }

    // PayrollPeriod persists MONTHLY with installmentNumber=1 for backwards
    // compatibility; the public contract normalizes it to null.
    const storedInstallment = isMonthly ? 1 : dto.installmentNumber;
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          businessId,
          year: dto.year,
          month: dto.month,
          paymentCycle: dto.paymentCycle,
          installmentNumber: isMonthly ? null : storedInstallment,
        }),
      )
      .digest('hex');

    const previous = await this.prisma.payrollPeriodPreparation.findUnique({
      where: {
        businessId_idempotencyKey: {
          businessId,
          idempotencyKey: dto.idempotencyKey,
        },
      },
      include: { period: true },
    });
    if (previous) {
      if (previous.requestHash !== requestHash) {
        throw new ConflictException(
          'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
        );
      }
      return this.buildPayrollPreparationResponse(businessId, previous.period);
    }

    const { candidates } = await this.listPayrollPreparationCandidates(businessId, dto);
    if (!candidates.length) {
      throw new BadRequestException('NO_APPLICABLE_PAYROLL_EMPLOYEES');
    }

    let period = await this.prisma.payrollPeriod.findUnique({
      where: {
        businessId_year_month_paymentCycle_installmentNumber: {
          businessId,
          year: dto.year,
          month: dto.month,
          paymentCycle: dto.paymentCycle as PayrollPaymentCycle,
          installmentNumber: storedInstallment,
        },
      },
    });
    if (!period) {
      period = await this.createPayrollPeriod(businessId, {
        year: dto.year,
        month: dto.month,
        paymentCycle: dto.paymentCycle as PayrollPaymentCycle,
        installmentNumber: storedInstallment,
      });
    }

    if (period.status === PayrollPeriodStatus.OPEN || period.status === PayrollPeriodStatus.CALCULATED) {
      const missing = candidates.filter((candidate) => !candidate.payrollRunId);
      const ready = missing.filter((candidate) => candidate.eligible);
      if (missing.length && !ready.length) {
        throw new BadRequestException(missing[0].blockedReason);
      }
      for (const candidate of ready) {
        try {
          await this.calculateEmployeePayroll(businessId, period.id, candidate.employeeId, {}, {
            createOnlyIfMissing: true,
          });
        } catch (error) {
          // Concurrent preparations may have inserted the same unique employee/period.
          // Never fall back to upsert/recalculation on this path.
          if (!this.isUniqueError(error) && !(error instanceof ConflictException)) throw error;
          const inserted = await this.prisma.payrollRun.findUnique({
            where: { payrollPeriodId_employeeId: {
              payrollPeriodId: period.id, employeeId: candidate.employeeId,
            } },
            select: { id: true },
          });
          if (!inserted) throw error;
        }
      }
      period = await this.getPeriodForBusiness(businessId, period.id);
    }

    // The marker is intentionally written only after the whole preparation
    // succeeds, so failed preparations are safe to retry with the same key.
    try {
      await this.prisma.payrollPeriodPreparation.create({
        data: {
          businessId,
          payrollPeriodId: period.id,
          idempotencyKey: dto.idempotencyKey,
          requestHash,
        },
      });
    } catch (error) {
      if (!this.isUniqueError(error)) throw error;
      const raced =
        await this.prisma.payrollPeriodPreparation.findUniqueOrThrow({
          where: {
            businessId_idempotencyKey: {
              businessId,
              idempotencyKey: dto.idempotencyKey,
            },
          },
          include: { period: true },
        });
      if (raced.requestHash !== requestHash) {
        throw new ConflictException(
          'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
        );
      }
      period = raced.period;
    }
    return this.buildPayrollPreparationResponse(businessId, period);
  }

  async listPayrollPreparationCandidates(
    businessId: string,
    dto: QueryPayrollPreparationCandidatesDto,
  ) {
    const isMonthly = dto.paymentCycle === PayrollPaymentCycle.MONTHLY;
    if (
      (isMonthly &&
        dto.installmentNumber !== null &&
        dto.installmentNumber !== undefined) ||
      (!isMonthly && ![1, 2].includes(dto.installmentNumber ?? 0))
    ) {
      throw new BadRequestException(
        'MONTHLY exige installmentNumber null y BIWEEKLY exige installmentNumber 1 o 2.',
      );
    }
    const bounds = this.periodBounds({ ...dto, installmentNumber: dto.installmentNumber ?? 1 });
    const period = await this.prisma.payrollPeriod.findFirst({
      where: { businessId, year: dto.year, month: dto.month,
        paymentCycle: dto.paymentCycle, installmentNumber: isMonthly ? 1 : dto.installmentNumber },
    });
    const saved = period ? await this.prisma.payrollRun.findMany({
      where: { businessId, payrollPeriodId: period.id },
      select: { id: true, employeeId: true },
    }) : [];
    const q1 = !isMonthly && dto.installmentNumber === 2
      ? await this.prisma.payrollRun.findMany({
          where: { businessId, period: { year: dto.year, month: dto.month,
            paymentCycle: PayrollPaymentCycle.BIWEEKLY, installmentNumber: 1 } },
          select: { employeeId: true, contractId: true },
        }) : [];
    const contracts = await this.prisma.employeeContract.findMany({
      where: {
        businessId, isActive: true, paymentCycle: dto.paymentCycle,
        startDate: { lt: bounds.to },
        OR: [{ endDate: null }, { endDate: { gte: bounds.from } }],
        employee: { isActive: true },
      },
      include: { employee: true },
      orderBy: { employee: { firstName: 'asc' } },
    });
    return {
      year: dto.year,
      month: dto.month,
      paymentCycle: dto.paymentCycle,
      installmentNumber: isMonthly ? null : dto.installmentNumber,
      candidates: contracts.map((contract) => {
        const payrollRunId = saved.find((run) => run.employeeId === contract.employeeId)?.id ?? null;
        const requiresQ1 = !isMonthly && dto.installmentNumber === 2
          && this.calculateEffectiveWorkedDays(contract, { ...dto, installmentNumber: 1 }) > 0
          && !q1.some((run) => run.employeeId === contract.employeeId && run.contractId === contract.id);
        const blockedReason = payrollRunId ? null
          : period?.status === PayrollPeriodStatus.CLOSED ? 'Período cerrado: requiere regularización autorizada; no se puede incorporar desde este flujo.'
          : requiresQ1 ? 'Primero calcula la primera quincena de este empleado.'
          : period?.status === PayrollPeriodStatus.POSTED ? 'Período contabilizado: requiere nómina complementaria.'
          : null;
        return {
          employeeId: contract.employeeId, contractId: contract.id,
          firstName: contract.employee.firstName, lastName: contract.employee.lastName,
          identification: contract.employee.documentNumber, position: contract.employee.position,
          monthlySalary: contract.salaryMonthly, payrollRunId,
          eligible: !blockedReason, blockedReason,
          canComplement: !payrollRunId && !requiresQ1 && period?.status === PayrollPeriodStatus.POSTED,
        };
      }),
    };
  }

  private async buildPayrollPreparationResponse(
    businessId: string,
    period: any,
  ) {
    const runs = await this.listPayrollRuns(businessId, period.id);
    return {
      payrollPeriodId: period.id,
      status: period.status,
      paymentCycle: period.paymentCycle,
      installmentNumber:
        period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
          ? period.installmentNumber
          : null,
      runs: runs.map((run: any) => {
        const salaries = (run.payments ?? []).filter(
          (payment: any) => payment.type === PayrollPaymentType.SALARY_PAYMENT,
        );
        const payment = salaries[0];
        const blockedReason = !run.postedAt
          ? 'Pendiente de contabilizar'
          : salaries.length !== 1
            ? 'Pago salarial inconsistente'
            : payment?.status === PayrollPaymentStatus.PAID
              ? 'Pagado'
              : payment?.status === PayrollPaymentStatus.CANCELLED
                ? 'Cancelado'
                : payment?.status !== PayrollPaymentStatus.PENDING
                  ? 'No elegible'
                  : null;
        return {
          payrollRunId: run.id,
          employeeId: run.employeeId,
          employeeName: `${run.employee.firstName} ${run.employee.lastName}`,
          identification: run.employee.documentNumber ?? null,
          position: run.employee.position ?? null,
          contractId: run.contractId,
          netPay: run.netPay,
          paymentId: payment?.id ?? null,
          paymentStatus: payment?.status ?? null,
          eligible: !blockedReason,
          blockedReason,
        };
      }),
    };
  }

  async createPayrollPaymentBatch(
    businessId: string,
    periodId: string,
    dto: CreatePayrollPaymentBatchDto,
  ) {
    const notes = this.normalizeNullableText(dto.notes);
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          periodId,
          payrollRunIds: [...dto.payrollRunIds].sort(),
          paymentMethod: dto.paymentMethod,
          paidAt: dto.paidAt,
          notes: notes ?? null,
        }),
      )
      .digest('hex');

    return this.prisma.$transaction(
      async (tx) => {
        const previous = await tx.payrollPaymentBatch.findUnique({
          where: {
            businessId_idempotencyKey: {
              businessId,
              idempotencyKey: dto.idempotencyKey,
            },
          },
          include: { payments: true, period: true },
        });
        if (previous) {
          if (previous.requestHash !== requestHash) {
            throw new ConflictException(
              'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
            );
          }
          return this.serializePayrollPaymentBatch(previous);
        }

        const period = await this.getPeriodForBusiness(
          businessId,
          periodId,
          tx,
        );
        if (period.status !== PayrollPeriodStatus.POSTED) {
          throw new BadRequestException(
            'El período debe estar contabilizado antes de pagar la nómina.',
          );
        }
        const paidAt = this.operationalPaymentDate(dto.paidAt);
        if (paidAt < this.periodBounds(period).from) {
          throw new BadRequestException(
            'La fecha de pago no puede ser anterior al inicio del período.',
          );
        }

        const runs = await tx.payrollRun.findMany({
          where: {
            businessId,
            payrollPeriodId: periodId,
            id: { in: dto.payrollRunIds },
          },
          include: { payments: true, period: true, employee: true },
        });
        if (runs.length !== dto.payrollRunIds.length) {
          throw new BadRequestException(
            'Uno o más runs no pertenecen al período seleccionado.',
          );
        }
        if (runs.some((run) => !run.postedAt)) {
          throw new BadRequestException(
            'Todos los runs deben tener causación contabilizada.',
          );
        }

        const paymentRows = runs.map((run) => {
          const salaries = run.payments.filter(
            (payment) => payment.type === PayrollPaymentType.SALARY_PAYMENT,
          );
          if (salaries.length !== 1) {
            throw new BadRequestException(
              `El run ${run.id} no tiene exactamente un pago salarial.`,
            );
          }
          const payment = salaries[0];
          if (
            payment.status !== PayrollPaymentStatus.PENDING ||
            payment.batchId
          ) {
            throw new ConflictException(
              `El pago del run ${run.id} no está disponible.`,
            );
          }
          return payment;
        });

        const causationCount = await tx.accountingMovement.count({
          where: {
            businessId,
            originType: AccountingMovementOriginType.PAYROLL_RUN,
            originId: { in: runs.map((run) => run.id) },
          },
        });
        if (causationCount < runs.length) {
          throw new BadRequestException(
            'Falta el asiento de causación de uno o más runs.',
          );
        }

        const creditConcept = this.paymentMethodCreditConcept(
          dto.paymentMethod,
        );
        await this.resolvePayrollAccountingMappings(
          businessId,
          this.paymentMappingRequirements(dto.paymentMethod),
          'PAYMENT',
          tx,
        );
        const mappings = await tx.payrollAccountingMapping.findMany({
          where: {
            businessId,
            isActive: true,
            conceptCode: { in: ['NET_PAY', creditConcept] },
          },
        });
        if (
          !mappings.some(
            (item) =>
              item.conceptCode === 'NET_PAY' &&
              item.side === PayrollAccountingSide.DEBIT,
          ) ||
          !mappings.some(
            (item) =>
              item.conceptCode === creditConcept &&
              item.side === PayrollAccountingSide.CREDIT,
          )
        ) {
          throw new BadRequestException(
            'Faltan mapeos contables requeridos para el pago de nómina.',
          );
        }

        const totalPaid = paymentRows.reduce(
          (total, payment) => total.add(this.decimal(payment.amount)),
          this.decimal(0),
        );
        const batch = await tx.payrollPaymentBatch.create({
          data: {
            businessId,
            payrollPeriodId: periodId,
            paymentMethod: dto.paymentMethod,
            paidAt,
            notes,
            totalPaid: this.money(totalPaid),
            paymentCount: paymentRows.length,
            idempotencyKey: dto.idempotencyKey,
            requestHash,
          },
        });

        const updatedPayments = [];
        for (const payment of paymentRows) {
          const updated = await tx.payrollPayment.update({
            where: { id: payment.id },
            data: {
              status: PayrollPaymentStatus.PAID,
              paidAt,
              paymentMethod: dto.paymentMethod,
              notes,
              batchId: batch.id,
            },
            include: {
              payrollRun: { include: { period: true, employee: true } },
            },
          });
          await this.recreatePayrollPaymentAccountingMovements(
            businessId,
            updated,
            tx,
          );
          updatedPayments.push(updated);
        }

        return {
          batchId: batch.id,
          payrollPeriodId: period.id,
          paymentCycle: period.paymentCycle,
          installmentNumber:
            period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
              ? period.installmentNumber
              : null,
          paymentCount: updatedPayments.length,
          totalPaid: this.money(totalPaid).toString(),
          payments: updatedPayments,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }

  private serializePayrollPaymentBatch(batch: any) {
    return {
      batchId: batch.id,
      payrollPeriodId: batch.payrollPeriodId,
      paymentCycle: batch.period.paymentCycle,
      installmentNumber:
        batch.period.paymentCycle === PayrollPaymentCycle.BIWEEKLY
          ? batch.period.installmentNumber
          : null,
      paymentCount: batch.paymentCount,
      totalPaid: this.decimal(batch.totalPaid).toString(),
      payments: batch.payments,
    };
  }

  async listContractBenefitPayments(businessId: string, contractId: string) {
    await this.getContractForSettlement(businessId, contractId);
    return this.prisma.payrollBenefitPayment.findMany({
      where: { businessId, contractId },
      orderBy: { paidAt: 'desc' },
    });
  }

  async createContractBenefitPayment(
    businessId: string,
    contractId: string,
    dto: CreatePayrollBenefitPaymentDto,
  ) {
    this.logger.debug(
      `[payroll][benefit-payment] regularizeMissingProvision: ${dto.regularizeMissingProvision}, type: ${dto.type}, year: ${dto.year}, semester: ${dto.semester}, amount: ${dto.amount}`,
    );
    const contract = await this.getContractForSettlement(
      businessId,
      contractId,
    );

    return this.prisma.$transaction(async (tx) => {
      const isServiceBonusPayment =
        dto.type === 'PRIMA' && !!dto.year && !!dto.semester;
      const requestedStatus = dto.status ?? PayrollPaymentStatus.PAID;
      const employeeName = `${contract.employee.firstName} ${contract.employee.lastName}`;
      let provisionedAmount = new Prisma.Decimal(0);
      let missingAmount = new Prisma.Decimal(0);
      let roundingTolerance = new Prisma.Decimal(0);
      let regularizationOriginId: string | null = null;
      let roundingOriginId: string | null = null;
      let existingRoundingRegularization = false;
      let existingRegularization = false;

      const existing = isServiceBonusPayment
        ? await tx.payrollBenefitPayment.findFirst({
            where: {
              businessId,
              contractId,
              type: dto.type,
              year: dto.year,
              semester: dto.semester,
            },
          })
        : null;

      if (isServiceBonusPayment) {
        if (existing && requestedStatus === PayrollPaymentStatus.PENDING) {
          return tx.payrollBenefitPayment.update({
            where: { id: existing.id },
            data: {
              amount: dto.amount,
              status: PayrollPaymentStatus.PENDING,
              paidAt: null,
              periodId: dto.periodId ?? existing.periodId,
              payrollRunId: dto.payrollRunId ?? existing.payrollRunId,
              settlementId: dto.settlementId ?? existing.settlementId,
              notes: this.normalizeNullableText(dto.notes) ?? existing.notes,
              paymentMethod: dto.paymentMethod ?? existing.paymentMethod,
            },
          });
        }

        const startMonth = dto.semester === 1 ? 1 : 7;
        const endMonth = dto.semester === 1 ? 6 : 12;

        const runs = await tx.payrollRun.findMany({
          where: {
            businessId,
            contractId,
            period: {
              year: dto.year,
              month: { gte: startMonth, lte: endMonth },
            },
          },
          select: { serviceBonus: true },
        });

        const provisioned = runs.reduce(
          (sum, run) => sum + Number(run.serviceBonus),
          0,
        );

        provisionedAmount = this.money(this.decimal(provisioned));
        const requiredAmount = this.money(this.decimal(dto.amount));
        missingAmount = requiredAmount.sub(provisionedAmount);
        roundingTolerance = Prisma.Decimal.max(
          new Prisma.Decimal(1000),
          requiredAmount.mul(0.001),
        );

        if (missingAmount.greaterThan(0)) {
          regularizationOriginId = this.initialBenefitRegularizationOriginId(
            contractId,
            dto.type,
            dto.year,
            dto.semester,
          );
          roundingOriginId = this.roundingBenefitRegularizationOriginId(
            contractId,
            dto.type,
            dto.year,
            dto.semester,
          );

          const dbRegularization = await tx.accountingMovement.findFirst({
            where: {
              businessId,
              originType:
                'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
              OR: [
                { originId: regularizationOriginId },
                {
                  originId: `INITIAL_BENEFIT_REGULARIZATION:${contract.employeeId}:PRIMA:${dto.year}:${dto.semester}`,
                },
                {
                  originId: {
                    contains: `INITIAL_BENEFIT_REGULARIZATION:${contractId}:PRIMA:${dto.year}:${dto.semester}`,
                  },
                },
              ],
            },
          });
          existingRegularization = !!dbRegularization;

          const existingRounding = await tx.accountingMovement.findFirst({
            where: {
              businessId,
              originType:
                'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
              originId: roundingOriginId,
            },
          });
          existingRoundingRegularization = !!existingRounding;

          if (
            missingAmount.greaterThan(roundingTolerance) &&
            dto.regularizeMissingProvision !== true &&
            existing?.status !== PayrollPaymentStatus.PAID
          ) {
            throw new ConflictException({
              code: 'INSUFFICIENT_PROVISION_REQUIRES_REGULARIZATION',
              message:
                'La provisión acumulada de prima es menor al valor legal calculado.',
              requiredAmount: requiredAmount.toFixed(0),
              provisionedAmount: provisionedAmount.toFixed(0),
              missingAmount: missingAmount.toFixed(0),
              tolerance: roundingTolerance.toFixed(0),
              benefitType: 'PRIMA',
              year: dto.year,
              semester: dto.semester,
            });
          }
        }
      }

      const validationMappings = await tx.payrollAccountingMapping.findMany({
        where: {
          businessId,
          isActive: true,
        },
      });

      let validationLiabilityConcept = '';
      if (dto.type === 'PRIMA') {
        validationLiabilityConcept =
          dto.semester === 1
            ? 'SERVICE_BONUS_SEMESTER_ONE'
            : 'SERVICE_BONUS_SEMESTER_TWO';
      }

      const validationExpenseMapping = validationMappings.find(
        (m) =>
          m.conceptCode === 'SERVICE_BONUS' &&
          m.side === PayrollAccountingSide.DEBIT,
      );
      let validationLiabilityMapping = validationMappings.find(
        (m) =>
          m.conceptCode === validationLiabilityConcept &&
          m.side === PayrollAccountingSide.CREDIT,
      );
      if (!validationLiabilityMapping && dto.type === 'PRIMA') {
        validationLiabilityMapping = validationMappings.find(
          (m) =>
            m.conceptCode === 'SERVICE_BONUS' &&
            m.side === PayrollAccountingSide.CREDIT,
        );
      }

      const validationCreditConcept = this.paymentMethodCreditConcept(
        dto.paymentMethod,
      );
      const validationCreditMapping = validationMappings.find(
        (m) =>
          m.conceptCode === validationCreditConcept &&
          m.side === PayrollAccountingSide.CREDIT,
      );

      if (!validationLiabilityMapping || !validationCreditMapping) {
        throw new BadRequestException(
          `Faltan configuraciones contables para procesar el pago. (Pasivo: ${!!validationLiabilityMapping}, Caja/Banco: ${!!validationCreditMapping})`,
        );
      }

      if (
        isServiceBonusPayment &&
        missingAmount.greaterThan(0) &&
        (dto.regularizeMissingProvision ||
          missingAmount.lessThanOrEqualTo(roundingTolerance)) &&
        !existingRoundingRegularization &&
        !validationExpenseMapping &&
        existing?.status !== PayrollPaymentStatus.PAID
      ) {
        throw new BadRequestException(
          'Falta configuración contable para regularizar la prima. (Gasto SERVICE_BONUS: false)',
        );
      }

      let payment;
      if (existing?.status === PayrollPaymentStatus.PAID) {
        payment = existing;
      } else {
        const existingPending =
          isServiceBonusPayment && requestedStatus === PayrollPaymentStatus.PAID
            ? await tx.payrollBenefitPayment.findFirst({
                where: {
                  businessId,
                  contractId,
                  type: dto.type,
                  year: dto.year,
                  semester: dto.semester,
                  status: PayrollPaymentStatus.PENDING,
                },
              })
            : null;

        payment = existingPending
          ? await tx.payrollBenefitPayment.update({
              where: { id: existingPending.id },
              data: {
                amount: dto.amount,
                status: PayrollPaymentStatus.PAID,
                paidAt: dto.paidAt
                  ? this.parseDate(dto.paidAt, 'paidAt')
                  : new Date(),
                periodId: dto.periodId ?? existingPending.periodId,
                payrollRunId: dto.payrollRunId ?? existingPending.payrollRunId,
                settlementId: dto.settlementId ?? existingPending.settlementId,
                notes:
                  this.normalizeNullableText(dto.notes) ??
                  existingPending.notes,
                paymentMethod:
                  dto.paymentMethod ?? existingPending.paymentMethod,
              },
            })
          : await tx.payrollBenefitPayment.create({
              data: {
                businessId,
                employeeId: contract.employeeId,
                contractId,
                type: dto.type,
                amount: dto.amount,
                status: requestedStatus,
                paidAt:
                  requestedStatus === PayrollPaymentStatus.PAID
                    ? dto.paidAt
                      ? this.parseDate(dto.paidAt, 'paidAt')
                      : new Date()
                    : null,
                periodId: dto.periodId,
                payrollRunId: dto.payrollRunId,
                settlementId: dto.settlementId,
                notes: this.normalizeNullableText(dto.notes),
                year: dto.year,
                semester: dto.semester,
                paymentMethod: dto.paymentMethod,
              },
            });
      }

      if (requestedStatus !== PayrollPaymentStatus.PAID) {
        return payment;
      }

      const date = payment.paidAt ?? new Date();

      const movements: Prisma.AccountingMovementCreateManyInput[] = [];
      const amountDecimal = this.money(payment.amount);

      if (
        isServiceBonusPayment &&
        missingAmount.greaterThan(0) &&
        missingAmount.lessThanOrEqualTo(roundingTolerance) &&
        !existingRoundingRegularization &&
        roundingOriginId &&
        validationExpenseMapping &&
        validationLiabilityMapping
      ) {
        const metadata = {
          type: 'ROUNDING_REGULARIZATION',
          benefitType: 'PRIMA',
          requiredAmount: this.money(this.decimal(dto.amount)).toFixed(0),
          provisionedAmount: provisionedAmount.toFixed(0),
          missingAmount: missingAmount.toFixed(0),
          tolerance: roundingTolerance.toFixed(0),
        };
        const detail = `Ajuste redondeo prima ${dto.year}-${dto.semester} - ${employeeName} ${JSON.stringify(metadata)}`;
        const expenseCode = validationExpenseMapping.accountCode.trim();
        const liabilityCode = validationLiabilityMapping.accountCode.trim();

        movements.push(
          {
            businessId,
            pucCuentaCode: expenseCode.length === 4 ? expenseCode : undefined,
            pucSubcuentaId: expenseCode.length === 6 ? expenseCode : undefined,
            amount: missingAmount,
            nature: MovementNature.DEBIT,
            date,
            detail,
            originType:
              'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
            originId: roundingOriginId,
          },
          {
            businessId,
            pucCuentaCode:
              liabilityCode.length === 4 ? liabilityCode : undefined,
            pucSubcuentaId:
              liabilityCode.length === 6 ? liabilityCode : undefined,
            amount: missingAmount,
            nature: MovementNature.CREDIT,
            date,
            detail,
            originType:
              'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
            originId: roundingOriginId,
          },
        );
      }

      if (
        isServiceBonusPayment &&
        missingAmount.greaterThan(roundingTolerance) &&
        dto.regularizeMissingProvision &&
        !existingRegularization &&
        regularizationOriginId &&
        validationExpenseMapping &&
        validationLiabilityMapping
      ) {
        const semesterLabel = dto.semester === 1 ? 'I' : 'II';
        const metadata = {
          type: 'INITIAL_BENEFIT_REGULARIZATION',
          benefitType: 'PRIMA',
          year: dto.year,
          semester: dto.semester,
          requiredAmount: this.money(this.decimal(dto.amount)).toFixed(0),
          provisionedAmount: provisionedAmount.toFixed(0),
          missingAmount: missingAmount.toFixed(0),
          reason: 'INSUFFICIENT_HISTORICAL_PAYROLL_RUNS',
        };
        const detail = `Regularización inicial prima semestre ${semesterLabel} ${dto.year} - ${employeeName} ${JSON.stringify(metadata)}`;
        const expenseCode = validationExpenseMapping.accountCode.trim();
        const liabilityCode = validationLiabilityMapping.accountCode.trim();

        movements.push(
          {
            businessId,
            pucCuentaCode: expenseCode.length === 4 ? expenseCode : undefined,
            pucSubcuentaId: expenseCode.length === 6 ? expenseCode : undefined,
            amount: missingAmount,
            nature: MovementNature.DEBIT,
            date,
            detail,
            originType:
              'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
            originId: regularizationOriginId,
          },
          {
            businessId,
            pucCuentaCode:
              liabilityCode.length === 4 ? liabilityCode : undefined,
            pucSubcuentaId:
              liabilityCode.length === 6 ? liabilityCode : undefined,
            amount: missingAmount,
            nature: MovementNature.CREDIT,
            date,
            detail,
            originType:
              'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
            originId: regularizationOriginId,
          },
        );
      }

      const debitCode = validationLiabilityMapping.accountCode.trim();
      movements.push({
        businessId,
        pucCuentaCode: debitCode.length === 4 ? debitCode : undefined,
        pucSubcuentaId: debitCode.length === 6 ? debitCode : undefined,
        amount: amountDecimal,
        nature: MovementNature.DEBIT,
        date,
        detail: `Pago ${dto.type} sem ${dto.semester} - ${dto.year} ${employeeName}`,
        originType: AccountingMovementOriginType.PAYROLL_BENEFIT_PAYMENT,
        originId: payment.id,
      });

      const creditCode = validationCreditMapping.accountCode.trim();
      movements.push({
        businessId,
        pucCuentaCode: creditCode.length === 4 ? creditCode : undefined,
        pucSubcuentaId: creditCode.length === 6 ? creditCode : undefined,
        amount: amountDecimal,
        nature: MovementNature.CREDIT,
        date,
        detail: `Pago ${dto.type} sem ${dto.semester} - ${dto.year} ${employeeName}`,
        originType: AccountingMovementOriginType.PAYROLL_BENEFIT_PAYMENT,
        originId: payment.id,
      });

      // Query existing movements for this payment and regularization/rounding
      const originIds = [payment.id];
      if (roundingOriginId) originIds.push(roundingOriginId);
      if (regularizationOriginId) originIds.push(regularizationOriginId);

      const dbMovements = await tx.accountingMovement.findMany({
        where: {
          businessId,
          originId: { in: originIds },
        },
      });

      const missingMovements = movements.filter((expected) => {
        const found = dbMovements.find((ext) => {
          const matchOrigin =
            ext.originType === expected.originType &&
            ext.originId === expected.originId;
          const matchNature = ext.nature === expected.nature;
          const matchAmount = new Prisma.Decimal(ext.amount).equals(
            new Prisma.Decimal(expected.amount as any),
          );
          const matchAccount =
            (expected.pucSubcuentaId &&
              ext.pucSubcuentaId === expected.pucSubcuentaId) ||
            (expected.pucCuentaCode &&
              ext.pucCuentaCode === expected.pucCuentaCode);
          return matchOrigin && matchNature && matchAmount && matchAccount;
        });
        return !found;
      });

      if (missingMovements.length > 0) {
        await tx.accountingMovement.createMany({ data: missingMovements });
      }

      return payment;
    });
  }

  private initialBenefitRegularizationOriginId(
    contractId: string,
    benefitType: string,
    year: number,
    semester: number,
  ) {
    return `INITIAL_BENEFIT_REGULARIZATION:${contractId}:${benefitType}:${year}:${semester}`;
  }

  private roundingBenefitRegularizationOriginId(
    contractId: string,
    benefitType: string,
    year: number,
    semester: number,
  ) {
    return `ROUNDING_BENEFIT_REGULARIZATION:${contractId}:${benefitType}:${year}:${semester}`;
  }

  private async getContractForSettlement(
    businessId: string,
    contractId: string,
    tx: PayrollTx = this.prisma,
  ) {
    const contract = await tx.employeeContract.findFirst({
      where: { id: contractId, businessId },
      include: {
        employee: true,
      },
    });
    if (!contract) throw new NotFoundException('Contract not found');
    return contract;
  }

  private settlementLine(
    code: string,
    name: string,
    amount: Prisma.Decimal,
    baseAmount: Prisma.Decimal,
    days: number | undefined,
    metadata: Prisma.InputJsonObject,
    rate?: Prisma.Decimal,
  ): Omit<Prisma.PayrollContractSettlementLineCreateManyInput, 'settlementId'> {
    return {
      code,
      name,
      amount: this.money(amount),
      baseAmount: this.money(baseAmount),
      rate,
      days,
      metadata,
    };
  }

  private withPayrollRunComputedFields<
    T extends { serviceBonus?: unknown; usedParameters?: unknown } | null,
  >(run: T) {
    if (!run) return run;
    const params = (run.usedParameters ?? {}) as Record<string, unknown>;
    const deductionsBreakdown = (params.deductionsBreakdown ?? {}) as Record<
      string,
      unknown
    >;
    return {
      ...run,
      serviceBonusPreview: this.money(this.decimal(run.serviceBonus).mul(6)),
      loanDeduction:
        deductionsBreakdown.loanDeduction ?? params.loanDeduction ?? '0',
    };
  }

  private withSettlementComputedFields<
    T extends { usedParameters?: unknown } | null,
  >(settlement: T) {
    if (!settlement) return settlement;
    const current = settlement as Record<string, unknown>;
    const params = (settlement.usedParameters ?? {}) as Record<string, unknown>;
    return {
      ...settlement,
      cutoffStartDate: current.cutoffStartDate ?? params.cutoffStartDate,
      settlementDate: current.settlementDate ?? params.settlementDate,
      effectiveStartDate:
        current.effectiveStartDate ?? params.effectiveStartDate,
      effectiveEndDate: current.effectiveEndDate ?? params.effectiveEndDate,
      causedDays: current.causedDays ?? params.causedDays,
      semester1Days:
        current.semester1Days ??
        current.semesterOneDays ??
        params.semester1Days,
      semester2Days:
        current.semester2Days ??
        current.semesterTwoDays ??
        params.semester2Days,
      serviceBonus: current.serviceBonus ?? params.serviceBonusTotal,
      serviceBonusSemester1:
        current.serviceBonusSemester1 ??
        current.serviceBonusSemesterOne ??
        params.serviceBonusSemester1,
      serviceBonusSemester2:
        current.serviceBonusSemester2 ??
        current.serviceBonusSemesterTwo ??
        params.serviceBonusSemester2,
      totalEstimated: current.totalEstimated ?? params.totalEstimated,
      salaryPendingAvailable:
        current.salaryPendingAvailable ?? params.salaryPendingAvailable,
      requestedEndDate: current.requestedEndDate ?? params.requestedEndDate,
      calculationEndDate:
        current.calculationEndDate ?? params.calculationEndDate,
      calculationYear: current.calculationYear ?? params.calculationYear,
      settlementScope: current.settlementScope ?? params.settlementScope,
      salaryPending: current.salaryPending ?? params.salaryPending,
      benefitsTotal: current.benefitsTotal ?? params.benefitsTotal,
      settlementTotalPayable:
        current.settlementTotalPayable ?? params.settlementTotalPayable,
      serviceBonusTotal: current.serviceBonusTotal ?? params.serviceBonusTotal,
      grossSalaryAccrued:
        current.grossSalaryAccrued ?? params.grossSalaryAccrued,
      grossSalaryPaid: current.grossSalaryPaid ?? params.grossSalaryPaid,
      grossSalaryPending:
        current.grossSalaryPending ?? params.grossSalaryPending,
      netSalaryAccrued: current.netSalaryAccrued ?? params.netSalaryAccrued,
      netSalaryPaid: current.netSalaryPaid ?? params.netSalaryPaid,
      netSalaryPending: current.netSalaryPending ?? params.netSalaryPending,
      benefitsProvisioned:
        current.benefitsProvisioned ?? params.benefitsProvisioned,
      benefitsCalculated:
        current.benefitsCalculated ?? params.benefitsCalculated,
      reconciliationDifference:
        current.reconciliationDifference ?? params.reconciliationDifference,
      reconciliationPercent:
        current.reconciliationPercent ?? params.reconciliationPercent,
      benefitsReconciliation:
        current.benefitsReconciliation ?? params.benefitsReconciliation,
    };
  }

  private async calculateAnnualSettlement(
    businessId: string,
    contract: Awaited<ReturnType<PayrollService['getContractForSettlement']>>,
    endDate: Date,
    tx: PayrollTx,
    options: {
      calculationYear?: number;
      salaryConceptsAmount?: number;
      severanceInterestDayBasis?: 360 | 365;
    } = {},
  ) {
    const contractStartDate = this.startOfUtcDay(contract.startDate);
    const requestedEndDate = this.startOfUtcDay(endDate);
    if (requestedEndDate.getTime() < contractStartDate.getTime()) {
      throw new BadRequestException(
        'endDate must be greater than or equal to startDate',
      );
    }

    const calculationYear =
      options.calculationYear ?? requestedEndDate.getUTCFullYear();
    const yearStart = new Date(Date.UTC(calculationYear, 0, 1));
    const yearEnd = new Date(Date.UTC(calculationYear, 11, 31));
    const semester1End = new Date(Date.UTC(calculationYear, 5, 30));
    const semester2Start = new Date(Date.UTC(calculationYear, 6, 1));
    const settlementScope: SettlementScope =
      requestedEndDate.getTime() > yearEnd.getTime()
        ? 'CURRENT_SEMESTER_CUTOFF'
        : 'CURRENT_YEAR';
    const effectiveStartDate = new Date(
      Math.max(contractStartDate.getTime(), yearStart.getTime()),
    );
    const effectiveEndDate =
      settlementScope === 'CURRENT_SEMESTER_CUTOFF'
        ? effectiveStartDate.getTime() <= semester1End.getTime()
          ? semester1End
          : yearEnd
        : new Date(Math.min(requestedEndDate.getTime(), yearEnd.getTime()));
    const calculationEndDate =
      this.normalizeInclusiveSettlementEndDate(effectiveEndDate);
    const causedDays = this.calculateLaborDays30_360(
      effectiveStartDate,
      calculationEndDate,
    );
    if (causedDays < 0) {
      throw new BadRequestException(
        'Settlement has no days in calculation year',
      );
    }

    const daysWorkedSemester1 = this.calculateLaborDaysIntersection30_360(
      effectiveStartDate,
      calculationEndDate,
      yearStart,
      semester1End,
    );
    const daysWorkedSemester2 = this.calculateLaborDaysIntersection30_360(
      effectiveStartDate,
      calculationEndDate,
      semester2Start,
      yearEnd,
    );
    const referenceBenefitDays = causedDays;

    const params = await this.resolvePayrollParameters(
      businessId,
      calculationEndDate,
      tx,
    );
    const salaryMonthly = this.decimal(contract.salaryMonthly);
    const qualifiesForTransport = salaryMonthly.lessThanOrEqualTo(
      params.smmlv.mul(params.transportLimitSmmlv),
    );
    const settlementAllowance = qualifiesForTransport
      ? params.transportAllowance
      : this.decimal(0);
    const settlementTransportAllowance = contract.isRemote
      ? this.decimal(0)
      : settlementAllowance;
    const settlementConnectivityAllowance = contract.isRemote
      ? settlementAllowance
      : this.decimal(0);
    const salaryConceptsAmount = this.decimal(options.salaryConceptsAmount);
    const benefitSettlementBase = salaryMonthly
      .add(settlementTransportAllowance)
      .add(settlementConnectivityAllowance)
      .add(salaryConceptsAmount);
    const vacationBase = salaryMonthly.add(salaryConceptsAmount);
    const benefitDays = this.decimal(referenceBenefitDays);
    const dailySalary = salaryMonthly.div(params.maxWorkedDaysMonth);
    // Informative only. Benefits and accounting continue using their independent
    // legal formulas and bases.
    const hourlyRate = salaryMonthly.div(params.monthlyHours);
    const grossSalaryAccrued = this.decimal(0);
    const netSalaryPaid = this.decimal(0);
    const grossSalaryPaid = this.decimal(0);
    const grossSalaryPending = this.decimal(0);
    const netSalaryAccrued = this.decimal(0);
    const netSalaryPending = this.decimal(0);
    const salaryPaid = this.decimal(0);
    const salaryPending = this.decimal(0);

    const severanceCaused = benefitSettlementBase.mul(benefitDays).div(360);
    const severanceInterestRate = params.severanceInterestRate;
    const severanceInterestDayBasis = 360;
    const severanceInterestCaused = severanceCaused
      .mul(severanceInterestRate)
      .mul(benefitDays)
      .div(severanceInterestDayBasis);
    const serviceBonusSemesterOneCaused = benefitSettlementBase
      .mul(daysWorkedSemester1)
      .div(360);
    const serviceBonusSemesterTwoCaused = benefitSettlementBase
      .mul(daysWorkedSemester2)
      .div(360);
    const serviceBonusCaused = serviceBonusSemesterOneCaused.add(
      serviceBonusSemesterTwoCaused,
    );
    const vacationDaysRaw = benefitDays.mul(15).div(360);
    const vacationDays = vacationDaysRaw.mul(10).ceil().div(10);
    const vacationCaused = vacationBase.mul(benefitDays).div(720);
    const paidPrima = await tx.payrollBenefitPayment.findMany({
      where: {
        businessId,
        employeeId: contract.employeeId,
        contractId: contract.id,
        type: 'PRIMA',
        status: PayrollPaymentStatus.PAID,
        year: calculationYear,
        semester: { in: [1, 2] },
      },
      select: { semester: true, amount: true },
    });
    const paidPrimaForSemester = (semester: number) =>
      paidPrima
        .filter((payment) => payment.semester === semester)
        .reduce(
          (total, payment) => total.add(this.decimal(payment.amount)),
          this.decimal(0),
        );
    const serviceBonusPaidSemesterOne = paidPrimaForSemester(1);
    const serviceBonusPaidSemesterTwo = paidPrimaForSemester(2);
    const serviceBonusPaid = serviceBonusPaidSemesterOne.add(
      serviceBonusPaidSemesterTwo,
    );
    const severancePaid = this.decimal(0);
    const severanceInterestPaid = this.decimal(0);
    const vacationPaid = this.decimal(0);
    // Settlement lines are the monetary source of truth: round each line once,
    // then derive the payable total from those displayed amounts.
    const severance = this.money(severanceCaused);
    const severanceInterest = this.money(severanceInterestCaused);
    const serviceBonusSemesterOne = this.money(
      Prisma.Decimal.max(
        serviceBonusSemesterOneCaused.sub(serviceBonusPaidSemesterOne),
        0,
      ),
    );
    const serviceBonusSemesterTwo = this.money(
      Prisma.Decimal.max(
        serviceBonusSemesterTwoCaused.sub(serviceBonusPaidSemesterTwo),
        0,
      ),
    );
    const serviceBonus = serviceBonusSemesterOne.add(serviceBonusSemesterTwo);
    const vacation = this.money(vacationCaused);
    const benefitsTotal = severance
      .add(severanceInterest)
      .add(serviceBonus)
      .add(vacation);
    const settlementTotalPayable = benefitsTotal;
    const serviceBonusCalculated = serviceBonusCaused;
    const benefitsCalculatedTotal = severanceCaused
      .add(severanceInterestCaused)
      .add(serviceBonusCalculated)
      .add(vacationCaused);
    const benefitsProvisionedTotal = this.decimal(0);
    const benefitsReconciliation = {};
    const reconciliationDifference = this.decimal(0);
    const reconciliationPercent = this.decimal(0);

    const snapshot = {
      ...this.parametersSnapshot(params),
      employeeSnapshot: {
        id: contract.employee.id,
        firstName: contract.employee.firstName,
        lastName: contract.employee.lastName,
        documentType: contract.employee.documentType,
        documentNumber: contract.employee.documentNumber,
        position: contract.employee.position,
      },
      contractSnapshot: {
        id: contract.id,
        contractType: contract.contractType,
        salaryMonthly: contract.salaryMonthly.toString(),
        startDate: contract.startDate.toISOString(),
        endDate: contract.endDate?.toISOString() ?? null,
        paymentCycle: contract.paymentCycle,
        installmentsCount: contract.installmentsCount,
        applyLaw1819: contract.applyLaw1819,
        isRemote: contract.isRemote,
        arlRiskClassId: contract.arlRiskClassId,
      },
      settlementMode: 'ANNUAL_CUTOFF',
      calculationYear,
      settlementYear: calculationYear,
      settlementScope,
      originalContractStartDate: contractStartDate.toISOString(),
      cutoffStartDate: effectiveStartDate.toISOString(),
      effectiveStartDate: effectiveStartDate.toISOString(),
      effectiveEndDate: calculationEndDate.toISOString(),
      settlementDate: calculationEndDate.toISOString(),
      causedDays,
      requestedEndDate: requestedEndDate.toISOString(),
      calculationEndDate: calculationEndDate.toISOString(),
      daysWorkedTotal360: causedDays,
      daysWorkedCurrentYear360: causedDays,
      semester1Days: daysWorkedSemester1,
      semester2Days: daysWorkedSemester2,
      daysWorkedSemester1,
      daysWorkedSemester2,
      serviceBonusSegments: [
        ...(daysWorkedSemester1 > 0
          ? [
              {
                year: calculationYear,
                semester: 1,
                startDate: new Date(
                  Math.max(effectiveStartDate.getTime(), yearStart.getTime()),
                )
                  .toISOString()
                  .slice(0, 10),
                endDate: new Date(
                  Math.min(
                    calculationEndDate.getTime(),
                    semester1End.getTime(),
                  ),
                )
                  .toISOString()
                  .slice(0, 10),
                days: daysWorkedSemester1,
              },
            ]
          : []),
        ...(daysWorkedSemester2 > 0
          ? [
              {
                year: calculationYear,
                semester: 2,
                startDate: new Date(
                  Math.max(
                    effectiveStartDate.getTime(),
                    semester2Start.getTime(),
                  ),
                )
                  .toISOString()
                  .slice(0, 10),
                endDate: new Date(
                  Math.min(calculationEndDate.getTime(), yearEnd.getTime()),
                )
                  .toISOString()
                  .slice(0, 10),
                days: daysWorkedSemester2,
              },
            ]
          : []),
      ],
      daysWorkedForVacation: referenceBenefitDays,
      dailySalary: dailySalary.toString(),
      hourlyRate: hourlyRate.toString(),
      hourlyRateFormula: 'salaryMonthly / monthlyHours',
      hourlyRateSource: 'LEGAL_MONTHLY_HOURS',
      monthlyPayrollHours: params.monthlyHours.toString(),
      salaryMonthly: salaryMonthly.toString(),
      transportAllowance: settlementTransportAllowance.toString(),
      connectivityAllowance: settlementConnectivityAllowance.toString(),
      salaryConceptsAmount: salaryConceptsAmount.toString(),
      benefitSettlementBase: benefitSettlementBase.toString(),
      vacationBase: vacationBase.toString(),
      grossSalaryAccrued: grossSalaryAccrued.toString(),
      grossSalaryPaid: grossSalaryPaid.toString(),
      grossSalaryPending: grossSalaryPending.toString(),
      netSalaryAccrued: netSalaryAccrued.toString(),
      netSalaryPaid: netSalaryPaid.toString(),
      netSalaryPending: netSalaryPending.toString(),
      salaryAccrued: grossSalaryAccrued.toString(),
      salaryPaid: salaryPaid.toString(),
      salaryPending: salaryPending.toString(),
      salaryPendingAvailable: false,
      salaryPendingHiddenReason:
        'MVP annual cutoff does not integrate complete real salary payments.',
      benefitsTotal: benefitsTotal.toString(),
      settlementTotalPayable: settlementTotalPayable.toString(),
      totalEstimated: settlementTotalPayable.toString(),
      serviceBonusTotal: serviceBonus.toString(),
      serviceBonusSemester1: serviceBonusSemesterOne.toString(),
      serviceBonusSemester2: serviceBonusSemesterTwo.toString(),
      benefitsProvisioned: {
        severance: '0',
        severanceInterest: '0',
        serviceBonus: '0',
        vacation: '0',
        total: benefitsProvisionedTotal.toString(),
      },
      benefitsCalculated: {
        severance: severanceCaused.toString(),
        severanceInterest: severanceInterestCaused.toString(),
        serviceBonus: serviceBonusCalculated.toString(),
        vacation: vacationCaused.toString(),
        total: benefitsCalculatedTotal.toString(),
      },
      reconciliationDifference: reconciliationDifference.toString(),
      reconciliationPercent: reconciliationPercent.toString(),
      benefitsReconciliation,
      paidBenefits: {
        severance: severancePaid.toString(),
        severanceInterest: severanceInterestPaid.toString(),
        serviceBonus: serviceBonusPaid.toString(),
        serviceBonusSemester1: serviceBonusPaidSemesterOne.toString(),
        serviceBonusSemester2: serviceBonusPaidSemesterTwo.toString(),
        vacation: vacationPaid.toString(),
      },
      causedBenefits: {
        severance: severanceCaused.toString(),
        severanceInterest: severanceInterestCaused.toString(),
        serviceBonus: serviceBonusCaused.toString(),
        serviceBonusSemester1: serviceBonusSemesterOneCaused.toString(),
        serviceBonusSemester2: serviceBonusSemesterTwoCaused.toString(),
        vacation: vacationCaused.toString(),
      },
      withholdingTax: '0',
      dayCountBasis: '30/360',
      severanceInterestRate: severanceInterestRate.toString(),
      severanceInterestDivisor: severanceInterestDayBasis,
      rawSeverance: severanceCaused.toString(),
      roundedSeverance: severance.toString(),
      rawSeveranceInterest: severanceInterestCaused.toString(),
      roundedSeveranceInterest: severanceInterest.toString(),
      rawServiceBonusSemester1: serviceBonusSemesterOneCaused.toString(),
      roundedServiceBonusSemester1: this.money(
        serviceBonusSemesterOneCaused,
      ).toString(),
      paidServiceBonusSemester1: serviceBonusPaidSemesterOne.toString(),
      pendingServiceBonusSemester1: serviceBonusSemesterOne.toString(),
      rawServiceBonusSemester2: serviceBonusSemesterTwoCaused.toString(),
      roundedServiceBonusSemester2: this.money(
        serviceBonusSemesterTwoCaused,
      ).toString(),
      paidServiceBonusSemester2: serviceBonusPaidSemesterTwo.toString(),
      pendingServiceBonusSemester2: serviceBonusSemesterTwo.toString(),
      rawVacation: vacationCaused.toString(),
      roundedVacation: vacation.toString(),
      roundedTotal: settlementTotalPayable.toString(),
      vacationDaysRaw: vacationDaysRaw.toString(),
      vacationDaysFormula: 'causedDays * 15 / 360',
      vacationDaysRounding: 'CEIL_1_DECIMAL',
      formulas: {
        effectiveStartDate:
          'max(contract.startDate, January 1st of calculationYear)',
        effectiveEndDate:
          'min(requestedEndDate, Dec 31 of calculationYear), or current semester end when requestedEndDate exceeds calculationYear',
        salaryPending:
          'hidden in MVP; complete real payment integration required',
        benefitsTotal:
          'severance + severanceInterest + serviceBonusSemester1 + serviceBonusSemester2 + vacation',
        settlementTotalPayable: 'benefitsTotal',
        severance: 'benefitSettlementBase * causedDays / 360',
        severanceInterest: `severance * severanceInterestRate * causedDays / ${severanceInterestDayBasis}`,
        serviceBonusSemester1: 'benefitSettlementBase * semester1Days / 360',
        serviceBonusSemester2: 'benefitSettlementBase * semester2Days / 360',
        vacationDays: 'causedDays * 15 / 360',
        vacationDaysRounding: 'ceil(vacationDays * 10) / 10',
        hourlyRate: 'salaryMonthly / monthlyHours',
        vacation: 'vacationBase * causedDays / 720',
      },
    } as Prisma.InputJsonObject;

    const lines = [
      this.settlementLine(
        'SEVERANCE',
        'Cesantias',
        severance,
        benefitSettlementBase,
        referenceBenefitDays,
        {
          basis: '30/360',
          formula: 'benefitSettlementBase * causedDays / 360',
          salaryMonthly: salaryMonthly.toString(),
          transportAllowance: settlementTransportAllowance.toString(),
          connectivityAllowance: settlementConnectivityAllowance.toString(),
          salaryConceptsAmount: salaryConceptsAmount.toString(),
          causedAmount: severanceCaused.toString(),
          paidAmount: severancePaid.toString(),
        },
      ),
      this.settlementLine(
        'SEVERANCE_INTEREST',
        'Intereses cesantias',
        severanceInterest,
        severance,
        referenceBenefitDays,
        {
          basis: '30/360',
          interestDayBasis: severanceInterestDayBasis,
          formula: `severance * severanceInterestRate * causedDays / ${severanceInterestDayBasis}`,
          rate: severanceInterestRate.toString(),
          causedAmount: severanceInterestCaused.toString(),
          paidAmount: severanceInterestPaid.toString(),
        },
        severanceInterestRate,
      ),
      this.settlementLine(
        'SERVICE_BONUS_SEMESTER_ONE',
        'Prima de servicios I',
        serviceBonusSemesterOne,
        benefitSettlementBase,
        daysWorkedSemester1,
        {
          basis: '30/360',
          formula: 'benefitSettlementBase * semester1Days / 360',
          salaryMonthly: salaryMonthly.toString(),
          transportAllowance: settlementTransportAllowance.toString(),
          connectivityAllowance: settlementConnectivityAllowance.toString(),
          salaryConceptsAmount: salaryConceptsAmount.toString(),
          causedAmount: serviceBonusSemesterOneCaused.toString(),
          paidAmount: serviceBonusPaidSemesterOne.toString(),
        },
      ),
      this.settlementLine(
        'SERVICE_BONUS_SEMESTER_TWO',
        'Prima de servicios II',
        serviceBonusSemesterTwo,
        benefitSettlementBase,
        daysWorkedSemester2,
        {
          basis: '30/360',
          formula: 'benefitSettlementBase * semester2Days / 360',
          salaryMonthly: salaryMonthly.toString(),
          transportAllowance: settlementTransportAllowance.toString(),
          connectivityAllowance: settlementConnectivityAllowance.toString(),
          salaryConceptsAmount: salaryConceptsAmount.toString(),
          causedAmount: serviceBonusSemesterTwoCaused.toString(),
          paidAmount: serviceBonusPaidSemesterTwo.toString(),
        },
      ),
      this.settlementLine(
        'VACATION',
        'Vacaciones',
        vacation,
        vacationBase,
        referenceBenefitDays,
        {
          basis: '30/360',
          formula: 'vacationBase * causedDays / 720',
          vacationDays: vacationDays.toDecimalPlaces(2).toString(),
          causedAmount: vacationCaused.toString(),
          paidAmount: vacationPaid.toString(),
        },
      ),
    ];

    return {
      startDate: effectiveStartDate,
      endDate: calculationEndDate,
      cutoffStartDate: effectiveStartDate,
      effectiveStartDate,
      effectiveEndDate: calculationEndDate,
      settlementDate: calculationEndDate,
      causedDays,
      requestedEndDate,
      calculationEndDate,
      calculationYear,
      settlementScope,
      totalWorkedDays: causedDays,
      semesterOneDays: daysWorkedSemester1,
      semesterTwoDays: daysWorkedSemester2,
      semester1Days: daysWorkedSemester1,
      semester2Days: daysWorkedSemester2,
      grossSalaryAccrued: this.money(grossSalaryAccrued),
      grossSalaryPaid: this.money(grossSalaryPaid),
      grossSalaryPending: this.money(grossSalaryPending),
      netSalaryAccrued: this.money(netSalaryAccrued),
      netSalaryPaid: this.money(netSalaryPaid),
      netSalaryPending: this.money(netSalaryPending),
      salaryPending: this.money(salaryPending),
      benefitsTotal: this.money(benefitsTotal),
      settlementTotalPayable: this.money(settlementTotalPayable),
      benefitsProvisioned: {
        severance: this.money(this.decimal(0)),
        severanceInterest: this.money(this.decimal(0)),
        serviceBonus: this.money(this.decimal(0)),
        vacation: this.money(this.decimal(0)),
        total: this.money(benefitsProvisionedTotal),
      },
      benefitsCalculated: {
        severance: this.money(severanceCaused),
        severanceInterest: this.money(severanceInterestCaused),
        serviceBonus: this.money(serviceBonusCalculated),
        vacation: this.money(vacationCaused),
        total: this.money(benefitsCalculatedTotal),
      },
      reconciliationDifference: this.money(reconciliationDifference),
      reconciliationPercent: reconciliationPercent.toDecimalPlaces(4),
      benefitsReconciliation,
      severance: this.money(severance),
      severanceInterest: this.money(severanceInterest),
      serviceBonus: this.money(serviceBonus),
      serviceBonusSemester1: this.money(serviceBonusSemesterOne),
      serviceBonusSemester2: this.money(serviceBonusSemesterTwo),
      serviceBonusSemesterOne: this.money(serviceBonusSemesterOne),
      serviceBonusSemesterTwo: this.money(serviceBonusSemesterTwo),
      serviceBonusTotal: this.money(serviceBonus),
      vacation: this.money(vacation),
      vacationDays: vacationDays.toDecimalPlaces(
        2,
        Prisma.Decimal.ROUND_HALF_UP,
      ),
      hourlyRate: hourlyRate.toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP),
      totalAmount: this.money(settlementTotalPayable),
      totalEstimated: this.money(settlementTotalPayable),
      salaryPendingAvailable: false,
      usedParameters: snapshot,
      lines,
    };
  }

  private async createSettlement(
    businessId: string,
    contractId: string,
    type: PayrollSettlementType,
    endDate: Date,
    tx: PayrollTx,
    options: {
      calculationYear?: number;
      salaryConceptsAmount?: number;
      severanceInterestDayBasis?: 360 | 365;
    } = {},
  ) {
    const contract = await this.getContractForSettlement(
      businessId,
      contractId,
      tx,
    );
    const calculated = await this.calculateAnnualSettlement(
      businessId,
      contract,
      endDate,
      tx,
      {
        ...options,
        severanceInterestDayBasis:
          options.severanceInterestDayBasis ??
          (type === PayrollSettlementType.REAL_TERMINATION ? 360 : 365),
      },
    );

    const settlement = await tx.payrollContractSettlement.create({
      data: {
        businessId,
        employeeId: contract.employeeId,
        contractId: contract.id,
        type,
        status: PayrollSettlementStatus.CALCULATED,
        startDate: calculated.startDate,
        endDate: calculated.endDate,
        semesterOneDays: calculated.semesterOneDays,
        semesterTwoDays: calculated.semesterTwoDays,
        totalWorkedDays: calculated.totalWorkedDays,
        severance: calculated.severance,
        severanceInterest: calculated.severanceInterest,
        serviceBonusSemesterOne: calculated.serviceBonusSemesterOne,
        serviceBonusSemesterTwo: calculated.serviceBonusSemesterTwo,
        vacation: calculated.vacation,
        vacationDays: calculated.vacationDays,
        hourlyRate: calculated.hourlyRate,
        totalAmount: calculated.totalAmount,
        usedParameters: calculated.usedParameters,
      },
    });

    await tx.payrollContractSettlementLine.createMany({
      data: calculated.lines.map((line) => ({
        ...line,
        metadata: line.metadata ?? Prisma.JsonNull,
        settlementId: settlement.id,
      })),
    });

    return settlement;
  }

  async simulateContractSettlement(
    businessId: string,
    contractId: string,
    dto: SimulateContractSettlementDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const contract = await this.getContractForSettlement(
        businessId,
        contractId,
        tx,
      );
      const endDate = dto.endDate
        ? this.parseDate(dto.endDate, 'endDate')
        : (contract.endDate ?? new Date());
      const calculated = await this.calculateAnnualSettlement(
        businessId,
        contract,
        endDate,
        tx,
        {
          calculationYear: dto.calculationYear,
          salaryConceptsAmount: dto.salaryConceptsAmount,
        },
      );
      return this.withSettlementComputedFields({
        id: `simulation-${contract.id}-${this.startOfUtcDay(endDate).toISOString().slice(0, 10)}`,
        businessId,
        employeeId: contract.employeeId,
        contractId: contract.id,
        type: PayrollSettlementType.SIMULATION_TO_DATE,
        status: PayrollSettlementStatus.CALCULATED,
        startDate: calculated.startDate,
        endDate: calculated.endDate,
        cutoffStartDate: calculated.cutoffStartDate,
        effectiveStartDate: calculated.effectiveStartDate,
        effectiveEndDate: calculated.effectiveEndDate,
        settlementDate: calculated.settlementDate,
        causedDays: calculated.causedDays,
        semesterOneDays: calculated.semesterOneDays,
        semesterTwoDays: calculated.semesterTwoDays,
        totalWorkedDays: calculated.totalWorkedDays,
        requestedEndDate: calculated.requestedEndDate,
        calculationEndDate: calculated.calculationEndDate,
        calculationYear: calculated.calculationYear,
        settlementScope: calculated.settlementScope,
        salaryPending: calculated.salaryPending,
        benefitsTotal: calculated.benefitsTotal,
        settlementTotalPayable: calculated.settlementTotalPayable,
        totalEstimated: calculated.totalEstimated,
        salaryPendingAvailable: calculated.salaryPendingAvailable,
        serviceBonus: calculated.serviceBonus,
        serviceBonusTotal: calculated.serviceBonusTotal,
        grossSalaryAccrued: calculated.grossSalaryAccrued,
        grossSalaryPaid: calculated.grossSalaryPaid,
        grossSalaryPending: calculated.grossSalaryPending,
        netSalaryAccrued: calculated.netSalaryAccrued,
        netSalaryPaid: calculated.netSalaryPaid,
        netSalaryPending: calculated.netSalaryPending,
        benefitsProvisioned: calculated.benefitsProvisioned,
        benefitsCalculated: calculated.benefitsCalculated,
        reconciliationDifference: calculated.reconciliationDifference,
        reconciliationPercent: calculated.reconciliationPercent,
        benefitsReconciliation: calculated.benefitsReconciliation,
        severance: calculated.severance,
        severanceInterest: calculated.severanceInterest,
        serviceBonusSemester1: calculated.serviceBonusSemester1,
        serviceBonusSemester2: calculated.serviceBonusSemester2,
        serviceBonusSemesterOne: calculated.serviceBonusSemesterOne,
        serviceBonusSemesterTwo: calculated.serviceBonusSemesterTwo,
        vacation: calculated.vacation,
        vacationDays: calculated.vacationDays,
        hourlyRate: calculated.hourlyRate,
        totalAmount: calculated.totalAmount,
        usedParameters: calculated.usedParameters,
        employee: contract.employee,
        contract,
        lines: calculated.lines,
        preview: true,
        confirmationBlocker: await this.settlementConfirmationBlocker(
          businessId,
          {
            contractId: contract.id,
            employeeId: contract.employeeId,
            endDate: calculated.endDate,
            contract,
            lines: calculated.lines,
          },
          tx,
        ),
      });
    });
  }

  private assertContractTerminationEnabled() {
    if (!this.featureFlags.payrollContractTerminationEnabled) {
      throw new ConflictException({
        code: 'CONTRACT_TERMINATION_DISABLED',
        message: CONTRACT_TERMINATION_DISABLED_MESSAGE,
      });
    }
  }

  /**
   * The final salary must already be processed, and with the same end date the
   * termination will use, so the employee is never dropped early nor paid for
   * days after leaving. Read-only: never recalculates anything.
   */
  private async assertFinalPayrollCalculated(
    businessId: string,
    contract: {
      id: string;
      paymentCycle: PayrollPaymentCycle;
      startDate: Date;
    },
    endDate: Date,
    tx: PayrollTx,
  ) {
    const year = endDate.getUTCFullYear();
    const month = endDate.getUTCMonth() + 1;
    if (
      this.payrollMonthIndex(year, month) <
      this.payrollMonthIndex(
        PERIODIC_PAYROLL_MINIMUM.year,
        PERIODIC_PAYROLL_MINIMUM.month,
      )
    ) {
      return;
    }
    const endKey = this.startOfUtcDay(endDate).getTime();
    // Installments the employee actually worked in the final month.
    const installments =
      contract.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? [1, 2] : [1];
    for (const installmentNumber of installments) {
      const ref = {
        year,
        month,
        paymentCycle: contract.paymentCycle,
        installmentNumber,
      };
      const { from, to } = this.periodBounds(ref);
      if (
        from.getTime() > endKey ||
        to.getTime() <= this.startOfUtcDay(contract.startDate).getTime()
      ) {
        continue;
      }
      const label = `${String(month).padStart(2, '0')}/${year}${contract.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? ` (quincena ${installmentNumber})` : ''}`;
      const runs = await tx.payrollRun.findMany({
        where: {
          businessId,
          contractId: contract.id,
          period: {
            year,
            month,
            paymentCycle: contract.paymentCycle,
            ...(contract.paymentCycle === PayrollPaymentCycle.BIWEEKLY
              ? { installmentNumber }
              : {}),
          },
        },
        select: {
          postedAt: true,
          usedParameters: true,
          period: { select: { status: true } },
        },
      });
      if (!runs.length) {
        throw new BadRequestException({
          code: 'FINAL_PAYROLL_REQUIRED',
          message: `Calculá la nómina de ${label} de este empleado antes de confirmar la desvinculación.`,
        });
      }
      const lastDayInPeriod = to.getTime() - 24 * 60 * 60 * 1000;
      const expected = Math.min(endKey, lastDayInPeriod);
      for (const run of runs) {
        const snapshot = (run.usedParameters as Prisma.JsonObject | null)
          ?.contractSnapshot as Prisma.JsonObject | undefined;
        // Old runs without the snapshot key cannot be verified: never assume valid.
        const verifiable = !!snapshot && 'endDate' in snapshot;
        const snapshotEnd =
          verifiable && typeof snapshot.endDate === 'string'
            ? this.startOfUtcDay(new Date(snapshot.endDate)).getTime()
            : Infinity;
        if (verifiable && Math.min(snapshotEnd, lastDayInPeriod) === expected) {
          continue;
        }
        const posted =
          !!run.postedAt ||
          run.period.status === PayrollPeriodStatus.POSTED ||
          run.period.status === PayrollPeriodStatus.CLOSED;
        if (posted) {
          throw new ConflictException({
            code: 'FINAL_PAYROLL_POSTED_MISMATCH',
            message: verifiable
              ? `La nómina de ${label} ya fue contabilizada con otra fecha de finalización. No se puede confirmar la desvinculación con esta fecha.`
              : `La nómina de ${label} ya fue contabilizada y no registra la fecha de finalización usada. No se puede verificar ni confirmar la desvinculación.`,
          });
        }
        throw new BadRequestException({
          code: 'FINAL_PAYROLL_OUTDATED',
          message: `La nómina de ${label} se calculó con otra fecha de finalización. Registrá esta fecha en el contrato y recalculá esa nómina antes de confirmar la desvinculación.`,
        });
      }
    }
  }

  async createContractSettlement(
    businessId: string,
    contractId: string,
    dto: CreateContractSettlementDto,
  ) {
    this.assertContractTerminationEnabled();
    const endDate = this.parseDate(dto.endDate, 'endDate');
    const terminationNote =
      this.normalizeNullableText(dto.terminationNote) ?? null;
    if (
      dto.terminationReason === PayrollTerminationReason.OTHER &&
      !terminationNote
    ) {
      throw new BadRequestException(
        'Describí el motivo cuando seleccionás «Otro motivo».',
      );
    }
    const today = this.startOfUtcDay(this.operationalPaymentDate());
    if (this.startOfUtcDay(endDate).getTime() > today.getTime()) {
      throw new BadRequestException({
        code: 'TERMINATION_DATE_IN_FUTURE',
        message:
          'La desvinculación solo puede confirmarse a partir de la fecha de finalización. Podés simular la liquidación con fechas futuras.',
      });
    }

    return this.prisma
      .$transaction(async (tx) => {
      const contract = await this.getContractForSettlement(
        businessId,
        contractId,
        tx,
      );
      if (
        this.startOfUtcDay(endDate).getTime() <
        this.startOfUtcDay(contract.startDate).getTime()
      ) {
        throw new BadRequestException(
          'endDate must be greater than or equal to startDate',
        );
      }

      const existing = await tx.payrollContractSettlement.findFirst({
        where: {
          businessId,
          contractId,
          type: PayrollSettlementType.REAL_TERMINATION,
          status: {
            in: [
              PayrollSettlementStatus.CALCULATED,
              PayrollSettlementStatus.POSTED,
            ],
          },
        },
      });
      if (existing) {
        throw new ConflictException('Contract already has a real settlement');
      }
      await this.assertFinalPayrollCalculated(businessId, contract, endDate, tx);

      const settlement = await this.createSettlement(
        businessId,
        contractId,
        PayrollSettlementType.REAL_TERMINATION,
        endDate,
        tx,
        {
          calculationYear: dto.calculationYear,
          salaryConceptsAmount: dto.salaryConceptsAmount,
          severanceInterestDayBasis: 360,
        },
      );

      await tx.employeeContract.update({
        where: { id: contractId },
        data: { endDate: this.startOfUtcDay(endDate), isActive: false },
      });
      // Archive in the same transaction: history (runs, contracts, settlements) is kept.
      await tx.employee.update({
        where: { id: contract.employeeId },
        data: { isActive: false },
      });

      const persisted = await tx.payrollContractSettlement.findUnique({
        where: { id: settlement.id },
        include: { employee: true, contract: true, lines: true },
      });
      if (!persisted) throw new NotFoundException('Settlement not found');

      await this.ensureDefaultPayrollAccountingMappingsForBusiness(
        businessId,
        tx,
      );

      const accountingReconciliation =
        await this.recreateSettlementAccountingMovements(
          businessId,
          persisted,
          tx,
        );

      const posted = await tx.payrollContractSettlement.update({
        where: { id: settlement.id },
        data: {
          status: PayrollSettlementStatus.POSTED,
          postedAt: new Date(),
          usedParameters: {
            ...(persisted.usedParameters as Prisma.JsonObject),
            accountingReconciliation,
          },
          terminationReason: dto.terminationReason,
          terminationNote,
        },
        include: { employee: true, contract: true, lines: true },
      });
      return this.withSettlementComputedFields(posted);
      })
      .catch((error: unknown) => {
        // Partial unique index: a concurrent request already settled this contract.
        if (this.isUniqueError(error)) {
          throw new ConflictException('Contract already has a real settlement');
        }
        throw error;
      });
  }

  async listContractSettlements(
    businessId: string,
    query: QueryContractSettlementsDto,
  ) {
    const settlements = await this.prisma.payrollContractSettlement.findMany({
      where: {
        businessId,
        employeeId: query.employeeId,
        contractId: query.contractId,
        status: query.status,
        type: query.type,
      },
      orderBy: { calculatedAt: 'desc' },
      include: { employee: true, contract: true },
    });
    return settlements.map((settlement) =>
      this.withSettlementComputedFields(settlement),
    );
  }

  async getContractSettlement(businessId: string, id: string) {
    const settlement = await this.prisma.payrollContractSettlement.findFirst({
      where: { id, businessId },
      include: { employee: true, contract: true, lines: true },
    });
    if (!settlement) throw new NotFoundException('Settlement not found');
    return this.withSettlementComputedFields(settlement);
  }

  /**
   * Splits each settlement line into the liability this contract already has on
   * the books for the settlement year (posted movements only) and the adjustment
   * still to recognize. Throws a {code, message} conflict whenever that cannot be
   * determined unambiguously, so the entry never duplicates nor guesses provisions.
   */
  private async settlementAccountingReconciliation(
    businessId: string,
    settlement: {
      contractId: string;
      employeeId: string;
      endDate: Date;
      contract: { startDate: Date };
      lines: { code: string; name: string; amount: unknown }[];
    },
    tx: PayrollTx,
  ) {
    const blocked = (code: string, message: string) =>
      new ConflictException({ code, message });
    const ambiguous = () =>
      blocked(
        'SETTLEMENT_PROVISIONS_AMBIGUOUS',
        'No se pueden identificar con certeza las provisiones registradas de este contrato. Requiere revisión contable antes de confirmar.',
      );
    const end = this.startOfUtcDay(settlement.endDate);
    const year = end.getUTCFullYear();
    const contractStart = this.startOfUtcDay(settlement.contract.startDate);

    // Replaced contracts carry no link to this one and the settlement formulas
    // only cover this contract: their benefits would be silently left out.
    const replaced = await tx.employeeContract.findMany({
      where: {
        businessId,
        employeeId: settlement.employeeId,
        id: { not: settlement.contractId },
        startDate: { lt: contractStart },
        settlements: {
          none: {
            type: PayrollSettlementType.REAL_TERMINATION,
            status: {
              in: [
                PayrollSettlementStatus.CALCULATED,
                PayrollSettlementStatus.POSTED,
              ],
            },
          },
        },
      },
      select: { endDate: true, _count: { select: { payrollRuns: true } } },
    });
    if (
      replaced.some(
        (contract) =>
          contract._count.payrollRuns > 0 ||
          (contract.endDate ?? contractStart).getTime() >= Date.UTC(year, 0, 1),
      )
    ) {
      throw blocked(
        'SETTLEMENT_REPLACED_CONTRACT',
        'Este empleado tiene un contrato anterior reemplazado sin liquidar y la liquidación definitiva no incluiría sus prestaciones. Requiere revisión antes de confirmar.',
      );
    }

    const runs = await tx.payrollRun.findMany({
      where: { businessId, contractId: settlement.contractId },
      select: {
        id: true,
        period: {
          select: {
            year: true,
            month: true,
            paymentCycle: true,
            installmentNumber: true,
          },
        },
      },
    });
    for (const run of runs) {
      if (run.period.year < year) {
        throw blocked(
          'SETTLEMENT_PRIOR_YEAR_PAYROLL',
          `La liquidación definitiva cubre solo ${year} y este contrato tiene nóminas de años anteriores. Requiere revisión antes de confirmar.`,
        );
      }
      if (this.periodBounds(run.period).from.getTime() > end.getTime()) {
        throw blocked(
          'SETTLEMENT_PAYROLL_AFTER_END',
          'Hay nóminas de este empleado calculadas después de la fecha de finalización. Corregilas antes de confirmar.',
        );
      }
    }

    const recognized = new Map<string, Prisma.Decimal>();
    const add = (code: string, amount: Prisma.Decimal) =>
      recognized.set(
        code,
        (recognized.get(code) ?? this.decimal(0)).add(amount),
      );
    const primaCode = (semester: number) =>
      semester <= 1
        ? 'SERVICE_BONUS_SEMESTER_ONE'
        : 'SERVICE_BONUS_SEMESTER_TWO';

    const runMovements = runs.length
      ? await tx.accountingMovement.findMany({
          where: {
            businessId,
            originId: { in: runs.map((run) => run.id) },
            originType: {
              in: [
                AccountingMovementOriginType.PAYROLL_RUN,
                'PAYROLL_COMPLEMENTARY_RUN' as AccountingMovementOriginType,
              ],
            },
          },
          select: {
            originId: true,
            accountingRole: true,
            metadata: true,
            amount: true,
          },
        })
      : [];
    for (const run of runs) {
      const own = runMovements.filter((item) => item.originId === run.id);
      if (!own.length) {
        // Unposted runs are still replaceable drafts: their provisions are not on
        // the books yet and would be posted again after the settlement.
        const label = `${String(run.period.month).padStart(2, '0')}/${run.period.year}${run.period.paymentCycle === PayrollPaymentCycle.BIWEEKLY ? ` (quincena ${run.period.installmentNumber})` : ''}`;
        throw blocked(
          'SETTLEMENT_PAYROLL_NOT_POSTED',
          `Liquidá (contabilizá) la nómina de ${label} antes de confirmar la desvinculación: la liquidación descuenta las provisiones ya registradas.`,
        );
      }
      const provisionLine: Record<string, string> = {
        SEVERANCE_CREDIT: 'SEVERANCE',
        SEVERANCE_INTEREST_CREDIT: 'SEVERANCE_INTEREST',
        VACATION_CREDIT: 'VACATION',
        SERVICE_BONUS_CREDIT: primaCode(run.period.month <= 6 ? 1 : 2),
      };
      for (const movement of own) {
        const role =
          movement.accountingRole ??
          ((movement.metadata as Prisma.JsonObject | null)?.accountingRole as
            | string
            | undefined);
        if (!role) throw ambiguous();
        if (provisionLine[role]) {
          add(provisionLine[role], this.decimal(movement.amount));
        }
      }
    }

    // Paid prima reduces the liability; prima regularizations increased it.
    const benefitPayments = await tx.payrollBenefitPayment.findMany({
      where: {
        businessId,
        contractId: settlement.contractId,
        status: PayrollPaymentStatus.PAID,
        OR: [{ year }, { year: null }],
      },
      select: { id: true, type: true, semester: true },
    });
    if (
      benefitPayments.some(
        (payment) =>
          payment.type !== 'PRIMA' ||
          (payment.semester !== 1 && payment.semester !== 2),
      )
    ) {
      throw ambiguous();
    }
    const legacyPrefix = `INITIAL_BENEFIT_REGULARIZATION:${settlement.employeeId}:`;
    const benefitMovements = await tx.accountingMovement.findMany({
      where: {
        businessId,
        OR: [
          {
            originType: AccountingMovementOriginType.PAYROLL_BENEFIT_PAYMENT,
            originId: { in: benefitPayments.map((payment) => payment.id) },
            nature: MovementNature.DEBIT,
          },
          {
            originType:
              'PAYROLL_INITIAL_BALANCE' as AccountingMovementOriginType,
            originId: {
              in: [1, 2].flatMap((semester) => [
                this.initialBenefitRegularizationOriginId(
                  settlement.contractId,
                  'PRIMA',
                  year,
                  semester,
                ),
                this.roundingBenefitRegularizationOriginId(
                  settlement.contractId,
                  'PRIMA',
                  year,
                  semester,
                ),
                `${legacyPrefix}PRIMA:${year}:${semester}`,
              ]),
            },
            nature: MovementNature.CREDIT,
          },
        ],
      },
      select: { originId: true, amount: true },
    });
    for (const movement of benefitMovements) {
      const originId = movement.originId ?? '';
      const payment = benefitPayments.find((item) => item.id === originId);
      if (payment) {
        add(primaCode(payment.semester!), this.decimal(movement.amount).neg());
        continue;
      }
      // Employee-level legacy key: cannot be attributed to a single contract.
      if (originId.startsWith(legacyPrefix)) throw ambiguous();
      add(primaCode(Number(originId.slice(-1))), this.decimal(movement.amount));
    }

    return settlement.lines.map((line) => {
      const obligation = this.money(this.decimal(line.amount));
      const alreadyRecognized = this.money(
        recognized.get(line.code) ?? this.decimal(0),
      );
      return {
        code: line.code,
        name: line.name,
        obligation,
        alreadyRecognized,
        // Negative = excess provision (e.g. monthly 12% severance interest on a
        // partial year), reversed against the same accounts; approved 2026-11-30.
        adjustment: obligation.sub(alreadyRecognized),
      };
    });
  }

  /** Simulation only: the blocker the definitive confirmation would raise, if any. */
  private async settlementConfirmationBlocker(
    ...args: Parameters<PayrollService['settlementAccountingReconciliation']>
  ) {
    try {
      await this.settlementAccountingReconciliation(...args);
      return null;
    } catch (error) {
      if (error instanceof ConflictException) {
        return error.getResponse() as { code: string; message: string };
      }
      throw error;
    }
  }

  private async recreateSettlementAccountingMovements(
    businessId: string,
    settlement: {
      id: string;
      contractId: string;
      employeeId: string;
      endDate: Date;
      usedParameters?: unknown;
      contract: { startDate: Date };
      employee: { firstName: string; lastName: string };
      lines: { code: string; name: string; amount: Prisma.Decimal }[];
    },
    tx: PayrollTx,
  ) {
    const reconciliation = await this.settlementAccountingReconciliation(
      businessId,
      settlement,
      tx,
    );
    await tx.accountingMovement.deleteMany({
      where: {
        businessId,
        originType: AccountingMovementOriginType.PAYROLL_SETTLEMENT,
        originId: settlement.id,
      },
    });

    const mappings = await tx.payrollAccountingMapping.findMany({
      where: {
        businessId,
        isActive: true,
        conceptCode: { in: settlement.lines.map((line) => line.code) },
      },
    });

    const movements: Prisma.AccountingMovementCreateManyInput[] = [];
    const missingMappings = new Set<string>();
    const employeeName = `${settlement.employee.firstName} ${settlement.employee.lastName}`;
    const settlementParams = (settlement.usedParameters ?? {}) as Record<
      string,
      unknown
    >;
    const settlementDate = settlementParams.settlementDate
      ? new Date(String(settlementParams.settlementDate))
      : (settlement.endDate ?? new Date(0));
    const settlementAccountingDate = businessDateAtCurrentTime(
      settlementDate.toISOString().slice(0, 10),
    );
    if (!settlementAccountingDate) {
      throw new BadRequestException('Settlement accounting date is invalid');
    }
    for (const line of reconciliation) {
      // Only the difference against what posted movements already recognized.
      if (line.adjustment.equals(0)) continue;
      const reversal = line.adjustment.lessThan(0);
      const lineMappings = mappings.filter(
        (mapping) => mapping.conceptCode === line.code,
      );
      if (!lineMappings.length) {
        missingMappings.add(line.code);
        continue;
      }

      let createdMovementForLine = false;
      for (const mapping of lineMappings) {
        const accountCode = mapping.accountCode.trim();
        if (accountCode.length !== 4 && accountCode.length !== 6) {
          missingMappings.add(line.code);
          continue;
        }
        createdMovementForLine = true;
        movements.push({
          businessId,
          pucCuentaCode: accountCode.length === 4 ? accountCode : undefined,
          pucSubcuentaId: accountCode.length === 6 ? accountCode : undefined,
          amount: line.adjustment.abs(),
          nature:
            (mapping.side === PayrollAccountingSide.DEBIT) !== reversal
              ? MovementNature.DEBIT
              : MovementNature.CREDIT,
          date: settlementAccountingDate,
          detail: `Liquidacion contrato ${employeeName} - ${line.name}${reversal ? ' (reverso provision en exceso)' : ''}`,
          originType: AccountingMovementOriginType.PAYROLL_SETTLEMENT,
          originId: settlement.id,
          accountingRole: `${line.code}_${mapping.side}`,
          metadata: {
            obligation: line.obligation.toFixed(0),
            alreadyRecognized: line.alreadyRecognized.toFixed(0),
            adjustment: line.adjustment.toFixed(0),
          },
        });
      }
      if (!createdMovementForLine) {
        missingMappings.add(line.code);
      }
    }

    if (missingMappings.size) {
      throw new BadRequestException(
        `No hay cuentas contables configuradas para liquidacion de contrato: ${Array.from(missingMappings).sort().join(', ')}`,
      );
    }

    const balanced = this.balanceAccountingMovementsForRounding(movements);
    const totals = balanced.totals;

    if (!totals.debit.equals(totals.credit)) {
      throw new BadRequestException(
        `El asiento contable de liquidacion de contrato no esta balanceado. Debitos=${totals.debit.toFixed(2)} Creditos=${totals.credit.toFixed(2)}`,
      );
    }

    if (movements.length) {
      await tx.accountingMovement.createMany({ data: movements });
    }
    // Kept on the settlement so the report explains the entry even when it is zero.
    return reconciliation.map((line) => ({
      code: line.code,
      obligation: line.obligation.toFixed(0),
      alreadyRecognized: line.alreadyRecognized.toFixed(0),
      adjustment: line.adjustment.toFixed(0),
    }));
  }

  async postContractSettlement(businessId: string, id: string) {
    this.assertContractTerminationEnabled();
    return this.prisma.$transaction(async (tx) => {
      const settlement = await tx.payrollContractSettlement.findFirst({
        where: { id, businessId },
        include: { employee: true, contract: true, lines: true },
      });
      if (!settlement) throw new NotFoundException('Settlement not found');
      if (settlement.type !== PayrollSettlementType.REAL_TERMINATION) {
        throw new BadRequestException(
          'Only real termination settlements can be posted',
        );
      }
      if (settlement.status !== PayrollSettlementStatus.CALCULATED) {
        throw new BadRequestException(
          'Only CALCULATED settlements can be posted',
        );
      }
      if (settlement.postedAt) {
        throw new ConflictException('Settlement already posted');
      }

      const accountingReconciliation =
        await this.recreateSettlementAccountingMovements(
          businessId,
          settlement,
          tx,
        );

      const posted = await tx.payrollContractSettlement.update({
        where: { id },
        data: {
          status: PayrollSettlementStatus.POSTED,
          postedAt: new Date(),
          usedParameters: {
            ...(settlement.usedParameters as Prisma.JsonObject),
            accountingReconciliation,
          },
        },
        include: { employee: true, contract: true, lines: true },
      });
      return this.withSettlementComputedFields(posted);
    });
  }
}
