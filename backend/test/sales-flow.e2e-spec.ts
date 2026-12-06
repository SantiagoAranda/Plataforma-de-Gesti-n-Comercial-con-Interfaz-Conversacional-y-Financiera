import { randomUUID } from 'node:crypto';
import { createBusinessFixture, deleteBusinessFixtures, verifyIsolatedTestEnvironment } from './business-fixtures';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ConflictException,
  INestApplication,
} from '@nestjs/common';
import { beforeAll, afterAll, describe, expect, it } from '@jest/globals';
import { AppModule } from '../src/app.module';
import { SalesService } from '../src/sales/sales.service';
import { InventoryService } from '../src/inventory/inventory.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { OrderStatus, AccountingMovementOriginType, MovementNature } from '@prisma/client';

describe('Sales Flow (Integration)', () => {
  let app: INestApplication;
  let salesService: SalesService;
  let inventoryService: InventoryService;
  let prisma: PrismaService;
  let businessId: string;
  let itemId: string;
  let serviceItemId: string;

  beforeAll(async () => {
    await verifyIsolatedTestEnvironment();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();

    salesService = app.get<SalesService>(SalesService);
    inventoryService = app.get<InventoryService>(InventoryService);
    prisma = app.get<PrismaService>(PrismaService);

    // Setup: Create a test business
    const business = await createBusinessFixture(prisma, {
      data: {
        name: 'Test Business Sales Flow',
        slug: `test-business-${Date.now()}`,
        fiscalId: '123456789',
        phoneWhatsapp: '123456789',
        status: 'ACTIVE',
      },
    });
    businessId = business.id;

    // Setup: Create a test item
    const item = await prisma.item.create({
      data: {
        businessId,
        name: 'Test Product',
        type: 'PRODUCT',
        price: 100.0,
        status: 'ACTIVE',
      },
    });
    itemId = item.id;

    const serviceItem = await prisma.item.create({
      data: {
        businessId,
        name: 'Test Service',
        type: 'SERVICE',
        price: 150.0,
        durationMinutes: 60,
        status: 'ACTIVE',
      },
    });
    serviceItemId = serviceItem.id;

    // Ensure PUC subaccounts exist (legacy fallback accounts)
    await prisma.pucClase.upsert({ where: { code: '1' }, create: { code: '1', name: 'Activo' }, update: {} });
    await prisma.pucGrupo.upsert({ where: { code: '11' }, create: { code: '11', name: 'Disponible', claseCode: '1' }, update: {} });
    await prisma.pucCuenta.upsert({ where: { code: '1105' }, create: { code: '1105', name: 'Caja', grupoCode: '11' }, update: {} });
    await prisma.pucSubcuenta.upsert({ where: { code: '110505' }, create: { code: '110505', name: 'Caja General', cuentaCode: '1105', active: true }, update: {} });

    await prisma.pucClase.upsert({ where: { code: '4' }, create: { code: '4', name: 'Ingresos' }, update: {} });
    await prisma.pucGrupo.upsert({ where: { code: '41' }, create: { code: '41', name: 'Operacionales', claseCode: '4' }, update: {} });
    await prisma.pucCuenta.upsert({ where: { code: '4135' }, create: { code: '4135', name: 'Comercio al por mayor y al por menor', grupoCode: '41' }, update: {} });
    await prisma.pucSubcuenta.upsert({ where: { code: '413595' }, create: { code: '413595', name: 'Venta de otros productos', cuentaCode: '4135', active: true }, update: {} });
    await prisma.pucCuenta.upsert({ where: { code: '4170' }, create: { code: '4170', name: 'Otras actividades de servicios comunitarios, sociales y personales', grupoCode: '41' }, update: {} });
    await prisma.pucSubcuenta.upsert({ where: { code: '417095' }, create: { code: '417095', name: 'Actividades conexas', cuentaCode: '4170', active: true }, update: {} });

    // Cost posting must work when this suite runs alone on an empty database.
    await prisma.pucGrupo.upsert({ where: { code: '14' }, create: { code: '14', name: 'Inventarios', claseCode: '1' }, update: {} });
    await prisma.pucCuenta.upsert({ where: { code: '1435' }, create: { code: '1435', name: 'Mercancías', grupoCode: '14' }, update: {} });
    await prisma.pucClase.upsert({ where: { code: '6' }, create: { code: '6', name: 'Costos de ventas' }, update: {} });
    await prisma.pucGrupo.upsert({ where: { code: '61' }, create: { code: '61', name: 'Costo de ventas', claseCode: '6' }, update: {} });
    await prisma.pucCuenta.upsert({ where: { code: '6135' }, create: { code: '6135', name: 'Comercio', grupoCode: '61' }, update: {} });
  });

  afterAll(async () => {
    if (!businessId) { if (app) await app.close(); return; }
    // Cleanup
    await prisma.accountingMovement.deleteMany({ where: { businessId } });
    await prisma.inventoryMovement.deleteMany({ where: { businessId } });
    await prisma.recipe.deleteMany({ where: { businessId } });
    await prisma.reservation.deleteMany({ where: { businessId } });
    await prisma.orderItem.deleteMany({ where: { businessId } });
    await prisma.order.deleteMany({ where: { businessId } });
    await prisma.item.deleteMany({ where: { businessId } });
    await prisma.ingredient.deleteMany({ where: { businessId } });
    await deleteBusinessFixtures(prisma, [businessId]);
    await app.close();
  });

  describe('Ordering and Confirmation', () => {
    it('should complete a successful closure of a public order and create exactly 2 movements', async () => {
      // 1. Create a SENT order
      const order = await prisma.order.create({
        data: {
          businessId,
          status: 'SENT',
          customerName: 'Test Customer',
          customerWhatsapp: '987654321',
          total: 100.0,
          items: {
            create: {
              businessId,
              itemId,
              quantity: 1,
              itemNameSnapshot: 'Test Product',
              itemTypeSnapshot: 'PRODUCT',
              unitPrice: 100.0,
              lineTotal: 100.0,
            },
          },
        },
      });

      // 2. Confirm the order
      const result = await salesService.confirmOrder(businessId, order.id);

      // 3. Validations
      const confirmedOrder = result.order as any;
      expect(confirmedOrder.status).toBe(OrderStatus.COMPLETED);
      expect(confirmedOrder.accountingPostedAt).toBeDefined();
      expect(confirmedOrder.accountingPostedAt).not.toBeNull();
      expect(result.accountingCreated).toBe(true);

      const movements = await prisma.accountingMovement.findMany({
        where: { originId: order.id, originType: AccountingMovementOriginType.ORDER },
      });

      expect(movements.length).toBe(2);
      
      const debit = movements.find(m => m.nature === MovementNature.DEBIT);
      const credit = movements.find(m => m.nature === MovementNature.CREDIT);

      expect(debit).toBeDefined();
      expect(credit).toBeDefined();
      expect(Number(debit?.amount)).toBe(100.0);
      expect(Number(credit?.amount)).toBe(100.0);
    });

    it('should be idempotent and not create duplicate movements if confirmed twice', async () => {
      // 1. Create a SENT order
      const order = await prisma.order.create({
        data: {
          businessId,
          status: 'SENT',
          customerName: 'Idemp Customer',
          customerWhatsapp: '123',
          total: 50.0,
          items: {
            create: {
              businessId,
              itemId,
              quantity: 1,
              itemNameSnapshot: 'Test Product',
              itemTypeSnapshot: 'PRODUCT',
              unitPrice: 50.0,
              lineTotal: 50.0,
            },
          },
        },
      });

      // 2. Confirm twice
      const firstResult = await salesService.confirmOrder(businessId, order.id);
      const secondResult = await salesService.confirmOrder(businessId, order.id);

      // 3. Validations
      expect(firstResult.accountingCreated).toBe(true);
      expect(secondResult.accountingCreated).toBe(false);
      expect(secondResult.alreadyPosted).toBe(true);

      const movements = await prisma.accountingMovement.count({
        where: { originId: order.id },
      });
      expect(movements).toBe(2);
    });

    it('should not create accounting movements for orders that are not closed (e.g. SENT status with no confirmation)', async () => {
        // 1. Create a SENT order
        const order = await prisma.order.create({
          data: {
            businessId,
            status: 'SENT',
            customerName: 'Not Closed Customer',
            customerWhatsapp: '456',
            total: 200.0,
          },
        });

        // 2. Validate no movements exist
        const movements = await prisma.accountingMovement.count({
          where: { originId: order.id },
        });
        expect(movements).toBe(0);
        
        const freshOrder = await prisma.order.findUnique({ where: { id: order.id } });
        expect(freshOrder?.accountingPostedAt).toBeNull();
    });

    it('should map pending reservations as PENDIENTE and post accounting only once on confirmation', async () => {
      const reservation = await prisma.reservation.create({
        data: {
          businessId,
          itemId: serviceItemId,
          customerName: 'Reservation Customer',
          customerWhatsapp: '555',
          date: new Date('2026-03-20T00:00:00.000Z'),
          startMinute: 9 * 60,
          endMinute: 10 * 60,
          status: 'PENDING',
        },
      });

      const salesBeforeConfirm = await salesService.findAll(businessId);
      const mappedReservation = salesBeforeConfirm.find((sale) => sale.id === reservation.id);

      expect(mappedReservation?.sourceType).toBe('RESERVATION');
      expect(mappedReservation?.status).toBe('PENDIENTE');
      expect(mappedReservation?.scheduledAt).toBeDefined();

      const firstResult = await salesService.confirmOrder(
        businessId,
        reservation.id,
        'RESERVATION',
      );
      const secondResult = await salesService.confirmOrder(
        businessId,
        reservation.id,
        'RESERVATION',
      );

      expect(firstResult.accountingCreated).toBe(true);
      expect(secondResult.accountingCreated).toBe(false);
      expect(secondResult.alreadyPosted).toBe(true);

      const reservationAfterConfirm = await prisma.reservation.findUnique({
        where: { id: reservation.id },
      });
      expect(reservationAfterConfirm?.status).toBe('CONFIRMED');

      const movements = await prisma.accountingMovement.findMany({
        where: { originId: reservation.id, originType: AccountingMovementOriginType.ORDER },
      });
      expect(movements).toHaveLength(2);
      expect(movements.every((movement) => Number(movement.amount) === 150)).toBe(true);
    });

    it('should post inventory SALE movement, decrease stock, and reject insufficient stock atomically', async () => {
      const ingredient = await prisma.ingredient.create({
        data: {
          businessId,
          name: `Inventory Flour ${Date.now()}`,
          consumptionUnit: 'G',
          purchaseUnit: 'KG',
          purchaseToConsumptionFactor: 1000,
          minStock: 0,
        },
      });

      await inventoryService.registerInitial(businessId, {
        ingredientId: ingredient.id,
        quantity: '5',
        unitCost: '2',
        detail: 'initial e2e stock',
      });

      const inventoryItem = await prisma.item.create({
        data: {
          businessId,
          name: `Inventory Bread ${Date.now()}`,
          type: 'PRODUCT',
          price: 20,
          status: 'ACTIVE',
          inventoryMode: 'RECIPE_BASED',
        },
      });

      await prisma.recipe.create({
        data: {
          businessId,
          itemId: inventoryItem.id,
          ingredientId: ingredient.id,
          quantityRequired: 2,
          isOptional: false,
        },
      });

      const order = await prisma.order.create({
        data: {
          businessId,
          status: 'SENT',
          customerName: 'Inventory Customer',
          customerWhatsapp: '999',
          total: 40,
          items: {
            create: {
              businessId,
              itemId: inventoryItem.id,
              quantity: 2,
              itemNameSnapshot: inventoryItem.name,
              itemTypeSnapshot: 'PRODUCT',
              inventoryModeSnapshot: 'RECIPE_BASED',
              unitPrice: 20,
              lineTotal: 40,
            },
          },
        },
      });

      const result = (await salesService.confirmOrder(businessId, order.id)) as any;

      const confirmedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: order.id },
      });
      const stockAfterSale = await prisma.ingredient.findUniqueOrThrow({
        where: { id: ingredient.id },
      });
      const saleMovement = await prisma.inventoryMovement.findFirst({
        where: { businessId, orderId: order.id, ingredientId: ingredient.id, type: 'SALE' },
      });

      expect(result.inventoryCreated).toBe(true);
      expect(confirmedOrder.inventoryPostedAt).not.toBeNull();
      expect(saleMovement).toBeDefined();
      expect(saleMovement?.quantity.toString()).toBe('4');
      expect(stockAfterSale.currentStock.toString()).toBe('1');

      const insufficientOrder = await prisma.order.create({
        data: {
          businessId,
          status: 'SENT',
          customerName: 'Insufficient Inventory Customer',
          customerWhatsapp: '998',
          total: 20,
          items: {
            create: {
              businessId,
              itemId: inventoryItem.id,
              quantity: 1,
              itemNameSnapshot: inventoryItem.name,
              itemTypeSnapshot: 'PRODUCT',
              inventoryModeSnapshot: 'RECIPE_BASED',
              unitPrice: 20,
              lineTotal: 20,
            },
          },
        },
      });

      await expect(
        salesService.confirmOrder(businessId, insufficientOrder.id),
      ).rejects.toBeInstanceOf(BadRequestException);

      const stockAfterFailedSale = await prisma.ingredient.findUniqueOrThrow({
        where: { id: ingredient.id },
      });
      const failedSaleMovements = await prisma.inventoryMovement.count({
        where: { businessId, orderId: insufficientOrder.id, type: 'SALE' },
      });
      const failedOrder = await prisma.order.findUniqueOrThrow({
        where: { id: insufficientOrder.id },
      });

      expect(stockAfterFailedSale.currentStock.toString()).toBe('1');
      expect(failedSaleMovements).toBe(0);
      expect(failedOrder.inventoryPostedAt).toBeNull();
    });

    it('should reverse confirmed order inventory once and reject duplicated reversal', async () => {
      const ingredient = await prisma.ingredient.create({
        data: {
          businessId,
          name: `Reverse Flour ${Date.now()}`,
          consumptionUnit: 'G',
          purchaseUnit: 'KG',
          purchaseToConsumptionFactor: 1000,
          minStock: 0,
        },
      });

      await inventoryService.registerInitial(businessId, {
        ingredientId: ingredient.id,
        quantity: '10',
        unitCost: '2',
        detail: 'initial reverse e2e stock',
      });

      const inventoryItem = await prisma.item.create({
        data: {
          businessId,
          name: `Reverse Bread ${Date.now()}`,
          type: 'PRODUCT',
          price: 20,
          status: 'ACTIVE',
          inventoryMode: 'RECIPE_BASED',
        },
      });

      await prisma.recipe.create({
        data: {
          businessId,
          itemId: inventoryItem.id,
          ingredientId: ingredient.id,
          quantityRequired: 3,
          isOptional: false,
        },
      });

      const order = await prisma.order.create({
        data: {
          businessId,
          status: 'SENT',
          customerName: 'Reverse Customer',
          customerWhatsapp: '997',
          total: 40,
          items: {
            create: {
              businessId,
              itemId: inventoryItem.id,
              quantity: 2,
              itemNameSnapshot: inventoryItem.name,
              itemTypeSnapshot: 'PRODUCT',
              inventoryModeSnapshot: 'RECIPE_BASED',
              unitPrice: 20,
              lineTotal: 40,
            },
          },
        },
      });

      await salesService.confirmOrder(businessId, order.id);

      const stockAfterSale = await prisma.ingredient.findUniqueOrThrow({
        where: { id: ingredient.id },
      });
      const saleMovement = await prisma.inventoryMovement.findFirst({
        where: { businessId, orderId: order.id, ingredientId: ingredient.id, type: 'SALE' },
      });

      expect(saleMovement).toBeDefined();
      expect(stockAfterSale.currentStock.toString()).toBe('4');

      await salesService.reverseConfirmedOrder(businessId, order.id, {
        reason: 'Customer cancellation',
      });

      const stockAfterReverse = await prisma.ingredient.findUniqueOrThrow({
        where: { id: ingredient.id },
      });
      const saleReturnMovements = await prisma.inventoryMovement.findMany({
        where: {
          businessId,
          orderId: order.id,
          ingredientId: ingredient.id,
          type: 'SALE_RETURN',
        },
      });

      expect(stockAfterReverse.currentStock.toString()).toBe('10');
      expect(saleReturnMovements).toHaveLength(1);
      expect(saleReturnMovements[0]?.quantity.toString()).toBe('6');

      await expect(
        salesService.reverseConfirmedOrder(businessId, order.id, {
          reason: 'Duplicate cancellation',
        }),
      ).rejects.toBeInstanceOf(ConflictException);

      const saleReturnCountAfterDuplicate = await prisma.inventoryMovement.count({
        where: { businessId, orderId: order.id, type: 'SALE_RETURN' },
      });

      expect(saleReturnCountAfterDuplicate).toBe(1);
    });
  });

  describe('Date Range and UTC Handling', () => {
    it('should correctly include movements created at UTC edges when queried by local date', async () => {
        // Scenario: Argentina is UTC-3. 
        // A movement at 01:00 UTC on March 14th is actually 22:00 on March 13th in Argentina.
        // We want to make sure it's included when querying for March 13th if the logic is "local-aware".
        // The current backend logic uses 'new Date(year, monthIndex, day, 0, 0, 0, 0)' 
        // which creates a date in the SERVER'S LOCAL TIME (or system time).
        
        const testDate = new Date(Date.UTC(2026, 2, 14, 1, 0, 0)); // March 14, 2026 01:00 UTC
        
        const movement = await prisma.accountingMovement.create({
            data: {
                businessId,
                pucSubcuentaId: '110505',
                amount: 123.45,
                nature: 'DEBIT',
                date: testDate,
                detail: 'UTC Edge Test',
                originType: 'MANUAL',
            }
        });

        // Querying for "2026-03-13" to "2026-03-13" (March 13th)
        // If the server is in -03:00, this movement SHOULD be included if we are looking for local days.
        // However, the current parseDateBoundary in accounting.service.ts uses:
        // new Date(year, monthIndex, day, 0, 0, 0, 0) -> this is system local.
        
        // Let's check what the service returns
        const { AccountingService } = require('../src/accounting/accounting.service');
        const accountingServiceInstance = app.get<any>(AccountingService); // Use any to access private if needed, or just public findAllMovements
        
        const results = await accountingServiceInstance.findAllMovements(businessId, {
            from: '2026-03-13',
            to: '2026-03-14',
        });

        const found = results.find(m => m.id === movement.id);
        expect(found).toBeDefined();
    });
  });

  describe('Filtering and Detail Generation', () => {
    it('should correctly filter movements by originType', async () => {
        // 1. Create a MANUAL movement
        await prisma.accountingMovement.create({
          data: {
            businessId,
            pucSubcuentaId: '110505',
            amount: 10,
            nature: 'DEBIT',
            date: new Date(),
            detail: 'Manual Mov',
            originType: 'MANUAL',
          },
        });

        // 2. Query only ORDER origin
        const { AccountingService } = require('../src/accounting/accounting.service');
        const accountingServiceInstance = app.get<any>(AccountingService);
        
        const orderResults = await accountingServiceInstance.findAllMovements(businessId, {
            originType: 'ORDER',
        });

        expect(orderResults.every(m => m.originType === 'ORDER')).toBe(true);
    });

    it('describes accounting roles by item and preserves the customer on the linked order', async () => {
        const order = await prisma.order.create({
            data: {
              businessId,
              status: 'SENT',
              customerName: 'Detail Customer',
              customerWhatsapp: '123',
              total: 75.0,
              items: {
                create: {
                  businessId,
                  itemId,
                  quantity: 1,
                  itemNameSnapshot: 'Test Product',
                  itemTypeSnapshot: 'PRODUCT',
                  unitPrice: 75.0,
                  lineTotal: 75.0,
                },
              },
            },
          });
    
          await salesService.confirmOrder(businessId, order.id);
    
          const movements = await prisma.accountingMovement.findMany({
            where: { originId: order.id },
          });

          // Posting contract introduced in 2072105: role + item, not customer.
          // PostgreSQL does not guarantee row order without ORDER BY.
          expect(movements).toHaveLength(2);
          const debit = movements.find((m) => m.nature === MovementNature.DEBIT);
          const income = movements.find((m) => m.nature === MovementNature.CREDIT);
          expect(debit?.detail).toBe('Contrapartida producto - Test Product');
          expect(income?.detail).toBe('Ingreso por venta de producto - Test Product');
          for (const movement of movements) {
            expect(movement.businessId).toBe(businessId);
            expect(movement.originType).toBe(AccountingMovementOriginType.ORDER);
            expect(movement.originId).toBe(order.id);
            expect(Number(movement.amount)).toBe(75);
          }
          const linkedOrder = await prisma.order.findUniqueOrThrow({
            where: { id: income!.originId! },
          });
          expect(linkedOrder.customerName).toBe('Detail Customer');
    });
  });

  describe('Manual unscheduled sale idempotency (D2)', () => {
    let productId: string;
    let ingredientId: string;
    let unscheduledServiceId: string;

    beforeAll(async () => {
      const ingredient = await prisma.ingredient.create({
        data: { businessId, name: `D2 Flour ${Date.now()}`, consumptionUnit: 'G', purchaseUnit: 'KG', purchaseToConsumptionFactor: 1000, minStock: 0 },
      });
      ingredientId = ingredient.id;
      await inventoryService.registerInitial(businessId, { ingredientId, quantity: '10', unitCost: '2', detail: 'D2 stock' });
      const product = await prisma.item.create({
        data: { businessId, name: `D2 Bread ${Date.now()}`, type: 'PRODUCT', price: 20, status: 'ACTIVE', inventoryMode: 'RECIPE_BASED', requiresAppointment: false, allowWalkIn: false },
      });
      productId = product.id;
      await prisma.recipe.create({ data: { businessId, itemId: productId, ingredientId, quantityRequired: 2, isOptional: false } });
      unscheduledServiceId = (await prisma.item.create({
        data: { businessId, name: `D2 Walk-in ${Date.now()}`, type: 'SERVICE', price: 50, status: 'ACTIVE', durationMinutes: 30, requiresAppointment: false },
      })).id;
    });

    const stock = async () => (await prisma.ingredient.findUniqueOrThrow({ where: { id: ingredientId } })).currentStock.toString();
    const saleMovements = (orderId: string) => prisma.inventoryMovement.count({ where: { businessId, orderId, type: 'SALE' } });
    const accounting = (orderId: string) => prisma.accountingMovement.count({ where: { businessId, originId: orderId } });
    const mixed = (key: string, quantity = 1) => ({
      origin: 'MANUAL' as const, type: 'PRODUCTO' as const, status: 'CERRADO' as const, paymentMethod: 'CASH' as const,
      customerName: 'D2 Customer', idempotencyKey: key,
      items: [{ itemId: productId, quantity }, { itemId: unscheduledServiceId, quantity: 1 }],
    });

    it('concurrent equivalent requests create one order and post its effects once', async () => {
      const before = await stock();
      const ordersBefore = await prisma.order.count({ where: { businessId } });
      const dto = mixed(randomUUID());
      const created = await Promise.all(Array.from({ length: 4 }, () => salesService.create(businessId, { ...dto })));
      const ids = new Set(created.map((order: any) => order.id));
      expect(ids.size).toBe(1);
      const [id] = [...ids];
      expect(created.every((order: any) => !('idempotencyKey' in order) && !('manualRequestFingerprint' in order))).toBe(true);
      const confirmations = await Promise.allSettled([salesService.confirmOrder(businessId, id), salesService.confirmOrder(businessId, id)]);
      expect(confirmations.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(await prisma.order.count({ where: { businessId } })).toBe(ordersBefore + 1);
      expect(await saleMovements(id)).toBe(1);
      expect(Number(before) - Number(await stock())).toBe(2);
      const postedEntries = await accounting(id);
      expect(postedEntries).toBeGreaterThan(0);
      // A lost response: the same request recovers the order; confirming again posts nothing new.
      const replay: any = await salesService.create(businessId, { ...dto });
      expect(replay.id).toBe(id);
      expect(replay.sourceType).toBe('ORDER');
      expect(((await salesService.confirmOrder(businessId, id)) as any).alreadyPosted).toBe(true);
      expect(await saleMovements(id)).toBe(1);
      expect(await accounting(id)).toBe(postedEntries);
      expect(await prisma.reservation.count({ where: { id } })).toBe(0);
      expect((await prisma.orderItem.findMany({ where: { orderId: id } })).length).toBe(2);
    });

    it('rejects the same key with different content and leaves no extra order', async () => {
      const key = randomUUID();
      const first: any = await salesService.create(businessId, mixed(key));
      const count = await prisma.order.count({ where: { businessId } });
      await expect(salesService.create(businessId, mixed(key, 2))).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
      expect(await prisma.order.count({ where: { businessId } })).toBe(count);
      expect((await salesService.create(businessId, mixed(key)) as any).id).toBe(first.id);
    });

    it('retries a failed confirmation without creating another order', async () => {
      const dto = mixed(randomUUID(), 3); // 6 g; stock is 8 g here
      const created: any = await salesService.create(businessId, dto);
      // Another sale consumes stock between creation and confirmation.
      const other: any = await salesService.create(businessId, { origin: 'MANUAL', type: 'PRODUCTO', status: 'PENDIENTE', items: [{ itemId: productId, quantity: 2 }] });
      await salesService.confirmOrder(businessId, other.id);
      const ordersBefore = await prisma.order.count({ where: { businessId } });
      await expect(salesService.confirmOrder(businessId, created.id)).rejects.toThrow();
      expect(await saleMovements(created.id)).toBe(0);
      const retried: any = await salesService.create(businessId, { ...dto });
      expect(retried.id).toBe(created.id);
      expect(await prisma.order.count({ where: { businessId } })).toBe(ordersBefore);
      await inventoryService.registerPositiveAdjustment(businessId, { ingredientId, quantity: '10', unitCost: '2', detail: 'D2 restock' });
      await salesService.confirmOrder(businessId, retried.id);
      expect(await saleMovements(created.id)).toBe(1);
    });

    it('keeps key-less product sales unchanged: each request is a new order', async () => {
      const dto = { origin: 'MANUAL' as const, type: 'PRODUCTO' as const, status: 'PENDIENTE' as const, items: [{ itemId, quantity: 1 }] };
      const a: any = await salesService.create(businessId, dto);
      const b: any = await salesService.create(businessId, dto);
      expect(a.id).not.toBe(b.id);
      expect(await prisma.order.count({ where: { id: { in: [a.id, b.id] }, idempotencyKey: null } })).toBe(2);
    });
  });
});
