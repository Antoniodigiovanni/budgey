import Wealth from "./WealthView";
import Imports from "./ImportsView";
import Projections from "./ProjectionsView";
import Accounting from "./AccountingView";
import HomeView, { shiftMonth } from "./HomeView";
import React, { useEffect, useState, useRef, useMemo } from "react";
import { calculate } from "./budget";
import {
  applyTheme,
  getEffectiveTheme,
  getStoredTheme,
  syncMetaThemeColor,
  type Theme,
} from "./theme";

type Row = Record<string, any>;

const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

const toMinor = (v: FormDataEntryValue | null) => {
  const s = String(v || "0");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s))
    throw Error("Use at most two decimal places");
  const neg = s[0] === "-";
  const [a, b = ""] = s.replace("-", "").split(".");
  const n = Number(a) * 100 + Number(b.padEnd(2, "0"));
  if (!Number.isSafeInteger(n)) throw Error("Amount too large");
  return neg ? -n : n;
};

const pending = new Map<string, { body: string; key: string }>();

class ApiError extends Error {
  authRequired?: boolean;
  constructor(message: string, authRequired = false) {
    super(message);
    this.authRequired = authRequired;
  }
}

async function api(path: string, body?: unknown) {
  const serialized = JSON.stringify(body);
  let attempt = pending.get(path);
  if (body !== undefined && attempt?.body !== serialized) {
    attempt = { body: serialized, key: crypto.randomUUID() };
    pending.set(path, attempt);
  }
  const r = await fetch("/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined
        ? {}
        : {
            "Content-Type": "application/json",
            "Idempotency-Key": attempt!.key,
          },
    body: body === undefined ? undefined : serialized,
  });
  const d = await r.json();
  if (!r.ok)
    throw new ApiError(d.error || "Request failed", Boolean(d.authRequired));
  if (body !== undefined) pending.delete(path);
  return d;
}

