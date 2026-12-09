"use client";
import { useEffect, useId, useRef } from "react";
import { Ban, CalendarCheck, Clock, X } from "lucide-react";
import { TimeSelectAMPM } from "@/src/components/mi-negocio/TimeSelectAMPM";
import { minutesToTime, timeToMinutes } from "@/src/lib/itemHelpers";
import { conflictDate } from "@/src/lib/sharedSchedule";
import {
  POLICY_LABEL, RESERVATION_STATUS_LABEL, minuteText, windowsError,
  type AffectedReservations, type DayWindow, type HolidayPolicy,
} from "@/src/lib/holidays";

const POLICIES = [["CLOSED", Ban], ["NORMAL", CalendarCheck], ["SPECIAL", Clock]] as const;

/** «No atiendo | Normal | Especial», same look as «Horario propio | Compartido». Only changes the draft. */
export function HolidayPolicySelector({ value, onChange, disabled }: {
  value: HolidayPolicy; onChange: (p: HolidayPolicy) => void; disabled?: boolean;
}) {
  return (
    <div role="group" aria-label="Atención en festivos" className="@container flex rounded-full bg-slate-100 p-1">
      {POLICIES.map(([policy, Icon]) => (
        <button key={policy} type="button" aria-pressed={value === policy} disabled={disabled} onClick={() => onChange(policy)}
          className={`flex min-h-9 min-w-0 flex-1 items-center justify-center gap-1 rounded-full px-1.5 text-[13px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B3F64] disabled:opacity-50 ${value === policy ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
          {/* Narrow forms (360 px) drop the icons so the three labels are never cut. */}
          <Icon size={14} aria-hidden="true" className="hidden shrink-0 @[20rem]:inline" /><span className="whitespace-nowrap">{POLICY_LABEL[policy]}</span>
        </button>
      ))}
    </div>
  );
}

const nextWindow = (windows: DayWindow[]): DayWindow | null => {
  if (!windows.length) return { startMinute: 540, endMinute: 720 };
  const last = Math.max(...windows.map((w) => w.endMinute));
  const start = last + 60;
  return start + 30 <= 1439 ? { startMinute: start, endMinute: Math.min(start + 180, 1439) } : null;
};

/** Several opening windows for one day (holiday special schedule or a date exception). */
export function DayWindowsEditor({ windows, onChange, label, disabled }: { windows: DayWindow[]; onChange: (w: DayWindow[]) => void; label: string; disabled?: boolean }) {
  const error = windows.length ? windowsError(windows) : null;
  const errorId = useId();
  const next = nextWindow(windows);
  const update = (index: number, patch: Partial<DayWindow>) => onChange(windows.map((w, i) => (i === index ? { ...w, ...patch } : w)));
  return (
    <div className="@container/schedule space-y-2">
      <div role="group" aria-label={label} aria-describedby={error ? errorId : undefined}
        className={`rounded-3xl border p-4 @max-sm/schedule:px-2 space-y-1 transition ${error ? "border-red-200 bg-red-50/30" : "border-neutral-100 bg-white shadow-sm"}`}>
        {windows.length === 0 && <p className="py-2 text-center text-xs text-neutral-500">Sin franjas. Agregá al menos una.</p>}
        {windows.map((w, i) => (
          <div key={i} role="group" aria-label={`Franja ${i + 1}`} className="flex items-center justify-between gap-1.5 py-1.5">
            <div className="flex min-w-0 items-center">
              <TimeSelectAMPM value={minutesToTime(w.startMinute)} onChange={(v) => update(i, { startMinute: timeToMinutes(v) })} />
              <span className="select-none px-0.5 font-semibold text-gray-400" aria-hidden="true">—</span>
              <TimeSelectAMPM value={minutesToTime(w.endMinute)} onChange={(v) => update(i, { endMinute: timeToMinutes(v) })} />
            </div>
            <button type="button" disabled={disabled} onClick={() => onChange(windows.filter((_, j) => j !== i))} aria-label={`Eliminar franja ${i + 1}`}
              className="shrink-0 p-2 text-sm text-gray-400 transition-colors hover:text-red-500 active:scale-90 focus-visible:outline-2 focus-visible:outline-[#0B3F64] @max-sm/schedule:size-9">
              ✕
            </button>
          </div>
        ))}
        {next && (
          <button type="button" disabled={disabled} onClick={() => onChange([...windows, next])}
            className="w-full rounded-xl py-2 text-[10px] font-medium uppercase tracking-widest text-[#0B3F64] transition hover:bg-[#0B3F64]/5 focus-visible:outline-2 focus-visible:outline-[#0B3F64]">
            + Agregar franja
          </button>
        )}
      </div>
      {error && <p id={errorId} role="alert" className="rounded-xl border border-red-200/50 bg-red-50 p-2.5 text-center text-[11px] font-bold text-red-500">{error}</p>}
    </div>
  );
}

/** 409 SCHEDULE_CHANGE_AFFECTS_RESERVATIONS: announced once, focused, nothing was changed. */
export function AffectedReservationsNotice({ affected, onClose }: { affected: AffectedReservations; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => { ref.current?.focus(); }, [affected]);
  const partial = affected.total > affected.reservations.length;
  return (
    <div ref={ref} tabIndex={-1} role="alert" aria-labelledby={titleId}
      className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400">
      <div className="flex items-start justify-between gap-2">
        <p id={titleId} className="font-semibold">No se puede aplicar este cambio porque afecta reservas existentes.</p>
        <button type="button" onClick={onClose} aria-label="Cerrar aviso de reservas afectadas"
          className="-m-1 grid size-9 shrink-0 place-items-center rounded-full text-red-700 hover:bg-white focus-visible:outline-2 focus-visible:outline-red-400">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <p>{affected.total === 1 ? "1 reserva quedaría" : `${affected.total} reservas quedarían`} fuera del horario de atención{partial ? ` (se muestran ${affected.reservations.length})` : ""}:</p>
      <ul className="space-y-1">
        {affected.reservations.map((r) => (
          <li key={r.id} className="break-words">
            <span className="font-semibold">{conflictDate(r.date)}</span> · {r.itemName || "Servicio"} · {minuteText(r.startMinute)}–{minuteText(r.endMinute)} · {RESERVATION_STATUS_LABEL[r.status] ?? r.status}
          </li>
        ))}
      </ul>
      {partial && <p>La lista es parcial: hay {affected.total - affected.reservations.length} reservas más.</p>}
      <p>No se canceló ni movió ninguna reserva y tu borrador se conservó. Reprogramá o cancelá esas reservas y volvé a guardar.</p>
    </div>
  );
}
