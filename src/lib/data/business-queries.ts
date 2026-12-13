import "server-only";
import {
  classifyQueryErrors,
  isMissingColumnError,
  isMissingRelationOrFunctionError,
} from "@/lib/data/query-error-utils";
import {
  fromPaise,
  isSettledPaymentStatus,
  resolveDateBounds,
  summarizeTransactions,
  toPaise,
} from "@/lib/finance/financial-rules";
import { resolveTransactionPersonName } from "@/lib/finance/transaction-display";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  computePropertyLandFinanceSummary,
  type PropertyLandFinanceSummary,
} from "@/lib/properties/land-finance";
import { getFolderHierarchyStats } from "@/lib/documents/folders";
import {
  normalizeAuditRecord,
  resolveAuditQueryFilters,
  type AuditActionKind,
  type AuditModuleKey,
} from "@/lib/audit/audit-log-utils";
import {
  evaluatePermanentDeleteEligibility,
  filterAndSortRecycleBinItems,
  resolveRecycleBinFilters,
  type RecycleBinItem,
} from "@/lib/recycle-bin/recycle-bin-utils";
import {
  decodeRolesAndTags,
  parseCustomCategoriesFromSettings,
  parseDocumentCategoriesFromSettings,
  parseDocumentCategoryAssignmentsFromSettings,
  parseVoucherBrandingFromSettings,
} from "@/lib/validation/business-schemas";
import type {
  ApprovalDecisionRecord,
  ApprovalPolicyRecord,
  ApprovalRequestRecord,
  AuditLogItem,
  BudgetPeriodRecord,
  BudgetRecord,
  ComparisonMode,
  DateRangePreset,
  DeletedDocumentRecord,
  DeletedFolderRecord,
  DocumentAssociationRecord,
  DocumentCategory,
  DocumentCollectionRecord,
  DocumentFolderRecord,
  DocumentFolderScopeType,
  DocumentMetadataRecord,
  DocumentSection,
  LeadActivityRecord,
  LeadRecord,
  ProjectFolderRecord,
  PropertyAreaUnit,
  PropertyBudgetRecord,
  PropertyRecord,
  PropertyStatus,
  PropertyType,
  MoneyMethodBreakdownItem,
  MoneyReportingSummary,
  MoneySourceBreakdownItem,
  MonthlyCashFlowPoint,
  NoteRecord,
  NotificationRecord,
  ObligationRecord,
  PaymentMethod,
  PersonRecord,
  PersonRole,
  PersonUpiRecord,
  PersonWorkspaceAssociation,
  PersonWorkspaceFinancialBreakdown,
  ProjectRecord,
  RecurringOccurrenceRecord,
  RecurringScheduleRecord,
  ReminderRecord,
  TaskRecord,
  TransactionRecord,
  Workspace,
  WorkspaceCustomCategory,
  WorkspaceDocumentCategory,
  WorkspaceVoucherBranding,
} from "@/types/workspace";
import {
  sanitizeInternalActionHref,
  sortNotificationsByPriority,
  type NotificationCategory,
  type NotificationEntityType,
  type NotificationEventType,
  type NotificationSeverity,
  type ReminderLinkableEntityType,
  type ReminderPriority,
  type ReminderStatus,
} from "@/lib/notifications/notification-utils";
import {
  buildCategoryReportRows,
  computePeriodComparison,
  type CategoryComparisonRow,
  type PeriodComparisonMetric,
  type ReportDirectionFilter,
  type ReportSortDir,
  type ReportSortField,
} from "@/lib/reports/report-utils";
import {
  calculateBudgetActualsFromTransactions,
  evaluateBudgetUsage,
  getTodayIstCalendarYmd,
  summarizeBudgetPortfolio,
  type BudgetHealthTone,
  type BudgetKind,
  type BudgetPeriodType,
  type BudgetPortfolioSummary,
  type BudgetScopeType,
  type BudgetStatus,
} from "@/lib/budgets/budget-utils";
import {
  evaluateMakerCheckerDecisionEligibility,
  type ApprovalAmountTier,
  type ApprovalDecisionAction,
  type ApprovalOperationType,
  type ApprovalPolicyOperationType,
  type ApprovalRequestStatus,
  type EligibleApproverRole,
  type WorkspaceMemberRole,
} from "@/lib/approvals/approval-utils";

export { resolveDateBounds };

export interface QueryResult<T> {
  data: T;
  schemaPending: boolean;
  errorMessage?: string;
}

function isMissingSchemaError(
  error: { code?: string; message?: string } | null,
): boolean {
  return isMissingRelationOrFunctionError(error);
}

/**
 * Runs a query excluding soft-deleted rows (`deleted_at IS NULL`) when column exists,
 * falling back cleanly if Migration 010 has not yet been applied in the environment.
 */
async function runExcludingRecycled<
  T extends { error: { code?: string; message?: string } | null },
>(buildQuery: (filterActive: boolean) => PromiseLike<T>): Promise<T> {
  const first = await buildQuery(true);
  if (first.error && isMissingColumnError(first.error)) {
    return buildQuery(false);
  }
  return first;
}

const PEOPLE_EXTENDED_COLUMNS =
  "id, workspace_id, full_name, country_code, mobile, email, roles, city, notes, business_name, gstin, tags, last_contacted_at, created_at";
const PEOPLE_BASE_COLUMNS =
  "id, workspace_id, full_name, mobile, email, roles, city, notes, tags, last_contacted_at, created_at";

const UPI_EXTENDED_COLUMNS =
  "id, workspace_id, person_id, upi_id, display_name, label, is_active, is_default, qr_document_id, created_at";
const UPI_BASE_COLUMNS =
  "id, workspace_id, person_id, upi_id, label, is_active, is_default, qr_document_id, created_at";

type ServerSupabaseClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

interface PeopleDirectoryDbRow {
  id: string;
  workspace_id: string;
  full_name: string;
  country_code?: string | null;
  mobile: string | null;
  email: string | null;
  roles: string[] | null;
  city: string | null;
  notes: string | null;
  business_name?: string | null;
  gstin?: string | null;
  tags: string[] | null;
  last_contacted_at: string | null;
  created_at: string;
}

interface ActiveUpiDbRow {
  id: string;
  workspace_id: string;
  person_id: string;
  upi_id: string;
  display_name?: string | null;
  label: string | null;
  is_active: boolean;
  is_default: boolean;
  qr_document_id: string | null;
  created_at: string;
}

async function fetchPeopleDirectoryRows(
  supabase: ServerSupabaseClient,
  options?: { workspaceIds?: string[]; limit?: number },
) {
  const buildQuery = (columns: string) => {
    let q = supabase
      .from("people")
      .select(columns)
      .order("created_at", { ascending: false });
    if (options?.workspaceIds && options.workspaceIds.length > 0) {
      q = q.in("workspace_id", options.workspaceIds);
    }
    if (options?.limit) {
      q = q.limit(options.limit);
    }
    return q.returns<PeopleDirectoryDbRow[]>();
  };

  const extRes = await buildQuery(PEOPLE_EXTENDED_COLUMNS);
  if (isMissingColumnError(extRes.error)) {
    return buildQuery(PEOPLE_BASE_COLUMNS);
  }
  return extRes;
}

async function fetchActiveUpiRows(
  supabase: ServerSupabaseClient,
  scopedWorkspaceIds: string[],
) {
  const buildQuery = (columns: string) =>
    supabase
      .from("person_upi_accounts")
      .select(columns)
      .in("workspace_id", scopedWorkspaceIds)
      .eq("is_active", true)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: false })
      .returns<ActiveUpiDbRow[]>();

  const extRes = await buildQuery(UPI_EXTENDED_COLUMNS);
  if (isMissingColumnError(extRes.error)) {
    return buildQuery(UPI_BASE_COLUMNS);
  }
  return extRes;
}

function toExactRupees(value: number | string | null | undefined): number {
  return fromPaise(toPaise(value));
}

function workspaceLookup(workspaces: Workspace[]): Map<string, Workspace> {
  const map = new Map<string, Workspace>();
  for (const ws of workspaces) {
    if (ws.kind !== "consolidated") {
      map.set(ws.id, ws);
    }
  }
  return map;
}

export async function getPeopleList(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<PersonRecord[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [peopleRes, linksRes, totalsRes, upiRes] = await Promise.all([
    fetchPeopleDirectoryRows(supabase),
    supabase
      .from("person_workspace_links")
      .select(
        "id, person_id, workspace_id, roles, company_notes, tags, is_active, associated_at, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds),
    supabase.rpc("get_people_financial_totals", {
      p_workspace_ids: scopedWorkspaceIds,
    }),
    fetchActiveUpiRows(supabase, scopedWorkspaceIds),
  ]);

  const linksMissingTable = isMissingRelationOrFunctionError(linksRes.error);
  const queryDiag = classifyQueryErrors([
    peopleRes.error,
    totalsRes.error,
    upiRes.error,
    linksMissingTable ? null : linksRes.error,
  ]);

  if (queryDiag.schemaPending || queryDiag.errorMessage) {
    return {
      data: [],
      schemaPending: queryDiag.schemaPending,
      errorMessage:
        queryDiag.errorMessage ?? "Unable to load People Directory records.",
    };
  }

  const scopedSet = new Set(scopedWorkspaceIds);
  const linksByPerson = new Map<string, PersonWorkspaceAssociation[]>();
  const linksSupported = !linksRes.error;

  const upisByPerson = new Map<string, PersonUpiRecord[]>();
  if (!upiRes.error) {
    for (const u of upiRes.data ?? []) {
      const list = upisByPerson.get(u.person_id) ?? [];
      list.push({
        id: u.id,
        workspaceId: u.workspace_id,
        personId: u.person_id,
        upiId: u.upi_id,
        displayName: (u as { display_name?: string | null }).display_name ?? null,
        label: u.label,
        isActive: u.is_active,
        isDefault: u.is_default,
        qrDocumentId: u.qr_document_id,
        createdAt: u.created_at,
      });
      upisByPerson.set(u.person_id, list);
    }
  }

  if (linksSupported) {
    for (const link of linksRes.data ?? []) {
      const ws = wsMap.get(link.workspace_id);
      const decodedLink = decodeRolesAndTags(link.roles, link.tags);
      const list = linksByPerson.get(link.person_id) ?? [];
      list.push({
        id: link.id,
        personId: link.person_id,
        workspaceId: link.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        workspaceKind: ws?.kind === "personal" ? "personal" : "company",
        roles: decodedLink.roles as PersonRole[],
        companyNotes: link.company_notes ?? null,
        tags: decodedLink.tags,
        isActive: link.is_active ?? true,
        associatedAt: link.associated_at ?? link.created_at,
      });
      linksByPerson.set(link.person_id, list);
    }
  }

  const totals = new Map<
    string,
    {
      received: number;
      paid: number;
      pendingReceived: number;
      pendingPaid: number;
      lastTx: string | null;
    }
  >();

  for (const row of (totalsRes.data ?? []) as {
    person_id: string;
    total_received: number | string;
    total_paid: number | string;
    pending_received: number | string;
    pending_paid: number | string;
    last_transaction_at: string | null;
  }[]) {
    if (!row.person_id) continue;
    totals.set(row.person_id, {
      received: toExactRupees(row.total_received),
      paid: toExactRupees(row.total_paid),
      pendingReceived: toExactRupees(row.pending_received),
      pendingPaid: toExactRupees(row.pending_paid),
      lastTx: row.last_transaction_at,
    });
  }

  const records: PersonRecord[] = [];
  for (const p of peopleRes.data ?? []) {
    const personLinks = linksByPerson.get(p.id) ?? [];
    const activeLinks = personLinks.filter((l) => l.isActive);
    const hasExplicitPrimaryLink = personLinks.some(
      (l) => l.workspaceId === p.workspace_id,
    );
    const belongsToScope = linksSupported
      ? activeLinks.some((l) => scopedSet.has(l.workspaceId)) ||
      (!hasExplicitPrimaryLink && scopedSet.has(p.workspace_id))
      : scopedSet.has(p.workspace_id);

    if (!belongsToScope) continue;

    const fallbackWs = wsMap.get(p.workspace_id);
    const decodedPrimary = decodeRolesAndTags(p.roles, p.tags);
    const associations: PersonWorkspaceAssociation[] =
      linksSupported && activeLinks.length > 0
        ? activeLinks
        : [
          {
            personId: p.id,
            workspaceId: p.workspace_id,
            workspaceName: fallbackWs?.name ?? "Workspace",
            workspaceKind:
              fallbackWs?.kind === "personal" ? "personal" : "company",
            roles: decodedPrimary.roles as PersonRole[],
            companyNotes: p.notes ?? null,
            tags: decodedPrimary.tags,
            isActive: true,
            associatedAt: p.created_at,
          },
        ];

    const combinedRoles = Array.from(
      new Set([
        ...(linksSupported && activeLinks.length > 0
          ? activeLinks.flatMap((a) => a.roles)
          : decodedPrimary.roles),
        ...(decodedPrimary.roles.includes("friend") ? (["friend"] as PersonRole[]) : []),
      ]),
    );

    const agg = totals.get(p.id) ?? {
      received: 0,
      paid: 0,
      pendingReceived: 0,
      pendingPaid: 0,
      lastTx: null,
    };

    records.push({
      id: p.id,
      workspaceId: p.workspace_id,
      workspaceName: fallbackWs?.name ?? "Workspace",
      fullName: p.full_name,
      countryCode: (p as { country_code?: string }).country_code ?? "+91",
      mobile: p.mobile,
      alternatePhone: null,
      email: p.email,
      roles: combinedRoles,
      address: null,
      city: p.city,
      notes: p.notes,
      generalNotes: p.notes ?? null,
      businessName: (p as { business_name?: string | null }).business_name ?? null,
      gstin: (p as { gstin?: string | null }).gstin ?? null,
      tags: decodedPrimary.tags,
      lastContactedAt: p.last_contacted_at,
      createdAt: p.created_at,
      totalReceived: agg.received,
      totalPaid: agg.paid,
      pendingReceived: agg.pendingReceived,
      pendingPaid: agg.pendingPaid,
      lastTransactionAt: agg.lastTx,
      associations,
      upiAccounts: upisByPerson.get(p.id) ?? [],
    });
  }

  return { data: records, schemaPending: false };
}

export async function getPersonDetail(
  personId: string,
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<
  QueryResult<{
    person: PersonRecord | null;
    transactions: TransactionRecord[];
    obligations: ObligationRecord[];
    leads: LeadRecord[];
    upiAccounts: PersonUpiRecord[];
    notes: NoteRecord[];
    documents: DocumentMetadataRecord[];
    workspaceBreakdown: PersonWorkspaceFinancialBreakdown[];
  }>
> {
  const empty = {
    person: null,
    transactions: [],
    obligations: [],
    leads: [],
    upiAccounts: [],
    notes: [],
    documents: [],
    workspaceBreakdown: [],
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const scopedSet = new Set(scopedWorkspaceIds);

  const { data: personRow, error: personErr } = await supabase
    .from("people")
    .select("*")
    .eq("id", personId)
    .maybeSingle();

  if (personErr) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(personErr),
      errorMessage: personErr.message,
    };
  }
  if (!personRow) {
    return { data: empty, schemaPending: false };
  }

  const [txRes, obRes, leadRes, upiRes, noteRes, docRes, linksRes] =
    await Promise.all([
      runExcludingRecycled((activeOnly) => {
        let q = supabase
          .from("transactions")
          .select("*, projects(name)")
          .eq("person_id", personId)
          .in("workspace_id", scopedWorkspaceIds);
        if (activeOnly) q = q.is("deleted_at", null);
        return q.order("transaction_date", { ascending: false });
      }),
      supabase
        .from("payment_obligations")
        .select("*")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("created_at", { ascending: false }),
      supabase
        .from("leads")
        .select("*")
        .eq("linked_person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("created_at", { ascending: false }),
      supabase
        .from("person_upi_accounts")
        .select("*")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("is_default", { ascending: false })
        .order("created_at", { ascending: false }),
      supabase
        .from("notes")
        .select("*")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("created_at", { ascending: false }),
      runExcludingRecycled((activeOnly) => {
        let q = supabase
          .from("document_metadata")
          .select("*")
          .eq("person_id", personId)
          .in("workspace_id", scopedWorkspaceIds);
        if (activeOnly) q = q.is("deleted_at", null);
        return q.order("created_at", { ascending: false });
      }),
      supabase
        .from("person_workspace_links")
        .select("*")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("associated_at", { ascending: true }),
    ]);

  const linksMissingTable = isMissingRelationOrFunctionError(linksRes.error);
  const childDiag = classifyQueryErrors([
    txRes.error,
    obRes.error,
    leadRes.error,
    upiRes.error,
    noteRes.error,
    docRes.error,
    linksMissingTable ? null : linksRes.error,
  ]);
  if (childDiag.schemaPending || childDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: childDiag.schemaPending,
      errorMessage:
        childDiag.errorMessage ?? "Unable to load contact activity records.",
    };
  }

  const linksSupported = !linksRes.error;
  const scopedLinks = linksSupported ? (linksRes.data ?? []) : [];
  const hasScopedAccess =
    scopedSet.has(personRow.workspace_id) ||
    scopedLinks.length > 0 ||
    (txRes.data ?? []).length > 0;

  if (!hasScopedAccess) {
    return { data: empty, schemaPending: false };
  }

  const ws = wsMap.get(personRow.workspace_id);

  const txDocsMap = new Map<
    string,
    { id: string; title: string; fileName: string; fileSizeBytes: number }[]
  >();
  for (const d of docRes.data ?? []) {
    if (!d.transaction_id) continue;
    const list = txDocsMap.get(d.transaction_id) ?? [];
    list.push({
      id: d.id,
      title: d.title,
      fileName: d.file_name,
      fileSizeBytes: Number(d.file_size_bytes),
    });
    txDocsMap.set(d.transaction_id, list);
  }

  const transactions: TransactionRecord[] = (txRes.data ?? []).map((tx) => {
    const txWs = wsMap.get(tx.workspace_id);
    const amt = toExactRupees(tx.amount);
    const proj = tx.projects as { name?: string } | null;
    return {
      id: tx.id,
      workspaceId: tx.workspace_id,
      workspaceName: txWs?.name ?? "Workspace",
      workspaceKind: txWs?.kind === "personal" ? "personal" : "company",
      personId: tx.person_id,
      personName: personRow.full_name,
      projectId: tx.project_id,
      projectName: proj?.name ?? null,
      obligationId: tx.obligation_id,
      direction: tx.direction,
      amount: amt,
      currency: tx.currency,
      transactionDate: tx.transaction_date,
      purpose: tx.purpose,
      category: tx.category,
      paymentMethod: tx.payment_method,
      referenceNumber: tx.reference_number,
      status: tx.status,
      notes: tx.notes,
      documents: txDocsMap.get(tx.id) ?? [],
      createdAt: tx.created_at,
    };
  });

  const txSummary = summarizeTransactions(transactions);
  const decodedPersonPrimary = decodeRolesAndTags(
    personRow.roles,
    personRow.tags,
  );

  const associations: PersonWorkspaceAssociation[] =
    linksSupported && scopedLinks.length > 0
      ? scopedLinks.map((link) => {
        const lWs = wsMap.get(link.workspace_id);
        const decodedLink = decodeRolesAndTags(link.roles, link.tags);
        return {
          id: link.id,
          personId: link.person_id,
          workspaceId: link.workspace_id,
          workspaceName: lWs?.name ?? "Workspace",
          workspaceKind: lWs?.kind === "personal" ? "personal" : "company",
          roles: decodedLink.roles as PersonRole[],
          companyNotes: link.company_notes ?? null,
          tags: decodedLink.tags,
          isActive: link.is_active ?? true,
          associatedAt: link.associated_at ?? link.created_at,
        };
      })
      : scopedSet.has(personRow.workspace_id)
        ? [
          {
            personId: personRow.id,
            workspaceId: personRow.workspace_id,
            workspaceName: ws?.name ?? "Workspace",
            workspaceKind: ws?.kind === "personal" ? "personal" : "company",
            roles: decodedPersonPrimary.roles as PersonRole[],
            companyNotes: personRow.notes ?? null,
            tags: decodedPersonPrimary.tags,
            isActive: true,
            associatedAt: personRow.created_at,
          },
        ]
        : [];

  const wsIdsForBreakdown = Array.from(
    new Set([
      ...associations.map((a) => a.workspaceId),
      ...transactions.map((t) => t.workspaceId),
    ]),
  ).filter((wsId) => scopedSet.has(wsId));

  const workspaceBreakdown: PersonWorkspaceFinancialBreakdown[] =
    wsIdsForBreakdown.map((wsId) => {
      const wsInfo = wsMap.get(wsId);
      const wsTx = transactions.filter((t) => t.workspaceId === wsId);
      const wsSum = summarizeTransactions(wsTx);
      return {
        workspaceId: wsId,
        workspaceName: wsInfo?.name ?? "Workspace",
        workspaceKind: wsInfo?.kind === "personal" ? "personal" : "company",
        totalReceived: wsSum.actualIn,
        totalPaid: wsSum.actualOut,
        pendingReceived: wsSum.pendingIn,
        pendingPaid: wsSum.pendingOut,
        txCount: wsTx.filter((t) => t.status !== "cancelled").length,
        lastTransactionAt: wsSum.lastSettledAt,
      };
    });

  const combinedRoles = Array.from(
    new Set([
      ...(linksSupported && scopedLinks.length > 0
        ? associations.flatMap((a) => a.roles)
        : decodedPersonPrimary.roles),
      ...(decodedPersonPrimary.roles.includes("friend")
        ? (["friend"] as PersonRole[])
        : []),
    ]),
  );

  const person: PersonRecord = {
    id: personRow.id,
    workspaceId: personRow.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    fullName: personRow.full_name,
    countryCode: (personRow as { country_code?: string }).country_code ?? "+91",
    mobile: personRow.mobile,
    alternatePhone: personRow.alternate_phone,
    email: personRow.email,
    roles: combinedRoles,
    address: personRow.address,
    city: personRow.city,
    notes: personRow.notes,
    generalNotes:
      (personRow as { general_notes?: string | null }).general_notes ??
      personRow.notes ??
      null,
    businessName:
      (personRow as { business_name?: string | null }).business_name ?? null,
    gstin: (personRow as { gstin?: string | null }).gstin ?? null,
    tags: decodedPersonPrimary.tags,
    lastContactedAt: personRow.last_contacted_at,
    createdAt: personRow.created_at,
    totalReceived: txSummary.actualIn,
    totalPaid: txSummary.actualOut,
    pendingReceived: txSummary.pendingIn,
    pendingPaid: txSummary.pendingOut,
    lastTransactionAt: txSummary.lastSettledAt,
    associations,
  };

  return {
    schemaPending: false,
    data: {
      person,
      transactions,
      obligations: (obRes.data ?? []).map((o) => {
        const oWs = wsMap.get(o.workspace_id);
        return {
          id: o.id,
          workspaceId: o.workspace_id,
          workspaceName: oWs?.name ?? "Workspace",
          personId: o.person_id,
          personName: personRow.full_name,
          projectId: o.project_id,
          direction: o.direction,
          title: o.title,
          expectedAmount: Number(o.expected_amount),
          settledAmount: Number(o.settled_amount),
          remainingAmount: Math.max(
            0,
            Number(o.expected_amount) - Number(o.settled_amount),
          ),
          dueDate: o.due_date,
          status: o.status,
          notes: o.notes,
          createdAt: o.created_at,
        };
      }),
      leads: (leadRes.data ?? []).map((l) => {
        const lWs = wsMap.get(l.workspace_id);
        return {
          id: l.id,
          workspaceId: l.workspace_id,
          workspaceName: lWs?.name ?? "Workspace",
          linkedPersonId: l.linked_person_id,
          leadName: l.lead_name,
          mobile: l.mobile,
          email: l.email,
          source: l.source,
          interest: l.interest,
          requirements: l.requirements,
          location: l.location,
          budget: l.budget !== null ? Number(l.budget) : null,
          expectedValue:
            l.expected_value !== null ? Number(l.expected_value) : null,
          priority: l.priority,
          stage: l.stage,
          nextFollowUpAt: l.next_follow_up_at,
          notes: l.notes,
          convertedAt: l.converted_at,
          createdAt: l.created_at,
        };
      }),
      upiAccounts: (upiRes.data ?? []).map((u) => ({
        id: u.id,
        workspaceId: u.workspace_id,
        personId: u.person_id,
        upiId: u.upi_id,
        displayName: (u as { display_name?: string | null }).display_name ?? null,
        label: u.label,
        isActive: u.is_active,
        isDefault: u.is_default,
        qrDocumentId: u.qr_document_id,
        createdAt: u.created_at,
      })),
      notes: (noteRes.data ?? []).map((n) => {
        const nWs = wsMap.get(n.workspace_id);
        return {
          id: n.id,
          workspaceId: n.workspace_id,
          workspaceName: nWs?.name ?? "Workspace",
          title: n.title,
          content: n.content,
          personId: n.person_id,
          leadId: n.lead_id,
          projectId: n.project_id,
          createdAt: n.created_at,
        };
      }),
      documents: (docRes.data ?? []).map((d) => {
        const dWs = wsMap.get(d.workspace_id);
        return {
          id: d.id,
          workspaceId: d.workspace_id,
          workspaceName: dWs?.name ?? "Workspace",
          category: d.category,
          title: d.title,
          fileName: d.file_name,
          mimeType: d.mime_type,
          fileSizeBytes: Number(d.file_size_bytes),
          r2ObjectKey: (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
          storageProvider:
            (d as { storage_provider?: string }).storage_provider === "supabase"
              ? "supabase"
              : "r2",
          storageObjectKey:
            (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
          personId: d.person_id,
          personName: personRow.full_name,
          transactionId: d.transaction_id,
          projectId: d.project_id,
          createdAt: d.created_at,
        };
      }),
      workspaceBreakdown,
    },
  };
}



export interface MoneyLedgerSummary {
  actualIn: number;
  actualOut: number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  pendingCount: number;
}

export async function getWorkspaceCustomCategoriesMap(
  workspaceIds: string[],
): Promise<Record<string, WorkspaceCustomCategory[]>> {
  const result: Record<string, WorkspaceCustomCategory[]> = {};
  if (workspaceIds.length === 0) return result;

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("workspace_settings")
    .select("workspace_id, settings")
    .in("workspace_id", workspaceIds);

  for (const row of data ?? []) {
    result[row.workspace_id] = parseCustomCategoriesFromSettings(
      row.workspace_id,
      row.settings,
    );
  }
  return result;
}

export async function getWorkspaceVoucherBrandingMap(
  workspaceIds: string[],
): Promise<Record<string, WorkspaceVoucherBranding>> {
  const result: Record<string, WorkspaceVoucherBranding> = {};
  if (workspaceIds.length === 0) return result;

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("workspace_settings")
    .select("workspace_id, settings")
    .in("workspace_id", workspaceIds);

  for (const wsId of workspaceIds) {
    result[wsId] = parseVoucherBrandingFromSettings(wsId, null);
  }

  for (const row of data ?? []) {
    result[row.workspace_id] = parseVoucherBrandingFromSettings(
      row.workspace_id,
      row.settings,
    );
  }
  return result;
}

export async function getMonthlyCashFlowOnly(
  scopedWorkspaceIds: string[],
  months: 6 | 12 = 6,
): Promise<QueryResult<MonthlyCashFlowPoint[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const now = new Date();
  const since = new Date(
    now.getFullYear(),
    now.getMonth() - (months - 1),
    1,
    0,
    0,
    0,
    0,
  );
  const until = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
    23,
    59,
    59,
    999,
  );

  const monthlyRes = await supabase.rpc("get_monthly_cashflow_series", {
    p_workspace_ids: scopedWorkspaceIds,
    p_since: since.toISOString(),
    p_until: until.toISOString(),
    p_tz: "Asia/Kolkata",
  });

  const diag = classifyQueryErrors([monthlyRes.error]);
  if (diag.schemaPending || diag.errorMessage) {
    return {
      data: [],
      schemaPending: diag.schemaPending,
      errorMessage:
        diag.errorMessage ?? "Unable to load monthly cash flow series.",
    };
  }

  const monthBuckets = new Map<
    string,
    { label: string; received: number; paid: number }
  >();
  for (let i = months - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-IN", { month: "short" });
    monthBuckets.set(key, { label, received: 0, paid: 0 });
  }
  for (const mRow of (monthlyRes.data ?? []) as {
    month_key: string;
    received: number | string;
    paid: number | string;
  }[]) {
    const bucket = monthBuckets.get(mRow.month_key);
    if (bucket) {
      bucket.received = toExactRupees(mRow.received);
      bucket.paid = toExactRupees(mRow.paid);
    }
  }

  return {
    schemaPending: false,
    data: Array.from(monthBuckets.values()).map((b) => ({
      month: b.label,
      received: b.received,
      paid: b.paid,
    })),
  };
}

export async function getMoneyReportingData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  preset: DateRangePreset = "month",
  customFrom?: string,
  customTo?: string,
): Promise<QueryResult<MoneyReportingSummary>> {
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const emptyReporting: MoneyReportingSummary = {
    preset,
    periodLabel: bounds.label,
    totalCashPosition: 0,
    receivedInPeriod: 0,
    paidInPeriod: 0,
    netCashFlow: 0,
    prevReceivedInPeriod: 0,
    prevPaidInPeriod: 0,
    pendingInPeriod: 0,
    pendingOutPeriod: 0,
    pendingInTotal: 0,
    pendingOutTotal: 0,
    pendingCount: 0,
    totalReceivables: 0,
    receivablesCount: 0,
    totalPayables: 0,
    payablesCount: 0,
    monthlyCashFlow: [],
    sourceBreakdown: [],
    methodBreakdown: [],
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: emptyReporting, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const now = new Date();
  const twelveMonthsAgo = new Date(
    now.getFullYear(),
    now.getMonth() - 11,
    1,
    0,
    0,
    0,
    0,
  );
  const endOfCurrentMonth = new Date(
    now.getFullYear(),
    now.getMonth() + 1,
    0,
    23,
    59,
    59,
    999,
  );

  const [aggRes, allTimeAggRes, monthlyRes, periodTxRes] = await Promise.all([
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: scopedWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_prev_from: bounds.prevFromIso,
      p_prev_to: bounds.prevToIso,
    }),
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: scopedWorkspaceIds,
      p_from: null,
      p_to: null,
      p_prev_from: null,
      p_prev_to: null,
    }),
    supabase.rpc("get_monthly_cashflow_series", {
      p_workspace_ids: scopedWorkspaceIds,
      p_since: twelveMonthsAgo.toISOString(),
      p_until: endOfCurrentMonth.toISOString(),
      p_tz: "Asia/Kolkata",
    }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("transactions")
        .select("workspace_id, direction, amount, payment_method, status")
        .in("workspace_id", scopedWorkspaceIds)
        .gte("transaction_date", bounds.fromIso.slice(0, 10))
        .lte("transaction_date", bounds.toIso.slice(0, 10));
      if (activeOnly) q = q.is("deleted_at", null);
      return q.limit(2000);
    }),
  ]);

  const diag = classifyQueryErrors([
    aggRes.error,
    allTimeAggRes.error,
    monthlyRes.error,
    periodTxRes.error,
  ]);
  if (diag.schemaPending || diag.errorMessage) {
    return {
      data: emptyReporting,
      schemaPending: diag.schemaPending,
      errorMessage: diag.errorMessage ?? "Unable to load Money reporting data.",
    };
  }

  const aggRow = Array.isArray(aggRes.data) ? aggRes.data[0] : aggRes.data;
  const allTimeAggRow = Array.isArray(allTimeAggRes.data)
    ? allTimeAggRes.data[0]
    : allTimeAggRes.data;

  // Build 12-month bucket map fed by SQL numeric aggregation (supports 6M & 12M views)
  const monthBuckets = new Map<
    string,
    { label: string; received: number; paid: number }
  >();
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const label = d.toLocaleDateString("en-IN", { month: "short" });
    monthBuckets.set(key, { label, received: 0, paid: 0 });
  }
  for (const mRow of (monthlyRes.data ?? []) as {
    month_key: string;
    received: number | string;
    paid: number | string;
  }[]) {
    const bucket = monthBuckets.get(mRow.month_key);
    if (bucket) {
      bucket.received = toExactRupees(mRow.received);
      bucket.paid = toExactRupees(mRow.paid);
    }
  }

  const sourceAcc = new Map<
    string,
    {
      workspaceId: string;
      workspaceName: string;
      workspaceKind: "company" | "personal";
      receivedPaise: number;
      paidPaise: number;
      count: number;
    }
  >();
  for (const wsId of scopedWorkspaceIds) {
    const ws = wsMap.get(wsId);
    if (ws) {
      sourceAcc.set(wsId, {
        workspaceId: ws.id,
        workspaceName: ws.name,
        workspaceKind: ws.kind === "personal" ? "personal" : "company",
        receivedPaise: 0,
        paidPaise: 0,
        count: 0,
      });
    }
  }

  const methodAcc = new Map<
    PaymentMethod,
    {
      method: PaymentMethod;
      receivedPaise: number;
      paidPaise: number;
      count: number;
    }
  >();

  for (const row of periodTxRes.data ?? []) {
    if (!isSettledPaymentStatus(row.status)) continue;
    const paise = toPaise(row.amount);

    const src = sourceAcc.get(row.workspace_id);
    if (src) {
      if (row.direction === "in") src.receivedPaise += paise;
      else src.paidPaise += paise;
      src.count += 1;
    }

    const method = (row.payment_method ?? "other") as PaymentMethod;
    const mEntry = methodAcc.get(method) ?? {
      method,
      receivedPaise: 0,
      paidPaise: 0,
      count: 0,
    };
    if (row.direction === "in") mEntry.receivedPaise += paise;
    else mEntry.paidPaise += paise;
    mEntry.count += 1;
    methodAcc.set(method, mEntry);
  }

  const sourceBreakdown: MoneySourceBreakdownItem[] = Array.from(
    sourceAcc.values(),
  )
    .map((item) => ({
      workspaceId: item.workspaceId,
      workspaceName: item.workspaceName,
      workspaceKind: item.workspaceKind,
      received: fromPaise(item.receivedPaise),
      paid: fromPaise(item.paidPaise),
      net: fromPaise(item.receivedPaise - item.paidPaise),
      count: item.count,
    }))
    .sort((a, b) => {
      if (a.workspaceKind === "personal" && b.workspaceKind !== "personal") {
        return -1;
      }
      if (a.workspaceKind !== "personal" && b.workspaceKind === "personal") {
        return 1;
      }
      return b.received + b.paid - (a.received + a.paid);
    });

  const methodBreakdown: MoneyMethodBreakdownItem[] = Array.from(
    methodAcc.values(),
  )
    .map((item) => ({
      method: item.method,
      received: fromPaise(item.receivedPaise),
      paid: fromPaise(item.paidPaise),
      net: fromPaise(item.receivedPaise - item.paidPaise),
      count: item.count,
    }))
    .sort((a, b) => b.received + b.paid - (a.received + a.paid));

  return {
    schemaPending: false,
    data: {
      preset,
      periodLabel: bounds.label,
      totalCashPosition: allTimeAggRow
        ? toExactRupees(allTimeAggRow.net_cash_flow)
        : 0,
      receivedInPeriod: aggRow ? toExactRupees(aggRow.received_in_period) : 0,
      paidInPeriod: aggRow ? toExactRupees(aggRow.paid_in_period) : 0,
      netCashFlow: aggRow ? toExactRupees(aggRow.net_cash_flow) : 0,
      prevReceivedInPeriod: aggRow
        ? toExactRupees(aggRow.prev_received_in_period)
        : 0,
      prevPaidInPeriod: aggRow ? toExactRupees(aggRow.prev_paid_in_period) : 0,
      pendingInPeriod: aggRow ? toExactRupees(aggRow.pending_in_period) : 0,
      pendingOutPeriod: aggRow ? toExactRupees(aggRow.pending_out_period) : 0,
      pendingInTotal: aggRow ? toExactRupees(aggRow.pending_in_total) : 0,
      pendingOutTotal: aggRow ? toExactRupees(aggRow.pending_out_total) : 0,
      pendingCount: aggRow ? Number(aggRow.pending_tx_count ?? 0) : 0,
      totalReceivables: aggRow ? toExactRupees(aggRow.total_receivables) : 0,
      receivablesCount: aggRow ? Number(aggRow.receivables_count ?? 0) : 0,
      totalPayables: aggRow ? toExactRupees(aggRow.total_payables) : 0,
      payablesCount: aggRow ? Number(aggRow.payables_count ?? 0) : 0,
      monthlyCashFlow: Array.from(monthBuckets.values()).map((b) => ({
        month: b.label,
        received: b.received,
        paid: b.paid,
      })),
      sourceBreakdown,
      methodBreakdown,
    },
  };
}



