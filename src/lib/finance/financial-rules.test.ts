import assert from "node:assert/strict";
import test from "node:test";
import {
  fromPaise,
  resolveDateBounds,
  summarizeTransactions,
  toPaise,
} from "./financial-rules.ts";

test("financial status rules separate settled, pending, and cancelled transactions", () => {
  const rows = [
    { direction: "in" as const, amount: "1000.50", status: "recorded" },
    { direction: "in" as const, amount: "200.25", status: "proof_attached" },
    { direction: "out" as const, amount: "450.75", status: "reconciled" },
    { direction: "in" as const, amount: "5000.00", status: "pending" },
    { direction: "out" as const, amount: "1250.00", status: "initiated" },
    { direction: "in" as const, amount: "99999.00", status: "cancelled" },
    { direction: "out" as const, amount: "88888.00", status: "cancelled" },
  ];

  const summary = summarizeTransactions(rows);

  assert.equal(summary.actualIn, 1200.75);
  assert.equal(summary.actualOut, 450.75);
  assert.equal(summary.netCashFlow, 750);
  assert.equal(summary.pendingIn, 5000);
  assert.equal(summary.pendingOut, 1250);
  assert.equal(summary.pendingCount, 2);
  assert.equal(summary.cancelledCount, 2);
  assert.equal(summary.settledCount, 3);
});

test("INR paise conversion prevents floating-point drift (0.10 + 0.20)", () => {
  const total = fromPaise(toPaise("0.10") + toPaise("0.20"));
  assert.equal(total, 0.3);

  const largeSum = fromPaise(
    toPaise("12450000.55") + toPaise("0.45") - toPaise("1000.00"),
  );
  assert.equal(largeSum, 12449001);
});

test("aggregates more than 300 transactions across Company A, Company B, and Personal without truncation", () => {
  const companyA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const companyB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const personalA = "pppppppp-pppp-4ppp-8ppp-pppppppppppp";

  const rows: {
    workspaceId: string;
    direction: "in" | "out";
    amount: string;
    status: string;
    transactionDate: string;
  }[] = [];

  // 350 settled inflows in Company A (₹100.25 each = ₹35,087.50)
  for (let i = 0; i < 350; i += 1) {
    rows.push({
      workspaceId: companyA,
      direction: "in",
      amount: "100.25",
      status: i % 3 === 0 ? "reconciled" : i % 3 === 1 ? "proof_attached" : "recorded",
      transactionDate: "2026-01-15T10:00:00.000Z",
    });
  }

  // 20 pending & 10 cancelled transactions in Company A (must not enter actualIn/actualOut)
  for (let i = 0; i < 20; i += 1) {
    rows.push({
      workspaceId: companyA,
      direction: "out",
      amount: "50.00",
      status: i % 2 === 0 ? "pending" : "initiated",
      transactionDate: "2026-01-16T10:00:00.000Z",
    });
  }
  for (let i = 0; i < 10; i += 1) {
    rows.push({
      workspaceId: companyA,
      direction: "in",
      amount: "777.00",
      status: "cancelled",
      transactionDate: "2026-01-17T10:00:00.000Z",
    });
  }

  // Noise in Company B and Personal
  rows.push({
    workspaceId: companyB,
    direction: "in",
    amount: "9000.00",
    status: "reconciled",
    transactionDate: "2026-01-15T10:00:00.000Z",
  });
  rows.push({
    workspaceId: personalA,
    direction: "out",
    amount: "4500.00",
    status: "recorded",
    transactionDate: "2026-01-15T10:00:00.000Z",
  });

  const companyASummary = summarizeTransactions(rows, new Set([companyA]));
  assert.equal(companyASummary.settledCount, 350);
  assert.equal(companyASummary.actualIn, 35087.5);
  assert.equal(companyASummary.actualOut, 0);
  assert.equal(companyASummary.pendingCount, 20);
  assert.equal(companyASummary.pendingOut, 1000);
  assert.equal(companyASummary.cancelledCount, 10);

  const personalSummary = summarizeTransactions(rows, new Set([personalA]));
  assert.equal(personalSummary.actualOut, 4500);
  assert.equal(personalSummary.actualIn, 0);
});

test("resolveDateBounds handles historical custom ranges and reversed endpoints cleanly", () => {
  const ref = new Date(2026, 10, 27, 12, 0, 0);
  const custom = resolveDateBounds("custom", "2025-04-01", "2025-04-30", ref);
  assert.equal(custom.label, "Custom Range");
  assert.ok(new Date(custom.fromIso).getTime() < new Date(custom.toIso).getTime());
  assert.ok(new Date(custom.prevToIso).getTime() < new Date(custom.fromIso).getTime());

  // Reversed dates auto-normalize cleanly without inverting range
  const swapped = resolveDateBounds("custom", "2025-04-30", "2025-04-01", ref);
  assert.equal(swapped.fromIso, custom.fromIso);
  assert.equal(swapped.toIso, custom.toIso);
});

