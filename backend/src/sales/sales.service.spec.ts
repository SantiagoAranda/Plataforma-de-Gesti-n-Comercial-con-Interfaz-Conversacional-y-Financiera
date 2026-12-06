import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import { SalesService } from './sales.service';
import {
  BUSINESS_ID,
  createFakePrisma,
  Fixture,
  freezeBogotaTime,
  ITEM_ID,
} from '../availability/availability.test-utils';

function withLifecycleMocks(prisma: any) {
  const extend = (db: any) => {
    db.$queryRaw ??= (jest.fn() as any).mockResolvedValue([]);
    db.accountingMovement ??= { findMany: (jest.fn() as any).mockResolvedValue([]) };
    db.inventoryMovement ??= { findMany: (jest.fn() as any).mockResolvedValue([]) };
    db.reservation ??= {};
    db.reservation.findFirst ??= (jest.fn() as any).mockResolvedValue(null);
    return db;
  };
  extend(prisma);
  if (prisma.$transaction) {
    const original = prisma.$transaction;
    prisma.$transaction = jest.fn((fn: any, ...options: any[]) => original((tx: any) => {
      tx.item ??= prisma.item;
      return fn(extend(tx));
    }, ...options));
  }
  return prisma;
}

describe('SalesService.findAll', () => {
  const businessId = 'business-1';

  function createService(orders: any[], reservations: any[]) {
    const prisma = {
      order: {
        findMany: (jest.fn() as any).mockResolvedValue(orders),
      },
      reservation: {
        findMany: (jest.fn() as any).mockResolvedValue(reservations),
      },
      unitConversion: {
        findMany: (jest.fn() as any).mockResolvedValue([]),
      },
    } as any;

    return new SalesService(withLifecycleMocks(prisma), {} as any, {} as any, {} as any, {} as any);
  }

  it('keeps cancelled orders and reservations excluded unless includeCancelled is explicit', async () => {
    const service = createService([], []);
    const prisma = (service as any).prisma;

    // The listing query (the other order.findMany only resolves mirror ids).
    const listQuery = () =>
      prisma.order.findMany.mock.calls
        .filter(([args]: any) => 'archived' in args.where)
        .at(-1)[0];

    await service.findAll(businessId);
    expect(listQuery()).toEqual(
      expect.objectContaining({ where: expect.objectContaining({ status: { not: 'CANCELLED' } }) }),
    );
    expect(prisma.reservation.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: { not: 'CANCELLED' } }) }),
    );

    await service.findAll(businessId, { includeCancelled: true });
    expect(listQuery()).toEqual(
      expect.objectContaining({ where: expect.not.objectContaining({ status: expect.anything() }) }),
    );
    expect(prisma.reservation.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: expect.not.objectContaining({ status: expect.anything() }) }),
    );
  });

  it('maps mixed manual orders without assuming the first line is the only type', async () => {
    const createdAt = new Date('2026-06-24T12:00:00.000Z');
    const service = createService(
      [
        {
          id: 'order-1',
          customerName: null,
          customerWhatsapp: null,
          paymentMethod: 'CASH',
          total: new Prisma.Decimal(150),
          status: 'SENT',
          inventoryPostedAt: null,
          accountingPostedAt: null,
          createdAt,
          origin: 'MANUAL',
          items: [
            {
              id: 'line-product',
              itemId: 'product-1',
              itemNameSnapshot: 'Producto',
              itemTypeSnapshot: 'PRODUCT',
              quantity: 1,
              unitPrice: new Prisma.Decimal(100),
              lineTotal: new Prisma.Decimal(100),
              inventoryModeSnapshot: 'NONE',
              durationMinutesSnapshot: null,
              excludedOptionalIngredientIds: null,
              item: null,
              options: [],
            },
            {
              id: 'line-service',
              itemId: 'service-1',
              itemNameSnapshot: 'Servicio',
              itemTypeSnapshot: 'SERVICE',
              quantity: 1,
              unitPrice: new Prisma.Decimal(50),
              lineTotal: new Prisma.Decimal(50),
              inventoryModeSnapshot: 'NONE',
              durationMinutesSnapshot: 60,
              excludedOptionalIngredientIds: null,
              item: null,
              options: [],
            },
          ],
        },
      ],
      [],
    );

    await expect(service.findAll(businessId)).resolves.toEqual([
      expect.objectContaining({
        id: 'order-1',
        items: [
          expect.objectContaining({ name: 'Producto' }),
          expect.objectContaining({ name: 'Servicio', durationMin: 60 }),
        ],
      }),
    ]);
  });

  it('maps an incomplete reservation safely when its item relation is missing', async () => {
    const createdAt = new Date('2026-06-24T12:00:00.000Z');
    const service = createService(
      [],
      [
        {
          id: 'reservation-1',
          itemId: 'missing-service',
          item: null,
          customerName: null,
          customerWhatsapp: null,
          paymentMethod: null,
          status: 'PENDING',
          inventoryPostedAt: null,
          createdAt,
          updatedAt: createdAt,
          origin: 'MANUAL',
          date: createdAt,
          startMinute: 600,
        },
      ],
    );

    await expect(service.findAll(businessId)).resolves.toEqual([
      expect.objectContaining({
        id: 'reservation-1',
        total: 0,
        inventoryPostedAt: null,
        accountingPostedAt: null,
        items: [
          expect.objectContaining({
            name: 'Servicio no disponible',
            price: 0,
            durationMin: null,
          }),
        ],
      }),
    ]);
  });

  it('maps the persisted fiscal context and tax lines without recalculating them', async () => {
    const createdAt = new Date('2026-06-24T12:00:00.000Z');
    const service = createService(
      [
        {
          id: 'order-fiscal',
          customerName: 'Comprador',
          customerWhatsapp: null,
          paymentMethod: 'CASH',
          total: new Prisma.Decimal(100000),
          status: 'COMPLETED',
          inventoryPostedAt: createdAt,
          accountingPostedAt: createdAt,
          createdAt,
          origin: 'MANUAL',
          fiscalContext: {
            subtotal: new Prisma.Decimal(100000),
            chargedTaxTotal: new Prisma.Decimal(19000),
            withheldTaxTotal: new Prisma.Decimal(400),
            netReceived: new Prisma.Decimal(118600),
          },
          taxLines: [
            {
              taxType: 'IVA',
              applied: true,
              taxAmount: new Prisma.Decimal(19000),
            },
            {
              taxType: 'RETEICA',
              applied: true,
              taxAmount: new Prisma.Decimal(400),
            },
          ],
          items: [
            {
              id: 'line-product',
              itemId: 'product-1',
              itemNameSnapshot: 'Producto IVA',
              itemTypeSnapshot: 'PRODUCT',
              quantity: 1,
              unitPrice: new Prisma.Decimal(100000),
              lineTotal: new Prisma.Decimal(100000),
              inventoryModeSnapshot: 'NONE',
              durationMinutesSnapshot: null,
              excludedOptionalIngredientIds: null,
              item: null,
              options: [],
            },
          ],
        },
      ],
      [],
    );

    const [sale] = await service.findAll(businessId);

    expect(sale.fiscalSummary).toEqual({
      subtotal: 100000,
      iva: 19000,
      impoconsumo: 0,
      reteFuente: 0,
      reteIva: 0,
      reteIca: 400,
      totalCollected: 119000,
      totalCharged: 19000,
      totalWithheld: 400,
      netReceived: 118600,
    });
  });

  it('returns null fiscal data for a legacy order without an OrderFiscalContext', async () => {
    const createdAt = new Date('2026-08-09T12:00:00.000Z');
    const service = createService(
      [
        {
          id: 'legacy-order',
          customerName: null,
          customerWhatsapp: null,
          paymentMethod: 'CASH',
          total: new Prisma.Decimal(100),
          status: 'SENT',
          inventoryPostedAt: null,
          accountingPostedAt: null,
          createdAt,
          origin: 'MANUAL',
          fiscalContext: null,
          taxLines: [],
          taxSnapshot: null,
          items: [],
        },
      ],
      [],
    );

    const [sale] = await service.findAll(businessId);

    expect(sale.fiscalSummary).toBeNull();
    expect(sale.fiscalContext).toBeNull();
    expect(sale.taxLines).toEqual([]);
  });

  it('returns an empty list when there are no orders or reservations', async () => {
    const service = createService([], []);

    await expect(service.findAll(businessId)).resolves.toEqual([]);
  });
});

