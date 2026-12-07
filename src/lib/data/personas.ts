/**
 * ASTROLABE — synthetic demo personas.
 *
 * One list, two consumers: the sign-in screen offers these people as the
 * demo entry point, and the console's scenario picker switches between them.
 * They used to live inside the page component, which meant the sign-in screen
 * and the picker could drift apart; there is now exactly one list.
 *
 * Every record here is fictional. The demo is the product's public face, so
 * it is labelled as synthetic wherever it is offered — a public visitor must
 * never be able to mistake a demo persona for a colleague.
 */

export interface DemoPersona {
  id: string;
  name: string;
  nameAr: string;
  /** Short journey description, e.g. "Onboarding · Day 5". */
  journey: string;
  journeyAr: string;
  location: string;
}

export const DEMO_PERSONAS: DemoPersona[] = [
  {
    id: "E-1042",
    name: "Maria Santos",
    nameAr: "ماريا سانتوس",
    journey: "Onboarding · Day 5",
    journeyAr: "تهيئة · اليوم الخامس",
    location: "DXB",
  },
  {
    id: "E-1043",
    name: "Daniel Okonkwo",
    nameAr: "دانيال أوكونكو",
    journey: "Onboarding · Visa",
    journeyAr: "تهيئة · التأشيرة",
    location: "DXB",
  },
  {
    id: "E-1044",
    name: "Aisha Rahman",
    nameAr: "عائشة الرحمن",
    journey: "Mobility · Effective",
    journeyAr: "نقل داخلي · ساري",
    location: "AUH",
  },
  {
    id: "E-1045",
    name: "James Park",
    nameAr: "جيمس بارك",
    journey: "Onboarding · Day 1",
    journeyAr: "تهيئة · اليوم الأول",
    location: "DXB",
  },
  {
    id: "E-1046",
    name: "Sara Kovač",
    nameAr: "سارة كوفاتش",
    journey: "Mobility · Handover",
    journeyAr: "نقل داخلي · التسليم",
    location: "DXB",
  },
  // The brief's hidden scenario. Without this row neither the header
  // picker nor ⌘K could reach her, and she is the only carrier of the EN
  // family, the duplicate/ownerless requests and the leave-window pause.
  {
    id: "E-1047",
    name: "Nadia Haddad",
    nameAr: "نادية حداد",
    journey: "Onboarding · Visa stalled",
    journeyAr: "تهيئة · تعثر التأشيرة",
    location: "DXB",
  },
];

/** The consoles the demo can open, beyond the employee journey itself. */
export const DEMO_CONSOLES = [
  { id: "hrbp", label: "HRBP", labelAr: "شريك الموارد" },
  { id: "manager", label: "Manager", labelAr: "مدير" },
  { id: "service_owner", label: "Service owner", labelAr: "مالك الخدمة" },
  { id: "admin", label: "Operations", labelAr: "العمليات" },
  { id: "judge", label: "Judge", labelAr: "قاضٍ" },
] as const;

export type DemoConsoleId = (typeof DEMO_CONSOLES)[number]["id"];
