import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  fetchFilteredTransactionsForExport,
  getReportsData,
} from "@/lib/data/business-queries";
import {
  buildCsvDocument,
  buildExcelWorkbookXml,
  validateReportFilterParams,
  type ExcelWorksheetInput,
  type ReportExportDataset,
  type ReportExportFormat,
} from "@/lib/reports/report-utils";

const VALID_FORMATS = new Set<ReportExportFormat>(["csv", "excel"]);
const VALID_DATASETS = new Set<ReportExportDataset | "budgets">([
  "summary",
  "transactions",
  "categories",
  "monthly",
  "people",
  "projects",
  "budgets",
]);

function formatIstExportTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Kolkata",
  }).format(d);
}

export async function GET(request: NextRequest) {
  const { workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const sp = request.nextUrl.searchParams;
  const formatParam = (sp.get("format") ?? "csv").trim().toLowerCase();
  const format: ReportExportFormat = VALID_FORMATS.has(
    formatParam as ReportExportFormat,
  )
    ? (formatParam as ReportExportFormat)
    : "csv";

  const datasetParam = (sp.get("dataset") ?? "transactions").trim().toLowerCase();
  const dataset = VALID_DATASETS.has(
    datasetParam as ReportExportDataset | "budgets",
  )
    ? (datasetParam as ReportExportDataset | "budgets")
    : "transactions";

  const validated = validateReportFilterParams({
    scopedWorkspaceIds,
    isConsolidated: activeWorkspace.kind === "consolidated",
    period: sp.get("period"),
    compare: sp.get("compare"),
    from: sp.get("from"),
    to: sp.get("to"),
    ws: sp.get("ws"),
    direction: sp.get("direction"),
    category: sp.get("category"),
    personId: sp.get("personId"),
    projectId: sp.get("projectId"),
    method: sp.get("method"),
    q: sp.get("q"),
    sortBy: sp.get("sortBy"),
    sortDir: sp.get("sortDir"),
  });

  if (!validated.ok) {
    return NextResponse.json(
      { error: validated.errorMessage ?? "Unauthorized report export scope." },
      { status: 403 },
    );
  }

  const wsMap = new Map(
    workspaces
      .filter((w) => w.kind !== "consolidated")
      .map((w) => [w.id, w]),
  );

  const dateSlug = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
  }).format(new Date());
  const ext = format === "excel" ? "xls" : "csv";
  const filename = `business-os-${dataset}-${validated.preset}-${dateSlug}.${ext}`;

  // Fetch filtered transactions only when exporting transactions or full summary Excel workbook
  const needTransactions =
    dataset === "transactions" ||
    (dataset === "summary" && format === "excel");

  const [reportsRes, txExportRes] = await Promise.all([
    dataset === "transactions"
      ? Promise.resolve(null)
      : getReportsData(
          scopedWorkspaceIds,
          workspaces,
          validated.preset,
          validated.customFrom,
          validated.customTo,
          validated.workspaceFilterId,
          {
            compareMode: validated.compareMode,
            direction: validated.direction,
            category: validated.category,
            personId: validated.personId,
            projectId: validated.projectId,
            paymentMethod: validated.paymentMethod,
          },
        ),
    needTransactions
      ? fetchFilteredTransactionsForExport({
          targetWorkspaceIds: validated.targetWorkspaceIds,
          wsMap,
          preset: validated.preset,
          customFrom: validated.customFrom,
          customTo: validated.customTo,
          direction: validated.direction,
          personId: validated.personId,
          projectId: validated.projectId,
          category: validated.category,
          paymentMethod: validated.paymentMethod,
          search: validated.search,
          sortBy: validated.sortBy,
          sortDir: validated.sortDir,
          maxRows: 10000,
        })
      : Promise.resolve(null),
  ]);

  if (
    (reportsRes && (reportsRes.schemaPending || reportsRes.errorMessage)) ||
    (txExportRes && txExportRes.errorMessage)
  ) {
    return NextResponse.json(
      {
        error:
          reportsRes?.errorMessage ??
          txExportRes?.errorMessage ??
          "Failed to generate report export.",
      },
      { status: 503 },
    );
  }

  const sheets: ExcelWorksheetInput[] = [];

  if (reportsRes) {
    const r = reportsRes.data;
    if (dataset === "summary") {
      sheets.push({
        name: "Financial Summary",
        headers: [
          "Metric",
          "Current Period (INR)",
          r.compareLabel + " (INR)",
          "Delta (INR)",
          "Change (%)",
        ],
        rows: [
          [
            `Money In (${r.periodLabel})`,
            r.overview.receivedInPeriod,
            r.overview.prevReceivedInPeriod,
            r.comparison.received.delta,
            r.comparison.received.percentChange ?? "N/A",
          ],
          [
            `Money Out (${r.periodLabel})`,
            r.overview.paidInPeriod,
            r.overview.prevPaidInPeriod,
            r.comparison.paid.delta,
            r.comparison.paid.percentChange ?? "N/A",
          ],
          [
            "Net Cash Flow",
            r.overview.netCashFlow,
            r.comparison.netCashFlow.previous,
            r.comparison.netCashFlow.delta,
            r.comparison.netCashFlow.percentChange ?? "N/A",
          ],
          ["Pending Inflow (Period)", r.overview.pendingInTotal, "", "", ""],
          ["Pending Outflow (Period)", r.overview.pendingOutTotal, "", "", ""],
          ["Open Receivables (Total)", r.overview.totalReceivables, "", "", ""],
          ["Open Payables (Total)", r.overview.totalPayables, "", "", ""],
        ],
      });
    }

    if (dataset === "categories" || (dataset === "summary" && format === "excel")) {
      sheets.push({
        name: "Category Report",
        headers: [
          "Category",
          "Money In (INR)",
          "Income Share (%)",
          "Money Out (INR)",
          "Expense Share (%)",
          "Net Cash Flow (INR)",
          "Prior Period In (INR)",
          "Prior Period Out (INR)",
          "Pending In (INR)",
          "Pending Out (INR)",
        ],
        rows: r.categoryBreakdown.map((c) => [
          c.category,
          c.received,
          c.incomeSharePct,
          c.paid,
          c.expenseSharePct,
          c.net,
          c.prevReceived,
          c.prevPaid,
          c.pendingIn,
          c.pendingOut,
        ]),
      });
    }

    if (dataset === "monthly" || (dataset === "summary" && format === "excel")) {
      sheets.push({
        name: "Monthly Cash Flow",
        headers: [
          "Month",
          "Money In (INR)",
          "Money Out (INR)",
          "Net Cash Flow (INR)",
          "Prior Year In (INR)",
          "Prior Year Out (INR)",
        ],
        rows: r.extendedMonthlyCashFlow.map((m) => [
          m.month,
          m.received,
          m.paid,
          m.netCashFlow,
          m.prevReceived,
          m.prevPaid,
        ]),
      });
    }

    if (dataset === "people" || (dataset === "summary" && format === "excel")) {
      sheets.push({
        name: "People Financial Report",
        headers: [
          "Person",
          "Money Received (INR)",
          "Money Paid (INR)",
          "Net (INR)",
          "Pending In (INR)",
          "Pending Out (INR)",
          "Open Receivable (INR)",
          "Open Payable (INR)",
        ],
        rows: r.byPeople.map((p) => [
          p.fullName,
          p.received,
          p.paid,
          p.netCashFlow,
          p.pendingIn,
          p.pendingOut,
          p.openReceivable,
          p.openPayable,
        ]),
      });
    }

    if (dataset === "projects" || (dataset === "summary" && format === "excel")) {
      sheets.push({
        name: "Project Financial Report",
        headers: [
          "Project",
          "Status",
          "Budget (INR)",
          "Project Income (INR)",
          "Project Expenses (INR)",
          "Net Project Cash Flow (INR)",
          "Pending In (INR)",
          "Pending Out (INR)",
        ],
        rows: r.byProjects.map((pr) => [
          pr.projectName,
          pr.status,
          pr.budget ?? "",
          pr.received,
          pr.paid,
          pr.netCashFlow,
          pr.pendingIn,
          pr.pendingOut,
        ]),
      });
    }

    if (dataset === "budgets" || (dataset === "summary" && format === "excel")) {
      sheets.push({
        name: "Budget vs Actual",
        headers: [
          "Budget Name",
          "Workspace",
          "Type",
          "Scope",
          "Category / Project",
          "Period",
          "Allocated (INR)",
          "Settled Actual (INR)",
          "Pending (INR)",
          "Remaining (INR)",
          "Over Budget (INR)",
          "Used (%)",
          "Status",
        ],
        rows: (r.budgetsSummary ?? []).map((b) => [
          b.name,
          b.workspaceName,
          b.budgetKind === "income_target" ? "Income Target" : "Expense Limit",
          b.scopeType,
          b.category ?? b.projectName ?? "Overall Workspace",
          `${b.startDate} to ${b.endDate}`,
          b.amount,
          b.actualAmount,
          b.pendingAmount,
          b.remainingAmount,
          b.overAmount,
          b.percentUsed,
          b.status,
        ]),
      });
    }
  }

  if (txExportRes) {
    sheets.push({
      name: "Transactions",
      headers: [
        "Date (IST)",
        "Workspace",
        "Direction",
        "Purpose",
        "Category",
        "Person",
        "Project",
        "Payment Method",
        "Status",
        "Reference Number",
        "Amount (INR)",
        "Currency",
      ],
      rows: txExportRes.rows.map((tx) => [
        formatIstExportTimestamp(tx.transactionDate),
        tx.workspaceName,
        tx.direction === "in" ? "Money In" : "Money Out",
        tx.purpose,
        tx.category,
        tx.personName ?? "",
        tx.projectName ?? "",
        tx.paymentMethod.replace("_", " ").toUpperCase(),
        tx.status.replace("_", " "),
        tx.referenceNumber ?? "",
        tx.direction === "in" ? tx.amount : -tx.amount,
        tx.currency,
      ]),
    });
  }

  const primarySheet = sheets[0] ?? {
    name: "Report",
    headers: ["Message"],
    rows: [["No records found for selected filters."]],
  };

  if (format === "excel") {
    const workbook = buildExcelWorkbookXml(sheets);
    return new NextResponse(workbook, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.ms-excel; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store, max-age=0",
      },
    });
  }

  const csvBody = buildCsvDocument(primarySheet.headers, primarySheet.rows);
  return new NextResponse(csvBody, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}

