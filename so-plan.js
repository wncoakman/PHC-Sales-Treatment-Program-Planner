// The plan as a SingleOps entry (schema RTEC-SO-ENTRY v2, shared with the GTW Job Builder through so-entry.js).
// Pure apart from globalThis.SOEntry, which so-entry.js sets. Nothing is guessed: a treatment with no SingleOps
// code, a group with no price, an add-on with no discount %, a missing arborist all land in the sheet's "To resolve" list.
//
// v2 (house rules D129, 2026-12-06; D121, D123): ONE item group per treatment, the same copy on every visit it serves;
// the arborist prices each GROUP (its total, split evenly over its visits); each group is priced core, INCLUDED ($0) or an
// OPTIONAL ADD-ON (with a 0-50% discount line); the plants become Tree Inventory trees, numbered as on the report.
import "./so-entry.js";
import { visitPlan, numberedVisits, slotName, describeVisitWindow, programScope, SITE_PROGRAMS, PROGRAM_UID, programQuantity } from "./engine.js";

const SO = () => globalThis.SOEntry;
const DISEASE = new Set(["blights", "cankers", "foliage-diseases-and-needlecasts", "root-diseases", "vascular-and-wilt-diseases", "viral"]);
const HERBICIDE = /triclopyr|glyphosate|imazapyr|dichlobenil|halosulfuron|aminopyralid|2,4-d|trifluralin|metsulfuron|sulfometuron/i;
const SITE_CODE = { "phci-inspection": "PHCI", "standard-soil-care": "BST", "resilience-support": "PHOS", "prescriptive-soil-correction": "SCF" };
const SCOPE_SPECIES = { ornamentals: "ornamentals", trees: "ornamentals_mature", both: "ornamentals_mature", specific: "selected" };
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ROLE_RANK = { core: 0, included: 1, addon: 2 };

/** The SingleOps treatment code for a selected option, or null when there is no catalog service for it. */
export function soCode(option, category) {
  const t = option.treatment, at = t.applicationType || option.type?.id, title = String(t.title || "");
  if (SITE_CODE[t.id]) return SITE_CODE[t.id];
  if (category === "vegetation-management" || at === "cutSurface" || HERBICIDE.test(title)) return "HERB";
  if (/paclobutrazol|flurprimidol|growth regulator/i.test(title)) return "TGR";
  if (/anti-?desiccant/i.test(title)) return "SAAD";
  if (/phosphite|phosphorous acid/i.test(title)) return "PHOS";
  if (at === "dormantOil" || /horticultural oil|dormant oil/i.test(title)) return "SAHO";
  if (at === "basalBark" || at === "barkSpray") return "BBS";
  if (at === "soilDrench") return "SIN";
  if (at === "microInjection") return "MICRO";
  if (at === "macroInjection") return "MACRO";
  if (at === "foliar") return DISEASE.has(category) ? "SAF" : category === "mites" ? "SAM" : "SAI";
  if (at === "granular" && /israelensis|\bbti\b/i.test(title)) return "SSM";
  return null;
}

