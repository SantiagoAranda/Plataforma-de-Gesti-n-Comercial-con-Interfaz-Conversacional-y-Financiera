import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { HolidayPolicy, Prisma, Weekday } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { assertAppointmentService, lockItemConfiguration } from '../items/item-service-policy';
import { isColombianHoliday } from './colombian-holidays';

type Db = PrismaService | Prisma.TransactionClient;

export type MinuteRange = { startMinute: number; endMinute: number };
export type BlockRange = {
  startMinute: number | null;
  endMinute: number | null;
};

export type SlotQuery = {
  businessId: string;
  itemId: string;
  // Real length of the service: sizes each slot and drives overlap checks.
  durationMinutes?: number | null;
  // Spacing between possible starts. Null/invalid => legacy policy derived from duration.
  slotIntervalMinutes?: number | null;
  excludeReservationId?: string;
  // Sales edit flow: the reservation's own date keeps offering slots even if it is past.
  allowPastDateKey?: string;
};

/**
 * Identifies one agenda (resource + day) for transactional locking. The resource is the shared
 * schedule group when the service has one, else the service itself. Leave scheduleGroupId
 * undefined to have lockAgenda resolve it.
 */
export type AgendaKey = { businessId: string; itemId: string; date: Date; scheduleGroupId?: string | null };

export type ReserveSlotInput = {
  businessId: string;
  itemId: string;
  date: string | Date;
  startMinute: number;
  // Client-provided end; only checked for consistency, never trusted.
  requestedEndMinute?: number | null;
  excludeReservationId?: string;
  // Existing reservations of a now-inactive service may still be rescheduled.
  allowInactiveService?: boolean;
  // Other agendas the operation touches (e.g. the source day of a reschedule).
  extraLockKeys?: AgendaKey[];
  // Authenticated manual sales only (retrospective registration). Never set by public flows.
  allowPast?: boolean;
  historicalDurationMinutes?: number;
  // F1.8: a past start is a walk-in; reject it unless the service allows walk-ins.
  enforceWalkInPolicy?: boolean;
};

export type SlotIssue = 'OUTSIDE_SCHEDULE' | 'OFF_GRID' | 'BLOCKED' | 'OVERLAP';

export const RESERVATION_ERRORS = {
  serviceNotFound: 'El servicio no existe o no está disponible.',
  notAService: 'El ítem seleccionado no es un servicio.',
  serviceInactive: 'El servicio no está disponible para nuevas reservas.',
  invalidDuration: 'La duración del servicio no es válida.',
  invalidDate: 'La fecha de la reserva no es válida.',
  invalidStart: 'El horario de inicio no es válido.',
  outsideSchedule: 'El turno supera el horario de atención configurado.',
  offGrid: 'El horario no coincide con los intervalos de inicio permitidos.',
  past: 'No se pueden reservar horarios anteriores al momento actual.',
  unavailable: 'El horario seleccionado ya no está disponible.',
  notFound: 'Reserva no encontrada',
  linkedToSale:
    'Esta reserva está vinculada a una venta. Cancelala desde Ventas.',
  confirmedCancelRequiresSales:
    'Las reservas confirmadas solo se pueden cancelar desde Ventas.',
  publicCancelNotAllowed:
    'Esta reserva ya está confirmada. Contactá al negocio para cancelarla.',
  publicCancelUnauthorized:
    'El enlace no permite cancelar esta reserva. Usá el enlace que recibiste al reservar o contactá al negocio.',
  cancelledCannotConfirm: 'Una reserva cancelada no se puede confirmar.',
  notPendingConfirm: 'Solo se pueden confirmar reservas pendientes.',
} as const;