describe('SalesService.remove', () => {
  const businessId = 'business-1';
  const mockFn = () => jest.fn() as any;

  function createService(order: Record<string, any> | null) {
    const inventoryService = {
      reverseInventoryConsumptionForOrder: jest.fn(),
      applyInventoryConsumptionForOrder: jest.fn(),
    } as any;

    const prisma = {
      reservation: {
        findFirst: mockFn(),
        update: mockFn(),
        updateMany: mockFn(),
      },
      order: {
        findFirst: mockFn().mockResolvedValue(order),
        update: mockFn().mockResolvedValue({ id: 'order-1', archived: true }),
      },
      orderItem: {
        findMany: mockFn(),
      },
      item: {
        findMany: mockFn(),
      },
      $transaction: jest.fn((fn: (tx: any) => unknown) => fn(prisma)),
    } as any;

    const accountingService = {} as any;

    return {
      service: new SalesService(
        withLifecycleMocks(prisma),
        accountingService,
        inventoryService,
        {} as any,
        {} as any,
      ),
      prisma,
      inventoryService,
    };
  }

  it('archives non-completed orders', async () => {
    const { service, prisma, inventoryService } = createService({
      id: 'order-1',
      businessId,
      status: 'SENT',
      inventoryPostedAt: null,
    });

    await expect(
      service.remove(businessId, 'order-1', 'ORDER'),
    ).resolves.toEqual(expect.objectContaining({ archived: true }));
    expect(prisma.order.update).toHaveBeenCalledTimes(1);
    expect(
      inventoryService.reverseInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
    expect(
      inventoryService.applyInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
  });

  it('archives COMPLETED orders when inventoryPostedAt is null', async () => {
    const { service, prisma, inventoryService } = createService({
      id: 'order-1',
      businessId,
      status: 'COMPLETED',
      inventoryPostedAt: null,
    });

    await expect(
      service.remove(businessId, 'order-1', 'ORDER'),
    ).resolves.toEqual(expect.objectContaining({ archived: true }));
    expect(prisma.order.update).toHaveBeenCalledTimes(1);
    expect(
      inventoryService.reverseInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
    expect(
      inventoryService.applyInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
  });

  it('blocks deletion for COMPLETED orders with inventoryPostedAt set', async () => {
    const { service, prisma, inventoryService } = createService({
      id: 'order-1',
      businessId,
      status: 'COMPLETED',
      inventoryPostedAt: new Date(),
    });

    await expect(
      service.remove(businessId, 'order-1', 'ORDER'),
    ).rejects.toThrow(
      'No se puede eliminar una venta confirmada con inventario impactado. Primero debe revertirse.',
    );
    await expect(
      service.remove(businessId, 'order-1', 'ORDER'),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(prisma.order.update).not.toHaveBeenCalled();
    expect(
      inventoryService.reverseInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
    expect(
      inventoryService.applyInventoryConsumptionForOrder,
    ).not.toHaveBeenCalled();
  });
});

describe('SalesService manual service mirror reservations', () => {
  const businessId = BUSINESS_ID;
  const serviceItem = {
    id: ITEM_ID,
    businessId,
    name: 'Servicio Test 1M',
    status: 'ACTIVE',
    type: 'SERVICE',
    inventoryMode: 'NONE',
    price: new Prisma.Decimal(1000000),
    durationMinutes: 60,
    recipes: [],
    optionGroups: [],
  };

  function createService(fixture: Partial<Fixture> = {}) {
    // 2026-06-30 is a Tuesday; the service opens 09:00-13:00.
    const tx = createFakePrisma({
      durationMinutes: 60,
      windows: [
        { itemId: ITEM_ID, weekday: 'TUE', startMinute: 540, endMinute: 780 },
      ],
      ...fixture,
    });
    tx.order = {
      create: (jest.fn() as any).mockResolvedValue({
        id: 'order-1',
        businessId,
        origin: 'MANUAL',
        customerName: 'Cliente',
        customerWhatsapp: '573001112233',
        paymentMethod: 'CASH',
        total: new Prisma.Decimal(1000000),
        items: [{ itemId: serviceItem.id, quantity: 1 }],
      }),
    };
    const prisma = {
      item: {
        findMany: (jest.fn() as any).mockResolvedValue([serviceItem]),
      },
      reservation: {
        findFirst: (jest.fn() as any).mockResolvedValue(null),
      },
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => fn(tx)),
    } as any;
    const itemOptionsService = {
      resolveSelectionsForOrderLine: (jest.fn() as any).mockResolvedValue({
        optionsTotal: new Prisma.Decimal(0),
        snapshots: [],
      }),
    } as any;
    const inventoryService = {
      expandOrderItemsToIngredients: (jest.fn() as any).mockResolvedValue([]),
      validateStockAvailability: (jest.fn() as any).mockResolvedValue({
        ok: true,
        requirements: [],
      }),
    } as any;

    return {
      service: new SalesService(
        withLifecycleMocks(prisma),
        {} as any,
        inventoryService,
        itemOptionsService,
        {} as any,
      ),
      prisma,
      tx,
    };
  }

  const createSale = (service: SalesService, scheduledAt: string) =>
    service.create(businessId, {
      origin: 'MANUAL',
      type: 'SERVICIO',
      status: 'PENDIENTE',
      customerName: 'Cliente',
      customerWhatsapp: '573001112233',
      paymentMethod: 'CASH',
      scheduledAt,
      // Ignored for scheduling: the stored service duration is the source of truth.
      durationMinutes: 999,
      items: [{ itemId: serviceItem.id, quantity: 1 }],
    });

  beforeEach(() => freezeBogotaTime('2026-06-20T08:00:00'));
  afterEach(() => jest.useRealTimers());

  it('creates an Order and mirror Reservation (id = orderId) validated inside the transaction', async () => {
    const { service, prisma, tx } = createService();

    const result = await createSale(service, '2026-06-30T10:00:00');

    expect(result).toEqual(expect.objectContaining({ id: 'order-1' }));
    // No validation outside the write transaction any more.
    expect(prisma.reservation.findFirst).not.toHaveBeenCalled();
    const lockAt = tx.$executeRaw.mock.invocationCallOrder[0];
    expect(lockAt).toBeGreaterThan(tx.order.create.mock.invocationCallOrder[0]);
    expect(lockAt).toBeLessThan(tx.reservation.create.mock.invocationCallOrder[0]);
    expect(tx.reservation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        id: 'order-1',
        businessId,
        itemId: serviceItem.id,
        customerName: 'Cliente',
        customerWhatsapp: '573001112233',
        startMinute: 600,
        endMinute: 660,
        // Every new booking is policy 2: born CONFIRMED, effects on completion.
        status: 'CONFIRMED',
        commercialPolicyVersion: 2,
        origin: 'MANUAL',
      }),
    });
  });

  it('rejects an occupied slot with 409 before writing the mirror (order rolls back)', async () => {
    const { service, tx } = createService({
      reservations: [{ date: '2026-06-30', startMinute: 600, endMinute: 660 }],
    });

    await expect(createSale(service, '2026-06-30T10:00:00')).rejects.toThrow(
      new ConflictException('El horario seleccionado ya no está disponible.'),
    );
    expect(tx.reservation.create).not.toHaveBeenCalled();
  });

  it('rejects a slot outside the configured schedule', async () => {
    const { service, tx } = createService();

    await expect(createSale(service, '2026-06-30T14:00:00')).rejects.toThrow(
      new BadRequestException(
        'El turno supera el horario de atención configurado.',
      ),
    );
    expect(tx.reservation.create).not.toHaveBeenCalled();
  });
});

describe('SalesService personalized order lines', () => {
  const businessId = 'business-1';
  const item = {
    id: 'item-1',
    businessId,
    name: 'Arepa',
    status: 'ACTIVE',
    type: 'PRODUCT',
    inventoryMode: 'RECIPE_BASED',
    price: new Prisma.Decimal(10000),
    durationMinutes: null,
    recipes: [],
    optionGroups: [{ id: 'group-1' }],
  };

  function createService(orderOverrides: Record<string, any> = {}) {
    const executionOrder: string[] = [];
    const tx: any = {
      order: {
        findFirst: (jest.fn() as any).mockResolvedValue({ status: 'SENT', accountingPostedAt: null, inventoryPostedAt: null }),
        create: (jest.fn() as any).mockResolvedValue({
          id: 'order-1',
          origin: 'MANUAL',
          customerName: 'Consumidor final',
          customerWhatsapp: null,
          paymentMethod: 'CASH',
          items: [
            {
              id: 'order-item-1',
              itemId: item.id,
              quantity: 1,
              unitPrice: new Prisma.Decimal(10000),
            },
          ],
        }),
        update: jest.fn(),
        findUniqueOrThrow: (jest.fn() as any).mockResolvedValue({
          id: 'order-1',
          items: [],
        }),
      },
      orderItem: {
        deleteMany: jest.fn(),
        create: (jest.fn() as any).mockResolvedValue({}),
      },
    };
    const prisma: any = {
      item: {
        findMany: (jest.fn() as any).mockResolvedValue([item]),
      },
      order: {
        create: (jest.fn() as any).mockResolvedValue({
          id: 'order-1',
          origin: 'MANUAL',
          items: [],
        }),
        findFirst: (jest.fn() as any).mockResolvedValue({
          id: 'order-1',
          businessId,
          status: 'SENT',
          inventoryPostedAt: null,
          accountingPostedAt: null,
          items: [],
          ...orderOverrides,
        }),
      },
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => {
        executionOrder.push('tx');
        return fn(tx);
      }),
    };
    const itemOptionsService = {
      resolveSelectionsForOrderLine: jest
        .fn()
        .mockImplementation(
          (_businessId, _itemId, quantity: number, selections: any[]) =>
            Promise.resolve({
              optionsTotal: new Prisma.Decimal(
                selections[0]?.optionId === 'cheese' ? 2000 : 1000,
              ),
              snapshots: [
                {
                  groupTitleSnapshot: 'Extras',
                  optionNameSnapshot:
                    selections[0]?.optionId === 'cheese' ? 'Queso' : 'Aguacate',
                  priceDeltaSnapshot: new Prisma.Decimal(
                    selections[0]?.optionId === 'cheese' ? 2000 : 1000,
                  ),
                  totalQuantitySnapshot: new Prisma.Decimal(quantity),
                },
              ],
            }),
        ),
    } as any;
    const inventoryService = {
      expandOrderItemsToIngredients: (jest.fn() as any).mockResolvedValue([]),
      validateStockAvailability: (jest.fn() as any).mockResolvedValue({
        ok: true,
        requirements: [],
      }),
    } as any;
    const taxService = {
      calculateTaxPreview: (jest.fn() as any).mockImplementation(async () => {
        executionOrder.push('preview');
        return { taxLines: [] };
      }),
      freezeTaxCalculation: (jest.fn() as any).mockResolvedValue(null),
    } as any;
    return {
      service: new SalesService(
        withLifecycleMocks(prisma),
        {} as any,
        inventoryService,
        itemOptionsService,
        taxService,
      ),
      prisma,
      tx,
      itemOptionsService,
      taxService,
      executionOrder,
    };
  }

  it('calculates the RST fiscal preview after persisted order items exist', async () => {
    const { service, taxService, executionOrder } = createService();

    await service.create(businessId, {
      type: 'PRODUCTO',
      status: 'PENDIENTE',
      origin: 'MANUAL',
      items: [{ itemId: item.id, quantity: 1 }],
      buyerFiscalContext: {
        buyerType: 'JURIDICA',
        buyerIsRegimenSimple: true,
        buyerIsGranContribuyente: true,
        fiscalMunicipalityCode: '11001',
      },
    });

    expect(executionOrder).toEqual(['tx', 'preview']);
    expect(taxService.calculateTaxPreview).toHaveBeenCalledWith(
      businessId,
      expect.objectContaining({ buyerIsRegimenSimple: true }),
      expect.anything(),
    );
  });

  describe('D2: keyed manual sale without scheduledAt', () => {
    const key = '5b0c3f7e-8a4d-4c1e-9f2a-6d7e8f9a0b1c';
    const dto = () => ({
      type: 'PRODUCTO' as const,
      status: 'PENDIENTE' as const,
      origin: 'MANUAL' as const,
      idempotencyKey: key,
      items: [{ itemId: item.id, quantity: 1 }],
    });
    const withReplayStore = (ctx: ReturnType<typeof createService>, stored: any) => {
      const findUnique = (jest.fn() as any).mockImplementation(async () => stored());
      ctx.prisma.order.findUnique = findUnique;
      ctx.tx.order.findUnique = findUnique;
      ctx.prisma.reservation = { findFirst: (jest.fn() as any).mockResolvedValue(null) };
      ctx.tx.reservation = ctx.prisma.reservation;
      return findUnique;
    };

    it('persists the hashed key and fingerprint without switching to Serializable', async () => {
      const ctx = createService();
      withReplayStore(ctx, () => null);
      const created: any = await ctx.service.create(businessId, dto());
      const data = ctx.tx.order.create.mock.calls[0][0].data;
      expect(data.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
      expect(data.idempotencyKey).not.toContain(key);
      expect(data.manualRequestFingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(ctx.prisma.$transaction.mock.calls[0][1]).toEqual({ maxWait: 5000, timeout: 15000 });
      expect(created).not.toHaveProperty('idempotencyKey');
      expect(created).not.toHaveProperty('manualRequestFingerprint');
    });

    it('replays the same request and rejects the key with different content', async () => {
      const ctx = createService();
      let stored: any = null;
      withReplayStore(ctx, () => stored);
      await ctx.service.create(businessId, dto());
      const data = ctx.tx.order.create.mock.calls[0][0].data;
      stored = { id: 'order-1', items: [], idempotencyKey: data.idempotencyKey, manualRequestFingerprint: data.manualRequestFingerprint };

      const replay: any = await ctx.service.create(businessId, dto());
      expect(replay).toMatchObject({ id: 'order-1', sourceType: 'ORDER', commercialPolicyVersion: null });
      expect(replay).not.toHaveProperty('idempotencyKey');
      expect(ctx.tx.order.create).toHaveBeenCalledTimes(1);

      await expect(
        ctx.service.create(businessId, { ...dto(), items: [{ itemId: item.id, quantity: 2 }] }),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
      expect(ctx.tx.order.create).toHaveBeenCalledTimes(1);
    });

    it('recovers the committed twin when its insert hits the unique key (P2002)', async () => {
      const ctx = createService();
      let stored: any = null;
      withReplayStore(ctx, () => stored);
      ctx.tx.order.create.mockImplementationOnce(async ({ data }: any) => {
        stored = { id: 'order-twin', items: [], idempotencyKey: data.idempotencyKey, manualRequestFingerprint: data.manualRequestFingerprint };
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
          code: 'P2002', clientVersion: 'test', meta: { target: ['businessId', 'idempotencyKey'] },
        });
      });
      await expect(ctx.service.create(businessId, dto())).resolves.toMatchObject({ id: 'order-twin' });
    });
  });

  it('creates repeated personalized manual lines with backend snapshots', async () => {
    const { service, tx, itemOptionsService } = createService();

    await service.create(businessId, {
      type: 'PRODUCTO',
      status: 'PENDIENTE',
      origin: 'MANUAL',
      items: [
        {
          itemId: item.id,
          quantity: 1,
          optionSelections: [
            { groupId: 'group-1', optionId: 'cheese', action: 'ADD' },
          ],
        },
        {
          itemId: item.id,
          quantity: 2,
          optionSelections: [
            { groupId: 'group-1', optionId: 'avocado', action: 'ADD' },
          ],
        },
      ],
    });

    expect(
      itemOptionsService.resolveSelectionsForOrderLine,
    ).toHaveBeenCalledTimes(2);
    expect(tx.order.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          total: 34000,
          items: {
            create: [
              expect.objectContaining({
                itemId: item.id,
                unitPrice: new Prisma.Decimal(12000),
                lineTotalSnapshot: new Prisma.Decimal(12000),
                options: {
                  create: [
                    expect.objectContaining({ optionNameSnapshot: 'Queso' }),
                  ],
                },
              }),
              expect.objectContaining({
                itemId: item.id,
                quantity: 2,
                unitPrice: new Prisma.Decimal(11000),
                lineTotalSnapshot: new Prisma.Decimal(22000),
              }),
            ],
          },
        }),
      }),
    );
  });

  it('replaces personalized lines when editing a pending public order', async () => {
    const { service, tx } = createService({ origin: 'PUBLIC_STORE' });

    await service.update(
      businessId,
      'order-1',
      {
        items: [
          {
            itemId: item.id,
            quantity: 2,
            optionSelections: [
              { groupId: 'group-1', optionId: 'cheese', action: 'ADD' },
            ],
          },
        ],
      },
      'ORDER',
    );

    expect(tx.orderItem.deleteMany).toHaveBeenCalledWith({
      where: { orderId: 'order-1' },
    });
    expect(tx.orderItem.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        orderId: 'order-1',
        unitPrice: new Prisma.Decimal(12000),
        lineTotal: new Prisma.Decimal(24000),
        options: {
          create: [expect.objectContaining({ optionNameSnapshot: 'Queso' })],
        },
      }),
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: 'order-1' },
      data: { total: 24000 },
    });
  });

  it.each([
    ['inventoryPostedAt', new Date()],
    ['accountingPostedAt', new Date()],
  ])('blocks editing when %s is set', async (field, value) => {
    const { service, tx } = createService({ [field]: value });

    await expect(
      service.update(businessId, 'order-1', {
        items: [{ itemId: item.id, quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.orderItem.deleteMany).not.toHaveBeenCalled();
  });

  it('rejects buyer fiscal context with Gran Contribuyente and Autorretenedor enabled', async () => {
    const { service, prisma } = createService();

    await expect(
      service.create(businessId, {
        type: 'PRODUCTO',
        status: 'PENDIENTE',
        origin: 'MANUAL',
        items: [{ itemId: item.id, quantity: 1 }],
        buyerFiscalContext: {
          buyerType: 'JURIDICA',
          buyerIsGranContribuyente: true,
          buyerIsAutorretenedor: true,
        },
      }),
    ).rejects.toThrow(
      'Gran Contribuyente y Autorretenedor no pueden estar activos al mismo tiempo para el comprador de la venta.',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    [true, false],
    [false, true],
    [false, false],
  ])(
    'accepts valid buyer fiscal combination Gran=%s, Autorretenedor=%s',
    async (buyerIsGranContribuyente, buyerIsAutorretenedor) => {
      const { service } = createService();

      await expect(
        service.create(businessId, {
          type: 'PRODUCTO',
          status: 'PENDIENTE',
          origin: 'MANUAL',
          items: [{ itemId: item.id, quantity: 1 }],
          buyerFiscalContext: {
            buyerType: 'JURIDICA',
            buyerIsGranContribuyente,
            buyerIsAutorretenedor,
          },
        }),
      ).resolves.toEqual(expect.objectContaining({ id: 'order-1' }));
    },
  );
});

describe('SalesService.reverseConfirmedOrder', () => {
  const businessId = 'business-1';
  const orderId = 'order-1';
  const mockFn = () => jest.fn() as any;

  it('reverses inventory via InventoryService and cancels the order (happy path)', async () => {
    const inventoryService = {
      reverseInventoryConsumptionForOrder: (jest.fn() as any).mockResolvedValue(
        [{ id: 'return-1' }] as any,
      ),
    } as any;

    const tx = {
      order: {
        findFirst: mockFn().mockResolvedValue({
          id: orderId,
          businessId,
          status: 'COMPLETED',
          inventoryPostedAt: new Date(),
          items: [],
        }),
        update: mockFn().mockResolvedValue({
          id: orderId,
          businessId,
          status: 'CANCELLED',
          inventoryPostedAt: new Date(),
          items: [],
        }),
      },
      inventoryMovement: {
        findMany: mockFn().mockResolvedValue([]),
      },
      fiscalDocument: {
        findFirst: mockFn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'invoice-1' })
          .mockResolvedValueOnce({ id: 'credit-1' }),
        update: mockFn().mockResolvedValue({}),
      },
      reservation: {
        updateMany: mockFn().mockResolvedValue({ count: 1 }),
      },
    };

    const prisma = {
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => fn(tx)),
    } as any;

    const accountingService = {
      reverseOrderMovements: (jest.fn() as any).mockResolvedValue([
        { id: 'accounting-return-1' },
      ]),
    } as any;
    const service = new SalesService(
      withLifecycleMocks(prisma),
      accountingService,
      inventoryService,
      {} as any,
      {} as any,
      {} as any,
    );

    const result = await service.reverseConfirmedOrder(businessId, orderId, {
      reason: 'Cliente canceló',
    } as any);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.order.findFirst).toHaveBeenCalledWith({
      where: { id: orderId, businessId },
      include: { items: { include: { item: true } } },
    });
    // The mirror (Reservation.id = Order.id) is cancelled in the same transaction.
    expect(tx.reservation.updateMany).toHaveBeenCalledWith({
      where: { id: orderId, businessId, status: { not: 'CANCELLED' } },
      data: expect.objectContaining({ status: 'CANCELLED', cancelledAt: expect.any(Date), cancelReason: expect.any(String) }),
    });
    expect(tx.inventoryMovement.findMany).toHaveBeenCalledWith({
      where: { businessId, orderId, type: 'SALE_RETURN' },
      take: 1,
      select: { id: true },
    });
    expect(tx.fiscalDocument.findFirst).toHaveBeenNthCalledWith(1, {
      where: {
        businessId,
        orderId,
        type: 'INVOICE',
        status: { in: ['PENDING', 'PROCESSING', 'RETRYABLE_FAILURE', 'SUBMITTED_PENDING_DIAN', 'LOCAL_PERSISTENCE_FAILURE'] },
      },
      select: { id: true, status: true },
    });
    expect(
      inventoryService.reverseInventoryConsumptionForOrder,
    ).toHaveBeenCalledWith(
      tx,
      businessId,
      { orderId, reason: 'Cliente canceló' },
      expect.any(Date),
    );
    expect(accountingService.reverseOrderMovements).toHaveBeenCalledWith(
      tx,
      businessId,
      expect.objectContaining({
        orderId,
        reversedAt: expect.any(Date),
        reason: 'Cliente canceló',
      }),
    );
    const reversedAt =
      accountingService.reverseOrderMovements.mock.calls[0][2].reversedAt;
    expect(
      inventoryService.reverseInventoryConsumptionForOrder.mock.calls[0][3],
    ).toBe(reversedAt);
    expect(tx.fiscalDocument.update).toHaveBeenCalledWith({
      where: { id: 'invoice-1' },
      data: { status: 'CREDITED', reversalAppliedAt: reversedAt },
    });
    expect(tx.order.update).toHaveBeenCalledWith({
      where: { id: orderId },
      data: { status: 'CANCELLED' },
      include: { items: { include: { item: true } } },
    });
    expect(result).toEqual(
      expect.objectContaining({
        inventoryReversed: true,
        reversalMovements: [{ id: 'return-1' }],
        accountingReversalMovements: [{ id: 'accounting-return-1' }],
      }),
    );
  });

  it('does not cancel the order when historical accounting reversal fails', async () => {
    const inventoryService = {
      reverseInventoryConsumptionForOrder: (jest.fn() as any).mockResolvedValue(
        [],
      ),
    } as any;
    const accountingService = {
      reverseOrderMovements: (jest.fn() as any).mockRejectedValue(
        new BadRequestException('Movimientos originales faltantes'),
      ),
    } as any;
    const tx = {
      order: {
        findFirst: mockFn().mockResolvedValue({
          id: orderId,
          businessId,
          status: 'COMPLETED',
          inventoryPostedAt: new Date(),
          accountingPostedAt: new Date(),
          items: [],
        }),
        update: mockFn(),
      },
      inventoryMovement: { findMany: mockFn().mockResolvedValue([]) },
    };
    const prisma = {
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => fn(tx)),
    } as any;
    const service = new SalesService(
      withLifecycleMocks(prisma),
      accountingService,
      inventoryService,
      {} as any,
      {} as any,
    );

    await expect(
      service.reverseConfirmedOrder(businessId, orderId, {}),
    ).rejects.toThrow('Movimientos originales faltantes');

    expect(tx.order.update).not.toHaveBeenCalled();
  });
});

