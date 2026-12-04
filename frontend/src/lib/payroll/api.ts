import { AppApiError, api } from "@/src/lib/api";

export type MoneyLike = number | string | null | undefined;

export type Employee = {
  id: string;
  firstName: string;
  lastName: string;
  documentNumber?: string | null;
  position?: string | null;
  email?: string | null;
  phone?: string | null;
  isActive?: boolean;
  contracts?: Contract[];
};

export type Contract = {
  id: string;
  employeeId?: string;
  salaryMonthly?: MoneyLike;
  startDate?: string;
  endDate?: string | null;
  isRemote?: boolean;
  applyLaw1819?: boolean;
  arlRiskClassId?: string | null;
  arlRiskClass?: ArlRiskClass | null;
  contractType?: "INDEFINITE" | "FIXED_TERM" | string;
  paymentCycle?: "MONTHLY" | "BIWEEKLY" | string;
  isActive?: boolean;
};

export type PayrollPeriod = {
  id: string;
  year: number;
  month: number;
  paymentCycle: "MONTHLY" | "BIWEEKLY" | string;
  installmentNumber?: number;
  status: string;
};

export type PayrollOvertimeCalculationMode =
  | "SURCHARGE_ONLY"
  | "FULL_HOUR_FACTOR";

export type PayrollOvertimeRate = {
  code: OvertimeType;
  name: string;
  legalPercentage: MoneyLike;
  totalFactor: MoneyLike;
  payableMultiplier: MoneyLike;
  calculationMode: PayrollOvertimeCalculationMode;
};

export type PayrollLegalParameter = {
  id: string;
  legalCode: string;
  version: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  weeklyHours: MoneyLike;
  monthlyHours: MoneyLike;
  overtimeRates: PayrollOvertimeRate[];
};

export type PayrollBusinessConfig = {
  globalFallback: PayrollLegalParameter | null;
  ignoredLegacyLegalOverrides: string[];
};

export type PayrollRunUsedParameters = Record<string, unknown> & {
  serviceBonusPreview?: MoneyLike;
  serviceBonusProjected?: MoneyLike;
  loanDeduction?: MoneyLike;
  otherDeductions?: MoneyLike;
  deductionsBreakdown?: {
    loanDeduction?: MoneyLike;
    otherDeductions?: MoneyLike;
  };
};

export type PayrollRun = {
  id: string;
  workedDays?: number;
  payrollPeriodId?: string;
  postedAt?: string | null;
  employeeId: string;
  contractId: string;
  employee: Employee;
  contract?: Contract | null;
  baseSalary?: MoneyLike;
  salaryEarned: MoneyLike;
  transportAllowance: MoneyLike;
  connectivityAllowance?: MoneyLike;
  grossIncome?: MoneyLike;
  commissions: MoneyLike;
  nonSalaryBonus: MoneyLike;
  overtimeAmount: MoneyLike;
  employeeHealth: MoneyLike;
  employeePension: MoneyLike;
  solidarityFund: MoneyLike;
  withholdingTax: MoneyLike;
  loanDeduction?: MoneyLike;
  otherDeductions?: MoneyLike;
  totalEmployeeDeductions?: MoneyLike;
  netPay: MoneyLike;
  employerHealth: MoneyLike;
  employerPension: MoneyLike;
  employerArl: MoneyLike;
  compensationFund: MoneyLike;
  sena: MoneyLike;
  icbf: MoneyLike;
  severance: MoneyLike;
  severanceInterest: MoneyLike;
  serviceBonus: MoneyLike;
  vacation: MoneyLike;
  totalBenefits?: MoneyLike;
  realEmployerCost: MoneyLike;
  usedParameters?: PayrollRunUsedParameters;
  payments?: PayrollPayment[];
  preview?: boolean;
  estimatedSegments?: { slot: "Q1" | "Q2"; netPay: MoneyLike; realEmployerCost: MoneyLike }[];
  warnings?: string[];
};

export type PayrollPayment = {
  id: string;
  payrollRunId: string;
  employeeId: string;
  contractId: string;
  installmentNumber?: number | null;
  paymentCycle: "MONTHLY" | "BIWEEKLY" | string;
  type: "SALARY_PAYMENT" | "ADVANCE" | "ADJUSTMENT" | string;
  status: "PENDING" | "PAID" | "CANCELLED" | string;
  amount: MoneyLike;
  paidAt?: string | null;
  paymentMethod?: "CASH" | "BANK_TRANSFER" | "OTHER" | string | null;
  notes?: string | null;
  batchId?: string | null;
};

