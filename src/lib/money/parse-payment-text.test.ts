import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  buildPaymentTextPrompt,
  formatParsedPaymentSummaryWarnings,
  parseGeminiJsonText,
  paymentTextExtractionSchema,
  resolvePersonCandidates,
  resolvePurposeMatch,
  resolveWorkspaceCandidates,
  sanitizeExtractedPaymentFields,
} from "./parse-payment-text.ts";
import {
  extractNormalizedPhoneSet,
  matchContactByPhone,
  matchPhoneContactToBizFlowPeople,
  mergeUnifiedContacts,
  normalizePhoneDigits10,
  normalizePhoneKey,
  sanitizePickedContactName,
} from "./contact-matcher.ts";
import {
  DEFAULT_PAYMENT_PURPOSES,
  listCustomPurposesForWorkspace,
  resolveAndSaveCustomPurpose,
} from "../finance/custom-purposes.ts";
import { prepareSelectableWorkspaces } from "../workspace/workspace-list-utils.ts";
import type { Workspace } from "../../types/workspace.ts";

const WORKSPACES: Workspace[] = [
  {
    id: "ws-all",
    name: "All Companies",
    shortLabel: "ALL",
    kind: "consolidated",
    industryOrSubtitle: "Consolidated",
    accentHex: "#4f46e5",
    currency: "INR",
  },
  {
    id: "ws-personal",
    name: "Personal",
    shortLabel: "PE",
    kind: "personal",
    industryOrSubtitle: "Personal",
    accentHex: "#0f766e",
    currency: "INR",
  },
  {
    id: "ws-qa",
    name: "Quick axis",
    shortLabel: "QA",
    kind: "company",
    industryOrSubtitle: "Company",
    accentHex: "#4f46e5",
    currency: "INR",
  },
  {
    id: "ws-oct",
    name: "Octavium Core",
    shortLabel: "OC",
    kind: "company",
    industryOrSubtitle: "Company",
    accentHex: "#4f46e5",
    currency: "INR",
  },
  {
    id: "ws-qa-mkt",
    name: "Quick axis Marketing",
    shortLabel: "QM",
    kind: "company",
    industryOrSubtitle: "Company",
    accentHex: "#4f46e5",
    currency: "INR",
  },
];

const PEOPLE = [
  { id: "p-1", fullName: "Dev Joshi", mobile: "+91 98765 43210" },
  { id: "p-2", fullName: "Rahul Sharma", mobile: "9123456789" },
  { id: "p-3", fullName: "Rahul Verma", mobile: "9988776655" },
];