function NavIcon({ name }: { name: string }) {
  const props = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  if (name === "Home")
    return (
      <svg {...props}>
        <path d="M3 10.5L12 3l9 7.5" />
        <path d="M5 9.5V20h14V9.5" />
      </svg>
    );
  if (name === "Budget")
    return (
      <svg {...props}>
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M3 10h18" />
      </svg>
    );
  if (name === "Activity")
    return (
      <svg {...props}>
        <path d="M4 7h16M4 12h16M4 17h10" />
      </svg>
    );
  if (name === "Accounts")
    return (
      <svg {...props}>
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20" />
      </svg>
    );
  if (name === "Savings")
    return (
      <svg {...props}>
        <path d="M3 17l6-6 4 4 8-8" />
        <path d="M17 7h4v4" />
      </svg>
    );
  return (
    <svg {...props}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

type TabName =
  "Home" | "Budget" | "Activity" | "Accounts" | "Savings" | "Books";

const MONTH_OPTIONS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export default function App({
  initialData = null,
  initialTab = "Home",
}: {
  initialData?: Row | null;
  initialTab?: TabName;
}) {
  const [data, setData] = useState<Row | null>(initialData),
    [authRequired, setAuthRequired] = useState(false),
    [passphrase, setPassphrase] = useState(""),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [tab, setTab] = useState<TabName>(initialTab),
    [activitySub, setActivitySub] = useState<"list" | "import">("list"),
    [booksSub, setBooksSub] = useState<
      "pnl" | "balance" | "investments" | "ledger" | "backup"
    >("pnl"),
    [month, setMonth] = useState(today.slice(0, 7)),
    [annual, setAnnual] = useState(false),
    [modal, setModal] = useState(""),
    [selected, setSelected] = useState<Row | null>(null),
    [kind, setKind] = useState("expense"),
    [defaultAccountId, setDefaultAccountId] = useState(""),
    [defaultDestinationId, setDefaultDestinationId] = useState(""),
    [extraSplits, setExtraSplits] = useState<
      { category_id: string; amount: string }[]
    >([]),
    [cashCountInput, setCashCountInput] = useState(""),
    [cashCountMode, setCashCountMode] = useState<"compare" | "adjust">(
      "compare",
    ),
    [online, setOnline] = useState(navigator.onLine ?? true),
    [auditRows, setAuditRows] = useState<Row[]>([]),
    [quickAmount, setQuickAmount] = useState(""),
    [quickPayee, setQuickPayee] = useState(""),
    [quickCategory, setQuickCategory] = useState(""),
    [quickAccount, setQuickAccount] = useState(""),
    [catCadence, setCatCadence] = useState<"monthly" | "yearly">("monthly"),
    [catTargetInput, setCatTargetInput] = useState(""),
    [allocAmount, setAllocAmount] = useState(""),
    [reordering, setReordering] = useState(false),
    [menu, setMenu] = useState<{
      entity: "categories" | "accounts";
      row: Row;
      top: number;
      left: number;
    } | null>(null),
    [theme, setTheme] = useState<Theme>(() => getEffectiveTheme());

  // Activity filters
  const [filterAccount, setFilterAccount] = useState(""),
    [filterKind, setFilterKind] = useState(""),
    [filterCategory, setFilterCategory] = useState(""),
    [filterQuery, setFilterQuery] = useState("");

  const dialogRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!modal) return;
    const previous = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    const focusable = () =>
      Array.from(
        dialog?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),select:not(:disabled),summary,[tabindex="0"]',
        ) || [],
      );
    (
      dialog?.querySelector<HTMLElement>("input,select") || focusable()[0]
    )?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModal("");
      if (e.key === "Tab") {
        const all = focusable();
        const first = all[0],
          last = all[all.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus();
    };
  }, [modal]);

  const refresh = async () => {
    try {
      const next = await api("/state");
      setAuthRequired(false);
      setData(next);
      if (!data && next.today) setMonth(next.today.slice(0, 7));
    } catch (e) {
      if (e instanceof ApiError && e.authRequired) {
        setAuthRequired(true);
        setData(null);
        return;
      }
      throw e;
    }
  };

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      if (!getStoredTheme()) {
        const next: Theme = e.matches ? "dark" : "light";
        setTheme(next);
        syncMetaThemeColor(next);
      }
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const toggleTheme = () =>
    setTheme(applyTheme(theme === "dark" ? "light" : "dark"));

  const themeLabel =
    theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  const themeButton = (
    <button
      type="button"
      className="btn-text icon-btn"
      onClick={toggleTheme}
      aria-label={themeLabel}
      title={themeLabel}
    >
      {theme === "dark" ? (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      ) : (
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
        </svg>
      )}
    </button>
  );

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (initialData) return;
    refresh().catch((e) => setError(e.message));
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("/sw.js");
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      if (!online) throw Error("Reconnect before making changes");
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  };

  const save = (path: string, body: unknown) =>
    run(async () => {
      await api(path, body);
      setModal("");
      setNotice("Saved.");
      await refresh();
    });

  const open = (
    name: string,
    row: Row | null = null,
    opts?: { kind?: string; accountId?: string; destinationId?: string },
  ) => {
    setSelected(row);
    setKind(opts?.kind || "expense");
    setDefaultAccountId(opts?.accountId || "");
    setDefaultDestinationId(opts?.destinationId || "");
    setExtraSplits([]);
    if (name === "count-cash" && row) {
      setCashCountInput((row.balance / 100).toFixed(2));
      setCashCountMode("compare");
    }
    if (name === "category") {
      setCatCadence("monthly");
      setCatTargetInput("");
    }
    if (name === "allocation") {
      setAllocAmount("");
    }
    if (name === "settings" && row?.entity === "categories") {
      const isYearly = Boolean(row.rollover);
      setCatCadence(isYearly ? "yearly" : "monthly");
      const existingTarget = Number(row.target || 0);
      setCatTargetInput(
        existingTarget > 0
          ? (
              (isYearly ? existingTarget : Math.round(existingTarget / 12)) /
              100
            ).toFixed(2)
          : "",
      );
    }
    setModal(name);
    setMenu(null);
    setError("");
  };

  const openMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    entity: "categories" | "accounts",
    row: Row,
  ) => {
    e.stopPropagation();
    if (menu?.entity === entity && menu?.row.id === row.id) {
      setMenu(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const left = Math.max(
      12,
      Math.min(rect.right - 180, window.innerWidth - 192),
    );
    const top =
      rect.bottom + 220 > window.innerHeight
        ? Math.max(12, rect.top - 210)
        : rect.bottom + 6;
    setMenu({ entity, row, top, left });
  };

  const currentDate = data?.today || today;
  const currency = data?.household?.currency || "EUR";
  const fmt = (n: number) =>
    new Intl.NumberFormat(undefined, { style: "currency", currency }).format(
      n / 100,
    );

  const opts = (rows: Row[]) =>
    rows
      .filter((r) => !r.archived)
      .map((r) => (
        <option key={r.id} value={r.id}>
          {r.name}
        </option>
      ));

  const accountSelect = (name = "account_id", def = "") => (
    <label>
      {name === "destination_id" ? "Destination account" : "Account"}
      <select name={name} defaultValue={def} required>
        {opts(data?.accounts || [])}
      </select>
    </label>
  );

  const categorySelect = (
    name = "category_id",
    label = "Envelope",
    def = "",
  ) => (
    <label>
      {label}
      <select name={name} defaultValue={def} required>
        {opts(data?.categories || [])}
      </select>
    </label>
  );

  const field = (
    label: string,
    name: string,
    type = "text",
    value?: string | number,
    required = true,
  ) => (
    <label>
      {label}
      <input
        name={name}
        type={type}
        defaultValue={value}
        required={required}
        step={type === "number" ? "0.01" : undefined}
      />
    </label>
  );

  const submit =
    (fn: (f: FormData) => void) => (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      try {
        fn(new FormData(e.currentTarget));
      } catch (e) {
        setError((e as Error).message);
      }
    };

  const filteredTransactions = useMemo(() => {
    const list = (data?.transactions || []) as Row[];
    const q = filterQuery.trim().toLowerCase();
    return list.filter((t) => {
      if (filterAccount) {
        const hasEntry =
          t.source_account === filterAccount ||
          t.entries?.some((e: Row) => e.account_id === filterAccount);
        if (!hasEntry) return false;
      }
      if (filterKind && t.kind !== filterKind) return false;
      if (filterCategory) {
        const hasCat = t.splits?.some(
          (s: Row) => s.category_id === filterCategory,
        );
        if (!hasCat) return false;
      }
      if (q) {
        const text =
          `${t.payee} ${t.memo || ""} ${t.account_name || ""}`.toLowerCase();
        if (!text.includes(q)) return false;
      }
      return true;
    });
  }, [
    data?.transactions,
    filterAccount,
    filterKind,
    filterCategory,
    filterQuery,
  ]);

  if (authRequired) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="auth-head">
            <div className="brand" style={{ padding: 0 }}>
              <span className="brand-mark">b</span>
              <span>Budgey</span>
            </div>
            {themeButton}
          </div>
          <div>
            <h1>Unlock household</h1>
            <p>Enter your passphrase to continue.</p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              run(async () => {
                const r = await fetch("/api/auth/login", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ password: passphrase }),
                });
                const d = await r.json();
                if (!r.ok) throw Error(d.error || "Invalid passphrase");
                setPassphrase("");
                await refresh();
              });
            }}
          >
            <label>
              Passphrase
              <input
                type="password"
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
                required
                autoFocus
              />
            </label>
            <button disabled={busy}>Unlock</button>
            {error && (
              <p role="alert" className="bad-text hint">
                {error}
              </p>
            )}
          </form>
        </div>
      </main>
    );
  }

  if (!data)
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="auth-head">
            <div className="brand" style={{ padding: 0 }}>
              <span className="brand-mark">b</span>
              <span>Budgey</span>
            </div>
            {themeButton}
          </div>
          <h1>{error ? "Unavailable" : "Loading…"}</h1>
          {error && <p className="bad-text">{error}</p>}
          <button onClick={() => run(refresh)}>Retry</button>
        </div>
      </main>
    );

  if (!data.household)
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="auth-head">
            <div className="brand" style={{ padding: 0 }}>
              <span className="brand-mark">b</span>
              <span>Budgey</span>
            </div>
            {themeButton}
          </div>
          <div>
            <h1>Create your budget</h1>
            <p>Set up your household workspace.</p>
          </div>
          <form
            onSubmit={submit((f) =>
              save("/setup", {
                name: f.get("name"),
                currency: f.get("currency"),
                timezone: f.get("timezone"),
                starting_funds: 0,
              }),
            )}
          >
            {field("Household name", "name", "text", "Home")}
            <div className="form-grid">
              <label>
                Currency
                <select name="currency">
                  {["EUR", "USD", "GBP", "CHF", "CAD", "AUD"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              {field(
                "Timezone",
                "timezone",
                "text",
                Intl.DateTimeFormat().resolvedOptions().timeZone,
              )}
            </div>
            <button disabled={busy || !online}>Continue</button>
            {error && (
              <p role="alert" className="bad-text hint">
                {error}
              </p>
            )}
          </form>
        </div>
      </main>
    );

  const b = calculate(data as any, month);
  const year = Number(month.slice(0, 4));
  const tx = data.transactions as Row[];
  const activeTx = tx.filter((t) => !t.voided);

  const activeAccounts = (data.accounts as Row[]).filter((a) => !a.archived);
  const archivedAccounts = (data.accounts as Row[]).filter((a) => a.archived);
  const activeCategories = (data.categories as Row[]).filter(
    (c) => !c.archived,
  );
  const activeBudgetCategories = b.categories.filter((c) => !c.archived);
  const archivedBudgetCategories = b.categories.filter((c) => c.archived);
  const bankAndCashTotal = activeAccounts
    .filter((a) => ["checking", "savings", "cash"].includes(a.type))
    .reduce((s, a) => s + Number(a.balance || 0), 0);
  const physicalCashTotal = activeAccounts
    .filter((a) => a.type === "cash")
    .reduce((s, a) => s + Number(a.balance || 0), 0);
  const creditDebtTotal = activeAccounts
    .filter((a) => a.type === "credit" && a.balance < 0)
    .reduce((s, a) => s + Math.abs(Number(a.balance || 0)), 0);
  const netAccountsTotal = activeAccounts.reduce(
    (s, a) => s + Number(a.balance || 0),
    0,
  );
  const installmentPlans = ((data.installments || []) as Row[]).filter(
    (p) => !p.archived,
  );
  const totalInstallmentsOwed = installmentPlans.reduce(
    (s, p) => s + Number(p.remaining_amount || 0),
    0,
  );
  const unpaidInMonth = installmentPlans.flatMap((p) =>
    (p.payments || []).filter(
      (pay: Row) => !pay.paid && String(pay.due_date).startsWith(month),
    ),
  );
  const effectiveQuickAccount =
    quickAccount && activeAccounts.some((a) => a.id === quickAccount)
      ? quickAccount
      : activeAccounts[0]?.id || "";
  const effectiveQuickCategory =
    quickCategory && activeCategories.some((c) => c.id === quickCategory)
      ? quickCategory
      : activeCategories[0]?.id || "";

  const [mYear, mNum] = month.split("-").map(Number);
  const currentMonth = currentDate.slice(0, 7);
  const currentYear = Number(currentMonth.slice(0, 4));
  const dataYears = [
    currentYear - 3,
    currentYear + 3,
    year,
    ...tx.map((t) => Number(String(t.date || "").slice(0, 4))),
    ...((data.allocations || []) as Row[]).map((a) =>
      Number(String(a.month || "").slice(0, 4)),
    ),
  ].filter((y) => Number.isInteger(y) && y >= 2000 && y <= 2200);
  const minPickerYear = Math.min(...dataYears);
  const maxPickerYear = Math.max(...dataYears);
  const yearOptions = Array.from(
    { length: maxPickerYear - minPickerYear + 1 },
    (_, i) => minPickerYear + i,
  );
  const prevMonth = shiftMonth(month, -1);
  const prevByCat = new Map<string, number>();
  for (const a of (data.allocations || []) as Row[]) {
    if (String(a.month).startsWith(prevMonth)) {
      prevByCat.set(
        a.category_id,
        (prevByCat.get(a.category_id) || 0) + Number(a.amount || 0),
      );
    }
  }
  const copyablePrev = activeCategories
    .map((c) => ({
      id: c.id,
      prevAmount: prevByCat.get(c.id) || 0,
      curAssigned: b.categories.find((bc) => bc.id === c.id)?.assigned ?? 0,
    }))
    .filter((x) => x.prevAmount > 0 && x.curAssigned === 0);
  const copyablePrevCount = copyablePrev.length;
  const copyablePrevTotal = copyablePrev.reduce((s, x) => s + x.prevAmount, 0);

  const totalAnnualTarget = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.target || 0),
    0,
  );
  const totalMonthlyTarget = activeBudgetCategories.reduce(
    (s, c) => s + Math.round(Number(c.target || 0) / 12),
    0,
  );
  const totalActiveAssigned = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.assigned || 0),
    0,
  );
  const totalActivePlanned = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.planned || 0),
    0,
  );
  const totalActiveSpent = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.spent || 0),
    0,
  );
  const totalActiveActual = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.actual || 0),
    0,
  );
  const totalActiveAvailable = activeBudgetCategories.reduce(
    (s, c) => s + Number(c.available || 0),
    0,
  );

  const reorderEnvelope = (idx: number, delta: -1 | 1) => {
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= activeBudgetCategories.length) return;
    const ids = activeBudgetCategories.map((c) => c.id);
    const [moved] = ids.splice(idx, 1);
    ids.splice(nextIdx, 0, moved);
    run(async () => {
      await api("/categories/reorder", { ids });
      await refresh();
    });
  };

  return (
    <div className="app">
      <aside inert={!!modal}>
        <a className="brand" href="/">
          <span className="brand-mark">b</span>
          <span>Budgey</span>
        </a>
        <nav>
          {(
            [
              "Home",
              "Budget",
              "Activity",
              "Accounts",
              "Savings",
              "Books",
            ] as const
          ).map((name) => (
            <button
              aria-current={tab === name ? "page" : undefined}
              className={tab === name ? "active" : ""}
              key={name}
              onClick={() => {
                setTab(name);
                setReordering(false);
                setNotice("");
              }}
            >
              <NavIcon name={name} />
              <span>{name}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div>
            <strong>{data.household.name}</strong>
            <small>{currency}</small>
          </div>
          <div className="row-actions" style={{ gap: 4 }}>
            {themeButton}
            {data.authMode === "password" && (
              <button
                className="btn-ghost btn-sm"
                onClick={() =>
                  fetch("/api/auth/logout", { method: "POST" }).then(() => {
                    setAuthRequired(true);
                    setData(null);
                  })
                }
              >
                Lock
              </button>
            )}
          </div>
        </div>
      </aside>

      <main inert={!!modal}>
        <div className="workspace">
          <div className="mobile-bar">
            <a className="brand" href="/" style={{ padding: 0 }}>
              <span className="brand-mark">b</span>
              <span>Budgey</span>
            </a>
            <div className="row-actions" style={{ gap: 6 }}>
              {themeButton}
              {data.authMode === "password" && (
                <button
                  className="btn-ghost btn-sm"
                  onClick={() =>
                    fetch("/api/auth/logout", { method: "POST" }).then(() => {
                      setAuthRequired(true);
                      setData(null);
                    })
                  }
                >
                  Lock
                </button>
              )}
            </div>
          </div>
          {data.household.demo && (
            <div className="alert warn">Demo mode · Fictional records</div>
          )}
          {!online && (
            <div className="alert warn" role="status">
              Offline · Reconnect to save changes
            </div>
          )}
          {error && (
            <div className="alert err" role="alert">
              <span>{error}</span>
              <button className="btn-text" onClick={() => setError("")}>
                Dismiss
              </button>
            </div>
          )}
          {notice && (
            <div className="alert ok" role="status">
              <span>{notice}</span>
              <button className="btn-text" onClick={() => setNotice("")}>
                Dismiss
              </button>
            </div>
          )}

          {tab === "Home" && (
            <HomeView
              data={data}
              currentMonth={currentMonth}
              budget={calculate(data as any, currentMonth)}
              activeAccounts={activeAccounts}
              activeCategories={activeCategories}
              bankAndCashTotal={bankAndCashTotal}
              creditDebtTotal={creditDebtTotal}
              netAccountsTotal={netAccountsTotal}
              unpaidInMonth={unpaidInMonth}
              activeTx={activeTx}
              quickAmount={quickAmount}
              setQuickAmount={setQuickAmount}
              quickPayee={quickPayee}
              setQuickPayee={setQuickPayee}
              effectiveQuickCategory={effectiveQuickCategory}
              setQuickCategory={setQuickCategory}
              effectiveQuickAccount={effectiveQuickAccount}
              setQuickAccount={setQuickAccount}
              busy={busy}
              online={online}
              fmt={fmt}
              onQuickAdd={(e) => {
                e.preventDefault();
                run(async () => {
                  const amount = toMinor(quickAmount);
                  await api("/transactions", {
                    kind: "expense",
                    date: currentDate,
                    payee: quickPayee.trim(),
                    memo: "",
                    amount,
                    account_id: effectiveQuickAccount,
                    splits: [{ category_id: effectiveQuickCategory, amount }],
                  });
                  setQuickAmount("");
                  setQuickPayee("");
                  setNotice("Expense added.");
                  await refresh();
                });
              }}
              onOpen={(name, row = null) => open(name, row)}
              onNavigate={(nextTab) => {
                setTab(nextTab);
                if (nextTab === "Activity") setActivitySub("list");
                setNotice("");
              }}
              renderRecentTable={(rows) => (
                <ActivityTable
                  rows={rows}
                  fmt={fmt}
                  onVoid={(r) => open("void", r)}
                />
              )}
            />
          )}

          {tab === "Budget" && (
            <>
              <div className="topbar">
                <div className="topbar-left">
                  <h1>Budget</h1>
                  <div className="seg">
                    <button
                      className={!annual ? "active" : ""}
                      onClick={() => setAnnual(false)}
                    >
                      Monthly
                    </button>
                    <button
                      className={annual ? "active" : ""}
                      onClick={() => setAnnual(true)}
                    >
                      Annual
                    </button>
                  </div>
                  <div className="period-picker">
                    <button
                      type="button"
                      aria-label={annual ? "Previous year" : "Previous month"}
                      onClick={() =>
                        setMonth(shiftMonth(month, annual ? -12 : -1))
                      }
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M15 18l-6-6 6-6" />
                      </svg>
                    </button>
                    <div className="period-picker-fields">
                      {!annual && (
                        <select
                          aria-label="Budget month"
                          value={String(mNum).padStart(2, "0")}
                          onChange={(e) =>
                            setMonth(`${year}-${e.target.value}`)
                          }
                        >
                          {MONTH_OPTIONS.map((label, idx) => {
                            const val = String(idx + 1).padStart(2, "0");
                            return (
                              <option key={val} value={val}>
                                {label}
                              </option>
                            );
                          })}
                        </select>
                      )}
                      <select
                        aria-label="Budget year"
                        value={String(year)}
                        onChange={(e) =>
                          setMonth(
                            `${e.target.value}-${String(mNum).padStart(2, "0")}`,
                          )
                        }
                      >
                        {yearOptions.map((y) => (
                          <option key={y} value={String(y)}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </div>
                    <button
                      type="button"
                      aria-label={annual ? "Next year" : "Next month"}
                      onClick={() =>
                        setMonth(shiftMonth(month, annual ? 12 : 1))
                      }
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M9 18l6-6-6-6" />
                      </svg>
                    </button>
                  </div>
                  {(annual ? year !== currentYear : month !== currentMonth) && (
                    <button
                      type="button"
                      className="btn-text btn-sm"
                      onClick={() => setMonth(currentMonth)}
                    >
                      {annual ? "This year" : "Today"}
                    </button>
                  )}
                </div>
                <button
                  disabled={busy || !online}
                  onClick={() => open("transaction")}
                >
                  + Add transaction
                </button>
              </div>

              <section className="metrics">
                <article className="metric">
                  <div className="metric-head">
                    <span className="metric-label">Unassigned</span>
                    <button
                      className="btn-ghost btn-sm"
                      onClick={() => open("allocation")}
                      disabled={!activeCategories.length}
                    >
                      Assign
                    </button>
                  </div>
                  <strong
                    className={`metric-val ${b.unassigned < 0 ? "bad-text" : ""}`}
                  >
                    {fmt(b.unassigned)}
                  </strong>
                </article>
                <article className="metric">
                  <span className="metric-label">
                    {annual ? `Spent (${year})` : "Spent"}
                  </span>
                  <strong className="metric-val">
                    {fmt(
                      annual
                        ? b.categories.reduce((n, c) => n + c.actual, 0)
                        : b.spent,
                    )}
                  </strong>
                  <span className="metric-sub">
                    Assigned{" "}
                    {fmt(
                      annual
                        ? b.categories.reduce((n, c) => n + c.planned, 0)
                        : b.assigned,
                    )}
                  </span>
                </article>
                <article className="metric">
                  <span className="metric-label">Available</span>
                  <strong
                    className={`metric-val ${b.available < 0 ? "bad-text" : ""}`}
                  >
                    {fmt(b.available)}
                  </strong>
                  <span className="metric-sub">
                    {activeBudgetCategories.length} envelopes
                  </span>
                </article>
              </section>

              <section className="card">
                <div className="card-head">
                  <div>
                    <h2>Envelopes</h2>
                    {totalAnnualTarget > 0 && (
                      <span className="hint">
                        Planned{" "}
                        {fmt(annual ? totalAnnualTarget : totalMonthlyTarget)}
                        {annual ? "/yr" : "/mo"}
                        {!annual ? ` (${fmt(totalAnnualTarget)}/yr)` : ""}
                      </span>
                    )}
                  </div>
                  <div className="row-actions">
                    {!annual && copyablePrevCount > 0 && !reordering && (
                      <button
                        className="btn-ghost btn-sm"
                        disabled={busy || !online}
                        title={`Copy ${fmt(copyablePrevTotal)} across ${copyablePrevCount} envelope(s) from ${prevMonth}`}
                        onClick={() =>
                          run(async () => {
                            const res = await api(
                              "/allocations/copy-previous",
                              { month: `${month}-01` },
                            );
                            setNotice(
                              `Copied ${res.copied} envelope(s) (${fmt(res.total)}) from ${prevMonth}.`,
                            );
                            await refresh();
                          })
                        }
                      >
                        Copy last month
                      </button>
                    )}
                    {activeCategories.length >= 2 && !reordering && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => open("move")}
                      >
                        Move
                      </button>
                    )}
                    {activeBudgetCategories.length >= 2 && (
                      <button
                        type="button"
                        className={reordering ? "btn-sm" : "btn-ghost btn-sm"}
                        onClick={() => setReordering((v) => !v)}
                      >
                        {reordering ? "Done" : "Reorder"}
                      </button>
                    )}
                    {!reordering && (
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() => open("category")}
                      >
                        + Envelope
                      </button>
                    )}
                  </div>
                </div>

                {!activeBudgetCategories.length ? (
                  <div className="empty">
                    <h3>No envelopes yet</h3>
                    <p>Create your first category to start assigning funds.</p>
                    <button
                      className="btn-ghost"
                      onClick={() => open("category")}
                    >
                      Create an envelope
                    </button>
                  </div>
                ) : (
                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Envelope</th>
                          <th className="num">
                            {annual ? "Planned" : "Assigned"}
                          </th>
                          <th className="num">Spent</th>
                          <th className="num">Available</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {activeBudgetCategories.map((c, idx) => (
                          <tr key={c.id}>
                            <td>
                              <span className="cell-main">{c.name}</span>
                              <span className="cell-sub">
                                {c.rollover ? "Rollover" : "Resets"}
                                {c.target > 0
                                  ? ` · ${fmt(Math.round(c.target / 12))}/mo (${fmt(c.target)}/yr)`
                                  : ""}
                              </span>
                            </td>
                            <td className="num">
                              <button
                                className="btn-ghost btn-sm"
                                onClick={() =>
                                  open(annual ? "target" : "allocation", c)
                                }
                              >
                                {fmt(annual ? c.planned : c.assigned)}
                              </button>
                            </td>
                            <td className="num">
                              {fmt(annual ? c.actual : c.spent)}
                              {c.target > 0 && (
                                <div className="progress">
                                  <i
                                    style={{
                                      width:
                                        Math.min(
                                          100,
                                          Math.max(
                                            0,
                                            (c.actual / c.target) * 100,
                                          ),
                                        ) + "%",
                                    }}
                                  />
                                </div>
                              )}
                            </td>
                            <td className="num">
                              <span
                                className={`pill ${c.available < 0 ? "bad" : "ok"}`}
                              >
                                {fmt(c.available)}
                              </span>
                            </td>
                            <td className="num">
                              {reordering ? (
                                <span
                                  className="row-actions"
                                  style={{ justifyContent: "flex-end", gap: 4 }}
                                >
                                  <button
                                    type="button"
                                    className="btn-ghost icon-btn"
                                    aria-label={"Move " + c.name + " up"}
                                    disabled={busy || !online || idx === 0}
                                    onClick={() => reorderEnvelope(idx, -1)}
                                  >
                                    ↑
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-ghost icon-btn"
                                    aria-label={"Move " + c.name + " down"}
                                    disabled={
                                      busy ||
                                      !online ||
                                      idx === activeBudgetCategories.length - 1
                                    }
                                    onClick={() => reorderEnvelope(idx, 1)}
                                  >
                                    ↓
                                  </button>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  aria-label={"Actions for " + c.name}
                                  aria-haspopup="menu"
                                  aria-expanded={
                                    menu?.entity === "categories" &&
                                    menu?.row.id === c.id
                                  }
                                  className="btn-text btn-sm"
                                  onClick={(e) => openMenu(e, "categories", c)}
                                >
                                  •••
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr>
                          <th>
                            Total
                            {totalAnnualTarget > 0
                              ? ` · Target ${fmt(annual ? totalAnnualTarget : totalMonthlyTarget)}${annual ? "/yr" : "/mo"}`
                              : ""}
                          </th>
                          <th className="num">
                            {fmt(
                              annual ? totalActivePlanned : totalActiveAssigned,
                            )}
                          </th>
                          <th className="num">
                            {fmt(annual ? totalActiveActual : totalActiveSpent)}
                          </th>
                          <th className="num">{fmt(totalActiveAvailable)}</th>
                          <th />
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}

                {archivedBudgetCategories.length > 0 && (
                  <details className="archived-foot">
                    <summary>
                      Archived envelopes ({archivedBudgetCategories.length})
                    </summary>
                    {archivedBudgetCategories.map((c) => (
                      <div className="list-row" key={c.id}>
                        <div>
                          <span className="cell-main">{c.name}</span>
                          <span className="cell-sub">
                            {c.rollover ? "Rollover" : "Resets"}
                          </span>
                        </div>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            disabled={busy || !online}
                            onClick={() =>
                              save("/categories/" + c.id + "/settings", {
                                name: c.name,
                                archived: false,
                              })
                            }
                          >
                            Restore
                          </button>
                          {c.can_delete && (
                            <button
                              type="button"
                              className="btn-text btn-sm bad-text"
                              disabled={busy || !online}
                              onClick={() =>
                                save("/categories/" + c.id + "/delete", {})
                              }
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </details>
                )}
              </section>
            </>
          )}

          {tab === "Activity" && (
            <>
              <div className="topbar">
                <div className="topbar-left">
                  <h1>Activity</h1>
                  <div className="seg">
                    <button
                      className={activitySub === "list" ? "active" : ""}
                      onClick={() => setActivitySub("list")}
                    >
                      Transactions
                    </button>
                    <button
                      className={activitySub === "import" ? "active" : ""}
                      onClick={() => setActivitySub("import")}
                    >
                      Import
                    </button>
                  </div>
                </div>
                <div className="row-actions">
                  {activitySub === "list" && (
                    <a
                      className="btn btn-ghost"
                      href="/api/export/transactions"
                    >
                      Export CSV
                    </a>
                  )}
                  <button
                    disabled={busy || !online}
                    onClick={() => open("transaction")}
                  >
                    + Add transaction
                  </button>
                </div>
              </div>

              {activitySub === "list" ? (
                <section className="card">
                  <div className="filter-row">
                    <input
                      type="search"
                      placeholder="Search…"
                      value={filterQuery}
                      onChange={(e) => setFilterQuery(e.target.value)}
                    />
                    <select
                      aria-label="Filter by account"
                      value={filterAccount}
                      onChange={(e) => setFilterAccount(e.target.value)}
                    >
                      <option value="">All accounts</option>
                      {data.accounts.map((a: Row) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter by type"
                      value={filterKind}
                      onChange={(e) => setFilterKind(e.target.value)}
                    >
                      <option value="">All types</option>
                      <option value="expense">Expense</option>
                      <option value="income">Income</option>
                      <option value="refund">Refund</option>
                      <option value="transfer">Transfer</option>
                    </select>
                    <select
                      aria-label="Filter by envelope"
                      value={filterCategory}
                      onChange={(e) => setFilterCategory(e.target.value)}
                    >
                      <option value="">All envelopes</option>
                      {data.categories.map((c: Row) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    {(filterAccount ||
                      filterKind ||
                      filterCategory ||
                      filterQuery) && (
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => {
                          setFilterAccount("");
                          setFilterKind("");
                          setFilterCategory("");
                          setFilterQuery("");
                        }}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <ActivityTable
                    rows={filteredTransactions}
                    fmt={fmt}
                    onVoid={(r) => open("void", r)}
                  />
                </section>
              ) : (
                <Imports
                  data={data}
                  api={api}
                  refresh={refresh}
                  fmt={fmt}
                  busy={busy}
                  online={online}
                  setError={setError}
                  setNotice={setNotice}
                />
              )}
            </>
          )}

          {tab === "Accounts" && (
            <>
              <div className="topbar">
                <h1>Accounts</h1>
                <div className="row-actions">
                  {activeAccounts.length >= 2 && (
                    <button
                      className="btn-ghost"
                      onClick={() =>
                        open("transaction", null, { kind: "transfer" })
                      }
                    >
                      Transfer
                    </button>
                  )}
                  <button onClick={() => open("account")}>+ Account</button>
                </div>
              </div>

              <section className="metrics">
                <article className="metric">
                  <span className="metric-label">Cash & Bank</span>
                  <strong className="metric-val">
                    {fmt(bankAndCashTotal)}
                  </strong>
                  <span className="metric-sub">
                    Physical cash {fmt(physicalCashTotal)}
                  </span>
                </article>
                <article className="metric">
                  <span className="metric-label">Credit Debt</span>
                  <strong
                    className={`metric-val ${creditDebtTotal > 0 ? "bad-text" : ""}`}
                  >
                    {fmt(creditDebtTotal)}
                  </strong>
                  <span className="metric-sub">
                    Net {fmt(netAccountsTotal)}
                  </span>
                </article>
                <article className="metric">
                  <span className="metric-label">Installments Owed</span>
                  <strong
                    className={`metric-val ${totalInstallmentsOwed > 0 ? "warn-text" : ""}`}
                  >
                    {fmt(totalInstallmentsOwed)}
                  </strong>
                  <span className="metric-sub">
                    {
                      installmentPlans.filter((p) => p.remaining_amount > 0)
                        .length
                    }{" "}
                    active plan(s)
                  </span>
                </article>
              </section>

              {activeAccounts.length ? (
                <div className="card-grid">
                  {activeAccounts.map((a: Row) => (
                    <article className="acc-card" key={a.id}>
                      <div className="acc-card-top">
                        <span className="pill">{a.type}</span>
                        <button
                          type="button"
                          aria-label={"Actions for " + a.name}
                          aria-haspopup="menu"
                          aria-expanded={
                            menu?.entity === "accounts" && menu?.row.id === a.id
                          }
                          className="btn-text btn-sm"
                          onClick={(e) => openMenu(e, "accounts", a)}
                        >
                          •••
                        </button>
                      </div>
                      <h3>{a.name}</h3>
                      <div
                        className={`acc-bal ${a.balance < 0 ? "bad-text" : ""}`}
                      >
                        {fmt(a.balance)}
                      </div>
                      <div className="acc-foot">
                        {a.type === "cash" && (
                          <button
                            className="btn-ghost btn-sm"
                            onClick={() => open("count-cash", a)}
                          >
                            Count cash
                          </button>
                        )}
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => open("reconcile", a)}
                        >
                          Reconcile
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="card">
                  <div className="empty">
                    <h3>No accounts yet</h3>
                    <p>Add checking, savings, cash, or credit accounts.</p>
                    <button onClick={() => open("account")}>
                      + Add account
                    </button>
                  </div>
                </div>
              )}

              {archivedAccounts.length > 0 && (
                <details className="collapse-box">
                  <summary>
                    Archived accounts ({archivedAccounts.length})
                  </summary>
                  {archivedAccounts.map((a) => (
                    <div className="list-row" key={a.id}>
                      <div>
                        <span className="cell-main">{a.name}</span>
                        <span className="cell-sub">
                          {a.type} · {fmt(a.balance)}
                        </span>
                      </div>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn-ghost btn-sm"
                          disabled={busy || !online}
                          onClick={() =>
                            save("/accounts/" + a.id + "/settings", {
                              name: a.name,
                              archived: false,
                            })
                          }
                        >
                          Restore
                        </button>
                        {a.can_delete && (
                          <button
                            type="button"
                            className="btn-text btn-sm bad-text"
                            disabled={busy || !online}
                            onClick={() =>
                              save("/accounts/" + a.id + "/delete", {})
                            }
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </details>
              )}

              <section className="card">
                <div className="card-head">
                  <h2>Installments</h2>
                  <button
                    className="btn-ghost btn-sm"
                    disabled={
                      !activeAccounts.length || !activeCategories.length
                    }
                    onClick={() => open("installment")}
                  >
                    + Plan
                  </button>
                </div>
                {installmentPlans.length > 0 ? (
                  installmentPlans.map((p) => (
                    <div className="list-row" key={p.id}>
                      <div>
                        <span className="cell-main">
                          {p.name}{" "}
                          {p.provider && (
                            <span className="pill">{p.provider}</span>
                          )}
                        </span>
                        <span className="cell-sub">
                          {p.paid_count}/{p.installment_count} paid ·{" "}
                          {p.category_name} · {p.account_name}
                          {p.next_payment
                            ? ` · Next ${p.next_payment.due_date} (${fmt(p.next_payment.amount)})`
                            : " · Completed"}
                        </span>
                      </div>
                      <div className="row-actions">
                        <strong
                          className={
                            p.remaining_amount > 0 ? "warn-text" : "ok-text"
                          }
                        >
                          {fmt(p.remaining_amount)} left
                        </strong>
                        {p.next_payment && (
                          <button
                            className="btn-sm"
                            disabled={busy || !online}
                            onClick={() =>
                              run(async () => {
                                await api(
                                  `/installments/payments/${p.next_payment.id}/pay`,
                                  {},
                                );
                                setNotice(
                                  `Paid installment #${p.next_payment.installment_number}.`,
                                );
                                await refresh();
                              })
                            }
                          >
                            Pay #{p.next_payment.installment_number}
                          </button>
                        )}
                        <button
                          className="btn-text btn-sm"
                          onClick={() =>
                            run(async () => {
                              await api(`/installments/${p.id}/archive`, {
                                archived: true,
                              });
                              await refresh();
                            })
                          }
                        >
                          Archive
                        </button>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="card-body">
                    <p className="hint">
                      Track Pay-in-3 or monthly split purchases here so each
                      installment hits its month&apos;s budget while total owed
                      stays visible.
                    </p>
                  </div>
                )}
              </section>

              {data.reconciliations.length > 0 && (
                <details className="collapse-box">
                  <summary>
                    Reconciliation history ({data.reconciliations.length})
                  </summary>
                  {data.reconciliations.map((r: Row) => (
                    <div className="list-row" key={r.id}>
                      <div>
                        <span className="cell-main">
                          {
                            data.accounts.find(
                              (a: Row) => a.id === r.account_id,
                            )?.name
                          }
                        </span>
                        <span className="cell-sub">
                          {r.date} · Statement {fmt(r.statement)}
                        </span>
                      </div>
                      <span className={`pill ${r.difference ? "warn" : "ok"}`}>
                        {r.difference
                          ? fmt(r.difference) + " diff"
                          : "Balanced"}
                      </span>
                    </div>
                  ))}
                </details>
              )}
            </>
          )}

          {tab === "Savings" && (
            <>
              <div className="topbar">
                <h1>Savings & Projections</h1>
              </div>
              <Projections
                data={data}
                today={currentDate}
                api={api}
                online={online}
                fmt={fmt}
              />
            </>
          )}

          {tab === "Books" && (
            <>
              <div className="topbar">
                <div className="topbar-left">
                  <h1>Books</h1>
                  <div className="seg">
                    {(
                      [
                        ["pnl", "P&L"],
                        ["balance", "Balance sheet"],
                        ["investments", "Investments"],
                        ["ledger", "Ledger"],
                        ["backup", "Backup & Audit"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        className={booksSub === id ? "active" : ""}
                        onClick={() => setBooksSub(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {booksSub === "pnl" && (
                <Accounting
                  data={data}
                  today={currentDate}
                  fmt={fmt}
                  mode="pnl"
                />
              )}
              {booksSub === "ledger" && (
                <Accounting
                  data={data}
                  today={currentDate}
                  fmt={fmt}
                  mode="ledger"
                />
              )}
              {booksSub === "balance" && (
                <Wealth
                  tab="Balance sheet"
                  today={currentDate}
                  currency={currency}
                  api={api}
                  online={online}
                />
              )}
              {booksSub === "investments" && (
                <Wealth
                  tab="Investments"
                  today={currentDate}
                  currency={currency}
                  api={api}
                  online={online}
                  accounts={data.accounts || []}
                  categories={data.categories || []}
                  onBudgetChange={refresh}
                />
              )}
              {booksSub === "backup" && (
                <>
                  <section className="card">
                    <div className="card-head">
                      <h2>Exports & SQLite Backup</h2>
                    </div>
                    <div className="card-body">
                      <div className="row-actions">
                        <a className="btn" href="/api/backup/sqlite">
                          Download SQLite Backup
                        </a>
                        <a
                          className="btn btn-ghost"
                          href="/api/export/transactions"
                        >
                          Transactions CSV
                        </a>
                        <a className="btn btn-ghost" href="/api/export/budget">
                          Budget CSV
                        </a>
                        <a className="btn btn-ghost" href="/api/export/journal">
                          Journal CSV
                        </a>
                        <a
                          className="btn btn-ghost"
                          href="/api/export/trial-balance"
                        >
                          Trial Balance CSV
                        </a>
                      </div>
                    </div>
                  </section>

                  <section className="card">
                    <div className="card-head">
                      <h2>Audit Log</h2>
                      <button
                        className="btn-ghost btn-sm"
                        onClick={() =>
                          run(async () => setAuditRows(await api("/audit")))
                        }
                      >
                        Load recent
                      </button>
                    </div>
                    {auditRows.length > 0 ? (
                      auditRows.map((r) => (
                        <div className="list-row" key={r.id}>
                          <div>
                            <span className="cell-main">{r.action}</span>
                            <span className="cell-sub">{r.entity}</span>
                          </div>
                          <span className="cell-sub">
                            {new Date(r.created_at).toLocaleString()} ·{" "}
                            {r.actor}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="card-body">
                        <p className="hint">
                          Click Load recent to inspect material changes.
                        </p>
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}
        </div>
      </main>

      {modal && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal("");
          }}
        >
          <section
            className="modal"
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="dialog-title"
          >
            <div className="modal-head">
              <h2 id="dialog-title">
                {
                  {
                    transaction: "Add transaction",
                    account: "Add account",
                    category: "New envelope",
                    target: "Annual target",
                    allocation: "Assign funds",
                    move: "Move funds",
                    reconcile: "Reconcile account",
                    "count-cash": "Count cash",
                    installment: "New installment plan",
                    void: "Void transaction",
                    settings:
                      selected?.entity === "categories"
                        ? "Edit envelope"
                        : "Edit account",
                  }[modal]
                }
              </h2>
              <button
                className="close"
                aria-label="Close dialog"
                onClick={() => setModal("")}
              >
                ×
              </button>
            </div>

            {error && (
              <div className="alert err" role="alert">
                {error}
              </div>
            )}

            {modal === "settings" &&
              (selected!.entity === "categories" ? (
                (() => {
                  const raw = catTargetInput.trim();
                  const parsed =
                    raw && /^\d+(\.\d{1,2})?$/.test(raw) ? toMinor(raw) : 0;
                  const annualVal =
                    parsed > 0
                      ? catCadence === "yearly"
                        ? parsed
                        : parsed * 12
                      : 0;
                  return (
                    <form
                      onSubmit={submit((f) => {
                        const targetInput = catTargetInput.trim();
                        const minorVal = targetInput ? toMinor(targetInput) : 0;
                        const annualTarget =
                          minorVal > 0
                            ? catCadence === "yearly"
                              ? minorVal
                              : minorVal * 12
                            : 0;
                        save("/categories/" + selected!.id + "/settings", {
                          name: f.get("name"),
                          archived: Boolean(selected!.archived),
                          rollover: catCadence === "yearly",
                          annual_target: annualTarget,
                          target_year: year,
                        });
                      })}
                    >
                      <div className="seg">
                        <button
                          type="button"
                          className={catCadence === "monthly" ? "active" : ""}
                          onClick={() => setCatCadence("monthly")}
                        >
                          Monthly
                        </button>
                        <button
                          type="button"
                          className={catCadence === "yearly" ? "active" : ""}
                          onClick={() => setCatCadence("yearly")}
                        >
                          Yearly / Sinking fund
                        </button>
                      </div>
                      {field("Name", "name", "text", selected!.name)}
                      <label>
                        <span
                          className="row-actions"
                          style={{ justifyContent: "space-between" }}
                        >
                          <span>
                            {catCadence === "yearly"
                              ? `Yearly target (${year}) (optional)`
                              : "Monthly target (optional)"}
                          </span>
                          {catTargetInput.trim() !== "" && (
                            <button
                              type="button"
                              className="btn-text btn-sm"
                              style={{ padding: "0 4px" }}
                              onClick={() => setCatTargetInput("")}
                            >
                              Clear target
                            </button>
                          )}
                        </span>
                        <input
                          name="target"
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="None (no target)"
                          value={catTargetInput}
                          onChange={(e) => setCatTargetInput(e.target.value)}
                        />
                      </label>
                      {parsed > 0 ? (
                        <p className="hint">
                          {catCadence === "yearly"
                            ? `1/12th monthly share: ${fmt(Math.round(parsed / 12))}/mo (${fmt(annualVal)}/yr, rolls over each month).`
                            : `Annual total: ${fmt(annualVal)}/yr (${fmt(parsed)}/mo, resets each month).`}
                        </p>
                      ) : (
                        <p className="hint">
                          No target set —{" "}
                          {catCadence === "yearly"
                            ? "balance carries forward each month."
                            : "unspent funds return to Unassigned each month."}
                        </p>
                      )}
                      <button disabled={busy || !online}>Save</button>
                    </form>
                  );
                })()
              ) : (
                <form
                  onSubmit={submit((f) =>
                    save("/accounts/" + selected!.id + "/settings", {
                      name: f.get("name"),
                      archived: Boolean(selected!.archived),
                    }),
                  )}
                >
                  {field("Name", "name", "text", selected!.name)}
                  <button disabled={busy || !online}>Save</button>
                </form>
              ))}

            {modal === "account" && (
              <form
                onSubmit={submit((f) =>
                  save("/accounts", {
                    name: f.get("name"),
                    type: f.get("type"),
                    opening_date: f.get("opening_date"),
                    opening_balance: toMinor(f.get("opening_balance")),
                  }),
                )}
              >
                {field("Name", "name")}
                <label>
                  Type
                  <select name="type">
                    <option value="checking">Checking</option>
                    <option value="savings">Savings</option>
                    <option value="cash">Cash</option>
                    <option value="credit">Credit card</option>
                  </select>
                </label>
                <div className="form-grid">
                  {field("Opening date", "opening_date", "date", currentDate)}
                  {field("Opening balance", "opening_balance", "number", "0")}
                </div>
                <button disabled={busy || !online}>Add account</button>
              </form>
            )}

            {modal === "category" &&
              (() => {
                const raw = catTargetInput.trim();
                const parsed =
                  raw && /^\d+(\.\d{1,2})?$/.test(raw) ? toMinor(raw) : 0;
                const annualTarget =
                  parsed > 0
                    ? catCadence === "yearly"
                      ? parsed
                      : parsed * 12
                    : 0;
                const monthlyShare =
                  parsed > 0
                    ? catCadence === "yearly"
                      ? Math.round(parsed / 12)
                      : parsed
                    : 0;
                return (
                  <form
                    onSubmit={submit((f) => {
                      const targetInput = catTargetInput.trim();
                      const minorVal = targetInput ? toMinor(targetInput) : 0;
                      const annualVal =
                        minorVal > 0
                          ? catCadence === "yearly"
                            ? minorVal
                            : minorVal * 12
                          : 0;
                      const monthlyVal =
                        minorVal > 0
                          ? catCadence === "yearly"
                            ? Math.round(minorVal / 12)
                            : minorVal
                          : 0;
                      save("/categories", {
                        name: f.get("name"),
                        rollover: catCadence === "yearly",
                        ...(annualVal > 0
                          ? { annual_target: annualVal, target_year: year }
                          : {}),
                        ...(f.get("assign_now") === "on" && monthlyVal > 0
                          ? {
                              initial_allocation: monthlyVal,
                              initial_month: month + "-01",
                            }
                          : {}),
                      });
                    })}
                  >
                    <div className="seg">
                      <button
                        type="button"
                        className={catCadence === "monthly" ? "active" : ""}
                        onClick={() => setCatCadence("monthly")}
                      >
                        Monthly
                      </button>
                      <button
                        type="button"
                        className={catCadence === "yearly" ? "active" : ""}
                        onClick={() => setCatCadence("yearly")}
                      >
                        Yearly / Sinking fund
                      </button>
                    </div>
                    <label>
                      Envelope name
                      <input
                        name="name"
                        type="text"
                        placeholder={
                          catCadence === "yearly"
                            ? "e.g. Car insurance, Travel"
                            : "e.g. Groceries, Dining"
                        }
                        required
                      />
                    </label>
                    <label>
                      {catCadence === "yearly"
                        ? "Yearly bill / target (optional)"
                        : "Monthly target (optional)"}
                      <input
                        name="target"
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="0.00"
                        value={catTargetInput}
                        onChange={(e) => setCatTargetInput(e.target.value)}
                      />
                    </label>
                    {monthlyShare > 0 ? (
                      <>
                        <p className="hint">
                          {catCadence === "yearly"
                            ? `Set aside ${fmt(monthlyShare)}/mo to reach ${fmt(annualTarget)}/yr (carries forward each month).`
                            : `Annual target: ${fmt(annualTarget)}/yr (resets each month).`}
                        </p>
                        <label className="checkbox">
                          <input type="checkbox" name="assign_now" />
                          Assign {fmt(monthlyShare)} for {month} now
                        </label>
                      </>
                    ) : (
                      <p className="hint">
                        {catCadence === "yearly"
                          ? "Carries unspent funds forward each month — ideal for annual bills and savings goals."
                          : "Unspent funds return to Unassigned at the end of each month."}
                      </p>
                    )}
                    <button disabled={busy || !online}>Create envelope</button>
                  </form>
                );
              })()}

            {modal === "target" && (
              <form
                onSubmit={submit((f) =>
                  save("/targets", {
                    category_id: selected?.id || f.get("category_id"),
                    year,
                    amount: toMinor(f.get("amount")),
                  }),
                )}
              >
                {selected ? (
                  <p className="hint">
                    {selected.name} · {year}
                  </p>
                ) : (
                  categorySelect()
                )}
                {field(
                  "Annual target",
                  "amount",
                  "number",
                  ((selected?.target || 0) / 100).toFixed(2),
                )}
                <div className="row-actions">
                  <button disabled={busy || !online}>Save target</button>
                  {selected && (
                    <button
                      type="button"
                      className="btn-ghost"
                      onClick={() =>
                        open("settings", { ...selected, entity: "categories" })
                      }
                    >
                      Edit / archive
                    </button>
                  )}
                </div>
              </form>
            )}

            {modal === "allocation" && (
              <form
                onSubmit={submit((f) =>
                  save("/allocations", {
                    category_id: selected?.id || f.get("category_id"),
                    month: f.get("month") + "-01",
                    amount: toMinor(allocAmount),
                  }),
                )}
              >
                {selected ? (
                  <p className="hint">{selected.name}</p>
                ) : (
                  categorySelect()
                )}
                <div className="form-grid">
                  {field("Month", "month", "month", month)}
                  <label>
                    Amount (+/-)
                    <input
                      name="amount"
                      type="number"
                      step="0.01"
                      value={allocAmount}
                      onChange={(e) => setAllocAmount(e.target.value)}
                      required
                    />
                  </label>
                </div>
                <div
                  className="row-actions"
                  style={{ justifyContent: "space-between" }}
                >
                  <p className="hint">
                    {fmt(b.unassigned)} available to assign.
                  </p>
                  {selected && selected.target > 0 && (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        setAllocAmount(
                          (Math.round(selected.target / 12) / 100).toFixed(2),
                        )
                      }
                    >
                      Use 1/12th ({fmt(Math.round(selected.target / 12))})
                    </button>
                  )}
                </div>
                <button disabled={busy || !online}>Assign</button>
              </form>
            )}

            {modal === "move" && (
              <form
                onSubmit={submit((f) =>
                  save("/allocations/move", {
                    from_category_id: f.get("from_category_id"),
                    to_category_id: f.get("to_category_id"),
                    month: f.get("month") + "-01",
                    amount: toMinor(f.get("amount")),
                  }),
                )}
              >
                <div className="form-grid">
                  {categorySelect(
                    "from_category_id",
                    "From",
                    selected?.id || "",
                  )}
                  {categorySelect("to_category_id", "To")}
                  {field("Month", "month", "month", month)}
                  {field("Amount", "amount", "number")}
                </div>
                <button disabled={busy || !online}>Move funds</button>
              </form>
            )}

            {modal === "transaction" && (
              <form
                onSubmit={submit((f) => {
                  const amount = toMinor(f.get("amount"));
                  let splits: { category_id: string; amount: number }[] = [];
                  if (["expense", "refund"].includes(kind)) {
                    const extras = extraSplits
                      .filter((s) => s.category_id && Number(s.amount || 0) > 0)
                      .map((s) => ({
                        category_id: s.category_id,
                        amount: toMinor(s.amount),
                      }));
                    const extraTotal = extras.reduce((s, x) => s + x.amount, 0);
                    splits = [
                      {
                        category_id: String(f.get("category_id")),
                        amount: amount - extraTotal,
                      },
                      ...extras,
                    ];
                  }
                  save("/transactions", {
                    kind,
                    date: f.get("date"),
                    payee: f.get("payee"),
                    memo: f.get("memo") || "",
                    amount,
                    account_id: f.get("account_id"),
                    ...(kind === "transfer"
                      ? { destination_id: f.get("destination_id") }
                      : {}),
                    ...(kind === "refund" && f.get("original_id")
                      ? { original_id: f.get("original_id") }
                      : {}),
                    splits,
                  });
                })}
              >
                <label>
                  Type
                  <select
                    value={kind}
                    onChange={(e) => setKind(e.target.value)}
                  >
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                    <option value="refund">Refund</option>
                    <option value="transfer">Transfer</option>
                  </select>
                </label>
                <div className="form-grid">
                  {field("Date", "date", "date", currentDate)}
                  {field("Amount", "amount", "number")}
                </div>
                {field(
                  "Payee",
                  "payee",
                  "text",
                  kind === "transfer" && defaultDestinationId
                    ? "ATM withdrawal"
                    : "",
                )}
                {accountSelect("account_id", defaultAccountId)}
                {kind === "transfer" &&
                  accountSelect("destination_id", defaultDestinationId)}
                {["expense", "refund"].includes(kind) && (
                  <>
                    {categorySelect()}
                    {extraSplits.length > 0 && (
                      <div className="splits-box">
                        {extraSplits.map((sp, idx) => (
                          <div className="form-grid" key={idx}>
                            <select
                              aria-label={`Split envelope ${idx + 2}`}
                              value={sp.category_id}
                              onChange={(e) => {
                                const next = [...extraSplits];
                                next[idx] = {
                                  ...next[idx],
                                  category_id: e.target.value,
                                };
                                setExtraSplits(next);
                              }}
                              required
                            >
                              <option value="">Envelope…</option>
                              {opts(data.categories)}
                            </select>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              placeholder="Amount"
                              value={sp.amount}
                              onChange={(e) => {
                                const next = [...extraSplits];
                                next[idx] = {
                                  ...next[idx],
                                  amount: e.target.value,
                                };
                                setExtraSplits(next);
                              }}
                              required
                            />
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn-text btn-sm"
                        onClick={() =>
                          setExtraSplits([
                            ...extraSplits,
                            { category_id: "", amount: "" },
                          ])
                        }
                      >
                        + Split envelope
                      </button>
                      {extraSplits.length > 0 && (
                        <button
                          type="button"
                          className="btn-text btn-sm"
                          onClick={() =>
                            setExtraSplits(extraSplits.slice(0, -1))
                          }
                        >
                          Remove split
                        </button>
                      )}
                    </div>
                  </>
                )}
                {kind === "refund" && (
                  <label>
                    Original expense (optional)
                    <select name="original_id">
                      <option value="">None</option>
                      {activeTx
                        .filter((t) => t.kind === "expense")
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.date} · {t.payee} · {fmt(t.amount)}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                {field("Memo (optional)", "memo", "text", "", false)}
                <button disabled={busy || !online || !data.accounts.length}>
                  Save transaction
                </button>
              </form>
            )}

            {modal === "reconcile" && (
              <form
                onSubmit={submit((f) =>
                  save("/reconciliations", {
                    account_id: selected!.id,
                    date: f.get("date"),
                    statement: toMinor(f.get("statement")),
                  }),
                )}
              >
                <p className="hint">{selected!.name}</p>
                <div className="form-grid">
                  {field("Statement date", "date", "date", currentDate)}
                  {field("Statement balance", "statement", "number")}
                </div>
                <button disabled={busy || !online}>Compare</button>
              </form>
            )}

            {modal === "count-cash" && selected && (
              <form
                onSubmit={submit((f) =>
                  run(async () => {
                    const counted = toMinor(cashCountInput);
                    const countDate = String(f.get("date") || currentDate);
                    const diff = counted - selected.balance;
                    if (cashCountMode === "adjust" && diff !== 0) {
                      const catId = String(f.get("category_id") || "");
                      if (diff < 0) {
                        if (!catId)
                          throw Error("Choose an envelope for the shortage");
                        await api("/transactions", {
                          kind: "expense",
                          date: countDate,
                          payee: "Cash count adjustment",
                          memo: "Physical cash count variance",
                          amount: Math.abs(diff),
                          account_id: selected.id,
                          splits: [
                            { category_id: catId, amount: Math.abs(diff) },
                          ],
                        });
                      } else {
                        await api("/transactions", {
                          kind: "income",
                          date: countDate,
                          payee: "Cash count surplus",
                          memo: "Physical cash count variance",
                          amount: diff,
                          account_id: selected.id,
                          splits: [],
                        });
                      }
                    }
                    await api("/reconciliations", {
                      account_id: selected.id,
                      date: countDate,
                      statement: counted,
                    });
                    setModal("");
                    setNotice("Cash count saved.");
                    await refresh();
                  }),
                )}
              >
                <p className="hint">
                  {selected.name} · Ledger {fmt(selected.balance)}
                </p>
                <div className="form-grid">
                  {field("Date", "date", "date", currentDate)}
                  <label>
                    Cash counted
                    <input
                      type="number"
                      step="0.01"
                      value={cashCountInput}
                      onChange={(e) => setCashCountInput(e.target.value)}
                      required
                    />
                  </label>
                </div>
                {(() => {
                  let diff = 0;
                  try {
                    diff = toMinor(cashCountInput) - selected.balance;
                  } catch {
                    diff = 0;
                  }
                  return (
                    <>
                      <p
                        className={
                          diff === 0 ? "ok-text hint" : "warn-text hint"
                        }
                      >
                        {diff === 0
                          ? "Matches ledger"
                          : diff < 0
                            ? `Short ${fmt(Math.abs(diff))}`
                            : `Over ${fmt(diff)}`}
                      </p>
                      {diff !== 0 && (
                        <>
                          <label>
                            Action
                            <select
                              value={cashCountMode}
                              onChange={(e) =>
                                setCashCountMode(
                                  e.target.value as "compare" | "adjust",
                                )
                              }
                            >
                              <option value="compare">Compare only</option>
                              <option value="adjust">
                                Post adjustment & reconcile
                              </option>
                            </select>
                          </label>
                          {cashCountMode === "adjust" &&
                            diff < 0 &&
                            categorySelect("category_id", "Envelope")}
                        </>
                      )}
                    </>
                  );
                })()}
                <button disabled={busy || !online}>Save count</button>
              </form>
            )}

            {modal === "installment" && (
              <form
                onSubmit={submit((f) =>
                  save("/installments", {
                    name: String(f.get("name") || "").trim(),
                    provider: String(f.get("provider") || "").trim(),
                    total_amount: toMinor(f.get("total_amount")),
                    installment_count: Number(f.get("installment_count") || 3),
                    start_date: String(f.get("start_date") || currentDate),
                    account_id: String(f.get("account_id") || ""),
                    category_id: String(f.get("category_id") || ""),
                    notes: String(f.get("notes") || ""),
                    pay_first_now: f.get("pay_first_now") === "on",
                  }),
                )}
              >
                {field("Item / purchase", "name")}
                <div className="form-grid">
                  {field(
                    "Provider (e.g. PayPal Pay-in-3)",
                    "provider",
                    "text",
                    "PayPal Pay-in-3",
                    false,
                  )}
                  {field("Total amount", "total_amount", "number")}
                  <label>
                    Installments
                    <input
                      name="installment_count"
                      type="number"
                      min="2"
                      max="120"
                      defaultValue="3"
                      required
                    />
                  </label>
                  {field(
                    "First payment date",
                    "start_date",
                    "date",
                    currentDate,
                  )}
                </div>
                <div className="form-grid">
                  {accountSelect("account_id", effectiveQuickAccount)}
                  {categorySelect("category_id", "Envelope")}
                </div>
                {field("Notes (optional)", "notes", "text", "", false)}
                <label className="checkbox">
                  <input type="checkbox" name="pay_first_now" defaultChecked />
                  Pay 1st installment today (posts to this month&apos;s budget)
                </label>
                <button disabled={busy || !online}>Create plan</button>
              </form>
            )}

            {modal === "void" && (
              <form
                onSubmit={submit((f) =>
                  save("/transactions/" + selected!.id + "/void", {
                    reason: f.get("reason"),
                  }),
                )}
              >
                <p className="hint">
                  {selected!.payee} · {fmt(selected!.amount)}
                </p>
                {field("Reason", "reason")}
                <button disabled={busy || !online}>Void transaction</button>
              </form>
            )}
          </section>
        </div>
      )}

      {menu && (
        <div
          className="menu-popover"
          role="menu"
          style={{ top: menu.top, left: menu.left }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              const targetRow = menu.row;
              const targetEntity = menu.entity;
              setMenu(null);
              open("settings", { ...targetRow, entity: targetEntity });
            }}
          >
            Edit
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              const id = menu.row.id;
              const targetEntity = menu.entity;
              setMenu(null);
              setFilterAccount(targetEntity === "accounts" ? id : "");
              setFilterCategory(targetEntity === "categories" ? id : "");
              setFilterKind("");
              setFilterQuery("");
              setActivitySub("list");
              setTab("Activity");
            }}
          >
            View activity
          </button>
          {menu.entity === "categories" && activeCategories.length >= 2 && (
            <button
              type="button"
              role="menuitem"
              className="menu-item"
              onClick={() => {
                const targetRow = menu.row;
                setMenu(null);
                open("move", targetRow);
              }}
            >
              Move funds
            </button>
          )}
          <div className="menu-divider" />
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            disabled={busy || !online}
            onClick={() => {
              const targetRow = menu.row;
              const targetEntity = menu.entity;
              setMenu(null);
              save(`/${targetEntity}/${targetRow.id}/settings`, {
                name: targetRow.name,
                archived: true,
              });
            }}
          >
            Archive
          </button>
          <button
            type="button"
            role="menuitem"
            className="menu-item danger"
            disabled={busy || !online || !menu.row.can_delete}
            title={
              menu.row.can_delete
                ? undefined
                : menu.entity === "categories"
                  ? "Has transactions — archive instead"
                  : "Has history — archive instead"
            }
            onClick={() => {
              const targetRow = menu.row;
              const targetEntity = menu.entity;
              setMenu(null);
              save(`/${targetEntity}/${targetRow.id}/delete`, {});
            }}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );
}

function ActivityTable({
  rows,
  fmt,
  onVoid,
}: {
  rows: Row[];
  fmt: (n: number) => string;
  onVoid: (r: Row) => void;
}) {
  return rows.length ? (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Payee</th>
            <th>Envelope</th>
            <th className="num">Amount</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((t) => (
            <tr key={t.id} className={t.voided ? "voided" : ""}>
              <td>{t.date}</td>
              <td>
                <span className="cell-main">{t.payee}</span>
                <span className="cell-sub">{t.account_name}</span>
              </td>
              <td>
                <span className="pill">
                  {t.splits.length
                    ? t.splits.map((s: Row) => s.name).join(" + ")
                    : t.kind}
                </span>
              </td>
              <td
                className={`num ${["income", "refund"].includes(t.kind) ? "ok-text" : ""}`}
              >
                {t.kind === "expense" ? "−" : t.kind === "transfer" ? "" : "+"}
                {fmt(t.amount)}
              </td>
              <td className="num">
                {!t.voided && (
                  <button className="btn-text btn-sm" onClick={() => onVoid(t)}>
                    Void
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <div className="empty">
      <h3>No transactions yet</h3>
      <p>Add a transaction or import a file.</p>
    </div>
  );
}
