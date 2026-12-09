import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

describe("AppShell desktop fixed-sidebar & main-content scroll layout", () => {
  it("locks outer desktop shell to 100dvh with overflow-hidden and scrolls only main content", () => {
    const appShellSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/app-shell.tsx"),
      "utf8",
    );
    assert.match(appShellSrc, /md:h-dvh\s+md:overflow-hidden/);
    assert.match(appShellSrc, /flex\s+min-h-0\s+min-w-0\s+flex-1\s+flex-col/);
    assert.match(appShellSrc, /min-h-0\s+flex-1\s+md:overflow-y-auto/);
  });

  it("keeps DesktopSidebar stationary at full viewport height", () => {
    const sidebarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/desktop-sidebar.tsx"),
      "utf8",
    );
    assert.match(sidebarSrc, /md:flex\s+md:h-dvh\s+md:flex-col\s+md:shrink-0/);
  });
});

