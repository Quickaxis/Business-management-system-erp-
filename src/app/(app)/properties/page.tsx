import { Suspense } from "react";
import type { Metadata } from "next";
import { InlineRoutePendingState } from "@/components/feedback/status-states";
import { PropertiesManager } from "@/components/properties/properties-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getPropertiesList,
  getWorkspaceEntityOptions,
} from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Properties & Land Finance",
};

async function PropertiesContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const [res, entityOptions] = await Promise.all([
    getPropertiesList(scopedWorkspaceIds, workspaces),
    getWorkspaceEntityOptions(scopedWorkspaceIds, {
      includeTransactions: false,
    }),
  ]);

  return (
    <PropertiesManager
      initialProperties={res.data}
      projects={entityOptions.projects}
      schemaPending={res.schemaPending}
      errorMessage={res.errorMessage}
    />
  );
}

export default function PropertiesPage() {
  return (
    <Suspense
      fallback={
        <InlineRoutePendingState
          title="Properties"
          description="Loading property records and Land Finance..."
        />
      }
    >
      <PropertiesContent />
    </Suspense>
  );
}