const WEEKDAYS: Weekday[] = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const DAY_MINUTES = 24 * 60;
// Fallback for Colombian businesses; Business has no time-zone field yet.
const DEFAULT_BUSINESS_TIME_ZONE = 'America/Bogota';
const AGENDA_LOCK_TIMEOUT = '5s';
// Divisors of 60, so every grid lands on HH:00 and stays identical across routes.
export const ALLOWED_SLOT_INTERVALS = [5, 10, 15, 20, 30, 60];
// Legacy (pre-configurable) policy: largest clean subdivision of the hour within the duration.
const LEGACY_STEP_OPTIONS = [60, 30, 15, 5, 1];

export function isValidDuration(
  durationMinutes?: number | null,
): durationMinutes is number {
  return (
    typeof durationMinutes === 'number' &&
    Number.isInteger(durationMinutes) &&
    durationMinutes > 0 &&
    durationMinutes <= DAY_MINUTES
  );
}

export function legacySlotInterval(durationMinutes: number) {
  return LEGACY_STEP_OPTIONS.find((step) => step <= durationMinutes) ?? 1;
}

export function resolveSlotInterval(
  durationMinutes: number,
  slotIntervalMinutes?: number | null,
) {
  return slotIntervalMinutes != null &&
    ALLOWED_SLOT_INTERVALS.includes(slotIntervalMinutes)
    ? slotIntervalMinutes
    : legacySlotInterval(durationMinutes);
}

export function formatSlotTime(minutes: number) {
  const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
  const minute = String(minutes % 60).padStart(2, '0');
  return `${hour}:${minute}`;
}

export function formatDateKey(date: Date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

export function parseDateKey(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? '').trim());
  if (!match) return null;
  const date = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  // Rejects impossible dates such as 2026-02-31 that Date.UTC would roll over.
  return formatDateKey(date) === match[0] ? date : null;
}

export function agendaLockKey(key: AgendaKey) {
  const resource = key.scheduleGroupId ? `group:${key.scheduleGroupId}` : `item:${key.itemId}`;
  return `sactec:agenda:${key.businessId}:${resource}:${formatDateKey(key.date)}`;
}

export function mergeWindows(windows: MinuteRange[]): MinuteRange[] {
  const merged: MinuteRange[] = [];
  for (const window of [...windows].sort(
    (a, b) => a.startMinute - b.startMinute,
  )) {
    const last = merged[merged.length - 1];
    if (last && last.endMinute >= window.startMinute) {
      last.endMinute = Math.max(last.endMinute, window.endMinute);
    } else {
      merged.push({
        startMinute: window.startMinute,
        endMinute: window.endMinute,
      });
    }
  }
  return merged;
}

/** F1.7-A holiday configuration in effect for one service. */
export type HolidayConfig = { policy: HolidayPolicy; windows: MinuteRange[] };

type HolidayFields = { holidayPolicy?: HolidayPolicy | null; holidayWindows?: Prisma.JsonValue } | null | undefined;

/** A service with its own policy uses it (with its own windows); otherwise it inherits the business one. */
export function effectiveHolidayConfig(item: HolidayFields, business: HolidayFields): HolidayConfig {
  const source = item?.holidayPolicy ? item : business;
  return {
    policy: source?.holidayPolicy ?? 'NORMAL',
    windows: Array.isArray(source?.holidayWindows) ? (source.holidayWindows as MinuteRange[]) : [],
  };
}

/**
 * F1.7-A effective opening windows of one civil date. Deterministic precedence:
 * 1) date exception (the caller passes the service-scoped one before the business-scoped one),
 * 2) holiday policy on Colombian national holidays, 3) weekly schedule.
 * SPECIAL replaces the weekly windows, it never adds to them.
 */
export function resolveDayWindows(input: {
  dateKey: string;
  weekly: MinuteRange[];
  holiday: HolidayConfig;
  exception?: { closed: boolean; windows: MinuteRange[] } | null;
}): MinuteRange[] {
  if (input.exception) return input.exception.closed ? [] : input.exception.windows;
  if (isColombianHoliday(input.dateKey)) {
    if (input.holiday.policy === 'CLOSED') return [];
    if (input.holiday.policy === 'SPECIAL') return input.holiday.windows;
  }
  return input.weekly;
}

