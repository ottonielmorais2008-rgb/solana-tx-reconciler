import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  buildJsonReport,
  formatSol,
  formatUnits,
  reconcileTransaction,
  reportFilename,
  shortenAddress,
  validateExpectations,
  type ExpectedInput,
  type ReconciledTransaction,
} from "./lib/reconcile";
import { describeRpcError, fetchTransaction, TransactionNotFoundError } from "./lib/rpc";
import { decodeShareParams, encodeShareParams } from "./lib/share";
import { normaliseSignature } from "./lib/signature";

export const SERVICE = "Solana Transaction Reconciler";
const REPO_URL = "https://github.com/ottonielmorais2008-rgb/solana-tx-reconciler";
const INSPIRATION_URL = "https://x.com/agenv2runit/status/2133360214330192238";

// Real mainnet transactions verified on 17 December 2026
const EXAMPLES: readonly {
  label: string;
  signature: string;
  expectations: ExpectedInput[];
}[] = [
  {
    label: "SOL transfer",
    signature: "2iV3XwfEeTBXWSBXFV5jxWTKAwoDq8XqBPwtn1BfbocwxRAY5cdux7muEALNupt9rUR3ekKQoaze4tjQ7yybwrxU",
    expectations: [
      {
        id: "ex-1",
        account: "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d",
        asset: "SOL",
        expectedDelta: "+0.513202804",
      },
    ],
  },
  {
    label: "USDC multi-recipient",
    signature: "2qGuMpPwzg8JypDio8hnmqNfdcYFBxEZ6S7cUvFiv6CeicQuhJtwM3a7zfDhxEVS5PC2TUMWjL1Vuk8uHZUYw5hj",
    expectations: [
      {
        id: "ex-2",
        account: "FBfbnNaekZR6hSQJea1Fi4cQbHYytdEDoLEnxg2Nj7pR",
        asset: "USDC",
        expectedDelta: "-0.06",
      },
    ],
  },
];

type Phase =
  | { kind: "idle" }
  | { kind: "loading"; signature: string }
  | { kind: "done"; result: ReconciledTransaction; endpoint: string }
  | { kind: "not-found"; signature: string; message: string }
  | { kind: "error"; signature: string; message: string };

interface ValidationErrorItem {
  fieldId: string;
  message: string;
}

function formatUtc(unixSeconds: number | null): string {
  if (unixSeconds === null) return "Unavailable";
  return new Date(unixSeconds * 1000).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
  }) + " UTC";
}

