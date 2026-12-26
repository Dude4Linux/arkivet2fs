// The DA Linker's hands on FamilySearch (linker.js injects this into an FS tab and
// sends one step at a time; each answers {ok, ...} or {ok: false, error}):
//   findSource   — in the SourceBox: search all folders for the title, and give the
//                  sources of exactly that title (reads only)
//   attachedTo   — on a source's Attached To page: the persons and the couple
//                  relationships it is attached to (reads only)
//   createSource — in the SourceBox: Create Source, fill the form (the notes marked
//                  "Created by Arkivet2FS …"), Save, and find the new source's row (its
//                  ID, from data-testid="row-<ID>-title")
//   editSource   — in the SourceBox: the source's Edit, write the linker's fields over
//                  those that differ (the notes marked "Modified by Arkivet2FS …"), a
//                  change reason, Save (Cancel when none differ, or the source is
//                  another record's or not one this extension made); with `read`, FS's
//                  fields only, Cancel
//   attach       — in the SourceBox: the row's Attach, "By ID" with the PID, the
//                  reason, Attach
//   coupleId     — on a spouse's page: the couple relationship of two spouses (its ID,
//                  from its Add Source menu's SourceBox link) and its sources (reads
//                  only; the dialog is closed)
//   attachCouple — in the SourceBox opened for the couple: the row's Attach, the
//                  reason, Attach
//   tag          — on the person's Sources tab: open the source's row, Add Tags, add
//                  the vital tags (and a residence) asked for, Save (FS may instead
//                  open its tag dialog right after attaching; attach sets them there)
//   findPerson   — on a tree person's page: Add Child (of the couple), Add Spouse or
//                  Add Parent, fill FS's form with the new person, Next, and give the
//                  possible matches FS lists (nothing is saved; the dialog stays open)
//   createPerson — in that dialog: Create Person, and the new person's PID
//   addMatch     — in that dialog: a match's Add Match, which links that person in
//                  the relation (nothing when the page shows them so already)
//   cancelAdd    — in that dialog: Cancel
//   addFact      — on a tree person's page: an alternate name, a missing fact or event,
//                  or a vital changed, in FS's fact form; `save` false: the fields as
//                  FS took them (standard places) read back, Cancel, nothing saved
//   tagFact      — there: the fact's view, Tag Sources, the source by its ID, Tag To
//   placeNames   — on FS's Places page searched for a place: the entries of that name
//                  in Norway, and one entry's name in each period of its timeline
//                  (reads only)
// Nothing here runs by itself: the user starts it on the linker page, after reviewing.
// Injected again for each step and page, so it installs its listener only once.

