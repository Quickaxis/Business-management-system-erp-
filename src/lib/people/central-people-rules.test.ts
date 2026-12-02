import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  filterCentralPeopleForScope,
  resolveScopedPersonView,
  validatePersonInsertContext,
} from "./central-people-rules.ts";
import type {
  PersonRecord,
  PersonUpiRecord,
  PersonWorkspaceAssociation,
  TransactionRecord,
  Workspace,
} from "../../types/workspace.ts";

const WS_A = "aaaa1111-1111-4111-8111-111111111111";
const WS_B = "bbbb2222-2222-4222-8222-222222222222";
const WS_PERSONAL = "pppp3333-3333-4333-8333-333333333333";

const WORKSPACES: Workspace[] = [
  {
    id: WS_A,
    name: "Company A",
    shortLabel: "Company A",
    kind: "company",
    industryOrSubtitle: "Trading",
    accentHex: "#0f172a",
    currency: "INR",
  },
  {
    id: WS_B,
    name: "Company B",
    shortLabel: "Company B",
    kind: "company",
    industryOrSubtitle: "Real Estate",
    accentHex: "#0f172a",
    currency: "INR",
  },
  {
    id: WS_PERSONAL,
    name: "Personal",
    shortLabel: "Personal",
    kind: "personal",
    industryOrSubtitle: "Private",
    accentHex: "#1d4ed8",
    currency: "INR",
  },
];

const PERSON_ID = "99999999-1111-4111-8111-111111111111";

const LINKS: PersonWorkspaceAssociation[] = [
  {
    personId: PERSON_ID,
    workspaceId: WS_A,
    workspaceName: "Company A",
    workspaceKind: "company",
    roles: ["vendor"],
    companyNotes: "Credit 30d",
    tags: [],
    isActive: true,
    associatedAt: "2026-11-01T00:00:00Z",
  },
  {
    personId: PERSON_ID,
    workspaceId: WS_B,
    workspaceName: "Company B",
    workspaceKind: "company",
    roles: ["contractor"],
    companyNotes: "Site labor",
    tags: [],
    isActive: true,
    associatedAt: "2026-11-05T00:00:00Z",
  },
  {
    personId: PERSON_ID,
    workspaceId: WS_PERSONAL,
    workspaceName: "Personal",
    workspaceKind: "personal",
    roles: ["other"],
    companyNotes: "Family friend",
    tags: [],
    isActive: true,
    associatedAt: "2026-11-10T00:00:00Z",
  },
];

const TXS: TransactionRecord[] = [
  {
    id: "tx-a",
    workspaceId: WS_A,
    workspaceName: "Company A",
    workspaceKind: "company",
    personId: PERSON_ID,
    personName: "Rakesh Sharma",
    projectId: null,
    projectName: null,
    obligationId: null,
    direction: "out",
    amount: 5000,
    currency: "INR",
    transactionDate: "2026-11-12T00:00:00Z",
    purpose: "Steel",
    category: "Materials & Supplies",
    paymentMethod: "upi",
    referenceNumber: null,
    status: "recorded",
    notes: null,
    createdAt: "2026-11-12T00:00:00Z",
  },
  {
    id: "tx-b",
    workspaceId: WS_B,
    workspaceName: "Company B",
    workspaceKind: "company",
    personId: PERSON_ID,
    personName: "Rakesh Sharma",
    projectId: null,
    projectName: null,
    obligationId: null,
    direction: "in",
    amount: 12000,
    currency: "INR",
    transactionDate: "2026-11-15T00:00:00Z",
    purpose: "Refund",
    category: "Refund Received",
    paymentMethod: "bank_transfer",
    referenceNumber: null,
    status: "recorded",
    notes: null,
    createdAt: "2026-11-15T00:00:00Z",
  },
  {
    id: "tx-p",
    workspaceId: WS_PERSONAL,
    workspaceName: "Personal",
    workspaceKind: "personal",
    personId: PERSON_ID,
    personName: "Rakesh Sharma",
    projectId: null,
    projectName: null,
    obligationId: null,
    direction: "out",
    amount: 99999,
    currency: "INR",
    transactionDate: "2026-11-20T00:00:00Z",
    purpose: "Personal Gift",
    category: "Personal Expense",
    paymentMethod: "cash",
    referenceNumber: null,
    status: "recorded",
    notes: null,
    createdAt: "2026-11-20T00:00:00Z",
  },
];

const UPIS: PersonUpiRecord[] = [
  {
    id: "upi-a",
    workspaceId: WS_A,
    personId: PERSON_ID,
    upiId: "rakesh.companya@okaxis",
    displayName: "Rakesh A",
    label: "Business A",
    isActive: true,
    isDefault: true,
    qrDocumentId: null,
    createdAt: "2026-11-01T00:00:00Z",
  },
  {
    id: "upi-p",
    workspaceId: WS_PERSONAL,
    personId: PERSON_ID,
    upiId: "rakesh.personal@oksbi",
    displayName: "Rakesh Personal",
    label: "Personal",
    isActive: true,
    isDefault: false,
    qrDocumentId: null,
    createdAt: "2026-11-02T00:00:00Z",
  },
];

