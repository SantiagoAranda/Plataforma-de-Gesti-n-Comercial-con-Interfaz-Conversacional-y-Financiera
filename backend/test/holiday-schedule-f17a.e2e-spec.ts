import { BadRequestException, ConflictException, INestApplication, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Weekday } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import { PublicService } from '../src/public/public.service';
import { ScheduleSettingsService } from '../src/availability/schedule-settings.service';
import { AvailabilityService } from '../src/availability/availability.service';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';

// "Now" is frozen at 2030-06-18 (Tue) 12:00 Bogotá. 2030-06-24 (Mon) is Corpus Christi,
// 2030-07-01 (Mon) Sagrado Corazón + San Pedro (merged), 2030-07-15 (Mon) Chiquinquirá.
const HOLIDAY = '2030-06-24';
const HOLIDAY_2 = '2030-07-01';
const HOLIDAY_3 = '2030-07-15';
const ORDINARY = '2030-06-25';
const freezeNoon = () => jest.useFakeTimers({
  now: new Date('2030-06-18T17:00:00Z'),
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance'],
});
const H = (h: number, m = 0) => h * 60 + m;
const asDate = (key: string) => new Date(`${key}T00:00:00.000Z`);
const allWeek = Object.values(Weekday).map((weekday) => ({ weekday, startMinute: H(8), endMinute: H(20) }));
const code = (c: string) => expect.objectContaining({ response: expect.objectContaining({ code: c }) });
const AFFECTS = 'SCHEDULE_CHANGE_AFFECTS_RESERVATIONS';
const w = (from: number, to: number) => ({ startMinute: H(from), endMinute: H(to) });

jest.setTimeout(60000);

