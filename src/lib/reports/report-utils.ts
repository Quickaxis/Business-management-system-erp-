import { fromPaise, toPaise } from "../finance/financial-rules.ts";
import { PAYMENT_METHODS } from "../validation/business-constants.ts";
import type {
  ComparisonMode,
  DateRangePreset,
} from "../../types/workspace.ts";

export type ReportDirectionFilter = "all" | "in" | "out";
export type ReportSortField =
  | "transaction_date"
  | "amount"
  | "purpose"
  | "category"
  | "status";
export type ReportSortDir = "asc" | "desc";
export type ReportExportFormat = "csv" | "excel";
export type ReportExportDataset =
  | "summary"
  | "transactions"
  | "categories"
  | "monthly"
  | "people"
  | "projects"
  | "budgets";

export const VALID_REPORT_PRESETS = new Set<DateRangePreset>([
  "today",
  "week",
  "month",
  "last_month",
  "quarter",
  "year",
  "custom",
]);

export const VALID_COMPARE_MODES = new Set<ComparisonMode>([
  "previous_period",
  "previous_month",
  "previous_year",
]);

export const VALID_REPORT_SORT_FIELDS = new Set<ReportSortField>([
  "transaction_date",
  "amount",
  "purpose",
  "category",
  "status",
]);

const VALID_PAYMENT_METHODS = new Set<string>(PAYMENT_METHODS);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PeriodComparisonMetric {
  current: number;
  previous: number;
  delta: number;
  percentChange: number | null;
  direction: "up" | "down" | "flat";
}

/**
 * Computes period-over-period delta & percentage safely in integer paise.
 * When previous = 0, percentChange is null so UI renders a safe non-NaN indicator.
 */
export function computePeriodComparison(
  currentAmount: number,
  previousAmount: number,
): PeriodComparisonMetric {
  const curPaise = toPaise(currentAmount);
  const prevPaise = toPaise(previousAmount);
  const deltaPaise = curPaise - prevPaise;

  let percentChange: number | null = null;
  if (prevPaise > 0) {
    percentChange = Math.round((deltaPaise / prevPaise) * 1000) / 10;
  }

  return {
    current: fromPaise(curPaise),
    previous: fromPaise(prevPaise),
    delta: fromPaise(deltaPaise),
    percentChange,
    direction: deltaPaise > 0 ? "up" : deltaPaise < 0 ? "down" : "flat",
  };
}

export interface CategoryComparisonRow {
  category: string;
  received: number;
  paid: number;
  net: number;
  pendingIn: number;
  pendingOut: number;
  prevReceived: number;
  prevPaid: number;
  incomeSharePct: number;
  expenseSharePct: number;
  incomeComparison: PeriodComparisonMetric;
  expenseComparison: PeriodComparisonMetric;
}

/**
 * Builds percentage contribution and period comparisons per category using exact paise sums.
 */
export function buildCategoryReportRows(
  currentRows: ReadonlyArray<{
    category: string;
    received: number;
    paid: number;
    pendingIn?: number;
    pendingOut?: number;
  }>,
  previousRows: ReadonlyArray<{
    category: string;
    received: number;
    paid: number;
  }> = [],
): CategoryComparisonRow[] {
  const prevMap = new Map<string, { received: number; paid: number }>();
  for (const p of previousRows) {
    const name = p.category.trim() || "General";
    const existing = prevMap.get(name) ?? { received: 0, paid: 0 };
    prevMap.set(name, {
      received: fromPaise(toPaise(existing.received) + toPaise(p.received)),
      paid: fromPaise(toPaise(existing.paid) + toPaise(p.paid)),
    });
  }

  const totalInPaise = currentRows.reduce(
    (sum, r) => sum + toPaise(r.received),
    0,
  );
  const totalOutPaise = currentRows.reduce(
    (sum, r) => sum + toPaise(r.paid),
    0,
  );

  return currentRows
    .map((r) => {
      const cat = r.category.trim() || "General";
      const recPaise = toPaise(r.received);
      const paidPaise = toPaise(r.paid);
      const prev = prevMap.get(cat) ?? { received: 0, paid: 0 };

      return {
        category: cat,
        received: fromPaise(recPaise),
        paid: fromPaise(paidPaise),
        net: fromPaise(recPaise - paidPaise),
        pendingIn: fromPaise(toPaise(r.pendingIn ?? 0)),
        pendingOut: fromPaise(toPaise(r.pendingOut ?? 0)),
        prevReceived: prev.received,
        prevPaid: prev.paid,
        incomeSharePct:
          totalInPaise > 0
            ? Math.round((recPaise / totalInPaise) * 1000) / 10
            : 0,
        expenseSharePct:
          totalOutPaise > 0
            ? Math.round((paidPaise / totalOutPaise) * 1000) / 10
            : 0,
        incomeComparison: computePeriodComparison(
          fromPaise(recPaise),
          prev.received,
        ),
        expenseComparison: computePeriodComparison(
          fromPaise(paidPaise),
          prev.paid,
        ),
      };
    })
    .sort((a, b) => b.received + b.paid - (a.received + a.paid) || a.category.localeCompare(b.category));
}

