// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";

function loadFixture(name: string) {
  return JSON.parse(readFileSync(resolve("tests/fixtures", name), "utf8"));
}

const solJson = loadFixture("tx_sol.json");
const splJson = loadFixture("tx_spl.json");
const failedJson = loadFixture("tx_failed.json");

beforeEach(() => {
  document.documentElement.lang = "en";
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function stubFetch(handler: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(handler));
}

async function axeViolations(): Promise<string[]> {
  const r = await axe.run(document, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
  });
  return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

describe("Solana Transaction Reconciler UI", () => {
  it("shows validation error summary on empty or invalid signature and focuses it", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));
    const summary = screen.getByTestId("error-summary");
    expect(summary.textContent).toContain("Enter a Solana transaction signature.");
    expect(document.activeElement).toBe(summary);
    expect(document.title.startsWith("Error:")).toBe(true);
  });

  it("reconciles a SOL transfer with a matching expected value", async () => {
    stubFetch(async () => new Response(JSON.stringify(solJson), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "SOL transfer" }));
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));

    await waitFor(() => expect(screen.getByTestId("result")).toBeTruthy());
    expect(screen.getByTestId("fee-sol").textContent).toBe("0.000019116 SOL");
    expect(screen.getByTestId("reconciliation-status").textContent).toBe("All matched");
    expect(document.activeElement?.id).toBe("result-heading");
  });

  it("flags a mismatch when expected differs from actual", async () => {
    stubFetch(async () => new Response(JSON.stringify(splJson), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "USDC multi-recipient" }));
    const deltaInput = screen.getByLabelText("Expected change");
    await user.clear(deltaInput);
    await user.type(deltaInput, "-0.10");
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));

    await waitFor(() => expect(screen.getByTestId("result")).toBeTruthy());
    expect(screen.getByTestId("reconciliation-status").textContent).toBe("Mismatch found");
    const row = screen.getByTestId("reconcile-row");
    expect(within(row).getByText("Mismatch")).toBeTruthy();
    expect(row.textContent).toContain("+0.04");
  });

  it("shows failed transaction banner and fee", async () => {
    stubFetch(async () => new Response(JSON.stringify(failedJson), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Transaction signature"), failedJson.result.transaction.signatures[0]);
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));

    await waitFor(() => expect(screen.getByTestId("failed-banner")).toBeTruthy());
    expect(screen.getByTestId("fee-sol").textContent).toBe("0.000005109 SOL");
  });

  it("shows Transaction not found when RPC returns null", async () => {
    stubFetch(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Transaction signature"), solJson.result.transaction.signatures[0]);
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));

    await waitFor(() => expect(screen.getByTestId("not-found")).toBeTruthy());
  });

  it("shows RPC error banner with Try again when RPC fails", async () => {
    stubFetch(async () => new Response("rate limited", { status: 429 }));
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Transaction signature"), solJson.result.transaction.signatures[0]);
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));

    await waitFor(() => expect(screen.getByTestId("rpc-error")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("accessibility (axe-core in jsdom)", () => {
  it("empty form", async () => {
    render(<App />);
    expect(await axeViolations()).toEqual([]);
  });

  it("validation error summary", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));
    expect(await axeViolations()).toEqual([]);
  });

  it("reconciled result with mismatch", async () => {
    stubFetch(async () => new Response(JSON.stringify(splJson), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "USDC multi-recipient" }));
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));
    await waitFor(() => expect(screen.getByTestId("result")).toBeTruthy());
    expect(await axeViolations()).toEqual([]);
  });

  it("failed transaction result", async () => {
    stubFetch(async () => new Response(JSON.stringify(failedJson), { status: 200 }));
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Transaction signature"), failedJson.result.transaction.signatures[0]);
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));
    await waitFor(() => expect(screen.getByTestId("failed-banner")).toBeTruthy());
    expect(await axeViolations()).toEqual([]);
  });

  it("RPC error state", async () => {
    stubFetch(async () => new Response("rate limited", { status: 429 }));
    render(<App />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Transaction signature"), solJson.result.transaction.signatures[0]);
    await user.click(screen.getByRole("button", { name: "Reconcile transaction" }));
    await waitFor(() => expect(screen.getByTestId("rpc-error")).toBeTruthy());
    expect(await axeViolations()).toEqual([]);
  });
});
