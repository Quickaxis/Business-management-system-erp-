import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  clearAllModuleCache,
  invalidateModulesForDomain,
  makeModuleCacheScopeKey,
  readModuleCache,
  syncModuleCacheOwner,
  writeModuleCache,
} from "./module-data-cache.ts";

describe("Workspace-Scoped In-Memory Module Cache", () => {
  beforeEach(() => {
    clearAllModuleCache();
  });

  it("isolates cache entries strictly by userId and active workspace scope", () => {
    writeModuleCache(
      "user-a",
      "ws-company-1",
      ["ws-company-1"],
      "people",
      [{ id: "p1", fullName: "Company 1 Contact" }],
      false,
    );

    // Same user, different workspace must MISS (zero cross-company leak)
    const company2Hit = readModuleCache(
      "user-a",
      "ws-company-2",
      ["ws-company-2"],
      "people",
    );
    assert.equal(company2Hit, null);

    // Same user, Personal workspace must MISS
    const personalHit = readModuleCache(
      "user-a",
      "ws-personal",
      ["ws-personal"],
      "people",
    );
    assert.equal(personalHit, null);

    // Same user, matching workspace must HIT
    const company1Hit = readModuleCache<{ id: string; fullName: string }[]>(
      "user-a",
      "ws-company-1",
      ["ws-company-1"],
      "people",
    );
    assert.ok(company1Hit);
    assert.equal(company1Hit.data[0]?.fullName, "Company 1 Contact");
  });

  it("clears all cached private data when user changes or logs out", () => {
    writeModuleCache(
      "user-a",
      "ws-1",
      ["ws-1"],
      "money",
      { transactions: [{ id: "tx-1" }] },
      false,
    );
    assert.ok(readModuleCache("user-a", "ws-1", ["ws-1"], "money"));

    // Different user signs in -> wipes previous user's cache completely
    syncModuleCacheOwner("user-b");
    assert.equal(readModuleCache("user-a", "ws-1", ["ws-1"], "money"), null);
    assert.equal(readModuleCache("user-b", "ws-1", ["ws-1"], "money"), null);

    // Logout wipes everything
    writeModuleCache("user-b", "ws-1", ["ws-1"], "leads", [{ id: "l1" }], false);
    clearAllModuleCache();
    assert.equal(readModuleCache("user-b", "ws-1", ["ws-1"], "leads"), null);
  });

  it("invalidates only affected module entries on domain mutations", () => {
    writeModuleCache("user-a", "ws-1", ["ws-1"], "people", [{ id: "p1" }], false);
    writeModuleCache("user-a", "ws-1", ["ws-1"], "money", { total: 100 }, false);
    writeModuleCache("user-a", "ws-1", ["ws-1"], "leads", [{ id: "l1" }], false);

    invalidateModulesForDomain("transaction");

    // Money, People, Dashboard affected; Leads unaffected
    assert.equal(readModuleCache("user-a", "ws-1", ["ws-1"], "money"), null);
    assert.equal(readModuleCache("user-a", "ws-1", ["ws-1"], "people"), null);
    assert.ok(readModuleCache("user-a", "ws-1", ["ws-1"], "leads"));
  });

  it("produces deterministic scope keys regardless of workspace ID array order", () => {
    const k1 = makeModuleCacheScopeKey("u1", "all-companies", ["ws-b", "ws-a"]);
    const k2 = makeModuleCacheScopeKey("u1", "all-companies", ["ws-a", "ws-b"]);
    assert.equal(k1, k2);
  });

  it("refuses to store schema-pending responses in writeModuleCache and clears stale entry", () => {
    writeModuleCache(
      "user-a",
      "ws-1",
      ["ws-1"],
      "people",
      [{ id: "p1", fullName: "Valid Contact" }],
      false,
    );
    assert.ok(readModuleCache("user-a", "ws-1", ["ws-1"], "people"));

    writeModuleCache(
      "user-a",
      "ws-1",
      ["ws-1"],
      "people",
      [],
      true,
    );
    assert.equal(readModuleCache("user-a", "ws-1", ["ws-1"], "people"), null);
  });
});

