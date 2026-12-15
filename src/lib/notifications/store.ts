/**
 * ASTROLABE — Notifications store (in-memory, prototype only)
 * ------------------------------------------------------------
 * PRD §07 — fewest notifications that keep a journey moving.
 * Bundled into one daily digest unless genuinely urgent.
 * Quiet hours respected in the employee's timezone.
 * One kill switch stops all outbound notifications instantly.
 *
 * This module is the single source of truth shared between the
 * GET /api/v1/notifications route and the POST /api/v1/notifications/action
 * route. State is in-memory and resets on server restart — by design
 * for the synthetic prototype.
 */
import { NOW, employees } from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";
import {
  QUIET_HOURS,
  decideDelivery,
  defaultPreferences,
  isOnLeave,
  isWithinQuietHours,
  type DeliveryDecision,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  type QuietHoursConfig,
} from "@/lib/notifications/policy";

export type NotificationType =
  "step_due" | "step_late" | "request_update" | "escalation" | "pulse_prompt" | "digest" | "system";

export type NotificationPriority = "urgent" | "normal" | "low";

export type NotificationCategory = "journey" | "request" | "hrbp" | "pulse" | "system";

export type NotificationView = "today" | "journey" | "ask" | "requests" | "me";

export interface NotificationAction {
  label: string;
  labelAr: string;
  view: NotificationView;
  stepKey?: string;
}

export interface Notification {
  id: string;
  employeeId: string;
  type: NotificationType;
  priority: NotificationPriority;
  title: string;
  titleAr: string;
  body: string;
  bodyAr: string;
  action?: NotificationAction;
  createdAt: string; // ISO UTC
  readAt?: string; // ISO UTC
  snoozedUntil?: string; // ISO UTC
  archivedAt?: string; // ISO UTC
  category: NotificationCategory;
}

export interface QuietHours {
  start: string;
  end: string;
  tz: string;
}

export interface DigestConfig {
  enabled: boolean;
  scheduledAt: string;
}

export interface NotificationsEnvelope {
  items: Notification[];
  quietHours: QuietHoursConfig;
  killSwitch: boolean;
  digest: DigestConfig;
  preferences: NotificationPreferences;
  /** Held messages waiting for the digest (never silently dropped). */
  pendingDigest: number;
  quietHoursActive: boolean;
  onLeave: boolean;
  deliveryLog: DeliveryRecord[];
}

/* ---------- helpers ---------- */

function iso(offsetHoursFromNow: number): string {
  return new Date(NOW.getTime() + offsetHoursFromNow * 3600 * 1000).toISOString();
}

/* ---------- base synthetic notifications for E-1042 (Maria Santos) ----------
 * Maria is on day 5 of onboarding. Her laptop (IT-KIT) is 3 days late.
 * Induction completed yesterday. Buddy assignment pending HR. Training
 * blocked on access provisioning. Pulse check available. Fatima (HRBP)
 * just claimed her case.
 *
 * Plain-language copy per PRD §28 — "Your laptop is 3 days late" not
 * "SLA breach on IT-KIT-02".
 */
