import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeRolesAndTags,
  formatZodError,
  normalizeMobileNumber,
  parseCustomCategoriesFromSettings,
  personCreateSchema,
  ROLE_FRIEND_FALLBACK_TAG,
  ROLE_NONE_FALLBACK_TAG,
  transactionCreateSchema,
  upiAccountSchema,
  upiAccountUpdateSchema,
  workspaceCategoryArchiveSchema,
  workspaceCategoryCreateSchema,
  workspaceCategoryDeleteSchema,
  workspaceCategoryUpdateSchema,
} from "./business-schemas.ts";
import { toPaise } from "../finance/financial-rules.ts";
import {
  buildUpiPaymentUri,
  selectPreferredUpiAccount,
} from "../finance/upi.ts";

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

  it("validates UPI create and update schemas with optional beneficiary name and QR document link", () => {
    const createOk = upiAccountSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      upiId: "rajesh@okicici",
      displayName: "Rajesh Hardware",
      label: "Primary",
      isDefault: true,
      qrDocumentId: "44444444-4444-4444-8444-444444444444",
    });
    assert.equal(createOk.success, true);

    const updateOk = upiAccountUpdateSchema.safeParse({
      upiAccountId: "33333333-3333-4333-8333-333333333333",
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      upiId: "rajesh@okicici",
      isDefault: false,
      isActive: false,
      qrDocumentId: "",
    });
    assert.equal(updateOk.success, true);
  });

  it("records Money In, Money Out, and Cash transactions cleanly without any UPI requirement", () => {
    const moneyInNoUpi = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      direction: "in",
      amount: 5000,
      transactionDate: "2026-11-27",
      purpose: "Payment received without UPI",
      paymentMethod: "bank_transfer",
    });
    assert.equal(moneyInNoUpi.success, true);

    const cashOutNoUpi = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      personId: "22222222-2222-4222-8222-222222222222",
      direction: "out",
      amount: 10000,
      transactionDate: "2026-11-27",
      purpose: "Cash settlement",
      paymentMethod: "cash",
    });
    assert.equal(cashOutNoUpi.success, true);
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

  it("accepts null/empty optional transaction fields cleanly without generic Invalid input errors", () => {
    const parsed = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      direction: "in",
      amount: 1500,
      transactionDate: "2026-11-27",
      purpose: "Loan repayment from friend",
      category: "Personal Income",
      paymentMethod: "upi",
      referenceNumber: "",
      status: "recorded",
      notes: null,
      personId: null,
      newPersonName: null,
      newPersonMobile: null,
      newPersonRole: "friend",
      projectId: null,
      obligationId: null,
    });
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.notes, null);
      assert.equal(parsed.data.personId, null);
      assert.equal(parsed.data.newPersonRole, "friend");
    }

    const badAmount = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      direction: "out",
      amount: "abc",
      transactionDate: "2026-11-27",
      purpose: "Test",
    });
    assert.equal(badAmount.success, false);
    if (!badAmount.success) {
      assert.equal(/invalid input/i.test(formatZodError(badAmount.error)), false);
    }
  });

  it("supports zero roles, single role, multiple roles, and pre-008 fallback role tags", () => {
    const noRolesNoPhone = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Meera Nair",
      roles: [],
    });
    assert.equal(noRolesNoPhone.success, true);
    if (noRolesNoPhone.success) {
      assert.deepEqual(noRolesNoPhone.data.roles, []);
      assert.equal(noRolesNoPhone.data.mobile, null);
    }

    const oneRolePersonal = personCreateSchema.safeParse({
      workspaceId: "33333333-3333-4333-8333-333333333333",
      fullName: "Arjun Verma",
      mobile: "9876543210",
      roles: ["friend"],
    });
    assert.equal(oneRolePersonal.success, true);

    const multiRoles = personCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      fullName: "Kiran Traders",
      roles: ["vendor", "supplier", "contractor"],
    });
    assert.equal(multiRoles.success, true);
    if (multiRoles.success) {
      assert.deepEqual(multiRoles.data.roles, [
        "vendor",
        "supplier",
        "contractor",
      ]);
    }

    const decodedZero = decodeRolesAndTags(
      ["other"],
      [ROLE_NONE_FALLBACK_TAG, "vip"],
    );
    assert.deepEqual(decodedZero.roles, []);
    assert.deepEqual(decodedZero.tags, ["vip"]);

    const decodedExplicitOther = decodeRolesAndTags(["other"], ["vip"]);
    assert.deepEqual(decodedExplicitOther.roles, ["other"]);

    const decodedFriend = decodeRolesAndTags(
      ["other"],
      [ROLE_FRIEND_FALLBACK_TAG, "college"],
    );
    assert.deepEqual(decodedFriend.roles, ["friend"]);
    assert.deepEqual(decodedFriend.tags, ["college"]);

    const inlineNoRoleTx = transactionCreateSchema.safeParse({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      direction: "out",
      amount: 500,
      transactionDate: "2026-11-27",
      purpose: "Courier",
      newPersonName: "Local Courier",
      newPersonRole: "",
    });
    assert.equal(inlineNoRoleTx.success, true);
    if (inlineNoRoleTx.success) {
      assert.equal(inlineNoRoleTx.data.newPersonRole, null);
    }
  });

  it("builds valid upi://pay URIs and selects preferred active UPI account", () => {
    const uri = buildUpiPaymentUri({
      upiId: "arjun@okhdfcbank",
      payeeName: "Arjun Verma",
      amount: 2500.5,
      note: "Site material reimbursement",
    });
    assert.ok(uri?.startsWith("upi://pay?"));
    assert.ok(uri?.includes("pa=arjun%40okhdfcbank"));
    assert.ok(uri?.includes("am=2500.50"));
    assert.ok(uri?.includes("cu=INR"));

    assert.equal(
      buildUpiPaymentUri({ upiId: "invalid-without-at", amount: 100 }),
      null,
    );

    const chosen = selectPreferredUpiAccount(
      [
        {
          id: "u1",
          workspaceId: "ws-b",
          personId: "p1",
          upiId: "inactive@upi",
          displayName: null,
          label: null,
          isActive: false,
          isDefault: true,
          qrDocumentId: null,
          createdAt: "2026-11-27T00:00:00Z",
        },
        {
          id: "u2",
          workspaceId: "ws-a",
          personId: "p1",
          upiId: "primary@okicici",
          displayName: null,
          label: "Work",
          isActive: true,
          isDefault: true,
          qrDocumentId: null,
          createdAt: "2026-11-27T00:00:00Z",
        },
      ],
      "ws-a",
    );
    assert.equal(chosen?.upiId, "primary@okicici");
  });

  it("validates and parses workspace-isolated custom Money In/Out categories", () => {
    assert.equal(
      workspaceCategoryCreateSchema.safeParse({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        direction: "in",
        name: "Friend Repayment",
      }).success,
      true,
    );
    assert.equal(
      workspaceCategoryUpdateSchema.safeParse({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        categoryId: "cat-1",
        name: "Updated Category",
      }).success,
      true,
    );
    assert.equal(
      workspaceCategoryArchiveSchema.safeParse({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        categoryId: "cat-1",
        archived: true,
      }).success,
      true,
    );
    assert.equal(
      workspaceCategoryDeleteSchema.safeParse({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        categoryId: "cat-1",
      }).success,
      true,
    );

    const parsed = parseCustomCategoriesFromSettings("ws-personal", {
      transactionCategories: [
        {
          id: "c1",
          name: "Family Support",
          direction: "out",
          archived: false,
          createdAt: "2026-11-27T00:00:00Z",
        },
        { bad: true },
      ],
    });
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].workspaceId, "ws-personal");
    assert.equal(parsed[0].name, "Family Support");
  });
});

