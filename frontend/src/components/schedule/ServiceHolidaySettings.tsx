"use client";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import toast from "react-hot-toast";
import { ChevronLeft, ChevronRight, Flag, Info, Pencil, Star } from "lucide-react";
import {
  POLICY_HINT, affectedReservationsOf, businessToday, businessYear, cardToggleTarget, formatDateKey, holidayApi, holidayCardStatus,
  holidayErrorMessage, sameConfig, windowsError, windowsText,
  type AffectedReservations, type DayWindow, type Holiday, type HolidayConfig, type ItemHolidaySettings, type ScheduleException,
} from "@/src/lib/holidays";
import { AffectedReservationsNotice, DayWindowsEditor, HolidayPolicySelector } from "./HolidayControls";

type Mode = "inherit" | "custom";
/** A card tap waiting to be saved: a new service exception, or the removal of a saved one. */
type ExceptionDraft = { closed: boolean; windows: DayWindow[] } | { removeId: string };
/** Lets the item form save the holiday draft of a service it has just created. */
export type HolidayBridge = { pending: () => boolean; invalid: () => string | null; commit: (itemId: string) => Promise<string | null> };

const CONFLICT = "No se puede aplicar este cambio porque afecta reservas existentes.";
const UPCOMING = 10;

/**
 * F1.7-B holiday rules of one service, also before it exists (itemId null): the draft then starts
 * from the business configuration and is saved by the item form right after creating the service.
 * Saved through PUT /schedule/items/:id/holiday-settings and the exception endpoints, never in the
 * item PATCH (separate endpoints, not one transaction); switching views never saves anything.
 */