function downloadJson(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let nextRowId = 10;
function makeRow(): ExpectedInput {
  nextRowId += 1;
  return { id: `row-${nextRowId}`, account: "", asset: "SOL", expectedDelta: "" };
}

export function App() {
  const [signatureInput, setSignatureInput] = useState("");
  const [expectations, setExpectations] = useState<ExpectedInput[]>([]);
  const [errors, setErrors] = useState<ValidationErrorItem[]>([]);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const resultHeadingRef = useRef<HTMLHeadingElement>(null);

  const runReconcile = useCallback(async (sigRaw: string, expRows: readonly ExpectedInput[]) => {
    const newErrors: ValidationErrorItem[] = [];
    const newFieldErrors: Record<string, string> = {};

    const sigCheck = normaliseSignature(sigRaw);
    if (!sigCheck.ok) {
      newErrors.push({ fieldId: "signature", message: sigCheck.error });
      newFieldErrors["signature"] = sigCheck.error;
    }

    const expCheck = validateExpectations(expRows);
    if (!expCheck.valid) {
      for (const [key, msg] of Object.entries(expCheck.errors)) {
        const [rowId, part] = key.split(":");
        const fieldId = `${rowId}-${part}`;
        newErrors.push({ fieldId, message: msg });
        newFieldErrors[fieldId] = msg;
      }
    }

    if (newErrors.length > 0 || !sigCheck.ok) {
      setErrors(newErrors);
      setFieldErrors(newFieldErrors);
      setPhase({ kind: "idle" });
      return;
    }

    setErrors([]);
    setFieldErrors({});
    setCopyStatus("");
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    const sig = sigCheck.signature;
    setPhase({ kind: "loading", signature: sig });

    // Update URL query string without reloading
    try {
      const qs = encodeShareParams(sig, expRows);
      const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      window.history.replaceState(null, "", nextUrl);
    } catch {
      // ignore history errors in restricted environments
    }

    try {
      const { tx, endpoint } = await fetchTransaction(sig, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const result = reconcileTransaction(tx, expRows);
      setPhase({ kind: "done", result, endpoint });
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof TransactionNotFoundError) {
        setPhase({ kind: "not-found", signature: sig, message: describeRpcError(err) });
      } else {
        setPhase({ kind: "error", signature: sig, message: describeRpcError(err) });
      }
    }
  }, []);

  // Load initial state from URL query params (?sig=...&exp=...)
  useEffect(() => {
    const initial = decodeShareParams(window.location.search);
    if (initial.signature) {
      setSignatureInput(initial.signature);
      setExpectations(initial.expectations);
      void runReconcile(initial.signature, initial.expectations);
    }
    return () => abortRef.current?.abort();
  }, [runReconcile]);

  useEffect(() => {
    if (errors.length > 0) {
      errorSummaryRef.current?.focus();
    }
  }, [errors]);

  useEffect(() => {
    if (phase.kind === "done" || phase.kind === "not-found" || phase.kind === "error") {
      resultHeadingRef.current?.focus();
    }
  }, [phase]);

  useEffect(() => {
    document.title = errors.length > 0 ? `Error: ${SERVICE}` : SERVICE;
  }, [errors.length]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void runReconcile(signatureInput, expectations);
  }

  function updateRow(id: string, field: keyof Omit<ExpectedInput, "id">, value: string) {
    setExpectations((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  }

  function removeRow(id: string) {
    setExpectations((prev) => prev.filter((r) => r.id !== id));
  }

  function loadExample(example: (typeof EXAMPLES)[number]) {
    setSignatureInput(example.signature);
    setExpectations(example.expectations.map((e) => ({ ...e })));
    setErrors([]);
    setFieldErrors({});
  }

  async function copyShareLink() {
    if (phase.kind !== "done") return;
    const qs = encodeShareParams(phase.result.signature, expectations);
    const fullUrl = `${window.location.origin}${window.location.pathname}?${qs}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopyStatus("Shareable link copied to clipboard.");
    } catch {
      setCopyStatus(`Could not copy automatically. Link: ${fullUrl}`);
    }
  }

  function exportJson() {
    if (phase.kind !== "done") return;
    const report = buildJsonReport(phase.result, phase.endpoint);
    downloadJson(report, reportFilename(phase.result.signature));
  }

  const visibleSolChanges =
    phase.kind === "done"
      ? showUnchanged
        ? phase.result.solChanges
        : phase.result.solChanges.filter((s) => s.deltaLamports !== 0n || s.isFeePayer)
      : [];

  const visibleTokenChanges =
    phase.kind === "done"
      ? showUnchanged
        ? phase.result.tokenChanges
        : phase.result.tokenChanges.filter((t) => t.deltaRaw !== 0n)
      : [];

  return (
    <>
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <header className="site-header">
        <div className="container site-header__inner">
          <a href="./" className="site-header__brand">
            {SERVICE}
          </a>
          <span className="site-header__tag">Mainnet · Read-only</span>
        </div>
      </header>

      <main id="main-content" className="main" tabIndex={-1}>
        <div className="container">
          <div className="notice" role="note">
            <strong>Read-only tool.</strong> No wallet connection, no signing, no private keys. Reads finalised Solana mainnet transactions directly from a
            public RPC. Informational only — not financial advice.
          </div>

          <h1>{SERVICE}</h1>
          <p className="lead">
            Paste a Solana mainnet transaction signature to calculate exact per-account SOL and SPL token balance changes, the network fee, and any
            difference against your expected values.
          </p>

          {errors.length > 0 && (
            <div
              className="error-summary"
              ref={errorSummaryRef}
              tabIndex={-1}
              role="alert"
              aria-labelledby="error-summary-heading"
              data-testid="error-summary"
            >
              <h2 id="error-summary-heading">Check the form and try again</h2>
              <ul>
                {errors.map((err, i) => (
                  <li key={`${err.fieldId}-${i}`}>
                    <a
                      href={`#${err.fieldId}`}
                      onClick={(e) => {
                        e.preventDefault();
                        document.getElementById(err.fieldId)?.focus();
                      }}
                    >
                      {err.message}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <form onSubmit={onSubmit} noValidate className="card">
            <div className={`form-group${fieldErrors["signature"] ? " form-group--error" : ""}`}>
              <label htmlFor="signature">Transaction signature</label>
              <span id="signature-hint" className="hint">
                Base58 signature, or a Solscan / Solana Explorer /tx/ link.
              </span>
              {fieldErrors["signature"] && (
                <p id="signature-error" className="field-error">
                  {fieldErrors["signature"]}
                </p>
              )}
              <input
                id="signature"
                name="signature"
                type="text"
                autoComplete="off"
                spellCheck={false}
                aria-describedby={fieldErrors["signature"] ? "signature-hint signature-error" : "signature-hint"}
                value={signatureInput}
                onChange={(e) => setSignatureInput(e.target.value)}
                placeholder="e.g. 2iV3XwfEeTBXWSBXFV5jxWTKAwoDq8Xq..."
              />
              <div className="examples">
                <span>Load a real mainnet example:</span>
                {EXAMPLES.map((ex) => (
                  <button
                    key={ex.label}
                    type="button"
                    className="btn btn--secondary btn--small"
                    onClick={() => loadExample(ex)}
                  >
                    {ex.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="exp-header">
              <h2 style={{ margin: 0, fontSize: "1.1rem" }}>Expected balance changes (optional)</h2>
              <button
                type="button"
                className="btn btn--secondary btn--small"
                onClick={() => setExpectations((prev) => [...prev, makeRow()])}
              >
                Add expected change
              </button>
            </div>
            <p className="hint" style={{ marginTop: 0 }}>
              Add one or more rows to compare actual on-chain deltas against what you expected (use + or - for gain or loss).
            </p>

            {expectations.map((row, idx) => {
              const accId = `${row.id}-account`;
              const assetId = `${row.id}-asset`;
              const deltaId = `${row.id}-delta`;
              return (
                <div className="exp-row" key={row.id} data-testid="expected-row">
                  <div className={`form-group${fieldErrors[accId] ? " form-group--error" : ""}`}>
                    <label htmlFor={accId}>Account #{idx + 1}</label>
                    {fieldErrors[accId] && <p className="field-error">{fieldErrors[accId]}</p>}
                    <input
                      id={accId}
                      type="text"
                      spellCheck={false}
                      value={row.account}
                      onChange={(e) => updateRow(row.id, "account", e.target.value)}
                      placeholder="Wallet or token account"
                    />
                  </div>
                  <div className={`form-group${fieldErrors[assetId] ? " form-group--error" : ""}`}>
                    <label htmlFor={assetId}>Asset</label>
                    {fieldErrors[assetId] && <p className="field-error">{fieldErrors[assetId]}</p>}
                    <input
                      id={assetId}
                      type="text"
                      spellCheck={false}
                      value={row.asset}
                      onChange={(e) => updateRow(row.id, "asset", e.target.value)}
                      placeholder="SOL, USDC, or mint"
                    />
                  </div>
                  <div className={`form-group${fieldErrors[deltaId] ? " form-group--error" : ""}`}>
                    <label htmlFor={deltaId}>Expected change</label>
                    {fieldErrors[deltaId] && <p className="field-error">{fieldErrors[deltaId]}</p>}
                    <input
                      id={deltaId}
                      type="text"
                      spellCheck={false}
                      value={row.expectedDelta}
                      onChange={(e) => updateRow(row.id, "expectedDelta", e.target.value)}
                      placeholder="-0.5 or +100"
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn--danger btn--small"
                    onClick={() => removeRow(row.id)}
                    aria-label={`Remove expected change ${idx + 1}`}
                  >
                    Remove
                  </button>
                </div>
              );
            })}

            <div className="actions">
              <button type="submit" className="btn btn--primary" disabled={phase.kind === "loading"}>
                {phase.kind === "loading" ? "Fetching transaction…" : "Reconcile transaction"}
              </button>
              {(signatureInput || expectations.length > 0 || phase.kind !== "idle") && (
                <button
                  type="button"
                  className="btn btn--secondary"
                  onClick={() => {
                    abortRef.current?.abort();
                    setSignatureInput("");
                    setExpectations([]);
                    setErrors([]);
                    setFieldErrors({});
                    setPhase({ kind: "idle" });
                    setCopyStatus("");
                    try {
                      window.history.replaceState(null, "", window.location.pathname);
                    } catch {
                      // ignore
                    }
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </form>

          <div role="status" aria-live="polite" className="sr-only">
            {phase.kind === "loading" ? `Fetching transaction ${phase.signature} from Solana mainnet.` : ""}
            {phase.kind === "done" ? `Reconciliation ready for transaction ${phase.result.signature}.` : ""}
          </div>

          {phase.kind === "loading" && (
            <div className="card" data-testid="loading">
              <p style={{ margin: 0 }}>
                Reading finalised transaction <code className="mono">{shortenAddress(phase.signature, 8, 8)}</code> from Solana mainnet…
              </p>
            </div>
          )}

          {phase.kind === "not-found" && (
            <section className="status-banner status-banner--warn" aria-labelledby="result-heading" data-testid="not-found">
              <h2 id="result-heading" tabIndex={-1} ref={resultHeadingRef}>
                Transaction not found
              </h2>
              <p>{phase.message}</p>
              <p className="mono" style={{ marginBottom: 0 }}>
                Signature: {phase.signature}
              </p>
            </section>
          )}

          {phase.kind === "error" && (
            <section className="status-banner status-banner--error" aria-labelledby="result-heading" data-testid="rpc-error">
              <h2 id="result-heading" tabIndex={-1} ref={resultHeadingRef}>
                Could not fetch transaction
              </h2>
              <p>{phase.message}</p>
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => void runReconcile(signatureInput, expectations)}
              >
                Try again
              </button>
            </section>
          )}

          {phase.kind === "done" && (
            <section aria-labelledby="result-heading" data-testid="result">
              <h2 id="result-heading" tabIndex={-1} ref={resultHeadingRef}>
                Reconciliation result
              </h2>
              <p className="sig-meta">
                Signature: <code className="mono">{phase.result.signature}</code> ·{" "}
                <a href={`https://solscan.io/tx/${phase.result.signature}`} target="_blank" rel="noreferrer">
                  Solscan
                </a>{" "}
                ·{" "}
                <a href={`https://explorer.solana.com/tx/${phase.result.signature}`} target="_blank" rel="noreferrer">
                  Solana Explorer
                </a>{" "}
                · RPC: <code className="mono">{new URL(phase.endpoint).host}</code>
              </p>

              {phase.result.status === "failed" && (
                <div className="status-banner status-banner--error" data-testid="failed-banner">
                  <strong>Transaction failed on-chain.</strong> Error:{" "}
                  <code className="mono">{phase.result.errorText}</code>. The fee payer still paid the network fee.
                </div>
              )}

              <div className="summary-grid">
                <div className="stat">
                  <p className="stat__label">Status</p>
                  <p className="stat__value">
                    <span className={`badge badge--${phase.result.status === "success" ? "good" : "bad"}`}>
                      {phase.result.status === "success" ? "Success" : "Failed"}
                    </span>
                  </p>
                  <p className="stat__sub">Slot {phase.result.slot.toLocaleString("en-GB")}</p>
                </div>

                <div className="stat">
                  <p className="stat__label">Network fee</p>
                  <p className="stat__value" data-testid="fee-sol">
                    {formatSol(phase.result.feeLamports)} SOL
                  </p>
                  <p className="stat__sub">{phase.result.feeLamports.toString()} lamports</p>
                </div>

                <div className="stat">
                  <p className="stat__label">SOL conservation</p>
                  <p className="stat__value">
                    <span className={`badge badge--${phase.result.solConserved ? "good" : "warn"}`}>
                      {phase.result.solConserved ? "Balanced" : "Imbalance"}
                    </span>
                  </p>
                  <p className="stat__sub">
                    {phase.result.solConserved
                      ? "Sum of SOL deltas + fee = 0"
                      : `Diff: ${formatSol(phase.result.solImbalanceLamports, true)} SOL`}
                  </p>
                </div>

                <div className="stat">
                  <p className="stat__label">Reconciliation</p>
                  <p className="stat__value" data-testid="reconciliation-status">
                    {phase.result.reconciliationStatus === "no-expectations" && (
                      <span className="badge badge--info">No expectations</span>
                    )}
                    {phase.result.reconciliationStatus === "matched" && (
                      <span className="badge badge--good">All matched</span>
                    )}
                    {phase.result.reconciliationStatus === "mismatched" && (
                      <span className="badge badge--bad">Mismatch found</span>
                    )}
                  </p>
                  <p className="stat__sub">{formatUtc(phase.result.blockTime)}</p>
                </div>
              </div>

              <div className="actions" style={{ marginTop: 0, marginBottom: "0.25rem" }}>
                <button type="button" className="btn btn--secondary" onClick={() => void copyShareLink()}>
                  Copy shareable link
                </button>
                <button type="button" className="btn btn--secondary" onClick={exportJson}>
                  Download JSON report
                </button>
              </div>
              <p className="live-msg" role="status" aria-live="polite" data-testid="copy-status">
                {copyStatus}
              </p>

              {phase.result.reconciliation.length > 0 && (
                <>
                  <h3>Expected vs actual</h3>
                  <div className="table-wrap" tabIndex={0} role="region" aria-label="Expected versus actual balance changes">
                    <table>
                      <thead>
                        <tr>
                          <th scope="col">Account</th>
                          <th scope="col">Asset</th>
                          <th scope="col" className="num">Expected</th>
                          <th scope="col" className="num">Actual</th>
                          <th scope="col" className="num">Difference</th>
                          <th scope="col">Result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {phase.result.reconciliation.map((item) => (
                          <tr key={item.id} data-testid="reconcile-row">
                            <td className="mono" title={item.account}>
                              {shortenAddress(item.account, 6, 6)}
                              {item.note && <div className="hint" style={{ marginBottom: 0 }}>{item.note}</div>}
                            </td>
                            <td>{item.assetLabel}</td>
                            <td className="num">{formatUnits(item.expectedRaw, item.decimals, true)}</td>
                            <td className="num">{formatUnits(item.actualRaw, item.decimals, true)}</td>
                            <td className={`num ${item.diffRaw === 0n ? "" : item.diffRaw > 0n ? "delta-pos" : "delta-neg"}`}>
                              {formatUnits(item.diffRaw, item.decimals, true)}
                            </td>
                            <td>
                              <span className={`badge badge--${item.status === "match" ? "good" : "bad"}`}>
                                {item.status === "match" ? "Match" : "Mismatch"}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <div className="toggle-line">
                <h3>SOL balance changes ({visibleSolChanges.length})</h3>
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={showUnchanged}
                    onChange={(e) => setShowUnchanged(e.target.checked)}
                  />
                  Show unchanged accounts
                </label>
              </div>
              <div className="table-wrap" tabIndex={0} role="region" aria-label="SOL balance changes">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Account</th>
                      <th scope="col">Role</th>
                      <th scope="col" className="num">Pre (SOL)</th>
                      <th scope="col" className="num">Post (SOL)</th>
                      <th scope="col" className="num">Change (SOL)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSolChanges.map((s) => (
                      <tr key={s.account}>
                        <td className="mono" title={s.account}>
                          {shortenAddress(s.account, 6, 6)}
                        </td>
                        <td>
                          {s.isFeePayer ? "Fee payer" : s.signer ? "Signer" : s.writable ? "Writable" : "Read-only"}
                        </td>
                        <td className="num">{formatSol(s.preLamports)}</td>
                        <td className="num">{formatSol(s.postLamports)}</td>
                        <td className={`num ${s.deltaLamports > 0n ? "delta-pos" : s.deltaLamports < 0n ? "delta-neg" : ""}`}>
                          {formatSol(s.deltaLamports, true)}
                          {s.isFeePayer && phase.result.feeLamports > 0n && (
                            <div className="hint" style={{ marginBottom: 0 }}>
                              Excl. fee: {formatSol(s.netWithoutFeeLamports, true)}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <h3>SPL token balance changes ({visibleTokenChanges.length})</h3>
              {visibleTokenChanges.length === 0 ? (
                <p className="hint">No SPL token balance changes in this transaction.</p>
              ) : (
                <div className="table-wrap" tabIndex={0} role="region" aria-label="SPL token balance changes">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Owner</th>
                        <th scope="col">Token</th>
                        <th scope="col" className="num">Pre</th>
                        <th scope="col" className="num">Post</th>
                        <th scope="col" className="num">Change</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleTokenChanges.map((t) => (
                        <tr key={`${t.tokenAccount}:${t.mint}`}>
                          <td className="mono" title={t.owner}>
                            {shortenAddress(t.owner, 6, 6)}
                          </td>
                          <td>
                            {t.symbol ? (
                              <>
                                <strong>{t.symbol}</strong>{" "}
                                <span className="mono" title={t.mint}>
                                  ({shortenAddress(t.mint, 4, 4)})
                                </span>
                              </>
                            ) : (
                              <span className="mono" title={t.mint}>
                                {shortenAddress(t.mint, 6, 6)}
                              </span>
                            )}
                          </td>
                          <td className="num">{formatUnits(t.preRaw, t.decimals)}</td>
                          <td className="num">{formatUnits(t.postRaw, t.decimals)}</td>
                          <td className={`num ${t.deltaRaw > 0n ? "delta-pos" : t.deltaRaw < 0n ? "delta-neg" : ""}`}>
                            {formatUnits(t.deltaRaw, t.decimals, true)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      </main>

      <footer className="site-footer">
        <div className="container">
          <ul className="site-footer__links">
            <li>
              <a href={REPO_URL}>Source code (MIT)</a>
            </li>
            <li>
              <a href={INSPIRATION_URL} target="_blank" rel="noreferrer">
                Inspired by Settlement Replay
              </a>
            </li>
          </ul>
          <p style={{ margin: 0 }}>
            Read-only Solana mainnet reconciler. No wallet connection, no signing, no private keys. Not financial advice.
          </p>
        </div>
      </footer>
    </>
  );
}
