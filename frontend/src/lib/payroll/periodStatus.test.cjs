const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { classifyEmployeeForPeriod } = require('./periodStatus.ts');

const NOV = { firstDay: '2026-11-01', lastDay: '2026-11-30', today: '2026-11-30' };
const OCT = { firstDay: '2026-10-01', lastDay: '2026-10-31', today: '2026-11-30' };
const SEP = { firstDay: '2026-09-01', lastDay: '2026-09-30', today: '2026-11-30' };
const term = (employeeId, contractId, endDate) => ({ employeeId, contractId, endDate });
const run = (over) => classifyEmployeeForPeriod({ employeeId: 'e', employeeActive: true, contract: null, terminations: [], ...over }).status;

test('termination inside the period is SETTLED by effective end date (mid-month and both fortnights)', () => {
  for (const end of ['2026-11-10', '2026-11-15', '2026-11-25T00:00:00.000Z']) {
    const terminations = [term('e', 'c', end)];
    assert.equal(run({ ...NOV, employeeActive: false, contract: { id: 'c', endDate: end, isActive: false }, terminations }), 'SETTLED');
  }
});

test('archived employee is ACTIVE in earlier months it worked, SETTLED only in its last month', () => {
  const terminations = [term('e', 'c', '2026-10-31')];
  const contract = { id: 'c', endDate: '2026-10-31', isActive: false };
  assert.equal(run({ ...SEP, employeeActive: false, contract, terminations }), 'ACTIVE');
  assert.equal(run({ ...OCT, employeeActive: false, contract, terminations }), 'SETTLED');
});

test('expired contract without definitive termination is PENDING once its end is within the period', () => {
  const contract = { id: 'c', endDate: '2026-10-31', isActive: true };
  assert.equal(run({ ...OCT, contract }), 'PENDING');
  assert.equal(run({ ...SEP, contract }), 'ACTIVE');
});

test('a merely inactivated contract is never SETTLED', () => {
  assert.equal(run({ ...NOV, employeeActive: false, contract: { id: 'c', endDate: '2026-11-12', isActive: false } }), 'ENDED');
  assert.equal(run({ ...NOV, employeeActive: false, contract: { id: 'c', endDate: null, isActive: false } }), 'ENDED');
});

test('a termination of another employee or another period does not leak', () => {
  const contract = { id: 'c', isActive: true };
  assert.equal(run({ ...NOV, contract, terminations: [term('other', 'x', '2026-11-15'), term('e', 'old', '2026-05-31')] }), 'ACTIVE');
});