export function useServiceHolidays(enabled: boolean, itemId: string | null, opts: { onDirtyChange?: (dirty: boolean) => void; bridge?: MutableRefObject<HolidayBridge | null> } = {}) {
  const { onDirtyChange, bridge } = opts;
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading");
  const [saved, setSaved] = useState<ItemHolidaySettings | null>(null);
  const [mode, setMode] = useState<Mode>("inherit");
  const [custom, setCustom] = useState<HolidayConfig>({ policy: "NORMAL", windows: [] });
  const [exDraft, setExDraft] = useState<Record<string, ExceptionDraft>>({});
  const [saving, setSaving] = useState(false);
  const [affected, setAffected] = useState<AffectedReservations | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [exceptions, setExceptions] = useState<ScheduleException[] | null>(null);
  const [upcoming, setUpcoming] = useState<Holiday[] | null | "error">(null);
  const inFlight = useRef(false);
  const loadSeq = useRef(0);
  // While the item form saves a just-created service, a reload must not wipe the draft being saved.
  const keepDraft = useRef(false);

  const adopt = useCallback((s: ItemHolidaySettings) => {
    setSaved(s);
    if (keepDraft.current) return;
    setMode(s.policy ? "custom" : "inherit");
    setCustom(s.policy ? { policy: s.policy, windows: s.windows } : s.inherited);
  }, []);

  const fetchSettings = useCallback(() => {
    if (!enabled) return;
    const seq = ++loadSeq.current;
    // A new service has no settings yet: it starts inheriting the business configuration.
    const request = itemId
      ? holidayApi.item(itemId)
      : holidayApi.business().then((b) => (b?.policy ? { policy: null, windows: [], inherited: b, effective: b } : null));
    // .catch also covers a malformed response.
    return request.then((s) => {
      if (!s?.inherited) throw new Error("Unexpected holiday settings response");
      if (seq === loadSeq.current) { adopt(s); setStatus("ready"); }
    }).catch(() => { if (seq === loadSeq.current) setStatus("error"); });
  }, [enabled, itemId, adopt]);
  // With itemId: the service's own rows plus the business-wide ones. Without: business-wide only.
  const loadExceptions = useCallback(() => {
    if (!enabled) return;
    return holidayApi.exceptions(itemId ? { itemId, from: businessToday() } : { from: businessToday() })
      .then((list) => setExceptions(Array.isArray(list) ? list.filter((e) => e.itemId === null || (!!itemId && e.itemId === itemId)) : []))
      .catch(() => setExceptions([]));
  }, [enabled, itemId]);
  const loadUpcoming = useCallback(() => {
    if (!enabled) return;
    const year = businessYear(), today = businessToday();
    return Promise.all([holidayApi.holidays(year), holidayApi.holidays(year + 1)])
      .then(([a, b]) => setUpcoming([...a.holidays, ...b.holidays].filter((h) => h.date >= today).slice(0, UPCOMING)))
      .catch(() => setUpcoming("error"));
  }, [enabled]);
  useEffect(() => { void fetchSettings(); void loadExceptions(); }, [fetchSettings, loadExceptions]);
  useEffect(() => { void loadUpcoming(); }, [loadUpcoming]);

  const savedMode: Mode = saved?.policy ? "custom" : "inherit";
  const savedCustom = saved?.policy ? { policy: saved.policy, windows: saved.windows } : null;
  const settingsDirty = !!saved && (mode !== savedMode || (mode === "custom" && !sameConfig(custom, savedCustom)));
  const dirty = settingsDirty || Object.keys(exDraft).length > 0;
  const invalid = settingsDirty && mode === "custom" && custom.policy === "SPECIAL" ? windowsError(custom.windows) : null;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  /** What the form shows: the service's own draft, or the business configuration while inheriting. */
  const effective: HolidayConfig | null = saved ? (mode === "custom" ? custom : saved.inherited) : null;

  const clearErrors = () => { setAffected(null); setSaveError(null); };
  /**
   * An explicit change personalizes the service; one that ends equal to the inherited configuration
   * of a service that inherits keeps it inheriting, so opening or undoing never pins a copy.
   */
  const apply = (next: HolidayConfig) => {
    setCustom(next);
    setMode(saved && !saved.policy && sameConfig(next, saved.inherited) ? "inherit" : "custom");
    clearErrors();
  };

  const savedException = (date: string) => exceptions?.find((e) => e.date === date && !!itemId && e.itemId === itemId) ?? null;
  /** The service exception the date has in the draft (saved, new, or none if marked for removal). */
  const serviceException = (date: string): ScheduleException | null => {
    const d = exDraft[date];
    if (!d) return savedException(date);
    if ("removeId" in d) return null;
    return { id: "", itemId, date, closed: d.closed, windows: d.windows, reason: null };
  };
  const businessException = (date: string) => exceptions?.find((e) => e.date === date && e.itemId === null) ?? null;
  /** Card tap: undo the pending change, remove the saved exception, or create the opposite one. */
  const toggleDate = (date: string, habitualOpen: boolean | null, openWindows: DayWindow[] | null): boolean => {
    const existing = savedException(date);
    const target = exDraft[date] || existing ? null : cardToggleTarget(habitualOpen, openWindows);
    if (!exDraft[date] && !existing && !target) return false;
    setExDraft((all) => {
      const { [date]: pending, ...rest } = all;
      if (pending) return rest;
      return { ...all, [date]: existing ? { removeId: existing.id } : target! };
    });
    clearErrors();
    return true;
  };

  /** Settings first, then each exception; what is saved leaves the draft, the rest stays. */
  const persist = async (id: string): Promise<string | null> => {
    if (invalid) { setSaveError(invalid); return invalid; }
    clearErrors();
    try {
      if (settingsDirty) {
        const s = await holidayApi.saveItem(id, mode === "custom" ? custom : null);
        keepDraft.current = false;
        adopt(s);
      }
      for (const [date, d] of Object.entries(exDraft)) {
        if ("removeId" in d) await holidayApi.deleteException(d.removeId);
        else await holidayApi.createException({ itemId: id, date, closed: d.closed, windows: d.windows });
        setExDraft((all) => { const { [date]: _done, ...rest } = all; void _done; return rest; });
      }
      return null;
    } catch (error) {
      const conflict = affectedReservationsOf(error);
      if (conflict) { setAffected(conflict); return CONFLICT; }
      const message = holidayErrorMessage(error, "No pudimos guardar los festivos. Intentá de nuevo.");
      setSaveError(message);
      return message;
    } finally {
      void loadExceptions();
    }
  };
  const save = async () => {
    if (!itemId || !dirty || invalid || inFlight.current) return;
    inFlight.current = true; setSaving(true);
    const error = await persist(itemId);
    if (error) toast.error(error, { id: error === CONFLICT ? "holiday-conflict" : "holiday-save-error" });
    else toast.success("Festivos del servicio guardados");
    inFlight.current = false; setSaving(false);
  };

  // Refreshed after every render so the form always commits the latest draft.
  useEffect(() => {
    if (!bridge) return;
    bridge.current = enabled ? {
      pending: () => dirty,
      invalid: () => invalid,
      commit: async (id) => {
        if (inFlight.current) return "Los festivos ya se están guardando.";
        inFlight.current = true; setSaving(true);
        keepDraft.current = true; ++loadSeq.current;
        const error = await persist(id);
        inFlight.current = false; setSaving(false);
        return error;
      },
    } : null;
  });

  return {
    itemId, status, saved, mode, custom, effective, dirty, invalid, saving, affected, saveError, exceptions, upcoming, exDraft,
    serviceException, businessException, toggleDate,
    choosePolicy: (policy: HolidayConfig["policy"]) => { if (effective && policy !== effective.policy) apply({ ...(effective ?? custom), policy }); },
    setWindows: (windows: DayWindow[]) => { if (effective) apply({ ...effective, windows }); },
    discard: () => { keepDraft.current = false; if (saved) adopt(saved); setExDraft({}); clearErrors(); },
    closeNotice: () => setAffected(null),
    save,
    reload: () => { setStatus("loading"); void fetchSettings(); },
    reloadUpcoming: () => { setUpcoming(null); void loadUpcoming(); },
  };
}
export type ServiceHolidays = ReturnType<typeof useServiceHolidays>;

