"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";

import { formatLocalDateKey } from "@/src/lib/datetime";
import { cn } from "@/src/lib/utils";

const WEEKDAYS = ["D", "L", "M", "M", "J", "V", "S"] as const;

const MONTHS_ES = [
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
] as const;

function startOfMonth(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function endOfMonth(d: Date) {
  return new Date(d.getFullYear(), d.getMonth() + 1, 0);
}

function sameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function buildMonthGrid(month: Date) {
  const first = startOfMonth(month);
  const last = endOfMonth(month);
  const firstWeekday = first.getDay();
  const daysInMonth = last.getDate();
  const cells: Array<{ date: Date; inMonth: boolean }> = [];
  const prevMonthLast = endOfMonth(
    new Date(month.getFullYear(), month.getMonth() - 1, 1),
  );
  const prevDays = prevMonthLast.getDate();

  for (let i = 0; i < firstWeekday; i++) {
    const day = prevDays - (firstWeekday - 1 - i);
    cells.push({
      date: new Date(month.getFullYear(), month.getMonth() - 1, day),
      inMonth: false,
    });
  }

  for (let day = 1; day <= daysInMonth; day++) {
    cells.push({
      date: new Date(month.getFullYear(), month.getMonth(), day),
      inMonth: true,
    });
  }

  const remaining = 42 - cells.length;
  for (let day = 1; day <= remaining; day++) {
    cells.push({
      date: new Date(month.getFullYear(), month.getMonth() + 1, day),
      inMonth: false,
    });
  }

  return cells;
}

export function formatDayPillLabel(date: Date) {
  const parts = date
    .toLocaleDateString("es-AR", {
      weekday: "short",
      day: "2-digit",
      month: "short",
    })
    .replace(/\.$/, "");

  return parts.replace(/\./g, "").replace(/\s+de\s+/g, " ");
}

export function isSameCalendarDay(a: Date | string, b: Date | string) {
  const parseDate = (val: Date | string): Date => {
    if (val instanceof Date) return val;
    if (typeof val === "string") {
      const cleanStr = val.split("T")[0];
      const parts = cleanStr.split("-");
      if (parts.length === 3) {
        const y = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10) - 1;
        const d = parseInt(parts[2], 10);
        if (!isNaN(y) && !isNaN(m) && !isNaN(d)) {
          return new Date(y, m, d);
        }
      }
    }
    return new Date(val);
  };

  const dateA = parseDate(a);
  const dateB = parseDate(b);

  return (
    dateA.getDate() === dateB.getDate() &&
    dateA.getMonth() === dateB.getMonth() &&
    dateA.getFullYear() === dateB.getFullYear()
  );
}


type Props = {
  /** null = no date yet (optional fields): shows `placeholder` and selects nothing. */
  selectedDate: Date | null;
  placeholder?: string;
  onSelectDate: (date: Date) => void;
  markedDateKeys?: Set<string>;
  todayDate?: Date;
  tone?: "emerald" | "blue";
  id?: string;
  className?: string;
  /** Days before this one are shown disabled and cannot be selected. */
  minDate?: Date;
  formatLabel?: (date: Date) => string;
  showYearNavigation?: boolean;
  /** Scrolls the open popover fully into its scroll container (e.g. above a sheet footer). */
  revealOnOpen?: boolean;
};

