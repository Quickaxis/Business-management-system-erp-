import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  DESKTOP_BOTTOM_NAV,
  DESKTOP_PRIMARY_NAV,
  MOBILE_MORE_NAV,
  MOBILE_PRIMARY_NAV,
} from "./navigation.ts";
import { evaluatePlatformSuperAdminAccess } from "./super-admin/super-admin-utils.ts";

describe("Customer Navigation & Super Admin Separation", () => {
  it("excludes Projects, Budgets, Approvals, and Super Admin from all customer navigation menus", () => {
    const allCustomerNav = [
      ...DESKTOP_PRIMARY_NAV,
      ...DESKTOP_BOTTOM_NAV,
      ...MOBILE_PRIMARY_NAV,
      ...MOBILE_MORE_NAV,
    ];
    const forbiddenIds = new Set(["projects", "budgets", "approvals", "super-admin"]);
    const forbiddenHrefs = new Set(["/projects", "/budgets", "/approvals", "/super-admin"]);

    for (const item of allCustomerNav) {
      assert.equal(
        forbiddenIds.has(item.id),
        false,
        `Unexpected customer nav id: ${item.id}`,
      );
      assert.equal(
        forbiddenHrefs.has(item.href),
        false,
        `Unexpected customer nav href: ${item.href}`,
      );
    }

    assert.deepEqual(
      DESKTOP_PRIMARY_NAV.map((i) => i.id),
      [
        "overview",
        "companies",
        "people",
        "money",
        "leads",
        "recurring",
        "tasks",
        "documents",
        "reports",
        "notifications",
        "activity",
      ],
    );
    assert.deepEqual(
      DESKTOP_BOTTOM_NAV.map((i) => i.id),
      ["recycle-bin", "settings"],
    );
    assert.deepEqual(
      MOBILE_PRIMARY_NAV.map((i) => i.id),
      ["home", "people", "money"],
    );
    assert.deepEqual(
      MOBILE_MORE_NAV.map((i) => i.id),
      [
        "companies",
        "personal",
        "leads",
        "recurring",
        "tasks",
        "documents",
        "reports",
        "notifications",
        "activity",
        "recycle-bin",
        "settings",
      ],
    );
  });

  it("denies customer accounts access to /super-admin and allows only active platform super admins", () => {
    const customerDenied = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: "cust-user-1",
      profileAccountStatus: "active",
      platformAdminRecord: null,
    });
    assert.equal(customerDenied.allowed, false);
    assert.match(customerDenied.reason ?? "", /Platform Super Admin/i);

    const adminAllowed = evaluatePlatformSuperAdminAccess({
      authenticatedUserId: "admin-user-1",
      profileAccountStatus: "active",
      platformAdminRecord: {
        userId: "admin-user-1",
        role: "super_admin",
        status: "active",
      },
    });
    assert.equal(adminAllowed.allowed, true);

    const topBarSrc = fs.readFileSync(
      path.resolve("src/components/layout/top-bar.tsx"),
      "utf8",
    );
    assert.match(
      topBarSrc,
      /\{isPlatformSuperAdmin\s*&&\s*\([\s\S]*?href="\/super-admin"/,
    );

    const superAdminLayoutSrc = fs.readFileSync(
      path.resolve("src/app/super-admin/layout.tsx"),
      "utf8",
    );
    assert.match(superAdminLayoutSrc, /requirePlatformSuperAdminPageContext/);
    assert.match(superAdminLayoutSrc, /403 · Platform Control Restricted/);

    const superAdminPageSrc = fs.readFileSync(
      path.resolve("src/app/super-admin/page.tsx"),
      "utf8",
    );
    assert.match(superAdminPageSrc, /requirePlatformSuperAdminPageContext/);
  });
});