export async function getMoneyData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<
  QueryResult<{
    transactions: TransactionRecord[];
    totalTransactionsCount: number;
    obligations: ObligationRecord[];
    people: {
      id: string;
      workspaceId: string;
      fullName: string;
      mobile: string | null;
      associatedWorkspaceIds: string[];
    }[];
    projects: { id: string; workspaceId: string; name: string }[];
    upiAccounts: PersonUpiRecord[];
    customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
    summary: MoneyLedgerSummary;
    reporting: MoneyReportingSummary;
  }>
> {
  const emptySummary: MoneyLedgerSummary = {
    actualIn: 0,
    actualOut: 0,
    netCashFlow: 0,
    pendingIn: 0,
    pendingOut: 0,
    pendingCount: 0,
  };
  const emptyReporting: MoneyReportingSummary = {
    preset: "month",
    periodLabel: "This Month",
    totalCashPosition: 0,
    receivedInPeriod: 0,
    paidInPeriod: 0,
    netCashFlow: 0,
    prevReceivedInPeriod: 0,
    prevPaidInPeriod: 0,
    pendingInPeriod: 0,
    pendingOutPeriod: 0,
    pendingInTotal: 0,
    pendingOutTotal: 0,
    pendingCount: 0,
    totalReceivables: 0,
    receivablesCount: 0,
    totalPayables: 0,
    payablesCount: 0,
    monthlyCashFlow: [],
    sourceBreakdown: [],
    methodBreakdown: [],
  };
  const empty = {
    transactions: [],
    totalTransactionsCount: 0,
    obligations: [],
    people: [],
    projects: [],
    upiAccounts: [],
    customCategoriesByWorkspace: {},
    summary: emptySummary,
    reporting: emptyReporting,
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [
    aggRes,
    reportingRes,
    txRes,
    obRes,
    peopleRes,
    linksRes,
    projRes,
    settingsRes,
  ] = await Promise.all([
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: scopedWorkspaceIds,
      p_from: null,
      p_to: null,
      p_prev_from: null,
      p_prev_to: null,
    }),
    getMoneyReportingData(scopedWorkspaceIds, workspaces, "month"),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("transactions")
        .select(
          "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
          { count: "exact" },
        )
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q
        .order("transaction_date", { ascending: false })
        .order("id", { ascending: false })
        .limit(50);
    }),
    supabase
      .from("payment_obligations")
      .select(
        "id, workspace_id, person_id, project_id, direction, title, expected_amount, settled_amount, due_date, status, notes, created_at, people(full_name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(200),
    supabase
      .from("people")
      .select("id, workspace_id, full_name, mobile")
      .order("full_name", { ascending: true })
      .limit(500),
    supabase
      .from("person_workspace_links")
      .select("person_id, workspace_id, is_active")
      .in("workspace_id", scopedWorkspaceIds),
    supabase
      .from("projects")
      .select("id, workspace_id, name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true }),
    supabase
      .from("workspace_settings")
      .select("workspace_id, settings")
      .in("workspace_id", scopedWorkspaceIds),
  ]);

  const linksMissingTable = isMissingRelationOrFunctionError(linksRes.error);
  const moneyDiag = classifyQueryErrors([
    aggRes.error,
    txRes.error,
    obRes.error,
    peopleRes.error,
    projRes.error,
    settingsRes.error,
    linksMissingTable ? null : linksRes.error,
  ]);
  if (moneyDiag.schemaPending || moneyDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: moneyDiag.schemaPending,
      errorMessage:
        moneyDiag.errorMessage ?? "Unable to load Money Ledger records.",
    };
  }

  const scopedSet = new Set(scopedWorkspaceIds);
  const linksSupported = !linksRes.error;
  const activeLinksMap = new Map<string, Set<string>>();
  const explicitLinksMap = new Map<string, Set<string>>();
  if (linksSupported) {
    for (const l of linksRes.data ?? []) {
      const explicit = explicitLinksMap.get(l.person_id) ?? new Set<string>();
      explicit.add(l.workspace_id);
      explicitLinksMap.set(l.person_id, explicit);
      if (l.is_active !== false) {
        const active = activeLinksMap.get(l.person_id) ?? new Set<string>();
        active.add(l.workspace_id);
        activeLinksMap.set(l.person_id, active);
      }
    }
  }

  const scopedPeople = (peopleRes.data ?? [])
    .map((p) => {
      const explicitForPerson = explicitLinksMap.get(p.id);
      const activeForPerson = activeLinksMap.get(p.id);
      const assoc = new Set<string>(activeForPerson ? [...activeForPerson] : []);
      if (
        scopedSet.has(p.workspace_id) &&
        (!linksSupported || !explicitForPerson?.has(p.workspace_id))
      ) {
        assoc.add(p.workspace_id);
      }
      return {
        id: p.id,
        workspaceId: p.workspace_id,
        fullName: p.full_name,
        mobile: p.mobile,
        associatedWorkspaceIds: Array.from(assoc).filter((wsId) =>
          scopedSet.has(wsId),
        ),
      };
    })
    .filter((p) => p.associatedWorkspaceIds.length > 0);

  const aggRow = Array.isArray(aggRes.data) ? aggRes.data[0] : aggRes.data;
  const summary: MoneyLedgerSummary = aggRow
    ? {
      actualIn: toExactRupees(aggRow.received_in_period),
      actualOut: toExactRupees(aggRow.paid_in_period),
      netCashFlow: toExactRupees(aggRow.net_cash_flow),
      pendingIn: toExactRupees(aggRow.pending_in_total),
      pendingOut: toExactRupees(aggRow.pending_out_total),
      pendingCount: Number(aggRow.pending_tx_count ?? 0),
    }
    : emptySummary;

  const transactions: TransactionRecord[] = (txRes.data ?? []).map((tx) => {
    const ws = wsMap.get(tx.workspace_id);
    const person = tx.people as { full_name?: string } | null;
    const project = tx.projects as { name?: string } | null;
    return {
      id: tx.id,
      workspaceId: tx.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      personId: tx.person_id,
      personName: resolveTransactionPersonName(person?.full_name ?? null, tx.notes),
      projectId: tx.project_id,
      projectName: project?.name ?? null,
      obligationId: tx.obligation_id,
      direction: tx.direction,
      amount: toExactRupees(tx.amount),
      currency: tx.currency,
      transactionDate: tx.transaction_date,
      purpose: tx.purpose,
      category: tx.category,
      paymentMethod: tx.payment_method,
      referenceNumber: tx.reference_number,
      status: tx.status,
      notes: tx.notes,
      createdAt: tx.created_at,
    };
  });

  const obligations: ObligationRecord[] = (obRes.data ?? []).map((o) => {
    const ws = wsMap.get(o.workspace_id);
    const person = o.people as { full_name?: string } | null;
    const expPaise = toPaise(o.expected_amount);
    const setPaise = toPaise(o.settled_amount);
    return {
      id: o.id,
      workspaceId: o.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      personId: o.person_id,
      personName: person?.full_name ?? null,
      projectId: o.project_id,
      direction: o.direction,
      title: o.title,
      expectedAmount: fromPaise(expPaise),
      settledAmount: fromPaise(setPaise),
      remainingAmount: fromPaise(Math.max(0, expPaise - setPaise)),
      dueDate: o.due_date,
      status: o.status,
      notes: o.notes,
      createdAt: o.created_at,
    };
  });

  return {
    schemaPending: false,
    data: {
      transactions,
      totalTransactionsCount: txRes.count ?? transactions.length,
      obligations,
      people: scopedPeople,
      projects: (projRes.data ?? []).map((p) => ({
        id: p.id,
        workspaceId: p.workspace_id,
        name: p.name,
      })),
      upiAccounts: [],
      customCategoriesByWorkspace: Object.fromEntries(
        (settingsRes.data ?? []).map((row) => [
          row.workspace_id,
          parseCustomCategoriesFromSettings(row.workspace_id, row.settings),
        ]),
      ),
      summary,
      reporting: reportingRes.data ?? emptyReporting,
    },
  };
}



export async function getTransactionDetail(
  transactionId: string,
  workspaces: Workspace[],
  viewer?: { userId?: string | null; fullName?: string | null },
): Promise<
  QueryResult<{
    transaction: TransactionRecord | null;
    auditLogs: AuditLogItem[];
    documents: DocumentMetadataRecord[];
  }>
> {
  const empty = { transaction: null, auditLogs: [], documents: [] };
  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const { data: tx, error } = await runExcludingRecycled((activeOnly) => {
    let q = supabase
      .from("transactions")
      .select("*, people(full_name), projects(name)")
      .eq("id", transactionId);
    if (activeOnly) q = q.is("deleted_at", null);
    return q.maybeSingle();
  });

  if (error) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(error),
      errorMessage: error.message,
    };
  }
  if (!tx) {
    return { data: empty, schemaPending: false };
  }

  const [auditRes, docRes] = await Promise.all([
    supabase
      .from("audit_logs")
      .select(
        "id, workspace_id, actor_user_id, action, entity_type, entity_id, metadata, created_at",
      )
      .eq("entity_type", "transaction")
      .eq("entity_id", transactionId)
      .order("created_at", { ascending: false }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("document_metadata")
        .select("*")
        .eq("transaction_id", transactionId);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("created_at", { ascending: false });
    }),
  ]);

  const txChildDiag = classifyQueryErrors([auditRes.error, docRes.error]);
  if (txChildDiag.schemaPending || txChildDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: txChildDiag.schemaPending,
      errorMessage: txChildDiag.errorMessage,
    };
  }

  const ws = wsMap.get(tx.workspace_id);
  const person = tx.people as { full_name?: string } | null;
  const project = tx.projects as { name?: string } | null;

  return {
    schemaPending: false,
    data: {
      transaction: {
        id: tx.id,
        workspaceId: tx.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        workspaceKind: ws?.kind === "personal" ? "personal" : "company",
        personId: tx.person_id,
        personName: person?.full_name ?? null,
        projectId: tx.project_id,
        projectName: project?.name ?? null,
        obligationId: tx.obligation_id,
        direction: tx.direction,
        amount: Number(tx.amount),
        currency: tx.currency,
        transactionDate: tx.transaction_date,
        purpose: tx.purpose,
        category: tx.category,
        paymentMethod: tx.payment_method,
        referenceNumber: tx.reference_number,
        status: tx.status,
        notes: tx.notes,
        createdAt: tx.created_at,
      },
      auditLogs: (auditRes.data ?? []).map((a) =>
        mapAuditLogDbRow(a, wsMap, viewer?.userId, viewer?.fullName),
      ),
      documents: (docRes.data ?? []).map((d) => ({
        id: d.id,
        workspaceId: d.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        category: d.category,
        title: d.title,
        fileName: d.file_name,
        mimeType: d.mime_type,
        fileSizeBytes: Number(d.file_size_bytes),
        r2ObjectKey: (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
        storageProvider:
          (d as { storage_provider?: string }).storage_provider === "supabase"
            ? "supabase"
            : "r2",
        storageObjectKey:
          (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
        personId: d.person_id,
        personName: person?.full_name ?? null,
        transactionId: d.transaction_id,
        projectId: d.project_id,
        createdAt: d.created_at,
      })),
    },
  };
}



export async function getLeadsList(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<LeadRecord[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const primaryRes = await supabase
    .from("leads")
    .select(
      "id, workspace_id, linked_person_id, project_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, next_follow_up_at, converted_at, created_at",
    )
    .in("workspace_id", scopedWorkspaceIds)
    .order("created_at", { ascending: false });

  let rows: Record<string, unknown>[] = (primaryRes.data ?? []) as Record<string, unknown>[];
  let error = primaryRes.error;

  if (error && /column .*project_id/i.test(error.message ?? "")) {
    const fallbackRes = await supabase
      .from("leads")
      .select(
        "id, workspace_id, linked_person_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, next_follow_up_at, converted_at, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false });
    rows = (fallbackRes.data ?? []) as Record<string, unknown>[];
    error = fallbackRes.error;
  }

  if (isMissingSchemaError(error)) {
    return { data: [], schemaPending: true };
  }
  if (error) {
    return { data: [], schemaPending: false, errorMessage: error.message };
  }

  const projectIds = Array.from(
    new Set(
      rows
        .map((r) => (typeof r.project_id === "string" ? r.project_id : null))
        .filter((id): id is string => Boolean(id)),
    ),
  );
  const projectMap = new Map<string, string>();
  if (projectIds.length > 0) {
    const { data: projRows } = await supabase
      .from("projects")
      .select("id, name")
      .in("id", projectIds);
    for (const pr of projRows ?? []) {
      projectMap.set(pr.id, pr.name);
    }
  }

  return {
    schemaPending: false,
    data: rows.map((l) => {
      const projId = typeof l.project_id === "string" ? l.project_id : null;
      return {
        id: String(l.id),
        workspaceId: String(l.workspace_id),
        workspaceName: wsMap.get(String(l.workspace_id))?.name ?? "Workspace",
        linkedPersonId: l.linked_person_id ? String(l.linked_person_id) : null,
        projectId: projId,
        projectName: projId ? (projectMap.get(projId) ?? null) : null,
        leadName: String(l.lead_name),
        mobile: l.mobile ? String(l.mobile) : null,
        email: l.email ? String(l.email) : null,
        source: l.source as LeadRecord["source"],
        interest: l.interest ? String(l.interest) : null,
        requirements: null,
        location: l.location ? String(l.location) : null,
        budget: l.budget !== null && l.budget !== undefined ? Number(l.budget) : null,
        expectedValue:
          l.expected_value !== null && l.expected_value !== undefined
            ? Number(l.expected_value)
            : null,
        priority: l.priority as LeadRecord["priority"],
        stage: l.stage as LeadRecord["stage"],
        nextFollowUpAt: l.next_follow_up_at ? String(l.next_follow_up_at) : null,
        notes: null,
        convertedAt: l.converted_at ? String(l.converted_at) : null,
        createdAt: String(l.created_at),
      };
    }),
  };
}

export async function getLeadDetail(
  leadId: string,
  workspaces: Workspace[],
): Promise<
  QueryResult<{
    lead: LeadRecord | null;
    activities: LeadActivityRecord[];
  }>
> {
  const empty = { lead: null, activities: [] };
  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const { data: leadRow, error } = await supabase
    .from("leads")
    .select("*")
    .eq("id", leadId)
    .maybeSingle();

  if (error) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(error),
      errorMessage: error.message,
    };
  }
  if (!leadRow) {
    return { data: empty, schemaPending: false };
  }

  const { data: activities, error: actErr } = await supabase
    .from("lead_activities")
    .select("*")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false });

  if (actErr) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(actErr),
      errorMessage: actErr.message,
    };
  }

  const { data: voiceRows, error: voiceErr } = await supabase
    .from("lead_capture_jobs")
    .select("id, document_id, duration_seconds, transcript, created_at")
    .eq("lead_id", leadId)
    .eq("status", "completed")
    .order("created_at", { ascending: false })
    .limit(10);

  const voiceCaptures = voiceErr
    ? []
    : (voiceRows ?? []).map((v) => ({
        id: String(v.id),
        documentId: v.document_id ? String(v.document_id) : null,
        durationSeconds:
          v.duration_seconds !== null && v.duration_seconds !== undefined
            ? Number(v.duration_seconds)
            : null,
        transcript: v.transcript ? String(v.transcript) : null,
        createdAt: String(v.created_at),
      }));

  const rawLeadProjectId = (leadRow as { project_id?: string | null }).project_id ?? null;
  let resolvedProjectName: string | null = null;
  if (rawLeadProjectId) {
    const { data: projRow } = await supabase
      .from("projects")
      .select("name")
      .eq("id", rawLeadProjectId)
      .eq("workspace_id", leadRow.workspace_id)
      .maybeSingle();
    resolvedProjectName = projRow?.name ?? null;
  }

  return {
    schemaPending: false,
    data: {
      lead: {
        id: leadRow.id,
        workspaceId: leadRow.workspace_id,
        workspaceName: wsMap.get(leadRow.workspace_id)?.name ?? "Workspace",
        linkedPersonId: leadRow.linked_person_id,
        projectId: rawLeadProjectId,
        projectName: resolvedProjectName,
        leadName: leadRow.lead_name,
        mobile: leadRow.mobile,
        email: leadRow.email,
        source: leadRow.source,
        interest: leadRow.interest,
        requirements: leadRow.requirements,
        location: leadRow.location,
        budget: leadRow.budget !== null ? Number(leadRow.budget) : null,
        expectedValue:
          leadRow.expected_value !== null ? Number(leadRow.expected_value) : null,
        priority: leadRow.priority,
        stage: leadRow.stage,
        nextFollowUpAt: leadRow.next_follow_up_at,
        notes: leadRow.notes,
        aiScore:
          (leadRow as { ai_score?: number | null }).ai_score !== null &&
          (leadRow as { ai_score?: number | null }).ai_score !== undefined
            ? Number((leadRow as { ai_score?: number | null }).ai_score)
            : null,
        aiInsights:
          ((leadRow as { ai_insights?: LeadRecord["aiInsights"] }).ai_insights ??
            null),
        voiceCaptures,
        convertedAt: leadRow.converted_at,
        createdAt: leadRow.created_at,
      },
      activities: (activities ?? []).map((a) => ({
        id: a.id,
        workspaceId: a.workspace_id,
        leadId: a.lead_id,
        activityType: a.activity_type,
        summary: a.summary,
        createdAt: a.created_at,
      })),
    },
  };
}



