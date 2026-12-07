/**
 * ASTROLABE — the honest label for a simulated action.
 *
 * Several surfaces in this build do their work in the browser and nowhere
 * else: a manager's outline, a service owner's weekly capacity, a digest
 * that has no mail server behind it. Those actions are real *in the sense
 * the interface shows* — the state changes on screen — but they are not
 * written to a system of record, and a toast that says "saved" or "sent"
 * is a claim the platform cannot back.
 *
 * So a toast that describes such an action says so in the same breath. The
 * rule this file encodes:
 *
 *   IF THE ACTION IS NOT WRITTEN ANYWHERE, THE TOAST SAYS SO.
 *
 * The wording is deliberately plain. "Prototype" is not a euphemism for
 * "broken": it tells an operator exactly what to trust and what not to.
 */

export interface SimulatedNote {
  /** The short clause appended to a toast description. */
  text: string;
}

/**
 * The note appended to an action that only changed this session.
 *
 * `subject` names what was not done — "sent", "scheduled", "saved" — so
 * the sentence is specific rather than a generic disclaimer.
 */
export function simulatedNote(
  ar: boolean,
  subject: { en: string; ar: string },
): string {
  return ar
    ? `محاكاة: ${subject.ar} — سُجّل في هذه الجلسة فقط، ولم يُرسل إلى أي نظام.`
    : `Prototype: ${subject.en} — recorded in this session only; nothing was sent to a system of record.`;
}
