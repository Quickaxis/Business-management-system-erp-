import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

describe("AppShell unified fixed-header, fixed-sidebar & main-content scroll layout", () => {
  it("locks outer shell to 100dvh with overflow-hidden and scrolls only main content", () => {
    const appShellSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/app-shell.tsx"),
      "utf8",
    );
    assert.match(appShellSrc, /flex\s+h-dvh\s+w-full\s+overflow-hidden/);
    assert.match(appShellSrc, /flex\s+min-h-0\s+min-w-0\s+flex-1\s+flex-col/);
    assert.match(appShellSrc, /min-w-0\s+min-h-0\s+flex-1\s+overflow-y-auto/);
  });

  it("keeps DesktopSidebar stationary at full viewport height", () => {
    const sidebarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/desktop-sidebar.tsx"),
      "utf8",
    );
    assert.match(sidebarSrc, /md:flex\s+md:h-dvh\s+md:flex-col\s+md:shrink-0/);
  });

  it("keeps TopBar pinned outside the scroll container and DropdownMenu scrollable above nav", () => {
    const topBarSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/top-bar.tsx"),
      "utf8",
    );
    assert.match(topBarSrc, /relative\s+z-30\s+shrink-0/);

    const dropdownSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/ui/dropdown-menu.tsx"),
      "utf8",
    );
    assert.match(dropdownSrc, /z-\[55\]/);
    assert.match(dropdownSrc, /max-h-\[calc\(100dvh-80px\)\]\s+overflow-y-auto/);
  });

  it("reserves shared bottom-nav and safe-area clearance on main content and scroll container without double-counting", () => {
    const appShellSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/app-shell.tsx"),
      "utf8",
    );
    assert.match(appShellSrc, /data-app-scroll-container="true"/);
    assert.match(appShellSrc, /className="app-main-content\b/);

    const globalsCss = fs.readFileSync(
      path.join(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    assert.match(globalsCss, /--mobile-bottom-nav-height:\s*4rem/);
    assert.match(globalsCss, /--mobile-bottom-nav-clearance:\s*6\.5rem/);
    assert.match(
      globalsCss,
      /\[data-app-scroll-container="true"\]\s*\{[\s\S]*?scroll-padding-bottom:\s*calc\(\s*var\(--mobile-bottom-nav-clearance\)\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)/,
    );
    assert.match(
      globalsCss,
      /\.app-main-content\s*\{[\s\S]*?padding-bottom:\s*calc\(\s*var\(--mobile-bottom-nav-clearance\)\s*\+\s*env\(safe-area-inset-bottom,\s*0px\)/,
    );

    const bottomNavSrc = fs.readFileSync(
      path.join(process.cwd(), "src/components/layout/mobile-bottom-nav.tsx"),
      "utf8",
    );
    assert.match(bottomNavSrc, /fixed\s+inset-x-0\s+bottom-0\s+z-30/);
    assert.match(bottomNavSrc, /grid\s+h-16\s+grid-cols-5/);

    const buildMobileSrc = fs.readFileSync(
      path.join(process.cwd(), "scripts/build-mobile.mjs"),
      "utf8",
    );
    assert.equal(buildMobileSrc.includes("+\\-*%"), true);

    const mainActivitySrc = fs.readFileSync(
      path.join(
        process.cwd(),
        "android/app/src/main/java/com/quickaxis/bizflow/MainActivity.java",
      ),
      "utf8",
    );
    assert.equal(
      mainActivitySrc.includes(
        "WindowCompat.setDecorFitsSystemWindows(getWindow(), true)",
      ),
      true,
    );
  });
});

