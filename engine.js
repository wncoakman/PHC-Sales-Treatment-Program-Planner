// Treatment-plan rules. Pure functions, no DOM: runs in the browser and under `node --test`.

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthName = (m) => MONTHS[(m - 1 + 12) % 12];

/** Library grouping (all option kinds). */
export const MITIGATIONS = [
  ["diagnostic", "Diagnosis & monitoring"],
  ["chemical", "Chemical"],
  ["cultural", "Cultural"],
  ["mechanical", "Mechanical / sanitation"],
  ["removal", "Removal / replacement"],
];

const CHEMICAL_TYPES = new Set(["foliar", "dormantOil", "barkSpray", "basalBark", "soilDrench", "microInjection", "macroInjection", "granular", "cutSurface", "bioDrench"]);
const SPRAY_TYPES = new Set(["foliar", "dormantOil", "barkSpray"]);
const ENCLOSED_TYPES = new Set(["microInjection", "macroInjection"]);
const NEONICS = ["imidacloprid", "dinotefuran", "acetamiprid", "clothianidin", "thiamethoxam"];
const POLLINATOR_HAZARDS = [...NEONICS, "bifenthrin", "permethrin", "pyrethroid", "carbaryl", "spinosad", "abamectin", "pyriproxyfen"];
const AQUATIC_HAZARDS = ["bifenthrin", "fluopyram", "permethrin", "pyrethroid", "pyrethrins", "chlorantraniliprole", "chlorothalonil", "diflubenzuron", "copper", "carbaryl", "abamectin", "mancozeb", "pyraclostrobin", "trifloxystrobin"];

export function mitigationOf(applicationTypeId) {
  if (CHEMICAL_TYPES.has(applicationTypeId)) return "chemical";
  if (applicationTypeId === "pruning" || applicationTypeId === "mechanical") return "mechanical";
  if (applicationTypeId === "diagnostic") return "diagnostic";
  if (applicationTypeId === "replacement") return "removal";
  return "cultural";
}

/** Compact month ranges: [11,12,1,2] -> "Nov–Feb"; [3,4,5,9,10] -> "Mar–May, Sep–Oct". */
export function describeMonths(months = []) {
  const set = new Set(months);
  if (set.size === 0) return "Any time";
  if (set.size === 12) return "Year-round";
  const runs = [];
  for (let m = 1; m <= 12; m++) {
    // Runs start where the previous month is absent, so wrap-around ranges stay together.
    if (!set.has(m) || set.has(m === 1 ? 12 : m - 1)) continue;
    let end = m;
    while (set.has((end % 12) + 1)) end = (end % 12) + 1;
    runs.push(m === end ? monthName(m) : `${monthName(m)}–${monthName(end)}`);
  }
  return runs.join(", ");
}

export function describeVisits(s) {
  if (!s) return "";
  const n = s.visitsMin === s.visitsMax ? `${s.visitsMin}` : `${s.visitsMin}–${s.visitsMax}`;
  return `${n} application${s.visitsMax === 1 ? "" : "s"}`;
}

export function indexKb(kb) {
  const by = (list) => Object.fromEntries(list.map((x) => [x.id, x]));
  return {
    ...kb,
    conditionById: by(kb.conditions),
    hostById: by(kb.hosts),
    typeById: by(kb.applicationTypes),
    categoryById: by(kb.categories),
    jurisdictionById: by(kb.jurisdictions),
  };
}

/** Problems for a host: { common: recorded on this host, general: broad-host-range and abiotic }. */
export function problemsForHost(kb, hostId) {
  const common = kb.conditions.filter((c) => c.hostIds.includes(hostId));
  const general = kb.conditions.filter((c) => c.generalist && !c.hostIds.includes(hostId));
  return { common, general };
}

export function matchesQuery(c, q) {
  if (!q) return true;
  q = q.toLowerCase();
  return [c.name, c.scientificName || "", ...c.symptoms].some((s) => s.toLowerCase().includes(q));
}

const flag = (level, text) => ({ level, text }); // level: info | caution | stop
const blank = (v) => v === undefined || v === null || v === "";

/**
 * One problem on one plant, for an annual program.
 * site:  { jurisdiction: "VA"|"MD"|"DC", nearWater, sensitiveSite, publicProperty }
 * plant: { dbh?, crownLoss? }
 * Diagnostic options are left out: the arborist has already identified the problem.
 */
