"use client";

/** Shared status chips for the mobility surfaces (HRBP workbench + employee). */

import { mobilityDueChip } from "@/lib/mobility/labels";

export function Chip({ label, tone }: { label: string; tone: string }) {
  return (
    <span
      className="inline-flex items-center h-5 px-2 rounded-full text-[10px] font-semibold uppercase tracking-wide whitespace-nowrap"
      style={{ background: "var(--surface-2)", color: tone, border: `1px solid ${tone}` }}
    >
      {label}
    </span>
  );
}

export function DueChip({
  dueAt,
  asOf,
  done,
  ar,
}: {
  dueAt: string | null;
  asOf: string;
  done: boolean;
  ar: boolean;
}) {
  const due = mobilityDueChip(dueAt, asOf, done, ar);
  return <Chip label={due.label} tone={due.tone} />;
}
