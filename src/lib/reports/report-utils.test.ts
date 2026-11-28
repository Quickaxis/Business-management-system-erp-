import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildCategoryReportRows,
  buildCsvDocument,
  buildExcelWorkbookXml,
  computePeriodComparison,
  escapeCsvCell,
  neutralizeSpreadsheetFormula,
  validateReportFilterParams,
} from "./report-utils.ts";
import {
  fromPaise,
  resolveDateBounds,
  summarizeTransactions,
  toPaise,
} from "../finance/financial-rules.ts";

describe("Financial precision, period comparisons, and category aggregation", () => {
  it("computes exact paise sums and excludes cancelled rows without float drift", () => {
    const summary = summarizeTransactions([
      { direction: "in", amount: 0.1, status: "recorded" },
      { direction: "in", amount: 0.2, status: "reconciled" },
      { direction: "out", amount: 150.75, status: "proof_attached" },
      { direction: "out", amount: 9999, status: "cancelled" },
      { direction: "in", amount: 500, status: "pending" },
    ]);

    assert.equal(summary.actualIn, 0.3);
    assert.equal(summary.actualOut, 150.75);
    assert.equal(fromPaise(toPaise(summary.actualIn) - toPaise(summary.actualOut)), -150.45);
    assert.equal(summary.pendingIn, 500);
    assert.equal(summary.cancelledCount, 1);
  });

  it("calculates comparison deltas and handles zero previous baselines safely", () => {
    const growth = computePeriodComparison(15000, 10000);
    assert.equal(growth.delta, 5000);
    assert.equal(growth.percentChange, 50);
    assert.equal(growth.direction, "up");

    const decline = computePeriodComparison(7500, 10000);
    assert.equal(decline.delta, -2500);
    assert.equal(decline.percentChange, -25);
    assert.equal(decline.direction, "down");

    const zeroPrev = computePeriodComparison(5000, 0);
    assert.equal(zeroPrev.delta, 5000);
    assert.equal(zeroPrev.percentChange, null);
    assert.equal(zeroPrev.direction, "up");
  });

  it("computes category contribution percentages and prior-period comparisons", () => {
    const rows = buildCategoryReportRows(
      [
        { category: "Materials", received: 0, paid: 7500 },
        { category: "Labour", received: 0, paid: 2500 },
        { category: "Sales", received: 20000, paid: 0 },
      ],
      [
        { category: "Materials", received: 0, paid: 5000 },
        { category: "Sales", received: 10000, paid: 0 },
      ],
    );

    const materials = rows.find((r) => r.category === "Materials");
    const labour = rows.find((r) => r.category === "Labour");
    const sales = rows.find((r) => r.category === "Sales");

    assert.ok(materials && labour && sales);
    assert.equal(materials.expenseSharePct, 75);
    assert.equal(labour.expenseSharePct, 25);
    assert.equal(sales.incomeSharePct, 100);
    assert.equal(materials.expenseComparison.percentChange, 50);
    assert.equal(sales.incomeComparison.percentChange, 100);
  });
});

describe("India/IST date bounds and comparison baseline resolution", () => {
  it("resolves quarter, month, year, and previous_year comparison bounds in IST (+05:30)", () => {
    // 2026-11-28 00:15 IST = 2026-11-27 18:45 UTC
    const refUtcAtIstMidnight = new Date("2026-11-27T18:45:00.000Z");

    const todayBounds = resolveDateBounds("today", undefined, undefined, refUtcAtIstMidnight);
    // Should be 2026-11-28 00:00:00 IST -> 2026-11-27T18:30:00.000Z
    assert.equal(todayBounds.fromIso, "2026-11-27T18:30:00.000Z");
    assert.equal(todayBounds.label, "Today");

    const qBounds = resolveDateBounds(
      "quarter",
      undefined,
      undefined,
      refUtcAtIstMidnight,
      "previous_year",
    );
    assert.equal(qBounds.label, "This Quarter");
    assert.equal(qBounds.compareLabel, "vs Previous Year");
    // Q4 starts Oct 1 IST -> 2026-09-30T18:30:00.000Z
    assert.equal(qBounds.fromIso, "2026-09-30T18:30:00.000Z");
    assert.equal(qBounds.prevFromIso, "2025-09-30T18:30:00.000Z");
  });
});

