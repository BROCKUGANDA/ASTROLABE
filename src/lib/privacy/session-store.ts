/**
 * Server-side session revocation store. A route file may only export handlers,
 * so the shared bits live here.
 *
 * Sign-out marks a subject's issue-time boundary: any session minted at or
 * before that instant is refused, which is what makes "expire sessions
 * everywhere, including open tabs" true rather than aspirational (PRD §14-273).
 *
 * The boundary is in milliseconds, because the order of two events inside the
 * same second matters here. With whole seconds, "sign out everywhere" either
 * left a session minted in the same second alive, or — the bug this replaces —
 * refused the person's very next sign-in: they signed out, they signed back
 * in, and the platform told them they were not signed in. A session minted
 * after the sign-out carries a later millisecond and is honoured; one minted
 * before it is refused. Sessions minted before this change carry no
 * millisecond stamp, so they fall back to whole seconds.
 */

import { persistRecord } from "@/lib/persistence/durable";

const revokedBefore = new Map<string, number>();

/**
 * Refuse every session for this subject that was minted at or before the
 * given instant.
 *
 * The boundary is durable: a restart must not resurrect a session that was
 * signed out, and a SCIM deprovisioning must keep holding after boot.
 *
 * @param revokedAtMs the sign-out instant, in milliseconds.
 */
export function revokeSessionsFor(sub: string, revokedAtMs: number = Date.now()): void {
  const existing = revokedBefore.get(sub);
  // Never move the boundary backwards: a later sign-out is the later truth.
  const next = existing === undefined ? revokedAtMs : Math.max(existing, revokedAtMs);
  revokedBefore.set(sub, next);
  persistRecord("session_revocation", sub, { sub, revokedBeforeMs: next });
}

/** Boot restore: replace the in-memory boundary map with the durable rows. */
export function restoreRevocations(rows: { sub: string; revokedBeforeMs: number }[]): number {
  revokedBefore.clear();
  for (const row of rows) {
    if (typeof row.sub !== "string" || typeof row.revokedBeforeMs !== "number") continue;
    const existing = revokedBefore.get(row.sub);
    revokedBefore.set(
      row.sub,
      existing === undefined ? row.revokedBeforeMs : Math.max(existing, row.revokedBeforeMs),
    );
  }
  return revokedBefore.size;
}

/** Every boundary, for the durable rehydrate log and tests. */
export function revokedBoundaries(): { sub: string; revokedBeforeMs: number }[] {
  return [...revokedBefore.entries()].map(([sub, revokedBeforeMs]) => ({ sub, revokedBeforeMs }));
}

export function clearRevocationsForTesting(): void {
  revokedBefore.clear();
}

export function isRevoked(session: {
  sub: string;
  issuedAt: number;
  issuedAtMs?: number;
}): boolean {
  const mark = revokedBefore.get(session.sub);
  if (mark === undefined) return false;
  const issuedAtMs = session.issuedAtMs ?? session.issuedAt * 1000;
  return issuedAtMs <= mark;
}
