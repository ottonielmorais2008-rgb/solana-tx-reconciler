// Keyless read-only Solana mainnet JSON-RPC client with endpoint fallback.

export type RpcErrorKind = "rate-limit" | "timeout" | "network" | "rpc";

export class RpcError extends Error {
  readonly kind: RpcErrorKind;
  readonly status?: number;
  constructor(kind: RpcErrorKind, message: string, status?: number) {
    super(message);
    this.name = "RpcError";
    this.kind = kind;
    this.status = status;
  }
}

export class TransactionNotFoundError extends Error {
  readonly signature: string;
  constructor(signature: string) {
    super(`Transaction ${signature} was not found on Solana mainnet.`);
    this.name = "TransactionNotFoundError";
    this.signature = signature;
  }
}

export const PUBLIC_ENDPOINTS: readonly string[] = [
  "https://solana-rpc.publicnode.com",
  "https://solana-mainnet.gateway.tatum.io",
];

export interface RawAccountKey {
  pubkey: string;
  signer?: boolean;
  writable?: boolean;
}

export interface RawTokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  programId?: string;
  uiTokenAmount: {
    amount: string;
    decimals: number;
    uiAmount?: number | null;
    uiAmountString?: string;
  };
}

export interface RawTransactionMeta {
  err: unknown;
  fee: number;
  preBalances: number[];
  postBalances: number[];
  preTokenBalances?: RawTokenBalance[] | null;
  postTokenBalances?: RawTokenBalance[] | null;
  computeUnitsConsumed?: number;
}

export interface RawTransactionResult {
  slot: number;
  blockTime?: number | null;
  meta: RawTransactionMeta | null;
  transaction: {
    signatures: string[];
    message: {
      accountKeys: (string | RawAccountKey)[];
    };
  };
}

interface JsonRpcResponse<T> {
  result?: T | null;
  error?: { code?: number; message?: string };
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function classify(status: number, message: string): RpcErrorKind {
  const m = message.toLowerCase();
  if (status === 429 || status === 403 || m.includes("rate") || m.includes("too many") || m.includes("forbidden")) {
    return "rate-limit";
  }
  return "rpc";
}

export interface FetchTxOptions {
  endpoints?: readonly string[];
  fetchFn?: FetchLike;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface FetchedTransaction {
  tx: RawTransactionResult;
  endpoint: string;
}

async function callSingle(
  endpoint: string,
  signature: string,
  fetchFn: FetchLike,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<RawTransactionResult | null> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort();
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort();
    else outerSignal.addEventListener("abort", onOuterAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetchFn(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            signature,
            {
              encoding: "jsonParsed",
              maxSupportedTransactionVersion: 0,
              commitment: "finalized",
            },
          ],
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (outerSignal?.aborted) throw err;
      if (err instanceof Error && err.name === "AbortError") {
        throw new RpcError("timeout", `RPC request to ${endpoint} timed out after ${timeoutMs / 1000}s.`);
      }
      throw new RpcError("network", `Could not reach ${endpoint}.`);
    }

    let body: JsonRpcResponse<RawTransactionResult> | null = null;
    try {
      body = (await res.json()) as JsonRpcResponse<RawTransactionResult>;
    } catch {
      body = null;
    }

    if (!res.ok) {
      const msg = body?.error?.message || `HTTP ${res.status}`;
      throw new RpcError(classify(res.status, msg), msg, res.status);
    }

    if (body?.error) {
      const msg = body.error.message || `RPC error ${body.error.code ?? ""}`.trim();
      throw new RpcError(classify(res.status, msg), msg, res.status);
    }

    return body?.result ?? null;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

export async function fetchTransaction(
  signature: string,
  options: FetchTxOptions = {},
): Promise<FetchedTransaction> {
  const endpoints = options.endpoints ?? PUBLIC_ENDPOINTS;
  const fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 12000;

  let lastError: RpcError | null = null;
  for (const endpoint of endpoints) {
    try {
      const tx = await callSingle(endpoint, signature, fetchFn, timeoutMs, options.signal);
      if (tx === null) {
        throw new TransactionNotFoundError(signature);
      }
      return { tx, endpoint };
    } catch (err) {
      if (err instanceof TransactionNotFoundError) throw err;
      if (options.signal?.aborted) throw err;
      lastError = err instanceof RpcError ? err : new RpcError("network", String(err));
    }
  }
  throw lastError ?? new RpcError("network", "No Solana RPC endpoints were available.");
}

export function describeRpcError(err: unknown): string {
  if (err instanceof TransactionNotFoundError) {
    return "Transaction not found on Solana mainnet. It may be on devnet, not yet finalised, or pruned by the public node.";
  }
  if (err instanceof RpcError) {
    if (err.kind === "rate-limit") {
      return "The public Solana RPC rate-limited or refused the request. Wait a moment and try again.";
    }
    if (err.kind === "timeout") {
      return "The public Solana RPC took too long to answer. Try again in a moment.";
    }
    if (err.kind === "network") {
      return "Could not reach the public Solana RPC. Check your connection and try again.";
    }
    return `The Solana RPC returned an error (${err.message}). Try again in a moment.`;
  }
  return "An unexpected error occurred while reading the transaction.";
}