describe('SalesService.updateOrderItemOptionalIngredients', () => {
  const businessId = 'business-1';
  const orderId = 'order-1';
  const orderItemId = 'order-item-1';
  const requiredIngredientId = 'ingredient-required';
  const optionalIngredientId = 'ingredient-optional';
  const outsideIngredientId = 'ingredient-outside';
  const mockFn = () => jest.fn() as any;

  function createRecipeOrder(overrides: Record<string, any> = {}) {
    return {
      id: orderId,
      businessId,
      status: 'SENT',
      inventoryPostedAt: null,
      items: [
        {
          id: orderItemId,
          orderId,
          businessId,
          itemId: 'item-1',
          inventoryModeSnapshot: 'RECIPE_BASED',
          excludedOptionalIngredientIds: null,
          item: {
            id: 'item-1',
            inventoryMode: 'RECIPE_BASED',
            recipes: [
              {
                ingredientId: requiredIngredientId,
                isOptional: false,
                quantityRequired: 1,
                ingredient: {
                  id: requiredIngredientId,
                  name: 'Pan',
                  consumptionUnit: 'UNIT',
                  customUnitLabel: null,
                },
              },
              {
                ingredientId: optionalIngredientId,
                isOptional: true,
                quantityRequired: 1,
                ingredient: {
                  id: optionalIngredientId,
                  name: 'Mayonesa',
                  consumptionUnit: 'GRAM',
                  customUnitLabel: null,
                },
              },
            ],
          },
        },
      ],
      ...overrides,
    };
  }

  function createService(
    order: Record<string, any> | null = createRecipeOrder(),
  ) {
    const prisma = {
      order: {
        findFirst: mockFn().mockResolvedValue(order),
      },
      orderItem: {
        update: mockFn().mockResolvedValue({
          ...createRecipeOrder().items[0],
          excludedOptionalIngredientIds: [optionalIngredientId],
        }),
      },
      $transaction: (callback: any) => callback(prisma),
    } as any;

    const accountingService = {} as any;
    const inventoryService = {} as any;

    return {
      service: new SalesService(
        withLifecycleMocks(prisma),
        accountingService,
        inventoryService,
        {} as any,
        {} as any,
      ),
      prisma,
    };
  }

  it('persists optional ingredient exclusions before inventory is posted', async () => {
    const { service, prisma } = createService();

    await expect(
      service.updateOrderItemOptionalIngredients(
        businessId,
        orderId,
        orderItemId,
        {
          excludedOptionalIngredientIds: [optionalIngredientId],
        },
      ),
    ).resolves.toEqual(
      expect.objectContaining({
        id: orderItemId,
        excludedOptionalIngredientIds: [optionalIngredientId],
      }),
    );

    expect(prisma.orderItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orderItemId },
        data: { excludedOptionalIngredientIds: [optionalIngredientId] },
      }),
    );
  });

  it('rejects excluding mandatory ingredients', async () => {
    const { service, prisma } = createService();

    await expect(
      service.updateOrderItemOptionalIngredients(
        businessId,
        orderId,
        orderItemId,
        {
          excludedOptionalIngredientIds: [requiredIngredientId],
        },
      ),
    ).rejects.toThrow('Mandatory ingredients cannot be excluded');

    expect(prisma.orderItem.update).not.toHaveBeenCalled();
  });

  it('rejects ingredients outside the optional recipe', async () => {
    const { service, prisma } = createService();

    await expect(
      service.updateOrderItemOptionalIngredients(
        businessId,
        orderId,
        orderItemId,
        {
          excludedOptionalIngredientIds: [outsideIngredientId],
        },
      ),
    ).rejects.toThrow('outside the optional recipe');

    expect(prisma.orderItem.update).not.toHaveBeenCalled();
  });

  it('rejects duplicate exclusions', async () => {
    const { service, prisma } = createService();

    await expect(
      service.updateOrderItemOptionalIngredients(
        businessId,
        orderId,
        orderItemId,
        {
          excludedOptionalIngredientIds: [
            optionalIngredientId,
            optionalIngredientId,
          ],
        },
      ),
    ).rejects.toThrow('contains duplicates');

    expect(prisma.orderItem.update).not.toHaveBeenCalled();
  });

  it('rejects updates after inventory was posted', async () => {
    const { service, prisma } = createService(
      createRecipeOrder({ inventoryPostedAt: new Date() }),
    );

    await expect(
      service.updateOrderItemOptionalIngredients(
        businessId,
        orderId,
        orderItemId,
        {
          excludedOptionalIngredientIds: [optionalIngredientId],
        },
      ),
    ).rejects.toThrow('Order inventory has already been posted');

    expect(prisma.orderItem.update).not.toHaveBeenCalled();
  });
});

