import { BadRequestException, ConflictException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Weekday } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { ItemsService } from '../src/items/items.service';
import { ReservationsService } from '../src/reservations/reservations.service';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';

// "Now" is frozen at 2030-06-18 (Tue) 12:00 Bogotá. 2030-06-17 is past; 2030-06-19 (Wed) is future.
const TODAY = '2030-06-18';
const MON = '2030-06-17';
const WED = '2030-06-19';
const THU = '2030-06-20';
const freezeNoon = () => jest.useFakeTimers({
  now: new Date('2030-06-18T17:00:00Z'),
  doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'hrtime', 'performance'],
});
const H = (h: number, m = 0) => h * 60 + m;
const asDate = (key: string) => new Date(`${key}T00:00:00.000Z`);
const allWeek = Object.values(Weekday).map((weekday) => ({ weekday, startMinute: H(8), endMinute: H(20) }));
const code = (c: string) => expect.objectContaining({ response: expect.objectContaining({ code: c }) });
const sorted = (ids: string[]) => [...ids].sort();
// Lock/deadlock failures (40P01, 55P03) or raw DB errors would surface as anything but these.
const DOMAIN = ['SHARED_SCHEDULE_PREVIEW_STALE', 'SHARED_SCHEDULE_CONFLICT', 'SHARED_SCHEDULE_INVALID_ITEMS'];

// Real-DB tests with lock waits: the 5 s default proved too tight on a loaded machine.
jest.setTimeout(30000);

