import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = process.cwd();
const androidDir = path.join(root, "android");
const apkPath = path.join(
  androidDir,
  "app",
  "build",
  "outputs",
  "apk",
  "debug",
  "app-debug.apk",
);
const exportDir = path.join(os.homedir(), "Downloads", "BizFlow");
const exportApkPath = path.join(exportDir, "BizFlow-latest.apk");

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex").toUpperCase();
}

function findGradleBat() {
  const distsDir = path.join(
    os.homedir(),
    ".gradle",
    "wrapper",
    "dists",
    "gradle-8.11.1-all",
  );
  if (fs.existsSync(distsDir)) {
    const stack = [distsDir];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.isFile() && entry.name === "gradle.bat") return full;
      }
    }
  }
  return process.platform === "win32" ? "gradlew.bat" : "./gradlew";
}

const buildStartMs = Date.now();

console.log("1/3 Running npm run cap:sync...");
execSync("npm run cap:sync", { stdio: "inherit", cwd: root });

const gradleBin = findGradleBat();
const writableGradleHome = path.join(
  os.tmpdir(),
  "bizflow-gradle-user",
);
fs.mkdirSync(writableGradleHome, { recursive: true });

console.log(`2/3 Building fresh APK with ${gradleBin}...`);
execSync(`"${gradleBin}" assembleDebug --no-daemon`, {
  stdio: "inherit",
  cwd: androidDir,
  env: {
    ...process.env,
    GRADLE_USER_HOME: writableGradleHome,
  },
});

if (!fs.existsSync(apkPath)) {
  throw new Error(`Expected APK not found at ${apkPath}`);
}

const stat = fs.statSync(apkPath);
if (stat.mtimeMs < buildStartMs - 5000) {
  throw new Error(
    `Refusing to export stale APK (${stat.mtime.toISOString()} < build start ${new Date(buildStartMs).toISOString()})`,
  );
}

const srcHash = sha256File(apkPath);
fs.mkdirSync(exportDir, { recursive: true });
fs.copyFileSync(apkPath, exportApkPath);

const dstStat = fs.statSync(exportApkPath);
const dstHash = sha256File(exportApkPath);
if (dstStat.size !== stat.size || dstHash !== srcHash) {
  throw new Error("Copied APK checksum or size mismatch!");
}

console.log("3/3 APK exported and verified:");
console.log(`    Source: ${apkPath}`);
console.log(`    Export: ${exportApkPath}`);
console.log(`    Size:   ${dstStat.size} bytes`);
console.log(`    Time:   ${stat.mtime.toISOString()}`);
console.log(`    SHA256: ${dstHash}`);
