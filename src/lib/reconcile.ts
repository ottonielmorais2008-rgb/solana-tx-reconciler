// Pure Solana transaction reconciliation logic using exact BigInt arithmetic.

import type { RawAccountKey, RawTokenBalance, RawTransactionResult } from "./rpc";
import { isValidPubkey } from "./signature";

export const SOL_DECIMALS = 9;
export const LAMPORTS_PER_SOL = 1_000_000_000n;

export const KNOWN_MINTS: Readonly<Record<string, { symbol: string; decimals: number }>> = {
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", decimals: 6 },
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", decimals: 6 },
  So11111111111111111111111111111111111111112: { symbol: "WSOL", decimals: 9 },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: "JUP", decimals: 6 },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: "BONK", decimals: 5 },
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: { symbol: "PYTH", decimals: 6 },
  "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": { symbol: "RAY", decimals: 6 },
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: "mSOL", decimals: 9 },
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: "jitoSOL", decimals: 9 },
};

const SYMBOL_TO_MINT: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(KNOWN_MINTS).map(([mint, info]) => [info.symbol.toUpperCase(), mint]),
);

/** Formats an exact integer amount with `decimals` fractional digits, trimming trailing fractional zeroes. */
export function formatUnits(raw: bigint, decimals: number, signed = false): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const sign = neg ? "-" : signed && abs > 0n ? "+" : "";
  if (decimals === 0) return `${sign}${abs.toString()}`;
  const str = abs.toString().padStart(decimals + 1, "0");
  const whole = str.slice(0, str.length - decimals);
  const frac = str.slice(str.length - decimals).replace(/0+$/, "");
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

/**
 * Parses a decimal string like "-0.5", "+100.25", "10" into exact scaled BigInt units.
 * Returns null if the string is not a valid decimal or has more fractional digits than `decimals`.
 */
export function parseUnits(input: string, decimals: number): bigint | null {
  const trimmed = input.trim();
  const m = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!m) return null;
  const sign = m[1] === "-" ? -1n : 1n;
  const whole = m[2];
  const frac = m[3] ?? "";
  if (frac.length > decimals) return null;
  const padded = frac.padEnd(decimals, "0");
  const value = BigInt(whole + padded);
  return value === 0n ? 0n : sign * value;
}

export function formatSol(lamports: bigint, signed = false): string {
  return formatUnits(lamports, SOL_DECIMALS, signed);
}

