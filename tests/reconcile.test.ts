import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildJsonReport,
  formatSol,
  formatUnits,
  parseUnits,
  reconcileTransaction,
  reportFilename,
  validateExpectations,
} from "../src/lib/reconcile";
import {
  describeRpcError,
  fetchTransaction,
  RpcError,
  PUBLIC_ENDPOINTS,
  TransactionNotFoundError,
  type RawTransactionResult,
} from "../src/lib/rpc";
import { decodeShareParams, encodeShareParams } from "../src/lib/share";
import { decodeBase58, isValidPubkey, normaliseSignature } from "../src/lib/signature";

function loadFixture(name: string): RawTransactionResult {
  const raw = JSON.parse(readFileSync(resolve("tests/fixtures", name), "utf8"));
  return raw.result as RawTransactionResult;
}

const txSol = loadFixture("tx_sol.json");
const txSpl = loadFixture("tx_spl.json");
const txSwap = loadFixture("tx_swap.json");
const txFailed = loadFixture("tx_failed.json");

describe("signature and Base58 validation", () => {
  const validSig = txSol.transaction.signatures[0];

  it("accepts a valid 64-byte Base58 signature", () => {
    expect(normaliseSignature(validSig)).toEqual({ ok: true, signature: validSig });
    expect(decodeBase58(validSig)?.length).toBe(64);
  });

  it("extracts a signature from Solscan and Solana Explorer URLs", () => {
    expect(normaliseSignature(`https://solscan.io/tx/${validSig}`)).toEqual({ ok: true, signature: validSig });
    expect(normaliseSignature(`https://explorer.solana.com/tx/${validSig}?cluster=mainnet`)).toEqual({
      ok: true,
      signature: validSig,
    });
  });

  it("rejects empty, non-Base58, wrong-length and bad URL inputs", () => {
    expect(normaliseSignature("   ").ok).toBe(false);
    expect(normaliseSignature("0OIl" + "1".repeat(80)).ok).toBe(false);
    expect(normaliseSignature("short").ok).toBe(false);
    expect(normaliseSignature("https://solscan.io/account/11111111111111111111111111111111").ok).toBe(false);
  });

  it("validates 32-byte Solana public keys", () => {
    expect(isValidPubkey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v")).toBe(true);
    expect(isValidPubkey("not-a-pubkey")).toBe(false);
    expect(isValidPubkey(validSig)).toBe(false);
  });
});

describe("exact decimal formatting and parsing", () => {
  it("formats signed and unsigned units without floating-point drift", () => {
    expect(formatSol(1_000_000_000n)).toBe("1");
    expect(formatSol(513_202_804n, true)).toBe("+0.513202804");
    expect(formatSol(-5_109n, true)).toBe("-0.000005109");
    expect(formatUnits(0n, 6, true)).toBe("0");
    expect(formatUnits(-60_000n, 6, true)).toBe("-0.06");
  });

  it("parses exact decimal strings and rejects excess precision", () => {
    expect(parseUnits("-0.06", 6)).toBe(-60_000n);
    expect(parseUnits("+0.513202804", 9)).toBe(513_202_804n);
    expect(parseUnits("0.0000001", 6)).toBeNull();
    expect(parseUnits("abc", 9)).toBeNull();
  });
});

describe("reconcileTransaction with real mainnet fixtures", () => {
  it("reconciles a SOL transfer and verifies SOL conservation", () => {
    const res = reconcileTransaction(txSol);
    expect(res.status).toBe("success");
    expect(res.feeLamports).toBe(19_116n);
    expect(res.solConserved).toBe(true);
    expect(res.solImbalanceLamports).toBe(0n);
    expect(res.tokenChanges).toHaveLength(0);

    const payer = res.solChanges[0];
    expect(payer.isFeePayer).toBe(true);
    expect(payer.deltaLamports).toBe(-513_221_920n);
    expect(payer.netWithoutFeeLamports).toBe(-513_202_804n);

    const recipient = res.solChanges.find((s) => s.account === "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d");
    expect(recipient?.deltaLamports).toBe(513_202_804n);
  });

  it("reconciles an SPL token transfer (USDC) including newly created ATAs", () => {
    const res = reconcileTransaction(txSpl);
    expect(res.status).toBe("success");
    expect(res.feeLamports).toBe(5_100n);
    expect(res.solConserved).toBe(true);

    const sender = res.tokenChanges.find((t) => t.owner === "FBfbnNaekZR6hSQJea1Fi4cQbHYytdEDoLEnxg2Nj7pR");
    expect(sender?.symbol).toBe("USDC");
    expect(sender?.deltaRaw).toBe(-60_000n);

    const recipients = res.tokenChanges.filter((t) => t.deltaRaw > 0n);
    expect(recipients).toHaveLength(3);
    expect(recipients.reduce((a, t) => a + t.deltaRaw, 0n)).toBe(60_000n);
  });

  it("reconciles a real mainnet multi-mint transaction", () => {
    const res = reconcileTransaction(txSwap);
    expect(res.status).toBe("success");
    expect(res.solConserved).toBe(true);
    const wsolOut = res.tokenChanges.find(
      (t) => t.owner === "67Z4J3UtS3hqdAmXrN9xSPey384ix5ScSHQwGsGH2eFE" && t.symbol === "WSOL",
    );
    expect(wsolOut?.deltaRaw).toBe(-3_485_535_029n);
  });

  it("reconciles a multi-token swap (USDC -> WSOL) against matching and mismatching expectations", () => {
    const swapTx: RawTransactionResult = {
      slot: 300_000_000,
      blockTime: 1_765_900_000,
      meta: {
        err: null,
        fee: 5_000,
        preBalances: [2_000_000_000, 1_000_000_000, 2_039_280, 2_039_280],
        postBalances: [1_999_995_000, 1_000_000_000, 2_039_280, 2_039_280],
        preTokenBalances: [
          {
            accountIndex: 2,
            mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            owner: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc",
            uiTokenAmount: { amount: "100000000", decimals: 6 },
          },
          {
            accountIndex: 3,
            mint: "So11111111111111111111111111111111111111112",
            owner: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc",
            uiTokenAmount: { amount: "0", decimals: 9 },
          },
        ],
        postTokenBalances: [
          {
            accountIndex: 2,
            mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            owner: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc",
            uiTokenAmount: { amount: "0", decimals: 6 },
          },
          {
            accountIndex: 3,
            mint: "So11111111111111111111111111111111111111112",
            owner: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc",
            uiTokenAmount: { amount: "525000000", decimals: 9 },
          },
        ],
      },
      transaction: {
        signatures: [txSol.transaction.signatures[0]],
        message: {
          accountKeys: [
            { pubkey: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc", signer: true, writable: true },
            { pubkey: "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d", signer: false, writable: false },
            { pubkey: "8ERckAykV8eDTr8z19oSDbT1v8sQxNwBX4Rk4JRZA9gC", signer: false, writable: true },
            { pubkey: "AAYFV5ftU9TYjZn3ciKH8Ha89EJefkHQLUSUFXms7v9b", signer: false, writable: true },
          ],
        },
      },
    };

    const matched = reconcileTransaction(swapTx, [
      { id: "1", account: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc", asset: "USDC", expectedDelta: "-100" },
      { id: "2", account: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc", asset: "WSOL", expectedDelta: "+0.525" },
    ]);
    expect(matched.reconciliationStatus).toBe("matched");
    expect(matched.reconciliation.every((r) => r.diffRaw === 0n)).toBe(true);

    const mismatched = reconcileTransaction(swapTx, [
      { id: "1", account: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc", asset: "USDC", expectedDelta: "-100" },
      { id: "2", account: "DrjohcnssXpTWnAAVM6qRmj1wducmsvWcPCgRT69BjFc", asset: "WSOL", expectedDelta: "+0.55" },
    ]);
    expect(mismatched.reconciliationStatus).toBe("mismatched");
    expect(mismatched.reconciliation[1].status).toBe("mismatch");
    expect(mismatched.reconciliation[1].diffRaw).toBe(-25_000_000n);
  });

  it("reconciles a failed transaction and reports the fee paid", () => {
    const res = reconcileTransaction(txFailed, [
      { id: "1", account: "9e2ewamJowr6e74JEy5VRFqtqnFEUz4NBfsQekoAAQy4", asset: "SOL", expectedDelta: "-0.000005109" },
    ]);
    expect(res.status).toBe("failed");
    expect(res.errorText).toContain("InstructionError");
    expect(res.feeLamports).toBe(5_109n);
    expect(res.solConserved).toBe(true);
    expect(res.reconciliationStatus).toBe("matched");
  });

  it("builds a serialisable JSON report", () => {
    const res = reconcileTransaction(txSol, [
      { id: "1", account: "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d", asset: "SOL", expectedDelta: "+0.5" },
    ]);
    const report = buildJsonReport(res, "https://solana-rpc.publicnode.com", new Date("2026-12-17T22:55:00Z"));
    expect(report.schemaVersion).toBe(1);
    expect(report.feeSol).toBe("0.000019116");
    expect(report.reconciliation.status).toBe("mismatched");
    expect(report.reconciliation.items[0].difference).toBe("+0.013202804");
    expect(reportFilename(res.signature)).toBe(`solana-reconciliation-${res.signature.slice(0, 12)}.json`);
  });

  it("validates expectation rows", () => {
    const bad = validateExpectations([
      { id: "r1", account: "bad", asset: "UNKNOWN_TOKEN", expectedDelta: "nope" },
    ]);
    expect(bad.valid).toBe(false);
    expect(Object.keys(bad.errors)).toEqual(["r1:account", "r1:asset", "r1:delta"]);

    const ok = validateExpectations([
      { id: "r1", account: "", asset: "", expectedDelta: "" },
      { id: "r2", account: "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d", asset: "SOL", expectedDelta: "+0.5" },
    ]);
    expect(ok.valid).toBe(true);
  });
});

describe("shareable URL encoding", () => {
  it("round-trips signature and expectations", () => {
    const sig = txSol.transaction.signatures[0];
    const exp = [
      { id: "1", account: "29K6p2KAF79pamb8ZdTdrYEDC3oa6iAaz7R33qigyS6d", asset: "SOL", expectedDelta: "+0.5" },
      { id: "2", account: "FBfbnNaekZR6hSQJea1Fi4cQbHYytdEDoLEnxg2Nj7pR", asset: "USDC", expectedDelta: "-0.06" },
    ];
    const qs = encodeShareParams(sig, exp);
    const decoded = decodeShareParams("?" + qs);
    expect(decoded.signature).toBe(sig);
    expect(decoded.expectations).toHaveLength(2);
    expect(decoded.expectations[1].expectedDelta).toBe("-0.06");
  });
});

describe("RPC client and fallback", () => {
  const sig = txSol.transaction.signatures[0];

  it("falls back to the second endpoint when the first is rate-limited", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      if (url === "https://rpc-1.test") {
        return new Response(JSON.stringify({ error: { code: 429, message: "Too many requests" } }), { status: 429 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: txSol }), { status: 200 });
    };
    const out = await fetchTransaction(sig, {
      endpoints: ["https://rpc-1.test", "https://rpc-2.test"],
      fetchFn,
    });
    expect(calls).toEqual(["https://rpc-1.test", "https://rpc-2.test"]);
    expect(out.endpoint).toBe("https://rpc-2.test");
  });

  it("throws TransactionNotFoundError when RPC returns null result", async () => {
    const fetchFn = async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
    await expect(
      fetchTransaction(sig, { endpoints: ["https://rpc-1.test"], fetchFn }),
    ).rejects.toBeInstanceOf(TransactionNotFoundError);
  });

  it("throws RpcError when all endpoints fail and describes errors clearly", async () => {
    const fetchFn = async () => new Response("rate limited", { status: 429 });
    await expect(
      fetchTransaction(sig, { endpoints: ["https://rpc-1.test"], fetchFn }),
    ).rejects.toBeInstanceOf(RpcError);
    expect(describeRpcError(new RpcError("rate-limit", "429"))).toContain("rate-limited");
    expect(describeRpcError(new TransactionNotFoundError(sig))).toContain("not found");
  });
});


describe("public endpoints", () => {
  it("uses publicnode first and the keyless Tatum gateway as the fallback", () => {
    expect(PUBLIC_ENDPOINTS).toEqual([
      "https://solana-rpc.publicnode.com",
      "https://solana-mainnet.gateway.tatum.io",
    ]);
    expect(PUBLIC_ENDPOINTS).not.toContain("https://api.mainnet-beta.solana.com");
  });

  it("moves to the fallback when the first endpoint fails with HTTP 403", async () => {
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      if (url === PUBLIC_ENDPOINTS[0]) {
        return new Response(JSON.stringify({ error: { code: 403, message: "Forbidden" } }), { status: 403 });
      }
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: txSol }), { status: 200 });
    };
    const out = await fetchTransaction(txSol.transaction.signatures[0], { fetchFn });
    expect(calls).toEqual([...PUBLIC_ENDPOINTS]);
    expect(out.endpoint).toBe(PUBLIC_ENDPOINTS[1]);
  });
});
