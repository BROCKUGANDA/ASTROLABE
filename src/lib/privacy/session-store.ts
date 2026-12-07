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

const revokedBefore = new Map<string, number>();

/**
 * Refuse every session for this subject that was minted at or before the
 * given instant.
 *
 * @param revokedAtMs the sign-out instant, in milliseconds.
 */
export function revokeSessionsFor(sub: string, revokedAtMs: number = Date.now()): void {
  const existing = revokedBefore.get(sub);
  // Never move the boundary backwards: a later sign-out is the later truth.
  revokedBefore.set(sub, existing === undefined ? revokedAtMs : Math.max(existing, revokedAtMs));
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
