import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DESKTOP_NAV_GROUPS,
  DESKTOP_PRIMARY_NAV,
  formatAttentionBadgeCount,
  isNavHrefActive,
  MOBILE_MORE_NAV,
  MOBILE_MORE_NAV_GROUPS,
} from "./navigation.ts";

describe("Logical sidebar grouping", () => {
  it("organizes desktop nav into Workspace, CRM, Finance, and Operations preserving all items", () => {
    assert.deepEqual(
      DESKTOP_NAV_GROUPS.map((g) => g.label),
      ["Workspace", "CRM", "Finance", "Operations"],
    );

    const groupedHrefs = DESKTOP_NAV_GROUPS.flatMap((g) =>
      g.items.map((i) => i.href),
    );
    assert.equal(groupedHrefs.length, DESKTOP_PRIMARY_NAV.length);
    assert.equal(new Set(groupedHrefs).size, 11);

    // CRM separates People & Leads from Financial tools (Money, Recurring, Reports)
    const crmGroup = DESKTOP_NAV_GROUPS.find((g) => g.id === "crm");
    const financeGroup = DESKTOP_NAV_GROUPS.find((g) => g.id === "finance");
    assert.deepEqual(
      crmGroup?.items.map((i) => i.id),
      ["people", "leads"],
    );
    assert.deepEqual(
      financeGroup?.items.map((i) => i.id),
      ["money", "recurring", "reports"],
    );
  });

  it("organizes mobile More drawer consistently across groups preserving all items", () => {
    assert.deepEqual(
      MOBILE_MORE_NAV_GROUPS.map((g) => g.label),
      ["Workspace", "CRM", "Finance", "Operations"],
    );
    const mobileHrefs = MOBILE_MORE_NAV_GROUPS.flatMap((g) =>
      g.items.map((i) => i.href),
    );
    assert.equal(mobileHrefs.length, MOBILE_MORE_NAV.length);
    assert.equal(new Set(mobileHrefs).size, 8);
  });
});

describe("Attention badge count formatting", () => {
  it("hides badge when count is zero or invalid and caps above 99", () => {
    assert.equal(formatAttentionBadgeCount(0), null);
    assert.equal(formatAttentionBadgeCount(-3), null);
    assert.equal(formatAttentionBadgeCount(Number.NaN), null);
    assert.equal(formatAttentionBadgeCount(1), "1");
    assert.equal(formatAttentionBadgeCount(12), "12");
    assert.equal(formatAttentionBadgeCount(99), "99");
    assert.equal(formatAttentionBadgeCount(140), "99+");
  });
});

describe("Active navigation route matching", () => {
  it("matches exact root and nested module routes without false prefix collisions", () => {
    assert.equal(isNavHrefActive("/", "/"), true);
    assert.equal(isNavHrefActive("/leads", "/"), false);

    assert.equal(isNavHrefActive("/people", "/people"), true);
    assert.equal(isNavHrefActive("/people/123", "/people"), true);
    assert.equal(isNavHrefActive("/leads", "/leads"), true);
    assert.equal(isNavHrefActive("/leads/abc-123", "/leads"), true);
    assert.equal(isNavHrefActive("/leads-archive", "/leads"), false);
    assert.equal(isNavHrefActive("/tasks", "/tasks"), true);
    assert.equal(isNavHrefActive("/money/tx-99", "/money"), true);
  });
});

describe("Sidebar & attention count implementation contracts", () => {
  it("renders left active accent indicator in both expanded and collapsed desktop sidebar", () => {
    const sidebarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/desktop-sidebar.tsx"),
      "utf8",
    );
    assert.match(sidebarSrc, /aria-current=\{isActive \? "page" : undefined\}/);
    assert.match(sidebarSrc, /w-\[3px\]/);
    assert.doesNotMatch(sidebarSrc, /isSidebarCollapsed && .*shadow-none/);
  });

  it("queries workspace-scoped pending tasks and due leads without row payloads", () => {
    const queriesSrc = fs.readFileSync(
      path.join(process.cwd(), "src/lib/data/business-queries.ts"),
      "utf8",
    );
    assert.match(queriesSrc, /export async function getSidebarAttentionCounts/);
    assert.match(queriesSrc, /\.neq\("status", "completed"\)/);
    assert.match(queriesSrc, /\.not\("stage", "in", '\("converted","lost"\)'\)/);
  });
});
