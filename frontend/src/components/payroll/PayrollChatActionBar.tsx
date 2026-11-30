import { WhatsappComposer } from "@/src/components/shared/WhatsappComposer";
import { cn } from "@/src/lib/utils";

export type PayrollEmployeeFilter = "ALL" | "ACTIVE" | "PENDING" | "SETTLED";

const FILTERS: { value: PayrollEmployeeFilter; label: string }[] = [
  { value: "ALL", label: "Todos" },
  { value: "ACTIVE", label: "Activos" },
  { value: "PENDING", label: "Pendientes" },
  { value: "SETTLED", label: "Liquidados" },
];

type Props = {
  searchValue: string;
  onSearchChange: (value: string) => void;
  onCreateEmployee: () => void;
  isOpen?: boolean;
  onClose?: () => void;
  onSubmit?: () => void;
  isSubmitting?: boolean;
  submitLabel?: string;
  filter?: PayrollEmployeeFilter;
  filterCounts?: Record<PayrollEmployeeFilter, number>;
  onFilterChange?: (filter: PayrollEmployeeFilter) => void;
};

export function PayrollChatActionBar({
  searchValue,
  onSearchChange,
  onCreateEmployee,
  isOpen = false,
  onClose,
  onSubmit,
  isSubmitting = false,
  submitLabel = "Crear empleado",
  filter,
  filterCounts,
  onFilterChange,
}: Props) {
  return (
    <div
      // Hidden (not just covered) while any modal is open, restored when it closes.
      className="fixed inset-x-0 bottom-0 z-[80] px-3 py-3 lg:left-[408px] lg:right-0 [body:has([data-modal-open])_&]:hidden"
      style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto w-full max-w-3xl">
        {/* Composer and filters share one card, as in the Contabilidad composer. */}
        <div className="relative rounded-[24px] border border-slate-200 bg-white shadow-sm">
          <WhatsappComposer
            value={searchValue}
            onChange={onSearchChange}
            leftAction={isOpen && onClose ? onClose : onCreateEmployee}
            onSubmit={isOpen ? onSubmit : undefined}
            isSubmitting={isSubmitting}
            placeholder={isOpen ? `${submitLabel}...` : "Buscar empleado..."}
            leftIconVariant={isOpen ? "x" : "plus"}
            rightIconVariant={isOpen ? "send" : "search"}
            rightButtonVariant="primary"
            plusAriaLabel={isOpen ? "Cancelar" : "Crear empleado"}
            submitAriaLabel={isOpen ? submitLabel : "Buscar empleado"}
            className="rounded-[24px] bg-white p-1"
          />

          {!isOpen && filter && onFilterChange && (
            <div
              role="group"
              aria-label="Filtrar empleados"
              className="flex items-center gap-1 overflow-x-auto px-1.5 pb-2 [scrollbar-width:none] sm:gap-2 sm:pl-12 sm:pr-2 [&::-webkit-scrollbar]:hidden"
            >
              {FILTERS.map(({ value, label }) => {
                const active = filter === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onFilterChange(value)}
                    className={cn(
                      "shrink-0 whitespace-nowrap rounded-full border px-2 py-1.5 text-[11px] font-medium transition sm:px-3 sm:text-xs",
                      active
                        ? "border-[#0B3F64] bg-[#E6EFF5] font-semibold text-[#0B3F64]"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50",
                    )}
                  >
                    {label}
                    {filterCounts && <span className="ml-1 tabular-nums opacity-70">{filterCounts[value]}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
