"use client";

import { createContext, type InputHTMLAttributes, type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useRef } from "react";
import toast from "react-hot-toast";
import {
  AlertCircle,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  ClipboardPlus,
  Edit3,
  FileText,
  Info,
  ListChecks,
  Plus,
  ReceiptText,
  Sparkles,
  Trash2,
  X,
  Wallet,
  ChevronLeft,
  ChevronRight,
  FileCheck2,
  History,
  UserMinus,
} from "lucide-react";

import AppHeader from "@/src/components/layout/AppHeader";
import { PayrollChatActionBar, type PayrollEmployeeFilter } from "@/src/components/payroll/PayrollChatActionBar";
import { MODAL_OPEN_ATTRIBUTE, SheetShell } from "@/src/components/payroll/SheetShell";
import {
  MoneyLine,
  SettlementReportDetail,
  SettlementReportSheet,
  TERMINATION_REASON_LABELS,
  formatSettlementDate,
} from "@/src/components/payroll/SettlementReport";
import CardActionsMenu, { cardMenuActionClass } from "@/src/components/sales/CardActionsMenu";
import { useFeatureFlags } from "@/src/hooks/useFeatureFlags";
import { getBusinessDayKey } from "@/src/lib/businessDate";
import { WhatsappComposer } from "@/src/components/shared/WhatsappComposer";
import { SearchSelect, type SearchSelectOption } from "@/src/components/shared/SearchSelect";
import DayPickerCalendar from "@/src/components/shared/DayPickerCalendar";
import { CustomSelect } from "@/src/components/ui/CustomSelect";
import { formatLocalDateKey } from "@/src/lib/datetime";
import { AppApiError } from "@/src/lib/api";
import { resolveMonthlyHistory } from "@/src/lib/payroll/monthlyHistory";
import { generateCreationId } from "@/src/lib/itemHelpers";
import {
  type ArlRiskClass,
  type CalculatePayrollPayload,
  type Contract,
  type Employee,
  type MoneyLike,
  type OvertimeType,
  type PayrollPeriod,
  type PayrollPreparationCandidate,
  type PayrollEvent,
  type PayrollLegalParameter,
  type PayrollPayment,
  type PayrollRun,
  type Settlement,
  type PayrollBenefitPayment,
  type EmployeeDeletionCheck,
  type PayrollGenerationResult,
  type PayrollTerminationReason,
  numberValue,
  payrollApi,
} from "@/src/lib/payroll/api";
import { classifyEmployeeForPeriod } from "@/src/lib/payroll/periodStatus";
import { cn } from "@/src/lib/utils";

const PAYROLL_OVERTIME_ITEMS: Array<{ type: OvertimeType; label: string }> = [
  { type: "HORA_EXTRA_DIURNA", label: "Extra diurna" },
  { type: "HORA_EXTRA_NOCTURNO", label: "Extra nocturna" },
  { type: "HORA_ORDINARIA_NOCTURNA", label: "Recargo nocturno" },
  { type: "HORA_DOMINICAL_FESTIVO", label: "Dominical/festivo" },
  { type: "HORA_DOM_FESTIVO_NOCTURNO", label: "Dominical/festiva nocturna" },
  { type: "HORA_EXTRA_DOM_FESTIVO", label: "Extra dom/festiva diurna" },
  { type: "HORA_EXTRA_NOCTURNO_DOM_FESTIVO", label: "Extra dom/festiva nocturna" },
];

const PayrollLegalParameterContext = createContext<PayrollLegalParameter | null>(null);

function createIdempotencyKey(prefix: string) {
  return `${prefix}:${generateCreationId()}`;
}

function legalRateHint(rate?: PayrollLegalParameter["overtimeRates"][number]) {
  if (!rate) return "Tasa legal no disponible";
  return `${numberValue(rate.legalPercentage)} % adicional · factor ${numberValue(rate.totalFactor)} · paga ${numberValue(rate.payableMultiplier)} · ${rate.calculationMode}`;
}

function usePayrollOvertimeInputs() {
  const legalParameter = useContext(PayrollLegalParameterContext);
  return useMemo(
    () =>
      PAYROLL_OVERTIME_ITEMS.map((item) => ({
        ...item,
        hint: legalRateHint(
          legalParameter?.overtimeRates.find((rate) => rate.code === item.type),
        ),
      })),
    [legalParameter],
  );
}

const PERIODIC_PAYROLL_MINIMUM = { year: 2026, month: 7 } as const;

function payrollMonthIndex(year: number, month: number) {
  return year * 12 + month - 1;
}

function canPreparePayrollPeriod(year: number, month: number, now = new Date()) {
  const requested = payrollMonthIndex(year, month);
  const minimum = payrollMonthIndex(
    PERIODIC_PAYROLL_MINIMUM.year,
    PERIODIC_PAYROLL_MINIMUM.month,
  );
  const current = payrollMonthIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  return requested >= minimum && requested <= current + 1;
}

function isPeriodicPayrollEnabled(period?: Pick<PayrollPeriod, "year" | "month">) {
  return Boolean(
    period &&
    payrollMonthIndex(period.year, period.month) >=
    payrollMonthIndex(
      PERIODIC_PAYROLL_MINIMUM.year,
      PERIODIC_PAYROLL_MINIMUM.month,
    ),
  );
}

