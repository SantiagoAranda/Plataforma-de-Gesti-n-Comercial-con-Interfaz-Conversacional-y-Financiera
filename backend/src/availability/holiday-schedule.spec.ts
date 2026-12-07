import { ConflictException } from '@nestjs/common';
import { normalizeDayWindows } from '../items/item-service-policy';
import { AvailabilityService, SCHEDULE_CHANGE_AFFECTS_RESERVATIONS, resolveDayWindows } from './availability.service';
import { colombianHolidays, easterSunday, isColombianHoliday } from './colombian-holidays';
import { BUSINESS_ID, Fixture, ITEM_ID, OTHER_ITEM_ID, createFakePrisma, day, freezeBogotaTime } from './availability.test-utils';

/**
 * F1.7-A unit layer. Reference tables checked against Ley 51 de 1983, Ley 2578 de 2026 and the
 * published 2026/2027 calendars (El Tiempo, Semana, Calendario de Colombia). PostgreSQL behaviour
 * (locks, constraints, routes) is covered by test/holiday-schedule-f17a.e2e-spec.ts.
 */
const H = (h: number, m = 0) => h * 60 + m;
const HOLIDAYS_2026 = [
  '2026-01-01', '2026-01-12', '2026-03-23', '2026-04-02', '2026-04-03', '2026-05-01', '2026-05-18',
  '2026-06-08', '2026-06-15', '2026-06-29', '2026-07-13', '2026-07-20', '2026-08-07', '2026-08-17',
  '2026-10-12', '2026-11-02', '2026-11-16', '2026-12-08', '2026-12-25',
];
const HOLIDAYS_2027 = [
  '2027-01-01', '2027-01-11', '2027-03-22', '2027-03-25', '2027-03-26', '2027-05-01', '2027-05-10',
  '2027-05-31', '2027-06-07', '2027-07-05', '2027-07-12', '2027-07-20', '2027-08-07', '2027-08-16',
  '2027-10-18', '2027-11-01', '2027-11-15', '2027-12-08', '2027-12-25',
];
// 2026-12-08 is Tuesday (Inmaculada Concepción, fixed). 2026-12-09 Wednesday is ordinary.
const HOLIDAY_TUE = '2026-12-08';
const ORDINARY_WED = '2026-12-09';
const HOLIDAY_MON = '2027-01-11'; // Reyes, moved from Wednesday 6
const week = (itemId: string | null, startMinute = H(8), endMinute = H(12), days = ['TUE', 'WED']) =>
  days.map((weekday) => ({ itemId, weekday, startMinute, endMinute }));

