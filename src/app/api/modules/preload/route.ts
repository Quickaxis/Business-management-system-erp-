import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getApprovalsCenterData,
  getBudgetsListData,
  getDashboardSummary,
  getDocumentsAndNotes,
  getLeadsList,
  getMoneyData,
  getNotificationsAndRemindersData,
  getPeopleList,
  getProjectsList,
  getRecurringSchedulesData,
  getReportsData,
  getTasksList,
  getWorkspaceApprovalPolicies,
  getWorkspaceCustomCategoriesMap,
  getWorkspaceVoucherBrandingMap,
  queryPaginatedAuditLogs,
  queryPaginatedRecycleBinItems,
  type QueryResult,
} from "@/lib/data/business-queries";

function buildPreloadResponse<T>(
  payloadMeta: {
    userId: string;
    activeWorkspaceId: string;
    scopedWorkspaceIds: string[];
  },
  res: QueryResult<T>,
  headers: Record<string, string>,
) {
  if (res.schemaPending || res.errorMessage) {
    return NextResponse.json(
      {
        ...payloadMeta,
        schemaPending: res.schemaPending,
        error: res.errorMessage ?? "Unable to load module data.",
      },
      { status: 503, headers },
    );
  }
  return NextResponse.json(
    {
      ...payloadMeta,
      data: res.data,
      schemaPending: false,
    },
    { headers },
  );
}

export async function GET(request: NextRequest) {
  const { user, workspaces, activeWorkspace, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const mod = request.nextUrl.searchParams.get("module")?.trim();
  const headers = {
    "Cache-Control": "private, no-store, max-age=0",
  };

  const payloadMeta = {
    userId: user.id,
    activeWorkspaceId: activeWorkspace.id,
    scopedWorkspaceIds,
  };

  switch (mod) {
    case "dashboard": {
      const res = await getDashboardSummary(
        scopedWorkspaceIds,
        workspaces,
        "month",
        undefined,
        undefined,
        { userId: user.id, fullName: user.fullName },
      );
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "people": {
      const res = await getPeopleList(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "money": {
      const res = await getMoneyData(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "leads": {
      const res = await getLeadsList(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "projects": {
      const res = await getProjectsList(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "tasks": {
      const res = await getTasksList(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "documents": {
      const res = await getDocumentsAndNotes(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "reports": {
      const res = await getReportsData(
        scopedWorkspaceIds,
        workspaces,
        "month",
        undefined,
        undefined,
        "all",
      );
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "budgets": {
      const res = await getBudgetsListData(scopedWorkspaceIds, workspaces);
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "approvals": {
      const res = await getApprovalsCenterData(
        scopedWorkspaceIds,
        workspaces,
        user.id,
      );
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "recurring": {
      const res = await getRecurringSchedulesData(
        scopedWorkspaceIds,
        workspaces,
      );
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "notifications": {
      const res = await getNotificationsAndRemindersData({
        scopedWorkspaceIds,
        workspaces,
        userId: user.id,
        syncDue: false,
      });
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "activity": {
      const res = await queryPaginatedAuditLogs({
        scopedWorkspaceIds,
        workspaces,
        currentUserId: user.id,
        currentUserName: user.fullName,
      });
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "recycleBin": {
      const res = await queryPaginatedRecycleBinItems({
        scopedWorkspaceIds,
        workspaces,
        currentUserId: user.id,
        currentUserName: user.fullName,
      });
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    case "settings": {
      const realWorkspaceIds = workspaces
        .filter((w) => w.kind !== "consolidated")
        .map((w) => w.id);
      const [
        customCategoriesByWorkspace,
        voucherBrandingByWorkspace,
        approvalPoliciesBundle,
      ] = await Promise.all([
        getWorkspaceCustomCategoriesMap(realWorkspaceIds),
        getWorkspaceVoucherBrandingMap(realWorkspaceIds),
        getWorkspaceApprovalPolicies(workspaces, user.id),
      ]);
      return NextResponse.json(
        {
          ...payloadMeta,
          data: {
            customCategoriesByWorkspace,
            voucherBrandingByWorkspace,
            approvalPolicies: approvalPoliciesBundle.policies,
            rolesByWorkspace: approvalPoliciesBundle.rolesByWorkspace,
            activeMemberCountsByWorkspace:
              approvalPoliciesBundle.activeMemberCountsByWorkspace,
            approvalsSchemaPending: approvalPoliciesBundle.schemaPending,
          },
          schemaPending: false,
        },
        { headers },
      );
    }
    case "personal": {
      const personalWorkspace = workspaces.find((w) => w.kind === "personal");
      const res = await getDashboardSummary(
        personalWorkspace ? [personalWorkspace.id] : [],
        workspaces,
        "month",
      );
      return buildPreloadResponse(payloadMeta, res, headers);
    }
    default:
      return NextResponse.json(
        { error: "Unknown preload module." },
        { status: 400, headers },
      );
  }
}