export type PayrollPaymentBatchResult = {
  batchId: string;
  payrollPeriodId: string;
  paymentCycle: "MONTHLY" | "BIWEEKLY" | string;
  installmentNumber?: number | null;
  paymentCount: number;
  totalPaid: MoneyLike;
  payments: PayrollPayment[];
};

export type PayrollPaymentCandidate = {
  payrollRunId: string;
  employeeId: string;
  employeeName: string;
  identification?: string | null;
  position?: string | null;
  contractId: string;
  netPay: MoneyLike;
  paymentId?: string | null;
  paymentStatus?: PayrollPayment["status"] | null;
  eligible: boolean;
  blockedReason?: string | null;
};

export type PreparedPayrollPeriod = {
  payrollPeriodId: string;
  status: PayrollPeriod["status"];
  paymentCycle: "MONTHLY" | "BIWEEKLY";
  installmentNumber?: number | null;
  runs: PayrollPaymentCandidate[];
};

/** Runs calculated automatically for an employee; never posted or paid. */
export type PayrollGenerationResult = {
  created: Array<{ runId: string; payrollPeriodId: string; year: number; month: number; paymentCycle: "MONTHLY" | "BIWEEKLY"; installmentNumber: number | null }>;
  pending: Array<{ year: number; month: number; paymentCycle: "MONTHLY" | "BIWEEKLY"; installmentNumber: number | null; reason: string }>;
  error: string | null;
};

export type PayrollPreparationCandidate = {
  employeeId: string;
  contractId: string;
  firstName: string;
  lastName: string;
  identification?: string | null;
  position?: string | null;
  monthlySalary: MoneyLike;
  payrollRunId?: string | null;
  canComplement?: boolean;
  eligible: boolean;
  blockedReason?: string | null;
};

export type PayrollPreparationCandidatesResult = {
  year: number;
  month: number;
  paymentCycle: "MONTHLY" | "BIWEEKLY";
  installmentNumber?: number | null;
  candidates: PayrollPreparationCandidate[];
};

export type Settlement = {
  id: string;
  /** Simulation only: why the definitive confirmation would be rejected. */
  confirmationBlocker?: { code: string; message: string } | null;
  employeeId: string;
  contractId: string;
  startDate: string;
  endDate: string;
  cutoffStartDate?: string;
  settlementDate?: string;
  effectiveStartDate?: string;
  effectiveEndDate?: string;
  causedDays?: number;
  semester1Days?: number;
  semester2Days?: number;
  semesterOneDays?: number;
  semesterTwoDays?: number;
  totalWorkedDays: number;
  severance: MoneyLike;
  severanceInterest: MoneyLike;
  serviceBonus?: MoneyLike;
  serviceBonusSemester1?: MoneyLike;
  serviceBonusSemester2?: MoneyLike;
  serviceBonusSemesterOne?: MoneyLike;
  serviceBonusSemesterTwo?: MoneyLike;
  serviceBonusTotal?: MoneyLike;
  vacation: MoneyLike;
  grossSalaryAccrued?: MoneyLike;
  grossSalaryPaid?: MoneyLike;
  grossSalaryPending?: MoneyLike;
  netSalaryAccrued?: MoneyLike;
  netSalaryPaid?: MoneyLike;
  netSalaryPending?: MoneyLike;
  salaryPending?: MoneyLike;
  salaryPendingAvailable?: boolean;
  benefitsTotal?: MoneyLike;
  settlementTotalPayable?: MoneyLike;
  totalEstimated?: MoneyLike;
  benefitsProvisioned?: Record<string, MoneyLike>;
  benefitsCalculated?: Record<string, MoneyLike>;
  reconciliationDifference?: MoneyLike;
  reconciliationPercent?: MoneyLike;
  benefitsReconciliation?: Record<string, unknown>;
  requestedEndDate?: string;
  calculationEndDate?: string;
  calculationYear?: number;
  settlementScope?: "CURRENT_YEAR" | "CURRENT_SEMESTER_CUTOFF" | string;
  totalAmount: MoneyLike;
  vacationDays: MoneyLike;
  hourlyRate: MoneyLike;
  calculatedAt?: string;
  lines?: Array<{ code: string; name: string; amount: MoneyLike }>;
  usedParameters?: Record<string, unknown>;
  preview?: boolean;
  type?: "REAL_TERMINATION" | "SIMULATION_TO_DATE" | string;
  status?: "DRAFT" | "CALCULATED" | "POSTED" | "CANCELLED" | string;
  postedAt?: string | null;
  terminationReason?: PayrollTerminationReason | null;
  terminationNote?: string | null;
  employee?: Pick<Employee, "id" | "firstName" | "lastName" | "documentNumber" | "position">;
  contract?: Pick<Contract, "id" | "startDate" | "endDate" | "isActive">;
};

