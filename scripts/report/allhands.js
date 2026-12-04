#!/usr/bin/env node
/**
 * All Hands summary: tech speaking programme acceptances and talks given for a
 * year, joined across the sheet and the Notion Events Calendar. Read-only.
 *
 *   npm run report:allhands                      this year, as of today
 *   npm run report:allhands -- --year 2026 --as-of 2026-11-10
 *   npm run report:allhands -- --json            machine-readable
 *
 * Inputs:
 *   .data/sheet/*.csv             from `npm run sheet:probe -- --save`
 *   .data/notion/allhands.json    written by the skill (only MCP reads Notion):
 *     { fetchedAt, query, pages: [ { url, name, start, end, etype, status[],
 *       engagement[], organiser[], who[] } ], users: { id: { name, email } } }
 *
 * The unit is one **speaker-talk**: a speaker at an event. Two Nearformers at
 * one conference count twice. This is what reproduced the earlier published
 * figure (see docs/decisions.md, 2026-11-10).
 *
 * Every row gets a basis, so a reader can see why it was counted:
 *   both        sheet `Speaking` ticked AND a matching confirmed Notion speaker
 *   sheet-only  ticked on the sheet, no matching Notion speaker-talk
 *   notion-only confirmed tech `Speak` page lists the speaker, no sheet row
 *   ambiguous   needs Ryan — not counted until he says so
 */

import { readFile } from "node:fs/promises";

import { loadRecords } from "../sheet/lib/records.js";

const NOTION = ".data/notion/allhands.json";
const TECH = "Tech / Speaker Programme";
/** Sheet and Notion dates drift by a day or two (timezones, multi-day events). */
const DATE_SLACK_DAYS = 3;

const args = process.argv.slice(2);
const hasFlag = (n) => args.includes(n);
const flagValue = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};

const today = new Date().toISOString().slice(0, 10);
const asOf = flagValue("--as-of") ?? today;
const year = flagValue("--year") ?? asOf.slice(0, 4);

/** Local part of an email, so the two Nearform domains compare equal. */
const person = (email) => (email ?? "").trim().toLowerCase().split("@")[0];

/** `luca.delpuppo@…` → `Luca Delpuppo`, for speakers Notion could not name. */
const nameFromEmail = (email) =>
  person(email)
    .split(/[._-]/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");

const STOP = new Set(["2026", "2027", "the", "conf", "conference", "of"]);
const tokens = (s) =>
  new Set(
    (s ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 1 && !STOP.has(w)),
  );
/** Shared name tokens — a tie-breaker only, never a match on its own. */
const overlap = (a, b) => {
  const tb = tokens(b);
  return [...tokens(a)].filter((w) => tb.has(w)).length;
};

/**
 * Narrow several candidates to one by event-name overlap, if exactly one
 * candidate scores highest and above zero. Otherwise return them all.
 */
const tieBreak = (hits, sheetName) => {
  if (hits.length < 2) return hits;
  const scored = hits.map((t) => ({ t, s: overlap(t.page.name, sheetName) }));
  const best = Math.max(...scored.map((x) => x.s));
  const top = scored.filter((x) => x.s === best);
  return best > 0 && top.length === 1 ? [top[0].t] : hits;
};

const dayDiff = (a, b) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) /
  86_400_000;

/**
 * Where an event sits relative to the as-of date. An event in progress is
 * not yet "given" — say so rather than round it either way.
 * @param {string} start ISO date
 * @param {string|null} end ISO date or null
 * @param {string} at ISO as-of date
 * @returns {"given"|"in-progress"|"upcoming"}
 */
export const phaseOf = (start, end, at) => {
  const last = end ?? start;
  if (last < at) return "given";
  if (start <= at) return "in-progress";
  return "upcoming";
};