describe('F1.7-A Colombian holiday calendar', () => {
  it('reference tables 2026 and 2027 (19 holidays each, sorted, no duplicates)', () => {
    expect(colombianHolidays(2026).map((h) => h.date)).toEqual(HOLIDAYS_2026);
    expect(colombianHolidays(2027).map((h) => h.date)).toEqual(HOLIDAYS_2027);
  });

  it('1. fixed holidays stay on their date whatever the weekday', () => {
    for (const k of ['2026-01-01', '2026-05-01', '2026-07-20', '2026-08-07', '2026-12-08', '2026-12-25', '2027-05-01'])
      expect(isColombianHoliday(k)).toBe(true);
  });

  it('2. Ley 51 de 1983 moves holidays to the next Monday (and keeps Monday ones)', () => {
    expect(isColombianHoliday('2026-01-06')).toBe(false);
    expect(isColombianHoliday('2026-01-12')).toBe(true);
    expect(isColombianHoliday('2026-06-29')).toBe(true); // already Monday
    expect(isColombianHoliday('2026-11-01')).toBe(false); // Sunday -> Monday 2
    expect(isColombianHoliday('2026-11-02')).toBe(true);
    // Ley 2578 de 2026: July 9 is also moved, and does not exist before 2026.
    expect(isColombianHoliday('2026-07-09')).toBe(false);
    expect(isColombianHoliday('2026-07-13')).toBe(true);
  });

  it('2b. Ley 2578 de 2026 (vigente desde el 2 de junio de 2026) never applies to 2025 or earlier', () => {
    for (let year = 1984; year <= 2025; year++)
      expect(colombianHolidays(year).filter((h) => h.name.includes('Chiquinquirá'))).toEqual([]);
    // 2025: 9 July (Wednesday) would have moved to Monday 14; neither date is a holiday.
    expect(isColombianHoliday('2025-07-09')).toBe(false);
    expect(isColombianHoliday('2025-07-14')).toBe(false);
    // 18 legal holidays on 17 dates: Sagrado Corazón and San Pedro y San Pablo both fell on 2025-06-30.
    expect(colombianHolidays(2025)).toHaveLength(17);
    expect(colombianHolidays(2025).find((h) => h.date === '2025-06-30')?.name).toBe('Sagrado Corazón de Jesús / San Pedro y San Pablo');
    // From 2026 on it is observed on the Monday after 9 July.
    expect(colombianHolidays(2026).find((h) => h.name.includes('Chiquinquirá'))?.date).toBe('2026-07-13');
    expect(colombianHolidays(2027).find((h) => h.name.includes('Chiquinquirá'))?.date).toBe('2027-07-12');
  });

  it('3. Easter-based holidays (Holy Week not moved; Ascension, Corpus, Sacred Heart on Monday)', () => {
    expect(easterSunday(2026).toISOString().slice(0, 10)).toBe('2026-04-05');
    expect(easterSunday(2027).toISOString().slice(0, 10)).toBe('2027-03-28');
    expect(['2026-04-02', '2026-04-03', '2026-05-18', '2026-06-08', '2026-06-15'].every(isColombianHoliday)).toBe(true);
    expect(isColombianHoliday('2026-04-05')).toBe(false); // Easter Sunday itself is not a civil holiday
  });

  it('4. leap years: date arithmetic across February 29', () => {
    expect(easterSunday(2024).toISOString().slice(0, 10)).toBe('2024-03-31');
    expect(colombianHolidays(2024).map((h) => h.date)).toEqual(expect.arrayContaining(['2024-03-25', '2024-03-28', '2024-03-29', '2024-05-13', '2024-06-03', '2024-06-10']));
    expect(easterSunday(2028).toISOString().slice(0, 10)).toBe('2028-04-16');
    expect(isColombianHoliday('2028-02-29')).toBe(false);
    expect(isColombianHoliday('2028-04-13')).toBe(true);
  });

  it('5. year change: each year computed independently, no spill-over', () => {
    expect(colombianHolidays(2026).every((h) => h.date.startsWith('2026'))).toBe(true);
    expect(isColombianHoliday('2026-12-31')).toBe(false);
    expect(isColombianHoliday('2027-01-01')).toBe(true);
    // Coinciding holidays are merged into one date (e.g. Sacred Heart and Saint Peter on 2038-07-05).
    for (let year = 1990; year <= 2100; year++) {
      const dates = colombianHolidays(year).map((h) => h.date);
      expect(new Set(dates).size).toBe(dates.length);
    }
  });
});

describe('F1.7-A effective schedule resolution', () => {
  const weekly = [{ startMinute: H(8), endMinute: H(12) }];
  const special = [{ startMinute: H(9), endMinute: H(11) }];

  it('13. precedence: exception > holiday policy > weekly', () => {
    const base = { dateKey: HOLIDAY_TUE, weekly, holiday: { policy: 'CLOSED' as const, windows: [] } };
    expect(resolveDayWindows(base)).toEqual([]);
    expect(resolveDayWindows({ ...base, exception: { closed: false, windows: special } })).toEqual(special);
    expect(resolveDayWindows({ ...base, dateKey: ORDINARY_WED })).toEqual(weekly);
    expect(resolveDayWindows({ ...base, dateKey: ORDINARY_WED, exception: { closed: true, windows: [] } })).toEqual([]);
  });

  it('8. SPECIAL replaces the weekly windows, never adds to them', () => {
    expect(resolveDayWindows({ dateKey: HOLIDAY_TUE, weekly, holiday: { policy: 'SPECIAL', windows: special } })).toEqual(special);
  });

  it('17-18. window validation: overlap rejected, contiguous accepted, minutes enforced', () => {
    expect(() => normalizeDayWindows([{ startMinute: H(9), endMinute: H(12) }, { startMinute: H(11), endMinute: H(13) }], true)).toThrow('superponerse');
    expect(normalizeDayWindows([{ startMinute: H(12), endMinute: H(14) }, { startMinute: H(9), endMinute: H(12) }], true))
      .toEqual([{ startMinute: H(9), endMinute: H(12) }, { startMinute: H(12), endMinute: H(14) }]);
    for (const bad of [[], [{ startMinute: H(10), endMinute: H(10) }], [{ startMinute: -1, endMinute: 60 }], [{ startMinute: 0, endMinute: 1441 }], [{ startMinute: 9.5, endMinute: 60 }], 'x'])
      expect(() => normalizeDayWindows(bad, true)).toThrow();
    expect(normalizeDayWindows(undefined, false)).toEqual([]);
  });
});

