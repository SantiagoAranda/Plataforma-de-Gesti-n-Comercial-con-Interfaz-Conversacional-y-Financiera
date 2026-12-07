import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { HolidayPolicy, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { normalizeDayWindows } from '../items/item-service-policy';
import { AvailabilityService, effectiveHolidayConfig, formatDateKey, parseDateKey } from './availability.service';
import { colombianHolidays } from './colombian-holidays';
import {
  CreateScheduleExceptionDto,
  HolidaySettingsDto,
  ItemHolidaySettingsDto,
  UpdateScheduleExceptionDto,
} from './dto/schedule-settings.dto';

const EXCEPTION_LIST_LIMIT = 500;
const HOLIDAY_SELECT = { holidayPolicy: true, holidayWindows: true } as const;

/** F1.7-A: holiday policies and per-date exceptions. Every write goes through guardScheduleChange. */
@Injectable()
export class ScheduleSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: AvailabilityService,
  ) {}

  holidays(yearInput: string | undefined) {
    const year = yearInput === undefined ? Number(formatDateKey(this.availability.businessToday('').date).slice(0, 4)) : Number(yearInput);
    if (!Number.isInteger(year) || year < 1984 || year > 2200)
      throw new BadRequestException('El año no es válido.');
    return { year, holidays: colombianHolidays(year) };
  }

  async getHolidaySettings(businessId: string) {
    const business = await this.prisma.business.findFirst({ where: { id: businessId }, select: HOLIDAY_SELECT });
    if (!business) throw new NotFoundException('Negocio no encontrado');
    return effectiveHolidayConfig(null, business);
  }

  async updateHolidaySettings(businessId: string, dto: HolidaySettingsDto) {
    const windows = this.policyWindows(dto.policy, dto.windows);
    return this.prisma.$transaction((tx) =>
      this.availability.guardScheduleChange(tx, businessId, undefined, async () => {
        const business = await tx.business.update({ where: { id: businessId }, data: { holidayPolicy: dto.policy, holidayWindows: windows }, select: HOLIDAY_SELECT });
        return effectiveHolidayConfig(null, business);
      }));
  }

  async getItemHolidaySettings(businessId: string, itemId: string) {
    const [item, business] = await Promise.all([
      this.findService(this.prisma, businessId, itemId),
      this.prisma.business.findFirst({ where: { id: businessId }, select: HOLIDAY_SELECT }),
    ]);
    return this.itemSettingsView(item, business);
  }

  async updateItemHolidaySettings(businessId: string, itemId: string, dto: ItemHolidaySettingsDto) {
    const windows = dto.policy ? this.policyWindows(dto.policy, dto.windows) : [];
    return this.prisma.$transaction((tx) =>
      this.availability.guardScheduleChange(tx, businessId, [itemId], async () => {
        await this.findService(tx, businessId, itemId);
        const item = await tx.item.update({ where: { id: itemId }, data: { holidayPolicy: dto.policy, holidayWindows: windows }, select: HOLIDAY_SELECT });
        const business = await tx.business.findFirst({ where: { id: businessId }, select: HOLIDAY_SELECT });
        return this.itemSettingsView(item, business);
      }));
  }

  /** Exceptions from `from` (default: today) to `to`; with itemId, that service's and the business-wide ones. */
  async listExceptions(businessId: string, query: { from?: string; to?: string; itemId?: string }) {
    const from = query.from ? this.dateKey(query.from) : this.availability.businessToday(businessId).date;
    const to = query.to ? this.dateKey(query.to) : undefined;
    const rows = await this.prisma.serviceScheduleException.findMany({
      where: {
        businessId,
        date: { gte: from, ...(to ? { lte: to } : {}) },
        ...(query.itemId ? { OR: [{ itemId: query.itemId }, { itemId: null }] } : {}),
      },
      orderBy: [{ date: 'asc' }, { itemId: 'asc' }, { id: 'asc' }],
      take: EXCEPTION_LIST_LIMIT,
    });
    return rows.map(toExceptionView);
  }

  async createException(businessId: string, dto: CreateScheduleExceptionDto) {
    const itemId = dto.itemId ?? null;
    const data = this.exceptionData(businessId, dto.date, dto.closed, dto.windows);
    return this.writeException(businessId, itemId, async (tx) => {
      if (itemId) await this.findService(tx, businessId, itemId);
      return tx.serviceScheduleException.create({ data: { businessId, itemId, ...data, reason: dto.reason?.trim() || null } });
    });
  }

  async updateException(businessId: string, id: string, dto: UpdateScheduleExceptionDto) {
    const existing = await this.findException(this.prisma, businessId, id);
    return this.writeException(businessId, existing.itemId, async (tx) => {
      const current = await this.findException(tx, businessId, id);
      const closed = dto.closed ?? current.closed;
      const data = this.exceptionData(
        businessId,
        dto.date ?? formatDateKey(current.date),
        closed,
        dto.windows ?? (closed ? [] : (current.windows as any[])),
      );
      return tx.serviceScheduleException.update({
        where: { id },
        data: { ...data, ...(dto.reason !== undefined ? { reason: dto.reason?.trim() || null } : {}) },
      });
    });
  }

  /** Removing an exception restores the automatically computed schedule of that date. */
  async deleteException(businessId: string, id: string) {
    const existing = await this.findException(this.prisma, businessId, id);
    await this.writeException(businessId, existing.itemId, async (tx) => {
      await this.findException(tx, businessId, id);
      return tx.serviceScheduleException.delete({ where: { id } });
    });
    return { id, deleted: true };
  }

  private async writeException(
    businessId: string,
    itemId: string | null,
    write: (tx: Prisma.TransactionClient) => Promise<Parameters<typeof toExceptionView>[0]>,
  ) {
    try {
      const row = await this.prisma.$transaction((tx) =>
        this.availability.guardScheduleChange(tx, businessId, itemId ? [itemId] : undefined, () => write(tx)));
      return toExceptionView(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new ConflictException({ code: 'SCHEDULE_EXCEPTION_DUPLICATE', message: 'Ya existe una excepción para esa fecha y alcance.' });
      throw error;
    }
  }

  private policyWindows(policy: HolidayPolicy, windows: unknown) {
    // Only SPECIAL uses windows; other policies store none, so a stale list can never resurface.
    return policy === 'SPECIAL' ? normalizeDayWindows(windows, true) : [];
  }

  private exceptionData(businessId: string, dateKey: string, closed: boolean, windows: unknown) {
    const date = this.dateKey(dateKey);
    if (date < this.availability.businessToday(businessId).date)
      throw new BadRequestException({ code: 'SCHEDULE_EXCEPTION_PAST_DATE', message: 'No se pueden crear excepciones en fechas pasadas.' });
    if (closed && Array.isArray(windows) && windows.length)
      throw new BadRequestException({ code: 'INVALID_SCHEDULE_WINDOWS', message: 'Un día cerrado no admite franjas.' });
    return { date, closed, windows: closed ? [] : normalizeDayWindows(windows, true) };
  }

  private dateKey(value: string) {
    const date = parseDateKey(value);
    if (!date) throw new BadRequestException({ code: 'INVALID_DATE', message: 'La fecha no es válida.' });
    return date;
  }

  private async findService(db: Prisma.TransactionClient | PrismaService, businessId: string, itemId: string) {
    const item = await db.item.findFirst({ where: { id: itemId, businessId }, select: { id: true, type: true, ...HOLIDAY_SELECT } });
    if (!item) throw new NotFoundException('Servicio no encontrado');
    if (item.type !== 'SERVICE') throw new BadRequestException('El ítem seleccionado no es un servicio.');
    return item;
  }

  private async findException(db: Prisma.TransactionClient | PrismaService, businessId: string, id: string) {
    const row = await db.serviceScheduleException.findFirst({ where: { id, businessId } });
    if (!row) throw new NotFoundException('Excepción no encontrada');
    return row;
  }

  private itemSettingsView(
    item: { holidayPolicy: HolidayPolicy | null; holidayWindows: Prisma.JsonValue },
    business: { holidayPolicy: HolidayPolicy; holidayWindows: Prisma.JsonValue } | null,
  ) {
    return {
      // null => inherits the business policy.
      policy: item.holidayPolicy,
      windows: item.holidayPolicy ? effectiveHolidayConfig(item, null).windows : [],
      inherited: effectiveHolidayConfig(null, business),
      effective: effectiveHolidayConfig(item, business),
    };
  }
}

function toExceptionView(row: {
  id: string; itemId: string | null; date: Date; closed: boolean; windows: Prisma.JsonValue; reason: string | null;
}) {
  return { id: row.id, itemId: row.itemId, date: formatDateKey(row.date), closed: row.closed, windows: row.windows, reason: row.reason };
}