const loadNotion = async () => {
  try {
    return JSON.parse(await readFile(NOTION, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") {
      throw new Error(
        `${NOTION} not found. Only a Claude session can read Notion — the ` +
          `all-hands-summaries skill writes it first.`,
      );
    }
    throw err;
  }
};

/**
 * Build the joined speaker-talk list.
 * @param {object[]} records sheet records from loadRecords()
 * @param {object} notion parsed allhands.json
 * @returns {{ rows: object[], excluded: object[], coverage: object }}
 */
export const buildReport = (records, notion) => {
  const inYear = (iso) => (iso ?? "").startsWith(year);

  const sheetYear = records.filter((r) => inYear(r.date.iso));
  const speaking = sheetYear.filter((r) => r.isSpeaking);
  const accepted = speaking.filter((r) => r.marks.speaking);
  const sheetPending = speaking.filter((r) => !r.marks.speaking);
  const sheetNonSpeak = sheetYear.filter((r) => !r.isSpeaking);

  // Expand Notion pages into speaker-talks.
  const talks = [];
  const excluded = [];
  for (const p of notion.pages) {
    if (!inYear(p.start) || p.etype === "CFP Deadline") continue;
    const tech = p.organiser.includes(TECH);
    const speak = p.engagement.includes("Speak");
    const confirmed = p.status.includes("Confirmed");
    if (!tech || !speak) {
      for (const id of p.who) {
        excluded.push({ page: p, id, why: tech ? "not Speak" : "not Tech" });
      }
      continue;
    }
    if (p.who.length === 0) {
      excluded.push({ page: p, id: null, why: "no speaker listed" });
      continue;
    }
    for (const id of p.who) {
      talks.push({ page: p, id, user: notion.users[id] ?? null, confirmed });
    }
  }

  const rows = [];
  const usedTalks = new Set();

  // Ticked rows first, so an unticked resubmission never takes the talk a
  // ticked row would have matched.
  for (const r of [...accepted, ...sheetPending]) {
    const ticked = r.marks.speaking;
    const near = (t) => dayDiff(t.page.start, r.date.iso) <= DATE_SLACK_DAYS;
    let hits = talks.filter(
      (t) =>
        !usedTalks.has(t) &&
        t.user &&
        person(t.user.email) === person(r.email) &&
        near(t),
    );
    let via = "email+date";
    if (hits.length === 0) {
      // A speaker whose Notion id would not resolve can still be joined, but
      // only when date (then event name) leaves exactly one candidate — and
      // the row says so.
      hits = talks.filter((t) => !usedTalks.has(t) && !t.user && near(t));
      via = "date+name (Notion speaker id unresolved)";
    }
    hits = tieBreak(hits, r.name);
    if (hits.length === 1) {
      const t = hits[0];
      usedTalks.add(t);
      const basis = !t.confirmed
        ? "ambiguous"
        : ticked
          ? "both"
          : "notion-only";
      const why = !t.confirmed
        ? `Notion status is ${t.page.status.join(", ") || "empty"}`
        : ticked
          ? `matched on ${via}`
          : "confirmed in Notion; sheet row exists but `Speaking` unticked";
      rows.push({
        basis,
        why,
        name: t.page.name,
        speaker: t.user?.name ?? nameFromEmail(r.email),
        start: hits[0].page.start,
        end: hits[0].page.end,
        sheetRow: r.sheetRow,
        notionUrl: hits[0].page.url,
      });
    } else {
      rows.push({
        basis: hits.length > 1 || !ticked ? "ambiguous" : "sheet-only",
        why:
          hits.length > 1
            ? `${hits.length} Notion speaker-talks fit`
            : !ticked
              ? "speaking row on the sheet, `Speaking` not ticked, no Notion page"
              : "no Notion page lists this speaker near this date",
        name: r.name,
        speaker: nameFromEmail(r.email),
        start: r.date.iso,
        end: r.date.endIso ?? null,
        sheetRow: r.sheetRow,
        notionUrl: null,
      });
    }
  }

  for (const t of talks) {
    if (usedTalks.has(t)) continue;
    rows.push({
      basis: t.confirmed && t.user ? "notion-only" : "ambiguous",
      why: !t.confirmed
        ? `Notion status is ${t.page.status.join(", ") || "empty"}`
        : !t.user
          ? `speaker id ${t.id} did not resolve`
          : "confirmed in Notion, no ticked sheet row",
      name: t.page.name,
      speaker: t.user?.name ?? `user://${t.id}`,
      start: t.page.start,
      end: t.page.end,
      sheetRow: null,
      notionUrl: t.page.url,
    });
  }

  for (const row of rows) row.phase = phaseOf(row.start, row.end, asOf);
  rows.sort((a, b) => a.start.localeCompare(b.start));

  return {
    rows,
    excluded,
    coverage: {
      asOf,
      year,
      sheetRecords: records.length,
      sheetInYear: sheetYear.length,
      sheetAccepted: accepted.length,
      sheetPending: sheetPending.length,
      sheetNonSpeak: sheetNonSpeak.length,
      notionFetchedAt: notion.fetchedAt,
      notionPages: notion.pages.length,
      notionTechTalks: talks.length,
      notionUnresolvedSpeakers: talks.filter((t) => !t.user).length,
    },
  };
};

const fmtDate = (r) => (r.end ? `${r.start} → ${r.end}` : r.start);

const table = (rows) => {
  const out = [
    "| # | Date | Event | Speaker | Basis |",
    "| - | ---- | ----- | ------- | ----- |",
  ];
  rows.forEach((r, i) =>
    out.push(
      `| ${i + 1} | ${fmtDate(r)} | ${r.name} | ${r.speaker} | ${r.basis}${
        r.basis === "both" ? "" : ` — ${r.why}`
      } |`,
    ),
  );
  return out.join("\n");
};

const main = async () => {
  const { records, warnings } = await loadRecords();
  const notion = await loadNotion();
  const report = buildReport(records, notion);

  if (hasFlag("--json")) {
    console.log(JSON.stringify({ ...report, warnings }, null, 2));
    return;
  }

  const counted = report.rows.filter((r) => r.basis !== "ambiguous");
  const given = counted.filter((r) => r.phase === "given");
  const amb = report.rows.filter((r) => r.basis === "ambiguous");
  const c = report.coverage;

  for (const w of warnings) console.log(`⚠️  ${w}`);
  console.log(`# Tech speaking programme — ${c.year} YTD as of ${c.asOf}\n`);
  console.log(
    `Coverage: sheet ${c.sheetRecords} records read, ${c.sheetInYear} dated ` +
      `${c.year} (${c.sheetAccepted} ticked, ${c.sheetPending} speaking ` +
      `unticked, ${c.sheetNonSpeak} non-speaking). Notion ${c.notionPages} ` +
      `pages (fetched ${c.notionFetchedAt}) → ${c.notionTechTalks} tech ` +
      `speaker-talks, ${c.notionUnresolvedSpeakers} with unresolved speaker.\n`,
  );
  console.log(`## Acceptances (${counted.length})\n\n${table(counted)}\n`);
  console.log(`## Talks given (${given.length})\n\n${table(given)}\n`);
  const live = counted.filter((r) => r.phase === "in-progress");
  if (live.length) {
    console.log(
      `In progress on ${c.asOf} (not counted as given): ` +
        live.map((r) => `${r.name} (${r.speaker})`).join("; ") +
        "\n",
    );
  }
  console.log(`## Ambiguous — not counted (${amb.length})\n\n${table(amb)}\n`);
  console.log(
    `## Out of programme — Notion speakers on non-tech or non-Speak pages ` +
      `(${report.excluded.length})\n`,
  );
  for (const e of report.excluded) {
    console.log(`- ${e.page.start} ${e.page.name} — ${e.why}`);
  }
  // The sheet-only figure is how the earlier published number was counted;
  // print it beside the joined one so a change in method is never silent.
  const onSheet = (r) => r.basis === "both" || r.basis === "sheet-only";
  console.log(
    `\nSheet basis only (ticked rows): ${counted.filter(onSheet).length} ` +
      `acceptances, ${given.filter(onSheet).length} given.`,
  );
  console.log(
    `\n**Data point:** Conference speakers: ${counted.length} acceptances, ` +
      `${given.length} talks given.`,
  );
};

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
