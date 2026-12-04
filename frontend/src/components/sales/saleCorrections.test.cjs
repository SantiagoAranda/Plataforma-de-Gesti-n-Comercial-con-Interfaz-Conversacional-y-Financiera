const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const { JSDOM } = require('jsdom');
const dom = new JSDOM('<html><body></body></html>', { url: 'http://localhost' });
global.window = dom.window; global.document = dom.window.document;
for (const key of ['HTMLElement', 'Element', 'Node', 'MutationObserver']) global[key] = dom.window[key];
Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
global.IS_REACT_ACT_ENVIRONMENT = true;
global.localStorage = dom.window.localStorage;
global.fetch = async () => ({ ok: true, status: 200, text: async () => '[]', json: async () => [] });
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request.startsWith('@/')) request = path.join(__dirname, '../../..', request.slice(2));
  return originalResolve.call(this, request, ...args);
};
const originalLoad = Module._load;
Module._load = function (request, ...args) {
  if (request === 'next/navigation') return { useRouter: () => ({ push() {} }) };
  if (request === '@/src/lib/cache') return { getCached: async () => [] };
  return originalLoad.call(this, request, ...args);
};
require.extensions['.css'] = () => {};
require.extensions['.tsx'] = require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const SaleCard = require('./SaleCard.tsx').default;
const SaleDetailsModal = require('./SaleDetailsModal.tsx').default;
const SalesChatComposer = require('./SalesChatComposer.tsx').default;
const h = React.createElement;
afterEach(cleanup);

const base = {
  id: 'abcdef123456', sourceType: 'ORDER', status: 'PENDIENTE', type: 'PRODUCTO', customerName: 'Ana', paymentMethod: 'CASH',
  items: [{ name: 'Helado', qty: 1, unitPrice: 1000, price: 1000 }], total: 1000, createdAt: '2026-11-12T15:00:00Z', origin: 'MANUAL',
  allowedActions: ['confirm', 'cancel', 'edit', 'delete'], reservationStatus: 'PENDING',
};
const handlers = { onCancelReservation() {}, onDelete() {}, onEdit() {}, onNoShow() {}, onComplete() {} };
const menu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'Opciones de venta' }));
  return Array.from(screen.getByRole('dialog').querySelectorAll('button')).map((b) => b.textContent);
};

test('tarjeta: una venta normal pendiente ofrece «Eliminar», nunca «Cancelar reserva»', () => {
  render(h(SaleCard, { sale: base, ...handlers }));
  const items = menu();
  assert.ok(items.includes('Eliminar'), items.join('|'));
  assert.ok(!items.includes('Cancelar reserva'), items.join('|'));
});

test('tarjeta: una reserva real mantiene «Cancelar reserva»', () => {
  render(h(SaleCard, { sale: { ...base, sourceType: 'RESERVATION', type: 'SERVICIO', scheduledAt: '2026-11-20T08:00:00' }, ...handlers }));
  assert.ok(menu().includes('Cancelar reserva'));
});

test('tarjeta: una venta de servicio con turno también se cancela como reserva', () => {
  render(h(SaleCard, { sale: { ...base, type: 'SERVICIO', scheduledAt: '2026-11-20T08:00:00' }, ...handlers }));
  assert.ok(menu().includes('Cancelar reserva'));
});

test('detalle: «Confirmado» confirma la venta pendiente', () => {
  const confirmed = [];
  render(h(SaleDetailsModal, { open: true, sale: base, onClose() {}, onConfirm: (s) => confirmed.push(s.id) }));
  const pill = screen.getByRole('button', { name: 'Confirmado' });
  assert.equal(pill.disabled, false);
  fireEvent.click(pill);
  assert.deepEqual(confirmed, ['abcdef123456']);
});

test('detalle: sin permiso de confirmar, o ya cerrada, «Confirmado» no hace nada', () => {
  const calls = [];
  const onConfirm = () => calls.push('x');
  render(h(SaleDetailsModal, { open: true, sale: { ...base, allowedActions: ['edit'] }, onClose() {}, onConfirm }));
  assert.equal(screen.getByRole('button', { name: 'Confirmado' }).disabled, true);
  cleanup();
  render(h(SaleDetailsModal, { open: true, sale: { ...base, status: 'CERRADO', allowedActions: [] }, onClose() {}, onConfirm }));
  assert.equal(screen.getByRole('button', { name: 'Confirmado' }).disabled, true);
  cleanup();
  render(h(SaleDetailsModal, { open: true, sale: base, onClose() {}, onConfirm, confirming: true }));
  assert.equal(screen.getByRole('button', { name: 'Confirmado' }).disabled, true);
  assert.deepEqual(calls, []);
});

test('barra de ventas: el «+» abre la venta nueva y desaparece mientras se carga', () => {
  const opened = [];
  const props = { onCancelComposer() {}, onSave() {}, onSearchChange() {}, onOpenComposer: () => opened.push(1) };
  render(h(SalesChatComposer, { ...props, expanded: false }));
  fireEvent.click(screen.getByRole('button', { name: 'Nueva venta' }));
  assert.deepEqual(opened, [1]);
  cleanup();
  render(h(SalesChatComposer, { ...props, expanded: true }));
  assert.equal(screen.queryByRole('button', { name: 'Nueva venta' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Cancelar venta' }), null);
  assert.ok(screen.getByRole('button', { name: 'Cerrar' }));
});