export function planProblem(kb, condition, site, plant = {}) {
  const juris = kb.jurisdictionById[site.jurisdiction];
  const flags = [];
  const max = condition.maxCrownLossPercent;
  const caution = condition.cautionCrownLossPercent;
  const loss = blank(plant.crownLoss) ? null : Number(plant.crownLoss);

  if (condition.labConfirmation) flags.push(flag("info", "Lab confirmation recommended where symptoms are ambiguous."));
  if (condition.curable === false) flags.push(flag("info", "No cure. Management is suppressive or cultural."));
  const crownStop = max != null && loss != null && loss > max;
  if (crownStop) {
    flags.push(flag("stop", `Crown loss above ${max}%: chemical protection not advised; plan removal.`));
  } else if (caution != null && loss != null && loss > caution) {
    flags.push(flag("caution", `Crown loss above ${caution}%: treatment success declines; VA guidance treats below ${caution}%.`));
  } else if (max != null && loss == null) {
    flags.push(flag("caution", `Enter crown loss: chemical protection is not advised above ${max}%.`));
  }
  if (condition.noTreatmentMonths?.length) {
    flags.push(flag("caution", `No chemical treatment ${describeMonths(condition.noTreatmentMonths)}: ${condition.noTreatmentReason || "outside the effective period."}`));
  }
  for (const r of condition.regulatory || []) {
    if (r.jurisdictions.includes(site.jurisdiction)) flags.push(flag("info", r.text));
  }
  for (const cs of condition.costShare || []) {
    if (cs.jurisdiction === site.jurisdiction) flags.push(costShareFlag(cs, site, plant));
  }
  for (const w of condition.warnings || []) flags.push(flag("caution", w));

  const options = condition.treatments
    .filter((t) => mitigationOf(t.applicationType) !== "diagnostic")
    .map((t) => assessOption(kb, t, condition, site, juris, crownStop, plant));
  return { condition, flags, options, crownStop };
}

// Host-specific contraindications from the reference (option text match → not advised on that host).
const HOST_BLOCKS = [
  { host: "linden", match: ["imidacloprid", "dinotefuran"], text: "Never apply imidacloprid or dinotefuran to linden (Tilia). Use acetamiprid basal bark or a non-neonicotinoid option." },
  { host: "dogwood", match: ["paclobutrazol"], text: "Do not treat dogwood (Cornus) with paclobutrazol." },
  { host: "baldcypress", match: ["horticultural oil", "dormant oil"], text: "Bald cypress is very sensitive to horticultural oil: do not use oil or oil tank mixes." },
];
const EDIBLE_HOSTS = new Set(["peach"]);

function assessOption(kb, t, condition, site, juris, crownStop, plant = {}) {
  const type = kb.typeById[t.applicationType] || { id: t.applicationType, name: t.applicationType };
  const mitigation = mitigationOf(type.id);
  const chemical = mitigation === "chemical";
  const text = [t.title, ...(t.notes || [])].join(" ").toLowerCase();
  const has = (list) => list.some((w) => text.includes(w));
  const flags = [];
  const block = chemical && HOST_BLOCKS.find((b) => b.host === plant.hostId && has(b.match));
  const notAdvised = chemical && (crownStop || !!block);
  if (block) flags.push(flag("stop", block.text));
  if (chemical && EDIBLE_HOSTS.has(plant.hostId) && /not (on )?(edible|fruit)|not where nuts/i.test(text)) {
    flags.push(flag("caution", "Label excludes edible fruit or nut trees. Use only where the crop will not be eaten."));
  }

  if (t.suppressiveOnly) flags.push(flag("info", "Suppressive only; repeat treatments expected."));
  if (t.requiresLicense) flags.push(flag("caution", "Certified applicator required; check restricted-use status."));
  if (chemical) {
    if (has(NEONICS) && site.jurisdiction === "MD" && juris?.neonicotinoid) flags.push(flag("caution", juris.neonicotinoid));
    if (condition.bloomSensitive && has(POLLINATOR_HAZARDS)) {
      flags.push(flag("caution", "Pollinator hazard: do not apply to bee-attractive plants before or during bloom."));
    }
    if (site.nearWater && !ENCLOSED_TYPES.has(type.id)) {
      if (has(AQUATIC_HAZARDS)) flags.push(flag("caution", "Aquatic toxicity: observe label buffers from water."));
      if (juris?.nearWater) flags.push(flag("caution", juris.nearWater));
    }
    if (site.sensitiveSite && juris?.sensitiveSite) flags.push(flag("caution", juris.sensitiveSite));
    if (SPRAY_TYPES.has(type.id)) flags.push(flag("info", "Spray only with wind under 10 mph and temperature under 90°F."));
    if (has(["pyrethroid", "bifenthrin", "permethrin"])) flags.push(flag("info", "Pyrethroids can trigger spider mite flare-ups; monitor after application."));
  }
  return { treatment: t, type, mitigation, chemical, preferred: !!t.preferred, notAdvised, flags };
}

function costShareFlag(cs, site, plant) {
  if (cs.publicOnly && !site.publicProperty) return flag("info", `Cost-share (public land only, not eligible here): ${cs.text}`);
  if (cs.minDBH != null) {
    if (blank(plant.dbh)) return flag("info", `Possible cost-share (needs DBH ≥ ${cs.minDBH} in.): ${cs.text}`);
    if (Number(plant.dbh) < cs.minDBH) return flag("info", `Cost-share not eligible (DBH under ${cs.minDBH} in.): ${cs.text}`);
  }
  return flag("info", `Cost-share eligible: ${cs.text}`);
}