describe("Central People & Workspace Isolation Scenarios (A-J)", () => {
  it("A & C & F: links one person to Company A & B with distinct roles and excludes Personal from All Companies", () => {
    const view = resolveScopedPersonView({
      person: {
        id: PERSON_ID,
        workspaceId: WS_A,
        fullName: "Rakesh Sharma",
        roles: ["other"],
        notes: null,
        tags: [],
        createdAt: "2026-11-01T00:00:00Z",
      },
      linksSupported: true,
      links: LINKS,
      transactions: TXS,
      upiAccounts: UPIS,
      scopedWorkspaceIds: [WS_A, WS_B],
      workspaces: WORKSPACES,
    });

    assert.equal(view.visible, true);
    assert.equal(view.associations.length, 2);
    assert.deepEqual(view.roles, ["vendor", "contractor"]);
    assert.equal(
      view.transactions.some((t) => t.workspaceId === WS_PERSONAL),
      false,
    );
    assert.equal(view.breakdown.length, 2);
    assert.equal(view.upiAccounts.length, 1);
    assert.equal(view.upiAccounts[0]?.upiId, "rakesh.companya@okaxis");
  });

  it("B: All Companies lists one central person only once without duplicate rows", () => {
    const centralList: PersonRecord[] = [
      {
        id: PERSON_ID,
        workspaceId: WS_A,
        workspaceName: "Company A",
        fullName: "Rakesh Sharma",
        countryCode: "+91",
        mobile: "9876543210",
        alternatePhone: null,
        email: null,
        roles: ["vendor", "contractor"],
        address: null,
        city: null,
        notes: null,
        generalNotes: null,
        businessName: null,
        gstin: null,
        tags: [],
        lastContactedAt: null,
        createdAt: "2026-11-01T00:00:00Z",
        totalReceived: 12000,
        totalPaid: 5000,
        pendingReceived: 0,
        pendingPaid: 0,
        lastTransactionAt: "2026-11-15T00:00:00Z",
        associations: LINKS.slice(0, 2),
      },
    ];

    const visible = filterCentralPeopleForScope(centralList, [WS_A, WS_B]);
    assert.equal(visible.length, 1);
  });

  it("D & E: Company B view exposes Company B transactions and hides Company A & Personal transactions", () => {
    const viewB = resolveScopedPersonView({
      person: {
        id: PERSON_ID,
        workspaceId: WS_A,
        fullName: "Rakesh Sharma",
        roles: ["other"],
        notes: null,
        tags: [],
        createdAt: "2026-11-01T00:00:00Z",
      },
      linksSupported: true,
      links: LINKS,
      transactions: TXS,
      upiAccounts: UPIS,
      scopedWorkspaceIds: [WS_B],
      workspaces: WORKSPACES,
    });

    assert.equal(viewB.visible, true);
    assert.deepEqual(viewB.roles, ["contractor"]);
    assert.equal(viewB.transactions.length, 1);
    assert.equal(viewB.transactions[0]?.id, "tx-b");
    assert.equal(viewB.breakdown[0]?.totalReceived, 12000);
    assert.equal(viewB.breakdown[0]?.totalPaid, 0);
  });

  it("G: legacy same-name people across workspaces keep distinct IDs and records", () => {
    const legacyA: PersonRecord = {
      id: "legacy-a",
      workspaceId: WS_A,
      workspaceName: "Company A",
      fullName: "Rakesh Sharma",
      countryCode: "+91",
      mobile: "9876543210",
      alternatePhone: null,
      email: null,
      roles: ["customer"],
      address: null,
      city: null,
      notes: null,
      generalNotes: null,
      businessName: null,
      gstin: null,
      tags: [],
      lastContactedAt: null,
      createdAt: "2026-10-01T00:00:00Z",
      totalReceived: 1000,
      totalPaid: 0,
      pendingReceived: 0,
      pendingPaid: 0,
      lastTransactionAt: null,
      associations: [
        {
          personId: "legacy-a",
          workspaceId: WS_A,
          workspaceName: "Company A",
          workspaceKind: "company",
          roles: ["customer"],
          companyNotes: null,
          tags: [],
          isActive: true,
          associatedAt: "2026-10-01T00:00:00Z",
        },
      ],
    };
    const legacyB: PersonRecord = {
      ...legacyA,
      id: "legacy-b",
      workspaceId: WS_B,
      workspaceName: "Company B",
      mobile: null,
      associations: [
        {
          personId: "legacy-b",
          workspaceId: WS_B,
          workspaceName: "Company B",
          workspaceKind: "company",
          roles: ["vendor"],
          companyNotes: null,
          tags: [],
          isActive: true,
          associatedAt: "2026-10-02T00:00:00Z",
        },
      ],
    };

    const all = filterCentralPeopleForScope([legacyA, legacyB], [WS_A, WS_B]);
    assert.equal(all.length, 2);
    assert.notEqual(all[0]?.id, all[1]?.id);
  });

  it("H: deactivating an association preserves historical transactions in scoped breakdown", () => {
    const deactivatedLinks = LINKS.map((l) =>
      l.workspaceId === WS_A ? { ...l, isActive: false } : l,
    );

    const viewA = resolveScopedPersonView({
      person: {
        id: PERSON_ID,
        workspaceId: WS_A,
        fullName: "Rakesh Sharma",
        roles: ["other"],
        notes: null,
        tags: [],
        createdAt: "2026-11-01T00:00:00Z",
      },
      linksSupported: true,
      links: deactivatedLinks,
      transactions: TXS,
      upiAccounts: UPIS,
      scopedWorkspaceIds: [WS_A],
      workspaces: WORKSPACES,
    });

    assert.equal(viewA.visible, true);
    assert.equal(viewA.transactions.length, 1);
    assert.equal(viewA.transactions[0]?.amount, 5000);
    assert.deepEqual(viewA.roles, []);
  });

  it("I: validates authenticated insert, rejects incorrect created_by and wrong workspace context, and supports multi-workspace associations", () => {
    const AUTH_UID = "11111111-1111-4111-8111-111111111111";
    const OTHER_UID = "22222222-2222-4222-8222-222222222222";
    const UNAUTHORIZED_WS = "ffff9999-9999-4999-8999-999999999999";

    // 1. Authenticated single-workspace insert succeeds
    const single = validatePersonInsertContext({
      authUserId: AUTH_UID,
      createdBy: AUTH_UID,
      primaryWorkspaceId: WS_A,
      associations: [{ workspaceId: WS_A, roles: ["customer"] }],
      activeMemberWorkspaceIds: [WS_A, WS_B, WS_PERSONAL],
    });
    assert.equal(single.workspaceId, WS_A);
    assert.equal(single.createdBy, AUTH_UID);
    assert.equal(single.associations.length, 1);

    // 2. Incorrect created_by is rejected
    assert.throws(
      () =>
        validatePersonInsertContext({
          authUserId: AUTH_UID,
          createdBy: OTHER_UID,
          primaryWorkspaceId: WS_A,
          associations: [{ workspaceId: WS_A, roles: ["customer"] }],
          activeMemberWorkspaceIds: [WS_A],
        }),
      /Authenticated user mismatch/i,
    );

    // 3. Wrong primary or secondary workspace context is rejected
    assert.throws(
      () =>
        validatePersonInsertContext({
          authUserId: AUTH_UID,
          createdBy: AUTH_UID,
          primaryWorkspaceId: UNAUTHORIZED_WS,
          associations: [{ workspaceId: UNAUTHORIZED_WS, roles: [] }],
          activeMemberWorkspaceIds: [WS_A, WS_B, WS_PERSONAL],
        }),
      /active membership in the selected primary workspace/i,
    );

    assert.throws(
      () =>
        validatePersonInsertContext({
          authUserId: AUTH_UID,
          createdBy: AUTH_UID,
          primaryWorkspaceId: WS_A,
          associations: [
            { workspaceId: WS_A, roles: ["vendor"] },
            { workspaceId: UNAUTHORIZED_WS, roles: ["vendor"] },
          ],
          activeMemberWorkspaceIds: [WS_A, WS_B, WS_PERSONAL],
        }),
      /outside your active workspace memberships/i,
    );

    // 4. Multi-workspace association across Company A, Company B, and Personal deduplicates cleanly
    const multi = validatePersonInsertContext({
      authUserId: AUTH_UID,
      createdBy: AUTH_UID,
      primaryWorkspaceId: WS_A,
      associations: [
        { workspaceId: WS_A, roles: ["vendor"] },
        { workspaceId: WS_B, roles: ["contractor"] },
        { workspaceId: WS_PERSONAL, roles: ["friend"] },
        { workspaceId: WS_B, roles: ["contractor"] },
      ],
      activeMemberWorkspaceIds: [WS_A, WS_B, WS_PERSONAL],
    });
    assert.equal(multi.workspaceId, WS_A);
    assert.deepEqual(
      multi.associations.map((a) => a.workspaceId),
      [WS_A, WS_B, WS_PERSONAL],
    );

    // 5. Verify people.insert() calls in business-actions.ts omit .select() RETURNING
    //    and formatDbError masks raw 42501 RLS errors.
    const actionsSrc = fs.readFileSync(
      path.resolve("src/lib/actions/business-actions.ts"),
      "utf8",
    );
    assert.doesNotMatch(
      actionsSrc,
      /\.from\("people"\)\s*\.insert\([\s\S]{0,600}?\)\s*\.select\(/,
    );
    assert.match(actionsSrc, /error\.code === "42501"/);
    assert.match(actionsSrc, /row-level security/i);
  });
});

