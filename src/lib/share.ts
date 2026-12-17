// Encode and decode signature + expected balance changes in URL query parameters.

import type { ExpectedInput } from "./reconcile";

export interface ShareState {
  signature: string;
  expectations: ExpectedInput[];
}

/**
 * Encodes signature and non-empty expectations into a query string (without leading '?').
 * Format: sig=<sig>&exp=<account>,<asset>,<delta>;<account>,<asset>,<delta>
 */
export function encodeShareParams(signature: string, expectations: readonly ExpectedInput[]): string {
  const params = new URLSearchParams();
  const sig = signature.trim();
  if (sig) params.set("sig", sig);
  const rows = expectations
    .map((e) => [e.account.trim(), e.asset.trim(), e.expectedDelta.trim()])
    .filter(([a, b, c]) => a || b || c);
  if (rows.length > 0) {
    params.set("exp", rows.map((r) => r.map(encodeURIComponent).join(",")).join(";"));
  }
  return params.toString();
}

export function decodeShareParams(search: string): ShareState {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const signature = (params.get("sig") ?? "").trim();
  const rawExp = params.get("exp") ?? "";
  const expectations: ExpectedInput[] = [];
  if (rawExp) {
    const parts = rawExp.split(";").slice(0, 20);
    parts.forEach((part, idx) => {
      const cols = part.split(",");
      if (cols.length === 3) {
        try {
          const account = decodeURIComponent(cols[0]).trim();
          const asset = decodeURIComponent(cols[1]).trim();
          const expectedDelta = decodeURIComponent(cols[2]).trim();
          if (account || asset || expectedDelta) {
            expectations.push({ id: `exp-${idx + 1}`, account, asset, expectedDelta });
          }
        } catch {
          // Ignore malformed percent-encoding
        }
      }
    });
  }
  return { signature, expectations };
}
