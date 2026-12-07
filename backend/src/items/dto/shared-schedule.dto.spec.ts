import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'node:crypto';
import { UpdateItemDto } from './update-item.dto';
import { CreateItemDto } from './create-item.dto';

// F1.6-C request shape, enforced by the global ValidationPipe (whitelist + forbidNonWhitelisted).
const errors = async (cls: any, sharedSchedule: unknown) => {
  const found = await validate(plainToInstance(cls, { type: 'SERVICE', name: 'x', price: 1, sharedSchedule }), { whitelist: true, forbidNonWhitelisted: true });
  return found.filter((e) => e.property === 'sharedSchedule');
};
const ids = (n: number) => Array.from({ length: n }, () => randomUUID());

describe('sharedSchedule DTO (F1.6-C)', () => {
  it.each([UpdateItemDto, CreateItemDto])('%p accepts omitted, empty and 50-member lists', async (cls) => {
    expect(await errors(cls, undefined)).toHaveLength(0);
    expect(await errors(cls, { itemIds: [], previousItemIds: [] })).toHaveLength(0);
    expect(await errors(cls, { itemIds: ids(50), previousItemIds: ids(3) })).toHaveLength(0);
  });

  it.each([UpdateItemDto, CreateItemDto])('%p rejects invalid UUIDs, duplicates, more than 50, missing lists and extra fields', async (cls) => {
    const id = randomUUID();
    for (const bad of [
      { itemIds: ['not-a-uuid'], previousItemIds: [] },
      { itemIds: [id, id], previousItemIds: [] },
      { itemIds: [], previousItemIds: [id, id] },
      { itemIds: ids(51), previousItemIds: [] },
      { itemIds: [] },
      { itemIds: [], previousItemIds: [], scheduleGroupId: 'g' },
      { itemIds: 'x', previousItemIds: [] },
    ]) expect(await errors(cls, bad)).not.toHaveLength(0);
  });

  it('the group id itself can never be written through the API', async () => {
    const found = await validate(plainToInstance(UpdateItemDto, { scheduleGroupId: 'g' }), { whitelist: true, forbidNonWhitelisted: true });
    expect(found.map((e) => e.property)).toContain('scheduleGroupId');
  });
});