export interface WorkspaceEntityOptions {
  people: { id: string; workspaceId: string; fullName: string }[];
  leads: { id: string; workspaceId: string; leadName: string }[];
  projects: { id: string; workspaceId: string; name: string }[];
  transactions: { id: string; workspaceId: string; purpose: string; amount: number }[];
}

export async function getWorkspaceEntityOptions(
  scopedWorkspaceIds: string[],
  options: { includeTransactions?: boolean } = {},
): Promise<WorkspaceEntityOptions> {
  if (scopedWorkspaceIds.length === 0) {
    return { people: [], leads: [], projects: [], transactions: [] };
  }

  const supabase = await createSupabaseServerClient();
  const includeTransactions = options.includeTransactions ?? true;

  const [peopleRes, leadsRes, projectsRes, txRes] = await Promise.all([
    supabase
      .from("people")
      .select("id, workspace_id, full_name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("full_name", { ascending: true })
      .limit(200),
    supabase
      .from("leads")
      .select("id, workspace_id, lead_name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(150),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("projects")
        .select("id, workspace_id, name")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("name", { ascending: true }).limit(150);
    }),
    includeTransactions
      ? runExcludingRecycled((activeOnly) => {
        let q = supabase
          .from("transactions")
          .select("id, workspace_id, purpose, amount")
          .in("workspace_id", scopedWorkspaceIds);
        if (activeOnly) q = q.is("deleted_at", null);
        return q.order("transaction_date", { ascending: false }).limit(100);
      })
      : Promise.resolve({ data: [], error: null }),
  ]);

  return {
    people: (peopleRes.data ?? []).map((p) => ({
      id: p.id,
      workspaceId: p.workspace_id,
      fullName: p.full_name,
    })),
    leads: (leadsRes.data ?? []).map((l) => ({
      id: l.id,
      workspaceId: l.workspace_id,
      leadName: l.lead_name,
    })),
    projects: (projectsRes.data ?? []).map((pr) => ({
      id: pr.id,
      workspaceId: pr.workspace_id,
      name: pr.name,
    })),
    transactions: (txRes.data ?? []).map((tx) => ({
      id: tx.id,
      workspaceId: tx.workspace_id,
      purpose: tx.purpose,
      amount: toExactRupees(tx.amount),
    })),
  };
}

export async function getTasksList(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<TaskRecord[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const { data, error } = await supabase
    .from("tasks")
    .select(
      "id, workspace_id, title, description, due_at, priority, status, completed_at, person_id, lead_id, project_id, created_at, people(full_name), leads(lead_name), projects(name)",
    )
    .in("workspace_id", scopedWorkspaceIds)
    .order("created_at", { ascending: false });

  if (isMissingSchemaError(error)) {
    return { data: [], schemaPending: true };
  }
  if (error) {
    return { data: [], schemaPending: false, errorMessage: error.message };
  }

  return {
    schemaPending: false,
    data: (data ?? []).map((t) => {
      const person = t.people as { full_name?: string } | null;
      const lead = t.leads as { lead_name?: string } | null;
      const project = t.projects as { name?: string } | null;
      return {
        id: t.id,
        workspaceId: t.workspace_id,
        workspaceName: wsMap.get(t.workspace_id)?.name ?? "Workspace",
        title: t.title,
        description: t.description,
        dueAt: t.due_at,
        priority: t.priority,
        status: t.status,
        completedAt: t.completed_at,
        personId: t.person_id,
        personName: person?.full_name ?? null,
        leadId: t.lead_id,
        leadName: lead?.lead_name ?? null,
        projectId: t.project_id,
        projectName: project?.name ?? null,
        createdAt: t.created_at,
      };
    }),
  };
}

export async function getProjectsList(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<ProjectRecord[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [projRes, finRes, taskRes] = await Promise.all([
    supabase
      .from("projects")
      .select(
        "id, workspace_id, name, location, description, status, start_date, expected_completion_date, budget, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false }),
    supabase.rpc("get_projects_financial_totals", {
      p_workspace_ids: scopedWorkspaceIds,
    }),
    supabase
      .from("tasks")
      .select("project_id")
      .in("workspace_id", scopedWorkspaceIds)
      .not("project_id", "is", null),
  ]);

  const projDiag = classifyQueryErrors([
    projRes.error,
    finRes.error,
    taskRes.error,
  ]);
  if (projDiag.schemaPending || projDiag.errorMessage) {
    return {
      data: [],
      schemaPending: projDiag.schemaPending,
      errorMessage: projDiag.errorMessage ?? "Unable to load Projects.",
    };
  }

  const financeMap = new Map<
    string,
    { inflow: number; outflow: number; pendingInflow: number; pendingOutflow: number }
  >();
  for (const row of (finRes.data ?? []) as {
    project_id: string;
    total_inflow: number | string;
    total_outflow: number | string;
    pending_inflow: number | string;
    pending_outflow: number | string;
  }[]) {
    if (!row.project_id) continue;
    financeMap.set(row.project_id, {
      inflow: toExactRupees(row.total_inflow),
      outflow: toExactRupees(row.total_outflow),
      pendingInflow: toExactRupees(row.pending_inflow),
      pendingOutflow: toExactRupees(row.pending_outflow),
    });
  }

  const taskCounts = new Map<string, number>();
  for (const t of taskRes.data ?? []) {
    if (!t.project_id) continue;
    taskCounts.set(t.project_id, (taskCounts.get(t.project_id) ?? 0) + 1);
  }

  return {
    schemaPending: false,
    data: (projRes.data ?? []).map((p) => {
      const fin = financeMap.get(p.id) ?? {
        inflow: 0,
        outflow: 0,
        pendingInflow: 0,
        pendingOutflow: 0,
      };
      return {
        id: p.id,
        workspaceId: p.workspace_id,
        workspaceName: wsMap.get(p.workspace_id)?.name ?? "Workspace",
        name: p.name,
        location: p.location,
        description: p.description,
        status: p.status,
        startDate: p.start_date,
        expectedCompletionDate: p.expected_completion_date,
        budget: p.budget !== null ? toExactRupees(p.budget) : null,
        totalInflow: fin.inflow,
        totalOutflow: fin.outflow,
        pendingInflow: fin.pendingInflow,
        pendingOutflow: fin.pendingOutflow,
        taskCount: taskCounts.get(p.id) ?? 0,
        createdAt: p.created_at,
      };
    }),
  };
}

export async function getDocumentsAndNotes(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<
  QueryResult<{
    documents: DocumentMetadataRecord[];
    notes: NoteRecord[];
    documentCategoriesByWorkspace: Record<string, WorkspaceDocumentCategory[]>;
    companyLogosByWorkspace: Record<string, string | null>;
  }>
> {
  const empty = {
    documents: [],
    notes: [],
    documentCategoriesByWorkspace: {},
    companyLogosByWorkspace: {},
  };
  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [docRes, noteRes, settingsRes, assocRes] = await Promise.all([
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("document_metadata")
        .select("*, people(full_name), transactions(purpose), projects(name)")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("created_at", { ascending: false });
    }),
    supabase
      .from("notes")
      .select(
        "id, workspace_id, title, content, person_id, lead_id, project_id, created_at, people(full_name), leads(lead_name), projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("workspace_settings")
      .select("workspace_id, settings")
      .in("workspace_id", scopedWorkspaceIds),
    supabase
      .from("document_associations")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false }),
  ]);

  const associationsByDocId = new Map<string, DocumentAssociationRecord[]>();
  if (!assocRes.error && Array.isArray(assocRes.data)) {
    for (const row of assocRes.data) {
      const rec: DocumentAssociationRecord = {
        id: row.id,
        workspaceId: row.workspace_id,
        documentId: row.document_id,
        contextType: row.context_type,
        personId: row.person_id ?? null,
        leadId: row.lead_id ?? null,
        projectId: row.project_id ?? null,
        propertyId: row.property_id ?? null,
        transactionId: row.transaction_id ?? null,
        projectFolderId: row.project_folder_id ?? null,
        docType: row.doc_type ?? null,
        createdAt: row.created_at,
      };
      const arr = associationsByDocId.get(rec.documentId) ?? [];
      arr.push(rec);
      associationsByDocId.set(rec.documentId, arr);
    }
  }

  const docDiag = classifyQueryErrors([docRes.error, noteRes.error]);
  if (docDiag.schemaPending || docDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: docDiag.schemaPending,
      errorMessage: docDiag.errorMessage ?? "Unable to load Documents & Notes.",
    };
  }

  const documentCategoriesByWorkspace: Record<
    string,
    WorkspaceDocumentCategory[]
  > = {};
  const assignmentsByWorkspace: Record<string, Record<string, string>> = {};
  const companyLogosByWorkspace: Record<string, string | null> = {};

  for (const row of settingsRes.data ?? []) {
    documentCategoriesByWorkspace[row.workspace_id] =
      parseDocumentCategoriesFromSettings(row.workspace_id, row.settings);
    assignmentsByWorkspace[row.workspace_id] =
      parseDocumentCategoryAssignmentsFromSettings(row.settings);
    companyLogosByWorkspace[row.workspace_id] =
      parseVoucherBrandingFromSettings(row.workspace_id, row.settings)
        .logoDataUrl ?? null;
  }

  return {
    schemaPending: false,
    data: {
      documentCategoriesByWorkspace,
      companyLogosByWorkspace,
      documents: (docRes.data ?? []).map((d) => {
        const person = d.people as { full_name?: string } | null;
        const tx = d.transactions as { purpose?: string } | null;
        const proj = d.projects as { name?: string } | null;
        const wsAssignments = assignmentsByWorkspace[d.workspace_id] ?? {};
        const customCategoryId =
          (d as { custom_category_id?: string | null }).custom_category_id ??
          wsAssignments[d.id] ??
          null;
        const customCat = customCategoryId
          ? (documentCategoriesByWorkspace[d.workspace_id] ?? []).find(
              (c) => c.id === customCategoryId,
            )
          : undefined;
        return {
          id: d.id,
          workspaceId: d.workspace_id,
          workspaceName: wsMap.get(d.workspace_id)?.name ?? "Workspace",
          category: d.category,
          customCategoryId: customCat ? customCat.id : customCategoryId,
          customCategoryName: customCat?.name ?? null,
          title: d.title,
          fileName: d.file_name,
          mimeType: d.mime_type,
          fileSizeBytes: Number(d.file_size_bytes),
          r2ObjectKey: (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
          storageProvider:
            (d as { storage_provider?: string }).storage_provider === "supabase"
              ? "supabase"
              : "r2",
          storageObjectKey:
            (d as { storage_object_key?: string }).storage_object_key ?? d.r2_object_key,
          personId: d.person_id,
          personName: person?.full_name ?? null,
          transactionId: d.transaction_id,
          transactionPurpose: tx?.purpose ?? null,
          projectId: d.project_id,
          projectName: proj?.name ?? null,
          propertyId: (d as { property_id?: string | null }).property_id ?? null,
          leadId: (d as { lead_id?: string | null }).lead_id ?? null,
          projectFolderId:
            (d as { project_folder_id?: string | null }).project_folder_id ??
            null,
          folderId: (d as { folder_id?: string | null }).folder_id ?? null,
          collectionId:
            (d as { collection_id?: string | null }).collection_id ?? null,
          docSection:
            ((d as { doc_section?: string | null }).doc_section as
              | DocumentSection
              | null
              | undefined) ?? null,
          isPersonalVault: Boolean(
            (d as { is_personal_vault?: boolean | null }).is_personal_vault,
          ),
          lastAccessedAt:
            (d as { last_accessed_at?: string | null }).last_accessed_at ?? null,
          associations: associationsByDocId.get(d.id) ?? [],
          sourceDocumentId:
            (d as { source_document_id?: string | null }).source_document_id ??
            null,
          createdAt: d.created_at,
        };
      }),
      notes: (noteRes.data ?? []).map((n) => {
        const person = n.people as { full_name?: string } | null;
        const lead = n.leads as { lead_name?: string } | null;
        const project = n.projects as { name?: string } | null;
        return {
          id: n.id,
          workspaceId: n.workspace_id,
          workspaceName: wsMap.get(n.workspace_id)?.name ?? "Workspace",
          title: n.title,
          content: n.content,
          personId: n.person_id,
          personName: person?.full_name ?? null,
          leadId: n.lead_id,
          leadName: lead?.lead_name ?? null,
          projectId: n.project_id,
          projectName: project?.name ?? null,
          createdAt: n.created_at,
        };
      }),
    },
  };
}



export interface DashboardSummaryData {
  periodLabel: string;
  receivedInPeriod: number;
  paidInPeriod: number;
  netCashFlow: number;
  prevReceivedInPeriod: number;
  prevPaidInPeriod: number;
  pendingInPeriod: number;
  pendingOutPeriod: number;
  pendingInTotal: number;
  pendingOutTotal: number;
  pendingTxCount: number;
  totalReceivables: number;
  receivablesCount: number;
  totalPayables: number;
  payablesCount: number;
  monthlyCashFlow: MonthlyCashFlowPoint[];
  recentTransactions: TransactionRecord[];
  openObligations: ObligationRecord[];
  followUpsDueToday: LeadRecord[];
  overdueFollowUps: LeadRecord[];
  upcomingTasks: TaskRecord[];
  recentPeople: PersonRecord[];
  recentActivity: AuditLogItem[];
  unreadNotificationCount: number;
  recentNotifications: NotificationRecord[];
  upcomingReminders: ReminderRecord[];
  overdueItemsCount: number;
  notificationsSchemaPending?: boolean;
  activeBudgets?: BudgetRecord[];
  budgetPortfolio?: BudgetPortfolioSummary;
  budgetsSchemaPending?: boolean;
  pendingApprovalsCount?: number;
  pendingApprovalsForMeCount?: number;
  pendingApprovalsForMe?: ApprovalRequestRecord[];
  approvalsSchemaPending?: boolean;
}

export async function getSidebarAttentionCounts(
  scopedWorkspaceIds: string[],
): Promise<{ pendingTasksCount: number; attentionLeadsCount: number }> {
  if (scopedWorkspaceIds.length === 0) {
    return { pendingTasksCount: 0, attentionLeadsCount: 0 };
  }

  const supabase = await createSupabaseServerClient();
  const todayIst = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const todayEndIso = `${todayIst}T23:59:59.999+05:30`;

  const [tasksRes, leadsRes] = await Promise.all([
    supabase
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .in("workspace_id", scopedWorkspaceIds)
      .neq("status", "completed"),
    supabase
      .from("leads")
      .select("id", { count: "exact", head: true })
      .in("workspace_id", scopedWorkspaceIds)
      .not("stage", "in", '("converted","lost")')
      .not("next_follow_up_at", "is", null)
      .lte("next_follow_up_at", todayEndIso),
  ]);

  return {
    pendingTasksCount: tasksRes.error ? 0 : Number(tasksRes.count ?? 0),
    attentionLeadsCount: leadsRes.error ? 0 : Number(leadsRes.count ?? 0),
  };
}

export async function getDashboardSummary(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  preset: DateRangePreset = "month",
  customFrom?: string,
  customTo?: string,
  viewer?: { userId?: string | null; fullName?: string | null },
): Promise<QueryResult<DashboardSummaryData>> {
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const empty: DashboardSummaryData = {
    periodLabel: bounds.label,
    receivedInPeriod: 0,
    paidInPeriod: 0,
    netCashFlow: 0,
    prevReceivedInPeriod: 0,
    prevPaidInPeriod: 0,
    pendingInPeriod: 0,
    pendingOutPeriod: 0,
    pendingInTotal: 0,
    pendingOutTotal: 0,
    pendingTxCount: 0,
    totalReceivables: 0,
    receivablesCount: 0,
    totalPayables: 0,
    payablesCount: 0,
    monthlyCashFlow: [],
    recentTransactions: [],
    openObligations: [],
    followUpsDueToday: [],
    overdueFollowUps: [],
    upcomingTasks: [],
    recentPeople: [],
    recentActivity: [],
    unreadNotificationCount: 0,
    recentNotifications: [],
    upcomingReminders: [],
    overdueItemsCount: 0,
    notificationsSchemaPending: false,
    pendingApprovalsCount: 0,
    pendingApprovalsForMeCount: 0,
    pendingApprovalsForMe: [],
    approvalsSchemaPending: false,
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const now = new Date();

  const [
    aggRes,
    recentTxRes,
    obRes,
    leadRes,
    taskRes,
    peopleRes,
    auditRes,
    notifPair,
    budgetsSnapshot,
    approvalsSnapshot,
  ] = await Promise.all([
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: scopedWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_prev_from: bounds.prevFromIso,
      p_prev_to: bounds.prevToIso,
    }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("transactions")
        .select(
          "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
        )
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("transaction_date", { ascending: false }).limit(16);
    }),
    supabase
      .from("payment_obligations")
      .select(
        "id, workspace_id, person_id, project_id, direction, title, expected_amount, settled_amount, due_date, status, notes, created_at, people(full_name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .in("status", ["open", "partial"])
      .order("due_date", { ascending: true })
      .limit(6),
    supabase
      .from("leads")
      .select(
        "id, workspace_id, linked_person_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, next_follow_up_at, converted_at, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .not("stage", "in", '("converted","lost")')
      .not("next_follow_up_at", "is", null)
      .order("next_follow_up_at", { ascending: true })
      .limit(12),
    supabase
      .from("tasks")
      .select(
        "id, workspace_id, title, description, due_at, priority, status, completed_at, person_id, lead_id, project_id, created_at, people(full_name), leads(lead_name), projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .neq("status", "completed")
      .order("due_at", { ascending: true })
      .limit(8),
    fetchPeopleDirectoryRows(supabase, {
      workspaceIds: scopedWorkspaceIds,
      limit: 5,
    }),
    supabase
      .from("audit_logs")
      .select(
        "id, workspace_id, actor_user_id, action, entity_type, entity_id, metadata, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(8),
    viewer?.userId
      ? Promise.all([
          supabase
            .from("notifications")
            .select(
              "id, workspace_id, user_id, category, event_type, severity, title, body, entity_type, entity_id, action_href, due_date, is_read, read_at, created_at",
            )
            .eq("user_id", viewer.userId)
            .in("workspace_id", scopedWorkspaceIds)
            .is("deleted_at", null)
            .order("is_read", { ascending: true })
            .order("created_at", { ascending: false })
            .limit(6),
          supabase
            .from("reminders")
            .select(
              "id, workspace_id, user_id, title, description, due_date, due_time, due_at, priority, status, entity_type, entity_id, completed_at, dismissed_at, created_at",
            )
            .eq("user_id", viewer.userId)
            .in("workspace_id", scopedWorkspaceIds)
            .eq("status", "pending")
            .order("due_at", { ascending: true })
            .limit(6),
          supabase
            .from("notifications")
            .select("id", { count: "exact", head: true })
            .eq("user_id", viewer.userId)
            .in("workspace_id", scopedWorkspaceIds)
            .is("deleted_at", null)
            .eq("is_read", false),
        ])
      : Promise.resolve([
          { data: [], error: null },
          { data: [], error: null },
          { count: 0, error: null },
        ] as const),
    getDashboardBudgetsSnapshot(scopedWorkspaceIds, workspaces),
    getDashboardApprovalsSnapshot(
      scopedWorkspaceIds,
      workspaces,
      viewer?.userId,
    ),
  ]);

  const [notifDashRes, reminderDashRes, unreadCountRes] = notifPair;

  const notifPending =
    isMissingSchemaError(notifDashRes.error) ||
    isMissingSchemaError(reminderDashRes.error) ||
    isMissingSchemaError(unreadCountRes.error);

  const dashDiag = classifyQueryErrors([
    aggRes.error,
    recentTxRes.error,
    obRes.error,
    leadRes.error,
    taskRes.error,
    peopleRes.error,
    auditRes.error,
  ]);
  if (dashDiag.schemaPending || dashDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: dashDiag.schemaPending,
      errorMessage: dashDiag.errorMessage ?? "Unable to load Dashboard summary.",
    };
  }

  const aggRow = Array.isArray(aggRes.data) ? aggRes.data[0] : aggRes.data;
  const receivedInPeriod = aggRow ? toExactRupees(aggRow.received_in_period) : 0;
  const paidInPeriod = aggRow ? toExactRupees(aggRow.paid_in_period) : 0;
  const netCashFlow = aggRow ? toExactRupees(aggRow.net_cash_flow) : 0;
  const prevReceivedInPeriod = aggRow
    ? toExactRupees(aggRow.prev_received_in_period)
    : 0;
  const prevPaidInPeriod = aggRow
    ? toExactRupees(aggRow.prev_paid_in_period)
    : 0;
  const pendingInPeriod = aggRow ? toExactRupees(aggRow.pending_in_period) : 0;
  const pendingOutPeriod = aggRow ? toExactRupees(aggRow.pending_out_period) : 0;
  const pendingInTotal = aggRow ? toExactRupees(aggRow.pending_in_total) : 0;
  const pendingOutTotal = aggRow ? toExactRupees(aggRow.pending_out_total) : 0;
  const pendingTxCount = aggRow ? Number(aggRow.pending_tx_count ?? 0) : 0;
  const totalReceivables = aggRow ? toExactRupees(aggRow.total_receivables) : 0;
  const receivablesCount = aggRow ? Number(aggRow.receivables_count ?? 0) : 0;
  const totalPayables = aggRow ? toExactRupees(aggRow.total_payables) : 0;
  const payablesCount = aggRow ? Number(aggRow.payables_count ?? 0) : 0;

  const recentTransactions: TransactionRecord[] = (recentTxRes.data ?? []).map(
    (tx) => {
      const ws = wsMap.get(tx.workspace_id);
      const person = tx.people as { full_name?: string } | null;
      const project = tx.projects as { name?: string } | null;
      return {
        id: tx.id,
        workspaceId: tx.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        workspaceKind: ws?.kind === "personal" ? "personal" : "company",
        personId: tx.person_id,
        personName: person?.full_name ?? null,
        projectId: tx.project_id,
        projectName: project?.name ?? null,
        obligationId: tx.obligation_id,
        direction: tx.direction,
        amount: toExactRupees(tx.amount),
        currency: tx.currency,
        transactionDate: tx.transaction_date,
        purpose: tx.purpose,
        category: tx.category,
        paymentMethod: tx.payment_method,
        referenceNumber: tx.reference_number,
        status: tx.status,
        notes: tx.notes,
        createdAt: tx.created_at,
      };
    },
  );

  const openObligations: ObligationRecord[] = (obRes.data ?? []).map((o) => {
    const expPaise = toPaise(o.expected_amount);
    const setPaise = toPaise(o.settled_amount);
    const ws = wsMap.get(o.workspace_id);
    const person = o.people as { full_name?: string } | null;
    return {
      id: o.id,
      workspaceId: o.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      personId: o.person_id,
      personName: person?.full_name ?? null,
      projectId: o.project_id,
      direction: o.direction,
      title: o.title,
      expectedAmount: fromPaise(expPaise),
      settledAmount: fromPaise(setPaise),
      remainingAmount: fromPaise(Math.max(0, expPaise - setPaise)),
      dueDate: o.due_date,
      status: o.status,
      notes: o.notes,
      createdAt: o.created_at,
    };
  });

  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    23,
    59,
    59,
    999,
  );

  const followUpsDueToday: LeadRecord[] = [];
  const overdueFollowUps: LeadRecord[] = [];

  for (const l of leadRes.data ?? []) {
    if (!l.next_follow_up_at) continue;
    const fuDate = new Date(l.next_follow_up_at);
    const mapped: LeadRecord = {
      id: l.id,
      workspaceId: l.workspace_id,
      workspaceName: wsMap.get(l.workspace_id)?.name ?? "Workspace",
      linkedPersonId: l.linked_person_id,
      leadName: l.lead_name,
      mobile: l.mobile,
      email: l.email,
      source: l.source,
      interest: l.interest,
      requirements: null,
      location: l.location,
      budget: l.budget !== null ? toExactRupees(l.budget) : null,
      expectedValue:
        l.expected_value !== null ? toExactRupees(l.expected_value) : null,
      priority: l.priority,
      stage: l.stage,
      nextFollowUpAt: l.next_follow_up_at,
      notes: null,
      convertedAt: l.converted_at,
      createdAt: l.created_at,
    };
    if (fuDate < todayStart) {
      overdueFollowUps.push(mapped);
    } else if (fuDate <= todayEnd) {
      followUpsDueToday.push(mapped);
    }
  }

  return {
    schemaPending: false,
    data: {
      periodLabel: bounds.label,
      receivedInPeriod,
      paidInPeriod,
      netCashFlow,
      prevReceivedInPeriod,
      prevPaidInPeriod,
      pendingInPeriod,
      pendingOutPeriod,
      pendingInTotal,
      pendingOutTotal,
      pendingTxCount,
      totalReceivables,
      receivablesCount,
      totalPayables,
      payablesCount,
      monthlyCashFlow: [],
      recentTransactions,
      openObligations,
      followUpsDueToday,
      overdueFollowUps,
      upcomingTasks: (taskRes.data ?? []).map((t) => {
        const person = t.people as { full_name?: string } | null;
        const lead = t.leads as { lead_name?: string } | null;
        const project = t.projects as { name?: string } | null;
        return {
          id: t.id,
          workspaceId: t.workspace_id,
          workspaceName: wsMap.get(t.workspace_id)?.name ?? "Workspace",
          title: t.title,
          description: t.description,
          dueAt: t.due_at,
          priority: t.priority,
          status: t.status,
          completedAt: t.completed_at,
          personId: t.person_id,
          personName: person?.full_name ?? null,
          leadId: t.lead_id,
          leadName: lead?.lead_name ?? null,
          projectId: t.project_id,
          projectName: project?.name ?? null,
          createdAt: t.created_at,
        };
      }),
      recentPeople: (peopleRes.data ?? []).map((p) => {
        const wsName = wsMap.get(p.workspace_id)?.name ?? "Workspace";
        return {
          id: p.id,
          workspaceId: p.workspace_id,
          workspaceName: wsName,
          fullName: p.full_name,
          countryCode: (p as { country_code?: string }).country_code ?? "+91",
          mobile: p.mobile,
          alternatePhone: null,
          email: p.email,
          roles: (p.roles ?? ["other"]) as PersonRole[],
          address: null,
          city: p.city,
          notes: p.notes,
          generalNotes: p.notes ?? null,
          businessName:
            (p as { business_name?: string | null }).business_name ?? null,
          gstin: (p as { gstin?: string | null }).gstin ?? null,
          tags: p.tags ?? [],
          lastContactedAt: p.last_contacted_at,
          createdAt: p.created_at,
          totalReceived: 0,
          totalPaid: 0,
          pendingReceived: 0,
          pendingPaid: 0,
          lastTransactionAt: null,
          associations: [],
        };
      }),
      recentActivity: (auditRes.data ?? []).map((a) =>
        mapAuditLogDbRow(a, wsMap, viewer?.userId, viewer?.fullName),
      ),
      unreadNotificationCount: notifPending ? 0 : (unreadCountRes.count ?? 0),
      recentNotifications: notifPending
        ? []
        : sortNotificationsByPriority(
          (notifDashRes.data ?? []).map((n) => mapNotificationDbRow(n, wsMap)),
        ).slice(0, 6),
      upcomingReminders: notifPending
        ? []
        : (reminderDashRes.data ?? []).map((r) => mapReminderDbRow(r, wsMap)),
      overdueItemsCount:
        overdueFollowUps.length +
        (notifPending
          ? 0
          : (reminderDashRes.data ?? []).filter(
            (r) => new Date(r.due_at).getTime() < now.getTime(),
          ).length) +
        openObligations.filter((o) => {
          const todayYmd = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Asia/Kolkata",
          }).format(now);
          return Boolean(o.dueDate && o.dueDate < todayYmd);
        }).length,
      notificationsSchemaPending: notifPending,
      ...budgetsSnapshot,
      ...approvalsSnapshot,
    },
  };
}



