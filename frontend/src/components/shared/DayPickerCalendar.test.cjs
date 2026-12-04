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
const React = require('react');
const { render, screen, fireEvent, cleanup } = require('@testing-library/react');
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...args) {
  if (request.startsWith('@/')) request = path.join(__dirname, '../../..', request.slice(2));
  return originalResolve.call(this, request, ...args);
};
require.extensions['.tsx'] = require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, filename);
const Calendar = require('./DayPickerCalendar.tsx').default;
const h = React.createElement;
afterEach(cleanup);

const numeric = (d) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

test('minDate disables earlier days, previous-day step and month navigation; later days stay selectable', () => {
  const picked = [];
  render(h(Calendar, { selectedDate: new Date(2026, 2, 10, 12), minDate: new Date(2026, 2, 10, 12), formatLabel: numeric, showYearNavigation: true, onSelectDate: (d) => picked.push(d) }));
  assert.ok(screen.getByText('10/03/2026'));
  assert.equal(screen.getByRole('button', { name: 'Dia anterior' }).disabled, true);
  fireEvent.click(screen.getByText('10/03/2026'));
  assert.ok(screen.getByText('Marzo 2026'));
  assert.equal(screen.getByRole('button', { name: 'Mes anterior' }).disabled, true);
  assert.equal(screen.getByRole('button', { name: 'Año anterior' }).disabled, true);
  assert.equal(screen.getByRole('button', { name: '9/3/2026' }).disabled, true);
  fireEvent.click(screen.getByRole('button', { name: '9/3/2026' }));
  assert.equal(picked.length, 0);
  fireEvent.click(screen.getByRole('button', { name: '25/3/2026' }));
  assert.equal(picked.length, 1);
  assert.deepEqual([picked[0].getFullYear(), picked[0].getMonth(), picked[0].getDate()], [2026, 2, 25]);
});

test('year navigation moves twelve months and default rendering is unchanged without the new props', () => {
  render(h(Calendar, { selectedDate: new Date(2026, 10, 27, 12), showYearNavigation: true, onSelectDate() {} }));
  fireEvent.click(screen.getByRole('button', { name: /nov/i }));
  fireEvent.click(screen.getByRole('button', { name: 'Año siguiente' }));
  assert.ok(screen.getByText('Noviembre 2027'));
  fireEvent.click(screen.getByRole('button', { name: 'Año anterior' }));
  fireEvent.click(screen.getByRole('button', { name: 'Año anterior' }));
  assert.ok(screen.getByText('Noviembre 2025'));
  cleanup();
  render(h(Calendar, { selectedDate: new Date(2026, 10, 27, 12), onSelectDate() {} }));
  fireEvent.click(screen.getByRole('button', { name: /nov/i }));
  assert.equal(screen.queryByRole('button', { name: 'Año siguiente' }), null);
  assert.equal(screen.getByRole('button', { name: 'Dia anterior' }).disabled, false);
});

test('revealOnOpen scrolls the opened popover into view; default does not', () => {
  const calls = [];
  window.HTMLElement.prototype.scrollIntoView = function (opts) { calls.push([this.id, opts]); };
  const { unmount } = render(h(Calendar, { id: 'cal-plain', selectedDate: new Date(2026, 10, 30, 12), onSelectDate: () => {} }));
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  assert.equal(calls.length, 0);
  unmount();
  render(h(Calendar, { id: 'cal-reveal', revealOnOpen: true, selectedDate: new Date(2026, 10, 30, 12), onSelectDate: () => {} }));
  fireEvent.click(screen.getByRole('button', { expanded: false }));
  assert.deepEqual(calls, [['cal-reveal', { block: 'nearest' }]]);
  delete window.HTMLElement.prototype.scrollIntoView;
});

test('an empty optional date shows the placeholder, selects nothing and opens on the today month', () => {
  const picked = [];
  render(h(Calendar, { selectedDate: null, placeholder: 'Sin fecha de salida', todayDate: new Date(2026, 11, 4, 12), formatLabel: numeric, onSelectDate: (d) => picked.push(d) }));
  assert.equal(screen.getByRole('button', { name: 'Dia anterior' }).disabled, true);
  assert.equal(screen.getByRole('button', { name: 'Dia siguiente' }).disabled, true);
  fireEvent.click(screen.getByText('Sin fecha de salida'));
  assert.ok(screen.getByText('Diciembre 2026'));
  assert.equal(screen.getAllByRole('button').some((b) => b.className.includes('bg-emerald-500')), false);
  fireEvent.click(screen.getByRole('button', { name: '31/12/2026' }));
  assert.deepEqual([picked[0].getFullYear(), picked[0].getMonth(), picked[0].getDate()], [2026, 11, 31]);
});
