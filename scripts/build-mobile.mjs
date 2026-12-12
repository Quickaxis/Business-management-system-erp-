import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";
import { compile as compileTailwind } from "tailwindcss";

const root = process.cwd();
const outDir = path.join(root, "mobile-dist");

function loadEnvLocal() {
  const envPath = path.join(root, ".env.local");
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim().replace(/^"|"$/g, "");
    out[k] = v;
  }
  return out;
}

function collectSourceFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(tsx?|jsx?|html)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function extractTailwindCandidates(files) {
  const candidates = new Set();
  const tokenRegex = /[a-zA-Z0-9_:[\]()./,!@#-]+/g;
  for (const file of files) {
    const content = fs.readFileSync(file, "utf8");
    const matches = content.match(tokenRegex);
    if (!matches) continue;
    for (const token of matches) {
      candidates.add(token);
    }
  }
  return Array.from(candidates);
}

async function buildMobileCss() {
  const globalsPath = path.join(root, "src/app/globals.css");
  const globalsCss = fs.readFileSync(globalsPath, "utf8");
  const compiler = await compileTailwind(globalsCss, {
    base: path.dirname(globalsPath),
    loadStylesheet: async (id, base) => {
      const resolved =
        id === "tailwindcss"
          ? path.join(root, "node_modules/tailwindcss/index.css")
          : path.resolve(base, id);
      return {
        path: resolved,
        base: path.dirname(resolved),
        content: fs.readFileSync(resolved, "utf8"),
      };
    },
  });

  const scanDirs = [
    path.join(root, "src/components"),
    path.join(root, "src/context"),
    path.join(root, "src/lib/theme"),
    path.join(root, "src/mobile"),
  ];
  const files = scanDirs.flatMap((d) => collectSourceFiles(d));
  const candidates = extractTailwindCandidates(files);
  const compiled = compiler.build(candidates);

  const mobileExtras = `
/* Android WebView font & safe-area polish */
:root {
  --font-sans: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
html, body, #root {
  min-height: 100dvh;
}
body {
  padding-top: env(safe-area-inset-top, 0px);
}
`;
  fs.writeFileSync(
    path.join(outDir, "app.css"),
    `${compiled}\n${mobileExtras}`,
    "utf8",
  );
}

function copyDirFiles(srcDir, destDir) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const src = path.join(srcDir, entry.name);
    const dest = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyDirFiles(src, dest);
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}

const fileEnv = loadEnvLocal();
const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL ??
  fileEnv.NEXT_PUBLIC_SUPABASE_URL ??
  "";
const supabasePublishableKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  fileEnv.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
  fileEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "";
const apiBaseUrl =
  process.env.NEXT_PUBLIC_SITE_URL ??
  fileEnv.NEXT_PUBLIC_SITE_URL ??
  "https://bgms-pearl.vercel.app";
const capacitorServerUrl =
  process.env.CAPACITOR_SERVER_URL ??
  process.env.NEXT_PUBLIC_CAPACITOR_SERVER_URL ??
  fileEnv.CAPACITOR_SERVER_URL ??
  "https://bgms-pearl.vercel.app";
const pkg = JSON.parse(
  fs.readFileSync(path.join(root, "package.json"), "utf8"),
);
const mobileBundleVersion =
  process.env.MOBILE_BUNDLE_VERSION ?? String(pkg.version ?? "0.1.0");

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(
  path.join(root, "src/mobile/index.html"),
  path.join(outDir, "index.html"),
);
const offlineHtml = fs
  .readFileSync(path.join(root, "src/mobile/offline.html"), "utf8")
  .replaceAll("__BIZFLOW_SERVER_URL__", capacitorServerUrl.replace(/\/+$/, ""));
fs.writeFileSync(path.join(outDir, "offline.html"), offlineHtml, "utf8");

copyDirFiles(path.join(root, "public/icons"), path.join(outDir, "icons"));
copyDirFiles(path.join(root, "public/brand"), path.join(outDir, "brand"));
const pdfWorkerSrc = path.join(root, "public/pdf.worker.min.mjs");
if (fs.existsSync(pdfWorkerSrc)) {
  fs.copyFileSync(pdfWorkerSrc, path.join(outDir, "pdf.worker.min.mjs"));
}

await buildMobileCss();

await esbuild.build({
  entryPoints: [path.join(root, "src/mobile/main.tsx")],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2020", "chrome100"],
  outfile: path.join(outDir, "app.js"),
  sourcemap: false,
  minify: true,
  alias: {
    "next/link": path.join(root, "src/mobile/shims/next-link.tsx"),
    "next/navigation": path.join(root, "src/mobile/shims/next-navigation.ts"),
    "next/router": path.join(root, "src/mobile/shims/next-navigation.ts"),
    "next/image": path.join(root, "src/mobile/shims/next-image.tsx"),
    "next/dynamic": path.join(root, "src/mobile/shims/next-dynamic.tsx"),
    "@/lib/actions/business-actions": path.join(
      root,
      "src/mobile/shims/actions/business-actions.ts",
    ),
    "@/lib/actions/invitation-actions": path.join(
      root,
      "src/mobile/shims/actions/invitation-actions.ts",
    ),
    "@/lib/actions/super-admin-actions": path.join(
      root,
      "src/mobile/shims/actions/super-admin-actions.ts",
    ),
    "@/lib/auth/actions": path.join(
      root,
      "src/mobile/shims/actions/auth-actions.ts",
    ),
    "@/lib/workspace/actions": path.join(
      root,
      "src/mobile/shims/actions/workspace-actions.ts",
    ),
    "@/lib/supabase/server": path.join(root, "src/mobile/shims/server-only.ts"),
    "@/lib/supabase/action": path.join(root, "src/mobile/shims/server-only.ts"),
    "@/lib/auth/session": path.join(root, "src/mobile/shims/server-only.ts"),
    "@/lib/auth/super-admin": path.join(root, "src/mobile/shims/server-only.ts"),
    "next/cache": path.join(root, "src/mobile/shims/server-only.ts"),
    "next/headers": path.join(root, "src/mobile/shims/server-only.ts"),
    "server-only": path.join(root, "src/mobile/shims/server-only.ts"),
  },
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.NEXT_PUBLIC_SUPABASE_URL": JSON.stringify(supabaseUrl),
    "process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": JSON.stringify(
      supabasePublishableKey,
    ),
    "process.env.NEXT_PUBLIC_SITE_URL": JSON.stringify(apiBaseUrl),
    "process.env.CAPACITOR_SERVER_URL": JSON.stringify(capacitorServerUrl),
    "process.env.MOBILE_BUNDLE_VERSION": JSON.stringify(mobileBundleVersion),
  },
});

console.log("Built mobile-dist/ successfully.");