export const SYSTEMIC_TYPES = new Set(["soilDrench", "basalBark", "microInjection", "macroInjection"]);
export const isSystemic = (o) => SYSTEMIC_TYPES.has(o.type.id);

/** Systemic imidacloprid or dinotefuran: always listed first among the recommended options. */
export const isPriorityTreatment = (t) => SYSTEMIC_TYPES.has(t.applicationType) && /imidacloprid|dinotefuran/i.test(t.title);

/**
 * Splits treatments into recommended (systemic imidacloprid/dinotefuran, then the reference's ✓ and ★ options)
 * and alternatives (everything else, plus anything not advised). `advised(t)` defaults to always true.
 */
export function rankTreatments(treatments, advised = () => true) {
  const rank = (t) => (isPriorityTreatment(t) ? 0 : t.default ? 1 : 2);
  const recommended = treatments.filter((t) => advised(t) && (isPriorityTreatment(t) || t.default || t.preferred))
    .sort((a, b) => rank(a) - rank(b) || SYSTEMIC_TYPES.has(b.applicationType) - SYSTEMIC_TYPES.has(a.applicationType));
  return { recommended, alternatives: treatments.filter((t) => !recommended.includes(t)) };
}

/**
 * Options checked by default. Chemical: the recommended (★ or ✓) systemic option when the reference has one
 * (✓ first), otherwise the reference's ✓ program. Cultural practices are listed but left unchecked.
 * Removal is checked only when chemical protection is ruled out.
 */
export function defaultSelection(problem) {
  const chem = problem.options.filter((o) => o.chemical && !o.notAdvised && !o.unavailable);
  const systemic = chem.filter((o) => isSystemic(o) && (o.treatment.default || o.preferred));
  const pick = systemic.length
    ? [systemic.find((o) => o.treatment.default) || systemic.find((o) => o.preferred)]
    : chem.filter((o) => o.treatment.default);
  const removal = problem.crownStop ? problem.options.filter((o) => o.mitigation === "removal") : [];
  const oneOff = problem.options.filter((o) => o.treatment.oneOff);
  return [...pick, ...removal, ...oneOff].map((o) => o.treatment.id);
}

/**
 * plants: [{ uid, hostId, label?, qty?, dbh?, crownLoss?, conditionIds: [] }]
 * Returns [{ plant, host, problems: [planProblem result] }].
 */
export function planLandscape(kb, site, plants) {
  return plants.map((plant) => ({
    plant,
    host: kb.hostById[plant.hostId],
    problems: plant.conditionIds.filter((id) => kb.conditionById[id]).map((id) => planProblem(kb, kb.conditionById[id], site, plant)),
  }));
}

export const selKey = (plantUid, treatmentId) => `${plantUid}:${treatmentId}`;

/**
 * Soil Care programs switched on as the last step of the landscape page (fixed backstage definitions).
 * scoped: applied to the plants chosen in choices.scope[key] (SOIL_SCOPES; "specific" uses choices.targets[key]).
 * oneOff: a single unscheduled item (no window, calendar or visit), counted by the quantity in choices[quantityKey].
 */
