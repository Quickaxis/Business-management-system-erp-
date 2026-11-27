import type {
  PersonRecord,
  PersonRole,
  PersonUpiRecord,
  PersonWorkspaceAssociation,
  PersonWorkspaceFinancialBreakdown,
  TransactionRecord,
  Workspace,
} from "../../types/workspace.ts";
import { summarizeTransactions } from "../finance/financial-rules.ts";

/**
 * Resolves a central person's visibility, associations, and role list strictly
 * within the user's currently scoped workspaces (excluding Personal during
 * consolidated "All Companies" views, and isolating other companies when
 * viewing a single company).
 */
export function resolveScopedPersonView(params: {
  person: {
    id: string;
    workspaceId: string;
    fullName: string;
    roles: PersonRole[];
    notes: string | null;
    tags: string[];
    createdAt: string;
  };
  linksSupported: boolean;
  links: PersonWorkspaceAssociation[];
  transactions: TransactionRecord[];
  upiAccounts: PersonUpiRecord[];
  scopedWorkspaceIds: readonly string[];
  workspaces: readonly Workspace[];
}): {
  visible: boolean;
  associations: PersonWorkspaceAssociation[];
  roles: PersonRole[];
  transactions: TransactionRecord[];
  upiAccounts: PersonUpiRecord[];
  breakdown: PersonWorkspaceFinancialBreakdown[];
} {
  const scopedSet = new Set(params.scopedWorkspaceIds);
  const wsMap = new Map<string, Workspace>();
  for (const ws of params.workspaces) {
    if (ws.kind !== "consolidated") wsMap.set(ws.id, ws);
  }

  const scopedLinks = params.linksSupported
    ? params.links.filter(
        (l) => l.personId === params.person.id && scopedSet.has(l.workspaceId),
      )
    : [];

  const scopedTransactions = params.transactions.filter(
    (t) => t.personId === params.person.id && scopedSet.has(t.workspaceId),
  );

  const scopedUpiAccounts = params.upiAccounts.filter(
    (u) => u.personId === params.person.id && scopedSet.has(u.workspaceId),
  );

  const hasExplicitPrimaryLink =
    params.linksSupported &&
    params.links.some((l) => l.workspaceId === params.person.workspaceId);

  const visible =
    scopedLinks.length > 0 ||
    scopedTransactions.length > 0 ||
    (!hasExplicitPrimaryLink && scopedSet.has(params.person.workspaceId));

  if (!visible) {
    return {
      visible: false,
      associations: [],
      roles: [],
      transactions: [],
      upiAccounts: [],
      breakdown: [],
    };
  }

  const primaryWs = wsMap.get(params.person.workspaceId);
  const associations: PersonWorkspaceAssociation[] =
    params.linksSupported && scopedLinks.length > 0
      ? scopedLinks
      : scopedSet.has(params.person.workspaceId)
        ? [
            {
              personId: params.person.id,
              workspaceId: params.person.workspaceId,
              workspaceName: primaryWs?.name ?? "Workspace",
              workspaceKind:
                primaryWs?.kind === "personal" ? "personal" : "company",
              roles: params.person.roles,
              companyNotes: params.person.notes,
              tags: params.person.tags,
              isActive: true,
              associatedAt: params.person.createdAt,
            },
          ]
        : [];

  const activeAssociations = associations.filter((a) => a.isActive);
  const roles = Array.from(
    new Set(
      params.linksSupported && scopedLinks.length > 0
        ? activeAssociations.flatMap((a) => a.roles)
        : params.person.roles,
    ),
  );

  const breakdownWsIds = Array.from(
    new Set([
      ...associations.map((a) => a.workspaceId),
      ...scopedTransactions.map((t) => t.workspaceId),
    ]),
  ).filter((id) => scopedSet.has(id));

  const breakdown: PersonWorkspaceFinancialBreakdown[] = breakdownWsIds.map(
    (wsId) => {
      const wsInfo = wsMap.get(wsId);
      const wsTx = scopedTransactions.filter((t) => t.workspaceId === wsId);
      const sum = summarizeTransactions(wsTx);
      return {
        workspaceId: wsId,
        workspaceName: wsInfo?.name ?? "Workspace",
        workspaceKind: wsInfo?.kind === "personal" ? "personal" : "company",
        totalReceived: sum.actualIn,
        totalPaid: sum.actualOut,
        pendingReceived: sum.pendingIn,
        pendingPaid: sum.pendingOut,
        txCount: wsTx.filter((t) => t.status !== "cancelled").length,
        lastTransactionAt: sum.lastSettledAt,
      };
    },
  );

  return {
    visible: true,
    associations,
    roles,
    transactions: scopedTransactions,
    upiAccounts: scopedUpiAccounts,
    breakdown,
  };
}

/**
 * Filters a central people list to ensure each central identity appears once
 * per scoped view without leaking Personal-only contacts into All Companies.
 */
export function filterCentralPeopleForScope(
  people: readonly PersonRecord[],
  scopedWorkspaceIds: readonly string[],
): PersonRecord[] {
  const scopedSet = new Set(scopedWorkspaceIds);
  const seenIds = new Set<string>();
  const result: PersonRecord[] = [];

  for (const person of people) {
    if (seenIds.has(person.id)) continue;
    const activeInScope = person.associations.some(
      (a) => a.isActive && scopedSet.has(a.workspaceId),
    );
    if (!activeInScope && !scopedSet.has(person.workspaceId)) continue;
    seenIds.add(person.id);
    result.push(person);
  }

  return result;
}