export interface ValidatedReportFilters {
  ok: boolean;
  errorMessage?: string;
  preset: DateRangePreset;
  compareMode: ComparisonMode;
  customFrom?: string;
  customTo?: string;
  workspaceFilterId: string;
  targetWorkspaceIds: string[];
  direction: ReportDirectionFilter;
  category: string;
  personId: string;
  projectId: string;
  paymentMethod: string;
  search: string;
  sortBy: ReportSortField;
  sortDir: ReportSortDir;
  page: number;
  pageSize: number;
}

/**
 * Validates and clamps all report/export query parameters server-side
 * and enforces strict workspace boundary isolation against authorizedWorkspaceIds.
 */
export function validateReportFilterParams({
  scopedWorkspaceIds,
  isConsolidated,
  period = "month",
  compare = "previous_period",
  from,
  to,
  ws = "all",
  direction = "all",
  category = "all",
  personId = "all",
  projectId = "all",
  method = "all",
  q = "",
  sortBy = "transaction_date",
  sortDir = "desc",
  page = 1,
  pageSize = 25,
}: {
  scopedWorkspaceIds: readonly string[];
  isConsolidated: boolean;
  period?: string | null;
  compare?: string | null;
  from?: string | null;
  to?: string | null;
  ws?: string | null;
  direction?: string | null;
  category?: string | null;
  personId?: string | null;
  projectId?: string | null;
  method?: string | null;
  q?: string | null;
  sortBy?: string | null;
  sortDir?: string | null;
  page?: number;
  pageSize?: number;
}): ValidatedReportFilters {
  const cleanWs = (ws ?? "all").trim();
  const allowedWs = new Set(scopedWorkspaceIds);

  if (cleanWs !== "all") {
    if (!UUID_RE.test(cleanWs) || !allowedWs.has(cleanWs)) {
      return {
        ok: false,
        errorMessage: "Requested workspace filter is not authorized for your scope.",
        preset: "month",
        compareMode: "previous_period",
        workspaceFilterId: "all",
        targetWorkspaceIds: [],
        direction: "all",
        category: "all",
        personId: "all",
        projectId: "all",
        paymentMethod: "all",
        search: "",
        sortBy: "transaction_date",
        sortDir: "desc",
        page: 1,
        pageSize: 25,
      };
    }
  }

  const targetWorkspaceIds =
    isConsolidated && cleanWs !== "all"
      ? [cleanWs]
      : [...scopedWorkspaceIds];

  const cleanPersonId = (personId ?? "all").trim();
  if (cleanPersonId !== "all" && !UUID_RE.test(cleanPersonId)) {
    return {
      ok: false,
      errorMessage: "Invalid person filter parameter.",
      preset: "month",
      compareMode: "previous_period",
      workspaceFilterId: cleanWs,
      targetWorkspaceIds: [],
      direction: "all",
      category: "all",
      personId: "all",
      projectId: "all",
      paymentMethod: "all",
      search: "",
      sortBy: "transaction_date",
      sortDir: "desc",
      page: 1,
      pageSize: 25,
    };
  }

  const cleanProjectId = (projectId ?? "all").trim();
  if (cleanProjectId !== "all" && !UUID_RE.test(cleanProjectId)) {
    return {
      ok: false,
      errorMessage: "Invalid project filter parameter.",
      preset: "month",
      compareMode: "previous_period",
      workspaceFilterId: cleanWs,
      targetWorkspaceIds: [],
      direction: "all",
      category: "all",
      personId: "all",
      projectId: "all",
      paymentMethod: "all",
      search: "",
      sortBy: "transaction_date",
      sortDir: "desc",
      page: 1,
      pageSize: 25,
    };
  }

  const cleanPreset = VALID_REPORT_PRESETS.has(period as DateRangePreset)
    ? (period as DateRangePreset)
    : "month";

  const cleanCompare = VALID_COMPARE_MODES.has(compare as ComparisonMode)
    ? (compare as ComparisonMode)
    : "previous_period";

  const cleanDir: ReportDirectionFilter =
    direction === "in" || direction === "out" ? direction : "all";

  const cleanMethod =
    method && method !== "all" && VALID_PAYMENT_METHODS.has(method.trim())
      ? method.trim()
      : "all";

  const cleanCategory =
    category && category.trim() && category.trim() !== "all"
      ? category.trim().slice(0, 80)
      : "all";

  const cleanSortBy: ReportSortField = VALID_REPORT_SORT_FIELDS.has(
    sortBy as ReportSortField,
  )
    ? (sortBy as ReportSortField)
    : "transaction_date";

  const cleanSortDir: ReportSortDir = sortDir === "asc" ? "asc" : "desc";

  return {
    ok: true,
    preset: cleanPreset,
    compareMode: cleanCompare,
    customFrom: from?.trim() || undefined,
    customTo: to?.trim() || undefined,
    workspaceFilterId: isConsolidated ? cleanWs : "all",
    targetWorkspaceIds,
    direction: cleanDir,
    category: cleanCategory,
    personId: cleanPersonId,
    projectId: cleanProjectId,
    paymentMethod: cleanMethod,
    search: (q ?? "").trim().slice(0, 120),
    sortBy: cleanSortBy,
    sortDir: cleanSortDir,
    page: Math.max(1, Math.floor(Number.isFinite(page) ? page : 1)),
    pageSize: Math.min(50, Math.max(10, Math.floor(Number.isFinite(pageSize) ? pageSize : 25))),
  };
}