export interface PaginatedTransactionsResult {
  items: TransactionRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  filteredSummary?: {
    received: number;
    paid: number;
    netCashFlow: number;
    pendingIn: number;
    pendingOut: number;
    settledCount: number;
    pendingCount: number;
  };
}

function mapJoinedTransactionRow(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tx: any,
  wsMap: Map<string, Workspace>,
): TransactionRecord {
  const ws = wsMap.get(tx.workspace_id);
  const person = tx.people as { full_name?: string } | null;
  const project = tx.projects as { name?: string } | null;
  return {
    id: tx.id,
    workspaceId: tx.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    workspaceKind: ws?.kind === "personal" ? "personal" : "company",
    personId: tx.person_id,
    personName: resolveTransactionPersonName(person?.full_name ?? null, tx.notes),
    projectId: tx.project_id,
    projectName: project?.name ?? null,
    obligationId: tx.obligation_id,
    direction: tx.direction,
    amount: toExactRupees(tx.amount),
    currency: tx.currency,
    transactionDate: tx.transaction_date,
    purpose: tx.purpose,
    category: tx.category,
    paymentMethod: tx.payment_method,
    referenceNumber: tx.reference_number,
    status: tx.status,
    notes: tx.notes,
    createdAt: tx.created_at,
  };
}

export async function queryPaginatedMoneyTransactions({
  targetWorkspaceIds,
  wsMap,
  direction = "all",
  page = 1,
  pageSize = 25,
  search = "",
  paymentMethod = "all",
  status = "all",
}: {
  targetWorkspaceIds: string[];
  wsMap: Map<string, Workspace>;
  direction?: "all" | "in" | "out";
  page?: number;
  pageSize?: number;
  search?: string;
  paymentMethod?: string;
  status?: string;
}): Promise<{
  data: PaginatedTransactionsResult;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  const safePageSize = Math.min(50, Math.max(10, Math.floor(pageSize)));
  const safePage = Math.max(1, Math.floor(page));
  const empty: PaginatedTransactionsResult = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: safePageSize,
    totalPages: 1,
  };

  if (targetWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const offset = (safePage - 1) * safePageSize;

  const { data, count, error } = await runExcludingRecycled((activeOnly) => {
    let query = supabase
      .from("transactions")
      .select(
        "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
        { count: "exact" },
      )
      .in("workspace_id", targetWorkspaceIds);

    if (activeOnly) {
      query = query.is("deleted_at", null);
    }
    if (direction === "in" || direction === "out") {
      query = query.eq("direction", direction);
    }
    if (paymentMethod && paymentMethod !== "all") {
      query = query.eq("payment_method", paymentMethod);
    }
    if (status && status !== "all") {
      query = query.eq("status", status);
    }

    const qClean = search.trim().replace(/[%_,()]/g, " ");
    if (qClean.length > 0) {
      query = query.or(
        `purpose.ilike.%${qClean}%,category.ilike.%${qClean}%,reference_number.ilike.%${qClean}%`,
      );
    }

    return query
      .order("transaction_date", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + safePageSize - 1);
  });

  if (error) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(error),
      errorMessage: error.message,
    };
  }

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));

  return {
    schemaPending: false,
    data: {
      items: (data ?? []).map((tx) => mapJoinedTransactionRow(tx, wsMap)),
      totalCount,
      page: Math.min(safePage, totalPages),
      pageSize: safePageSize,
      totalPages,
    },
  };
}



export async function queryPaginatedReportsTransactions({
  targetWorkspaceIds,
  wsMap,
  preset = "month",
  customFrom,
  customTo,
  page = 1,
  pageSize = 25,
  search = "",
  direction = "all",
  personId = "all",
  projectId = "all",
  category = "all",
  paymentMethod = "all",
  sortBy = "transaction_date",
  sortDir = "desc",
  includeSummary = true,
}: {
  targetWorkspaceIds: string[];
  wsMap: Map<string, Workspace>;
  preset?: DateRangePreset;
  customFrom?: string;
  customTo?: string;
  page?: number;
  pageSize?: number;
  search?: string;
  direction?: ReportDirectionFilter;
  personId?: string;
  projectId?: string;
  category?: string;
  paymentMethod?: string;
  sortBy?: ReportSortField;
  sortDir?: ReportSortDir;
  includeSummary?: boolean;
}): Promise<{
  data: PaginatedTransactionsResult;
  schemaPending: boolean;
  errorMessage?: string;
}> {
  const safePageSize = Math.min(50, Math.max(10, Math.floor(pageSize)));
  const safePage = Math.max(1, Math.floor(page));
  const emptySummary = {
    received: 0,
    paid: 0,
    netCashFlow: 0,
    pendingIn: 0,
    pendingOut: 0,
    settledCount: 0,
    pendingCount: 0,
  };
  const empty: PaginatedTransactionsResult = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: safePageSize,
    totalPages: 1,
    filteredSummary: emptySummary,
  };

  if (targetWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const offset = (safePage - 1) * safePageSize;
  const ascending = sortDir === "asc";
  const sortColumn: ReportSortField =
    sortBy === "amount" ||
      sortBy === "purpose" ||
      sortBy === "category" ||
      sortBy === "status"
      ? sortBy
      : "transaction_date";

  const { data, count, error } = await runExcludingRecycled((activeOnly) => {
    let query = supabase
      .from("transactions")
      .select(
        "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
        { count: "exact" },
      )
      .in("workspace_id", targetWorkspaceIds);

    if (activeOnly) {
      query = query.is("deleted_at", null);
    }
    if (bounds.fromIso) {
      query = query.gte("transaction_date", bounds.fromIso);
    }
    if (bounds.toIso) {
      query = query.lte("transaction_date", bounds.toIso);
    }
    if (direction === "in" || direction === "out") {
      query = query.eq("direction", direction);
    }
    if (personId && personId !== "all") {
      query = query.eq("person_id", personId);
    }
    if (projectId && projectId !== "all") {
      query = query.eq("project_id", projectId);
    }
    if (category && category !== "all") {
      query = query.eq("category", category);
    }
    if (paymentMethod && paymentMethod !== "all") {
      query = query.eq("payment_method", paymentMethod);
    }

    const qClean = search.trim().replace(/[%_,()]/g, " ");
    if (qClean.length > 0) {
      query = query.or(
        `purpose.ilike.%${qClean}%,category.ilike.%${qClean}%,reference_number.ilike.%${qClean}%`,
      );
    }

    return query
      .order(sortColumn, { ascending })
      .order("id", { ascending: false })
      .range(offset, offset + safePageSize - 1);
  });

  if (error) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(error),
      errorMessage: error.message,
    };
  }

  let filteredSummary = emptySummary;
  if (includeSummary && (count ?? 0) > 0) {
    const agg = await computeFilteredTransactionSummaryPaise(supabase, {
      targetWorkspaceIds,
      fromIso: bounds.fromIso,
      toIso: bounds.toIso,
      direction,
      personId,
      projectId,
      category,
      paymentMethod,
      search,
    });
    filteredSummary = agg;
  }

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));

  const items: TransactionRecord[] = (data ?? []).map((tx) => {
    const ws = wsMap.get(tx.workspace_id);
    const person = tx.people as { full_name?: string } | null;
    const project = tx.projects as { name?: string } | null;
    return {
      id: tx.id,
      workspaceId: tx.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      personId: tx.person_id,
      personName: resolveTransactionPersonName(person?.full_name ?? null, tx.notes),
      projectId: tx.project_id,
      projectName: project?.name ?? null,
      obligationId: tx.obligation_id,
      direction: tx.direction,
      amount: toExactRupees(tx.amount),
      currency: tx.currency,
      transactionDate: tx.transaction_date,
      purpose: tx.purpose,
      category: tx.category,
      paymentMethod: tx.payment_method,
      referenceNumber: tx.reference_number,
      status: tx.status,
      notes: tx.notes,
      createdAt: tx.created_at,
    };
  });

  return {
    schemaPending: false,
    data: {
      items,
      totalCount,
      page: Math.min(safePage, totalPages),
      pageSize: safePageSize,
      totalPages,
      filteredSummary,
    },
  };
}



async function computeFilteredTransactionSummaryPaise(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  filters: {
    targetWorkspaceIds: string[];
    fromIso: string;
    toIso: string;
    direction: ReportDirectionFilter;
    personId: string;
    projectId: string;
    category: string;
    paymentMethod: string;
    search: string;
  },
): Promise<{
  received: number;
  paid: number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  settledCount: number;
  pendingCount: number;
}> {
  const qClean = filters.search.trim().replace(/[%_,()]/g, " ");
  // Fast SQL RPC path when no free-text search string is active
  if (!qClean) {
    const rpcRes = await supabase.rpc("get_advanced_reports_summary", {
      p_workspace_ids: filters.targetWorkspaceIds,
      p_from: filters.fromIso,
      p_to: filters.toIso,
      p_prev_from: null,
      p_prev_to: null,
      p_direction: filters.direction === "all" ? null : filters.direction,
      p_category: filters.category === "all" ? null : filters.category,
      p_person_id: filters.personId === "all" ? null : filters.personId,
      p_project_id: filters.projectId === "all" ? null : filters.projectId,
      p_payment_method:
        filters.paymentMethod === "all" ? null : filters.paymentMethod,
    });
    if (!rpcRes.error) {
      const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
      if (row) {
        return {
          received: toExactRupees(row.received_in_period),
          paid: toExactRupees(row.paid_in_period),
          netCashFlow: toExactRupees(row.net_cash_flow),
          pendingIn: toExactRupees(row.pending_in_period),
          pendingOut: toExactRupees(row.pending_out_period),
          settledCount: Number(row.settled_tx_count ?? 0),
          pendingCount: Number(row.pending_tx_count ?? 0),
        };
      }
    }
  }

  // Fallback / search-filtered batched paise summation
  const collected: {
    direction: "in" | "out";
    amount: number | string;
    status: string;
  }[] = [];
  const batchSize = 1000;
  for (let fromIdx = 0; fromIdx < 20000; fromIdx += batchSize) {
    const batchRes = await runExcludingRecycled((activeOnly) => {
      let query = supabase
        .from("transactions")
        .select("direction, amount, status")
        .in("workspace_id", filters.targetWorkspaceIds)
        .gte("transaction_date", filters.fromIso)
        .lte("transaction_date", filters.toIso);
      if (activeOnly) query = query.is("deleted_at", null);
      if (filters.direction === "in" || filters.direction === "out") {
        query = query.eq("direction", filters.direction);
      }
      if (filters.personId !== "all") {
        query = query.eq("person_id", filters.personId);
      }
      if (filters.projectId !== "all") {
        query = query.eq("project_id", filters.projectId);
      }
      if (filters.category !== "all") {
        query = query.eq("category", filters.category);
      }
      if (filters.paymentMethod !== "all") {
        query = query.eq("payment_method", filters.paymentMethod);
      }
      if (qClean) {
        query = query.or(
          `purpose.ilike.%${qClean}%,category.ilike.%${qClean}%,reference_number.ilike.%${qClean}%`,
        );
      }
      return query.order("id", { ascending: true }).range(fromIdx, fromIdx + batchSize - 1);
    });
    const rows = batchRes.data ?? [];
    for (const r of rows) {
      collected.push({
        direction: r.direction as "in" | "out",
        amount: r.amount,
        status: r.status,
      });
    }
    if (rows.length < batchSize) break;
  }

  const agg = summarizeTransactions(collected);
  return {
    received: agg.actualIn,
    paid: agg.actualOut,
    netCashFlow: agg.netCashFlow,
    pendingIn: agg.pendingIn,
    pendingOut: agg.pendingOut,
    settledCount: agg.settledCount,
    pendingCount: agg.pendingCount,
  };
}

export interface ExtendedMonthlyCashFlowPoint extends MonthlyCashFlowPoint {
  monthKey: string;
  netCashFlow: number;
  prevReceived: number;
  prevPaid: number;
}

export interface ReportPersonSummaryRow {
  personId: string;
  fullName: string;
  received: number;
  paid: number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  settledCount: number;
  pendingCount: number;
  openReceivable: number;
  openPayable: number;
}

export interface ReportProjectSummaryRow {
  projectId: string;
  projectName: string;
  status: string;
  budget: number | null;
  received: number;
  paid: number;
  netCashFlow: number;
  pendingIn: number;
  pendingOut: number;
  settledCount: number;
  pendingCount: number;
}

export interface ReportsPageData {
  periodLabel: string;
  compareLabel: string;
  compareMode: ComparisonMode;
  activeFilters: {
    direction: ReportDirectionFilter;
    category: string;
    personId: string;
    projectId: string;
    paymentMethod: string;
  };
  overview: {
    receivedInPeriod: number;
    paidInPeriod: number;
    netCashFlow: number;
    prevReceivedInPeriod: number;
    prevPaidInPeriod: number;
    pendingInTotal: number;
    pendingOutTotal: number;
    pendingTxCount: number;
    settledTxCount: number;
    totalReceivables: number;
    receivablesCount: number;
    totalPayables: number;
    payablesCount: number;
  };
  comparison: {
    received: PeriodComparisonMetric;
    paid: PeriodComparisonMetric;
    netCashFlow: PeriodComparisonMetric;
  };
  monthlyCashFlow: MonthlyCashFlowPoint[];
  extendedMonthlyCashFlow: ExtendedMonthlyCashFlowPoint[];
  byWorkspace: {
    workspaceId: string;
    workspaceName: string;
    received: number;
    paid: number;
    netCashFlow: number;
    pendingIn: number;
    pendingOut: number;
    txCount: number;
    pendingCount: number;
  }[];
  byCategory: {
    category: string;
    received: number;
    paid: number;
    pendingIn: number;
    pendingOut: number;
  }[];
  categoryBreakdown: CategoryComparisonRow[];
  byPeople: ReportPersonSummaryRow[];
  byProjects: ReportProjectSummaryRow[];
  outstandingObligations: ObligationRecord[];
  outstandingObligationsCount: number;
  peopleFilterOptions: { id: string; fullName: string }[];
  projectFilterOptions: { id: string; name: string }[];
  categoryFilterOptions: string[];
  transactionPage: PaginatedTransactionsResult;
  budgetsSummary?: BudgetRecord[];
  budgetPortfolio?: BudgetPortfolioSummary;
}

export interface GetReportsDataFilterOptions {
  compareMode?: ComparisonMode;
  direction?: ReportDirectionFilter;
  category?: string;
  personId?: string;
  projectId?: string;
  paymentMethod?: string;
}

