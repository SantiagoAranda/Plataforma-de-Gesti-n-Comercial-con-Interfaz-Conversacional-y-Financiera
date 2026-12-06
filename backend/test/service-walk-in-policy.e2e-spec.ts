import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Weekday } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { SalesService } from '../src/sales/sales.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import { lockItemConfiguration } from '../src/items/item-service-policy';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';

// "Now" is frozen at 2030-06-18 12:00 (Bogotá) so past, in-progress and future starts are deterministic.
const TODAY = '2030-06-18';
const freezeNoon = (iso = '2030-06-18T17:00:00Z') => jest.useFakeTimers({
  now: new Date(iso),
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance'],
});
const code = (c: string) => ({ response: expect.objectContaining({ code: c }) });

describe('F1.8 «Añadir sin cita previa» (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, items: ItemsService, sales: SalesService, reservations: ReservationsService;
  let bizA: string, bizB: string;
  const schedule = Object.values(Weekday).map((weekday) => ({ weekday, startMinute: 480, endMinute: 1200 }));

  const service = (businessId: string, allowWalkIn?: boolean) => items.create(businessId, {
    name: `Servicio F18 ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 20000, durationMinutes: 60,
    requiresAppointment: true, ...(allowWalkIn === undefined ? {} : { allowWalkIn }), schedule,
  });
  const manual = (businessId: string, itemId: string, scheduledAt: string, extra: Record<string, unknown> = {}) =>
    sales.create(businessId, {
      origin: 'MANUAL', type: 'SERVICIO', status: 'CERRADO', paymentMethod: 'CASH', customerName: 'Cliente F18',
      scheduledAt, items: [{ itemId, quantity: 1 }], idempotencyKey: randomUUID(), ...extra,
    } as any) as Promise<any>;
  const retro = (businessId: string, itemId: string, scheduledAt: string, extra: Record<string, unknown> = {}) =>
    manual(businessId, itemId, scheduledAt, { serviceProvided: true, ...extra });
  const footprint = async (businessId: string, itemId: string) => ({
    orders: await prisma.order.count({ where: { businessId, items: { some: { itemId } } } }),
    reservations: await prisma.reservation.count({ where: { businessId, itemId } }),
    accounting: await prisma.accountingMovement.count({ where: { businessId } }),
    inventory: await prisma.inventoryMovement.count({ where: { businessId } }),
  });

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    items = app.get(ItemsService);
    sales = app.get(SalesService);
    reservations = app.get(ReservationsService);
    // Same chart the retrospective e2e suites use (cash, banks, income, inventory and cost of sales).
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
    const biz = async (name: string) => {
      const slug = `f18-${name}-${randomUUID()}`;
      return (await createBusinessFixture(prisma, { data: { name: `F18 ${name}`, slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id;
    };
    bizA = await biz('a');
    bizB = await biz('b');
  }, 60000);
  beforeEach(() => freezeNoon());
  afterEach(() => jest.useRealTimers());
  afterAll(async () => {
    for (const businessId of [bizA, bizB].filter(Boolean)) {
      await prisma.inventoryMovement.deleteMany({ where: { businessId } });
      await prisma.accountingMovement.deleteMany({ where: { businessId } });
      await prisma.reservation.deleteMany({ where: { businessId } });
      await prisma.order.deleteMany({ where: { businessId } });
    }
    await deleteBusinessFixtures(prisma, [bizA, bizB].filter(Boolean));
    await app?.close();
  });

  it('new form services start without walk-ins; API clients that omit the field keep the F1.5 default', async () => {
    expect(await service(bizA, false)).toMatchObject({ requiresAppointment: true, allowWalkIn: false });
    expect(await service(bizA)).toMatchObject({ requiresAppointment: true, allowWalkIn: true });
  });

  it('disabled: rejects past and in-progress walk-ins without writing anything; future bookings still work', async () => {
    const item = await service(bizA, false);
    const before = await footprint(bizA, item.id);
    await expect(retro(bizA, item.id, '2030-06-17T10:00')).rejects.toMatchObject(code('WALK_IN_NOT_ALLOWED'));
    await expect(retro(bizA, item.id, `${TODAY}T09:00`)).rejects.toMatchObject(code('WALK_IN_NOT_ALLOWED'));
    // In progress (started 11:30, ends 12:30): still a start before now, so it is a walk-in.
    await expect(manual(bizA, item.id, `${TODAY}T11:30`)).rejects.toMatchObject(code('WALK_IN_NOT_ALLOWED'));
    expect(await footprint(bizA, item.id)).toEqual(before);
    // No historical suggestions either: only future availability is offered.
    expect(await sales.getManualServiceTimes(bizA, item.id, '2030-06-17')).toEqual([]);
    expect((await sales.getManualServiceTimes(bizA, item.id, TODAY)).every((s: any) => s.kind === 'AVAILABLE')).toBe(true);

    const future: any = await manual(bizA, item.id, `${TODAY}T14:00`);
    expect(await prisma.reservation.findUniqueOrThrow({ where: { id: future.id } })).toMatchObject({ status: 'CONFIRMED', commercialPolicyVersion: 2 });
    const booked: any = await reservations.create(bizA, { itemId: item.id, date: '2030-06-19', startMinute: 600 } as any);
    expect(booked.status).toBe('CONFIRMED');
  });

  it('enabled: keeps the retrospective registration unchanged', async () => {
    const item = await service(bizA, true);
    const created = await retro(bizA, item.id, '2030-06-17T10:00');
    expect(created).toMatchObject({ status: 'COMPLETED', reservationStatus: 'COMPLETED', commercialPolicyVersion: 2 });
    const inProgress: any = await manual(bizA, item.id, `${TODAY}T11:30`);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: inProgress.id } })).status).toBe('CONFIRMED');
  });

  it('disabled: completing an existing reservation is still allowed', async () => {
    const item = await service(bizA, false);
    const booked: any = await reservations.create(bizA, { itemId: item.id, date: TODAY, startMinute: 780 } as any);
    const mirror: any = await manual(bizA, item.id, `${TODAY}T15:00`);
    freezeNoon('2030-06-18T21:00:00Z'); // 16:00 Bogotá: both have ended.
    expect((await sales.completeReservation(bizA, booked.id, true) as any).status).toBe('COMPLETED');
    expect((await sales.completeReservation(bizA, mirror.id, true) as any).status).toBe('COMPLETED');
  });

  it('replays a completed retrospective sale after the permission is switched off, and blocks a new one', async () => {
    const item = await service(bizA, true);
    const idempotencyKey = randomUUID();
    const first = await retro(bizA, item.id, '2030-06-17T09:00', { idempotencyKey });
    expect(first.reservationStatus).toBe('COMPLETED');
    await items.update(bizA, item.id, { allowWalkIn: false });
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).allowWalkIn).toBe(false);
    const after = await footprint(bizA, item.id);

    const replay = await retro(bizA, item.id, '2030-06-17T09:00', { idempotencyKey });
    expect(replay).toMatchObject({ id: first.id, status: 'COMPLETED', reservationStatus: 'COMPLETED' });
    expect((await sales.completeReservation(bizA, first.id, true) as any).alreadyCompleted).toBe(true);
    await expect(retro(bizA, item.id, '2030-06-17T11:00')).rejects.toMatchObject(code('WALK_IN_NOT_ALLOWED'));
    expect(await footprint(bizA, item.id)).toEqual(after);
  });

  it('a walk-in waiting on a concurrent switch-off is rejected and writes nothing', async () => {
    const item = await service(bizA, true);
    let locked!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const update = prisma.$transaction(async (tx) => {
      await lockItemConfiguration(tx, bizA, [item.id], true);
      await tx.item.update({ where: { id: item.id }, data: { allowWalkIn: false } });
      locked();
      await gate;
    }, { timeout: 20000 });
    await ready;
    const before = await footprint(bizA, item.id);
    const observed = retro(bizA, item.id, '2030-06-17T10:00').then(() => null, (error) => error);
    let settledEarly = false;
    void observed.then(() => { settledEarly = true; });
    try {
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settledEarly).toBe(false); // blocked on the item lock
    } finally {
      release();
    }
    await update;
    expect(await observed).toMatchObject(code('WALK_IN_NOT_ALLOWED'));
    expect(await footprint(bizA, item.id)).toEqual(before);
  });

  it('simultaneous walk-in and switch-off: the sale commits only if it ran before the change', async () => {
    const item = await service(bizA, true);
    const results = await Promise.allSettled([
      retro(bizA, item.id, '2030-06-17T13:00'),
      items.update(bizA, item.id, { allowWalkIn: false }),
    ]);
    expect(results[1].status).toBe('fulfilled');
    const created = await prisma.reservation.count({ where: { businessId: bizA, itemId: item.id } });
    if (results[0].status === 'rejected') {
      expect(results[0].reason).toMatchObject(code('WALK_IN_NOT_ALLOWED'));
      expect(created).toBe(0);
    } else expect(created).toBe(1);
    expect((await prisma.item.findUniqueOrThrow({ where: { id: item.id } })).allowWalkIn).toBe(false);
  });

  it('isolates businesses: one business setting never applies to another', async () => {
    const closed = await service(bizA, false);
    const open = await service(bizB, true);
    await expect(retro(bizB, closed.id, '2030-06-17T10:00')).rejects.toBeDefined();
    expect(await prisma.reservation.count({ where: { businessId: bizB, itemId: closed.id } })).toBe(0);
    expect((await retro(bizB, open.id, '2030-06-17T10:00')).reservationStatus).toBe('COMPLETED');
    await expect(items.update(bizA, open.id, { allowWalkIn: false })).rejects.toBeDefined();
    expect((await prisma.item.findUniqueOrThrow({ where: { id: open.id } })).allowWalkIn).toBe(true);
  });

  it('services without agenda keep the commercial sale with no date and no reservation', async () => {
    const item = await items.create(bizA, { name: 'Sin agenda F18', type: 'SERVICE', price: 15000, requiresAppointment: false, allowWalkIn: false, schedule: [] });
    const order: any = await sales.create(bizA, { origin: 'MANUAL', type: 'SERVICIO', status: 'PENDIENTE', items: [{ itemId: item.id, quantity: 1 }], idempotencyKey: randomUUID() } as any);
    expect(order.scheduledAt ?? null).toBeNull();
    expect(await prisma.reservation.count({ where: { businessId: bizA, itemId: item.id } })).toBe(0);
  });
});
