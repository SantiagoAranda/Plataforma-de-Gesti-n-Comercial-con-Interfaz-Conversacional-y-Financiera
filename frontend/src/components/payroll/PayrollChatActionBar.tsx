import { Plus, Search, Send } from "lucide-react";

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
  const RightIcon = isOpen ? Send : Search;
  return (
    <div
      // Same floating shell as the Inventario page bar; hidden (not just covered) while any modal is open.
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[80] bg-transparent px-3 py-3 lg:left-[408px] lg:right-0 [body:has([data-modal-open])_&]:hidden"
      style={{ paddingBottom: "calc(12px + env(safe-area-inset-bottom))" }}
    >
      <div className="mx-auto w-full max-w-3xl">
        {/* One container for the search and the filters, as in Inventario. */}
        <div className="pointer-events-auto relative rounded-3xl border border-slate-200 bg-white p-2">
          <form
            className="flex min-w-0 items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (isOpen) onSubmit?.();
            }}
          >
            <button
              type="button"
              onClick={isOpen && onClose ? onClose : onCreateEmployee}
              disabled={isSubmitting}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-slate-100/80 hover:text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#0B3F64]/30 active:scale-95 disabled:pointer-events-none disabled:opacity-50"
              aria-label={isOpen ? "Cancelar" : "Crear empleado"}
            >
              <Plus className={cn("h-5 w-5 transition-transform duration-300 ease-in-out", isOpen ? "rotate-[135deg]" : "rotate-0")} />
            </button>
            <input
              value={searchValue}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={isOpen ? `${submitLabel}...` : "Buscar empleado..."}
              disabled={isSubmitting}
              className="min-w-0 flex-1 border-none bg-transparent text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-0"
            />
            <button
              type="submit"
              disabled={isSubmitting}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#0B3F64] text-white transition hover:bg-[#0B3F64]/90 focus:outline-none focus:ring-2 focus:ring-[#0B3F64]/35 active:scale-95 disabled:pointer-events-none disabled:opacity-50"
              aria-label={isOpen ? submitLabel : "Buscar empleado"}
            >
              <RightIcon className="h-4 w-4" />
            </button>
          </form>

          {!isOpen && filter && onFilterChange && (
            <div
              role="group"
              aria-label="Filtrar empleados"
              className="mt-2 flex items-center gap-1 overflow-x-auto px-1 [scrollbar-width:none] sm:gap-2 sm:pl-12 sm:pr-2 [&::-webkit-scrollbar]:hidden"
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
