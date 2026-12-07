"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Clock, Info, Link2 } from "lucide-react";
import { formatDuration } from "@/src/lib/formatters";
import { formatActiveDaysCompact } from "@/src/lib/availability";
import {
  conflictDate, countWord, groupMatesOf, joinNames, memberInfo, minuteLabel, sharedCandidates, summarizeSharedChange,
  type SharedScheduleProps,
} from "@/src/lib/sharedSchedule";

const PANEL_NOTE = "Los servicios que comparten horario usan la misma agenda. Si un cliente reserva uno, ese espacio se bloquea para los demás. Cada servicio conserva su propia duración y precio.";
const EXPLANATION = "Si un cliente reserva uno de estos servicios, ese horario se bloquea para los demás. Cada servicio conserva su duración y su horario de atención.";

/** «Horario propio | Compartido»: only switches the view, never the draft. */
export function ScheduleModeSelector({ shared }: { shared: SharedScheduleProps }) {
  const options = [["own", "Horario propio", Clock], ["shared", "Compartido", Link2]] as const;
  return (
    <div role="group" aria-label="Tipo de horario" className="flex rounded-full bg-slate-100 p-1">
      {options.map(([mode, label, Icon]) => (
        <button key={mode} type="button" aria-pressed={shared.mode === mode} onClick={() => shared.setMode(mode)}
          className={`flex min-h-9 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B3F64] ${shared.mode === mode ? "bg-white text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
          <Icon size={14} aria-hidden="true" />{label}
        </button>
      ))}
    </div>
  );
}

const names = (ids: string[], shared: SharedScheduleProps) =>
  ids.map((id) => memberInfo(id, shared.items ?? [], shared.knownMembers)?.name ?? "Servicio");

export function SharedSchedulePanel({ shared, selfName }: { shared: SharedScheduleProps; selfName: string }) {
  const items = shared.items ?? [];
  const candidates = sharedCandidates(items, shared.selfId);
  // Current/draft members first (archived ones included), then services that could join.
  const rowIds = [...new Set([...shared.initialIds, ...shared.ids, ...candidates.map((c) => c.id)])];
  const rows = rowIds
    .map((id) => ({ id, info: memberInfo(id, items, shared.knownMembers), item: items.find((i) => i.id === id) }))
    .filter((r) => r.info)
    .sort((a, b) => a.info!.name.localeCompare(b.info!.name, "es"));
  const issue = shared.issue;
  const [infoOpen, setInfoOpen] = useState(false);
  const infoId = useId();
  // A 409 closes the review dialog while the save button is disabled: move focus to the conflict summary.
  const conflictRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (issue?.kind === "conflict") conflictRef.current?.focus(); }, [issue]);

  return (
    <div className="space-y-3">
      {shared.items && (
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-xs font-semibold text-slate-800">Usar el horario de</span>
          <span className="shrink-0 text-[11px] text-slate-500">{candidates.length} {candidates.length === 1 ? "disponible" : "disponibles"}</span>
        </div>
      )}
      {/* Local UI state only: no API call, no toast, no effect on the selection. */}
      <div className="rounded-2xl bg-sky-50 text-xs text-slate-700 shadow-sm ring-1 ring-sky-100">
        <button type="button" aria-expanded={infoOpen} aria-controls={infoId} onClick={() => setInfoOpen((o) => !o)}
          className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left font-semibold text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B3F64]">
          <Info size={16} aria-hidden="true" className="shrink-0 text-[#0c4a6e]" />
          <span className="min-w-0 flex-1">¿Cómo funcionan los horarios compartidos?</span>
          <ChevronDown size={16} aria-hidden="true" className={`shrink-0 text-[#0c4a6e] transition-transform duration-200 motion-reduce:transition-none ${infoOpen ? "rotate-180" : ""}`} />
        </button>
        <div id={infoId} aria-hidden={!infoOpen} inert={!infoOpen}
          className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${infoOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
          <div className="overflow-hidden">
            <p className="px-3 pb-3 pl-[2.375rem] leading-relaxed">{PANEL_NOTE}</p>
          </div>
        </div>
      </div>
      {shared.loading && !shared.items ? <p role="status" className="text-xs text-slate-500">Cargando servicios…</p>
      : shared.loadError && !shared.items ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-2xl bg-red-50 p-3 text-xs text-red-700">
          No pudimos cargar tus servicios.
          <button type="button" onClick={shared.reload} className="min-h-9 shrink-0 rounded-full px-3 font-semibold text-[#0B3F64] hover:bg-white">Reintentar</button>
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-500">
          Aún no tienes otros servicios con agenda para compartir disponibilidad
        </p>
      ) : (
        <ul aria-label="Servicios para compartir disponibilidad" className="space-y-2">
          {rows.map(({ id, info, item }) => {
            const checked = shared.ids.includes(id);
            const archived = info!.status === "INACTIVE";
            const mates = item ? groupMatesOf(id, items, shared.selfId).filter((m) => !shared.initialIds.includes(m.id)) : [];
            const group = archived ? "Archivado"
              : shared.initialIds.includes(id) ? "Comparte con este servicio"
              : mates.length ? `Comparte con ${joinNames(mates.map((m) => m.name))}`
              : "Horario propio";
            const days = item ? formatActiveDaysCompact(item.schedule) || "Usa el horario general" : null;
            const invalid = issue?.kind === "invalid" && issue.ids.includes(id);
            const hintId = `shared-row-${id}`;
            return (
              <li key={id}>
                <label className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl p-3 transition ${invalid ? "bg-red-50 ring-2 ring-red-300" : checked ? "bg-sky-50 ring-2 ring-sky-400" : "bg-white ring-1 ring-sky-100 hover:ring-sky-200"} ${archived && !checked && !shared.initialIds.includes(id) ? "cursor-not-allowed opacity-60" : ""}`}>
                  {/* Native checkbox (keyboard, screen readers) drawn as a round check. */}
                  <span className="relative mt-0.5 grid size-5 shrink-0 place-items-center">
                    <input type="checkbox" checked={checked} onChange={() => shared.toggle(id)} aria-describedby={hintId}
                      disabled={archived && !checked && !shared.initialIds.includes(id)}
                      className="peer size-5 cursor-pointer appearance-none rounded-full border-2 border-sky-200 bg-white transition checked:border-[#0c4a6e] checked:bg-[#0c4a6e] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0B3F64] disabled:cursor-not-allowed" />
                    <Check size={12} strokeWidth={3} aria-hidden="true" className="pointer-events-none absolute text-white opacity-0 peer-checked:opacity-100" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold text-slate-900">{info!.name}</span>
                    <span id={hintId} className="block text-[11px] leading-snug text-slate-500">
                      {info!.durationMinutes ? <span className="text-[#0c4a6e]">{formatDuration(info!.durationMinutes)} por reserva</span> : null}
                      {days ? <>{info!.durationMinutes ? " · " : ""}{days}</> : null}
                      <span className="block">{group}{invalid ? " · No puede compartir horario" : ""}</span>
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {shared.ids.length > 0 && (
        <p className="text-xs text-slate-700">
          <span className="font-semibold">Capacidad compartida: </span>{joinNames([selfName, ...names(shared.ids, shared)])}.
        </p>
      )}
      {issue?.kind === "conflict" && (
        <div ref={conflictRef} tabIndex={-1} role="alert" className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-400">
          <p className="font-semibold">No se pueden compartir estos servicios porque ya tienen reservas que se superponen.</p>
          <ul className="space-y-1">
            {issue.conflicts.map((c, i) => (
              <li key={i} className="break-words">
                {conflictDate(c.date)}: {c.a.name} {minuteLabel(c.a.start)}–{minuteLabel(c.a.end)} y {c.b.name} {minuteLabel(c.b.start)}–{minuteLabel(c.b.end)}
              </li>
            ))}
          </ul>
          {issue.total > issue.conflicts.length && <p>y {issue.total - issue.conflicts.length} más ({issue.total} en total).</p>}
          <p>No se canceló ni movió ninguna reserva. Reprogramalas desde la agenda si querés compartir el horario.</p>
        </div>
      )}
    </div>
  );
}

function ConfirmDialog({ title, children, confirmLabel, onConfirm, onCancel, busy }: {
  title: string; children: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void; busy: boolean;
}) {
  const titleId = useId(), bodyId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // Return focus to the control that opened the dialog (checkbox or save button), if it still exists.
    const opener = document.activeElement as HTMLElement | null;
    confirmRef.current?.focus();
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  // Portal: the form panel clips and transforms its content; the dialog must cover the whole screen.
  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.stopPropagation(); if (!busy) onCancel(); }
          if (e.key === "Tab") { // Keep focus on the two actions while the dialog is open.
            e.preventDefault();
            (document.activeElement === confirmRef.current ? cancelRef : confirmRef).current?.focus();
          }
        }}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-white p-5 shadow-xl sm:rounded-3xl">
        <h2 id={titleId} className="text-base font-semibold text-slate-900">{title}</h2>
        <div id={bodyId} className="mt-3 space-y-3 text-sm text-slate-700">{children}</div>
        <div className="mt-5 flex gap-2">
          <button ref={cancelRef} type="button" onClick={onCancel} disabled={busy} className="min-h-11 flex-1 rounded-xl border border-slate-200 px-3 font-semibold text-slate-700 disabled:opacity-50">Cancelar</button>
          <button ref={confirmRef} type="button" onClick={onConfirm} disabled={busy} className="min-h-11 flex-1 rounded-xl bg-[#0B3F64] px-3 font-semibold text-white disabled:opacity-50">{confirmLabel}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const List = ({ label, values }: { label: string; values: string[] }) => values.length ? (
  <div><p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="break-words">{joinNames(values)}</p></div>
) : null;

/** Merge and save confirmations (in-app, never window.confirm). */
export function SharedScheduleDialog({ shared, selfName }: { shared: SharedScheduleProps; selfName: string }) {
  const dialog = shared.dialog;
  if (!dialog) return null;
  if (dialog.kind === "merge") {
    const target = names([dialog.id], shared)[0];
    const mates = names(dialog.ids.filter((id) => id !== dialog.id), shared);
    const final = [selfName, ...names([...new Set([...shared.ids, ...dialog.ids])], shared)];
    return (
      <ConfirmDialog title="Unir horarios compartidos" confirmLabel="Unir horarios" onConfirm={shared.confirmMerge} onCancel={shared.cancelDialog} busy={shared.busy}>
        <p>{target} comparte disponibilidad con {joinNames(mates)}. Si continuás, los {countWord(final.length)} servicios compartirán la misma capacidad de atención.</p>
        <List label="Selección actual" values={[selfName, ...names(shared.ids, shared)]} />
        <List label="Se suman" values={names(dialog.ids, shared)} />
        <List label="Composición final" values={final} />
      </ConfirmDialog>
    );
  }
  const s = summarizeSharedChange(shared.initialIds, shared.ids);
  const leaving = names(s.leaving, shared);
  return (
    <ConfirmDialog title="Revisá el horario compartido" confirmLabel="Guardar cambios" onConfirm={shared.confirmSave} onCancel={shared.cancelDialog} busy={shared.busy}>
      <p>{EXPLANATION}</p>
      <List label="Miembros actuales" values={s.current.length ? [selfName, ...names(s.current, shared)] : []} />
      {!s.current.length && <p><span className="font-semibold">Miembros actuales:</span> {selfName} usa su horario propio.</p>}
      <List label="Se suman" values={names(s.joining, shared)} />
      <List label="Salen" values={leaving} />
      {s.final.length
        ? <List label="Composición final" values={[selfName, ...names(s.final, shared)]} />
        : <p><span className="font-semibold">Composición final:</span> {selfName} vuelve a su horario propio.</p>}
      {leaving.length > 0 && (
        <p>{s.leavingTogether ? `${joinNames(leaving)} seguirán compartiendo disponibilidad entre sí.` : `${leaving[0]} vuelve a su horario propio.`}</p>
      )}
    </ConfirmDialog>
  );
}

/** Shown when a grouped service turns its agenda off: saving makes it leave the group (F1.6-C). */
export function SharedAgendaOffNotice({ shared }: { shared: SharedScheduleProps }) {
  if (!shared.initialIds.length) return null;
  return (
    <p role="note" className="rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800">
      Al guardar sin agenda, este servicio dejará de compartir horario con {joinNames(names(shared.initialIds, shared))}.
    </p>
  );
}