function SaveBar({ h }: { h: ServiceHolidays }) {
  // New service: the draft is saved right after creating it (failures go to the global notices).
  if (!h.itemId) return null;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p aria-live="polite" className={`mr-auto min-w-[10rem] flex-1 text-[11px] ${h.dirty ? "font-semibold text-amber-700" : "text-slate-500"}`}>
        {h.saving ? "Guardando…" : h.dirty ? "Cambios de festivos sin guardar" : "Sin cambios"}
      </p>
      {h.dirty && (
        <button type="button" disabled={h.saving} onClick={h.discard}
          className="min-h-11 rounded-xl px-3 text-xs font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50">Descartar</button>
      )}
      <button type="button" disabled={!h.dirty || !!h.invalid || h.saving} onClick={() => void h.save()}
        className="min-h-11 rounded-xl bg-[#0B3F64] px-4 text-xs font-semibold text-white transition active:scale-95 disabled:opacity-40">
        {h.saving ? "Guardando…" : "Guardar festivos"}
      </button>
    </div>
  );
}

function Notices({ h }: { h: ServiceHolidays }) {
  return <>
    {h.affected && <AffectedReservationsNotice affected={h.affected} onClose={h.closeNotice} />}
    {h.saveError && !h.affected && <p role="alert" className="rounded-xl bg-red-50 p-2.5 text-xs text-red-700">{h.saveError}</p>}
  </>;
}

/**
 * Special holiday schedule inside «Horario de atención»: with an own schedule it takes the place of
 * the selected day under the seven day chips (which stay visible). One set of windows for every
 * holiday, as the backend stores it.
 */