describe('SalesService.confirmOrder optional ingredient exclusions', () => {
  const businessId = 'business-1';
  const orderId = 'order-1';

  it('passes the persisted exclusions to InventoryService when confirming', async () => {
    const order = {
      id: orderId,
      businessId,
      status: 'SENT',
      accountingPostedAt: new Date(),
      inventoryPostedAt: null,
      items: [
        {
          id: 'order-item-1',
          excludedOptionalIngredientIds: ['ingredient-optional'],
          item: { id: 'item-1', inventoryMode: 'NONE' },
        },
      ],
    };

    const tx = {
      order: {
        findFirst: (jest.fn() as any).mockResolvedValue(order),
        update: jest.fn(),
        updateMany: jest.fn(),
        findUniqueOrThrow: (jest.fn() as any).mockResolvedValue({
          ...order,
          status: 'COMPLETED',
          inventoryPostedAt: new Date(),
        }),
      },
    };
    const prisma = {
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => fn(tx)),
      fiscalDocument: { findFirst: (jest.fn() as any).mockResolvedValue(null) },
    } as any;
    const inventoryService = {
      applyInventoryConsumptionForOrder: (jest.fn() as any).mockResolvedValue(
        [],
      ),
    } as any;
    const accountingService = {
      postOrderMovements: jest.fn(),
    } as any;
    const fiscalDocuments = {
      createInvoiceIntent: (jest.fn() as any).mockResolvedValue(null),
      dispatch: jest.fn(),
    } as any;
    const service = new SalesService(
      withLifecycleMocks(prisma),
      accountingService,
      inventoryService,
      {} as any,
      {} as any,
      fiscalDocuments,
    );

    await service.confirmOrder(businessId, orderId, 'ORDER');

    expect(
      inventoryService.applyInventoryConsumptionForOrder,
    ).toHaveBeenCalledWith(
      tx,
      businessId,
      expect.objectContaining({
        items: [
          expect.objectContaining({
            excludedOptionalIngredientIds: ['ingredient-optional'],
          }),
        ],
      }),
      expect.any(Date),
      { sourceType: 'ORDER' },
    );
    expect(accountingService.postOrderMovements).not.toHaveBeenCalled();
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'COMPLETED' } }),
    );
    expect(fiscalDocuments.createInvoiceIntent).not.toHaveBeenCalled();
    expect(prisma.fiscalDocument.findFirst).not.toHaveBeenCalled();
    expect(fiscalDocuments.dispatch).not.toHaveBeenCalled();
  });
});

