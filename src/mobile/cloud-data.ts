import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveTransactionPersonName } from "../lib/finance/transaction-display.ts";
import type {
  ApprovalsCenterData,
  BudgetsPageData,
  DashboardSummaryData,
  MoneyLedgerSummary,
  PaginatedAuditLogsData,
  PaginatedRecycleBinData,
  NotificationsCenterPageData,
  RecurringSchedulesPageData,
  ReportsPageData,
} from "../lib/data/business-queries.ts";
import type {
  ApprovalPolicyRecord,
  ApprovalRequestRecord,
  AuditLogItem,
  BudgetRecord,
  DocumentFolderRecord,
  DocumentMetadataRecord,
  LeadRecord,
  MoneyReportingSummary,
  MonthlyCashFlowPoint,
  NoteRecord,
  NotificationRecord,
  ObligationRecord,
  PersonRecord,
  ProjectRecord,
  PropertyRecord,
  RecurringScheduleRecord,
  TaskRecord,
  TransactionRecord,
  Workspace,
} from "../types/workspace.ts";
import { getMobileOfflineStore } from "./shims/actions/supabase-client.ts";

export interface ModuleErrorsMap {
  transactions?: string;
  obligations?: string;
  people?: string;
  leads?: string;
  tasks?: string;
  documents?: string;
  projects?: string;
  properties?: string;
  budgets?: string;
}

export interface HydratedMobileData {
  transactions: TransactionRecord[];
  obligations: ObligationRecord[];
  people: PersonRecord[];
  leads: LeadRecord[];
  tasks: TaskRecord[];
  documents: DocumentMetadataRecord[];
  notes: NoteRecord[];
  folders: DocumentFolderRecord[];
  projects: ProjectRecord[];
  properties: PropertyRecord[];
  budgets: BudgetRecord[];
  recurringSchedules: RecurringScheduleRecord[];
  approvalRequests: ApprovalRequestRecord[];
  approvalPolicies: ApprovalPolicyRecord[];
  notifications: NotificationRecord[];
  auditLogs: AuditLogItem[];
  dashboardSummary: DashboardSummaryData;
  moneySummary: MoneyLedgerSummary;
  moneyReporting: MoneyReportingSummary;
  reportsData: ReportsPageData;
  budgetsData: BudgetsPageData;
  approvalsData: ApprovalsCenterData;
  recurringData: RecurringSchedulesPageData;
  auditLogsData: PaginatedAuditLogsData;
  notificationsData: NotificationsCenterPageData;
  recycleBinData: PaginatedRecycleBinData;
  attentionCounts: { pendingTasksCount: number; attentionLeadsCount: number };
  moduleErrors: ModuleErrorsMap;
  errors: string[];
  loadedAt: string;
}

const CACHE_KEY_PREFIX = "mobile_hydrated_v2:";