const BASE_NOTIFICATIONS: Notification[] = [
  {
    id: "N-1042-01",
    employeeId: "E-1042",
    type: "step_late",
    priority: "urgent",
    title: "Your laptop is 3 days late",
    titleAr: "حاسوبك المحمول متأخر 3 أيام",
    body: "We ordered it on Tuesday. IT has it now and it should ship to your desk today. If it hasn't arrived by 5pm, tap below and we'll nudge IT for you.",
    bodyAr:
      "طلبناه يوم الثلاثاء. قسم تقنية المعلومات لديه الآن، ومن المفترض أن يصل إلى مكتبك اليوم. إن لم يصل بحلول الساعة الخامسة مساءً، اضغط أدناه وسنذكّر تقنية المعلومات نيابة عنك.",
    action: { label: "See the request", labelAr: "اعرض الطلب", view: "requests" },
    createdAt: iso(-2),
    category: "request",
  },
  {
    id: "N-1042-02",
    employeeId: "E-1042",
    type: "escalation",
    priority: "normal",
    title: "Fatima in HR claimed your case",
    titleAr: "تولّت فاطمة من الموارد البشرية قضيتك",
    body: "She's your named contact now. Expect a message from her today. You can see her details and reach out any time from your Me tab.",
    bodyAr:
      "هي جهة اتصالك المسمّاة الآن. انتظر رسالة منها اليوم. يمكنك الاطلاع على تفاصيلها والتواصل معها في أي وقت من تبويب حسابي.",
    action: { label: "See Fatima's details", labelAr: "تفاصيل فاطمة", view: "me" },
    createdAt: iso(-3),
    category: "hrbp",
  },
  {
    id: "N-1042-03",
    employeeId: "E-1042",
    type: "pulse_prompt",
    priority: "normal",
    title: "Pulse check available — 2 questions, only if you want to",
    titleAr: "فحص النبض متاح — سؤالان، فقط إن رغبت",
    body: "A quick read on how your first week is going. Skipped answers are never held against you. Pulse stays off until you say yes.",
    bodyAr:
      "قراءة سريعة لكيفية سير أسبوعك الأول. الإجابات المتخطّاة لا تُستخدم ضدّك أبداً. يبقى فحص النبض متوقّفاً حتى توافق.",
    action: { label: "Open pulse check", labelAr: "افتح فحص النبض", view: "today" },
    createdAt: iso(-4),
    category: "pulse",
  },
  {
    id: "N-1042-04",
    employeeId: "E-1042",
    type: "step_due",
    priority: "normal",
    title: "Buddy assignment pending HR",
    titleAr: "تعيين الرفيق معلّق لدى الموارد البشرية",
    body: "We asked HR to pair you with a buddy for your first month. This usually takes a day. You don't need to do anything — we'll let you know when it's done.",
    bodyAr:
      "طلبنا من الموارد البشرية إقرانك برفيق خلال شهرك الأول. يستغرق هذا عادةً يوماً. لا تحتاج لفعل أي شيء — سنخبرك عند الانتهاء.",
    action: { label: "See your journey", labelAr: "اعرض رحلتك", view: "journey" },
    createdAt: iso(-5),
    category: "journey",
  },
  {
    id: "N-1042-05",
    employeeId: "E-1042",
    type: "digest",
    priority: "low",
    title: "Daily digest: 2 items need your attention",
    titleAr: "ملخّص اليوم: عنصران بحاجة لاهتمامك",
    body: "Your laptop is late and your buddy is pending. Nothing else needs you today. We'll only message you again if something changes.",
    bodyAr: "حاسوبك متأخر ورفيقك معلّق. لا شيء آخر يحتاجك اليوم. لن نراسلك إلا إذا تغيّر شيء.",
    action: { label: "Open today", labelAr: "افتح اليوم", view: "today" },
    createdAt: iso(-1),
    category: "system",
  },
  {
    id: "N-1042-06",
    employeeId: "E-1042",
    type: "step_due",
    priority: "normal",
    title: "Training booking opens once access is provisioned",
    titleAr: "يُفتح حجز التدريب بمجرد توفير الوصول",
    body: "You can't book safety training until IT finishes your system access. We're watching that for you and will ping you the moment it clears.",
    bodyAr:
      "لا يمكنك حجز تدريب السلامة حتى يكمل تقنية المعلومات وصولك للأنظمة. نراقب ذلك من أجلك وسننبّهك فور اكتماله.",
    action: { label: "See your journey", labelAr: "اعرض رحلتك", view: "journey" },
    createdAt: iso(-30),
    category: "journey",
  },
  {
    id: "N-1042-07",
    employeeId: "E-1042",
    type: "request_update",
    priority: "normal",
    title: "Induction completed — well done",
    titleAr: "اكتمل التعريف — أحسنت",
    body: "Yesterday's induction is marked complete in your journey. One step closer to your role.",
    bodyAr: "تمّ وضع علامة اكتمل على تعريف الأمس في رحلتك. خطوة واحدة أقرب إلى دورك.",
    createdAt: iso(-26),
    readAt: iso(-25),
    category: "journey",
  },
  {
    id: "N-1042-08",
    employeeId: "E-1042",
    type: "system",
    priority: "low",
    title: "Welcome to ASTROLABE — your journey companion",
    titleAr: "مرحباً بك في ASTROLABE — رفيق رحلتك",
    body: "We're here to help you find your next step, ask a policy question, or just see where you stand. Ask us anything — every answer cites its source.",
    bodyAr:
      "نحن هنا لمساعدتك في إيجاد خطوتك التالية، أو طرح سؤال سياسات، أو رؤية أين تقف. اسألنا أي شيء — كل إجابة تستشهد بمصدرها.",
    createdAt: iso(-240),
    readAt: iso(-239),
    archivedAt: iso(-100),
    category: "system",
  },
];

/* ---------- in-memory mutation state (prototype only) ---------- */

interface Mutation {
  readAt?: string;
  snoozedUntil?: string;
  archivedAt?: string;
}

const mutations = new Map<string, Mutation>();
let killSwitchEnabled = false;

