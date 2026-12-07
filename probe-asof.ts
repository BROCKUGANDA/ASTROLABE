import { pulseResponses, employees } from "./src/lib/data/pack";
import { assess, packData } from "./src/lib/engine/engine";
import { engineNow } from "./src/lib/engine/engine";
import { CLOCK } from "./tests/engine/world";

const maria = employees.find((e) => e.id === "E-1042")!;
const before = assess(maria, CLOCK, packData());
console.log("frozen now:", engineNow().toISOString());
console.log("before:", before.band, before.score, before.signals.map((s) => s.code).join(","));

// Exactly what the pulse route does: engineNow() stamp.
pulseResponses.push({
  id: "PS-probe",
  employeeId: "E-1042",
  stage: "first_week",
  score: 4,
  consentId: "CN-001",
  createdAt: engineNow().toISOString(),
});

const after = assess(maria, CLOCK, packData());
console.log("after :", after.band, after.score, after.signals.map((s) => s.code).join(","));
console.log("changed:", JSON.stringify(before.signals.map((s) => s.code)) !== JSON.stringify(after.signals.map((s) => s.code)));