function payrollPeriodReferenceDate(period: PayrollPeriod) {
  const day =
    period.paymentCycle === "BIWEEKLY" && period.installmentNumber === 1
      ? 15
      : new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
  return `${period.year}-${String(period.month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

type WizardStep = 0 | 1 | 2 | 3;

function FieldBlock({
  label,
  children,
  as: Tag = "label",
}: {
  label: string;
  children: ReactNode;
  /** "div" for controls with several buttons, where a <label> would click the first one. */
  as?: "label" | "div";
}) {
  return (
    <Tag className="block">
      <span className="mb-1.5 block px-1 text-[10px] font-medium uppercase tracking-widest text-neutral-400">
        {label}
      </span>
      {children}
    </Tag>
  );
}

const CONTRACT_TYPE_OPTIONS = [
  { value: "INDEFINITE", label: "Indefinido" },
  { value: "FIXED_TERM", label: "Fijo" },
  { value: "TASK", label: "Obra o labor" },
];

// Display only: 0.0696 * 100 prints 6.959999999999999 in floating point.
function arlRateLabel(rate: MoneyLike | undefined) {
  return `${Number((Number(rate ?? 0) * 100).toFixed(4))}%`;
}

function BigInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={cn(
        "h-12 w-full rounded-2xl border border-neutral-200 bg-white px-4 text-sm font-semibold text-neutral-800 outline-none transition placeholder:font-medium placeholder:text-neutral-400 focus:border-emerald-400 focus:bg-white",
        props.className,
      )}
    />
  );
}

function SegmentedOption<T extends string | boolean>({
  value,
  current,
  onChange,
  children,
  disabled,
}: {
  value: T;
  current: T;
  onChange: (value: T) => void;
  children: ReactNode;
  disabled?: boolean;
}) {
  const selected = value === current;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onChange(value)}
      className={cn(
        "h-10 flex-1 rounded-xl text-xs font-medium transition disabled:opacity-50",
        selected ? "bg-[#0B3F64] text-white shadow-sm" : "text-slate-600 hover:text-slate-900",
      )}
    >
      {children}
    </button>
  );
}

const monthNames = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

function toNumber(value: MoneyLike) {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function money(value: MoneyLike) {
  return toNumber(value).toLocaleString("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  });
}

function formatOneDecimalComma(value: number) {
  return value.toFixed(1).replace(".", ",");
}

function formatSettlementVacationDays(value: number) {
  return formatOneDecimalComma(Math.ceil(value * 10) / 10);
}

function shortMoney(value: MoneyLike) {
  const n = toNumber(value);
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return money(n);
}

function serviceBonusPreviewValue(run: PayrollRun) {
  return (
    run.usedParameters?.serviceBonusPreview ??
    run.usedParameters?.serviceBonusProjected ??
    (run as { serviceBonusPreview?: MoneyLike }).serviceBonusPreview
  );
}

function payrollRunViewModel(run: PayrollRun) {
  const transportAllowance = toNumber(run.transportAllowance);
  const connectivityAllowance = toNumber(run.connectivityAllowance);
  const allowanceValue = run.contract?.isRemote ? connectivityAllowance : transportAllowance;
  const allowanceLabel = run.contract?.isRemote ? "Auxilio de conectividad" : "Auxilio transporte";
  const salaryPayments = (run.payments ?? [])
    .filter((payment) => payment.type === "SALARY_PAYMENT")
    .sort((a, b) => (a.installmentNumber ?? 1) - (b.installmentNumber ?? 1));
  const allPaid = salaryPayments.length > 0 && salaryPayments.every((payment) => payment.status === "PAID");

  return {
    allowanceLabel,
    allowanceValue,
    salaryPayments,
    allPaid,
    paymentStatusLabel: allPaid ? "Pagada" : "Pendiente pago",
  };
}

function translatePayrollError(message: string): string {
  if (message.includes("Employee has an active contract")) return "Este empleado tiene un contrato activo. Primero debes inactivar o liquidar el contrato.";
  if (message.includes("Employee has payroll history and cannot be hard deleted")) return "Este empleado tiene historial de nómina y no puede eliminarse definitivamente.";
  if (message.includes("Contract has posted payroll history")) return "Este contrato ya tiene nómina liquidada. Para cambiar datos críticos, crea una nueva versión de contrato.";
  return message;
}

function payrollErrorMessage(error: unknown, fallback: string) {
  if (!(error instanceof AppApiError)) return fallback;
  if (
    error.details?.code === "MISSING_PAYROLL_ACCOUNTING_MAPPINGS" &&
    Array.isArray(error.details?.missingMappings)
  ) {
    const roleLabels: Record<string, string> = {
      NET_PAY: "Nómina por pagar",
      PAYROLL_PAYMENT_BANK: "Banco",
      PAYROLL_PAYMENT_CASH: "Caja",
    };
    const labels = error.details.missingMappings.map((item: {
      role?: string;
      requiredSide?: string;
      reason?: string;
    }) => {
      const role = roleLabels[item.role ?? ""] ?? item.role ?? "Cuenta contable";
      const side = item.requiredSide === "DEBIT" ? "débito" : item.requiredSide === "CREDIT" ? "crédito" : "";
      const inactive = item.reason === "INACTIVE" || item.reason === "ACCOUNT_INACTIVE" ? " inactiva" : "";
      return `${role}${side ? ` (${side})` : ""}${inactive}`;
    });
    return `No se puede pagar la nómina porque faltan o no están activas las siguientes cuentas contables: ${Array.from(new Set(labels)).join(", ")}.`;
  }
  const detailsMessage = Array.isArray(error.details?.message)
    ? error.details.message.join(" | ")
    : error.details?.message;
  return translatePayrollError(detailsMessage || error.message || fallback);
}

const duplicateEmployeeDocumentMessage = "Ya existe un empleado registrado con este número de documento.";

function isDuplicateEmployeeDocumentError(error: unknown) {
  if (!(error instanceof AppApiError) || error.status !== 409) return false;
  return error.message === "Employee documentNumber already exists"
    || error.details?.message === "Employee documentNumber already exists";
}

function runLoanDeductionValue(run?: PayrollRun | null) {
  return (
    run?.usedParameters?.deductionsBreakdown?.loanDeduction ??
    run?.usedParameters?.loanDeduction ??
    run?.loanDeduction ??
    0
  );
}

function runOtherDeductionsValue(run?: PayrollRun | null) {
  return (
    run?.usedParameters?.deductionsBreakdown?.otherDeductions ??
    run?.otherDeductions ??
    run?.usedParameters?.otherDeductions ??
    0
  );
}

function formatCivilDate(value?: string | Date | null) {
  if (!value) return "-";
  const date = typeof value === "string" ? value : value.toISOString();
  const isoDate = date.slice(0, 10);
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return "-";

  return new Intl.DateTimeFormat("es-CO", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function employeeName(employee: Employee) {
  return `${employee.firstName ?? ""} ${employee.lastName ?? ""}`.trim() || "Empleado";
}

function initials(employee: Employee) {
  return `${employee.firstName?.[0] ?? ""}${employee.lastName?.[0] ?? ""}`.toUpperCase() || "N";
}

function employeeRole(employee: Employee, _contract?: Contract | null) {
  return employee.position?.trim() || "Empleado";
}

function dateOnlyUtc(value?: string | null) {
  if (!value) return null;
  const [datePart] = value.split("T");
  const parts = datePart.split("-").map(Number);
  if (parts.length < 3 || parts.some((part) => Number.isNaN(part))) return null;
  return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function periodRangeUtc(period?: PayrollPeriod) {
  if (!period) return null;
  return {
    start: Date.UTC(period.year, period.month - 1, 1),
    end: Date.UTC(period.year, period.month, 0),
  };
}

function isContractActiveForPeriod(contract?: Contract | null, period?: PayrollPeriod) {
  if (!contract || contract.isActive === false) return false;
  const start = dateOnlyUtc(contract.startDate);
  const end = dateOnlyUtc(contract.endDate);
  const range = periodRangeUtc(period);
  if (!range) return true;
  return (start === null || start <= range.end) && (end === null || end >= range.start);
}

function findActiveContract(contracts?: Contract[], period?: PayrollPeriod) {
  return contracts?.find((contract) => isContractActiveForPeriod(contract, period)) ?? null;
}

function monthBounds(year: number, month: number) {
  const prefix = `${year}-${String(month).padStart(2, "0")}`;
  return { firstDay: `${prefix}-01`, lastDay: `${prefix}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, "0")}` };
}

function findActiveContractForMonth(contracts: Contract[] | undefined, year: number, month: number) {
  const { firstDay, lastDay } = monthBounds(year, month);
  return contracts?.find((contract) =>
    contract.isActive !== false && isoDate(contract.startDate) <= lastDay && (!contract.endDate || isoDate(contract.endDate) >= firstDay),
  ) ?? null;
}

// Display only (never used for calculations): an archived contract still belongs to the
// months it covered, bounded by its effective end date.
function findHistoricalContractForMonth(contracts: Contract[] | undefined, year: number, month: number) {
  const { firstDay, lastDay } = monthBounds(year, month);
  return contracts?.find((contract) =>
    contract.isActive === false && Boolean(contract.endDate) && isoDate(contract.startDate) <= lastDay && isoDate(contract.endDate) >= firstDay,
  ) ?? null;
}

type EmployeeListFilter = PayrollEmployeeFilter;
type EmployeeStatusBadge = { label: string; tone: "violet" | "amber" };

function EmployeeStatusChip({ badge }: { badge?: EmployeeStatusBadge }) {
  if (!badge) return null;
  // Own line aligned with the name (avatar 48px + gap 12px) so it never squeezes the header.
  return (
    <div className="-mt-1 mb-3 pl-[60px]">
      <span className={cn(
        "inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-medium",
        badge.tone === "violet" ? "bg-violet-50 text-violet-700" : "bg-amber-50 text-amber-700",
      )}>
        {badge.label}
      </span>
    </div>
  );
}

function isPeriodEditable(period?: PayrollPeriod) {
  return Boolean(
    isPeriodicPayrollEnabled(period) &&
    period?.status !== "POSTED" &&
    period?.status !== "CLOSED",
  );
}

function isoDate(value?: string | null) {
  return value ? value.slice(0, 10) : "";
}

function settlementDefaultEndDate(contract?: Contract | null, period?: PayrollPeriod, fallbackYear?: number) {
  const periodYearEnd = `${period?.year ?? fallbackYear ?? new Date().getUTCFullYear()}-12-31`;
  const contractEnd = isoDate(contract?.endDate);
  if (!contractEnd) return periodYearEnd;
  return contractEnd > periodYearEnd ? periodYearEnd : contractEnd;
}

function isContractCompatibleWithPayrollPeriod(contract?: Contract | null, period?: PayrollPeriod | null) {
  if (!contract || !period || !isContractActiveForPeriod(contract, period)) return false;
  if (period.paymentCycle === "MONTHLY") return contract.paymentCycle === "MONTHLY";
  if (contract.paymentCycle !== "BIWEEKLY" || ![1, 2].includes(period.installmentNumber ?? 0)) return false;
  const start = dateOnlyUtc(contract.startDate);
  const end = dateOnlyUtc(contract.endDate);
  return period.installmentNumber === 1
    ? start === null || start <= Date.UTC(period.year, period.month - 1, 15)
    : end === null || end >= Date.UTC(period.year, period.month - 1, 16);
}

function isPrimaryMonthlyPeriod(period?: PayrollPeriod | null) {
  return Boolean(period && period.paymentCycle === "MONTHLY");
}

function choosePayrollPeriod(
  periods: PayrollPeriod[], year: number, month: number,
  paymentCycle: "MONTHLY" | "BIWEEKLY" = "MONTHLY", installmentNumber?: number,
) {
  const candidates = periods.filter(
    (period) => period.year === year && period.month === month &&
      period.paymentCycle === paymentCycle &&
      (paymentCycle === "MONTHLY" || period.installmentNumber === installmentNumber),
  );
  return candidates.find((period) => period.status === "POSTED" || period.status === "CLOSED")
    ?? candidates.find((period) => period.status === "CALCULATED")
    ?? candidates[0]
    ?? null;
}

function getPrimaDateRange(contract: Contract | null | undefined, currentYear: number) {
  if (!contract?.startDate) return "1 ene \u2013 31 dic";

  const parseDateStr = (dateStr: string) => {
    const parts = dateStr.slice(0, 10).split("-").map(Number);
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  };
  const formatDate = (date: Date) => {
    return new Intl.DateTimeFormat("es-CO", { day: "numeric", month: "short", timeZone: "UTC" }).format(date).replace(".", "");
  };

  const start = parseDateStr(contract.startDate);
  const startYear = start.getUTCFullYear();

  const end = contract.endDate ? parseDateStr(contract.endDate) : null;
  const endYear = end ? end.getUTCFullYear() : null;

  const startStr = startYear < currentYear ? "1 ene" : formatDate(start);
  const endStr = (!end || endYear! > currentYear) ? "31 dic" : formatDate(end);

  return `${startStr} \u2013 ${endStr}`;
}



function SummaryCard({
  period,
  totalCost,
  totalNet,
  year,
  month,
  hasApplicableEmployees,
  statusLabel,
}: {
  period?: PayrollPeriod;
  totalCost: number;
  totalNet: number;
  year: number;
  month: number;
  hasApplicableEmployees: boolean;
  statusLabel?: string;
}) {
  const [isMinimized, setIsMinimized] = useState(false);
  const diff = totalCost - totalNet;
  const percent = totalNet > 0 ? (diff / totalNet) * 100 : 0;

  const title = `${monthNames[month - 1]} ${year}`;
  let statusText = hasApplicableEmployees ? "Vista previa" : "Sin empleados aplicables";
  if (period?.status === "POSTED") statusText = "Formalizada";
  else if (period?.status === "CALCULATED") statusText = "Pendiente pago";
  else if (period?.status === "OPEN") statusText = "Abierto";
  else if (period?.status === "CLOSED") statusText = "Cerrado";
  statusText = statusLabel ?? statusText;

  return (
    <section
      className={cn(
        "relative overflow-hidden rounded-[28px] text-white shadow-[0_18px_42px_rgba(18,26,40,0.28)] transition-all duration-300 ease-in-out",
        isMinimized ? "px-4 py-3" : "px-4 py-3.5 lg:px-4 lg:py-3"
      )}
      style={{
        background: "#121A28",
        backgroundImage: "linear-gradient(135deg, rgba(18, 26, 40, 1) 0%, rgba(106, 14, 47, 1) 50%, rgba(200, 2, 55, 1) 100%)"
      }}
    >
      {isMinimized ? (
        <div className="flex items-center justify-between w-full">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0">
            <h1 className="text-base font-medium tracking-tight shrink-0">
              {title}
            </h1>
            <span className="rounded-full bg-white/18 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur shrink-0">
              {statusText}
            </span>
            <span className="hidden sm:inline-block text-white/30 font-light">|</span>
            <div className="flex items-center gap-1.5 text-xs text-white/95">
              <span className="font-semibold text-[9px] uppercase tracking-wider text-white/78">Costo laboral real:</span>
              <span className="font-medium text-sm tabular-nums">{money(totalCost)}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsMinimized(false)}
            className="ml-2 p-1.5 rounded-full bg-white/10 text-white hover:bg-white/20 transition shrink-0 active:scale-95"
            aria-label="Expandir resumen"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      ) : (
        <>
          <div className="mb-3 lg:mb-2.5 flex items-start justify-between gap-3">
            <div>
              <h1 className="text-xl lg:text-lg font-medium tracking-tight">
                {title}
              </h1>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-white/18 px-3 py-1 text-[11px] font-medium text-white backdrop-blur">
                {statusText}
              </span>
              <button
                type="button"
                onClick={() => setIsMinimized(true)}
                className="p-1.5 rounded-full bg-white/10 text-white hover:bg-white/20 transition active:scale-95"
                aria-label="Minimizar resumen"
              >
                <ChevronUp className="h-4 w-4" />
              </button>
            </div>
          </div>

          {!period && !hasApplicableEmployees && !statusLabel && <p className="mb-3 text-xs text-white/75">No hay empleados aplicables para {monthNames[month - 1].toLowerCase()} de {year}.</p>}
          <div className="space-y-3 lg:space-y-2.5">
            <div>
              <p className="mb-0.5 text-[10px] lg:text-[9px] font-medium uppercase tracking-wider text-white/78">Costo laboral real</p>
              <p className="text-2xl lg:text-xl font-medium tabular-nums">{money(totalCost)}</p>
            </div>

            <div className="grid grid-cols-2 gap-2 lg:gap-1.5">
              <div className="rounded-2xl bg-white/14 p-2.5 lg:p-2 backdrop-blur">
                <p className="mb-0.5 text-[9px] font-medium uppercase tracking-wider text-white/78">Neto a pagar</p>
                <p className="text-base lg:text-sm font-medium tabular-nums">{money(totalNet)}</p>
              </div>
              <div className="rounded-2xl bg-white/14 p-2.5 lg:p-2 backdrop-blur">
                <p className="mb-0.5 text-[9px] font-medium uppercase tracking-wider text-white/78">Deducciones, cargas y provisiones</p>
                <div className="flex flex-col gap-1 lg:gap-0.5">
                  <p className="text-base lg:text-sm font-medium tabular-nums text-[#ff9100]">{money(diff)}</p>
                  <span className="self-start rounded-full bg-white/20 px-2 py-0.5 text-[9px] font-medium text-white">
                    {percent.toFixed(1)}% sobre neto
                  </span>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

type PayrollConfirmIntent = "payroll" | "settlement" | "visual";

function PayrollConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancelar",
  intent,
  loading,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  intent: PayrollConfirmIntent;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;

  const intentClasses: Record<PayrollConfirmIntent, string> = {
    payroll: "border-[#0B3F64] bg-[#0B3F64] text-white hover:bg-[#093352]",
    settlement: "border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100",
    visual: "border-slate-200 bg-slate-100 text-slate-700 hover:bg-slate-200",
  };

  return (
    <div {...MODAL_OPEN_ATTRIBUTE} className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
      <div className="w-full max-w-md rounded-t-[28px] border border-white/60 bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-2xl sm:rounded-[28px]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-medium text-slate-900">{title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-500">{description}</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 transition hover:bg-slate-200 disabled:opacity-60"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            className="h-11 rounded-2xl bg-slate-100 text-sm font-medium text-slate-600 transition hover:bg-slate-200 disabled:opacity-60"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            className={cn(
              "h-11 rounded-2xl border text-sm font-medium transition disabled:opacity-60",
              intentClasses[intent],
            )}
          >
            {loading ? "Procesando..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function PayrollDeductionsBreakdown({
  run,
  showNetPay = false,
  compact = false,
}: {
  run: PayrollRun;
  showNetPay?: boolean;
  compact?: boolean;
}) {
  const otherDeductions = runOtherDeductionsValue(run);
  const loanDeduction = runLoanDeductionValue(run);

  return (
    <div className={cn("space-y-1.5", compact && "space-y-1")}>
      <MoneyLine label="Deducción salud" value={run.employeeHealth} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
      <MoneyLine label="Deducción pensión" value={run.employeePension} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
      {toNumber(run.solidarityFund) > 0 && (
        <MoneyLine label="Fondo de Solidaridad Pensional" value={run.solidarityFund} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
      )}
      {toNumber(loanDeduction) > 0 && (
        <MoneyLine label="Préstamos" value={loanDeduction} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
      )}
      {toNumber(otherDeductions) > 0 && (
        <MoneyLine label="Otras deducciones" value={otherDeductions} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
      )}
      <div className={cn("border-t border-slate-100 pt-2", compact && "pt-1.5")}>
        <MoneyLine label="Total deducciones" value={run.totalEmployeeDeductions} color="text-slate-700" valueColor="text-[#C80237]" medium sign="-" />
      </div>
      {showNetPay && (
        <div className={cn("border-t border-slate-200 pt-2", compact && "pt-1.5")}>
          <MoneyLine label="Neto a pagar" value={run.netPay} color="text-slate-800" valueColor="text-[#0fb18f]" medium />
        </div>
      )}
    </div>
  );
}

function SectionBreakdown({
  title,
  color,
  totalLabel,
  rows,
}: {
  title: string;
  color: string;
  totalLabel?: string;
  rows: Array<{ label: string; value: MoneyLike }>;
}) {
  const total = rows.reduce((acc, row) => acc + toNumber(row.value), 0);

  return (
    <div className="rounded-2xl bg-slate-50 p-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
          <p className="text-[12px] font-medium text-slate-800">{title}</p>
        </div>
      </div>
      <div className="space-y-1.5">
        {rows.map((row) => (
          <MoneyLine key={row.label} label={row.label} value={row.value} color="text-slate-500" />
        ))}
        <div className="mt-2 border-t border-slate-200/80 pt-2">
          <MoneyLine
            label={totalLabel ?? `Total ${title}`}
            value={total}
            color="text-slate-800"
            medium
            valueColor="text-slate-900"
          />
        </div>
      </div>
    </div>
  );
}

function LegacyHeaderCalendar({
  periods,
  selectedId,
  onChange,
  onCreateOrSelect
}: {
  periods: PayrollPeriod[];
  selectedId: string;
  onChange: (id: string) => void;
  onCreateOrSelect: (year: number, month: number, paymentCycle: "MONTHLY" | "BIWEEKLY", installmentNumber?: 1 | 2) => void;
}) {
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(() => new Date().getFullYear());
  const [cycle, setCycle] = useState<"MONTHLY" | "BIWEEKLY_1" | "BIWEEKLY_2">("MONTHLY");
  const selectedPeriod = periods.find(p => p.id === selectedId);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  const monthNames = [
    "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"
  ];

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 rounded-xl bg-white/80 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50 transition"
      >
        <CalendarDays className="h-3.5 w-3.5 text-[#0B3F64]" />
        <span>
          {selectedPeriod ? `${monthNames[selectedPeriod.month - 1].substring(0, 3)} ${selectedPeriod.year}${selectedPeriod.paymentCycle === "BIWEEKLY" ? ` · ${selectedPeriod.installmentNumber === 1 ? "1ª" : "2ª"} quincena` : ""}` : "Mes"}
        </span>
      </button>

      {open && (
        <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-2xl border border-black/5 bg-white p-3 shadow-xl">
          <div className="mb-3 flex items-center justify-between">
            <button onClick={() => setViewYear(y => y - 1)} className="rounded-lg p-1 hover:bg-slate-100">
              <ChevronLeft className="h-4 w-4 text-slate-500" />
            </button>
            <span className="text-sm font-semibold text-slate-800">{viewYear}</span>
            <button onClick={() => setViewYear(y => y + 1)} className="rounded-lg p-1 hover:bg-slate-100">
              <ChevronRight className="h-4 w-4 text-slate-500" />
            </button>
          </div>
          <div className="mb-3 grid grid-cols-3 gap-1 rounded-xl bg-slate-50 p-1 text-[10px] font-semibold">
            {([['MONTHLY', 'Mensual'], ['BIWEEKLY_1', '1ª quincena'], ['BIWEEKLY_2', '2ª quincena']] as const).map(([value, label]) => (
              <button key={value} onClick={() => setCycle(value)} className={cn("rounded-lg px-1 py-1.5", cycle === value ? "bg-white text-[#0B3F64] shadow-sm" : "text-slate-500")}>{label}</button>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {monthNames.map((name, i) => {
              const month = i + 1;
              const paymentCycle = cycle === "MONTHLY" ? "MONTHLY" : "BIWEEKLY";
              const installmentNumber = cycle === "BIWEEKLY_1" ? 1 : cycle === "BIWEEKLY_2" ? 2 : undefined;
              const periodExists = choosePayrollPeriod(periods, viewYear, month, paymentCycle, installmentNumber);
              const isSelected = selectedPeriod?.id === periodExists?.id;
              const canCreate = canPreparePayrollPeriod(viewYear, month);
              const disabled = !periodExists && !canCreate;

              return (
                <button
                  key={month}
                  disabled={disabled}
                  title={disabled ? "Solo se permite preparar el mes actual o el siguiente, desde agosto de 2026." : undefined}
                  onClick={() => {
                    if (disabled) return;
                    if (periodExists) {
                      onChange(periodExists.id);
                    } else {
                      onCreateOrSelect(viewYear, month, paymentCycle, installmentNumber as 1 | 2 | undefined);
                    }
                    setOpen(false);
                  }}
                  className={cn(
                    "rounded-xl py-1.5 text-xs font-medium transition disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-300",
                    isSelected
                      ? "bg-[#0B3F64] text-white shadow-sm"
                      : "border border-neutral-100 bg-white text-slate-700 hover:bg-neutral-50"
                  )}
                >
                  {name.substring(0, 3)}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function HeaderCalendar({ selectedYear, selectedMonth, onChange }: {
  selectedYear: number;
  selectedMonth: number;
  onChange: (year: number, month: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [viewYear, setViewYear] = useState(selectedYear);
  const ref = useRef<HTMLDivElement>(null);
  const months = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  useEffect(() => {
    const close = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false); };
    if (open) window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  return <div className="relative" ref={ref}>
    <button onClick={() => setOpen((value) => !value)} className="flex items-center gap-1.5 rounded-xl bg-white/80 px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm ring-1 ring-slate-200 hover:bg-slate-50 transition">
      <CalendarDays className="h-3.5 w-3.5 text-[#0B3F64]" /><span>{months[selectedMonth - 1].slice(0, 3)} {selectedYear}</span>
    </button>
    {open && <div className="absolute right-0 top-[calc(100%+8px)] z-50 w-64 rounded-2xl border border-black/5 bg-white p-3 shadow-xl">
      <div className="mb-3 flex items-center justify-between"><button onClick={() => setViewYear((year) => year - 1)} className="rounded-lg p-1 hover:bg-slate-100"><ChevronLeft className="h-4 w-4" /></button><span className="text-sm font-semibold">{viewYear}</span><button onClick={() => setViewYear((year) => year + 1)} className="rounded-lg p-1 hover:bg-slate-100"><ChevronRight className="h-4 w-4" /></button></div>
      <div className="grid grid-cols-3 gap-1.5">{months.map((name, index) => { const month = index + 1; return <button key={month} onClick={() => { onChange(viewYear, month); setOpen(false); }} className={cn("rounded-xl py-1.5 text-xs font-medium transition", selectedYear === viewYear && selectedMonth === month ? "bg-[#0B3F64] text-white shadow-sm" : "border border-neutral-100 bg-white text-slate-700 hover:bg-neutral-50")}>{name.slice(0, 3)}</button>; })}</div>
    </div>}
  </div>;
}

type PayrollSheetMode = "editEmployee" | "createEmployee" | "createContract" | "createContractForEmployee";

type ActivePayrollCycle = {
  paymentCycle: "MONTHLY" | "BIWEEKLY";
  installmentNumber: 1 | 2 | null;
};

const MONTHLY_PAYROLL_CYCLE: ActivePayrollCycle = {
  paymentCycle: "MONTHLY",
  installmentNumber: null,
};

function activePayrollCycleLabel(cycle: ActivePayrollCycle) {
  if (cycle.paymentCycle === "MONTHLY") return "Mensualidad";
  return cycle.installmentNumber === 1 ? "Primera quincena" : "Segunda quincena";
}

type PayrollSheetTab<T extends string = string> = {
  id: T;
  label: string;
};

type EmployeeDraft = {
  firstName: string;
  lastName: string;
  documentNumber: string;
  position: string;
  phone: string;
  email: string;
};

type ContractDraft = {
  salaryMonthly: string;
  startDate: string;
  endDate: string;
  contractType: "INDEFINITE" | "FIXED_TERM";
  arlRiskClassId: string;
  applyLaw1819: boolean;
  isRemote: boolean;
  paymentCycle: "MONTHLY" | "BIWEEKLY";
};

type AdjustmentsDraft = {
  workedDays: string;
  loans: string;
  commissions: string;
  nonSalaryBonus: string;
  otherDeductions: string;
  simulatedEndDate: string;
  overtimeHours: Record<OvertimeType, string>;
};

function PayrollEmployeeHeader({
  title,
  subtitle,
  documentNumber,
  role,
  onClose,
}: {
  title: string;
  subtitle: string;
  documentNumber?: string | null;
  role?: string | null;
  onClose: () => void;
}) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="min-w-0">
        <h2 className="truncate text-lg font-medium text-slate-900">{title}</h2>
        <p className="mt-0.5 truncate text-xs font-medium text-slate-500">
          {subtitle || [documentNumber || "Sin doc.", role || "Empleado"].filter(Boolean).join(" • ")}
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200"
        aria-label="Cerrar"
      >
        <X className="h-5 w-5" />
      </button>
    </div>
  );
}

function PayrollEmployeeTabs<T extends string>({
  tabs,
  activeTab,
  onChange,
}: {
  tabs: Array<PayrollSheetTab<T>>;
  activeTab: T;
  onChange: (tab: T) => void;
}) {
  return (
    <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={cn(
            "flex-1 rounded-lg py-2 text-xs font-medium transition-colors",
            activeTab === tab.id
              ? "bg-white text-slate-900 shadow-sm"
              : "text-slate-500 hover:text-slate-700",
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

// Monta en "plus" y pasa a "x" tras el montaje para reutilizar la transición + → X de WhatsappComposer.
function PayrollComposerFooterBar({
  primaryLabel,
  submitting,
  primaryDisabled,
  onCancel,
  onPrimary,
}: {
  primaryLabel: string;
  submitting?: boolean;
  primaryDisabled?: boolean;
  onCancel: () => void;
  onPrimary: () => void;
}) {
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let inner = 0;
    const outer = window.requestAnimationFrame(() => {
      inner = window.requestAnimationFrame(() => setExpanded(true));
    });
    return () => {
      window.cancelAnimationFrame(outer);
      window.cancelAnimationFrame(inner);
    };
  }, []);

  return (
    <div className="pb-[env(safe-area-inset-bottom)]">
      <WhatsappComposer
        leftIconVariant={expanded ? "x" : "plus"}
        leftAction={onCancel}
        plusAriaLabel="Cancelar"
        rightIconVariant="send"
        rightButtonVariant="primary"
        onSubmit={onPrimary}
        isSubmitting={submitting}
        submitDisabled={primaryDisabled}
        submitAriaLabel={primaryLabel}
        centerContent={
          <span className="block text-sm font-medium text-slate-700">{primaryLabel}</span>
        }
        className="rounded-[24px] border border-slate-200 bg-white p-1 shadow-sm"
      />
    </div>
  );
}

function PayrollSheetFooter({
  error,
  primaryLabel,
  submitting,
  primaryDisabled,
  composer,
  onCancel,
  onPrimary,
}: {
  error?: string | null;
  primaryLabel: string;
  submitting?: boolean;
  primaryDisabled?: boolean;
  composer?: boolean;
  onCancel: () => void;
  onPrimary: () => void;
}) {
  return (
    <div className="w-full space-y-2">
      {error && (
        <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">{error}</p>
      )}
      {composer ? (
        <PayrollComposerFooterBar
          primaryLabel={primaryLabel}
          submitting={submitting}
          primaryDisabled={primaryDisabled}
          onCancel={onCancel}
          onPrimary={onPrimary}
        />
      ) : (
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="h-10 rounded-xl border border-slate-200 bg-white px-4 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 disabled:opacity-50"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={onPrimary}
          disabled={submitting || primaryDisabled}
          className="flex h-10 items-center justify-center gap-2 rounded-xl bg-[#0B3F64] px-5 text-xs font-medium text-white shadow-sm hover:bg-[#0B3F64]/90 disabled:opacity-50"
        >
          {submitting ? (
            <>
              <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white border-t-transparent" />
              Guardando...
            </>
          ) : (
            primaryLabel
          )}
        </button>
      </div>
      )}
    </div>
  );
}

function PayrollEmployeeSheetShell<T extends string>({
  open,
  title,
  subtitle,
  documentNumber,
  role,
  tabs,
  activeTab,
  onTabChange,
  onClose,
  footer,
  footerClassName = "px-5 py-3.5",
  children,
}: {
  open: boolean;
  title: string;
  subtitle: string;
  documentNumber?: string | null;
  role?: string | null;
  tabs: Array<PayrollSheetTab<T>>;
  activeTab: T;
  onTabChange: (tab: T) => void;
  onClose: () => void;
  footer: ReactNode;
  footerClassName?: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  if (!open) return null;

  const changeTab = (tab: T) => {
    onTabChange(tab);
    window.requestAnimationFrame(() => contentRef.current?.scrollTo({ top: 0 }));
  };

  return (
    <div {...MODAL_OPEN_ATTRIBUTE} className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4 lg:left-[408px]">
      {/* OVERLAY BACKDROP */}
      <div
        className="fixed inset-0 -z-10 bg-black/40 transition-opacity duration-300"
        onClick={onClose}
      />

      {/* MODAL DIALOG CONTAINER */}
      <div className="relative z-10 flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[28px] border border-neutral-200 bg-white shadow-2xl animate-in fade-in zoom-in-95 duration-200 sm:max-h-[85vh] sm:rounded-[28px]">
        <div className="shrink-0 border-b border-neutral-100 bg-white px-5 pb-4 pt-4">
          <PayrollEmployeeHeader
            title={title}
            subtitle={subtitle}
            documentNumber={documentNumber}
            role={role}
            onClose={onClose}
          />
          <PayrollEmployeeTabs tabs={tabs} activeTab={activeTab} onChange={changeTab} />
        </div>
        <div ref={contentRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-neutral-50/30 px-5 py-4 overscroll-contain">
          {children}
        </div>
        <div className={cn("shrink-0 border-t border-neutral-100 bg-white", footerClassName)}>
          {footer}
        </div>
      </div>
    </div>
  );
}

function EmployeeFormSection({
  value,
  onChange,
  documentNumberError,
  onDocumentNumberChange,
}: {
  value: EmployeeDraft;
  onChange: (value: EmployeeDraft) => void;
  documentNumberError?: string | null;
  onDocumentNumberChange?: () => void;
}) {
  const update = (patch: Partial<EmployeeDraft>) => {
    if (patch.documentNumber !== undefined) onDocumentNumberChange?.();
    onChange({ ...value, ...patch });
  };
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <FieldBlock label="Nombre">
          <BigInput value={value.firstName} onChange={(event) => update({ firstName: event.target.value })} placeholder="Juan" />
        </FieldBlock>
        <FieldBlock label="Apellido">
          <BigInput value={value.lastName} onChange={(event) => update({ lastName: event.target.value })} placeholder="Perez" />
        </FieldBlock>
        <FieldBlock label="Número de documento">
          <BigInput
            value={value.documentNumber}
            onChange={(event) => update({ documentNumber: event.target.value })}
            placeholder="123456789"
            aria-invalid={Boolean(documentNumberError)}
            className={documentNumberError ? "border-rose-400 focus:border-rose-500" : undefined}
          />
          {documentNumberError && <p className="mt-1 px-1 text-xs font-medium text-rose-600">{documentNumberError}</p>}
        </FieldBlock>
        <FieldBlock label="Cargo">
          <BigInput value={value.position} onChange={(event) => update({ position: event.target.value })} placeholder="Auxiliar" />
        </FieldBlock>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <FieldBlock label="Telefono">
          <BigInput value={value.phone} onChange={(event) => update({ phone: event.target.value })} placeholder="3001234567" />
        </FieldBlock>
        <FieldBlock label="Correo opcional">
          <BigInput value={value.email} onChange={(event) => update({ email: event.target.value })} placeholder="correo@empresa.com" type="email" />
        </FieldBlock>
      </div>
    </div>
  );
}

function ContractFormSection({
  value,
  arlRisks,
  onChange,
}: {
  value: ContractDraft;
  arlRisks: ArlRiskClass[];
  onChange: (value: ContractDraft) => void;
}) {
  const update = (patch: Partial<ContractDraft>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <FieldBlock label="Fecha ingreso">
          <BigInput value={value.startDate} onChange={(event) => update({ startDate: event.target.value })} type="date" />
        </FieldBlock>
        <FieldBlock label="Fecha salida">
          <BigInput value={value.endDate} onChange={(event) => update({ endDate: event.target.value })} type="date" />
        </FieldBlock>
      </div>

      <FieldBlock label="Salario mensual">
        <BigInput
          value={value.salaryMonthly ? Number(value.salaryMonthly.replace(/\D/g, "")).toLocaleString("es-CO") : ""}
          onChange={(event) => {
            const val = event.target.value.replace(/\D/g, "");
            update({ salaryMonthly: val });
          }}
          placeholder="3.000.000"
          type="text"
          inputMode="numeric"
        />
      </FieldBlock>

      <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
        <span className="mb-2 block px-1 text-[10px] font-medium uppercase tracking-widest text-neutral-400">ARL</span>
        <div className="grid grid-cols-5 gap-1.5">
          {[1, 2, 3, 4, 5].map((level) => {
            const risk = arlRisks.find((item) => item.level === level);
            const selected = value.arlRiskClassId === risk?.id;
            return (
              <button
                key={level}
                type="button"
                disabled={!risk}
                onClick={() => risk && update({ arlRiskClassId: risk.id })}
                className={cn(
                  "h-10 rounded-xl text-[11px] font-medium transition disabled:opacity-40",
                  selected ? "bg-[#0B3F64] text-white" : "border border-neutral-200 bg-neutral-50 text-neutral-700",
                )}
              >
                Riesgo {level}
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
        <span className="mb-2 block px-1 text-[10px] font-medium uppercase tracking-widest text-neutral-400">Configuracion adicional</span>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => update({ isRemote: !value.isRemote })} className={cn("h-11 rounded-xl text-xs font-medium transition", value.isRemote ? "bg-[#0B3F64] text-white" : "border border-neutral-200 bg-neutral-50 text-neutral-700")}>
            Trabajo remoto
          </button>
          <button type="button" onClick={() => update({ applyLaw1819: !value.applyLaw1819 })} className={cn("h-11 rounded-xl text-xs font-medium transition", value.applyLaw1819 ? "bg-[#0B3F64] text-white" : "border border-neutral-200 bg-neutral-50 text-neutral-700")}>
            Exonerado Ley 1819
          </button>
        </div>
      </div>

      <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
        <span className="mb-2 block px-1 text-[10px] font-medium uppercase tracking-widest text-neutral-400">Ciclo de pago</span>
        <div className="grid grid-cols-2 gap-2">
          <SegmentedOption value="MONTHLY" current={value.paymentCycle} onChange={(paymentCycle) => update({ paymentCycle })}>Mensual</SegmentedOption>
          <SegmentedOption value="BIWEEKLY" current={value.paymentCycle} onChange={(paymentCycle) => update({ paymentCycle })}>Quincenal</SegmentedOption>
        </div>
      </div>
    </div>
  );
}

function PayrollAdjustmentsSection({
  value,
  onChange,
  disabled,
}: {
  value: AdjustmentsDraft;
  onChange: (value: AdjustmentsDraft) => void;
  disabled?: boolean;
}) {
  const overtimeInputs = usePayrollOvertimeInputs();
  const update = (patch: Partial<AdjustmentsDraft>) => onChange({ ...value, ...patch });
  const totalOvertimeHours = overtimeInputs.reduce(
    (sum, item) => sum + numberValue(value.overtimeHours[item.type]),
    0,
  );
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        <FieldBlock label="Dias trabajados">
          <BigInput value={value.workedDays} onChange={(event) => update({ workedDays: event.target.value })} type="number" min="1" max="30" disabled={disabled} />
        </FieldBlock>
        <FieldBlock label="Prestamos">
          <BigInput value={value.loans} onChange={(event) => update({ loans: event.target.value })} type="number" min="0" disabled={disabled} />
        </FieldBlock>
        <FieldBlock label="Comisiones salariales">
          <BigInput value={value.commissions} onChange={(event) => update({ commissions: event.target.value })} type="number" min="0" disabled={disabled} />
        </FieldBlock>
        <FieldBlock label="Bonos no salariales">
          <BigInput value={value.nonSalaryBonus} onChange={(event) => update({ nonSalaryBonus: event.target.value })} type="number" min="0" disabled={disabled} />
        </FieldBlock>
        <FieldBlock label="Otras deducciones">
          <BigInput value={value.otherDeductions} onChange={(event) => update({ otherDeductions: event.target.value })} type="number" min="0" disabled={disabled} />
        </FieldBlock>
        <FieldBlock label="Fecha salida simulada">
          <BigInput value={value.simulatedEndDate} onChange={(event) => update({ simulatedEndDate: event.target.value })} type="date" disabled={disabled} />
        </FieldBlock>
      </div>

      <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between gap-3">
          <span className="text-[10px] font-medium uppercase tracking-widest text-neutral-400">Trabajo suplementario</span>
          <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[10px] font-medium text-neutral-500">{totalOvertimeHours} h</span>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {overtimeInputs.map((item) => (
            <label key={item.type} className="rounded-2xl border border-neutral-100 bg-neutral-50 p-2">
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] font-medium text-neutral-700">{item.label}</span>
                <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-medium text-[#0fb18f]">{item.hint}</span>
              </span>
              <input
                value={value.overtimeHours[item.type]}
                onChange={(event) =>
                  update({
                    overtimeHours: {
                      ...value.overtimeHours,
                      [item.type]: event.target.value,
                    },
                  })
                }
                type="number"
                min="0"
                disabled={disabled}
                className="mt-2 h-10 w-full rounded-xl border border-neutral-200 bg-white px-3 text-right text-sm font-semibold outline-none focus:border-emerald-400 disabled:opacity-60"
              />
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

const defaultOvertimeHours = (): Record<OvertimeType, string> => ({
  HORA_EXTRA_DIURNA: "0",
  HORA_EXTRA_NOCTURNO: "0",
  HORA_ORDINARIA_NOCTURNA: "0",
  HORA_EXTRA_DOM_FESTIVO: "0",
  HORA_EXTRA_NOCTURNO_DOM_FESTIVO: "0",
  HORA_DOMINICAL_FESTIVO: "0",
  HORA_DOM_FESTIVO_NOCTURNO: "0",
});

const createEmployeeTabs: Array<PayrollSheetTab<"empleado" | "contrato">> = [
  { id: "empleado", label: "Empleado" },
  { id: "contrato", label: "Contrato" },
];

const createEmployeeOnlyTabs: Array<PayrollSheetTab<"empleado">> = [
  { id: "empleado", label: "Empleado" },
];

const createContractOnlyTabs: Array<PayrollSheetTab<"contrato">> = [
  { id: "contrato", label: "Contrato" },
];

function PayrollQuickEmployeeSheet({
  open,
  mode,
  initialEmployee,
  employees,
  arlRisks,
  selectedPeriod,
  onClose,
  onChanged,
}: {
  open: boolean;
  mode: Exclude<PayrollSheetMode, "editEmployee"> | null;
  initialEmployee?: Employee | null;
  employees: Employee[];
  arlRisks: ArlRiskClass[];
  selectedPeriod?: PayrollPeriod;
  onClose: () => void;
  onChanged: () => void;
}) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [activeTab, setActiveTab] = useState<"empleado" | "contrato">("empleado");
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [createdEmployee, setCreatedEmployee] = useState<Employee | null>(null);
  const [employeeDraft, setEmployeeDraft] = useState<EmployeeDraft>({
    firstName: "",
    lastName: "",
    documentNumber: "",
    position: "",
    phone: "",
    email: "",
  });
  const [contractDraft, setContractDraft] = useState<ContractDraft>({
    salaryMonthly: "",
    startDate: todayIso,
    endDate: "",
    contractType: "INDEFINITE",
    arlRiskClassId: "",
    applyLaw1819: true,
    isRemote: false,
    paymentCycle: "MONTHLY",
  });
  const [submitting, setSubmitting] = useState(false);
  const mutationRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [documentNumberError, setDocumentNumberError] = useState<string | null>(null);

  const selectedEmployee = employees.find((employee) => employee.id === employeeId)
    ?? (createdEmployee?.id === employeeId ? createdEmployee : null)
    ?? (initialEmployee?.id === employeeId ? initialEmployee : null);
  const activeContract = selectedEmployee
    ? findActiveContract(selectedEmployee.contracts, selectedPeriod)
    ?? selectedEmployee.contracts?.find((contract) => contract.isActive !== false && !contract.endDate)
    ?? null
    : null;

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDocumentNumberError(null);
    setSubmitting(false);
    setActiveTab(mode === "createContractForEmployee" ? "contrato" : "empleado");
    setEmployeeId(initialEmployee?.id ?? "");
    setCreatedEmployee(null);
    setEmployeeDraft({
      firstName: "",
      lastName: "",
      documentNumber: "",
      position: "",
      phone: "",
      email: "",
    });
    setContractDraft({
      salaryMonthly: "",
      startDate: todayIso,
      endDate: "",
      contractType: "INDEFINITE",
      arlRiskClassId: "",
      applyLaw1819: true,
      isRemote: false,
      paymentCycle: "MONTHLY",
    });
  }, [initialEmployee, open, mode, todayIso]);

  if (!open || !mode) return null;

  const closeWithDirtyCheck = () => {
    const hasEmployeeData = Object.values(employeeDraft).some((value) => value.trim());
    const hasContractData = contractDraft.salaryMonthly.trim() || contractDraft.endDate.trim() || employeeId;
    if (hasEmployeeData || hasContractData) {
      toast((t) => (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-slate-900">Hay cambios sin guardar.</p>
          <div className="flex gap-2">
            <button onClick={() => toast.dismiss(t.id)} className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200">Seguir editando</button>
            <button onClick={() => { toast.dismiss(t.id); onClose(); }} className="rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-100">Descartar</button>
          </div>
        </div>
      ), { duration: 3000 });
      return;
    }
    onClose();
  };

  const validateEmployeeDraft = () => {
    if (!employeeDraft.firstName.trim()) return "El nombre es obligatorio.";
    if (!employeeDraft.lastName.trim()) return "El apellido es obligatorio.";
    if (!employeeDraft.documentNumber.trim()) return "El documento es obligatorio.";
    if (!employeeDraft.position.trim()) return "El cargo es obligatorio.";
    return null;
  };

  const validateContractDraft = (requireEmployee: boolean) => {
    if (requireEmployee && !employeeId) return "Selecciona un empleado.";
    if (!contractDraft.startDate) return "La fecha de ingreso es obligatoria.";
    if (numberValue(contractDraft.salaryMonthly) <= 0) return "El salario mensual debe ser mayor a 0.";
    if (!contractDraft.contractType) return "Selecciona el tipo de contrato.";
    if (!contractDraft.arlRiskClassId) return "Selecciona ARL.";
    if (!contractDraft.paymentCycle) return "Selecciona el ciclo de pago.";
    return null;
  };

  const buildContractPayload = () => ({
    contractType: contractDraft.contractType,
    salaryMonthly: numberValue(contractDraft.salaryMonthly),
    startDate: contractDraft.startDate,
    endDate: contractDraft.endDate || undefined,
    isRemote: contractDraft.isRemote,
    applyLaw1819: contractDraft.applyLaw1819,
    paymentCycle: contractDraft.paymentCycle,
    arlRiskClassId: contractDraft.arlRiskClassId,
  });

  const save = async () => {
    if (activeTab === "empleado") {
      if (createdEmployee) {
        setActiveTab("contrato");
        setError(null);
        return;
      }
      const employeeValidation = validateEmployeeDraft();
      if (employeeValidation) {
        setActiveTab("empleado");
        return setError(employeeValidation);
      }
      if (mutationRef.current) return;
      mutationRef.current = true;
      setSubmitting(true);
      setError(null);
      setDocumentNumberError(null);
      try {
        const employee = await payrollApi.createEmployee({
          firstName: employeeDraft.firstName.trim(),
          lastName: employeeDraft.lastName.trim(),
          documentNumber: employeeDraft.documentNumber.trim(),
          position: employeeDraft.position.trim(),
          email: employeeDraft.email.trim() || undefined,
          phone: employeeDraft.phone.trim() || undefined,
        });
        toast.success("Empleado creado.");
        setCreatedEmployee(employee);
        setEmployeeId(employee.id);
        onChanged();
        setActiveTab("contrato");
      } catch (err) {
        if (isDuplicateEmployeeDocumentError(err)) {
          setDocumentNumberError(duplicateEmployeeDocumentMessage);
        } else {
          setError(err instanceof AppApiError ? err.message : "No se pudo crear el empleado.");
        }
      } finally {
        mutationRef.current = false;
        setSubmitting(false);
      }
      return;
    }

    if (!selectedEmployee) {
      setActiveTab("contrato");
      return setError("Selecciona un empleado.");
    }
    const contractValidation = validateContractDraft(true);
    if (contractValidation) {
      setActiveTab("contrato");
      return setError(contractValidation);
    }
    if (mutationRef.current) return;
    mutationRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const { payrollGeneration } = await payrollApi.createContract(selectedEmployee.id, buildContractPayload());
      // The contract is already saved: never re-submit it, report generation separately.
      reportPayrollGeneration(payrollGeneration, "Contrato creado.");
      onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo crear el contrato.");
    } finally {
      mutationRef.current = false;
      setSubmitting(false);
    }
  };

  type EmployeeSearchOption = SearchSelectOption & { employee: Employee };
  const selectedEmployeeOption: EmployeeSearchOption | null = selectedEmployee
    ? {
      id: selectedEmployee.id,
      title: employeeName(selectedEmployee),
      subtitle: selectedEmployee.documentNumber ?? "Sin doc.",
      meta: selectedEmployee.position ?? "Sin cargo",
      employee: selectedEmployee,
    }
    : null;

  const searchEmployees = (query: string): EmployeeSearchOption[] => {
    const term = query.trim().toLowerCase();
    return employees
      .filter((employee) => {
        if (!term) return true;
        return (
          employee.firstName?.toLowerCase().includes(term) ||
          employee.lastName?.toLowerCase().includes(term) ||
          employeeName(employee).toLowerCase().includes(term) ||
          employee.documentNumber?.toLowerCase().includes(term)
        );
      })
      .slice(0, 12)
      .map((employee) => ({
        id: employee.id,
        title: employeeName(employee),
        subtitle: employee.documentNumber ?? "Sin doc.",
        meta: employee.position ?? "Sin cargo",
        employee,
      }));
  };
  const createContractTabs = createContractOnlyTabs;
  const createContractTab = activeTab;
  const setCreateContractTab = setActiveTab;
  const createContract = save;
  const filteredEmployees = searchEmployees(employeeSearch).map((option) => option.employee);

  if (mode === "createEmployee") {
    return (
      <PayrollEmployeeSheetShell
        open={open}
        title="Nuevo empleado"
        subtitle="Carga inicial de datos laborales"
        tabs={createEmployeeTabs}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        onClose={closeWithDirtyCheck}
        footerClassName="px-3 py-3"
        footer={
          <PayrollSheetFooter
            error={error}
            primaryLabel={activeTab === "empleado" ? (createdEmployee ? "Ir a contrato" : "Crear empleado") : "Crear contrato"}
            submitting={submitting}
            composer
            onCancel={closeWithDirtyCheck}
            onPrimary={save}
          />
        }
      >
        {activeTab === "empleado" && (
          createdEmployee ? (
            <div className="space-y-3">
              <p className="rounded-[20px] border border-emerald-100 bg-emerald-50 p-3 text-xs font-medium leading-relaxed text-emerald-800">
                Empleado creado
              </p>
              <div className="rounded-[22px] bg-white p-4 shadow-sm ring-1 ring-black/5">
                <p className="text-sm font-medium text-slate-900">{employeeName(createdEmployee)}</p>
                <p className="mt-1 text-xs text-slate-500">{createdEmployee.documentNumber ?? "Sin doc."} • {createdEmployee.position || "Sin cargo"}</p>
              </div>
            </div>
          ) : selectedEmployee ? (
            <div className="space-y-3">
              <p className="rounded-[20px] border border-emerald-100 bg-emerald-50 p-3 text-xs font-medium leading-relaxed text-emerald-800">
                Se usara el empleado existente seleccionado en Contrato. No se creara un empleado duplicado.
              </p>
              <div className="rounded-[22px] bg-white p-4 shadow-sm ring-1 ring-black/5">
                <p className="text-sm font-medium text-slate-900">{employeeName(selectedEmployee)}</p>
                <p className="mt-1 text-xs text-slate-500">{selectedEmployee.documentNumber ?? "Sin doc."} • {selectedEmployee.position || "Sin cargo"}</p>
                <button
                  type="button"
                  onClick={() => setEmployeeId("")}
                  className="mt-3 h-10 rounded-xl bg-slate-100 px-4 text-xs font-medium text-slate-600"
                >
                  Crear empleado nuevo
                </button>
              </div>
            </div>
          ) : (
            <EmployeeFormSection
              value={employeeDraft}
              onChange={setEmployeeDraft}
              documentNumberError={documentNumberError}
              onDocumentNumberChange={() => setDocumentNumberError(null)}
            />
          )
        )}
        {activeTab === "contrato" && (
          <>
            {createdEmployee && (
              <div className="rounded-[20px] border border-neutral-100 bg-white p-3 shadow-sm">
                <p className="text-[10px] font-medium uppercase tracking-widest text-neutral-400">Contrato para</p>
                <p className="mt-1 text-sm font-medium text-slate-900">{employeeName(createdEmployee)}</p>
                <p className="mt-0.5 text-xs text-slate-500">{createdEmployee.documentNumber ?? "Sin doc."} • {createdEmployee.position || "Sin cargo"}</p>
              </div>
            )}
            <SearchSelect<EmployeeSearchOption>
              label="Buscar empleado existente"
              value={selectedEmployeeOption}
              placeholder="Buscar por nombre, apellido o documento"
              emptyText="No se encontraron empleados para esa busqueda."
              buttonColorClassName="bg-[#0B3F64] hover:bg-[#0B3F64]/90"
              selectedLabel="Empleado seleccionado"
              search={searchEmployees}
              onSelect={(option) => {
                setEmployeeId(option.employee.id);
                setError(null);
              }}
              renderOption={(option) => (
                <>
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-xs font-medium text-[#0f8f76]">
                    {initials(option.employee)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-neutral-800">{option.title}</p>
                    <p className="truncate text-xs text-neutral-500">{option.subtitle} • {option.meta}</p>
                  </div>
                </>
              )}
            />
            {activeContract && <ContractVersionNotice />}
            <ContractFormSection value={contractDraft} arlRisks={arlRisks} onChange={setContractDraft} />
          </>
        )}
      </PayrollEmployeeSheetShell>
    );
  }

  return (
    <PayrollEmployeeSheetShell
      open={open}
      title={selectedEmployee ? employeeName(selectedEmployee) : "Nuevo contrato"}
      subtitle={selectedEmployee ? `${selectedEmployee.documentNumber ?? "Sin doc."} • ${employeeRole(selectedEmployee)}` : "Selecciona empleado activo"}
      documentNumber={selectedEmployee?.documentNumber}
      role={selectedEmployee?.position}
      tabs={mode === "createContractForEmployee" ? [{ id: "contrato", label: "Contrato" }] : createContractTabs}
      activeTab={createContractTab}
      onTabChange={setCreateContractTab}
      onClose={closeWithDirtyCheck}
      footer={
        <PayrollSheetFooter
          error={error}
          primaryLabel="Crear contrato"
          submitting={submitting}
          onCancel={closeWithDirtyCheck}
          onPrimary={createContract}
        />
      }
    >
      {createContractTab === "empleado" && (
        <div className="space-y-3">
          <FieldBlock label="Buscar empleado">
            <BigInput value={employeeSearch} onChange={(event) => setEmployeeSearch(event.target.value)} placeholder="Nombre, documento o cargo" />
          </FieldBlock>
          <div className="space-y-2">
            {filteredEmployees.map((employee) => {
              const selected = employee.id === employeeId;
              return (
                <button
                  key={employee.id}
                  type="button"
                  onClick={() => {
                    setEmployeeId(employee.id);
                    setCreateContractTab("contrato");
                    setError(null);
                  }}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-[22px] bg-white p-3 text-left shadow-sm ring-1 ring-black/5 transition",
                    selected && "ring-2 ring-[#0B3F64]",
                  )}
                >
                  <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-sm font-medium text-[#0f8f76]">
                    {initials(employee)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-900">{employeeName(employee)}</p>
                    <p className="truncate text-xs text-slate-500">{employee.documentNumber ?? "Sin doc."} • {employee.position || "Sin cargo"}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {createContractTab === "contrato" && (
        <div className="space-y-3">
          {mode !== "createContractForEmployee" && (
            <SearchSelect<EmployeeSearchOption>
              label="Buscar empleado existente"
              value={selectedEmployeeOption}
              placeholder="Buscar por nombre, apellido o documento"
              emptyText="No se encontraron empleados para esa busqueda."
              selectedLabel="Empleado seleccionado"
              search={searchEmployees}
              onSelect={(option) => {
                setEmployeeId(option.employee.id);
                setError(null);
              }}
              renderOption={(option) => (
                <>
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-xs font-medium text-[#0f8f76]">
                    {initials(option.employee)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-neutral-800">{option.title}</p>
                    <p className="truncate text-xs text-neutral-500">{option.subtitle} • {option.meta}</p>
                  </div>
                </>
              )}
            />
          )}
          {mode !== "createContractForEmployee" && (
            <div className="rounded-[20px] border border-neutral-100 bg-white p-3 shadow-sm">
              <p className="text-[10px] font-medium uppercase tracking-widest text-neutral-400">Contrato nuevo</p>
              <p className="mt-1 text-sm font-medium text-slate-900">{selectedEmployee ? employeeName(selectedEmployee) : "Selecciona un empleado"}</p>
            </div>
          )}
          {activeContract && mode !== "createContractForEmployee" && <ContractVersionNotice />}
          <ContractFormSection value={contractDraft} arlRisks={arlRisks} onChange={setContractDraft} />
        </div>
      )}
    </PayrollEmployeeSheetShell>
  );
}

function reportPayrollGeneration(generation: PayrollGenerationResult | undefined, saved: string) {
  if (generation?.error) {
    toast.error(`${saved} Pero no se pudo generar su nómina: ${generation.error} Se reintentará al abrir el empleado o «Pagar nómina».`);
  } else {
    toast.success(saved);
  }
  for (const item of generation?.pending ?? []) {
    toast(`${payrollGenerationLabel(item)}: ${item.reason}`);
  }
}

function payrollGenerationLabel(item: { month: number; year: number; installmentNumber: number | null }) {
  const cycle = item.installmentNumber === 1 ? " · Primera quincena" : item.installmentNumber === 2 ? " · Segunda quincena" : "";
  return `${monthNames[item.month - 1]} ${item.year}${cycle}`;
}

const NO_PAYROLL_NEWS_MESSAGE = "No hay una nómina editable para este período.";

function EmployeePayrollEditorSheet({
  open,
  onClose,
  run,
  employee: employeeProp,
  contract: contractProp,
  arlRisks,
  selectedPeriod,
  onChanged,
  onCreateContract,
}: {
  open: boolean;
  onClose: () => void;
  /** Optional: only the «Novedades» tab needs a calculated payroll. */
  run?: PayrollRun | null;
  employee?: Employee | null;
  contract?: Contract | null;
  arlRisks: ArlRiskClass[];
  selectedPeriod?: PayrollPeriod;
  onChanged: () => void;
  onCreateContract?: (employee: Employee) => void;
}) {
  const employee = run?.employee ?? employeeProp ?? null;
  const contract = (run ? run.contract : contractProp) ?? null;
  // Preview rows are not calculated payroll, and a finished contract takes no more novelties.
  const calculatedRun = run && !run.preview && contract?.isActive !== false ? run : null;
  const overtimeInputs = usePayrollOvertimeInputs();
  const [activeTab, setActiveTab] = useState<"horas" | "contrato" | "empleado">("horas");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const mutationRef = useRef(false);
  const [hasPostedHistoryError, setHasPostedHistoryError] = useState(false);

  // Tab 1: Horas/Ajustes State
  const [workedDays, setWorkedDays] = useState("30");
  const [commissions, setCommissions] = useState("0");
  const [nonSalaryBonus, setNonSalaryBonus] = useState("0");
  const [loans, setLoans] = useState("0");
  const [otherDeductions, setOtherDeductions] = useState("0");
  const [simulatedEndDate, setSimulatedEndDate] = useState("");
  const [overtimeHours, setOvertimeHours] = useState<Record<OvertimeType, string>>(defaultOvertimeHours);

  // Tab 2: Contrato State
  const todayIso = new Date().toISOString().slice(0, 10);
  const [salaryMonthly, setSalaryMonthly] = useState("");
  const [startDate, setStartDate] = useState(todayIso);
  const [endDate, setEndDate] = useState("");
  const [contractType, setContractType] = useState<"INDEFINITE" | "FIXED_TERM">("INDEFINITE");
  const [arlRiskClassId, setArlRiskClassId] = useState("");
  const [applyLaw1819, setApplyLaw1819] = useState(true);
  const [isRemote, setIsRemote] = useState(false);
  const [paymentCycle, setPaymentCycle] = useState<"MONTHLY" | "BIWEEKLY">("MONTHLY");

  // Tab 3: Empleado State
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [documentNumber, setDocumentNumber] = useState("");
  const [position, setPosition] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [active, setActive] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [documentNumberError, setDocumentNumberError] = useState<string | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [initialSnapshot, setInitialSnapshot] = useState("");

  useEffect(() => {
    if (!open || !employee) return;
    setError(null);
    setDocumentNumberError(null);
    setActiveTab(calculatedRun ? "horas" : "empleado");

    // Initialize Tab 1 (Novedades)
    // Without a calculated payroll the «Novedades» tab is disabled; keep neutral defaults.
    const initialWorkedDays = String(run?.workedDays ?? run?.usedParameters?.workedDays ?? "30");
    const initialCommissions = String(run?.commissions ?? "0");
    const initialNonSalaryBonus = String(run?.nonSalaryBonus ?? "0");
    const initialLoans = run ? String(runLoanDeductionValue(run)) : "0";
    const initialOtherDeductions = run ? String(runOtherDeductionsValue(run)) : "0";
    setWorkedDays(initialWorkedDays);
    setCommissions(initialCommissions);
    setNonSalaryBonus(initialNonSalaryBonus);

    setLoans(initialLoans);
    setOtherDeductions(initialOtherDeductions);

    setSimulatedEndDate(settlementDefaultEndDate(contract, selectedPeriod));
    const defaultOvertime = defaultOvertimeHours();
    if (run?.usedParameters?.overtimeHours && Array.isArray(run.usedParameters.overtimeHours)) {
      run.usedParameters.overtimeHours.forEach((oh: any) => {
        if (oh.type in defaultOvertime) {
          defaultOvertime[oh.type as OvertimeType] = String(oh.quantity ?? "0");
        }
      });
    }
    setOvertimeHours(defaultOvertime);

    // Initialize Tab 2 (Contrato)
    if (contract) {
      setSalaryMonthly(String(contract.salaryMonthly ?? ""));
      setStartDate(contract.startDate?.slice(0, 10) ?? todayIso);
      setEndDate(contract.endDate?.slice(0, 10) ?? "");
      setContractType((contract.contractType as "INDEFINITE" | "FIXED_TERM") ?? "INDEFINITE");
      setArlRiskClassId(contract.arlRiskClassId ?? contract.arlRiskClass?.id ?? "");
      setApplyLaw1819(contract.applyLaw1819 ?? true);
      setIsRemote(contract.isRemote ?? false);
      setPaymentCycle((contract.paymentCycle as "MONTHLY" | "BIWEEKLY") ?? "MONTHLY");
    }

    // Initialize Tab 3 (Empleado)
    const currentFirstName = employee.firstName?.trim() ?? "";
    const currentLastName = employee.lastName?.trim() ?? "";
    let finalFirstName = currentFirstName;
    let finalLastName = currentLastName;
    if (currentFirstName || currentLastName) {
      setFirstName(currentFirstName);
      setLastName(currentLastName);
    } else {
      const parts = employeeName(employee).trim().split(/\s+/).filter(Boolean);
      finalFirstName = parts[0] ?? "";
      finalLastName = parts.slice(1).join(" ");
      setFirstName(finalFirstName);
      setLastName(finalLastName);
    }
    setDocumentNumber(employee.documentNumber ?? "");
    setPosition(employee.position ?? "");
    setEmail(employee.email ?? "");
    setPhone(employee.phone ?? "");
    setActive(employee.isActive === false ? "INACTIVE" : "ACTIVE");

    setInitialSnapshot(JSON.stringify({
      workedDays: initialWorkedDays,
      commissions: initialCommissions,
      nonSalaryBonus: initialNonSalaryBonus,
      loans: initialLoans,
      otherDeductions: initialOtherDeductions,
      salaryMonthly: String(contract?.salaryMonthly ?? ""),
      startDate: contract?.startDate?.slice(0, 10) ?? todayIso,
      endDate: contract?.endDate?.slice(0, 10) ?? "",
      contractType: (contract?.contractType as "INDEFINITE" | "FIXED_TERM") ?? "INDEFINITE",
      arlRiskClassId: contract?.arlRiskClassId ?? contract?.arlRiskClass?.id ?? "",
      applyLaw1819: contract?.applyLaw1819 ?? true,
      isRemote: contract?.isRemote ?? false,
      paymentCycle: (contract?.paymentCycle as "MONTHLY" | "BIWEEKLY") ?? "MONTHLY",
      firstName: finalFirstName,
      lastName: finalLastName,
      documentNumber: employee.documentNumber ?? "",
      position: employee.position ?? "",
      email: employee.email ?? "",
      phone: employee.phone ?? "",
      active: employee.isActive === false ? "INACTIVE" : "ACTIVE"
    }));
  }, [open, run, employee, contract, selectedPeriod, todayIso]);

  const changeTab = (tab: "horas" | "contrato" | "empleado") => {
    setActiveTab(tab);
    window.requestAnimationFrame(() => contentRef.current?.scrollTo({ top: 0 }));
  };

  const buildPayload = useCallback((): CalculatePayrollPayload | null => {
    const parsedWorkedDays = numberValue(workedDays);
    if (!Number.isInteger(parsedWorkedDays) || parsedWorkedDays < 1 || parsedWorkedDays > 30) {
      return null;
    }
    const overtimePayload = overtimeInputs
      .map((item) => ({
        type: item.type,
        quantity: numberValue(overtimeHours[item.type]),
      }))
      .filter((item) => item.quantity > 0);

    return {
      workedDays: parsedWorkedDays,
      commissions: numberValue(commissions),
      nonSalaryBonus: numberValue(nonSalaryBonus),
      loanDeduction: numberValue(loans),
      otherDeductions: numberValue(otherDeductions),
      overtimeHours: overtimePayload.length ? overtimePayload : undefined,
    };
  }, [workedDays, commissions, nonSalaryBonus, loans, otherDeductions, overtimeHours]);
  // Stable Date objects so the calendars keep the month being browsed across re-renders.
  const startCalendarDate = useMemo(() => (startDate ? dateFromKey(startDate) : null), [startDate]);
  const endCalendarDate = useMemo(() => (endDate ? dateFromKey(endDate) : null), [endDate]);

  if (!open || !employee) return null;

  // No calculated payroll: novelties cannot be edited here (no fictitious runs are created).
  const editable = Boolean(calculatedRun) && isPeriodEditable(selectedPeriod);

  const totalOvertimeHours = overtimeInputs.reduce(
    (sum, item) => sum + numberValue(overtimeHours[item.type]),
    0,
  );

  const saveNews = async () => {
    if (!calculatedRun) return setError(NO_PAYROLL_NEWS_MESSAGE);
    if (!selectedPeriod) return setError("Selecciona un periodo.");
    if (!editable) return setError("Este perodo ya fue liquidado. No se pueden modificar novedades.");
    const parsedWorkedDays = numberValue(workedDays);
    if (!Number.isInteger(parsedWorkedDays) || parsedWorkedDays < 1 || parsedWorkedDays > 30) {
      return setError("Los dias trabajados deben estar entre 1 y 30.");
    }
    if (mutationRef.current) return;
    mutationRef.current = true;
    setSubmitting(true);
    try {
      const payload = buildPayload();
      if (!payload) return setError("Revisa los valores de novedades.");
      await payrollApi.calculateEmployee(selectedPeriod.id, employee.id, payload);
      toast.success("Novedades guardadas");
      onChanged();
      onClose();
    } catch (err) {
      const message = payrollErrorMessage(err, "No se pudieron guardar las novedades.");
      setError(message);
      toast.error(message);
    } finally {
      mutationRef.current = false;
      setSubmitting(false);
    }
  };

  const saveContract = async () => {
    if (!contract?.id) return setError("No hay contrato asignado.");
    if (numberValue(salaryMonthly) <= 0) return setError("El salario mensual debe ser mayor a 0.");
    if (!startDate) return setError("La fecha de ingreso es obligatoria.");
    if (!arlRiskClassId) return setError("Selecciona ARL.");
    if (mutationRef.current) return;
    mutationRef.current = true;
    setSubmitting(true);
    try {
      const payload = {
        contractType,
        salaryMonthly: numberValue(salaryMonthly),
        startDate,
        endDate: endDate || undefined,
        isRemote,
        applyLaw1819,
        paymentCycle,
        arlRiskClassId,
      };
      const { payrollGeneration } = await payrollApi.updateContract(contract.id, payload);
      reportPayrollGeneration(payrollGeneration, "Contrato actualizado.");
      onChanged();
      onClose();
    } catch (err) {
      const message = payrollErrorMessage(err, "No se pudo guardar el contrato.");
      if (err instanceof AppApiError && (err.message.includes("Contract has posted payroll history") || message.includes("nueva versi\u00f3n"))) {
        setHasPostedHistoryError(true);
      }
      setError(message);
      toast.error(message);
    } finally {
      mutationRef.current = false;
      setSubmitting(false);
    }
  };

  const saveEmployee = async () => {
    if (!firstName.trim()) return setError("El nombre es obligatorio.");
    if (!lastName.trim()) return setError("El apellido es obligatorio.");
    if (!documentNumber.trim()) return setError("El documento es obligatorio.");
    if (mutationRef.current) return;
    mutationRef.current = true;
    setSubmitting(true);
    setDocumentNumberError(null);
    try {
      const payload = {
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        documentNumber: documentNumber.trim(),
        position: position.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
      };
      await payrollApi.updateEmployee(employee.id, payload);
      toast.success("Empleado actualizado");
      onChanged();
      onClose();
    } catch (err) {
      if (isDuplicateEmployeeDocumentError(err)) {
        setDocumentNumberError(duplicateEmployeeDocumentMessage);
      } else {
        setError(err instanceof AppApiError ? err.message : "No se pudo guardar el empleado.");
      }
    } finally {
      mutationRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSave = () => {
    if (activeTab === "horas") {
      saveNews();
    } else if (activeTab === "contrato") {
      saveContract();
    } else if (activeTab === "empleado") {
      saveEmployee();
    }
  };

  return (
    <div {...MODAL_OPEN_ATTRIBUTE} className="fixed inset-0 z-[120] flex items-end justify-center bg-black/40 p-0 backdrop-blur-sm sm:items-center sm:p-4 lg:left-[408px]">
      {/* OVERLAY BACKDROP */}
      <div
        className="fixed inset-0 -z-10 bg-black/40 transition-opacity duration-300"
        onClick={onClose}
      />

      {/* MODAL DIALOG CONTAINER */}
      <div className="relative z-10 flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[28px] border border-neutral-200 bg-white shadow-2xl animate-in fade-in zoom-in-95 duration-200 sm:max-h-[85vh] sm:rounded-[28px]">
        <div className="shrink-0 border-b border-neutral-100 bg-white px-5 pb-4 pt-4">
          {/* Header */}
          <div className="mb-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-lg font-medium text-slate-900">{employeeName(employee)}</h2>
              <p className="mt-0.5 truncate text-xs font-medium text-slate-500">
                {employee.documentNumber ?? "Sin doc."} • {employeeRole(employee, contract)}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const currentSnapshot = JSON.stringify({
                    workedDays, commissions, nonSalaryBonus, loans, otherDeductions,
                    salaryMonthly, startDate, endDate, contractType, arlRiskClassId, applyLaw1819, isRemote, paymentCycle,
                    firstName, lastName, documentNumber, position, email, phone, active
                  });
                  if (currentSnapshot !== initialSnapshot) {
                    toast((t) => (
                      <div className="flex flex-col gap-2">
                        <p className="text-xs font-medium text-slate-800">Tienes cambios sin guardar. ¿Deseas descartar o continuar editando?</p>
                        <div className="flex justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              toast.dismiss(t.id);
                              onClose();
                            }}
                            className="rounded-lg bg-rose-500 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-rose-600"
                          >
                            Descartar
                          </button>
                          <button
                            type="button"
                            onClick={() => toast.dismiss(t.id)}
                            className="rounded-lg bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200"
                          >
                            Continuar
                          </button>
                        </div>
                      </div>
                    ), { duration: 5000 });
                  } else {
                    onClose();
                  }
                }}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200"
                aria-label="Cerrar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => changeTab("horas")}
              disabled={!calculatedRun}
              title={calculatedRun ? undefined : NO_PAYROLL_NEWS_MESSAGE}
              className={cn("flex-1 rounded-lg py-2 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-slate-500", activeTab === "horas" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700")}
            >
              Novedades
            </button>
            <button
              type="button"
              onClick={() => changeTab("contrato")}
              className={cn("flex-1 rounded-lg py-2 text-xs font-medium transition-colors", activeTab === "contrato" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700")}
            >
              Contrato
            </button>
            <button
              type="button"
              onClick={() => changeTab("empleado")}
              className={cn("flex-1 rounded-lg py-2 text-xs font-medium transition-colors", activeTab === "empleado" ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700")}
            >
              Empleado
            </button>
          </div>
        </div>

        {/* Form Body */}
        <div ref={contentRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-neutral-50/30 px-5 py-4 overscroll-contain">
          {activeTab === "horas" && calculatedRun && (
            <div className="space-y-3">
              {!editable && (
                <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                  Este periodo ya fue liquidado. No se pueden modificar novedades.
                </p>
              )}
              <div className="grid grid-cols-2 gap-3">
                <FieldBlock label="Dias trabajados">
                  <BigInput value={workedDays} onChange={(event) => setWorkedDays(event.target.value)} type="number" min="1" max="30" disabled={!editable} />
                </FieldBlock>
                <FieldBlock label="Prestamos">
                  <BigInput value={loans} onChange={(event) => setLoans(event.target.value)} type="number" min="0" disabled={!editable} />
                </FieldBlock>
                <FieldBlock label="Comisiones salariales">
                  <BigInput value={commissions} onChange={(event) => setCommissions(event.target.value)} type="number" min="0" disabled={!editable} />
                </FieldBlock>
                <FieldBlock label="Bonos no salariales">
                  <BigInput value={nonSalaryBonus} onChange={(event) => setNonSalaryBonus(event.target.value)} type="number" min="0" disabled={!editable} />
                </FieldBlock>
                <FieldBlock label="Otras deducciones">
                  <BigInput value={otherDeductions} onChange={(event) => setOtherDeductions(event.target.value)} type="number" min="0" disabled={!editable} />
                </FieldBlock>
              </div>
            </div>
          )}

          {activeTab === "contrato" && (
            <div className="space-y-3">
              {contract ? (
                <div className="rounded-[22px] border border-neutral-100 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-slate-400">Contrato actual</p>
                      <p className="mt-0.5 text-sm font-semibold text-slate-900">{employee.position || "Sin cargo definido"}</p>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {contract.contractType === "INDEFINITE" ? "Término indefinido" : contract.contractType === "FIXED_TERM" ? "Término fijo" : "Obra o labor"} · Salario: ${Number(contract.salaryMonthly || 0).toLocaleString("es-CO")}
                      </p>
                    </div>
                    <span className={cn("rounded-full px-2.5 py-1 text-[11px] font-semibold", contract.isActive !== false ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700")}>
                      {contract.isActive !== false ? "Activo" : "Inactivo"}
                    </span>
                  </div>
                </div>
              ) : (
                <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
                  Este empleado no tiene contrato registrado. Completa la información a continuación para crearlo.
                </p>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldBlock label="Tipo de contrato" as="div">
                  <CustomSelect
                    id="payroll-contract-type"
                    value={contractType}
                    options={CONTRACT_TYPE_OPTIONS}
                    onChange={(value) => setContractType(value as typeof contractType)}
                    disabled={hasPostedHistoryError}
                    dropdownPosition="bottom"
                    revealOnOpen
                    className="h-12"
                  />
                </FieldBlock>
                <FieldBlock label="Riesgo ARL" as="div">
                  <CustomSelect
                    id="payroll-arl-risk"
                    value={arlRiskClassId}
                    placeholder="Seleccioná el riesgo"
                    options={arlRisks.map((item: ArlRiskClass) => ({ value: item.id, label: `Riesgo ${item.level} (${arlRateLabel(item.rate)})` }))}
                    onChange={setArlRiskClassId}
                    disabled={hasPostedHistoryError}
                    dropdownPosition="bottom"
                    revealOnOpen
                    className="h-12"
                  />
                </FieldBlock>
              </div>

              {Boolean(contract && contract.isActive !== false) && (
                <p className="mt-1 text-[11px] font-medium text-slate-500">
                  Contrato activo vigente. Para crear uno nuevo, primero debes inactivar o liquidar el contrato actual.
                </p>
              )}

              {hasPostedHistoryError && (
                <div className="space-y-2 rounded-[20px] border border-amber-200 bg-amber-50 p-3 text-xs font-medium text-amber-800">
                  Este contrato tiene nómina liquidada. Los cambios críticos requieren una nueva versión de contrato.
                </div>
              )}

              <div className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2", hasPostedHistoryError && "pointer-events-none opacity-50")}>
                <FieldBlock label="Fecha ingreso" as="div">
                  <DayPickerCalendar
                    id="payroll-contract-start-calendar"
                    tone="blue"
                    showYearNavigation
                    revealOnOpen
                    selectedDate={startCalendarDate}
                    placeholder="Sin fecha"
                    formatLabel={formatNumericDate}
                    onSelectDate={(date) => setStartDate(formatLocalDateKey(date))}
                  />
                </FieldBlock>
                <FieldBlock label="Fecha salida" as="div">
                  <DayPickerCalendar
                    id="payroll-contract-end-calendar"
                    tone="blue"
                    showYearNavigation
                    revealOnOpen
                    selectedDate={endCalendarDate}
                    placeholder="Sin fecha de salida"
                    formatLabel={formatNumericDate}
                    onSelectDate={(date) => setEndDate(formatLocalDateKey(date))}
                  />
                </FieldBlock>
              </div>

              <FieldBlock label="Salario mensual">
                <BigInput
                  value={salaryMonthly ? Number(String(salaryMonthly).replace(/\D/g, "")).toLocaleString("es-CO") : ""}
                  onChange={(event) => {
                    const raw = event.target.value.replace(/\D/g, "");
                    setSalaryMonthly(raw);
                  }}
                  placeholder="0"
                  disabled={hasPostedHistoryError}
                />
              </FieldBlock>

              <div className="grid grid-cols-2 gap-3">
                <FieldBlock label="Exención Ley 1819">
                  <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
                    <SegmentedOption value={true} current={applyLaw1819} onChange={setApplyLaw1819} disabled={hasPostedHistoryError}>Sí</SegmentedOption>
                    <SegmentedOption value={false} current={applyLaw1819} onChange={setApplyLaw1819} disabled={hasPostedHistoryError}>No</SegmentedOption>
                  </div>
                </FieldBlock>
                <FieldBlock label="Trabajo remoto">
                  <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
                    <SegmentedOption value={true} current={isRemote} onChange={setIsRemote} disabled={hasPostedHistoryError}>Sí</SegmentedOption>
                    <SegmentedOption value={false} current={isRemote} onChange={setIsRemote} disabled={hasPostedHistoryError}>No</SegmentedOption>
                  </div>
                </FieldBlock>
              </div>

              <FieldBlock label="Frecuencia de pago">
                <div className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1">
                  <SegmentedOption value="MONTHLY" current={paymentCycle} onChange={setPaymentCycle} disabled={hasPostedHistoryError}>Mensual</SegmentedOption>
                  <SegmentedOption value="BIWEEKLY" current={paymentCycle} onChange={setPaymentCycle} disabled={hasPostedHistoryError}>Quincenal</SegmentedOption>
                </div>
              </FieldBlock>
            </div>
          )}

          {activeTab === "empleado" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <FieldBlock label="Nombre">
                  <BigInput value={firstName} onChange={(event) => setFirstName(event.target.value)} placeholder="Juan" />
                </FieldBlock>
                <FieldBlock label="Apellido">
                  <BigInput value={lastName} onChange={(event) => setLastName(event.target.value)} placeholder="Perez" />
                </FieldBlock>
                <FieldBlock label="Número de documento">
                  <BigInput
                    value={documentNumber}
                    onChange={(event) => {
                      setDocumentNumber(event.target.value);
                      setDocumentNumberError(null);
                    }}
                    placeholder="123456789"
                    aria-invalid={Boolean(documentNumberError)}
                    className={documentNumberError ? "border-rose-400 focus:border-rose-500" : undefined}
                  />
                  {documentNumberError && <p className="mt-1 px-1 text-xs font-medium text-rose-600">{documentNumberError}</p>}
                </FieldBlock>
                <FieldBlock label="Cargo">
                  <BigInput value={position} onChange={(event) => setPosition(event.target.value)} placeholder="Auxiliar" />
                </FieldBlock>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <FieldBlock label="Telefono">
                  <BigInput value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="3001234567" />
                </FieldBlock>
                <FieldBlock label="Correo opcional">
                  <BigInput value={email} onChange={(event) => setEmail(event.target.value)} placeholder="correo@empresa.com" type="email" />
                </FieldBlock>
              </div>
            </div>
          )}
        </div>

        {/* MODAL FOOTER */}
        <div className="shrink-0 border-t border-neutral-100 bg-white px-5 py-3.5">
          <PayrollSheetFooter
            composer
            error={error}
            primaryLabel="Guardar"
            submitting={submitting}
            primaryDisabled={activeTab === "horas" && !editable}
            onCancel={onClose}
            onPrimary={handleSave}
          />
        </div>
      </div>
    </div>
  );
}

function PayrollSummaryPanel({
  run,
  expanded,
  onToggleExpanded,
  onTogglePayment,
  selectedPeriod,
  visualPaid,
  onToggleVisualPaid,
  onEmployeeAction,
  badge,
}: {
  run: PayrollRun;
  expanded: boolean;
  onToggleExpanded: () => void;
  onTogglePayment: (run: PayrollRun) => void;
  selectedPeriod?: PayrollPeriod;
  visualPaid?: boolean;
  onToggleVisualPaid?: (run: PayrollRun, paid: boolean) => void;
  onEmployeeAction?: (action: EmployeeMenuAction, run: PayrollRun) => void;
  badge?: EmployeeStatusBadge;
}) {
  // Valores escalados al período activo (quincenal o mensual)
  const netPayDisplay = toNumber(run.netPay);
  const salaryDisplay = toNumber(run.salaryEarned);
  const realCostDisplay = toNumber(run.realEmployerCost);
  const isFortnightResult = selectedPeriod?.paymentCycle === "BIWEEKLY" || (run.preview && run.estimatedSegments?.length === 1);
  const devengadoLabel = isFortnightResult ? "Devengado quincenal" : "Devengado mensual";
  const extras = [
    { label: "Horas extras", value: run.overtimeAmount },
    { label: "Comisiones", value: run.commissions },
    { label: "Bonificaciones", value: run.nonSalaryBonus },
  ].filter((item) => toNumber(item.value) > 0);
  const viewModel = payrollRunViewModel(run);

  const isBiweekly = run.contract?.paymentCycle === "BIWEEKLY";
  const canCalculateNews = run.contract?.isActive !== false && !run.contract?.endDate;
  const primarySalaryPayment = viewModel.salaryPayments[0];

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onToggleExpanded}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onToggleExpanded();
        }
      }}
      className="min-w-full snap-start text-left"
      aria-expanded={expanded}
    >
      <article
        className="overflow-hidden rounded-[24px] border border-slate-100 bg-white p-4 shadow-[0_8px_24px_rgba(15,23,42,0.08)] transition hover:shadow-md cursor-pointer"
      >
        <div className="mb-3 flex items-start gap-3">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-sm font-medium text-[#0f8f76]">
            {initials(run.employee)}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-medium text-slate-900">{employeeName(run.employee)}</p>
            <p className="mt-0.5 text-[12px] font-medium uppercase text-slate-500">{employeeRole(run.employee, run.contract)}</p>
            <p className="mt-0.5 text-[11px] text-slate-400">{run.employee.documentNumber ?? "Sin documento"}</p>
          </div>
          <div className="flex items-start gap-2">
            <div className="text-right">
              <p className="text-[16px] font-medium tabular-nums text-[#0fb18f]">{money(netPayDisplay)}</p>
              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                {isFortnightResult ? "Neto quincenal" : "Transferencia neta"}
              </p>
            </div>
            <EmployeeActionsMenu onAction={(action) => onEmployeeAction?.(action, run)} />
          </div>
        </div>
        <EmployeeStatusChip badge={badge} />

        <div className="mt-4 space-y-2">
          <p className="mb-2 text-[11px] font-medium uppercase tracking-wider text-slate-400">{devengadoLabel}</p>
          <MoneyLine label="Sueldo básico" value={salaryDisplay} color="text-slate-800" valueColor="text-slate-900" medium />

          {extras.length > 0 && (
            <div className="my-2 ml-4 space-y-1.5 rounded-2xl bg-[#c3975c]/10 px-3 py-2">
              <p className="mb-1 text-[10px] font-medium uppercase tracking-wider text-[#ba965e]">Desglose de extras</p>
              {extras.map((item) => (
                <MoneyLine
                  key={item.label}
                  label={item.label}
                  value={item.value}
                  color="text-[#ba965e]"
                  valueColor="text-[#ba965e]"
                />
              ))}
            </div>
          )}

          <MoneyLine
            label={viewModel.allowanceLabel}
            value={toNumber(viewModel.allowanceValue)}
            color="text-[#0fb18f]"
            valueColor="text-[#0fb18f]"
            sign="+"
          />
          <div>
            <PayrollDeductionsBreakdown run={run} showNetPay />
          </div>

        </div>

        <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
          <div className="flex items-center gap-2">
            {primarySalaryPayment && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTogglePayment(run);
                }}
                className={cn(
                  "rounded-full px-3 py-1 text-[10px] font-medium uppercase tracking-wider transition-colors",
                  viewModel.allPaid
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-slate-100 text-slate-500 hover:bg-slate-200 cursor-pointer"
                )}
              >
                {viewModel.paymentStatusLabel}
              </button>
            )}
            {!primarySalaryPayment && (
              <span className="rounded-full bg-slate-100 px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-slate-500">
                {run.preview ? "Vista previa" : "Pendiente pago"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-right">
            <div>
              <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                {isFortnightResult ? "Costo real empresa (quincenal)" : "Costo real empresa"}
              </p>
              <p className="text-[15px] font-medium tabular-nums text-slate-800">{money(realCostDisplay)}</p>
            </div>
            <ChevronDown className={cn("h-4 w-4 transition text-slate-500 ml-1", expanded && "rotate-180")} />
          </div>
        </div>

        <div className={cn("grid transition-all duration-300", expanded ? "grid-rows-[1fr] pt-4 opacity-100" : "grid-rows-[0fr] opacity-0")}>
          <div className="min-h-0 overflow-hidden space-y-3">
            <SectionBreakdown
              title="Seguridad Social"
              color="#5b8def"
              totalLabel="Total Seguridad Social"
              rows={[
                { label: "Salud empleador", value: run.employerHealth },
                { label: "Pension empleador", value: run.employerPension },
                { label: "ARL", value: run.employerArl },
              ]}
            />
            <SectionBreakdown
              title="Parafiscales"
              color="#5b8def"
              totalLabel="Total Parafiscales"
              rows={[
                { label: "CCF", value: run.compensationFund },
                { label: "SENA", value: run.sena },
                { label: "ICBF", value: run.icbf },
              ]}
            />
            <SectionBreakdown
              title="Prestaciones Sociales"
              color="#8b5cf6"
              totalLabel="Total Prestaciones Sociales"
              rows={[
                { label: "Cesantias", value: run.severance },
                { label: "Intereses cesantias", value: run.severanceInterest },
                { label: "Prima", value: run.serviceBonus },
                { label: "Vacaciones", value: run.vacation },
              ]}
            />
          </div>
        </div>
      </article>
    </div>
  );
}

function SettlementPanelLegacy({ settlement }: { settlement?: Settlement }) {
  if (!settlement) {
    return (
      <article className="flex min-w-full snap-start flex-col justify-center rounded-[24px] border border-dashed border-slate-200 bg-white p-5 text-center shadow-sm">
        <ReceiptText className="mx-auto h-7 w-7 text-slate-300" />
        <p className="mt-3 text-sm font-medium text-slate-700">Liquidación año vigente</p>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          No hay liquidación calculada.
        </p>
      </article>
    );
  }

  const params = (settlement.usedParameters ?? {}) as any;
  const cutoffStartDate = settlement.cutoffStartDate ?? params.cutoffStartDate ?? settlement.startDate;
  const settlementDate = settlement.settlementDate ?? settlement.calculationEndDate ?? settlement.endDate;
  const startDateStr = formatSettlementDate(cutoffStartDate);
  const endDateStr = formatSettlementDate(settlementDate);
  const causedDays = settlement.causedDays ?? toNumber(params.causedDays ?? settlement.totalWorkedDays);
  const serviceBonus = settlement.serviceBonus ?? settlement.serviceBonusTotal ?? 0;

  const calculatedTotal =
    toNumber(settlement.severance) +
    toNumber(settlement.severanceInterest) +
    toNumber(serviceBonus) +
    toNumber(settlement.vacation);

  const totalWorkedDays = toNumber(causedDays);
  const rawVacDays = settlement.vacationDays !== undefined && settlement.vacationDays !== null
    ? toNumber(settlement.vacationDays)
    : (totalWorkedDays * 15 / 360);
  const formattedVacationDays = formatSettlementVacationDays(rawVacDays);

  const hourlyRateVal = toNumber(settlement.hourlyRate ?? params.hourlyRate);

  const formattedHourlyRate = hourlyRateVal > 0
    ? hourlyRateVal.toFixed(1).split(".")[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + (hourlyRateVal.toFixed(1).split(".")[1] || "0")
    : "0,0";

  return (
    <article className="min-w-full snap-start rounded-[24px] border border-slate-100 bg-white p-5 shadow-[0_8px_24px_rgba(15,23,42,0.08)]">
      <h3 className="text-sm font-medium text-slate-900 mb-4">Liquidación año vigente</h3>

      {/* Fechas */}
      <div className="grid grid-cols-2 gap-4 border-b border-slate-100 pb-3 mb-3">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Fecha corte inicial</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{startDateStr}</p>
        </div>
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Fecha liquidación</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{endDateStr}</p>
        </div>
      </div>

      <div className="border-b border-slate-100 pb-3 mb-3">
        <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Días causados</p>
        <p className="text-sm font-semibold text-slate-700 mt-0.5">{causedDays}</p>
      </div>

      {/* Prestaciones */}
      <div className="space-y-2 pb-3 mb-3 border-b border-slate-100">
        <MoneyLine label="Cesantías causadas" value={settlement.severance} color="text-slate-600" valueColor="text-slate-800" />
        <MoneyLine label="Intereses cesantías causados" value={settlement.severanceInterest} color="text-slate-600" valueColor="text-slate-800" />
        <MoneyLine label="Prima de servicios" value={serviceBonus} color="text-slate-600" valueColor="text-slate-800" />
        <MoneyLine label="Vacaciones" value={settlement.vacation} color="text-slate-600" valueColor="text-slate-800" />
      </div>

      {/* Total */}
      <div className="flex justify-between items-center mb-4 pt-1">
        <span className="text-[13px] font-medium text-slate-800">Total</span>
        <span className="text-base font-medium text-violet-700">{money(calculatedTotal)}</span>
      </div>

      <p className="mb-3 rounded-2xl bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-800">
        Consulta el icono de informacion para ver el alcance de la estimacion.
      </p>

      <div className="space-y-1.5 pt-2 border-t border-slate-50">
        <div className="flex justify-between items-center text-xs">
          <span className="text-slate-400 font-medium">Días de vacaciones</span>
          <span className="font-semibold text-slate-600">{formattedVacationDays}</span>
        </div>
        <div className="flex justify-between items-center text-xs">
          <span className="text-slate-400 font-medium">Valor hora</span>
          <span className="font-semibold text-slate-600">{formattedHourlyRate}</span>
        </div>
      </div>
    </article>
  );
}

function SettlementPanel({
  settlement,
  onLiquidate,
  liquidated,
  posting,
}: {
  settlement?: Settlement;
  onLiquidate?: () => void;
  liquidated?: boolean;
  posting?: boolean;
}) {
  const [showInfo, setShowInfo] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [payModal, setPayModal] = useState<{ semester: 1 | 2; amount: number } | null>(null);
  const [regularizationModal, setRegularizationModal] = useState<{
    contractId: string;
    benefitType: "PRIMA";
    amount: number;
    year: number;
    semester: 1 | 2;
    missingProvision: number;
    calculatedAmount: number;
    provisionedAmount: number;
    paymentMethod?: "CASH" | "BANK_TRANSFER" | "OTHER";
    requiredAmount?: number;
    missingAmount?: number;
  } | null>(null);
  const [submittingPrima, setSubmittingPrima] = useState(false);
  const submittingPrimaRef = useRef(false);
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "BANK_TRANSFER" | "OTHER">("BANK_TRANSFER");
  const [benefitPayments, setBenefitPayments] = useState<PayrollBenefitPayment[]>([]);
  const paymentCalculationYear = settlement
    ? settlement.calculationYear ?? new Date(settlement.effectiveEndDate ?? settlement.settlementDate ?? settlement.calculationEndDate ?? settlement.endDate).getFullYear()
    : new Date().getFullYear();

  useEffect(() => {
    if (!settlement?.contractId) return;
    // Cancel on contract change/unmount (e.g. deleted employee): late responses never apply.
    const controller = new AbortController();
    payrollApi.listBenefitPayments(settlement.contractId, controller.signal)
      .then(setBenefitPayments)
      .catch((error) => { if (!controller.signal.aborted) console.error(error); });
    return () => controller.abort();
  }, [settlement?.contractId]);

  const closePaymentModal = (force = false) => {
    if (!force && submittingPrimaRef.current) return;
    setPayModal(null);
    setRegularizationModal(null);
  };

  const refreshBenefitPayments = async (contractId: string) => {
    try {
      setBenefitPayments(await payrollApi.listBenefitPayments(contractId));
    } catch (error) {
      console.error("[payroll] unable to refresh benefit payments", error);
    }
  };

  const submitPrimaPayment = async () => {
    if (!settlement?.contractId || !payModal || submittingPrimaRef.current) return;
    submittingPrimaRef.current = true;
    setSubmittingPrima(true);
    try {
      await payrollApi.createBenefitPayment(settlement.contractId, {
        type: "PRIMA",
        amount: payModal.amount,
        year: paymentCalculationYear,
        semester: payModal.semester,
        paymentMethod,
        status: "PAID",
      });
      toast.success("Prima registrada como pagada.");
      closePaymentModal(true);
      await refreshBenefitPayments(settlement.contractId);
    } catch (err: any) {
      if (process.env.NODE_ENV === "development") {
        console.log("[payroll][prima-payment-catch]", {
          err,
          code: err?.code,
          detailsCode: err?.details?.code,
          raw: err?.raw,
          details: err?.details,
        });
      }

      const isAlreadyPaidConflict =
        err instanceof AppApiError &&
        err.status === 409 &&
        (err.message?.toLowerCase().includes("ya fue pagada") ||
          err.message?.toLowerCase().includes("already paid") ||
          err.message?.toLowerCase().includes("exist"));

      if (isAlreadyPaidConflict) {
        toast.success("Prima registrada como pagada.");
        closePaymentModal(true);
        await refreshBenefitPayments(settlement.contractId);
        return;
      }

      let rawParsed: any = {};
      try {
        if (typeof err?.raw === "string") rawParsed = JSON.parse(err.raw);
        else if (typeof err?.details?.raw === "string") rawParsed = JSON.parse(err.details.raw);
      } catch (_) { }

      const code = err?.details?.code || err?.code || rawParsed?.code || "";

      if (
        code === "INSUFFICIENT_PROVISION_REQUIRES_REGULARIZATION" ||
        code === "INSUFFICIENT_PROVISION_REQUIRED"
      ) {
        setPayModal(null);
        setRegularizationModal({
          contractId: settlement.contractId,
          benefitType: "PRIMA",
          amount: payModal.amount,
          year: Number(err.details?.year ?? rawParsed?.year ?? paymentCalculationYear),
          semester: ((err.details?.semester ?? rawParsed?.semester ?? payModal.semester) === 2 ? 2 : 1) as 1 | 2,
          paymentMethod,
          requiredAmount: Number(err.details?.requiredAmount ?? rawParsed?.requiredAmount ?? payModal.amount),
          provisionedAmount: Number(err.details?.provisionedAmount ?? rawParsed?.provisionedAmount ?? 0),
          missingAmount: Number(err.details?.missingAmount ?? rawParsed?.missingAmount ?? payModal.amount),
          calculatedAmount: Number(err.details?.requiredAmount ?? rawParsed?.requiredAmount ?? payModal.amount),
          missingProvision: Number(err.details?.missingAmount ?? rawParsed?.missingAmount ?? payModal.amount),
        });
        return;
      }
      toast.error(err.message || "Error al registrar el pago.");
    } finally {
      submittingPrimaRef.current = false;
      setSubmittingPrima(false);
    }
  };

  const submitRegularizedPrimaPayment = async () => {
    if (!settlement?.contractId || !regularizationModal || submittingPrimaRef.current) return;
    submittingPrimaRef.current = true;
    setSubmittingPrima(true);
    const payload = {
      type: "PRIMA",
      amount: regularizationModal.amount,
      year: regularizationModal.year,
      semester: regularizationModal.semester,
      paymentMethod: regularizationModal.paymentMethod ?? "BANK_TRANSFER",
      regularizeMissingProvision: true,
    };
    if (process.env.NODE_ENV === "development") {
      console.log("[payroll][regularized-prima-payment] payload", payload);
    }
    try {
      await payrollApi.createBenefitPayment(settlement.contractId, payload);
      toast.success("Prima pagada y regularización contable registrada.");
      closePaymentModal(true);
      await refreshBenefitPayments(settlement.contractId);
    } catch (err: any) {
      const isAlreadyPaidConflict =
        err instanceof AppApiError &&
        err.status === 409 &&
        (err.message?.toLowerCase().includes("ya fue pagada") ||
          err.message?.toLowerCase().includes("already paid") ||
          err.message?.toLowerCase().includes("exist"));

      if (isAlreadyPaidConflict) {
        toast.success("Prima pagada y regularización contable registrada.");
        closePaymentModal(true);
        await refreshBenefitPayments(settlement.contractId);
        return;
      }
      toast.error(err.message || "Error al registrar el pago.");
    } finally {
      submittingPrimaRef.current = false;
      setSubmittingPrima(false);
    }
  };

  if (!settlement) {
    return (
      <article className="flex min-w-full snap-start flex-col justify-center rounded-[24px] border border-dashed border-slate-200 bg-white p-5 text-center shadow-sm">
        <ReceiptText className="mx-auto h-7 w-7 text-slate-300" />
        <p className="mt-3 text-sm font-medium text-slate-700">Liquidacion año vigente</p>
        <p className="mt-1 text-xs leading-relaxed text-slate-400">
          No hay liquidacion calculada.
        </p>
      </article>
    );
  }

  const params = (settlement.usedParameters ?? {}) as any;
  const startDateStr = formatSettlementDate(params.originalContractStartDate ?? settlement.startDate);
  const requestedEndDate = settlement.requestedEndDate ?? params.requestedEndDate ?? settlement.endDate;
  const effectiveEndDate = settlement.effectiveEndDate ?? params.effectiveEndDate ?? settlement.settlementDate ?? settlement.calculationEndDate ?? settlement.endDate;
  const requestedEndDateStr = formatSettlementDate(requestedEndDate);
  const effectiveEndDateStr = formatSettlementDate(effectiveEndDate);
  const hasMvpCutoff = requestedEndDateStr !== effectiveEndDateStr;
  const causedDays = settlement.causedDays ?? toNumber(params.causedDays ?? settlement.totalWorkedDays);
  const semester1Days = settlement.semester1Days ?? settlement.semesterOneDays ?? toNumber(params.semester1Days ?? params.daysWorkedSemester1);
  const semester2Days = settlement.semester2Days ?? settlement.semesterTwoDays ?? toNumber(params.semester2Days ?? params.daysWorkedSemester2);
  const backendServiceBonusSemester1 = settlement.serviceBonusSemester1 ?? settlement.serviceBonusSemesterOne ?? 0;
  const backendServiceBonusSemester2 = settlement.serviceBonusSemester2 ?? settlement.serviceBonusSemesterTwo ?? 0;

  const rawVacDays = settlement.vacationDays !== undefined && settlement.vacationDays !== null
    ? toNumber(settlement.vacationDays)
    : (toNumber(causedDays) / 24);
  const formattedVacationDays = formatSettlementVacationDays(rawVacDays);

  const hourlyRateVal = toNumber(settlement.hourlyRate ?? params.hourlyRate);
  const formattedHourlyRate = hourlyRateVal > 0
    ? hourlyRateVal.toFixed(1).split(".")[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "," + (hourlyRateVal.toFixed(1).split(".")[1] || "0")
    : "0,0";

  const calculationYear = settlement.calculationYear ?? new Date(effectiveEndDate).getFullYear();
  const paidPrimaAmount = (semester: 1 | 2) => benefitPayments
    .filter((p) => p.type === "PRIMA" && p.status === "PAID" && p.year === calculationYear && p.semester === semester)
    .reduce((total, payment) => total + toNumber(payment.amount), 0);
  const prima1Paid = paidPrimaAmount(1) > 0;
  const prima2Paid = paidPrimaAmount(2) > 0;
  const pendingServiceBonus = (semester: 1 | 2, backendAmount: MoneyLike) => {
    const snapshotPending = semester === 1
      ? params.pendingServiceBonusSemester1
      : params.pendingServiceBonusSemester2;
    if (snapshotPending !== undefined && snapshotPending !== null) return toNumber(snapshotPending);
    return Math.max(0, toNumber(backendAmount) - paidPrimaAmount(semester));
  };
  const serviceBonusSemester1 = pendingServiceBonus(1, backendServiceBonusSemester1);
  const serviceBonusSemester2 = pendingServiceBonus(2, backendServiceBonusSemester2);
  const backendTotal = settlement.totalAmount ?? settlement.settlementTotalPayable ?? 0;
  const displayedTotal = Math.max(
    0,
    toNumber(backendTotal) - toNumber(backendServiceBonusSemester1) - toNumber(backendServiceBonusSemester2) + serviceBonusSemester1 + serviceBonusSemester2,
  );

  return (
    <article className="min-w-full snap-start rounded-[24px] border border-slate-100 bg-white p-5 shadow-[0_8px_24px_rgba(15,23,42,0.08)]">
      <div className="relative mb-4 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium text-slate-900">Liquidacion año vigente</h3>
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setShowInfo((current) => !current);
          }}
          className="grid h-5 w-5 place-items-center rounded-full border border-slate-200 text-slate-400 transition hover:border-slate-300 hover:text-slate-600"
          aria-label="Informacion de liquidacion"
        >
          <Info className="h-3.5 w-3.5" />
        </button>
        {showInfo && (
          <div className="absolute left-0 top-7 z-10 max-w-[260px] rounded-2xl border border-slate-100 bg-white p-3 text-[11px] leading-relaxed text-slate-600 shadow-xl">
            Esta estimacion contempla unicamente prestaciones causadas desde el ultimo corte anual. No incluye historicos de años anteriores. El calculo usa año laboral de 360 dias: meses de 30 dias.
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 border-b border-slate-100 pb-3 mb-3">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Fecha de ingreso</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{startDateStr}</p>
        </div>
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
            {hasMvpCutoff ? "Fecha salida solicitada" : "Fecha de salida"}
          </p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{requestedEndDateStr}</p>
        </div>
      </div>

      {hasMvpCutoff && (
        <div className="border-b border-slate-100 pb-3 mb-3">
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Corte calculado hasta</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{effectiveEndDateStr}</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 border-b border-slate-100 pb-3 mb-3">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Dias laborados semestre I</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{semester1Days}</p>
        </div>
        <div>
          <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">Dias laborados semestre II</p>
          <p className="text-sm font-semibold text-slate-700 mt-0.5">{semester2Days}</p>
        </div>
      </div>

      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          setExpanded((prev) => !prev);
        }}
        className="cursor-pointer select-none"
      >
        <div className="flex justify-between items-center mb-4 pt-1">
          <span className="text-[13px] font-medium text-slate-800">Total</span>
          <div className="flex items-center gap-2">
            <span className="text-base font-medium text-violet-700">{money(displayedTotal)}</span>
            <ChevronDown className={cn("h-4 w-4 transition-transform text-slate-400", expanded && "rotate-180")} />
          </div>
        </div>

        <div className={cn("grid transition-all duration-300", expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
          <div className="min-h-0 overflow-hidden space-y-2 pb-3 mb-3 border-b border-slate-100">
            <MoneyLine label="Cesantias" value={settlement.severance} color="text-slate-600" valueColor="text-slate-800" />
            <MoneyLine label="Intereses cesantias" value={settlement.severanceInterest} color="text-slate-600" valueColor="text-slate-800" />

            <div className="flex items-center justify-between gap-3 text-[13px]">
              <div className="flex items-center gap-2">
                <span className="font-normal text-slate-600">Prima de servicios I</span>
                {toNumber(serviceBonusSemester1) > 0 && !prima1Paid && (
                  <button
                    onClick={(e) => { e.stopPropagation(); setPayModal({ semester: 1, amount: toNumber(serviceBonusSemester1) }) }}
                    className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-200"
                  >
                    Pagar
                  </button>
                )}
                {prima1Paid && (
                  <span className="rounded-full bg-green-50 px-2.5 py-0.5 text-[10px] font-semibold text-green-600">
                    Pagada
                  </span>
                )}
              </div>
              <span className="tabular-nums font-normal text-slate-800">{money(serviceBonusSemester1)}</span>
            </div>

            <div className="flex items-center justify-between gap-3 text-[13px]">
              <div className="flex items-center gap-2">
                <span className="font-normal text-slate-600">Prima de servicios II</span>
                {toNumber(serviceBonusSemester2) > 0 && !prima2Paid && (
                  <button
                    onClick={(e) => { e.stopPropagation(); setPayModal({ semester: 2, amount: toNumber(serviceBonusSemester2) }) }}
                    className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-200"
                  >
                    Pagar
                  </button>
                )}
                {prima2Paid && (
                  <span className="rounded-full bg-green-50 px-2.5 py-0.5 text-[10px] font-semibold text-green-600">
                    Pagada
                  </span>
                )}
              </div>
              <span className="tabular-nums font-normal text-slate-800">{money(serviceBonusSemester2)}</span>
            </div>
            <MoneyLine label="Vacaciones" value={settlement.vacation} color="text-slate-600" valueColor="text-slate-800" />
          </div>
        </div>
      </div>

      <div className="space-y-1.5 pt-2 border-t border-slate-50">
        <div className="flex justify-between items-center text-xs">
          <span className="text-slate-400 font-medium">Dias de vacaciones</span>
          <span className="font-semibold text-slate-600">{formattedVacationDays}</span>
        </div>
        <div className="flex justify-between items-center text-xs">
          <span className="text-slate-400 font-medium">Valor hora</span>
          <span className="font-semibold text-slate-600">{formattedHourlyRate}</span>
        </div>
      </div>

      <SheetShell
        open={!!payModal}
        onClose={closePaymentModal}
        title={`Pagar Prima de Servicios ${payModal?.semester === 1 ? "I" : "II"}`}
        subtitle={`Periodo ${calculationYear}-${payModal?.semester}`}
        footer={
          <div className="flex items-center gap-3 w-full">
            <button
              onClick={() => closePaymentModal()}
              className="flex-1 rounded-xl bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-200"
              disabled={submittingPrima}
            >
              Cancelar
            </button>
            <button
              onClick={() => submitPrimaPayment()}
              disabled={submittingPrima}
              className="flex-1 rounded-xl bg-[#0fb18f] px-4 py-3 text-sm font-semibold text-white hover:bg-[#0da081] disabled:opacity-50"
            >
              {submittingPrima ? "Registrando..." : "Confirmar pago"}
            </button>
          </div>
        }
      >
        <div className="space-y-4 pt-4">
          <p className="text-sm text-slate-600">
            ¿Confirmas el pago de la prima de servicios por valor de{" "}
            <strong className="text-slate-900">{money(payModal?.amount)}</strong>?
          </p>
          <div className="space-y-1">
            <label className="text-xs font-semibold uppercase text-slate-500">Método de pago</label>
            <select
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value as any)}
              className="w-full rounded-2xl border border-neutral-200 bg-neutral-50 p-3 text-sm focus:outline-none"
            >
              <option value="BANK_TRANSFER">Transferencia bancaria</option>
              <option value="CASH">Efectivo</option>
            </select>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p className="text-xs text-amber-800">
                Esta acción creará los movimientos contables correspondientes, debitando la provisión y acreditando la cuenta de pago. No se podrá deshacer automáticamente.
              </p>
            </div>
          </div>
        </div>
      </SheetShell>

      <SheetShell
        open={!!regularizationModal}
        onClose={closePaymentModal}
        title="Regularización necesaria"
        subtitle={`Periodo ${regularizationModal?.year ?? paymentCalculationYear}-${regularizationModal?.semester}`}
        footer={
          <div className="flex items-center gap-3 w-full">
            <button
              onClick={() => closePaymentModal()}
              className="flex-1 rounded-xl bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-200"
              disabled={submittingPrima}
            >
              Cancelar
            </button>
            <button
              onClick={() => submitRegularizedPrimaPayment()}
              disabled={submittingPrima}
              className="flex-1 rounded-xl bg-[#0fb18f] px-4 py-3 text-sm font-semibold text-white hover:bg-[#0da081] disabled:opacity-50"
            >
              {submittingPrima ? "Registrando..." : "Confirmar pago y regularización"}
            </button>
          </div>
        }
      >
        <div className="space-y-4 pt-4">
          <p className="text-sm leading-relaxed text-slate-600">
            La provisión acumulada en el sistema es menor al valor legal calculado. Esto puede ocurrir cuando comienzas a usar la app a mitad de año.
          </p>
          <div className="space-y-2 rounded-2xl border border-slate-100 bg-white p-4">
            <MoneyLine label="Prima calculada" value={regularizationModal?.calculatedAmount} color="text-slate-600" valueColor="text-slate-900" />
            <MoneyLine label="Provisionado" value={regularizationModal?.provisionedAmount} color="text-slate-600" valueColor="text-slate-900" />
            <MoneyLine label="Faltante a regularizar" value={regularizationModal?.missingProvision} color="text-slate-600" valueColor="text-amber-700" />
            <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-xs">
              <span className="font-medium text-slate-500">Cuenta de pago</span>
              <span className="font-semibold text-slate-800">
                {regularizationModal?.paymentMethod === "CASH" ? "Caja" : "Banco"}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-500">Método de pago</span>
              <span className="font-semibold text-slate-800">
                {regularizationModal?.paymentMethod === "CASH" ? "Efectivo" : "Transferencia bancaria"}
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
            <div className="flex items-start gap-3">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <p className="text-xs leading-relaxed text-amber-800">
                Al confirmar, se registrará un asiento de regularización y luego el pago de la prima.
              </p>
            </div>
          </div>
        </div>
      </SheetShell>
    </article>
  );
}

function EmployeeCarousel({
  run,
  settlement,
  expanded,
  onToggleExpanded,
  onTogglePayment,
  selected,
  onSelect,
  selectedPeriod,
  visualPaid,
  onToggleVisualPaid,
  onLiquidateContract,
  contractLiquidated,
  settlementPosting,
  onEmployeeAction,
  badge,
}: {
  badge?: EmployeeStatusBadge;
  run: PayrollRun;
  settlement?: Settlement;
  expanded: boolean;
  onToggleExpanded: () => void;
  onTogglePayment: (run: PayrollRun) => void;
  selected?: boolean;
  onSelect?: () => void;
  selectedPeriod?: PayrollPeriod;
  visualPaid?: boolean;
  onToggleVisualPaid?: (run: PayrollRun, paid: boolean) => void;
  onLiquidateContract?: (run: PayrollRun, settlement: Settlement) => void;
  contractLiquidated?: boolean;
  settlementPosting?: boolean;
  onEmployeeAction?: (action: EmployeeMenuAction, run: PayrollRun) => void;
}) {
  return (
    <div
      onMouseDown={onSelect}
      className="overflow-hidden rounded-[24px]"
    >
      <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <PayrollSummaryPanel
          run={run}
          expanded={expanded}
          onToggleExpanded={onToggleExpanded}
          onTogglePayment={onTogglePayment}
          selectedPeriod={selectedPeriod}
          visualPaid={visualPaid}
          onToggleVisualPaid={onToggleVisualPaid}
          onEmployeeAction={onEmployeeAction}
          badge={badge}
        />
        <SettlementPanel
          settlement={settlement}
          onLiquidate={settlement ? () => onLiquidateContract?.(run, settlement) : undefined}
          liquidated={contractLiquidated}
          posting={settlementPosting}
        />
      </div>
    </div>
  );
}

function EmployeeStandaloneCard({
  employee,
  contract,
  selectedPeriod,
  complementaryAvailable,
  fallbackReason,
  onComplementaryRun,
  onEmployeeAction,
  badge,
}: {
  employee: Employee;
  contract?: Contract | null;
  selectedPeriod?: PayrollPeriod;
  complementaryAvailable?: boolean;
  fallbackReason: "PREVIEW_LOADING" | "PREVIEW_ERROR" | "NOT_APPLICABLE" | "NO_CONTRACT" | "ARCHIVED_NO_RUN";
  onComplementaryRun?: (employee: Employee) => void;
  onEmployeeAction?: (action: EmployeeMenuAction) => void;
  badge?: EmployeeStatusBadge;
}) {
  return (
    <article className="overflow-hidden rounded-[24px] border border-slate-100 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-start gap-3">
        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-sm font-medium text-[#0f8f76]">
          {initials(employee)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium text-slate-900">{employeeName(employee)}</p>
          <p className="mt-0.5 text-[12px] font-medium text-slate-500">{employeeRole(employee, contract)}</p>
          <p className="mt-0.5 text-[11px] text-slate-400">{employee.documentNumber ?? "Sin documento"}</p>
        </div>
        <div className="text-right">
          {contract ? (
            <>
              <p className="text-[15px] font-medium tabular-nums text-[#0fb18f]">{money(contract?.salaryMonthly)}</p>
              <p className="text-[11px] text-slate-400">Salario del contrato</p>
            </>
          ) : (
            <p className="max-w-[90px] text-[11px] font-medium leading-snug text-amber-600">Crear contrato para calcular nomina</p>
          )}
        </div>
        {onEmployeeAction && <EmployeeActionsMenu onAction={onEmployeeAction} />}
      </div>
      <EmployeeStatusChip badge={badge} />

      <p className={cn(
        "mb-3 rounded-2xl px-3 py-2 text-[11px] font-medium",
        complementaryAvailable ? "bg-amber-50 text-amber-800" : "bg-slate-50 text-slate-500",
      )}>
        {complementaryAvailable
          ? "Empleado sin nómina en este período liquidado."
          : fallbackReason === "PREVIEW_LOADING"
            ? "Calculando vista previa…"
            : fallbackReason === "PREVIEW_ERROR"
              ? "No fue posible calcular la vista previa."
              : fallbackReason === "NO_CONTRACT"
                ? "Crea un contrato para calcular la nómina."
                : fallbackReason === "ARCHIVED_NO_RUN"
                  ? contract?.paymentCycle === "BIWEEKLY"
                    ? "Nómina quincenal: consultá sus quincenas y pagos pendientes en «Pagar nómina»."
                    : "Sin nómina mensual registrada en este período."
                  : "No aplica al período seleccionado."}
      </p>

      {complementaryAvailable && (
        <div className="flex justify-end border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => onComplementaryRun?.(employee)}
            className="rounded-xl bg-violet-50 px-4 py-2 text-[10px] font-medium text-violet-700 hover:bg-violet-100"
          >
            Pagar complementaria
          </button>
        </div>
      )}
    </article>
  );
}

function DetailPanel({
  run,
  settlement,
  onLiquidateContract,
  contractLiquidated,
  settlementPosting,
}: {
  run?: PayrollRun;
  settlement?: Settlement;
  onTogglePayment: (run: PayrollRun) => void;
  selectedPeriod?: PayrollPeriod;
  onLiquidateContract?: (run: PayrollRun, settlement: Settlement) => void;
  contractLiquidated?: boolean;
  settlementPosting?: boolean;
}) {
  if (!run) {
    return (
      <aside className="hidden min-h-0 border-l border-black/5 bg-white p-6 lg:flex lg:flex-col lg:items-center lg:justify-center">
        <FileText className="h-8 w-8 text-slate-300" />
        <p className="mt-3 text-sm font-medium text-slate-600">Selecciona un empleado</p>
      </aside>
    );
  }

  return (
    <aside className="hidden min-h-0 overflow-y-auto border-l border-black/5 bg-white p-5 pb-36 lg:block">
      <SettlementPanel
        settlement={settlement}
        onLiquidate={run && settlement ? () => onLiquidateContract?.(run, settlement) : undefined}
        liquidated={contractLiquidated}
        posting={settlementPosting}
      />
    </aside>
  );
}

function EmployeeManagementSheet({
  open,
  onClose,
  employees,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  employees: Employee[];
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<Employee | null>(null);
  const [fullName, setFullName] = useState("");

  const [documentNumber, setDocumentNumber] = useState("");
  const [position, setPosition] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const resetForm = () => {
    setEditing(null);
    setFullName("");

    setDocumentNumber("");
    setPosition("");
    setEmail("");
    setPhone("");
    setError(null);
  };

  const startEdit = (employee: Employee) => {
    setEditing(employee);
    setFullName(`${employee.firstName ?? ""} ${employee.lastName ?? ""}`.trim());

    setDocumentNumber(employee.documentNumber ?? "");
    setPosition(employee.position ?? "");
    setEmail(employee.email ?? "");
    setPhone(employee.phone ?? "");
    setError(null);
  };

  const save = async () => {
    if (!fullName.trim()) return setError("El nombre completo es obligatorio.");

    if (!documentNumber.trim()) return setError("El documento es obligatorio.");
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        firstName: fullName.trim().split(" ")[0] ?? "",
        lastName: fullName.trim().split(" ").slice(1).join(" "),
        documentNumber: documentNumber.trim(),
        position: position.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
      };
      if (editing) {
        await payrollApi.updateEmployee(editing.id, payload);
        toast.success("Empleado actualizado");
      } else {
        await payrollApi.createEmployee(payload);
        toast.success("Empleado creado");
      }
      resetForm();
      onChanged();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo guardar el empleado.");
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (employee: Employee) => {
    setSubmitting(true);
    setError(null);
    try {
      await payrollApi.deleteEmployee(employee.id);
      toast.success("Empleado inactivado");
      if (editing?.id === employee.id) resetForm();
      onChanged();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo inactivar el empleado.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end bg-black/40 p-0 sm:items-center sm:justify-center sm:p-4">
      <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-[28px] bg-white p-5 shadow-2xl sm:max-w-lg sm:rounded-[28px]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[#0fb18f]">Empleados</p>
            <h2 className="mt-1 text-lg font-medium text-slate-900">Gestionar personas</h2>
          </div>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-slate-500" aria-label="Cerrar">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="rounded-[24px] bg-slate-50 p-3">
          <p className="mb-2 text-xs font-medium text-slate-500">{editing ? "Editar empleado" : "Nuevo empleado"}</p>
          <div className="space-y-2">
            <input value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Nombre completo" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />

            <input value={documentNumber} onChange={(event) => setDocumentNumber(event.target.value)} placeholder="Documento" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
            <input value={position} onChange={(event) => setPosition(event.target.value)} placeholder="Cargo" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
            <input value={email} onChange={(event) => setEmail(event.target.value)} placeholder="Email opcional" type="email" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
            <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Telefono opcional" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
          </div>
          {error && <p className="mt-2 rounded-2xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">{error}</p>}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <button type="button" onClick={resetForm} className="h-11 rounded-2xl bg-white text-sm font-medium text-slate-600">Limpiar</button>
            <button type="button" onClick={save} disabled={submitting} className="h-11 rounded-2xl bg-[#0fb18f] text-sm font-medium text-white disabled:opacity-60">{editing ? "Guardar" : "Crear"}</button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {employees.map((employee) => (
            <article key={employee.id} className="flex items-center gap-3 rounded-[22px] bg-white p-3 shadow-sm ring-1 ring-black/5">
              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-sm font-medium text-[#0f8f76]">{initials(employee)}</div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-900">{employeeName(employee)}</p>
                <p className="truncate text-xs text-slate-500">{employee.position || "Sin cargo"} · {employee.documentNumber}</p>
              </div>
              <button type="button" onClick={() => startEdit(employee)} className="grid h-9 w-9 place-items-center rounded-full bg-slate-50 text-slate-500" aria-label="Editar empleado"><Edit3 className="h-4 w-4" /></button>
              <button type="button" onClick={() => remove(employee)} className="grid h-9 w-9 place-items-center rounded-full bg-rose-50 text-rose-500" aria-label="Inactivar empleado"><Trash2 className="h-4 w-4" /></button>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

function EmployeeFormSheet({
  open,
  onClose,
  employee,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  employee?: Employee | null;
  onChanged: () => void;
}) {
  const [fullName, setFullName] = useState("");
  const [documentNumber, setDocumentNumber] = useState("");
  const [position, setPosition] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [active, setActive] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [documentNumberError, setDocumentNumberError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFullName(employee ? employeeName(employee) : "");
    setDocumentNumber(employee?.documentNumber ?? "");
    setPosition(employee?.position ?? "");
    setEmail(employee?.email ?? "");
    setPhone(employee?.phone ?? "");
    setActive(employee?.isActive === false ? "INACTIVE" : "ACTIVE");
    setError(null);
    setDocumentNumberError(null);
  }, [employee, open]);

  const save = async () => {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);
    const firstName = parts[0] ?? "";
    const lastName = parts.slice(1).join(" ") || parts[0] || "";
    if (!fullName.trim()) return setError("El nombre completo es obligatorio.");
    if (!documentNumber.trim()) return setError("El documento es obligatorio.");
    setSubmitting(true);
    setError(null);
    setDocumentNumberError(null);
    try {
      const payload = {
        firstName,
        lastName,
        documentNumber: documentNumber.trim(),
        position: position.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
      };
      if (employee) {
        await payrollApi.updateEmployee(employee.id, payload);
        toast.success("Empleado actualizado");
      } else {
        await payrollApi.createEmployee(payload);
        toast.success("Empleado creado");
      }
      onChanged();
      onClose();
    } catch (err) {
      if (isDuplicateEmployeeDocumentError(err)) {
        setDocumentNumberError(duplicateEmployeeDocumentMessage);
      } else {
        setError(err instanceof AppApiError ? err.message : "No se pudo guardar el empleado.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SheetShell
      open={open}
      title={employee ? "Editar Empleado" : "Nuevo Empleado"}
      subtitle="Informacion basica"
      onClose={onClose}
      footer={
        <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-2xl bg-neutral-100 text-sm font-medium text-neutral-600">
            Cancelar
          </button>
          <button type="button" onClick={save} disabled={submitting} className="h-12 rounded-2xl bg-[#0fb18f] text-sm font-medium text-white shadow-lg shadow-emerald-100 disabled:opacity-60">
            {submitting ? "Guardando..." : "Guardar empleado"}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
          <div className="space-y-3">
            <FieldBlock label="Nombre completo">
              <BigInput value={fullName} onChange={(event) => setFullName(event.target.value)} placeholder="Juan Perez" />
            </FieldBlock>
            <div className="grid grid-cols-2 gap-3">
              <FieldBlock label="Número de documento">
                <BigInput
                  value={documentNumber}
                  onChange={(event) => {
                    setDocumentNumber(event.target.value);
                    setDocumentNumberError(null);
                  }}
                  placeholder="123456789"
                  aria-invalid={Boolean(documentNumberError)}
                  className={documentNumberError ? "border-rose-400 focus:border-rose-500" : undefined}
                />
                {documentNumberError && <p className="mt-1 px-1 text-xs font-medium text-rose-600">{documentNumberError}</p>}
              </FieldBlock>
              <FieldBlock label="Cargo">
                <BigInput value={position} onChange={(event) => setPosition(event.target.value)} placeholder="Auxiliar" />
              </FieldBlock>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <FieldBlock label="Telefono">
                <BigInput value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="3001234567" />
              </FieldBlock>
              <FieldBlock label="Correo opcional">
                <BigInput value={email} onChange={(event) => setEmail(event.target.value)} placeholder="correo@empresa.com" type="email" />
              </FieldBlock>
            </div>
            <div>
              <span className="mb-1.5 block px-1 text-[10px] font-medium uppercase tracking-widest text-neutral-400">Estado</span>
              <div className="grid grid-cols-2 gap-2">
                <SegmentedOption value="ACTIVE" current={active} onChange={setActive}>Activo</SegmentedOption>
                <SegmentedOption value="INACTIVE" current={active} onChange={setActive} disabled={!employee}>Inactivo</SegmentedOption>
              </div>
              {active === "INACTIVE" && (
                <p className="mt-2 rounded-2xl bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-700">
                  La inactivacion sigue las reglas de liquidacion del contrato.
                </p>
              )}
            </div>
          </div>
        </div>
        {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">{error}</p>}
      </div>
    </SheetShell>
  );
}

function ContractManagementSheet({
  open,
  onClose,
  employees,
  arlRisks,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  employees: Employee[];
  arlRisks: ArlRiskClass[];
  onChanged: () => void;
}) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [employeeId, setEmployeeId] = useState("");
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [editing, setEditing] = useState<Contract | null>(null);
  const [salaryMonthly, setSalaryMonthly] = useState("");
  const [startDate, setStartDate] = useState(todayIso);
  const [endDate, setEndDate] = useState("");
  const [contractType, setContractType] = useState<"INDEFINITE" | "FIXED_TERM">("INDEFINITE");
  const [arlRiskClassId, setArlRiskClassId] = useState("");
  const [applyLaw1819, setApplyLaw1819] = useState(true);
  const [isRemote, setIsRemote] = useState(false);
  const [paymentCycle, setPaymentCycle] = useState<"MONTHLY" | "BIWEEKLY">("MONTHLY");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadContracts = useCallback(async () => {
    if (!employeeId) {
      setContracts([]);
      return;
    }
    const data = await payrollApi.listContracts(employeeId);
    setContracts(data);
  }, [employeeId]);

  useEffect(() => {
    if (!open) return;
    loadContracts().catch((err) => setError(err instanceof AppApiError ? err.message : "No se pudieron cargar contratos."));
  }, [loadContracts, open]);

  if (!open) return null;

  const resetForm = () => {
    setEditing(null);
    setSalaryMonthly("");
    setStartDate(todayIso);
    setEndDate("");
    setContractType("INDEFINITE");
    setArlRiskClassId("");
    setApplyLaw1819(true);
    setIsRemote(false);
    setPaymentCycle("MONTHLY");
    setError(null);
  };

  const startEdit = (contract: Contract) => {
    setEditing(contract);
    setSalaryMonthly(String(contract.salaryMonthly ?? ""));
    setStartDate(contract.startDate?.slice(0, 10) ?? todayIso);
    setEndDate(contract.endDate?.slice(0, 10) ?? "");
    setContractType((contract.contractType as "INDEFINITE" | "FIXED_TERM") ?? "INDEFINITE");
    setArlRiskClassId(contract.arlRiskClassId ?? contract.arlRiskClass?.id ?? "");
    setApplyLaw1819(contract.applyLaw1819 ?? true);
    setIsRemote(contract.isRemote ?? false);
    setPaymentCycle((contract.paymentCycle as "MONTHLY" | "BIWEEKLY") ?? "MONTHLY");
    setError(null);
  };

  const save = async () => {
    if (!employeeId) return setError("Selecciona un empleado.");
    if (numberValue(salaryMonthly) <= 0) return setError("El salario mensual debe ser mayor a 0.");
    if (!startDate) return setError("La fecha de ingreso es obligatoria.");
    if (!arlRiskClassId) return setError("Selecciona ARL.");
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        contractType,
        salaryMonthly: numberValue(salaryMonthly),
        startDate,
        endDate: endDate || undefined,
        isRemote,
        applyLaw1819,
        paymentCycle,
        arlRiskClassId,
      };
      const { payrollGeneration } = editing
        ? await payrollApi.updateContract(editing.id, payload)
        : await payrollApi.createContract(employeeId, payload);
      reportPayrollGeneration(payrollGeneration, editing ? "Contrato actualizado." : "Contrato creado.");
      resetForm();
      await loadContracts();
      onChanged();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo guardar el contrato.");
    } finally {
      setSubmitting(false);
    }
  };

  const remove = async (contract: Contract) => {
    setSubmitting(true);
    try {
      await payrollApi.deleteContract(contract.id);
      toast.success("Contrato inactivado");
      if (editing?.id === contract.id) resetForm();
      await loadContracts();
      onChanged();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo inactivar el contrato.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end bg-black/40 p-0 sm:items-center sm:justify-center sm:p-4">
      <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-[28px] bg-white p-5 shadow-2xl sm:max-w-lg sm:rounded-[28px]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-blue-500">Contratos</p>
            <h2 className="mt-1 text-lg font-medium text-slate-900">Historial laboral</h2>
          </div>
          <button type="button" onClick={onClose} className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-slate-500" aria-label="Cerrar"><X className="h-4 w-4" /></button>
        </div>

        <select value={employeeId} onChange={(event) => { setEmployeeId(event.target.value); resetForm(); }} className="mb-3 h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-blue-300">
          <option value="">Empleado</option>
          {employees.map((employee) => <option key={employee.id} value={employee.id}>{employeeName(employee)} - {employee.documentNumber}</option>)}
        </select>

        <div className="space-y-2 rounded-[24px] bg-slate-50 p-3">
          <input value={salaryMonthly} onChange={(event) => setSalaryMonthly(event.target.value)} placeholder="Salario mensual" type="number" className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-blue-300" />
          <div className="grid grid-cols-2 gap-2">
            <input value={startDate} onChange={(event) => setStartDate(event.target.value)} type="date" className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-300" />
            <input value={endDate} onChange={(event) => setEndDate(event.target.value)} type="date" className="h-11 rounded-2xl border border-slate-200 bg-white px-3 text-sm outline-none focus:border-blue-300" />
          </div>
          <select value={contractType} onChange={(event) => setContractType(event.target.value as "INDEFINITE" | "FIXED_TERM")} className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-blue-300">
            <option value="INDEFINITE">Contrato indefinido</option>
            <option value="FIXED_TERM">Termino fijo</option>
          </select>
          <select value={arlRiskClassId} onChange={(event) => setArlRiskClassId(event.target.value)} className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-blue-300">
            <option value="">ARL</option>
            {arlRisks.map((risk) => <option key={risk.id} value={risk.id}>Riesgo {risk.level} - {Number(risk.rate ?? 0) * 100}%</option>)}
          </select>
          <select value={paymentCycle} onChange={(event) => setPaymentCycle(event.target.value as "MONTHLY" | "BIWEEKLY")} className="h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-blue-300">
            <option value="MONTHLY">Pago mensual</option>
            <option value="BIWEEKLY">Pago quincenal</option>
          </select>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex h-11 items-center gap-2 rounded-2xl bg-white px-3 text-sm text-slate-700"><input type="checkbox" checked={applyLaw1819} onChange={(event) => setApplyLaw1819(event.target.checked)} /> Ley 1819</label>
            <label className="flex h-11 items-center gap-2 rounded-2xl bg-white px-3 text-sm text-slate-700"><input type="checkbox" checked={isRemote} onChange={(event) => setIsRemote(event.target.checked)} /> Remoto</label>
          </div>
          {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={resetForm} className="h-11 rounded-2xl bg-white text-sm font-medium text-slate-600">Limpiar</button>
            <button type="button" onClick={save} disabled={submitting} className="h-11 rounded-2xl bg-blue-500 text-sm font-medium text-white disabled:opacity-60">{editing ? "Guardar" : "Crear"}</button>
          </div>
        </div>

        <div className="mt-4 space-y-2">
          {contracts.map((contract) => (
            <article key={contract.id} className="flex items-center gap-3 rounded-[22px] bg-white p-3 shadow-sm ring-1 ring-black/5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium text-slate-900">{money(contract.salaryMonthly)}</p>
                <p className="text-xs text-slate-500">{formatCivilDate(contract.startDate)} - {contract.endDate ? formatCivilDate(contract.endDate) : "Activo"} · {contract.paymentCycle === "BIWEEKLY" ? "Quincenal" : "Mensual"}</p>
              </div>
              <span className={cn("rounded-full px-2 py-1 text-[10px] font-medium", contract.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500")}>{contract.isActive ? "Activo" : "Inactivo"}</span>
              <button type="button" onClick={() => startEdit(contract)} className="grid h-9 w-9 place-items-center rounded-full bg-slate-50 text-slate-500" aria-label="Editar contrato"><Edit3 className="h-4 w-4" /></button>
              <button type="button" onClick={() => remove(contract)} className="grid h-9 w-9 place-items-center rounded-full bg-rose-50 text-rose-500" aria-label="Inactivar contrato"><Trash2 className="h-4 w-4" /></button>
            </article>
          ))}
        </div>
      </div>
    </div>
  );
}

function PayrollRecordWizardSheet({
  open,
  onClose,
  onFinished,
  arlRisks,
  employees,
}: {
  open: boolean;
  onClose: () => void;
  onFinished: (periodId: string) => void;
  arlRisks: ArlRiskClass[];
  employees: Employee[];
}) {
  const overtimeInputs = usePayrollOvertimeInputs();
  const today = new Date();
  const currentMonthIndex = payrollMonthIndex(
    today.getUTCFullYear(),
    today.getUTCMonth() + 1,
  );
  const minimumMonthIndex = payrollMonthIndex(
    PERIODIC_PAYROLL_MINIMUM.year,
    PERIODIC_PAYROLL_MINIMUM.month,
  );
  const initialYear =
    currentMonthIndex < minimumMonthIndex
      ? PERIODIC_PAYROLL_MINIMUM.year
      : today.getUTCFullYear();
  const initialMonth =
    currentMonthIndex < minimumMonthIndex
      ? PERIODIC_PAYROLL_MINIMUM.month
      : today.getUTCMonth() + 1;
  const todayIso = today.toISOString().slice(0, 10);
  const [step, setStep] = useState<WizardStep>(0);
  const [employeeId, setEmployeeId] = useState("");
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [contractId, setContractId] = useState("");
  const [year, setYear] = useState(String(initialYear));
  const [month, setMonth] = useState(String(initialMonth));
  const [workedDays, setWorkedDays] = useState("30");
  const [commissions, setCommissions] = useState("0");
  const [nonSalaryBonus, setNonSalaryBonus] = useState("0");
  const [otherDeductions, setOtherDeductions] = useState("0");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [overtimeHours, setOvertimeHours] = useState<Record<OvertimeType, string>>(defaultOvertimeHours);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);

  useEffect(() => {
    if (!open || !employeeId) {
      setContracts([]);
      setContractId("");
      return;
    }
    payrollApi
      .listContracts(employeeId)
      .then((data) => {
        const activeContracts = data.filter((contract) => contract.isActive !== false && !contract.endDate);
        setContracts(activeContracts);
        setContractId(activeContracts[0]?.id ?? "");
      })
      .catch((err) => setError(err instanceof AppApiError ? err.message : "No se pudieron cargar contratos."));
  }, [employeeId, open]);

  if (!open) return null;

  const reset = () => {
    setEmployeeId("");
    setContracts([]);
    setContractId("");
    setYear(String(initialYear));
    setMonth(String(initialMonth));
    setWorkedDays("30");
    setCommissions("0");
    setNonSalaryBonus("0");
    setOtherDeductions("0");
    setAdvancedOpen(false);
    setOvertimeHours(defaultOvertimeHours());
    setStep(0);
    setError(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const selectedEmployee = employees.find((item) => item.id === employeeId);
  const selectedContract = contracts.find((item) => item.id === contractId);
  const selectedArl = arlRisks.find((item) => item.id === selectedContract?.arlRiskClassId);
  const totalOvertimeHours = overtimeInputs.reduce(
    (sum, item) => sum + numberValue(overtimeHours[item.type]),
    0,
  );

  const validateCurrentStep = () => {
    if (step === 0) {
      if (!employeeId) return "Selecciona un empleado.";
    }
    if (step === 1) {
      if (!contractId) return "Selecciona un contrato activo.";
    }
    if (step === 2) {
      const parsedYear = Number(year);
      const parsedMonth = Number(month);
      if (!Number.isInteger(parsedYear) || parsedYear < 1900) return "El anio del periodo no es valido.";
      if (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12) return "El mes del periodo no es valido.";
      if (!isPeriodicPayrollEnabled({ year: parsedYear, month: parsedMonth })) {
        return "Las nominas anteriores a agosto de 2026 requieren calculo por vigencias diarias y todavia no estan habilitadas.";
      }
      if (!canPreparePayrollPeriod(parsedYear, parsedMonth, today)) {
        return "Solo se permite preparar el mes actual o el mes inmediatamente siguiente.";
      }
      const parsedWorkedDays = numberValue(workedDays);
      if (!Number.isInteger(parsedWorkedDays) || parsedWorkedDays < 1 || parsedWorkedDays > 30) {
        return "Los dias trabajados deben estar entre 1 y 30.";
      }
      if (totalOvertimeHours > 720) return "Las horas suplementarias no pueden superar 720.";
    }
    return null;
  };

  const nextStep = () => {
    const validation = validateCurrentStep();
    if (validation) {
      setError(validation);
      return;
    }
    setError(null);
    setStep((current) => Math.min(current + 1, 3) as WizardStep);
  };

  const previousStep = () => {
    setError(null);
    setStep((current) => Math.max(current - 1, 0) as WizardStep);
  };

  const findExistingPeriod = async () => {
    const data = await payrollApi.findPeriods(Number(year), Number(month));
    return choosePayrollPeriod(data, Number(year), Number(month)) ?? undefined;
  };

  const handleSubmit = async () => {
    const validation = validateCurrentStep();
    if (validation) {
      setError(validation);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const periodPayload = {
        year: Number(year),
        month: Number(month),
        paymentCycle: "MONTHLY" as const,
        installmentNumber: 1,
      };

      let period: PayrollPeriod | undefined;
      try {
        period = await payrollApi.createPeriod(periodPayload);
      } catch (err) {
        if (err instanceof AppApiError && err.status === 409) {
          period = await findExistingPeriod();
          if (!period) throw err;
        } else {
          throw err;
        }
      }

      const overtimePayload = overtimeInputs
        .map((item) => ({
          type: item.type,
          quantity: numberValue(overtimeHours[item.type]),
        }))
        .filter((item) => item.quantity > 0);

      await payrollApi.calculateEmployee(period.id, employeeId, {
        workedDays: numberValue(workedDays || 30),
        commissions: numberValue(commissions),
        nonSalaryBonus: numberValue(nonSalaryBonus),
        otherDeductions: numberValue(otherDeductions),
        overtimeHours: overtimePayload.length ? overtimePayload : undefined,
      });

      reset();
      onFinished(period.id);
      onClose();
      toast.success("Registro de nomina creado");
    } catch (err) {
      if (err instanceof AppApiError && err.status === 409) {
        setError("Ya existe un empleado con ese documento.");
      } else if (err instanceof AppApiError) {
        setError(err.message);
      } else {
        console.error(err);
        setError("No se pudo completar el registro de nomina.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-end bg-black/40 p-0 sm:items-center sm:justify-center sm:p-4">
      <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-[28px] bg-white p-5 shadow-2xl sm:max-w-lg sm:rounded-[28px]">
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-[#0fb18f]">Paso {step + 1} de 4</p>
            <h2 className="mt-1 text-lg font-medium text-slate-900">Nuevo registro de nomina</h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-slate-500"
            aria-label="Cerrar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mb-4 flex gap-1">
          {[0, 1, 2, 3].map((item) => (
            <span
              key={item}
              className={cn("h-1.5 flex-1 rounded-full", item <= step ? "bg-[#0fb18f]" : "bg-slate-100")}
            />
          ))}
        </div>

        {step === 0 && (
          <div className="space-y-3">
            <select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-emerald-300">
              <option value="">Empleado</option>
              {employees.map((employee) => (
                <option key={employee.id} value={employee.id}>
                  {employeeName(employee)} - {employee.position || "Sin cargo"}
                </option>
              ))}
            </select>
            {selectedEmployee && (
              <div className="rounded-2xl bg-emerald-50 p-3 text-sm text-emerald-900">
                {selectedEmployee.documentNumber} · {selectedEmployee.position || "Sin cargo"}
              </div>
            )}
          </div>
        )}

        {step === 1 && (
          <div className="space-y-3">
            <select value={contractId} onChange={(event) => setContractId(event.target.value)} className="h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-emerald-300">
              <option value="">Contrato activo</option>
              {contracts.map((contract) => (
                <option key={contract.id} value={contract.id}>
                  {money(contract.salaryMonthly)} · {contract.paymentCycle === "BIWEEKLY" ? "Quincenal" : "Mensual"}
                </option>
              ))}
            </select>
            {selectedContract ? (
              <div className="space-y-2 rounded-2xl bg-slate-50 p-3 text-sm">
                <div className="flex justify-between gap-3"><span className="text-slate-500">Ingreso</span><span className="font-medium text-slate-900">{formatCivilDate(selectedContract.startDate)}</span></div>
                <div className="flex justify-between gap-3"><span className="text-slate-500">Salario</span><span className="font-medium text-slate-900">{money(selectedContract.salaryMonthly)}</span></div>
                <div className="flex justify-between gap-3"><span className="text-slate-500">Ciclo</span><span className="font-medium text-slate-900">{selectedContract.paymentCycle === "BIWEEKLY" ? "Quincenal" : "Mensual"}</span></div>
                <div className="flex justify-between gap-3"><span className="text-slate-500">ARL</span><span className="font-medium text-slate-900">{selectedArl ? `Riesgo ${selectedArl.level}` : "Sin ARL"}</span></div>
              </div>
            ) : (
              <p className="rounded-2xl bg-amber-50 p-3 text-xs font-medium text-amber-700">Este empleado no tiene contrato activo. Crea uno desde Contratos.</p>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <input value={year} onChange={(event) => setYear(event.target.value)} placeholder="Anio" type="number" className="h-12 rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-emerald-300" />
              <input value={month} onChange={(event) => setMonth(event.target.value)} placeholder="Mes" type="number" min="1" max="12" className="h-12 rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-emerald-300" />
            </div>
            <input value={workedDays} onChange={(event) => setWorkedDays(event.target.value)} placeholder="Dias trabajados" type="number" min="1" className="h-12 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 text-sm outline-none focus:border-emerald-300" />
            <button
              type="button"
              onClick={() => setAdvancedOpen((value) => !value)}
              className="flex min-h-12 w-full items-center justify-between rounded-2xl bg-slate-100 px-4 text-left text-sm font-medium text-slate-700"
            >
              <span className="flex items-center gap-2">
                <ListChecks className="h-4 w-4 text-[#0fb18f]" />
                Ajustes avanzados
              </span>
              <span className="text-xs text-slate-400">{totalOvertimeHours} h</span>
            </button>
            {advancedOpen && (
              <div className="space-y-3 rounded-[24px] bg-slate-50 p-3">
                <div className="grid grid-cols-1 gap-2">
                  <input value={commissions} onChange={(event) => setCommissions(event.target.value)} placeholder="Comisiones salariales" type="number" min="0" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
                  <input value={nonSalaryBonus} onChange={(event) => setNonSalaryBonus(event.target.value)} placeholder="Bonos no salariales Ley 1393" type="number" min="0" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
                  <input value={otherDeductions} onChange={(event) => setOtherDeductions(event.target.value)} placeholder="Otras deducciones" type="number" min="0" className="h-12 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm outline-none focus:border-emerald-300" />
                </div>
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3 px-1">
                    <p className="text-xs font-medium text-slate-700">Trabajo suplementario</p>
                    <p className={cn("text-xs", totalOvertimeHours > 720 ? "text-rose-500" : "text-slate-400")}>
                      {totalOvertimeHours}/720 h
                    </p>
                  </div>
                  {overtimeInputs.map((item) => (
                    <label key={item.type} className="flex min-h-12 items-center gap-3 rounded-2xl bg-white px-3">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-700">{item.label}</span>
                        <span className="text-[11px] text-slate-400">{item.hint}</span>
                      </span>
                      <input
                        value={overtimeHours[item.type]}
                        onChange={(event) =>
                          setOvertimeHours((current) => ({
                            ...current,
                            [item.type]: event.target.value,
                          }))
                        }
                        type="number"
                        min="0"
                        className="h-9 w-20 rounded-xl border border-slate-200 bg-slate-50 px-2 text-right text-sm outline-none focus:border-emerald-300"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-2 rounded-2xl bg-slate-50 p-4 text-sm">
            <div className="flex justify-between gap-3"><span className="text-slate-500">Empleado</span><span className="font-medium text-slate-900">{selectedEmployee ? employeeName(selectedEmployee) : "-"}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">Salario mensual</span><span className="font-medium text-slate-900">{money(selectedContract?.salaryMonthly)}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">Periodo</span><span className="font-medium text-slate-900">{monthNames[Number(month) - 1]} {year}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">Dias trabajados</span><span className="font-medium text-slate-900">{workedDays}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">Horas suplementarias</span><span className="font-medium text-slate-900">{totalOvertimeHours}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">Ley 1819</span><span className="font-medium text-slate-900">{selectedContract?.applyLaw1819 ? "Si aplica" : "No aplica"}</span></div>
            <div className="flex justify-between gap-3"><span className="text-slate-500">ARL</span><span className="max-w-[60%] truncate font-medium text-slate-900">{selectedArl ? `${selectedArl.level} - ${selectedArl.name}` : "Sin seleccionar"}</span></div>
          </div>
        )}

        {error && (
          <p className="mt-3 rounded-2xl bg-rose-50 px-3 py-2 text-[12px] font-medium text-rose-600">
            {error}
          </p>
        )}

        <div className="mt-5 flex gap-2">
          <button
            type="button"
            onClick={step === 0 ? handleClose : previousStep}
            className="h-12 flex-1 rounded-2xl bg-slate-100 text-sm font-medium text-slate-600"
          >
            {step === 0 ? "Cancelar" : "Atras"}
          </button>
          <button
            type="button"
            onClick={step === 3 ? handleSubmit : nextStep}
            disabled={submitting}
            className="h-12 flex-1 rounded-2xl bg-[#0fb18f] text-sm font-medium text-white shadow-lg shadow-emerald-100 disabled:opacity-60"
          >
            {submitting ? "Creando..." : step === 3 ? "Confirmar" : "Continuar"}
          </button>
        </div>
      </div>
    </div>
  );
}

function PayrollNewsSheet({
  open,
  onClose,
  run,
  employee,
  contract,
  selectedPeriod,
  onSettlementPreview,
  onFinished,
}: {
  open: boolean;
  onClose: () => void;
  run?: PayrollRun | null;
  employee?: Employee | null;
  contract?: Contract | null;
  selectedPeriod?: PayrollPeriod;
  onSettlementPreview?: (settlement: Settlement) => void;
  onFinished: (periodId: string) => void;
}) {
  const overtimeInputs = usePayrollOvertimeInputs();
  const [workedDays, setWorkedDays] = useState("30");
  const [commissions, setCommissions] = useState("0");
  const [nonSalaryBonus, setNonSalaryBonus] = useState("0");
  const [loans, setLoans] = useState("0");
  const [otherDeductions, setOtherDeductions] = useState("0");
  const [simulatedEndDate, setSimulatedEndDate] = useState("");
  const [preview, setPreview] = useState<PayrollRun | null>(null);
  const [settlementPreview, setSettlementPreview] = useState<Settlement | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [events, setEvents] = useState<PayrollEvent[]>([]);
  const [eventDate, setEventDate] = useState("");
  const [eventCode, setEventCode] = useState<OvertimeType>("HORA_EXTRA_DIURNA");
  const [eventHours, setEventHours] = useState("1");
  const [eventNotes, setEventNotes] = useState("");
  const [eventStatus, setEventStatus] = useState<"DRAFT" | "APPROVED">("APPROVED");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const sheetEmployee = run?.employee ?? employee ?? null;
  const employeeId = run?.employeeId ?? sheetEmployee?.id;
  const sheetContract = run?.contract ?? contract ?? null;
  const editable = isPeriodEditable(selectedPeriod);

  const newsPeriodId = selectedPeriod?.id;
  const defaultEndDate = settlementDefaultEndDate(sheetContract, selectedPeriod);
  useEffect(() => {
    if (!open) return;
    setWorkedDays("30");
    setCommissions(String(run?.commissions ?? "0"));
    setNonSalaryBonus(String(run?.nonSalaryBonus ?? "0"));
    setLoans(String(runLoanDeductionValue(run)));
    setOtherDeductions(String(runOtherDeductionsValue(run)));
    setSimulatedEndDate(defaultEndDate);
    setPreview(run?.preview ? run : null);
    setSettlementPreview(null);
    setEvents([]);
    setEventDate("");
    setEventHours("1");
    setError(null);
    if (newsPeriodId) {
      payrollApi.listEvents(newsPeriodId, employeeId).then(setEvents).catch(() => setEvents([]));
    }
  }, [defaultEndDate, employeeId, open, run, newsPeriodId]);

  const totalOvertimeHours = events.reduce((sum, item) => sum + numberValue(item.quantity), 0);

  const buildPayload = useCallback((): CalculatePayrollPayload | null => {
    const parsedWorkedDays = numberValue(workedDays);
    if (!Number.isInteger(parsedWorkedDays) || parsedWorkedDays < 1 || parsedWorkedDays > 30) {
      return null;
    }
    return {
      workedDays: parsedWorkedDays,
      commissions: numberValue(commissions),
      nonSalaryBonus: numberValue(nonSalaryBonus),
      loanDeduction: numberValue(loans),
      otherDeductions: numberValue(otherDeductions),
    };
  }, [commissions, loans, nonSalaryBonus, otherDeductions, workedDays]);

  useEffect(() => {
    if (
      !open ||
      !employeeId ||
      !selectedPeriod ||
      !isPeriodEditable(selectedPeriod)
    ) return;
    if (sheetEmployee?.isActive === false || !isContractCompatibleWithPayrollPeriod(sheetContract, selectedPeriod)) {
      setPreview(null);
      setError("El contrato no aplica al ciclo del período seleccionado.");
      return;
    }
    const payload = buildPayload();
    if (!payload) return;

    let alive = true;
    const timer = window.setTimeout(async () => {
      setPreviewing(true);
      try {
        const [payrollPreview, settlementResult] = await Promise.all([
          payrollApi.previewEmployee(selectedPeriod.id, employeeId, payload),
          sheetContract?.id
            ? payrollApi.simulateSettlement(
              sheetContract.id,
              {
                ...(simulatedEndDate ? { endDate: simulatedEndDate } : {}),
                calculationYear: selectedPeriod.year,
              },
            ).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (!alive) return;
        setPreview(payrollPreview);
        if (settlementResult) {
          setSettlementPreview(settlementResult);
          onSettlementPreview?.(settlementResult);
        }
        setError(null);
      } catch (err) {
        if (alive) setError(err instanceof AppApiError ? err.message : "No se pudo calcular la vista previa.");
      } finally {
        if (alive) setPreviewing(false);
      }
    }, 500);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [buildPayload, employeeId, onSettlementPreview, open, selectedPeriod, sheetContract, sheetEmployee?.isActive, simulatedEndDate]);

  const save = async () => {
    if (!employeeId || !selectedPeriod) return setError("Selecciona un periodo con empleado activo.");
    if (!editable) return setError("Este período ya fue liquidado. No se pueden modificar novedades.");
    const parsedWorkedDays = numberValue(workedDays);
    if (!Number.isInteger(parsedWorkedDays) || parsedWorkedDays < 1 || parsedWorkedDays > 30) {
      return setError("Los dias trabajados deben estar entre 1 y 30.");
    }

    setSubmitting(true);
    setError(null);
    try {
      const payload = buildPayload();
      if (!payload) return setError("Revisa los valores de novedades.");
      await payrollApi.calculateEmployee(selectedPeriod.id, employeeId, payload);

      onFinished(selectedPeriod.id);
      toast.success("Novedades guardadas");
      onClose();
    } catch (err) {
      const message = payrollErrorMessage(err, "No se pudieron guardar las novedades.");
      setError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const createOvertimeEvent = async () => {
    if (!employeeId || !selectedPeriod || !editable || !eventDate || numberValue(eventHours) <= 0) {
      return setError("Completa empleado, fecha y horas mayores que cero.");
    }
    setSubmitting(true);
    try {
      const created = await payrollApi.createEvent(selectedPeriod.id, { employeeId, type: "OVERTIME", startDate: eventDate, quantity: numberValue(eventHours), unit: "HOURS", overtimeCode: eventCode, notes: eventNotes || undefined, status: eventStatus });
      onFinished(selectedPeriod.id);
      setEvents((current) => [...current, created]); setEventHours("1"); setEventNotes("");
    } catch (err) { setError(payrollErrorMessage(err, "No se pudo registrar la novedad.")); }
    finally { setSubmitting(false); }
  };

  return (
    <SheetShell
      open={open}
      title="Novedades"
      subtitle={sheetEmployee ? employeeName(sheetEmployee) : "Empleado"}
      onClose={onClose}
      maxWidth="sm:max-w-xl"
      footer={
        <div className="grid grid-cols-[110px_minmax(0,1fr)] gap-2">
          <button type="button" onClick={onClose} className="h-12 rounded-2xl bg-neutral-100 text-sm font-medium text-neutral-600">
            Cancelar
          </button>
          {editable ? (
            <button type="button" onClick={save} disabled={submitting || !employeeId} className="h-12 rounded-2xl bg-[#0fb18f] text-sm font-medium text-white shadow-lg shadow-emerald-100 disabled:opacity-60">
              {submitting ? "Guardando..." : "Guardar novedades"}
            </button>
          ) : (
            <button type="button" onClick={onClose} className="h-12 rounded-2xl bg-[#0fb18f] text-sm font-medium text-white shadow-lg shadow-emerald-100">
              Ver detalle
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-3">
        {!editable && (
          <p className="rounded-2xl bg-amber-50 px-3 py-2 text-xs font-medium text-amber-700">
            Este período ya fue liquidado. No se pueden modificar novedades. Vista previa, no modifica el período posteado.
          </p>
        )}
        <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-neutral-900">{sheetEmployee ? employeeName(sheetEmployee) : "Empleado"}</p>
              <p className="text-xs font-medium text-neutral-400">{sheetEmployee?.position ?? "Sin cargo"}</p>
            </div>
            <span className="rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-medium text-emerald-700">
              {contract?.paymentCycle === "BIWEEKLY" || run?.contract?.paymentCycle === "BIWEEKLY" ? "Quincenal" : selectedPeriod ? `${monthNames[selectedPeriod.month - 1]} ${selectedPeriod.year}` : "Sin periodo"}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FieldBlock label="Dias trabajados">
              <BigInput value={workedDays} onChange={(event) => setWorkedDays(event.target.value)} type="number" min="1" max="30" disabled={!editable} />
            </FieldBlock>
            <FieldBlock label="Prestamos">
              <BigInput value={loans} onChange={(event) => setLoans(event.target.value)} type="number" min="0" disabled={!editable} />
            </FieldBlock>
            <FieldBlock label="Comisiones salariales">
              <BigInput value={commissions} onChange={(event) => setCommissions(event.target.value)} type="number" min="0" disabled={!editable} />
            </FieldBlock>
            <FieldBlock label="Bonos no salariales">
              <BigInput value={nonSalaryBonus} onChange={(event) => setNonSalaryBonus(event.target.value)} type="number" min="0" disabled={!editable} />
            </FieldBlock>
            <FieldBlock label="Otras deducciones">
              <BigInput value={otherDeductions} onChange={(event) => setOtherDeductions(event.target.value)} type="number" min="0" disabled={!editable} />
            </FieldBlock>
            <FieldBlock label="Fecha salida simulada">
              <BigInput value={simulatedEndDate} onChange={(event) => setSimulatedEndDate(event.target.value)} type="date" />
            </FieldBlock>
          </div>
        </div>

        <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-[10px] font-medium uppercase tracking-widest text-neutral-400">Novedades del período</span>
            <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-[10px] font-medium text-neutral-500">{totalOvertimeHours} h</span>
          </div>
          {editable && <div className="grid grid-cols-2 gap-2">
            <FieldBlock label="Fecha"><BigInput value={eventDate} onChange={(e) => setEventDate(e.target.value)} type="date" /></FieldBlock>
            <FieldBlock label="Horas"><BigInput value={eventHours} onChange={(e) => setEventHours(e.target.value)} type="number" min="0.01" /></FieldBlock>
            <label className="col-span-2 text-xs font-medium text-neutral-600">Concepto
              <select value={eventCode} onChange={(e) => setEventCode(e.target.value as OvertimeType)} className="mt-1 h-11 w-full rounded-xl border border-neutral-200 bg-white px-3 text-sm">
                {overtimeInputs.map((item) => <option key={item.type} value={item.type}>{item.label}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium text-neutral-600">Estado
              <select value={eventStatus} onChange={(e) => setEventStatus(e.target.value as "DRAFT" | "APPROVED")} className="mt-1 h-11 w-full rounded-xl border border-neutral-200 bg-white px-3 text-sm"><option value="APPROVED">Aprobada</option><option value="DRAFT">Borrador</option></select>
            </label>
            <FieldBlock label="Observación"><BigInput value={eventNotes} onChange={(e) => setEventNotes(e.target.value)} /></FieldBlock>
            <button type="button" onClick={createOvertimeEvent} disabled={submitting} className="col-span-2 h-10 rounded-xl bg-emerald-600 text-sm font-medium text-white disabled:opacity-60">Agregar hora extra/recargo</button>
          </div>}
          <div className="mt-3 space-y-2">
            {events.length === 0 ? <p className="text-xs text-neutral-400">No hay novedades fechadas.</p> : events.map((event) => {
              const item = overtimeInputs.find((rate) => rate.type === event.overtimeCode);
              return <div key={event.id} className="flex items-center justify-between rounded-xl bg-neutral-50 px-3 py-2 text-xs"><span>{event.startDate.slice(0, 10)} · {item?.label ?? "Hora extra"}</span><span>{numberValue(event.quantity)} h · {{ DRAFT: "Borrador", APPROVED: "Aprobada", APPLIED: "Aplicada", CANCELLED: "Cancelada" }[event.status] ?? event.status}</span></div>;
            })}
          </div>
        </div>

        <div className="rounded-[24px] border border-neutral-100 bg-white p-4 shadow-sm">
          <span className="mb-2 block text-[10px] font-medium uppercase tracking-widest text-neutral-400">
            Resumen de novedades {previewing ? "calculando..." : ""}
          </span>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-2xl bg-emerald-50 p-2">
              <p className="text-[10px] font-medium text-emerald-700">Comisiones</p>
              <p className="text-xs font-medium text-emerald-800">+{money(commissions)}</p>
            </div>
            <div className="rounded-2xl bg-rose-50 p-2">
              <p className="text-[10px] font-medium text-rose-700">Prestamos</p>
              <p className="text-xs font-medium text-rose-800">-{money(loans)}</p>
            </div>
            <div className="rounded-2xl bg-blue-50 p-2">
              <p className="text-[10px] font-medium text-blue-700">Extras</p>
              <p className="text-xs font-medium text-blue-800">{totalOvertimeHours} h</p>
            </div>
          </div>
        </div>

        {preview && (
          <div className="rounded-[24px] border border-emerald-100 bg-white p-4 shadow-sm">
            <span className="mb-2 block text-[10px] font-medium uppercase tracking-widest text-emerald-600">Vista previa de nomina</span>
            <div className="space-y-1.5">
              <MoneyLine label="Devengados" value={preview.grossIncome} color="text-slate-600" />
              <MoneyLine label="Deducciones" value={preview.totalEmployeeDeductions} color="text-[#C80237]" valueColor="text-[#C80237]" sign="-" />
              <MoneyLine label="Prestaciones" value={preview.totalBenefits} color="text-violet-600" />
              <MoneyLine label="Neto" value={preview.netPay} color="text-slate-900" medium />
              <MoneyLine label="Costo empresa" value={preview.realEmployerCost} color="text-[#0fb18f]" medium />
            </div>
          </div>
        )}

        {settlementPreview && (
          <SettlementPanel settlement={settlementPreview} />
        )}

        {error && <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-600">{error}</p>}
      </div>
    </SheetShell>
  );
}


function ContractVersionNotice() {
  return (
    <div className="rounded-[20px] border border-sky-100 bg-sky-50 p-3 text-xs font-medium leading-relaxed text-sky-800">
      Al crear el nuevo contrato, el contrato actual quedará inactivo y conservará su historial.
      Para retirar al empleado usá «Desvincular empleado».
    </div>
  );
}

type EmployeeMenuAction = "edit" | "history" | "offboard";
type OffboardingStep = "choose" | "terminate" | "delete" | "history";

function EmployeeActionsMenu({
  onAction,
}: {
  onAction: (action: EmployeeMenuAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const choose = (action: EmployeeMenuAction) => {
    setOpen(false);
    onAction(action);
  };
  return (
    // Portal events bubble through React: keep clicks/keys from toggling the card below.
    <span className="-mr-2 -mt-2 shrink-0" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <CardActionsMenu open={open} onOpenChange={setOpen} triggerLabel="Acciones del empleado" menuLabel="Acciones del empleado">
        <button type="button" className={cardMenuActionClass} onClick={() => choose("edit")}>
          <Edit3 className="h-4 w-4 text-slate-400" /> Editar empleado
        </button>
        <button type="button" className={cardMenuActionClass} onClick={() => choose("history")}>
          <History className="h-4 w-4 text-slate-400" /> Consultar historial
        </button>
        <div role="separator" className="mx-2 my-1 h-px bg-slate-100" />
        <button type="button" className={cn(cardMenuActionClass, "text-rose-600 hover:bg-rose-50")} onClick={() => choose("offboard")}>
          <UserMinus className="h-4 w-4" /> Desvincular empleado
        </button>
      </CardActionsMenu>
    </span>
  );
}

function OffboardingOptionCard({
  icon,
  iconClassName,
  title,
  description,
  disabledReason,
  onClick,
}: {
  icon: ReactNode;
  iconClassName: string;
  title: string;
  description: string;
  disabledReason?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={Boolean(disabledReason)}
      className="flex w-full items-center gap-3 rounded-[22px] border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:border-slate-300 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-600 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:shadow-sm"
    >
      <span className={cn("grid h-11 w-11 shrink-0 place-items-center rounded-full", iconClassName)}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-slate-900">{title}</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-slate-500">{description}</span>
        {disabledReason && <span className="mt-1 block text-[11px] font-medium text-amber-700">{disabledReason}</span>}
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
    </button>
  );
}

/** Active employees whose contract already expired without a definitive settlement. */
function PendingSettlementSection({
  rows,
  onEmployeeAction,
}: {
  rows: { employee: Employee; contract: Contract }[];
  onEmployeeAction: (action: EmployeeMenuAction, employee: Employee, contract: Contract | null) => void;
}) {
  return (
    <section aria-label="Pendientes de liquidación de períodos anteriores" className="pt-2">
      <h3 className="mb-1.5 px-1 text-[10px] font-medium uppercase tracking-widest text-slate-400">
        Vencidos en períodos anteriores · {rows.length}
      </h3>
      <ul className="space-y-2">
        {rows.map(({ employee, contract }) => (
          <li key={employee.id} className="flex items-center gap-3 rounded-[20px] border border-slate-100 bg-white px-4 py-3 shadow-sm">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-900">{employeeName(employee)}</p>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                <span>Fin de contrato: {formatSettlementDate(contract.endDate ?? "")}</span>
                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-700">Contrato vencido</span>
              </p>
            </div>
            <EmployeeActionsMenu onAction={(action) => onEmployeeAction(action, employee, contract)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function EmployeeOffboardingSheet({
  employee,
  contract,
  onClose,
  onChoose,
}: {
  employee: Employee | null;
  contract: Contract | null;
  onClose: () => void;
  onChoose: (step: "terminate" | "delete") => void;
}) {
  const contractEnded = !contract || contract.isActive === false;
  return (
    <SheetShell
      open={Boolean(employee)}
      onClose={onClose}
      title="Desvincular empleado"
      subtitle={employee ? employeeName(employee) : ""}
      accent="text-rose-600"
      footer={
        // Chat-style close only: the option cards already continue the flow.
        <WhatsappComposer
          leftIconVariant="x"
          leftAction={onClose}
          plusAriaLabel="Cancelar"
          centerContent={<span className="block text-sm font-medium text-slate-500">Elegí una opción para continuar</span>}
          rightButtonClassName="hidden"
          className="rounded-[24px] border border-slate-200 bg-white p-1 shadow-sm"
        />
      }
    >
      <p className="mb-4 text-sm leading-relaxed text-slate-500">Seleccioná cómo deseás retirar al empleado de tu negocio.</p>
      <div className="space-y-3">
        <OffboardingOptionCard
          icon={<FileCheck2 className="h-5 w-5" />}
          iconClassName="bg-violet-50 text-violet-600"
          title="Finalizar contrato laboral"
          description="Calcular la liquidación final, registrar las obligaciones correspondientes y archivar al empleado."
          disabledReason={contractEnded ? "El empleado no tiene un contrato vigente para finalizar." : undefined}
          onClick={() => onChoose("terminate")}
        />
        <OffboardingOptionCard
          icon={<Trash2 className="h-5 w-5" />}
          iconClassName="bg-rose-50 text-rose-600"
          title="Eliminar registro incorrecto"
          description="Eliminar un empleado registrado por error, siempre que no posea operaciones asociadas."
          onClick={() => onChoose("delete")}
        />
      </div>
    </SheetShell>
  );
}

function ContractTerminationSheet({
  employee,
  contract,
  terminationEnabled,
  onClose,
  onTerminated,
}: {
  employee: Employee | null;
  contract: Contract | null;
  terminationEnabled: boolean;
  onClose: () => void;
  onTerminated: () => void;
}) {
  const open = Boolean(employee && contract);
  const today = getBusinessDayKey(new Date());
  const startKey = contract?.startDate?.slice(0, 10) ?? "";
  // Mounted fresh (keyed) for every opening, so no reset effect is needed.
  // Starts on the end date already registered in the contract (the effective
  // retirement), not on the day the operation is recorded.
  const registeredEnd = contract?.endDate?.slice(0, 10) ?? "";
  const [endDate, setEndDate] = useState(registeredEnd && registeredEnd >= startKey ? registeredEnd : today);
  const [reason, setReason] = useState<PayrollTerminationReason | "">("");
  const [note, setNote] = useState("");
  const [result, setResult] = useState<{ key: string; settlement?: Settlement; error?: string } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  // Stable Date objects: the calendar resets its visible month whenever selectedDate changes identity.
  const calendarDates = useMemo(() => ({
    selected: dateFromKey(endDate),
    today: dateFromKey(today),
    min: startKey ? dateFromKey(startKey) : undefined,
  }), [endDate, today, startKey]);

  const dateError = !/^\d{4}-\d{2}-\d{2}$/.test(endDate)
    ? "Seleccioná una fecha de finalización."
    : startKey && endDate < startKey
      ? `La fecha de finalización no puede ser anterior a la fecha de ingreso (${formatSettlementDate(startKey)}).`
      : null;

  // Amounts always come from the existing simulation service; the reason is never sent to it.
  const requestKey = open && contract && !dateError ? endDate : null;
  useEffect(() => {
    if (!contract || !requestKey) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      payrollApi.simulateSettlement(contract.id, { endDate: requestKey })
        .then((settlement) => { if (alive) setResult({ key: requestKey, settlement }); })
        .catch((err: unknown) => {
          if (alive) setResult({ key: requestKey, error: err instanceof AppApiError ? err.message : "No se pudo calcular el informe preliminar." });
        });
    }, 300);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [contract, requestKey]);
  const current = result && result.key === requestKey ? result : null;
  const preview = current?.settlement ?? null;
  const loading = Boolean(requestKey) && !current;
  const error = submitError ?? current?.error ?? null;

  if (!open || !employee || !contract) return null;

  const futureDate = endDate > today;
  const noteRequired = reason === "OTHER" && !note.trim();
  // The employee's own reason comes first; the generic lock only when nothing else applies.
  const confirmBlockedReason = futureDate
    ? `Podés confirmar la desvinculación a partir del ${formatSettlementDate(endDate)}.`
    : (preview?.confirmationBlocker?.message ??
      (!terminationEnabled
        ? "Confirmación temporalmente no disponible"
        : preview && !reason
          ? "Seleccioná el motivo de finalización para confirmar."
          : noteRequired
            ? "Describí el motivo para confirmar."
            : null));
  const canConfirm = !confirmBlockedReason && !dateError && !loading && Boolean(preview) && Boolean(reason) && !noteRequired;

  const confirmTermination = async () => {
    if (!reason || submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await payrollApi.createSettlement(contract.id, {
        endDate,
        terminationReason: reason,
        ...(note.trim() ? { terminationNote: note.trim() } : {}),
      });
      toast.success("Empleado desvinculado. La liquidación quedó registrada como obligación pendiente de pago.");
      setConfirmOpen(false);
      onTerminated();
    } catch (err) {
      setConfirmOpen(false);
      setSubmitError(err instanceof AppApiError ? err.message : "No se pudo confirmar la desvinculación.");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <>
      <SheetShell
        open
        onClose={() => !submitting && onClose()}
        title="Liquidación de contrato"
        subtitle="Informe preliminar"
        accent="text-violet-600"
        footer={
          <div className="space-y-2">
            {confirmBlockedReason && (
              <p className="text-center text-[11px] font-medium leading-relaxed text-amber-700">{confirmBlockedReason}</p>
            )}
            <PayrollSheetFooter
              composer
              primaryLabel="Confirmar desvinculación"
              submitting={submitting}
              primaryDisabled={!canConfirm}
              onCancel={onClose}
              onPrimary={() => setConfirmOpen(true)}
            />
          </div>
        }
      >
        <div className="space-y-4">
          <section className="flex items-center gap-3 rounded-[24px] border border-slate-100 bg-white p-4 shadow-sm">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-[#0fb18f]/12 text-sm font-medium text-[#0f8f76]">
              {initials(employee)}
            </div>
            <div className="min-w-0">
              <p className="truncate text-[15px] font-medium text-slate-900">{employeeName(employee)}</p>
              <p className="text-xs text-slate-500">Fecha de ingreso: {formatSettlementDate(startKey)}</p>
            </div>
          </section>

          <FieldBlock label="Fecha de finalización">
            <DayPickerCalendar
              id="settlement-end-date-calendar"
              tone="blue"
              showYearNavigation
              revealOnOpen
              selectedDate={calendarDates.selected}
              todayDate={calendarDates.today}
              minDate={calendarDates.min}
              formatLabel={formatNumericDate}
              onSelectDate={(date) => { setSubmitError(null); setEndDate(formatLocalDateKey(date)); }}
            />
          </FieldBlock>
          {dateError && <p className="-mt-2 px-1 text-xs font-medium text-rose-600">{dateError}</p>}

          <FieldBlock label="Motivo de finalización">
            <CustomSelect
              id="settlement-termination-reason"
              value={reason}
              placeholder="Seleccioná un motivo"
              dropdownPosition="bottom"
              revealOnOpen
              options={TERMINATION_REASON_OPTIONS}
              onChange={(value) => setReason(value as PayrollTerminationReason)}
            />
          </FieldBlock>
          {reason === "OTHER" && (
            <FieldBlock label="Observación">
              <textarea
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Describí el motivo"
                className="min-h-20 w-full rounded-2xl border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-800 outline-none transition focus:border-emerald-400"
              />
            </FieldBlock>
          )}

          {loading && <p className="rounded-2xl bg-slate-50 px-4 py-3 text-center text-xs text-slate-500">Calculando informe preliminar…</p>}
          {error && <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
          {preview && !loading && <SettlementReportDetail settlement={preview} />}
          <p className="px-1 text-[11px] leading-relaxed text-slate-500">
            Incluye solo las prestaciones soportadas actualmente por Sactec. No incluye salarios pendientes, indemnizaciones ni prestaciones de años anteriores.
          </p>
        </div>
      </SheetShell>
      <PayrollConfirmDialog
        open={confirmOpen}
        title="¿Confirmar desvinculación?"
        description={`Se registrará la liquidación de ${employeeName(employee)} al ${formatSettlementDate(endDate)} como obligación pendiente de pago, se finalizará el contrato y se archivará al empleado. Esta acción no se puede deshacer.`}
        confirmLabel="Confirmar desvinculación"
        intent="settlement"
        loading={submitting}
        onConfirm={confirmTermination}
        onCancel={() => !submitting && setConfirmOpen(false)}
      />
    </>
  );
}

const TERMINATION_REASON_OPTIONS = (Object.keys(TERMINATION_REASON_LABELS) as PayrollTerminationReason[])
  .map((value) => ({ value, label: TERMINATION_REASON_LABELS[value] }));

// Noon local time keeps the calendar day stable across UTC offsets.
function dateFromKey(key: string) {
  const [y, m, d] = key.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d, 12) : new Date();
}

function formatNumericDate(date: Date) {
  return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}/${date.getFullYear()}`;
}