export async function getReportsData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  preset: DateRangePreset = "month",
  customFrom?: string,
  customTo?: string,
  workspaceFilterId?: string,
  filterOptions: GetReportsDataFilterOptions = {},
): Promise<QueryResult<ReportsPageData>> {
  const compareMode: ComparisonMode = filterOptions.compareMode ?? "previous_period";
  const direction: ReportDirectionFilter = filterOptions.direction ?? "all";
  const category = filterOptions.category ?? "all";
  const personId = filterOptions.personId ?? "all";
  const projectId = filterOptions.projectId ?? "all";
  const paymentMethod = filterOptions.paymentMethod ?? "all";

  const bounds = resolveDateBounds(
    preset,
    customFrom,
    customTo,
    new Date(),
    compareMode,
  );
  const zeroComp = computePeriodComparison(0, 0);
  const empty: ReportsPageData = {
    periodLabel: bounds.label,
    compareLabel: bounds.compareLabel,
    compareMode,
    activeFilters: {
      direction,
      category,
      personId,
      projectId,
      paymentMethod,
    },
    overview: {
      receivedInPeriod: 0,
      paidInPeriod: 0,
      netCashFlow: 0,
      prevReceivedInPeriod: 0,
      prevPaidInPeriod: 0,
      pendingInTotal: 0,
      pendingOutTotal: 0,
      pendingTxCount: 0,
      settledTxCount: 0,
      totalReceivables: 0,
      receivablesCount: 0,
      totalPayables: 0,
      payablesCount: 0,
    },
    comparison: {
      received: zeroComp,
      paid: zeroComp,
      netCashFlow: zeroComp,
    },
    monthlyCashFlow: [],
    extendedMonthlyCashFlow: [],
    byWorkspace: [],
    byCategory: [],
    categoryBreakdown: [],
    byPeople: [],
    byProjects: [],
    outstandingObligations: [],
    outstandingObligationsCount: 0,
    peopleFilterOptions: [],
    projectFilterOptions: [],
    categoryFilterOptions: [],
    transactionPage: {
      items: [],
      totalCount: 0,
      page: 1,
      pageSize: 25,
      totalPages: 1,
    },
  };

  // Enforce scoped workspace boundary strictly (never accept unauthorized workspaceFilterId)
  const targetWorkspaceIds =
    workspaceFilterId &&
      workspaceFilterId !== "all" &&
      scopedWorkspaceIds.includes(workspaceFilterId)
      ? [workspaceFilterId]
      : scopedWorkspaceIds;

  if (targetWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const nowYear = istNow.getUTCFullYear();
  const nowMonth = istNow.getUTCMonth();

  // 12-month current window + prior 12-month window in IST
  const twelveMonthsAgo = new Date(Date.UTC(nowYear, nowMonth - 11, 1) - 5.5 * 60 * 60 * 1000);
  const twentyFourMonthsAgo = new Date(Date.UTC(nowYear, nowMonth - 23, 1) - 5.5 * 60 * 60 * 1000);
  const endOfCurrentMonth = new Date(
    Date.UTC(nowYear, nowMonth + 1, 0, 23, 59, 59, 999) - 5.5 * 60 * 60 * 1000,
  );
  const endOfPriorYearMonth = new Date(
    Date.UTC(nowYear - 1, nowMonth + 1, 0, 23, 59, 59, 999) - 5.5 * 60 * 60 * 1000,
  );

  const hasDimensionFilter =
    direction !== "all" ||
    category !== "all" ||
    personId !== "all" ||
    projectId !== "all" ||
    paymentMethod !== "all";

  const [
    advAggRes,
    fallbackAggRes,
    monthlyRes,
    prevMonthlyRes,
    wsRes,
    catRes,
    prevCatRes,
    peopleSummaryRes,
    projectSummaryRes,
    obRes,
    peopleOptRes,
    projectOptRes,
    txPageRes,
  ] = await Promise.all([
    supabase.rpc("get_advanced_reports_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_prev_from: bounds.prevFromIso,
      p_prev_to: bounds.prevToIso,
      p_direction: direction === "all" ? null : direction,
      p_category: category === "all" ? null : category,
      p_person_id: personId === "all" ? null : personId,
      p_project_id: projectId === "all" ? null : projectId,
      p_payment_method: paymentMethod === "all" ? null : paymentMethod,
    }),
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_prev_from: bounds.prevFromIso,
      p_prev_to: bounds.prevToIso,
    }),
    supabase.rpc("get_monthly_cashflow_series", {
      p_workspace_ids: targetWorkspaceIds,
      p_since: twelveMonthsAgo.toISOString(),
      p_until: endOfCurrentMonth.toISOString(),
      p_tz: "Asia/Kolkata",
    }),
    supabase.rpc("get_monthly_cashflow_series", {
      p_workspace_ids: targetWorkspaceIds,
      p_since: twentyFourMonthsAgo.toISOString(),
      p_until: endOfPriorYearMonth.toISOString(),
      p_tz: "Asia/Kolkata",
    }),
    supabase.rpc("get_reports_workspace_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
    }),
    supabase.rpc("get_reports_category_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
    }),
    supabase.rpc("get_reports_category_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.prevFromIso,
      p_to: bounds.prevToIso,
    }),
    supabase.rpc("get_reports_people_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_direction: direction === "all" ? null : direction,
      p_category: category === "all" ? null : category,
      p_project_id: projectId === "all" ? null : projectId,
      p_payment_method: paymentMethod === "all" ? null : paymentMethod,
    }),
    supabase.rpc("get_reports_projects_summary", {
      p_workspace_ids: targetWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_direction: direction === "all" ? null : direction,
      p_category: category === "all" ? null : category,
      p_person_id: personId === "all" ? null : personId,
      p_payment_method: paymentMethod === "all" ? null : paymentMethod,
    }),
    supabase
      .from("payment_obligations")
      .select("*, people(full_name)", { count: "exact" })
      .in("workspace_id", targetWorkspaceIds)
      .in("status", ["open", "partial"])
      .order("due_date", { ascending: true })
      .limit(100),
    supabase
      .from("people")
      .select("id, full_name")
      .in("workspace_id", targetWorkspaceIds)
      .order("full_name", { ascending: true })
      .limit(300),
    supabase
      .from("projects")
      .select("id, name, status, budget")
      .in("workspace_id", targetWorkspaceIds)
      .order("name", { ascending: true })
      .limit(200),
    queryPaginatedReportsTransactions({
      targetWorkspaceIds,
      wsMap,
      preset,
      customFrom,
      customTo,
      direction,
      category,
      personId,
      projectId,
      paymentMethod,
      page: 1,
      pageSize: 25,
    }),
  ]);

  const reportsDiag = classifyQueryErrors([
    fallbackAggRes.error,
    monthlyRes.error,
    wsRes.error,
    catRes.error,
    obRes.error,
    peopleOptRes.error,
    projectOptRes.error,
  ]);
  if (
    reportsDiag.schemaPending ||
    reportsDiag.errorMessage ||
    txPageRes.schemaPending ||
    txPageRes.errorMessage
  ) {
    return {
      data: empty,
      schemaPending: reportsDiag.schemaPending || txPageRes.schemaPending,
      errorMessage:
        reportsDiag.errorMessage ??
        txPageRes.errorMessage ??
        "Unable to load Reports.",
    };
  }

  // Use 013 filtered RPC if deployed; otherwise cleanly compute or use 010 fallback RPC
  const useAdvRpc = !advAggRes.error;
  const advRow = useAdvRpc
    ? Array.isArray(advAggRes.data)
      ? advAggRes.data[0]
      : advAggRes.data
    : null;
  const baseAggRow = Array.isArray(fallbackAggRes.data)
    ? fallbackAggRes.data[0]
    : fallbackAggRes.data;

  const filteredSummary = txPageRes.data.filteredSummary;
  const receivedInPeriod = advRow
    ? toExactRupees(advRow.received_in_period)
    : hasDimensionFilter && filteredSummary
      ? filteredSummary.received
      : baseAggRow
        ? toExactRupees(baseAggRow.received_in_period)
        : 0;
  const paidInPeriod = advRow
    ? toExactRupees(advRow.paid_in_period)
    : hasDimensionFilter && filteredSummary
      ? filteredSummary.paid
      : baseAggRow
        ? toExactRupees(baseAggRow.paid_in_period)
        : 0;
  const netCashFlow = fromPaise(
    toPaise(receivedInPeriod) - toPaise(paidInPeriod),
  );
  const prevReceivedInPeriod = advRow
    ? toExactRupees(advRow.prev_received_in_period)
    : baseAggRow
      ? toExactRupees(baseAggRow.prev_received_in_period)
      : 0;
  const prevPaidInPeriod = advRow
    ? toExactRupees(advRow.prev_paid_in_period)
    : baseAggRow
      ? toExactRupees(baseAggRow.prev_paid_in_period)
      : 0;
  const prevNetCashFlow = fromPaise(
    toPaise(prevReceivedInPeriod) - toPaise(prevPaidInPeriod),
  );

  const overview = {
    receivedInPeriod,
    paidInPeriod,
    netCashFlow,
    prevReceivedInPeriod,
    prevPaidInPeriod,
    pendingInTotal: advRow
      ? toExactRupees(advRow.pending_in_period)
      : hasDimensionFilter && filteredSummary
        ? filteredSummary.pendingIn
        : baseAggRow
          ? toExactRupees(baseAggRow.pending_in_total)
          : 0,
    pendingOutTotal: advRow
      ? toExactRupees(advRow.pending_out_period)
      : hasDimensionFilter && filteredSummary
        ? filteredSummary.pendingOut
        : baseAggRow
          ? toExactRupees(baseAggRow.pending_out_total)
          : 0,
    pendingTxCount: advRow
      ? Number(advRow.pending_tx_count ?? 0)
      : hasDimensionFilter && filteredSummary
        ? filteredSummary.pendingCount
        : baseAggRow
          ? Number(baseAggRow.pending_tx_count ?? 0)
          : 0,
    settledTxCount: advRow
      ? Number(advRow.settled_tx_count ?? 0)
      : filteredSummary
        ? filteredSummary.settledCount
        : 0,
    totalReceivables: advRow
      ? toExactRupees(advRow.total_receivables)
      : baseAggRow
        ? toExactRupees(baseAggRow.total_receivables)
        : 0,
    receivablesCount: advRow
      ? Number(advRow.receivables_count ?? 0)
      : baseAggRow
        ? Number(baseAggRow.receivables_count ?? 0)
        : 0,
    totalPayables: advRow
      ? toExactRupees(advRow.total_payables)
      : baseAggRow
        ? toExactRupees(baseAggRow.total_payables)
        : 0,
    payablesCount: advRow
      ? Number(advRow.payables_count ?? 0)
      : baseAggRow
        ? Number(baseAggRow.payables_count ?? 0)
        : 0,
  };

  // Build 12-month series + prior-year historical baseline
  const prevSeriesMap = new Map<string, { received: number; paid: number }>();
  for (const mRow of (prevMonthlyRes.data ?? []) as {
    month_key: string;
    received: number | string;
    paid: number | string;
  }[]) {
    prevSeriesMap.set(mRow.month_key, {
      received: toExactRupees(mRow.received),
      paid: toExactRupees(mRow.paid),
    });
  }

  const extendedBuckets = new Map<string, ExtendedMonthlyCashFlowPoint>();
  for (let i = 11; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(nowYear, nowMonth - i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const key = `${y}-${String(m).padStart(2, "0")}`;
    const prevYearKey = `${y - 1}-${String(m).padStart(2, "0")}`;
    const label = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-IN", {
      month: "short",
      year: "2-digit",
      timeZone: "UTC",
    });
    const prevVals = prevSeriesMap.get(prevYearKey) ?? { received: 0, paid: 0 };
    extendedBuckets.set(key, {
      monthKey: key,
      month: label,
      received: 0,
      paid: 0,
      netCashFlow: 0,
      prevReceived: prevVals.received,
      prevPaid: prevVals.paid,
    });
  }
  for (const mRow of (monthlyRes.data ?? []) as {
    month_key: string;
    received: number | string;
    paid: number | string;
  }[]) {
    const bucket = extendedBuckets.get(mRow.month_key);
    if (bucket) {
      bucket.received = toExactRupees(mRow.received);
      bucket.paid = toExactRupees(mRow.paid);
      bucket.netCashFlow = fromPaise(
        toPaise(bucket.received) - toPaise(bucket.paid),
      );
    }
  }
  const extendedMonthlyCashFlow = Array.from(extendedBuckets.values());
  const monthlyCashFlow: MonthlyCashFlowPoint[] = extendedMonthlyCashFlow
    .slice(-6)
    .map((m) => ({
      month: m.month,
      received: m.received,
      paid: m.paid,
    }));

  // Workspace breakdown
  const wsAgg = new Map<
    string,
    {
      received: number;
      paid: number;
      netCashFlow: number;
      pendingIn: number;
      pendingOut: number;
      txCount: number;
      pendingCount: number;
    }
  >();
  for (const id of targetWorkspaceIds) {
    wsAgg.set(id, {
      received: 0,
      paid: 0,
      netCashFlow: 0,
      pendingIn: 0,
      pendingOut: 0,
      txCount: 0,
      pendingCount: 0,
    });
  }
  for (const row of (wsRes.data ?? []) as {
    workspace_id: string;
    received: number | string;
    paid: number | string;
    net_cash_flow: number | string;
    pending_in: number | string;
    pending_out: number | string;
    tx_count: number | string;
    pending_count: number | string;
  }[]) {
    wsAgg.set(row.workspace_id, {
      received: toExactRupees(row.received),
      paid: toExactRupees(row.paid),
      netCashFlow: toExactRupees(row.net_cash_flow),
      pendingIn: toExactRupees(row.pending_in),
      pendingOut: toExactRupees(row.pending_out),
      txCount: Number(row.tx_count ?? 0),
      pendingCount: Number(row.pending_count ?? 0),
    });
  }

  // Categories with period comparison & % share
  const rawCats = (
    (catRes.data ?? []) as {
      category: string;
      received: number | string;
      paid: number | string;
      pending_in: number | string;
      pending_out: number | string;
    }[]
  ).map((row) => ({
    category: row.category || "General",
    received: toExactRupees(row.received),
    paid: toExactRupees(row.paid),
    pendingIn: toExactRupees(row.pending_in),
    pendingOut: toExactRupees(row.pending_out),
  }));
  const rawPrevCats = (
    (prevCatRes.data ?? []) as {
      category: string;
      received: number | string;
      paid: number | string;
    }[]
  ).map((row) => ({
    category: row.category || "General",
    received: toExactRupees(row.received),
    paid: toExactRupees(row.paid),
  }));
  const categoryBreakdown = buildCategoryReportRows(rawCats, rawPrevCats);

  // People & Project Financial Reports (use 013 RPCs or pre-013 fallback totals)
  const peopleNameMap = new Map<string, string>(
    (peopleOptRes.data ?? []).map((p) => [p.id, p.full_name]),
  );
  const projectMetaMap = new Map<
    string,
    { name: string; status: string; budget: number | null }
  >(
    (projectOptRes.data ?? []).map((pr) => [
      pr.id,
      {
        name: pr.name,
        status: pr.status,
        budget: pr.budget !== null && pr.budget !== undefined ? toExactRupees(pr.budget) : null,
      },
    ]),
  );

  let byPeople: ReportPersonSummaryRow[] = [];
  if (!peopleSummaryRes.error && peopleSummaryRes.data) {
    byPeople = (
      peopleSummaryRes.data as {
        person_id: string;
        received: number | string;
        paid: number | string;
        pending_in: number | string;
        pending_out: number | string;
        settled_count: number | string;
        pending_count: number | string;
        open_receivable: number | string;
        open_payable: number | string;
      }[]
    ).map((r) => {
      const rec = toExactRupees(r.received);
      const pd = toExactRupees(r.paid);
      return {
        personId: r.person_id,
        fullName: peopleNameMap.get(r.person_id) ?? "Contact",
        received: rec,
        paid: pd,
        netCashFlow: fromPaise(toPaise(rec) - toPaise(pd)),
        pendingIn: toExactRupees(r.pending_in),
        pendingOut: toExactRupees(r.pending_out),
        settledCount: Number(r.settled_count ?? 0),
        pendingCount: Number(r.pending_count ?? 0),
        openReceivable: toExactRupees(r.open_receivable),
        openPayable: toExactRupees(r.open_payable),
      };
    });
  } else {
    const legacyPeopleRes = await supabase.rpc("get_people_financial_totals", {
      p_workspace_ids: targetWorkspaceIds,
    });
    byPeople = (
      (legacyPeopleRes.data ?? []) as {
        person_id: string;
        total_received: number | string;
        total_paid: number | string;
        pending_received: number | string;
        pending_paid: number | string;
      }[]
    ).map((r) => {
      const rec = toExactRupees(r.total_received);
      const pd = toExactRupees(r.total_paid);
      return {
        personId: r.person_id,
        fullName: peopleNameMap.get(r.person_id) ?? "Contact",
        received: rec,
        paid: pd,
        netCashFlow: fromPaise(toPaise(rec) - toPaise(pd)),
        pendingIn: toExactRupees(r.pending_received),
        pendingOut: toExactRupees(r.pending_paid),
        settledCount: 0,
        pendingCount: 0,
        openReceivable: 0,
        openPayable: 0,
      };
    });
  }
  if (personId !== "all") {
    byPeople = byPeople.filter((p) => p.personId === personId);
  }

  let byProjects: ReportProjectSummaryRow[] = [];
  if (!projectSummaryRes.error && projectSummaryRes.data) {
    byProjects = (
      projectSummaryRes.data as {
        project_id: string;
        received: number | string;
        paid: number | string;
        pending_in: number | string;
        pending_out: number | string;
        settled_count: number | string;
        pending_count: number | string;
      }[]
    ).map((r) => {
      const rec = toExactRupees(r.received);
      const pd = toExactRupees(r.paid);
      const meta = projectMetaMap.get(r.project_id);
      return {
        projectId: r.project_id,
        projectName: meta?.name ?? "Project",
        status: meta?.status ?? "active",
        budget: meta?.budget ?? null,
        received: rec,
        paid: pd,
        netCashFlow: fromPaise(toPaise(rec) - toPaise(pd)),
        pendingIn: toExactRupees(r.pending_in),
        pendingOut: toExactRupees(r.pending_out),
        settledCount: Number(r.settled_count ?? 0),
        pendingCount: Number(r.pending_count ?? 0),
      };
    });
  } else {
    const legacyProjRes = await supabase.rpc("get_projects_financial_totals", {
      p_workspace_ids: targetWorkspaceIds,
    });
    byProjects = (
      (legacyProjRes.data ?? []) as {
        project_id: string;
        total_inflow: number | string;
        total_outflow: number | string;
        pending_inflow: number | string;
        pending_outflow: number | string;
      }[]
    ).map((r) => {
      const rec = toExactRupees(r.total_inflow);
      const pd = toExactRupees(r.total_outflow);
      const meta = projectMetaMap.get(r.project_id);
      return {
        projectId: r.project_id,
        projectName: meta?.name ?? "Project",
        status: meta?.status ?? "active",
        budget: meta?.budget ?? null,
        received: rec,
        paid: pd,
        netCashFlow: fromPaise(toPaise(rec) - toPaise(pd)),
        pendingIn: toExactRupees(r.pending_inflow),
        pendingOut: toExactRupees(r.pending_outflow),
        settledCount: 0,
        pendingCount: 0,
      };
    });
  }
  if (projectId !== "all") {
    byProjects = byProjects.filter((p) => p.projectId === projectId);
  }

  const outstandingObligations: ObligationRecord[] = (obRes.data ?? []).map(
    (o) => {
      const ws = wsMap.get(o.workspace_id);
      const person = o.people as { full_name?: string } | null;
      const expPaise = toPaise(o.expected_amount);
      const setPaise = toPaise(o.settled_amount);
      return {
        id: o.id,
        workspaceId: o.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        personId: o.person_id,
        personName: person?.full_name ?? null,
        projectId: o.project_id,
        direction: o.direction,
        title: o.title,
        expectedAmount: fromPaise(expPaise),
        settledAmount: fromPaise(setPaise),
        remainingAmount: fromPaise(Math.max(0, expPaise - setPaise)),
        dueDate: o.due_date,
        status: o.status,
        notes: o.notes,
        createdAt: o.created_at,
      };
    },
  );

  return {
    schemaPending: false,
    data: {
      periodLabel: bounds.label,
      compareLabel: bounds.compareLabel,
      compareMode,
      activeFilters: {
        direction,
        category,
        personId,
        projectId,
        paymentMethod,
      },
      overview,
      comparison: {
        received: computePeriodComparison(receivedInPeriod, prevReceivedInPeriod),
        paid: computePeriodComparison(paidInPeriod, prevPaidInPeriod),
        netCashFlow: computePeriodComparison(netCashFlow, prevNetCashFlow),
      },
      monthlyCashFlow,
      extendedMonthlyCashFlow,
      byWorkspace: Array.from(wsAgg.entries()).map(([workspaceId, stats]) => ({
        workspaceId,
        workspaceName: wsMap.get(workspaceId)?.name ?? "Workspace",
        received: stats.received,
        paid: stats.paid,
        netCashFlow: stats.netCashFlow,
        pendingIn: stats.pendingIn,
        pendingOut: stats.pendingOut,
        txCount: stats.txCount,
        pendingCount: stats.pendingCount,
      })),
      byCategory: rawCats,
      categoryBreakdown,
      byPeople,
      byProjects,
      outstandingObligations,
      outstandingObligationsCount:
        obRes.count ?? outstandingObligations.length,
      peopleFilterOptions: (peopleOptRes.data ?? []).map((p) => ({
        id: p.id,
        fullName: p.full_name,
      })),
      projectFilterOptions: (projectOptRes.data ?? []).map((pr) => ({
        id: pr.id,
        name: pr.name,
      })),
      categoryFilterOptions: Array.from(
        new Set(rawCats.map((c) => c.category)),
      ).sort(),
      transactionPage: txPageRes.data,
      ...(await getReportsBudgetsSection(targetWorkspaceIds, workspaces, {
        category,
        projectId,
      })),
    },
  };
}



export async function fetchFilteredTransactionsForExport({
  targetWorkspaceIds,
  wsMap,
  preset,
  customFrom,
  customTo,
  direction = "all",
  personId = "all",
  projectId = "all",
  category = "all",
  paymentMethod = "all",
  search = "",
  sortBy = "transaction_date",
  sortDir = "desc",
  maxRows = 10000,
}: {
  targetWorkspaceIds: string[];
  wsMap: Map<string, Workspace>;
  preset: DateRangePreset;
  customFrom?: string;
  customTo?: string;
  direction?: ReportDirectionFilter;
  personId?: string;
  projectId?: string;
  category?: string;
  paymentMethod?: string;
  search?: string;
  sortBy?: ReportSortField;
  sortDir?: ReportSortDir;
  maxRows?: number;
}): Promise<{
  rows: TransactionRecord[];
  truncated: boolean;
  errorMessage?: string;
}> {
  if (targetWorkspaceIds.length === 0) {
    return { rows: [], truncated: false };
  }

  const supabase = await createSupabaseServerClient();
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const ascending = sortDir === "asc";
  const sortColumn: ReportSortField =
    sortBy === "amount" ||
      sortBy === "purpose" ||
      sortBy === "category" ||
      sortBy === "status"
      ? sortBy
      : "transaction_date";

  const batchSize = 500;
  const collected: TransactionRecord[] = [];
  let truncated = false;

  for (let offset = 0; offset < maxRows; offset += batchSize) {
    const { data, error } = await runExcludingRecycled((activeOnly) => {
      let query = supabase
        .from("transactions")
        .select(
          "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
        )
        .in("workspace_id", targetWorkspaceIds)
        .gte("transaction_date", bounds.fromIso)
        .lte("transaction_date", bounds.toIso);

      if (activeOnly) query = query.is("deleted_at", null);
      if (direction === "in" || direction === "out") {
        query = query.eq("direction", direction);
      }
      if (personId && personId !== "all") {
        query = query.eq("person_id", personId);
      }
      if (projectId && projectId !== "all") {
        query = query.eq("project_id", projectId);
      }
      if (category && category !== "all") {
        query = query.eq("category", category);
      }
      if (paymentMethod && paymentMethod !== "all") {
        query = query.eq("payment_method", paymentMethod);
      }

      const qClean = search.trim().replace(/[%_,()]/g, " ");
      if (qClean.length > 0) {
        query = query.or(
          `purpose.ilike.%${qClean}%,category.ilike.%${qClean}%,reference_number.ilike.%${qClean}%`,
        );
      }

      return query
        .order(sortColumn, { ascending })
        .order("id", { ascending: false })
        .range(offset, offset + batchSize - 1);
    });

    if (error) {
      return { rows: [], truncated: false, errorMessage: error.message };
    }

    const batch = (data ?? []).map((tx) => {
      const ws = wsMap.get(tx.workspace_id);
      const person = tx.people as { full_name?: string } | null;
      const project = tx.projects as { name?: string } | null;
      return {
        id: tx.id,
        workspaceId: tx.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        workspaceKind: (ws?.kind === "personal" ? "personal" : "company") as
          | "personal"
          | "company",
        personId: tx.person_id,
        personName: person?.full_name ?? null,
        projectId: tx.project_id,
        projectName: project?.name ?? null,
        obligationId: tx.obligation_id,
        direction: tx.direction,
        amount: toExactRupees(tx.amount),
        currency: tx.currency,
        transactionDate: tx.transaction_date,
        purpose: tx.purpose,
        category: tx.category,
        paymentMethod: tx.payment_method,
        referenceNumber: tx.reference_number,
        status: tx.status,
        notes: tx.notes,
        createdAt: tx.created_at,
      };
    });

    collected.push(...batch);
    if (batch.length < batchSize) {
      break;
    }
    if (offset + batchSize >= maxRows) {
      truncated = true;
    }
  }

  return { rows: collected, truncated };
}

interface AuditLogDbRow {
  id: string;
  workspace_id: string | null;
  actor_user_id?: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: unknown;
  created_at: string;
}

function mapAuditLogDbRow(
  row: AuditLogDbRow,
  wsMap: Map<string, Workspace>,
  currentUserId?: string | null,
  currentUserName?: string | null,
): AuditLogItem {
  const rawMetadata =
    row.metadata && typeof row.metadata === "object"
      ? (row.metadata as Record<string, unknown>)
      : {};
  const normalized = normalizeAuditRecord({
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    actorUserId: row.actor_user_id ?? null,
    currentUserId,
    currentUserName,
    metadata: rawMetadata,
  });

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_id
      ? wsMap.get(row.workspace_id)?.name ?? null
      : null,
    actorUserId: normalized.actorUserId,
    actorDisplayName: normalized.actorDisplayName,
    action: row.action,
    actionKind: normalized.actionKind,
    actionLabel: normalized.actionLabel,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityName: normalized.entityName,
    moduleKey: normalized.moduleKey,
    moduleLabel: normalized.moduleLabel,
    summary: normalized.summary,
    source: normalized.source,
    changes: normalized.changes,
    href: normalized.href,
    metadata: normalized.safeMetadata,
    createdAt: row.created_at,
  };
}

export interface AuditActorOption {
  userId: string;
  label: string;
}

export interface PaginatedAuditLogsData {
  items: AuditLogItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  canFilterByActor: boolean;
  availableActors: AuditActorOption[];
  searchCapped?: boolean;
}

export async function queryPaginatedAuditLogs({
  scopedWorkspaceIds,
  workspaces,
  currentUserId,
  currentUserName,
  selectedWorkspaceId = "all",
  moduleFilter = "all",
  actionKind = "all",
  actorUserId = "all",
  fromDate = "",
  toDate = "",
  search = "",
  page = 1,
  pageSize = 25,
}: {
  scopedWorkspaceIds: string[];
  workspaces: Workspace[];
  currentUserId: string;
  currentUserName: string;
  selectedWorkspaceId?: string;
  moduleFilter?: AuditModuleKey | "all";
  actionKind?: AuditActionKind | "all";
  actorUserId?: string;
  fromDate?: string;
  toDate?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<QueryResult<PaginatedAuditLogsData>> {
  const safePageSize = Math.min(50, Math.max(10, Math.floor(pageSize)));
  const safePage = Math.max(1, Math.floor(page));
  const empty: PaginatedAuditLogsData = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: safePageSize,
    totalPages: 1,
    canFilterByActor: false,
    availableActors: [{ userId: currentUserId, label: currentUserName }],
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  // Determine actor filter permission from workspace_members
  const memberRes = await supabase
    .from("workspace_members")
    .select("workspace_id, user_id, role, status")
    .in("workspace_id", scopedWorkspaceIds)
    .eq("status", "active");

  if (memberRes.error && isMissingSchemaError(memberRes.error)) {
    return {
      data: empty,
      schemaPending: true,
      errorMessage: memberRes.error.message,
    };
  }

  const memberRows = memberRes.data ?? [];
  const hasPrivilegedActorView =
    memberRows.some(
      (m) =>
        m.user_id === currentUserId &&
        (m.role === "owner" || m.role === "admin"),
    ) ||
    workspaces.some(
      (w) =>
        scopedWorkspaceIds.includes(w.id) && w.ownerUserId === currentUserId,
    );

  const filterResolution = resolveAuditQueryFilters({
    scopedWorkspaceIds,
    selectedWorkspaceId,
    moduleFilter,
    actionKind,
    actorUserId,
    currentUserId,
    hasPrivilegedActorView,
    fromDate,
    toDate,
    page: safePage,
    pageSize: safePageSize,
  });

  if (!filterResolution.ok) {
    return {
      data: empty,
      schemaPending: false,
      errorMessage: filterResolution.errorMessage,
    };
  }

  const targetWorkspaceIds = filterResolution.targetWorkspaceIds;

  let query = supabase
    .from("audit_logs")
    .select(
      "id, workspace_id, actor_user_id, action, entity_type, entity_id, metadata, created_at",
      { count: "exact" },
    )
    .in("workspace_id", targetWorkspaceIds)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });

  if (filterResolution.entityTypes) {
    query = query.in("entity_type", [...filterResolution.entityTypes]);
  }
  if (
    filterResolution.actionPatterns &&
    filterResolution.actionPatterns.length > 0
  ) {
    query = query.or(
      filterResolution.actionPatterns
        .map((pat) => `action.like.${pat}`)
        .join(","),
    );
  } else if (filterResolution.actionLikePattern) {
    query = query.like("action", filterResolution.actionLikePattern);
  }
  if (filterResolution.actorUserId) {
    query = query.eq("actor_user_id", filterResolution.actorUserId);
  }
  if (filterResolution.fromIso) {
    query = query.gte("created_at", filterResolution.fromIso);
  }
  if (filterResolution.toIso) {
    query = query.lte("created_at", filterResolution.toIso);
  }

  const trimmedSearch = search.trim().toLowerCase();
  const offset = (filterResolution.safePage - 1) * filterResolution.safePageSize;

  let mappedItems: AuditLogItem[] = [];
  let totalCount = 0;
  let searchCapped = false;

  if (!trimmedSearch) {
    const { data, count, error } = await query.range(
      offset,
      offset + filterResolution.safePageSize - 1,
    );
    if (error) {
      return {
        data: empty,
        schemaPending: isMissingSchemaError(error),
        errorMessage: error.message,
      };
    }
    mappedItems = (data ?? []).map((row) =>
      mapAuditLogDbRow(row, wsMap, currentUserId, currentUserName),
    );
    totalCount = count ?? 0;
  } else {
    const SEARCH_WINDOW = 250;
    const { data, count, error } = await query.limit(SEARCH_WINDOW);
    if (error) {
      return {
        data: empty,
        schemaPending: isMissingSchemaError(error),
        errorMessage: error.message,
      };
    }
    searchCapped = (count ?? 0) > SEARCH_WINDOW;
    const normalized = (data ?? []).map((row) =>
      mapAuditLogDbRow(row, wsMap, currentUserId, currentUserName),
    );
    const filtered = normalized.filter((item) => {
      const haystacks = [
        item.action,
        item.actionLabel,
        item.moduleLabel,
        item.actorDisplayName,
        item.entityName ?? "",
        item.summary,
        item.workspaceName ?? "",
        item.entityId ?? "",
        ...item.changes.flatMap((c) => [
          c.label,
          c.previous ?? "",
          c.next ?? "",
        ]),
        ...Object.values(item.metadata).map((v) =>
          v === null ? "" : String(v),
        ),
      ];
      return haystacks.some((val) =>
        val.toLowerCase().includes(trimmedSearch),
      );
    });
    totalCount = filtered.length;
    mappedItems = filtered.slice(offset, offset + safePageSize);
  }

  // Build available actor options strictly from authorized workspace members + observed snapshots
  const actorLabelMap = new Map<string, string>();
  actorLabelMap.set(currentUserId, currentUserName);
  if (hasPrivilegedActorView) {
    for (const m of memberRows) {
      if (!actorLabelMap.has(m.user_id)) {
        actorLabelMap.set(m.user_id, `User ${m.user_id.slice(0, 8)}`);
      }
    }
    for (const item of mappedItems) {
      if (item.actorUserId && item.actorDisplayName !== "System") {
        actorLabelMap.set(item.actorUserId, item.actorDisplayName);
      }
    }
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / safePageSize));

  return {
    schemaPending: false,
    data: {
      items: mappedItems,
      totalCount,
      page: Math.min(safePage, totalPages),
      pageSize: safePageSize,
      totalPages,
      canFilterByActor: hasPrivilegedActorView,
      availableActors: Array.from(actorLabelMap.entries()).map(
        ([userId, label]) => ({ userId, label }),
      ),
      searchCapped,
    },
  };
}



export interface PaginatedRecycleBinData {
  items: RecycleBinItem[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  isWorkspaceOwnerForAll: boolean;
}

export async function queryPaginatedRecycleBinItems({
  scopedWorkspaceIds,
  workspaces,
  currentUserId,
  currentUserName,
  selectedWorkspaceId = "all",
  moduleFilter = "all",
  sortOrder = "newest",
  search = "",
  page = 1,
  pageSize = 25,
}: {
  scopedWorkspaceIds: string[];
  workspaces: Workspace[];
  currentUserId: string;
  currentUserName: string;
  selectedWorkspaceId?: string;
  moduleFilter?: string;
  sortOrder?: string;
  search?: string;
  page?: number;
  pageSize?: number;
}): Promise<QueryResult<PaginatedRecycleBinData>> {
  const filterResolution = resolveRecycleBinFilters({
    scopedWorkspaceIds,
    selectedWorkspaceId,
    moduleFilter,
    sortOrder,
    page,
    pageSize,
  });

  const empty: PaginatedRecycleBinData = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: filterResolution.safePageSize,
    totalPages: 1,
    isWorkspaceOwnerForAll: false,
  };

  if (!filterResolution.ok) {
    return {
      data: empty,
      schemaPending: false,
      errorMessage: filterResolution.errorMessage,
    };
  }

  const targetWorkspaceIds = filterResolution.targetWorkspaceIds;
  if (targetWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const wantTransactions =
    filterResolution.moduleFilter === "all" ||
    filterResolution.moduleFilter === "money_in" ||
    filterResolution.moduleFilter === "money_out";
  const wantDocuments =
    filterResolution.moduleFilter === "all" ||
    filterResolution.moduleFilter === "documents";
  const ascending = filterResolution.sortOrder === "oldest";

  const [txRes, docRes, memberRes] = await Promise.all([
    wantTransactions
      ? (() => {
        let q = supabase
          .from("transactions")
          .select(
            "id, workspace_id, direction, amount, currency, purpose, category, payment_method, status, transaction_date, deleted_at, deleted_by, people(full_name)",
          )
          .in("workspace_id", targetWorkspaceIds)
          .not("deleted_at", "is", null);
        if (filterResolution.moduleFilter === "money_in") {
          q = q.eq("direction", "in");
        } else if (filterResolution.moduleFilter === "money_out") {
          q = q.eq("direction", "out");
        }
        return q.order("deleted_at", { ascending }).limit(200);
      })()
      : Promise.resolve({ data: [], error: null }),
    wantDocuments
      ? supabase
        .from("document_metadata")
        .select(
          "id, workspace_id, category, title, file_name, file_size_bytes, transaction_id, deleted_at, deleted_by, people(full_name)",
        )
        .in("workspace_id", targetWorkspaceIds)
        .not("deleted_at", "is", null)
        .order("deleted_at", { ascending })
        .limit(200)
      : Promise.resolve({ data: [], error: null }),
    supabase
      .from("workspace_members")
      .select("workspace_id, role, status")
      .in("workspace_id", targetWorkspaceIds)
      .eq("user_id", currentUserId)
      .eq("status", "active"),
  ]);

  if (
    (txRes.error && isMissingColumnError(txRes.error)) ||
    (docRes.error && isMissingColumnError(docRes.error))
  ) {
    return {
      data: empty,
      schemaPending: true,
      errorMessage:
        "Recycle Bin requires database migration 010 to be applied before viewing deleted items.",
    };
  }

  const recycleDiag = classifyQueryErrors([
    txRes.error,
    docRes.error,
    memberRes.error && isMissingSchemaError(memberRes.error)
      ? memberRes.error
      : null,
  ]);

  if (recycleDiag.schemaPending || recycleDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: recycleDiag.schemaPending,
      errorMessage: recycleDiag.errorMessage ?? "Unable to load Recycle Bin.",
    };
  }