function safeNum(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function isSettledTxStatus(status: string): boolean {
  return (
    status === "recorded" ||
    status === "proof_attached" ||
    status === "reconciled" ||
    status === "completed"
  );
}

function buildMonthlySeries(
  transactions: TransactionRecord[],
  monthsCount = 6,
): MonthlyCashFlowPoint[] {
  const now = new Date();
  const points: Array<MonthlyCashFlowPoint & { monthKey: string }> = [];
  for (let i = monthsCount - 1; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const month = d.toLocaleDateString("en-IN", {
      month: "short",
      year: "2-digit",
    });
    points.push({
      monthKey,
      month,
      received: 0,
      paid: 0,
    });
  }
  const byKey = new Map(points.map((p) => [p.monthKey, p]));
  for (const tx of transactions) {
    if (tx.status === "cancelled") continue;
    const key = (tx.transactionDate ?? "").slice(0, 7);
    const point = byKey.get(key);
    if (!point) continue;
    if (isSettledTxStatus(tx.status)) {
      if (tx.direction === "in") point.received += tx.amount;
      else if (tx.direction === "out") point.paid += tx.amount;
    }
  }
  return points.map(({ month, received, paid }) => ({
    month,
    received,
    paid,
  }));
}

export async function loadCachedMobileData(
  userId: string,
  scopeKey: string,
): Promise<HydratedMobileData | null> {
  try {
    const store = getMobileOfflineStore();
    await store.init();
    const rows = await store.getCachedRecords<HydratedMobileData>(
      userId,
      scopeKey,
      "workspace",
      1,
    );
    return rows[0]?.data ?? null;
  } catch {
    return null;
  }
}

export async function fetchHydratedMobileData(
  supabase: SupabaseClient,
  userId: string,
  workspaces: Workspace[],
  scopedWorkspaceIds: string[],
): Promise<HydratedMobileData> {
  const wsMap = new Map(workspaces.map((w) => [w.id, w]));
  const scopeKey = scopedWorkspaceIds.join(",") || "none";
  const errors: string[] = [];

  if (scopedWorkspaceIds.length === 0) {
    return buildDerivedData({
      transactions: [],
      obligations: [],
      people: [],
      leads: [],
      tasks: [],
      documents: [],
      notes: [],
      folders: [],
      projects: [],
      properties: [],
      budgets: [],
      recurringSchedules: [],
      approvalRequests: [],
      approvalPolicies: [],
      notifications: [],
      auditLogs: [],
      moduleErrors: {},
      errors: [],
    });
  }

  const [
    txRes,
    obRes,
    pRes,
    lRes,
    tRes,
    dRes,
    nRes,
    fRes,
    prjRes,
    propRes,
    bRes,
    recRes,
    appReqRes,
    appPolRes,
    notifRes,
    auditRes,
  ] = await Promise.all([
    supabase
      .from("transactions")
      .select(
        "id, workspace_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, person_id, project_id, property_id, status, notes, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("transaction_date", { ascending: false })
      .limit(200),
    supabase
      .from("payment_obligations")
      .select(
        "id, workspace_id, direction, title, expected_amount, settled_amount, due_date, person_id, project_id, status, notes, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("people")
      .select("id, workspace_id, full_name, mobile, email, roles, notes, created_at")
      .in("workspace_id", scopedWorkspaceIds)
      .order("full_name", { ascending: true })
      .limit(200),
    supabase
      .from("leads")
      .select(
        "id, workspace_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, project_id, notes, next_follow_up_at, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(150),
    supabase
      .from("tasks")
      .select(
        "id, workspace_id, title, description, due_at, priority, status, completed_at, person_id, lead_id, project_id, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(150),
    supabase
      .from("document_metadata")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(150),
    supabase
      .from("notes")
      .select("id, workspace_id, title, content, person_id, lead_id, project_id, created_at")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("document_folders")
      .select("id, workspace_id, name, parent_id, section, project_id, created_at, updated_at")
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("name", { ascending: true })
      .limit(200),
    supabase
      .from("projects")
      .select("id, workspace_id, name, status, budget, location, description, created_at")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true })
      .limit(100),
    supabase
      .from("properties")
      .select(
        "id, workspace_id, project_id, name, property_type, status, location, address, area_value, area_unit, ownership_status, acquisition_date, possession_date, notes, created_at, updated_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("budgets")
      .select(
        "id, workspace_id, name, budget_kind, scope_type, project_id, amount, period_type, start_date, end_date, category, status, notes, created_at",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .neq("status", "archived")
      .order("created_at", { ascending: false })
      .limit(100),
    supabase
      .from("recurring_schedules")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("approval_requests")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(80),
    supabase
      .from("approval_policies")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .limit(20),
    supabase
      .from("notifications")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(50),
    supabase
      .from("audit_logs")
      .select("*")
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  const moduleErrors: ModuleErrorsMap = {};
  const checkErr = (
    key: keyof ModuleErrorsMap,
    label: string,
    err: { message: string } | null,
  ) => {
    if (err) {
      const msg = `${label}: ${err.message}`;
      moduleErrors[key] = msg;
      errors.push(msg);
    }
  };
  checkErr("transactions", "Transactions", txRes.error);
  checkErr("obligations", "Obligations", obRes.error);
  checkErr("people", "People", pRes.error);
  checkErr("leads", "Leads", lRes.error);
  checkErr("tasks", "Tasks", tRes.error);
  checkErr("documents", "Documents", dRes.error);
  checkErr("projects", "Projects", prjRes.error);
  checkErr("properties", "Properties", propRes.error);
  checkErr("budgets", "Budgets", bRes.error);

  const projects: ProjectRecord[] = (prjRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
    name: String(r.name ?? ""),
    status: String(r.status ?? "active") as ProjectRecord["status"],
    budget: r.budget !== null && r.budget !== undefined ? safeNum(r.budget) : null,
    location: (r.location as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    startDate: null,
    expectedCompletionDate: null,
    totalInflow: 0,
    totalOutflow: 0,
    pendingInflow: 0,
    pendingOutflow: 0,
    taskCount: 0,
    createdAt: String(r.created_at ?? ""),
  }));
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  const people: PersonRecord[] = (pRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
    fullName: String(r.full_name ?? ""),
    countryCode: "+91",
    mobile: (r.mobile as string | null) ?? null,
    alternatePhone: null,
    email: (r.email as string | null) ?? null,
    roles: (Array.isArray(r.roles) ? r.roles.map(String) : ["other"]) as PersonRecord["roles"],
    address: null,
    city: null,
    notes: (r.notes as string | null) ?? null,
    generalNotes: (r.notes as string | null) ?? null,
    businessName: null,
    gstin: null,
    tags: [],
    lastContactedAt: null,
    totalReceived: 0,
    totalPaid: 0,
    pendingReceived: 0,
    pendingPaid: 0,
    lastTransactionAt: null,
    associations: [],
    createdAt: String(r.created_at ?? ""),
  }));
  const personMap = new Map(people.map((p) => [p.id, p]));

  const transactions: TransactionRecord[] = (txRes.data ?? []).map((r) => {
    const wsId = String(r.workspace_id);
    const ws = wsMap.get(wsId);
    const personId = (r.person_id as string | null) ?? null;
    const projectId = (r.project_id as string | null) ?? null;
    const rawStatus = String(r.status ?? "recorded");
    const mappedStatus = (
      rawStatus === "completed" ? "recorded" : rawStatus
    ) as TransactionRecord["status"];
    return {
      id: String(r.id),
      workspaceId: wsId,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      direction: String(r.direction ?? "out") as TransactionRecord["direction"],
      amount: safeNum(r.amount),
      currency: String(r.currency ?? "INR"),
      transactionDate: String(r.transaction_date ?? ""),
      purpose: String(r.purpose ?? ""),
      category: String(r.category ?? "General"),
      paymentMethod: String(
        r.payment_method ?? "upi",
      ) as TransactionRecord["paymentMethod"],
      referenceNumber: (r.reference_number as string | null) ?? null,
      personId,
      personName: resolveTransactionPersonName(
        personId ? (personMap.get(personId)?.fullName ?? null) : null,
        (r.notes as string | null) ?? null,
      ),
      projectId,
      projectName: projectId ? (projectMap.get(projectId)?.name ?? null) : null,
      propertyId: (r.property_id as string | null) ?? null,
      obligationId: null,
      status: mappedStatus,
      notes: (r.notes as string | null) ?? null,
      createdAt: String(r.created_at ?? ""),
    };
  });

  const obligations: ObligationRecord[] = (obRes.data ?? []).map((r) => {
    const expectedAmount = safeNum(r.expected_amount);
    const settledAmount = safeNum(r.settled_amount);
    const rawStatus = String(r.status ?? "open");
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
      direction: String(r.direction ?? "receivable") as ObligationRecord["direction"],
      title: String(r.title ?? ""),
      expectedAmount,
      settledAmount,
      remainingAmount: Math.max(0, expectedAmount - settledAmount),
      dueDate: (r.due_date as string | null) ?? null,
      personId: (r.person_id as string | null) ?? null,
      personName: r.person_id
        ? (personMap.get(String(r.person_id))?.fullName ?? null)
        : null,
      projectId: (r.project_id as string | null) ?? null,
      status: (rawStatus === "pending" ? "open" : rawStatus) as ObligationRecord["status"],
      notes: (r.notes as string | null) ?? null,
      createdAt: String(r.created_at ?? ""),
    };
  });

  const leads: LeadRecord[] = (lRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
    linkedPersonId: null,
    leadName: String(r.lead_name ?? ""),
    mobile: (r.mobile as string | null) ?? null,
    email: (r.email as string | null) ?? null,
    source: String(r.source ?? "walk_in") as LeadRecord["source"],
    interest: (r.interest as string | null) ?? null,
    requirements: null,
    location: (r.location as string | null) ?? null,
    budget: r.budget !== null && r.budget !== undefined ? safeNum(r.budget) : null,
    expectedValue:
      r.expected_value !== null && r.expected_value !== undefined
        ? safeNum(r.expected_value)
        : null,
    priority: String(r.priority ?? "warm") as LeadRecord["priority"],
    stage: String(r.stage ?? "new") as LeadRecord["stage"],
    projectId: (r.project_id as string | null) ?? null,
    projectName: r.project_id
      ? (projectMap.get(String(r.project_id))?.name ?? null)
      : null,
    notes: (r.notes as string | null) ?? null,
    nextFollowUpAt: (r.next_follow_up_at as string | null) ?? null,
    convertedAt: null,
    createdAt: String(r.created_at ?? ""),
  }));

  const tasks: TaskRecord[] = (tRes.data ?? []).map((r) => {
    const personId = (r.person_id as string | null) ?? null;
    const projectId = (r.project_id as string | null) ?? null;
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
      title: String(r.title ?? ""),
      description: (r.description as string | null) ?? null,
      dueAt: (r.due_at as string | null) ?? null,
      priority: String(r.priority ?? "medium") as TaskRecord["priority"],
      status: String(r.status ?? "pending") as TaskRecord["status"],
      completedAt: (r.completed_at as string | null) ?? null,
      personId,
      personName: personId ? (personMap.get(personId)?.fullName ?? null) : null,
      leadId: (r.lead_id as string | null) ?? null,
      leadName: null,
      projectId,
      projectName: projectId ? (projectMap.get(projectId)?.name ?? null) : null,
      createdAt: String(r.created_at ?? ""),
    };
  });

  const documents: DocumentMetadataRecord[] = (dRes.data ?? []).map((r) => {
    const objectKey = String(
      (r as { storage_object_key?: string | null; r2_object_key?: string | null })
        .storage_object_key ??
        (r as { r2_object_key?: string | null }).r2_object_key ??
        "",
    );
    const storageProvider =
      (r as { storage_provider?: string | null }).storage_provider === "supabase"
        ? "supabase"
        : "r2";
    return {
      id: String(r.id),
      workspaceId: String(r.workspace_id),
      workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
      title: String(r.title ?? r.file_name ?? ""),
      fileName: String(r.file_name ?? ""),
      r2ObjectKey: objectKey,
      storageProvider,
      storageObjectKey: objectKey,
      mimeType: String(r.mime_type ?? "application/octet-stream"),
      fileSizeBytes: safeNum(r.file_size_bytes),
      category: String(r.category ?? "other") as DocumentMetadataRecord["category"],
      folderId: (r.folder_id as string | null) ?? null,
      personId: (r.person_id as string | null) ?? null,
      personName: null,
      leadId: (r.lead_id as string | null) ?? null,
      projectId: (r.project_id as string | null) ?? null,
      propertyId: (r.property_id as string | null) ?? null,
      transactionId: (r.transaction_id as string | null) ?? null,
      createdAt: String(r.created_at ?? ""),
    };
  });

  const notes: NoteRecord[] = (nRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
    title: (r.title as string | null) ?? null,
    content: String(r.content ?? ""),
    personId: (r.person_id as string | null) ?? null,
    leadId: (r.lead_id as string | null) ?? null,
    projectId: (r.project_id as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
  }));

  const folders: DocumentFolderRecord[] = (fRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    parentFolderId: (r.parent_id as string | null) ?? null,
    scopeType: String(r.section ?? "company") as DocumentFolderRecord["scopeType"],
    projectId: (r.project_id as string | null) ?? null,
    propertyId: null,
    name: String(r.name ?? ""),
    createdBy: null,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? r.created_at ?? ""),
  }));

  const properties: PropertyRecord[] = (propRes.data ?? []).map((r) => ({
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    workspaceName: wsMap.get(String(r.workspace_id))?.name ?? "Workspace",
    projectId: (r.project_id as string | null) ?? null,
    projectName: r.project_id
      ? (projectMap.get(String(r.project_id))?.name ?? null)
      : null,
    name: String(r.name ?? ""),
    propertyType: String(
      r.property_type ?? "plot",
    ) as PropertyRecord["propertyType"],
    status: String(r.status ?? "active") as PropertyRecord["status"],
    location: (r.location as string | null) ?? null,
    address: (r.address as string | null) ?? null,
    areaValue:
      r.area_value !== null && r.area_value !== undefined
        ? safeNum(r.area_value)
        : null,
    areaUnit: (r.area_unit as PropertyRecord["areaUnit"]) ?? null,
    ownershipStatus: (r.ownership_status as string | null) ?? null,
    acquisitionDate: (r.acquisition_date as string | null) ?? null,
    possessionDate: (r.possession_date as string | null) ?? null,
    notes: (r.notes as string | null) ?? null,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? r.created_at ?? ""),
  }));

  const budgets: BudgetRecord[] = (bRes.data ?? []).map((r) => {
    const wsId = String(r.workspace_id);
    const ws = wsMap.get(wsId);
    const amount = safeNum(r.amount);
    return {
      id: String(r.id),
      workspaceId: wsId,
      workspaceName: ws?.name ?? "Workspace",
      workspaceKind: ws?.kind === "personal" ? "personal" : "company",
      name: String(r.name ?? ""),
      budgetKind: (r.budget_kind === "income_target"
        ? "income_target"
        : "expense_limit") as BudgetRecord["budgetKind"],
      scopeType: (r.scope_type === "category" || r.scope_type === "project"
        ? r.scope_type
        : "overall") as BudgetRecord["scopeType"],
      projectId: (r.project_id as string | null) ?? null,
      projectName: r.project_id
        ? (projectMap.get(String(r.project_id))?.name ?? null)
        : null,
      amount,
      currency: "INR",
      periodType: String(r.period_type ?? "monthly") as BudgetRecord["periodType"],
      isRecurring: false,
      startDate: String(r.start_date ?? ""),
      endDate: String(r.end_date ?? ""),
      alertThresholds: [80, 100],
      category: (r.category as string | null) ?? null,
      status: String(r.status ?? "active") as BudgetRecord["status"],
      notes: (r.notes as string | null) ?? null,
      actualAmount: 0,
      pendingAmount: 0,
      remainingAmount: amount,
      overAmount: 0,
      percentUsed: 0,
      percentWithPending: 0,
      healthTone: "normal",
      settledTxCount: 0,
      pendingTxCount: 0,
      prevActualAmount: 0,
      createdAt: String(r.created_at ?? ""),
    };
  });

  const hydrated = buildDerivedData({
    transactions,
    obligations,
    people,
    leads,
    tasks,
    documents,
    notes,
    folders,
    projects,
    properties,
    budgets,
    recurringSchedules: (recRes.data ?? []) as unknown as RecurringScheduleRecord[],
    approvalRequests: (appReqRes.data ?? []) as unknown as ApprovalRequestRecord[],
    approvalPolicies: (appPolRes.data ?? []) as unknown as ApprovalPolicyRecord[],
    notifications: (notifRes.data ?? []) as unknown as NotificationRecord[],
    auditLogs: (auditRes.data ?? []) as unknown as AuditLogItem[],
    moduleErrors,
    errors,
  });

  try {
    const store = getMobileOfflineStore();
    await store.init();
    await store.upsertCachedRecords([
      {
        userId,
        workspaceId: scopeKey,
        entityType: "workspace",
        recordId: `${CACHE_KEY_PREFIX}${scopeKey}`,
        data: hydrated as unknown as Record<string, unknown>,
        serverUpdatedAt: hydrated.loadedAt,
        cachedAt: hydrated.loadedAt,
      },
    ]);
  } catch {
    // Non-fatal cache write error
  }

  return hydrated;
}