export const PROGRAM_UID = "property";
export const SOIL_SCOPES = [
  ["ornamentals", "Ornamentals"],
  ["trees", "Mature trees"],
  ["both", "Ornamentals and mature trees"],
  ["specific", "Select specific trees on the treatment plan"],
];
export const DEFAULT_SCOPE = "both";
export const SITE_PROGRAMS = [
  {
    // RTEC's Canopy Protection Program core: the monitored inspection visits (SingleOps PHCI; D86/D117: 5+ PHCI,
    // or PHCI with 2 soil care visits, makes a CPP). PHCI visits never share a visit with soil care (D117).
    key: "inspection", label: "Canopy Protection inspections (PHCI)", name: "Plant Health Care inspections", scoped: true,
    treatment: {
      id: "phci-inspection", title: "Plant health care inspection, monitoring and treatment", applicationType: "diagnostic",
      months: [4, 5, 6, 7, 8, 9, 10], default: true, preferred: true, anyProduct: true,
      schedule: { visitsMin: 1, visitsMax: 7, visitsDefault: 5, repeat: "Annually", window: "Apr–Oct, about monthly", interval: "4 wk" },
      notes: ["Inspection and monitoring visit; treats what it finds within the program"],
    },
  },
  {
    key: "soilCare", label: "Standard Soil Care Program", name: "Standard Soil Care Program", scoped: true,
    treatment: {
      id: "standard-soil-care", title: "Liquid fertilizer / bio-stimulant humates (soil drench)", applicationType: "soilDrench",
      months: [3, 4, 9, 10], default: true, preferred: true,
      schedule: { visitsMin: 2, visitsMax: 2, repeat: "Annually", window: "Spring (Mar–Apr) and fall (Sep–Oct)" },
      notes: ["Soil care: root-zone drench of the selected trees and shrubs"],
    },
  },
  {
    key: "resilience", label: "Resilience Support Summer Drench", name: "Resilience Support Summer Drench", scoped: true,
    treatment: {
      id: "resilience-support", title: "Phosphite salts (soil drench)", applicationType: "soilDrench",
      months: [7, 8], default: true, preferred: true,
      schedule: { visitsMin: 1, visitsMax: 1, repeat: "Annually", window: "Mid to late summer (Jul–Aug)" },
      notes: ["Resilience support: root-zone drench of the selected trees and shrubs"],
    },
  },
  {
    key: "correction", label: "Prescriptive Soil Correction Program", name: "Prescriptive Soil Correction Program", scoped: true,
    treatment: {
      id: "prescriptive-soil-correction", title: "Soil amendments prescribed from soil analysis (soil drench)", applicationType: "soilDrench",
      months: [3, 4, 5, 9, 10, 11], default: true, preferred: true, anyProduct: true,
      schedule: { visitsMin: 2, visitsMax: 2, repeat: "Annually until soil test targets are met", window: "Spring (Mar–May) and fall (Sep–Nov)" },
      notes: ["Corrects pH, nutrient or organic-matter deficits; products and rates set from the soil lab report"],
    },
  },
  {
    key: "soilAnalysis", label: "Soil sample analysis", name: "Soil Sample Analysis", oneOff: true, quantityKey: "soilSamples", areasKey: "soilAreas",
    typeName: "Soil sampling / lab analysis visit",
    treatment: {
      id: "soil-sample-analysis", title: "Soil sample analysis", applicationType: "diagnostic", oneOff: true, asap: true,
      notes: ["Lab analysis of soil samples from the property; results guide soil care"],
    },
  },
];

/** "Soil sample analysis (3 samples: front beds, oak root zone)". */
export const anytimeLabel = (o) => {
  const { title, quantity, areas } = o.treatment;
  if (!quantity) return title;
  return `${title} (${quantity} sample${quantity === 1 ? "" : "s"}${areas ? `: ${areas}` : ""})`;
};

/** Sample count for a one-off program (whole number, at least 1). */
export const programQuantity = (choices, p) => Math.max(1, parseInt(choices[p.quantityKey]) || 1);

/** A scoped program's coverage: "Mature trees", or the chosen plants' names for "specific" (empty when none chosen). */
export function programScope(choices, p, plants = []) {
  const scope = choices.scope?.[p.key] || DEFAULT_SCOPE;
  if (scope !== "specific") return { scope, label: SOIL_SCOPES.find(([k]) => k === scope)?.[1] || "", plantUids: [] };
  const chosen = new Set(choices.targets?.[p.key] || []);
  const picked = plants.filter((pl) => chosen.has(pl.plant.uid));
  return { scope, label: picked.map(plantName).join(", "), plantUids: picked.map((pl) => pl.plant.uid) };
}

/**
 * The selected Soil Care programs as a plan entry ("Soil Care"), or null when none are on.
 * plants: plan entries ({ plant, host }) that "specific" scopes choose from.
 */
export function siteProgramEntry(kb, choices = {}, plants = []) {
  const on = SITE_PROGRAMS.filter((p) => choices[p.key]);
  if (!on.length) return null;
  return {
    plant: { uid: PROGRAM_UID, hostId: "site", qty: 1, label: "", conditionIds: [] },
    host: { id: "site", name: "Soil Care" },
    problems: on.map((p) => {
      const flags = [];
      let name = p.name;
      if (p.scoped) {
        const sc = programScope(choices, p, plants);
        if (sc.label) name += `: ${sc.label}`;
        else flags.push(flag("caution", "No trees selected: choose at least one tree on the landscape page."));
      }
      if (p.key === "correction" && !choices.soilAnalysis) flags.push(flag("info", "Prescribed from soil test results: add Soil sample analysis if the property has no recent lab report."));
      const areas = p.areasKey ? String(choices[p.areasKey] || "").trim() : "";
      return {
        condition: { id: p.treatment.id, name },
        flags,
        crownStop: false,
        options: [p.oneOff
          ? { treatment: { ...p.treatment, quantity: programQuantity(choices, p), ...(areas && { areas }) }, type: { ...kb.typeById[p.treatment.applicationType], name: p.typeName }, mitigation: "diagnostic", chemical: false, preferred: false, notAdvised: false, flags: [] }
          : { treatment: p.treatment, type: kb.typeById[p.treatment.applicationType], mitigation: "chemical", chemical: true, preferred: true, notAdvised: false, flags: [],
              // D117(4): on an IPC inspection job the soil care rides on two of the PHCI visits instead of its own visits.
              ...(p.key === "soilCare" && choices.ipc && choices.inspection && { ride: "phci" }) }],
      };
    }),
  };
}