describe('F1.7-A availability engine', () => {
  beforeEach(() => freezeBogotaTime('2026-12-07T06:00:00'));
  afterEach(() => jest.useRealTimers());

  const slots = (fixture: Partial<Fixture>, date: string, durationMinutes = 60) => {
    const prisma = createFakePrisma({ durationMinutes, windows: week(null), ...fixture });
    return new AvailabilityService(prisma).getSlots({ businessId: BUSINESS_ID, itemId: ITEM_ID, durationMinutes, date: day(date) });
  };
  const allSlots = ['08:00', '09:00', '10:00', '11:00'];

  it('6. NORMAL: a holiday uses the weekday schedule; a day off stays off', async () => {
    expect(await slots({}, HOLIDAY_TUE)).toEqual(allSlots);
    expect(await slots({}, HOLIDAY_MON)).toEqual([]); // Monday has no windows
  });

  it('7. CLOSED: no slots on holidays only; a direct booking is rejected', async () => {
    const fixture = { businessHoliday: { holidayPolicy: 'CLOSED' } };
    expect(await slots(fixture, HOLIDAY_TUE)).toEqual([]);
    expect(await slots(fixture, ORDINARY_WED)).toEqual(allSlots);
    const prisma = createFakePrisma({ durationMinutes: 60, windows: week(null), ...fixture });
    await expect(new AvailabilityService(prisma).reserveSlot(prisma, { businessId: BUSINESS_ID, itemId: ITEM_ID, date: HOLIDAY_TUE, startMinute: H(9) }))
      .rejects.toThrow('supera el horario');
  });

  it('8-9. SPECIAL with several windows; opens a usual day off; ordinary days unchanged', async () => {
    const fixture = { businessHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(9), endMinute: H(11) }, { startMinute: H(14), endMinute: H(16) }] } };
    expect(await slots(fixture, HOLIDAY_TUE)).toEqual(['09:00', '10:00', '14:00', '15:00']);
    expect(await slots(fixture, HOLIDAY_MON)).toEqual(['09:00', '10:00', '14:00', '15:00']);
    expect(await slots(fixture, ORDINARY_WED)).toEqual(allSlots);
  });

  it('10-12. exceptions: opening a closed holiday, closing an ordinary day, reducing hours, opening a day off', async () => {
    const closedHolidays = { businessHoliday: { holidayPolicy: 'CLOSED' } };
    expect(await slots({ ...closedHolidays, exceptions: [{ date: HOLIDAY_TUE, closed: false, windows: [{ startMinute: H(10), endMinute: H(12) }] }] }, HOLIDAY_TUE)).toEqual(['10:00', '11:00']);
    expect(await slots({ exceptions: [{ date: ORDINARY_WED, closed: true }] }, ORDINARY_WED)).toEqual([]);
    expect(await slots({ exceptions: [{ date: ORDINARY_WED, closed: false, windows: [{ startMinute: H(8), endMinute: H(10) }] }] }, ORDINARY_WED)).toEqual(['08:00', '09:00']);
    expect(await slots({ exceptions: [{ date: '2026-12-14', closed: false, windows: [{ startMinute: H(8), endMinute: H(9) }] }] }, '2026-12-14')).toEqual(['08:00']);
    // Exceptions of another date do not leak.
    expect(await slots({ exceptions: [{ date: ORDINARY_WED, closed: true }] }, '2026-12-16')).toEqual(allSlots);
  });

  it('13. a service-scoped exception wins over the business-scoped one of the same date', async () => {
    const exceptions = [
      { itemId: null, date: ORDINARY_WED, closed: true },
      { itemId: ITEM_ID, date: ORDINARY_WED, closed: false, windows: [{ startMinute: H(9), endMinute: H(10) }] },
    ];
    expect(await slots({ exceptions }, ORDINARY_WED)).toEqual(['09:00']);
    // Another service's exception never applies.
    expect(await slots({ exceptions: [{ itemId: OTHER_ITEM_ID, date: ORDINARY_WED, closed: true }] }, ORDINARY_WED)).toEqual(allSlots);
  });

  it('14. inheritance: null service policy uses the business one; an own policy overrides it', async () => {
    const business = { businessHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(10), endMinute: H(11) }] } };
    expect(await slots({ ...business, itemHoliday: { holidayPolicy: null } }, HOLIDAY_TUE)).toEqual(['10:00']);
    expect(await slots({ ...business, itemHoliday: { holidayPolicy: 'NORMAL' } }, HOLIDAY_TUE)).toEqual(allSlots);
    expect(await slots({ ...business, itemHoliday: { holidayPolicy: 'CLOSED' } }, HOLIDAY_TUE)).toEqual([]);
    // An own SPECIAL uses its own windows, never the business ones.
    expect(await slots({ ...business, itemHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(15), endMinute: H(16) }] } }, HOLIDAY_TUE)).toEqual(['15:00']);
  });

  it('15. a service with its own weekly windows keeps them under NORMAL and closes under an inherited CLOSED', async () => {
    const own = { windows: [...week(null), ...week(ITEM_ID, H(14), H(16))] };
    expect(await slots(own, HOLIDAY_TUE)).toEqual(['14:00', '15:00']);
    expect(await slots({ ...own, businessHoliday: { holidayPolicy: 'CLOSED' } }, HOLIDAY_TUE)).toEqual([]);
  });

  it('16. shared groups: each member uses its own holiday windows but bookings of any member occupy the capacity', async () => {
    const fixture = {
      scheduleGroupId: 'g',
      itemHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(9), endMinute: H(13) }] },
      extraItems: [{ id: OTHER_ITEM_ID, businessId: BUSINESS_ID, type: 'SERVICE', status: 'ACTIVE', scheduleGroupId: 'g' }],
      reservations: [{ itemId: OTHER_ITEM_ID, date: HOLIDAY_TUE, startMinute: H(10), endMinute: H(11) }],
    };
    expect(await slots(fixture, HOLIDAY_TUE)).toEqual(['09:00', '11:00', '12:00']);
  });

  it('18-19. contiguous windows merge; each duration gets its own grid', async () => {
    const fixture = { businessHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(9), endMinute: H(10) }, { startMinute: H(10), endMinute: H(11, 30) }] } };
    expect(await slots(fixture, HOLIDAY_TUE, 90)).toEqual(['09:00', '10:00']); // 09:00 spans both windows
    expect(await slots(fixture, HOLIDAY_TUE, 30)).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00']);
  });

  it('20. a service without agenda never gets slots, holiday or not', async () => {
    const prisma = createFakePrisma({ durationMinutes: 60, windows: week(null), businessHoliday: { holidayPolicy: 'SPECIAL', holidayWindows: [{ startMinute: H(9), endMinute: H(11) }] } });
    (await prisma.item.findFirst({ where: { id: ITEM_ID } })).requiresAppointment = false;
    expect(await new AvailabilityService(prisma).getSlots({ businessId: BUSINESS_ID, itemId: ITEM_ID, durationMinutes: 60, date: day(HOLIDAY_TUE) })).toEqual([]);
  });

  describe('guardScheduleChange', () => {
    const setup = (reservations: Fixture['reservations']) => {
      const prisma = createFakePrisma({ durationMinutes: 60, windows: week(null), reservations });
      return { prisma, service: new AvailabilityService(prisma) };
    };
    const closeHolidays = (prisma: any) => async () => { (await prisma.business.findFirst({})).holidayPolicy = 'CLOSED'; };

    it('rejects a change that leaves future open bookings outside the schedule, listing them', async () => {
      const { prisma, service } = setup([
        { id: 'on-holiday', date: HOLIDAY_TUE, startMinute: H(9), endMinute: H(10), status: 'PENDING' },
        { id: 'cancelled', date: HOLIDAY_TUE, startMinute: H(10), endMinute: H(11), status: 'CANCELLED' },
        { id: 'ordinary', date: ORDINARY_WED, startMinute: H(9), endMinute: H(10) },
      ]);
      const error = await service.guardScheduleChange(prisma, BUSINESS_ID, [ITEM_ID], closeHolidays(prisma)).catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getResponse()).toMatchObject({
        code: SCHEDULE_CHANGE_AFFECTS_RESERVATIONS, total: 1,
        reservations: [{ id: 'on-holiday', itemId: ITEM_ID, date: HOLIDAY_TUE, startMinute: H(9), endMinute: H(10), status: 'PENDING' }],
      });
    });

    it('does not blame the change for bookings already outside, nor for past ones', async () => {
      const { prisma, service } = setup([
        { id: 'already-outside', date: ORDINARY_WED, startMinute: H(15), endMinute: H(16) },
        { id: 'past', date: '2026-12-01', startMinute: H(9), endMinute: H(10) },
      ]);
      await expect(service.guardScheduleChange(prisma, BUSINESS_ID, undefined, closeHolidays(prisma))).resolves.toBeUndefined();
    });
  });
});