function buildDerivedData(raw: {
  transactions: TransactionRecord[];
  obligations: ObligationRecord[];
  people: PersonRecord[];
  leads: LeadRecord[];
  tasks: TaskRecord[];
  documents: DocumentMetadataRecord[];
  notes: NoteRecord[];
  folders: DocumentFolderRecord[];
  projects: ProjectRecord[];
  properties: PropertyRecord[];
  budgets: BudgetRecord[];
  recurringSchedules: RecurringScheduleRecord[];
  approvalRequests: ApprovalRequestRecord[];
  approvalPolicies: ApprovalPolicyRecord[];
  notifications: NotificationRecord[];
  auditLogs: AuditLogItem[];
  moduleErrors: ModuleErrorsMap;
  errors: string[];
}): HydratedMobileData {
  const now = new Date();
  const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const prevDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthPrefix = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;

  let receivedInPeriod = 0;
  let paidInPeriod = 0;
  let prevReceivedInPeriod = 0;
  let prevPaidInPeriod = 0;
  let pendingInPeriod = 0;
  let pendingOutPeriod = 0;
  let pendingInTotal = 0;
  let pendingOutTotal = 0;
  let pendingTxCount = 0;
  let actualIn = 0;
  let actualOut = 0;

  for (const tx of raw.transactions) {
    if (tx.status === "cancelled") continue;
    const ym = (tx.transactionDate ?? "").slice(0, 7);
    if (isSettledTxStatus(tx.status)) {
      if (tx.direction === "in") {
        actualIn += tx.amount;
        if (ym === currentMonthPrefix) receivedInPeriod += tx.amount;
        if (ym === prevMonthPrefix) prevReceivedInPeriod += tx.amount;
      } else if (tx.direction === "out") {
        actualOut += tx.amount;
        if (ym === currentMonthPrefix) paidInPeriod += tx.amount;
        if (ym === prevMonthPrefix) prevPaidInPeriod += tx.amount;
      }
    } else if (tx.status === "pending" || tx.status === "initiated") {
      pendingTxCount += 1;
      if (tx.direction === "in") {
        pendingInTotal += tx.amount;
        if (ym === currentMonthPrefix) pendingInPeriod += tx.amount;
      } else if (tx.direction === "out") {
        pendingOutTotal += tx.amount;
        if (ym === currentMonthPrefix) pendingOutPeriod += tx.amount;
      }
    }
  }

  const openObligations = raw.obligations.filter(
    (o) => o.status !== "settled" && o.status !== "cancelled",
  );
  let totalReceivables = 0;
  let receivablesCount = 0;
  let totalPayables = 0;
  let payablesCount = 0;
  for (const ob of openObligations) {
    const remaining = Math.max(0, ob.expectedAmount - ob.settledAmount);
    if (ob.direction === "receivable") {
      totalReceivables += remaining;
      receivablesCount += 1;
    } else {
      totalPayables += remaining;
      payablesCount += 1;
    }
  }

  const monthlyCashFlow = buildMonthlySeries(raw.transactions, 6);
  const todayStr = now.toISOString().slice(0, 10);
  const followUpsDueToday = raw.leads.filter(
    (l) =>
      l.stage !== "converted" &&
      l.stage !== "lost" &&
      l.nextFollowUpAt?.slice(0, 10) === todayStr,
  );
  const overdueFollowUps = raw.leads.filter(
    (l) =>
      l.stage !== "converted" &&
      l.stage !== "lost" &&
      Boolean(l.nextFollowUpAt) &&
      (l.nextFollowUpAt?.slice(0, 10) ?? "") < todayStr,
  );
  const upcomingTasks = raw.tasks.filter((t) => t.status !== "completed");
  const attentionLeadsCount = raw.leads.filter(
    (l) => l.stage !== "converted" && l.stage !== "lost",
  ).length;
  const unreadNotificationCount = raw.notifications.filter((n) => !n.isRead).length;

  const dashboardSummary: DashboardSummaryData = {
    periodLabel: now.toLocaleDateString("en-IN", {
      month: "long",
      year: "numeric",
    }),
    receivedInPeriod,
    paidInPeriod,
    netCashFlow: receivedInPeriod - paidInPeriod,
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
    monthlyCashFlow,
    recentTransactions: raw.transactions.slice(0, 12),
    openObligations: openObligations.slice(0, 8),
    followUpsDueToday,
    overdueFollowUps,
    upcomingTasks: upcomingTasks.slice(0, 10),
    recentPeople: raw.people.slice(0, 8),
    recentActivity: raw.auditLogs.slice(0, 12),
    unreadNotificationCount,
    recentNotifications: raw.notifications.slice(0, 6),
    upcomingReminders: [],
    overdueItemsCount: overdueFollowUps.length,
  };

  const moneySummary: MoneyLedgerSummary = {
    actualIn,
    actualOut,
    netCashFlow: actualIn - actualOut,
    pendingIn: pendingInTotal,
    pendingOut: pendingOutTotal,
    pendingCount: pendingTxCount,
  };

  const moneyReporting: MoneyReportingSummary = {
    preset: "month",
    periodLabel: dashboardSummary.periodLabel,
    totalCashPosition: actualIn - actualOut,
    receivedInPeriod,
    paidInPeriod,
    netCashFlow: receivedInPeriod - paidInPeriod,
    prevReceivedInPeriod,
    prevPaidInPeriod,
    pendingInPeriod,
    pendingOutPeriod,
    pendingInTotal,
    pendingOutTotal,
    pendingCount: pendingTxCount,
    totalReceivables,
    receivablesCount,
    totalPayables,
    payablesCount,
    monthlyCashFlow,
    sourceBreakdown: [],
    methodBreakdown: [],
  };

  const reportsData: ReportsPageData = {
    periodLabel: dashboardSummary.periodLabel,
    compareLabel: "Previous Period",
    compareMode: "previous_period",
    activeFilters: {
      direction: "all",
      category: "all",
      personId: "all",
      projectId: "all",
      paymentMethod: "all",
    },
    overview: {
      receivedInPeriod,
      paidInPeriod,
      netCashFlow: receivedInPeriod - paidInPeriod,
      prevReceivedInPeriod,
      prevPaidInPeriod,
      pendingInTotal,
      pendingOutTotal,
      pendingTxCount,
      settledTxCount: raw.transactions.filter((t) => isSettledTxStatus(t.status)).length,
      totalReceivables,
      receivablesCount,
      totalPayables,
      payablesCount,
    },
    comparison: {
      received: {
        current: receivedInPeriod,
        previous: prevReceivedInPeriod,
        delta: receivedInPeriod - prevReceivedInPeriod,
        percentChange: null,
        direction:
          receivedInPeriod > prevReceivedInPeriod
            ? "up"
            : receivedInPeriod < prevReceivedInPeriod
              ? "down"
              : "flat",
      },
      paid: {
        current: paidInPeriod,
        previous: prevPaidInPeriod,
        delta: paidInPeriod - prevPaidInPeriod,
        percentChange: null,
        direction:
          paidInPeriod > prevPaidInPeriod
            ? "up"
            : paidInPeriod < prevPaidInPeriod
              ? "down"
              : "flat",
      },
      netCashFlow: {
        current: receivedInPeriod - paidInPeriod,
        previous: prevReceivedInPeriod - prevPaidInPeriod,
        delta: (receivedInPeriod - paidInPeriod) - (prevReceivedInPeriod - prevPaidInPeriod),
        percentChange: null,
        direction:
          receivedInPeriod - paidInPeriod > prevReceivedInPeriod - prevPaidInPeriod
            ? "up"
            : receivedInPeriod - paidInPeriod < prevReceivedInPeriod - prevPaidInPeriod
              ? "down"
              : "flat",
      },
    },
    monthlyCashFlow,
    extendedMonthlyCashFlow: [],
    byWorkspace: [],
    byCategory: [],
    categoryBreakdown: [],
    byPeople: [],
    byProjects: [],
    outstandingObligations: raw.obligations.filter(
      (o) => o.status === "open" || o.status === "partial",
    ),
    outstandingObligationsCount: raw.obligations.filter(
      (o) => o.status === "open" || o.status === "partial",
    ).length,
    peopleFilterOptions: raw.people.map((p) => ({
      id: p.id,
      fullName: p.fullName,
    })),
    projectFilterOptions: raw.projects.map((p) => ({
      id: p.id,
      name: p.name,
    })),
    categoryFilterOptions: Array.from(
      new Set(raw.transactions.map((t) => t.category).filter(Boolean)),
    ),
    transactionPage: {
      items: raw.transactions.slice(0, 25),
      totalCount: raw.transactions.length,
      page: 1,
      pageSize: 25,
      totalPages: Math.max(1, Math.ceil(raw.transactions.length / 25)),
    },
  };

  const activeExpenseBudgets = raw.budgets.filter(
    (b) => b.status === "active" && b.budgetKind === "expense_limit",
  );
  const activeIncomeBudgets = raw.budgets.filter(
    (b) => b.status === "active" && b.budgetKind === "income_target",
  );
  const allocatedExpenseHeadline = activeExpenseBudgets.reduce(
    (s, b) => s + b.amount,
    0,
  );
  const budgetsData: BudgetsPageData = {
    budgets: raw.budgets,
    portfolio: {
      activeExpenseCount: activeExpenseBudgets.length,
      activeIncomeTargetCount: activeIncomeBudgets.length,
      overBudgetCount: 0,
      warningBudgetCount: 0,
      allocatedExpenseHeadline,
      actualExpenseHeadline: 0,
      remainingExpenseHeadline: allocatedExpenseHeadline,
      targetIncomeTotal: activeIncomeBudgets.reduce((s, b) => s + b.amount, 0),
      actualIncomeTotal: 0,
      incomeAchievementPct: 0,
    },
    projects: raw.projects.map((p) => ({
      id: p.id,
      workspaceId: p.workspaceId,
      name: p.name,
    })),
    customCategoriesByWorkspace: {},
    monthlySeries: monthlyCashFlow,
  };

  const approvalsData: ApprovalsCenterData = {
    requests: raw.approvalRequests,
    policies: raw.approvalPolicies,
    rolesByWorkspace: {},
    activeMemberCountsByWorkspace: {},
    projectsById: Object.fromEntries(raw.projects.map((p) => [p.id, p.name])),
    peopleById: Object.fromEntries(raw.people.map((p) => [p.id, p.fullName])),
  };

  const recurringData: RecurringSchedulesPageData = {
    schedules: raw.recurringSchedules,
    occurrences: [],
    people: raw.people.map((p) => ({
      id: p.id,
      workspaceId: p.workspaceId,
      fullName: p.fullName,
      associatedWorkspaceIds: [p.workspaceId],
    })),
    projects: raw.projects.map((p) => ({
      id: p.id,
      workspaceId: p.workspaceId,
      name: p.name,
    })),
    customCategoriesByWorkspace: {},
  };

  const auditLogsData: PaginatedAuditLogsData = {
    items: raw.auditLogs,
    totalCount: raw.auditLogs.length,
    page: 1,
    pageSize: 40,
    totalPages: 1,
    canFilterByActor: false,
    availableActors: [],
  };

  const notificationsData: NotificationsCenterPageData = {
    notifications: raw.notifications,
    reminders: [],
    unreadCount: unreadNotificationCount,
    pendingReminderCount: 0,
    linkableEntities: {
      people: raw.people.map((p) => ({
        id: p.id,
        workspaceId: p.workspaceId,
        label: p.fullName,
      })),
      leads: raw.leads.map((l) => ({
        id: l.id,
        workspaceId: l.workspaceId,
        label: l.leadName,
      })),
      projects: raw.projects.map((p) => ({
        id: p.id,
        workspaceId: p.workspaceId,
        label: p.name,
      })),
      transactions: raw.transactions.slice(0, 40).map((t) => ({
        id: t.id,
        workspaceId: t.workspaceId,
        label: t.purpose,
      })),
      obligations: [],
      recurringSchedules: [],
      tasks: [],
    },
  };

  const recycleBinData: PaginatedRecycleBinData = {
    items: [],
    totalCount: 0,
    page: 1,
    pageSize: 25,
    totalPages: 1,
    isWorkspaceOwnerForAll: false,
  };

  return {
    ...raw,
    dashboardSummary,
    moneySummary,
    moneyReporting,
    reportsData,
    budgetsData,
    approvalsData,
    recurringData,
    auditLogsData,
    notificationsData,
    recycleBinData,
    attentionCounts: {
      pendingTasksCount: upcomingTasks.length,
      attentionLeadsCount,
    },
    loadedAt: new Date().toISOString(),
  };
}