export function plantName(entry) {
  const p = entry.plant;
  let s = entry.host?.name || p.hostId;
  if (p.qty > 1) s += ` ×${p.qty}`;
  if (p.label) s += ` (${p.label})`;
  return s;
}

/** Month-by-month calendar of selected, advisable options across the landscape. */
export function landscapeCalendar(entries, selected) {
  const out = [];
  for (let m = 1; m <= 12; m++) {
    const items = [];
    for (const e of entries) {
      for (const p of e.problems) {
        for (const o of p.options) {
          if (!selected.has(selKey(e.plant.uid, o.treatment.id)) || o.notAdvised) continue;
          if (!(o.treatment.months || []).includes(m)) continue;
          items.push({ plant: plantName(e), problem: p.condition.name, option: o });
        }
      }
    }
    if (items.length) out.push({ month: m, items });
  }
  return out;
}

/** Applications chosen for a program: the user's pick within the reference range, else the minimum. */
export function chosenCount(schedule, pick) {
  const n = Number(pick);
  return Number.isInteger(n) && n >= schedule.visitsMin && n <= schedule.visitsMax ? n : Math.max(1, schedule.visitsDefault ?? schedule.visitsMin);
}

/** Applications per year across the selected chemical programs (range; programs scheduled separately). */
export function applicationTotals(entries, selected) {
  let min = 0, max = 0, programs = 0;
  for (const e of entries) for (const p of e.problems) for (const o of p.options) {
    const s = o.treatment.schedule;
    if (!o.chemical || o.notAdvised || !s || !selected.has(selKey(e.plant.uid, o.treatment.id))) continue;
    programs++; min += s.visitsMin; max += s.visitsMax;
  }
  return { programs, min, max };
}

// ---------- Visit framework ----------
// The year is 24 half-month slots (0 = early Jan, 1 = late Jan, ...).

const SLOTS = 24;
export const slotName = (s) => `${s % 2 ? "Late" : "Early"} ${MONTHS[Math.floor(s / 2)]}`;

/** Minimum spacing in slots from an interval like "14 d", "4–6 wk", "3 mo" (uses the low end); null when none given. */
export function intervalSlots(interval) {
  const m = String(interval || "").match(/(\d+)\s*(?:[–-]\s*\d+)?\s*\+?\s*(d|wk|mo)\b/);
  if (!m) return null;
  const days = Number(m[1]) * { d: 1, wk: 7, mo: 30 }[m[2]];
  return Math.max(1, Math.round(days / 15));
}

/** Allowed slots and contiguous runs (e.g. "Apr–May, Aug–Sep" = 2 runs) for an option's months. */
function slotRuns(months) {
  const allowed = new Set((months?.length ? months : MONTHS.map((_, i) => i + 1)).flatMap((m) => [2 * (m - 1), 2 * (m - 1) + 1]));
  const runs = [];
  for (let s = 0; s < SLOTS; s++) {
    if (!allowed.has(s)) continue;
    if (allowed.has(s - 1)) runs[runs.length - 1].push(s); else runs.push([s]);
  }
  return { allowed, runs };
}

/**
 * One program's applications: earliest/latest slot for each, honoring its window and spacing.
 * Without a stated interval, applications go one per window run ("Apr, Aug") when there are enough runs,
 * otherwise at least one half-month apart.
 */
function programTimeline(option, count) {
  const { allowed, runs } = slotRuns(option.treatment.months);
  const step = intervalSlots(option.treatment.schedule?.interval);
  const perRun = step == null && runs.length >= count && count > 1;
  const runOf = (s) => runs.findIndex((r) => r.includes(s));
  const nextAfter = (s) => {
    if (perRun) return runs[runOf(s) + 1]?.[0] ?? null;
    for (let t = s + (step ?? 1); t < SLOTS; t++) if (allowed.has(t)) return t;
    return null;
  };
  const prevBefore = (s) => {
    if (perRun) { const r = runs[runOf(s) - 1]; return r ? r[r.length - 1] : null; }
    for (let t = s - (step ?? 1); t >= 0; t--) if (allowed.has(t)) return t;
    return null;
  };
  const latest = new Array(count);
  latest[count - 1] = runs[runs.length - 1].at(-1);
  for (let i = count - 2; i >= 0; i--) latest[i] = latest[i + 1] == null ? null : prevBefore(latest[i + 1]);
  // Repeating programs ("monthly from budbreak") start in the window's first month and keep their rhythm.
  const anchored = step != null && count > 1;
  return { allowed, latest, nextAfter, first: runs[0][0], cap: anchored ? runs[0][0] + 1 : null, step: anchored ? step : null };
}

/**
 * Visit lanes (D117, Ian 2026-11-20): PHCI inspection visits are always kept separate from soil care visits
 * (bio-stim, soil correction, resilience drench). Other treatments may join either kind of visit.
 */
