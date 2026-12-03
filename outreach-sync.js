"use strict";
// Outreach tab: the prospect report's two-way tab. One row per outreach
// prospect (the market-scan pools). The app's database is the record; the
// Google Sheet is where the team can work too.
//
// Each sync, before writing:
//   1. read the Outreach tab as it stands in the sheet,
//   2. compare every editable cell with what the app last wrote there,
//   3. apply the cells someone changed in the sheet to the database,
// then write the tab fresh from the database and remember what was written.
// So an edit made in the sheet lands in the app, and an edit made in the app
// lands in the sheet, on the next sync (every 15 minutes while the app is
// awake, and on "Refresh the sheet").
//
// Editable in the sheet: Leader, Email, Status, Email status, Date sent,
// Reply / notes. Everything else is written by the app and overwritten.
// Nothing is ever sent from here.

const SNAP_KEY = "outreach_sheet_snapshot";
const TAB = "Outreach";
const PSTATUS = { new: "New", researching: "Researching", contacted: "Contacted", responded: "Responded", meeting: "Meeting booked", "not-fit": "Not a fit" };
const EMAIL_STATUSES = ["Ready to send", "Needs a name", "Needs an email", "Sent", "Follow-up sent", "Replied", "Meeting booked", "No reply", "Hold: lower fit"];
const ORGSTAGE = { build: "Build", fund: "Fund", sustain: "Sustain" };
const HEAD = ["Prospect ID (don't edit)", "Organization", "Leader", "Email", "Path", "Status", "Email status", "Date sent", "Follow-up due", "Reply / notes",
  "Intro email subject", "Case study", "Why reach out now", "990s", "Where"];
// Column index -> [database field, kind]
const EDITABLE = { 2: "leader", 3: "email", 5: "status", 6: "emailStatus", 7: "sentOn", 9: "reply" };

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const lineOf = (notes, label) => { const m = new RegExp("^" + label + ":\\s*(.+)$", "mi").exec(notes || ""); return m ? m[1].trim() : ""; };
const clean = (v) => String(v == null ? "" : v).trim();

