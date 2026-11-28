import "server-only";
import {
  classifyQueryErrors,
  isMissingColumnError,
  isMissingRelationOrFunctionError,
} from "@/lib/data/query-error-utils";
import {
  fromPaise,
  resolveDateBounds,
  summarizeTransactions,
  toPaise,
} from "@/lib/finance/financial-rules";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  normalizeAuditRecord,
  resolveAuditQueryFilters,
  type AuditActionKind,
  type AuditModuleKey,
} from "@/lib/audit/audit-log-utils";
import {
  decodeRolesAndTags,
  parseCustomCategoriesFromSettings,
  parseVoucherBrandingFromSettings,
} from "@/lib/validation/business-schemas";
import type {
  AuditLogItem,
  DateRangePreset,
  DocumentMetadataRecord,
  LeadActivityRecord,
  LeadRecord,
  MonthlyCashFlowPoint,
  NoteRecord,
  ObligationRecord,
  PersonRecord,
  PersonRole,
  PersonUpiRecord,
  PersonWorkspaceAssociation,
  PersonWorkspaceFinancialBreakdown,
  ProjectRecord,
  TaskRecord,
  TransactionRecord,
  Workspace,
  WorkspaceCustomCategory,
  WorkspaceVoucherBranding,
} from "@/types/workspace";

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
      supabase
        .from("transactions")
        .select("*, projects(name)")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("transaction_date", { ascending: false }),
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
      supabase
        .from("document_metadata")
        .select("*")
        .eq("person_id", personId)
        .in("workspace_id", scopedWorkspaceIds)
        .order("created_at", { ascending: false }),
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
          r2ObjectKey: d.r2_object_key,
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
  const empty = {
    transactions: [],
    totalTransactionsCount: 0,
    obligations: [],
    people: [],
    projects: [],
    upiAccounts: [],
    customCategoriesByWorkspace: {},
    summary: emptySummary,
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [aggRes, txRes, obRes, peopleRes, linksRes, projRes, settingsRes] =
    await Promise.all([
      supabase.rpc("get_dashboard_financial_summary", {
        p_workspace_ids: scopedWorkspaceIds,
        p_from: null,
        p_to: null,
        p_prev_from: null,
        p_prev_to: null,
      }),
      supabase
        .from("transactions")
        .select(
          "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
          { count: "exact" },
        )
        .in("workspace_id", scopedWorkspaceIds)
        .order("transaction_date", { ascending: false })
        .order("id", { ascending: false })
        .limit(50),
      supabase
        .from("payment_obligations")
        .select(
          "id, workspace_id, person_id, project_id, direction, title, expected_amount, settled_amount, due_date, status, notes, created_at, people(full_name)",
        )
        .in("workspace_id", scopedWorkspaceIds)
        .order("created_at", { ascending: false }),
      supabase
        .from("people")
        .select("id, workspace_id, full_name, mobile")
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

  const { data: tx, error } = await supabase
    .from("transactions")
    .select("*, people(full_name), projects(name)")
    .eq("id", transactionId)
    .maybeSingle();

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
    supabase
      .from("document_metadata")
      .select("*")
      .eq("transaction_id", transactionId)
      .order("created_at", { ascending: false }),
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
        r2ObjectKey: d.r2_object_key,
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

  const { data, error } = await supabase
    .from("leads")
    .select(
      "id, workspace_id, linked_person_id, lead_name, mobile, email, source, interest, location, budget, expected_value, priority, stage, next_follow_up_at, converted_at, created_at",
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
    data: (data ?? []).map((l) => ({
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
      budget: l.budget !== null ? Number(l.budget) : null,
      expectedValue: l.expected_value !== null ? Number(l.expected_value) : null,
      priority: l.priority,
      stage: l.stage,
      nextFollowUpAt: l.next_follow_up_at,
      notes: null,
      convertedAt: l.converted_at,
      createdAt: l.created_at,
    })),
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

  return {
    schemaPending: false,
    data: {
      lead: {
        id: leadRow.id,
        workspaceId: leadRow.workspace_id,
        workspaceName: wsMap.get(leadRow.workspace_id)?.name ?? "Workspace",
        linkedPersonId: leadRow.linked_person_id,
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
    supabase
      .from("projects")
      .select("id, workspace_id, name")
      .in("workspace_id", scopedWorkspaceIds)
      .order("name", { ascending: true })
      .limit(150),
    includeTransactions
      ? supabase
          .from("transactions")
          .select("id, workspace_id, purpose, amount")
          .in("workspace_id", scopedWorkspaceIds)
          .order("transaction_date", { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [] }),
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
  }>
> {
  const empty = { documents: [], notes: [] };
  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);

  const [docRes, noteRes] = await Promise.all([
    supabase
      .from("document_metadata")
      .select(
        "id, workspace_id, category, title, file_name, mime_type, file_size_bytes, r2_object_key, person_id, transaction_id, project_id, created_at, people(full_name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("notes")
      .select(
        "id, workspace_id, title, content, person_id, lead_id, project_id, created_at, people(full_name), leads(lead_name), projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("created_at", { ascending: false }),
  ]);

  const docDiag = classifyQueryErrors([docRes.error, noteRes.error]);
  if (docDiag.schemaPending || docDiag.errorMessage) {
    return {
      data: empty,
      schemaPending: docDiag.schemaPending,
      errorMessage: docDiag.errorMessage ?? "Unable to load Documents & Notes.",
    };
  }

  return {
    schemaPending: false,
    data: {
      documents: (docRes.data ?? []).map((d) => {
        const person = d.people as { full_name?: string } | null;
        return {
          id: d.id,
          workspaceId: d.workspace_id,
          workspaceName: wsMap.get(d.workspace_id)?.name ?? "Workspace",
          category: d.category,
          title: d.title,
          fileName: d.file_name,
          mimeType: d.mime_type,
          fileSizeBytes: Number(d.file_size_bytes),
          r2ObjectKey: d.r2_object_key,
          personId: d.person_id,
          personName: person?.full_name ?? null,
          transactionId: d.transaction_id,
          projectId: d.project_id,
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
  };

  if (scopedWorkspaceIds.length === 0) {
    return { data: empty, schemaPending: false };
  }

  const supabase = await createSupabaseServerClient();
  const wsMap = workspaceLookup(workspaces);
  const now = new Date();
  const sixMonthsAgo = new Date(
    now.getFullYear(),
    now.getMonth() - 5,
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

  const [
    aggRes,
    monthlyRes,
    recentTxRes,
    obRes,
    leadRes,
    taskRes,
    peopleRes,
    auditRes,
  ] = await Promise.all([
    supabase.rpc("get_dashboard_financial_summary", {
      p_workspace_ids: scopedWorkspaceIds,
      p_from: bounds.fromIso,
      p_to: bounds.toIso,
      p_prev_from: bounds.prevFromIso,
      p_prev_to: bounds.prevToIso,
    }),
    supabase.rpc("get_monthly_cashflow_series", {
      p_workspace_ids: scopedWorkspaceIds,
      p_since: sixMonthsAgo.toISOString(),
      p_until: endOfCurrentMonth.toISOString(),
      p_tz: "Asia/Kolkata",
    }),
    supabase
      .from("transactions")
      .select(
        "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
      )
      .in("workspace_id", scopedWorkspaceIds)
      .order("transaction_date", { ascending: false })
      .limit(6),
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
      .order("next_follow_up_at", { ascending: true }),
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
  ]);

  const dashDiag = classifyQueryErrors([
    aggRes.error,
    monthlyRes.error,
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

  // Build 6-month bucket map fed by SQL numeric aggregation
  const monthBuckets = new Map<
    string,
    { label: string; received: number; paid: number }
  >();
  for (let i = 5; i >= 0; i -= 1) {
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
      monthlyCashFlow: Array.from(monthBuckets.values()).map((b) => ({
        month: b.label,
        received: b.received,
        paid: b.paid,
      })),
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
    },
  };
}

export interface PaginatedTransactionsResult {
  items: TransactionRecord[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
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

  let query = supabase
    .from("transactions")
    .select(
      "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
      { count: "exact" },
    )
    .in("workspace_id", targetWorkspaceIds)
    .order("transaction_date", { ascending: false })
    .order("id", { ascending: false });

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

  const { data, count, error } = await query.range(
    offset,
    offset + safePageSize - 1,
  );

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
  personId = "all",
  category = "all",
  paymentMethod = "all",
}: {
  targetWorkspaceIds: string[];
  wsMap: Map<string, Workspace>;
  preset?: DateRangePreset;
  customFrom?: string;
  customTo?: string;
  page?: number;
  pageSize?: number;
  search?: string;
  personId?: string;
  category?: string;
  paymentMethod?: string;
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
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const offset = (safePage - 1) * safePageSize;

  let query = supabase
    .from("transactions")
    .select(
      "id, workspace_id, person_id, project_id, obligation_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, status, notes, created_at, people(full_name), projects(name)",
      { count: "exact" },
    )
    .in("workspace_id", targetWorkspaceIds)
    .order("transaction_date", { ascending: false })
    .order("id", { ascending: false });

  if (bounds.fromIso) {
    query = query.gte("transaction_date", bounds.fromIso);
  }
  if (bounds.toIso) {
    query = query.lte("transaction_date", bounds.toIso);
  }
  if (personId && personId !== "all") {
    query = query.eq("person_id", personId);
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

  const { data, count, error } = await query.range(
    offset,
    offset + safePageSize - 1,
  );

  if (error) {
    return {
      data: empty,
      schemaPending: isMissingSchemaError(error),
      errorMessage: error.message,
    };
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

  return {
    schemaPending: false,
    data: {
      items,
      totalCount,
      page: Math.min(safePage, totalPages),
      pageSize: safePageSize,
      totalPages,
    },
  };
}

export interface ReportsPageData {
  periodLabel: string;
  overview: {
    receivedInPeriod: number;
    paidInPeriod: number;
    netCashFlow: number;
    prevReceivedInPeriod: number;
    prevPaidInPeriod: number;
    pendingInTotal: number;
    pendingOutTotal: number;
    pendingTxCount: number;
    totalReceivables: number;
    receivablesCount: number;
    totalPayables: number;
    payablesCount: number;
  };
  monthlyCashFlow: MonthlyCashFlowPoint[];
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
  outstandingObligations: ObligationRecord[];
  outstandingObligationsCount: number;
  peopleFilterOptions: { id: string; fullName: string }[];
  transactionPage: PaginatedTransactionsResult;
}

export async function getReportsData(
  scopedWorkspaceIds: string[],
  workspaces: Workspace[],
  preset: DateRangePreset = "month",
  customFrom?: string,
  customTo?: string,
  workspaceFilterId?: string,
): Promise<QueryResult<ReportsPageData>> {
  const bounds = resolveDateBounds(preset, customFrom, customTo);
  const empty: ReportsPageData = {
    periodLabel: bounds.label,
    overview: {
      receivedInPeriod: 0,
      paidInPeriod: 0,
      netCashFlow: 0,
      prevReceivedInPeriod: 0,
      prevPaidInPeriod: 0,
      pendingInTotal: 0,
      pendingOutTotal: 0,
      pendingTxCount: 0,
      totalReceivables: 0,
      receivablesCount: 0,
      totalPayables: 0,
      payablesCount: 0,
    },
    monthlyCashFlow: [],
    byWorkspace: [],
    byCategory: [],
    outstandingObligations: [],
    outstandingObligationsCount: 0,
    peopleFilterOptions: [],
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
  const now = new Date();
  const sixMonthsAgo = new Date(
    now.getFullYear(),
    now.getMonth() - 5,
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

  const [aggRes, monthlyRes, wsRes, catRes, obRes, peopleRes, txPageRes] =
    await Promise.all([
      supabase.rpc("get_dashboard_financial_summary", {
        p_workspace_ids: targetWorkspaceIds,
        p_from: bounds.fromIso,
        p_to: bounds.toIso,
        p_prev_from: bounds.prevFromIso,
        p_prev_to: bounds.prevToIso,
      }),
      supabase.rpc("get_monthly_cashflow_series", {
        p_workspace_ids: targetWorkspaceIds,
        p_since: sixMonthsAgo.toISOString(),
        p_until: endOfCurrentMonth.toISOString(),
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
      queryPaginatedReportsTransactions({
        targetWorkspaceIds,
        wsMap,
        preset,
        customFrom,
        customTo,
        page: 1,
        pageSize: 25,
      }),
    ]);

  const reportsDiag = classifyQueryErrors([
    aggRes.error,
    monthlyRes.error,
    wsRes.error,
    catRes.error,
    obRes.error,
    peopleRes.error,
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

  const aggRow = Array.isArray(aggRes.data) ? aggRes.data[0] : aggRes.data;
  const overview = {
    receivedInPeriod: aggRow ? toExactRupees(aggRow.received_in_period) : 0,
    paidInPeriod: aggRow ? toExactRupees(aggRow.paid_in_period) : 0,
    netCashFlow: aggRow ? toExactRupees(aggRow.net_cash_flow) : 0,
    prevReceivedInPeriod: aggRow
      ? toExactRupees(aggRow.prev_received_in_period)
      : 0,
    prevPaidInPeriod: aggRow ? toExactRupees(aggRow.prev_paid_in_period) : 0,
    pendingInTotal: aggRow ? toExactRupees(aggRow.pending_in_total) : 0,
    pendingOutTotal: aggRow ? toExactRupees(aggRow.pending_out_total) : 0,
    pendingTxCount: aggRow ? Number(aggRow.pending_tx_count ?? 0) : 0,
    totalReceivables: aggRow ? toExactRupees(aggRow.total_receivables) : 0,
    receivablesCount: aggRow ? Number(aggRow.receivables_count ?? 0) : 0,
    totalPayables: aggRow ? toExactRupees(aggRow.total_payables) : 0,
    payablesCount: aggRow ? Number(aggRow.payables_count ?? 0) : 0,
  };

  const monthBuckets = new Map<
    string,
    { label: string; received: number; paid: number }
  >();
  for (let i = 5; i >= 0; i -= 1) {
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
      overview,
      monthlyCashFlow: Array.from(monthBuckets.values()).map((b) => ({
        month: b.label,
        received: b.received,
        paid: b.paid,
      })),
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
      byCategory: (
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
      })),
      outstandingObligations,
      outstandingObligationsCount:
        obRes.count ?? outstandingObligations.length,
      peopleFilterOptions: (peopleRes.data ?? []).map((p) => ({
        id: p.id,
        fullName: p.full_name,
      })),
      transactionPage: txPageRes.data,
    },
  };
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
  if (filterResolution.actionLikePattern) {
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