describe('F1.6-C shared schedule membership API (isolated PostgreSQL)', () => {
  let app: INestApplication, prisma: PrismaService, items: ItemsService, reservations: ReservationsService;
  let biz: string, other: string;

  const svc = async (businessId = biz, durationMinutes = 60, extra: Record<string, unknown> = {}) => ((await items.create(businessId, {
    name: `F16C ${durationMinutes} ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 10000, durationMinutes,
    requiresAppointment: true, allowWalkIn: true, schedule: allWeek, ...extra,
  } as any)) as any).id as string;
  const link = (id: string, itemIds: string[], previousItemIds: string[] = []) =>
    items.update(biz, id, { sharedSchedule: { itemIds, previousItemIds } } as any) as Promise<any>;
  const groupOf = async (id: string) => (await prisma.item.findUniqueOrThrow({ where: { id } })).scheduleGroupId;
  const groupsOf = (ids: string[]) => Promise.all(ids.map(groupOf));
  const book = (itemId: string, date: string, startMinute: number) => reservations.create(biz, { itemId, date, startMinute } as any) as Promise<any>;
  /** Fixture row for states the API cannot create now (past or in-progress bookings). */
  const raw = (itemId: string, date: string, startMinute: number, endMinute: number, status: 'CONFIRMED' | 'PENDING' | 'COMPLETED' = 'CONFIRMED') =>
    prisma.reservation.create({ data: { businessId: biz, itemId, date: asDate(date), startMinute, endMinute, status, commercialPolicyVersion: 2 } });
  const snapshot = (ids: string[]) => prisma.reservation.findMany({
    where: { itemId: { in: ids } }, orderBy: { id: 'asc' },
    select: { id: true, itemId: true, date: true, startMinute: true, endMinute: true, status: true },
  });
  const pair = async () => [await svc(), await svc()];

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    items = app.get(ItemsService);
    reservations = app.get(ReservationsService);
    const make = async (name: string) => {
      const slug = `f16c-${randomUUID()}`;
      return (await createBusinessFixture(prisma, { data: { name, slug, fiscalId: slug, phoneWhatsapp: '573001112233' } })).id;
    };
    biz = await make('F16C A');
    other = await make('F16C B');
  }, 60000);
  beforeEach(() => freezeNoon());
  afterEach(() => jest.useRealTimers());
  afterAll(async () => {
    // finally: a failed cleanup must not leave the app's timers alive (Jest would never exit).
    try {
      const ids = [biz, other].filter(Boolean);
      if (ids.length) {
        await prisma.reservation.deleteMany({ where: { businessId: { in: ids } } });
        await deleteBusinessFixtures(prisma, ids);
      }
    } finally {
      await app?.close();
    }
  });

  it('1. links two services; responses list the other member (same business only); the engine shares capacity', async () => {
    const [a, b] = await pair();
    const res = await link(a, [b]);
    const [ga, gb] = await groupsOf([a, b]);
    expect(ga).toBeTruthy();
    expect(gb).toBe(ga);
    expect(res.scheduleGroupId).toBe(ga);
    expect(res.sharedSchedule).toEqual([expect.objectContaining({ id: b, durationMinutes: 60, status: 'ACTIVE' })]);
    expect(Object.keys(res.sharedSchedule[0]).sort()).toEqual(['durationMinutes', 'id', 'name', 'status']);
    expect(((await items.findOne(biz, b)) as any).sharedSchedule.map((m: any) => m.id)).toEqual([a]);
    const listed = ((await items.findAll(biz)) as any[]).find((i) => i.id === a);
    expect(listed.sharedSchedule.map((m: any) => m.id)).toEqual([b]);
    // Sales and the public store never receive membership data.
    const forSales = ((await items.findAll(biz, undefined, false, 'sales')) as any[]).find((i) => i.id === a);
    expect(forSales).not.toHaveProperty('scheduleGroupId');
    expect(forSales).not.toHaveProperty('sharedSchedule');
    await book(a, WED, H(10));
    await expect(book(b, WED, H(10))).rejects.toBeInstanceOf(ConflictException);
  });

  it('2-3. three services share one capacity, built in steps (transitive)', async () => {
    const [a, b] = await pair();
    const c = await svc(biz, 30);
    await link(a, [b]);
    await link(c, [a, b]); // c joins: the whole group of a must be listed
    const groups = await groupsOf([a, b, c]);
    expect(new Set(groups).size).toBe(1);
    expect(groups[0]).toBeTruthy();
    await book(b, WED, H(14)); // blocks c, which was never linked to b directly
    await expect(book(c, WED, H(14, 30))).rejects.toBeInstanceOf(ConflictException);
    await expect(book(c, WED, H(15))).resolves.toBeDefined(); // contiguous
  });

  it('4-5. merges two complete groups atomically and rejects an incomplete union without changes', async () => {
    const [a, b] = await pair();
    const [c, d] = await pair();
    await link(a, [b]);
    await link(c, [d]);
    const before = await groupsOf([a, b, c, d]);
    // Incomplete: c belongs to a group with d, which is not listed.
    await expect(link(a, [b, c], [b])).rejects.toEqual(code('SHARED_SCHEDULE_PREVIEW_STALE'));
    await link(a, [b, c], [b]).catch((e) => expect(e.getResponse()).toMatchObject({ missingItemIds: [d], currentItemIds: [b] }));
    expect(await groupsOf([a, b, c, d])).toEqual(before);
    await link(a, [b, c, d], [b]);
    const after = await groupsOf([a, b, c, d]);
    expect(new Set(after).size).toBe(1);
    expect(after[0]).toBeTruthy();
  });

  it('6-7. separating one member keeps the rest; a group of two is dissolved; bookings no longer block', async () => {
    const [a, b] = await pair();
    const c = await svc();
    await link(a, [b]);
    await link(c, [a, b]);
    const group = await groupOf(a);
    await book(a, THU, H(9));
    const kept = await snapshot([a, b, c]);
    const res = await link(b, [], [a, c]);
    expect(res).toMatchObject({ scheduleGroupId: null, sharedSchedule: [] });
    expect(await groupsOf([a, b, c])).toEqual([group, null, group]);
    expect(await snapshot([a, b, c])).toEqual(kept); // reservations untouched
    await expect(book(b, THU, H(9))).resolves.toBeDefined(); // b no longer shares with a
    await expect(book(c, THU, H(9))).rejects.toBeInstanceOf(ConflictException); // a and c still share
    await link(a, [], [c]);
    expect(await groupsOf([a, c])).toEqual([null, null]); // no single-member group remains
  });

  it('8-9. rejects a union whose open bookings overlap (409, at most 10 listed) and keeps every reservation', async () => {
    const [a, b] = await pair();
    for (let i = 0; i < 12; i++) {
      const date = `2030-07-${String(i + 1).padStart(2, '0')}`;
      await book(a, date, H(10)); // 10:00-11:00
      await book(b, date, H(10)); // same slot: allowed while separate
    }
    await book(a, WED, H(13));
    await book(b, WED, H(14)); // contiguous: compatible
    await raw(a, MON, H(9), H(10)); // past overlaps are history, not conflicts
    await raw(b, MON, H(9), H(10));
    await raw(a, TODAY, H(15), H(16), 'COMPLETED'); // finished bookings do not count
    await raw(b, TODAY, H(15), H(16), 'COMPLETED');
    const before = await snapshot([a, b]);
    const error = await link(a, [b]).catch((e) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect(error.getResponse()).toMatchObject({ code: 'SHARED_SCHEDULE_CONFLICT', total: 12 });
    const { conflicts } = error.getResponse();
    expect(conflicts).toHaveLength(10);
    expect(conflicts[0]).toEqual({
      date: '2030-07-01',
      a: expect.objectContaining({ start: H(10), end: H(11) }),
      b: expect.objectContaining({ start: H(10), end: H(11) }),
    });
    expect(sorted([conflicts[0].a.itemId, conflicts[0].b.itemId])).toEqual(sorted([a, b]));
    expect(conflicts[0].a.name).toMatch(/^F16C/);
    expect(await groupsOf([a, b])).toEqual([null, null]);
    expect(await snapshot([a, b])).toEqual(before);
  });

  it('8b. an in-progress booking blocks the union; once only history overlaps it succeeds', async () => {
    const [a, b] = await pair();
    await raw(a, TODAY, H(11, 30), H(12, 30)); // in progress at 12:00
    await raw(b, TODAY, H(12), H(13));
    await expect(link(a, [b])).rejects.toEqual(code('SHARED_SCHEDULE_CONFLICT'));
    const [c, d] = await pair();
    await raw(c, TODAY, H(10), H(11)); // ended before now
    await raw(d, TODAY, H(10, 30), H(11, 30));
    await expect(link(c, [d])).resolves.toMatchObject({ sharedSchedule: [expect.objectContaining({ id: d })] });
    expect(await snapshot([c, d])).toHaveLength(2);
  });

  it('10. rejects a stale preview with the current composition and changes nothing', async () => {
    const [a, b] = await pair();
    const c = await svc();
    await link(a, [b]);
    const error = await link(c, [a], []).catch((e) => e); // c listed a without b
    expect(error.getResponse()).toMatchObject({ code: 'SHARED_SCHEDULE_PREVIEW_STALE', missingItemIds: [b] });
    const stale = await link(b, [], []).catch((e) => e); // b believes it has no group
    expect(stale).toBeInstanceOf(ConflictException);
    expect(stale.getResponse()).toMatchObject({ code: 'SHARED_SCHEDULE_PREVIEW_STALE', currentItemIds: [a] });
    expect((await groupsOf([a, b, c]))[2]).toBeNull();
    expect(await groupOf(b)).toBe(await groupOf(a));
  });

  it('11-12. rejects foreign, unknown, product and no-agenda ids without revealing anything', async () => {
    const a = await svc();
    const foreign = await svc(other);
    const unknown = randomUUID();
    const product = ((await items.create(biz, { name: `F16C producto ${randomUUID().slice(0, 6)}`, type: 'PRODUCT', price: 1000 } as any)) as any).id;
    const noAgenda = await svc(biz, 60, { requiresAppointment: false, allowWalkIn: false, schedule: undefined, price: 5000 });
    for (const bad of [foreign, unknown, product, noAgenda]) {
      const error = await link(a, [bad]).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toEqual({ code: 'SHARED_SCHEDULE_INVALID_ITEMS', message: expect.any(String), invalidItemIds: [bad] });
    }
    // Foreign and unknown ids produce the very same answer.
    const [e1, e2] = await Promise.all([link(a, [foreign]).catch((e) => e.getResponse()), link(a, [unknown]).catch((e) => e.getResponse())]);
    expect({ ...e1, invalidItemIds: [] }).toEqual({ ...e2, invalidItemIds: [] });
    await expect(link(a, [a])).rejects.toEqual(code('SHARED_SCHEDULE_INVALID_ITEMS'));
    await expect(link(product, [a])).rejects.toEqual(code('SHARED_SCHEDULE_INVALID_ITEMS'));
    expect(await groupOf(a)).toBeNull();
    expect(await groupOf(foreign)).toBeNull();
  });

  it('13. archived services: not new candidates, but archived members keep and carry their membership', async () => {
    const [a, b] = await pair();
    const archived = await svc();
    await items.setStatus(biz, archived, 'INACTIVE' as any);
    await expect(link(a, [archived])).rejects.toEqual(code('SHARED_SCHEDULE_INVALID_ITEMS'));
    await link(a, [b]);
    await items.setStatus(biz, b, 'INACTIVE' as any);
    expect(await groupOf(b)).toBe(await groupOf(a)); // archiving keeps the membership
    const [c, d] = await pair();
    await link(c, [d]);
    await link(c, [d, a, b], [d]); // merging a group that has an archived member
    expect(new Set(await groupsOf([a, b, c, d])).size).toBe(1);
    await items.setStatus(biz, b, 'ACTIVE' as any);
    expect(await groupOf(b)).toBe(await groupOf(a)); // reactivation keeps the group
    await expect(book(b, THU, H(16))).resolves.toBeDefined();
    await expect(book(d, THU, H(16))).rejects.toBeInstanceOf(ConflictException);
  });

  it('14-15. turning the agenda off or changing to product leaves the group (normalized), unless bookings are open', async () => {
    const [a, b] = await pair();
    const c = await svc();
    await link(a, [b]);
    await link(c, [a, b]);
    await book(b, THU, H(11));
    await expect(items.update(biz, b, { requiresAppointment: false, price: 10000 } as any)).rejects.toEqual(code('SERVICE_HAS_OPEN_APPOINTMENTS'));
    expect(new Set(await groupsOf([a, b, c])).size).toBe(1);
    await expect(items.update(biz, a, { requiresAppointment: false, price: 10000 } as any)).resolves.toMatchObject({ scheduleGroupId: null, requiresAppointment: false });
    expect((await groupsOf([b, c]))[0]).toBe(await groupOf(c));
    expect(await groupOf(c)).toBeTruthy();
    // SERVICE -> PRODUCT on the remaining pair: c leaves and b ends alone (dissolved).
    await expect(items.update(biz, c, { type: 'PRODUCT', price: 10000 } as any)).resolves.toMatchObject({ type: 'PRODUCT', scheduleGroupId: null });
    expect(await groupsOf([b, c])).toEqual([null, null]);
    // Asking to keep a group while turning the agenda off is invalid, and nothing is written.
    const [d, e] = await pair();
    await link(d, [e]);
    await expect(items.update(biz, d, { requiresAppointment: false, sharedSchedule: { itemIds: [e], previousItemIds: [e] } } as any))
      .rejects.toEqual(code('SHARED_SCHEDULE_INVALID_ITEMS'));
    expect((await prisma.item.findUniqueOrThrow({ where: { id: d } })).requiresAppointment).toBe(true);
  });

  it('16. creates a service already linked; a failing link leaves no service behind', async () => {
    const [a, b] = await pair();
    await link(a, [b]);
    const created: any = await items.create(biz, {
      name: `F16C nuevo ${randomUUID().slice(0, 6)}`, type: 'SERVICE', price: 9000, durationMinutes: 45, requiresAppointment: true,
      schedule: allWeek, sharedSchedule: { itemIds: [a, b], previousItemIds: [] },
    } as any);
    expect(sorted(created.sharedSchedule.map((m: any) => m.id))).toEqual(sorted([a, b]));
    expect(await groupOf(created.id)).toBe(await groupOf(a));
    const name = `F16C fallido ${randomUUID().slice(0, 6)}`;
    await expect(items.create(biz, {
      name, type: 'SERVICE', price: 9000, durationMinutes: 45, requiresAppointment: true,
      schedule: allWeek, sharedSchedule: { itemIds: [a], previousItemIds: [] }, // b is missing
    } as any)).rejects.toEqual(code('SHARED_SCHEDULE_PREVIEW_STALE'));
    expect(await prisma.item.count({ where: { businessId: biz, name } })).toBe(0);
    await expect(items.create(biz, {
      name, type: 'SERVICE', price: 9000, durationMinutes: 45, requiresAppointment: true,
      schedule: allWeek, sharedSchedule: { itemIds: [a, b], previousItemIds: [a] }, // a new service has no group yet
    } as any)).rejects.toEqual(code('SHARED_SCHEDULE_PREVIEW_STALE'));
    expect(await prisma.item.count({ where: { businessId: biz, name } })).toBe(0);
  });

  it('17. concurrent unions on the same group: one wins, the other is stale; no partial state', async () => {
    for (let round = 0; round < 5; round++) {
      const [a, b] = await pair();
      const [c, d] = await pair();
      await link(a, [b]);
      const results = await Promise.allSettled([link(c, [a, b]), link(d, [a, b]), link(a, [c], []), link(b, [a, d], [a])]);
      for (const r of results) if (r.status === 'rejected') expect(DOMAIN).toContain(r.reason.getResponse?.().code);
      expect(results.filter((r) => r.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
      const groups = await groupsOf([a, b, c, d]);
      // Every group has 2+ members and a, b never split apart.
      for (const g of new Set(groups.filter(Boolean))) expect(groups.filter((x) => x === g).length).toBeGreaterThanOrEqual(2);
      expect(groups[0]).toBe(groups[1]);
    }
    // Mirror requests (x lists y while y lists x) lock in the same order: one wins, the other is stale.
    const [x, y] = await pair();
    const mirror = await Promise.allSettled([link(x, [y]), link(y, [x])]);
    expect(mirror.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((mirror.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.getResponse().code).toBe('SHARED_SCHEDULE_PREVIEW_STALE');
  }, 30000);

  it('18. a union racing a booking: never both an overlap and a shared group', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b] = await pair();
      const date = `2030-08-${String(round + 1).padStart(2, '0')}`;
      await book(a, date, H(10));
      const results = await Promise.allSettled([link(a, [b]), book(b, date, H(10)), book(b, date, H(10))]);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ConflictException);
      const [ga, gb] = await groupsOf([a, b]);
      const bookedB = await prisma.reservation.count({ where: { itemId: b, date: asDate(date), status: { not: 'CANCELLED' } } });
      if (ga && ga === gb) expect(bookedB).toBe(0); // linked: b's overlapping bookings were rejected
      else expect(bookedB).toBe(1); // b booked first (one of two), so the link saw the conflict
    }
  }, 30000);

  it('19. a separation racing a reschedule: the move only overlaps if the services were separated first', async () => {
    for (let round = 0; round < 6; round++) {
      const [a, b] = await pair();
      await link(a, [b]);
      const date = `2030-09-${String(round + 1).padStart(2, '0')}`;
      await book(b, date, H(10));
      const moving = await book(a, THU, H(8));
      const results = await Promise.allSettled([
        link(b, [], [a]),
        reservations.reschedule(biz, moving.id, { date, startMinute: H(10) } as any),
      ]);
      for (const r of results) if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(ConflictException);
      expect(results[0].status).toBe('fulfilled'); // nothing can make the separation fail here
      const moved = await prisma.reservation.findUniqueOrThrow({ where: { id: moving.id } });
      // If the reschedule went first it saw the shared group and was rejected; otherwise it may overlap.
      if (results[1].status === 'rejected') expect(moved.date).toEqual(asDate(THU));
      else expect(moved).toMatchObject({ date: asDate(date), startMinute: H(10) });
      expect(await groupsOf([a, b])).toEqual([null, null]);
    }
  }, 30000);

  it('20. mixed concurrent links, separations and bookings end consistent: no lone member, no overlap inside a group', async () => {
    const ids = await Promise.all(Array.from({ length: 6 }, () => svc()));
    const [a, b, c, d, e, f] = ids;
    await link(a, [b]);
    await link(c, [d]);
    const date = '2030-10-01';
    const ops = [
      link(a, [b, c, d], [b]), link(e, [f]), link(c, [d, e], [d]), link(b, [], [a]), link(f, [a, b], []),
      ...ids.map((id) => book(id, date, H(9))), ...ids.map((id) => book(id, date, H(11))),
    ];
    const results = await Promise.allSettled(ops);
    for (const r of results) {
      if (r.status === 'fulfilled') continue;
      const known = r.reason instanceof ConflictException || r.reason instanceof BadRequestException;
      expect(known).toBe(true); // no deadlock (40P01) or raw database error leaks
    }
    const rows = await prisma.item.findMany({ where: { id: { in: ids } }, select: { id: true, scheduleGroupId: true } });
    const groups = new Map<string, string[]>();
    for (const r of rows) if (r.scheduleGroupId) groups.set(r.scheduleGroupId, [...(groups.get(r.scheduleGroupId) ?? []), r.id]);
    for (const members of groups.values()) {
      expect(members.length).toBeGreaterThanOrEqual(2);
      const ranges = (await prisma.reservation.findMany({
        where: { itemId: { in: members }, date: asDate(date), status: { not: 'CANCELLED' } }, orderBy: { startMinute: 'asc' },
      })).map((r) => [r.startMinute, r.endMinute]);
      expect(ranges.every((r, i) => i === 0 || ranges[i - 1][1] <= r[0])).toBe(true);
    }
  }, 30000);
});
