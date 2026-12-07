import { AvailabilityService, agendaLockKey } from './availability.service';
import { BUSINESS_ID, ITEM_ID, OTHER_ITEM_ID, createFakePrisma, day, freezeBogotaTime } from './availability.test-utils';

// F1.6-B unit layer: query shape and lock keys. Real concurrency is proven on PostgreSQL in
// test/service-schedule-group-f16b.e2e-spec.ts.
const GROUP = 'group-1';
const allDay = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'].map((weekday) => ({ itemId: ITEM_ID, weekday, startMinute: 480, endMinute: 720 }));
const lockedKeys = (prisma: any) => prisma.$executeRaw.mock.calls.map((call: any[]) => call[1]).filter(Boolean);

describe('F1.6-B shared schedule groups (unit)', () => {
  beforeEach(() => freezeBogotaTime('2030-06-18T12:00:00'));
  afterEach(() => jest.useRealTimers());
  const grouped = (reservations: any[] = []) => createFakePrisma({
    durationMinutes: 60, windows: allDay, scheduleGroupId: GROUP,
    extraItems: [
      { id: OTHER_ITEM_ID, businessId: BUSINESS_ID, type: 'SERVICE', status: 'INACTIVE', scheduleGroupId: GROUP },
      { id: 'foreign', businessId: 'business-2', type: 'SERVICE', status: 'ACTIVE', scheduleGroupId: GROUP },
    ],
    reservations,
  });

  it('lock key is per group when there is one, per service otherwise, and always per business', () => {
    const date = day('2030-06-19');
    expect(agendaLockKey({ businessId: 'b', itemId: 'i', date })).toBe('sactec:agenda:b:item:i:2030-06-19');
    expect(agendaLockKey({ businessId: 'b', itemId: 'i', date, scheduleGroupId: 'g' })).toBe('sactec:agenda:b:group:g:2030-06-19');
    expect(agendaLockKey({ businessId: 'c', itemId: 'i', date, scheduleGroupId: 'g' })).not.toBe(agendaLockKey({ businessId: 'b', itemId: 'i', date, scheduleGroupId: 'g' }));
  });

  it('slots exclude bookings of every member (archived included) but never of another business', async () => {
    const prisma = grouped([
      { itemId: OTHER_ITEM_ID, date: '2030-06-19', startMinute: 540, endMinute: 630 },
      { itemId: 'foreign', date: '2030-06-19', startMinute: 600, endMinute: 660 },
    ]);
    prisma.reservations.find((r: any) => r.itemId === 'foreign').businessId = 'business-2';
    const slots = await new AvailabilityService(prisma).getSlots({ businessId: BUSINESS_ID, itemId: ITEM_ID, durationMinutes: 60, date: day('2030-06-19') });
    expect(slots).toEqual(['08:00', '11:00']); // 09:00-10:30 taken by the member; 10:00 is free in this business only
  });

  it('reserveSlot locks only its own item and the group agenda (source day of a move too) and rejects overlaps', async () => {
    const prisma = grouped([{ itemId: OTHER_ITEM_ID, date: '2030-06-19', startMinute: 540, endMinute: 600 }]);
    const service = new AvailabilityService(prisma);
    await expect(service.reserveSlot(prisma, { businessId: BUSINESS_ID, itemId: ITEM_ID, date: '2030-06-19', startMinute: 540 })).rejects.toThrow('ya no está disponible');
    prisma.$executeRaw.mockClear();
    await service.reserveSlot(prisma, {
      businessId: BUSINESS_ID, itemId: ITEM_ID, date: '2030-06-19', startMinute: 600,
      extraLockKeys: [{ businessId: BUSINESS_ID, itemId: ITEM_ID, date: day('2030-06-20') }],
    });
    expect(lockedKeys(prisma)).toEqual([
      `sactec:agenda:${BUSINESS_ID}:group:${GROUP}:2030-06-19`,
      `sactec:agenda:${BUSINESS_ID}:group:${GROUP}:2030-06-20`,
    ]);
    // Only the own item is row-locked: members are protected by the membership lock protocol (F1.6-C).
    const shareLocks = prisma.$queryRaw.mock.calls.filter((call: any[]) => JSON.stringify(call).includes('FOR SHARE'));
    expect(JSON.stringify(shareLocks)).not.toContain(OTHER_ITEM_ID);
  });
});
