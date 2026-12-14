import { expect, test } from "bun:test";
import { osGate } from "./ci-os-gate.mjs";

const job = (result: string) => ({ result, outputs: {} });

test("windows tests always report, and install smoke may skip on a pull request", () => {
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "false", run_windows_install: "false" } },
    "os-windows": job("success"),
    "install-smoke-windows": job("skipped"),
  }).ok).toBe(true);
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "false", run_windows_install: "false" } },
    "os-windows": job("skipped"),
    "install-smoke-windows": job("skipped"),
  }).ok).toBe(false);
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "true", run_windows_install: "true" } },
    "os-windows": job("success"),
    "install-smoke-windows": job("skipped"),
  }).ok).toBe(false);
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "true", run_windows_install: "true" } },
    "os-windows": job("failure"),
    "install-smoke-windows": job("success"),
  }).ok).toBe(false);
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "true" } },
    "os-windows": job("cancelled"),
    "install-smoke-windows": job("success"),
  }).ok).toBe(false);
});

test("macOS still skips together when the path gate is closed", () => {
  expect(osGate({
    classify: { result: "success", outputs: { run_os: "false" } },
    "os-macos": job("skipped"),
    "install-smoke-macos": job("skipped"),
  }).ok).toBe(true);
});

test("linux install smoke follows the same path gate as the job", () => {
  expect(osGate({ fast: job("success"), "install-smoke-linux": job("success") }).ok).toBe(true);
  expect(osGate({ fast: job("success"), "install-smoke-linux": job("skipped") }).ok).toBe(false);
  expect(
    osGate({
      classify: { result: "success", outputs: { run_os: "false" } },
      fast: job("success"),
      "install-smoke-linux": job("skipped"),
    }).ok,
  ).toBe(true);
  expect(
    osGate({
      classify: { result: "success", outputs: { run_os: "true" } },
      fast: job("success"),
      "install-smoke-linux": job("skipped"),
    }).ok,
  ).toBe(false);
});

test("a failed classify fails the gate", () => {
  expect(osGate({
    classify: { result: "failure", outputs: {} },
    "os-macos": job("skipped"),
  }).ok).toBe(false);
});