export function HolidayScheduleEditor({ h, onBack }: { h: ServiceHolidays; onBack: () => void }) {
  const titleRef = useRef<HTMLDivElement>(null);
  useEffect(() => { titleRef.current?.scrollIntoView?.({ block: "center" }); titleRef.current?.focus(); }, []);
  return (
    <div className="space-y-3" role="group" aria-labelledby="holiday-editor-title">
      <div ref={titleRef} id="holiday-editor-title" tabIndex={-1}
        className="flex min-h-[54px] items-center justify-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm font-semibold uppercase tracking-wide text-amber-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500">
        <Star size={14} aria-hidden="true" fill="currentColor" />Horario de festivos
      </div>
      <DayWindowsEditor label="Franjas de festivos" windows={h.effective?.windows ?? []} disabled={h.saving} onChange={h.setWindows} />
      <Notices h={h} />
      <SaveBar h={h} />
      <button type="button" onClick={onBack}
        className="flex min-h-11 w-full items-center justify-center gap-1 rounded-xl text-[10px] font-medium uppercase tracking-widest text-[#0B3F64] transition hover:bg-[#0B3F64]/5 focus-visible:outline-2 focus-visible:outline-[#0B3F64]">
        <ChevronLeft size={15} aria-hidden="true" />Volver al horario semanal
      </button>
    </div>
  );
}

/**
 * «Festivos» block of the service form, below the weekly availability: policy, special schedule
 * entry point, and the upcoming holidays, whose cards toggle a service exception in the draft.
 */
