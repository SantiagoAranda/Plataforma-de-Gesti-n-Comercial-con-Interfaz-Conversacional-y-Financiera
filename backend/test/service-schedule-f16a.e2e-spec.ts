import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import { AvailabilityService } from '../src/availability/availability.service';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';

// "Now" is frozen at 2030-06-18 (Tue) 12:00 Bogotá. 2030-06-19 is a Wednesday, 2030-06-20 a Thursday.
const WED = '2030-06-19';
const THU = '2030-06-20';
const freezeNoon = () => jest.useFakeTimers({
  now: new Date('2030-06-18T17:00:00Z'),
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance'],
});
const code = (c: string) => ({ response: expect.objectContaining({ code: c }) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('F1.6-A schedules: explicit days off, legacy business hours, archive locking (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, items: ItemsService, reservations: ReservationsService, availability: AvailabilityService;
  let biz: string;
  const wedOnly = [{ weekday: 'WED' as const, startMinute: 480, endMinute: 720 }];
  const ownService = (schedule: any = wedOnly) => items.create(biz, {
    name: `F16A ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes: 60, requiresAppointment: true, schedule,
  } as any);
  const ownWindows = (itemId: string) => prisma.serviceScheduleWindow.count({ where: { businessId: biz, itemId } });

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    items = app.get(ItemsService);
    reservations = app.get(ReservationsService);
    availability = app.get(AvailabilityService);
    const slug = `f16a-${randomUUID()}`;
    biz = (await createBusinessFixture(prisma, { data: { name: 'F16A', slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id;
    // Legacy business-wide hours (itemId null) on Wednesday and Thursday.
    await prisma.serviceScheduleWindow.createMany({
      data: ['WED', 'THU'].map((weekday) => ({ businessId: biz, itemId: null, weekday: weekday as any, startMinute: 540, endMinute: 1020 })),
    });
  }, 60000);
  beforeEach(() => freezeNoon());
  afterEach(() => jest.useRealTimers());
  afterAll(async () => {
    if (biz) {
      await prisma.reservation.deleteMany({ where: { businessId: biz } });
      await deleteBusinessFixtures(prisma, [biz]);
    }
    await app?.close();
  });

  it('all days off (explicit []) is rejected on create and update; nothing falls back to business hours', async () => {
    await expect(ownService([])).rejects.toMatchObject(code('SERVICE_SCHEDULE_REQUIRED'));
    const item = await ownService();
    await expect(items.update(biz, item.id, { schedule: [] } as any)).rejects.toMatchObject(code('SERVICE_SCHEDULE_REQUIRED'));
    expect(await ownWindows(item.id)).toBe(1);
  });

  it('a day off of an own schedule is not bookable even if the business hours cover it', async () => {
    const item = await ownService();
    expect(await reservations.getAvailability(biz, item.id, THU)).toEqual([]);
    await expect(reservations.create(biz, { itemId: item.id, date: THU, startMinute: 600 } as any)).rejects.toThrow();
    expect((await reservations.getAvailability(biz, item.id, WED))[0]).toBe('08:00');
  });

  it('legacy service: edits without schedule keep the inherited origin; adopting writes own windows', async () => {
    const legacy = await items.create(biz, {
      name: `F16A legacy ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes: 60, requiresAppointment: true,
    } as any);
    expect(await ownWindows(legacy.id)).toBe(0);
    const detail: any = await items.findOne(biz, legacy.id);
    expect(detail.schedule).toEqual([]);
    expect(detail.inheritedSchedule).toEqual([
      { weekday: 'WED', startMinute: 540, endMinute: 1020 },
      { weekday: 'THU', startMinute: 540, endMinute: 1020 },
    ]);

    await items.update(biz, legacy.id, { name: 'Renombrado', price: 12000, durationMinutes: 60 } as any);
    expect(await ownWindows(legacy.id)).toBe(0);
    expect((await reservations.getAvailability(biz, legacy.id, THU))[0]).toBe('09:00');

    // «Usar como horario propio» sends an explicit schedule; from then on business hours no longer apply.
    await items.update(biz, legacy.id, { schedule: wedOnly } as any);
    expect(await ownWindows(legacy.id)).toBe(1);
    expect(((await items.findOne(biz, legacy.id)) as any).inheritedSchedule).toEqual([]);
    expect(await reservations.getAvailability(biz, legacy.id, THU)).toEqual([]);
  });

  it('archiving waits for an in-flight booking; later bookings are rejected; reactivation keeps reservations', async () => {
    const item = await ownService();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const inside = new Promise<void>((r) => (locked = r));

    const booking = prisma.$transaction(async (tx) => {
      const slot = await availability.reserveSlot(tx, { businessId: biz, itemId: item.id, date: WED, startMinute: 480 });
      locked();
      await gate;
      return tx.reservation.create({ data: { businessId: biz, itemId: item.id, date: slot.date, startMinute: slot.startMinute, endMinute: slot.endMinute } });
    }, { timeout: 15000 });

    await inside;
    let archived = false;
    const archive = items.setStatus(biz, item.id, 'INACTIVE' as any).then(() => { archived = true; });
    await sleep(400);
    expect(archived).toBe(false); // blocked behind the booking's FOR SHARE lock
    release();
    const reservation = await booking;
    await archive;

    await expect(reservations.create(biz, { itemId: item.id, date: WED, startMinute: 600 } as any)).rejects.toThrow();
    expect(await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).toMatchObject({ status: reservation.status, startMinute: 480 });

    await items.setStatus(biz, item.id, 'ACTIVE' as any);
    expect(await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).toMatchObject({ status: reservation.status, startMinute: 480 });
    // The archived-period reservation still occupies its slot after reactivation.
    expect(await reservations.getAvailability(biz, item.id, WED)).not.toContain('08:00');
    await expect(reservations.create(biz, { itemId: item.id, date: WED, startMinute: 600 } as any)).resolves.toBeTruthy();
  });

  it('concurrent archive and bookings: each booking either commits before the archive or is rejected as inactive', async () => {
    const item = await ownService();
    const starts = [480, 540, 600, 660];
    const results = await Promise.allSettled([
      ...starts.map((startMinute) => reservations.create(biz, { itemId: item.id, date: WED, startMinute } as any)),
      items.setStatus(biz, item.id, 'INACTIVE' as any),
    ]);
    expect(results.at(-1)!.status).toBe('fulfilled');
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).status).toBe('INACTIVE');
    // updatedAt is stamped before the lock wait, so ordering is checked through outcomes, not timestamps.
    const created = await prisma.reservation.findMany({ where: { businessId: biz, itemId: item.id } });
    expect(created).toHaveLength(results.slice(0, -1).filter((r) => r.status === 'fulfilled').length);
    for (const [i, r] of results.slice(0, -1).entries()) {
      if (r.status === 'rejected') expect(String((r.reason as Error).message)).toMatch(/no está disponible para nuevas reservas/);
      else expect(created.some((c) => c.startMinute === starts[i])).toBe(true);
    }
  });
});
