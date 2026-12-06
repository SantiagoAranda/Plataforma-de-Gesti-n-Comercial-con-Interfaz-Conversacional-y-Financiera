"use client";

import { formatDuration } from "@/src/lib/formatters";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "@/src/lib/api";
import { getBusinessDayKey } from "@/src/lib/businessDate";
import { formatLocalDateKey } from "@/src/lib/datetime";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";
// Retain exact-time entry for future use; manual sales currently use suggested buttons only.
const SHOW_HISTORICAL_EXACT_TIME = false;
const WEEKDAYS = ["D", "L", "M", "M", "J", "V", "S"] as const;
const MONTHS_ES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
] as const;

type Mode = "public" | "private";

type Props = {
  itemId: string;
  businessSlug?: string;
  mode: Mode;
  selectedDate?: string | null;
  selectedStartMinute?: number | null;
  onChange: (value: {
    date: string | null;
    time: string | null;
    startMinute: number | null;
  }) => void;
  className?: string;
  disabled?: boolean;
  durationMin?: number;
  availabilitySaleId?: string;
  manualSale?: boolean;
};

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

function cn(...xs: Array<string | false | null | undefined>) {
  return xs.filter(Boolean).join(" ");
}

function formatMonthParam(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function minutesFromTime(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

function timeFromMinutes(value: number | null | undefined) {
  if (value == null) return null;
  const hour = String(Math.floor(value / 60)).padStart(2, "0");
  const minute = String(value % 60).padStart(2, "0");
  return `${hour}:${minute}`;
}

/** Convierte un string 24h ("14:00") al formato colombiano 12h ("02:00 PM"). */
function formatAMPM(time: string): string {
  const [h, m] = time.split(":").map(Number);
  if (isNaN(h) || isNaN(m)) return time;
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 || 12;
  return `${String(hour12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`;
}

export default function ReservationSlotPicker({
  itemId,
  businessSlug,
  mode,
  selectedDate,
  selectedStartMinute,
  onChange,
  className,
  disabled = false,
  durationMin,
  availabilitySaleId,
  manualSale = false,
}: Props) {
  const historyEnabled = mode === "private" && manualSale && !availabilitySaleId;
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    if (!historyEnabled) return;
    const timer = setInterval(() => setClockNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, [historyEnabled]);
  const todayKey = getBusinessDayKey(new Date(clockNow))!;
  const today = useMemo(() => new Date(), []);
  const isHistoricalTime = (time: string) => !!selectedDate && Date.parse(`${selectedDate}T${time}:00-05:00`) < clockNow;
  const initialDate = selectedDate ? new Date(`${selectedDate}T00:00:00`) : today;
  const [viewMonth, setViewMonth] = useState(() => startOfMonth(initialDate));
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [timeSlots, setTimeSlots] = useState<string[]>([]);
  const [loadingDates, setLoadingDates] = useState(false);
  const [isLoadingDays, setIsLoadingDays] = useState(false);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const selectedTime = timeFromMinutes(selectedStartMinute);
  const grid = useMemo(() => buildMonthGrid(viewMonth), [viewMonth]);
  const availableDateSet = useMemo(() => new Set(availableDates), [availableDates]);
  const monthLabel = useMemo(
    () => `${MONTHS_ES[viewMonth.getMonth()]} ${viewMonth.getFullYear()}`,
    [viewMonth],
  );

  const fetchJson = useCallback(async <T,>(path: string) => {
    if (mode === "private") return api<T>(path);
    const res = await fetch(`${API_URL}${path}`);
    if (!res.ok) throw new Error("Error loading availability");
    return (await res.json()) as T;
  }, [mode]);

  useEffect(() => {
    if (disabled) return;
    if (!itemId) return;
    if (mode === "public" && !businessSlug) return;

    const month = formatMonthParam(viewMonth);
    const path =
      mode === "public"
        ? `/public/${businessSlug}/availability-calendar?itemId=${itemId}&month=${month}`
        : availabilitySaleId
          ? `/sales/${availabilitySaleId}/reservation-availability?month=${month}`
          : `/reservations/availability-calendar?itemId=${itemId}&month=${month}`;

    let alive = true;
    setIsLoadingDays(true);
    setLoadingDates(true);
    fetchJson<string[]>(path)
      .then((data) => {
        if (alive) setAvailableDates(Array.isArray(data) ? data : []);
      })
      .catch(() => {
        if (alive) setAvailableDates([]);
      })
      .finally(() => {
        if (alive) {
          setIsLoadingDays(false);
          setLoadingDates(false);
        }
      });

    return () => {
      alive = false;
    };
  }, [availabilitySaleId, businessSlug, fetchJson, itemId, mode, viewMonth, disabled]);

  useEffect(() => {
    if (disabled) return;
    if (!itemId || !selectedDate) {
      setTimeSlots([]);
      return;
    }
    if (mode === "public" && !businessSlug) return;

    const path = historyEnabled
      ? `/sales/manual-service-times?itemId=${encodeURIComponent(itemId)}&date=${selectedDate}${durationMin ? `&durationMinutes=${durationMin}` : ""}`
      : mode === "public"
        ? `/public/${businessSlug}/availability?itemId=${itemId}&date=${selectedDate}`
        : availabilitySaleId
          ? `/sales/${availabilitySaleId}/reservation-availability?date=${selectedDate}`
          : `/reservations/availability?itemId=${itemId}&date=${selectedDate}`;

    let alive = true;
    setLoadingSlots(true);
    setTimeSlots([]);
    fetchJson<Array<string | { time: string; kind: string }>>(path)
      .then((data) => {
        if (!alive) return;
        const slots = Array.isArray(data) ? data.map(slot => typeof slot === "string" ? slot : slot.time) : [];
        setTimeSlots(slots);
        if (selectedStartMinute != null) {
          const stillValid = slots.some(
            (s) => minutesFromTime(s) === selectedStartMinute,
          );
          const exactHistory = SHOW_HISTORICAL_EXACT_TIME && historyEnabled && Date.parse(`${selectedDate}T${timeFromMinutes(selectedStartMinute)}:00-05:00`) < Date.now();
          if (!stillValid && !exactHistory) {
            onChangeRef.current({ date: selectedDate, time: null, startMinute: null });
          }
        }
      })
      .catch(() => {
        if (alive) setTimeSlots([]);
      })
      .finally(() => {
        if (alive) setLoadingSlots(false);
      });

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availabilitySaleId, businessSlug, fetchJson, itemId, mode, selectedDate, disabled, historyEnabled, durationMin]);

  function formatFriendlyDate(dateStr: string): string {
    const date = new Date(`${dateStr}T00:00:00`);
    if (isNaN(date.getTime())) return dateStr;
    
    const weekdaysEs = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
    const dayName = weekdaysEs[date.getDay()];
    const dayNum = date.getDate();
    const monthName = MONTHS_ES[date.getMonth()];
    const year = date.getFullYear();
    
    return `${dayName}, ${dayNum} de ${monthName} de ${year}`;
  }

  if (disabled) {
    const formattedDate = selectedDate ? formatFriendlyDate(selectedDate) : "Fecha no registrada";
    const timeStr = timeFromMinutes(selectedStartMinute);
    const formattedTime = timeStr ? formatAMPM(timeStr) : "Horario no registrado";

    return (
      <div className={cn("rounded-xl bg-white p-4 border border-emerald-100 shadow-sm space-y-3", className)}>
        <span className="text-xs font-semibold text-emerald-700 block border-b border-emerald-50 pb-2">
          Agenda del servicio
        </span>
        <div className="grid grid-cols-2 gap-y-2 text-xs">
          <span className="text-slate-500 font-medium">Fecha</span>
          <span className="text-slate-800 font-semibold text-right">{formattedDate}</span>
          
          <span className="text-slate-500 font-medium">Horario</span>
          <span className="text-slate-800 font-semibold text-right">{formattedTime}</span>

          {durationMin && (
            <>
              <span className="text-slate-500 font-medium">Duración</span>
              <span className="text-slate-800 font-semibold text-right">{formatDuration(durationMin)}</span>
            </>
          )}
        </div>
      </div>
    );
  }

  function handlePickDate(date: Date, inMonth: boolean) {
    const key = formatLocalDateKey(date);
    if (!inMonth || !(historyEnabled && key <= todayKey) && !availableDateSet.has(key)) return;
    onChangeRef.current({ date: key, time: null, startMinute: null });
  }

  function handlePickTime(time: string) {
    onChangeRef.current({
      date: selectedDate ?? null,
      time,
      startMinute: minutesFromTime(time),
    });
  }

  return (
    <div className={className}>
      <div className="mb-3">
        <div className="text-lg font-medium text-neutral-800">Selecciona una fecha</div>
        <div className="text-xs text-neutral-500">
          {historyEnabled ? "Selecciona fecha y hora de la atención" : "Selecciona día y horario disponible"}
        </div>
      </div>

      <div className="relative rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5 overflow-hidden">
        {/* Spinner visual de carga cubriendo el calendario con glassmorphism */}
        {isLoadingDays && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-white/60 backdrop-blur-[1.5px] rounded-3xl transition-all duration-300">
            <svg
              className="animate-spin h-8 w-8 text-emerald-500 mb-2"
              xmlns="http://www.w3.org/2000/svg"
              fill="none"
              viewBox="0 0 24 24"
            >
              <circle
                className="opacity-25"
                cx="12"
                cy="12"
                r="10"
                stroke="currentColor"
                strokeWidth="4"
              />
              <path
                className="opacity-75"
                fill="currentColor"
                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
              />
            </svg>
            <span className="text-xs font-semibold text-emerald-700">Cargando fechas...</span>
          </div>
        )}

        <div className="flex items-center justify-between">
          <button
            type="button"
            disabled={isLoadingDays || disabled}
            onClick={() =>
              setViewMonth(
                startOfMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1)),
              )
            }
            className="grid h-8 w-8 place-items-center rounded-full hover:bg-black/5 disabled:opacity-30 disabled:cursor-not-allowed"
            aria-label="Mes anterior"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <div className="font-semibold">{monthLabel}</div>

          <button
            type="button"
            disabled={isLoadingDays || disabled}
            onClick={() =>
              setViewMonth(
                startOfMonth(new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1)),
              )
            }
            className="grid h-8 w-8 place-items-center rounded-full hover:bg-black/5 disabled:opacity-30 disabled:cursor-not-allowed"
            aria-label="Mes siguiente"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 grid grid-cols-7 gap-1.5 text-center text-[10px] font-medium text-neutral-400">
          {WEEKDAYS.map((w, i) => (
            <div key={`${w}-${i}`}>{w}</div>
          ))}
        </div>

        <div className="mt-2.5 grid grid-cols-7 gap-1.5">
          {grid.map(({ date, inMonth }, i) => {
            const dateKey = formatLocalDateKey(date);
            const selected = selectedDate && sameDay(new Date(`${selectedDate}T00:00:00`), date);
            const isHistoricalDay = historyEnabled && dateKey <= todayKey;
            const isAvailable = inMonth && (isHistoricalDay || availableDateSet.has(dateKey));

            return (
              <button
                key={`${dateKey}-${i}`}
                type="button"
                disabled={isLoadingDays || !isAvailable || disabled}
                onClick={() => handlePickDate(date, inMonth)}
                className={cn(
                  "h-8 w-8 mx-auto flex items-center justify-center rounded-full text-xs font-semibold transition-all duration-200",
                  selected
                    ? "bg-emerald-500 text-white shadow-sm"
                    : isHistoricalDay && inMonth
                      ? "text-neutral-700 hover:bg-neutral-100"
                    : isAvailable
                      ? "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                      : "text-neutral-300",
                  (isLoadingDays || disabled) && "opacity-50 cursor-not-allowed",
                )}
              >
                {date.getDate()}
              </button>
            );
          })}
        </div>

        {loadingDates && (
          <div className="mt-3 text-center text-xs font-semibold text-black/40">
            Cargando disponibilidad...
          </div>
        )}
      </div>

      <div className="mt-5">
        <div className="text-xs font-semibold text-neutral-400 uppercase tracking-widest">{historyEnabled && selectedDate && selectedDate <= todayKey ? "Horarios de la atención" : "Horarios Disponibles"}</div>

        {SHOW_HISTORICAL_EXACT_TIME && historyEnabled && selectedDate && selectedDate <= todayKey && (
          <label className="mt-3 flex flex-col gap-1 text-xs text-neutral-500">
            Horarios históricos · también podés indicar la hora exacta
            <input aria-label="Hora histórica exacta" type="time" step="60" value={selectedTime ?? ""} disabled={disabled}
              onChange={event => {
                const time = event.target.value;
                if (/^\d{2}:\d{2}$/.test(time) && isHistoricalTime(time)) handlePickTime(time);
              }} className="h-10 rounded-xl border border-neutral-200 bg-white px-3 text-neutral-700" />
            <span>El horario histórico no indica disponibilidad. Se validan bloqueos y otras atenciones al guardar.</span>
          </label>
        )}
        {selectedDate && !loadingSlots && timeSlots.length === 0 && !disabled && (
          <div className="mt-3 text-sm text-black/40">
            {historyEnabled && selectedDate < todayKey
              ? "No hay horarios sugeridos para este día según la configuración actual."
              : "No hay horarios disponibles para este día."}
          </div>
        )}

        {loadingSlots && (
          <div className="mt-3 text-sm text-black/40">Cargando horarios...</div>
        )}

        <div className="mt-3 grid grid-cols-3 gap-2">
          {(() => {
            const slotsToDisplay = (disabled || SHOW_HISTORICAL_EXACT_TIME && historyEnabled && selectedTime && isHistoricalTime(selectedTime)) && selectedTime && !timeSlots.includes(selectedTime)
              ? [selectedTime, ...timeSlots]
              : timeSlots;
            return slotsToDisplay.map((slot) => (
              <button
                key={slot}
                type="button"
                disabled={disabled}
                onClick={() => handlePickTime(slot)}
                className={cn(
                  "h-10 rounded-xl border text-xs font-medium transition-all duration-150",
                  selectedTime === slot
                    ? "bg-emerald-500 text-white border-emerald-500 shadow-sm"
                    : "border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50",
                  historyEnabled && isHistoricalTime(slot) && selectedTime !== slot && "border-dashed text-neutral-500",
                  disabled && selectedTime !== slot && "opacity-40 cursor-not-allowed"
                )}
              >
                {formatAMPM(slot)}
              </button>
            ));
          })()}
        </div>
      </div>
    </div>
  );
}