const LANE = { "phci-inspection": "phci", "standard-soil-care": "soil", "prescriptive-soil-correction": "soil", "resilience-support": "soil" };
const laneOf = (option) => LANE[option.treatment.id] || null;
const visitLane = (items) => items.map((it) => laneOf(it.option)).find(Boolean) || null;

/**
 * Fewest site visits that cover every checked chemical program's minimum applications.
 * Greedy by deadline: each visit falls at the latest slot the most urgent pending application allows,
 * and every other application that is open then (window, spacing) is done on the same visit.
 * Returns { visits: [{ slot, from, to, items: [{ plant, uid, problem, option, n, of }] }], applications, compressed }.
 */
export function visitPlan(entries, selected, counts = {}) {
  const programs = [], rides = [], rideMissing = [];
  for (const e of entries) for (const p of e.problems) for (const o of p.options) {
    const s = o.treatment.schedule;
    if (!o.chemical || o.notAdvised || !s || !selected.has(selKey(e.plant.uid, o.treatment.id))) continue;
    const of = chosenCount(s, counts[selKey(e.plant.uid, o.treatment.id)]);
    const tl = programTimeline(o, of);
    if (o.ride) { rides.push({ plant: plantName(e), uid: e.plant.uid, problem: p.condition.name, option: o, of }); continue; }
    programs.push({ plant: plantName(e), uid: e.plant.uid, problem: p.condition.name, option: o, of, done: 0, earliest: tl.first, ...tl });
  }
  const visits = [];
  const compressed = new Set();
  let applications = 0;
  for (let guard = 0; guard < 500; guard++) {
    const pending = programs.filter((g) => g.done < g.of);
    if (!pending.length) break;
    // Latest workable slot; a program that can no longer fit its window is done as early as possible (and reported).
    const deadline = (g) => {
      const last = g.latest[g.done];
      if (last == null || last < g.earliest) return g.earliest;
      for (let t = Math.min(last, g.cap ?? SLOTS); t >= g.earliest; t--) if (g.allowed.has(t)) return t;
      return g.earliest;
    };
    const slot = Math.min(...pending.map(deadline));
    const items = [];
    // The most urgent program anchors the visit (and its lane); a program from the other lane waits for its own visit.
    const anchor = pending.find((g) => deadline(g) === slot);
    let lane = laneOf(anchor.option);
    for (const g of [anchor, ...pending.filter((x) => x !== anchor)]) {
      const due = deadline(g);
      if (!(due === slot || (g.earliest <= slot && g.allowed.has(slot)))) continue;
      const gl = laneOf(g.option);
      if (gl && lane && gl !== lane) continue;
      if (gl) lane = gl;
      if (g.latest[g.done] == null || g.latest[g.done] < g.earliest) compressed.add(g);
      items.push({ plant: g.plant, uid: g.uid, problem: g.problem, option: g.option, n: g.done + 1, of: g.of,
        lo: Math.min(g.earliest, slot), hi: Math.max(due, slot), allowed: g.allowed });
      g.done++;
      applications++;
      if (g.done < g.of) {
        g.earliest = g.nextAfter(slot) ?? SLOTS - 1;
        if (g.step != null) g.cap = slot + g.step + 1; // no more than ~2 weeks past the interval
      }
    }
    visits.push({ slot, items });
  }
  visits.sort((a, b) => a.slot - b.slot);
  // D117(4)/D86(10) IPC inspection job: soil care is an added group on the first PHCI visit in Apr-May (spring)
  // and the first in Sep-Oct (fall); no visit is added. With no PHCI visit in a window it gets its own visit, flagged.
  const RIDE_WINDOWS = [[6, 9, "Apr–May"], [16, 19, "Sep–Oct"]];
  for (const r of rides) {
    for (let i = 0; i < Math.min(r.of, RIDE_WINDOWS.length); i++) {
      const [lo, hi, label] = RIDE_WINDOWS[i];
      const item = { plant: r.plant, uid: r.uid, problem: r.problem, option: r.option, n: i + 1, of: r.of, lo: 0, hi: SLOTS - 1, allowed: new Set() };
      const host = visits.find((v) => v.slot >= lo && v.slot <= hi && v.items.some((it) => it.option.treatment.id === "phci-inspection"));
      if (host) host.items.push(item);
      else { rideMissing.push(label); visits.push({ slot: lo, items: [{ ...item, lo, hi }] }); }
      applications++;
    }
  }
  visits.sort((a, b) => a.slot - b.slot);
  balanceVisits(visits);
  // One-off items: a visit each with no window. ASAP ones (soil sampling) come first, before program visits
  // begin, so they take the first visit numbers; the rest follow, booked at the arborist's discretion.
  const asap = [], anytime = [];
  for (const e of entries) for (const p of e.problems) for (const o of p.options) {
    if (o.treatment.oneOff && !o.notAdvised && selected.has(selKey(e.plant.uid, o.treatment.id))) {
      (o.treatment.asap ? asap : anytime).push({ plant: plantName(e), uid: e.plant.uid, problem: p.condition.name, option: o });
    }
  }
  if (asap.length) for (const v of visits) for (const it of v.items) it.alsoFits = it.alsoFits.map((n) => n + asap.length);
  return {
    asap,
    visits,
    anytime,
    applications,
    rideMissing,
    compressed: [...compressed].map((g) => ({ plant: g.plant, problem: g.problem, option: g.option })),
  };
}

