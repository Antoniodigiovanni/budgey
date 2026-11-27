export type AccountingAccount = {
  id: string;
  name: string;
  type: "checking" | "savings" | "cash" | "credit" | string;
  opening_date: string;
  opening_balance: number;
  balance: number;
  archived?: boolean;
};

export type AccountingCategory = {
  id: string;
  name: string;
};

export type AccountingSplit = {
  category_id: string;
  amount: number;
  name?: string;
};

export type AccountingTx = {
  id: string;
  kind: "income" | "expense" | "refund" | "transfer" | string;
  date: string;
  payee: string;
  memo?: string;
  amount: number;
  source: string;
  source_account: string;
  account_name?: string;
  voided?: boolean;
  splits: AccountingSplit[];
  entries?: { account_id: string; amount: number }[];
};

export type AccountingReconciliation = {
  id: string;
  account_id: string;
  date: string;
  difference: number;
};

export type AccountingState = {
  accounts: AccountingAccount[];
  categories: AccountingCategory[];
  transactions: AccountingTx[];
  reconciliations: AccountingReconciliation[];
};

export type JournalLine = {
  accountKey: string;
  accountLabel: string;
  accountType: "asset" | "liability" | "equity" | "income" | "expense";
  debit: number;
  credit: number;
  accountId?: string;
};

export type JournalEntry = {
  id: string;
  date: string;
  description: string;
  reference: string;
  kind: string;
  reconciled: boolean;
  lines: JournalLine[];
};

export type TrialBalanceRow = {
  accountKey: string;
  accountLabel: string;
  accountType: "asset" | "liability" | "equity" | "income" | "expense";
  debit: number;
  credit: number;
  netBalance: number;
};