describe("AI Smart Payment Text Extraction & Paytm Contact Matcher", () => {
  it("validates parsed extraction schema safely without inventing missing fields", () => {
    const valid = paymentTextExtractionSchema.parse({
      amount: 5000,
      direction: "out",
      personName: "Dev Joshi",
      workspaceName: "Quick axis",
      purpose: "Food",
      paymentMethod: "cash",
      date: null,
      time: null,
      referenceNumber: null,
      notes: null,
    });
    assert.equal(valid.amount, 5000);
    assert.equal(valid.direction, "out");
    assert.equal(valid.paymentMethod, "cash");

    const missing = paymentTextExtractionSchema.parse({
      amount: -10,
      direction: null,
      personName: null,
      workspaceName: null,
      purpose: null,
      paymentMethod: null,
      date: "bad-date",
      time: "99:99",
      referenceNumber: null,
      notes: null,
    });
    assert.equal(missing.amount, null);
    assert.equal(missing.direction, null);
    assert.equal(missing.date, null);
    assert.equal(missing.time, null);
  });

  it("resolves exact, ambiguous, and missing workspaces and people cleanly", () => {
    const wsExact = resolveWorkspaceCandidates("Quick axis", WORKSPACES);
    assert.equal(wsExact.matchedWorkspaceId, "ws-qa");
    assert.equal(wsExact.ambiguousWorkspaces.length, 0);

    const wsGeneral = resolveWorkspaceCandidates("General", WORKSPACES);
    assert.equal(wsGeneral.matchedWorkspaceId, "ws-personal");

    const wsAmbiguous = resolveWorkspaceCandidates("Quick", WORKSPACES);
    assert.equal(wsAmbiguous.matchedWorkspaceId, null);
    assert.equal(wsAmbiguous.ambiguousWorkspaces.length, 2);

    const pExact = resolvePersonCandidates("Dev Joshi", PEOPLE);
    assert.equal(pExact.matchedPersonId, "p-1");

    const pAmbiguous = resolvePersonCandidates("Rahul", PEOPLE);
    assert.equal(pAmbiguous.matchedPersonId, null);
    assert.equal(pAmbiguous.ambiguousPeople.length, 2);

    const pNone = resolvePersonCandidates("Electrician", PEOPLE);
    assert.equal(pNone.matchedPersonId, null);
    assert.equal(pNone.ambiguousPeople.length, 0);

    assert.equal(resolvePurposeMatch("food", ["Labour", "Food"]), "Food");
    assert.equal(resolvePurposeMatch("Website", ["Labour", "Food"]), "Website");

    const warnings = formatParsedPaymentSummaryWarnings(
      {
        amount: null,
        direction: null,
        personName: "Rahul",
        workspaceName: "Quick",
        purpose: null,
        paymentMethod: null,
        date: null,
        time: null,
        referenceNumber: null,
        notes: null,
      },
      pAmbiguous,
      wsAmbiguous,
    );
    assert.equal(warnings.length, 4);
  });

  it("handles mocked Gemini multilingual responses, markdown fences, and company-vs-person disambiguation", () => {
    // 1. Markdown-fenced JSON from Gemini
    const fenced = '```json\n{"amount":5000,"direction":"out","personName":"Dev Joshi","workspaceName":"Quick Axis","purpose":"Food","paymentMethod":"cash","date":null,"time":null,"referenceNumber":null,"notes":null}\n```';
    const parsed1 = paymentTextExtractionSchema.parse(parseGeminiJsonText(fenced));
    const sanitized1 = sanitizeExtractedPaymentFields(parsed1, WORKSPACES);
    assert.equal(sanitized1.amount, 5000);
    assert.equal(sanitized1.direction, "out");
    assert.equal(sanitized1.personName, "Dev Joshi");
    assert.equal(sanitized1.workspaceName, "Quick Axis");
    assert.equal(sanitized1.purpose, "Food");
    assert.equal(sanitized1.paymentMethod, "cash");

    // 2. Money In Hinglish: "Aita se 25000 UPI mila business income"
    const aitaRaw = parseGeminiJsonText(
      '{"amount":25000,"direction":"in","personName":"Aita","workspaceName":null,"purpose":"Business Income","paymentMethod":"upi","date":null,"time":null,"referenceNumber":null,"notes":null}',
    );
    const aita = sanitizeExtractedPaymentFields(
      paymentTextExtractionSchema.parse(aitaRaw),
      WORKSPACES,
    );
    assert.equal(aita.direction, "in");
    assert.equal(aita.personName, "Aita");
    assert.equal(aita.paymentMethod, "upi");
    assert.equal(aita.purpose, "Business Income");

    // 3. Company name mistakenly placed in personName by AI is moved to workspaceName
    const companyLeak = sanitizeExtractedPaymentFields(
      paymentTextExtractionSchema.parse({
        amount: 15000,
        direction: "in",
        personName: "Quick Axis",
        workspaceName: null,
        purpose: null,
        paymentMethod: "bank",
        date: null,
        time: null,
        referenceNumber: null,
        notes: null,
      }),
      WORKSPACES,
    );
    assert.equal(companyLeak.workspaceName, "Quick axis");
    assert.equal(companyLeak.personName, null);

    // 4. Unknown workspace does not silently select an incorrect workspace
    const unknownWs = resolveWorkspaceCandidates("Unknown Corp", WORKSPACES);
    assert.equal(unknownWs.matchedWorkspaceId, null);
    assert.equal(unknownWs.ambiguousWorkspaces.length, 0);

    // 5. Unknown custom purpose is preserved for editable review
    assert.equal(
      resolvePurposeMatch("Office Supplies", ["Labour", "Food"]),
      "Office Supplies",
    );

    // 6. Invalid JSON throws cleanly
    assert.throws(() => parseGeminiJsonText("not-valid-json"));

    // 7. Prompt includes Hindi/Hinglish/Assamese cues
    const prompt = buildPaymentTextPrompt({
      text: "500 रुपये का cash payment food के लिए",
      todayIso: "2026-12-13",
      workspaceNames: ["Quick Axis"],
      purposeNames: ["Food", "Labour"],
    });
    assert.ok(prompt.includes("diya"));
    assert.ok(prompt.includes("mila"));
    assert.ok(prompt.includes("Quick Axis"));
  });

  it("ensures parse-text API has timeout/retry, client box has AbortController/Retry, and no API key leaks to client", () => {
    const root = process.cwd();
    const routeSrc = fs.readFileSync(
      path.join(root, "src/app/api/money/parse-text/route.ts"),
      "utf8",
    );
    const boxSrc = fs.readFileSync(
      path.join(root, "src/components/money/ai-smart-payment-box.tsx"),
      "utf8",
    );
    const formSrc = fs.readFileSync(
      path.join(root, "src/components/money/new-payment-form.tsx"),
      "utf8",
    );

    assert.ok(routeSrc.includes("AbortController"));
    assert.ok(routeSrc.includes("parseGeminiJsonText"));
    assert.ok(routeSrc.includes("504"));
    assert.ok(routeSrc.includes("GEMINI_RATE_LIMIT"));
    assert.ok(routeSrc.includes("logParseTextEvent"));
    assert.ok(boxSrc.includes("AbortController"));
    assert.ok(boxSrc.includes("Retry"));
    assert.ok(boxSrc.includes("HTTP 404"));
    assert.ok(boxSrc.includes("Gemini rate limit reached"));
    assert.equal(boxSrc.includes("GEMINI_API_KEY"), false);
    assert.equal(formSrc.includes("GEMINI_API_KEY"), false);
    assert.ok(formSrc.includes("sanitizeExtractedPaymentFields"));
    assert.ok(formSrc.includes("setSelectedContactName(extracted.personName)"));

    const bridgeSrc = fs.readFileSync(
      path.join(root, "src/mobile/api-bridge.ts"),
      "utf8",
    );
    assert.ok(bridgeSrc.includes("refreshSession"));
  });

  it("verifies direction, amount, contact, purpose, paymentMethod, and workspace for all 5 target phrases", () => {
    const cases = [
      {
        label: "5000 payment mila from Ashok Neog for app development",
        raw: {
          amount: 5000,
          direction: "in",
          personName: "Ashok Neog",
          workspaceName: null,
          purpose: "App Development",
          paymentMethod: null,
          date: null,
          time: null,
          referenceNumber: null,
          notes: null,
        },
        expect: {
          direction: "in",
          amount: 5000,
          personName: "Ashok Neog",
          purpose: "App Development",
          paymentMethod: null,
          workspaceName: null,
        },
      },
      {
        label: "25000 UPI received from Aita for business income",
        raw: {
          amount: 25000,
          direction: "in",
          personName: "Aita",
          workspaceName: null,
          purpose: "Business Income",
          paymentMethod: "upi",
          date: null,
          time: null,
          referenceNumber: null,
          notes: null,
        },
        expect: {
          direction: "in",
          amount: 25000,
          personName: "Aita",
          purpose: "Business Income",
          paymentMethod: "upi",
          workspaceName: null,
        },
      },
      {
        label: "Dev Joshi ko 500 cash diya for labour",
        raw: {
          amount: 500,
          direction: "out",
          personName: "Dev Joshi",
          workspaceName: null,
          purpose: "Labour",
          paymentMethod: "cash",
          date: null,
          time: null,
          referenceNumber: null,
          notes: null,
        },
        expect: {
          direction: "out",
          amount: 500,
          personName: "Dev Joshi",
          purpose: "Labour",
          paymentMethod: "cash",
          workspaceName: null,
        },
      },
      {
        label: "₹1200 received from customer via bank transfer",
        raw: {
          amount: 1200,
          direction: "in",
          personName: "Customer",
          workspaceName: null,
          purpose: null,
          paymentMethod: "bank",
          date: null,
          time: null,
          referenceNumber: null,
          notes: null,
        },
        expect: {
          direction: "in",
          amount: 1200,
          personName: "Customer",
          purpose: null,
          paymentMethod: "bank",
          workspaceName: null,
        },
      },
      {
        label: "Quick axis se 5000 payment mila",
        raw: {
          amount: 5000,
          direction: "in",
          personName: "Quick axis",
          workspaceName: null,
          purpose: null,
          paymentMethod: null,
          date: null,
          time: null,
          referenceNumber: null,
          notes: null,
        },
        expect: {
          direction: "in",
          amount: 5000,
          personName: null,
          purpose: null,
          paymentMethod: null,
          workspaceName: "Quick axis",
        },
      },
    ];

    for (const c of cases) {
      const validated = paymentTextExtractionSchema.parse(c.raw);
      const clean = sanitizeExtractedPaymentFields(validated, WORKSPACES);
      assert.equal(clean.direction, c.expect.direction, c.label);
      assert.equal(clean.amount, c.expect.amount, c.label);
      assert.equal(clean.personName, c.expect.personName, c.label);
      assert.equal(clean.purpose, c.expect.purpose, c.label);
      assert.equal(clean.paymentMethod, c.expect.paymentMethod, c.label);
      assert.equal(clean.workspaceName, c.expect.workspaceName, c.label);
    }
  });

  it("matches Android phone contacts to existing BizFlow people without duplicates", () => {
    assert.equal(normalizePhoneDigits10("+91 98765-43210"), "9876543210");
    assert.equal(normalizePhoneDigits10("919876543210"), "9876543210");
    assert.equal(normalizePhoneDigits10("09123456789"), "9123456789");
    assert.equal(normalizePhoneDigits10("12345"), "");
    assert.deepEqual(
      extractNormalizedPhoneSet("+91 98765-43210, 09123456789"),
      ["+919876543210", "+919123456789"],
    );

    const byPhone = matchPhoneContactToBizFlowPeople(
      "Dev Office",
      "9876543210",
      PEOPLE,
    );
    assert.equal(byPhone.kind, "exact");
    assert.equal(byPhone.matches[0]?.id, "p-1");

    const byExtraPhone = matchPhoneContactToBizFlowPeople(
      "",
      "",
      PEOPLE,
      ["+91 91234 56789"],
    );
    assert.equal(byExtraPhone.kind, "exact");
    assert.equal(byExtraPhone.matches[0]?.id, "p-2");

    const missingNameNoPhone = matchPhoneContactToBizFlowPeople(
      "   ",
      "",
      PEOPLE,
    );
    assert.equal(missingNameNoPhone.kind, "none");

    const byAmbiguousName = matchPhoneContactToBizFlowPeople(
      "Rahul",
      "",
      PEOPLE,
    );
    assert.equal(byAmbiguousName.kind, "ambiguous");
    assert.equal(byAmbiguousName.matches.length, 2);

    const noMatch = matchPhoneContactToBizFlowPeople(
      "New Plumber",
      "8888877777",
      PEOPLE,
    );
    assert.equal(noMatch.kind, "none");
  });

  it("deduplicates identical workspace IDs and preserves distinct workspace IDs sharing the same name", () => {
    const dupIdList: Workspace[] = [
      ...WORKSPACES,
      { ...WORKSPACES[1]! }, // duplicate ws-personal ID
      {
        id: "ws-personal-2",
        name: "Personal",
        shortLabel: "PE",
        kind: "personal",
        industryOrSubtitle: "Personal",
        accentHex: "#0f766e",
        currency: "INR",
      },
    ];
    const prepared = prepareSelectableWorkspaces(dupIdList);
    const personalItems = prepared.filter(
      (i) => i.workspace.kind === "personal",
    );
    // ws-personal (deduped) + ws-personal-2 (distinct ID preserved)
    assert.equal(personalItems.length, 2);
    assert.notEqual(
      personalItems[0]?.displayName,
      personalItems[1]?.displayName,
    );
  });

  it("ensures PaytmContactSheet uses BizFlowBottomSheet portal layout, fixed header/scroll, and visualViewport keyboard handling", () => {
    const root = process.cwd();
    const sheetSrc = fs.readFileSync(
      path.join(root, "src/components/money/paytm-contact-sheet.tsx"),
      "utf8",
    );
    const baseSheetSrc = fs.readFileSync(
      path.join(root, "src/components/ui/bizflow-bottom-sheet.tsx"),
      "utf8",
    );
    assert.equal(sheetSrc.includes("<BizFlowBottomSheet"), true);
    assert.equal(sheetSrc.includes('scrollContainerDataAttr="data-contact-sheet-scroll"'), true);
    assert.equal(baseSheetSrc.includes("createPortal("), true);
    assert.equal(baseSheetSrc.includes("visualViewport"), true);
    assert.equal(baseSheetSrc.includes("acquireBodyScrollLock"), true);
  });

  it("ensures Manual Payment form has no autoFocus, no SpeakToFill, and includes PaytmContactSheet + AiSmartPaymentBox", () => {
    const root = process.cwd();
    const formSrc = fs.readFileSync(
      path.join(root, "src/components/money/new-payment-form.tsx"),
      "utf8",
    );
    assert.equal(/\bautoFocus\s*[=}/>]/.test(formSrc), false);
    assert.equal(formSrc.includes("SpeakToFillButton"), false);
    assert.equal(formSrc.includes("<PaytmContactSheet"), true);
    assert.equal(formSrc.includes("<AiSmartPaymentBox"), true);

    const manifestSrc = fs.readFileSync(
      path.join(root, "android/app/src/main/AndroidManifest.xml"),
      "utf8",
    );
    assert.equal(manifestSrc.includes("android.permission.READ_CONTACTS"), true);
  });

  it("preserves non-Indian international country codes and avoids partial-number false matches", () => {
    assert.equal(normalizePhoneKey("+91 98765-43210"), "+919876543210");
    assert.equal(normalizePhoneKey("09876543210"), "+919876543210");
    assert.equal(normalizePhoneKey("(98765) 43210"), "+919876543210");
    assert.equal(normalizePhoneKey("+1 (415) 555-1234"), "+14155551234");
    assert.equal(normalizePhoneKey("+44 7911 123456"), "+447911123456");
    assert.equal(normalizePhoneKey("98765"), "");

    const usMatch = matchContactByPhone("+14155551234", [
      { id: "p-in", fullName: "Indian Contact", mobile: "4155551234" },
    ]);
    assert.equal(usMatch.kind, "none");

    const partialMatch = matchContactByPhone("98765", [
      { id: "p-1", fullName: "Rahul", mobile: "9876543210" },
    ]);
    assert.equal(partialMatch.kind, "none");
  });

  it("merges BizFlow People and local contacts alphabetically, deduplicates numbers, and avoids ambiguous auto-linking", () => {
    const merged = mergeUnifiedContacts({
      bizFlowPeople: [
        { id: "b1", fullName: "Zaid Khan", mobile: "+91 98765 00001" },
        { id: "b2", fullName: "Shared A", mobile: "9999988888" },
        { id: "b3", fullName: "Shared B", mobile: "+91 99999-88888" },
      ],
      localContacts: [
        { id: "c1", name: "Zaid Phone", phone: "9876500001" }, // deduped with b1
        { id: "c2", name: "Amit Verma", phone: "9811122233" },
        { id: "c3", name: "Amit Verma", phone: "9811122244" }, // second phone preserved
        { id: "c4", name: "", phone: "9700011122" }, // missing display name
        { id: "c5", name: "Shared Local", phone: "09999988888" }, // deduped with b2/b3
      ],
    });

    // Zaid Phone and Shared Local deduplicated; Amit Verma has 2 numbers; unnamed contact placed at end
    assert.equal(merged.find((c) => c.name === "Zaid Phone"), undefined);
    assert.equal(merged.filter((c) => c.name === "Amit Verma").length, 2);
    assert.equal(merged[0]?.name, "Amit Verma");
    const unnamed = merged.find((c) => c.phone === "9700011122");
    assert.ok(unnamed);
    assert.equal(unnamed.matchedPersonId, null);

    // Ambiguous phone match never picks arbitrarily
    const amb = matchContactByPhone("9999988888", [
      { id: "b2", fullName: "Shared A", mobile: "9999988888" },
      { id: "b3", fullName: "Shared B", mobile: "+91 99999-88888" },
    ]);
    assert.equal(amb.kind, "ambiguous");
  });

  it("uses direct native ACTION_PICK with single-flight guard and contact sanitization", () => {
    const root = process.cwd();
    const sheetSrc = fs.readFileSync(
      path.join(root, "src/components/money/paytm-contact-sheet.tsx"),
      "utf8",
    );
    const formSrc = fs.readFileSync(
      path.join(root, "src/components/money/new-payment-form.tsx"),
      "utf8",
    );
    const javaSrc = fs.readFileSync(
      path.join(
        root,
        "android/app/src/main/java/com/quickaxis/bizflow/NativePermissionsPlugin.java",
      ),
      "utf8",
    );
    const permsSrc = fs.readFileSync(
      path.join(root, "src/lib/mobile/permissions.ts"),
      "utf8",
    );

    assert.equal(sheetSrc.includes("Pick Another Phone Contact"), false);
    assert.equal(sheetSrc.includes("getLocalAndroidContacts"), false);
    assert.equal(sheetSrc.includes("Add New Person"), true);
    assert.equal(formSrc.includes("pickSingleAndroidContact"), true);
    assert.equal(formSrc.includes("Add Custom Purpose"), true);
    assert.equal(formSrc.includes("Enter your custom purpose..."), true);
    assert.equal(javaSrc.includes("contactPickerInFlight"), true);
    assert.equal(javaSrc.includes("sanitizeContactDisplayName"), true);
    assert.equal(permsSrc.includes("activeContactPickPromise"), true);

    assert.equal(sanitizePickedContactName("."), "");
    assert.equal(sanitizePickedContactName("..."), "");
    assert.equal(sanitizePickedContactName("🔒 required"), "");
    assert.equal(sanitizePickedContactName("Permission required"), "");
    assert.equal(sanitizePickedContactName("  Rahul   Sharma  "), "Rahul Sharma");
  });

  it("creates, persists, deduplicates, and validates custom purposes including multilingual labels", () => {
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };

    try {
      // Reject empty/whitespace
      const emptyRes = resolveAndSaveCustomPurpose("ws-1", "   ");
      assert.equal(emptyRes.selectedLabel, "");
      assert.equal(emptyRes.created, false);

      // Reject duplicate of default purpose (case-insensitive)
      const dupDefault = resolveAndSaveCustomPurpose("ws-1", "  food ");
      assert.equal(dupDefault.selectedLabel, "Food");
      assert.equal(dupDefault.created, false);
      assert.equal(listCustomPurposesForWorkspace("ws-1").length, 0);

      // Create valid custom purpose & multilingual purpose
      const created1 = resolveAndSaveCustomPurpose("ws-1", "  Diesel   Generator ");
      assert.equal(created1.selectedLabel, "Diesel Generator");
      assert.equal(created1.created, true);

      const created2 = resolveAndSaveCustomPurpose("ws-1", "किराया भुगतान");
      assert.equal(created2.selectedLabel, "किराया भुगतान");
      assert.equal(created2.created, true);

      // Case-insensitive duplicate prevention for custom purpose
      const dupCustom = resolveAndSaveCustomPurpose("ws-1", "diesel generator");
      assert.equal(dupCustom.selectedLabel, "Diesel Generator");
      assert.equal(dupCustom.created, false);
      assert.equal(listCustomPurposesForWorkspace("ws-1").length, 2);

      // Workspace-specific isolation
      assert.equal(listCustomPurposesForWorkspace("ws-2").length, 0);
      const ws2 = resolveAndSaveCustomPurpose("ws-2", "Office Tea");
      assert.equal(ws2.selectedLabel, "Office Tea");
      assert.equal(listCustomPurposesForWorkspace("ws-2").length, 1);
      assert.equal(listCustomPurposesForWorkspace("ws-1").length, 2);

      // Preserves defaults
      assert.deepEqual([...DEFAULT_PAYMENT_PURPOSES], [
        "Labour",
        "Food",
        "Travel",
        "Rent",
        "Utilities",
        "Other",
      ]);

      // Storage failure surfaces explicit error
      (globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        },
      };
      const failed = resolveAndSaveCustomPurpose("ws-1", "Emergency Fuel");
      assert.equal(failed.created, false);
      assert.ok(failed.error);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});
