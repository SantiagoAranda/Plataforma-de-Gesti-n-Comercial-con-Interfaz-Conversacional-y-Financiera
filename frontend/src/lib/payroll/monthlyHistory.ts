import type { PayrollPeriod, PayrollRun } from "./api";

type Slot = "MONTHLY" | "Q1" | "Q2";
type Amounts = Pick<PayrollRun, "netPay" | "realEmployerCost">;

export function payrollSlot(period: PayrollPeriod): Slot {
  return period.paymentCycle === "MONTHLY" ? "MONTHLY" : period.installmentNumber === 1 ? "Q1" : "Q2";
}

export function sumPayrollAmounts(rows: Amounts[]) {
  return rows.reduce((totals, row) => ({
    net: totals.net + Number(row.netPay ?? 0),
    cost: totals.cost + Number(row.realEmployerCost ?? 0),
  }), { net: 0, cost: 0 });
}

type Coverage = { slot: Slot; run: PayrollRun };
type SavedEntry = Coverage & { period: PayrollPeriod };

function overlaps(a: Coverage, b: Coverage) {
  // A contract's current end date is not a snapshot of the days a saved run paid.
  return a.slot === b.slot || a.slot === "MONTHLY" || b.slot === "MONTHLY";
}

export function resolveMonthlyHistory(
  periods: PayrollPeriod[],
  runs: PayrollRun[],
  previews: PayrollRun[],
) {
  const byPeriod = new Map(periods.map((period) => [period.id, period]));
  const savedByEmployee = new Map<string, SavedEntry[]>();
  const seen = new Set<string>();
  for (const run of runs) {
    const period = byPeriod.get(run.payrollPeriodId ?? "");
    if (!period || !["CALCULATED", "POSTED", "CLOSED"].includes(period.status) || seen.has(run.id)) continue;
    seen.add(run.id);
    const entries = savedByEmployee.get(run.employeeId) ?? [];
    entries.push({ run, period, slot: payrollSlot(period) });
    savedByEmployee.set(run.employeeId, entries);
  }

  const overlapsByEmployee = new Set<string>();
  const saved: SavedEntry[] = [];
  let incomplete = false;
  for (const [employeeId, entries] of savedByEmployee) {
    entries.sort((a, b) => a.slot.localeCompare(b.slot));
    for (const entry of entries) {
      if (entries.some((other) => other !== entry && overlaps(entry, other))) {
        overlapsByEmployee.add(employeeId);
      } else {
        saved.push(entry);
      }
    }
    if (entries.length === 1 && entries[0].slot !== "MONTHLY") {
      const { run, period, slot } = entries[0];
      const midMonth = `${period.year}-${String(period.month).padStart(2, "0")}-${slot === "Q1" ? "16" : "15"}`;
      const boundary = slot === "Q1" ? run.contract?.endDate : run.contract?.startDate;
      incomplete ||= !boundary || (slot === "Q1" ? boundary.slice(0, 10) >= midMonth : boundary.slice(0, 10) <= midMonth);
    }
  }

  const estimates: Amounts[] = [];
  const previewByEmployee = new Map<string, (Coverage & { amounts: Amounts })[]>();
  for (const preview of previews) {
    const entries = previewByEmployee.get(preview.employeeId) ?? [];
    if (preview.estimatedSegments?.length) {
      entries.push(...preview.estimatedSegments.map((segment) => ({ slot: segment.slot, run: preview, amounts: segment })));
    } else {
      entries.push({ slot: "MONTHLY", run: preview, amounts: preview });
    }
    previewByEmployee.set(preview.employeeId, entries);
  }
  const ambiguousEstimates = new Set<string>();
  for (const [employeeId, segments] of previewByEmployee) {
    const entries = savedByEmployee.get(employeeId) ?? [];
    if (overlapsByEmployee.has(employeeId)) continue;
    for (const segment of segments) {
      const conflicts = entries.filter((entry) => overlaps(entry, segment));
      if (conflicts.length) {
        const sameContract = conflicts.every((entry) => entry.run.contractId === segment.run.contractId);
        const covered = conflicts.some((entry) => entry.slot === "MONTHLY" || entry.slot === segment.slot)
          || (conflicts.some((entry) => entry.slot === "Q1") && conflicts.some((entry) => entry.slot === "Q2"));
        if (!sameContract || !covered) {
          ambiguousEstimates.add(employeeId);
        }
        continue;
      }
      if (segments.some((other) => other !== segment && overlaps(other, segment))) {
        ambiguousEstimates.add(employeeId);
        continue;
      }
      estimates.push(segment.amounts);
    }
  }

  const totals = sumPayrollAmounts(saved.map((entry) => entry.run));
  const estimated = estimates.length ? sumPayrollAmounts(estimates) : null;
  // Use the least advanced status shared by all included obligations.
  const summaryPeriod = ["CALCULATED", "POSTED", "CLOSED"]
    .map((status) => saved.find((entry) => entry.period.status === status)?.period)
    .find((period) => period !== undefined);
  const statuses = new Set(saved.map((entry) => entry.period.status));
  return {
    savedByEmployee,
    overlapsByEmployee,
    ambiguousEstimates,
    totals,
    estimated,
    summaryPeriod,
    monthlyTotals: { net: totals.net + (estimated?.net ?? 0), cost: totals.cost + (estimated?.cost ?? 0) },
    incomplete: incomplete || estimates.length > 0 || ambiguousEstimates.size > 0,
    period: statuses.size === 1 ? saved[0]?.period : undefined,
  };
}
