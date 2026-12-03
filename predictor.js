"use strict";
// The 990 predictor: what the public filings suggest about an organization
// before it takes the free Check-up.
//
// Three answers, each with its reasons in plain words:
//   1. Path and stage, and the gap most likely to break first.
//   2. An estimate on each of the seven Check-up dimensions. Two come from
//      the filings (Revenue and Financial Health, Governance and Risk lean on
//      them); the other five are estimates from proxies and say so.
//   3. How likely a conversation turns into a paid Diagnostic.
//
// Rules, not a trained model: there aren't enough finished Check-ups yet to
// train one. Every prediction is checked against real Check-up results as
// they come in (accuracy() below), and the rules get tuned from that.

const DIMENSIONS = [
  "Revenue and Financial Health",
  "Strategy and Positioning",
  "Operations and Infrastructure",
  "Partnerships and Ecosystem",
  "Program and Impact Evidence",
  "Leadership and Organizational Capacity",
  "Governance and Risk",
];

// Where each path looks first when two areas score the same.
const PATH_PRIORITY = {
  Build: ["Operations and Infrastructure", "Leadership and Organizational Capacity", "Revenue and Financial Health", "Governance and Risk", "Strategy and Positioning", "Program and Impact Evidence", "Partnerships and Ecosystem"],
  Fund: ["Revenue and Financial Health", "Program and Impact Evidence", "Strategy and Positioning", "Partnerships and Ecosystem", "Operations and Infrastructure", "Governance and Risk", "Leadership and Organizational Capacity"],
  Sustain: ["Leadership and Organizational Capacity", "Governance and Risk", "Revenue and Financial Health", "Strategy and Positioning", "Operations and Infrastructure", "Partnerships and Ecosystem", "Program and Impact Evidence"],
};

const clamp = (n, lo = 10, hi = 90) => Math.max(lo, Math.min(hi, Math.round(n)));
const isNum = (v) => typeof v === "number" && isFinite(v);

function stageOf(revenue) {
  if (!isNum(revenue)) return "";
  if (revenue < 250000) return "Founder-led";
  if (revenue < 1e6) return "Emerging";
  if (revenue < 5e6) return "Established";
  return "Institutional";
}

function rulingYear(row, sig) {
  const r = String((row && row.ruling) || (sig && sig.ruling) || "");
  const y = parseInt(r.slice(0, 4), 10);
  return y > 1900 ? y : null;
}

