export type LedgerAccount = {
  id: string;
  name: string;
  type: "checking" | "savings" | "cash" | "credit" | string;
  opening_date: string;
  opening_balance: number;
  balance: number;
  archived?: boolean;
};

export type LedgerTx = {
  id: string;
  kind: "income" | "expense" | "refund" | "transfer" | string;
  date: string;
  amount: number;
  voided?: boolean;
};

export type SavingsGoal = {
  id: string;
  name: string;
  target_amount: number;
  current_amount: number;
  monthly_contribution: number;
  annual_yield_bps: number;
  target_date: string | null;
  account_id: string | null;
  notes: string;
  archived: boolean;
};

export type BaselineMetrics = {
  avgMonthlyIncome: number;
  avgMonthlyExpenses: number;
  avgMonthlySavings: number;
  savingsRatePct: number;
  monthsAnalyzed: number;
  liquidCash: number;
  physicalCash: number;
  creditDebt: number;
  netLiquid: number;
  runwayMonths: number | null;
};

export type ProjectionInput = {
  startMonth: string; // YYYY-MM
  months: number;
  startingBalance: number;
  monthlyIncome: number;
  monthlyExpenses: number;
  annualReturnBps: number;
  annualInflationBps: number;
};

export type ProjectionPoint = {
  monthIndex: number;
  month: string;
  nominalBalance: number;
  realBalance: number;
  cumulativeContributions: number;
  cumulativeInterest: number;
};

export type ProjectionResult = {
  points: ProjectionPoint[];
  endNominal: number;
  endReal: number;
  totalContributions: number;
  totalInterest: number;
  netMonthlySavings: number;
  savingsRatePct: number;
};

export type GoalEvaluation = {
  currentAmount: number;
  remaining: number;
  progressPct: number;
  projectedMonths: number | null;
  projectedMonth: string | null;
  requiredMonthlyForTargetDate: number | null;
  onTrack: boolean | null;
};

export function addMonths(ym: string, offset: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 7);
}

