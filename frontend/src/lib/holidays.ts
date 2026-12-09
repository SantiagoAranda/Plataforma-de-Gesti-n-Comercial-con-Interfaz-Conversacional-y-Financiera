// F1.7-B: client of the F1.7-A /schedule API (backend/src/availability/schedule-settings.controller.ts).
import { api } from "@/src/lib/api";
import { getBusinessDayKey } from "@/src/lib/businessDate";

export type HolidayPolicy = "CLOSED" | "NORMAL" | "SPECIAL";
export type DayWindow = { startMinute: number; endMinute: number };
export type HolidayConfig = { policy: HolidayPolicy; windows: DayWindow[] };
/** policy null => the service inherits the business configuration. */
export type ItemHolidaySettings = { policy: HolidayPolicy | null; windows: DayWindow[]; inherited: HolidayConfig; effective: HolidayConfig };
export type Holiday = { date: string; name: string };
export type ScheduleException = { id: string; itemId: string | null; date: string; closed: boolean; windows: DayWindow[]; reason: string | null };
export type ExceptionInput = { itemId?: string | null; date: string; closed: boolean; windows?: DayWindow[]; reason?: string | null };
export type AffectedReservation = { id: string; itemId: string; itemName: string; date: string; startMinute: number; endMinute: number; status: string };
export type AffectedReservations = { total: number; reservations: AffectedReservation[] };