export function ServiceHolidaySection({ h, shared, weekdayWindows, onEditSpecial, editing }: {
  h: ServiceHolidays; shared?: boolean; editing: boolean;
  /** Weekly windows of a date in the form, or null when not known here (shared schedule). */
  weekdayWindows: (dateKey: string) => DayWindow[] | null;
  onEditSpecial: () => void;
}) {
  // «Calendario Colombia» is a read-only view inside this section: no route change, so the draft stays.
  const [calendar, setCalendar] = useState(false);
  const calendarRef = useRef<HTMLButtonElement>(null);
  const wasCalendar = useRef(false);
  // Back from the calendar: focus returns to «Calendario Colombia».
  useEffect(() => { if (wasCalendar.current && !calendar) calendarRef.current?.focus(); wasCalendar.current = calendar; }, [calendar]);
  const [cantOpen, setCantOpen] = useState<string | null>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(editing);
  // Back from the holiday schedule: focus returns to the button that opened it, unless the user
  // already moved it (e.g. to a day chip).
  useEffect(() => {
    const lost = !document.activeElement || document.activeElement === document.body;
    if (wasEditing.current && !editing && lost) editRef.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  const policy = h.effective?.policy ?? "NORMAL";
  const weekdayOpen = (date: string) => { const w = weekdayWindows(date); return w === null ? null : w.length > 0; };

  return (
    <section aria-labelledby="service-holidays-title" className="space-y-3 border-t border-neutral-100 pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 id="service-holidays-title" className="text-[10px] font-medium uppercase tracking-widest text-neutral-400">Festivos</h3>
        {!calendar && (
          <button ref={calendarRef} type="button" onClick={() => setCalendar(true)}
            className="flex min-h-9 items-center gap-1 rounded-full px-1 text-[11px] font-semibold text-[#0B3F64] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#0B3F64]">
            <Flag size={13} aria-hidden="true" />Calendario Colombia
          </button>
        )}
      </div>
      {calendar ? (
        <HolidayCalendar onBack={() => setCalendar(false)} />
      ) : h.status === "loading" ? (
        <p role="status" className="text-xs text-slate-500">Cargando festivos…</p>
      ) : h.status === "error" || !h.effective ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl bg-red-50 p-3 text-xs text-red-700">
          No pudimos cargar los festivos.
          <button type="button" onClick={h.reload} className="min-h-9 shrink-0 rounded-full px-3 font-semibold text-[#0B3F64] hover:bg-white">Reintentar</button>
        </div>
      ) : (
        <>
          <div className="space-y-1.5">
            <HolidayPolicySelector value={policy} disabled={h.saving} onChange={h.choosePolicy} />
            <p className="text-[11px] leading-snug text-slate-500">{POLICY_HINT[policy]}</p>
          </div>
          {policy === "SPECIAL" && (
            <div className="space-y-2">
              <button ref={editRef} type="button" disabled={h.saving} aria-pressed={editing} onClick={onEditSpecial}
                className="flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3 text-[11px] font-semibold text-amber-800 transition hover:bg-amber-100 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-500 disabled:opacity-50">
                <Pencil size={13} aria-hidden="true" />Editar horario de festivos
              </button>
              {!editing && <p className="text-[11px] text-slate-500">{h.effective.windows.length ? windowsText(h.effective.windows) : "Sin franjas todavía."}</p>}
              {h.invalid && !editing && <p role="alert" className="text-[11px] font-semibold text-red-600">{h.invalid}</p>}
            </div>
          )}
          {shared && <p className="text-[11px] text-slate-500">Comparte disponibilidad con otros servicios, pero sus festivos son propios.</p>}
          {!editing && <><Notices h={h} /><SaveBar h={h} /></>}

          <div className="flex flex-wrap items-baseline justify-between gap-x-2 pt-1">
            <h4 id="upcoming-holidays-title" className="whitespace-nowrap text-[10px] font-medium uppercase tracking-widest text-neutral-400">Próximos festivos</h4>
            <span className="whitespace-nowrap text-[10px] text-neutral-400">Toca para una excepción · desliza</span>
          </div>
          {h.upcoming === "error" ? (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl bg-red-50 p-3 text-xs text-red-700">
              No pudimos cargar los próximos festivos.
              <button type="button" onClick={h.reloadUpcoming} className="min-h-9 shrink-0 rounded-full px-3 font-semibold text-[#0B3F64] hover:bg-white">Reintentar</button>
            </div>
          ) : !h.upcoming || !h.exceptions ? <p role="status" className="text-xs text-slate-500">Cargando próximos festivos…</p> : (
            <ul aria-labelledby="upcoming-holidays-title" className="-mx-1 flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain px-1 pb-1 [scrollbar-width:none]">
              {h.upcoming.map((holiday) => {
                const date = holiday.date;
                const service = h.serviceException(date);
                const business = h.businessException(date);
                const habitual = holidayCardStatus(h.effective!, { business }, weekdayOpen(date));
                const st = service ? holidayCardStatus(h.effective!, { service }, null) : habitual;
                const pending = !!h.exDraft[date];
                const dot = st.open === true ? "bg-emerald-500" : st.open === false ? "bg-red-500" : "bg-slate-300";
                const month = formatDateKey(date, { month: "short" }).replace(".", "");
                const weekday = formatDateKey(date, { weekday: "short" }).replace(".", "");
                const owner = st.exception === "service" ? " de este servicio" : st.exception === "business" ? " de todo el negocio" : "";
                const action = service ? "Tocar para volver al horario habitual"
                  : pending ? "Tocar para restaurar la excepción guardada"
                  : habitual.open === false ? "Tocar para abrir este día" : "Tocar para cerrar este día";
                const tap = () => {
                  const openWindows = policy === "SPECIAL" && h.effective!.windows.length ? h.effective!.windows : weekdayWindows(date);
                  setCantOpen(h.toggleDate(date, habitual.open, openWindows) ? null : date);
                };
                return (
                  <li key={date} className="shrink-0 snap-start">
                    <button type="button" onClick={tap} disabled={h.saving} aria-pressed={!!service}
                      aria-label={`${holiday.name}, ${formatDateKey(date)}: ${st.label}${owner}${pending ? ", sin guardar" : ""}. ${action}`}
                      className={`flex h-full w-32 flex-col gap-1 rounded-2xl border bg-white p-3 text-left shadow-sm transition active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B3F64] disabled:opacity-60 ${st.exception ? "border-amber-200" : "border-neutral-100"} ${pending ? "border-dashed border-amber-400" : ""}`}>
                      <span className="flex items-baseline gap-1 leading-none">
                        <span className="text-2xl font-bold text-slate-900">{Number(date.slice(8))}</span>
                        <span className="text-[10px] font-semibold uppercase text-slate-600">{month}</span>
                        <span className="text-[10px] capitalize text-slate-400">· {weekday}</span>
                      </span>
                      <span className="line-clamp-2 text-xs font-semibold leading-snug text-slate-800">{holiday.name}</span>
                      <span className="mt-auto flex items-center gap-1 text-[10px] font-medium text-slate-600">
                        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />{st.label}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {cantOpen && (
            <p role="status" className="flex items-start gap-1.5 rounded-xl bg-sky-50 px-2.5 py-2 text-[11px] leading-snug text-slate-600">
              <Info size={13} aria-hidden="true" className="mt-px shrink-0 text-sky-700" />
              Para atender este día, configurá su horario semanal o un horario especial de festivos.
            </p>
          )}
        </>
      )}

    </section>
  );
}

/** Read-only national holidays of a year (API names), with year navigation and a way back to the form. */
function HolidayCalendar({ onBack }: { onBack: () => void }) {
  const [year, setYear] = useState(businessYear);
  const [years, setYears] = useState<Record<number, Holiday[] | "error">>({});
  const titleRef = useRef<HTMLHeadingElement>(null);
  const load = useCallback((y: number) => holidayApi.holidays(y)
    .then((r) => setYears((m) => ({ ...m, [y]: r.holidays })))
    .catch(() => setYears((m) => ({ ...m, [y]: "error" }))), []);
  useEffect(() => { void load(businessYear()); titleRef.current?.focus(); }, [load]);
  const go = (y: number) => {
    setYear(y);
    if (Array.isArray(years[y])) return;
    setYears((m) => { const { [y]: _old, ...rest } = m; void _old; return rest; });
    void load(y);
  };
  const list = years[year];
  const today = businessToday();
  const nav = "grid size-9 place-items-center rounded-full text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[#0B3F64]";
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 ref={titleRef} tabIndex={-1} className="text-sm font-semibold text-slate-900 focus-visible:outline-none">Festivos de Colombia</h4>
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => go(year - 1)} aria-label="Año anterior" className={nav}><ChevronLeft size={18} aria-hidden="true" /></button>
          <span aria-live="polite" className="w-12 text-center text-sm font-semibold tabular-nums text-slate-800">{year}</span>
          <button type="button" onClick={() => go(year + 1)} aria-label="Año siguiente" className={nav}><ChevronRight size={18} aria-hidden="true" /></button>
        </div>
      </div>
      {list === "error" ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl bg-red-50 p-3 text-xs text-red-700">
          No pudimos cargar los festivos de {year}.
          <button type="button" onClick={() => go(year)} className="min-h-9 shrink-0 rounded-full px-3 font-semibold text-[#0B3F64] hover:bg-white">Reintentar</button>
        </div>
      ) : !list ? <p role="status" className="text-xs text-slate-500">Cargando festivos…</p>
        : list.length === 0 ? <p className="text-xs text-slate-500">No hay festivos para {year}.</p> : (
          <ul aria-label={`Festivos de ${year}`} className="divide-y divide-slate-100">
            {list.map((h) => (
              <li key={h.date} className={`flex items-center gap-3 py-2 ${h.date < today ? "opacity-60" : ""}`}>
                <div className="w-12 shrink-0 rounded-xl bg-[#E6EFF5] py-1 text-center text-[#0B3F64]">
                  <span className="block text-[10px] font-semibold uppercase">{formatDateKey(h.date, { month: "short" }).replace(".", "")}</span>
                  <span className="block text-base font-bold leading-tight">{Number(h.date.slice(8))}</span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="break-words text-sm font-semibold text-slate-900">{h.name}</p>
                  <p className="text-[11px] capitalize text-slate-500">{formatDateKey(h.date, { weekday: "long" })}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      <button type="button" onClick={onBack}
        className="flex min-h-11 w-full items-center justify-center gap-1 rounded-xl text-[10px] font-medium uppercase tracking-widest text-[#0B3F64] transition hover:bg-[#0B3F64]/5 focus-visible:outline-2 focus-visible:outline-[#0B3F64]">
        <ChevronLeft size={15} aria-hidden="true" />Volver al formulario
      </button>
    </div>
  );
}
