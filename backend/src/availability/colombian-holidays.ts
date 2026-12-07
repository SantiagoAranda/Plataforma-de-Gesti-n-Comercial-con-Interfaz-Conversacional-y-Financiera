/**
 * Colombian national holidays, computed offline (no external calendar is ever required to book).
 * Sources: Ley 51 de 1983 (traslado al lunes, "Ley Emiliani"), Ley 2578 de 2026 (9 de julio,
 * Virgen de Chiquinquirá, sujeta a la Ley 51; primer descanso: lunes 13 de julio de 2026).
 * Dates are civil date keys "YYYY-MM-DD" built with UTC arithmetic only, so neither the server
 * nor the browser time zone can shift them.
 */
export type ColombianHoliday = { date: string; name: string };

const key = (d: Date) => d.toISOString().slice(0, 10);
const utc = (year: number, month: number, day: number) => new Date(Date.UTC(year, month - 1, day));
const addDays = (d: Date, days: number) => new Date(d.getTime() + days * 86400000);
// Ley 51 de 1983: a holiday not falling on Monday moves to the next Monday.
const nextMonday = (d: Date) => addDays(d, (8 - d.getUTCDay()) % 7);

/** Gregorian Easter Sunday (anonymous Gregorian / Meeus-Jones-Butcher algorithm). */
export function easterSunday(year: number) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return utc(year, month, ((h + l - 7 * m + 114) % 31) + 1);
}

const cache = new Map<number, ColombianHoliday[]>();

/** Holidays of one civil year, sorted, one entry per date (coinciding holidays are merged). */
export function colombianHolidays(year: number): ColombianHoliday[] {
  if (!Number.isInteger(year) || year < 1984 || year > 9999) return [];
  const cached = cache.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const list: Array<[Date, string]> = [
    [utc(year, 1, 1), 'Año Nuevo'],
    [nextMonday(utc(year, 1, 6)), 'Día de los Reyes Magos'],
    [nextMonday(utc(year, 3, 19)), 'Día de San José'],
    [addDays(easter, -3), 'Jueves Santo'],
    [addDays(easter, -2), 'Viernes Santo'],
    [utc(year, 5, 1), 'Día del Trabajo'],
    [addDays(easter, 43), 'Ascensión del Señor'],
    [addDays(easter, 64), 'Corpus Christi'],
    [addDays(easter, 71), 'Sagrado Corazón de Jesús'],
    [nextMonday(utc(year, 6, 29)), 'San Pedro y San Pablo'],
    ...(year >= 2026 ? [[nextMonday(utc(year, 7, 9)), 'Nuestra Señora del Rosario de Chiquinquirá'] as [Date, string]] : []),
    [utc(year, 7, 20), 'Día de la Independencia'],
    [utc(year, 8, 7), 'Batalla de Boyacá'],
    [nextMonday(utc(year, 8, 15)), 'Asunción de la Virgen'],
    [nextMonday(utc(year, 10, 12)), 'Día de la Raza'],
    [nextMonday(utc(year, 11, 1)), 'Día de Todos los Santos'],
    [nextMonday(utc(year, 11, 11)), 'Independencia de Cartagena'],
    [utc(year, 12, 8), 'Inmaculada Concepción'],
    [utc(year, 12, 25), 'Navidad'],
  ];
  const byDate = new Map<string, string>();
  for (const [date, name] of list) {
    const k = key(date);
    byDate.set(k, byDate.has(k) ? `${byDate.get(k)} / ${name}` : name);
  }
  const result = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, name]) => ({ date, name }));
  cache.set(year, result);
  return result;
}

/** True when the civil date key ("YYYY-MM-DD") is a Colombian national holiday. */
export function isColombianHoliday(dateKey: string) {
  return colombianHolidays(Number(dateKey.slice(0, 4))).some((h) => h.date === dateKey);
}
