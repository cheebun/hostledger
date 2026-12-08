// Turns `pnpm licenses list --prod --json` into Markdown third-party notices for the packages in the
// client bundle only (dist/meta/bundled-packages.json, written by the vite.config.ts plugin).
// Usage: node scripts/web-notices.mjs <licenses.json> <about.toml> <bundled-packages.json>
// The accepted licences are read from about.toml so Rust and web share one allow-list.
// Exits non-zero if a bundled package is missing from the licences list or its licence is not on the allow-list.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [licensesPath, aboutPath, bundledPath] = process.argv.slice(2);
if (!licensesPath || !aboutPath || !bundledPath) {
  console.error("usage: web-notices.mjs <licenses.json> <about.toml> <bundled-packages.json>");
  process.exit(2);
}

const acceptedBlock = readFileSync(aboutPath, "utf8").match(/^accepted\s*=\s*\[([^\]]*)\]/m);
if (!acceptedBlock) {
  console.error(`${aboutPath}: no accepted = [...] list`);
  process.exit(2);
}
const accepted = new Set([...acceptedBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));

// SPDX expressions: OR needs one accepted id, anything with AND/WITH needs every id accepted.
function allowed(expr, ok) {
  const ids = expr.replace(/[()]/g, " ").split(/\s+/).filter((t) => t && !/^(AND|OR|WITH)$/.test(t));
  if (ids.length === 0) return false;
  return /\b(AND|WITH)\b/.test(expr) ? ids.every((id) => ok.has(id)) : ids.some((id) => ok.has(id));
}

const LICENSE_FILE = /^(licen[cs]e|copying)([.-].*)?$/i;
function licenseTexts(dir) {
  let names;
  try {
    names = readdirSync(dir).filter((n) => LICENSE_FILE.test(n)).sort();
  } catch {
    return [];
  }
  return names.map((n) => readFileSync(join(dir, n), "utf8").trim());
}

const bundled = new Set(JSON.parse(readFileSync(bundledPath, "utf8")));
if (bundled.size === 0) {
  console.error(`${bundledPath}: no bundled packages`);
  process.exit(2);
}
const byLicense = JSON.parse(readFileSync(licensesPath, "utf8"));
const packages = Object.values(byLicense)
  .flat()
  .filter((p) => bundled.has(p.name))
  .sort((a, b) => a.name.localeCompare(b.name));

const listed = new Set(packages.map((p) => p.name));
const unlisted = [...bundled].filter((n) => !listed.has(n));
if (unlisted.length > 0) {
  console.error(`bundled but not in ${licensesPath} (not a prod dependency?):\n  ${unlisted.join("\n  ")}`);
  process.exit(1);
}

const rejected = [];
const out = ["# Web dependencies", ""];
for (const pkg of packages) {
  if (!allowed(pkg.license, accepted)) {
    rejected.push(`${pkg.name}@${pkg.versions.join(",")}: ${pkg.license}`);
    continue;
  }
  out.push(`## ${pkg.name} ${pkg.versions.join(", ")}`, "", `License: ${pkg.license}`, "");
  if (pkg.homepage) out.push(`Homepage: ${pkg.homepage}`, "");
  const texts = [...new Set(pkg.paths.flatMap(licenseTexts))];
  if (texts.length === 0) {
    console.error(`warning: ${pkg.name} ships no licence file`);
    out.push("_The package ships no licence file; see the SPDX licence named above._", "");
  }
  // Four backticks so a licence text containing ``` cannot close the fence.
  for (const t of texts) out.push("````text", t, "````", "");
}

if (rejected.length > 0) {
  console.error(`licences not in ${aboutPath} accepted list:\n  ${rejected.join("\n  ")}`);
  process.exit(1);
}
process.stdout.write(out.join("\n"));