/** Stable coin flip for a tie (the same plan always lands the same way). */
function coin(text) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

/**
 * Single-application programs whose window covers more than one visit move to the visit with the fewest
 * applications (coin flip on a tie); each such item lists the other visits it fits in alsoFits (visit numbers).
 * Then sets each visit's flexible range: the dates that still work for every application on it.
 */
function balanceVisits(visits) {
  const runAround = (allowed, s) => {
    let lo = s, hi = s;
    while (allowed.has(lo - 1)) lo--;
    while (allowed.has(hi + 1)) hi++;
    return [lo, hi];
  };
  const movable = [];
  for (const v of visits) for (const it of v.items) {
    if (it.of !== 1 || !it.allowed.has(v.slot)) continue;
    const fits = visits.filter((w) => it.allowed.has(w.slot));
    if (fits.length > 1) movable.push({ it, fits });
  }
  for (const m of movable) for (const v of m.fits) v.items = v.items.filter((x) => x !== m.it);
  movable.sort((a, b) => a.fits.length - b.fits.length);
  for (const m of movable) {
    // D117: never onto a visit of the other lane (an emptied visit takes any lane).
    const ml = laneOf(m.it.option);
    const ok = m.fits.filter((w) => { const wl = visitLane(w.items); return !ml || !wl || wl === ml; });
    if (ok.length) m.fits = ok;
    const fewest = Math.min(...m.fits.map((w) => w.items.length));
    const ties = m.fits.filter((w) => w.items.length === fewest);
    const pick = ties[coin(`${m.it.plant}|${m.it.option.treatment.id}`) % ties.length];
    pick.items.push(m.it);
    m.it.fitsVisits = m.fits;
  }
  for (let i = visits.length - 1; i >= 0; i--) if (!visits[i].items.length) visits.splice(i, 1);
  for (const v of visits) {
    v.from = 0; v.to = SLOTS - 1;
    for (const it of v.items) {
      if (it.of === 1 && it.allowed.has(v.slot)) [it.lo, it.hi] = runAround(it.allowed, v.slot);
      v.from = Math.max(v.from, it.lo);
      v.to = Math.min(v.to, it.hi);
      it.alsoFits = (it.fitsVisits || []).filter((w) => w !== v && visits.includes(w)).map((w) => visits.indexOf(w) + 1);
      delete it.fitsVisits; delete it.allowed; delete it.lo; delete it.hi;
    }
  }
}

/** "⇄ also fits Visit 2, 4 · window Mar–Jun" for an item that could go on another visit; "" otherwise. */
export const alsoFitsText = (it) => it.alsoFits?.length
  ? `⇄ also fits Visit ${it.alsoFits.join(", ")} · window ${describeMonths(it.option.treatment.months)}` : "";

export const ASAP_TEXT = "Schedule ASAP, before program visits begin";

/** Every visit in order with its number: ASAP one-offs, then the program visits, then other one-offs. */
export function numberedVisits(vp) {
  return [
    ...vp.asap.map((a) => ({ kind: "asap", item: a })),
    ...vp.visits.map((v) => ({ kind: "program", visit: v })),
    ...vp.anytime.map((a) => ({ kind: "anytime", item: a })),
  ].map((x, i) => ({ ...x, n: i + 1 }));
}

export function describeVisitWindow(v) {
  return v.from === v.to ? slotName(v.slot) : `${slotName(v.from)} – ${slotName(v.to)}`;
}

const MARK = { info: "[i]", caution: "[!]", stop: "[X]" };

function optionLines(o, pick) {
  const t = o.treatment, s = t.schedule;
  const out = [`• ${t.title} [${o.type.name}]${o.notAdvised ? " NOT ADVISED under current conditions." : ""}`];
  if (s) {
    const n = chosenCount(s, pick);
    const range = s.visitsMin === s.visitsMax ? "" : ` (reference ${s.visitsMin}–${s.visitsMax})`;
    out.push(`    Applications: ${n}${range}${s.interval ? `, ${s.interval}` : ""} · Repeat: ${s.repeat}`);
    out.push(`    Window: ${s.window}`);
  } else if (t.oneOff) {
    out.push(`    One-time visit, no set timing · Samples: ${t.quantity ?? 1}`);
  } else if (t.months?.length) {
    out.push(`    When: ${describeMonths(t.months)}`);
  }
  for (const n of t.notes || []) out.push(`    - ${n}`);
  for (const f of o.flags) out.push(`    ${MARK[f.level]} ${f.text}`);
  return out;
}

