import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  normalizeMobileNumber,
  personCreateSchema,
  transactionCreateSchema,
  upiAccountSchema,
  upiAccountUpdateSchema,
} from "./business-schemas.ts";
import { toPaise } from "../finance/financial-rules.ts";

describe("Business OS validation schemas", () => {
  it("allows optional mobile and empty roles on central person creation", () => {
    const parsed = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Rajesh Sharma",
      mobile: "",
      roles: [],
      associations: [
        {
          workspaceId: "11111111-1111-4111-8111-111111111111",
          roles: ["vendor"],
        },
        {
          workspaceId: "22222222-2222-4222-8222-222222222222",
          roles: ["contractor"],
        },
      ],
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.mobile, null);
      assert.deepEqual(parsed.data.roles, []);
      assert.equal(parsed.data.countryCode, "+91");
      assert.equal(parsed.data.associations?.length, 2);
      assert.equal(parsed.data.confirmDifferentPerson, false);
    }

    const confirmed = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Rajesh Sharma Jr",
      mobile: "9876543210",
      roles: [],
      confirmDifferentPerson: true,
    });
    assert.equal(confirmed.success, true);
    if (confirmed.success) {
      assert.equal(confirmed.data.confirmDifferentPerson, true);
    }
  });

  it("validates 15-character GSTIN when provided", () => {
    const bad = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Sharma Traders",
      gstin: "INVALID",
      roles: [],
    });
    assert.equal(bad.success, false);

    const good = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Sharma Traders",
      gstin: "08aabcs1429b1z1",
      roles: [],
    });
    assert.equal(good.success, true);
    if (good.success) {
      assert.equal(good.data.gstin, "08AABCS1429B1Z1");
    }
  });

  it("normalizes Indian mobile numbers consistently for duplicate detection", () => {
    assert.equal(normalizeMobileNumber("+91 98765 43210"), "9876543210");
    assert.equal(normalizeMobileNumber("09876543210"), "9876543210");
    assert.equal(normalizeMobileNumber("98765-43210"), "9876543210");
    assert.equal(normalizeMobileNumber(""), null);
  });

  it("validates UPI create and update schemas", () => {
    const createOk = upiAccountSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      upiId: "rajesh@okicici",
      displayName: "Rajesh Hardware",
      label: "Primary",
      isDefault: true,
    });
    assert.equal(createOk.success, true);

    const updateOk = upiAccountUpdateSchema.safeParse({
      upiAccountId: "33333333-3333-4333-8333-333333333333",
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      upiId: "rajesh@okicici",
      isDefault: false,
      isActive: false,
    });
    assert.equal(updateOk.success, true);
  });

  it("validates positive transaction amounts and avoids float drift via toPaise", () => {
    const zero = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      direction: "out",
      amount: 0,
      transactionDate: "2026-11-27",
      purpose: "Cement",
    });
    assert.equal(zero.success, false);

    assert.equal(toPaise("100.10") + toPaise("200.20"), toPaise("300.30"));
  });
});

