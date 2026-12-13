import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("Bearer auth takes precedence over stale cookies in action.ts and server.ts", () => {
  const actionSrc = fs.readFileSync(
    path.join(process.cwd(), "src/lib/supabase/action.ts"),
    "utf8",
  );
  const serverSrc = fs.readFileSync(
    path.join(process.cwd(), "src/lib/supabase/server.ts"),
    "utf8",
  );

  assert.match(actionSrc, /if\s*\(bearerMatch\?\.\[1\]\)/);
  assert.doesNotMatch(
    actionSrc,
    /bearerMatch\?\.\[1\]\s*&&\s*cookieStore\.getAll\(\)\.length\s*===\s*0/,
  );
  assert.match(serverSrc, /if\s*\(bearerMatch\?\.\[1\]\)/);
  assert.match(serverSrc, /Authorization:\s*`Bearer \$\{bearerMatch\[1\]\.trim\(\)\}`/);
});

test("proxy.ts applies Android CORS headers on OPTIONS preflight, fast-path, post-refresh, and 401 API responses", () => {
  const proxySrc = fs.readFileSync(
    path.join(process.cwd(), "src/proxy.ts"),
    "utf8",
  );

  assert.match(proxySrc, /"https:\/\/localhost"/);
  assert.match(
    proxySrc,
    /if\s*\(pathname\.startsWith\("\/api\/"\)\s*&&\s*request\.method\s*===\s*"OPTIONS"\)/,
  );
  assert.match(proxySrc, /new NextResponse\(null,\s*\{\s*status:\s*204\s*\}\)/);
  assert.match(proxySrc, /"Access-Control-Allow-Headers",\s*"Authorization, Content-Type"/);
  assert.match(proxySrc, /"Vary",\s*"Origin"/);
  // Both fast-path and post-refresh API responses must apply mobile CORS headers
  const corsCalls = proxySrc.match(/applyMobileCorsHeaders\(/g) ?? [];
  assert.ok(corsCalls.length >= 7, `Expected >=7 applyMobileCorsHeaders calls, got ${corsCalls.length}`);
});

test("scan-jobs route enforces auth, multipart validation, storage rollback on queue failure, and HTTP 202 with worker trigger", () => {
  const routeSrc = fs.readFileSync(
    path.join(process.cwd(), "src/app/api/money/scan-jobs/route.ts"),
    "utf8",
  );

  assert.match(routeSrc, /if\s*\(authError\s*\|\|\s*!user\)/);
  assert.match(routeSrc, /status:\s*401/);
  assert.match(routeSrc, /formData\s*=\s*await\s*request\.formData\(\)/);
  assert.match(routeSrc, /if\s*\(!putRes\.ok\)/);
  assert.match(routeSrc, /insertDocumentMetadataWithStorageRollback/);
  assert.match(routeSrc, /if\s*\(jobErr\s*\|\|\s*!jobRow\)/);
  assert.match(routeSrc, /deleteStorageObject\(supabase,\s*putRes\.provider,\s*objectKey\)/);
  assert.match(routeSrc, /after\(async\s*\(\)\s*=>\s*\{\s*await\s*drainPaymentScanQueue/);
  assert.match(routeSrc, /status:\s*202/);
});

test("quick-capture-ai-payment uses FormData without manual multipart Content-Type and handles network interruption/timeout for retry", () => {
  const compSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/quick-capture/quick-capture-ai-payment.tsx"),
    "utf8",
  );

  assert.doesNotMatch(compSrc, /multipart\/form-data/);
  assert.match(compSrc, /const fd = new FormData\(\)/);
  assert.match(compSrc, /xhr\.onerror/);
  assert.match(compSrc, /xhr\.ontimeout/);
  assert.match(compSrc, /Upload was interrupted before the background job could be queued/);
});

test("DialogContent prevents horizontal clipping and renders above MobileBottomNav", () => {
  const dialogSrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/ui/dialog.tsx"),
    "utf8",
  );
  assert.match(dialogSrc, /z-\[60\]/);
  assert.match(dialogSrc, /z-\[61\]/);
  assert.match(dialogSrc, /overflow-x-hidden/);
  assert.match(dialogSrc, /100vw-24px/);
});

test("ScanJobsHistory Refresh shows loading/error states and Open in Money closes modal via onNavigate", () => {
  const historySrc = fs.readFileSync(
    path.join(process.cwd(), "src/components/money/scan-jobs-history.tsx"),
    "utf8",
  );
  assert.match(historySrc, /setRefreshing\(true\)/);
  assert.match(historySrc, /setFetchError/);
  assert.match(historySrc, /onClick=\{\(\) => onNavigate\?\.\(\)\}/);
  assert.match(historySrc, /href=\{`\/money\/\$\{job\.transactionId\}`\}/);
});

test("Mobile business-actions shim returns status success/error contract and main.tsx wires detail views", () => {
  const actionsSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/shims/actions/business-actions.ts"),
    "utf8",
  );
  const mainSrc = fs.readFileSync(
    path.join(process.cwd(), "src/mobile/main.tsx"),
    "utf8",
  );
  assert.match(actionsSrc, /status:\s*"success"/);
  assert.match(actionsSrc, /status:\s*"error"/);
  assert.match(mainSrc, /TransactionDetailView/);
  assert.match(mainSrc, /LeadDetailView/);
  assert.match(mainSrc, /PersonDetailView/);
  assert.match(mainSrc, /PropertyDetailView/);
});