describe("Report filter authorization, workspace isolation, and pagination validation", () => {
  const wsA = "11111111-1111-4111-8111-111111111111";
  const wsB = "22222222-2222-4222-8222-222222222222";
  const foreignWs = "99999999-9999-4999-8999-999999999999";

  it("blocks unauthorized workspace escalation and malformed UUID filters", () => {
    const blockedWs = validateReportFilterParams({
      scopedWorkspaceIds: [wsA, wsB],
      isConsolidated: true,
      ws: foreignWs,
    });
    assert.equal(blockedWs.ok, false);

    const badPerson = validateReportFilterParams({
      scopedWorkspaceIds: [wsA],
      isConsolidated: false,
      personId: "not-a-uuid",
    });
    assert.equal(badPerson.ok, false);

    const badProject = validateReportFilterParams({
      scopedWorkspaceIds: [wsA],
      isConsolidated: false,
      projectId: "DROP TABLE",
    });
    assert.equal(badProject.ok, false);
  });

  it("clamps pagination and rejects unsupported sort columns safely", () => {
    const valid = validateReportFilterParams({
      scopedWorkspaceIds: [wsA, wsB],
      isConsolidated: true,
      ws: wsB,
      direction: "out",
      method: "upi",
      sortBy: "malicious_column" as unknown as string,
      sortDir: "asc",
      page: -4,
      pageSize: 999,
    });
    assert.equal(valid.ok, true);
    assert.deepEqual(valid.targetWorkspaceIds, [wsB]);
    assert.equal(valid.sortBy, "transaction_date");
    assert.equal(valid.sortDir, "asc");
    assert.equal(valid.page, 1);
    assert.equal(valid.pageSize, 50);
  });
});

describe("CSV escaping, formula injection neutralization, and Excel XML export", () => {
  it("neutralizes spreadsheet formulas and escapes quotes/commas/newlines properly", () => {
    assert.equal(neutralizeSpreadsheetFormula("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
    assert.equal(neutralizeSpreadsheetFormula("+SUM(A1:A2)"), "'+SUM(A1:A2)");
    assert.equal(neutralizeSpreadsheetFormula("-10+20"), "'-10+20");
    assert.equal(neutralizeSpreadsheetFormula("@SUM(1,2)"), "'@SUM(1,2)");
    assert.equal(neutralizeSpreadsheetFormula("  =1+1"), "'  =1+1");
    assert.equal(escapeCsvCell('Vendor "Alpha", Co'), '"Vendor ""Alpha"", Co"');
  });

  it("builds UTF-8 BOM CSV and multi-sheet Excel SpreadsheetML without XML injection", () => {
    const csv = buildCsvDocument(
      ["Purpose", "Amount"],
      [["=HYPERLINK(\"http://evil\")", 1250.5], ['Line 1\nLine 2', 300]],
    );
    assert.ok(csv.startsWith("\uFEFFPurpose,Amount\r\n"));
    assert.ok(csv.includes("'=HYPERLINK("));
    assert.ok(csv.includes('"Line 1\nLine 2",300'));

    const xls = buildExcelWorkbookXml([
      {
        name: "Summary / Overview",
        headers: ["Metric", "Amount (INR)"],
        rows: [["=1+1", 5000]],
      },
      {
        name: "Categories",
        headers: ["Category", "Paid"],
        rows: [["Tools & <Hardware>", 1200]],
      },
    ]);
    assert.ok(xls.includes('<Worksheet ss:Name="Summary   Overview">'));
    assert.ok(xls.includes('<Data ss:Type="String">&apos;=1+1</Data>'));
    assert.ok(xls.includes('<Data ss:Type="Number">5000</Data>'));
    assert.ok(xls.includes('Tools &amp; &lt;Hardware&gt;'));
  });
});