export const POLICY_LABEL: Record<HolidayPolicy, string> = { CLOSED: "No atiendo", NORMAL: "Normal", SPECIAL: "Especial" };
export const POLICY_HINT: Record<HolidayPolicy, string> = {
  CLOSED: "En festivos no se podrán reservar turnos.",
  NORMAL: "En festivos se usa el horario del día de la semana en que caiga.",
  SPECIAL: "Los festivos usan un horario propio, distinto al de la semana.",
};

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const holidayApi = {
  holidays: (year: number) => api<{ year: number; holidays: Holiday[] }>(`/schedule/holidays?year=${year}`),
  business: () => api<HolidayConfig>("/schedule/holiday-settings"),
  item: (itemId: string) => api<ItemHolidaySettings>(`/schedule/items/${encodeURIComponent(itemId)}/holiday-settings`),
  saveItem: (itemId: string, config: HolidayConfig | null) =>
    api<ItemHolidaySettings>(`/schedule/items/${encodeURIComponent(itemId)}/holiday-settings`, { method: "PUT", ...json(config ? payload(config) : { policy: null }) }),
  exceptions: (query: { from?: string; to?: string; itemId?: string } = {}) => {
    const params = new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]).toString();
    return api<ScheduleException[]>(`/schedule/exceptions${params ? `?${params}` : ""}`);
  },
  createException: (input: ExceptionInput) => api<ScheduleException>("/schedule/exceptions", { method: "POST", ...json(exceptionPayload(input)) }),
  deleteException: (id: string) => api<{ id: string; deleted: true }>(`/schedule/exceptions/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

/** Only SPECIAL sends windows: the backend ignores them otherwise and stale ones must never be sent. */
function payload(config: HolidayConfig) {
  return config.policy === "SPECIAL" ? { policy: config.policy, windows: sortWindows(config.windows) } : { policy: config.policy };
}

function exceptionPayload(input: ExceptionInput) {
  return {
    ...(input.itemId ? { itemId: input.itemId } : {}),
    date: input.date,
    closed: input.closed,
    ...(input.closed ? {} : { windows: sortWindows(input.windows ?? []) }),
    reason: input.reason?.trim() || null,
  };
}

export const sortWindows = (windows: DayWindow[]) =>
  [...windows].sort((a, b) => a.startMinute - b.startMinute).map(({ startMinute, endMinute }) => ({ startMinute, endMinute }));

/** Same rules as the backend (normalizeDayWindows): start before end, no overlap; contiguous is allowed. */
export function windowsError(windows: DayWindow[], requireOne = true): string | null {
  if (requireOne && windows.length === 0) return "Agregá al menos una franja horaria.";
  if (windows.some((w) => !(w.startMinute >= 0 && w.endMinute <= 1440 && w.startMinute < w.endMinute)))
    return "Cada franja debe empezar antes de terminar.";
  const sorted = sortWindows(windows);
  if (sorted.some((w, i) => i > 0 && w.startMinute < sorted[i - 1].endMinute)) return "Las franjas no pueden superponerse.";
  return null;
}

export const sameConfig = (a: HolidayConfig | null, b: HolidayConfig | null) =>
  JSON.stringify(a && payload(a)) === JSON.stringify(b && payload(b));

/** Current year in America/Bogota, never the browser's local year. */
export const businessYear = (now = new Date()) => Number(getBusinessDayKey(now).slice(0, 4));
export const businessToday = (now = new Date()) => getBusinessDayKey(now);

/** "lunes 13 de julio" for a civil date key, computed in UTC so no time zone can shift the day. */
export function formatDateKey(dateKey: string, options: Intl.DateTimeFormatOptions = { weekday: "long", day: "numeric", month: "long" }) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("es-CO", { ...options, timeZone: "UTC" });
}

export const minuteText = (minute: number) => {
  const h = Math.floor(minute / 60) % 24, m = String(minute % 60).padStart(2, "0");
  return `${h % 12 || 12}:${m} ${h < 12 ? "a. m." : "p. m."}`;
};
export const windowsText = (windows: DayWindow[]) =>
  sortWindows(windows).map((w) => `${minuteText(w.startMinute)} – ${minuteText(w.endMinute)}`).join(" · ");

export type HolidayCardStatus = { open: boolean | null; label: string; exception: "service" | "business" | null };

/**
 * Attendance of one service on one holiday, in the backend precedence: service exception, business
 * exception, holiday policy, weekly schedule. `weekdayOpen` is null when the weekly hours are not
 * known here (inherited or shared schedule): NORMAL then reads «Horario habitual» instead of guessing.
 */
export function holidayCardStatus(config: HolidayConfig, exceptions: { service?: ScheduleException | null; business?: ScheduleException | null }, weekdayOpen: boolean | null): HolidayCardStatus {
  const ex = exceptions.service ?? exceptions.business ?? null;
  if (ex) return { open: !ex.closed, label: ex.closed ? "Cerrado · excepción" : "Abierto · excepción", exception: exceptions.service ? "service" : "business" };
  if (config.policy === "CLOSED") return { open: false, label: "Cerrado", exception: null };
  if (config.policy === "SPECIAL") return config.windows.length ? { open: true, label: "Abierto", exception: null } : { open: false, label: "Cerrado", exception: null };
  if (weekdayOpen === null) return { open: null, label: "Horario habitual", exception: null };
  return weekdayOpen ? { open: true, label: "Abierto", exception: null } : { open: false, label: "Cerrado", exception: null };
}

/**
 * What tapping a holiday card creates: the opposite of what the date does without a service
 * exception. Opening needs real hours (the holiday windows or that weekday's), never invented ones:
 * null when there are none. Unknown attendance (shared schedule) closes, which is always valid.
 */
export function cardToggleTarget(habitualOpen: boolean | null, openWindows: DayWindow[] | null): { closed: boolean; windows: DayWindow[] } | null {
  if (habitualOpen !== false) return { closed: true, windows: [] };
  return openWindows?.length && !windowsError(openWindows) ? { closed: false, windows: sortWindows(openWindows) } : null;
}

/** Weekday of a civil date key, Monday = 0 (same order as the weekly editor). */
export const weekdayIndex = (dateKey: string) => {
  const [y, m, d] = dateKey.split("-").map(Number);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
};

export const RESERVATION_STATUS_LABEL: Record<string, string> = { PENDING: "Pendiente", CONFIRMED: "Confirmada" };

/** 409 SCHEDULE_CHANGE_AFFECTS_RESERVATIONS body, or null for any other error. */
export function affectedReservationsOf(error: unknown): AffectedReservations | null {
  const details = (error as { status?: number; details?: { code?: string; total?: unknown; reservations?: unknown } } | null)?.details;
  if (details?.code !== "SCHEDULE_CHANGE_AFFECTS_RESERVATIONS" || !Array.isArray(details.reservations)) return null;
  return { total: Number(details.total) || details.reservations.length, reservations: details.reservations as AffectedReservation[] };
}

const FRIENDLY: Record<string, string> = {
  SCHEDULE_EXCEPTION_DUPLICATE: "Ya existe una excepción para esa fecha y alcance.",
  SCHEDULE_EXCEPTION_PAST_DATE: "No se pueden crear excepciones en fechas pasadas.",
  INVALID_DATE: "La fecha no es válida.",
  INVALID_SCHEDULE_WINDOWS: "Revisá las franjas: cada una debe empezar antes de terminar y no pueden superponerse.",
};

/** User-facing message: known domain codes, else the API message; never a raw body. */
export function holidayErrorMessage(error: unknown, fallback: string) {
  const err = error as { status?: number; message?: string; details?: { code?: string } } | null;
  const code = err?.details?.code;
  if (code && FRIENDLY[code]) return FRIENDLY[code];
  if (err?.status === 404) return "El elemento ya no existe. Actualizá la página.";
  // No HTTP status: a network failure («Failed to fetch»), never shown raw.
  if (!err?.status || err.status >= 500) return fallback;
  return typeof err?.message === "string" && err.message && !err.message.trim().startsWith("{") ? err.message : fallback;
}