if (!window.__arkivet2fsAttach) {
  window.__arkivet2fsAttach = true;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const byTestId = (id, root = document) => root.querySelector('[data-testid="' + id + '"]');

  // FS's security service (Imperva) answering with its block page instead of FS: the
  // page at the address asked for, holding only an iframe of `/_Incapsula_Resource`,
  // whose address gives the error code (`edet`) and incident ID; null otherwise
  function blockedPage() {
    const frame = document.querySelector('iframe[src*="_Incapsula_Resource"]');
    if (!frame) return null;
    let params;
    try { params = new URL(frame.getAttribute('src'), location.href).searchParams; } catch (e) { params = new URLSearchParams(); }
    const word = (s) => (/^[\w-]{1,80}$/.test(s || '') ? s : '');
    return { code: word(params.get('edet')), incident: word(params.get('incident_id')) };
  }

  // The block page as an error (`blocked`), in English: linker.js translates it
  function blockedError(block) {
    const detail = [block.code && 'error ' + block.code, block.incident && 'incident ID ' + block.incident].filter(Boolean).join(', ');
    const error = new Error("FamilySearch's security service blocked the page" + (detail ? ' (' + detail + ')' : '') +
      '. Open FamilySearch in this browser to see why; its page says what to do.');
    error.blocked = true;
    return error;
  }

  // How long a form or dialog may take to open after its button was clicked: longer than
  // other waits, since giving up costs the page loaded again and the form filled anew
  // (linker.js factStep()). linker.js STEP_LIMIT must hold a whole step's waits.
  const FORM_WAIT = 45000;
  // The waits of a step that took this long or more, given with its answer (`waits`), for
  // the linker's report: [{what, ms, ranOut}]
  const SLOW_WAIT = 3000;
  let slowWaits = [];

  // Wait until `find()` returns something (polling; FS is a React app that renders late);
  // FS's block page ends the wait at once, since nothing of FS's comes on it
  async function waitFor(find, what, timeoutMs = 20000) {
    const start = Date.now();
    const waited = (ranOut) => {
      const ms = Date.now() - start;
      if (ms >= SLOW_WAIT) slowWaits.push({ what, ms, ...(ranOut ? { ranOut } : {}) });
    };
    while (Date.now() - start < timeoutMs) {
      const found = find();
      if (found) {
        waited(false);
        return found;
      }
      const block = blockedPage();
      if (block) throw blockedError(block);
      await sleep(150);
    }
    waited(true);
    // `timeout`: FS was slow (a tab not drawn, a busy page); linker.js may try again
    throw Object.assign(new Error('FamilySearch did not show ' + what + ' in time.'), { timeout: true });
  }
  const waitGone = (find, what, timeoutMs = 20000) => waitFor(() => !find(), what, timeoutMs);

  // Set an input's value so React sees it: the native setter (React tracks the value
  // set through it), then the events FS's fields listen for (input, change, blur)
  function setValue(element, value) {
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
      element = element && element.querySelector('input, textarea');
      if (!element) throw new Error('No field to fill in');
    }
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(element, value || '');
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    element.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();

  // The SourceBox's rows: [{id, title}]. FS shows a dated source's title with the
  // date's year in front ("1864, Hans ... - Marriage"), which isn't the title: that
  // year is dropped when it is the one in the row's date (`row-<ID>-date`, "Source
  // Date" and the date, in the page's language).
  function sourceRows() {
    return [...document.querySelectorAll('[data-testid^="row-"][data-testid$="-title"]')].map((el) => {
      const id = el.getAttribute('data-testid').replace(/^row-/, '').replace(/-title$/, '');
      let title = clean(el.textContent);
      const years = clean(byTestId(`row-${id}-date`)?.textContent).match(/\d{4}/g);
      const year = years && years[years.length - 1];
      if (year && title.startsWith(year + ', ')) title = title.slice(year.length + 2);
      return { id, title };
    });
  }

  function checkSourceBox() {
    if (!/\/sources\/sourcebox/i.test(location.pathname)) {
      throw new Error('FamilySearch did not open the SourceBox. Please sign in to FamilySearch and try again.');
    }
  }

  // The SourceBox's search (all folders; Home shows only its newest sources): search
  // for the text and give the rows it shows. The list empties while it loads, then
  // shows the hits or "No sources found." It's done only when every row has the text
  // (FS shows titles containing it) or none is found: Home's rows, also ones still
  // coming in after the click, aren't the hits, even when one of them has the text
  // (a list that didn't empty in time). Should FS show a hit without the text, rows of
  // which one has it are taken after all, once the wait is over.
  async function searchSourceBox(text) {
    const field = await waitFor(() => {
      const f = byTestId('source-box-filter-field');
      return f && (f.matches('input') ? f : f.querySelector('input'));
    }, 'the SourceBox search');
    const search = async () => {
      setValue(field, text);
      await sleep(200);
      (await waitFor(() => byTestId('source-box-search-button'), 'the SourceBox search')).click();
      // the list emptying to load, when it does so in time
      try { await waitFor(() => !sourceRows().length, 'the SourceBox search', 3000); } catch (e) { /* already loaded */ }
    };
    const wanted = clean(text).toLowerCase();
    const none = () => /No sources found/i.test(document.body.textContent);
    const has = (r) => r.title.toLowerCase().includes(wanted);
    const done = (all = true) => {
      const rows = sourceRows();
      return rows.length ? (all ? rows.every(has) : rows.some(has)) : none();
    };
    const hits = async (ms) => {
      try {
        await waitFor(done, 'the SourceBox search', ms);
      } catch (e) {
        if (!done(false)) throw e;
      }
    };
    const answer = async (first, again) => {
      await hits(first);
      // Still so a moment later: the list didn't only empty to load
      await sleep(700);
      if (!done()) await hits(again);
    };
    await search();
    try {
      await answer(10000, 5000);
    } catch (e) {
      if (!e.timeout) throw e;
      // On a SourceBox just opened, FS can take the first click before its page is
      // ready and show Home's rows instead (report #7): search again
      await search();
      await answer(15000, 10000);
    }
    return sourceRows();
  }

  // The sources with this title, wherever they are in the SourceBox: [{id, title}].
  // With none, those of an `older` title holding the text searched for (`search`, a
  // part of the title; else the title), which the search (titles containing the text)
  // shows too: a source made before, with the year in front or without the date at
  // the end; `title` then says which.
  async function findSource({ title, older = [], search }) {
    checkSourceBox();
    const wanted = clean(title);
    if (!wanted) throw new Error('The source needs a title.');
    const text = clean(search || '') && wanted.includes(clean(search)) ? clean(search) : wanted;
    const rows = await searchSourceBox(text);
    for (const name of [wanted, ...older.map(clean).filter((o) => o && o !== wanted && o.includes(text))]) {
      const sources = rows.filter((r) => r.title === name);
      if (sources.length) return { ok: true, sources, title: name };
    }
    return { ok: true, sources: [] };
  }

  // Who the source is attached to, from its Attached To page: {title, persons: [{pid,
  // name, lifespan}], couples: [{id, pids}]}. The persons come after the heading; a
  // source attached to no one shows none. A couple relationship's entry
  // (attach-to-<relationship ID>-persons, its entity type "Couple") holds the husband
  // and wife as plain `person`s, not attach-to-<PID>-person: they aren't persons with
  // the source.
  const PID = /^[A-Z0-9]{4}-[A-Z0-9]{2,4}$/;

  async function attachedTo({ sourceId }) {
    if (!/\/sources\/attachedto\//i.test(location.pathname)) {
      throw new Error('FamilySearch did not open the source\'s Attached To page. Please sign in to FamilySearch and try again.');
    }
    const heading = await waitFor(() => byTestId('attach-to-title'), 'the source\'s Attached To page', 30000);
    const persons = () => [...document.querySelectorAll('[data-testid^="attach-to-"][data-testid$="-person"]')];
    const entries = () => [...document.querySelectorAll('[data-testid^="attach-to-"][data-testid$="-persons"]')];
    try { await waitFor(() => persons().length || entries().length, 'the attached persons', 5000); } catch (e) { /* attached to no one */ }
    await sleep(500);
    return {
      ok: true,
      sourceId,
      title: clean(heading.textContent),
      persons: persons().map((node) => {
        const pid = clean(byTestId('pid', node)?.textContent) || node.getAttribute('data-testid').replace(/^attach-to-/, '').replace(/-person$/, '');
        return { pid: pid.toUpperCase(), name: clean(byTestId('fullName', node)?.textContent), lifespan: clean(byTestId('lifespan', node)?.textContent) };
      }).filter((p) => PID.test(p.pid)),
      couples: entries().map((node) => {
        const id = node.getAttribute('data-testid').replace(/^attach-to-/, '').replace(/-persons$/, '').toUpperCase();
        const type = clean(byTestId('attach-to-' + id + '-entity-type', node)?.textContent || byTestId('attach-to-' + id + '-entity-type')?.textContent);
        const pids = [...node.querySelectorAll('[data-testid="person"] [data-testid="pid"]')].map((e) => clean(e.textContent).toUpperCase());
        // a couple: so named, or two persons in an entry that is no one's own
        const couple = /couple/i.test(type) || (!type && pids.length === 2 && !node.querySelector('[data-testid$="-person"]'));
        return couple && PID.test(id) ? { id, pids: pids.filter((p) => PID.test(p)) } : null;
      }).filter(Boolean)
    };
  }
  const FIELDS = {
    date: 'input[data-testid="source-date-field"]',
    title: 'input[data-testid="source-title-field"]',
    url: 'input[data-testid="source-web-page-field"]',
    citation: 'textarea[data-testid="source-citation-field"]',
    notes: 'textarea[data-testid="source-notes-field"]'
  };

  // The mark on the sources this extension makes, the notes' last lines: "Created by
  // Arkivet2FS 1.9.0, 21 December 2026" (`stamp`, the linker's: the version and the
  // day, "1.9.0, 21 December 2026"), and once an update has changed the source, "Modified by Arkivet2FS …" (the
  // latest only: FS keeps the source's history). Left out when fields are compared.
  const STAMP = /^(Created|Modified) by Arkivet2FS\b/;
  const lines = (text) => String(text || '').replace(/\r\n/g, '\n').split('\n');
  function withoutStamp(notes) {
    return lines(notes).filter((l) => !STAMP.test(l.trim())).join('\n').trim();
  }
  // The notes with the mark: a new source's "Created by"; an update's "Modified by",
  // after FS's own "Created by" (`fsNotes`). A source made before the mark has none:
  // it gets one from the day its citation (`fsCitation`) says the record was accessed,
  // the day it was made or its citation last rewritten, without a version, which
  // the source doesn't tell
  function stampNotes(notes, stamp, fsNotes, fsCitation) {
    if (!stamp) return notes;
    const accessed = /Permanent ID:? [a-z]{2}\d{14,} \([^)]*? : accessed (\d{1,2} [A-Z][a-z]+ \d{4})\)/.exec(fsCitation || '');
    const created = fsNotes === undefined ? 'Created by Arkivet2FS ' + stamp
      : lines(fsNotes).map((l) => l.trim()).find((l) => /^Created by Arkivet2FS\b/.test(l)) ||
        (accessed ? 'Created by Arkivet2FS, ' + accessed[1] : '');
    const marks = [created, fsNotes === undefined ? '' : 'Modified by Arkivet2FS ' + stamp].filter(Boolean);
    const body = withoutStamp(notes);
    return (body ? body + '\n\n' : '') + marks.join('\n');
  }
  // A source this extension made: its mark, or, made before the mark (1.9.0), the
  // citation every version wrote ("…; database, National Archives of Norway,
  // Digitalarkivet…") or notes that start with the record's "Permanent ID: …". A
  // source someone made by hand for the record has neither.
  function madeByUs(citation, notes) {
    return lines(notes).some((l) => STAMP.test(l.trim())) ||
      /database, National Archives of Norway, Digitalarkivet/.test(citation || '') ||
      /^Permanent ID:? [a-z]{2}\d{14,}/i.test(withoutStamp(notes));
  }

  // A Create/Edit Source field filled in. The date is a combobox (seen 2026-11-12): text
  // set in it without picking FS's suggestion ("14 January 1828", the one listed) was
  // not kept, and the source saved with no date; the other fields are plain
  async function fillSourceField(field, value) {
    if (field.getAttribute('role') === 'combobox' && value) {
      // An entry of FS's list clicked, also the text as typed: kept (typing it again would
      // undo the choice); none listed: set as before
      if ((await comboInput(field, 'date', value)).clicked) return;
    }
    setValue(field, value);
  }

  // Create the source, or use the one already in the SourceBox with this title (the
  // linker looks first with findSource; this sees only the rows Home shows)
  async function createSource(source) {
    checkSourceBox();
    const create = await waitFor(() => byTestId('source-box-create-source-button'), 'the Create Source button');
    // The list loads after the toolbar
    await sleep(1500);
    const title = clean(source.title);
    const existing = sourceRows().find((r) => r.title === title);
    if (existing) return { ok: true, sourceId: existing.id, existing: true };
    const before = new Set(sourceRows().map((r) => r.id));

    create.click();
    await waitFor(() => byTestId('source-save-button'), 'the Create Source form', FORM_WAIT);
    await sleep(800);
    const missing = [];
    for (const [key, selector] of Object.entries(FIELDS)) {
      const field = document.querySelector(selector);
      if (field) await fillSourceField(field, key === 'notes' ? stampNotes(source.notes, source.stamp) : source[key]);
      else missing.push(key);
    }
    if (missing.includes('title')) throw new Error('The Create Source form has no title field.');
    await sleep(300);
    byTestId('source-save-button').click();
    await waitGone(() => byTestId('source-save-button'), 'the saved source (the form stayed open; is a field invalid?)');

    // The new row: a new ID with this title, never any new ID (report #13: Home's list,
    // not loaded yet when `before` was read, showed the source made just before this
    // one first, and its ID was taken). Not on Home in time: the SourceBox's search
    // for the title, where the one source of the title not there before is it (the
    // linker looked for the title first and found none)
    const fresh = (r) => !before.has(r.id) && r.title === title;
    let rows;
    try {
      rows = [await waitFor(() => sourceRows().find(fresh), 'the new source in the SourceBox')];
    } catch (e) {
      if (!e.timeout) throw e;
      rows = (await searchSourceBox(title)).filter(fresh);
    }
    if (rows.length !== 1) {
      throw new Error(rows.length
        ? 'The source was saved, but the SourceBox has more than one new source with its title; nothing was attached. Attach the right one by hand.'
        : 'The source was saved, but the SourceBox doesn\'t list it under its title; nothing was attached. Attach it by hand.');
    }
    return { ok: true, sourceId: rows[0].id, missing };
  }

  // The DA permanent IDs a source names: any in its web page (the record's address),
  // and those after "Permanent ID" in the citation and notes (not the scan's IDs,
  // which records of the same page share)
  function recordIds(url, ...texts) {
    const ids = new Set();
    for (const m of (url || '').matchAll(/(?<![a-z0-9])([a-z]{2}\d{14,})(?![0-9])/gi)) ids.add(m[1].toLowerCase());
    for (const text of texts) {
      for (const m of (text || '').matchAll(/Permanent ID:?\s*([a-z]{2}\d{14,})(?![0-9])/gi)) ids.add(m[1].toLowerCase());
    }
    return ids;
  }

  // Edit a source already in the SourceBox: its row's Edit (in the row's menu, clicked
  // as it is; a source Home doesn't show is searched for by its title), then the same
  // form as Create Source with a change reason. Only fields that differ are written; a
  // field the linker has empty keeps what FS has. Nothing differs: Cancel, so the
  // source's history on FS gets no change.
  // A field as FS has it and as the linker has it are the same (line ends aside; a
  // citation also when only the day it was accessed differs, which changes each run;
  // notes without the mark)
  function sameField(key, theirs, ours) {
    const text = (s) => (key === 'notes' ? withoutStamp(s) : String(s || '').replace(/\r\n/g, '\n').trim());
    const access = (s) => (key === 'citation' ? s.replace(/ : accessed [^)]*\)/g, ' : accessed)') : s);
    return access(text(theirs)) === access(text(ours));
  }

  // `title`: the title the SourceBox has it by, when not the source's own (an older
  // one); `stamp`: the mark's version and day
  async function editSource({ sourceId, source, reason, read, title, sameRecord = [], stamp }) {
    checkSourceBox();
    const findButton = () => byTestId('row-' + sourceId + '-edit-button');
    let button;
    try {
      button = await waitFor(findButton, 'the source in the SourceBox', 6000);
    } catch (e) {
      await searchSourceBox(clean(title || source.title));
      button = await waitFor(findButton, 'the source in the SourceBox');
    }
    button.click();
    await waitFor(() => byTestId('source-save-button'), 'the Edit Source form', FORM_WAIT);
    await sleep(800);
    // Only the source of this record is written over: titles can repeat (a common
    // name, the same year and parish), and the source may be attached to others
    const fieldText = (key) => { const f = document.querySelector(FIELDS[key]); return f ? f.value : ''; };
    // ours: the record's, and its other people's entries (`sameRecord`, the linker's)
    const ours = recordIds(source.url, source.citation);
    for (const id of sameRecord) if (/^[a-z]{2}\d{14,}$/i.test(id || '')) ours.add(id.toLowerCase());
    const theirs = recordIds(fieldText('url'), fieldText('citation'), fieldText('notes'));
    const cancelEdit = () => { const cancel = byTestId('source-cancel-button'); if (cancel) cancel.click(); };
    const allFields = () => Object.fromEntries(Object.keys(FIELDS).map((key) => [key, fieldText(key).replace(/\r\n/g, '\n')]));
    if (ours.size && ![...theirs].some((id) => ours.has(id))) {
      // read: its fields too when this extension made it, which may be of the same entry
      // in another transcription of the book (the linker's check)
      const fields = read && madeByUs(fieldText('citation'), fieldText('notes')) ? { fields: allFields() } : {};
      cancelEdit();
      return { ok: false, otherRecord: true, sourceId, other: [...theirs][0] || '', ...fields,
        error: 'The source of this title in the SourceBox is of another record' + (theirs.size ? ' (' + [...theirs][0] + ')' : '') + '; nothing was changed.' };
    }
    // Nor a source of the record someone made by hand
    if (!madeByUs(fieldText('citation'), fieldText('notes'))) {
      cancelEdit();
      return { ok: false, notOurs: true, sourceId, error: 'The source of this title in the SourceBox wasn\'t made by Arkivet2FS; nothing was changed.' };
    }
    // Only read (the linker's check): FS's fields, the dialog cancelled
    if (read) {
      const fields = allFields();
      cancelEdit();
      await waitGone(() => byTestId('source-save-button'), 'the Edit Source form to close', 10000).catch(() => {});
      return { ok: true, sourceId, fields };
    }
    const fsCitation = fieldText('citation');  // before it's written over: its access day
    const changed = [];
    const missing = [];
    for (const [key, selector] of Object.entries(FIELDS)) {
      const field = document.querySelector(selector);
      const want = (source[key] || '').trim();
      if (!field) { if (want) missing.push(key); continue; }
      if (!want || sameField(key, field.value, want)) continue;
      if (key !== 'notes') await fillSourceField(field, source[key]);
      changed.push(key);
    }
    if (!changed.length) {
      cancelEdit();
      return { ok: true, sourceId, changed, missing };
    }
    // The notes, the linker's or FS's kept, marked as modified
    const notes = document.querySelector(FIELDS.notes);
    if (notes && (changed.includes('notes') || stamp)) {
      setValue(notes, stampNotes(changed.includes('notes') ? source.notes : notes.value, stamp, notes.value, fsCitation));
    }
    const why = document.querySelector('textarea[data-testid="source-change-reason-field"]');
    if (why && reason) setValue(why, reason);
    await sleep(300);
    byTestId('source-save-button').click();
    await waitGone(() => byTestId('source-save-button'), 'the saved source (the form stayed open; is a field invalid?)');
    return { ok: true, sourceId, changed, missing };
  }

  // A source's Attach button in the SourceBox (a source Home doesn't show, in a folder
  // or older, is searched for by its title)
  async function rowAttachButton(sourceId, title) {
    const find = () => byTestId('row-' + sourceId + '-attach-button');
    try {
      return await waitFor(find, 'the source in the SourceBox', title ? 6000 : 20000);
    } catch (e) {
      if (!title || e.blocked) throw e;
      await searchSourceBox(clean(title));
      return waitFor(find, 'the source in the SourceBox');
    }
  }

  const ATTACH_WAIT_MS = 45000;
  // FS's Attach dialog at its Find step (the ID field or its tab in it)
  const attachDialog = () => [...document.querySelectorAll('[role="dialog"]')]
    .find((d) => byTestId('find-options-id-field', d) || byTestId('find-options-by-id-tab', d));
  // Closed by its Close or Cancel button, else by Escape: nothing attached
  function closeAttachDialog(dialog) {
    const button = [...dialog.querySelectorAll('button')].find((b) => /^close$/i.test(b.getAttribute('aria-label') || '') ||
      /^cancel$/i.test(clean(b.textContent)));
    if (button) button.click();
    else dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
  }

  // Attach the source to a person by PID, with a reason
  // (a source Home doesn't show, in a folder or older, is found by its title). A
  // failure before the Attach click is `unsaved`: only then can it be tried again
  // without the attach having gone through; after it, FS may have attached it.
  async function attach({ sourceId, title, pid, reason, tags, residence }) {
    const { reasonField, shown, already } = await findForAttach({ sourceId, title, pid }).catch((e) => { throw unsaved(e); });
    if (already) return { ok: true, already: true };
    setValue(reasonField, reason);
    await sleep(300);
    const button = await waitFor(() => byTestId('reason-to-attach-attach-button'), 'the Attach button', 10000).catch((e) => {
      byTestId('reason-to-attach-cancel-button')?.click();
      throw unsaved(e);
    });
    button.click();
    await waitGone(() => byTestId('reason-to-attach-attach-button'), 'the attached source (the dialog stayed open)');
    // FS may offer the tags right away: set them there
    await sleep(1500);
    const tagSave = byTestId('add-tagging-save-button');
    if (tagSave && tags) {
      const result = await setTags(tagSave, tags, residence);
      return { ok: true, person: shown, tagged: result };
    }
    return { ok: true, person: shown };
  }
  // FS's answer to Find for a person who has the source: "This source is already
  // attached to this person." and OK (seen 2026-12-04), in place of the reason field
  const alreadyAttached = () => byTestId('reason-to-attach-already-attached-ok-button') ||
    [...document.querySelectorAll('[role="dialog"]')].filter((d) => /already attached/i.test(d.textContent))
      .flatMap((d) => [...d.querySelectorAll('button')]).find((b) => /^ok$/i.test(clean(b.textContent))) || null;
  // An Attach dialog an earlier step left at its reason or "already attached" step
  function leftoverAttachDialog() {
    alreadyAttached()?.click();
    byTestId('reason-to-attach-cancel-button')?.click();
  }

  // The Attach dialog of the source's row with the person found by PID: {reasonField,
  // shown}, or {already: true} when FS says the person has the source (OK clicked)
  async function findForAttach({ sourceId, title, pid }) {
    checkSourceBox();
    leftoverAttachDialog();
    (await rowAttachButton(sourceId, title)).click();
    const tab = await waitFor(() => byTestId('find-options-by-id-tab'), 'the Attach dialog', FORM_WAIT);
    tab.click();
    const field = await waitFor(() => byTestId('find-options-id-field'), 'the ID field');
    setValue(field.matches('input') ? field : field.querySelector('input') || field, pid);
    const next = await waitFor(() => {
      const b = byTestId('find-options-by-id-next-button');
      return b && !b.disabled ? b : null;
    }, 'the Find button');
    next.click();

    // The person's reason dialog, or an error under the ID field. FS can take long to
    // find the person on a busy day: 45 s. On a failure the Attach dialog is closed, so
    // the next attach doesn't meet it, and what it showed goes with the error.
    const reasonOf = () => document.querySelector('textarea[data-testid="reason-to-attach-reason-field"]');
    try {
      await waitFor(() => reasonOf() || alreadyAttached(),
        'the person ' + pid + ' (is the ID right, and is the source not already attached?)', ATTACH_WAIT_MS);
    } catch (e) {
      const dialog = attachDialog();
      if (dialog && !e.blocked) {
        // its words with a space between elements (textContent runs "Find by IDFind" together)
        const words = [];
        const walk = document.createTreeWalker(dialog, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) if (clean(walk.currentNode.textContent)) words.push(clean(walk.currentNode.textContent));
        e.dialog = words.join(' ').slice(0, 300);
        closeAttachDialog(dialog);
      }
      throw e;
    }
    const reasonField = reasonOf();
    if (!reasonField) {
      alreadyAttached().click();
      await waitGone(alreadyAttached, 'FamilySearch\'s "already attached" dialog', 5000).catch(() => {});
      return { already: true };
    }
    const person = byTestId('reason-to-attach-person');
    const shown = person ? clean(person.textContent) : '';
    const pids = pidsInText(shown);
    if (pids.length && !pids.includes(pid.toUpperCase())) {
      byTestId('reason-to-attach-cancel-button')?.click();
      throw new Error('FamilySearch showed another person (' + shown + ') for ' + pid + '.');
    }
    return { reasonField, shown };
  }

  // --- A marriage's couple relationship ------------------------------------------
  // FS keeps a couple's marriage as the relationship's own (looked at 2026-11-23, read
  // only): the family card on a spouse's page (family-<PID>_<PID>) has
  // couple-relationship-view-button, a dialog with the couple's facts and sources
  // (source-button_view-<ID>) and Add Source (source-list.add-button), whose "Attach
  // From Source Box" item links to the SourceBox in the couple's context:
  // sourceBox?entityId=<relationship ID>&entityType=couple. The relationship ID is
  // shown nowhere else. There a row's Attach opens the reason dialog for the couple at
  // once (reason-to-attach-spouse1, -spouse2), with no search by ID.

  const coupleDialog = () => [...document.querySelectorAll('[role="dialog"]')].find((d) => byTestId('person1-COUPLE-relationship', d));

  // On a spouse's page: the couple relationship of the two, and its sources ({ok,
  // coupleId, sources}; coupleId null when FS has no family of the two). The dialog
  // and the Add Source menu are only opened and closed: nothing is clicked in them.
  async function coupleId({ pid, spouse }) {
    pid = (pid || '').toUpperCase();
    spouse = (spouse || '').toUpperCase();
    const dialog = await openCoupleDialog(pid, spouse);
    if (!dialog) return { ok: true, coupleId: null, sources: [] };
    try {
      const sources = [...dialog.querySelectorAll('[data-testid^="source-button_view-"]')]
        .map((b) => b.getAttribute('data-testid').replace(/^source-button_view-/, '').toUpperCase());
      const add = await waitFor(() => byTestId('source-list.add-button', coupleDialog() || dialog), 'the couple\'s Add Source button');
      add.click();
      const item = await waitFor(() => byTestId('source-list.add-sourcebox-source-link'), 'the couple\'s Attach From Source Box');
      const link = item.closest('a[href]') || item.querySelector('a[href]');
      let url = null;
      try { url = new URL(link.getAttribute('href'), location.href); } catch (e) { /* none */ }
      const id = url && url.searchParams.get('entityType') === 'couple' ? (url.searchParams.get('entityId') || '').toUpperCase() : '';
      if (!PID.test(id)) throw new Error('FamilySearch gave no couple relationship ID for ' + pid + ' and ' + spouse + '.');
      return { ok: true, coupleId: id, sources: [...new Set(sources)] };
    } finally {
      await closeCoupleDialog();
    }
  }

  // The PIDs in FS's text. FS follows a PID with its characters spaced for screen
  // readers, nothing between ("TEST-LART E S T L A R"; seen 2026-12-18, where the PID
  // was read with the letter after it and the couple taken for another): a PID is the
  // length its spelling follows, else the longest no letter follows
  function pidsInText(text) {
    const s = String(text || '').toUpperCase();
    const found = [];
    for (const m of s.matchAll(/(?<![A-Z0-9])([A-Z0-9]{4})-([A-Z0-9]{2,4})/g)) {
      const pid = (k) => m[1] + '-' + m[2].slice(0, k);
      const after = (k) => s.slice(m.index + m[1].length + 1 + k);
      const lengths = [4, 3, 2].filter((k) => k <= m[2].length);
      const k = lengths.find((k) => after(k).startsWith((m[1] + m[2].slice(0, k)).split('').join(' '))) ||
        lengths.find((k) => !/^[A-Z0-9]/.test(after(k)));
      if (k) found.push(pid(k));
    }
    return found;
  }

  // On a spouse's page: the couple relationship's dialog of the two opened from their
  // family card, its sources' list come; null when FS has no family of the two
  async function openCoupleDialog(pid, spouse) {
    if (![pid, spouse].every((p) => PID.test(p))) throw new Error('Not a FamilySearch PID: ' + pid + ' ' + spouse);
    onPersonPage(pid);
    // The family cards come with the page, the couple's among them
    const card = () => familyCards().find((c) => c.ids.includes(pid) && c.ids.includes(spouse));
    try { await waitFor(() => card() || familyCards().length, 'the family cards', 20000); } catch (e) { if (e.blocked) throw e; }
    if (!card()) await sleep(1500);
    const found = card();
    if (!found) return null;
    const view = byTestId('couple-relationship-view-button', found.node);
    if (!view) throw new Error('FamilySearch shows no couple relationship to open for ' + pid + ' and ' + spouse + '.');
    view.click();
    try {
      const dialog = await waitFor(coupleDialog, 'the couple relationship', FORM_WAIT);
      const text = clean(dialog.textContent).toUpperCase();
      if (!text.includes(pid) || !text.includes(spouse)) throw new Error('FamilySearch showed another couple for ' + pid + ' and ' + spouse + '.');
      // The couple's facts and sources, once they have come
      await sleep(1500);
      return dialog;
    } catch (error) {
      await closeCoupleDialog();
      throw error;
    }
  }

  // The Add Source menu (Escape) and the couple's dialog closed (its Close; it takes a
  // moment to go)
  async function closeCoupleDialog() {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(300);
    const close = coupleDialog()?.querySelector('button[aria-label="Close"]');
    if (close) close.click();
    await waitGone(coupleDialog, 'the couple relationship to close', 5000).catch(() => {});
  }

  // In the SourceBox opened in the couple's context: the row's Attach, the couple's
  // reason dialog (both spouses checked), the reason, Attach. `already` when FS says
  // the source is attached already. FS may offer the tags then (not seen yet): its
  // one marriage tag is set, else the dialog is left as it is.
  async function attachCouple({ sourceId, title, coupleId, pids = [], reason }) {
    checkSourceBox();
    const want = pids.map((p) => String(p).toUpperCase());
    if (!PID.test(String(coupleId || '').toUpperCase()) || want.length !== 2 || !want.every((p) => PID.test(p))) {
      throw new Error('Not a couple relationship: ' + [coupleId, ...want].join(' '));
    }
    (await rowAttachButton(sourceId, title)).click();
    const shown = await waitFor(() => document.querySelector('textarea[data-testid="reason-to-attach-reason-field"]') ||
      alreadyAttached() || byTestId('find-options-by-id-tab'), 'the couple\'s Attach dialog', FORM_WAIT);
    const ok = alreadyAttached();
    if (ok) {
      ok.click();
      return { ok: true, already: true };
    }
    // The SourceBox without the couple's context asks whom to attach to: not here
    if (!shown.matches('textarea')) {
      (byTestId('find-options-cancel-button') || document.querySelector('[role="dialog"] button[aria-label="Close"]'))?.click();
      throw new Error('FamilySearch opened the SourceBox without the couple relationship.');
    }
    // The dialog shows the spouses once FS has loaded them ("[UNKNOWN NAME]" before):
    // waited for until both are there, or two others are
    const spousesNow = () => ['reason-to-attach-spouse1', 'reason-to-attach-spouse2'].map((id) => clean(byTestId(id)?.textContent).toUpperCase());
    const pidsIn = (list) => pidsInText(list.join(' '));
    await waitFor(() => { const p = pidsIn(spousesNow()); return want.every((x) => p.includes(x)) || p.length >= 2; }, 'the couple in the Attach dialog', 15000).catch((e) => { if (e.blocked) throw e; });
    const spouses = spousesNow();
    const found = pidsIn(spouses);
    if (!found.length) {
      byTestId('reason-to-attach-cancel-button')?.click();
      throw Object.assign(new Error('FamilySearch\'s Attach dialog did not show the couple in time; attach the source to the couple by hand.'), { timeout: true });
    }
    if (!want.every((p) => found.includes(p))) {
      byTestId('reason-to-attach-cancel-button')?.click();
      throw new Error('FamilySearch showed another couple (' + clean(spouses.join(', ')) + ') for ' + want.join(' and ') + '.');
    }
    setValue(shown, reason);
    await sleep(300);
    byTestId('reason-to-attach-attach-button').click();
    await waitGone(() => byTestId('reason-to-attach-attach-button'), 'the attached source (the dialog stayed open)');
    await sleep(1500);
    const tagSave = byTestId('add-tagging-save-button');
    if (tagSave) {
      const chips = [...document.querySelectorAll('[data-testid*="tag-chip-"]')].filter((c) => /marriage/i.test(c.getAttribute('data-testid')));
      if (chips.length === 1) {
        if (!chips[0].hasAttribute('data-selected')) chips[0].click();
        await sleep(300);
        tagSave.click();
        await waitGone(() => byTestId('add-tagging-save-button'), 'the saved tags (the dialog stayed open)').catch(() => {});
        return { ok: true, tagged: true };
      }
    }
    return { ok: true };
  }

  // The source's panel on the person's Sources tab: the nearest ancestor of its
  // View button (in a menu that is there, hidden, also while the panel is closed)
  // that holds a source heading; else the panel whose heading has the title
  const HEADING = '[data-testid="source-heading-section"]';
  function sourceRow(sourceId, title) {
    const view = byTestId('source-button_view-' + sourceId);
    for (let n = view; n; n = n.parentElement) {
      if (n.querySelector(HEADING)) return n;
    }
    // By the title only when one panel has it (tags on another source are no use)
    const headings = [...document.querySelectorAll(HEADING)].filter((h) => clean(h.textContent).includes(clean(title)));
    if (headings.length !== 1) return null;
    const heading = headings[0];
    let n = heading;
    while (n.parentElement && n.parentElement.querySelectorAll(HEADING).length === 1) n = n.parentElement;
    return n;
  }

  // Add the source's tags on the person: `tags` are the vital tags to have (Name,
  // Gender, Birth, Christening, Death, Burial), `residence` whether to tag the
  // person's residence (only when the person has exactly one)
  async function tag({ sourceId, title, tags, residence }) {
    if (!/\/tree\/person\/sources\//.test(location.pathname)) throw new Error('FamilySearch did not open the person\'s Sources.');
    // The list loads after the page; a just-attached source can take a while
    const row = await waitFor(() => sourceRow(sourceId, title), 'the source among the person\'s sources', 30000);
    const findAddTags = () => byTestId('source-add-tags-button-' + sourceId) ||
      row.querySelector('[data-testid^="source-add-tags-button-"]');
    // Tag buttons show only on an open panel: its heading is the toggle
    let addTags = findAddTags();
    if (!addTags) {
      const heading = row.querySelector(HEADING);
      const toggle = (heading && heading.closest('[aria-expanded]')) || row.querySelector('[aria-expanded="false"]');
      if (!toggle) throw new Error('Could not open the source on the person\'s Sources.');
      if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
      addTags = await waitFor(findAddTags, 'the source\'s Add Tags button');
    }
    addTags.scrollIntoView?.({ block: 'center' });
    addTags.click();
    const save = await waitFor(() => byTestId('add-tagging-save-button'), 'the tag dialog', FORM_WAIT);
    return { ok: true, ...(await setTags(save, tags, residence)) };
  }

  // In the open tag dialog: the vital tags asked for (chips without data-selected are
  // clicked), a residence, then Save → {changed, notes}
  async function setTags(save, tags, residence) {
    await sleep(500);
    const notes = [];
    const changed = [];
    for (const name of ['Name', 'Gender', 'Birth', 'Christening', 'Death', 'Burial']) {
      const chip = byTestId('source-vital-tag-chip-' + name);
      const want = tags.includes(name);
      if (!chip) {
        if (want) notes.push(name + ' (the person has none)');
        continue;
      }
      // Only adds: tags already there (set by FS or by hand) stay
      if (want && !chip.hasAttribute('data-selected')) {
        chip.click();
        changed.push('+' + name);
        await sleep(150);
      }
    }
    if (residence) {
      const add = byTestId('add-tag-button');
      if (add) {
        add.click();
        await sleep(600);
      }
      const chips = [...document.querySelectorAll('[data-testid="source-conclusion-tag-chip-RESIDENCE"]')];
      if (chips.length === 1) {
        if (!chips[0].hasAttribute('data-selected')) {
          chips[0].click();
          changed.push('+Residence');
        }
      } else {
        notes.push(chips.length ? 'Residence (the person has ' + chips.length + '; tag the right one by hand)' : 'Residence (the person has none)');
      }
    }
    await sleep(300);
    save.click();
    await waitGone(() => byTestId('add-tagging-save-button'), 'the saved tags (the dialog stayed open)');
    return { changed, notes };
  }

  // --- A new person in the tree ----------------------------------------------------
  // FS's Add Child / Add Spouse / Add Parent dialog (data-testid="add-find-flow"): the
  // name, sex, status and the birth and death fields (comboboxes that take one of FS's
  // standard dates and places), Next, then FS's possible matches ("Possible Matches
  // Found (N)", each with Add Match) or "No Match Found", and Create Person.

  const addDialog = () => byTestId('add-find-flow');

  // The button that opens the dialog: a child in the couple's family card (the card's
  // data-testid names both: family-<PID>_<PID>), else with the other parent unknown
  function addButton(relation, anchor, other) {
    if (relation === 'child') {
      if (other) {
        const card = [...document.querySelectorAll('[data-testid^="family-"]')].find((c) => {
          const ids = c.getAttribute('data-testid').replace(/^family-/, '').toUpperCase().split('_');
          return ids.includes(anchor) && ids.includes(other);
        });
        return card ? byTestId('add-child', card) : null;
      }
      return document.querySelector('[data-testid^="add-child-unknown"]');
    }
    return byTestId(relation === 'spouse' ? 'add-spouse' : 'add-parent');
  }

  // A combobox (date, place): the text typed, then FS's first suggestion picked, which
  // makes it standard ("Vågå, Oppland, Norway", the municipality 1781–2019). Without
  // one the text stays as typed. No blur before picking: it closes the list.
  // FS's suggestion to take for a typed date or place. FS's fact dialogs list the text
  // as typed first ("Vågå, Oppland"), then the standard forms, a place's with a line
  // of its kind and years ("Municipality, 1781 - 2019"): the typed entry is skipped,
  // and of the places named like the typed one (the same first part, or as an
  // "Alternate Name:", å as aa: Vaagaa is Vågå; with a farm, the same municipality
  // too) the first whose years hold `year` (Vågå, Oppland for 1846; Vågå, Innlandet
  // from 2020) is taken, else the first. None named so: the text as typed (null when
  // FS doesn't list it), since FS also lists places around the name ("Bakken nedre,
  // Vågå" brings the municipality, and farms called Bakken elsewhere) and the farm
  // would be lost
  // An option's lines: the place's name, then its kind and years, its alternate names
  function optionLines(o) {
    const leaves = [...o.querySelectorAll('*')].filter((e) => !e.children.length && clean(e.textContent)).map((e) => clean(e.textContent));
    return leaves.length ? leaves : [clean(o.textContent)];
  }
  function pickSuggestion(options, typed, year) {
    const fold = (text) => clean(text).toLowerCase();
    let rest = options;
    if (options.length > 1 && fold(options[0].textContent) === fold(typed)) rest = options.slice(1);
    const kinds = rest.filter((o) => optionLines(o).length > 1);
    if (!kinds.length) return rest[0];
    const holds = (o) => {
      const m = optionLines(o).slice(1).join(' ').match(/(\d{3,4}|Unknown)\s*-\s*(\d{3,4}|Present)/i);
      if (!m) return false;
      const from = /^\d/.test(m[1]) ? Number(m[1]) : -Infinity;
      const to = /^\d/.test(m[2]) ? Number(m[2]) : Infinity;
      return year >= from && year <= to;
    };
    const key = (part) => fold(part).replace(/å/g, 'aa').replace(/[æä]/g, 'ae').replace(/[øö]/g, 'o').replace(/[^a-z0-9]/g, '');
    const parts = (text) => String(text || '').split(',').map(key);
    const want = parts(typed);
    const named = kinds.filter((o) => {
      const [name, ...more] = optionLines(o);
      const have = parts(name);
      // A place below a municipality (a farm, "Bakken, Vågå, Oppland, Norway", or more
      // parts, "Lom, byens grund, Vågå, ..."): only one below that same
      // municipality, the third part from the end; not a municipality of the farm's name
      const municipality = (list) => list[list.length - 3];
      if (want.length >= 4 && (have.length < 4 || municipality(have) !== municipality(want))) return false;
      const alternates = more.filter((l) => /^Alternate Names?:/i.test(l)).flatMap((l) => l.replace(/^Alternate Names?:\s*/i, '').split(',').map(key));
      return have[0] === want[0] || alternates.includes(want[0]);
    });
    if (!named.length) return rest === options ? null : options[0];
    return (year && named.find(holds)) || named[0];
  }

  // A date of FS's list that is the typed one: the same year, and the same day and
  // month where the typed one gives them ("15 October 1850", "15 OCT 1850")
  function sameDay(text, typed) {
    const parts = (t) => {
      const s = String(t || '').toLowerCase();
      return { year: (s.match(/\b(\d{3,4})\b/) || [])[1], day: (s.match(/(?:^|\s)(\d{1,2})(?=\s)/) || [])[1], month: (s.match(/\b([a-z]{3})[a-z]*\b/) || [])[1] };
    };
    const a = parts(text), b = parts(typed);
    if (!b.year || a.year !== b.year) return false;
    if (b.day && Number(a.day) !== Number(b.day)) return false;
    return !b.month || a.month === b.month;
  }

  // Whether a list has held for `polls` polls of 100 ms: counted (the tests' fast timers
  // run them at once), or that time gone by, since the browser slows the timers of a
  // window that's covered to one a second (15 polls would be 15 s)
  const heldFor = (polls, still, since) => still >= polls || (still >= 2 && Date.now() - since >= polls * 100);

  // `answered(list)`: the list is known to be FS's for the typed text, not the old
  // value's, so it only has to hold still a moment
  async function settledOptions(options, first, answered = () => false) {
    const texts = (list) => list.map((o) => clean(o.textContent)).join('\n');
    const start = texts(first);
    let last = start, list = first, still = 0, since = Date.now();
    for (let i = 0; i < 50; i++) {
      await sleep(100);
      const now = options();
      if (texts(now) !== last) { last = texts(now); list = now; still = 0; since = Date.now(); continue; }
      still++;
      if (heldFor(last !== start || answered(now) ? 3 : 15, still, since)) break;
    }
    return list;
  }

  // A date typed in FS's own form ("23 August 1846", "August 1846", "1846") has only the
  // text as typed in FS's list (seen 2026-12-26; another form, "16 jul 1846", has FS's
  // "16 July 1846" below it): no other entry to wait for. Whether the list is that entry
  // alone and has held so for half a second (the old value's entry goes first).
  const STANDARD_DATE = /^(?:(?:[1-9]\d? )?(?:January|February|March|April|May|June|July|August|September|October|November|December) )?\d{4}$/;
  async function onlyAsTyped(options, asTyped) {
    for (let i = 0, still = 0, since = Date.now(); i < 20; i++) {
      const list = options();
      if (list.length === 1 && asTyped(list[0])) still++;
      else { still = 0; since = Date.now(); }
      if (heldFor(6, still, since)) return true;
      await sleep(100);
    }
    return false;
  }

  // `keep`: the text stays as typed, nothing picked; the place FS would pick is
  // given as `standard` (a fact's place: the record's name, which FS recognizes)
  async function comboField(form, name, value, year, keep) {
    const input = form.querySelector('input[name="' + name + '"]');
    if (!input || !value) return { name, value: input ? input.value : '' };
    const start = Date.now();
    const { clicked, ...field } = await comboInput(input, name, value, year, keep);
    const ms = Date.now() - start;
    if (ms >= SLOW_WAIT) slowWaits.push({ what: 'the ' + (/date$/i.test(name) ? 'date' : 'place') + ' to be filled in', ms });
    return field;
  }
  async function comboInput(input, name, value, year, keep) {
    const options = () => {
      const list = document.getElementById(input.getAttribute('aria-controls') || '');
      return list ? [...list.querySelectorAll('[role="option"]')] : [];
    };
    const wasEmpty = !input.value && !options().length;
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    let found = [];
    try { found = await waitFor(() => { const o = options(); return o.length ? o : null; }, 'suggestions', 5000); } catch (e) { /* none */ }
    if (!found.length) return { name, value, picked: '' };
    const asTyped = (o) => clean(o.textContent).toLowerCase() === clean(value).toLowerCase();
    // The entry of the text as typed, chosen
    const chooseTyped = async (list) => {
      const own = list.find(asTyped);
      if (own) { own.click(); await sleep(300); }
      return { name, value: input.value, picked: '', clicked: Boolean(own) };
    };
    if (name === 'date' && STANDARD_DATE.test(clean(value)) && await onlyAsTyped(options, asTyped)) return chooseTyped(options());
    // The list first shown can still be the field's old value's (seen on a birth's
    // place, 2026-11-09: FS's answer for the typed place came 100 ms later): the list
    // once it changes and holds still, or as first shown when it doesn't change
    // (about 1.5 s). No need to wait for a change when the list is surely this text's
    // (seen 2026-12-26, FS answering in 0.1-0.3 s): a field that was empty has no old
    // list, and FS's answer for a standard name has that name, and no entry as typed
    const nameOf = (o) => clean(optionLines(o)[0] || '').toLowerCase();
    found = await settledOptions(options, found, (list) => (wasEmpty
      ? list.some((o) => !asTyped(o))
      : !list.some(asTyped) && list.some((o) => nameOf(o) === clean(value).toLowerCase())));
    // A date is only picked from a list for that date: the list still shown for the old
    // value ("15 October 1849" for 1850, FS slow to answer) is waited out, and with no
    // date that agrees the text stays as typed
    if (name === 'date') {
      // FS's forms of the date, not the entry of the text as typed
      const agree = (list) => list.filter((o) => !asTyped(o) && sameDay(clean(o.textContent), value));
      let dates = agree(found);
      if (!dates.length) {
        try { dates = await waitFor(() => { const o = agree(options()); return o.length ? o : null; }, 'the date', 5000); } catch (e) { dates = []; }
      }
      if (!dates.length) return chooseTyped(options());
      found = dates;
    }
    if (!found.length) return { name, value, picked: '' };
    const option = pickSuggestion(found, value, year);
    // The text as typed is not a standard form
    const picked = option && !asTyped(option) ? clean(option.textContent) : '';
    if (keep) {
      // FS's own entry for the text as typed, its first, chosen (a value only typed in
      // is saved as none, as a SourceBox date was). A text that is a standard form
      // already ("Fredrikshald, Smaalenene, Norway") has no entry of its own: FS's
      // standard entry of that name is the one (bug: a birth and a residence saved
      // without their place)
      const sameName = (o) => nameOf(o) === clean(value).toLowerCase();
      const own = found.find(asTyped) || (option && sameName(option) ? option : found.find(sameName));
      if (own) { own.click(); await sleep(300); }
      return { name, value: input.value, picked: '', standard: picked };
    }
    if (!option) return { name, value: input.value, picked: '' };
    option.click();
    await sleep(300);
    return { name, value: input.value, picked, clicked: true };
  }

  // The possible matches FS lists: [{pid, name, lifespan, events, spouses}]
  // A match's own box: the nearest ancestor of its Add Match button that names a PID,
  // and holds no other match's button (else null: whose PID it is can't be told)
  function matchBox(button, dialog) {
    let box = button.parentElement;
    while (box && box !== dialog && !box.querySelector('[data-testid="pid"]')) box = box.parentElement;
    return box && box !== dialog && box.querySelectorAll('[data-testid="add-person-match-button"]').length === 1 ? box : null;
  }

  function addMatches(dialog) {
    return [...dialog.querySelectorAll('[data-testid="add-person-match-button"]')].map((button) => {
      const box = matchBox(button, dialog);
      if (!box) return {};
      const persons = [...box.querySelectorAll('[data-testid="person"]')];
      const main = persons.find((p) => !p.closest('[data-testid="spouses"]')) || persons[0];
      const text = (id, root) => clean((byTestId(id, root) || {}).textContent);
      const spouses = persons.filter((p) => p !== main && p.closest('[data-testid="spouses"]')).map((p) => text('fullName', p));
      const events = [...box.querySelectorAll('[data-testid$="-event"]')]
        .filter((e) => !e.closest('[data-testid="spouses"]')).map((e) => clean(e.textContent));
      return { pid: text('pid', main), name: text('fullName', main), lifespan: text('lifespan', main), events, spouses };
    }).filter((m) => m.pid);
  }

  async function findPerson({ relation, anchor, other, person }) {
    anchor = (anchor || '').toUpperCase();
    other = (other || '').toUpperCase();
    if (!PID.test(anchor) || (other && !PID.test(other))) throw new Error('Not a FamilySearch PID: ' + (PID.test(anchor) ? other : anchor));
    if (!new RegExp('/tree/person/details/' + anchor + '(/|$)', 'i').test(location.pathname)) {
      throw new Error('FamilySearch did not open the tree person ' + anchor + '. Please sign in to FamilySearch and try again.');
    }
    const button = await waitFor(() => addButton(relation, anchor, other), 'the family section to add the person in');
    button.click();
    const dialog = await waitFor(() => { const d = addDialog(); return d && byTestId('first-name', d) ? d : null; }, 'the Add Person form', FORM_WAIT);
    // Norway's name template (the same fields), when FS offers it
    const template = dialog.querySelector('select[name="template"]');
    if (template && [...template.options].some((o) => o.value === 'no') && template.value !== 'no') {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(template, 'no');
      template.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(500);
    }
    const form = addDialog();
    setValue(await waitFor(() => byTestId('first-name', form), 'the name fields'), person.given);
    setValue(byTestId('last-name', form), person.surname);
    const radio = (name, value) => {
      const r = form.querySelector('input[name="' + name + '"][value="' + value + '"]');
      if (r && !r.checked) r.click();
      return !!r;
    };
    radio('sex', person.sex || 'unknown');
    radio('status', 'deceased');
    const fields = [];
    const yearOf = (date) => { const m = String(date || '').match(/\b(\d{4})\b/); return m ? Number(m[1]) : null; };
    const years = { birthPlace: yearOf(person.birthDate), deathPlace: yearOf(person.deathDate) };
    // FS's standard dates; the places as the linker has them, the record's names kept
    // (FS standardizes them itself), FS's pick given as `standard`
    for (const name of ['birthDate', 'birthPlace', 'deathDate', 'deathPlace']) fields.push(await comboField(form, name, person[name], years[name], /Place$/.test(name)));
    await sleep(300);
    const heading = clean(((form.querySelector('h1, h2, h3, [role="heading"]') || {}).textContent) || '');
    (await waitFor(() => byTestId('next-button', addDialog()), 'the Next button')).click();
    // The results: Create Person comes with them (after the matches have loaded)
    await waitFor(() => byTestId('create-new-button', addDialog() || document), 'the possible matches', 30000);
    await sleep(800);
    return { ok: true, heading, fields, matches: addMatches(addDialog()) };
  }

  // Every PID the page names outside the dialog (links, the PID chips, family cards)
  function pagePids() {
    const pids = new Set();
    const dialog = addDialog();
    for (const a of document.querySelectorAll('a[href*="/tree/person/"]')) {
      if (dialog && dialog.contains(a)) continue;
      const m = (a.getAttribute('href') || '').match(/\/tree\/person\/(?:details\/)?([A-Z0-9]{4}-[A-Z0-9]{2,4})\b/i);
      if (m) pids.add(m[1].toUpperCase());
    }
    for (const el of document.querySelectorAll('[data-testid="pid"], [data-testid^="family-"]')) {
      if (dialog && dialog.contains(el)) continue;
      for (const pid of pidsInText(el.getAttribute('data-testid') === 'pid' ? el.textContent : el.getAttribute('data-testid'))) pids.add(pid);
    }
    return pids;
  }

  async function createPerson() {
    const dialog = addDialog();
    const create = dialog && byTestId('create-new-button', dialog);
    if (!create) throw new Error('FamilySearch no longer shows its Add Person form.');
    const before = pagePids();
    const page = location.pathname;
    create.click();
    // The dialog closes and the family card shows the new person (or FS opens their page)
    const start = Date.now();
    while (Date.now() - start < 30000) {
      await sleep(250);
      if (location.pathname !== page) {
        const m = location.pathname.match(/\/tree\/person\/(?:details\/)?([A-Z0-9]{4}-[A-Z0-9]{2,4})\b/i);
        if (m && !before.has(m[1].toUpperCase())) return { ok: true, pid: m[1].toUpperCase() };
      }
      const open = addDialog();
      if (open && !byTestId('create-new-button', open) && Date.now() - start > 8000) {
        // A step this code doesn't know: left to the user, in FS's own dialog
        throw new Error('FamilySearch asks for more in its dialog (finish it there, then type the new PID on the linker page): ' + clean(open.textContent).slice(0, 200));
      }
      if (!open) {
        const added = [...pagePids()].filter((pid) => !before.has(pid));
        if (added.length === 1) return { ok: true, pid: added[0] };
      }
    }
    throw new Error('FamilySearch did not show the new person in time. Look for them on the FamilySearch tab, and type their PID on the linker page.');
  }

  // The family cards (data-testid="family-<PID>_<PID>") outside the dialog, as
  // {ids, node}: a couple's card names both and holds their children; the parents'
  // card names them and holds the person among their children
  function familyCards() {
    const dialog = addDialog();
    return [...document.querySelectorAll('[data-testid^="family-"]')]
      .filter((c) => !(dialog && dialog.contains(c)) && /^family-[A-Z0-9]{4}-[A-Z0-9]{2,4}(_[A-Z0-9-]+)?$/i.test(c.getAttribute('data-testid')))
      .map((c) => ({ ids: c.getAttribute('data-testid').replace(/^family-/, '').toUpperCase().split('_'), node: c }));
  }
  const cardHas = (card, pid) => [...card.node.querySelectorAll('[data-testid="pid"]')].some((e) => pidsInText(e.textContent).includes(pid)) ||
    [...card.node.querySelectorAll('a[href*="/tree/person/"]')].some((a) => (a.getAttribute('href') || '').toUpperCase().includes(pid));

  // Whether the page (the anchor's) shows `pid` in the relation already: a child in
  // the couple's card (with no other parent, in a card of the anchor's), a spouse
  // named by a card with the anchor, a parent by the card holding the anchor
  function linkedOnPage(relation, anchor, other, pid) {
    const cards = familyCards();
    if (relation === 'child') return cards.some((c) => c.ids.includes(anchor) && (!other || c.ids.includes(other)) && !c.ids.includes(pid) && cardHas(c, pid));
    if (relation === 'spouse') return cards.some((c) => c.ids.includes(anchor) && c.ids.includes(pid));
    return cards.some((c) => c.ids.includes(pid) && !c.ids.includes(anchor) && cardHas(c, anchor));
  }

  // One of the matches findPerson gave, added in FS's dialog (its Add Match): FS
  // links that person in the relation the dialog was opened for (a child of the
  // couple, ...). Not when the page shows them so already: then the dialog is
  // cancelled, nothing changed. The match must be in the open dialog.
  async function addMatch({ pid, relation, anchor, other }) {
    pid = (pid || '').toUpperCase();
    anchor = (anchor || '').toUpperCase();
    other = (other || '').toUpperCase();
    if (![pid, anchor].every((p) => PID.test(p)) || (other && !PID.test(other))) throw new Error('Not a FamilySearch PID: ' + [pid, anchor, other].join(' '));
    if (linkedOnPage(relation, anchor, other, pid)) {
      await cancelAdd();
      return { ok: true, already: true };
    }
    const dialog = addDialog();
    if (!dialog) throw new Error('FamilySearch no longer shows its Add Person form.');
    const button = [...dialog.querySelectorAll('[data-testid="add-person-match-button"]')].find((b) => {
      const box = matchBox(b, dialog);
      return box && [...box.querySelectorAll('[data-testid="pid"]')].some((e) => !e.closest('[data-testid="spouses"]') && clean(e.textContent).toUpperCase() === pid);
    });
    if (!button) throw new Error('FamilySearch no longer lists this person among its matches. Search again.');
    button.click();
    // The dialog closes and the family card shows the person
    const start = Date.now();
    while (Date.now() - start < 30000) {
      await sleep(250);
      const open = addDialog();
      if (!open && linkedOnPage(relation, anchor, other, pid)) return { ok: true, linked: true };
      if (open && !byTestId('add-person-match-button', open) && Date.now() - start > 8000) {
        // A step this code doesn't know: left to the user, in FS's own dialog
        throw new Error('FamilySearch asks for more in its dialog (finish it there): ' + clean(open.textContent).slice(0, 200));
      }
    }
    throw new Error('FamilySearch did not show the person in the family in time. Look on the FamilySearch tab whether the link was added.');
  }

  // --- FS's names of a place over time (FS's Places page, reads only) -----------------
  // The page searched for "<name>, <county>, Norway" lists at most ten entries
  // (`search-result-item`: the name, where it lies, "<Kind>, <from> - <to>"). Clicking
  // one shows its timeline, a tab per period ("1567 - 1918", "Unknown - 1837", "1994 -
  // Today"), and the name of the period chosen (`details-name`, "Fredrikstad, Smaalenene,
  // Norway", with its kind, "City", beside it). The entries of the name in Norway of the
  // `kinds` asked for, in that order (those in the county first), are `candidates`; the
  // `pick`th is read: each period's name and kind as `timeline` [{from, to, name, kind}]
  // (from/to null: Unknown, Today).
  const placeFold = (s) => clean(s).normalize('NFC').toLowerCase().replace(/å/g, 'aa');
  const SPAN = String.raw`(\d{3,4}|Unknown)\s*-\s*(\d{3,4}|Today)$`;
  const PERIOD = new RegExp('^' + SPAN);
  // An entry's lines: the text of each block (FS splits a line where it marks the words
  // searched for: "Indre " + "Østfold")
  function blockLines(root) {
    const lines = [];
    let block = null;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const node = walk.currentNode;
      const div = node.parentElement && node.parentElement.closest('div');
      if (div === block && lines.length) lines[lines.length - 1] += node.textContent;
      else { lines.push(node.textContent); block = div; }
    }
    return lines.map((line) => clean(line).replace(/\s+,/g, ',')).filter(Boolean);
  }
  // {name, where, kind}: the two lines before "<Kind> (Top level), 1567 - Today"
  function placeEntry(item) {
    const lines = blockLines(item);
    const k = lines.findIndex((line) => new RegExp(',\\s*' + SPAN).test(line));
    if (k < 2) return null;
    return { item, name: lines[k - 2], where: lines[k - 1], kind: lines[k].replace(/\s*\(.*?\)/, '').replace(/,.*/, '').trim() };
  }
  const shownPlace = () => {
    const h = byTestId('details-name');
    return h ? [...h.querySelectorAll('span')].map((s) => clean(s.textContent).replace(/,$/, '')).filter(Boolean).join(', ') : '';
  };
  const shownKind = () => {
    const h = byTestId('details-name');
    return clean(h && h.parentElement && h.parentElement.querySelector('p')?.textContent);
  };
  const focusedId = () => new URLSearchParams(location.search).get('focusedId') || '';
  const periodTabs = () => [...document.querySelectorAll('[role=tablist] [role=tab]')].map((el) => {
    const m = PERIOD.exec(clean(el.firstElementChild ? el.firstElementChild.textContent : el.textContent));
    return { el, id: el.getAttribute('value') || '', selected: el.getAttribute('aria-selected') === 'true',
      from: m && m[1] !== 'Unknown' ? Number(m[1]) : null, to: m && m[2] !== 'Today' ? Number(m[2]) : null, period: !!m };
  });

  async function placeNames({ name, county = '', kinds = ['Municipality'], pick = 0 }) {
    if (!/\/research\/places/.test(location.pathname)) throw new Error('FamilySearch did not open its Places page.');
    const items = await waitFor(() => { const list = document.querySelectorAll('[data-testid="search-result-item"]'); return list.length ? [...list] : null; }, 'the places found', 20000)
      .catch((e) => { if (e.timeout) return []; throw e; });
    const wanted = placeFold(name);
    const inCounty = (entry) => !!county && entry.where.split(/,\s*/).map(placeFold).includes(placeFold(county));
    // (no `kinds`: any, a parish or part of a town)
    const candidates = items.map(placeEntry).filter((e) => e && placeFold(e.name) === wanted && /(^|,\s*)Norway$/.test(e.where) && (!kinds.length || kinds.includes(e.kind)))
      .map((e, order) => ({ ...e, order }))
      .sort((a, b) => (inCounty(b) - inCounty(a)) || (kinds.indexOf(a.kind) - kinds.indexOf(b.kind)) || (a.order - b.order));
    const listed = candidates.map((c) => ({ name: c.name, where: c.where, kind: c.kind }));
    const chosen = candidates[pick];
    if (!chosen) return { ok: true, candidates: listed, timeline: [] };
    const before = focusedId();
    chosen.item.click();
    await waitFor(() => focusedId() && focusedId() !== before && periodTabs().some((t) => t.selected && t.id === focusedId()), 'the place\'s timeline', 15000);
    const timeline = [];
    let last = await waitFor(shownPlace, 'the place\'s name', 10000);
    for (let i = 0; i < periodTabs().length; i++) {
      const tab = periodTabs()[i];
      if (!tab.period) continue;  // "Unknown Time Period"
      if (!tab.selected) {
        tab.el.click();
        await waitFor(() => focusedId() === tab.id && periodTabs().some((t) => t.selected && t.id === tab.id), 'the period ' + (tab.from || 'Unknown') + '–' + (tab.to || 'Today'), 10000);
        // the name follows the focus; two periods can have the same name
        await waitFor(() => shownPlace() && shownPlace() !== last, 'the period\'s name', 3000).catch(() => {});
      }
      last = shownPlace();
      timeline.push({ from: tab.from, to: tab.to, name: last, kind: shownKind() });
    }
    return { ok: true, candidates: listed, picked: listed[pick], timeline };
  }

  async function cancelAdd() {
    const dialog = addDialog();
    const cancel = dialog && byTestId('cancel-button', dialog);
    if (cancel) cancel.click();
    return { ok: true };
  }

  // --- The record's facts added to the tree person ----------------------------------
  // FS's fact form (`conclusion-dialog`, looked at on 2026-11-09): opened by the add
  // buttons, or for an existing fact by its pencil (a view of the fact with its sources
  // and Tag Sources) and Edit. Its fields carry their testids and names: title,
  // description, date and place (comboboxes), justification (the reason); Save
  // (`conclusionDetailOverlay:submit:button`), Cancel (`add-edit:cancel-action`; from
  // Edit it goes back to the view, which closes with its Close button).

  const conclusionDialog = () => byTestId('conclusion-dialog');
  const VITALS = ['BIRTH', 'CHRISTENING', 'DEATH', 'BURIAL'];
  // The add-event menu's items (no testids; the English page's text)
  const EVENT_ITEMS = { RESIDENCE: /^residence$/i, OCCUPATION: /^occupation$/i, OTHER_EVENT: /^custom event$/i };
  const displays = (type) => [...document.querySelectorAll('[data-testid="conclusionDisplay:' + type + '"]')];
  // The fact's English name in messages (linker.js fsMessage() translates them)
  const factName = (type) => (type === 'OTHER_EVENT' ? 'custom event' : String(type).toLowerCase().replace(/_/g, ' '));
  const yearIn = (text) => { const m = String(text || '').match(/\b(\d{4})\b/); return m ? Number(m[1]) : null; };

  // The only display of a fact type, when it has neither a date nor a place
  function bareFact(type) {
    const shown = displays(type);
    const part = (el, id) => clean((el.querySelector('[data-testid="' + id + '"]') || {}).textContent || '');
    return shown.length === 1 && !part(shown[0], 'conclusion-date') && !part(shown[0], 'conclusion-place') ? shown[0] : null;
  }

  function onPersonPage(pid) {
    pid = String(pid || '').toUpperCase();
    if (!PID.test(pid)) throw new Error('Not a FamilySearch PID: ' + pid);
    if (!new RegExp('/tree/person/details/' + pid + '(/|$)', 'i').test(location.pathname)) {
      throw new Error('FamilySearch did not open the tree person ' + pid + '. Please sign in to FamilySearch and try again.');
    }
    return pid;
  }

  // The form of a fact, empty for an addition, FS's for an edit
  async function openFactForm(addition) {
    await noFactDialog();
    const { type, action } = addition;
    let opener;
    if (action === 'name') {
      opener = await waitFor(() => byTestId('add-alternate-name'), 'Add Alternate Name');
    } else if (action === 'edit') {
      // a vital: FS's one; else the one `match` names (a residence by its year)
      const display = await waitFor(() => (addition.match ? whichFact(displays(type), type, addition.match, addition.matchPlace) : displays(type)[0]), 'the ' + factName(type) + ' to change');
      opener = byTestId('pencil-edit-button', display);
    } else if (VITALS.includes(type)) {
      opener = document.querySelector('[data-testid="highlight-' + type + '"] [data-testid="conclusion:add:button"]');
      if (!opener && displays(type).length) throw new Error('FamilySearch already has a ' + factName(type) + ' for this person; change it instead.');
    } else {
      (await waitFor(() => byTestId('add-new-otherEvent-button'), 'Add Event')).click();
      opener = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')].find((i) => EVENT_ITEMS[type] && EVENT_ITEMS[type].test(clean(i.textContent))), 'the event menu');
    }
    if (!opener) throw new Error('FamilySearch shows no button to ' + (action === 'edit' ? 'change' : 'add') + ' the ' + factName(type) + '.');
    opener.click();
    const form = () => { const d = conclusionDialog(); return d && byTestId('conclusionDetailOverlay:reason', d) ? d : null; };
    try {
      if (action === 'edit') {
        // A fact with sources opens its view (Edit there), one without the form itself
        // (seen on a death with no sources, 2026-11-09)
        const next = await waitFor(() => form() || byTestId('ConclusionDialog:edit:button', conclusionDialog() || document), 'the ' + factName(type) + ' to change', FORM_WAIT);
        if (next.getAttribute('data-testid') === 'ConclusionDialog:edit:button') next.click();
      }
      return await waitFor(form, 'the form', FORM_WAIT);
    } catch (error) {
      // Not left open, which would hold up the next fact
      await closeFactDialog();
      throw error;
    }
  }

  async function fillFactForm(form, addition, reason) {
    const v = addition.value || {};
    const fields = [];
    // an update of a fact a record gave whose values are the same: its reason only
    const fill = !addition.reasonOnly;
    if (fill && addition.type === 'ALTERNATE_NAME') {
      const set = (name, value) => {
        const select = form.querySelector('select[name="' + name + '"]');
        if (!select || ![...select.options].some((o) => o.value === value) || select.value === value) return;
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      };
      set('nameType', v.nameType || 'AKA');
      set('template', 'no');
      await sleep(300);
      const now = conclusionDialog() || form;
      setValue(await waitFor(() => byTestId('first-name', now), 'the name fields'), v.given);
      setValue(byTestId('last-name', now), v.surname);
      fields.push({ name: 'given', value: v.given || '' }, { name: 'surname', value: v.surname || '' });
    } else if (fill) {
      // FS wraps each field in a div of the same name: the input itself
      const input = (name) => form.querySelector('input[name="' + name + '"], textarea[name="' + name + '"]');
      if (addition.title && input('title')) { setValue(input('title'), addition.title); fields.push({ name: 'title', value: addition.title }); }
      if (v.description && input('description')) { setValue(input('description'), v.description); fields.push({ name: 'description', value: v.description }); }
      const year = yearIn(v.date);
      if (v.date) fields.push(await comboField(form, 'date', v.date, year));
      // FS's standard date; the place as the linker has it, the record's names kept
      if (v.place) fields.push(await comboField(form, 'place', v.place, year, true));
    }
    setValue(byTestId('conclusionDetailOverlay:reason', conclusionDialog() || form), reason || '');
    return fields;
  }

  // No fact form or view open before the next is opened: FS takes its time closing a
  // dialog while its window isn't drawn, and one left open (a step that failed) is
  // closed, so it doesn't hold up every fact after it
  async function noFactDialog() {
    try {
      await waitGone(conclusionDialog, 'the last form to close', 10000);
    } catch (error) {
      if (error.blocked) throw error;
      await closeFactDialog();
      await waitGone(conclusionDialog, 'the last form to close', 10000);
    }
  }

  // The Yes of FS's question whether to save without explaining the changes, only that
  // question's (its box: the nearest ancestor holding the question)
  function noReasonYes() {
    for (const button of document.querySelectorAll('button, [role="button"]')) {
      if (!/^yes$/i.test(clean(button.textContent))) continue;
      for (let box = button.parentElement, k = 0; box && k < 8; box = box.parentElement, k++) {
        if (/without explaining your changes/i.test(box.textContent || '')) return button;
      }
    }
    return null;
  }

  // FS keeps a form's Save off while it has nothing to save
  const saveOff = (submit) => !submit || submit.disabled || submit.getAttribute('aria-disabled') === 'true';

  // FS's message in a form, if it shows one
  function formProblem(form) {
    const alert = form && form.querySelector('[role="alert"], [aria-invalid="true"]');
    return alert ? clean(alert.textContent || alert.getAttribute('aria-label')).slice(0, 200) : '';
  }

  // Save clicked, and the form waited gone (`gone()`). FS asks "Are you sure that you
  // want to continue without explaining your changes?" when the reason is the one the
  // fact has (saved by an earlier run): Yes
  function submitAnswered(submit, gone, what) {
    submit.click();
    return waitFor(() => {
      const yes = noReasonYes();
      if (yes) { yes.click(); return null; }
      return gone();
    }, what, 20000);
  }

  // Out of the form, and the fact's view (after an edit) closed
  async function closeFactDialog() {
    const d = conclusionDialog();
    const cancel = d && byTestId('add-edit:cancel-action', d);
    if (cancel) {
      cancel.click();
      // A form opened without a view may stay after Cancel: closed with its Close then
      await waitFor(() => !conclusionDialog() || !byTestId('conclusionDetailOverlay:reason', conclusionDialog()), 'the form to close', 3000).catch(() => {});
    }
    const view = conclusionDialog();
    const close = view && view.querySelector('button[aria-label="Close"]');
    if (close) close.click();
    await waitGone(conclusionDialog, 'the form to close', 20000).catch(() => {});
  }

  // `unsaved`: failed before Save (attach: Attach) was clicked, so trying again can't
  // add it twice
  const unsaved = (error) => Object.assign(error, { unsaved: true });

  // addFact: the addition filled into FS's form; `save` false: the fields as FS took
  // them (the places picked) read back and the form cancelled, nothing saved
  async function addFact({ pid, addition, reason, save }) {
    onPersonPage(pid);
    const type = addition.type;
    // A vital FS has with neither date nor place (FS's "Deceased" of an old import) is
    // the one to fill in: FS keeps one of each and offers no Add for it
    if (addition.action === 'add' && VITALS.includes(type) && bareFact(type)) addition = { ...addition, action: 'edit' };
    const before = new Set(displays(type).map((e) => clean(e.textContent)));
    let fields, submit;
    try {
      const form = await openFactForm(addition);
      try {
        fields = await fillFactForm(form, addition, reason);
        await sleep(300);
      } catch (error) {
        await closeFactDialog();
        throw error;
      }
      if (!save) {
        await closeFactDialog();
        return { ok: true, fields };
      }
      submit = await waitFor(() => byTestId('conclusionDetailOverlay:submit:button', conclusionDialog() || document), 'the Save button')
        .catch(async (error) => { await closeFactDialog(); throw error; });
    } catch (error) {
      throw unsaved(error);
    }
    const problem = () => formProblem(conclusionDialog());
    // FS keeps an edit's Save off while the form holds what FS has already (saved by
    // an earlier run): nothing to change. The form is never left open.
    if (saveOff(submit)) await sleep(1000);
    if (saveOff(submit)) {
      const why = problem();
      await closeFactDialog();
      if (!why && addition.action === 'edit') return { ok: true, fields, unchanged: true };
      throw new Error('FamilySearch did not take the ' + factName(type) + (why ? ': ' + why : '.'));
    }
    // Saved: the form closes (an edit's back to its view, closed then); still open: FS's message
    try {
      await submitAnswered(submit, () => !conclusionDialog() || !byTestId('conclusionDetailOverlay:reason', conclusionDialog()), 'the form to close');
    } catch (error) {
      const why = problem();
      await closeFactDialog();
      throw new Error('FamilySearch did not save the ' + factName(type) + (why ? ': ' + why : '.'));
    }
    await closeFactDialog();
    // The fact as FS shows it now: the one not there before (an edit: the only one, once
    // it holds the date's year)
    const value = addition.action === 'name' ? {} : addition.value || {};
    const date = value.date;
    const year = yearIn(date);
    const holds = (el) => !year || yearIn(clean((el.querySelector('[data-testid="conclusion-date"]') || el).textContent)) === year;
    // an edit's fact of the year by the record's ID in the reason it has now, when FS shows
    // it (whichFact()): of two facts of the year (one the user's or another record's), not
    // the first
    const [id] = recordIds('', reason);
    const edited = () => whichFact(displays(type).filter(holds), type, [id], value.place);
    let shown = '';
    try {
      const el = await waitFor(() => (addition.action === 'edit' ? edited() : displays(type).find((e) => !before.has(clean(e.textContent)))), 'the saved fact', 10000);
      shown = clean(el.textContent);
      // Saved without its place: FS took the place as none (it was only typed in)
      const place = value.place;
      if (place && !clean((byTestId('conclusion-place', el) || {}).textContent)) {
        throw Object.assign(new Error('FamilySearch saved the ' + factName(type) + ' without its place (' + place + '). Add the place by hand.'), { noPlace: true });
      }
    } catch (e) {
      if (e.noPlace) throw e;
      // Saved, but FS shows another year: FS's list gave it another date
      const now = addition.action === 'edit' && !addition.match && displays(type)[0];
      if (now && !holds(now)) {
        throw new Error('FamilySearch saved the ' + factName(type) + ' as "' + clean(now.textContent) + '", not ' + date + '. Change it by hand.');
      }
    }
    return { ok: true, fields, shown };
  }

  // tagFact: the source tagged to the fact, from the fact's view: Tag Sources, the
  // source (its SourceBox ID), Tag To. The fact is the one whose text has `match`
  // (the date, a description) among the facts of its type, else the last one.
  async function tagFact({ pid, type, match, place, sourceId, title }) {
    onPersonPage(pid);
    await noFactDialog();
    const all = await waitFor(() => { const d = displays(type); return d.length ? d : null; }, 'the ' + factName(type));
    const fact = whichFact(all, type, match, place);
    if (!fact) throw new Error('FamilySearch has more than one ' + factName(type) + ' and none is clearly this one; tag the source to it by hand.');
    const pencil = byTestId('pencil-edit-button', fact);
    if (!pencil) throw new Error('FamilySearch shows no way to open the ' + factName(type) + '.');
    pencil.click();
    try {
      return await tagFromView(sourceId, title);
    } catch (error) {
      // Nothing left open (the source list, the view), which would hold up the next fact
      const closeList = byTestId('restore-source-cancel-button');
      if (closeList) closeList.click();
      await closeFactDialog();
      throw error;
    }
  }

  // Of a type's displays, the one `match` names (its words: a description, a year), else
  // null. An alternate name by the name itself: Ola Olsen's words are in Ola Nordmann
  // Olsen too. Else the only one with every word, else the one of the year; a guess only when
  // FS has one of the type: a person can have several residences (sorted by date), and
  // a source tagged to (or a place put in) another year's would be wrong without a word
  const matchWords = (match) => (match || []).filter(Boolean).map((m) => clean(m).toLowerCase());
  // a year in the fact's date, not in its reason ("From ..., Marriage, 21 November 1874")
  const factHas = (e, w) => clean(((/^\d{4}$/.test(w) && byTestId('conclusion-date', e)) || e).textContent).toLowerCase().includes(w);
  const only = (list) => (list.length === 1 ? list[0] : null);

  // Of several with every word (an earlier run's fact twice, the same year and ID, seen on
  // 2026-12-18), the one at `place`, as FS shows it
  function whichFact(all, type, match, place) {
    const words = matchWords(match);
    const at = clean(place).toLowerCase();
    const one = (list) => only(list) || (at ? only(list.filter((e) => clean((byTestId('conclusion-place', e) || {}).textContent).toLowerCase() === at)) : null);
    const nameOf = (e) => clean((byTestId('conclusion-name-template', e) || {}).textContent).toLowerCase();
    const year = words.find((w) => /^\d{4}$/.test(w));
    // the name without a record's permanent ID (one in the reason tells an update's fact)
    const name = words.filter((w) => !/^[a-z]{2}\d{14,}$/.test(w)).join(' ');
    return (type === 'ALTERNATE_NAME' && name && all.find((e) => nameOf(e) === name)) ||
      (words.length && one(all.filter((e) => words.every((w) => factHas(e, w))))) ||
      (year && one(all.filter((e) => factHas(e, year)))) || one(all);
  }

  // In a fact's view or form (`box`): the source tagged, by Tag Sources, the source
  // (its SourceBox ID; the list shows `whose` sources), Tag To. False when the sources
  // listed in `sources` already have the title (FS's tag dialog after attaching may
  // have tagged it): left as it is.
  async function tagIn(box, sources, sourceId, title, whose) {
    await sleep(500);
    if (title && [...sources.querySelectorAll('[data-testid="source-heading-section"]')].some((h) => clean(h.textContent).includes(clean(title)))) return false;
    const tagButton = await waitFor(() => [...box.querySelectorAll('button, [role="button"]')].find((b) => /^tag sources?$/i.test(clean(b.textContent))), 'Tag Sources');
    tagButton.click();
    const item = await waitFor(() => document.querySelector('[role="button"][name="' + String(sourceId).replace(/["\\]/g, '\\$&') + '"]'), 'the source in the list to tag', 15000).catch(() => null);
    if (!item) throw new Error('The source is not among the ' + whose + ' sources on FamilySearch, so it could not be tagged.');
    item.click();
    (await waitFor(() => byTestId('source-view-tag-button'), 'Tag To')).click();
    return true;
  }

  // The rest of tagFact, in the fact's view just opened
  async function tagFromView(sourceId, title) {
    const view = await waitFor(conclusionDialog, 'the fact');
    if (!await tagIn(view, view, sourceId, title, 'person\'s')) {
      await closeFactDialog();
      return { ok: true, already: true };
    }
    // FS may ask for a reason; then saved with it
    await sleep(800);
    const reason = conclusionDialog() && byTestId('conclusionDetailOverlay:reason', conclusionDialog());
    if (reason) {
      const submit = byTestId('conclusionDetailOverlay:submit:button', conclusionDialog());
      if (submit) submit.click();
    }
    await waitGone(() => byTestId('source-view-tag-button'), 'the tag to be saved', 15000).catch(() => {});
    await closeFactDialog();
    return { ok: true };
  }

  // --- A couple's marriage ------------------------------------------------------------
  // FS keeps a marriage on the couple relationship (looked at on 2026-11-23, read and
  // cancelled only): the couple's dialog (coupleDialog()) lists it as
  // `conclusionDisplay:MARRIAGE`; its pencil opens the form in the same dialog
  // (`conclusionDetailOverlay:addEditConclusion`: the `coupleEventType` select, date,
  // place, the reason, the sources with Tag Sources, Cancel `add-edit:cancel-action`
  // back to the couple, Save), `add-new-coupleEvent-button` an empty one (a marriage by
  // default). Never its Delete Event, nor the relationship's delete.

  const coupleForm = () => {
    const form = byTestId('conclusionDetailOverlay:addEditConclusion');
    const box = form && (form.closest('[role="dialog"]') || form);
    return box && byTestId('conclusionDetailOverlay:reason', box) ? box : null;
  };
  const marriages = (dialog) => [...dialog.querySelectorAll('[data-testid="conclusionDisplay:MARRIAGE"]')];

  // Out of the form, back in the couple's dialog (its Cancel)
  async function leaveCoupleForm() {
    const form = coupleForm();
    const cancel = form && byTestId('add-edit:cancel-action', form);
    if (cancel) cancel.click();
    await waitGone(coupleForm, 'the form to close', 5000).catch(() => {});
  }

  // coupleFact: on the groom's page (`pid`), the marriage of the couple with `spouse`
  // added or changed in the couple relationship, then the source (`sourceId`, the
  // couple's by now) tagged to it. `save` false: the fields as FS took them, nothing
  // saved. The marriage changed is the one `match` names (the record's ID in its reason,
  // or its year), else FS's only one; with none, one is added. FS's marriages already
  // with the record's date and place are `unchanged`; the others are named (`others`).
  // The action 'tag' changes nothing but the tag, of FS's marriage of the date (whatever
  // its place); `none` when FS has none.
  async function coupleFact({ pid, spouse, addition, reason, save, sourceId, title }) {
    pid = String(pid || '').toUpperCase();
    spouse = String(spouse || '').toUpperCase();
    let dialog;
    try {
      dialog = await openCoupleDialog(pid, spouse);
    } catch (error) {
      throw unsaved(error);
    }
    if (!dialog) throw unsaved(new Error('FamilySearch has no couple relationship of ' + pid + ' and ' + spouse + '; link them as a couple first.'));
    try {
      const v = addition.value || {};
      const part = (el, id) => clean((byTestId(id, el) || {}).textContent);
      const year = yearIn(v.date);
      const all = marriages(dialog);
      // FS's marriage with the record's date and place: nothing to change
      const same = all.find((e) => sameDay(part(e, 'conclusion-date'), v.date) &&
        (addition.action === 'tag' || part(e, 'conclusion-place').toLowerCase() === clean(v.place).toLowerCase()));
      // the one with every `match` word (the year in its date), only when one has them;
      // none has them (or no `match`, FS's marriage without a date): FS's only one
      const words = matchWords(addition.match);
      const named = all.filter((e) => words.every((w) => factHas(e, w)));
      const target = same || (addition.action === 'edit' ? only(named.length ? named : all) : null);
      if (addition.action === 'edit' && !target) {
        throw unsaved(new Error('FamilySearch has more than one marriage for the couple and none is clearly this one; change it by hand.'));
      }
      const others = all.filter((e) => e !== target).map((e) => [part(e, 'conclusion-date'), part(e, 'conclusion-place')].filter(Boolean).join(', '));
      let fields = [], unchanged = !!same;
      const tagOnly = addition.action === 'tag';
      if (tagOnly && !same) return { ok: true, none: true, others };
      if (!same || !save) {
        try {
          const opener = target ? byTestId('pencil-edit-button', target) : await waitFor(() => byTestId('add-new-coupleEvent-button', coupleDialog() || dialog), 'Add Event of the couple');
          if (!opener) throw new Error('FamilySearch shows no way to ' + (target ? 'change' : 'add') + ' the marriage.');
          opener.click();
          const form = await waitFor(coupleForm, 'the marriage\'s form', FORM_WAIT);
          const type = form.querySelector('select[name="coupleEventType"]');
          if (type && type.value !== 'MARRIAGE') throw new Error('FamilySearch opened another event of the couple than the marriage.');
          fields = await fillFactForm(form, addition, reason);
          await sleep(300);
        } catch (error) {
          await leaveCoupleForm();
          throw unsaved(error);
        }
        if (!save) {
          await leaveCoupleForm();
          return { ok: true, fields, others };
        }
        const submit = byTestId('conclusionDetailOverlay:submit:button', coupleForm());
        if (saveOff(submit)) await sleep(1000);
        if (saveOff(submit)) {
          const why = formProblem(coupleForm());
          await leaveCoupleForm();
          if (why || !target) throw unsaved(new Error('FamilySearch did not take the marriage' + (why ? ': ' + why : '.')));
          unchanged = true;
        } else {
          try {
            await submitAnswered(submit, () => !coupleForm(), 'the form to close');
          } catch (error) {
            await leaveCoupleForm();
            throw new Error('FamilySearch did not save the marriage.');
          }
        }
      }
      // The marriage as FS shows it now, its source tagged
      const now = coupleDialog() || await waitFor(coupleDialog, 'the couple relationship', FORM_WAIT);
      const saved = tagOnly ? same : await waitFor(() => marriages(now).find((e) => !year || yearIn(part(e, 'conclusion-date')) === year), 'the saved marriage', 10000).catch(() => null);
      if (!saved) throw new Error('FamilySearch does not show the marriage of ' + (v.date || '') + ' now. Look at the couple relationship there.');
      const shown = clean(saved.textContent);
      if (v.place && !part(saved, 'conclusion-place')) throw new Error('FamilySearch saved the marriage without its place (' + v.place + '). Add the place by hand.');
      let tagged = '', tagError = '';
      if (sourceId) {
        try {
          tagged = await tagMarriage(saved, sourceId, title);
        } catch (error) {
          if (error.blocked) throw error;
          tagError = error.message || String(error);
          const closeList = byTestId('restore-source-cancel-button');
          if (closeList) closeList.click();
          await leaveCoupleForm();
        }
      }
      return { ok: true, fields, shown, unchanged, others, tagged, tagError };
    } finally {
      await closeCoupleDialog();
    }
  }

  // The source tagged to the marriage from its form: Tag Sources lists the couple's
  // sources; the form saved after (Cancel when FS has nothing to save). 'already' when
  // the form lists it already.
  async function tagMarriage(display, sourceId, title) {
    const pencil = byTestId('pencil-edit-button', display);
    if (!pencil) throw new Error('FamilySearch shows no way to open the marriage.');
    pencil.click();
    const form = await waitFor(coupleForm, 'the marriage\'s form', FORM_WAIT);
    if (!await tagIn(form, byTestId('conclusionDetailOverlay:sources-wrapper', form) || form, sourceId, title, 'couple\'s')) {
      await leaveCoupleForm();
      return 'already';
    }
    await waitGone(() => byTestId('source-view-tag-button'), 'the tag to be set', 15000).catch(() => {});
    await sleep(500);
    const submit = coupleForm() && byTestId('conclusionDetailOverlay:submit:button', coupleForm());
    if (!saveOff(submit)) {
      await submitAnswered(submit, () => !coupleForm(), 'the tag to be saved')
        .catch(async () => { await leaveCoupleForm(); throw new Error('FamilySearch did not save the tag.'); });
    } else {
      await leaveCoupleForm();
    }
    return 'tagged';
  }

  const STEPS = { findSource, attachedTo, createSource, editSource, attach, coupleId, attachCouple, tag, findPerson, createPerson, addMatch, cancelAdd, addFact, tagFact, coupleFact, placeNames };

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Only the steps themselves, not what every object has (constructor, toString)
    const step = request && typeof request.linker === 'string' && Object.hasOwn(STEPS, request.linker) && STEPS[request.linker];
    if (!step) return false;
    slowWaits = [];
    const waits = slowWaits;
    const send = (answer) => sendResponse(waits.length ? { ...answer, waits } : answer);
    step(request.args || {}).then(send, (error) => {
      const answer = { ok: false, error: (error && error.message) || String(error) };
      for (const flag of ['blocked', 'timeout', 'unsaved']) if (error && error[flag]) answer[flag] = true;
      if (error && error.dialog) answer.dialog = error.dialog;
      send(answer);
    });
    return true;  // answers later
  });
}