/* ---------- delivery governance (prototype in-memory, like the inbox) ---------- */

export type DeliveryStatus = "delivered" | "suppressed";

export interface DeliveryRecord {
  id: string;
  employeeId: string;
  at: string;
  type: NotificationType;
  category: NotificationCategory;
  priority: NotificationPriority;
  status: DeliveryStatus;
  /** Why: quiet_hours, employee_on_leave, category_opted_out, rate_capped, kill_switch … */
  reasons: string[];
  notificationId: string | null;
}

const preferences = new Map<string, NotificationPreferences>();
const pendingDigest = new Map<string, NewNotification[]>();
const deliveryRecords: DeliveryRecord[] = [];
let deliverySeq = 0;
const DELIVERY_LOG_LIMIT = 500;

export function getPreferences(employeeId: string): NotificationPreferences {
  const stored = preferences.get(employeeId);
  if (!stored) return defaultPreferences();
  return { ...stored, categories: { ...stored.categories } };
}

export function updatePreferences(
  employeeId: string,
  patch: NotificationPreferencesPatch,
): NotificationPreferences {
  const current = getPreferences(employeeId);
  const next: NotificationPreferences = {
    categories: { ...current.categories, ...(patch.categories ?? {}) },
    quietHours: patch.quietHours ?? current.quietHours,
    digest: patch.digest ?? current.digest,
  };
  preferences.set(employeeId, next);
  // Preferences are an employee's own settings, not session state: they are
  // written through the durable seam so a restart does not silently reset
  // quiet hours, opt-outs or the digest choice.
  persistRecord("notification_prefs", employeeId, next);
  return next;
}

/** Boot restore: replace the in-memory preferences with the durable rows. */
export function restorePreferences(
  rows: { employeeId: string; prefs: NotificationPreferences }[],
): number {
  preferences.clear();
  for (const row of rows) {
    if (typeof row.employeeId !== "string" || !row.prefs) continue;
    preferences.set(row.employeeId, {
      categories: { ...row.prefs.categories },
      quietHours: row.prefs.quietHours,
      digest: row.prefs.digest,
    });
  }
  return preferences.size;
}

/** Delivery attempts for one employee (or all), newest first. */
export function deliveryLog(employeeId?: string): DeliveryRecord[] {
  return deliveryRecords
    .filter((r) => (employeeId ? r.employeeId === employeeId : true))
    .slice()
    .reverse()
    .map((r) => ({ ...r, reasons: [...r.reasons] }));
}

/** Held messages for an employee, oldest first. */
export function pendingDigestItems(employeeId: string): NewNotification[] {
  return (pendingDigest.get(employeeId) ?? []).map((n) => ({ ...n }));
}

function deliveredInLastHour(employeeId: string, now: Date): number {
  const cutoff = now.getTime() - 3600_000;
  return deliveryRecords.filter(
    (r) =>
      r.employeeId === employeeId && r.status === "delivered" && new Date(r.at).getTime() > cutoff,
  ).length;
}

function recordDelivery(
  input: Pick<NewNotification, "employeeId" | "type" | "category" | "priority">,
  at: string,
  status: DeliveryStatus,
  reasons: string[],
  notificationId: string | null,
): DeliveryRecord {
  deliverySeq += 1;
  const record: DeliveryRecord = {
    id: `DLV-${String(deliverySeq).padStart(6, "0")}`,
    employeeId: input.employeeId,
    at,
    type: input.type,
    category: input.category,
    priority: input.priority ?? "normal",
    status,
    reasons,
    notificationId,
  };
  deliveryRecords.push(record);
  if (deliveryRecords.length > DELIVERY_LOG_LIMIT) deliveryRecords.shift();
  persistRecord("notification_inbox", `delivery:${record.id}`, record);
  return record;
}

export interface DeliveryOutcome {
  notification: Notification | null;
  status: "delivered" | "suppressed" | "kill_switch";
  reasons: string[];
  heldForDigest: boolean;
  decision?: DeliveryDecision;
}

/**
 * The governed delivery path: apply the employee's context and preferences,
 * deliver or hold, and record the decision either way. `pushNotification`
 * is the compatibility wrapper for callers that only need the notification.
 */