function predict(sig, row = {}, now = new Date()) {
  if (!sig || sig.noFilings || !Array.isArray(sig.years) || !sig.years.length) {
    return { available: false, reason: "No e-filed 990 data yet, so there is nothing to predict from." };
  }
  const rev = sig.revenue;
  const ry = rulingYear(row, sig);
  const age = ry ? now.getUTCFullYear() - ry : null;
  const res = sig.reserveMonths, def = sig.deficitYears || 0, chg = sig.revenueChange;
  const ys = sig.years, last = ys[ys.length - 1], prev = ys.length > 1 ? ys[ys.length - 2] : null;
  const netFalling = prev && isNum(last.netAssets) && isNum(prev.netAssets) && last.netAssets < prev.netAssets;
  const giftShare = sig.contributionShare;
  const earnedShare = last.revenue > 0 && isNum(last.programRevenue) ? last.programRevenue / last.revenue : null;
  const young = age !== null && age <= 7, mid = age !== null && age > 7 && age <= 12, old = age !== null && age > 12;

  // ---- 1. Path ----
  const pts = { Build: 0, Fund: 0, Sustain: 0 }, why = { Build: [], Fund: [], Sustain: [] };
  const add = (p, n, text) => { pts[p] += n; if (text) why[p].push(text); };
  if (sig.growth === "outpacing") add("Build", 3, "revenue is growing faster than reserves can absorb");
  if (sig.growth === "growing") add("Fund", 3, "revenue is growing with reserves holding");
  if (sig.growth === "declining") { if (isNum(res) && res >= 3) add("Fund", 2, "revenue fell but reserves can carry a rebuild"); else add("Sustain", 2, "revenue fell and reserves are thin"); }
  if (young) { add("Build", 2, `tax-exempt only ${age} years`); }
  if (mid) { add("Build", 1); add("Fund", 1); }
  if (old) add("Sustain", 2, `tax-exempt ${age} years`);
  if (isNum(rev)) {
    if (rev < 1e6) add("Build", 1, "budget under $1M");
    else if (rev < 5e6) { add("Fund", 1); add("Sustain", 1); }
    else add("Sustain", 2, "budget of $5M or more");
  }
  if (def >= 2) { if (young) add("Build", 1, `${def} deficit years of the last 3`); else add("Sustain", 1, `${def} deficit years of the last 3`); }
  if (isNum(res) && res < 3) { if (young) add("Build", 1, "under 3 months of reserves"); else add("Sustain", 1, "under 3 months of reserves"); }
  if (isNum(giftShare) && giftShare >= 0.9) add("Fund", 1, "almost all revenue from gifts and grants");
  if (netFalling && !young) add("Sustain", 1, "net assets falling");
  const ranked = Object.keys(pts).sort((a, b) => pts[b] - pts[a] || ["Build", "Fund", "Sustain"].indexOf(a) - ["Build", "Fund", "Sustain"].indexOf(b));
  const path = ranked[0], lead = pts[ranked[0]] - pts[ranked[1]];
  let confidence = lead >= 3 ? "High" : lead === 2 ? "Medium" : "Low";
  // Public 990 data runs two to three years behind, so only a filing four or
  // more years old counts as stale.
  const stale = (sig.filingAge || 0) >= 4;
  const thinData = ys.length < 2 || stale || age === null;
  if (thinData && confidence !== "Low") confidence = confidence === "High" ? "Medium" : "Low";

  // ---- 2. Seven dimensions ----
  const d = {}, basis = {};
  const set = (k, v, b) => { d[k] = clamp(v); basis[k] = b; };
  set("Revenue and Financial Health", isNum(sig.publicScore) ? sig.publicScore : 50, "filings");
  let gov = 62;
  if (isNum(sig.debtRatio) && sig.debtRatio >= 0.5) gov -= 15;
  if (stale) gov -= 15;
  if (def >= 2) gov -= 10;
  if (isNum(res) && res < 1) gov -= 5;
  set("Governance and Risk", gov, "filings, partly");
  let ops = 60;
  if (sig.growth === "outpacing") ops -= 20;
  if (isNum(sig.expenseChange) && isNum(chg) && sig.expenseChange > chg + 0.1) ops -= 10;
  if (young && isNum(rev) && rev >= 1e6) ops -= 5;
  set("Operations and Infrastructure", ops, "estimate");
  let lead_ = 60;
  if (young) lead_ -= 15;
  if (isNum(rev) && rev < 1e6) lead_ -= 10;
  if (old && def >= 2) lead_ -= 10;
  if (isNum(res) && res < 1) lead_ -= 5;
  set("Leadership and Organizational Capacity", lead_, "estimate");
  let strat = 60;
  if (sig.growth === "declining") strat -= 15;
  if (sig.growth === "outpacing") strat -= 5;
  if (sig.growth === "growing") strat += 5;
  set("Strategy and Positioning", strat, "estimate");
  let prog = 55;
  if (isNum(earnedShare) && earnedShare >= 0.3) prog += 10;
  if (isNum(giftShare) && giftShare >= 0.9) prog -= 5;
  set("Program and Impact Evidence", prog, "estimate");
  let part = 55;
  if (sig.growth === "growing") part += 5;
  if (isNum(giftShare) && giftShare >= 0.95) part -= 5;
  set("Partnerships and Ecosystem", part, "estimate");
  const order = PATH_PRIORITY[path];
  const gap = DIMENSIONS.slice().sort((a, b) => d[a] - d[b] || order.indexOf(a) - order.indexOf(b))[0];
  const dimensions = DIMENSIONS.map((name) => ({ name, score: d[name], basis: basis[name] }));
  const overall = Math.round(dimensions.reduce((s, x) => s + x.score, 0) / dimensions.length);

  // ---- 3. Likelihood to buy ----
  let buy = 20;
  const buyWhy = [];
  const b = (n, text) => { buy += n; if (text && n > 0) buyWhy.push(text); };
  if (isNum(rev) && rev >= 5e5 && rev <= 5e6) b(15, "budget in the $500K to $5M range a Diagnostic fits");
  else if (isNum(rev) && rev > 5e6 && rev <= 1e7) b(5);
  else if (isNum(rev) && rev > 1e7) b(-15);
  else if (isNum(rev) && rev < 5e5) b(-5);
  if (sig.growth === "outpacing") b(15, "growth is straining the organization now");
  else if (sig.growth === "growing") b(8, "growing and likely going after larger grants");
  else if (sig.growth === "declining") b(6, "revenue falling: a decision is coming");
  if (def >= 2) b(10, "repeated deficits");
  if (isNum(res) && res < 3) b(5);
  if ("BOJ".includes(String(row.ntee || "Z").slice(0, 1))) b(5, "core program area");
  if ((sig.filingAge || 0) <= 3) b(5); else b(-10);
  if (confidence === "High") b(5);
  if (row.status === "not_fit") buy = 0;
  buy = Math.max(0, Math.min(100, Math.round(buy)));
  const band = buy >= 60 ? "High" : buy >= 40 ? "Medium" : "Low";

  return {
    available: true,
    path, confidence, stage: stageOf(rev), reasons: why[path].slice(0, 4), points: pts,
    gap, gapBasis: basis[gap],
    dimensions, overall,
    likelihood: { score: buy, band, reasons: buyWhy.slice(0, 4) },
  };
}

