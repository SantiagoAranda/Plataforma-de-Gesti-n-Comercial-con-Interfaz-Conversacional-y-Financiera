import { ConflictException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Weekday } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import { PublicService } from '../src/public/public.service';
import { SalesService } from '../src/sales/sales.service';
import { agendaLockKey } from '../src/availability/availability.service';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';

// "Now" is frozen at 2030-06-18 (Tue) 12:00 Bogotá. 2030-06-17 is past (Mon); 2030-06-19 (Wed) is future.
const MON = '2030-06-17';
const WED = '2030-06-19';
const THU = '2030-06-20';
const freezeNoon = () => jest.useFakeTimers({
  now: new Date('2030-06-18T17:00:00Z'),
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance'],
});
const H = (h: number, m = 0) => h * 60 + m;
const asDate = (key: string) => new Date(`${key}T00:00:00.000Z`);
const allWeek = (start = H(8), end = H(20)) => Object.values(Weekday).map((weekday) => ({ weekday, startMinute: start, endMinute: end }));
const outcome = (results: PromiseSettledResult<unknown>[]) => ({
  fulfilled: results.filter((r) => r.status === 'fulfilled'),
  rejected: results.filter((r): r is PromiseRejectedResult => r.status === 'rejected'),
});

describe('F1.6-B shared schedule groups: one occupancy across services (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, items: ItemsService, reservations: ReservationsService, publicStore: PublicService, sales: SalesService;
  let bizA: string, bizB: string, slugA: string;

  const service = async (businessId: string, durationMinutes: number, schedule = allWeek(), group?: string) => {
    const item: any = await items.create(businessId, {
      name: `F16B ${durationMinutes} ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes,
      requiresAppointment: true, allowWalkIn: true, schedule,
    } as any);
    if (group) await prisma.item.update({ where: { id: item.id }, data: { scheduleGroupId: group } });
    return item.id as string;
  };
  const newGroup = () => `grp-${randomUUID()}`;
  const book = (itemId: string, date: string, startMinute: number, businessId = bizA) =>
    reservations.create(businessId, { itemId, date, startMinute } as any) as Promise<any>;
  const publicBook = (itemId: string, date: string, startMinute: number) => publicStore.createReservation(slugA, {
    itemId, date, startMinute, customerName: 'Cliente F16B', customerWhatsapp: '573001112233', idempotencyKey: randomUUID(),
  } as any) as Promise<any>;
  const manualSale = (itemId: string, scheduledAt: string, extra: Record<string, unknown> = {}) => sales.create(bizA, {
    origin: 'MANUAL', type: 'SERVICIO', status: 'PENDIENTE', paymentMethod: 'CASH', customerName: 'Venta F16B',
    scheduledAt, items: [{ itemId, quantity: 1 }], idempotencyKey: randomUUID(), ...extra,
  } as any) as Promise<any>;
  const slots = (itemId: string, date: string, businessId = bizA) => reservations.getAvailability(businessId, itemId, date) as Promise<string[]>;
  /** Active bookings of the given services on one day, as [start,end) pairs sorted by start. */
  const occupied = async (itemIds: string[], date: string, businessId = bizA) => (await prisma.reservation.findMany({
    where: { businessId, itemId: { in: itemIds }, date: asDate(date), status: { not: 'CANCELLED' } },
    orderBy: { startMinute: 'asc' }, select: { startMinute: true, endMinute: true },
  })).map((r) => [r.startMinute, r.endMinute]);
  const noOverlap = (ranges: number[][]) => ranges.every((r, i) => i === 0 || ranges[i - 1][1] <= r[0]);

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    items = app.get(ItemsService);
    reservations = app.get(ReservationsService);
    publicStore = app.get(PublicService);
    sales = app.get(SalesService);
    // Same chart the retrospective e2e suites use: completing a retrospective sale posts accounting.
    const puc: Array<[string, string, string?]> = [
      ['1', 'Activo'], ['11', 'Disponible', '1'], ['1105', 'Caja', '11'], ['110505', 'Caja General', '1105'],
      ['1110', 'Bancos', '11'], ['111005', 'Moneda nacional', '1110'], ['13', 'Deudores', '1'], ['1355', 'Anticipos de impuestos', '13'],
      ['4', 'Ingresos'], ['41', 'Operacionales', '4'], ['4135', 'Comercio', '41'], ['413595', 'Venta de otros productos', '4135'],
      ['4170', 'Otras actividades de servicios', '41'], ['417095', 'Actividades conexas', '4170'],
      ['14', 'Inventarios', '1'], ['1435', 'Mercancías no fabricadas', '14'], ['6', 'Costos de ventas'], ['61', 'Costo de ventas', '6'], ['6135', 'Comercio', '61'],
    ];
    for (const [c, name, parent] of puc) {
      if (c.length === 1) await prisma.pucClase.upsert({ where: { code: c }, create: { code: c, name }, update: {} });
      else if (c.length === 2) await prisma.pucGrupo.upsert({ where: { code: c }, create: { code: c, name, claseCode: parent! }, update: {} });
      else if (c.length === 4) await prisma.pucCuenta.upsert({ where: { code: c }, create: { code: c, name, grupoCode: parent! }, update: {} });
      else await prisma.pucSubcuenta.upsert({ where: { code: c }, create: { code: c, name, cuentaCode: parent!, active: true }, update: {} });
    }
    const make = async (name: string) => {
      const slug = `f16b-${randomUUID()}`;
      return { id: (await createBusinessFixture(prisma, { data: { name, slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id, slug };
    };
    const a = await make('F16B A');
    bizA = a.id; slugA = a.slug;
    bizB = (await make('F16B B')).id;
  }, 60000);
  beforeEach(() => freezeNoon());
  afterEach(() => jest.useRealTimers());
  afterAll(async () => {
    const ids = [bizA, bizB].filter(Boolean);
    if (ids.length) {
      await prisma.inventoryMovement.deleteMany({ where: { businessId: { in: ids } } });
      await prisma.accountingMovement.deleteMany({ where: { businessId: { in: ids } } });
      await prisma.reservation.deleteMany({ where: { businessId: { in: ids } } });
      await deleteBusinessFixtures(prisma, ids);
    }
    await app?.close();
  });

  it('migration: CHECK rejects groups on products and on services without agenda; API cannot remove the agenda of a member', async () => {
    const product: any = await items.create(bizA, { name: `F16B producto ${randomUUID().slice(0, 6)}`, type: 'PRODUCT', price: 1000 } as any);
    await expect(prisma.item.update({ where: { id: product.id }, data: { scheduleGroupId: newGroup() } })).rejects.toThrow(/scheduleGroupId_appointment_service_check/);
    const member = await service(bizA, 60, allWeek(), newGroup());
    await expect(prisma.item.update({ where: { id: member, }, data: { requiresAppointment: false } })).rejects.toThrow(/scheduleGroupId_appointment_service_check/);
    await expect(items.update(bizA, member, { requiresAppointment: false, price: 10000 } as any)).rejects.toMatchObject({ response: expect.objectContaining({ code: 'SERVICE_IN_SHARED_SCHEDULE' }) });
    expect((await prisma.item.findUniqueOrThrow({ where: { id: member } })).requiresAppointment).toBe(true);
    // Ungrouped services keep F1.5 behaviour: the agenda can still be switched off.
    const solo = await service(bizA, 60);
    await expect(items.update(bizA, solo, { requiresAppointment: false, price: 10000 } as any)).resolves.toMatchObject({ requiresAppointment: false });
  });

  it('two services with different durations: partial overlaps are rejected, contiguous intervals are allowed', async () => {
    const g = newGroup();
    const s60 = await service(bizA, 60, allWeek(), g);
    const s90 = await service(bizA, 90, allWeek(), g);
    await book(s60, WED, H(10)); // 10:00-11:00
    // 90-min grid is hourly: 09:00 (9:00-10:30) and 10:00 overlap; 08:00 ends 09:30 and 11:00 starts at the end.
    const free90 = await slots(s90, WED);
    expect(free90).toEqual(expect.arrayContaining(['08:00', '11:00']));
    expect(free90).not.toContain('09:00');
    expect(free90).not.toContain('10:00');
    await expect(book(s90, WED, H(9))).rejects.toBeInstanceOf(ConflictException);
    await expect(book(s90, WED, H(11))).resolves.toMatchObject({ startMinute: H(11), endMinute: H(12, 30) });
    // Back from the other side: the 90-min booking blocks 60-min starts at 11:00 and 12:00 only.
    const free60 = await slots(s60, WED);
    expect(free60).not.toContain('11:00');
    expect(free60).not.toContain('12:00');
    expect(free60).toContain('13:00');
    expect(free60).toContain('09:00');
    expect(noOverlap(await occupied([s60, s90], WED))).toBe(true);
  });

  it('three members share one capacity (transitive) and each keeps its own schedule', async () => {
    const g = newGroup();
    const morning = await service(bizA, 60, allWeek(H(8), H(12)), g);
    const afternoon = await service(bizA, 30, allWeek(H(14), H(18)), g);
    const allDay = await service(bizA, 60, allWeek(), g);
    await book(morning, THU, H(10));
    // allDay is blocked by the morning booking; afternoon never offers morning hours.
    expect(await slots(allDay, THU)).not.toContain('10:00');
    expect((await slots(afternoon, THU)).every((t) => t >= '14:00')).toBe(true);
    await expect(book(afternoon, THU, H(10))).rejects.toThrow(); // outside its own schedule
    await book(afternoon, THU, H(15)); // 15:00-15:30
    expect(await slots(allDay, THU)).not.toContain('15:00');
    expect(await slots(morning, THU)).toContain('11:00'); // untouched by the afternoon booking
    await expect(book(allDay, THU, H(15))).rejects.toBeInstanceOf(ConflictException);
    // An unrelated service of the same business is not affected.
    const outsider = await service(bizA, 60);
    await expect(book(outsider, THU, H(10))).resolves.toBeDefined();
  });

  it('simultaneous bookings on different members of a group: exactly one wins (public, internal and Sales)', async () => {
    const g = newGroup();
    const s60 = await service(bizA, 60, allWeek(), g);
    const s90 = await service(bizA, 90, allWeek(), g);
    const date = '2030-06-21';
    const results = await Promise.allSettled([
      ...Array.from({ length: 3 }, () => publicBook(s60, date, H(10))), // 10:00-11:00
      ...Array.from({ length: 3 }, () => book(s90, date, H(10))), // 10:00-11:30
      ...Array.from({ length: 3 }, () => book(s60, date, H(11))), // 11:00-12:00 overlaps only the 90
      ...Array.from({ length: 2 }, () => manualSale(s90, `${date}T10:00`)),
    ]);
    const { rejected } = outcome(results);
    for (const r of rejected) expect(r.reason).toBeInstanceOf(ConflictException);
    const ranges = await occupied([s60, s90], date);
    expect(noOverlap(ranges)).toBe(true);
    // Either 10:00-11:00 + 11:00-12:00 (two bookings) or one 90-min booking won; never more.
    expect(ranges.length).toBeGreaterThanOrEqual(1);
    expect(ranges.length).toBeLessThanOrEqual(2);
    // Every Sales order that exists owns its mirror: no orphan order from a lost race.
    const orders = await prisma.order.findMany({ where: { businessId: bizA, customerName: 'Venta F16B', items: { some: { itemId: s90 } } } });
    for (const order of orders) expect(await prisma.reservation.findUnique({ where: { id: order.id } })).not.toBeNull();
  });

  it('many concurrent rounds never leave two overlapping bookings in a group', async () => {
    const g = newGroup();
    const members = [await service(bizA, 60, allWeek(), g), await service(bizA, 45, allWeek(), g), await service(bizA, 30, allWeek(), g)];
    const days = ['2030-06-24', '2030-06-25', '2030-06-26', '2030-06-27'];
    for (const date of days) {
      // Every start is on its service's grid (60 -> hourly, 45 and 30 -> every 30 min), around 10:00.
      const attempts = [
        book(members[0], date, H(10)), book(members[1], date, H(10, 30)), book(members[2], date, H(10, 30)),
        book(members[1], date, H(11)), book(members[2], date, H(10)), book(members[0], date, H(11)),
        publicBook(members[2], date, H(10, 30)), publicBook(members[0], date, H(10)),
      ];
      const { rejected } = outcome(await Promise.allSettled(attempts));
      for (const r of rejected) expect(r.reason).toBeInstanceOf(ConflictException);
      expect(noOverlap(await occupied(members, date))).toBe(true);
    }
  });

  it('reschedules respect the group: blocked target, freed source and races against new bookings', async () => {
    const g = newGroup();
    const a = await service(bizA, 60, allWeek(), g);
    const b = await service(bizA, 60, allWeek(), g);
    const moving = await book(a, THU, H(9));
    await book(b, WED, H(10));
    await expect(reservations.reschedule(bizA, moving.id, { date: WED, startMinute: H(10) } as any)).rejects.toBeInstanceOf(ConflictException);
    // Moving out of THU 09:00 frees it for the other member.
    await reservations.reschedule(bizA, moving.id, { date: WED, startMinute: H(14) } as any);
    await expect(book(b, THU, H(9))).resolves.toBeDefined();
    // Race: the reschedule into WED 16:00 against two new bookings of the other member at 16:00.
    const results = await Promise.allSettled([
      reservations.reschedule(bizA, moving.id, { date: WED, startMinute: H(16) } as any),
      book(b, WED, H(16)), book(b, WED, H(16)),
    ]);
    expect(outcome(results).fulfilled).toHaveLength(1);
    expect(noOverlap(await occupied([a, b], WED))).toBe(true);
  });

  it('Sales: mirror reservations count for the group, moves are checked, and a detached mirror revives only if free', async () => {
    const g = newGroup();
    const a = await service(bizA, 60, allWeek(), g);
    const b = await service(bizA, 60, allWeek(), g);
    const product: any = await items.create(bizA, { name: `F16B extra ${randomUUID().slice(0, 6)}`, type: 'PRODUCT', price: 1000 } as any);
    const order = await manualSale(a, `${WED}T09:00`); // mirror 09:00-10:00
    await expect(book(b, WED, H(9))).rejects.toBeInstanceOf(ConflictException);
    await book(b, WED, H(11));
    await expect(sales.update(bizA, order.id, { scheduledAt: `${WED}T11:00` } as any)).rejects.toBeInstanceOf(ConflictException);
    // Detach: adding a product cancels the mirror (controlled detach) and frees 09:00.
    await sales.update(bizA, order.id, { items: [{ itemId: a, quantity: 1 }, { itemId: product.id, quantity: 1 }] } as any);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
    await book(b, WED, H(9));
    // Reattaching revives the mirror through the same group check.
    await expect(sales.update(bizA, order.id, { items: [{ itemId: a, quantity: 1 }], scheduledAt: `${WED}T09:00` } as any)).rejects.toBeInstanceOf(ConflictException);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
    await sales.update(bizA, order.id, { items: [{ itemId: a, quantity: 1 }], scheduledAt: `${WED}T15:00` } as any);
    expect(await prisma.reservation.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ startMinute: H(15) });
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: order.id } })).status).not.toBe('CANCELLED');
    expect(noOverlap(await occupied([a, b], WED))).toBe(true);
  });

  it('retrospective registrations: a past start must be free across the group', async () => {
    const g = newGroup();
    const a = await service(bizA, 60, allWeek(), g);
    const b = await service(bizA, 60, allWeek(), g);
    await manualSale(a, `${MON}T10:00`, { status: 'CERRADO', serviceProvided: true }); // 10:00-11:00
    await expect(manualSale(b, `${MON}T10:30`, { status: 'CERRADO', serviceProvided: true })).rejects.toBeInstanceOf(ConflictException);
    await expect(manualSale(b, `${MON}T11:00`, { status: 'CERRADO', serviceProvided: true })).resolves.toMatchObject({ status: 'COMPLETED' });
    expect(noOverlap(await occupied([a, b], MON))).toBe(true);
  });

  it('archived members still occupy the group; reactivation keeps their reservations', async () => {
    const g = newGroup();
    const a = await service(bizA, 60, allWeek(), g);
    const b = await service(bizA, 60, allWeek(), g);
    await book(a, THU, H(13));
    await items.remove(bizA, a);
    expect((await prisma.item.findUniqueOrThrow({ where: { id: a } })).status).toBe('INACTIVE');
    expect(await slots(b, THU)).not.toContain('13:00');
    await expect(book(b, THU, H(13))).rejects.toBeInstanceOf(ConflictException);
    await items.setStatus(bizA, a, 'ACTIVE' as any);
    expect(await occupied([a], THU)).toEqual([[H(13), H(14)]]);
    await expect(book(b, THU, H(13))).rejects.toBeInstanceOf(ConflictException);
  });

  it('multitenant: the same group id in another business is a different resource', async () => {
    const g = newGroup();
    const a = await service(bizA, 60, allWeek(), g);
    const foreign = await service(bizB, 60, allWeek(), g);
    await book(foreign, WED, H(17), bizB);
    expect(await slots(a, WED)).toContain('17:00');
    const results = await Promise.allSettled([book(a, WED, H(18)), book(foreign, WED, H(18), bizB)]);
    expect(outcome(results).fulfilled).toHaveLength(2);
    expect(agendaLockKey({ businessId: bizA, itemId: a, date: asDate(WED), scheduleGroupId: g }))
      .not.toBe(agendaLockKey({ businessId: bizB, itemId: foreign, date: asDate(WED), scheduleGroupId: g }));
    // A service of B can never be booked through business A.
    await expect(book(foreign, WED, H(10))).rejects.toThrow();
  });

  it('ungrouped services keep their own agenda (F1.6-A behaviour unchanged)', async () => {
    const a = await service(bizA, 60);
    const b = await service(bizA, 60);
    await book(a, WED, H(10));
    await expect(book(b, WED, H(10))).resolves.toBeDefined();
    expect(agendaLockKey({ businessId: bizA, itemId: a, date: asDate(WED), scheduleGroupId: null })).toBe(`sactec:agenda:${bizA}:item:${a}:${WED}`);
  });
});
