const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const source = fs.readFileSync(require.resolve("./monthlyHistory.ts"), "utf8");
const loaded = { exports: {} };
new Function("exports", ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText)(loaded.exports);
const { resolveMonthlyHistory } = loaded.exports;

const period = (id, paymentCycle, installmentNumber, status) => ({ id, paymentCycle, installmentNumber, status, year: 2026, month: 8 });
const monthly = period("monthly", "MONTHLY", 1, "POSTED");
const q1 = period("q1", "BIWEEKLY", 1, "CALCULATED");
const q2 = period("q2", "BIWEEKLY", 2, "CLOSED");
const run = (id, p, employeeId, netPay, extra = {}) => ({
  id, payrollPeriodId: p.id, employeeId, netPay, realEmployerCost: netPay * 2, ...extra,
});

test("sums saved monthly and fortnightly runs, preserving both originals across a contract replacement", () => {
  const first = run("r1", q1, "a", 30, { contractId: "old", employee: { isActive: false }, payments: [{ id: "p1", status: "PENDING" }] });
  const second = run("r2", q2, "a", 40, { contractId: "new", payments: [{ id: "p2", status: "PAID" }] });
  const saved = [run("r0", monthly, "b", 100), first, second, first];
  for (const previews of [[], [run("preview", monthly, "b", 500)]]) {
    const result = resolveMonthlyHistory([monthly, q1, q2], saved, previews);
    assert.deepEqual(result.totals, { net: 170, cost: 340 });
    assert.deepEqual(result.savedByEmployee.get("a").map(({ run }) => run), [first, second]);
    assert.equal(result.period, undefined);
  }
});

test("keeps Q2 estimates separate from saved Q1 and ignores the replacement estimate for Q1", () => {
  const result = resolveMonthlyHistory([q1, q2], [run("saved", q1, "a", 30)], [{
    employeeId: "a",
    estimatedSegments: [{ slot: "Q1", netPay: 80, realEmployerCost: 100 }, { slot: "Q2", netPay: 40, realEmployerCost: 75 }],
  }]);
  assert.deepEqual(result.totals, { net: 30, cost: 60 });
  assert.deepEqual(result.estimated, { net: 40, cost: 75 });
  assert.equal(result.incomplete, true);
});

test("retains potentially overlapping originals for consultation and excludes their amounts", () => {
  const result = resolveMonthlyHistory([monthly, q1, q2], [
    run("r0", monthly, "a", 100), run("r1", q1, "a", 30), run("r2", q2, "b", 40),
  ], []);
  assert.deepEqual(result.totals, { net: 40, cost: 80 });
  assert.deepEqual([...result.overlapsByEmployee], ["a"]);
  assert.equal(result.savedByEmployee.get("a").length, 2);
});
test("one monthly card adds uncovered estimates and replaces them when saved", () => {
  const a = run("a", monthly, "ana", 100);
  const b = run("b", monthly, "bea", 75);
  const preview = [run("pa", monthly, "ana", 500), b];
  const resolve = (runs, previews) => resolveMonthlyHistory([monthly], runs, previews);
  assert.deepEqual(resolve([], preview).monthlyTotals, { net: 575, cost: 1150 });
  const mixed = resolve([a], preview);
  assert.deepEqual(mixed.monthlyTotals, { net: 175, cost: 350 });
  assert.equal(mixed.incomplete, true);
  const covered = resolve([a, b], preview);
  assert.deepEqual(covered.monthlyTotals, mixed.monthlyTotals);
  assert.equal(covered.incomplete, false);
});

test("a later contract end date cannot establish the coverage of an earlier saved monthly run", () => {
  const saved = run("saved", monthly, "a", 100, { contractId: "old", contract: { endDate: "2026-08-15" } });
  const next = run("estimate", monthly, "a", 45, { contractId: "new", contract: { startDate: "2026-08-16" } });
  assert.equal(resolveMonthlyHistory([monthly], [saved], [next]).monthlyTotals.net, 100);
  const ambiguous = resolveMonthlyHistory([monthly], [saved], [{ ...next, contract: null }]);
  assert.deepEqual([...ambiguous.ambiguousEstimates], ["a"]);
  assert.equal(ambiguous.monthlyTotals.net, 100);
});
