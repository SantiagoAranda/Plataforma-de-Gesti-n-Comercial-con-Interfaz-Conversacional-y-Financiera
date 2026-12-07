import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { lockItemConfiguration } from './item-service-policy';
import { bogotaNow, reservationReached } from '../reservations/reservation-lifecycle';

/**
 * F1.6-C: membership of shared schedule groups (Item.scheduleGroupId).
 *
 * Lock protocol (compatible with F1.6-B bookings: Reservation row -> own Item FOR SHARE -> advisory):
 * a membership change locks FOR UPDATE, in one sorted statement, every item it names plus every member
 * of their current groups. Bookings only hold their own item, so they serialize against any change of
 * their group, and two membership changes lock in the same global order (no deadlock).
 */
export const SHARED_SCHEDULE_MAX_ITEMS = 50;
const MAX_REPORTED_CONFLICTS = 10;

export type SharedScheduleRequest = { itemIds: string[]; previousItemIds: string[] };
type Tx = Prisma.TransactionClient;
type MemberRow = { id: string; name: string; type: string; status: string; requiresAppointment: boolean; durationMinutes: number | null; scheduleGroupId: string | null };
const memberSelect = { id: true, name: true, type: true, status: true, requiresAppointment: true, durationMinutes: true, scheduleGroupId: true } as const;

const invalid = (message: string, invalidItemIds: string[] = []) =>
  new BadRequestException({ code: 'SHARED_SCHEDULE_INVALID_ITEMS', message, invalidItemIds });
const stale = (currentItemIds: string[], missingItemIds: string[] = []) =>
  new ConflictException({
    code: 'SHARED_SCHEDULE_PREVIEW_STALE',
    message: 'Los servicios que comparten horario cambiaron. Revisa la vista previa e inténtalo de nuevo.',
    currentItemIds, missingItemIds,
  });
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
const eligible = (row?: { type: string; requiresAppointment: boolean }) => row?.type === 'SERVICE' && row.requiresAppointment;

/** Other members of the group of `itemId` (unlocked read, for hints only). */
async function currentOthers(tx: Tx, businessId: string, itemId: string) {
  const item = await tx.item.findFirst({ where: { id: itemId, businessId }, select: { scheduleGroupId: true } });
  if (!item?.scheduleGroupId) return [];
  const rows = await tx.item.findMany({ where: { businessId, scheduleGroupId: item.scheduleGroupId, id: { not: itemId } }, select: { id: true }, orderBy: { id: 'asc' } });
  return rows.map((r) => r.id);
}

/**
 * Locks every item a membership change around `ids` can touch and returns them as read under the lock.
 * The closure is computed without locks; a member that joined in between makes the view stale (409).
 */
export async function lockMembership(tx: Tx, businessId: string, ids: string[], subjectId: string) {
  const seed = await tx.item.findMany({ where: { businessId, id: { in: ids } }, select: { id: true, scheduleGroupId: true } });
  const seedGroups = [...new Set(seed.map((r) => r.scheduleGroupId).filter((g): g is string => !!g))];
  const members = seedGroups.length ? await tx.item.findMany({ where: { businessId, scheduleGroupId: { in: seedGroups } }, select: { id: true } }) : [];
  const closure = [...new Set([...seed.map((r) => r.id), ...members.map((m) => m.id)])].sort();
  await lockItemConfiguration(tx, businessId, closure, true);
  const rows: MemberRow[] = await tx.item.findMany({ where: { businessId, id: { in: closure } }, select: memberSelect });
  const groups = [...new Set(rows.map((r) => r.scheduleGroupId).filter((g): g is string => !!g))];
  const outside = groups.length ? await tx.item.count({ where: { businessId, scheduleGroupId: { in: groups }, id: { notIn: closure } } }) : 0;
  if (outside) throw stale(await currentOthers(tx, businessId, subjectId));
  return new Map<string, MemberRow>(rows.map((r) => [r.id, r]));
}