// Compare predictions with what Check-ups actually said. `pairs` are
// { predicted: predict(...), actualPath, actualGap, status } for scan
// organizations whose prospect has Check-up results.
function accuracy(pairs) {
  const withPath = pairs.filter((p) => p.predicted && p.predicted.available && p.actualPath);
  const withGap = pairs.filter((p) => p.predicted && p.predicted.available && p.actualGap);
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  const pathHits = withPath.filter((p) => norm(p.predicted.path) === norm(p.actualPath)).length;
  const gapHits = withGap.filter((p) => norm(p.actualGap).startsWith(norm(p.predicted.gap).slice(0, 8)) || norm(p.predicted.gap).startsWith(norm(p.actualGap).slice(0, 8))).length;
  const engaged = (s) => ["responded", "meeting"].includes(s);
  const byBand = {};
  for (const p of pairs.filter((x) => x.predicted && x.predicted.available && x.status)) {
    const k = p.predicted.likelihood.band;
    byBand[k] = byBand[k] || { total: 0, engaged: 0 };
    byBand[k].total += 1;
    if (engaged(p.status)) byBand[k].engaged += 1;
  }
  return {
    path: { checked: withPath.length, matched: pathHits },
    gap: { checked: withGap.length, matched: gapHits },
    likelihood: byBand,
  };
}

// The Check-up writes its result into the prospect's notes and org_stage.
function checkupResult(prospect) {
  const notes = String((prospect && prospect.notes) || "");
  const m = /^Gap that will break first \(check-up rule\):\s*(.+)$/mi.exec(notes);
  const stage = String((prospect && prospect.org_stage) || "").toLowerCase();
  const path = ["build", "fund", "sustain"].includes(stage) ? stage[0].toUpperCase() + stage.slice(1) : "";
  return { path, gap: m ? m[1].trim() : "" };
}

module.exports = { predict, accuracy, checkupResult, stageOf, DIMENSIONS };