// A date typed in the sheet (2026-12-04, 12/4/2026, Dec 4, 2026) as YYYY-MM-DD.
function isoDate(v) {
  const s = clean(v); if (!s) return "";
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s);
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`; }
  const t = Date.parse(s + " 12:00 UTC");
  return isNaN(t) ? s : new Date(t).toISOString().slice(0, 10);
}
const plusDays = (iso, n) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return ""; const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// What a prospect shows on the Outreach tab. Structured columns win; older
// records fall back to the lines the import wrote into notes.
function fields(p) {
  const notes = p.notes || "";
  const emailLine = lineOf(notes, "Email");
  const es = clean(p.o_email_status) || (lineOf(notes, "Email status").split(". ")[0] || "").replace(/\.$/, "");
  const cs = /claude\.ai\/artifact/.test(p.link || "") ? p.link : lineOf(notes, "Case study and intro email draft \\(not sent\\)");
  const where = (notes.split("\n").find((l) => / · /.test(l) && !/:/.test(l.split(" · ")[0])) || "").trim();
  return {
    id: p.id, org: p.org || p.name, leader: clean(p.o_leader) || lineOf(notes, "Leader"),
    email: clean(p.o_email) || ((EMAIL_RE.exec(emailLine) || [""])[0]),
    path: ORGSTAGE[p.org_stage] || "", status: p.status || "new", emailStatus: es,
    sentOn: clean(p.o_sent_on), reply: clean(p.o_reply),
    subject: lineOf(notes, "Draft subject"), caseStudy: cs || "", why: lineOf(notes, "Why reach out now"),
    propublica: (/(https:\/\/projects\.propublica\.org\/\S+)/.exec(notes) || [, ""])[1] || "", where,
  };
}
const rowOf = (f) => [f.id, f.org, f.leader, f.email, f.path, PSTATUS[f.status] || f.status, f.emailStatus, f.sentOn, plusDays(f.sentOn, 5), f.reply,
  f.subject, f.caseStudy, f.why, f.propublica, f.where];
const editableOf = (row) => Object.keys(EDITABLE).map((i) => clean(row[i]));

async function outreachProspects(pool) {
  const { rows } = await pool.query("SELECT * FROM prospects WHERE archived_at IS NULL AND source = 'market-scan' ORDER BY org_stage, lower(org)");
  return rows;
}

// The tab for the full report.
async function tab(pool) {
  const ps = await outreachProspects(pool);
  return { title: TAB, note: "Two-way: edit Leader, Email, Status, Email status, Date sent and Reply / notes here or in the app; each sync carries changes both ways.",
    head: HEAD, rows: ps.map((p) => rowOf(fields(p))) };
}

// Apply one changed cell to the database. Returns true if something changed.
async function apply(pool, p, key, value) {
  const v = clean(value);
  if (key === "leader") { await pool.query("UPDATE prospects SET o_leader = $1 WHERE id = $2", [v, p.id]); return true; }
  if (key === "email") { const m = EMAIL_RE.exec(v); await pool.query("UPDATE prospects SET o_email = $1 WHERE id = $2", [m ? m[0].toLowerCase() : v, p.id]); return true; }
  if (key === "reply") { await pool.query("UPDATE prospects SET o_reply = $1 WHERE id = $2", [v.slice(0, 4000), p.id]); return true; }
  if (key === "sentOn") { await pool.query("UPDATE prospects SET o_sent_on = $1 WHERE id = $2", [isoDate(v), p.id]); return true; }
  if (key === "status") {
    const k = Object.keys(PSTATUS).find((x) => PSTATUS[x].toLowerCase() === v.toLowerCase() || x === v.toLowerCase());
    if (!k) return false;
    await pool.query("UPDATE prospects SET status = $1 WHERE id = $2", [k, p.id]); return true;
  }
  if (key === "emailStatus") {
    const es = EMAIL_STATUSES.find((x) => x.toLowerCase() === v.toLowerCase());
    if (v && !es) return false;
    await pool.query("UPDATE prospects SET o_email_status = $1 WHERE id = $2", [es || "", p.id]);
    // The email status moves the prospect's status forward, never back.
    const bump = { Sent: "contacted", "Follow-up sent": "contacted", "No reply": "contacted", Replied: "responded", "Meeting booked": "meeting", "Hold: lower fit": "not-fit" }[es];
    const order = ["new", "researching", "contacted", "responded", "meeting"];
    if (bump && (bump === "not-fit" ? p.status !== "meeting" : order.indexOf(bump) > order.indexOf(p.status))) {
      await pool.query("UPDATE prospects SET status = $1 WHERE id = $2", [bump, p.id]);
      p.status = bump;
    }
    return true;
  }
  return false;
}

// Read the tab back and apply what changed in the sheet since the app last
// wrote it. `values` is the tab as rows (header included).
async function applySheetEdits(pool, values) {
  let snap = {};
  try { snap = JSON.parse(((await pool.query("SELECT value FROM app_settings WHERE key = $1", [SNAP_KEY])).rows[0] || {}).value || "{}"); } catch (e) { snap = {}; }
  const byId = new Map((await outreachProspects(pool)).map((p) => [p.id, p]));
  let changed = 0;
  for (const row of (values || []).slice(1)) {
    const id = clean(row[0]); const p = byId.get(id); const before = snap[id];
    if (!p || !before) continue; // only rows the app wrote; new rows typed into the sheet are ignored
    const keys = Object.values(EDITABLE);
    const now = editableOf(row);
    for (let i = 0; i < keys.length; i++) {
      if (now[i] !== clean(before[i]) && await apply(pool, p, keys[i], now[i])) changed++;
    }
  }
  return changed;
}

async function saveSnapshot(pool, rows) {
  const snap = Object.fromEntries(rows.map((r) => [r[0], editableOf(r)]));
  await pool.query("INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [SNAP_KEY, JSON.stringify(snap)]);
}

// Changes made in the app (a status picked, a date sent) update the same fields.
async function updateFromApp(pool, id, b) {
  const { rows } = await pool.query("SELECT * FROM prospects WHERE id = $1", [id]);
  if (!rows[0]) return false;
  const map = { leader: "leader", email: "email", emailStatus: "emailStatus", sentOn: "sentOn", reply: "reply" };
  for (const k of Object.keys(map)) if (k in b) await apply(pool, rows[0], map[k], b[k]);
  return true;
}

module.exports = { TAB, HEAD, EDITABLE, EMAIL_STATUSES, fields, rowOf, tab, applySheetEdits, saveSnapshot, updateFromApp, isoDate };