/** Dissolves groups left with a single member: nobody shares an agenda alone. */
export async function normalizeGroups(tx: Tx, businessId: string, groupIds: Array<string | null>) {
  const ids = [...new Set(groupIds.filter((g): g is string => !!g))];
  if (!ids.length) return;
  const rows = await tx.item.findMany({ where: { businessId, scheduleGroupId: { in: ids } }, select: { id: true, scheduleGroupId: true } });
  const single = ids.filter((g) => rows.filter((r) => r.scheduleGroupId === g).length === 1);
  if (single.length) await tx.item.updateMany({ where: { businessId, scheduleGroupId: { in: single } }, data: { scheduleGroupId: null } });
}

/** Leaves the current group (caller holds the membership lock). */
export async function leaveGroup(tx: Tx, businessId: string, itemId: string, groupId: string | null) {
  if (!groupId) return;
  await tx.item.update({ where: { id: itemId }, data: { scheduleGroupId: null } });
  await normalizeGroups(tx, businessId, [groupId]);
}

/**
 * Rejects joining services whose open bookings (future or in progress, Bogotá) overlap. Only pairs
 * that did not share capacity before are compared; contiguous intervals are compatible.
 */
async function assertNoConflicts(tx: Tx, businessId: string, rows: Map<string, MemberRow>, finalIds: string[], now: Date) {
  const today = new Date(`${bogotaNow(now).today}T00:00:00.000Z`);
  const open = (await tx.reservation.findMany({
    where: { businessId, itemId: { in: finalIds }, status: { in: ['PENDING', 'CONFIRMED'] }, date: { gte: today } },
    select: { itemId: true, date: true, startMinute: true, endMinute: true },
    orderBy: [{ date: 'asc' }, { startMinute: 'asc' }],
  })).filter((r) => !reservationReached(r, r.endMinute, now));
  const component = (itemId: string) => rows.get(itemId)?.scheduleGroupId ?? itemId;
  const side = (r: (typeof open)[number]) => ({ itemId: r.itemId, name: rows.get(r.itemId)?.name ?? '', start: r.startMinute, end: r.endMinute });
  const conflicts: Array<{ date: string; a: ReturnType<typeof side>; b: ReturnType<typeof side> }> = [];
  for (let i = 0; i < open.length; i++) {
    for (let j = i + 1; j < open.length && open[j].date.getTime() === open[i].date.getTime(); j++) {
      const [a, b] = [open[i], open[j]];
      if (component(a.itemId) !== component(b.itemId) && a.startMinute < b.endMinute && b.startMinute < a.endMinute)
        conflicts.push({ date: a.date.toISOString().slice(0, 10), a: side(a), b: side(b) });
    }
  }
  if (conflicts.length)
    throw new ConflictException({
      code: 'SHARED_SCHEDULE_CONFLICT',
      message: 'Hay reservas abiertas que se superponen entre estos servicios. Resuélvelas antes de compartir el horario.',
      total: conflicts.length,
      conflicts: conflicts.slice(0, MAX_REPORTED_CONFLICTS),
    });
}

export const sharedScheduleLockIds = (subjectId: string, r: SharedScheduleRequest) => [subjectId, ...r.itemIds, ...r.previousItemIds];

/**
 * Request checks that need no lock. Run before lockMembership so products or foreign ids are never
 * locked (they are re-validated under the lock). Callers that lock first must call this before.
 */
export async function precheckSharedSchedule(tx: Tx, businessId: string, subjectId: string, request: SharedScheduleRequest) {
  const { itemIds, previousItemIds } = request;
  for (const list of [itemIds, previousItemIds]) {
    if (list.length > SHARED_SCHEDULE_MAX_ITEMS) throw invalid(`Máximo ${SHARED_SCHEDULE_MAX_ITEMS} servicios por horario compartido.`);
    if (new Set(list).size !== list.length) throw invalid('Hay servicios repetidos.');
    if (list.includes(subjectId)) throw invalid('El servicio no puede compartir horario consigo mismo.', [subjectId]);
  }
  const ids = [...new Set([...itemIds, ...previousItemIds])];
  const visible = await tx.item.findMany({ where: { businessId, id: { in: ids } }, select: { id: true, type: true, requiresAppointment: true } });
  // A previous member may have left the agenda since (stale, checked under the lock); it is still a service.
  const unknown = [...itemIds.filter((id) => !eligible(visible.find((r) => r.id === id))), ...previousItemIds.filter((id) => visible.find((r) => r.id === id)?.type !== 'SERVICE')];
  if (unknown.length) throw invalid('Algunos servicios no existen o no admiten agenda compartida.', [...new Set(unknown)]);
}

