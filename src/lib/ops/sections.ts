/**
 * The Operations workspace's section vocabulary, shared by the shell and the
 * panels that can send an operator to another section (Event Centre, Handover
 * Centre). Labels are bilingual and live with the ids so a section cannot be
 * added to the shell and forgotten by the palette.
 */

export const OPS_SECTIONS = [
  "overview",
  "journeys",
  "queues",
  "directory",
  "policies",
  "events",
  "analytics",
  "governance",
  "integrations",
  "platform",
  "handover",
] as const;

export type OpsSection = (typeof OPS_SECTIONS)[number];

export interface OpsSectionMeta {
  id: OpsSection;
  label: string;
  labelAr: string;
  /** Which nav group it belongs to. */
  group: "operate" | "administer" | "assure";
}

export const OPS_SECTION_META: OpsSectionMeta[] = [
  { id: "overview", label: "Overview", labelAr: "نظرة عامة", group: "operate" },
  { id: "journeys", label: "Journey management", labelAr: "إدارة الرحلة", group: "operate" },
  { id: "queues", label: "Work queues", labelAr: "قوائم العمل", group: "operate" },
  { id: "directory", label: "Service directory", labelAr: "دليل الخدمات", group: "operate" },
  {
    id: "policies",
    label: "Policy administration",
    labelAr: "إدارة السياسات",
    group: "administer",
  },
  { id: "events", label: "Event Centre", labelAr: "مركز الأحداث", group: "assure" },
  { id: "analytics", label: "Analytics", labelAr: "التحليلات", group: "assure" },
  { id: "governance", label: "Governance", labelAr: "الحوكمة", group: "assure" },
  { id: "integrations", label: "Integrations", labelAr: "التكامل", group: "operate" },
  {
    id: "platform",
    label: "Platform administration",
    labelAr: "إدارة المنصة",
    group: "administer",
  },
  { id: "handover", label: "Handover Centre", labelAr: "مركز التسليم", group: "assure" },
];