describe('SalesService.confirmReservation accounting order', () => {
  it('posts reservation inventory before accounting so service cost is available', async () => {
    const businessId = 'business-1';
    const reservationId = 'reservation-1';
    const executionOrder: string[] = [];
    const reservation = {
      id: reservationId,
      businessId,
      itemId: 'service-1',
      status: 'PENDING',
      origin: 'MANUAL',
      customerName: 'Victoria',
      customerWhatsapp: null,
      paymentMethod: 'CASH',
      date: new Date('2026-06-24T00:00:00.000Z'),
      startMinute: 600,
      endMinute: 660,
      createdAt: new Date('2026-06-24T09:00:00.000Z'),
      updatedAt: new Date('2026-06-24T09:00:00.000Z'),
      inventoryPostedAt: null,
      item: {
        id: 'service-1',
        name: 'Corte de barba',
        type: 'SERVICE',
        price: new Prisma.Decimal(10000),
        durationMinutes: 60,
      },
    };
    const updatedReservation = {
      ...reservation,
      status: 'CONFIRMED',
      updatedAt: new Date('2026-06-24T10:00:00.000Z'),
    };

    const tx = {
      $queryRaw: (jest.fn() as any).mockResolvedValue([]),
      order: { findFirst: (jest.fn() as any).mockResolvedValue(null) },
      reservation: {
        findFirst: (jest.fn() as any).mockResolvedValue(reservation),
        update: (jest.fn() as any).mockResolvedValue(updatedReservation),
      },
      accountingMovement: {
        findMany: (jest.fn() as any).mockResolvedValue([]),
      },
    };
    const prisma = {
      $transaction: jest.fn((fn: (innerTx: any) => unknown) => fn(tx)),
    } as any;
    const inventoryService = {
      applyInventoryConsumptionForReservation: jest
        .fn()
        .mockImplementation(async () => {
          executionOrder.push('inventory');
          return [{ totalValue: new Prisma.Decimal(900) }];
        }),
    } as any;
    const accountingService = {
      postOrderMovements: jest.fn().mockImplementation(async () => {
        executionOrder.push('accounting');
        return [];
      }),
    } as any;
    const service = new SalesService(
      withLifecycleMocks(prisma),
      accountingService,
      inventoryService,
      {} as any,
      {} as any,
    );

    await service.confirmOrder(businessId, reservationId, 'RESERVATION');

    // Row lock (serializes against cancel) and mirror check happen before any effect.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.order.findFirst).toHaveBeenCalledWith({
      where: { id: reservationId, businessId },
      select: { id: true },
    });
    expect(executionOrder).toEqual(['inventory', 'accounting']);
    expect(accountingService.postOrderMovements).toHaveBeenCalledWith(
      tx,
      businessId,
      expect.objectContaining({
        id: reservationId,
        items: [
          expect.objectContaining({
            itemTypeSnapshot: 'SERVICE',
            itemNameSnapshot: 'Corte de barba',
          }),
        ],
      }),
    );
  });
});
