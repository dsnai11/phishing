// Question papers for the Phishing Awareness modules (basic + advanced).
// The questions (with answers) live only on the server; the browser receives the question text and options
// when a test starts, and the correct answers + explanations only after the result is saved.
//
// Basic module: one set of 25 (order of questions and options is shuffled in the browser on every attempt).
// IT & Cyber Security Awareness (itsec_basic): 2 parallel sets of 25 (50 questions); see issuePaper.
// Advanced module: 5 completely different sets (A–E) of 25 questions (125 questions, no question repeated across sets).
// Each attempt gets one whole set the employee has not had yet (paper code SET-A … SET-E), with the question
// order shuffled by the server and the answer options shuffled in the page — so a re-attempt is 100% new questions.
// Once an employee has had all 5 whole sets (i.e. from their 6th attempt on), every further attempt gets a freshly
// combined paper instead of repeating a whole set verbatim: for each of the 25 topic slots it takes the version
// (A–E) that employee has seen least at that slot, so the 25 questions are drawn from across the different sets,
// then shuffles both the question order and (in the page) the answer options — see issueMixedPaper below.
const crypto = require("crypto");
const BANK = require("./phishBank");
let ITSEC = null;                                         // IT & Cyber Security Awareness bank (optional file)
try { ITSEC = require("./itsecBank"); } catch (e) { /* module not installed */ }
const { query } = require("./db");

const SETS = Object.keys(BANK.advanced);                 // ["A","B","C","D","E"]
const SLOT_COUNT = BANK.slots.length;                     // 25
const BY_ID = new Map();
for (const q of BANK.basic) BY_ID.set(q.id, q);
for (const s of SETS) for (const q of BANK.advanced[s]) BY_ID.set(q.id, q);
if (ITSEC) for (const s of Object.keys(ITSEC.sets)) for (const q of ITSEC.sets[s]) BY_ID.set(q.id, q);

const publicQuestion = (q) => ({ id: q.id, d: q.d, q: q.q, o: q.o });          // no answer, no explanation
const pick = (arr) => arr[crypto.randomInt(arr.length)];

/** Paper ids for a module. Advanced papers: a whole set this employee has not had before, in shuffled order. */
async function issuePaper(moduleId, empId) {
  if (moduleId === "basic") return { code: "BASIC", ids: BANK.basic.map((q) => q.id) };
  if (moduleId === "itsec_basic") {
    // IT & Cyber Security Awareness: 2 parallel sets (A, B); question k covers the same topic in both.
    // Each attempt takes, for every question, the version this employee has seen least – so attempt 2 is entirely new.
    if (!ITSEC) throw new Error("itsecBank.js is missing");
    const sets = Object.keys(ITSEC.sets), n = ITSEC.slots.length;
    const { rows } = await query(`SELECT paper FROM proctor_sessions WHERE module = $1 AND emp_id = $2 AND paper IS NOT NULL`, [moduleId, empId]);
    const used = Array.from({ length: n }, () => Object.fromEntries(sets.map((x) => [x, 0])));
    for (const r of rows) (Array.isArray(r.paper) ? r.paper : []).forEach((id, k) => { const x = String(id)[2]; if (used[k] && x in used[k]) used[k][x]++; });
    const pickSets = used.map((u) => { const min = Math.min(...Object.values(u)); return pick(sets.filter((x) => u[x] === min)); });
    return { code: "IT-" + pickSets.join(""), ids: pickSets.map((x, k) => `IT${x}${String(k + 1).padStart(2, "0")}`) };
  }
  if (moduleId !== "advanced") throw new Error("Not a paper module");
  // Advanced: has this employee already had all 5 whole sets? (One row per distinct SET-x code they were issued.)
  const { rows: wholeRows } = await query(
    `SELECT DISTINCT paper_code AS c FROM proctor_sessions WHERE module = $1 AND emp_id = $2 AND paper_code LIKE 'SET-%'`,
    [moduleId, empId]
  );
  if (wholeRows.length >= SETS.length) return issueMixedPaper(moduleId, empId);   // 6th+ attempt: combine sets, see below
  // Every attempt up to the 5th gets ONE COMPLETE SET (A–E) that this employee has not had before, so a re-attempt
  // never repeats a single question. Among the sets they haven't had, the one issued least across the organisation
  // is preferred (spreads the five sets evenly), then one is picked at random.
  const { rows } = await query(
    `SELECT paper FROM proctor_sessions WHERE module = $1 AND emp_id = $2 AND paper IS NOT NULL`, [moduleId, empId]);
  const seen = Object.fromEntries(SETS.map((s) => [s, 0]));
  for (const r of rows) {
    const ids = Array.isArray(r.paper) ? r.paper : [];
    for (const id of ids) { const s = String(id)[0]; if (s in seen) seen[s] += 1 / ids.length; }   // mixed papers count partly
  }
  const minSeen = Math.min(...Object.values(seen));
  let cand = SETS.filter((s) => seen[s] - minSeen < 1e-9);
  const { rows: g } = await query(
    `SELECT paper_code AS c, count(*)::int AS n FROM proctor_sessions WHERE module = $1 AND paper_code LIKE 'SET-%' GROUP BY paper_code`, [moduleId]);
  const issued = Object.fromEntries(SETS.map((s) => [s, 0]));
  for (const r of g) { const s = String(r.c).slice(4); if (s in issued) issued[s] = r.n; }
  const minIssued = Math.min(...cand.map((s) => issued[s]));
  cand = cand.filter((s) => issued[s] === minIssued);
  const set = pick(cand);
  return { code: `SET-${set}`, ids: shuffled(BANK.advanced[set].map((q) => q.id)) };
}

