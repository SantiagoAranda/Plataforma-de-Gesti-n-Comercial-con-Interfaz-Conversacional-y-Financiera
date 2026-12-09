import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Weekday } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import {
  assertIsolatedBusinessFixtures,
  createBusinessFixture,
  deleteBusinessFixtures,
  verifyIsolatedTestEnvironment,
} from './business-fixtures';

// F1.7-A over real HTTP: JWT strategy, BusinessActiveGuard, controller, DTOs and the global
// ValidationPipe configured exactly as in src/main.ts. Dates are far in the future (no fake timers).
const HOLIDAY = '2030-06-24'; // Monday, Corpus Christi
const ORDINARY = '2030-06-25'; // Tuesday
const H = (h: number) => h * 60;
const allWeek = Object.values(Weekday).map((weekday) => ({ weekday, startMinute: H(8), endMinute: H(20) }));

jest.setTimeout(60000);

describe('F1.7-A /schedule HTTP contract (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, server: Server;
  const businesses: string[] = [];
  const users: string[] = [];
  let a: { id: string; token: string; item: string };
  let b: { id: string; token: string; item: string };

  const tenant = async () => {
    const slug = `f17a-http-${randomUUID()}`;
    const id = (await createBusinessFixture(prisma, { data: { name: 'F17A HTTP', slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id;
    businesses.push(id);
    const user = await prisma.user.create({ data: { email: `${slug}@example.test`, password: 'not-used', role: 'BUSINESS', businessId: id } });
    users.push(user.id);
    const token = new JwtService({ secret: process.env.JWT_SECRET }).sign({ sub: user.id, role: 'BUSINESS', businessId: id, sessionVersion: user.sessionVersion });
    const item = ((await app.get(ItemsService).create(id, {
      name: `F17A HTTP ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes: 60,
      requiresAppointment: true, allowWalkIn: true, schedule: allWeek,
    } as any)) as any).id as string;
    return { id, token, item };
  };
  const as = (t: { token: string }) => ({
    get: (url: string) => request(server).get(url).set('Authorization', `Bearer ${t.token}`),
    put: (url: string, body: object) => request(server).put(url).set('Authorization', `Bearer ${t.token}`).send(body),
    post: (url: string, body: object) => request(server).post(url).set('Authorization', `Bearer ${t.token}`).send(body),
    patch: (url: string, body: object) => request(server).patch(url).set('Authorization', `Bearer ${t.token}`).send(body),
    delete: (url: string) => request(server).delete(url).set('Authorization', `Bearer ${t.token}`),
  });

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
    await app.init();
    prisma = app.get(PrismaService);
    server = app.getHttpServer() as Server;
    a = await tenant();
    b = await tenant();
  }, 60000);

  afterAll(async () => {
    try {
      if (businesses.length) {
        await assertIsolatedBusinessFixtures(prisma);
        await prisma.reservation.deleteMany({ where: { businessId: { in: businesses } } });
        await prisma.user.deleteMany({ where: { id: { in: users } } });
        await deleteBusinessFixtures(prisma, businesses);
      }
    } finally {
      // PrismaService does not disconnect on close; free this suite's pool for the suites run after it.
      await prisma?.$disconnect();
      await app?.close();
    }
  });

  it('401 without a token or with an invalid one, on every /schedule route', async () => {
    for (const [method, url] of [
      ['get', '/schedule/holidays'], ['get', '/schedule/holiday-settings'], ['put', '/schedule/holiday-settings'],
      ['get', '/schedule/exceptions'], ['post', '/schedule/exceptions'], ['delete', `/schedule/exceptions/${randomUUID()}`],
    ] as const) {
      expect((await (request(server) as any)[method](url).send({})).status).toBe(401);
    }
    const forged = new JwtService({ secret: 'not-the-secret' }).sign({ sub: randomUUID(), role: 'BUSINESS', businessId: a.id });
    expect((await request(server).get('/schedule/holiday-settings').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
  });

  it('200: holiday calendar and holiday policy read/update', async () => {
    const cal = await as(a).get('/schedule/holidays?year=2026');
    expect(cal.status).toBe(200);
    expect(cal.body.year).toBe(2026);
    expect(cal.body.holidays).toHaveLength(19);
    expect(cal.body.holidays).toContainEqual({ date: '2026-07-13', name: 'Nuestra Señora del Rosario de Chiquinquirá' });
    const old = await as(a).get('/schedule/holidays?year=2025');
    expect(old.body.holidays.some((h: any) => h.name.includes('Chiquinquirá'))).toBe(false);

    expect((await as(a).get('/schedule/holiday-settings')).body).toEqual({ policy: 'NORMAL', windows: [] });
    const put = await as(a).put('/schedule/holiday-settings', { policy: 'SPECIAL', windows: [{ startMinute: H(9), endMinute: H(12) }] });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ policy: 'SPECIAL', windows: [{ startMinute: H(9), endMinute: H(12) }] });
    const own = await as(a).put(`/schedule/items/${a.item}/holiday-settings`, { policy: null });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ policy: null, effective: { policy: 'SPECIAL' } });
    expect((await as(a).put('/schedule/holiday-settings', { policy: 'NORMAL' })).status).toBe(200);
  });

  it('400: DTO, global pipe (whitelist) and domain validation', async () => {
    const bad: Array<[string, () => request.Test, string?]> = [
      ['unknown policy', () => as(a).put('/schedule/holiday-settings', { policy: 'OPEN' })],
      ['missing policy', () => as(a).put('/schedule/holiday-settings', {})],
      ['SPECIAL without windows', () => as(a).put('/schedule/holiday-settings', { policy: 'SPECIAL' }), 'INVALID_SCHEDULE_WINDOWS'],
      ['non-integer minute', () => as(a).put('/schedule/holiday-settings', { policy: 'SPECIAL', windows: [{ startMinute: 'nine', endMinute: 600 }] })],
      ['overlapping windows', () => as(a).put('/schedule/holiday-settings', { policy: 'SPECIAL', windows: [{ startMinute: H(9), endMinute: H(12) }, { startMinute: H(11), endMinute: H(13) }] })],
      ['forbidden extra field', () => as(a).put('/schedule/holiday-settings', { policy: 'NORMAL', businessId: b.id })],
      ['bad year', () => as(a).get('/schedule/holidays?year=abc')],
      ['bad date format', () => as(a).post('/schedule/exceptions', { date: '25/06/2030', closed: true })],
      ['impossible date', () => as(a).post('/schedule/exceptions', { date: '2030-02-31', closed: true }), 'INVALID_DATE'],
      ['past date', () => as(a).post('/schedule/exceptions', { date: '2020-01-01', closed: true }), 'SCHEDULE_EXCEPTION_PAST_DATE'],
      ['closed with windows', () => as(a).post('/schedule/exceptions', { date: ORDINARY, closed: true, windows: [{ startMinute: H(9), endMinute: H(10) }] }), 'INVALID_SCHEDULE_WINDOWS'],
      ['open without windows', () => as(a).post('/schedule/exceptions', { date: ORDINARY, closed: false }), 'INVALID_SCHEDULE_WINDOWS'],
      ['closed not boolean', () => as(a).post('/schedule/exceptions', { date: ORDINARY, closed: 'yes' })],
      ['itemId not uuid', () => as(a).post('/schedule/exceptions', { itemId: 'abc', date: ORDINARY, closed: true })],
      ['id param not uuid', () => as(a).patch('/schedule/exceptions/abc', { closed: true })],
      ['item param not uuid', () => as(a).put('/schedule/items/abc/holiday-settings', { policy: 'NORMAL' })],
    ];
    for (const [label, send, code] of bad) {
      const res = await send();
      expect({ label, status: res.status }).toEqual({ label, status: 400 });
      if (code) expect({ label, code: res.body.code }).toEqual({ label, code });
    }
    expect(await prisma.serviceScheduleException.count({ where: { businessId: a.id } })).toBe(0);
    expect((await as(a).get('/schedule/holiday-settings')).body.policy).toBe('NORMAL');
  });

  it('201/200: exception created and deleted over HTTP; availability follows', async () => {
    const before = await as(a).get(`/reservations/availability?itemId=${a.item}&date=${ORDINARY}`);
    expect(before.status).toBe(200);
    expect(before.body.length).toBeGreaterThan(0);

    const created = await as(a).post('/schedule/exceptions', { date: ORDINARY, closed: true, reason: 'Inventario' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: expect.any(String), itemId: null, date: ORDINARY, closed: true, windows: [], reason: 'Inventario' });
    const listed = await as(a).get(`/schedule/exceptions?from=${ORDINARY}&to=${ORDINARY}`);
    expect(listed.body.map((e: any) => e.id)).toEqual([created.body.id]);
    expect((await as(a).get(`/reservations/availability?itemId=${a.item}&date=${ORDINARY}`)).body).toEqual([]);

    const patched = await as(a).patch(`/schedule/exceptions/${created.body.id}`, { closed: false, windows: [{ startMinute: H(9), endMinute: H(10) }] });
    expect(patched.status).toBe(200);
    expect((await as(a).get(`/reservations/availability?itemId=${a.item}&date=${ORDINARY}`)).body).toEqual(['09:00']);

    const removed = await as(a).delete(`/schedule/exceptions/${created.body.id}`);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ id: created.body.id, deleted: true });
    expect((await as(a).get(`/schedule/exceptions?from=${ORDINARY}&to=${ORDINARY}`)).body).toEqual([]);
    expect((await as(a).get(`/reservations/availability?itemId=${a.item}&date=${ORDINARY}`)).body).toEqual(before.body);
    expect((await as(a).delete(`/schedule/exceptions/${created.body.id}`)).status).toBe(404);
  });

  it('409: duplicate exception and changes that strand open bookings (with the affected list)', async () => {
    const first = await as(a).post('/schedule/exceptions', { date: '2030-07-02', closed: true });
    expect(first.status).toBe(201);
    const dup = await as(a).post('/schedule/exceptions', { date: '2030-07-02', closed: false, windows: [{ startMinute: H(9), endMinute: H(10) }] });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('SCHEDULE_EXCEPTION_DUPLICATE');

    const booking = await app.get(ReservationsService).create(a.id, { itemId: a.item, date: HOLIDAY, startMinute: H(10) } as any) as any;
    const closing = await as(a).put('/schedule/holiday-settings', { policy: 'CLOSED' });
    expect(closing.status).toBe(409);
    expect(closing.body).toMatchObject({
      code: 'SCHEDULE_CHANGE_AFFECTS_RESERVATIONS', total: 1,
      reservations: [{ id: booking.id, itemId: a.item, date: HOLIDAY, startMinute: H(10), endMinute: H(11), status: expect.any(String), itemName: expect.any(String) }],
    });
    expect((await as(a).get('/schedule/holiday-settings')).body.policy).toBe('NORMAL'); // rolled back
    const exception = await as(a).post('/schedule/exceptions', { itemId: a.item, date: HOLIDAY, closed: true });
    expect(exception.status).toBe(409);
    expect(exception.body.code).toBe('SCHEDULE_CHANGE_AFFECTS_RESERVATIONS');
    expect(await prisma.reservation.findUnique({ where: { id: booking.id } })).toMatchObject({ status: booking.status, startMinute: H(10) });
  });

  it('cross-business: B can neither read nor change A’s exceptions or services', async () => {
    const ex = await as(a).post('/schedule/exceptions', { date: '2030-07-03', closed: true });
    expect(ex.status).toBe(201);
    expect((await as(b).get('/schedule/exceptions?from=2030-07-03&to=2030-07-03')).body).toEqual([]);
    expect((await as(b).patch(`/schedule/exceptions/${ex.body.id}`, { closed: false, windows: [{ startMinute: H(9), endMinute: H(10) }] })).status).toBe(404);
    expect((await as(b).delete(`/schedule/exceptions/${ex.body.id}`)).status).toBe(404);
    expect((await as(b).post('/schedule/exceptions', { itemId: a.item, date: '2030-07-04', closed: true })).status).toBe(404);
    expect((await as(b).get(`/schedule/items/${a.item}/holiday-settings`)).status).toBe(404);
    expect((await as(b).put(`/schedule/items/${a.item}/holiday-settings`, { policy: 'CLOSED' })).status).toBe(404);
    // B's own changes never touch A.
    expect((await as(b).put('/schedule/holiday-settings', { policy: 'CLOSED' })).status).toBe(200);
    expect((await as(a).get('/schedule/holiday-settings')).body.policy).toBe('NORMAL');
    expect(await prisma.serviceScheduleException.findUnique({ where: { id: ex.body.id } })).toMatchObject({ businessId: a.id, closed: true });
    expect(await prisma.item.findUnique({ where: { id: a.item } })).toMatchObject({ holidayPolicy: null });
  });
});
