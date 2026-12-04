// Presentation-only classification of an employee row within a payroll period.
// Uses contract dates and definitive terminations (effective end date), never
// Employee/EmployeeContract.isActive alone. Dates are YYYY-MM-DD business-day keys.

export type EmployeePeriodStatus = "ACTIVE" | "PENDING" | "SETTLED" | "ENDED";

type ContractLike = { id: string; endDate?: string | null; isActive?: boolean };
type TerminationLike = { employeeId: string; contractId: string; endDate: string };

const day = (value?: string | null) => (value ? value.slice(0, 10) : "");

export function classifyEmployeeForPeriod<T extends TerminationLike>(input: {
  employeeId: string;
  employeeActive: boolean;
  contract: ContractLike | null;
  terminations: T[];
  firstDay: string;
  lastDay: string;
  today: string;
}): { status: EmployeePeriodStatus; termination?: T; endDate?: string } {
  const { employeeId, employeeActive, contract, terminations, firstDay, lastDay, today } = input;
  const termination = terminations.find((item) =>
    item.employeeId === employeeId && day(item.endDate) >= firstDay && day(item.endDate) <= lastDay,
  );
  if (termination) return { status: "SETTLED", termination, endDate: day(termination.endDate) };

  const end = day(contract?.endDate);
  if (
    contract && contract.isActive !== false && employeeActive &&
    end && end < today && end <= lastDay && !terminations.some((item) => item.contractId === contract.id)
  ) {
    return { status: "PENDING", endDate: end };
  }
  // Inactivated without a definitive termination: never presented as «Liquidado».
  if (contract?.isActive === false && (!end || end < lastDay)) return { status: "ENDED" };
  return { status: "ACTIVE" };
}