export function deliverNotification(input: NewNotification): DeliveryOutcome {
  const at = NOW;
  const atIso = input.createdAt ?? at.toISOString();

  if (killSwitchEnabled) {
    recordDelivery(input, atIso, "suppressed", ["kill_switch"], null);
    return {
      notification: null,
      status: "kill_switch",
      reasons: ["kill_switch"],
      heldForDigest: false,
    };
  }

  const employee = employees.find((e) => e.id === input.employeeId);
  const quiet: QuietHoursConfig = {
    ...QUIET_HOURS,
    tz: employee?.timezone ?? QUIET_HOURS.tz,
  };
  const employeePreferences = getPreferences(input.employeeId);
  const decision = decideDelivery({
    now: at,
    type: input.type,
    category: input.category,
    priority: input.priority ?? "normal",
    onLeave: isOnLeave(at, employee?.leaveWindows),
    quiet,
    preferences: employeePreferences,
    deliveredLastHour: deliveredInLastHour(input.employeeId, at),
  });

  if (!decision.deliver) {
    if (decision.digest && employeePreferences.digest) {
      const held = pendingDigest.get(input.employeeId) ?? [];
      held.push({ ...input });
      pendingDigest.set(input.employeeId, held);
    }
    recordDelivery(input, atIso, "suppressed", decision.reasons, null);
    return {
      notification: null,
      status: "suppressed",
      reasons: decision.reasons,
      heldForDigest: decision.digest && employeePreferences.digest,
      decision,
    };
  }

  const notification = emitNotification(input, atIso);
  recordDelivery(input, atIso, "delivered", decision.reasons, notification.id);
  return {
    notification,
    status: "delivered",
    reasons: decision.reasons,
    heldForDigest: false,
    decision,
  };
}

function emitNotification(input: NewNotification, atIso: string): Notification {
  emittedSeq += 1;
  const notification: Notification = {
    id: `N-EM-${input.employeeId}-${emittedSeq}`,
    employeeId: input.employeeId,
    type: input.type,
    priority: input.priority ?? "normal",
    title: input.title,
    titleAr: input.titleAr,
    body: input.body,
    bodyAr: input.bodyAr,
    action: input.action,
    createdAt: atIso,
    category: input.category,
  };
  emitted.push(notification);
  persistRecord("notification_inbox", notification.id, notification);
  return notification;
}

/**
 * Release an employee's held messages as one digest. Returns null when
 * nothing is held (or the kill switch is on, in which case the messages stay
 * held rather than being lost). The digest itself is a system message.
 */
export function flushDigest(employeeId: string, now: Date = NOW): Notification | null {
  const held = pendingDigest.get(employeeId) ?? [];
  if (held.length === 0 || killSwitchEnabled) return null;
  const atIso = now.toISOString();
  const notification = emitNotification(
    {
      employeeId,
      type: "digest",
      priority: "low",
      category: "system",
      title: `Digest: ${held.length} update${held.length === 1 ? "" : "s"} held for you`,
      titleAr: `ملخّص: ${held.length} تحديثات مؤجلة لك`,
      body: held
        .slice(0, 5)
        .map((h) => h.title)
        .join(" · "),
      bodyAr: held
        .slice(0, 5)
        .map((h) => h.titleAr)
        .join(" · "),
    },
    atIso,
  );
  pendingDigest.set(employeeId, []);
  recordDelivery(
    { employeeId, type: "digest", category: "system", priority: "low" },
    atIso,
    "delivered",
    ["digest_release"],
    notification.id,
  );
  return notification;
}

/** Test hook: reset the inbox and every governance structure. */
export function clearNotificationsForTesting(): void {
  mutations.clear();
  emitted.length = 0;
  emittedSeq = 0;
  killSwitchEnabled = false;
  preferences.clear();
  pendingDigest.clear();
  deliveryRecords.length = 0;
  deliverySeq = 0;
}

/* ---------- server-emitted notifications (prototype only) ----------
 * Anything the server decides the employee must be told — an escalation packet
 * being created, a case moving to a backup owner — lands here, in the same store
 * the inbox reads. A toast on a screen is not a notification: it disappears, it
 * is not in the inbox, and nothing can prove it happened.
 */
const emitted: Notification[] = [];
let emittedSeq = 0;

export interface NewNotification {
  employeeId: string;
  type: NotificationType;
  priority?: NotificationPriority;
  category: NotificationCategory;
  title: string;
  titleAr: string;
  body: string;
  bodyAr: string;
  action?: NotificationAction;
  createdAt?: string;
}

/**
 * Append one notification for an employee, through the delivery policy.
 * Returns null when the message was suppressed (kill switch, quiet hours,
 * leave, opt-out or the hourly cap) — held messages are not lost, they wait
 * in the digest. Callers that need the reason use `deliverNotification`.
 */
export function pushNotification(input: NewNotification): Notification | null {
  return deliverNotification(input).notification;
}

