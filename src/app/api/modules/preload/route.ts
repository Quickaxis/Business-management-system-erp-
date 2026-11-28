import { NextResponse, type NextRequest } from "next/server";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getDashboardSummary,
  getDocumentsAndNotes,
  getLeadsList,
  getMoneyData,
  getPeopleList,
  getProjectsList,
  getReportsData,
  getTasksList,
  getWorkspaceCustomCategoriesMap,
  getWorkspaceVoucherBrandingMap,
  queryPaginatedAuditLogs,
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
    case "activity": {
      const res = await queryPaginatedAuditLogs({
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
      const [customCategoriesByWorkspace, voucherBrandingByWorkspace] =
        await Promise.all([
          getWorkspaceCustomCategoriesMap(realWorkspaceIds),
          getWorkspaceVoucherBrandingMap(realWorkspaceIds),
        ]);
      return NextResponse.json(
        {
          ...payloadMeta,
          data: { customCategoriesByWorkspace, voucherBrandingByWorkspace },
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