export function shortenAddress(address: string, head = 4, tail = 4): string {
  if (address.length <= head + tail + 3) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export interface SolChange {
  account: string;
  signer: boolean;
  writable: boolean;
  isFeePayer: boolean;
  preLamports: bigint;
  postLamports: bigint;
  deltaLamports: bigint;
  /** For the fee payer, deltaLamports + feeLamports (transfer delta excluding network fee). */
  netWithoutFeeLamports: bigint;
}

export interface TokenChange {
  owner: string;
  tokenAccount: string;
  mint: string;
  symbol: string | null;
  decimals: number;
  preRaw: bigint;
  postRaw: bigint;
  deltaRaw: bigint;
}

export interface ExpectedInput {
  id: string;
  account: string;
  /** "SOL", a known symbol like "USDC", or a Base58 token mint address. */
  asset: string;
  /** Signed or unsigned decimal amount, e.g. "-0.5" or "+100". */
  expectedDelta: string;
}

export interface ExpectationValidation {
  valid: boolean;
  errors: Record<string, string>;
}

export function validateExpectations(rows: readonly ExpectedInput[]): ExpectationValidation {
  const errors: Record<string, string> = {};
  for (const row of rows) {
    const acc = row.account.trim();
    const asset = row.asset.trim();
    const delta = row.expectedDelta.trim();
    if (!acc && !asset && !delta) continue; // completely empty row is ignored
    if (!isValidPubkey(acc)) {
      errors[`${row.id}:account`] = "Enter a valid Solana account address (32-byte Base58).";
    }
    const upper = asset.toUpperCase();
    if (!asset) {
      errors[`${row.id}:asset`] = 'Enter "SOL", a known symbol (e.g. USDC), or a token mint address.';
    } else if (upper !== "SOL" && !SYMBOL_TO_MINT[upper] && !isValidPubkey(asset)) {
      errors[`${row.id}:asset`] = 'Asset must be "SOL", a known symbol (e.g. USDC), or a valid token mint address.';
    }
    if (!delta || !/^[+-]?\d+(?:\.\d+)?$/.test(delta)) {
      errors[`${row.id}:delta`] = "Enter a signed or unsigned decimal number (e.g. -0.5 or +100).";
    }
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

export interface ReconciliationItem {
  id: string;
  account: string;
  assetLabel: string;
  mint: string | null; // null for SOL
  decimals: number;
  expectedRaw: bigint;
  actualRaw: bigint;
  diffRaw: bigint; // actual - expected
  status: "match" | "mismatch";
  note?: string;
}

export interface ReconciledTransaction {
  signature: string;
  slot: number;
  blockTime: number | null;
  status: "success" | "failed";
  errorText: string | null;
  feePayer: string;
  feeLamports: bigint;
  computeUnits: number | null;
  solChanges: SolChange[];
  tokenChanges: TokenChange[];
  /** True when sum(solChanges.deltaLamports) + feeLamports === 0n. */
  solConserved: boolean;
  solImbalanceLamports: bigint;
  reconciliation: ReconciliationItem[];
  reconciliationStatus: "no-expectations" | "matched" | "mismatched";
}

function normaliseKey(key: string | RawAccountKey): { pubkey: string; signer: boolean; writable: boolean } {
  if (typeof key === "string") return { pubkey: key, signer: false, writable: false };
  return { pubkey: key.pubkey, signer: Boolean(key.signer), writable: Boolean(key.writable) };
}

export function formatTxError(err: unknown): string | null {
  if (err === null || err === undefined) return null;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function collectTokenChanges(
  pre: readonly RawTokenBalance[],
  post: readonly RawTokenBalance[],
  keys: readonly { pubkey: string }[],
): TokenChange[] {
  // Key by (accountIndex, mint) to pair each token account accurately, then expose its owner.
  const map = new Map<
    string,
    {
      owner: string;
      tokenAccount: string;
      mint: string;
      decimals: number;
      preRaw: bigint;
      postRaw: bigint;
    }
  >();

  for (const item of pre) {
    const tokenAccount = keys[item.accountIndex]?.pubkey ?? `account#${item.accountIndex}`;
    const owner = item.owner ?? tokenAccount;
    const k = `${item.accountIndex}:${item.mint}`;
    map.set(k, {
      owner,
      tokenAccount,
      mint: item.mint,
      decimals: item.uiTokenAmount.decimals,
      preRaw: BigInt(item.uiTokenAmount.amount),
      postRaw: 0n,
    });
  }

  for (const item of post) {
    const tokenAccount = keys[item.accountIndex]?.pubkey ?? `account#${item.accountIndex}`;
    const owner = item.owner ?? tokenAccount;
    const k = `${item.accountIndex}:${item.mint}`;
    const existing = map.get(k);
    if (existing) {
      existing.postRaw = BigInt(item.uiTokenAmount.amount);
      if (item.owner) existing.owner = item.owner;
    } else {
      map.set(k, {
        owner,
        tokenAccount,
        mint: item.mint,
        decimals: item.uiTokenAmount.decimals,
        preRaw: 0n,
        postRaw: BigInt(item.uiTokenAmount.amount),
      });
    }
  }

  const out: TokenChange[] = [];
  for (const entry of map.values()) {
    const deltaRaw = entry.postRaw - entry.preRaw;
    out.push({
      owner: entry.owner,
      tokenAccount: entry.tokenAccount,
      mint: entry.mint,
      symbol: KNOWN_MINTS[entry.mint]?.symbol ?? null,
      decimals: entry.decimals,
      preRaw: entry.preRaw,
      postRaw: entry.postRaw,
      deltaRaw,
    });
  }
  return out;
}

export function reconcileTransaction(
  raw: RawTransactionResult,
  expectations: readonly ExpectedInput[] = [],
): ReconciledTransaction {
  if (!raw.meta) {
    throw new Error("Transaction metadata is missing from the RPC response.");
  }

  const signature = raw.transaction.signatures[0] ?? "";
  const keys = raw.transaction.message.accountKeys.map(normaliseKey);
  const feeLamports = BigInt(raw.meta.fee ?? 0);
  const feePayer = keys[0]?.pubkey ?? "";

  const solChanges: SolChange[] = keys.map((k, idx) => {
    const preLamports = BigInt(raw.meta!.preBalances[idx] ?? 0);
    const postLamports = BigInt(raw.meta!.postBalances[idx] ?? 0);
    const deltaLamports = postLamports - preLamports;
    const isFeePayer = idx === 0;
    return {
      account: k.pubkey,
      signer: k.signer,
      writable: k.writable,
      isFeePayer,
      preLamports,
      postLamports,
      deltaLamports,
      netWithoutFeeLamports: isFeePayer ? deltaLamports + feeLamports : deltaLamports,
    };
  });

  const sumSolDeltas = solChanges.reduce((acc, s) => acc + s.deltaLamports, 0n);
  const solImbalanceLamports = sumSolDeltas + feeLamports;
  const solConserved = solImbalanceLamports === 0n;

  const tokenChanges = collectTokenChanges(
    raw.meta.preTokenBalances ?? [],
    raw.meta.postTokenBalances ?? [],
    keys,
  );

  // Build lookup tables for reconciliation
  const solByAccount = new Map<string, bigint>();
  for (const s of solChanges) {
    solByAccount.set(s.account, (solByAccount.get(s.account) ?? 0n) + s.deltaLamports);
  }

  // Sum token deltas per (owner, mint) and also per (tokenAccount, mint)
  const tokenByOwnerMint = new Map<string, { delta: bigint; decimals: number }>();
  const tokenByAtaMint = new Map<string, { delta: bigint; decimals: number }>();
  const mintDecimals = new Map<string, number>();
  for (const t of tokenChanges) {
    mintDecimals.set(t.mint, t.decimals);
    const ok = `${t.owner}:${t.mint}`;
    const prevO = tokenByOwnerMint.get(ok);
    tokenByOwnerMint.set(ok, { delta: (prevO?.delta ?? 0n) + t.deltaRaw, decimals: t.decimals });
    const ak = `${t.tokenAccount}:${t.mint}`;
    const prevA = tokenByAtaMint.get(ak);
    tokenByAtaMint.set(ak, { delta: (prevA?.delta ?? 0n) + t.deltaRaw, decimals: t.decimals });
  }

  const reconciliation: ReconciliationItem[] = [];
  for (const row of expectations) {
    const account = row.account.trim();
    const assetRaw = row.asset.trim();
    const deltaStr = row.expectedDelta.trim();
    if (!account && !assetRaw && !deltaStr) continue;

    const upper = assetRaw.toUpperCase();
    if (upper === "SOL") {
      const expectedRaw = parseUnits(deltaStr, SOL_DECIMALS);
      if (expectedRaw === null) {
        reconciliation.push({
          id: row.id,
          account,
          assetLabel: "SOL",
          mint: null,
          decimals: SOL_DECIMALS,
          expectedRaw: 0n,
          actualRaw: solByAccount.get(account) ?? 0n,
          diffRaw: solByAccount.get(account) ?? 0n,
          status: "mismatch",
          note: "Expected SOL amount has more than 9 decimal places or is invalid.",
        });
        continue;
      }
      const actualRaw = solByAccount.get(account) ?? 0n;
      const diffRaw = actualRaw - expectedRaw;
      reconciliation.push({
        id: row.id,
        account,
        assetLabel: "SOL",
        mint: null,
        decimals: SOL_DECIMALS,
        expectedRaw,
        actualRaw,
        diffRaw,
        status: diffRaw === 0n ? "match" : "mismatch",
      });
    } else {
      const mint = SYMBOL_TO_MINT[upper] ?? assetRaw;
      const known = KNOWN_MINTS[mint];
      const byOwner = tokenByOwnerMint.get(`${account}:${mint}`);
      const byAta = tokenByAtaMint.get(`${account}:${mint}`);
      const matched = byOwner ?? byAta;
      const decimals = matched?.decimals ?? mintDecimals.get(mint) ?? known?.decimals ?? 6;
      const assetLabel = known ? `${known.symbol} (${shortenAddress(mint)})` : shortenAddress(mint);
      const expectedRaw = parseUnits(deltaStr, decimals);
      if (expectedRaw === null) {
        const actualRaw = matched?.delta ?? 0n;
        reconciliation.push({
          id: row.id,
          account,
          assetLabel,
          mint,
          decimals,
          expectedRaw: 0n,
          actualRaw,
          diffRaw: actualRaw,
          status: "mismatch",
          note: `Expected amount has more than ${decimals} decimal places or is invalid.`,
        });
        continue;
      }
      const actualRaw = matched?.delta ?? 0n;
      const diffRaw = actualRaw - expectedRaw;
      reconciliation.push({
        id: row.id,
        account,
        assetLabel,
        mint,
        decimals,
        expectedRaw,
        actualRaw,
        diffRaw,
        status: diffRaw === 0n ? "match" : "mismatch",
        note: !matched ? "No token balance entry for this account and mint in the transaction." : undefined,
      });
    }
  }

  const reconciliationStatus =
    reconciliation.length === 0
      ? "no-expectations"
      : reconciliation.every((r) => r.status === "match")
        ? "matched"
        : "mismatched";

  return {
    signature,
    slot: raw.slot,
    blockTime: raw.blockTime ?? null,
    status: raw.meta.err === null ? "success" : "failed",
    errorText: formatTxError(raw.meta.err),
    feePayer,
    feeLamports,
    computeUnits: raw.meta.computeUnitsConsumed ?? null,
    solChanges,
    tokenChanges,
    solConserved,
    solImbalanceLamports,
    reconciliation,
    reconciliationStatus,
  };
}

export interface JsonReport {
  schemaVersion: 1;
  generatedAt: string;
  network: "solana-mainnet";
  rpcEndpoint: string;
  signature: string;
  slot: number;
  blockTimeUtc: string | null;
  status: "success" | "failed";
  error: string | null;
  feePayer: string;
  feeLamports: string;
  feeSol: string;
  computeUnits: number | null;
  solConservation: {
    conserved: boolean;
    imbalanceLamports: string;
  };
  solChanges: {
    account: string;
    signer: boolean;
    writable: boolean;
    isFeePayer: boolean;
    preSol: string;
    postSol: string;
    deltaSol: string;
    deltaLamports: string;
    netWithoutFeeSol: string;
  }[];
  tokenChanges: {
    owner: string;
    tokenAccount: string;
    mint: string;
    symbol: string | null;
    decimals: number;
    preAmount: string;
    postAmount: string;
    deltaAmount: string;
    deltaRaw: string;
  }[];
  reconciliation: {
    status: "no-expectations" | "matched" | "mismatched";
    items: {
      account: string;
      asset: string;
      mint: string | null;
      expected: string;
      actual: string;
      difference: string;
      status: "match" | "mismatch";
      note?: string;
    }[];
  };
}

export function buildJsonReport(
  result: ReconciledTransaction,
  rpcEndpoint: string,
  generatedAt: Date = new Date(),
): JsonReport {
  return {
    schemaVersion: 1,
    generatedAt: generatedAt.toISOString(),
    network: "solana-mainnet",
    rpcEndpoint,
    signature: result.signature,
    slot: result.slot,
    blockTimeUtc: result.blockTime ? new Date(result.blockTime * 1000).toISOString() : null,
    status: result.status,
    error: result.errorText,
    feePayer: result.feePayer,
    feeLamports: result.feeLamports.toString(),
    feeSol: formatSol(result.feeLamports),
    computeUnits: result.computeUnits,
    solConservation: {
      conserved: result.solConserved,
      imbalanceLamports: result.solImbalanceLamports.toString(),
    },
    solChanges: result.solChanges.map((s) => ({
      account: s.account,
      signer: s.signer,
      writable: s.writable,
      isFeePayer: s.isFeePayer,
      preSol: formatSol(s.preLamports),
      postSol: formatSol(s.postLamports),
      deltaSol: formatSol(s.deltaLamports, true),
      deltaLamports: s.deltaLamports.toString(),
      netWithoutFeeSol: formatSol(s.netWithoutFeeLamports, true),
    })),
    tokenChanges: result.tokenChanges.map((t) => ({
      owner: t.owner,
      tokenAccount: t.tokenAccount,
      mint: t.mint,
      symbol: t.symbol,
      decimals: t.decimals,
      preAmount: formatUnits(t.preRaw, t.decimals),
      postAmount: formatUnits(t.postRaw, t.decimals),
      deltaAmount: formatUnits(t.deltaRaw, t.decimals, true),
      deltaRaw: t.deltaRaw.toString(),
    })),
    reconciliation: {
      status: result.reconciliationStatus,
      items: result.reconciliation.map((r) => ({
        account: r.account,
        asset: r.assetLabel,
        mint: r.mint,
        expected: formatUnits(r.expectedRaw, r.decimals, true),
        actual: formatUnits(r.actualRaw, r.decimals, true),
        difference: formatUnits(r.diffRaw, r.decimals, true),
        status: r.status,
        ...(r.note ? { note: r.note } : {}),
      })),
    },
  };
}

export function reportFilename(signature: string): string {
  return `solana-reconciliation-${signature.slice(0, 12)}.json`;
}