/** Plain-text plan for sharing (text, email, notes, CRM). */
export function exportText(kb, site, entries, selected, siteLabel = "", counts = {}, job = {}) {
  const out = ["PHC TREATMENT PLAN"];
  if (siteLabel) out.push(`Prospect / client: ${siteLabel}`);
  if (site.address) out.push(`Work address: ${site.address}`);
  if (job.leadNumber) out.push(`SingleOps lead #: ${job.leadNumber}`);
  if (job.inspectionDate) out.push(`Site inspection date: ${job.inspectionDate}`);
  const factors = [site.nearWater && "near water", site.sensitiveSite && "school/daycare/park", site.publicProperty && "public property"].filter(Boolean);
  out.push(`Jurisdiction: ${site.jurisdiction}${factors.length ? ` · ${factors.join(", ")}` : ""}`);
  if (!blank(job.programNotes)) out.push(`Arborist notes (program stage): ${job.programNotes.trim()}`);

  for (const e of entries) {
    out.push("", `######## ${plantName(e).toUpperCase()} ########`);
    const sz = [!blank(e.plant.dbh) && `DBH ${e.plant.dbh} in.`, !blank(e.plant.crownLoss) && `crown loss ${e.plant.crownLoss}%`].filter(Boolean);
    if (sz.length) out.push(sz.join(" · "));
    for (const t of e.plant.customProblems || []) out.push(`== ${t} (not in knowledge base) ==`);
    if (!blank(e.plant.notes)) out.push(`Arborist notes: ${e.plant.notes.trim()}`);
    for (const p of e.problems) {
      out.push("", `== ${p.condition.name} ==`);
      for (const f of p.flags) out.push(`${MARK[f.level]} ${f.text}`);
      const chosen = p.options.filter((o) => selected.has(selKey(e.plant.uid, o.treatment.id)));
      const chem = chosen.filter((o) => o.chemical), cult = chosen.filter((o) => !o.chemical && !o.treatment.oneOff);
      const once = chosen.filter((o) => o.treatment.oneOff);
      if (once.length) { out.push("One-time:"); once.forEach((o) => out.push(...optionLines(o))); }
      if (chem.length) { out.push(e.plant.uid === PROGRAM_UID ? "Program:" : "Chemical:"); chem.forEach((o) => out.push(...optionLines(o, counts[selKey(e.plant.uid, o.treatment.id)]))); }
      if (cult.length) { out.push("Cultural:"); cult.forEach((o) => out.push(...optionLines(o))); }
    }
  }
  const vp = visitPlan(entries, selected, counts);
  const oneTime = vp.asap.length + vp.anytime.length;
  if (vp.visits.length || oneTime) {
    out.push("", `######## VISIT FRAMEWORK: ${vp.visits.length} SITE VISIT${vp.visits.length === 1 ? "" : "S"} (${vp.applications} APPLICATIONS)${oneTime ? ` + ${oneTime} ONE-TIME` : ""} ########`);
    for (const x of numberedVisits(vp)) {
      if (x.kind === "program") {
        const v = x.visit;
        out.push(`Visit ${x.n}: ${slotName(v.slot)}${v.from !== v.to ? ` (flexible ${describeVisitWindow(v)})` : ""}`);
        for (const it of v.items) out.push(`  - ${it.plant}: ${it.option.treatment.title} (${it.problem})${it.of > 1 ? ` [${it.n} of ${it.of}]` : ""}${it.alsoFits.length ? ` [${alsoFitsText(it)}; see annual calendar]` : ""}`);
      } else {
        out.push(`Visit ${x.n}: ${x.kind === "asap" ? `One-time · ${ASAP_TEXT}` : "One-time, no set timing (schedule at the arborist's discretion)"}`);
        out.push(`  - ${x.item.plant}: ${anytimeLabel(x.item.option)} (${x.item.problem})`);
      }
    }
    for (const c of vp.compressed) out.push(`[!] ${c.plant}: ${c.option.treatment.title} does not fit its window at the stated spacing; scheduled as early as possible.`);
  }
  const cal = landscapeCalendar(entries, selected);
  if (cal.length) {
    out.push("", "######## ANNUAL CALENDAR (APPLICATION WINDOWS) ########");
    for (const c of cal) {
      out.push(`${monthName(c.month)}:`);
      for (const i of c.items) out.push(`  - ${i.plant}: ${i.option.treatment.title} (${i.problem})`);
    }
  }
  const tot = applicationTotals(entries, selected);
  if (tot.programs) out.push("", `Chemical programs: ${tot.programs} · Applications per year: ${tot.min === tot.max ? tot.min : `${tot.min}–${tot.max}`} (before combining same-day visits)`);
  out.push("", kb.meta.disclaimer);
  return out.join("\n");
}