function dayStart(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export default function DayPickerCalendar({
  selectedDate,
  onSelectDate,
  markedDateKeys,
  todayDate = new Date(),
  tone = "emerald",
  id = "day-picker-calendar",
  className,
  minDate,
  formatLabel = formatDayPillLabel,
  showYearNavigation = false,
  revealOnOpen = false,
  placeholder = "",
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(selectedDate ?? todayDate));
  const [calendarOpen, setCalendarOpen] = useState(false);
  const minDay = minDate ? dayStart(minDate) : null;
  const isBeforeMin = (d: Date) => Boolean(minDay) && dayStart(d) < minDay!;
  const shiftMonths = (delta: number) =>
    setViewMonth((m) => new Date(m.getFullYear(), m.getMonth() + delta, 1));
  const monthNavDisabled = (delta: number) =>
    Boolean(minDay) && new Date(viewMonth.getFullYear(), viewMonth.getMonth() + delta + 1, 0) < minDay!;

  const monthGrid = useMemo(() => buildMonthGrid(viewMonth), [viewMonth]);
  const monthLabel = useMemo(
    () => `${MONTHS_ES[viewMonth.getMonth()]} ${viewMonth.getFullYear()}`,
    [viewMonth],
  );
  const pillLabel = useMemo(
    () => (selectedDate ? formatLabel(selectedDate) : placeholder),
    [selectedDate, formatLabel, placeholder],
  );

  useEffect(() => {
    if (selectedDate) setViewMonth(startOfMonth(selectedDate));
  }, [selectedDate]);

  useEffect(() => {
    if (calendarOpen && revealOnOpen) {
      document.getElementById(id)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [calendarOpen, revealOnOpen, id]);

  useEffect(() => {
    if (!calendarOpen) return;

    function onDocMouseDown(e: MouseEvent) {
      const el = containerRef.current;
      if (!el) return;
      if (e.target instanceof Node && el.contains(e.target)) return;
      setCalendarOpen(false);
    }

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setCalendarOpen(false);
    }

    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [calendarOpen]);

  function moveSelectedDay(deltaDays: number) {
    if (!selectedDate) return;
    const next = new Date(selectedDate);
    next.setDate(selectedDate.getDate() + deltaDays);
    if (isBeforeMin(next)) return;
    onSelectDate(next);
  }

  function selectDate(d: Date) {
    onSelectDate(d);
    setCalendarOpen(false);
  }

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      <div className="flex h-10 items-center justify-between gap-3 rounded-full bg-slate-100 px-4 shadow-none ring-1 ring-black/5">
        <button
          onClick={() => moveSelectedDay(-1)}
          disabled={!selectedDate || isBeforeMin(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate() - 1))}
          className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 outline-none transition hover:bg-white/60 focus-visible:ring-2 focus-visible:ring-[#0B3F64] active:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
          aria-label="Dia anterior"
          type="button"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <button
          onClick={() => setCalendarOpen((v) => !v)}
          className="flex h-9 flex-1 items-center justify-center gap-2 rounded-full px-2 text-sm text-[#0f172a] outline-none transition hover:bg-white/60 focus-visible:ring-2 focus-visible:ring-[#0B3F64] active:scale-95"
          aria-expanded={calendarOpen}
          aria-controls={id}
          type="button"
        >
          <Calendar className="h-4 w-4 text-[#0B3F64]" style={{ color: "#0B3F64" }} />
          <span className={selectedDate ? "capitalize" : "text-slate-400"}>{pillLabel}</span>
        </button>

        <button
          onClick={() => moveSelectedDay(1)}
          disabled={!selectedDate}
          className="flex h-8 w-8 items-center justify-center rounded-full text-slate-500 outline-none transition hover:bg-white/60 focus-visible:ring-2 focus-visible:ring-[#0B3F64] active:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
          aria-label="Dia siguiente"
          type="button"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {calendarOpen && (
        <div
          id={id}
          className="absolute left-0 right-0 top-full z-30 mt-2 max-h-[min(420px,60vh)] max-w-[calc(100vw-2.5rem)] overflow-y-auto rounded-3xl border border-black/5 bg-white p-4 shadow-[0_16px_40px_rgba(0,0,0,0.10)]"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center">
              {showYearNavigation && (
                <button
                  onClick={() => shiftMonths(-12)}
                  disabled={monthNavDisabled(-12)}
                  className="rounded-full p-2 text-neutral-500 outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-[#0B3F64] disabled:cursor-not-allowed disabled:opacity-30"
                  aria-label="Año anterior"
                  type="button"
                >
                  <ChevronsLeft className="h-5 w-5" />
                </button>
              )}
              <button
                onClick={() => shiftMonths(-1)}
                disabled={monthNavDisabled(-1)}
                className="rounded-full p-2 text-neutral-500 outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-[#0B3F64] disabled:cursor-not-allowed disabled:opacity-30"
                aria-label="Mes anterior"
                type="button"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            </div>

            <div className="text-sm font-semibold text-neutral-900">
              {monthLabel}
            </div>

            <div className="flex items-center">
              <button
                onClick={() => shiftMonths(1)}
                className="rounded-full p-2 text-neutral-500 outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-[#0B3F64]"
                aria-label="Mes siguiente"
                type="button"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
              {showYearNavigation && (
                <button
                  onClick={() => shiftMonths(12)}
                  className="rounded-full p-2 text-neutral-500 outline-none hover:bg-neutral-100 focus-visible:ring-2 focus-visible:ring-[#0B3F64]"
                  aria-label="Año siguiente"
                  type="button"
                >
                  <ChevronsRight className="h-5 w-5" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-7 gap-2 text-center text-xs text-neutral-400">
            {WEEKDAYS.map((w, i) => (
              <div key={`${w}-${i}`}>{w}</div>
            ))}
          </div>

          <div className="mt-3 grid grid-cols-7 gap-2">
            {monthGrid.map(({ date, inMonth }, idx) => {
              const isSelected = Boolean(selectedDate) && sameDay(selectedDate!, date);
              const isToday = sameDay(todayDate, date);
              const key = formatLocalDateKey(date);
              const hasDot = markedDateKeys?.has(key);
              const disabled = isBeforeMin(date);

              return (
                <button
                  key={`${key}-${idx}`}
                  onClick={() => selectDate(date)}
                  disabled={disabled}
                  className={cn(
                    "relative h-10 rounded-full text-sm outline-none focus-visible:ring-2 focus-visible:ring-[#0B3F64]",
                    disabled
                      ? "cursor-not-allowed bg-white text-neutral-300 line-through"
                      : isSelected
                      ? tone === "blue"
                        ? "bg-[#0B3F64] text-white"
                        : "bg-emerald-500 text-white"
                      : inMonth
                        ? cn(
                            "bg-white text-neutral-900",
                            tone === "blue"
                              ? "hover:bg-[#EAF2F8]"
                              : "hover:bg-emerald-50",
                            isToday &&
                              "ring-1 ring-inset ring-[#0B3F64] font-semibold text-[#0B3F64]",
                          )
                        : "bg-white text-neutral-300 hover:bg-neutral-50",
                  )}
                  aria-label={date.toLocaleDateString("es-AR")}
                  aria-current={isToday ? "date" : undefined}
                  type="button"
                >
                  {date.getDate()}
                  {hasDot && !isSelected && (
                    <span
                      className="absolute left-1/2 top-[30px] h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-emerald-500"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