  const ownerWorkspaceIds = new Set<string>();
  for (const wsId of targetWorkspaceIds) {
    const ws = wsMap.get(wsId);
    if (ws?.ownerUserId === currentUserId) ownerWorkspaceIds.add(wsId);
  }
  for (const m of memberRes.data ?? []) {
    if (m.role === "owner" && m.status === "active") {
      ownerWorkspaceIds.add(m.workspace_id);
    }
  }

  const txRows = txRes.data ?? [];
  const docRows = docRes.data ?? [];

  // Check relationship constraints for permanent deletion safety
  const txIds = txRows.map((r) => r.id);
  const docIds = docRows.map((d) => d.id);

  const [linkedDocRefs, linkedQrRefs] = await Promise.all([
    txIds.length > 0
      ? supabase
        .from("document_metadata")
        .select("transaction_id")
        .in("transaction_id", txIds)
      : Promise.resolve({ data: [] }),
    docIds.length > 0
      ? supabase
        .from("person_upi_accounts")
        .select("qr_document_id")
        .in("qr_document_id", docIds)
      : Promise.resolve({ data: [] }),
  ]);

  const txLinkedDocCounts = new Map<string, number>();
  for (const r of linkedDocRefs.data ?? []) {
    if (!r.transaction_id) continue;
    txLinkedDocCounts.set(
      r.transaction_id,
      (txLinkedDocCounts.get(r.transaction_id) ?? 0) + 1,
    );
  }

  const docQrCounts = new Map<string, number>();
  for (const r of linkedQrRefs.data ?? []) {
    if (!r.qr_document_id) continue;
    docQrCounts.set(r.qr_document_id, (docQrCounts.get(r.qr_document_id) ?? 0) + 1);
  }

  const resolveActorLabel = (actorId: string | null | undefined) => {
    if (!actorId) return "Workspace Owner";
    if (actorId === currentUserId) return currentUserName;
    return `User ${actorId.slice(0, 8)}`;
  };

  const combined: RecycleBinItem[] = [];

  for (const tx of txRows) {
    const ws = wsMap.get(tx.workspace_id);
    const isOwner = ownerWorkspaceIds.has(tx.workspace_id);
    const person = tx.people as { full_name?: string } | null;
    const linkedDocs = txLinkedDocCounts.get(tx.id) ?? 0;
    const eligibility = evaluatePermanentDeleteEligibility({
      entityType: "transaction",
      isWorkspaceOwner: isOwner,
      isSoftDeleted: true,
      linkedDocumentsCount: linkedDocs,
    });

    const isIn = tx.direction === "in";
    combined.push({
      id: tx.id,
      entityType: "transaction",
      moduleKey: isIn ? "money_in" : "money_out",
      moduleLabel: isIn ? "Money In" : "Money Out",
      workspaceId: tx.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      title: tx.purpose,
      subtitle: [
        tx.category,
        person?.full_name ?? null,
        tx.payment_method ? String(tx.payment_method).replace("_", " ").toUpperCase() : null,
      ]
        .filter(Boolean)
        .join(" · "),
      amount: toExactRupees(tx.amount),
      currency: "INR",
      category: tx.category,
      deletedAt: tx.deleted_at as string,
      deletedByUserId: tx.deleted_by ?? null,
      deletedByName: resolveActorLabel(tx.deleted_by),
      canRestore: isOwner,
      canPermanentlyDelete: eligibility.allowed,
      deleteRestrictionReason: eligibility.reason,
    });
  }

  for (const doc of docRows) {
    const ws = wsMap.get(doc.workspace_id);
    const isOwner = ownerWorkspaceIds.has(doc.workspace_id);
    const person = doc.people as { full_name?: string } | null;
    const qrCount = docQrCounts.get(doc.id) ?? 0;
    const eligibility = evaluatePermanentDeleteEligibility({
      entityType: "document_metadata",
      isWorkspaceOwner: isOwner,
      isSoftDeleted: true,
      linkedUpiQrCount: qrCount,
    });

    combined.push({
      id: doc.id,
      entityType: "document_metadata",
      moduleKey: "documents",
      moduleLabel: "Document",
      workspaceId: doc.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      title: doc.title || doc.file_name,
      subtitle: [
        doc.file_name,
        doc.category?.replace("_", " "),
        person?.full_name ?? null,
      ]
        .filter(Boolean)
        .join(" · "),
      amount: null,
      currency: null,
      category: doc.category,
      deletedAt: doc.deleted_at as string,
      deletedByUserId: doc.deleted_by ?? null,
      deletedByName: resolveActorLabel(doc.deleted_by),
      canRestore: isOwner,
      canPermanentlyDelete: eligibility.allowed,
      deleteRestrictionReason: eligibility.reason,
    });
  }

  const ordered = filterAndSortRecycleBinItems({
    items: combined,
    search,
    sortOrder: filterResolution.sortOrder,
  });

  const totalCount = ordered.length;
  const totalPages = Math.max(
    1,
    Math.ceil(totalCount / filterResolution.safePageSize),
  );
  const clampedPage = Math.min(filterResolution.safePage, totalPages);
  const offset = (clampedPage - 1) * filterResolution.safePageSize;

  return {
    schemaPending: false,
    data: {
      items: ordered.slice(offset, offset + filterResolution.safePageSize),
      totalCount,
      page: clampedPage,
      pageSize: filterResolution.safePageSize,
      totalPages,
      isWorkspaceOwnerForAll: targetWorkspaceIds.every((id) =>
        ownerWorkspaceIds.has(id),
      ),
    },
  };
}



export interface RecurringOccurrenceWithTransaction extends RecurringOccurrenceRecord {
  transactionPurpose: string | null;
  transactionAmount: number | null;
  transactionDirection: "in" | "out" | null;
  transactionStatus: string | null;
  transactionRecycled: boolean;
}

export interface RecurringSchedulesPageData {
  schedules: RecurringScheduleRecord[];
  occurrences: RecurringOccurrenceWithTransaction[];
  people: {
    id: string;
    workspaceId: string;
    fullName: string;
    associatedWorkspaceIds: string[];
  }[];
  projects: { id: string; workspaceId: string; name: string }[];
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
}

export async function getRecurringSchedulesData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<RecurringSchedulesPageData>> {
  const empty: RecurringSchedulesPageData = {
    schedules: [],
    occurrences: [],
    people: [],
    projects: [],
    customCategoriesByWorkspace: {},
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [schedRes, occRes, peopleRes, linksRes, projRes, settingsRes] =
    await Promise.all([
      supabase
        .from("recurring_schedules")
        .select(
          "id, workspace_id, person_id, project_id, direction, title, amount, currency, category, payment_method, notes, frequency, custom_interval, custom_unit, execution_mode, start_date, end_date, anchor_day, next_run_date, last_run_date, occurrences_generated, status, created_at, people(full_name), projects(name)",
        )
        .in("workspace_id", scopedWorkspaceIds)
        .order("status", { ascending: true })
        .order("next_run_date", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: false }),
      supabase
        .from("recurring_transaction_occurrences")
        .select("id, schedule_id, workspace_id, occurrence_date, status, transaction_id, created_at")
        .in("workspace_id", scopedWorkspaceIds)
        .order("occurrence_date", { ascending: false })
        .order("created_at", { ascending: false })
        .limit(150),
      supabase
        .from("people")
        .select("id, workspace_id, full_name")
        .order("full_name", { ascending: true }),
      supabase
        .from("person_workspace_links")
        .select("person_id, workspace_id, is_active")
        .in("workspace_id", scopedWorkspaceIds),
      supabase
        .from("projects")
        .select("id, workspace_id, name")
        .in("workspace_id", scopedWorkspaceIds)
        .order("name", { ascending: true }),
      supabase
        .from("workspace_settings")
        .select("workspace_id, settings")
        .in("workspace_id", scopedWorkspaceIds),
    ]);

  const diag = classifyQueryErrors([
    schedRes.error,
    occRes.error,
    peopleRes.error,
    linksRes.error && isMissingSchemaError(linksRes.error) ? null : linksRes.error,
    projRes.error,
    settingsRes.error,
  ]);

  if (diag.schemaPending || diag.errorMessage) {
    return {
      data: empty,
      schemaPending: diag.schemaPending,
      errorMessage: diag.errorMessage ?? "Unable to load Recurring Transactions.",
    };
  }

  const occRows = occRes.data ?? [];
  const txIds = occRows
    .map((o) => o.transaction_id)
    .filter((id): id is string => Boolean(id));

  const txLookup = new Map<
    string,
    {
      purpose: string;
      amount: number;
      direction: "in" | "out";
      status: string;
      recycled: boolean;
    }
  >();

  if (txIds.length > 0) {
    const firstAttempt = await supabase
      .from("transactions")
      .select("id, purpose, amount, direction, status, deleted_at")
      .in("id", txIds);

    let rows: {
      id: string;
      purpose: string;
      amount: number | string;
      direction: "in" | "out";
      status: string;
      deleted_at?: string | null;
    }[] = firstAttempt.data ?? [];

    if (firstAttempt.error && isMissingColumnError(firstAttempt.error)) {
      const fallback = await supabase
        .from("transactions")
        .select("id, purpose, amount, direction, status")
        .in("id", txIds);
      rows = fallback.data ?? [];
    }

    for (const tx of rows) {
      txLookup.set(tx.id, {
        purpose: tx.purpose,
        amount: toExactRupees(tx.amount),
        direction: tx.direction,
        status: tx.status,
        recycled: Boolean(tx.deleted_at),
      });
    }
  }

  const personAssocMap = new Map<string, Set<string>>();
  for (const p of peopleRes.data ?? []) {
    personAssocMap.set(p.id, new Set([p.workspace_id]));
  }
  for (const link of linksRes.data ?? []) {
    if (!link.is_active) continue;
    const s = personAssocMap.get(link.person_id) ?? new Set<string>();
    s.add(link.workspace_id);
    personAssocMap.set(link.person_id, s);
  }
  const scopeSet = new Set(scopedWorkspaceIds);

  const customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]> = {};
  for (const wsId of scopedWorkspaceIds) {
    customCategoriesByWorkspace[wsId] = [];
  }
  for (const row of settingsRes.data ?? []) {
    customCategoriesByWorkspace[row.workspace_id] =
      parseCustomCategoriesFromSettings(row.workspace_id, row.settings);
  }

  const schedules: RecurringScheduleRecord[] = (schedRes.data ?? []).map((s) => {
    const ws = wsMap.get(s.workspace_id);
    const person = s.people as { full_name?: string } | null;
    const project = s.projects as { name?: string } | null;
    return {
      id: s.id,
      workspaceId: s.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      personId: s.person_id,
      personName: person?.full_name ?? null,
      projectId: s.project_id,
      projectName: project?.name ?? null,
      direction: s.direction,
      title: s.title,
      amount: toExactRupees(s.amount),
      currency: "INR",
      category: s.category,
      paymentMethod: s.payment_method,
      notes: s.notes,
      frequency: s.frequency,
      customInterval: Number(s.custom_interval ?? 1),
      customUnit: s.custom_unit,
      executionMode: s.execution_mode,
      startDate: s.start_date,
      endDate: s.end_date,
      anchorDay: Number(s.anchor_day),
      nextRunDate: s.next_run_date,
      lastRunDate: s.last_run_date,
      occurrencesGenerated: Number(s.occurrences_generated ?? 0),
      status: s.status,
      createdAt: s.created_at,
    };
  });

  const occurrences: RecurringOccurrenceWithTransaction[] = occRows.map((o) => {
    const txInfo = o.transaction_id ? txLookup.get(o.transaction_id) : undefined;
    return {
      id: o.id,
      scheduleId: o.schedule_id,
      workspaceId: o.workspace_id,
      occurrenceDate: o.occurrence_date,
      status: o.status,
      transactionId: o.transaction_id,
      createdAt: o.created_at,
      transactionPurpose: txInfo?.purpose ?? null,
      transactionAmount: txInfo?.amount ?? null,
      transactionDirection: txInfo?.direction ?? null,
      transactionStatus: txInfo?.status ?? null,
      transactionRecycled: Boolean(txInfo?.recycled),
    };
  });

  return {
    schemaPending: false,
    data: {
      schedules,
      occurrences,
      people: (peopleRes.data ?? [])
        .map((p) => {
          const associatedWorkspaceIds = Array.from(
            personAssocMap.get(p.id) ?? [p.workspace_id],
          );
          return {
            id: p.id,
            workspaceId: p.workspace_id,
            fullName: p.full_name,
            associatedWorkspaceIds,
          };
        })
        .filter((p) =>
          p.associatedWorkspaceIds.some((wsId) => scopeSet.has(wsId)),
        ),
      projects: (projRes.data ?? []).map((pr) => ({
        id: pr.id,
        workspaceId: pr.workspace_id,
        name: pr.name,
      })),
      customCategoriesByWorkspace,
    },
  };
}



interface RawNotificationDbRow {
  id: string;
  workspace_id: string;
  user_id: string;
  category: string;
  event_type: string;
  severity: string;
  title: string;
  body: string | null;
  entity_type: string | null;
  entity_id: string | null;
  action_href: string | null;
  due_date: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

interface RawReminderDbRow {
  id: string;
  workspace_id: string;
  user_id: string;
  title: string;
  description: string | null;
  due_date: string;
  due_time: string | null;
  due_at: string;
  priority: string;
  status: string;
  entity_type: string | null;
  entity_id: string | null;
  completed_at: string | null;
  dismissed_at: string | null;
  created_at: string;
}

function mapNotificationDbRow(
  row: RawNotificationDbRow,
  wsMap: Map<string, Workspace>,
): NotificationRecord {
  const ws = wsMap.get(row.workspace_id);
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    workspaceKind: ws?.kind === "personal" ? "personal" : "company",
    userId: row.user_id,
    category: row.category as NotificationCategory,
    eventType: row.event_type as NotificationEventType,
    severity: row.severity as NotificationSeverity,
    title: row.title,
    body: row.body,
    entityType: (row.entity_type as NotificationEntityType | null) ?? null,
    entityId: row.entity_id,
    actionHref: sanitizeInternalActionHref(row.action_href),
    dueDate: row.due_date,
    isRead: Boolean(row.is_read),
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

function mapReminderDbRow(
  row: RawReminderDbRow,
  wsMap: Map<string, Workspace>,
  entityLabels?: Map<string, string>,
): ReminderRecord {
  const ws = wsMap.get(row.workspace_id);
  const label =
    row.entity_type && row.entity_id && entityLabels
      ? entityLabels.get(`${row.entity_type}:${row.entity_id}`) ?? null
      : null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    workspaceKind: ws?.kind === "personal" ? "personal" : "company",
    userId: row.user_id,
    title: row.title,
    description: row.description,
    dueDate: row.due_date,
    dueTime: row.due_time ? row.due_time.slice(0, 5) : null,
    dueAt: row.due_at,
    priority: row.priority as ReminderPriority,
    status: row.status as ReminderStatus,
    entityType: (row.entity_type as ReminderLinkableEntityType | null) ?? null,
    entityId: row.entity_id,
    entityLabel: label,
    completedAt: row.completed_at,
    dismissedAt: row.dismissed_at,
    createdAt: row.created_at,
  };
}

export interface NotificationSummaryPayload {
  unreadCount: number;
  pendingReminderCount: number;
  notifications: NotificationRecord[];
  schemaPending: boolean;
  errorMessage?: string;
}

export async function getNotificationsSummaryForUser({
  scopedWorkspaceIds,
  workspaces,
  userId,
  limit = 8,
  syncDue = false,
}: {
  scopedWorkspaceIds: string[];
  workspaces: Workspace[];
  userId: string;
  limit?: number;
  syncDue?: boolean;
}): Promise<NotificationSummaryPayload> {
  if (scopedWorkspaceIds.length === 0 || !userId) {
    return {
      unreadCount: 0,
      pendingReminderCount: 0,
      notifications: [],
      schemaPending: false,
    };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const safeLimit = Math.max(1, Math.min(30, limit));

  if (syncDue) {
    const syncRes = await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: scopedWorkspaceIds,
    });
    if (syncRes.error && isMissingSchemaError(syncRes.error)) {
      return {
        unreadCount: 0,
        pendingReminderCount: 0,
        notifications: [],
        schemaPending: true,
      };
    }
  }

  const [listRes, unreadRes, reminderRes] = await Promise.all([
    supabase
      .from("notifications")
      .select(
        "id, workspace_id, user_id, category, event_type, severity, title, body, entity_type, entity_id, action_href, due_date, is_read, read_at, created_at",
      )
      .eq("user_id", userId)
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("is_read", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(safeLimit),
    supabase
      .from("notifications")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .eq("is_read", false),
    supabase
      .from("reminders")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .in("workspace_id", scopedWorkspaceIds)
      .eq("status", "pending"),
  ]);

  const diag = classifyQueryErrors([
    listRes.error,
    unreadRes.error,
    reminderRes.error,
  ]);
  if (diag.schemaPending || diag.errorMessage) {
    return {
      unreadCount: 0,
      pendingReminderCount: 0,
      notifications: [],
      schemaPending: diag.schemaPending,
      errorMessage: diag.errorMessage,
    };
  }

  return {
    unreadCount: unreadRes.count ?? 0,
    pendingReminderCount: reminderRes.count ?? 0,
    notifications: sortNotificationsByPriority(
      (listRes.data ?? []).map((row) => mapNotificationDbRow(row, wsMap)),
    ),
    schemaPending: false,
  };
}

export interface NotificationsLinkableEntities {
  transactions: { id: string; workspaceId: string; label: string }[];
  obligations: { id: string; workspaceId: string; label: string }[];
  recurringSchedules: { id: string; workspaceId: string; label: string }[];
  people: { id: string; workspaceId: string; label: string }[];
  leads: { id: string; workspaceId: string; label: string }[];
  projects: { id: string; workspaceId: string; label: string }[];
  tasks: { id: string; workspaceId: string; label: string }[];
}

export interface NotificationsCenterPageData {
  notifications: NotificationRecord[];
  reminders: ReminderRecord[];
  unreadCount: number;
  pendingReminderCount: number;
  linkableEntities: NotificationsLinkableEntities;
}

export async function getNotificationsAndRemindersData({
  scopedWorkspaceIds,
  workspaces,
  userId,
  syncDue = true,
}: {
  scopedWorkspaceIds: string[];
  workspaces: Workspace[];
  userId: string;
  syncDue?: boolean;
}): Promise<QueryResult<NotificationsCenterPageData>> {
  const empty: NotificationsCenterPageData = {
    notifications: [],
    reminders: [],
    unreadCount: 0,
    pendingReminderCount: 0,
    linkableEntities: {
      transactions: [],
      obligations: [],
      recurringSchedules: [],
      people: [],
      leads: [],
      projects: [],
      tasks: [],
    },
  };

  if (scopedWorkspaceIds.length === 0 || !userId) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  if (syncDue) {
    const syncRes = await supabase.rpc("sync_my_notifications", {
      p_workspace_ids: scopedWorkspaceIds,
    });
    if (syncRes.error && isMissingSchemaError(syncRes.error)) {
      return { data: empty, schemaPending: true };
    }
  }

  const [
    notifRes,
    reminderRes,
    txOptRes,
    obOptRes,
    recOptRes,
    peopleOptRes,
    leadsOptRes,
    projOptRes,
    taskOptRes,
  ] = await Promise.all([
    supabase
      .from("notifications")
      .select(
        "id, workspace_id, user_id, category, event_type, severity, title, body, entity_type, entity_id, action_href, due_date, is_read, read_at, created_at",
      )
      .eq("user_id", userId)
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("is_read", { ascending: true })
      .order("created_at", { ascending: false })
      .limit(120),
    supabase
      .from("reminders")
      .select(
        "id, workspace_id, user_id, title, description, due_date, due_time, due_at, priority, status, entity_type, entity_id, completed_at, dismissed_at, created_at",
      )
      .eq("user_id", userId)
      .in("workspace_id", scopedWorkspaceIds)
      .order("status", { ascending: true })
      .order("due_at", { ascending: true })
      .limit(120),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("transactions")
        .select("id, workspace_id, purpose, amount, direction")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("transaction_date", { ascending: false }).limit(80);
    }),
    supabase
      .from("payment_obligations")
      .select("id, workspace_id, title, direction, expected_amount, settled_amount")
      .in("workspace_id", scopedWorkspaceIds)
      .in("status", ["open", "partial"])
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("recurring_schedules")
      .select("id, workspace_id, title, direction, amount, status")
      .in("workspace_id", scopedWorkspaceIds)
      .in("status", ["active", "paused"])
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("people")
      .select("id, workspace_id, full_name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("full_name", { ascending: true })
      .limit(120),
    supabase
      .from("leads")
      .select("id, workspace_id, lead_name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("projects")
      .select("id, workspace_id, name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true })
      .limit(80),
    supabase
      .from("tasks")
      .select("id, workspace_id, title, status")
      .in("workspace_id", scopedWorkspaceIds)
      .neq("status", "completed")
      .order("created_at", { ascending: false })
      .limit(80),
  ]);

  const primaryDiag = classifyQueryErrors([notifRes.error, reminderRes.error]);
  if (primaryDiag.schemaPending || primaryDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: primaryDiag.schemaPending,
      errorMessage:
        primaryDiag.errorMessage ?? "Unable to load notifications and reminders.",
    };
  }

  const labelMap = new Map<string, string>();
  const linkableEntities: NotificationsLinkableEntities = {
    transactions: (txOptRes.data ?? []).map((t) => {
      const label = `${t.purpose} (${t.direction === "in" ? "+" : "-"}₹${toExactRupees(t.amount).toLocaleString("en-IN")})`;
      labelMap.set(`transaction:${t.id}`, label);
      return { id: t.id, workspaceId: t.workspace_id, label };
    }),
    obligations: (obOptRes.data ?? []).map((o) => {
      const rem = Math.max(0, toExactRupees(o.expected_amount) - toExactRupees(o.settled_amount));
      const label = `${o.title} (${o.direction} · ₹${rem.toLocaleString("en-IN")})`;
      labelMap.set(`payment_obligation:${o.id}`, label);
      return { id: o.id, workspaceId: o.workspace_id, label };
    }),
    recurringSchedules: (recOptRes.error ? [] : (recOptRes.data ?? [])).map((r) => {
      const label = `${r.title} (₹${toExactRupees(r.amount).toLocaleString("en-IN")})`;
      labelMap.set(`recurring_schedule:${r.id}`, label);
      return { id: r.id, workspaceId: r.workspace_id, label };
    }),
    people: (peopleOptRes.data ?? []).map((p) => {
      labelMap.set(`person:${p.id}`, p.full_name);
      return { id: p.id, workspaceId: p.workspace_id, label: p.full_name };
    }),
    leads: (leadsOptRes.data ?? []).map((l) => {
      labelMap.set(`lead:${l.id}`, l.lead_name);
      return { id: l.id, workspaceId: l.workspace_id, label: l.lead_name };
    }),
    projects: (projOptRes.data ?? []).map((pr) => {
      labelMap.set(`project:${pr.id}`, pr.name);
      return { id: pr.id, workspaceId: pr.workspace_id, label: pr.name };
    }),
    tasks: (taskOptRes.data ?? []).map((tk) => {
      labelMap.set(`task:${tk.id}`, tk.title);
      return { id: tk.id, workspaceId: tk.workspace_id, label: tk.title };
    }),
  };

  const notifications = sortNotificationsByPriority(
    (notifRes.data ?? []).map((n) => mapNotificationDbRow(n, wsMap)),
  );
  const reminders = (reminderRes.data ?? []).map((r) =>
    mapReminderDbRow(r, wsMap, labelMap),
  );

  return {
    schemaPending: false,
    data: {
      notifications,
      reminders,
      unreadCount: notifications.filter((n) => !n.isRead).length,
      pendingReminderCount: reminders.filter((r) => r.status === "pending").length,
      linkableEntities,
    },
  };
}



interface RawBudgetDbRow {
  id: string;
  workspace_id: string;
  name: string;
  budget_kind: string;
  scope_type: string;
  amount: number | string;
  currency: string;
  category: string | null;
  project_id: string | null;
  period_type: string;
  is_recurring: boolean;
  start_date: string;
  end_date: string;
  alert_thresholds: number[] | null;
  status: string;
  notes: string | null;
  created_at: string;
  projects?: { name?: string } | null;
}

interface RawBudgetActualRpcRow {
  budget_id: string;
  actual_amount: number | string;
  pending_amount: number | string;
  settled_tx_count: number | string;
  pending_tx_count: number | string;
}

function hydrateBudgetRecord(
  row: RawBudgetDbRow,
  wsMap: Map<string, Workspace>,
  actualRow?: RawBudgetActualRpcRow,
  prevActualAmount = 0,
): BudgetRecord {
  const ws = wsMap.get(row.workspace_id);
  const proj = row.projects as { name?: string } | null;
  const allocated = toExactRupees(row.amount);
  const actual = actualRow ? toExactRupees(actualRow.actual_amount) : 0;
  const pending = actualRow ? toExactRupees(actualRow.pending_amount) : 0;
  const thresholds =
    Array.isArray(row.alert_thresholds) && row.alert_thresholds.length > 0
      ? row.alert_thresholds.map(Number)
      : [50, 75, 90, 100, 120];
  const budgetKind = row.budget_kind as BudgetKind;
  const evalRes = evaluateBudgetUsage({
    allocatedAmount: allocated,
    actualAmount: actual,
    pendingAmount: pending,
    thresholds,
    budgetKind,
  });

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    workspaceKind: ws?.kind === "personal" ? "personal" : "company",
    name: row.name,
    budgetKind,
    scopeType: row.scope_type as BudgetScopeType,
    amount: allocated,
    currency: "INR",
    category: row.category,
    projectId: row.project_id,
    projectName: proj?.name ?? null,
    periodType: row.period_type as BudgetPeriodType,
    isRecurring: Boolean(row.is_recurring),
    startDate: row.start_date,
    endDate: row.end_date,
    alertThresholds: thresholds,
    status: row.status as BudgetStatus,
    notes: row.notes,
    actualAmount: evalRes.actual,
    pendingAmount: evalRes.pending,
    remainingAmount: evalRes.remaining,
    overAmount: evalRes.overAmount,
    percentUsed: evalRes.percentUsed,
    percentWithPending: evalRes.percentWithPending,
    healthTone: evalRes.healthTone as BudgetHealthTone,
    settledTxCount: actualRow ? Number(actualRow.settled_tx_count ?? 0) : 0,
    pendingTxCount: actualRow ? Number(actualRow.pending_tx_count ?? 0) : 0,
    prevActualAmount,
    createdAt: row.created_at,
  };
}

