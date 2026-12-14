// Decide an OS gate from the needs context. Failure and cancellation fail the
// gate. A skip passes only when the path gate did not ask for that OS, and
// macOS and Windows legs are never asked for on pull_request or merge_group.

function skipAllowed(name, runOs, windowsInstall, foreignOs) {
  if (name === "os-linux" || name === "install-smoke-linux") return !runOs;
  if (name === "os-macos" || name === "install-smoke-macos" || name === "os-windows") return !foreignOs;
  if (name === "install-smoke-windows") return !windowsInstall;
  return false;
}

export function osGate(needs) {
  const classify = needs.classify;
  let runOs = true;
  let windowsInstall = true;
  let foreignOs = true;
  if (classify) {
    if (classify.result !== "success") return { ok: false, reason: `classify=${classify.result ?? "missing"}` };
    runOs = classify.outputs?.run_os === "true";
    const flag = classify.outputs?.run_windows_install;
    windowsInstall = flag == null ? runOs : flag === "true";
    const foreign = classify.outputs?.run_foreign_os;
    foreignOs = foreign == null ? runOs : foreign === "true";
  }
  for (const [name, job] of Object.entries(needs)) {
    if (name === "classify") continue;
    const result = job?.result ?? "missing";
    if (result === "failure" || result === "cancelled") return { ok: false, reason: `${name}=${result}` };
    if (result === "success") continue;
    if (result === "skipped" && skipAllowed(name, runOs, windowsInstall, foreignOs)) continue;
    return { ok: false, reason: `${name}=${result}` };
  }
  return { ok: true, reason: "" };
}

function main() {
  const needs = JSON.parse(process.env.NEEDS ?? "{}");
  const decision = osGate(needs);
  if (!decision.ok) {
    console.error(`::error::${decision.reason}`);
    process.exit(1);
  }
  console.log("OS gate passed");
}

if (process.argv[1]?.endsWith("ci-os-gate.mjs")) main();
