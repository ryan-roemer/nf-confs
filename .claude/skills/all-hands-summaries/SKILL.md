---
name: all-hands-summaries
description: Produce the All Hands data point for the Nearform tech speaking programme — YTD acceptances and talks given — with the supporting tables, by joining the Event Proposal Form sheet and the Notion Events Calendar. Use when Ryan asks for the conference/speaker stat, an All Hands update, YTD speaking numbers, "how many talks have we given", or to refresh "Conference speakers: N acceptances, M talks given".
---

# All Hands summaries — tech speaking programme

The output is three things, in this order:

1. A table of **acceptances** for the year.
2. A table of **talks given** for the year.
3. The data-point line:
   `Conference speakers: N acceptances, M talks given.`

Always state the previous figure beside the new one, and say if the method has
changed since then.

## The definition (Ryan, 2026-11-10 — see docs/decisions.md)

- **The unit is a speaker-talk**: one speaker at one event. Two Nearformers at
  JSDay count as 2.
- **An acceptance** is a speaker-talk dated in the year that is
  - ticked `Speaking` on the sheet (a `Speak…` engagement), **or**
  - in `Who` on a Notion page with Organiser ∋ `Tech / Speaker Programme`,
    Engagement ∋ `Speak` and Status ∋ `Confirmed`.

  A speaker-talk on both is counted once (`both`).

- **Given** means the event's last day is before the as-of date. An event in
  progress is accepted but **not yet given**. Say so in chat.
- **Tech programme only.** Exclude pages without the tech organiser (Marketing
  or Sales panels, TedX, SXSW) and unconfirmed pages (`Suggested`,
  `For Sales consideration`). List them as excluded so they're visible.

Anything the script labels `ambiguous` is left out of the count and shown to
Ryan. Don't fold it in or drop it yourself.

## Step 0 — preconditions

```bash
npm run chrome:status          # conference Chrome on 9311 — check, never assume
npm run sheet:probe -- --save  # refresh .data/sheet/ (read-only, gviz)
```

If Chrome isn't listening, tell Ryan to run `npm run chrome:run` and sign in,
then wait. **Don't report numbers from a stale `.data/sheet/`** without saying
how old it is (`ls -la .data/sheet`). The probe has to report 6 of 6 tabs read.

## Step 1 — pull Notion (you are the transport)

Data source: `collection://28b11369-07e7-4e0a-819c-536fd577f5a2`

```sql
SELECT url, "Name", "date:Date:start" AS d_start, "date:Date:end" AS d_end,
       "Event Type" AS etype, "Status", "Engagement", "Who", "Organiser"
FROM "collection://28b11369-07e7-4e0a-819c-536fd577f5a2"
WHERE "date:Date:start" >= '<YEAR>-01-01' AND "date:Date:start" < '<YEAR+1>-01-01'
  AND ("Engagement" LIKE '%Speak%' OR "Organiser" LIKE '%Tech%'
       OR ("Who" IS NOT NULL AND "Who" != '[]'))
ORDER BY d_start
```

Report the row count (92 on 2026-11-10). Keep every row that has a speaker,
plus tech-organiser `Speak` rows that have none. The script does the filtering,
so don't pre-filter by status or organiser.

### Resolve every `Who` ID to name + email

1. `get_users(user_id: "<id>")`, run in parallel for all IDs. This works for
   members **and some guests**.
2. For IDs that come back empty, use
   `search(query: "<sheet email>", query_type: "user")` with the emails of that
   year's sheet speakers. Don't loop `get_users` with names or emails: it can't
   see guests (see CLAUDE.md).
3. Leave an ID unresolved if both fail. The script matches unresolved speakers
   to sheet rows on date + event name and labels them. **Report every
   unresolved ID to Ryan.** On 2026-11-10 these were Ludovico Besana
   (`7ecfba85…`) and the Saskatchewan page's `143d872b…`, which is not Adam
   Barrett's real ID (`333d872b…`).

Write `.data/notion/allhands.json`:

```json
{ "fetchedAt": "YYYY-MM-DD", "query": "<what you ran + row count>",
  "pages": [ { "url", "name", "start", "end", "etype",
               "status": [], "engagement": [], "organiser": [], "who": ["<uuid>"] } ],
  "users": { "<uuid>": { "name", "email" } } }
```

Arrays must be real JSON arrays, not the JSON-string columns SQL returns. Use
bare UUIDs in `who` (strip `user://`).

## Step 2 — run the join

```bash
npm run report:allhands -- --year <YEAR> --as-of <YYYY-MM-DD>
npm run report:allhands -- --json   # if you need the rows
```

The script ([scripts/report/allhands.js](../../../scripts/report/allhands.js))
decides everything here. It matches sheet to Notion on speaker email local part
(so `@nearform.com` and `@thenearformway.com` compare equal) plus a start date
within ±3 days. Ties are broken on event-name overlap. Each row carries a basis:
`both`, `sheet-only`, `notion-only` or `ambiguous`.

Read the coverage line first. Sheet records read, the year's rows, ticked vs
unticked, Notion pages and unresolved speakers all go to Ryan. A quiet result
and a broken read must not look the same.

## Step 3 — report to Ryan

- The two tables, with columns Date · Event · Speaker · Basis, plus a Notes
  column for anything not `both`.
- The data-point line, with last time's figure beside it.
- In chat, after the tables:
  - events in progress (accepted, not yet given)
  - `ambiguous` rows, and what decision each one needs
  - excluded/out-of-programme rows, briefly
  - **data gaps the join found**: `sheet-only` means a ticked sheet row with
    no Notion page (CloudConf 2026 was one). `notion-only` means a speaker
    who never filed the form. Offer to fix each gap through `/conf-process`;
    never fix one silently.
  - the sheet-only figure the script prints, which is useful when comparing
    with figures from before 2026-11-10

## Never

- Write to Notion or the sheet from this skill. It is read-only. Fixes go
  through `/conf-process` with its dry-run rules.
- Count an `ambiguous` row, or pick between two Notion pages, without Ryan.
- Change the definition above without Ryan. Log any change in
  `docs/decisions.md`, and note in the output that figures across the change
  aren't comparable.