async function getDashboardBudgetsSnapshot(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<{
  activeBudgets: BudgetRecord[];
  budgetPortfolio: BudgetPortfolioSummary;
  budgetsSchemaPending: boolean;
}> {
  const emptyPortfolio = summarizeBudgetPortfolio([]);
  if (scopedWorkspaceIds.length === 0) {
    return {
      activeBudgets: [],
      budgetPortfolio: emptyPortfolio,
      budgetsSchemaPending: false,
    };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const [bRes, actRes] = await Promise.all([
    supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, amount, currency, category, project_id, period_type, is_recurring, start_date, end_date, alert_thresholds, status, notes, created_at, projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(30),
    supabase.rpc("get_budgets_actual_totals", {
      p_workspace_ids: scopedWorkspaceIds,
    }),
  ]);

  if (isMissingSchemaError(bRes.error) || isMissingSchemaError(actRes.error)) {
    return {
      activeBudgets: [],
      budgetPortfolio: emptyPortfolio,
      budgetsSchemaPending: true,
    };
  }
  if (bRes.error || actRes.error) {
    return {
      activeBudgets: [],
      budgetPortfolio: emptyPortfolio,
      budgetsSchemaPending: false,
    };
  }

  const actMap = new Map<string, RawBudgetActualRpcRow>(
    ((actRes.data ?? []) as RawBudgetActualRpcRow[]).map((a) => [a.budget_id, a]),
  );
  const hydrated = ((bRes.data ?? []) as RawBudgetDbRow[]).map((row) =>
    hydrateBudgetRecord(row, wsMap, actMap.get(row.id), 0),
  );
  const portfolio = summarizeBudgetPortfolio(
    hydrated.map((b) => ({
      workspaceId: b.workspaceId,
      status: b.status,
      budgetKind: b.budgetKind,
      scopeType: b.scopeType,
      allocated: b.amount,
      actual: b.actualAmount,
      percentUsed: b.percentUsed,
    })),
  );

  return {
    activeBudgets: hydrated
      .sort((a, b) => b.percentUsed - a.percentUsed)
      .slice(0, 6),
    budgetPortfolio: portfolio,
    budgetsSchemaPending: false,
  };
}

async function getReportsBudgetsSection(
  targetWorkspaceIds: string[],
  workspaces: Workspace[],
  filters: { category: string; projectId: string },
): Promise<{
  budgetsSummary: BudgetRecord[];
  budgetPortfolio: BudgetPortfolioSummary;
}> {
  const snap = await getDashboardBudgetsSnapshot(targetWorkspaceIds, workspaces);
  if (snap.budgetsSchemaPending || snap.activeBudgets.length === 0) {
    return {
      budgetsSummary: [],
      budgetPortfolio: snap.budgetPortfolio,
    };
  }
  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const [allRes, actRes] = await Promise.all([
    supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, amount, currency, category, project_id, period_type, is_recurring, start_date, end_date, alert_thresholds, status, notes, created_at, projects(name)",
      )
      .in("workspace_id", targetWorkspaceIds)
      .neq("status", "archived")
      .order("status", { ascending: true })
      .order("end_date", { ascending: false })
      .limit(80),
    supabase.rpc("get_budgets_actual_totals", {
      p_workspace_ids: targetWorkspaceIds,
    }),
  ]);
  if (allRes.error || actRes.error) {
    return {
      budgetsSummary: snap.activeBudgets,
      budgetPortfolio: snap.budgetPortfolio,
    };
  }
  const actMap = new Map<string, RawBudgetActualRpcRow>(
    ((actRes.data ?? []) as RawBudgetActualRpcRow[]).map((a) => [a.budget_id, a]),
  );
  let records = ((allRes.data ?? []) as RawBudgetDbRow[]).map((row) =>
    hydrateBudgetRecord(row, wsMap, actMap.get(row.id), 0),
  );
  if (filters.category !== "all") {
    records = records.filter(
      (b) => b.scopeType === "overall" || b.category === filters.category,
    );
  }
  if (filters.projectId !== "all") {
    records = records.filter(
      (b) => b.scopeType === "overall" || b.projectId === filters.projectId,
    );
  }
  return {
    budgetsSummary: records,
    budgetPortfolio: summarizeBudgetPortfolio(
      records.map((b) => ({
        workspaceId: b.workspaceId,
        status: b.status,
        budgetKind: b.budgetKind,
        scopeType: b.scopeType,
        allocated: b.amount,
        actual: b.actualAmount,
        percentUsed: b.percentUsed,
      })),
    ),
  };
}

export interface BudgetsPageData {
  budgets: BudgetRecord[];
  portfolio: BudgetPortfolioSummary;
  projects: { id: string; workspaceId: string; name: string }[];
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
  monthlySeries: MonthlyCashFlowPoint[];
}

export async function getBudgetsListData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<BudgetsPageData>> {
  const empty: BudgetsPageData = {
    budgets: [],
    portfolio: summarizeBudgetPortfolio([]),
    projects: [],
    customCategoriesByWorkspace: {},
    monthlySeries: [],
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  // Advance recurring budgets safely when expired (ignores cleanly if 014 is pending)
  await supabase.rpc("advance_my_recurring_budgets", {
    p_workspace_ids: scopedWorkspaceIds,
  });

  const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const sixMonthsAgo = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() - 5, 1) - 5.5 * 60 * 60 * 1000,
  );
  const endMonth = new Date(
    Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() + 1, 0, 23, 59, 59, 999) -
    5.5 * 60 * 60 * 1000,
  );

  const [bRes, actRes, projRes, customCatsMap, monthlyRes] = await Promise.all([
    supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, amount, currency, category, project_id, period_type, is_recurring, start_date, end_date, alert_thresholds, status, notes, created_at, projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("status", { ascending: true })
      .order("end_date", { ascending: false })
      .limit(120),
    supabase.rpc("get_budgets_actual_totals", {
      p_workspace_ids: scopedWorkspaceIds,
    }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("projects")
        .select("id, workspace_id, name")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("name", { ascending: true }).limit(150);
    }),
    getWorkspaceCustomCategoriesMap(scopedWorkspaceIds),
    supabase.rpc("get_monthly_cashflow_series", {
      p_workspace_ids: scopedWorkspaceIds,
      p_since: sixMonthsAgo.toISOString(),
      p_until: endMonth.toISOString(),
      p_tz: "Asia/Kolkata",
    }),
  ]);

  const diag = classifyQueryErrors([bRes.error, actRes.error]);
  if (diag.schemaPending || diag.errorMessage) {
    return {
      data: empty,
      schemaPending: diag.schemaPending,
      errorMessage: diag.errorMessage ?? "Unable to load Budgets.",
    };
  }

  const actMap = new Map<string, RawBudgetActualRpcRow>(
    ((actRes.data ?? []) as RawBudgetActualRpcRow[]).map((a) => [a.budget_id, a]),
  );

  const budgets = ((bRes.data ?? []) as RawBudgetDbRow[]).map((row) =>
    hydrateBudgetRecord(row, wsMap, actMap.get(row.id), 0),
  );

  const portfolio = summarizeBudgetPortfolio(
    budgets.map((b) => ({
      workspaceId: b.workspaceId,
      status: b.status,
      budgetKind: b.budgetKind,
      scopeType: b.scopeType,
      allocated: b.amount,
      actual: b.actualAmount,
      percentUsed: b.percentUsed,
    })),
  );

  const monthBuckets = new Map<string, { label: string; received: number; paid: number }>();
  for (let i = 5; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    const label = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 15)).toLocaleDateString(
      "en-IN",
      { month: "short", timeZone: "UTC" },
    );
    monthBuckets.set(key, { label, received: 0, paid: 0 });
  }
  for (const mRow of (monthlyRes.data ?? []) as {
    month_key: string;
    received: number | string;
    paid: number | string;
  }[]) {
    const b = monthBuckets.get(mRow.month_key);
    if (b) {
      b.received = toExactRupees(mRow.received);
      b.paid = toExactRupees(mRow.paid);
    }
  }

  return {
    schemaPending: false,
    data: {
      budgets,
      portfolio,
      projects: (projRes.data ?? []).map((p) => ({
        id: p.id,
        workspaceId: p.workspace_id,
        name: p.name,
      })),
      customCategoriesByWorkspace: customCatsMap,
      monthlySeries: Array.from(monthBuckets.values()).map((m) => ({
        month: m.label,
        received: m.received,
        paid: m.paid,
      })),
    },
  };
}



export interface BudgetDetailData {
  budget: BudgetRecord | null;
  periods: BudgetPeriodRecord[];
  transactions: TransactionRecord[];
  notifications: NotificationRecord[];
  projects: { id: string; workspaceId: string; name: string }[];
  customCategoriesByWorkspace: Record<string, WorkspaceCustomCategory[]>;
}

export async function getBudgetDetailData(
  budgetId: string,
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  userId?: string,
): Promise<QueryResult<BudgetDetailData>> {
  const empty: BudgetDetailData = {
    budget: null,
    periods: [],
    transactions: [],
    notifications: [],
    projects: [],
    customCategoriesByWorkspace: {},
  };

  if (!budgetId || scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [bRes, periodsRes, actRes, projRes, customCatsMap] = await Promise.all([
    supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, amount, currency, category, project_id, period_type, is_recurring, start_date, end_date, alert_thresholds, status, notes, created_at, projects(name)",
      )
      .eq("id", budgetId)
      .in("workspace_id", scopedWorkspaceIds)
      .maybeSingle(),
    supabase
      .from("budget_periods")
      .select("id, budget_id, workspace_id, period_label, period_start, period_end, allocated_amount, status, created_at")
      .eq("budget_id", budgetId)
      .in("workspace_id", scopedWorkspaceIds)
      .order("period_start", { ascending: false })
      .limit(24),
    supabase.rpc("get_budgets_actual_totals", {
      p_workspace_ids: scopedWorkspaceIds,
    }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("projects")
        .select("id, workspace_id, name")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("name", { ascending: true }).limit(150);
    }),
    getWorkspaceCustomCategoriesMap(scopedWorkspaceIds),
  ]);

  const diag = classifyQueryErrors([bRes.error, periodsRes.error, actRes.error]);
  if (diag.schemaPending || diag.errorMessage) {
    return {
      data: empty,
      schemaPending: diag.schemaPending,
      errorMessage: diag.errorMessage ?? "Unable to load budget details.",
    };
  }

  const rawBudget = bRes.data as RawBudgetDbRow | null;
  if (!rawBudget) {
    return { data: empty, schemaPending: false };
  }

  const expectedDirection = rawBudget.budget_kind === "income_target" ? "in" : "out";
  const fromIso = `${rawBudget.start_date}T00:00:00.000+05:30`;
  const toIso = `${rawBudget.end_date}T23:59:59.999+05:30`;

  // Also fetch historical transactions across up to last 6 closed periods for period-by-period actuals
  const periodRows = (periodsRes.data ?? []) as {
    id: string;
    budget_id: string;
    workspace_id: string;
    period_label: string;
    period_start: string;
    period_end: string;
    allocated_amount: number | string;
    status: string;
    created_at: string;
  }[];
  const minPeriodStart =
    periodRows.length > 0
      ? periodRows[periodRows.length - 1].period_start
      : rawBudget.start_date;

  const [txRes, histTxRes, notifRes] = await Promise.all([
    runExcludingRecycled((activeOnly) => {
      let query = supabase
        .from("transactions")
        .select(
          "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
        )
        .eq("workspace_id", rawBudget.workspace_id)
        .eq("direction", expectedDirection)
        .neq("status", "cancelled")
        .gte("transaction_date", fromIso)
        .lte("transaction_date", toIso);

      if (activeOnly) query = query.is("deleted_at", null);
      if (rawBudget.scope_type === "category" && rawBudget.category) {
        if (rawBudget.category === "General") {
          query = query.or("category.eq.General,category.is.null");
        } else {
          query = query.eq("category", rawBudget.category);
        }
      } else if (rawBudget.scope_type === "project" && rawBudget.project_id) {
        query = query.eq("project_id", rawBudget.project_id);
      }
      return query.order("transaction_date", { ascending: false }).limit(200);
    }),
    runExcludingRecycled((activeOnly) => {
      let query = supabase
        .from("transactions")
        .select("workspace_id, direction, amount, status, transaction_date, category, project_id")
        .eq("workspace_id", rawBudget.workspace_id)
        .eq("direction", expectedDirection)
        .neq("status", "cancelled")
        .gte("transaction_date", `${minPeriodStart}T00:00:00.000+05:30`)
        .lte("transaction_date", toIso);
      if (activeOnly) query = query.is("deleted_at", null);
      if (rawBudget.scope_type === "project" && rawBudget.project_id) {
        query = query.eq("project_id", rawBudget.project_id);
      }
      return query.limit(2000);
    }),
    userId
      ? supabase
        .from("notifications")
        .select(
          "id, workspace_id, user_id, category, event_type, severity, title, body, entity_type, entity_id, action_href, due_date, is_read, read_at, created_at",
        )
        .eq("user_id", userId)
        .eq("workspace_id", rawBudget.workspace_id)
        .eq("entity_type", "budget")
        .eq("entity_id", rawBudget.id)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(20)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const histTxList = ((histTxRes.data ?? []) as {
    workspace_id: string;
    direction: "in" | "out";
    amount: number | string;
    status: string;
    transaction_date: string;
    category: string | null;
    project_id: string | null;
  }[]).map((t) => ({
    workspaceId: t.workspace_id,
    direction: t.direction,
    amount: t.amount,
    status: t.status,
    transactionDate: t.transaction_date,
    category: t.category,
    projectId: t.project_id,
    deletedAt: null,
  }));

  const periods: BudgetPeriodRecord[] = periodRows.map((p) => {
    const calc = calculateBudgetActualsFromTransactions(
      {
        workspaceId: rawBudget.workspace_id,
        budgetKind: rawBudget.budget_kind as BudgetKind,
        scopeType: rawBudget.scope_type as BudgetScopeType,
        category: rawBudget.category,
        projectId: rawBudget.project_id,
        startDate: p.period_start,
        endDate: p.period_end,
      },
      histTxList,
    );
    const allocated = toExactRupees(p.allocated_amount);
    const evalRes = evaluateBudgetUsage({
      allocatedAmount: allocated,
      actualAmount: calc.actualAmount,
      pendingAmount: calc.pendingAmount,
      budgetKind: rawBudget.budget_kind as BudgetKind,
    });
    return {
      id: p.id,
      budgetId: p.budget_id,
      workspaceId: p.workspace_id,
      periodLabel: p.period_label,
      periodStart: p.period_start,
      periodEnd: p.period_end,
      allocatedAmount: allocated,
      status: p.status === "closed" ? "closed" : "active",
      actualAmount: evalRes.actual,
      pendingAmount: evalRes.pending,
      percentUsed: evalRes.percentUsed,
      createdAt: p.created_at,
    };
  });

  const previousClosedPeriod = periods.find(
    (p) =>
      p.periodStart !== rawBudget.start_date || p.periodEnd !== rawBudget.end_date,
  );

  const actMap = new Map<string, RawBudgetActualRpcRow>(
    ((actRes.data ?? []) as RawBudgetActualRpcRow[]).map((a) => [a.budget_id, a]),
  );

  const budget = hydrateBudgetRecord(
    rawBudget,
    wsMap,
    actMap.get(rawBudget.id),
    previousClosedPeriod?.actualAmount ?? 0,
  );

  const todayIst = getTodayIstCalendarYmd();
  void todayIst;

  return {
    schemaPending: false,
    data: {
      budget,
      periods,
      transactions: (txRes.data ?? []).map((tx) => mapJoinedTransactionRow(tx, wsMap)),
      notifications: notifRes.error
        ? []
        : ((notifRes.data ?? []) as RawNotificationDbRow[]).map((n) =>
          mapNotificationDbRow(n, wsMap),
        ),
      projects: (projRes.data ?? []).map((p) => ({
        id: p.id,
        workspaceId: p.workspace_id,
        name: p.name,
      })),
      customCategoriesByWorkspace: customCatsMap,
    },
  };
}



interface RawApprovalPolicyDbRow {
  id: string;
  workspace_id: string;
  operation_type: string;
  is_enabled: boolean;
  require_all_operations: boolean;
  min_amount: number | string;
  category_rules: string[] | null;
  amount_tiers: unknown;
  eligible_roles: string[] | null;
  required_approvals: number;
  policy_version: number;
  updated_at: string;
}

interface RawApprovalDecisionDbRow {
  id: string;
  request_id: string;
  workspace_id: string;
  actor_user_id: string;
  actor_name_snapshot: string;
  actor_role: string;
  decision: string;
  comment: string | null;
  created_at: string;
}

interface RawApprovalRequestDbRow {
  id: string;
  request_number: string;
  workspace_id: string;
  requester_user_id: string;
  requester_name_snapshot: string;
  operation_type: string;
  status: string;
  amount: number | string | null;
  summary: string;
  payload: Record<string, unknown> | null;
  policy_id: string | null;
  policy_version: number;
  policy_snapshot: Record<string, unknown> | null;
  required_approvals: number;
  approvals_count: number;
  executed_entity_type: string | null;
  executed_entity_id: string | null;
  decision_reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
}

function normalizeAmountTiers(raw: unknown): ApprovalAmountTier[] {
  if (!Array.isArray(raw)) return [];
  const tiers: ApprovalAmountTier[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { minAmount?: unknown; requiredApprovals?: unknown };
    const minAmount = Number(obj.minAmount);
    const requiredApprovals = Math.trunc(Number(obj.requiredApprovals));
    if (
      Number.isFinite(minAmount) &&
      minAmount >= 0 &&
      Number.isFinite(requiredApprovals) &&
      requiredApprovals >= 1 &&
      requiredApprovals <= 5
    ) {
      tiers.push({ minAmount, requiredApprovals });
    }
  }
  return tiers.sort((a, b) => a.minAmount - b.minAmount);
}

function mapApprovalPolicyRow(
  row: RawApprovalPolicyDbRow,
  wsMap: Map<string, Workspace>,
): ApprovalPolicyRecord {
  const op: ApprovalPolicyOperationType =
    row.operation_type === "budget_change" ? "budget_change" : "money_out";
  const roles = (row.eligible_roles ?? ["owner", "admin"]).filter(
    (r): r is EligibleApproverRole =>
      r === "owner" || r === "admin" || r === "member",
  );
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    workspaceName: wsMap.get(row.workspace_id)?.name ?? "Workspace",
    operationType: op,
    isEnabled: Boolean(row.is_enabled),
    requireAllOperations: Boolean(row.require_all_operations),
    minAmount: toExactRupees(row.min_amount),
    categoryRules: row.category_rules ?? [],
    amountTiers: normalizeAmountTiers(row.amount_tiers),
    eligibleRoles: roles.length > 0 ? roles : ["owner", "admin"],
    requiredApprovals: Math.min(5, Math.max(1, Number(row.required_approvals || 1))),
    policyVersion: Number(row.policy_version || 1),
    updatedAt: row.updated_at,
  };
}

function mapApprovalDecisionRow(
  row: RawApprovalDecisionDbRow,
): ApprovalDecisionRecord {
  return {
    id: row.id,
    requestId: row.request_id,
    workspaceId: row.workspace_id,
    actorUserId: row.actor_user_id,
    actorName: row.actor_name_snapshot || "Workspace Member",
    actorRole: row.actor_role,
    decision: row.decision as ApprovalDecisionAction,
    comment: row.comment,
    createdAt: row.created_at,
  };
}

function mapApprovalRequestRow(
  row: RawApprovalRequestDbRow,
  wsMap: Map<string, Workspace>,
  decisionsByReq?: Map<string, ApprovalDecisionRecord[]>,
): ApprovalRequestRecord {
  const ws = wsMap.get(row.workspace_id);
  const snap = (row.policy_snapshot ?? {}) as ApprovalRequestRecord["policySnapshot"];
  return {
    id: row.id,
    requestNumber: row.request_number,
    workspaceId: row.workspace_id,
    workspaceName: ws?.name ?? "Workspace",
    workspaceKind: ws?.kind === "personal" ? "personal" : "company",
    requesterUserId: row.requester_user_id,
    requesterName: row.requester_name_snapshot || "Team Member",
    operationType: row.operation_type as ApprovalOperationType,
    status: row.status as ApprovalRequestStatus,
    amount: row.amount !== null && row.amount !== undefined ? toExactRupees(row.amount) : null,
    summary: row.summary,
    payload: row.payload ?? {},
    policyId: row.policy_id,
    policyVersion: Number(row.policy_version || 1),
    policySnapshot: snap,
    requiredApprovals: Number(row.required_approvals || 1),
    approvalsCount: Number(row.approvals_count || 0),
    executedEntityType:
      row.executed_entity_type === "transaction" || row.executed_entity_type === "budget"
        ? row.executed_entity_type
        : null,
    executedEntityId: row.executed_entity_id,
    decisionReason: row.decision_reason,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decisions: decisionsByReq?.get(row.id) ?? [],
  };
}