export type AffectedReservation = {
  id: string;
  itemId: string;
  itemName: string;
  date: string;
  startMinute: number;
  endMinute: number;
  status: string;
};

export const SCHEDULE_CHANGE_AFFECTS_RESERVATIONS = 'SCHEDULE_CHANGE_AFFECTS_RESERVATIONS';
const AFFECTED_LIST_LIMIT = 50;

function overlapsReservation(
  start: number,
  end: number,
  reservations: MinuteRange[],
) {
  return reservations.some((r) => start < r.endMinute && end > r.startMinute);
}

function isBlocked(start: number, end: number, blocks: BlockRange[]) {
  // A missing bound extends the block to that edge of the day; null/null = whole day.
  return blocks.some(
    (b) => start < (b.endMinute ?? DAY_MINUTES) && end > (b.startMinute ?? 0),
  );
}

/** Pure slot calculation for one day. Returns "HH:MM" start times. */
export function computeSlots(input: {
  windows: MinuteRange[];
  blocks: BlockRange[];
  reservations: MinuteRange[];
  durationMinutes?: number | null;
  slotIntervalMinutes?: number | null;
  notBeforeMinute?: number;
}): string[] {
  if (!isValidDuration(input.durationMinutes)) return [];
  const duration = input.durationMinutes;
  const step = resolveSlotInterval(duration, input.slotIntervalMinutes);
  const slots: string[] = [];

  for (const window of mergeWindows(input.windows)) {
    for (
      let start = Math.ceil(window.startMinute / step) * step;
      start + duration <= window.endMinute;
      start += step
    ) {
      const end = start + duration;
      if (input.notBeforeMinute !== undefined && start < input.notBeforeMinute)
        continue;
      if (overlapsReservation(start, end, input.reservations)) continue;
      if (isBlocked(start, end, input.blocks)) continue;
      slots.push(formatSlotTime(start));
    }
  }

  return slots;
}

/** Pure check of one requested slot; null means it is bookable. */
export function evaluateSlot(input: {
  windows: MinuteRange[];
  blocks: BlockRange[];
  reservations: MinuteRange[];
  startMinute: number;
  durationMinutes: number;
  slotIntervalMinutes?: number | null;
}): SlotIssue | null {
  const start = input.startMinute;
  const end = start + input.durationMinutes;
  const fits = mergeWindows(input.windows).some(
    (w) => start >= w.startMinute && end <= w.endMinute,
  );
  if (!fits) return 'OUTSIDE_SCHEDULE';
  const step = resolveSlotInterval(
    input.durationMinutes,
    input.slotIntervalMinutes,
  );
  if (start % step !== 0) return 'OFF_GRID';
  if (isBlocked(start, end, input.blocks)) return 'BLOCKED';
  if (overlapsReservation(start, end, input.reservations)) return 'OVERLAP';
  return null;
}

/** Maps lock timeouts, deadlocks and the active-slot unique index to a 409. */
export function toBookingConflict(error: unknown): unknown {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    const rawCode = (error.meta as { code?: unknown } | undefined)?.code;
    const metaCode = typeof rawCode === 'string' ? rawCode : '';
    const isActiveSlotDuplicate =
      error.code === 'P2002' &&
      JSON.stringify(error.meta ?? {}).includes('startMinute');
    const isLockConflict =
      (error.code === 'P2010' && ['55P03', '40P01'].includes(metaCode)) ||
      error.code === 'P2034' ||
      /55P03|40P01|lock timeout/i.test(error.message);
    if (isActiveSlotDuplicate || isLockConflict) {
      return new ConflictException(RESERVATION_ERRORS.unavailable);
    }
  }
  return error;
}