/** Informative only: never changes settlement amounts or concepts. */
export type PayrollTerminationReason =
  | "CONTRACT_EXPIRATION"
  | "VOLUNTARY_RESIGNATION"
  | "EMPLOYER_TERMINATION"
  | "MUTUAL_AGREEMENT"
  | "OTHER";

export type EmployeeDeletionCheck = {
  employeeId: string;
  contractsCount: number;
  canDelete: boolean;
  /** Untouched automatic payroll drafts removed together with the employee. */
  draftPayrollRuns?: number;
  checks: Array<{ code: string; label: string; count: number }>;
};

export type PayrollBenefitPayment = {
  id: string;
  employeeId: string;
  contractId: string;
  type: "PRIMA" | "CESANTIAS" | "INTERESES_CESANTIAS" | "VACACIONES" | string;
  amount: MoneyLike;
  status: "PENDING" | "PAID" | "CANCELLED" | string;
  paidAt?: string | null;
  notes?: string | null;
  year?: number | null;
  semester?: number | null;
  paymentMethod?: string | null;
};

export type ArlRiskClass = {
  id: string;
  level: number;
  name: string;
  rate?: MoneyLike;
};

export type LiquidatePayrollPeriodResult = {
  period: PayrollPeriod;
  runs: PayrollRun[];
  totalEmployees: number;
  calculatedRuns: number;
  skippedEmployees: Array<{ employeeId: string; reason: string }>;
};



export type OvertimeType =
  | "HORA_EXTRA_DIURNA"
  | "HORA_EXTRA_NOCTURNO"
  | "HORA_ORDINARIA_NOCTURNA"
  | "HORA_EXTRA_DOM_FESTIVO"
  | "HORA_EXTRA_NOCTURNO_DOM_FESTIVO"
  | "HORA_DOMINICAL_FESTIVO"
  | "HORA_DOM_FESTIVO_NOCTURNO";

export type CreateEmployeePayload = {
  firstName: string;
  lastName: string;
  documentNumber: string;
  position?: string;
  email?: string;
  phone?: string;
};

export type UpdateEmployeePayload = Partial<CreateEmployeePayload>;

export type CreateContractPayload = {
  contractType: "INDEFINITE" | "FIXED_TERM";
  salaryMonthly: number;
  startDate: string;
  endDate?: string;
  isRemote: boolean;
  applyLaw1819: boolean;
  paymentCycle: "MONTHLY" | "BIWEEKLY";
  arlRiskClassId: string;
};

export type UpdateContractPayload = Partial<CreateContractPayload> & {
  isActive?: boolean;
};

export type CreatePayrollPeriodPayload = {
  year: number;
  month: number;
  paymentCycle: "MONTHLY" | "BIWEEKLY";
  installmentNumber?: number;
};

export type CalculatePayrollPayload = {
  workedDays: number;
  commissions: number;
  nonSalaryBonus: number;
  loanDeduction?: number;
  otherDeductions: number;
  /** @deprecated UI compatibility only; it is intentionally never sent to the API. */
  overtimeHours?: Array<{ type: OvertimeType; quantity: number }>;
};

export type PayrollEvent = {
  id: string; employeeId: string; payrollPeriodId?: string | null;
  type: "OVERTIME" | string; status: "DRAFT" | "APPROVED" | "APPLIED" | "CANCELLED" | string;
  startDate: string; endDate?: string | null; quantity?: MoneyLike; unit?: "HOURS" | "DAYS" | "MONEY" | null;
  overtimeCode?: OvertimeType | null; amountOverride?: MoneyLike; notes?: string | null;
};

export type CreatePayrollEventPayload = {
  employeeId: string; type: "OVERTIME"; startDate: string; quantity: number;
  unit: "HOURS"; overtimeCode: OvertimeType; notes?: string;
  status?: "DRAFT" | "APPROVED";
};

export type SimulateSettlementPayload = {
  endDate?: string;
  calculationYear?: number;
  salaryConceptsAmount?: number;
};

export type CreateSettlementPayload = {
  endDate: string;
  calculationYear?: number;
  salaryConceptsAmount?: number;
  terminationReason: PayrollTerminationReason;
  terminationNote?: string;
};