export async function getWorkspaceApprovalPolicies(
  workspaces: Workspace[],
  userId?: string | null,
): Promise<{
  policies: ApprovalPolicyRecord[];
  rolesByWorkspace: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace: Record<string, number>;
  schemaPending: boolean;
}> {
  const realWorkspaces = workspaces.filter((w) => w.kind !== "consolidated");
  const realIds = realWorkspaces.map((w) => w.id);
  const rolesByWorkspace: Record<string, WorkspaceMemberRole> = {};
  for (const w of realWorkspaces) {
    if (userId && w.ownerUserId === userId) {
      rolesByWorkspace[w.id] = "owner";
    }
  }

  if (realIds.length === 0) {
    return {
      policies: [],
      rolesByWorkspace,
      activeMemberCountsByWorkspace: {},
      schemaPending: false,
    };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const [polRes, memRes] = await Promise.all([
    supabase
      .from("approval_policies")
      .select(
        "id, workspace_id, operation_type, is_enabled, require_all_operations, min_amount, category_rules, amount_tiers, eligible_roles, required_approvals, policy_version, updated_at",
      )
      .in("workspace_id", realIds)
      .order("operation_type", { ascending: true }),
    supabase
      .from("workspace_members")
      .select("workspace_id, user_id, role, status")
      .in("workspace_id", realIds)
      .eq("status", "active"),
  ]);

  const activeMemberCountsByWorkspace: Record<string, number> = {};
  if (!memRes.error && memRes.data) {
    for (const m of memRes.data as {
      workspace_id: string;
      user_id: string;
      role: string;
    }[]) {
      activeMemberCountsByWorkspace[m.workspace_id] =
        (activeMemberCountsByWorkspace[m.workspace_id] ?? 0) + 1;
      if (userId && m.user_id === userId) {
        rolesByWorkspace[m.workspace_id] = m.role as WorkspaceMemberRole;
      }
    }
  }

  if (isMissingSchemaError(polRes.error)) {
    return {
      policies: [],
      rolesByWorkspace,
      activeMemberCountsByWorkspace,
      schemaPending: true,
    };
  }

  if (polRes.error) {
    return {
      policies: [],
      rolesByWorkspace,
      activeMemberCountsByWorkspace,
      schemaPending: false,
    };
  }

  return {
    policies: ((polRes.data ?? []) as RawApprovalPolicyDbRow[]).map((row) =>
      mapApprovalPolicyRow(row, wsMap),
    ),
    rolesByWorkspace,
    activeMemberCountsByWorkspace,
    schemaPending: false,
  };
}

async function getDashboardApprovalsSnapshot(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  userId?: string | null,
): Promise<{
  pendingApprovalsCount: number;
  pendingApprovalsForMeCount: number;
  pendingApprovalsForMe: ApprovalRequestRecord[];
  approvalsSchemaPending: boolean;
}> {
  if (scopedWorkspaceIds.length === 0) {
    return {
      pendingApprovalsCount: 0,
      pendingApprovalsForMeCount: 0,
      pendingApprovalsForMe: [],
      approvalsSchemaPending: false,
    };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const reqRes = await supabase
    .from("approval_requests")
    .select(
      "id, request_number, workspace_id, requester_user_id, requester_name_snapshot, operation_type, status, amount, summary, payload, policy_id, policy_version, policy_snapshot, required_approvals, approvals_count, executed_entity_type, executed_entity_id, decision_reason, decided_by, decided_at, created_at, updated_at",
    )
    .in("workspace_id", scopedWorkspaceIds)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(40);

  if (isMissingSchemaError(reqRes.error)) {
    return {
      pendingApprovalsCount: 0,
      pendingApprovalsForMeCount: 0,
      pendingApprovalsForMe: [],
      approvalsSchemaPending: true,
    };
  }

  if (reqRes.error) {
    return {
      pendingApprovalsCount: 0,
      pendingApprovalsForMeCount: 0,
      pendingApprovalsForMe: [],
      approvalsSchemaPending: false,
    };
  }

  const rows = (reqRes.data ?? []) as RawApprovalRequestDbRow[];
  const reqIds = rows.map((r) => r.id);
  const decMap = new Map<string, ApprovalDecisionRecord[]>();

  if (reqIds.length > 0) {
    const decRes = await supabase
      .from("approval_decisions")
      .select(
        "id, request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment, created_at",
      )
      .in("request_id", reqIds)
      .order("created_at", { ascending: true });

    if (!decRes.error && decRes.data) {
      for (const d of decRes.data as RawApprovalDecisionDbRow[]) {
        const mapped = mapApprovalDecisionRow(d);
        const list = decMap.get(d.request_id) ?? [];
        list.push(mapped);
        decMap.set(d.request_id, list);
      }
    }
  }

  const allPending = rows.map((r) => mapApprovalRequestRow(r, wsMap, decMap));
  const rolesByWs = new Map<string, WorkspaceMemberRole>();
  if (userId) {
    for (const ws of workspaces) {
      if (ws.ownerUserId === userId) {
        rolesByWs.set(ws.id, "owner");
      }
    }
    const { data: myMembers } = await supabase
      .from("workspace_members")
      .select("workspace_id, role")
      .eq("user_id", userId)
      .eq("status", "active")
      .in("workspace_id", scopedWorkspaceIds);
    for (const m of (myMembers ?? []) as { workspace_id: string; role: string }[]) {
      rolesByWs.set(m.workspace_id, m.role as WorkspaceMemberRole);
    }
  }

  const actionableForMe = userId
    ? allPending.filter((req) => {
      const role = rolesByWs.get(req.workspaceId) ?? null;
      const voteActors = (req.decisions ?? [])
        .filter((d) => d.decision === "approved" || d.decision === "rejected")
        .map((d) => d.actorUserId);
      return evaluateMakerCheckerDecisionEligibility({
        requestWorkspaceId: req.workspaceId,
        requesterUserId: req.requesterUserId,
        requestStatus: req.status,
        requiredApprovals: req.requiredApprovals,
        eligibleRoles: req.policySnapshot.eligibleRoles ?? ["owner", "admin"],
        actorUserId: userId,
        actorAuthorizedWorkspaceIds: scopedWorkspaceIds,
        actorRoleInWorkspace: role,
        existingDecisionActors: voteActors,
        decision: "approved",
      }).allowed;
    })
    : [];

  return {
    pendingApprovalsCount: allPending.length,
    pendingApprovalsForMeCount: actionableForMe.length,
    pendingApprovalsForMe: actionableForMe.slice(0, 5),
    approvalsSchemaPending: false,
  };
}

export interface ApprovalsCenterData {
  requests: ApprovalRequestRecord[];
  policies: ApprovalPolicyRecord[];
  rolesByWorkspace: Record<string, WorkspaceMemberRole>;
  activeMemberCountsByWorkspace: Record<string, number>;
  projectsById: Record<string, string>;
  peopleById: Record<string, string>;
}

export async function getApprovalsCenterData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  userId?: string | null,
): Promise<QueryResult<ApprovalsCenterData>> {
  const empty: ApprovalsCenterData = {
    requests: [],
    policies: [],
    rolesByWorkspace: {},
    activeMemberCountsByWorkspace: {},
    projectsById: {},
    peopleById: {},
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [reqRes, policyBundle, projRes, peopleRes] = await Promise.all([
    supabase
      .from("approval_requests")
      .select(
        "id, request_number, workspace_id, requester_user_id, requester_name_snapshot, operation_type, status, amount, summary, payload, policy_id, policy_version, policy_snapshot, required_approvals, approvals_count, executed_entity_type, executed_entity_id, decision_reason, decided_by, decided_at, created_at, updated_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(200),
    getWorkspaceApprovalPolicies(workspaces, userId),
    supabase
      .from("projects")
      .select("id, name")
      .in("workspace_id", scopedWorkspaceIds),
    supabase
      .from("people")
      .select("id, full_name")
      .in("workspace_id", scopedWorkspaceIds),
  ]);

  if (isMissingSchemaError(reqRes.error) || policyBundle.schemaPending) {
    return {
      data: {
        ...empty,
        rolesByWorkspace: policyBundle.rolesByWorkspace,
        activeMemberCountsByWorkspace: policyBundle.activeMemberCountsByWorkspace,
      },
      schemaPending: true,
    };
  }

  if (reqRes.error) {
    return {
      data: {
        ...empty,
        rolesByWorkspace: policyBundle.rolesByWorkspace,
        activeMemberCountsByWorkspace: policyBundle.activeMemberCountsByWorkspace,
      },
      schemaPending: false,
      errorMessage: reqRes.error.message,
    };
  }

  const rows = (reqRes.data ?? []) as RawApprovalRequestDbRow[];
  const reqIds = rows.map((r) => r.id);
  const decMap = new Map<string, ApprovalDecisionRecord[]>();

  if (reqIds.length > 0) {
    const decRes = await supabase
      .from("approval_decisions")
      .select(
        "id, request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment, created_at",
      )
      .in("request_id", reqIds)
      .order("created_at", { ascending: true });

    if (!decRes.error && decRes.data) {
      for (const d of decRes.data as RawApprovalDecisionDbRow[]) {
        const mapped = mapApprovalDecisionRow(d);
        const list = decMap.get(d.request_id) ?? [];
        list.push(mapped);
        decMap.set(d.request_id, list);
      }
    }
  }

  const projectsById: Record<string, string> = {};
  for (const p of (projRes.data ?? []) as { id: string; name: string }[]) {
    projectsById[p.id] = p.name;
  }
  const peopleById: Record<string, string> = {};
  for (const person of (peopleRes.data ?? []) as { id: string; full_name: string }[]) {
    peopleById[person.id] = person.full_name;
  }

  return {
    schemaPending: false,
    data: {
      requests: rows.map((r) => mapApprovalRequestRow(r, wsMap, decMap)),
      policies: policyBundle.policies,
      rolesByWorkspace: policyBundle.rolesByWorkspace,
      activeMemberCountsByWorkspace: policyBundle.activeMemberCountsByWorkspace,
      projectsById,
      peopleById,
    },
  };
}



export interface ApprovalRequestDetailData {
  request: ApprovalRequestRecord | null;
  actorRole: WorkspaceMemberRole | null;
  activeMembersCount: number;
  projectName: string | null;
  personName: string | null;
  obligationTitle: string | null;
}

export async function getApprovalRequestDetailData(
  requestId: string,
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  userId?: string | null,
): Promise<QueryResult<ApprovalRequestDetailData>> {
  const empty: ApprovalRequestDetailData = {
    request: null,
    actorRole: null,
    activeMembersCount: 0,
    projectName: null,
    personName: null,
    obligationTitle: null,
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const reqRes = await supabase
    .from("approval_requests")
    .select(
      "id, request_number, workspace_id, requester_user_id, requester_name_snapshot, operation_type, status, amount, summary, payload, policy_id, policy_version, policy_snapshot, required_approvals, approvals_count, executed_entity_type, executed_entity_id, decision_reason, decided_by, decided_at, created_at, updated_at",
    )
    .eq("id", requestId)
    .in("workspace_id", scopedWorkspaceIds)
    .maybeSingle();

  if (isMissingSchemaError(reqRes.error)) {
    return { data: empty, schemaPending: true };
  }
  if (reqRes.error) {
    return { data: empty, schemaPending: false, errorMessage: reqRes.error.message };
  }
  if (!reqRes.data) {
    return { data: empty, schemaPending: false };
  }

  const rawReq = reqRes.data as RawApprovalRequestDbRow;
  const payload = rawReq.payload ?? {};
  const projectId =
    typeof payload.projectId === "string" && payload.projectId ? payload.projectId : null;
  const personId =
    typeof payload.personId === "string" && payload.personId ? payload.personId : null;
  const obligationId =
    typeof payload.obligationId === "string" && payload.obligationId ? payload.obligationId : null;

  const [decRes, memRes, myMemRes, projRes, personRes, obRes] = await Promise.all([
    supabase
      .from("approval_decisions")
      .select(
        "id, request_id, workspace_id, actor_user_id, actor_name_snapshot, actor_role, decision, comment, created_at",
      )
      .eq("request_id", requestId)
      .order("created_at", { ascending: true }),
    supabase
      .from("workspace_members")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", rawReq.workspace_id)
      .eq("status", "active"),
    userId
      ? supabase
        .from("workspace_members")
        .select("role")
        .eq("workspace_id", rawReq.workspace_id)
        .eq("user_id", userId)
        .eq("status", "active")
        .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    projectId
      ? supabase.from("projects").select("name").eq("id", projectId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    personId
      ? supabase.from("people").select("full_name").eq("id", personId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    obligationId
      ? supabase
        .from("payment_obligations")
        .select("title")
        .eq("id", obligationId)
        .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  const decisions =
    !decRes.error && decRes.data
      ? (decRes.data as RawApprovalDecisionDbRow[]).map(mapApprovalDecisionRow)
      : [];
  const decMap = new Map([[rawReq.id, decisions]]);

  const myMemberRole =
    (myMemRes.data as { role?: string } | null)?.role ??
    (userId && wsMap.get(rawReq.workspace_id)?.ownerUserId === userId
      ? "owner"
      : null);

  return {
    schemaPending: false,
    data: {
      request: mapApprovalRequestRow(rawReq, wsMap, decMap),
      actorRole: myMemberRole as WorkspaceMemberRole | null,
      activeMembersCount: memRes.count ?? 0,
      projectName: (projRes.data as { name?: string } | null)?.name ?? null,
      personName: (personRes.data as { full_name?: string } | null)?.full_name ?? null,
      obligationTitle: (obRes.data as { title?: string } | null)?.title ?? null,
    },
  };
}

export async function getPropertiesList(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<QueryResult<PropertyRecord[]>> {
  if (scopedWorkspaceIds.length === 0) {
    return { data: [], schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const { data, error } = await supabase
    .from("properties")
    .select("*, projects(name)")
    .in("workspace_id", scopedWorkspaceIds)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });

  if (isMissingSchemaError(error) || isMissingRelationOrFunctionError(error)) {
    return { data: [], schemaPending: true };
  }
  if (error) {
    return { data: [], schemaPending: false, errorMessage: error.message };
  }

  return {
    schemaPending: false,
    data: (data ?? []).map((p) => {
      const proj = p.projects as { name?: string } | null;
      return {
        id: p.id,
        workspaceId: p.workspace_id,
        workspaceName: wsMap.get(p.workspace_id)?.name ?? "Workspace",
        projectId: p.project_id ?? null,
        projectName: proj?.name ?? null,
        name: p.name,
        propertyType: p.property_type as PropertyType,
        status: p.status as PropertyStatus,
        location: p.location ?? null,
        address: p.address ?? null,
        areaValue: p.area_value !== null ? Number(p.area_value) : null,
        areaUnit: (p.area_unit as PropertyAreaUnit | null) ?? null,
        ownershipStatus: p.ownership_status ?? null,
        acquisitionDate: p.acquisition_date ?? null,
        possessionDate: p.possession_date ?? null,
        notes: p.notes ?? null,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      };
    }),
  };
}

export async function getPropertyDetail(
  propertyId: string,
  workspaces: Workspace[],
): Promise<
  QueryResult<{
    property: PropertyRecord | null;
    transactions: TransactionRecord[];
    budgets: PropertyBudgetRecord[];
    documents: DocumentMetadataRecord[];
    documentFolders: DocumentFolderRecord[];
    auditLogs: AuditLogItem[];
    financeSummary: PropertyLandFinanceSummary;
  }>
> {
  const emptySummary = computePropertyLandFinanceSummary({
    transactions: [],
    budgets: [],
  });
  const empty = {
    property: null,
    transactions: [],
    budgets: [],
    documents: [],
    documentFolders: [],
    auditLogs: [],
    financeSummary: emptySummary,
  };

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const { data: propRow, error: propErr } = await supabase
    .from("properties")
    .select("*, projects(name)")
    .eq("id", propertyId)
    .is("deleted_at", null)
    .maybeSingle();

  if (
    isMissingSchemaError(propErr) ||
    isMissingRelationOrFunctionError(propErr)
  ) {
    return { data: empty, schemaPending: true };
  }
  if (propErr) {
    return { data: empty, schemaPending: false, errorMessage: propErr.message };
  }
  if (!propRow) {
    return { data: empty, schemaPending: false };
  }

  const wsId = propRow.workspace_id;
  const ws = wsMap.get(wsId);
  const proj = propRow.projects as { name?: string } | null;

  const [txRes, budgetRes, docRes, assocRes, auditRes, propFoldersRes] = await Promise.all([
    supabase
      .from("transactions")
      .select("*, people(full_name), projects(name)")
      .eq("workspace_id", wsId)
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .order("transaction_date", { ascending: false }),
    supabase
      .from("property_budgets")
      .select("*")
      .eq("workspace_id", wsId)
      .eq("property_id", propertyId)
      .order("category", { ascending: true }),
    supabase
      .from("document_metadata")
      .select("*, people(full_name), transactions(purpose), projects(name)")
      .eq("workspace_id", wsId)
      .eq("property_id", propertyId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false }),
    supabase
      .from("document_associations")
      .select("document_id")
      .eq("workspace_id", wsId)
      .eq("property_id", propertyId),
    supabase
      .from("audit_logs")
      .select("*")
      .eq("workspace_id", wsId)
      .order("created_at", { ascending: false })
      .limit(40),
    supabase
      .from("document_folders")
      .select("*")
      .eq("workspace_id", wsId)
      .eq("scope_type", "property")
      .eq("property_id", propertyId)
      .order("name", { ascending: true }),
  ]);

  const linkedAssocDocIds = Array.from(
    new Set(
      (assocRes.data ?? [])
        .map((a) => String(a.document_id))
        .filter((id) => !(docRes.data ?? []).some((d) => d.id === id)),
    ),
  );

  let assocDocs: typeof docRes.data = [];
  if (linkedAssocDocIds.length > 0) {
    const extraRes = await supabase
      .from("document_metadata")
      .select("*, people(full_name), transactions(purpose), projects(name)")
      .eq("workspace_id", wsId)
      .in("id", linkedAssocDocIds)
      .is("deleted_at", null);
    assocDocs = extraRes.data ?? [];
  }

  const allDocRows = [...(docRes.data ?? []), ...(assocDocs ?? [])];
  const documents: DocumentMetadataRecord[] = allDocRows.map((d) => {
    const person = d.people as { full_name?: string } | null;
    const tx = d.transactions as { purpose?: string } | null;
    const pr = d.projects as { name?: string } | null;
    return {
      id: d.id,
      workspaceId: d.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      category: d.category,
      title: d.title,
      fileName: d.file_name,
      mimeType: d.mime_type,
      fileSizeBytes: Number(d.file_size_bytes),
      r2ObjectKey:
        (d as { storage_object_key?: string }).storage_object_key ??
        d.r2_object_key,
      storageProvider:
        (d as { storage_provider?: string }).storage_provider === "supabase"
          ? "supabase"
          : "r2",
      storageObjectKey:
        (d as { storage_object_key?: string }).storage_object_key ??
        d.r2_object_key,
      personId: d.person_id,
      personName: person?.full_name ?? null,
      transactionId: d.transaction_id,
      transactionPurpose: tx?.purpose ?? null,
      projectId: d.project_id,
      projectName: pr?.name ?? null,
      propertyId: (d as { property_id?: string | null }).property_id ?? propertyId,
      propertyName: propRow.name,
      leadId: (d as { lead_id?: string | null }).lead_id ?? null,
      docSection:
        ((d as { doc_section?: string | null }).doc_section as
          | DocumentSection
          | null
          | undefined) ?? "property",
      isPersonalVault: Boolean(
        (d as { is_personal_vault?: boolean | null }).is_personal_vault,
      ),
      lastAccessedAt:
        (d as { last_accessed_at?: string | null }).last_accessed_at ?? null,
      folderId: (d as { folder_id?: string | null }).folder_id ?? null,
      createdAt: d.created_at,
    };
  });

  const transactions: TransactionRecord[] = (txRes.data ?? []).map((tx) => {
    const person = tx.people as { full_name?: string } | null;
    const pr = tx.projects as { name?: string } | null;
    return {
      id: tx.id,
      workspaceId: tx.workspace_id,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      personId: tx.person_id,
      personName: resolveTransactionPersonName(person?.full_name ?? null, tx.notes),
      projectId: tx.project_id,
      projectName: pr?.name ?? null,
      propertyId: propertyId,
      propertyName: propRow.name,
      obligationId: tx.obligation_id,
      direction: tx.direction,
      amount: toExactRupees(tx.amount),
      currency: tx.currency,
      transactionDate: tx.transaction_date,
      purpose: tx.purpose,
      category: tx.category,
      paymentMethod: tx.payment_method,
      referenceNumber: tx.reference_number,
      status: tx.status,
      notes: tx.notes,
      createdAt: tx.created_at,
    };
  });

  const budgets: PropertyBudgetRecord[] = (budgetRes.data ?? []).map((b) => ({
    id: b.id,
    workspaceId: b.workspace_id,
    propertyId: b.property_id,
    category: b.category,
    budgetAmount: Number(b.budget_amount),
    notes: b.notes ?? null,
    createdAt: b.created_at,
    updatedAt: b.updated_at,
  }));

  const financeSummary = computePropertyLandFinanceSummary({
    transactions: transactions.map((t) => ({
      id: t.id,
      direction: t.direction,
      amount: t.amount,
      category: t.category,
      status: t.status,
    })),
    budgets,
  });

  const relatedTxIds = new Set(transactions.map((t) => t.id));
  const relatedDocIds = new Set(documents.map((d) => d.id));
  const auditLogs: AuditLogItem[] = (auditRes.data ?? [])
    .filter(
      (a) =>
        a.entity_id === propertyId ||
        relatedTxIds.has(String(a.entity_id)) ||
        relatedDocIds.has(String(a.entity_id)),
    )
    .slice(0, 20)
    .map((a) => {
      const metadata =
        a.metadata && typeof a.metadata === "object"
          ? (a.metadata as Record<string, unknown>)
          : {};
      const norm = normalizeAuditRecord({
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id ?? null,
        actorUserId: a.actor_user_id ?? null,
        metadata,
      });
      return {
        id: a.id,
        workspaceId: a.workspace_id ?? null,
        workspaceName: ws?.name ?? "Workspace",
        action: a.action,
        entityType: a.entity_type,
        entityId: a.entity_id ?? null,
        metadata,
        createdAt: a.created_at,
        ...norm,
      };
    });

  return {
    schemaPending: false,
    data: {
      property: {
        id: propRow.id,
        workspaceId: propRow.workspace_id,
        workspaceName: ws?.name ?? "Workspace",
        projectId: propRow.project_id ?? null,
        projectName: proj?.name ?? null,
        name: propRow.name,
        propertyType: propRow.property_type as PropertyType,
        status: propRow.status as PropertyStatus,
        location: propRow.location ?? null,
        address: propRow.address ?? null,
        areaValue: propRow.area_value !== null ? Number(propRow.area_value) : null,
        areaUnit: (propRow.area_unit as PropertyAreaUnit | null) ?? null,
        ownershipStatus: propRow.ownership_status ?? null,
        acquisitionDate: propRow.acquisition_date ?? null,
        possessionDate: propRow.possession_date ?? null,
        notes: propRow.notes ?? null,
        createdAt: propRow.created_at,
        updatedAt: propRow.updated_at,
      },
      transactions,
      budgets,
      documents,
      documentFolders: (propFoldersRes.data ?? [])
        .filter((f) => !(f as { deleted_at?: string | null }).deleted_at)
        .map((f) => ({
        id: String(f.id),
        workspaceId: String(f.workspace_id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
        scopeType: String(f.scope_type) as DocumentFolderScopeType,
        projectId: f.project_id ? String(f.project_id) : null,
        propertyId: f.property_id ? String(f.property_id) : null,
        collectionId: f.collection_id ? String(f.collection_id) : null,
        name: String(f.name),
        createdBy: f.created_by ? String(f.created_by) : null,
        createdAt: String(f.created_at),
        updatedAt: String(f.updated_at),
      })),
      auditLogs,
      financeSummary,
    },
  };
}

export async function getDmsReferenceData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
): Promise<{
  properties: PropertyRecord[];
  projects: {
    id: string;
    workspaceId: string;
    name: string;
    status: string;
    description: string | null;
    location: string | null;
  }[];
  projectFolders: ProjectFolderRecord[];
  documentFolders: DocumentFolderRecord[];
  documentCollections: DocumentCollectionRecord[];
  deletedDocuments: DeletedDocumentRecord[];
  deletedFolders: DeletedFolderRecord[];
  scanJobDocumentIds: string[];
  dmsSchemaPending?: boolean;
  people: { id: string; workspaceId: string; fullName: string }[];
  leads: { id: string; workspaceId: string; leadName: string }[];
  transactions: { id: string; workspaceId: string; purpose: string; amount: number }[];
}> {
  if (scopedWorkspaceIds.length === 0) {
    return {
      properties: [],
      projects: [],
      projectFolders: [],
      documentFolders: [],
      documentCollections: [],
      deletedDocuments: [],
      deletedFolders: [],
      scanJobDocumentIds: [],
      dmsSchemaPending: false,
      people: [],
      leads: [],
      transactions: [],
    };
  }

  const supabase = await createSupabaseServerClient();
  const [
    propRes,
    entityOptions,
    projDetailRes,
    foldersRes,
    docFoldersRes,
    docColsRes,
    scanDocsRes,
    deletedDocsRes,
  ] = await Promise.all([
    getPropertiesList(scopedWorkspaceIds, workspaces),
    getWorkspaceEntityOptions(scopedWorkspaceIds, { includeTransactions: true }),
    runExcludingRecycled((activeOnly) => {
      let q = supabase
        .from("projects")
        .select("id, workspace_id, name, status, description, location")
        .in("workspace_id", scopedWorkspaceIds);
      if (activeOnly) q = q.is("deleted_at", null);
      return q.order("name", { ascending: true }).limit(200);
    }),
    supabase
      .from("project_folders")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true }),
    supabase
      .from("document_folders")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true }),
    supabase
      .from("document_collections")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .is("archived_at", null)
      .order("created_at", { ascending: true }),
    supabase
      .from("payment_scan_jobs")
      .select("document_id")
      .in("workspace_id", scopedWorkspaceIds)
      .not("document_id", "is", null),
    supabase
      .from("document_metadata")
      .select(
        "id, workspace_id, title, file_name, mime_type, file_size_bytes, category, transaction_id, lead_id, folder_id, deleted_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .not("deleted_at", "is", null)
      .order("deleted_at", { ascending: false })
      .limit(100),
  ]);
  const wsMap = workspaceLookup(workspaces);

  return {
    properties: propRes.data,
    projects: (projDetailRes.data ?? []).map((p) => ({
      id: p.id,
      workspaceId: p.workspace_id,
      name: p.name,
      status: p.status,
      description: p.description ?? null,
      location: (p as { location?: string | null }).location ?? null,
    })),
    projectFolders: (foldersRes.data ?? []).map((f) => ({
      id: f.id,
      workspaceId: f.workspace_id,
      projectId: f.project_id,
      name: f.name,
      createdAt: f.created_at,
    })),
    documentFolders: (docFoldersRes.data ?? [])
      .filter((f) => !(f as { deleted_at?: string | null }).deleted_at)
      .map((f) => ({
      id: String(f.id),
      workspaceId: String(f.workspace_id),
      parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      scopeType: String(f.scope_type) as DocumentFolderScopeType,
      projectId: f.project_id ? String(f.project_id) : null,
      propertyId: f.property_id ? String(f.property_id) : null,
      collectionId: f.collection_id ? String(f.collection_id) : null,
      name: String(f.name),
      createdBy: f.created_by ? String(f.created_by) : null,
      createdAt: String(f.created_at),
      updatedAt: String(f.updated_at),
    })),
    documentCollections: (docColsRes.data ?? []).map((c) => ({
      id: String(c.id),
      workspaceId: String(c.workspace_id),
      name: String(c.name),
      description: c.description ? String(c.description) : null,
      icon: c.icon ? String(c.icon) : null,
      color: c.color ? String(c.color) : null,
      kind:
        (c as { kind?: string | null }).kind === "vault" ? "vault" : "collection",
      vaultType: ((c as { vault_type?: string | null }).vault_type ??
        null) as DocumentCollectionRecord["vaultType"],
      parentScope: (c as { parent_scope?: string | null }).parent_scope ?? null,
      category: (c as { category?: string | null }).category ?? null,
      createdBy: c.created_by ? String(c.created_by) : null,
      archivedAt: c.archived_at ? String(c.archived_at) : null,
      createdAt: String(c.created_at),
      updatedAt: String(c.updated_at),
    })),
    deletedDocuments: (deletedDocsRes.data ?? []).map((d) => ({
      id: String(d.id),
      workspaceId: String(d.workspace_id),
      workspaceName: wsMap.get(String(d.workspace_id))?.name ?? "Workspace",
      title: String(d.title),
      fileName: String(d.file_name),
      mimeType: String(d.mime_type),
      fileSizeBytes: Number(d.file_size_bytes),
      category: d.category as DocumentCategory,
      transactionId: d.transaction_id ? String(d.transaction_id) : null,
      leadId: d.lead_id ? String(d.lead_id) : null,
      deletedAt: String(d.deleted_at),
    })),
    deletedFolders: (() => {
      const deletedRows = (docFoldersRes.data ?? []).filter((f) =>
        Boolean((f as { deleted_at?: string | null }).deleted_at),
      );
      const deletedIdSet = new Set(deletedRows.map((f) => String(f.id)));
      const mappedDeleted = deletedRows.map((f) => ({
        id: String(f.id),
        parentFolderId: f.parent_folder_id ? String(f.parent_folder_id) : null,
      }));
      const deletedDocsForCount = (deletedDocsRes.data ?? []).map((d) => ({
        folderId: (d as { folder_id?: string | null }).folder_id ?? null,
      }));
      return deletedRows
        .filter(
          (f) =>
            !f.parent_folder_id || !deletedIdSet.has(String(f.parent_folder_id)),
        )
        .map((f) => {
          const stats = getFolderHierarchyStats(
            mappedDeleted,
            deletedDocsForCount,
            String(f.id),
          );
          return {
            id: String(f.id),
            workspaceId: String(f.workspace_id),
            workspaceName:
              wsMap.get(String(f.workspace_id))?.name ?? "Workspace",
            parentFolderId: f.parent_folder_id
              ? String(f.parent_folder_id)
              : null,
            scopeType: String(f.scope_type) as DocumentFolderScopeType,
            name: String(f.name),
            nestedFolderCount: stats.nestedFolderCount,
            containedFileCount: stats.containedFileCount,
            deletedAt: String(
              (f as { deleted_at?: string | null }).deleted_at ?? f.updated_at,
            ),
          };
        });
    })(),
    scanJobDocumentIds: Array.from(
      new Set(
        (scanDocsRes.data ?? [])
          .map((r) => (r as { document_id?: string | null }).document_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ),
    dmsSchemaPending:
      isMissingRelationOrFunctionError(docFoldersRes.error) ||
      isMissingRelationOrFunctionError(docColsRes.error),
    people: entityOptions.people,
    leads: entityOptions.leads,
    transactions: entityOptions.transactions,
  };
}