export type TrialBalance = {
  asOfDate: string;
  rows: TrialBalanceRow[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
};

export type IncomeStatement = {
  fromDate: string;
  toDate: string;
  totalIncome: number;
  expensesByCategory: {
    category_id: string;
    name: string;
    grossExpense: number;
    refunds: number;
    netExpense: number;
  }[];
  totalExpenses: number;
  netIncome: number;
  savingsRatePct: number;
  transfersTotal: number;
  transfersCount: number;
};

export type RegisterRow = {
  id: string;
  date: string;
  payee: string;
  memo: string;
  kind: string;
  categoryLabel: string;
  change: number;
  runningBalance: number;
  reconciled: boolean;
  isOpening?: boolean;
};

function ledgerAccountType(acc: AccountingAccount): "asset" | "liability" {
  return acc.type === "credit" ? "liability" : "asset";
}

function isTxReconciled(
  tx: AccountingTx,
  accountIds: string[],
  reconciliations: AccountingReconciliation[],
): boolean {
  return reconciliations.some(
    (r) =>
      r.difference === 0 &&
      r.date >= tx.date &&
      accountIds.includes(r.account_id),
  );
}

export function buildJournal(
  state: AccountingState,
  opts: { from?: string; to?: string; accountId?: string } = {},
): JournalEntry[] {
  const accountMap = new Map(state.accounts.map((a) => [a.id, a]));
  const catMap = new Map(state.categories.map((c) => [c.id, c.name]));
  const entries: JournalEntry[] = [];

  for (const a of state.accounts) {
    if (a.opening_balance === 0) continue;
    if (opts.from && a.opening_date < opts.from) continue;
    if (opts.to && a.opening_date > opts.to) continue;
    if (opts.accountId && a.id !== opts.accountId) continue;

    const amt = Math.abs(a.opening_balance);
    const accType = ledgerAccountType(a);
    const lines: JournalLine[] =
      a.opening_balance > 0
        ? [
            {
              accountKey: `acct:${a.id}`,
              accountLabel: a.name,
              accountType: accType,
              debit: amt,
              credit: 0,
              accountId: a.id,
            },
            {
              accountKey: "equity:opening",
              accountLabel: "Opening Balance Equity",
              accountType: "equity",
              debit: 0,
              credit: amt,
            },
          ]
        : [
            {
              accountKey: "equity:opening",
              accountLabel: "Opening Balance Equity",
              accountType: "equity",
              debit: amt,
              credit: 0,
            },
            {
              accountKey: `acct:${a.id}`,
              accountLabel: a.name,
              accountType: accType,
              debit: 0,
              credit: amt,
              accountId: a.id,
            },
          ];

    entries.push({
      id: `opening:${a.id}`,
      date: a.opening_date,
      description: `Opening balance — ${a.name}`,
      reference: "opening",
      kind: "opening",
      reconciled: state.reconciliations.some(
        (r) =>
          r.account_id === a.id &&
          r.difference === 0 &&
          r.date >= a.opening_date,
      ),
      lines,
    });
  }

  const activeTx = state.transactions
    .filter((t) => !t.voided)
    .filter(
      (t) =>
        (!opts.from || t.date >= opts.from) && (!opts.to || t.date <= opts.to),
    );

  for (const t of activeTx) {
    const src = accountMap.get(t.source_account);
    if (!src) continue;
    const txEntries = t.entries?.length
      ? t.entries
      : [
          {
            account_id: t.source_account,
            amount: t.kind === "expense" ? -t.amount : t.amount,
          },
        ];
    const involvedIds = txEntries.map((e) => e.account_id);
    if (opts.accountId && !involvedIds.includes(opts.accountId)) continue;

    const lines: JournalLine[] = [];
    if (t.kind === "transfer") {
      for (const e of txEntries) {
        const acct = accountMap.get(e.account_id);
        if (!acct) continue;
        lines.push({
          accountKey: `acct:${acct.id}`,
          accountLabel: acct.name,
          accountType: ledgerAccountType(acct),
          debit: e.amount > 0 ? e.amount : 0,
          credit: e.amount < 0 ? Math.abs(e.amount) : 0,
          accountId: acct.id,
        });
      }
    } else if (t.kind === "income") {
      lines.push({
        accountKey: `acct:${src.id}`,
        accountLabel: src.name,
        accountType: ledgerAccountType(src),
        debit: t.amount,
        credit: 0,
        accountId: src.id,
      });
      lines.push({
        accountKey: "income:general",
        accountLabel: "Household Income",
        accountType: "income",
        debit: 0,
        credit: t.amount,
      });
    } else if (t.kind === "expense") {
      for (const s of t.splits) {
        const catName = s.name || catMap.get(s.category_id) || "Expense";
        lines.push({
          accountKey: `exp:${s.category_id}`,
          accountLabel: `Expense: ${catName}`,
          accountType: "expense",
          debit: s.amount,
          credit: 0,
        });
      }
      lines.push({
        accountKey: `acct:${src.id}`,
        accountLabel: src.name,
        accountType: ledgerAccountType(src),
        debit: 0,
        credit: t.amount,
        accountId: src.id,
      });
    } else if (t.kind === "refund") {
      lines.push({
        accountKey: `acct:${src.id}`,
        accountLabel: src.name,
        accountType: ledgerAccountType(src),
        debit: t.amount,
        credit: 0,
        accountId: src.id,
      });
      for (const s of t.splits) {
        const catName = s.name || catMap.get(s.category_id) || "Expense";
        lines.push({
          accountKey: `exp:${s.category_id}`,
          accountLabel: `Expense: ${catName}`,
          accountType: "expense",
          debit: 0,
          credit: s.amount,
        });
      }
    }

    if (!lines.length) continue;
    entries.push({
      id: t.id,
      date: t.date,
      description: t.payee,
      reference: t.source,
      kind: t.kind,
      reconciled: isTxReconciled(t, involvedIds, state.reconciliations),
      lines,
    });
  }

  return entries.sort((a, b) =>
    a.date === b.date ? a.id.localeCompare(b.id) : b.date.localeCompare(a.date),
  );
}

export function buildTrialBalance(
  state: AccountingState,
  asOfDate: string,
): TrialBalance {
  const journal = buildJournal(state, { to: asOfDate });
  const map = new Map<string, TrialBalanceRow>();

  for (const entry of journal) {
    for (const line of entry.lines) {
      const existing = map.get(line.accountKey) || {
        accountKey: line.accountKey,
        accountLabel: line.accountLabel,
        accountType: line.accountType,
        debit: 0,
        credit: 0,
        netBalance: 0,
      };
      existing.debit += line.debit;
      existing.credit += line.credit;
      existing.netBalance = existing.debit - existing.credit;
      map.set(line.accountKey, existing);
    }
  }

  const typeOrder = {
    asset: 1,
    liability: 2,
    equity: 3,
    income: 4,
    expense: 5,
  };
  const rows = [...map.values()].sort(
    (a, b) =>
      typeOrder[a.accountType] - typeOrder[b.accountType] ||
      a.accountLabel.localeCompare(b.accountLabel),
  );
  const totalDebit = rows.reduce((s, r) => s + r.debit, 0);
  const totalCredit = rows.reduce((s, r) => s + r.credit, 0);

  return {
    asOfDate,
    rows,
    totalDebit,
    totalCredit,
    balanced: totalDebit === totalCredit,
  };
}

export function buildIncomeStatement(
  state: AccountingState,
  fromDate: string,
  toDate: string,
): IncomeStatement {
  const catMap = new Map(state.categories.map((c) => [c.id, c.name]));
  const catTotals = new Map<
    string,
    { category_id: string; name: string; grossExpense: number; refunds: number }
  >();

  let totalIncome = 0;
  let transfersTotal = 0;
  let transfersCount = 0;

  for (const t of state.transactions) {
    if (t.voided || t.date < fromDate || t.date > toDate) continue;
    if (t.kind === "income") {
      totalIncome += t.amount;
    } else if (t.kind === "transfer") {
      transfersTotal += t.amount;
      transfersCount++;
    } else if (t.kind === "expense" || t.kind === "refund") {
      for (const s of t.splits) {
        const rec = catTotals.get(s.category_id) || {
          category_id: s.category_id,
          name: s.name || catMap.get(s.category_id) || "Uncategorized",
          grossExpense: 0,
          refunds: 0,
        };
        if (t.kind === "expense") rec.grossExpense += s.amount;
        else rec.refunds += s.amount;
        catTotals.set(s.category_id, rec);
      }
    }
  }

  const expensesByCategory = [...catTotals.values()]
    .map((r) => ({ ...r, netExpense: r.grossExpense - r.refunds }))
    .sort((a, b) => b.netExpense - a.netExpense);
  const totalExpenses = expensesByCategory.reduce(
    (s, c) => s + c.netExpense,
    0,
  );
  const netIncome = totalIncome - totalExpenses;
  const savingsRatePct =
    totalIncome > 0 ? Math.round((netIncome / totalIncome) * 1000) / 10 : 0;

  return {
    fromDate,
    toDate,
    totalIncome,
    expensesByCategory,
    totalExpenses,
    netIncome,
    savingsRatePct,
    transfersTotal,
    transfersCount,
  };
}

export function buildAccountRegister(
  state: AccountingState,
  accountId: string,
): RegisterRow[] {
  const acct = state.accounts.find((a) => a.id === accountId);
  if (!acct) return [];

  let running = acct.opening_balance;
  const rows: RegisterRow[] = [
    {
      id: `opening:${acct.id}`,
      date: acct.opening_date,
      payee: "Opening balance",
      memo: acct.type,
      kind: "opening",
      categoryLabel: "Equity",
      change: acct.opening_balance,
      runningBalance: running,
      reconciled: state.reconciliations.some(
        (r) =>
          r.account_id === acct.id &&
          r.difference === 0 &&
          r.date >= acct.opening_date,
      ),
      isOpening: true,
    },
  ];

  const matchingTx = state.transactions
    .filter((t) => !t.voided)
    .map((t) => {
      const entries = t.entries?.length
        ? t.entries
        : [
            {
              account_id: t.source_account,
              amount:
                t.kind === "expense" || t.kind === "transfer"
                  ? -t.amount
                  : t.amount,
            },
          ];
      const entry = entries.find((e) => e.account_id === accountId);
      return entry ? { tx: t, change: entry.amount } : null;
    })
    .filter((x): x is { tx: AccountingTx; change: number } => x !== null)
    .sort((a, b) => a.tx.date.localeCompare(b.tx.date));

  for (const { tx, change } of matchingTx) {
    running += change;
    rows.push({
      id: tx.id,
      date: tx.date,
      payee: tx.payee,
      memo: tx.memo || "",
      kind: tx.kind,
      categoryLabel: tx.splits.length
        ? tx.splits.map((s) => s.name || "Split").join(" + ")
        : tx.kind,
      change,
      runningBalance: running,
      reconciled: isTxReconciled(tx, [accountId], state.reconciliations),
    });
  }

  return rows.reverse();
}