/** Everything emitted by the server for an employee, newest first. */
export function emittedNotifications(employeeId: string): Notification[] {
  return emitted
    .filter((n) => n.employeeId === employeeId)
    .map((n) => {
      const m = mutations.get(n.id);
      return m ? { ...n, ...m } : n;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getNotifications(employeeId: string): Notification[] {
  return [...BASE_NOTIFICATIONS, ...emitted]
    .filter((n) => n.employeeId === employeeId)
    .map((n) => {
      const m = mutations.get(n.id);
      return m ? { ...n, ...m } : n;
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function isKillSwitchOn(): boolean {
  return killSwitchEnabled;
}

export function setKillSwitch(enabled: boolean): void {
  killSwitchEnabled = enabled;
}

function persistMutation(id: string): void {
  const mutation = mutations.get(id);
  if (mutation) persistRecord("notification_inbox", `mutation:${id}`, mutation);
}

export function markRead(id: string): string {
  const at = NOW.toISOString();
  const cur = mutations.get(id) ?? {};
  mutations.set(id, { ...cur, readAt: at });
  persistMutation(id);
  return at;
}

export function snooze(id: string, hours: number): string {
  const at = NOW.toISOString();
  const snoozedUntil = new Date(NOW.getTime() + hours * 3600 * 1000).toISOString();
  const cur = mutations.get(id) ?? {};
  mutations.set(id, { ...cur, snoozedUntil });
  persistMutation(id);
  return at;
}

export function archive(id: string): string {
  const at = NOW.toISOString();
  const cur = mutations.get(id) ?? {};
  mutations.set(id, { ...cur, archivedAt: at });
  persistMutation(id);
  return at;
}

/**
 * Erase one employee's inbox copies and delivery records (erasure request).
 * Durable rows are overwritten with a null tombstone rather than left in
 * place: an erasure that only clears memory is not an erasure.
 */
export function eraseNotificationsFor(employeeId: string): number {
  let removed = 0;
  for (let i = emitted.length - 1; i >= 0; i--) {
    if (emitted[i].employeeId !== employeeId) continue;
    persistRecord("notification_inbox", emitted[i].id, null);
    emitted.splice(i, 1);
    removed += 1;
  }
  for (let i = deliveryRecords.length - 1; i >= 0; i--) {
    if (deliveryRecords[i].employeeId !== employeeId) continue;
    persistRecord("notification_inbox", `delivery:${deliveryRecords[i].id}`, null);
    deliveryRecords.splice(i, 1);
  }
  pendingDigest.delete(employeeId);
  return removed;
}

/** Retention purge: drop delivery records older than the cutoff. */
export function pruneDeliveriesBefore(cutoffMs: number): number {
  let removed = 0;
  for (let i = deliveryRecords.length - 1; i >= 0; i--) {
    if (new Date(deliveryRecords[i].at).getTime() >= cutoffMs) continue;
    persistRecord("notification_inbox", `delivery:${deliveryRecords[i].id}`, null);
    deliveryRecords.splice(i, 1);
    removed += 1;
  }
  return removed;
}

/**
 * Boot restore of the inbox side: emitted notifications, delivery records
 * and read/snooze/archive mutations. The pack's BASE_NOTIFICATIONS are the
 * seed and are not replayed here.
 */
export function restoreInbox(rows: { key: string; payload: unknown }[]): {
  notifications: number;
  deliveries: number;
  mutations: number;
} {
  let notifications = 0;
  let deliveries = 0;
  let mutationsRestored = 0;
  for (const row of rows) {
    // A null payload is a tombstone: the record was erased, and the durable
    // row is kept only as the proof that its key was overwritten.
    if (row.payload === null || row.payload === undefined) continue;
    if (row.key.startsWith("delivery:")) {
      deliveryRecords.push(row.payload as DeliveryRecord);
      deliveries += 1;
    } else if (row.key.startsWith("mutation:")) {
      mutations.set(row.key.slice("mutation:".length), row.payload as Mutation);
      mutationsRestored += 1;
    } else {
      emitted.push(row.payload as Notification);
      notifications += 1;
    }
  }
  const maxSeq = (ids: string[], prefix: RegExp): number =>
    ids.reduce((max, id) => {
      const m = prefix.exec(id);
      const n = m ? Number(m[1]) : 0;
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
  emittedSeq = Math.max(
    emittedSeq,
    maxSeq(
      emitted.map((n) => n.id),
      /-(\d+)$/,
    ),
  );
  deliverySeq = Math.max(
    deliverySeq,
    maxSeq(
      deliveryRecords.map((r) => r.id),
      /-(\d+)$/,
    ),
  );
  return { notifications, deliveries, mutations: mutationsRestored };
}
