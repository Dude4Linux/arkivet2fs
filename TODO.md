# To do

The open items for arkivet2fs, kept current: an item done is removed in the commit that
does it (the CHANGELOG says what changed), and an item a review skips is added. The
release history and the phases are in `release-plan.md`; the design notes in `plan.md`.

## Release and outreach

- **A call for testers** (release-plan.md, Phase 8): the post for a Norwegian
  genealogy Facebook group is drafted (kept outside the repo) and the group's admin
  agreed. To go out now that the stores have the current version.
- **Opera add-ons:** list the extension there too (the same zip as the other stores).
- **A RootsTech 2027 presentation**, once the testers' feedback is in.
- **Search engines:** the website was submitted to Google Search Console on
  2026-12-19 (sitemap and the four pages' indexing requested). Check about a week
  later that the pages are indexed (`site:dude4linux.github.io/arkivet2fs`); the
  sitemap's "Couldn't fetch" was Search Console's pending status, not a fault.
  Bing (Webmaster Tools can import from Search Console) is still to do.

## Features

- **"Create source" on a search hit:** run the record straight from search.html
  (fetch the page, `extractRecord(doc)`, which already reads fetched pages), without
  opening the DA page first (plan.md, "Later").
- **More record types:** tax, school and property records (`ai_prompt.md`).

## Code follow-ups

Skipped at a review, for a later release:

- `placeSpelling()` into `placeIn()` (skipped at 1.8.6's /simplify): a census
  residence like "Ringsager" is still read as a farm there.
- One check for the birth and the christening: `birthDayChristening()` (1.8.9) and
  `dateSlip()` both compare the record's birth with its baptism; they could be one
  "birth/christening cross-check" (1.8.9's /simplify).
- `da_record.js` line 2: the comment's "see CLAUDE.md" is out of date (the notes are in
  ARCHITECTURE.md).

## Waiting on others

- **The Nynorsk texts** need a native reader (plan.md, "Open for review").
- **The source's language:** whether the source should follow the language chosen,
  as the reason for attaching does, the notes too (plan.md, "Open for review").
- **Browser retests** in LibreWolf and Opera of the current version.

## Ideas for future versions

- **Mark the sources the extension creates:** add "Created by: Arkivet2FS" to each
  source it creates, so that one is always recognized, and refuse to update a source
  it did not create (today a SourceBox source with the same title and record is
  updated). Sources made before need to keep working: recognize them by their title
  (as now), perhaps also by the citation's form ("Permanent ID: …" and
  "database, National Archives of Norway, Digitalarkivet"), which `recordIds()`
  already reads. To decide: where the mark goes (the citation, the notes, or
  another field FS keeps), and that a hand-made source citing the same DA record
  isn't taken for one of ours.
- **Record both dates or places when sources disagree:** the linker now offers to
  keep FS's date or place or replace it with the record's; there's no way to keep
  both. Explore whether FS's **Custom Event** can hold an alternative birth,
  baptism or marriage date and place (a title, date, place and description, tagged
  with the DA source). The linker's row would then offer: 1. keep FamilySearch's,
  2. replace it with the record's, 3. add a custom event from the record. To
  explore: what FS's Custom Event form takes (title, type), how it shows on the
  person's page and in FS's own record hints, and whether a second christening or
  marriage event is allowed as an ordinary fact instead.