/**
 * Prevents CSV/Excel formula injection (DDE / = / + / - / @ / tab / CR attacks).
 */
export function neutralizeSpreadsheetFormula(raw: string): string {
  if (/^\s*[=+\-@\t\r]/.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

export type SpreadsheetCell = string | number | boolean | null | undefined;

export function escapeCsvCell(value: SpreadsheetCell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  const safe = neutralizeSpreadsheetFormula(String(value));
  if (
    safe.includes(",") ||
    safe.includes('"') ||
    safe.includes("\n") ||
    safe.includes("\r")
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Emits a UTF-8 BOM RFC-4180 CSV document safe for Excel and localized ₹ symbols.
 */
export function buildCsvDocument(
  headers: readonly string[],
  rows: ReadonlyArray<readonly SpreadsheetCell[]>,
): string {
  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(",")];
  for (const row of rows) {
    lines.push(row.map((cell) => escapeCsvCell(cell)).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeWorksheetName(name: string): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, " ").trim() || "Report";
  return cleaned.slice(0, 31);
}

export interface ExcelWorksheetInput {
  name: string;
  headers: readonly string[];
  rows: ReadonlyArray<readonly SpreadsheetCell[]>;
}

/**
 * Generates an Excel-compatible SpreadsheetML 2003 XML (.xls) workbook supporting
 * multiple tabs, strictly typed Number/String cells, and formula injection prevention.
 */
export function buildExcelWorkbookXml(
  sheets: readonly ExcelWorksheetInput[],
): string {
  const parts: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"',
    ' xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    "<Styles>",
    '<Style ss:ID="Header"><Font ss:Bold="1"/><Interior ss:Color="#F4F1EA" ss:Pattern="Solid"/></Style>',
    "</Styles>",
  ];

  const usedNames = new Set<string>();
  for (const sheet of sheets) {
    let sheetName = sanitizeWorksheetName(sheet.name);
    let idx = 2;
    while (usedNames.has(sheetName)) {
      const suffix = ` ${idx}`;
      sheetName = `${sanitizeWorksheetName(sheet.name).slice(0, 31 - suffix.length)}${suffix}`;
      idx += 1;
    }
    usedNames.add(sheetName);

    parts.push(`<Worksheet ss:Name="${escapeXmlText(sheetName)}"><Table>`);
    parts.push("<Row>");
    for (const h of sheet.headers) {
      parts.push(
        `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXmlText(
          neutralizeSpreadsheetFormula(h),
        )}</Data></Cell>`,
      );
    }
    parts.push("</Row>");

    for (const row of sheet.rows) {
      parts.push("<Row>");
      for (const cell of row) {
        if (cell === null || cell === undefined || cell === "") {
          parts.push('<Cell><Data ss:Type="String"></Data></Cell>');
        } else if (typeof cell === "number" && Number.isFinite(cell)) {
          parts.push(`<Cell><Data ss:Type="Number">${cell}</Data></Cell>`);
        } else if (typeof cell === "boolean") {
          parts.push(
            `<Cell><Data ss:Type="String">${cell ? "Yes" : "No"}</Data></Cell>`,
          );
        } else {
          const safe = neutralizeSpreadsheetFormula(String(cell));
          parts.push(
            `<Cell><Data ss:Type="String">${escapeXmlText(safe)}</Data></Cell>`,
          );
        }
      }
      parts.push("</Row>");
    }

    parts.push("</Table></Worksheet>");
  }

  parts.push("</Workbook>");
  return parts.join("\n");
}