export function monthsBetween(fromYm: string, toYm: string): number {
  const [y1, m1] = fromYm.split("-").map(Number);
  const [y2, m2] = toYm.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function baselineFromLedger(
  state: { accounts: LedgerAccount[]; transactions: LedgerTx[] },
  today: string,
): BaselineMetrics {
  const activeAccounts = state.accounts.filter((a) => !a.archived);
  const liquidCash = activeAccounts
    .filter((a) => ["checking", "savings", "cash"].includes(a.type))
    .reduce((s, a) => s + Number(a.balance || 0), 0);
  const physicalCash = activeAccounts
    .filter((a) => a.type === "cash")
    .reduce((s, a) => s + Number(a.balance || 0), 0);
  const creditDebt = activeAccounts
    .filter((a) => a.type === "credit" && a.balance < 0)
    .reduce((s, a) => s + Math.abs(Number(a.balance || 0)), 0);
  const netLiquid = liquidCash - creditDebt;

  const currentMonth = today.slice(0, 7);
  const validTx = state.transactions.filter(
    (t) => !t.voided && t.date.slice(0, 7) <= currentMonth,
  );
  const monthBuckets = new Map<string, { income: number; expenses: number }>();
  for (const t of validTx) {
    if (t.kind === "transfer") continue;
    const m = t.date.slice(0, 7);
    const b = monthBuckets.get(m) || { income: 0, expenses: 0 };
    if (t.kind === "income") b.income += t.amount;
    else if (t.kind === "expense") b.expenses += t.amount;
    else if (t.kind === "refund") b.expenses -= t.amount;
    monthBuckets.set(m, b);
  }

  const recentMonths = [...monthBuckets.keys()].sort().slice(-6);
  const monthsAnalyzed = recentMonths.length;
  const sumIncome = recentMonths.reduce(
    (s, m) => s + monthBuckets.get(m)!.income,
    0,
  );
  const sumExpenses = recentMonths.reduce(
    (s, m) => s + Math.max(0, monthBuckets.get(m)!.expenses),
    0,
  );

  const avgMonthlyIncome = monthsAnalyzed
    ? Math.round(sumIncome / monthsAnalyzed)
    : 0;
  const avgMonthlyExpenses = monthsAnalyzed
    ? Math.round(sumExpenses / monthsAnalyzed)
    : 0;
  const avgMonthlySavings = avgMonthlyIncome - avgMonthlyExpenses;
  const savingsRatePct =
    avgMonthlyIncome > 0
      ? Math.round((avgMonthlySavings / avgMonthlyIncome) * 1000) / 10
      : 0;
  const runwayMonths =
    avgMonthlyExpenses > 0 && netLiquid > 0
      ? Math.round((netLiquid / avgMonthlyExpenses) * 10) / 10
      : avgMonthlyExpenses > 0
        ? 0
        : null;

  return {
    avgMonthlyIncome,
    avgMonthlyExpenses,
    avgMonthlySavings,
    savingsRatePct,
    monthsAnalyzed,
    liquidCash,
    physicalCash,
    creditDebt,
    netLiquid,
    runwayMonths,
  };
}

export function projectSavings(input: ProjectionInput): ProjectionResult {
  const months = Math.max(1, Math.min(600, Math.round(input.months)));
  const netMonthlySavings = input.monthlyIncome - input.monthlyExpenses;
  const monthlyReturnRate = input.annualReturnBps / 10000 / 12;
  const monthlyInflationRate = input.annualInflationBps / 10000 / 12;

  let nominal = input.startingBalance;
  let cumulativeContributions = 0;
  let cumulativeInterest = 0;

  const points: ProjectionPoint[] = [
    {
      monthIndex: 0,
      month: input.startMonth,
      nominalBalance: nominal,
      realBalance: nominal,
      cumulativeContributions: 0,
      cumulativeInterest: 0,
    },
  ];

  for (let i = 1; i <= months; i++) {
    const interest = nominal > 0 ? Math.round(nominal * monthlyReturnRate) : 0;
    nominal = nominal + interest + netMonthlySavings;
    cumulativeInterest += interest;
    cumulativeContributions += netMonthlySavings;
    const deflator = Math.pow(1 + monthlyInflationRate, i);
    const realBalance = Math.round(nominal / deflator);
    points.push({
      monthIndex: i,
      month: addMonths(input.startMonth, i),
      nominalBalance: nominal,
      realBalance,
      cumulativeContributions,
      cumulativeInterest,
    });
  }

  const last = points[points.length - 1];
  const savingsRatePct =
    input.monthlyIncome > 0
      ? Math.round((netMonthlySavings / input.monthlyIncome) * 1000) / 10
      : 0;

  return {
    points,
    endNominal: last.nominalBalance,
    endReal: last.realBalance,
    totalContributions: cumulativeContributions,
    totalInterest: cumulativeInterest,
    netMonthlySavings,
    savingsRatePct,
  };
}

export function evaluateGoal(
  goal: SavingsGoal,
  currentMonth: string,
  linkedAccountBalance?: number,
): GoalEvaluation {
  const currentAmount =
    linkedAccountBalance !== undefined
      ? Math.max(0, linkedAccountBalance)
      : goal.current_amount;
  const remaining = Math.max(0, goal.target_amount - currentAmount);
  const progressPct = Math.min(
    100,
    Math.round((currentAmount / goal.target_amount) * 1000) / 10,
  );

  let projectedMonths: number | null = null;
  if (remaining === 0) {
    projectedMonths = 0;
  } else {
    const r = goal.annual_yield_bps / 10000 / 12;
    let bal = currentAmount;
    for (let m = 1; m <= 600; m++) {
      const interest = bal > 0 ? Math.round(bal * r) : 0;
      bal += interest + goal.monthly_contribution;
      if (bal >= goal.target_amount) {
        projectedMonths = m;
        break;
      }
    }
  }

  const projectedMonth =
    projectedMonths !== null ? addMonths(currentMonth, projectedMonths) : null;

  let requiredMonthlyForTargetDate: number | null = null;
  let onTrack: boolean | null = null;

  if (goal.target_date) {
    const targetYm = goal.target_date.slice(0, 7);
    const monthsLeft = monthsBetween(currentMonth, targetYm);
    if (remaining === 0) {
      requiredMonthlyForTargetDate = 0;
      onTrack = true;
    } else if (monthsLeft <= 0) {
      requiredMonthlyForTargetDate = remaining;
      onTrack = false;
    } else {
      const r = goal.annual_yield_bps / 10000 / 12;
      if (r === 0) {
        requiredMonthlyForTargetDate = Math.ceil(remaining / monthsLeft);
      } else {
        const factor = Math.pow(1 + r, monthsLeft);
        const fvExisting = currentAmount * factor;
        const neededFromContrib = Math.max(0, goal.target_amount - fvExisting);
        requiredMonthlyForTargetDate = Math.ceil(
          (neededFromContrib * r) / (factor - 1),
        );
      }
      onTrack = projectedMonths !== null && projectedMonths <= monthsLeft;
    }
  }

  return {
    currentAmount,
    remaining,
    progressPct,
    projectedMonths,
    projectedMonth,
    requiredMonthlyForTargetDate,
    onTrack,
  };
}