function DeleteEmployeeRecordSheet({
  employee,
  onClose,
  onDeleted,
}: {
  employee: Employee | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [check, setCheck] = useState<EmployeeDeletionCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!employee) return;
    let alive = true;
    payrollApi.getEmployeeDeletionCheck(employee.id)
      .then((result) => { if (alive) setCheck(result); })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof AppApiError ? err.message : "No se pudieron verificar las condiciones de eliminación.");
      });
    return () => { alive = false; };
  }, [employee]);

  if (!employee) return null;

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    setError(null);
    try {
      // The backend re-checks every dependency inside the delete transaction.
      await payrollApi.hardDeleteEmployee(employee.id);
      toast.success("Registro eliminado.");
      onDeleted();
    } catch (err) {
      setError(err instanceof AppApiError ? err.message : "No se pudo eliminar el registro.");
      payrollApi.getEmployeeDeletionCheck(employee.id).then(setCheck).catch(() => undefined);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <SheetShell
      open
      onClose={() => !deleting && onClose()}
      title="Eliminar registro incorrecto"
      subtitle="Eliminación permanente"
      accent="text-rose-600"
      footer={
        <PayrollSheetFooter
          composer
          primaryLabel={deleting ? "Eliminando..." : "Eliminar registro"}
          submitting={deleting}
          primaryDisabled={!check?.canDelete}
          onCancel={onClose}
          onPrimary={remove}
        />
      }
    >
      <div className="space-y-4">
        <section className="flex items-center gap-3 rounded-[24px] border border-rose-100 bg-white p-4 shadow-sm">
          <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-rose-50 text-rose-600">
            <Trash2 className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-[15px] font-medium text-slate-900">{employeeName(employee)}</p>
            <p className="text-xs text-slate-500">{employee.documentNumber ?? "Sin documento"}</p>
          </div>
        </section>

        <section className="rounded-[24px] border border-slate-100 bg-white p-4 shadow-sm">
          <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">Validaciones de eliminación</p>
          {!check && !error && <p className="mt-3 text-xs text-slate-400">Verificando operaciones asociadas…</p>}
          {check && (
            <ul className="mt-2 space-y-1.5">
              {check.checks.map((item) => (
                <li key={item.code} className="flex items-center justify-between gap-3 text-[13px]">
                  <span className="text-slate-600">{item.label}</span>
                  <span className={cn("font-medium tabular-nums", item.count ? "text-rose-600" : "text-emerald-600")}>
                    {item.count ? `${item.count} asociada${item.count === 1 ? "" : "s"}` : "Sin registros"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {check && !check.canDelete && (
          <p className="rounded-2xl border border-amber-100 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-800">
            No puede eliminarse: {check.checks.filter((item) => item.count > 0).map((item) => `${item.label.toLowerCase()} (${item.count})`).join(", ")}. Usá «Finalizar contrato laboral».
          </p>
        )}
        {error && <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
        {/* Irreversible-action warning only when the deletion can actually happen. */}
        {check?.canDelete && Boolean(check.draftPayrollRuns) && (
          <p className="text-xs text-slate-600">
            {check.draftPayrollRuns === 1
              ? "También se eliminará 1 nómina calculada sin pagos ni novedades."
              : `También se eliminarán ${check.draftPayrollRuns} nóminas calculadas sin pagos ni novedades.`}
          </p>
        )}
        {check?.canDelete && (
          <p className="flex items-start gap-2 rounded-2xl bg-rose-50 px-4 py-3 text-xs font-medium leading-relaxed text-rose-700">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            Esta acción es permanente y no se puede deshacer.
          </p>
        )}
      </div>
    </SheetShell>
  );
}

function EmployeeHistorySheet({ employee, onClose }: { employee: Employee | null; onClose: () => void }) {
  const [contracts, setContracts] = useState<Contract[] | null>(null);
  const [settlements, setSettlements] = useState<Settlement[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);

  useEffect(() => {
    if (!employee) return;
    let alive = true;
    Promise.all([payrollApi.listContracts(employee.id), payrollApi.listSettlements({ employeeId: employee.id })])
      .then(([contractRows, settlementRows]) => {
        if (!alive) return;
        setContracts(contractRows);
        setSettlements(settlementRows.filter((row) => row.type === "REAL_TERMINATION"));
      })
      .catch((err: unknown) => {
        if (alive) setError(err instanceof AppApiError ? err.message : "No se pudo cargar el historial.");
      });
    return () => { alive = false; };
  }, [employee]);

  if (!employee) return null;

  return (
    <>
      <SheetShell
        open
        onClose={onClose}
        title="Historial del empleado"
        subtitle={employeeName(employee)}
        footer={
          <button type="button" onClick={onClose} className="h-11 w-full rounded-2xl bg-slate-100 text-sm font-medium text-slate-700 hover:bg-slate-200">
            Cerrar
          </button>
        }
      >
        {error && <p className="rounded-2xl bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
        {!error && !contracts && <p className="py-8 text-center text-sm text-slate-400">Cargando historial…</p>}
        {contracts && (
          <div className="space-y-4">
            <section className="rounded-[24px] border border-slate-100 bg-white p-4 shadow-sm">
              <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">Contratos</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {contracts.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800">{item.contractType === "FIXED_TERM" ? "Término fijo" : "Término indefinido"} · {money(item.salaryMonthly)}</p>
                      <p className="text-xs text-slate-500">{formatSettlementDate(item.startDate)} — {item.endDate ? formatSettlementDate(item.endDate) : "sin fecha de fin"}</p>
                    </div>
                    <span className={cn("shrink-0 rounded-full px-2 py-1 text-[10px] font-medium", item.isActive ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500")}>
                      {item.isActive ? "Activo" : "Finalizado"}
                    </span>
                  </li>
                ))}
                {!contracts.length && <li className="py-2 text-xs text-slate-400">Sin contratos registrados.</li>}
              </ul>
            </section>
            <section className="rounded-[24px] border border-slate-100 bg-white p-4 shadow-sm">
              <p className="text-[10px] font-medium uppercase tracking-widest text-slate-400">Liquidaciones de contrato</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {(settlements ?? []).map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-800">{formatSettlementDate(item.requestedEndDate ?? item.endDate)} · {money(item.totalAmount)}</p>
                      <p className="text-xs text-slate-500">
                        {item.terminationReason ? TERMINATION_REASON_LABELS[item.terminationReason] : "Motivo no informado"}
                      </p>
                    </div>
                    <button type="button" onClick={() => setReportId(item.id)} className="shrink-0 rounded-xl bg-violet-50 px-3 py-1.5 text-[11px] font-medium text-violet-700 hover:bg-violet-100">
                      Ver informe
                    </button>
                  </li>
                ))}
                {settlements && !settlements.length && <li className="py-2 text-xs text-slate-400">Sin liquidaciones registradas.</li>}
              </ul>
            </section>
          </div>
        )}
      </SheetShell>
      <SettlementReportSheet settlementId={reportId} onClose={() => setReportId(null)} />
    </>
  );
}

export default function PayrollPage() {
  const [periods, setPeriods] = useState<PayrollPeriod[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [arlRisks, setArlRisks] = useState<ArlRiskClass[]>([]);

  const [selectedYear, setSelectedYear] = useState(() => new Date().getUTCFullYear());
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().getUTCMonth() + 1);
  const [activeCycle, setActiveCycle] = useState<ActivePayrollCycle>(MONTHLY_PAYROLL_CYCLE);
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [pagePreviewRuns, setPagePreviewRuns] = useState<PayrollRun[]>([]);
  const [pagePreviewLoading, setPagePreviewLoading] = useState(false);
  const [pagePreviewError, setPagePreviewError] = useState<string | null>(null);
  const [settlements, setSettlements] = useState<Record<string, Settlement>>({});
  // Archived employees: history rows only, kept out of `employees` (selectors and payroll actions).
  const [archivedEmployees, setArchivedEmployees] = useState<Employee[]>([]);
  // Every definitive termination (not only the latest per employee) to classify each period.
  const [terminations, setTerminations] = useState<Settlement[]>([]);
  const [employeeFilter, setEmployeeFilter] = useState<EmployeeListFilter>("ALL");
  const [periodsLoading, setPeriodsLoading] = useState(true);
  const [employeesLoading, setEmployeesLoading] = useState(true);
  const [runsLoading, setRunsLoading] = useState(false);
  const [settlementsLoading, setSettlementsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [employeeSheetOpen, setEmployeeSheetOpen] = useState(false);
  const [quickSheetMode, setQuickSheetMode] = useState<Exclude<PayrollSheetMode, "editEmployee"> | null>(null);
  const [quickInitialEmployee, setQuickInitialEmployee] = useState<Employee | null>(null);
  const [newsSheetOpen, setNewsSheetOpen] = useState(false);
  const [employeeToEdit, setEmployeeToEdit] = useState<Employee | null>(null);
  const [newsRun, setNewsRun] = useState<PayrollRun | null>(null);
  const [newsEmployee, setNewsEmployee] = useState<Employee | null>(null);
  const [newsContract, setNewsContract] = useState<Contract | null>(null);
  const [editorSheetOpen, setEditorSheetOpen] = useState(false);
  const [editorTarget, setEditorTarget] = useState<{ employee: Employee; contract: Contract | null; run?: PayrollRun } | null>(null);
  const [periodRefreshKey, setPeriodRefreshKey] = useState(0);
  const [settlementPreviewByContract, setSettlementPreviewByContract] = useState<Record<string, Settlement>>({});
  const [settlementPreviewError, setSettlementPreviewError] = useState<string | null>(null);
  const [visualPaidRuns, setVisualPaidRuns] = useState<Record<string, boolean>>({});
  const [legalParameter, setLegalParameter] = useState<PayrollLegalParameter | null>(null);
  const [paymentSheet, setPaymentSheet] = useState<{
    run: PayrollRun;
    paymentMethod: "CASH" | "BANK_TRANSFER" | "OTHER";
    paidAt: string;
    notes: string;
  } | null>(null);
  const [batchPaymentOpen, setBatchPaymentOpen] = useState(false);
  const [paymentModalPeriod, setPaymentModalPeriod] = useState<PayrollPeriod | null>(null);
  const [paymentModalRuns, setPaymentModalRuns] = useState<PayrollRun[]>([]);
  const [paymentCandidates, setPaymentCandidates] = useState<PayrollPreparationCandidate[]>([]);
  const [paymentModalError, setPaymentModalError] = useState<string | null>(null);
  const paymentCycleRequestRef = useRef(0);
  const [paymentModalLoading, setPaymentModalLoading] = useState(false);
  const [batchSelectedRunIds, setBatchSelectedRunIds] = useState<string[]>([]);
  const [batchPaymentMethod, setBatchPaymentMethod] = useState<"CASH" | "BANK_TRANSFER">("BANK_TRANSFER");
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const batchSubmittingRef = useRef(false);
  const batchIdempotencyKeyRef = useRef<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<
    | { type: "visual-payment"; run: PayrollRun; paid: boolean }
    | { type: "complementary-run"; employee: Employee; periodId?: string }
    | null
  >(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const { payrollContractTerminationEnabled } = useFeatureFlags();
  const [offboarding, setOffboarding] = useState<{
    step: OffboardingStep;
    employee: Employee;
    contract: Contract | null;
  } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pagePreviewKeyRef = useRef<string | null>(null);
  const pagePreviewRequestRef = useRef(0);

  const selectedPeriod = useMemo(
    () => choosePayrollPeriod(periods, selectedYear, selectedMonth, "MONTHLY"),
    [periods, selectedMonth, selectedYear],
  );
  const selectedPeriodId = selectedPeriod?.id ?? "";

  const monthPeriods = useMemo(
    () => periods.filter((period) => period.year === selectedYear && period.month === selectedMonth),
    [periods, selectedMonth, selectedYear],
  );
  const periodsById = useMemo(() => new Map(monthPeriods.map((period) => [period.id, period])), [monthPeriods]);

  useEffect(() => {
    const payload = { year: selectedYear, month: selectedMonth };
    const requestKey = `${selectedYear}-${selectedMonth}-MONTHLY-OVERVIEW`;
    const changedPeriod = pagePreviewKeyRef.current !== requestKey;
    const requestId = ++pagePreviewRequestRef.current;
    if (changedPeriod) {
      setPagePreviewRuns([]);
    }
    pagePreviewKeyRef.current = requestKey;
    setPagePreviewError(null);
    setPagePreviewLoading(true);
    payrollApi.previewMonthlyOverview(payload)
      .then((response) => {
        if (requestId !== pagePreviewRequestRef.current) return;
        const normalized = normalizePayrollPreviewResponse(response);
        setPagePreviewRuns(normalized.runs);
      })
      .catch((error) => {
        if (requestId !== pagePreviewRequestRef.current) return;
        setPagePreviewRuns([]);
        setPagePreviewError(payrollErrorMessage(error, "No se pudo calcular la vista previa de nómina."));
      })
      .finally(() => { if (requestId === pagePreviewRequestRef.current) setPagePreviewLoading(false); });
    return () => { if (requestId === pagePreviewRequestRef.current) pagePreviewRequestRef.current += 1; };
  }, [periodRefreshKey, selectedMonth, selectedYear]);

  useEffect(() => {
    if (!selectedPeriod) {
      setLegalParameter(null);
      return;
    }
    let alive = true;
    const referenceDate = payrollPeriodReferenceDate(selectedPeriod);
    payrollApi
      .getLegalConfig(selectedPeriod.year, referenceDate)
      .then((response) => {
        if (alive) setLegalParameter(response.globalFallback);
      })
      .catch((err) => {
        console.error(err);
        if (alive) setLegalParameter(null);
      });
    return () => {
      alive = false;
    };
  }, [selectedPeriod]);

  const loadPeriods = useCallback(async () => {
    setPeriodsLoading(true);
    setError(null);
    try {
      const nextPeriods = await payrollApi.listPeriods();
      setPeriods(nextPeriods);
    } catch (err) {
      console.error(err);
      setError("No se pudo cargar nomina");
    } finally {
      setPeriodsLoading(false);
    }
  }, []);

  const loadEmployees = useCallback(async () => {
    setEmployeesLoading(true);
    try {
      const [data, archived] = await Promise.all([
        payrollApi.listEmployees(),
        payrollApi.listArchivedEmployees().catch(() => [] as Employee[]),
      ]);
      const withContracts = (list: Employee[]) => Promise.all(
        list.map(async (employee) => ({
          ...employee,
          contracts: await payrollApi.listContracts(employee.id).catch(() => employee.contracts ?? []),
        })),
      );
      const [active, archivedWithContracts] = await Promise.all([withContracts(data), withContracts(archived)]);
      setEmployees(active);
      setArchivedEmployees(archivedWithContracts);
    } catch (err) {
      console.error(err);
    } finally {
      setEmployeesLoading(false);
    }
  }, []);

  const refreshPayrollData = useCallback(async () => {
    // Employee/contract mutations affect both the active-cycle planilla and
    // the monthly overview.  Refresh the source collections once, then let
    // the dependent effects reload their own data from the same revision.
    await Promise.all([loadPeriods(), loadEmployees()]);
    // Settlement previews depend on contract dates/terms that may have just changed.
    setSettlementPreviewByContract({});
    setPeriodRefreshKey((value) => value + 1);
  }, [loadEmployees, loadPeriods]);

  const loadCatalogs = useCallback(async () => {
    const [risks] = await Promise.allSettled([
      payrollApi.listArlRisks(),

    ]);
    if (risks.status === "fulfilled") setArlRisks(risks.value);

  }, []);

  useEffect(() => {
    loadPeriods();
    loadEmployees();
    loadCatalogs();
  }, [loadCatalogs, loadEmployees, loadPeriods]);

  useEffect(() => {
    let alive = true;
    setRuns([]);
    if (!selectedPeriodId) setSelectedRunId(null);
    setVisualPaidRuns({});
    setRunsLoading(true);
    setSettlementsLoading(true);
    setError(null);
    Promise.all([
      Promise.all(monthPeriods.map(async (period) => {
        const periodRuns = await payrollApi.listRuns(period.id);
        return periodRuns.map((run) => ({ ...run, payrollPeriodId: run.payrollPeriodId ?? period.id }));
      })),
      payrollApi.listSettlements(),
    ])
      .then(async ([runGroups, settlementList]) => {
        if (!alive) return;
        setRuns(runGroups.flat());

        setTerminations(settlementList.filter((item) => item.type === "REAL_TERMINATION" && item.status !== "CANCELLED"));
        const latestByEmployee = new Map<string, Settlement>();
        for (const settlement of settlementList) {
          if (!latestByEmployee.has(settlement.employeeId)) {
            latestByEmployee.set(settlement.employeeId, settlement);
          }
        }

        const details = await Promise.all(
          Array.from(latestByEmployee.values()).map((settlement) =>
            payrollApi.getSettlement(settlement.id).catch(() => settlement),
          ),
        );

        if (!alive) return;
        setSettlements(
          details.reduce<Record<string, Settlement>>((acc, settlement) => {
            acc[settlement.employeeId] = settlement;
            return acc;
          }, {}),
        );
      })
      .catch((err) => {
        console.error(err);
        if (alive) setError("No se pudo cargar el periodo seleccionado");
      })
      .finally(() => {
        if (alive) {
          setRunsLoading(false);
          setSettlementsLoading(false);
        }
      });

    return () => {
      alive = false;
    };
  }, [monthPeriods, periodRefreshKey]);

  const history = useMemo(() => resolveMonthlyHistory(monthPeriods, runs, pagePreviewRuns), [monthPeriods, runs, pagePreviewRuns]);
  const displayPayrollRuns = useMemo(() => [
    ...Array.from(history.savedByEmployee.values(), (entries) =>
      entries.find((entry) => entry.run.id === selectedRunId)?.run ?? entries[0].run),
    ...pagePreviewRuns.filter((run) => !history.savedByEmployee.has(run.employeeId)),
  ], [history, pagePreviewRuns, selectedRunId]);

  const employeeRows = useMemo(() => {
    const activeIds = new Set(employees.map((employee) => employee.id));
    const people = [...employees, ...archivedEmployees.filter((employee) => !activeIds.has(employee.id))];
    const employeeIds = new Set(people.map((employee) => employee.id));
    const runByEmployeeId = new Map(displayPayrollRuns.map((run) => [run.employeeId, run]));
    const rows = people.map((employee) => {
      const run = runByEmployeeId.get(employee.id);
      const activeContract = run?.contract
        ?? findActiveContractForMonth(employee.contracts, selectedYear, selectedMonth)
        ?? findHistoricalContractForMonth(employee.contracts, selectedYear, selectedMonth);
      return {
        key: run?.id ?? employee.id,
        employee,
        contract: activeContract,
        run: run ? { ...run, employee, contract: activeContract ?? run.contract } : null,
      };
    });

    for (const run of displayPayrollRuns) {
      if (employeeIds.has(run.employeeId)) continue;
      rows.push({
        key: run.id,
        employee: run.employee,
        contract: run.contract ?? null,
        run: { ...run, contract: run.contract ?? null },
      });
    }

    return rows;
  }, [archivedEmployees, displayPayrollRuns, employees, selectedMonth, selectedYear]);

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rowsWithContract = employeeRows.filter((row) => Boolean(row.contract || row.run));
    if (!term) return rowsWithContract;
    return rowsWithContract.filter((row) => {
      const fullName = employeeName(row.employee).toLowerCase();
      return (
        fullName.includes(term) ||
        row.employee.firstName?.toLowerCase().includes(term) ||
        row.employee.lastName?.toLowerCase().includes(term) ||
        row.employee.documentNumber?.toLowerCase().includes(term) ||
        row.employee.position?.toLowerCase().includes(term)
      );
    });
  }, [employeeRows, search]);

  // Administrative list only: these employees never enter filteredRows, so they are
  // not part of payroll calculations or batch payments.
  // Pending contracts from earlier periods (ended on or before this period's close).
  // Administrative list only: never part of payroll calculations or batch payments.
  const pendingSettlementRows = useMemo(() => {
    const today = getBusinessDayKey(new Date());
    const { lastDay } = monthBounds(selectedYear, selectedMonth);
    const term = search.trim().toLowerCase();
    const visibleIds = new Set(filteredRows.map((row) => row.employee.id));
    return employees.flatMap((employee) => {
      if (employee.isActive === false || visibleIds.has(employee.id)) return [];
      const contract = employee.contracts?.find(
        (item) => item.isActive !== false && Boolean(item.endDate) && isoDate(item.endDate) < today && isoDate(item.endDate) <= lastDay,
      );
      if (!contract) return [];
      if (terminations.some((item) => item.contractId === contract.id)) return [];
      if (term && !employeeName(employee).toLowerCase().includes(term) && !employee.documentNumber?.toLowerCase().includes(term)) return [];
      return [{ employee, contract }];
    });
  }, [employees, filteredRows, search, selectedMonth, selectedYear, terminations]);

  // Presentation only: classifies each period row from contract dates and definitive
  // terminations (effective end date), never from Employee/Contract.isActive alone.
  const classifiedRows = useMemo(() => {
    const today = getBusinessDayKey(new Date());
    const { firstDay, lastDay } = monthBounds(selectedYear, selectedMonth);
    return filteredRows.map((row) => {
      const { status, endDate } = classifyEmployeeForPeriod({
        employeeId: row.employee.id,
        employeeActive: row.employee.isActive !== false,
        contract: row.contract ?? row.run?.contract ?? null,
        terminations,
        firstDay,
        lastDay,
        today,
      });
      // «ENDED» rows (inactivated without definitive termination) appear only in «Todos».
      const badge: EmployeeStatusBadge | undefined =
        status === "SETTLED" ? { label: `Liquidado · ${formatSettlementDate(endDate ?? "")}`, tone: "violet" }
          : status === "PENDING" ? { label: `Contrato vencido · ${formatSettlementDate(endDate ?? "")}`, tone: "amber" }
            : undefined;
      return { ...row, status, badge };
    });
  }, [filteredRows, selectedMonth, selectedYear, terminations]);

  const filterCounts = useMemo(() => ({
    ALL: classifiedRows.length,
    ACTIVE: classifiedRows.filter((row) => row.status === "ACTIVE").length,
    PENDING: classifiedRows.filter((row) => row.status === "PENDING").length + pendingSettlementRows.length,
    SETTLED: classifiedRows.filter((row) => row.status === "SETTLED").length,
  }), [classifiedRows, pendingSettlementRows.length]);

  const visibleRows = useMemo(
    () => (employeeFilter === "ALL" ? classifiedRows : classifiedRows.filter((row) => row.status === employeeFilter)),
    [classifiedRows, employeeFilter],
  );

  const hasSavedRuns = history.savedByEmployee.size > 0;
  const summaryPeriod = history.incomplete || history.overlapsByEmployee.size > 0
    ? undefined : history.summaryPeriod;
  const summaryTotals = history.monthlyTotals;

  const selectedRun = useMemo(() => {
    if (selectedRunId) {
      const found = visibleRows.find((row) => row.run?.id === selectedRunId);
      if (found?.run) return found.run;
    }
    return visibleRows.find((row) => row.run)?.run ?? undefined;
  }, [visibleRows, selectedRunId]);

  const selectedRunPeriod = periodsById.get(selectedRun?.payrollPeriodId ?? "") ?? selectedPeriod;

  useEffect(() => {
    if (selectedRun?.id && selectedRun.id !== selectedRunId) {
      setSelectedRunId(selectedRun.id);
    } else if (!selectedRun && selectedRunId !== null) {
      setSelectedRunId(null);
    }
  }, [selectedRun, selectedRunId]);

  useEffect(() => {
    if (!selectedRun || runsLoading || settlementsLoading) return;
    const contractId = selectedRun.contractId ?? selectedRun.contract?.id;
    if (!contractId) return;

    if (settlements[selectedRun.employeeId] || settlementPreviewByContract[contractId]) {
      return;
    }

    const payload = {
      endDate: settlementDefaultEndDate(selectedRun.contract, selectedRunPeriod, selectedYear),
      ...(selectedRunPeriod ? { calculationYear: selectedRunPeriod.year } : {}),
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.endDate)) {
      setSettlementPreviewError("No se pudo determinar la fecha de liquidación contractual.");
      return;
    }

    let alive = true;
    const controller = new AbortController();
    setSettlementPreviewError(null);
    payrollApi.simulateSettlement(contractId, payload, controller.signal)
      .then((preview) => {
        if (!alive) return;
        if (preview) {
          setSettlementPreviewByContract((current) => ({
            ...current,
            [contractId]: preview,
          }));
        }
      })
      .catch((err) => {
        if (alive) setSettlementPreviewError(payrollErrorMessage(err, "No se pudo cargar la liquidación anual."));
      });

    return () => {
      alive = false;
      controller.abort();
    };
  }, [selectedRun, runsLoading, settlementsLoading, settlements, settlementPreviewByContract, selectedRunPeriod, selectedYear]);

  const refreshRunPayments = useCallback(async (runId: string) => {
    const payments = await payrollApi.listRunPayments(runId);
    setRuns((current) =>
      current.map((run) => (run.id === runId ? { ...run, payments } : run)),
    );
  }, []);

  const togglePayment = useCallback(async (run: PayrollRun) => {
    const existingPayment = payrollRunViewModel(run).salaryPayments[0];
    if (!existingPayment || existingPayment.status === "PAID") {
      toast.error(existingPayment ? "Este pago ya fue registrado y no puede modificarse." : "No hay pago generado para esta nómina.");
      return;
    }
    const today = new Date();
    setPaymentSheet({
      run,
      paymentMethod: "BANK_TRANSFER",
      paidAt: `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`,
      notes: "",
    });
    return;
    try {
      const viewModel = payrollRunViewModel(run);
      if (!viewModel.salaryPayments.length) {
        toast.error("No hay pagos generados para esta nómina.");
        return;
      }
      const nextStatus = viewModel.allPaid ? "PENDING" : "PAID";
      await Promise.all(
        viewModel.salaryPayments.map((payment) =>
          payrollApi.updatePaymentStatus(payment.id, {
            status: nextStatus,
            paymentMethod: "BANK_TRANSFER",
          })
        )
      );
      await refreshRunPayments(run.id);
      toast.success(nextStatus === "PAID" ? "Pago registrado" : "Pago marcado pendiente");
    } catch (err) {
      setNotice((err as any) instanceof AppApiError ? (err as any).message : "No se pudo actualizar el pago.");
      window.setTimeout(() => setNotice(null), 2800);
    }
  }, [refreshRunPayments]);

  const submitPayrollPayment = useCallback(async () => {
    if (!paymentSheet) return;
    const payment = payrollRunViewModel(paymentSheet.run).salaryPayments[0];
    if (!payment) return;
    try {
      await payrollApi.updatePaymentStatus(payment.id, {
        status: "PAID",
        paymentMethod: paymentSheet.paymentMethod,
        paidAt: paymentSheet.paidAt,
        notes: paymentSheet.notes,
      });
      await refreshRunPayments(paymentSheet.run.id);
      setPaymentSheet(null);
      toast.success("Pago registrado.");
    } catch (err) {
      toast.error(err instanceof AppApiError ? err.message : "No se pudo registrar el pago.");
    }
  }, [paymentSheet, refreshRunPayments]);

  const handleCreateFromChat = () => {
    setQuickInitialEmployee(null);
    setQuickSheetMode("createEmployee");
  };

  const handleToggleVisualPayment = useCallback((run: PayrollRun, paid: boolean) => {
    setConfirmAction({ type: "visual-payment", run, paid });
  }, []);

  const handleSettlementPreview = useCallback((settlement: Settlement) => {
    if (settlement.preview) {
      setSettlementPreviewByContract((current) => ({
        ...current,
        [settlement.contractId]: settlement,
      }));
      return;
    }
    setSettlements((current) => ({
      ...current,
      [settlement.employeeId]: settlement,
    }));
  }, []);

  const refreshPeople = useCallback(async () => {
    await refreshPayrollData();
  }, [refreshPayrollData]);

  const handleEmployeeAction = useCallback((
    action: EmployeeMenuAction,
    employee: Employee,
    contract: Contract | null,
    run?: PayrollRun,
  ) => {
    if (action === "edit") {
      setEditorTarget({ employee, contract, run });
      setEditorSheetOpen(true);
      if ((!run || run.preview) && employee.isActive !== false && contract && contract.isActive !== false) {
        void payrollApi.ensureEmployeeRuns(employee.id, { year: selectedYear, month: selectedMonth })
          .then(async (result) => {
            if (result.error) toast.error(result.error);
            for (const item of result.pending) toast(`${payrollGenerationLabel(item)}: ${item.reason}`);
            const first = result.created[0];
            if (!first) return;
            await refreshPayrollData();
            const created = (await payrollApi.listRuns(first.payrollPeriodId)).find((item) => item.employeeId === employee.id);
            if (created) {
              setEditorTarget((current) => current?.employee.id === employee.id ? { employee, contract, run: { ...created, payrollPeriodId: first.payrollPeriodId } } : current);
            }
          })
          .catch((err) => toast.error(payrollErrorMessage(err, "No se pudo generar la nómina del empleado.")));
      }
      return;
    }
    setOffboarding({ step: action === "offboard" ? "choose" : action, employee, contract });
  }, [refreshPayrollData, selectedMonth, selectedYear]);

  const finishOffboarding = useCallback(() => {
    setOffboarding(null);
    void refreshPeople();
  }, [refreshPeople]);

  // refreshPayrollData reloads employees before the preview: without this purge, the stale
  // preview run re-adds the deleted employee as an orphan row whose panels query its contract.
  const finishEmployeeDeletion = useCallback((employeeId: string) => {
    setEmployees((current) => current.filter((employee) => employee.id !== employeeId));
    setPagePreviewRuns((current) => current.filter((run) => run.employeeId !== employeeId));
    setRuns((current) => current.filter((run) => run.employeeId !== employeeId));
    setPaymentModalRuns((current) => current.filter((run) => run.employeeId !== employeeId));
    setPaymentCandidates((current) => current.filter((candidate) => candidate.employeeId !== employeeId));
    setEditorTarget((current) => (current?.employee.id === employeeId ? null : current));
    setSettlements((current) => {
      const next = { ...current };
      delete next[employeeId];
      return next;
    });
    setSettlementPreviewByContract((current) =>
      Object.fromEntries(Object.entries(current).filter(([, settlement]) => settlement.employeeId !== employeeId)),
    );
    finishOffboarding();
  }, [finishOffboarding]);

  const handleCreateOrSelectPeriod = async (
    year: number,
    month: number,
    paymentCycle: "MONTHLY" | "BIWEEKLY" = "MONTHLY",
    installmentNumber?: 1 | 2,
  ) => {
    try {
      const existingPeriods = await payrollApi.findPeriods(year, month);
      const existingPeriod = choosePayrollPeriod(existingPeriods, year, month, paymentCycle, installmentNumber);
      if (existingPeriod) {
        setSelectedYear(year);
        setSelectedMonth(month);
        setActiveCycle({ paymentCycle, installmentNumber: paymentCycle === "MONTHLY" ? null : installmentNumber ?? 1 });
        return existingPeriod;
      }

      const newPeriod = await payrollApi.createPeriod({
        year, month, paymentCycle,
        ...(paymentCycle === "BIWEEKLY" ? { installmentNumber } : {}),
      }).catch(async (err) => {
        if (err instanceof AppApiError && err.status === 409) {
          const existingPeriods = await payrollApi.findPeriods(year, month);
          const existing = choosePayrollPeriod(existingPeriods, year, month, paymentCycle, installmentNumber);
          if (existing) return existing;
        }
        throw err;
      });

      if (!newPeriod) return;
      setPeriods((prev) => (
        prev.some((p) => p.id === newPeriod.id)
          ? prev
          : [...prev, newPeriod]
      ));
      setSelectedYear(year);
      setSelectedMonth(month);
      setActiveCycle({ paymentCycle, installmentNumber: paymentCycle === "MONTHLY" ? null : installmentNumber ?? 1 });
      return newPeriod;
    } catch (err) {
      console.error(err);
      const message = payrollErrorMessage(err, "No se pudo crear el periodo seleccionado.");
      toast.error(message);
      setNotice(message);
      window.setTimeout(() => setNotice(null), 3500);
    }
  };

  const handleConfirmAction = async () => {
    if (!confirmAction) return;

    if (confirmAction.type === "visual-payment") {
      setVisualPaidRuns((current) => ({
        ...current,
        [confirmAction.run.id]: confirmAction.paid,
      }));
      toast.success(confirmAction.paid ? "Nomina marcada como pagada." : "Nomina marcada como pendiente.");
      setConfirmAction(null);
      return;
    }

    setConfirmLoading(true);
    try {
      if (confirmAction.type === "complementary-run") {
        const targetPeriodId = confirmAction.periodId ?? selectedPeriodId;
        if (!targetPeriodId) {
          toast.error("Selecciona un periodo.");
          setConfirmAction(null);
          return;
        }
        const run = await payrollApi.createComplementaryRun(
          targetPeriodId,
          confirmAction.employee.id,
          { reason: "Empleado cargado después de liquidar período" },
        );
        setRuns((current) => (
          current.some((item) => item.id === run.id) ? current : [run, ...current]
        ));
        await refreshPayrollData();
        setSelectedRunId(run.id);
        if (batchPaymentOpen) await resolvePaymentModalCycle(activeCycle);
        toast.success("Nómina complementaria generada.");
        setConfirmAction(null);
        return;
      }

    } catch (err) {
      const message = err instanceof AppApiError ? err.message : "No se pudo completar la operacion.";
      toast.error(message);
    } finally {
      setConfirmLoading(false);
    }
  };

  // A missing period is a valid empty state. Loading is determined only by
  // in-flight requests, never by whether data exists.
  const hasLoadedPayrollData = Boolean(
    !periodsLoading &&
    !employeesLoading &&
    !runsLoading &&
    !settlementsLoading &&
    !pagePreviewLoading,
  );
  const hasNoApplicableEmployees = !employeesLoading && employees.length === 0;
  const hasPersistedRuns = runs.some((run) => run.payrollPeriodId === selectedPeriodId);
  const hasPayrollRows = filteredRows.some((row) => Boolean(row.run));
  const periodAlreadyPosted = hasLoadedPayrollData
    && hasPersistedRuns
    && (selectedPeriod?.status === "POSTED" || selectedPeriod?.status === "CLOSED");
  const canLiquidatePayroll = Boolean(
    hasLoadedPayrollData &&
    selectedPeriodId &&
    employees.length > 0 &&
    isPeriodicPayrollEnabled(selectedPeriod) &&
    !periodAlreadyPosted,
  );

  const batchRows = useMemo(() => paymentModalRuns.map((run) => {
    const salaries = (run.payments ?? []).filter((payment) => payment.type === "SALARY_PAYMENT");
    const payment = salaries[0];
    const reason = paymentModalPeriod?.status === "CLOSED"
      ? "Período cerrado"
      : paymentModalPeriod?.status === "POSTED" && salaries.length !== 1
        ? "Pago salarial inconsistente"
        : paymentModalPeriod?.status === "POSTED" && payment?.status === "PAID"
          ? "Pagado"
          : paymentModalPeriod?.status === "POSTED" && payment?.status === "CANCELLED"
            ? "Cancelado"
            : paymentModalPeriod?.status === "POSTED" && payment?.status !== "PENDING"
              ? "No elegible"
              : null;
    return { run, payment, eligible: !reason, reason };
  }), [paymentModalRuns, paymentModalPeriod]);
  const batchEligibleRows = useMemo(() => batchRows.filter((row) => row.eligible), [batchRows]);
  const batchSelectedRows = useMemo(
    () => batchEligibleRows.filter((row) => batchSelectedRunIds.includes(row.run.id)),
    [batchEligibleRows, batchSelectedRunIds],
  );
  const batchSelectedTotal = useMemo(
    () => batchSelectedRows.reduce((total, row) => total + toNumber(row.run.netPay), 0),
    [batchSelectedRows],
  );
  // Only real impediments remain visible; eligible missing runs are generated on load.
  const blockedPaymentCandidates = paymentCandidates.filter((candidate) => !candidate.payrollRunId && candidate.blockedReason);
  const resolvePaymentModalCycle = useCallback(async (cycle: ActivePayrollCycle) => {
    const requestId = ++paymentCycleRequestRef.current;
    batchIdempotencyKeyRef.current = null;
    setActiveCycle(cycle);
    setPaymentModalLoading(true);
    setPaymentModalError(null);
    setPaymentModalPeriod(null);
    setPaymentModalRuns([]);
    setPaymentCandidates([]);
    setBatchSelectedRunIds([]);
    try {
      const load = () => Promise.all([
        payrollApi.findPeriods(selectedYear, selectedMonth),
        payrollApi.listPreparationCandidates({ year: selectedYear, month: selectedMonth, ...cycle }),
      ]);
      let [availablePeriods, result] = await load();
      let target = choosePayrollPeriod(availablePeriods, selectedYear, selectedMonth,
        cycle.paymentCycle, cycle.installmentNumber ?? undefined) ?? null;
      // Calculation only (existing idempotent preparation): never posts or pays.
      if (result.candidates.some((candidate) => !candidate.payrollRunId && candidate.eligible)
        && (!target || target.status === "OPEN" || target.status === "CALCULATED")) {
        await payrollApi.preparePeriod({ year: selectedYear, month: selectedMonth, ...cycle,
          idempotencyKey: createIdempotencyKey("payroll-prepare") });
        [availablePeriods, result] = await load();
        target = choosePayrollPeriod(availablePeriods, selectedYear, selectedMonth,
          cycle.paymentCycle, cycle.installmentNumber ?? undefined) ?? null;
        void refreshPayrollData();
      }
      const loadedRuns = target ? await payrollApi.listRuns(target.id) : [];
      if (requestId !== paymentCycleRequestRef.current) return;
      setPaymentModalPeriod(target);
      setPaymentModalRuns(loadedRuns);
      setPaymentCandidates(result.candidates);
      setBatchSelectedRunIds(loadedRuns.filter((run) => target?.status !== "CLOSED" &&
        (target?.status !== "POSTED" || (run.payments ?? []).some((payment) =>
          payment.type === "SALARY_PAYMENT" && payment.status === "PENDING"))).map((run) => run.id));
    } catch (err) {
      if (requestId !== paymentCycleRequestRef.current) return;
      const message = payrollErrorMessage(err, "No se pudieron cargar los empleados del ciclo.");
      setPaymentModalError(message);
      toast.error(message);
    } finally {
      if (requestId === paymentCycleRequestRef.current) setPaymentModalLoading(false);
    }
  }, [refreshPayrollData, selectedMonth, selectedYear]);

  const openBatchPayment = useCallback(() => {
    setBatchPaymentOpen(true);
    void resolvePaymentModalCycle(MONTHLY_PAYROLL_CYCLE);
  }, [resolvePaymentModalCycle]);

  const submitBatchPayment = useCallback(async () => {
    if (!batchSelectedRows.length || batchSubmittingRef.current) return;
    batchSubmittingRef.current = true;
    setBatchSubmitting(true);
    try {
      if (!paymentModalPeriod) throw new Error("El ciclo todavía no está preparado.");
      if (paymentModalPeriod.status === "CALCULATED") {
        await payrollApi.updatePeriodStatus(paymentModalPeriod.id, "POSTED");
        await refreshPayrollData();
      } else if (paymentModalPeriod.status !== "POSTED") {
        throw new Error("La nómina debe estar preparada antes de registrar el pago.");
      }
      const key = batchIdempotencyKeyRef.current ?? createIdempotencyKey("payroll-payment");
      batchIdempotencyKeyRef.current = key;
      await payrollApi.confirmPayrollPayment({
        year: selectedYear,
        month: selectedMonth,
        paymentCycle: activeCycle.paymentCycle,
        installmentNumber: activeCycle.installmentNumber,
        employeeIds: batchSelectedRows.map((row) => row.run.employeeId),
        paymentMethod: batchPaymentMethod,
        idempotencyKey: key,
      });
      batchIdempotencyKeyRef.current = null;
      setBatchConfirmOpen(false);
      setBatchPaymentOpen(false);
      await refreshPayrollData();
      setBatchSelectedRunIds([]);
      toast.success("Nómina pagada y asientos contables registrados.");
    } catch (err) {
      toast.error(payrollErrorMessage(err, "No se pudo pagar la nómina."));
      const retryKey = batchIdempotencyKeyRef.current;
      await refreshPayrollData();
      await resolvePaymentModalCycle(activeCycle);
      batchIdempotencyKeyRef.current = retryKey;
    } finally {
      batchSubmittingRef.current = false;
      setBatchSubmitting(false);
    }
  }, [activeCycle, batchPaymentMethod, batchSelectedRows, paymentModalPeriod, refreshPayrollData, resolvePaymentModalCycle, selectedMonth, selectedYear]);

  const totalRowsInfo = useMemo(
    () => ({
      visible: filteredRows.length,
      total: employees.length,
    }),
    [filteredRows],
  );

  const isPayrollLoading = !error && !hasLoadedPayrollData;

  useEffect(() => {
    if (!isPayrollLoading && filteredRows.length > 0 && listRef.current) {
      window.requestAnimationFrame(() => {
        if (listRef.current) {
          listRef.current.scrollTop = listRef.current.scrollHeight;
        }
      });
    }
  }, [isPayrollLoading, filteredRows.length]);

  return (
    <PayrollLegalParameterContext.Provider value={legalParameter}>
      <div className="flex h-[100dvh] min-h-0 flex-col overflow-hidden bg-white">
        <div className="shrink-0">
          <AppHeader title="Nómina" showBack hrefBack="/home" rightContent={<HeaderCalendar selectedYear={selectedYear} selectedMonth={selectedMonth} onChange={(year, month) => { setSelectedYear(year); setSelectedMonth(month); }} />} />
        </div>

        <main className="min-h-0 flex-1 overflow-hidden lg:grid lg:grid-cols-[minmax(380px,520px)_minmax(360px,1fr)]">
          <section className="flex flex-col h-full min-h-0 px-4 pt-4 lg:pb-0">
            <div className="mx-auto flex w-full max-w-3xl flex-col min-h-0 h-full">
              <div className="shrink-0">
                {isPayrollLoading ? (
                  <section className="rounded-[28px] bg-white p-5 shadow-sm">
                    <div className="h-5 w-36 rounded-full bg-slate-100" />
                    <div className="mt-6 h-9 w-48 rounded-full bg-slate-100" />
                    <div className="mt-5 grid grid-cols-2 gap-3">
                      <div className="h-20 rounded-2xl bg-slate-100" />
                      <div className="h-20 rounded-2xl bg-slate-100" />
                    </div>
                  </section>
                ) : (
                  <SummaryCard
                    period={summaryPeriod ?? undefined}
                    totalCost={summaryTotals.cost}
                    totalNet={summaryTotals.net}
                    year={selectedYear}
                    month={selectedMonth}
                    hasApplicableEmployees={hasSavedRuns || pagePreviewRuns.length > 0}
                    statusLabel={pagePreviewError ? "Vista previa no disponible" : undefined}
                  />
                )}
                {selectedPeriod && !isPeriodicPayrollEnabled(selectedPeriod) && (
                  <div className="mt-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900">
                    Las nóminas anteriores a agosto de 2026 requieren cálculo por vigencias diarias y todavía no están habilitadas. El histórico permanece disponible para consulta.
                  </div>
                )}

                <div className="mb-3 mt-5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-medium text-slate-900">Planilla de pagos</h2>
                    </div>
                    <button type="button" onClick={openBatchPayment} disabled={!employeeRows.some((row) => row.contract || row.run)} className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#0fb18f] px-3.5 py-1.5 text-[11px] font-semibold text-white transition hover:bg-[#0d987b] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500">
                      <Wallet className="h-3.5 w-3.5" />
                      Pagar nómina
                    </button>
                  </div>
                </div>
              </div>


              {isPayrollLoading && (
                <div className="py-16 text-center text-xs font-medium uppercase tracking-[0.18em] text-slate-400 shrink-0">
                  Cargando nomina...
                </div>
              )}

              {!isPayrollLoading && error && (
                <div className="rounded-3xl bg-white p-5 text-center shadow-sm shrink-0">
                  <AlertCircle className="mx-auto h-7 w-7 text-rose-400" />
                  <p className="mt-2 text-sm font-medium text-slate-800">{error}</p>
                </div>
              )}

              {!isPayrollLoading && !error && pagePreviewError && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 shrink-0">
                  {pagePreviewError}
                </div>
              )}

              {!isPayrollLoading && !error && filteredRows.length === 0 && (
                <div className="rounded-3xl bg-white p-8 text-center shadow-sm shrink-0">
                  <Wallet className="mx-auto h-8 w-8 text-slate-300" />
                  <p className="mt-3 text-sm font-medium text-slate-700">No hay empleados activos</p>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Registra un empleado y un contrato activo para preparar la nómina de {monthNames[selectedMonth - 1].toLowerCase()} de {selectedYear}.
                  </p>
                </div>
              )}

              {!isPayrollLoading && !error && filteredRows.length > 0 && visibleRows.length === 0 &&
                !(employeeFilter === "PENDING" && pendingSettlementRows.length > 0) && (
                <p className="shrink-0 rounded-2xl bg-slate-50 px-4 py-3 text-center text-xs font-medium text-slate-500">
                  No hay empleados en este filtro para {monthNames[selectedMonth - 1].toLowerCase()} de {selectedYear}.
                </p>
              )}

              <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto space-y-2.5 px-1 -mx-1 pb-52 lg:pb-[190px]">
                {!isPayrollLoading &&
                  !error &&
                  visibleRows.map((row) => {
                    if (!row.run) {
                      const archivedContract = row.contract?.isActive === false;
                      return (
                        <EmployeeStandaloneCard
                          key={row.key}
                          employee={row.employee}
                          contract={row.contract}
                          selectedPeriod={selectedPeriod}
                          badge={row.badge}
                          complementaryAvailable={Boolean(
                            row.contract && !archivedContract &&
                            selectedPeriod?.status === "POSTED"
                          )}
                          fallbackReason={
                            archivedContract ? "ARCHIVED_NO_RUN"
                              : pagePreviewLoading ? "PREVIEW_LOADING"
                                : pagePreviewError ? "PREVIEW_ERROR"
                                  : row.contract ? "NOT_APPLICABLE"
                                    : "NO_CONTRACT"
                          }
                          onComplementaryRun={(employee) => setConfirmAction({ type: "complementary-run", employee })}
                          onEmployeeAction={(action) => handleEmployeeAction(action, row.employee, row.contract ?? null)}
                        />
                      );
                    }

                    const run = row.run;
                    const runPeriod = periodsById.get(run.payrollPeriodId ?? "") ?? selectedPeriod;
                    return (
                      <div key={run.employeeId}>
                      <EmployeeCarousel
                        key={run.id}
                        run={run}
                        badge={row.badge}
                        settlement={settlements[run.employeeId] ?? settlementPreviewByContract[run.contractId]}
                        expanded={expandedRunId === run.id}
                        selected={selectedRun?.id === run.id}
                        onSelect={() => setSelectedRunId(run.id)}
                        onToggleExpanded={() => {
                          setSelectedRunId(run.id);
                          setExpandedRunId((current) => (current === run.id ? null : run.id));
                        }}
                        onTogglePayment={togglePayment}
                        selectedPeriod={runPeriod}
                        visualPaid={visualPaidRuns[run.id]}
                        onToggleVisualPaid={handleToggleVisualPayment}
                        contractLiquidated={Boolean(settlements[run.employeeId] && !settlements[run.employeeId].preview)}
                        onEmployeeAction={(action, selectedRun) => {
                          setSelectedRunId(selectedRun.id);
                          handleEmployeeAction(action, selectedRun.employee, selectedRun.contract ?? null, selectedRun);
                        }}
                      />
                      </div>
                    );
                  })}
                {!isPayrollLoading && !error && employeeFilter === "PENDING" && pendingSettlementRows.length > 0 && (
                  <PendingSettlementSection rows={pendingSettlementRows} onEmployeeAction={handleEmployeeAction} />
                )}
                {settlementPreviewError && <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800"><p className="font-medium">Liquidación año vigente</p><p className="mt-1 text-xs">{settlementPreviewError}</p></section>}
              </div>
            </div>
          </section>

          <DetailPanel
            run={!isPayrollLoading ? selectedRun : undefined}
            settlement={!isPayrollLoading && selectedRun ? (settlements[selectedRun.employeeId] ?? settlementPreviewByContract[selectedRun.contractId]) : undefined}
            onTogglePayment={togglePayment}
            selectedPeriod={selectedRunPeriod}
            contractLiquidated={!isPayrollLoading && selectedRun ? Boolean(settlements[selectedRun.employeeId] && !settlements[selectedRun.employeeId].preview) : false}
          />
        </main>

        <PayrollChatActionBar
          searchValue={search}
          onSearchChange={setSearch}
          onCreateEmployee={handleCreateFromChat}
          isOpen={quickSheetMode !== null}
          onClose={() => {
            setQuickSheetMode(null);
            setQuickInitialEmployee(null);
          }}
          filter={employeeFilter}
          filterCounts={isPayrollLoading ? undefined : filterCounts}
          onFilterChange={setEmployeeFilter}
        />

        {notice && (
          <div className="fixed bottom-24 left-1/2 z-[60] flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900 px-4 py-2 text-[11px] font-medium text-white shadow-2xl">
            <Sparkles className="h-3.5 w-3.5 text-[#0fb18f]" />
            {notice}
          </div>
        )}

        <PayrollNewsSheet
          open={newsSheetOpen}
          onClose={() => {
            setNewsSheetOpen(false);
            setNewsRun(null);
            setNewsEmployee(null);
            setNewsContract(null);
          }}
          run={newsRun}
          employee={newsEmployee}
          contract={newsContract}
          selectedPeriod={selectedPeriod}
          onSettlementPreview={handleSettlementPreview}
          onFinished={(periodId) => {
            void periodId;
            void refreshPayrollData();
          }}
        />
        <EmployeePayrollEditorSheet
          open={editorSheetOpen}
          onClose={() => {
            setEditorSheetOpen(false);
            setEditorTarget(null);
          }}
          run={editorTarget?.run}
          employee={editorTarget?.employee}
          contract={editorTarget?.contract}
          arlRisks={arlRisks}
          selectedPeriod={periodsById.get(editorTarget?.run?.payrollPeriodId ?? "") ?? selectedPeriod}
          onChanged={() => {
            void refreshPayrollData();
          }}
          onCreateContract={(employee) => {
            setQuickInitialEmployee(employee);
            setQuickSheetMode("createContractForEmployee");
          }}
        />
        <PayrollQuickEmployeeSheet
          open={quickSheetMode !== null}
          mode={quickSheetMode}
          initialEmployee={quickInitialEmployee}
          employees={employees}
          arlRisks={arlRisks}
          selectedPeriod={selectedPeriod}
          onClose={() => {
            setQuickSheetMode(null);
            setQuickInitialEmployee(null);
          }}
          onChanged={() => {
            void refreshPayrollData();
          }}
        />
        <EmployeeFormSheet
          open={employeeSheetOpen}
          onClose={() => {
            setEmployeeSheetOpen(false);
            setEmployeeToEdit(null);
          }}
          employee={employeeToEdit}
          onChanged={() => { void refreshPayrollData(); }}
        />

        {offboarding?.step === "choose" && (
          <EmployeeOffboardingSheet
            employee={offboarding.employee}
            contract={offboarding.contract}
            onClose={() => setOffboarding(null)}
            onChoose={(step) => setOffboarding((current) => (current ? { ...current, step } : current))}
          />
        )}
        {offboarding?.step === "terminate" && (
          <ContractTerminationSheet
            key={offboarding.employee.id}
            employee={offboarding.employee}
            contract={offboarding.contract}
            terminationEnabled={payrollContractTerminationEnabled}
            onClose={() => setOffboarding(null)}
            onTerminated={finishOffboarding}
          />
        )}
        {offboarding?.step === "delete" && (
          <DeleteEmployeeRecordSheet
            key={offboarding.employee.id}
            employee={offboarding.employee}
            onClose={() => setOffboarding(null)}
            onDeleted={() => finishEmployeeDeletion(offboarding.employee.id)}
          />
        )}
        {offboarding?.step === "history" && (
          <EmployeeHistorySheet
            key={offboarding.employee.id}
            employee={offboarding.employee}
            onClose={() => setOffboarding(null)}
          />
        )}
        <SheetShell
          open={batchPaymentOpen}
          onClose={() => {
            if (batchSubmitting) return;
            batchIdempotencyKeyRef.current = null;
            setBatchConfirmOpen(false);
            setBatchPaymentOpen(false);
          }}
          title="Pagar nómina"
          subtitle={`${monthNames[selectedMonth - 1]} ${selectedYear} · ${activePayrollCycleLabel(activeCycle)}`}
          footer={paymentModalLoading || paymentModalError ? null : paymentModalRuns.length > 0
              ? <button type="button" onClick={() => setBatchConfirmOpen(true)} disabled={!batchSelectedRows.length || batchSubmitting || !paymentModalPeriod || paymentModalPeriod.status === "CLOSED"} className="flex w-full items-center justify-between rounded-2xl bg-[#0B3F64] px-4 py-3 text-sm font-semibold text-white disabled:bg-slate-200 disabled:text-slate-500"><span>{batchSelectedRows.length} empleado{batchSelectedRows.length === 1 ? "" : "s"} · {money(batchSelectedTotal)}</span><ChevronRight className="h-5 w-5" /></button>
              : null}
        >
          <div className="space-y-4 pt-4">
            <div aria-label="Ciclo de nómina" className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-[10px] font-semibold">
              {([
                { label: "Mensualidad", paymentCycle: "MONTHLY", installmentNumber: null },
                { label: "Primera quincena", paymentCycle: "BIWEEKLY", installmentNumber: 1 },
                { label: "Segunda quincena", paymentCycle: "BIWEEKLY", installmentNumber: 2 },
              ] as const).map((cycle) => {
                const active = activeCycle.paymentCycle === cycle.paymentCycle && activeCycle.installmentNumber === cycle.installmentNumber;
                return <button key={cycle.label} type="button" aria-pressed={active} disabled={paymentModalLoading || batchSubmitting} onClick={() => void resolvePaymentModalCycle({ paymentCycle: cycle.paymentCycle, installmentNumber: cycle.installmentNumber })} className={cn("rounded-lg px-1 py-2 transition disabled:opacity-50", active ? "bg-white text-[#0B3F64] shadow-sm" : "text-slate-500")}>{cycle.label}</button>;
              })}
            </div>
            {paymentModalPeriod?.status === "POSTED" && <p className="rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">Liquidación confirmada. Selecciona los empleados pendientes de pago.</p>}
            {paymentModalLoading && <p className="py-6 text-center text-xs text-slate-500">Cargando empleados…</p>}
            {!paymentModalLoading && !paymentModalError && paymentModalRuns.length === 0 && blockedPaymentCandidates.length === 0 && <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700"><p>No hay empleados aplicables para este ciclo.</p></div>}
            {paymentModalError && <p role="alert" className="text-sm text-rose-700">{paymentModalError}</p>}
            {!paymentModalLoading && blockedPaymentCandidates.map((candidate) => (
              <div key={candidate.employeeId} className="rounded-xl border border-slate-200 p-3 text-sm">
                <p className="font-semibold">{candidate.firstName} {candidate.lastName}</p>
                <p className="mt-1 text-xs text-slate-600">{candidate.blockedReason}</p>
                {candidate.canComplement && paymentModalPeriod && <button type="button" className="mt-2 text-xs font-semibold text-[#0B3F64] underline" onClick={() => {
                  const employee = employees.find((item) => item.id === candidate.employeeId);
                  if (employee) setConfirmAction({ type: "complementary-run", employee, periodId: paymentModalPeriod.id });
                }}>Generar complementaria</button>}
              </div>
            ))}
            {paymentModalRuns.length > 0 && <>
              <div className="flex items-center justify-between text-xs text-slate-600"><span>{batchSelectedRows.length} seleccionados / {batchEligibleRows.length} pagables</span><button type="button" onClick={() => { batchIdempotencyKeyRef.current = null; setBatchSelectedRunIds(batchSelectedRows.length === batchEligibleRows.length ? [] : batchEligibleRows.map((row) => row.run.id)); }} className="font-semibold text-[#0B3F64]">{batchSelectedRows.length === batchEligibleRows.length ? "Limpiar" : "Seleccionar todos"}</button></div>
              <div className="max-h-64 space-y-2 overflow-y-auto">
                {batchRows.map(({ run, eligible, reason }) => (
                  <label
                    key={run.id}
                    className={cn("flex items-start gap-3 rounded-xl border p-3", eligible ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-70")}
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={!eligible}
                      checked={batchSelectedRunIds.includes(run.id)}
                      onChange={() => {
                        batchIdempotencyKeyRef.current = null;
                        setBatchSelectedRunIds((current) => current.includes(run.id) ? current.filter((id) => id !== run.id) : [...current, run.id]);
                      }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{employeeName(run.employee)}</p>
                      <p className="truncate text-xs text-slate-500">{run.employee.documentNumber ?? "Sin documento"} · {employeeRole(run.employee, run.contract)}</p>
                      {reason && <p className="mt-1 text-[11px] text-amber-700">{reason}</p>}
                      <div className="mt-2">
                        <PayrollDeductionsBreakdown run={run} showNetPay compact />
                      </div>
                    </div>
                  </label>
                ))}
              </div>
              <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700">Total seleccionado: <strong>{money(batchSelectedTotal)}</strong></div>
              <label className="block text-xs font-semibold text-slate-600">Método de pago<select value={batchPaymentMethod} onChange={(event) => { batchIdempotencyKeyRef.current = null; setBatchPaymentMethod(event.target.value as "CASH" | "BANK_TRANSFER"); }} className="mt-1 w-full rounded-xl border p-3 text-sm"><option value="BANK_TRANSFER">Transferencia bancaria</option><option value="CASH">Efectivo</option></select></label>
            </>}
          </div>
        </SheetShell>
        <PayrollConfirmDialog
          open={batchConfirmOpen}
          title="Confirmar pago de nómina"
          description={`Se pagará a ${batchSelectedRows.length} empleado${batchSelectedRows.length === 1 ? "" : "s"} por ${money(batchSelectedTotal)} mediante ${batchPaymentMethod === "CASH" ? "efectivo" : "transferencia bancaria"}.${paymentModalPeriod?.status === "CALCULATED" ? " La liquidación de este período será confirmada antes de registrar el pago." : ""}`}
          confirmLabel="Confirmar pago"
          intent="payroll"
          loading={batchSubmitting}
          onConfirm={submitBatchPayment}
          onCancel={() => !batchSubmitting && setBatchConfirmOpen(false)}
        />
        <SheetShell
          open={Boolean(paymentSheet)}
          onClose={() => setPaymentSheet(null)}
          title="Registrar pago"
          subtitle={paymentSheet ? `${employeeName(paymentSheet.run.employee)} · ${selectedPeriod?.paymentCycle === "BIWEEKLY" ? `${selectedPeriod.installmentNumber === 1 ? "Primera" : "Segunda"} quincena` : "Mensual"}` : ""}
          footer={<div className="flex w-full gap-3"><button onClick={() => setPaymentSheet(null)} className="flex-1 rounded-xl bg-slate-100 px-4 py-3 text-sm font-semibold text-slate-700">Cancelar</button><button onClick={submitPayrollPayment} className="flex-1 rounded-xl bg-[#0fb18f] px-4 py-3 text-sm font-semibold text-white">Confirmar pago</button></div>}
        >
          {paymentSheet && <div className="space-y-4 pt-4">
            <div className="rounded-xl bg-slate-50 p-3 text-sm text-slate-700">Monto neto: <strong>{money(paymentSheet.run.netPay)}</strong></div>
            <label className="block text-xs font-semibold text-slate-600">Método de pago<select value={paymentSheet.paymentMethod} onChange={(event) => setPaymentSheet({ ...paymentSheet, paymentMethod: event.target.value as "CASH" | "BANK_TRANSFER" | "OTHER" })} className="mt-1 w-full rounded-xl border p-3 text-sm"><option value="BANK_TRANSFER">Transferencia bancaria</option><option value="CASH">Efectivo</option><option value="OTHER">Otro</option></select></label>
            <label className="block text-xs font-semibold text-slate-600">Fecha efectiva de pago<input type="date" value={paymentSheet.paidAt} onChange={(event) => setPaymentSheet({ ...paymentSheet, paidAt: event.target.value })} className="mt-1 w-full rounded-xl border p-3 text-sm" /></label>
            <label className="block text-xs font-semibold text-slate-600">Observación<textarea value={paymentSheet.notes} onChange={(event) => setPaymentSheet({ ...paymentSheet, notes: event.target.value })} className="mt-1 w-full rounded-xl border p-3 text-sm" /></label>
          </div>}
        </SheetShell>
        <PayrollConfirmDialog
          open={Boolean(confirmAction)}
          title={
            confirmAction?.type === "visual-payment"
              ? (confirmAction.paid ? "Marcar esta nomina como pagada?" : "Marcar esta nomina como pendiente?")
              : confirmAction?.type === "complementary-run"
                  ? "¿Generar nómina complementaria?"
                  : "Pagar este contrato?"
          }
          description={
            confirmAction?.type === "visual-payment"
              ? (confirmAction.paid
                ? "Esta accion solo cambia el estado visual de pago. No crea asientos ni pagos de prestaciones."
                : "Esta accion solo devuelve el estado visual a pendiente. No modifica contabilidad.")
              : confirmAction?.type === "complementary-run"
                  ? "Se generará una liquidación adicional solo para este empleado y se registrará un asiento contable independiente. No se modificará la nómina original del período."
                  : "Esta accion registrara la liquidacion del contrato y generara los asientos contables correspondientes. La estimacion contempla unicamente prestaciones causadas desde el ultimo corte anual."
          }
          confirmLabel={
            confirmAction?.type === "visual-payment"
              ? (confirmAction.paid ? "Marcar pagada" : "Marcar pendiente")
              : confirmAction?.type === "complementary-run"
                  ? "Confirmar"
                  : "Confirmar liquidacion"
          }
          intent={
            confirmAction?.type === "visual-payment"
              ? "visual"
              : confirmAction?.type === "complementary-run"
                  ? "payroll"
                  : "settlement"
          }
          loading={confirmLoading}
          onConfirm={handleConfirmAction}
          onCancel={() => !confirmLoading && setConfirmAction(null)}
        />
      </div>
    </PayrollLegalParameterContext.Provider>
  );
}

type PayrollPreviewTotals = { netPay: MoneyLike; realEmployerCost: MoneyLike };

function normalizePayrollPreviewResponse(response: unknown): { runs: PayrollRun[]; totals: PayrollPreviewTotals } {
  const envelope = response as { data?: unknown } | null;
  const body = (envelope?.data ?? response ?? {}) as Record<string, unknown>;
  const rawRuns = Array.isArray(body.runs)
    ? body.runs
    : Array.isArray(body.employees)
      ? body.employees
      : Array.isArray(body.results)
        ? body.results
        : [];
  const runs = rawRuns.flatMap((item) => {
    const run = item as PayrollRun;
    const employeeId = run.employeeId ?? run.employee?.id;
    const contractId = run.contractId ?? run.contract?.id;
    if (!employeeId) return [];
    return [{
      ...run,
      id: run.id || `preview:${employeeId}:${contractId ?? "no-contract"}`,
      employeeId,
      contractId: contractId ?? null,
      preview: true,
    } as PayrollRun];
  });
  const rawTotals = ((body.totals ?? body.summary ?? {}) as Record<string, MoneyLike>);
  return {
    runs,
    totals: {
      netPay: rawTotals.netPay ?? rawTotals.totalNetPay ?? runs.reduce((sum, run) => sum + toNumber(run.netPay), 0),
      realEmployerCost: rawTotals.realEmployerCost ?? rawTotals.totalRealEmployerCost ?? runs.reduce((sum, run) => sum + toNumber(run.realEmployerCost), 0),
    },
  };
}