/**
 * 6th-and-later attempts in the advanced module: build one brand-new 25-question paper that COMBINES
 * questions from different sets instead of reusing a whole set again. Every set (A–E) covers the same 25
 * topic "slots" in its own wording (slot i of set A and slot i of set B test the same topic differently),
 * so for each slot this picks whichever set's version of that question this employee has seen the fewest
 * times, breaking ties at random. The 25 picks are then shuffled into a fresh order (the page also shuffles
 * each question's answer options), so the combined paper is both a new combination of questions AND freshly
 * ordered on every one of these later attempts, never reproducing an earlier paper verbatim.
 */
async function issueMixedPaper(moduleId, empId) {
  const { rows } = await query(
    `SELECT paper FROM proctor_sessions WHERE module = $1 AND emp_id = $2 AND paper IS NOT NULL`, [moduleId, empId]);
  const seenAtSlot = Array.from({ length: SLOT_COUNT }, () => Object.fromEntries(SETS.map((s) => [s, 0])));
  const idToSlot = new Map();
  for (const s of SETS) BANK.advanced[s].forEach((q, slot) => idToSlot.set(q.id, slot));
  for (const r of rows) {
    const ids = Array.isArray(r.paper) ? r.paper : [];
    for (const id of ids) {
      const slot = idToSlot.get(id);
      const s = String(id)[0];
      if (slot !== undefined && s in seenAtSlot[slot]) seenAtSlot[slot][s]++;
    }
  }
  const ids = [];
  for (let slot = 0; slot < SLOT_COUNT; slot++) {
    const u = seenAtSlot[slot];
    const min = Math.min(...Object.values(u));
    const set = pick(SETS.filter((s) => u[s] === min));
    ids.push(BANK.advanced[set][slot].id);
  }
  const { rows: mixCount } = await query(
    `SELECT count(*)::int AS n FROM proctor_sessions WHERE module = $1 AND emp_id = $2 AND paper_code LIKE 'MIX-%'`,
    [moduleId, empId]
  );
  const n = (mixCount[0]?.n || 0) + 1;
  return { code: `MIX-${n}`, ids: shuffled(ids) };
}
// Fisher–Yates shuffle with a cryptographic random source (question order is fixed by the server for each attempt;
// the page additionally shuffles the answer options).
function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const questionsFor = (ids) => ids.map((id) => publicQuestion(BY_ID.get(id)));
const reviewFor = (ids) => ids.map((id) => { const q = BY_ID.get(id); return q ? { a: q.a, e: q.e } : { a: -1, e: { en: "", hi: "" } }; });
const validPaper = (ids) => Array.isArray(ids) && ids.length === SLOT_COUNT && ids.every((id) => BY_ID.has(id));

function scorePaper(ids, answers, passMark) {
  const total = ids.length;
  const correct = ids.reduce((n, id, i) => n + (answers[i] === BY_ID.get(id).a ? 1 : 0), 0);
  const score = Math.round((correct / total) * 100);
  return { total, correct, score, passed: score >= passMark, passMark };
}

module.exports = { BANK, BY_ID, SLOT_COUNT, issuePaper, questionsFor, reviewFor, validPaper, scorePaper };