/** Tree Inventory trees from the plants (D129(4), L17): tree # = the plant's position, as on the report and photo captions. */
export function treesOf(kb, st) {
  const E = SO(), lead = String(st.leadNumber || "").trim();
  const trees = [];
  (st.plants || []).forEach((p, i) => {
    if (p.hostId === "site") return; // beds / weeds / wildlife: not a tree record
    const no = i + 1, host = kb.hostById[p.hostId];
    const sp = E.speciesFor(p.hostId, p.soSpeciesId);
    const label = (n) => (lead ? `${lead}-${n}` : `Tree ${n}`);
    const photos = (p.photos || []).map((_, k, a) => `photos/${label(no)}${a.length > 1 ? letter(k) : ""}.jpg`);
    trees.push({
      no, uid: p.uid, host: host?.name || p.hostId, host_id: p.hostId, name: sp?.name || host?.name || p.hostId,
      species_id: sp?.id || null, species: sp?.name || null, qty: p.qty || 1, dbh: blank(p.dbh) ? "" : String(p.dbh),
      health_pct: blank(p.crownLoss) ? null : Math.max(0, 100 - Number(p.crownLoss)), location: p.label?.trim() || "",
      gps: p.gps ? { lat: p.gps.lat, lng: p.gps.lng } : null, photos,
      notes: [sp?.note_plant ? `Planner host: ${host?.name || p.hostId}` : "", p.notes?.trim() || ""].filter(Boolean).join(". "),
    });
  });
  return trees;
}
const letter = (i) => (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(97 + (i % 26));
const blank = (v) => v == null || String(v).trim() === "";

/**
 * The plan's treatment groups and visits before pricing: what the planner's pricing panel lists and what buildEntry
 * prices. Group key = "<group id>:<code>" (one group per treatment, D121(1)); "soil-analysis"; "x:<treatment id>" for a
 * treatment with no SingleOps code.
 */
export function planGroups(kb, st, entries, selected, counts) {
  const E = SO();
  const condByName = new Map(kb.conditions.map((c) => [c.name, c]));
  const vp = visitPlan(entries, selected, counts);
  const all = numberedVisits(vp);
  const insp = /^(\d{4})-(\d{2})/.exec(st.inspectionDate || "");
  const iy = insp ? Number(insp[1]) : new Date().getFullYear(), im = insp ? Number(insp[2]) : 1;
  const months = vp.visits.map((v) => Math.floor(v.slot / 2) + 1);
  const year = months.length && Math.min(...months) < im ? iy + 1 : iy;
  const visits = [], groups = new Map(), unmapped = [];
  for (const x of all) {
    const v = { n: x.n, kind: x.kind, month: null, year: null, window: "", codes: [], pest_tags: [], keys: [] };
    if (x.kind === "program") {
      v.month = Math.floor(x.visit.slot / 2) + 1; v.year = year;
      v.window = x.visit.from !== x.visit.to ? `flexible ${describeVisitWindow(x.visit)}` : slotName(x.visit.slot);
    } else v.window = x.kind === "asap" ? "ASAP, before program visits begin" : "one-time, no set timing";
    for (const it of x.kind === "program" ? x.visit.items : [x.item]) {
      const t = it.option.treatment, cond = condByName.get(it.problem), site = it.plant === "Soil Care";
      let key, g;
      if (t.id === "soil-sample-analysis") {
        key = "soil-analysis";
        g = groups.get(key) || { key, code: "SOIL", label: "Soil Analysis", svc: null, site: true, soil: true };
      } else {
        const code = soCode(it.option, cond?.category);
        if (!code) {
          key = `x:${t.id}`;
          g = groups.get(key) || { key, code: null, label: t.title, svc: null, site, unmapped: true };
          unmapped.push({ n: x.n, plant: it.plant, title: t.title, type: it.option.type?.name || t.applicationType });
        } else {
          const svc = E.phcService(code, { category: cond?.category, pest: it.problem, host: it.plant });
          key = `${svc.group_id}:${code}`;
          g = groups.get(key) || { key, code, label: svc.group, svc, site };
          if (!v.codes.includes(code)) v.codes.push(code);
          if (!site && cond && !v.pest_tags.includes(it.problem)) v.pest_tags.push(it.problem);
        }
      }
      g.visits = g.visits || []; if (!g.visits.includes(x.n)) g.visits.push(x.n);
      g.months = g.months || []; if (v.month && !g.months.includes(v.month)) g.months.push(v.month);
      g.uids = g.uids || new Set(); if (!site && it.uid) g.uids.add(it.uid);
      g.siteIds = g.siteIds || new Set(); if (site) g.siteIds.add(t.id);
      g.plants = g.plants || new Set(); g.plants.add(site ? it.problem : `${it.plant} (${it.problem})`);
      g.problems = g.problems || new Set(); if (!site) g.problems.add(it.problem);
      g.titles = g.titles || new Set(); g.titles.add(t.title);
      g.options = g.options || []; g.options.push(it.option);
      groups.set(key, g);
      if (!v.keys.includes(key)) v.keys.push(key);
    }
    visits.push(v);
  }
  const jn = E.phcJobName(visits.map((v) => ({ codes: v.codes })), null);
  const isCpp = /^Canopy Protection Program/.test(jn.name || "");
  for (const g of groups.values()) g.defaultRole = g.soil ? "core" : E.defaultRole(g.code, isCpp);
  return { vp, visits, groups: [...groups.values()], unmapped, year, isCpp };
}

/** A group's saved pricing: { price (total $), role, discount (%) } from st.groupPricing. */
const pricingOf = (st, g) => (st.groupPricing && st.groupPricing[g.key]) || {};
export const roleOf = (st, g) => {
  const r = pricingOf(st, g).role;
  return r === "core" || r === "included" || r === "addon" ? r : g.defaultRole;
};

/**
 * Builds the entry. st = the app state (siteLabel, leadNumber, inspectionDate, arborist, site, programs, plants,
 * groupPricing); productsOf(plantUid, option) -> stocked product names; build = the app's cache version.
 */
export function buildEntry(kb, st, entries, selected, counts, productsOf, build) {
  const E = SO(), MAP = E.MAP, P = MAP.header_rules.PHC, R = MAP.cpp_roles;
  const entry = E.newEntry("PHC Treatment Planner", build);
  const exc = (where, what) => entry.exceptions.push({ where, what });
  const pg = planGroups(kb, st, entries, selected, counts);
  const { vp, year } = pg;

  const job = {
    key: "PHC job", operation: "PHC", job_type: P.job_type, ref: String(st.leadNumber || "").trim(), client: st.siteLabel || "",
    address: st.site.address || "", sales_rep: st.arborist || "", billing: P.billing, terms: P.terms, deposit: P.deposit,
    eligible_for_renewal: P.eligible_for_renewal, term: { start: `${year}-01-01`, end: `${year}-12-31` }, tags: [],
    notes: { client: "", crew: "", internal: [st.programs.notes, siteFlags(st.site)].filter(Boolean).join(" | ") },
    price_model: "group", groups: [], trees: [], visits: [],
  };
  for (const w of vp.rideMissing || []) exc("PHC job", `IPC inspection job: no PHCI visit in ${w} to carry the ${w === "Apr–May" ? "Spring" : "Fall"} Bio-Stim, so it is on its own visit - arborist decides (D86(10))`);
  if (st.programs.ipc && st.programs.inspection && st.programs.soilCare) {
    const phci = vp.visits.filter((v) => v.items.some((it) => it.option.treatment.id === "phci-inspection")).length;
    if (phci < 5) exc("PHC job", `IPC inspection job with ${phci} PHCI visit${phci === 1 ? "" : "s"}: the IPC soil care addition is for programs with 5+ PHCI (D86(20)) - arborist confirms`);
  }
  if (st.site.jurisdiction === "MD") exc("PHC job", "Maryland site: run the pesticide sensitive-individual check before applying (house rules s11). Only the generic PHC_MD Sensitive List Match tag may reach SingleOps");
  for (const u of pg.unmapped) exc(`PHC job visit ${u.n}`, `${u.plant}: "${u.title}" (${u.type}) has no SingleOps service code - the arborist chooses the item`);

  // Trees (D129(4)) and which trees each group treats (D121(4): whole-property groups -> every tree).
  job.trees = treesOf(kb, st);
  const treeByUid = new Map(job.trees.map((t) => [t.uid, t]));
  const allNos = job.trees.map((t) => t.no);

  // Groups in D123(2) order: priced core, then INCLUDED, then OPTIONAL ADD-ON; first visit breaks ties.
  const ordered = pg.groups.map((g) => ({ g, role: roleOf(st, g) }))
    .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || Math.min(...a.g.visits) - Math.min(...b.g.visits));
  const copies = new Map(); // group key -> the copy written on every visit it serves
  ordered.forEach(({ g, role }, i) => {
    const pr = pricingOf(st, g);
    const order = (i + 1) * 10;
    let nos;
    if (g.site && !g.uids.size) {
      const prog = SITE_PROGRAMS.find((p) => g.siteIds.has(p.treatment.id));
      const sc = prog ? programScope(st.programs, prog, entries) : { scope: "both", plantUids: [] };
      nos = sc.scope === "specific" ? sc.plantUids.map((u) => treeByUid.get(u)?.no).filter(Boolean) : allNos;
    } else nos = [...g.uids].map((u) => treeByUid.get(u)?.no).filter(Boolean).sort((a, b) => a - b);
    const trees = nos.map((n) => job.trees.find((t) => t.no === n)).filter(Boolean);
    const total = role === "included" ? 0 : E.num(pr.price);
    const split = E.splitPrice(total, g.visits.length);
    const pct = role === "addon" ? (blank(pr.discount) ? null : Number(pr.discount)) : null;
    const months = g.months.sort((a, b) => a - b).map((m) => MON[m - 1]);
    const label = (role === "included" ? R.labels.included : role === "addon" ? R.labels.addon : "") + g.label;
    const meta = {
      key: g.key, code: g.code, label, role, order, visits: [...g.visits].sort((a, b) => a - b), tree_nos: nos,
      price_total: total, price_copies: split, discount_pct: pct, invoice_as_group: true, option_type_cd: role === "addon" ? 2 : 0,
      group: g.svc ? g.svc.group : null, group_id: g.svc ? g.svc.group_id : null,
      // Draft of the client-facing group text (D123(4)); Claude rewrites it for the job before writing.
      text: `${label.toUpperCase()} (${months.length ? months.join(", ") : "one-time"})${nos.length && nos.length < allNos.length ? " - trees #" + nos.join(", #") : nos.length ? " - all trees" : ""}. ${[...g.titles].join("; ")}.`,
    };
    if (split && split.length > 1 && split[0] !== split[split.length - 1]) meta.price_split_note = `$${total} does not split evenly over ${split.length} visits: the first copy carries the extra cent(s) - copies are not identical (L16); round the total`;
    job.groups.push(meta);

    // The copy's lines.
    let lines;
    if (g.soil) {
      const qty = programQuantity(st.programs, SITE_PROGRAMS.find((p) => p.key === "soilAnalysis"));
      lines = [{ role: "service", item: "Soil Analysis", item_id: "554949", billable: true, qty, price: split ? split[0] : null,
        description: `${qty} sample${qty === 1 ? "" : "s"}${st.programs.soilAreas ? ": " + st.programs.soilAreas : ""}` }];
    } else if (g.unmapped) {
      lines = [{ role: "service", item: g.label, item_id: null, resolve: false, billable: true, qty: 1, price: split ? split[0] : null, description: [...g.plants].join("; ") }];
    } else {
      const svc = g.svc;
      if (g.code === "SCF" && g.siteIds.has("prescriptive-soil-correction")) exc(`PHC job, ${label}`, "Prescriptive Soil Correction: no 2027 catalog item is confirmed; SSF - Slow-Release Soil Fertilizer is printed - arborist confirms");
      let speciesKey = svc.species;
      if (speciesKey === "scope") {
        const prog = SITE_PROGRAMS.find((p) => g.siteIds.has(p.treatment.id));
        speciesKey = g.site ? SCOPE_SPECIES[programScope(st.programs, prog || {}, []).scope] || "ornamentals_mature" : "selected";
      }
      const sp = E.speciesItem(speciesKey);
      const products = new Set();
      for (const o of g.options) for (const p of productsOf(g.site ? PROGRAM_UID : "plant", o) || []) products.add(p);
      if (!products.size) for (const p of Object.keys(MAP.product_qty_by_group[svc.group_id] || {}).slice(0, 1)) products.add(p);
      lines = [
        { role: "species", item: sp.name, item_id: sp.id, resolve: true, billable: true, qty: 1, price: 0,
          description: trees.length && !g.site ? E.treeText(trees) : "Plants: " + [...g.plants].join("; ") },
        { role: "service", code: g.code, item: svc.item, item_id: svc.item_id, item_inactive: svc.item_inactive, billable: true, qty: 1,
          price: role === "included" ? 0 : split ? split[0] : null, description: [...g.titles].join("; ") + (role === "included" ? " - included in the Canopy Protection Program" : "") },
        { role: "labor", item: MAP.phc_work_item.name, item_id: MAP.phc_work_item.id, billable: false, hours: E.laborHours(svc.group_id), price: 0 },
      ];
      for (const p of products) {
        const q = E.productQty(svc.group_id, p);
        lines.push({ role: "material", item: p, item_id: null, resolve: true, billable: false, qty: q ? q[0] : null, unit: q ? q[1] : "", price: 0 });
      }
    }
    if (role === "addon" && pct) {
      lines.push({ role: "discount", item: MAP.discount_item.name, item_id: MAP.discount_item.id, billable: true, qty: 1,
        price: E.discountFor(split ? split[0] : null, pct), description: `${pct}% Canopy Protection client discount on this add-on (D118(2))` });
    }
    copies.set(g.key, { key: g.key, role, order, invoice_as_group: true, option_type_cd: meta.option_type_cd, text: meta.text,
      visits: meta.visits, tree_nos: nos, group: meta.group, group_id: meta.group_id, status: role === "addon" ? "Optional add-on" : "Included", lines });
  });

  // Visits: names and tags per visit; every group it serves, as an identical copy (L16).
  const counters = {}, pestVisits = new Map();
  for (const pv of pg.visits) {
    const v = { n: pv.n, month: pv.month, year: pv.year, name: "", window: pv.window, tags: [], pest_tags: pv.pest_tags, groups: [], price: null };
    for (const p of pv.pest_tags) pestVisits.set(p, (pestVisits.get(p) || 0) + 1);
    for (const code of pv.codes) {
      const c = MAP.phc_codes[code];
      if (c && c.tag_id && !v.tags.some((t) => t.id === c.tag_id)) v.tags.push({ code, id: c.tag_id, name: c.tag });
    }
    v.groups = [...copies.values()].filter((c) => c.visits.includes(pv.n)).sort((a, b) => a.order - b.order)
      .map((c) => JSON.parse(JSON.stringify(c)));
    v.name = pv.codes.length ? E.phcVisitName(pv.codes, v.month, counters) : (pv.keys.includes("soil-analysis") ? "Soil Analysis" : "");
    v.price = Math.round(v.groups.filter((g) => g.role !== "addon").reduce((s, g) => s + g.lines.reduce((t, l) => t + (l.billable && l.price != null ? l.price : 0), 0), 0) * 100) / 100;
    job.visits.push(v);
  }

  const mainPest = [...pestVisits.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  const jn = E.phcJobName(job.visits.map((v) => ({ codes: v.tags.map((t) => t.code) })), mainPest);
  job.name = jn.name; job.name_rule = jn.rule;
  if (jn.note) exc("PHC job", jn.note);
  const optionalInName = job.groups.filter((g) => g.role === "addon" && ((g.code === "PHOS" && /Resilience Support/.test(job.name || "")) ||
    (g.code === "SSM" && /SSM/.test(job.name || "")) || ((g.code === "SAHO" || g.code === "SAAD") && /Winter Protection/.test(job.name || ""))));
  if (optionalInName.length) exc("PHC job", `The job name lists ${optionalInName.map((g) => g.label.replace(R.labels.addon, "")).join(", ")}, offered as an optional add-on: keep it in the name only if the client accepts (D86(6))`);
  if (/^Targeted/.test(job.name || "")) job.tags.push({ name: "PHC Targeted Program", id: null });
  const tmpl = /^Canopy/.test(job.name || "") ? "Canopy Protection Program" : /^Targeted/.test(job.name || "") ? "Targeted" : /^Soil Care/.test(job.name || "") ? "Soil Care" : null;
  if (tmpl) job.template = { name: tmpl, id: MAP.phc_job_templates[tmpl] };
  if (pg.isCpp) {
    const first = job.visits.find((v) => v.month) || job.visits[0];
    if (first) job.letter = { item_id: MAP.letter_item.id, item: MAP.letter_item.name, visit: first.n, price: 0, billable: true };
  }
  const multi = job.visits.length > 1;
  job.prepay = multi ? P.prepay_multi_visit : P.prepay_single_visit;
  if (job.name === "Safe Shield Mosquito Program") { job.billing = "Prepay only"; exc("PHC job", P.mosquito); }
  if (job.visits.some((v) => !v.month)) exc("PHC job", "One-time visits have no date: book them in SingleOps (ASAP ones before the program visits)");
  job.total = E.total(job);
  job.addons_total = E.addonsTotal(job);
  entry.jobs.push(job);
  return entry;
}

function siteFlags(site) {
  return [site.nearWater && "near water", site.sensitiveSite && "sensitive site", site.publicProperty && "public property"]
    .filter(Boolean).map((s) => "Site: " + s).join(", ");
}