/**
 * Applies the final composition requested for `subjectId`. `itemIds` are the other members it must
 * share with ([] = leave the group); `previousItemIds` is the composition the client started from.
 * Joining a service that already shares requires listing its whole group; nothing merges implicitly.
 * Members dropped from the subject's group keep sharing among themselves (singletons are dissolved).
 */
export async function applySharedSchedule(
  tx: Tx, businessId: string, subjectId: string, request: SharedScheduleRequest,
  subject: { eligible: boolean }, now = new Date(),
) {
  const { itemIds, previousItemIds } = request;
  if (itemIds.length && !subject.eligible) throw invalid('Solo los servicios con agenda pueden compartir horario.', [subjectId]);
  await precheckSharedSchedule(tx, businessId, subjectId, request);
  const rows = await lockMembership(tx, businessId, sharedScheduleLockIds(subjectId, request), subjectId);
  const self = rows.get(subjectId);
  if (!self) throw invalid('El servicio no existe.', [subjectId]);
  const membersOf = (groupId: string | null) => groupId ? [...rows.values()].filter((r) => r.scheduleGroupId === groupId).map((r) => r.id) : [];
  const current = membersOf(self.scheduleGroupId).filter((id) => id !== subjectId).sort();
  if (!sameSet(current, previousItemIds)) throw stale(current);
  if (sameSet(itemIds, current)) return; // nothing changes (also [] for a service without group)

  if (!itemIds.length) return leaveGroup(tx, businessId, subjectId, self.scheduleGroupId);

  // A new candidate is a service without group; archived members of merged groups are carried along.
  const isNew = (row: MemberRow) => !row.scheduleGroupId;
  const rejected = itemIds.filter((id) => !eligible(rows.get(id)) || (isNew(rows.get(id)) && rows.get(id).status !== 'ACTIVE'));
  if (isNew(self) && self.status !== 'ACTIVE') rejected.unshift(subjectId);
  if (rejected.length) throw invalid('Solo servicios activos con agenda pueden sumarse a un horario compartido.', rejected);

  const finalIds = [subjectId, ...itemIds];
  const missing = itemIds
    .map((id) => rows.get(id).scheduleGroupId)
    .filter((g) => g && g !== self.scheduleGroupId)
    .flatMap((g) => membersOf(g))
    .filter((id) => !finalIds.includes(id));
  if (missing.length) throw stale(current, [...new Set(missing)].sort());

  await assertNoConflicts(tx, businessId, rows, finalIds, now);
  const touched = [self.scheduleGroupId, ...itemIds.map((id) => rows.get(id).scheduleGroupId)];
  await tx.item.updateMany({ where: { businessId, id: { in: finalIds } }, data: { scheduleGroupId: randomUUID() } });
  await normalizeGroups(tx, businessId, touched);
}

/** Same-business members of each item's group (itself excluded), for responses. */
export async function sharedScheduleOf<T extends { id: string; scheduleGroupId?: string | null }>(
  db: Prisma.TransactionClient, businessId: string, items: T[],
) {
  const groups = [...new Set(items.map((i) => i.scheduleGroupId).filter((g): g is string => !!g))];
  const members = groups.length
    ? await db.item.findMany({ where: { businessId, scheduleGroupId: { in: groups } }, select: { id: true, name: true, durationMinutes: true, status: true, scheduleGroupId: true }, orderBy: { name: 'asc' } })
    : [];
  return items.map((item) => ({
    ...item,
    scheduleGroupId: item.scheduleGroupId ?? null,
    sharedSchedule: members
      .filter((m) => item.scheduleGroupId && m.scheduleGroupId === item.scheduleGroupId && m.id !== item.id)
      .map(({ id, name, durationMinutes, status }) => ({ id, name, durationMinutes, status })),
  }));
}
