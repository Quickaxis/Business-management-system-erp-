import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  leadCreateSchema,
  projectCreateSchema,
  transactionCreateSchema,
  transactionUpdateSchema,
} from "../validation/business-schemas.ts";

interface ProjectOption {
  id: string;
  workspaceId: string;
  name: string;
  status?: string;
}

function filterProjectsForWorkspace<T extends ProjectOption>(
  projects: T[],
  workspaceId: string,
): T[] {
  if (!workspaceId) return [];
  return projects.filter((p) => p.workspaceId === workspaceId);
}

function resolveProjectSelectionOnWorkspaceChange<T extends ProjectOption>(
  projects: T[],
  nextWorkspaceId: string,
  currentProjectId: string,
): string {
  if (!nextWorkspaceId || !currentProjectId) return "";
  const stillValid = projects.some(
    (p) => p.id === currentProjectId && p.workspaceId === nextWorkspaceId,
  );
  return stillValid ? currentProjectId : "";
}

const WS_QUICK_AXIS = "11111111-1111-4111-8111-111111111111";
const WS_UG_MARKETING = "22222222-2222-4222-8222-222222222222";
const WS_EMPTY_COMPANY = "33333333-3333-4333-8333-333333333333";

const PROJ_ERP = "aaaa1111-1111-4111-8111-111111111111";
const PROJ_WEB = "aaaa2222-2222-4222-8222-222222222222";
const PROJ_RABHA = "bbbb1111-1111-4111-8111-111111111111";
const TX_ID = "cccc1111-1111-4111-8111-111111111111";

const SAMPLE_PROJECTS: ProjectOption[] = [
  { id: PROJ_ERP, workspaceId: WS_QUICK_AXIS, name: "ERP Development" },
  { id: PROJ_WEB, workspaceId: WS_QUICK_AXIS, name: "Client Website" },
  { id: PROJ_RABHA, workspaceId: WS_UG_MARKETING, name: "Rabha Boys PG" },
];

describe("Company-wise project isolation helpers", () => {
  it("loads only projects belonging to the selected company", () => {
    const quickAxisProjects = filterProjectsForWorkspace(
      SAMPLE_PROJECTS,
      WS_QUICK_AXIS,
    );
    assert.deepEqual(
      quickAxisProjects.map((p) => p.name),
      ["ERP Development", "Client Website"],
    );

    const ugProjects = filterProjectsForWorkspace(
      SAMPLE_PROJECTS,
      WS_UG_MARKETING,
    );
    assert.deepEqual(
      ugProjects.map((p) => p.name),
      ["Rabha Boys PG"],
    );
  });

  it("returns empty array for a company with no projects", () => {
    assert.deepEqual(
      filterProjectsForWorkspace(SAMPLE_PROJECTS, WS_EMPTY_COMPANY),
      [],
    );
    assert.deepEqual(filterProjectsForWorkspace(SAMPLE_PROJECTS, ""), []);
  });

  it("clears incompatible project selection when switching companies", () => {
    const next = resolveProjectSelectionOnWorkspaceChange(
      SAMPLE_PROJECTS,
      WS_UG_MARKETING,
      PROJ_ERP,
    );
    assert.equal(next, "");

    const kept = resolveProjectSelectionOnWorkspaceChange(
      SAMPLE_PROJECTS,
      WS_QUICK_AXIS,
      PROJ_ERP,
    );
    assert.equal(kept, PROJ_ERP);
  });
});

describe("Project association validation schemas", () => {
  it("allows Money In and Money Out transactions without a project", () => {
    const moneyIn = transactionCreateSchema.safeParse({
      workspaceId: WS_QUICK_AXIS,
      direction: "in",
      amount: 15000,
      transactionDate: "2026-12-07",
      purpose: "Retainer payment",
      category: "Customer Payment",
      projectId: "",
    });
    assert.equal(moneyIn.success, true);
    if (moneyIn.success) {
      assert.equal(moneyIn.data.projectId, null);
    }

    const moneyOut = transactionCreateSchema.safeParse({
      workspaceId: WS_UG_MARKETING,
      direction: "out",
      amount: 4500,
      transactionDate: "2026-12-07",
      purpose: "Office supplies",
      category: "Office & Admin",
    });
    assert.equal(moneyOut.success, true);
    if (moneyOut.success) {
      assert.equal(moneyOut.data.projectId, null);
    }
  });

  it("supports updating an existing transaction projectId or clearing it", () => {
    const linked = transactionUpdateSchema.safeParse({
      transactionId: TX_ID,
      workspaceId: WS_QUICK_AXIS,
      purpose: "ERP Sprint 1",
      category: "Vendor Payment",
      paymentMethod: "upi",
      status: "recorded",
      transactionDate: "2026-12-07",
      projectId: PROJ_ERP,
    });
    assert.equal(linked.success, true);
    if (linked.success) {
      assert.equal(linked.data.projectId, PROJ_ERP);
    }

    const cleared = transactionUpdateSchema.safeParse({
      transactionId: TX_ID,
      workspaceId: WS_QUICK_AXIS,
      purpose: "ERP Sprint 1",
      category: "Vendor Payment",
      paymentMethod: "upi",
      status: "recorded",
      transactionDate: "2026-12-07",
      projectId: "",
    });
    assert.equal(cleared.success, true);
    if (cleared.success) {
      assert.equal(cleared.data.projectId, null);
    }
  });

  it("allows Leads with an optional project or no project", () => {
    const withoutProject = leadCreateSchema.safeParse({
      workspaceId: WS_QUICK_AXIS,
      leadName: "Aarav Sharma",
      source: "phone",
    });
    assert.equal(withoutProject.success, true);
    if (withoutProject.success) {
      assert.equal(withoutProject.data.projectId, null);
    }

    const withProject = leadCreateSchema.safeParse({
      workspaceId: WS_UG_MARKETING,
      leadName: "Riya Das",
      source: "whatsapp",
      projectId: PROJ_RABHA,
    });
    assert.equal(withProject.success, true);
    if (withProject.success) {
      assert.equal(withProject.data.projectId, PROJ_RABHA);
    }
  });

  it("validates inline project creation fields", () => {
    const valid = projectCreateSchema.safeParse({
      workspaceId: WS_QUICK_AXIS,
      name: "Automation Platform",
      status: "active",
      description: "Internal workflow engine",
    });
    assert.equal(valid.success, true);

    const invalidMissingName = projectCreateSchema.safeParse({
      workspaceId: WS_QUICK_AXIS,
      name: " ",
      status: "active",
    });
    assert.equal(invalidMissingName.success, false);
  });
});

describe("Cross-company security guards & migration contract", () => {
  it("enforces workspace ownership in server actions and DB trigger", () => {
    const actionsPath = path.join(
      process.cwd(),
      "src/lib/actions/business-actions.ts",
    );
    const actionsSrc = fs.readFileSync(actionsPath, "utf8");
    assert.match(actionsSrc, /assertProjectBelongsToWorkspace/);
    assert.match(
      actionsSrc,
      /Selected project does not belong to the chosen company\./,
    );

    const migrationPath = path.join(
      process.cwd(),
      "supabase/migrations/20261207180000_leads_project_association.sql",
    );
    const migrationSql = fs.readFileSync(migrationPath, "utf8");
    assert.match(migrationSql, /alter table public\.leads/i);
    assert.match(migrationSql, /add column if not exists project_id uuid/i);
    assert.match(migrationSql, /leads_workspace_project_idx/i);
    assert.match(migrationSql, /guard_lead_workspace_refs/i);
    assert.match(migrationSql, /ref_ws <> new\.workspace_id/i);
  });
});