export type UpdatePayrollPaymentStatusPayload = {
  status: "PENDING" | "PAID" | "CANCELLED";
  paymentMethod?: "CASH" | "BANK_TRANSFER" | "OTHER";
  paidAt?: string;
  notes?: string;
};

const shouldLogPayroll = process.env.NODE_ENV === "development";

function normalizeNumber(value: string | number | null | undefined) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const normalized = String(value ?? "")
    .replace(/\./g, "")
    .replace(",", ".")
    .trim();
  const parsed = Number(normalized || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function numberValue(value: string | number | null | undefined) {
  return normalizeNumber(value);
}

function nonNegativeNumber(value: string | number | null | undefined) {
  return Math.max(0, normalizeNumber(value));
}

function normalizeCalculatePayrollPayload(
  payload: CalculatePayrollPayload,
): CalculatePayrollPayload {
  const workedDays = Math.trunc(nonNegativeNumber(payload.workedDays));
  return {
    workedDays,
    commissions: nonNegativeNumber(payload.commissions),
    nonSalaryBonus: nonNegativeNumber(payload.nonSalaryBonus),
    loanDeduction: nonNegativeNumber(payload.loanDeduction),
    otherDeductions: nonNegativeNumber(payload.otherDeductions),
  };
}

async function payrollRequest<T>(
  endpoint: string,
  options: RequestInit = {},
): Promise<T> {
  const payload =
    typeof options.body === "string" ? safeJsonParse(options.body) : undefined;
  if (shouldLogPayroll) {
    console.info("[payroll] request", { endpoint, payload });
  }
  try {
    const response = await api<T>(endpoint, options);
    if (shouldLogPayroll) {
      console.info("[payroll] response", { endpoint, response });
    }
    return response;
  } catch (error) {
    // A request cancelled by its caller (e.g. the employee was deleted) is not a failure.
    if (options.signal?.aborted) throw error;
    if (shouldLogPayroll) {
      const appError = error instanceof AppApiError ? error : null;
      const detailsMessage = Array.isArray(appError?.details?.message)
        ? appError?.details?.message.join(" | ")
        : appError?.details?.message;

      const rawParsed = appError?.details?.raw ? safeJsonParse(appError.details.raw) : {};
      const errorCode = appError?.details?.code || (appError as any)?.code || rawParsed?.code || "";
      const isRegularizationConflict = 
        appError?.status === 409 && 
        (errorCode === "INSUFFICIENT_PROVISION_REQUIRES_REGULARIZATION" || errorCode === "INSUFFICIENT_PROVISION_REQUIRED");

      if (isRegularizationConflict) {
        // This is an expected business precondition, not a failed request.
        console.info("[payroll] regularization required", {
          endpoint,
          status: appError?.status,
          code: errorCode,
        });
      } else {
        console.error("[payroll] error", {
          endpoint,
          status: appError?.status,
          message: appError?.message,
          detailsMessage,
          detailsError: appError?.details?.error,
          details: appError?.details,
          payload,
          raw: appError?.raw,
          error: appError ? undefined : error,
        });
      }
    }
    throw error;
  }
}

function safeJsonParse(value: string) {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export const payrollApi = {
  getLegalConfig(year: number, referenceDate: string) {
    return payrollRequest<PayrollBusinessConfig>(
      `/payroll/config/business/${year}?referenceDate=${encodeURIComponent(referenceDate)}`,
    );
  },
  listPeriods() {
    return payrollRequest<PayrollPeriod[]>("/payroll/periods");
  },
  findPeriods(year: number, month: number) {
    return payrollRequest<PayrollPeriod[]>(
      `/payroll/periods?year=${year}&month=${month}`,
    );
  },
  createPeriod(payload: CreatePayrollPeriodPayload) {
    return payrollRequest<PayrollPeriod>("/payroll/periods", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  listEmployees() {
    return payrollRequest<Employee[]>("/payroll/employees?isActive=true");
  },
  // History display only: archived employees must never feed new payroll actions.
  listArchivedEmployees() {
    return payrollRequest<Employee[]>("/payroll/employees?isActive=false");
  },
  getEmployee(employeeId: string) {
    return payrollRequest<Employee>(`/payroll/employees/${employeeId}`);
  },
  createEmployee(payload: CreateEmployeePayload) {
    return payrollRequest<Employee>("/payroll/employees", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  updateEmployee(employeeId: string, payload: UpdateEmployeePayload) {
    return payrollRequest<Employee>(`/payroll/employees/${employeeId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
  deleteEmployee(employeeId: string) {
    return payrollRequest<{ ok: boolean }>(`/payroll/employees/${employeeId}`, {
      method: "DELETE",
    });
  },
  getEmployeeDeletionCheck(employeeId: string) {
    return payrollRequest<EmployeeDeletionCheck>(`/payroll/employees/${employeeId}/deletion-check`);
  },
  hardDeleteEmployee(employeeId: string) {
    return payrollRequest<{ ok: boolean }>(`/payroll/employees/${employeeId}/hard`, {
      method: "DELETE",
    });
  },
  createContract(employeeId: string, payload: CreateContractPayload) {
    return payrollRequest<Contract & { payrollGeneration?: PayrollGenerationResult }>(`/payroll/employees/${employeeId}/contracts`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  ensureEmployeeRuns(employeeId: string, payload: { year: number; month: number }) {
    return payrollRequest<PayrollGenerationResult>(`/payroll/employees/${employeeId}/payroll-runs/ensure`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  listContracts(employeeId: string) {
    return payrollRequest<Contract[]>(`/payroll/employees/${employeeId}/contracts`);
  },
  updateContract(contractId: string, payload: UpdateContractPayload) {
    return payrollRequest<Contract & { payrollGeneration?: PayrollGenerationResult }>(`/payroll/contracts/${contractId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
  deleteContract(contractId: string) {
    return payrollRequest<{ ok: boolean }>(`/payroll/contracts/${contractId}`, {
      method: "DELETE",
    });
  },
  listArlRisks() {
    return payrollRequest<ArlRiskClass[]>("/payroll/arl-risks");
  },
  getPeriod(periodId: string) {
    return payrollRequest<PayrollPeriod>(`/payroll/periods/${periodId}`);
  },
  listRuns(periodId: string) {
    return payrollRequest<PayrollRun[]>(`/payroll/periods/${periodId}/runs`);
  },
  listEvents(periodId: string, employeeId?: string) {
    const query = employeeId ? `?employeeId=${encodeURIComponent(employeeId)}` : "";
    return payrollRequest<PayrollEvent[]>(`/payroll/periods/${periodId}/events${query}`);
  },
  createEvent(periodId: string, payload: CreatePayrollEventPayload) {
    return payrollRequest<PayrollEvent>(`/payroll/periods/${periodId}/events`, {
      method: "POST", body: JSON.stringify(payload),
    });
  },
  updateEvent(eventId: string, payload: Partial<CreatePayrollEventPayload> & { status?: PayrollEvent["status"] }) {
    return payrollRequest<PayrollEvent>(`/payroll/events/${eventId}`, {
      method: "PATCH", body: JSON.stringify(payload),
    });
  },
  listRunPayments(runId: string) {
    return payrollRequest<PayrollPayment[]>(`/payroll/runs/${runId}/payments`);
  },
  updatePaymentStatus(paymentId: string, payload: UpdatePayrollPaymentStatusPayload) {
    return payrollRequest<PayrollPayment>(`/payroll/payments/${paymentId}/status`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
  payPeriodBatch(periodId: string, payload: {
    payrollRunIds: string[];
    paymentMethod: "CASH" | "BANK_TRANSFER";
    paidAt: string;
    notes?: string;
    idempotencyKey: string;
  }) {
    return payrollRequest<PayrollPaymentBatchResult>(`/payroll/periods/${periodId}/payments/batch`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  preparePeriod(payload: {
    year: number;
    month: number;
    paymentCycle: "MONTHLY" | "BIWEEKLY";
    installmentNumber: number | null;
    idempotencyKey: string;
  }) {
    return payrollRequest<PreparedPayrollPeriod>("/payroll/periods/prepare", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  previewPayroll(payload: {
    year: number;
    month: number;
    paymentCycle: "MONTHLY" | "BIWEEKLY";
    installmentNumber: number | null;
  }) {
    return payrollRequest<{
      year: number;
      month: number;
      paymentCycle: "MONTHLY" | "BIWEEKLY";
      installmentNumber: number | null;
      status: "PREVIEW";
      runs: PayrollRun[];
      totals: { netPay: string | number; realEmployerCost: string | number };
    }>("/payroll/preview", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  previewMonthlyOverview(payload: { year: number; month: number }) {
    return payrollRequest<{
      year: number;
      month: number;
      status: "PREVIEW";
      runs: PayrollRun[];
      totals: { netPay: string | number; realEmployerCost: string | number };
    }>("/payroll/preview/monthly-overview", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  confirmPayrollPayment(payload: {
    year: number;
    month: number;
    paymentCycle: "MONTHLY" | "BIWEEKLY";
    installmentNumber: number | null;
    employeeIds: string[];
    paymentMethod: "CASH" | "BANK_TRANSFER";
    idempotencyKey: string;
  }) {
    return payrollRequest<PayrollPaymentBatchResult>("/payroll/payments/confirm", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  listPreparationCandidates(payload: {
    year: number;
    month: number;
    paymentCycle: "MONTHLY" | "BIWEEKLY";
    installmentNumber?: number | null;
  }) {
    const query = new URLSearchParams({
      year: String(payload.year), month: String(payload.month), paymentCycle: payload.paymentCycle,
      ...(payload.installmentNumber ? { installmentNumber: String(payload.installmentNumber) } : {}),
    });
    return payrollRequest<PayrollPreparationCandidatesResult>(`/payroll/periods/preparation-candidates?${query}`);
  },
  calculateEmployee(periodId: string, employeeId: string, payload: CalculatePayrollPayload) {
    const normalizedPayload = normalizeCalculatePayrollPayload(payload);
    return payrollRequest<PayrollRun>(`/payroll/periods/${periodId}/calculate/${employeeId}`, {
      method: "POST",
      body: JSON.stringify(normalizedPayload),
    });
  },
  liquidatePeriod(periodId: string) {
    return payrollRequest<LiquidatePayrollPeriodResult>(`/payroll/periods/${periodId}/runs`, {
      method: "POST",
    });
  },
  calculatePeriod(periodId: string) {
    return payrollRequest(`/payroll/periods/${periodId}/calculate`, {
      method: "POST",
    });
  },
  createComplementaryRun(periodId: string, employeeId: string, payload: { reason?: string } = {}) {
    return payrollRequest<PayrollRun>(
      `/payroll/periods/${periodId}/runs/complementary/${employeeId}`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
  previewEmployee(periodId: string, employeeId: string, payload: CalculatePayrollPayload) {
    const normalizedPayload = normalizeCalculatePayrollPayload(payload);
    return payrollRequest<PayrollRun>(`/payroll/periods/${periodId}/preview/${employeeId}`, {
      method: "POST",
      body: JSON.stringify(normalizedPayload),
    });
  },
  updatePeriodStatus(periodId: string, status: "OPEN" | "CALCULATED" | "POSTED" | "CLOSED") {
    return payrollRequest<PayrollPeriod>(`/payroll/periods/${periodId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
  },
  listSettlements(query: { employeeId?: string } = {}) {
    const qs = query.employeeId ? `?employeeId=${encodeURIComponent(query.employeeId)}` : "";
    return payrollRequest<Settlement[]>(`/payroll/settlements${qs}`);
  },
  getSettlement(id: string) {
    return payrollRequest<Settlement>(`/payroll/settlements/${id}`);
  },
  simulateSettlement(contractId: string, payload: SimulateSettlementPayload = {}, signal?: AbortSignal) {
    return payrollRequest<Settlement>(`/payroll/contracts/${contractId}/settlements/simulate`, {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    });
  },
  createSettlement(contractId: string, payload: CreateSettlementPayload) {
    return payrollRequest<Settlement>(`/payroll/contracts/${contractId}/settlements`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  postSettlement(settlementId: string) {
    return payrollRequest<Settlement>(`/payroll/settlements/${settlementId}/post`, {
      method: "POST",
    });
  },
  listBenefitPayments(contractId: string, signal?: AbortSignal) {
    return payrollRequest<PayrollBenefitPayment[]>(
      `/payroll/contracts/${contractId}/benefit-payments`,
      { signal },
    );
  },
  createBenefitPayment(
    contractId: string,
    payload: {
      type: "PRIMA" | "CESANTIAS" | "INTERESES_CESANTIAS" | "VACACIONES" | string;
      amount: number;
      paidAt?: string | null;
      periodId?: string | null;
      payrollRunId?: string | null;
      status?: "PENDING" | "PAID" | "CANCELLED" | string;
      notes?: string | null;
      year?: number;
      semester?: number;
      paymentMethod?: "CASH" | "BANK_TRANSFER" | "OTHER" | string | null;
      regularizeMissingProvision?: boolean;
    },
  ) {
    return payrollRequest<PayrollBenefitPayment>(
      `/payroll/contracts/${contractId}/benefit-payments`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    );
  },
};
