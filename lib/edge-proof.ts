
export const EDGE_PROOF_HEADER = "x-startline-edge";

export function constantTimeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

export function edgeSecret(): string | null {
  const secret = process.env.EDGE_SHARED_SECRET?.trim();
  return secret ? secret : null;
}

export function hasEdgeProof(headers: Headers): boolean {
  const secret = edgeSecret();
  if (!secret) return false;
  const sent = headers.get(EDGE_PROOF_HEADER);
  return sent != null && constantTimeEqual(sent, secret);
}

const DIRECT_ORIGIN_PATHS = ["/api/internal/"];

export function edgeProofMissing(pathname: string, headers: Headers): boolean {
  if (!edgeSecret()) return false;
  if (DIRECT_ORIGIN_PATHS.some((prefix) => pathname.startsWith(prefix))) return false;
  return !hasEdgeProof(headers);
}