describe('F1.7-A holiday policies and date exceptions (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, items: ItemsService, reservations: ReservationsService;
  let store: PublicService, settings: ScheduleSettingsService;
  const businesses: string[] = [];

  const newBiz = async () => {
    const slug = `f17a-${randomUUID()}`;
    const id = (await createBusinessFixture(prisma, { data: { name: 'F17A', slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id;
    businesses.push(id);
    return { id, slug };
  };
  const svc = async (businessId: string, durationMinutes = 60, extra: Record<string, unknown> = {}) => ((await items.create(businessId, {
    name: `F17A ${durationMinutes} ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes,
    requiresAppointment: true, allowWalkIn: true, schedule: allWeek, ...extra,
  } as any)) as any).id as string;
  const book = (businessId: string, itemId: string, date: string, startMinute: number) =>
    reservations.create(businessId, { itemId, date, startMinute } as any) as Promise<any>;
  const times = (businessId: string, itemId: string, date: string) => reservations.getAvailability(businessId, itemId, date);
  const active = (itemId: string, date: string) => prisma.reservation.count({ where: { itemId, date: asDate(date), status: { not: 'CANCELLED' } } });

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    items = app.get(ItemsService);
    reservations = app.get(ReservationsService);
    store = app.get(PublicService);
    settings = app.get(ScheduleSettingsService);
  }, 60000);
  beforeEach(() => freezeNoon());
  afterEach(() => jest.useRealTimers());
  afterAll(async () => {
    try {
      if (businesses.length) {
        await prisma.reservation.deleteMany({ where: { businessId: { in: businesses } } });
        await deleteBusinessFixtures(prisma, businesses);
      }
    } finally {
      // PrismaService does not disconnect on close; free this suite's pool for the suites run after it.
      await prisma?.$disconnect();
      await app?.close();
    }
  });

  it('migration defaults: existing and new businesses are NORMAL, services inherit (null), holidays keep the weekly schedule', async () => {
    const { id } = await newBiz();
    const s = await svc(id);
    expect(await settings.getHolidaySettings(id)).toEqual({ policy: 'NORMAL', windows: [] });
    expect(await settings.getItemHolidaySettings(id, s)).toMatchObject({ policy: null, windows: [], effective: { policy: 'NORMAL' } });
    expect((await times(id, s, HOLIDAY)).length).toBeGreaterThan(0);
    expect(settings.holidays('2027').holidays).toHaveLength(19);
    expect(() => settings.holidays('abc')).toThrow(BadRequestException);
  });

  it('policy read/update and validation; holiday config never reaches the public store', async () => {
    const { id, slug } = await newBiz();
    const s = await svc(id);
    await expect(settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [] } as any)).rejects.toBeInstanceOf(BadRequestException);
    await expect(settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(9, 12), w(11, 14)] } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(await settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(14, 18), w(9, 12)] } as any))
      .toEqual({ policy: 'SPECIAL', windows: [w(9, 12), w(14, 18)] });
    expect(await settings.getItemHolidaySettings(id, s)).toMatchObject({ policy: null, inherited: { policy: 'SPECIAL' }, effective: { policy: 'SPECIAL' } });
    // Switching away from SPECIAL drops the windows.
    expect(await settings.updateHolidaySettings(id, { policy: 'CLOSED', windows: [w(9, 12)] } as any)).toEqual({ policy: 'CLOSED', windows: [] });
    // Own service policy, then back to inheritance.
    expect(await settings.updateItemHolidaySettings(id, s, { policy: 'NORMAL' } as any)).toMatchObject({ policy: 'NORMAL', effective: { policy: 'NORMAL' } });
    expect(await settings.updateItemHolidaySettings(id, s, { policy: null } as any)).toMatchObject({ policy: null, effective: { policy: 'CLOSED' } });
    const listed = (await store.listPublicItems(slug)).data.find((i: any) => i.id === s) ?? {};
    expect(listed).not.toHaveProperty('holidayPolicy');
    expect(listed).not.toHaveProperty('holidayWindows');
  });

  it('exception CRUD: unique per date and scope, validation, delete restores the computed schedule', async () => {
    const { id } = await newBiz();
    const s = await svc(id);
    const closed = await settings.createException(id, { date: ORDINARY, closed: true, reason: ' Mantenimiento ' } as any);
    expect(closed).toEqual({ id: expect.any(String), itemId: null, date: ORDINARY, closed: true, windows: [], reason: 'Mantenimiento' });
    expect(await times(id, s, ORDINARY)).toEqual([]);
    await expect(settings.createException(id, { date: ORDINARY, closed: false, windows: [w(9, 10)] } as any)).rejects.toEqual(code('SCHEDULE_EXCEPTION_DUPLICATE'));
    // Service scope on the same date is a different scope and wins over the business one.
    const own = await settings.createException(id, { itemId: s, date: ORDINARY, closed: false, windows: [w(9, 11)] } as any);
    expect(await times(id, s, ORDINARY)).toEqual(['09:00', '10:00']);
    expect((await settings.listExceptions(id, { itemId: s })).map((e) => e.id).sort()).toEqual([closed.id, own.id].sort());
    expect(await settings.updateException(id, own.id, { windows: [w(10, 11)] } as any)).toMatchObject({ closed: false, windows: [w(10, 11)] });
    expect(await times(id, s, ORDINARY)).toEqual(['10:00']);
    await settings.deleteException(id, own.id);
    await settings.deleteException(id, closed.id);
    expect((await times(id, s, ORDINARY)).length).toBe(12);
    // Validation.
    await expect(settings.createException(id, { date: '2030-02-31', closed: true } as any)).rejects.toEqual(code('INVALID_DATE'));
    await expect(settings.createException(id, { date: '2030-06-17', closed: true } as any)).rejects.toEqual(code('SCHEDULE_EXCEPTION_PAST_DATE'));
    await expect(settings.createException(id, { date: ORDINARY, closed: true, windows: [w(9, 10)] } as any)).rejects.toEqual(code('INVALID_SCHEDULE_WINDOWS'));
    await expect(settings.createException(id, { date: ORDINARY, closed: false } as any)).rejects.toEqual(code('INVALID_SCHEDULE_WINDOWS'));
    await expect(settings.createException(id, { date: ORDINARY, closed: false, windows: [w(9, 12), w(10, 13)] } as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(await prisma.serviceScheduleException.count({ where: { businessId: id } })).toBe(0);
  });

  it('multi-business isolation: no access to exceptions or services of another business', async () => {
    const a = await newBiz();
    const b = await newBiz();
    const sb = await svc(b.id);
    const exB = await settings.createException(b.id, { date: ORDINARY, closed: true } as any);
    await expect(settings.updateException(a.id, exB.id, { closed: false, windows: [w(9, 10)] } as any)).rejects.toBeInstanceOf(NotFoundException);
    await expect(settings.deleteException(a.id, exB.id)).rejects.toBeInstanceOf(NotFoundException);
    await expect(settings.createException(a.id, { itemId: sb, date: ORDINARY, closed: true } as any)).rejects.toBeInstanceOf(NotFoundException);
    await expect(settings.updateItemHolidaySettings(a.id, sb, { policy: 'CLOSED' } as any)).rejects.toBeInstanceOf(NotFoundException);
    expect(await settings.listExceptions(a.id, {})).toEqual([]);
    expect(await prisma.serviceScheduleException.findUnique({ where: { id: exB.id } })).toMatchObject({ closed: true });
    // The composite FK refuses a cross-business row even if the API were bypassed.
    await expect(prisma.serviceScheduleException.create({ data: { businessId: a.id, itemId: sb, date: asDate(ORDINARY), closed: true } }))
      .rejects.toThrow();
    // A business-wide closure of B never affects A.
    const sa = await svc(a.id);
    expect((await times(a.id, sa, ORDINARY)).length).toBe(12);
  });

  it('CLOSED holiday: no public or internal booking, calendar skips it; existing bookings are kept', async () => {
    const { id, slug } = await newBiz();
    const s = await svc(id);
    const kept = await book(id, s, HOLIDAY_2, H(10)); // booked while NORMAL
    await expect(settings.updateHolidaySettings(id, { policy: 'CLOSED' } as any)).rejects.toEqual(code(AFFECTS));
    await reservations.cancel(id, kept.id);
    await settings.updateHolidaySettings(id, { policy: 'CLOSED' } as any);
    expect(await times(id, s, HOLIDAY)).toEqual([]);
    expect((await times(id, s, ORDINARY)).length).toBe(12);
    await expect(book(id, s, HOLIDAY, H(10))).rejects.toBeInstanceOf(BadRequestException);
    const publicDto = { itemId: s, customerName: 'Cliente', customerWhatsapp: '573001112233', date: HOLIDAY, startMinute: H(10), idempotencyKey: randomUUID() };
    await expect(store.createReservation(slug, publicDto as any)).rejects.toBeInstanceOf(BadRequestException);
    expect(await store.getAvailability(slug, s, HOLIDAY)).toEqual([]);
    const calendar = await store.getAvailabilityCalendar(slug, s, '2030-06');
    expect(calendar).not.toContain(HOLIDAY);
    expect(calendar).toContain(ORDINARY);
    expect(await active(s, HOLIDAY)).toBe(0);
  });

  it('SPECIAL holiday: only special windows are bookable (not added to the weekly ones)', async () => {
    const { id } = await newBiz();
    const s = await svc(id);
    await settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(9, 11), w(14, 15)] } as any);
    expect(await times(id, s, HOLIDAY)).toEqual(['09:00', '10:00', '14:00']);
    await expect(book(id, s, HOLIDAY, H(16))).rejects.toBeInstanceOf(BadRequestException);
    await expect(book(id, s, HOLIDAY, H(14))).resolves.toBeDefined();
    expect((await times(id, s, ORDINARY)).length).toBe(12);
  });

  it('changes that strand open bookings are rejected atomically with the affected list; nothing is written or cancelled', async () => {
    const { id } = await newBiz();
    const s = await svc(id);
    await settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(9, 13)] } as any);
    const r1 = await book(id, s, HOLIDAY, H(12));
    const r2 = await book(id, s, ORDINARY, H(15));
    const snapshot = () => prisma.reservation.findMany({ where: { businessId: id }, orderBy: { id: 'asc' } });
    const before = await snapshot();

    // Reduce the special schedule.
    const reduce = await settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(9, 11)] } as any).catch((e) => e);
    expect(reduce).toBeInstanceOf(ConflictException);
    expect(reduce.getResponse()).toMatchObject({ code: AFFECTS, total: 1, reservations: [{ id: r1.id, itemId: s, date: HOLIDAY, startMinute: H(12), endMinute: H(13), itemName: expect.stringContaining('F17A') }] });
    expect(await settings.getHolidaySettings(id)).toEqual({ policy: 'SPECIAL', windows: [w(9, 13)] });
    // SPECIAL -> CLOSED, and the service-level override.
    await expect(settings.updateHolidaySettings(id, { policy: 'CLOSED' } as any)).rejects.toEqual(code(AFFECTS));
    await expect(settings.updateItemHolidaySettings(id, s, { policy: 'CLOSED' } as any)).rejects.toEqual(code(AFFECTS));
    // Closing exception on an ordinary day (business and service scope).
    await expect(settings.createException(id, { date: ORDINARY, closed: true } as any)).rejects.toEqual(code(AFFECTS));
    await expect(settings.createException(id, { itemId: s, date: ORDINARY, closed: false, windows: [w(8, 12)] } as any)).rejects.toEqual(code(AFFECTS));
    expect(await prisma.serviceScheduleException.count({ where: { businessId: id } })).toBe(0);
    // Removing an opening exception that holds a booking.
    const open = await settings.createException(id, { date: HOLIDAY_3, closed: false, windows: [w(16, 18)] } as any);
    await book(id, s, HOLIDAY_3, H(17));
    await expect(settings.deleteException(id, open.id)).rejects.toEqual(code(AFFECTS));
    await expect(settings.updateException(id, open.id, { closed: true } as any)).rejects.toEqual(code(AFFECTS));
    expect(await prisma.serviceScheduleException.findUnique({ where: { id: open.id } })).toMatchObject({ closed: false });
    // Bookings untouched by every rejected attempt.
    expect((await snapshot()).filter((r) => before.some((b) => b.id === r.id))).toEqual(before);
    expect(before.map((r) => r.id).sort()).toEqual([r1.id, r2.id].sort());
    // Changes that keep every booking inside are accepted.
    await expect(settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(8, 13)] } as any)).resolves.toBeDefined();
  });

  it('rescheduling toward a holiday follows the effective schedule', async () => {
    const { id } = await newBiz();
    const s = await svc(id);
    await settings.updateHolidaySettings(id, { policy: 'SPECIAL', windows: [w(9, 11)] } as any);
    const r = await book(id, s, ORDINARY, H(15));
    await expect(reservations.reschedule(id, r.id, { date: HOLIDAY, startMinute: H(15), endMinute: H(16) })).rejects.toBeInstanceOf(BadRequestException);
    await expect(reservations.reschedule(id, r.id, { date: HOLIDAY, startMinute: H(9), endMinute: H(10) })).resolves.toBeDefined();
    expect(await active(s, HOLIDAY)).toBe(1);
  });

  it('concurrency: booking vs service policy change never leaves a booking on a closed holiday', async () => {
    const { id } = await newBiz();
    for (let i = 0; i < 8; i++) {
      const s = await svc(id);
      const [booking, change] = await Promise.allSettled([
        book(id, s, HOLIDAY, H(10)),
        settings.updateItemHolidaySettings(id, s, { policy: 'CLOSED' } as any),
      ]);
      const policy = (await prisma.item.findUniqueOrThrow({ where: { id: s } })).holidayPolicy;
      const booked = await active(s, HOLIDAY);
      // Exactly one wins: either the booking (and the change is rejected with the domain error) or the closure.
      expect(policy === 'CLOSED' && booked > 0).toBe(false);
      expect(booking.status === 'fulfilled' || change.status === 'fulfilled').toBe(true);
      // The loser fails with a domain error: the closure with AFFECTS, the booking as outside the schedule.
      if (change.status === 'rejected') expect(change.reason).toEqual(code(AFFECTS));
      if (booking.status === 'rejected') expect(booking.reason).toBeInstanceOf(BadRequestException);
    }
  });

  it('concurrency: booking vs business policy change and vs closing exception', async () => {
    for (let i = 0; i < 4; i++) {
      const { id } = await newBiz();
      const s = await svc(id);
      const [, change] = await Promise.allSettled([book(id, s, HOLIDAY, H(11)), settings.updateHolidaySettings(id, { policy: 'CLOSED' } as any)]);
      const closedNow = (await settings.getHolidaySettings(id)).policy === 'CLOSED';
      expect(closedNow && (await active(s, HOLIDAY)) > 0).toBe(false);
      if (change.status === 'rejected') expect(change.reason).toEqual(code(AFFECTS));

      const [, ex] = await Promise.allSettled([book(id, s, ORDINARY, H(11)), settings.createException(id, { date: ORDINARY, closed: true } as any)]);
      const exceptionNow = await prisma.serviceScheduleException.count({ where: { businessId: id, date: asDate(ORDINARY) } });
      expect(exceptionNow > 0 && (await active(s, ORDINARY)) > 0).toBe(false);
      if (ex.status === 'rejected') expect(ex.reason).toEqual(code(AFFECTS));
    }
  });

  it('concurrency (deterministic): a change waits for an uncommitted booking and then rejects it', async () => {
    const availability = app.get(AvailabilityService);
    const attempts: Array<[string, (id: string) => Promise<unknown>]> = [
      [ORDINARY, (id) => settings.createException(id, { date: ORDINARY, closed: true } as any)],
      [HOLIDAY, (id) => settings.updateHolidaySettings(id, { policy: 'CLOSED' } as any)],
    ];
    for (const [date, change] of attempts) {
      const { id } = await newBiz();
      const s = await svc(id);
      let release!: () => void, booked!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const ready = new Promise<void>((r) => { booked = r; });
      const booking = prisma.$transaction(async (tx) => {
        const slot = await availability.reserveSlot(tx, { businessId: id, itemId: s, date, startMinute: H(10) });
        await tx.reservation.create({ data: { businessId: id, itemId: s, date: slot.date, startMinute: slot.startMinute, endMinute: slot.endMinute, status: 'CONFIRMED', commercialPolicyVersion: 2 } });
        booked();
        await gate; // the booking is written but not committed
      }, { timeout: 20000 });
      await ready;
      let settled = false;
      const pending = change(id).finally(() => { settled = true; });
      pending.catch(() => undefined);
      let blocked: boolean;
      try {
        await new Promise((r) => setTimeout(r, 500));
        blocked = !settled;
      } finally {
        // Always commit the open booking: a failed assertion must never leave it idle in transaction.
        release();
        await booking;
      }
      expect(blocked).toBe(true); // the change waited for the booking's service lock
      await expect(pending).rejects.toEqual(code(AFFECTS));
      expect(await active(s, date)).toBe(1);
    }
  });

  it('shared group on a holiday: different special windows, one capacity, no overlapping bookings', async () => {
    const { id } = await newBiz();
    const corte = await svc(id, 60);
    const barba = await svc(id, 30);
    await items.update(id, corte, { sharedSchedule: { itemIds: [barba], previousItemIds: [] } } as any);
    await settings.updateItemHolidaySettings(id, corte, { policy: 'SPECIAL', windows: [w(9, 13)] } as any);
    await settings.updateItemHolidaySettings(id, barba, { policy: 'SPECIAL', windows: [w(10, 15)] } as any);
    expect(await times(id, corte, HOLIDAY)).toEqual(['09:00', '10:00', '11:00', '12:00']);
    await book(id, corte, HOLIDAY, H(10));
    expect(await times(id, barba, HOLIDAY)).not.toContain('10:30');
    await expect(book(id, barba, HOLIDAY, H(10, 30))).rejects.toBeInstanceOf(ConflictException);
    await expect(book(id, barba, HOLIDAY, H(11))).resolves.toBeDefined();
    // Concurrent members racing for the same holiday slot: exactly one wins.
    const results = await Promise.allSettled([book(id, corte, HOLIDAY, H(12)), book(id, barba, HOLIDAY, H(12))]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rows = await prisma.reservation.findMany({ where: { itemId: { in: [corte, barba] }, date: asDate(HOLIDAY), status: { not: 'CANCELLED' } }, orderBy: { startMinute: 'asc' } });
    for (let i = 1; i < rows.length; i++) expect(rows[i].startMinute).toBeGreaterThanOrEqual(rows[i - 1].endMinute);
    // Changing one member's policy only checks that member's bookings (barba has 11:00, corte has 10:00 and maybe 12:00).
    await expect(settings.updateItemHolidaySettings(id, barba, { policy: 'CLOSED' } as any)).rejects.toEqual(code(AFFECTS));
    expect((await prisma.item.findUniqueOrThrow({ where: { id: barba } })).scheduleGroupId).toBeTruthy();
  });
});