@Injectable()
export class AvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  protected now() {
    return new Date();
  }

  // Single place to resolve a business time zone once Business stores one.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected businessTimeZone(_businessId: string) {
    return DEFAULT_BUSINESS_TIME_ZONE;
  }

  businessToday(businessId: string) {
    const now = new Date(
      this.now().toLocaleString('en-US', {
        timeZone: this.businessTimeZone(businessId),
      }),
    );
    return {
      date: new Date(
        Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()),
      ),
      minute: now.getHours() * 60 + now.getMinutes(),
    };
  }

  async getSlots(query: SlotQuery & { date: Date }, db: Db = this.prisma) {
    const days = await this.computeRange(query, query.date, query.date, db);
    return days.get(formatDateKey(query.date)) ?? [];
  }

  /** Authenticated Sales only: historical starts are suggestions, not current availability. */
  async getManualSalesSlots(query: SlotQuery & { date: Date }, historicalDuration = query.durationMinutes) {
    const item = await this.prisma.item.findFirst({ where: { id: query.itemId, businessId: query.businessId }, select: { requiresAppointment: true, allowWalkIn: true } });
    if (item?.requiresAppointment === false) return [];
    const today = this.businessToday(query.businessId);
    const future = await this.getSlots(query);
    const slots = future.map(time => ({ time, kind: 'AVAILABLE' as 'AVAILABLE' | 'HISTORICAL' }));
    // Without walk-ins only future starts may be booked, so no historical suggestions.
    if (query.date > today.date || item?.allowWalkIn === false) return slots;
    const duration = historicalDuration;
    if (!isValidDuration(duration)) throw new BadRequestException(RESERVATION_ERRORS.invalidDuration);
    const range = await this.loadRange(this.prisma, query, query.date, query.date);
    const limit = query.date < today.date ? DAY_MINUTES : today.minute;
    const historical = computeSlots({
      windows: range.windowsFor(query.date),
      blocks: range.blocksFor(query.date),
      reservations: range.reservationsFor(query.date),
      durationMinutes: duration,
      slotIntervalMinutes: query.slotIntervalMinutes,
    });
    // Current windows suggest convenient starts; they do not certify historical availability.
    for (const time of historical) {
      const [hour, minute] = time.split(':').map(Number);
      if (hour * 60 + minute < limit) slots.push({ time, kind: 'HISTORICAL' });
    }
    return slots.sort((a, b) => a.time.localeCompare(b.time));
  }

  /** Days of the month (UTC date-only) with at least one slot, as "YYYY-MM-DD". */
  async getAvailableDates(
    query: SlotQuery & { year: number; monthIndex: number },
    db: Db = this.prisma,
  ) {
    const from = new Date(Date.UTC(query.year, query.monthIndex, 1));
    const to = new Date(Date.UTC(query.year, query.monthIndex + 1, 0));
    const days = await this.computeRange(query, from, to, db);
    return [...days]
      .filter(([, slots]) => slots.length > 0)
      .map(([key]) => key);
  }

  /**
   * Serializes every operation on the given agendas until the transaction ends.
   * Keys are deduplicated and sorted so concurrent callers never deadlock.
   */
  async lockAgenda(tx: Prisma.TransactionClient, keys: AgendaKey[]) {
    const groups = new Map<string, string | null>();
    for (const key of keys) {
      if (key.scheduleGroupId !== undefined || groups.has(key.itemId)) continue;
      const item = await tx.item.findFirst({ where: { id: key.itemId, businessId: key.businessId }, select: { scheduleGroupId: true } });
      groups.set(key.itemId, item?.scheduleGroupId ?? null);
    }
    const resolved = keys.map((key) => key.scheduleGroupId !== undefined ? key : { ...key, scheduleGroupId: groups.get(key.itemId) });
    const ordered = [...new Set(resolved.map(agendaLockKey))].sort();
    if (ordered.length === 0) return;
    await tx.$executeRawUnsafe(
      `SET LOCAL lock_timeout = '${AGENDA_LOCK_TIMEOUT}'`,
    );
    for (const key of ordered) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
    }
  }

  /**
   * Row-locks an existing reservation. Lock order everywhere: reservation row first,
   * then agenda keys (sorted), so edits, reschedules and cancels cannot deadlock.
   */
  async lockReservationRow(
    tx: Prisma.TransactionClient,
    businessId: string,
    reservationId: string,
  ) {
    await tx.$queryRaw`SELECT "id" FROM "Reservation" WHERE "id" = ${reservationId} AND "businessId" = ${businessId} FOR UPDATE`;
    return tx.reservation.findFirst({
      where: { id: reservationId, businessId },
    });
  }

  /**
   * Shared first step of every cancellation: row lock, 404, idempotent CANCELLED and
   * rejection of Sales mirrors (Reservation.id = Order.id), which are cancelled via the order.
   * Cancelling only frees capacity, so no agenda lock is needed (the partial index and
   * the creators' agenda locks keep a re-booked slot single-occupied).
   */
  async lockReservationForCancellation(
    tx: Prisma.TransactionClient,
    businessId: string,
    reservationId: string,
  ) {
    const reservation = await this.lockReservationRow(
      tx,
      businessId,
      reservationId,
    );
    if (!reservation) throw new NotFoundException(RESERVATION_ERRORS.notFound);
    if (reservation.status === 'CANCELLED') {
      return { reservation, alreadyCancelled: true };
    }
    await this.assertNotSalesMirror(tx, businessId, reservationId);
    return { reservation, alreadyCancelled: false };
  }

  /** A reservation sharing its id with an Order is that order's mirror. */
  async assertNotSalesMirror(
    tx: Prisma.TransactionClient,
    businessId: string,
    reservationId: string,
  ) {
    const order = await tx.order.findFirst({
      where: { id: reservationId, businessId },
      select: { id: true },
    });
    if (order) throw new ConflictException(RESERVATION_ERRORS.linkedToSale);
  }

  /**
   * Items whose reservations occupy the same capacity as `itemId` (itself included). A service
   * without group stands alone; archived members still count, their bookings remain real.
   */
  async occupancyItemIds(db: Db, businessId: string, itemId: string, scheduleGroupId?: string | null) {
    const groupId = scheduleGroupId !== undefined ? scheduleGroupId
      : (await db.item.findFirst({ where: { id: itemId, businessId }, select: { scheduleGroupId: true } }))?.scheduleGroupId;
    if (!groupId) return [itemId];
    const members = await db.item.findMany({ where: { businessId, scheduleGroupId: groupId }, select: { id: true }, orderBy: { id: 'asc' } });
    return [...new Set([itemId, ...members.map((m) => m.id)])];
  }

  /**
   * Validates a new or moved reservation and locks its agenda.
   * Lock order: Reservation row (caller) -> own Item FOR SHARE -> advisory agenda keys (sorted).
   * Membership changes (items/shared-schedule.ts) lock FOR UPDATE every member of the groups involved,
   * this item included, so the group read below cannot change until commit. Members are not locked
   * here: taking them after the own row would break the global item order and could deadlock.
   * Must run inside the same transaction that writes the reservation; the lock is held until commit.
   */
  async reserveSlot(tx: Prisma.TransactionClient, input: ReserveSlotInput) {
    await lockItemConfiguration(tx, input.businessId, [input.itemId]);
    const item = await tx.item.findFirst({
      where: { id: input.itemId, businessId: input.businessId },
      select: { id: true, type: true, status: true, durationMinutes: true, requiresAppointment: true, allowWalkIn: true, scheduleGroupId: true },
    });
    if (!item) throw new NotFoundException(RESERVATION_ERRORS.serviceNotFound);
    const groupId = item.scheduleGroupId ?? null;
    const occupancyIds = await this.occupancyItemIds(tx, input.businessId, item.id, groupId);
    if (item.type !== 'SERVICE') {
      throw new BadRequestException(RESERVATION_ERRORS.notAService);
    }
    assertAppointmentService(item);
    if (item.status !== 'ACTIVE' && !input.allowInactiveService) {
      throw new BadRequestException(RESERVATION_ERRORS.serviceInactive);
    }
    const durationMinutes = input.allowPast && input.historicalDurationMinutes != null ? input.historicalDurationMinutes : item.durationMinutes;
    if (!isValidDuration(durationMinutes)) {
      throw new BadRequestException(RESERVATION_ERRORS.invalidDuration);
    }

    const date =
      input.date instanceof Date ? input.date : parseDateKey(input.date);
    if (!date || Number.isNaN(date.getTime())) {
      throw new BadRequestException(RESERVATION_ERRORS.invalidDate);
    }
    const startMinute = input.startMinute;
    if (
      !Number.isInteger(startMinute) ||
      startMinute < 0 ||
      startMinute >= DAY_MINUTES
    ) {
      throw new BadRequestException(RESERVATION_ERRORS.invalidStart);
    }
    const endMinute = startMinute + durationMinutes;
    if (endMinute > DAY_MINUTES) {
      throw new BadRequestException(RESERVATION_ERRORS.outsideSchedule);
    }
    if (
      input.requestedEndMinute != null &&
      input.requestedEndMinute !== endMinute
    ) {
      throw new ConflictException(RESERVATION_ERRORS.unavailable);
    }

    const today = this.businessToday(input.businessId);
    const isPast =
      date < today.date ||
      (date.getTime() === today.date.getTime() && startMinute < today.minute);
    if (isPast && !input.allowPast) {
      throw new BadRequestException(RESERVATION_ERRORS.past);
    }
    // Read under the item lock above, so a concurrent permission change is serialized.
    if (isPast && input.enforceWalkInPolicy && !item.allowWalkIn) {
      throw new ConflictException({ code: 'WALK_IN_NOT_ALLOWED', message: 'Este servicio requiere reserva previa: no se pueden registrar atenciones con inicio anterior al momento actual.' });
    }

    if (input.historicalDurationMinutes != null && (!input.allowPast || !isPast || date.getTime() === today.date.getTime() && endMinute > today.minute)) {
      throw new BadRequestException({ code: 'RESERVATION_NOT_ENDED', message: 'La duración real solo se puede indicar para una atención ya terminada.' });
    }

    await this.lockAgenda(tx, [
      { businessId: input.businessId, itemId: item.id, date, scheduleGroupId: groupId },
      // The source day of a move on this same service belongs to the same resource.
      ...(input.extraLockKeys ?? []).map((key) => key.itemId === item.id && key.scheduleGroupId === undefined ? { ...key, scheduleGroupId: groupId } : key),
    ]);

    // Read after the lock so concurrent writers on this agenda are already committed.
    const day = await this.loadRange(
      tx,
      {
        businessId: input.businessId,
        itemId: item.id,
        excludeReservationId: input.excludeReservationId,
      },
      date,
      date,
      occupancyIds,
    );
    // Today's schedule may not match the historical one: a past start only has to be
    // free of blocks and other bookings (which also rejects a duplicate registration).
    const issue = isPast
      ? isBlocked(startMinute, endMinute, day.blocksFor(date))
        ? 'BLOCKED'
        : overlapsReservation(startMinute, endMinute, day.reservationsFor(date))
          ? 'OVERLAP'
          : null
      : evaluateSlot({
      windows: day.windowsFor(date),
      blocks: day.blocksFor(date),
      reservations: day.reservationsFor(date),
      startMinute,
      durationMinutes,
    });
    if (issue === 'OUTSIDE_SCHEDULE') {
      throw new BadRequestException(RESERVATION_ERRORS.outsideSchedule);
    }
    if (issue === 'OFF_GRID') {
      throw new BadRequestException(RESERVATION_ERRORS.offGrid);
    }
    if (issue) throw new ConflictException(RESERVATION_ERRORS.unavailable);

    return {
      itemId: item.id,
      date,
      startMinute,
      endMinute,
      durationMinutes,
    };
  }

  /**
   * F1.7-A: open bookings not started yet that fall outside the effective schedule of their service.
   * Only checks opening windows (blocks and overlaps are not schedule configuration).
   */
  async findReservationsOutsideSchedule(db: Db, businessId: string, itemIds?: string[]): Promise<AffectedReservation[]> {
    const today = this.businessToday(businessId);
    const open = await db.reservation.findMany({
      where: {
        businessId,
        ...(itemIds ? { itemId: { in: itemIds } } : {}),
        status: { in: ['PENDING', 'CONFIRMED'] },
        date: { gte: today.date },
      },
      select: { id: true, itemId: true, date: true, startMinute: true, endMinute: true, status: true, item: { select: { name: true } } },
      orderBy: [{ date: 'asc' }, { startMinute: 'asc' }, { id: 'asc' }],
    });
    const byItem = new Map<string, typeof open>();
    for (const r of open) {
      if (r.date.getTime() === today.date.getTime() && r.startMinute < today.minute) continue;
      byItem.set(r.itemId, [...(byItem.get(r.itemId) ?? []), r]);
    }
    const affected: AffectedReservation[] = [];
    for (const [itemId, rows] of byItem) {
      const times = rows.map((r) => r.date.getTime());
      const range = await this.loadRange(db, { businessId, itemId }, new Date(Math.min(...times)), new Date(Math.max(...times)), [itemId]);
      for (const r of rows) {
        const fits = mergeWindows(range.windowsFor(r.date)).some((w) => r.startMinute >= w.startMinute && r.endMinute <= w.endMinute);
        if (!fits) affected.push({ id: r.id, itemId, itemName: r.item?.name ?? '', date: formatDateKey(r.date), startMinute: r.startMinute, endMinute: r.endMinute, status: r.status });
      }
    }
    return affected.sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute || a.id.localeCompare(b.id));
  }

  /**
   * F1.7-A: runs a schedule-configuration write and rejects it (rolling back the whole transaction) when
   * it leaves open bookings outside the schedule. Never moves or cancels a reservation. Bookings that were
   * already outside before the write (e.g. after a weekly edit) are not blamed on it.
   * Locks the services FOR UPDATE first (all of the business when itemIds is omitted): reserveSlot holds
   * its own service FOR SHARE until commit, so a concurrent booking either commits before this check
   * sees it, or waits and then reads the new configuration.
   */
  async guardScheduleChange<T>(tx: Prisma.TransactionClient, businessId: string, itemIds: string[] | undefined, write: () => Promise<T>) {
    const lockIds = itemIds ?? (await tx.item.findMany({ where: { businessId, type: 'SERVICE' }, select: { id: true } })).map((i) => i.id);
    await lockItemConfiguration(tx, businessId, lockIds, true);
    const before = new Set((await this.findReservationsOutsideSchedule(tx, businessId, itemIds)).map((r) => r.id));
    const result = await write();
    const affected = (await this.findReservationsOutsideSchedule(tx, businessId, itemIds)).filter((r) => !before.has(r.id));
    if (affected.length)
      throw new ConflictException({
        code: SCHEDULE_CHANGE_AFFECTS_RESERVATIONS,
        message: 'El cambio deja reservas fuera del horario de atención. Reprográmalas o cancélalas antes de guardarlo.',
        total: affected.length,
        reservations: affected.slice(0, AFFECTED_LIST_LIMIT),
      });
    return result;
  }

  private async loadRange(
    db: Db,
    query: Pick<SlotQuery, 'businessId' | 'itemId' | 'excludeReservationId'>,
    from: Date,
    to: Date,
    occupancyIds?: string[],
  ) {
    const reservationItemIds = occupancyIds ?? await this.occupancyItemIds(db, query.businessId, query.itemId);
    const [windows, blocks, reservations, item, business, exceptions] = await Promise.all([
      db.serviceScheduleWindow.findMany({
        where: {
          businessId: query.businessId,
          OR: [{ itemId: query.itemId }, { itemId: null }],
        },
        select: {
          itemId: true,
          weekday: true,
          startMinute: true,
          endMinute: true,
        },
      }),
      db.serviceScheduleBlock.findMany({
        where: {
          businessId: query.businessId,
          date: { gte: from, lte: to },
          OR: [{ itemId: query.itemId }, { itemId: null }],
        },
        select: { date: true, startMinute: true, endMinute: true },
      }),
      db.reservation.findMany({
        where: {
          businessId: query.businessId,
          // Shared group: every member's booking occupies the slot, with its own stored length.
          ...(reservationItemIds.length > 1 ? { itemId: { in: reservationItemIds } } : { itemId: query.itemId }),
          date: { gte: from, lte: to },
          status: { not: 'CANCELLED' },
          ...(query.excludeReservationId
            ? { id: { not: query.excludeReservationId } }
            : {}),
        },
        select: { date: true, startMinute: true, endMinute: true },
      }),
      db.item.findFirst({ where: { id: query.itemId, businessId: query.businessId }, select: { holidayPolicy: true, holidayWindows: true } }),
      db.business.findFirst({ where: { id: query.businessId }, select: { holidayPolicy: true, holidayWindows: true } }),
      db.serviceScheduleException.findMany({
        where: { businessId: query.businessId, date: { gte: from, lte: to }, OR: [{ itemId: query.itemId }, { itemId: null }] },
        select: { itemId: true, date: true, closed: true, windows: true },
      }),
    ]);
    const holiday = effectiveHolidayConfig(item, business);

    // Any service-specific window replaces the general business schedule entirely.
    const specific = windows.filter((w) => w.itemId === query.itemId);
    const effective =
      specific.length > 0 ? specific : windows.filter((w) => w.itemId === null);
    const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();

    return {
      windowsFor: (day: Date): MinuteRange[] => {
        // A service-scoped exception wins over the business-scoped one of the same date.
        const exception = exceptions.find((e) => e.itemId === query.itemId && sameDay(e.date, day))
          ?? exceptions.find((e) => e.itemId === null && sameDay(e.date, day));
        return resolveDayWindows({
          dateKey: formatDateKey(day),
          weekly: effective.filter((w) => w.weekday === WEEKDAYS[day.getUTCDay()]),
          holiday,
          exception: exception && { closed: exception.closed, windows: exception.windows as MinuteRange[] },
        });
      },
      blocksFor: (day: Date) => blocks.filter((b) => sameDay(b.date, day)),
      reservationsFor: (day: Date) =>
        reservations.filter((r) => sameDay(r.date, day)),
    };
  }

  private async computeRange(
    query: SlotQuery,
    from: Date,
    to: Date,
    db: Db,
  ): Promise<Map<string, string[]>> {
    const item = await db.item.findFirst({ where: { id: query.itemId, businessId: query.businessId }, select: { requiresAppointment: true } });
    if (item?.requiresAppointment === false) return new Map();
    const today = this.businessToday(query.businessId);
    const range = await this.loadRange(db, query, from, to);

    const result = new Map<string, string[]>();
    for (
      const day = new Date(from);
      day <= to;
      day.setUTCDate(day.getUTCDate() + 1)
    ) {
      const key = formatDateKey(day);
      const allowPast = key === query.allowPastDateKey;
      if (!allowPast && day < today.date) {
        result.set(key, []);
        continue;
      }
      result.set(
        key,
        computeSlots({
          windows: range.windowsFor(day),
          blocks: range.blocksFor(day),
          reservations: range.reservationsFor(day),
          durationMinutes: query.durationMinutes,
          slotIntervalMinutes: query.slotIntervalMinutes,
          notBeforeMinute:
            !allowPast && day.getTime() === today.date.getTime()
              ? today.minute
              : undefined,
        }),
      );
    }
    return result;
  }
}
