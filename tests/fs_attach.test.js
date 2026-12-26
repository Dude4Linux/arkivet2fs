// fs_attach.js: the read-only steps (findSource, attachedTo) and editSource on a made-up
// FS page with the data-testids FS uses. No FamilySearch page is saved here: the pages are built in
// the tests, with synthetic TEST-… IDs.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain } = require('./harness.js');

// fs_attach.js on a page at `url`; `step(name, args)` asks it as linker.js does
function attachPage(url, body, { clock = false } = {}) {
  let listener = null;
  const chrome = { runtime: { onMessage: { addListener(fn) { listener = fn; } } } };
  const w = load([], { url, chrome, fast: true });
  // `clock`: the fast timers on a clock that moves on by each timer's whole delay, so a
  // wait timed with Date.now() gives up after as many polls as on FS, not 20 s later
  if (clock) {
    let ahead = 0;
    const fastTimeout = w.setTimeout;
    w.setTimeout = (fn, ms, ...args) => fastTimeout(() => { ahead += Number(ms) || 0; fn(...args); }, ms);
    const now = w.Date.now.bind(w.Date);
    w.Date.now = () => now() + ahead;
  }
  w.document.body.innerHTML = body;
  w.runFile('fs_attach.js');
  const step = (name, args) => new Promise((resolve) => listener({ linker: name, args }, {}, resolve));
  // The listener's own answer: true when it will answer (a step), false when not
  const takes = (request) => listener(request, {}, () => {});
  return { w, step, takes };
}

// A row as FS shows it: a dated source's title with the date's year in front, and the
// date in a box of its own
const row = (id, title, date) => `<div><span data-testid="row-${id}-title">${date ? date.slice(-4) + ', ' : ''}${title}</span>` +
  (date ? `<div data-testid="row-${id}-date"><strong>Source Date</strong><br>${date}</div>` : '') +
  `<button data-testid="row-${id}-attach-button">Attach</button><button data-testid="row-${id}-edit-button">Edit</button></div>`;
const TITLE = 'Lars, son of Halvor Larsen - Vågå parish 1842-1856 (0515P), Ministerialbok A-13 - Birth';

// The SourceBox: Home shows a few rows; Search shows every source whose title has the
// text, after the list has been empty a moment (loading), or "No sources found."
function sourceBox(home, all) {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox',
    '<input data-testid="source-box-filter-field"><button data-testid="source-box-search-button">Search</button><div id="list"></div>');
  const { w } = page;
  const list = w.document.getElementById('list');
  list.innerHTML = home.map(([id, title, date]) => row(id, title, date)).join('');
  w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    const text = w.document.querySelector('[data-testid="source-box-filter-field"]').value;
    list.innerHTML = '';
    setTimeout(() => {
      const hits = all.filter(([, title]) => title.includes(text));
      list.innerHTML = hits.length ? hits.map(([id, title, date]) => row(id, title, date)).join('') : '<p>No sources found.</p>';
    }, 400);
  });
  return page;
}

test('findSource(): the sources of exactly that title, in any folder', async () => {
  const all = [['TEST-S01', TITLE], ['TEST-S02', TITLE + ' (copy)'], ['TEST-S03', TITLE], ['TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"']];
  const { step } = sourceBox([['TEST-S04', all[3][1]]], all);
  const answer = await step('findSource', { title: '  ' + TITLE + ' ' });
  assert.equal(answer.ok, true);
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01', 'TEST-S03']);
});

test('findSource(): with none of the title, a source under an older title holding it (one made before 1.6.0); the title first', async () => {
  const older = '1846, ' + TITLE;
  const { step } = sourceBox([], [['TEST-S01', older], ['TEST-S02', older + ' (copy)']]);
  const answer = await step('findSource', { title: TITLE, older: [older] });
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01']);
  assert.equal(answer.title, older);
  const both = sourceBox([], [['TEST-S01', older], ['TEST-S03', TITLE]]);
  const first = await both.step('findSource', { title: TITLE, older: [older] });
  assert.deepEqual(plain(first.sources.map((s) => s.id)), ['TEST-S03']);
  assert.equal(first.title, TITLE);
});

test('findSource(): a dated source, which FS lists with the date\'s year in front of the title, is found by its title', async () => {
  const all = [['TEST-S01', TITLE, '27 June 1846'], ['TEST-S02', TITLE, '1846'], ['TEST-S03', TITLE + ' (copy)', '1846']];
  const { step } = sourceBox([], all);
  const answer = await step('findSource', { title: TITLE, older: ['1846, ' + TITLE] });
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01', 'TEST-S02']);
  assert.equal(answer.title, TITLE);
  // a source made before 1.6.0 with a date: "1846, 1846, <title>" in the list, its title "1846, <title>"
  const old = sourceBox([], [['TEST-S04', '1846, ' + TITLE, '1846']]);
  const former = await old.step('findSource', { title: TITLE, older: ['1846, ' + TITLE] });
  assert.deepEqual(plain(former.sources.map((s) => s.id)), ['TEST-S04']);
  assert.equal(former.title, '1846, ' + TITLE);
  // a year in front that isn't the date's is the title's own
  const other = sourceBox([], [['TEST-S05', '1846, ' + TITLE, '1850']]);
  assert.equal((await other.step('findSource', { title: TITLE, older: ['1846, ' + TITLE] })).title, '1846, ' + TITLE);
});

test('findSource(): with `search`, a part of the title, the title and older ones holding the part (one made without the date at the end)', async () => {
  const dated = TITLE + ', 23 August 1846';
  const searched = [];
  const page = sourceBox([], [['TEST-S01', TITLE], ['TEST-S02', '1846, ' + TITLE], ['TEST-S03', TITLE + ', 3 May 1849']]);
  page.w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    searched.push(page.w.document.querySelector('[data-testid="source-box-filter-field"]').value);
  });
  const answer = await page.step('findSource', { title: dated, older: [TITLE, '1846, ' + TITLE], search: TITLE });
  assert.deepEqual(searched, [TITLE]);
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01']);  // not the brother's of 1849
  assert.equal(answer.title, TITLE);
  // the dated title itself first
  const both = sourceBox([], [['TEST-S01', TITLE], ['TEST-S04', dated]]);
  const first = await both.step('findSource', { title: dated, older: [TITLE], search: TITLE });
  assert.deepEqual(plain(first.sources.map((s) => s.id)), ['TEST-S04']);
  assert.equal(first.title, dated);
  // a `search` that isn't part of the title: the title is searched
  const plainSearch = sourceBox([], [['TEST-S04', dated]]);
  assert.deepEqual(plain((await plainSearch.step('findSource', { title: dated, search: 'Ola' })).sources.map((s) => s.id)), ['TEST-S04']);
});

test('findSource(): Home\'s rows coming in after the search was clicked aren\'t taken for its hits', async () => {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox',
    '<input data-testid="source-box-filter-field"><button data-testid="source-box-search-button">Search</button><div id="list"></div>');
  const list = page.w.document.getElementById('list');
  page.w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    setTimeout(() => { list.innerHTML = row('TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"'); }, 100);
    setTimeout(() => { list.innerHTML = row('TEST-S01', TITLE, '1846'); }, 1500);
  });
  const answer = await page.step('findSource', { title: TITLE });
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01']);
});

test('findSource(): Home\'s rows aren\'t taken for the hits when one has the title and the list doesn\'t empty in time', async () => {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox',
    '<input data-testid="source-box-filter-field"><button data-testid="source-box-search-button">Search</button><div id="list"></div>');
  const list = page.w.document.getElementById('list');
  list.innerHTML = row('TEST-S01', TITLE) + row('TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"');
  page.w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    setTimeout(() => { list.innerHTML = row('TEST-S01', TITLE) + row('TEST-S03', TITLE); }, 3300);
  });
  const answer = await page.step('findSource', { title: TITLE });
  assert.deepEqual(plain(answer.sources.map((s) => s.id)), ['TEST-S01', 'TEST-S03']);  // the copy in another folder too
});

test('findSource(): a search clicked before a fresh SourceBox is ready, which shows Home\'s rows instead, is clicked again (report #7)', async () => {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox',
    '<input data-testid="source-box-filter-field"><button data-testid="source-box-search-button">Search</button><div id="list"></div>',
    { clock: true });
  const { w } = page;
  const list = w.document.getElementById('list');
  const loaded = w.Date.now();
  const ready = () => w.Date.now() - loaded >= 900;
  // On the test's clock: the page's own first load puts Home's rows in the list after
  // 900 ms; a click before then does nothing; after it, the search shows "No sources
  // found." 300 ms later
  const load = () => { if (ready()) list.innerHTML = row('TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"'); else w.setTimeout(load, 0); };
  w.setTimeout(load, 0);
  let clicks = 0, searches = 0;
  w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    clicks++;
    if (!ready()) return;
    searches++;
    const at = w.Date.now();
    list.innerHTML = '';
    const answer = () => { if (w.Date.now() - at >= 300) list.innerHTML = '<p>No sources found.</p>'; else w.setTimeout(answer, 0); };
    w.setTimeout(answer, 0);
  });
  const answer = await page.step('findSource', { title: TITLE });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.sources), []);
  assert.deepEqual([clicks, searches], [2, 1]);
});

test('findSource(): none when the search finds nothing', async () => {
  const { step } = sourceBox([['TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"']], [['TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"']]);
  assert.deepEqual(plain((await step('findSource', { title: TITLE })).sources), []);
});

test('findSource(): only on the SourceBox (else sign in)', async () => {
  const { step } = attachPage('https://ident.familysearch.org/en/identity/login', '');
  const answer = await step('findSource', { title: TITLE });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /sign in/);
});

test('findSource(): FS\'s security service blocking the page is said at once, with its error code and incident ID', async () => {
  // Imperva's block page: at the address asked for, only an iframe of its resource
  const frame = '<iframe id="main-iframe" src="/_Incapsula_Resource?CWUDNSAI=9&amp;incident_id=TEST-0000-0001&amp;edet=15&amp;cinfo=0">Request unsuccessful.</iframe>';
  const { step } = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', frame, { clock: true });
  const answer = await step('findSource', { title: TITLE });
  assert.equal(answer.ok, false);
  assert.equal(answer.blocked, true);
  assert.equal(answer.error, "FamilySearch's security service blocked the page (error 15, incident ID TEST-0000-0001). " +
    'Open FamilySearch in this browser to see why; its page says what to do.');
  // without the codes, said all the same; a page without FS's search otherwise only times out
  const bare = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', '<iframe src="/_Incapsula_Resource?x=1"></iframe>', { clock: true });
  assert.match((await bare.step('findSource', { title: TITLE })).error, /^FamilySearch's security service blocked the page\. Open/);
  const empty = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', '<p></p>', { clock: true });
  const late = await empty.step('findSource', { title: TITLE });
  assert.equal(late.blocked, undefined);
  assert.match(late.error, /did not show .* in time/);
});

const person = (pid, name) => `<div data-testid="attach-to-${pid}-persons"><div data-testid="attach-to-${pid}-entity-type">Person</div>` +
  `<div data-testid="attach-to-${pid}-person"><a data-testid="nameLink"><span data-testid="fullName">${name}</span></a>` +
  `<span data-testid="lifespan">1810–1880</span><span data-testid="pid">${pid}</span></div>` +
  `<div data-testid="attach-to-${pid}-reason">Baptism</div><button data-testid="attach-to-${pid}-detach-button">Detach</button></div>`;

test('attach(): FS not showing the person in time closes the Attach dialog, with what it showed (report: the next attaches met it open)', async () => {
  const dialog = '<div role="dialog"><button data-testid="find-options-by-id-tab">Find by ID</button>' +
    '<input data-testid="find-options-id-field"><button data-testid="find-options-by-id-next-button">Find</button>' +
    '<p>Searching</p><button aria-label="Close">×</button></div>';
  const { w, step } = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', row('TEST-S01', TITLE), { clock: true });
  let closed = false;
  w.document.querySelector('[data-testid="row-TEST-S01-attach-button"]').addEventListener('click', () => {
    w.document.body.insertAdjacentHTML('beforeend', dialog);
    w.document.querySelector('[aria-label="Close"]').addEventListener('click', () => { closed = true; w.document.querySelector('[role="dialog"]').remove(); });
  });
  const answer = await step('attach', { sourceId: 'TEST-S01', title: TITLE, pid: 'TEST-LAR', reason: 'Baptism' });
  assert.equal(answer.ok, false);
  assert.equal(answer.timeout, true);
  assert.match(answer.error, /^FamilySearch did not show the person TEST-LAR \(is the ID right/);
  assert.equal(answer.dialog, 'Find by ID Find Searching ×');
  assert.equal(answer.unsaved, true);  // before the Attach click: safe to try again
  assert.equal(closed, true);
  assert.equal(w.document.querySelector('[role="dialog"]'), null);
});

// FS's Attach dialog of a row: Find by ID, then for `pid` the reason step, or for
// one who has the source FS's "already attached" and OK (seen 2026-12-04); `noButton`:
// a reason step without its Attach button
// FS's PID with its characters spaced after it, for screen readers (seen 2026-12-18)
const spelled = (pid) => pid + pid.replace('-', '').split('').join(' ');
function attachDialogPage(already, { noButton = false, asFs = false } = {}) {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', row('TEST-S01', TITLE), { clock: true });
  const d = page.w.document;
  const did = { attached: false, ok: false, cancelled: false };
  d.querySelector('[data-testid="row-TEST-S01-attach-button"]').addEventListener('click', () => {
    const box = d.createElement('div');
    box.setAttribute('role', 'dialog');
    box.innerHTML = '<button data-testid="find-options-by-id-tab">Find by ID</button><input data-testid="find-options-id-field">' +
      '<button data-testid="find-options-by-id-next-button">Find</button>';
    d.body.append(box);
    box.querySelector('[data-testid="find-options-by-id-next-button"]').addEventListener('click', () => {
      const pid = box.querySelector('input').value;
      box.innerHTML = already.includes(pid)
        ? `<h2>Attach Source</h2><p>${pid}</p><p>This source is already attached to this person.</p><button>OK</button>`
        : `<div data-testid="reason-to-attach-person">Lars Halvorsen ${asFs ? spelled(pid) : pid}</div><textarea data-testid="reason-to-attach-reason-field"></textarea>` +
          '<button data-testid="reason-to-attach-cancel-button">Cancel</button>' + (noButton ? '' : '<button data-testid="reason-to-attach-attach-button">Attach</button>');
      for (const b of box.querySelectorAll('button')) {
        b.addEventListener('click', () => {
          const what = { OK: 'ok', Cancel: 'cancelled', Attach: 'attached' }[b.textContent];
          if (what) { did[what] = true; box.remove(); }
        });
      }
    });
  });
  return { ...page, did };
}

test('attach(): a person FS says has the source already is answered as such at once, FS\'s dialog closed (report: 45 s waited for a reason field, the dialog left open)', async () => {
  const { w, step, did } = attachDialogPage(['TEST-LAR']);
  const answer = await step('attach', { sourceId: 'TEST-S01', title: TITLE, pid: 'TEST-LAR', reason: 'Baptism' });
  assert.deepEqual(plain(answer), { ok: true, already: true });
  assert.deepEqual([did.ok, did.attached], [true, false]);
  assert.equal(w.document.querySelector('[role="dialog"]'), null);
  // the next person is attached as usual
  const next = await step('attach', { sourceId: 'TEST-S01', title: TITLE, pid: 'TEST-HAL', reason: 'Baptism' });
  assert.equal(next.ok, true);
  assert.equal(did.attached, true);
});

test('attach(): the person FS shows with the PID spelled out after it is the one asked for', async () => {
  const { step, did } = attachDialogPage([], { asFs: true });
  const answer = await step('attach', { sourceId: 'TEST-S01', title: TITLE, pid: 'TEST-LAR', reason: 'Baptism' });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(did.attached, true);
});

test('attach(): a reason step without its Attach button is an error before the click, the dialog cancelled (report: "Cannot read properties of null")', async () => {
  const { w, step, did } = attachDialogPage([], { noButton: true });
  const answer = await step('attach', { sourceId: 'TEST-S01', title: TITLE, pid: 'TEST-LAR', reason: 'Baptism' });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /the Attach button/);
  assert.doesNotMatch(answer.error, /null/);
  assert.equal(answer.unsaved, true);
  assert.equal(did.cancelled, true);
  assert.equal(w.document.querySelector('[role="dialog"]'), null);
});

test('attachedTo(): the persons on the source\'s Attached To page', async () => {
  const { step } = attachPage('https://www.familysearch.org/en/tree/sources/attachedTo/TEST-S01',
    `<h1 data-testid="attach-to-title">${TITLE}</h1>` + person('TEST-LAR', 'Lars Halvorsen') + person('TEST-HAL', 'Halvor Larsen'));
  const answer = await step('attachedTo', { sourceId: 'TEST-S01' });
  assert.equal(answer.title, TITLE);
  assert.deepEqual(plain(answer.persons.map((p) => p.pid + ' ' + p.name)), ['TEST-LAR Lars Halvorsen', 'TEST-HAL Halvor Larsen']);
});

test('attachedTo(): a source attached to no one', async () => {
  const { w, step } = attachPage('https://www.familysearch.org/en/tree/sources/attachedTo/TEST-S01', `<h1 data-testid="attach-to-title">${TITLE}</h1>`);
  // the wait for persons runs out at once
  let now = 0;
  w.Date.now = () => (now += 1000);
  const answer = await step('attachedTo', { sourceId: 'TEST-S01' });
  assert.equal(answer.ok, true);
  assert.deepEqual(plain(answer.persons), []);
});

// FS's Edit Source dialog for a row's Edit button: the fields as FS has them, a reason
// for the change, Cancel and Save; `saved` is what Save sent, `cancelled` counts Cancel
// With `combo`, the date is FS's combobox (seen 2026-11-12): typing lists the standard
// form as a suggestion, and only a date picked from it is saved
function editDialog(page, onFs, combo) {
  const { w } = page;
  const result = { saved: null, cancelled: 0 };
  w.document.addEventListener('click', (e) => {
    const id = (e.target.dataset.testid || '').match(/^row-(.+)-edit-button$/);
    if (!id) return;
    const form = w.document.createElement('form');
    form.innerHTML = '<input data-testid="source-date-field"><input data-testid="source-title-field">' +
      '<input data-testid="source-web-page-field"><textarea data-testid="source-citation-field"></textarea>' +
      '<textarea data-testid="source-notes-field"></textarea><textarea data-testid="source-change-reason-field"></textarea>' +
      '<button type="button" data-testid="source-cancel-button">Cancel</button><button type="button" data-testid="source-save-button">Save</button>';
    const field = (name) => form.querySelector(`[data-testid="source-${name}-field"]`);
    for (const [name, text] of Object.entries(onFs)) field(name).value = text;
    let picked = onFs.date || '';
    if (combo) {
      const date = field('date');
      date.setAttribute('role', 'combobox');
      date.setAttribute('aria-controls', 'date-menu');
      const menu = w.document.createElement('ul');
      menu.id = 'date-menu';
      form.append(menu);
      date.addEventListener('input', () => {
        menu.innerHTML = `<li role="option" data-testid="suggestion-0">${date.value}</li>`;
        menu.firstChild.addEventListener('click', () => { picked = date.value; menu.innerHTML = ''; });
      });
    }
    form.querySelector('[data-testid="source-cancel-button"]').addEventListener('click', () => { result.cancelled++; form.remove(); });
    form.querySelector('[data-testid="source-save-button"]').addEventListener('click', () => {
      result.saved = { id: id[1] };
      for (const name of ['date', 'title', 'web-page', 'citation', 'notes', 'change-reason']) result.saved[name] = field(name).value;
      if (combo) result.saved.date = picked;
      form.remove();
    });
    w.document.body.append(form);
  });
  return result;
}

// The SourceBox with Create Source, on the test's clock: Home's list empty at first
// (not loaded yet); after Save, `home(ms)` gives its rows `ms` after the save, and the
// search shows `all`'s rows holding the text 300 ms after it's clicked
function createBox(home, all) {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox',
    '<input data-testid="source-box-filter-field"><button data-testid="source-box-search-button">Search</button>' +
    '<button data-testid="source-box-create-source-button">Create Source</button><div id="list"></div>', { clock: true });
  const { w } = page;
  const doc = w.document;
  const list = doc.getElementById('list');
  const rows = (items) => items.map(([id, title, date]) => row(id, title, date)).join('');
  let searched = false;
  doc.querySelector('[data-testid="source-box-create-source-button"]').addEventListener('click', () => {
    const form = doc.createElement('form');
    form.innerHTML = Object.values({ date: 'input', title: 'input', 'web-page': 'input', citation: 'textarea', notes: 'textarea' })
      .map((tag, i) => `<${tag} data-testid="source-${['date', 'title', 'web-page', 'citation', 'notes'][i]}-field"></${tag}>`).join('') +
      '<button type="button" data-testid="source-save-button">Save</button>';
    form.querySelector('[data-testid="source-save-button"]').addEventListener('click', () => {
      page.saved = { notes: form.querySelector('[data-testid="source-notes-field"]').value };
      form.remove();
      const at = w.Date.now();
      // Home's rows as they come in, until 3 s after the save (or a search)
      const show = () => {
        if (searched) return;
        const ms = w.Date.now() - at;
        const html = rows(home(ms));
        if (list.innerHTML !== html) list.innerHTML = html;
        if (ms < 3000) w.setTimeout(show, 0);
      };
      w.setTimeout(show, 0);
    });
    doc.body.append(form);
  });
  doc.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => {
    searched = true;
    const text = doc.querySelector('[data-testid="source-box-filter-field"]').value;
    const at = w.Date.now();
    list.innerHTML = '';
    const answer = () => {
      if (w.Date.now() - at < 300) { w.setTimeout(answer, 0); return; }
      const hits = all.filter(([, title]) => title.includes(text));
      list.innerHTML = hits.length ? rows(hits) : '<p>No sources found.</p>';
    };
    w.setTimeout(answer, 0);
  });
  return page;
}

const SOURCE = { date: '13 May 1846', title: TITLE, url: 'https://www.digitalarkivet.no/en/pd99000000000001', citation: 'Citation', notes: 'Notes' };
const LETTER = 'Lars Halvorsen - Royal resolutions, no. 21 - Letter';

test('createSource(): the new source is the new row with its title, not the source made just before it that Home shows first (report #13)', async () => {
  // Home not loaded when the list was read; after Save it shows the letter made a
  // moment before, then the new source on top
  const page = createBox((ms) => (ms < 2000 ? [['TEST-S07', LETTER]] : [['TEST-S08', TITLE, SOURCE.date], ['TEST-S07', LETTER]]), []);
  const answer = await page.step('createSource', SOURCE);
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.sourceId, 'TEST-S08');
});

test('createSource(): a new source Home doesn\'t show in time is found with the search for its title', async () => {
  const page = createBox(() => [['TEST-S07', LETTER]], [['TEST-S07', LETTER], ['TEST-S08', TITLE, SOURCE.date]]);
  const answer = await page.step('createSource', SOURCE);
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.sourceId, 'TEST-S08');
});

test('createSource(): no new row with the title is an error, never another source\'s ID; two are one too', async () => {
  const none = createBox(() => [['TEST-S07', LETTER]], [['TEST-S07', LETTER]]);
  const answer = await none.step('createSource', SOURCE);
  assert.equal(answer.ok, false);
  assert.equal(answer.sourceId, undefined);
  assert.match(answer.error, /saved, but the SourceBox doesn't list it under its title; nothing was attached/);
  const two = createBox(() => [['TEST-S07', LETTER]], [['TEST-S08', TITLE], ['TEST-S09', TITLE]]);
  const both = await two.step('createSource', SOURCE);
  assert.equal(both.ok, false);
  assert.match(both.error, /more than one new source with its title/);
});

// FS's copy of a source the extension made before the mark: the citation's form is ours
const OLD_CITATION = 'Old citation; database, National Archives of Norway, Digitalarkivet.';
const STAMP = '1.9.0, 21 December 2026';

test('createSource(): the notes end with the mark "Created by Arkivet2FS", the version and the day', async () => {
  const page = createBox(() => [['TEST-S08', TITLE, SOURCE.date]], []);
  const answer = await page.step('createSource', { ...SOURCE, stamp: STAMP });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(page.saved.notes, 'Notes\n\nCreated by Arkivet2FS 1.9.0, 21 December 2026');
});

const ON_FS = { date: '6 April 1846', title: TITLE, 'web-page': 'https://www.digitalarkivet.no/view/255/pd99000000000001', citation: OLD_CITATION, notes: 'Old notes' };

test('editSource(): writes the linker\'s fields over the source on FS, with a reason', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, ON_FS);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', reason: 'Updated from the record on Digitalarkivet.',
    source: { date: '6 April 1846', title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'New notes\nwith two lines' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed), ['citation', 'notes']);  // the others were the same
  assert.equal(fs.saved.id, 'TEST-S01');
  assert.equal(fs.saved.citation, 'New citation');
  assert.equal(fs.saved.notes, 'New notes\nwith two lines');
  assert.equal(fs.saved.date, '6 April 1846');
  assert.equal(fs.saved['change-reason'], 'Updated from the record on Digitalarkivet.');
});

test('editSource(): the date is picked from FS\'s suggestions, so FS keeps it (bug: a typed date was saved as none)', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, date: '' }, true);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { date: '23 August 1846', title: TITLE, url: ON_FS['web-page'], citation: OLD_CITATION, notes: 'Old notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed), ['date']);
  assert.equal(fs.saved.date, '23 August 1846');
});

test('editSource(): an empty field here leaves FS\'s as it is', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, ON_FS);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', source: { title: TITLE, date: '', url: '', citation: 'New citation', notes: '' } });
  assert.deepEqual(plain(answer.changed), ['citation']);
  assert.equal(fs.saved.notes, 'Old notes');
  assert.equal(fs.saved['web-page'], ON_FS['web-page']);
});

test('editSource(): nothing different is cancelled, not saved', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, notes: 'Old notes\r\n' });  // FS's line ends don't count
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { date: ON_FS.date, title: TITLE, url: ON_FS['web-page'], citation: OLD_CITATION, notes: 'Old notes' } });
  assert.equal(answer.ok, true);
  assert.deepEqual(plain(answer.changed), []);
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
});

test('editSource(): a citation differing only in the day it was accessed is not written again', async () => {
  const cite = (day) => 'Norway, Oppland, Vågå, "Vågå parish 1842-1856", baptisms; database, National Archives of Norway, Digitalarkivet, ' +
    'Permanent ID pd99000000000001 (https://www.digitalarkivet.no/view/255/pd99000000000001 : accessed ' + day + ').';
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, citation: cite('2 November 2026') });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { date: ON_FS.date, title: TITLE, url: ON_FS['web-page'], citation: cite('11 November 2026'), notes: 'Old notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed), []);
  assert.equal(fs.saved, null);
  // another change in it is written, with today's day
  const page2 = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs2 = editDialog(page2, { ...ON_FS, citation: cite('2 November 2026') });
  const changed = cite('11 November 2026').replace('baptisms', 'Baptisms');
  const answer2 = await page2.step('editSource', { sourceId: 'TEST-S01',
    source: { date: ON_FS.date, title: TITLE, url: ON_FS['web-page'], citation: changed, notes: 'Old notes' } });
  assert.deepEqual(plain(answer2.changed), ['citation']);
  assert.equal(fs2.saved.citation, changed);
});

test('editSource() with read: FS\'s fields, cancelled, nothing written', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, notes: 'Old notes\r\nline two' });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', read: true,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.fields), { date: ON_FS.date, title: TITLE, url: ON_FS['web-page'], citation: OLD_CITATION, notes: 'Old notes\nline two' });
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
});

test('editSource(): a source Home doesn\'t show is found with the search', async () => {
  const page = sourceBox([['TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"']], [['TEST-S01', TITLE], ['TEST-S04', 'Ola Nordmann - Vågå - "Norway, Census, 1850"']]);
  // the wait for the row on Home runs out at once; the search then has real time
  const realNow = page.w.Date.now;
  let now = realNow();
  page.w.Date.now = () => (now += 1000);
  page.w.document.querySelector('[data-testid="source-box-search-button"]').addEventListener('click', () => { page.w.Date.now = realNow; });
  const fs = editDialog(page, ON_FS);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', source: { title: TITLE, citation: 'New citation' } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(fs.saved.id, 'TEST-S01');
});

// --- A new person: FS's Add Person dialog -----------------------------------------
// A made-up person page: the couple's family card with its Add Child; the dialog's form
// (template, names, sex and status, the date and place comboboxes, which suggest a
// standard form of what's typed), Next, then FS's possible matches and Create Person.
const STANDARD = { 'Vågå, Oppland, Norway': 'Vågå, Oppland, Norway Municipality, 1781 - 2019', '16 July 1846': '16 July 1846' };

// FS's fact dialogs' lists: the text as typed first, then the standard forms, a
// place's with its kind and years on a second line
const FS_LISTS = {
  'Vågå': [['Vågå, Innlandet, Norway', 'Municipality, 2020 - Present'], ['Vågå, Oppland, Norway', 'Municipality, 1781 - 2019'],
    ['Vågå, Oplandenes, Norway', 'Municipality, Unknown - 1780'], ['Vågåmo, Vågå, Oppland, Norway', 'Village,']],
  '16 jul 1846': [['16 July 1846']],
};

// `children`: PIDs the couple's card shows as their children already (`asFs`: as FS
// shows a row, the PID with its spelling after it and no link)
function personPage({ matches = [], afterCreate = 'card', lists = null, children = [], asFs = false } = {}) {
  const page = attachPage('https://www.familysearch.org/en/tree/person/details/TEST-HAL',
    '<section data-testid="section-card-family">' +
    '<div data-testid="family-TEST-HAL_TEST-AST"><div data-testid="couple-persons"><a href="/tree/person/details/TEST-HAL">Halvor Larsen</a>' +
    '<a href="/tree/person/details/TEST-AST">Astri Larsdatter</a></div>' +
    children.map((pid) => `<div data-testid="child-person">${asFs ? `<span data-testid="fullName">Lars Halvorsen</span><span data-testid="pid">${pid}</span><span>${spelled(pid).slice(pid.length)}</span>`
      : `<a href="/tree/person/details/${pid}">Lars Halvorsen</a>`}</div>`).join('') +
    '<button data-testid="add-child">Add Child</button></div>' +
    '<button data-testid="add-spouse">Add Spouse</button><button data-testid="add-parent">Add Parent</button></section>');
  const { w } = page;
  const d = w.document;
  const filled = {};
  const combo = (name, n) => `<input name="${name}" role="combobox" aria-controls="downshift-${n}-menu"><ul id="downshift-${n}-menu"></ul>`;
  d.querySelector('[data-testid="add-child"]').addEventListener('click', () => {
    const dialog = d.createElement('div');
    dialog.setAttribute('data-testid', 'add-find-flow');
    dialog.innerHTML = '<h2>Add Child</h2><select name="template"><option value="en">English</option><option value="no">Norwegian</option></select>' +
      '<input data-testid="first-name"><input data-testid="last-name">' +
      ['male', 'female', 'unknown'].map((v) => `<input type="radio" name="sex" value="${v}">`).join('') +
      ['deceased', 'living'].map((v) => `<input type="radio" name="status" value="${v}">`).join('') +
      combo('birthDate', 1) + combo('birthPlace', 2) + combo('deathDate', 3) + combo('deathPlace', 4) +
      '<div data-testid="find-footer"><button data-testid="cancel-button">Cancel</button><button data-testid="next-button">Next</button></div>';
    d.body.append(dialog);
    dialog.querySelector('select').addEventListener('change', (e) => { filled.template = e.target.value; });
    for (const input of dialog.querySelectorAll('[role="combobox"]')) {
      input.addEventListener('input', () => {
        const list = d.getElementById(input.getAttribute('aria-controls'));
        if (lists) {
          const typed = input.value;
          const forms = lists[typed] || [];
          list.innerHTML = [[typed], ...forms].map(([text, kind], i) =>
            `<li role="option" data-testid="suggestion-${i}"><span>${text}</span>${kind ? `<div>${kind}</div>` : ''}</li>`).join('');
          for (const [i, option] of [...list.querySelectorAll('[role="option"]')].entries()) {
            option.addEventListener('click', () => { input.value = i ? forms[i - 1][0] : typed; list.innerHTML = ''; dirty(); });
          }
          return;
        }
        const standard = STANDARD[input.value];
        list.innerHTML = standard ? `<li role="option">${standard}</li>` : '';
        const option = list.querySelector('[role="option"]');
        if (option) option.addEventListener('click', () => { input.value = standard; list.innerHTML = ''; });
      });
    }
    dialog.querySelector('[data-testid="cancel-button"]').addEventListener('click', () => { filled.cancelled = true; dialog.remove(); });
    dialog.querySelector('[data-testid="next-button"]').addEventListener('click', () => {
      for (const name of ['first-name', 'last-name']) filled[name] = dialog.querySelector(`[data-testid="${name}"]`).value;
      filled.sex = (dialog.querySelector('input[name="sex"]:checked') || {}).value;
      filled.status = (dialog.querySelector('input[name="status"]:checked') || {}).value;
      for (const name of ['birthDate', 'birthPlace', 'deathDate', 'deathPlace']) filled[name] = dialog.querySelector(`input[name="${name}"]`).value;
      dialog.innerHTML = '<div data-testid="find-results">' + (matches.length ? `<h3>Possible Matches Found (${matches.length})</h3>` +
        matches.map((m) => `<div><div data-testid="person"><span data-testid="fullName">${m.name}</span><span data-testid="lifespan">${m.lifespan}</span>` +
          (m.bare ? '</div>' : `<button data-testid="pid">${m.pid}</button><div data-testid="birth-event">Birth ${m.born}</div></div>` +
          `<div data-testid="spouses"><div data-testid="person"><span data-testid="fullName">${m.spouse}</span><button data-testid="pid">TEST-SP1</button></div></div>`) +
          '<button data-testid="add-person-match-button">Add Match</button></div>').join('') : '<h3>No Match Found</h3>') +
        '<button data-testid="cancel-button">Cancel</button><button data-testid="create-new-button">Create Person</button></div>';
      dialog.querySelector('[data-testid="cancel-button"]').addEventListener('click', () => { filled.cancelled = true; dialog.remove(); });
      // Add Match: FS links that person as the couple's child
      for (const [i, button] of [...dialog.querySelectorAll('[data-testid="add-person-match-button"]')].entries()) {
        button.addEventListener('click', () => {
          filled.matched = matches[i].pid;
          setTimeout(() => {
            dialog.remove();
            const child = d.createElement('div');
            child.setAttribute('data-testid', 'child-person');
            child.innerHTML = `<a href="/tree/person/details/${matches[i].pid}">${matches[i].name}</a>`;
            d.querySelector('[data-testid="family-TEST-HAL_TEST-AST"]').append(child);
          }, 5);
        });
      }
      dialog.querySelector('[data-testid="create-new-button"]').addEventListener('click', () => {
        filled.created = true;
        if (afterCreate === 'more') { dialog.innerHTML = '<h3>Add a relationship type</h3><button data-testid="cancel-button">Cancel</button>'; return; }
        setTimeout(() => {
          dialog.remove();
          const child = d.createElement('div');
          child.setAttribute('data-testid', 'child-person');
          child.innerHTML = '<a href="/tree/person/details/TEST-NEW">Lars Halvorsen</a>';
          d.querySelector('[data-testid="family-TEST-HAL_TEST-AST"]').append(child);
        }, 5);
      });
    });
  });
  return { ...page, filled };
}

const LARS = { given: 'Lars', surname: 'Halvorsen', sex: 'male', birthDate: '16 July 1846', birthPlace: 'Vågå, Oppland, Norway', deathDate: '', deathPlace: '' };

test('findPerson(): fills FS\'s Add Child form in the couple\'s card, picks FS\'s standard place, and gives back no match', async () => {
  const { step, filled } = personPage();
  const answer = await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(filled.template, 'no');
  assert.equal(filled['first-name'], 'Lars');
  assert.equal(filled['last-name'], 'Halvorsen');
  assert.equal(filled.sex, 'male');
  assert.equal(filled.status, 'deceased');
  assert.equal(filled.birthDate, '16 July 1846');
  assert.equal(filled.birthPlace, 'Vågå, Oppland, Norway');  // the place as written, not FS's pick
  assert.equal(filled.deathDate, '');
  assert.deepEqual(plain(answer.matches), []);
  const place = answer.fields.find((f) => f.name === 'birthPlace');
  assert.equal(place.picked, '');
  assert.equal(place.standard, 'Vågå, Oppland, Norway Municipality, 1781 - 2019');
  assert.equal(filled.created, undefined, 'nothing is created');
});

test('findPerson(): FS\'s standard date; the place as typed (FS\'s own entry for it chosen), FS\'s standard place of the record\'s years told', async () => {
  const { step, filled } = personPage({ lists: FS_LISTS });
  const person = { ...LARS, birthDate: '16 jul 1846', birthPlace: 'Vågå', deathDate: '1921', deathPlace: 'Vågå' };
  const answer = await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(filled.birthDate, '16 July 1846');
  assert.equal(filled.birthPlace, 'Vågå', 'the record\'s place kept');
  assert.equal(filled.deathPlace, 'Vågå');
  const standard = (a, name) => a.fields.find((f) => f.name === name).standard;
  assert.match(standard(answer, 'birthPlace'), /^Vågå, Oppland, Norway ?Municipality, 1781 - 2019$/, 'the municipality of 1781–2019');
  assert.match(standard(answer, 'deathPlace'), /^Vågå, Oppland, Norway ?Municipality, 1781 - 2019$/);
  const later = await personPage({ lists: FS_LISTS }).step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: { ...person, birthDate: '2021', deathDate: '' } });
  assert.match(standard(later, 'birthPlace'), /^Vågå, Innlandet, Norway/, 'from 2020 the place is in Innlandet');
  const undated = await personPage({ lists: FS_LISTS }).step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: { ...person, birthDate: '', deathDate: '' } });
  assert.match(standard(undated, 'birthPlace'), /^Vågå, Innlandet, Norway/, 'no year: the first standard form');
});

test('findPerson(): FS\'s possible matches, each with PID, lifespan, events and spouses', async () => {
  const { step } = personPage({ matches: [{ name: 'Lars Halvorsen', lifespan: '1846–1920', pid: 'TEST-LA2', born: '16 July 1846', spouse: 'Marte Johanne' }] });
  const answer = await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  assert.deepEqual(plain(answer.matches), [{ pid: 'TEST-LA2', name: 'Lars Halvorsen', lifespan: '1846–1920', events: ['Birth 16 July 1846'], spouses: ['Marte Johanne'] }]);
});

test('findPerson(): only on the tree person\'s page (else sign in)', async () => {
  const { step } = attachPage('https://ident.familysearch.org/en/identity/login', '');
  const answer = await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', person: LARS });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /sign in/);
});

test('createPerson(): the new person\'s PID once FS shows them in the family', async () => {
  const { step, filled } = personPage();
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  const answer = await step('createPerson', {});
  assert.equal(filled.created, true);
  assert.deepEqual(plain(answer), { ok: true, pid: 'TEST-NEW' });
});

test('createPerson(): a dialog step it doesn\'t know is left to the user', async () => {
  const { w, step } = personPage({ afterCreate: 'more' });
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  let now = 0;
  w.Date.now = () => (now += 1000);  // FS's dialog stays open past the wait
  const answer = await step('createPerson', {});
  assert.equal(answer.ok, false);
  assert.match(answer.error, /asks for more in its dialog .*: Add a relationship type/);
});

const MATCHES = [
  { name: 'Ole Halvorsen', lifespan: '1844–1900', pid: 'TEST-OL2', born: '1844', spouse: 'Kari' },
  { name: 'Lars Halvorsen', lifespan: '1846–1920', pid: 'TEST-LA2', born: '16 July 1846', spouse: 'Marte Johanne' }];

test('addMatch(): the match\'s Add Match links them as the couple\'s child; that one, not another', async () => {
  const { step, filled } = personPage({ matches: MATCHES });
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  const answer = await step('addMatch', { pid: 'TEST-LA2', relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST' });
  assert.deepEqual(plain(answer), { ok: true, linked: true });
  assert.equal(filled.matched, 'TEST-LA2');
  assert.equal(filled.created, undefined);
});

test('addMatch(): a child the couple\'s card has already: FS\'s dialog cancelled, nothing linked', async () => {
  const { step, filled } = personPage({ matches: MATCHES, children: ['TEST-LA2'] });
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  const answer = await step('addMatch', { pid: 'TEST-LA2', relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST' });
  assert.deepEqual(plain(answer), { ok: true, already: true });
  assert.equal(filled.matched, undefined);
  assert.equal(filled.cancelled, true);
});

test('addMatch(): a child the couple\'s card shows with the PID spelled out after it, no link, is there already', async () => {
  const { step, filled } = personPage({ matches: MATCHES, children: ['TEST-LA2'], asFs: true });
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  const answer = await step('addMatch', { pid: 'TEST-LA2', relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST' });
  assert.deepEqual(plain(answer), { ok: true, already: true });
  assert.equal(filled.matched, undefined);
});

test('addMatch(): a PID FS doesn\'t list among its matches is not added', async () => {
  const { step, filled } = personPage({ matches: MATCHES });
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  const answer = await step('addMatch', { pid: 'TEST-SP1', relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST' });  // a match's spouse
  assert.equal(answer.ok, false);
  assert.match(answer.error, /no longer lists this person/);
  assert.equal(filled.matched, undefined);
});

test('addMatch(): a match box FS shows without a PID is never taken for another match\'s', async () => {
  // Ole's box names no PID: looking up from his button reaches the list that holds
  // Lars's PID too, and his button must not count as Lars's
  const { step, filled } = personPage({ matches: [{ ...MATCHES[0], bare: true }, MATCHES[1]] });
  const found = await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  assert.deepEqual(plain(found.matches.map((m) => m.pid)), ['TEST-LA2']);
  const answer = await step('addMatch', { pid: 'TEST-LA2', relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST' });
  assert.deepEqual(plain(answer), { ok: true, linked: true });
  assert.equal(filled.matched, 'TEST-LA2');
});

test('cancelAdd(): FS\'s dialog cancelled, nothing created', async () => {
  const { step, filled } = personPage();
  await step('findPerson', { relation: 'child', anchor: 'TEST-HAL', other: 'TEST-AST', person: LARS });
  assert.equal((await step('cancelAdd', {})).ok, true);
  assert.equal(filled.cancelled, true);
  assert.equal(filled.created, undefined);
});

// A title can belong to two records (a common name, the same year and parish): the
// source on FS is only written over when it names this record's permanent ID
test('editSource(): a source of this title for another record is left as it is', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, ON_FS);  // FS's source is of pd99000000000001
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { title: TITLE, url: 'https://www.digitalarkivet.no/view/255/pd99000000000002', citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, false);
  assert.equal(answer.otherRecord, true);
  assert.equal(answer.other, 'pd99000000000001');
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
});

// The linker's check reads it: the same entry may be in the book's other transcription
test('editSource(): read, a source of another record made by Arkivet2FS gives its fields; another\'s doesn\'t', async () => {
  const source = { title: TITLE, url: 'https://www.digitalarkivet.no/view/255/pd99000000000002', citation: 'New citation', notes: 'New notes' };
  let page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  let fs = editDialog(page, ON_FS);  // made by it: the citation's database
  let answer = await page.step('editSource', { sourceId: 'TEST-S01', source, read: true });
  assert.equal(answer.otherRecord, true);
  assert.equal(answer.fields.citation, OLD_CITATION);
  assert.equal(answer.fields.url, ON_FS['web-page']);
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
  page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  fs = editDialog(page, { ...ON_FS, citation: 'Written by hand, pd99000000000001' });
  answer = await page.step('editSource', { sourceId: 'TEST-S01', source, read: true });
  assert.equal(answer.otherRecord, true);
  assert.equal(answer.fields, undefined);
  // not read: no fields either
  page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  fs = editDialog(page, ON_FS);
  answer = await page.step('editSource', { sourceId: 'TEST-S01', source });
  assert.equal(answer.fields, undefined);
});

test('editSource(): a source made from another person\'s entry of the record (the bride\'s of a marriage) is this record\'s (bug: taken for another)', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, ON_FS);  // FS's source is of pd99000000000001
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', sameRecord: ['pd99000000000002', 'pd99000000000001'],
    source: { title: TITLE, url: 'https://www.digitalarkivet.no/view/255/pd99000000000002', citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(fs.saved.citation, 'New citation');
});

test('editSource(): without a web page on FS, the permanent ID in its citation counts', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, 'web-page': '',
    citation: 'Vågå parish; database, National Archives of Norway, Digitalarkivet, Permanent ID pd99000000000001 (https://www.digitalarkivet.no/en/pd99000000000001 : accessed 7 November 2026); scanned image kb99000000000009' });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation' } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(fs.saved.citation, 'New citation');
});

test('editSource(): a scanned image both records share doesn\'t make them one', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, 'web-page': '',
    citation: 'Digitalarkivet, Permanent ID pd99000000000003; scanned image kb99000000000009 (https://www.digitalarkivet.no/kb99000000000009)' });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01',
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'Digitalarkivet, Permanent ID pd99000000000001; scanned image kb99000000000009' } });
  assert.equal(answer.otherRecord, true);
  assert.equal(fs.saved, null);
});

test('findPerson(): only a PID goes into the page check', async () => {
  const { step } = attachPage('https://www.familysearch.org/en/tree/person/details/TEST-HAL', '');
  const answer = await step('findPerson', { relation: 'child', anchor: '.*', person: LARS });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Not a FamilySearch PID/);
});

// --- The record's facts added to the tree person: FS's fact form --------------------
// A made-up person page: a birth (with its pencil), the missing christening's add
// button, Add Alternate Name, Add Event's menu. The form (`conclusion-dialog`): the
// fields by name, date and place comboboxes that list the text as typed first, then
// the standard forms; Save adds the fact to the page, Cancel leaves it as it was. A
// fact's pencil opens its view: Edit, Close, Tag Sources (the person's sources by
// SourceBox ID, each with a preview's Tag To). `birthSources` false: the birth has no
// sources, and its pencil opens the form itself, whose Cancel doesn't close it (its
// Close does), as FS has it. `late`: FS's list for the typed text comes 100 ms after
// the list for the field's old value (with the text as typed first).
const FACT_LISTS = {
  'Vågå, Oppland, Norway': FS_LISTS['Vågå'], '23 August 1846': [['23 August 1846']], '1846': [['1846']], '23 August 1847': [['23 August 1847']],
  // As FS lists a farm it doesn't know: the municipality, and farms of a like name elsewhere
  'Bakken nedre, Vågå, Oppland, Norway': [['Vågå, Oppland, Norway', 'Municipality, 1781 - 2019'], ['Bakken, Oppland, Norway', 'Populated Place,'],
    ['Bakkom, Gausdal, Kristians, Norway', 'Farm, 1781 - 1879</div><div>Alternate Name: Bakken']],
  'Bakken, Vågå, Oppland, Norway': [['Bakkom, Gausdal, Kristians, Norway', 'Farm, 1781 - 1879</div><div>Alternate Name: Bakken'],
    ['Bakken, Vågå, Oppland, Norway', 'Farm, 1781 - 2019']],
  // A residence on a town's land named after another municipality: FS offers that municipality
  'Lom, byens grund, Vågå, Oppland, Norway': [['Lom, Oppland, Norway', 'Municipality, 1781 - 2019'],
    ['Lom, Lom, Oppland, Norway', 'Farm, 1781 - 2019']]
};

// `saveOff`: Save off while the date and place are what the form opened with (FS's
// edit form, 2026-11-09); `stuck`: Save does nothing. `asFs`: as FS's place lists were on
// 2026-11-24 for a place typed in its standard form: no entry of the text as typed, and a
// place not chosen from the list saved as none
function factPage({ sources = ['TEST-S01'], birthSources = true, late = false, saveOff = false, stuck = false, savedAs = null, sameReason = false, asFs = false } = {}) {
  const page = attachPage('https://www.familysearch.org/en/tree/person/details/TEST-LAR',
    '<div id="vitals"><div data-testid="conclusionDisplay:BIRTH"><div data-testid="conclusion-body"><span data-testid="conclusion-date">1846</span> ' +
    '<span data-testid="conclusion-place">Norway</span></div><button data-testid="pencil-edit-button">Edit</button></div>' +
    '<div data-testid="highlight-CHRISTENING"><button data-testid="conclusion:add:button">Add Christening</button></div></div>' +
    '<button data-testid="add-alternate-name">Add</button><button data-testid="add-new-otherEvent-button">Add Event</button><div id="events"></div>', { clock: true });
  const { w } = page;
  const d = w.document;
  const saved = [], tagged = [], log = [];
  let n = 0;
  // FS wraps each field in a div of the field's name (seen on the Residence form, 2026-11-09)
  const combo = (name, value) => `<div name="${name}"><input name="${name}" data-testid="conclusionDetailOverlay:${name}" role="combobox" aria-controls="list-${++n}" value="${value || ''}"><ul id="list-${n}"></ul></div>`;
  const text = (name, value) => `<div name="${name}"><input name="${name}" data-testid="conclusionDetailOverlay:${name}" value="${value || ''}"></div>`;
  const display = (type, body) => {
    const el = d.createElement('div');
    el.setAttribute('data-testid', 'conclusionDisplay:' + type);
    el.innerHTML = `<div data-testid="conclusion-body">${body}</div><button data-testid="pencil-edit-button">Edit</button>`;
    el.querySelector('[data-testid="pencil-edit-button"]').addEventListener('click', () => openView(type, el));
    return el;
  };
  function dialog(html) {
    const box = d.createElement('div');
    box.setAttribute('role', 'dialog');
    box.innerHTML = `<div data-testid="conclusion-dialog">${html}</div>`;
    d.body.append(box);
    return box;
  }
  // The form; on Save `onSave(values)`
  function openForm(type, fieldsHtml, onSave, onCancel, direct = false) {
    const box = dialog((direct ? '<button aria-label="Close">×</button>' : '') + '<div data-testid="conclusionDetailOverlay:addEditConclusion">' + fieldsHtml +
      '<textarea name="justification" data-testid="conclusionDetailOverlay:reason"></textarea>' +
      '<button data-testid="add-edit:cancel-action">Cancel</button><button data-testid="conclusionDetailOverlay:submit:button">Save</button></div>');
    for (const input of box.querySelectorAll('[role="combobox"]')) {
      let old = input.value;
      const show = (typed, forms) => {
        const list = d.getElementById(input.getAttribute('aria-controls'));
        const own = !(asFs && input.name === 'place');
        // a date typed in FS's own form has no second entry (seen 2026-12-26)
        const entries = own ? [[typed], ...forms.filter(([t, kind]) => kind || t !== typed)] : forms;
        list.innerHTML = entries.map(([t, kind]) => `<li role="option"><span>${t}</span>${kind ? `<div>${kind}</div>` : ''}</li>`).join('');
        for (const [i, option] of [...list.querySelectorAll('[role="option"]')].entries()) {
          option.addEventListener('click', () => { input.value = entries[i][0]; input.dataset.chosen = 'yes'; list.innerHTML = ''; dirty(); });
        }
      };
      input.addEventListener('input', () => {
        delete input.dataset.chosen;
        const typed = input.value;
        if (late) {
          // The old value's places (a church in Lom) under the text as typed, at first
          show(typed, old ? (FACT_LISTS[old] || [['Lom stavkirke, Lom, Oppland, Norway', 'Place of Worship, 1158 - Present']]) : []);
          // `late` a number: FS's list for the typed text that much later (Infinity: never)
          if (late !== Infinity) w.setTimeout(() => show(typed, FACT_LISTS[typed] || []), late === true ? 100 : late);
        } else show(typed, FACT_LISTS[typed] || []);
        old = typed;
        dirty();
      });
    }
    const values = () => Object.fromEntries([...box.querySelectorAll('input[name], textarea[name], select[name]')].map((i) => [i.name, i.value]));
    const submit = box.querySelector('[data-testid="conclusionDetailOverlay:submit:button"]');
    const opened = JSON.stringify([values().date, values().place]);
    function dirty() { if (saveOff) submit.disabled = JSON.stringify([values().date, values().place]) === opened; }
    dirty();
    box.querySelector('[data-testid="add-edit:cancel-action"]').addEventListener('click', () => {
      log.push('cancel ' + type);
      if (direct) return;
      box.remove();
      if (onCancel) onCancel();
    });
    if (direct) box.querySelector('[aria-label="Close"]').addEventListener('click', () => { log.push('close ' + type); box.remove(); });
    let asked = false;
    submit.addEventListener('click', () => {
      if (stuck || submit.disabled) return;
      // `sameReason`: FS asks first, as for a reason the fact has already; Yes saves
      if (sameReason && !asked) {
        asked = true;
        const ask = d.createElement('div');
        ask.setAttribute('role', 'dialog');
        ask.innerHTML = '<div><p>Are you sure that you want to continue without explaining your changes?</p><div><button>No</button><button>Yes</button></div></div>';
        const [no, yes] = ask.querySelectorAll('button');
        no.addEventListener('click', () => { log.push('no'); ask.remove(); });
        yes.addEventListener('click', () => { log.push('yes'); ask.remove(); submit.click(); });
        d.body.append(ask);
        return;
      }
      // `savedAs`: FS saves another date than the form's (as it did one its list still had)
      const v = { ...values(), ...(savedAs ? { date: savedAs } : {}) };
      const place = box.querySelector('input[name="place"]');
      if (asFs && place && place.value && !place.dataset.chosen && place.defaultValue !== place.value) v.place = '';
      saved.push({ type, ...v });
      box.remove();
      onSave(v);
    });
  }
  function openView(type, el) {
    const box = dialog('<button aria-label="Close">×</button><button data-testid="ConclusionDialog:edit:button">Edit</button><button>Tag Sources</button>');
    box.querySelector('[aria-label="Close"]').addEventListener('click', () => { log.push('close ' + type); box.remove(); });
    box.querySelector('[data-testid="ConclusionDialog:edit:button"]').addEventListener('click', () => {
      box.remove();
      // an alternate name's form has the same fields as the add's (seen 2026-11-24)
      const template = el.querySelector('[data-testid="conclusion-name-template"]');
      if (template) {
        const [given, ...rest] = template.textContent.split(' ');
        return openForm(type, nameFields(given, rest.join(' ')), (v) => { template.textContent = v['nameTemplate.no.firstName'] + ' ' + v['nameTemplate.no.lastName']; openView(type, el); },
          () => openView(type, el));
      }
      // an occupation's form has its description too, its words before the date
      const body = el.querySelector('[data-testid="conclusion-body"]');
      const words = type === 'OCCUPATION' ? body.firstChild : null;
      openForm(type, (words ? text('description', words.textContent.trim()) : '') +
        combo('date', el.querySelector('[data-testid="conclusion-date"]').textContent) + combo('place', el.querySelector('[data-testid="conclusion-place"]').textContent),
        (v) => {
          if (words) words.textContent = v.description + ' ';
          el.querySelector('[data-testid="conclusion-date"]').textContent = v.date; el.querySelector('[data-testid="conclusion-place"]').textContent = v.place; openView(type, el);
        },
        () => openView(type, el));
    });
    [...box.querySelectorAll('button')].find((b) => b.textContent === 'Tag Sources').addEventListener('click', () => {
      const list = d.createElement('div');
      list.innerHTML = sources.map((id) => `<div role="button" name="${id}" aria-label="A source">A source</div>`).join('') +
        '<button data-testid="restore-source-cancel-button">Close</button>';
      d.body.append(list);
      list.querySelector('[data-testid="restore-source-cancel-button"]').addEventListener('click', () => list.remove());
      for (const item of list.querySelectorAll('[role="button"]')) {
        item.addEventListener('click', () => {
          list.innerHTML = '<button data-testid="source-view-tag-button">Tag To</button><button data-testid="source-view-close-button">Close</button>';
          list.querySelector('[data-testid="source-view-tag-button"]').addEventListener('click', () => { tagged.push({ type, source: item.getAttribute('name'), fact: el.textContent }); list.remove(); });
        });
      }
    });
  }
  const birth = d.querySelector('[data-testid="conclusionDisplay:BIRTH"]');
  birth.querySelector('[data-testid="pencil-edit-button"]').addEventListener('click', () => {
    if (birthSources) return openView('BIRTH', birth);
    openForm('BIRTH', combo('date', birth.querySelector('[data-testid="conclusion-date"]').textContent) + combo('place', birth.querySelector('[data-testid="conclusion-place"]').textContent),
      (v) => { birth.querySelector('[data-testid="conclusion-date"]').textContent = v.date; birth.querySelector('[data-testid="conclusion-place"]').textContent = v.place; },
      null, true);
  });
  d.querySelector('[data-testid="conclusion:add:button"]').addEventListener('click', () => {
    openForm('CHRISTENING', combo('date') + combo('place'), (v) => {
      const slot = d.querySelector('[data-testid="highlight-CHRISTENING"]');
      slot.replaceWith(display('CHRISTENING', `<span data-testid="conclusion-date">${v.date}</span> <span data-testid="conclusion-place">${v.place}</span>`));
    });
  });
  function nameFields(given = '', surname = '') {
    return '<select name="nameType"><option value="BIRTH">Birth Name</option><option value="AKA">Also Known As</option></select>' +
      '<select name="template"><option value="en">English</option><option value="no">Norwegian</option></select>' +
      `<input name="nameTemplate.no.firstName" data-testid="first-name" value="${given}"><input name="nameTemplate.no.lastName" data-testid="last-name" value="${surname}">`;
  }
  d.querySelector('[data-testid="add-alternate-name"]').addEventListener('click', () => {
    openForm('ALTERNATE_NAME', nameFields(),
    (v) => d.getElementById('events').append(display('ALTERNATE_NAME', '<span data-testid="conclusion-name-type">Also Known As</span>' +
      `<span data-testid="conclusion-name-template">${v['nameTemplate.no.firstName']} ${v['nameTemplate.no.lastName']}</span>`)));
  });
  d.querySelector('[data-testid="add-new-otherEvent-button"]').addEventListener('click', () => {
    const menu = d.createElement('div');
    menu.setAttribute('role', 'menu');
    const types = { Residence: 'RESIDENCE', Occupation: 'OCCUPATION', Immigration: 'IMMIGRATION', 'Custom Event': 'OTHER_EVENT' };
    menu.innerHTML = Object.keys(types).map((label) => `<div role="menuitem">${label}</div>`).join('');
    d.body.append(menu);
    for (const item of menu.children) {
      item.addEventListener('click', () => {
        menu.remove();
        const type = types[item.textContent];
        openForm(type, (type === 'OTHER_EVENT' ? text('title') : '') + text('description') + combo('date') + combo('place'), (v) =>
          d.getElementById('events').append(display(type, [v.title, v.description, v.date && `<span data-testid="conclusion-date">${v.date}</span>`,
            v.place && `<span data-testid="conclusion-place">${v.place}</span>`].filter(Boolean).join(' '))));
      });
    }
  });
  return { ...page, saved, tagged, log };
}

const CHRISTENING = { fact: 'Christening', action: 'add', type: 'CHRISTENING', value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } };
const REASON = 'From "Lars Halvorsen - Vågå - Birth", Digitalarkivet, Permanent ID pd99000000000001.';

test('addFact(): prepared, a missing christening is filled with FS\'s standard date and the place as typed (FS\'s standard one told), then cancelled: nothing saved', async () => {
  const { step, saved, log } = factPage();
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: false });
  assert.equal(answer.ok, true, answer.error);
  const place = answer.fields.find((f) => f.name === 'place');
  assert.equal(place.value, 'Vågå, Oppland, Norway');
  assert.equal(place.picked, '');  // the record's place kept, as the user prefers (report #11)
  assert.match(place.standard, /^Vågå, Oppland, Norway ?Municipality, 1781 - 2019$/);
  assert.equal(answer.fields.find((f) => f.name === 'date').value, '23 August 1846');
  assert.deepEqual(saved, []);
  assert.deepEqual(log, ['cancel CHRISTENING']);
});

test('addFact(): saved, the christening with its date, place and reason, and how FS shows it', async () => {
  const { step, saved } = factPage();
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(saved), [{ type: 'CHRISTENING', date: '23 August 1846', place: 'Vågå, Oppland, Norway', justification: REASON }]);
  assert.match(answer.shown, /^23 August 1846 Vågå, Oppland, Norway/);
});

test('addFact(): a birth changed through its view\'s Edit, the view closed after', async () => {
  const { step, saved, log, w } = factPage();
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(saved[0].type, 'BIRTH');
  assert.equal(saved[0].date, '23 August 1846');
  assert.equal(saved[0].place, 'Vågå, Oppland, Norway');
  assert.deepEqual(log, ['close BIRTH']);
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
});

test('addFact(): an add of a vital FS has with neither date nor place (an old import\'s "Deceased") fills that one in', async () => {
  const { step, saved, w } = factPage({ birthSources: false });
  const shown = w.document.querySelector('[data-testid="conclusionDisplay:BIRTH"]');
  shown.querySelector('[data-testid="conclusion-date"]').textContent = '';
  shown.querySelector('[data-testid="conclusion-place"]').textContent = '';
  const birth = { fact: 'Birth', action: 'add', type: 'BIRTH', value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual([saved[0].type, saved[0].date], ['BIRTH', '23 August 1846']);
  // one with a date is not written over by an add
  const page = factPage();
  const refused = await page.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /already has a birth/);
});

test('addFact(): an edit FS has already (Save stays off: an earlier run saved it) is cancelled and answered as unchanged', async () => {
  const { step, saved, log, w } = factPage({ saveOff: true });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '1846', place: 'Norway' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.unchanged, true);
  assert.deepEqual(saved, []);
  assert.deepEqual(log, ['cancel BIRTH', 'close BIRTH']);
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);  // no form left open
  // A real change turns Save on and is saved
  const changed = await step('addFact', { pid: 'TEST-LAR', addition: { ...birth, value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } }, reason: REASON, save: true });
  assert.equal(changed.ok, true, changed.error);
  assert.equal(changed.unchanged, undefined);
  assert.equal(saved[0].date, '23 August 1846');
});

test('addFact(): a form FS doesn\'t close after Save is cancelled, not left open, and the step fails', async () => {
  const { step, saved, log, w } = factPage({ stuck: true });
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(answer.ok, false);
  assert.equal(answer.error, 'FamilySearch did not save the christening.');
  assert.deepEqual(saved, []);
  assert.deepEqual(log, ['cancel CHRISTENING']);
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
});

test('addFact(): an alternate name (Also Known As, Norway\'s template) and an emigration as a custom event', async () => {
  const { step, saved } = factPage();
  const name = { fact: 'Name', action: 'name', type: 'ALTERNATE_NAME', value: { given: 'Lars', surname: 'Halvorsøn', nameType: 'AKA' } };
  assert.equal((await step('addFact', { pid: 'TEST-LAR', addition: name, reason: REASON, save: true })).ok, true);
  assert.deepEqual(plain(saved[0]), { type: 'ALTERNATE_NAME', nameType: 'AKA', template: 'no', 'nameTemplate.no.firstName': 'Lars', 'nameTemplate.no.lastName': 'Halvorsøn', justification: REASON });
  const emigration = { fact: 'Emigration', action: 'add', type: 'OTHER_EVENT', title: 'Emigration', value: { date: '1846', place: 'Vågå, Oppland, Norway', description: 'Destination: Minnesota' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: emigration, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(saved[1]), { type: 'OTHER_EVENT', title: 'Emigration', description: 'Destination: Minnesota', date: '1846', place: 'Vågå, Oppland, Norway', justification: REASON });
});

test('addFact(): a farm\'s place stays as typed unless FS has that farm in that municipality', async () => {
  const { step, saved } = factPage();
  const residence = (place) => ({ fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1846', place, description: 'Bakken' } });
  const unknown = await step('addFact', { pid: 'TEST-LAR', addition: residence('Bakken nedre, Vågå, Oppland, Norway'), reason: REASON, save: false });
  assert.deepEqual(plain(unknown.fields.find((f) => f.name === 'place')), { name: 'place', value: 'Bakken nedre, Vågå, Oppland, Norway', picked: '', standard: '' });
  const known = await step('addFact', { pid: 'TEST-LAR', addition: residence('Bakken, Vågå, Oppland, Norway'), reason: REASON, save: true });
  assert.equal(known.ok, true, known.error);
  assert.equal(saved[0].place, 'Bakken, Vågå, Oppland, Norway');
  assert.match(known.fields.find((f) => f.name === 'place').standard, /Farm, 1781 - 2019/, 'the farm in Vågå, not Bakkom in Gausdal');
});

test('addFact(): a place below a municipality is never taken for the municipality (or a farm elsewhere) of its first word', async () => {
  const { step } = factPage();
  const residence = { fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1840', place: 'Lom, byens grund, Vågå, Oppland, Norway', description: 'Lom, byens grund' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: residence, reason: REASON, save: false });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.fields.find((f) => f.name === 'place')), { name: 'place', value: 'Lom, byens grund, Vågå, Oppland, Norway', picked: '', standard: '' });
});

test('addFact(): a residence, its fields inside divs of the same name, as FS has them', async () => {
  const { step, saved } = factPage();
  const residence = { fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1846', place: 'Vågå, Oppland, Norway', description: 'Nordgard' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: residence, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(saved[0]), { type: 'RESIDENCE', description: 'Nordgard', date: '1846', place: 'Vågå, Oppland, Norway', justification: REASON });
});

test('addFact(): an edit of a residence opens the one of its year, not the first (whose reason may name the year)', async () => {
  const { step, saved, w } = factPage();
  const residence = (date, place) => ({ fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date, place } });
  await step('addFact', { pid: 'TEST-LAR', addition: residence('1846', 'Vågå, Oppland, Norway'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: residence('1865', 'Lom, Oppland, Norway'), reason: REASON, save: true });
  const [first, second] = w.document.querySelectorAll('[data-testid="conclusionDisplay:RESIDENCE"]');
  first.querySelector('[data-testid="conclusion-body"]').append(' From "… - Marriage, 21 November 1865"');
  const edit = { fact: 'Residence', action: 'edit', type: 'RESIDENCE', match: ['1865'], value: { date: '1865', place: 'Skjåk, Oppland, Norway' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: edit, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(saved[2].place, 'Skjåk, Oppland, Norway');
  assert.equal(second.querySelector('[data-testid="conclusion-place"]').textContent, 'Skjåk, Oppland, Norway');
  assert.equal(first.querySelector('[data-testid="conclusion-place"]').textContent, 'Vågå, Oppland, Norway');
});

test('addFact(): a place typed in FS\'s standard form is chosen from FS\'s list, which has no entry of its own for it (bug: a birth and a residence saved without their place)', async () => {
  const { step, saved, w } = factPage({ asFs: true });
  const residence = { fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1874', place: 'Vågå, Oppland, Norway', description: 'Vaage' } };
  const added = await step('addFact', { pid: 'TEST-LAR', addition: residence, reason: REASON, save: true });
  assert.equal(added.ok, true, added.error);
  assert.equal(saved[0].place, 'Vågå, Oppland, Norway');
  assert.equal(saved[0].description, 'Vaage');
  // An edit of the birth's place
  const edit = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '1846', place: 'Vågå, Oppland, Norway' } };
  const changed = await step('addFact', { pid: 'TEST-LAR', addition: edit, reason: REASON, save: true });
  assert.equal(changed.ok, true, changed.error);
  assert.equal(saved[1].place, 'Vågå, Oppland, Norway');
  assert.equal(w.document.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="conclusion-place"]').textContent, 'Vågå, Oppland, Norway');
});

test('addFact(): a fact FS saved without its place is an error, not done', async () => {
  const { step, saved } = factPage({ asFs: true });
  // FS lists neither the text as typed nor a place of that name: only typed in, saved as none
  const residence = { fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1874', place: 'Lom, Oppland, Norway', description: 'Lom' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: residence, reason: REASON, save: true });
  assert.equal(saved.length, 1);
  assert.equal(answer.ok, false);
  assert.equal(answer.error, 'FamilySearch saved the residence without its place (Lom, Oppland, Norway). Add the place by hand.');
});

test('addFact(): a vital FS has already is not added a second time; only on the person\'s page', async () => {
  const { step, saved } = factPage();
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: { ...CHRISTENING, type: 'BIRTH' }, reason: REASON, save: true });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /already has a birth/);
  assert.deepEqual(saved, []);
  const other = await step('addFact', { pid: 'TEST-HAL', addition: CHRISTENING, reason: REASON, save: true });
  assert.match(other.error, /sign in/);
});

test('tagFact(): the source tagged to the fact from its view, by the source\'s ID', async () => {
  const { step, tagged, w } = factPage();
  await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  const answer = await step('tagFact', { pid: 'TEST-LAR', type: 'CHRISTENING', match: ['23 August 1846'], sourceId: 'TEST-S01' });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(tagged.map((t) => [t.type, t.source])), [['CHRISTENING', 'TEST-S01']]);
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
  const missing = await step('tagFact', { pid: 'TEST-LAR', type: 'CHRISTENING', sourceId: 'TEST-S09' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /not among the person's sources/);
});

test('tagFact(): of several residences, the one of the year; none told apart: not tagged, an error, nothing left open', async () => {
  const { step, tagged, w } = factPage();
  // FS's display without the description (the farm): only the year tells them apart
  const residence = (date, place) => ({ fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date, place } });
  await step('addFact', { pid: 'TEST-LAR', addition: residence('1846', 'Vågå, Oppland, Norway'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: residence('1865', 'Lom, Oppland, Norway'), reason: REASON, save: true });
  const answer = await step('tagFact', { pid: 'TEST-LAR', type: 'RESIDENCE', match: ['Bakken nedre', '1846'], sourceId: 'TEST-S01' });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(tagged.map((t) => t.fact)), ['1846 Vågå, Oppland, NorwayEdit']);  // not the last, 1865's
  await step('addFact', { pid: 'TEST-LAR', addition: residence('1846', 'Lom, Oppland, Norway'), reason: REASON, save: true });
  const unclear = await step('tagFact', { pid: 'TEST-LAR', type: 'RESIDENCE', match: ['Bakken nedre', '1846'], sourceId: 'TEST-S01' });
  assert.equal(unclear.ok, false);
  assert.equal(unclear.error, 'FamilySearch has more than one residence and none is clearly this one; tag the source to it by hand.');
  assert.equal(tagged.length, 1);
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
  // The only one of its type is the one, whatever its text
  await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal((await step('tagFact', { pid: 'TEST-LAR', type: 'CHRISTENING', match: ['Bakken nedre', '1846'], sourceId: 'TEST-S01' })).ok, true);
  assert.equal(tagged[1].type, 'CHRISTENING');
});

test('The listener answers only its own steps, not what every object has', () => {
  const { takes } = factPage();
  assert.equal(takes({ linker: 'addFact', args: {} }), true);
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(takes({ linker: name, args: {} }), false, name);
  assert.equal(takes({ linker: ['addFact'] }), false);
  assert.equal(takes(null), false);
});

test('tagFact(): an alternate name is found by the name itself, not by words another name has too', async () => {
  const { step, tagged } = factPage();
  const name = (given, surname) => ({ fact: 'Name', action: 'name', type: 'ALTERNATE_NAME', value: { given, surname, nameType: 'AKA' } });
  await step('addFact', { pid: 'TEST-LAR', addition: name('Lars Halvorsen', 'Bakken'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: name('Lars', 'Halvorsen'), reason: REASON, save: true });
  const answer = await step('tagFact', { pid: 'TEST-LAR', type: 'ALTERNATE_NAME', match: ['Lars', 'Halvorsen'], sourceId: 'TEST-S01' });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(tagged.map((t) => t.fact)), ['Also Known AsLars HalvorsenEdit']);
});

test('addFact(): an update of the facts a record gave: the alternate name changed, a residence\'s reason alone, each found by the record\'s ID in its reason', async () => {
  const { step, saved, tagged, w } = factPage();
  const name = (given, surname) => ({ fact: 'Name', action: 'name', type: 'ALTERNATE_NAME', value: { given, surname, nameType: 'AKA' } });
  const home = { fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: '1846', place: 'Vågå, Oppland, Norway', description: 'Nordgard' } };
  await step('addFact', { pid: 'TEST-LAR', addition: name('Lars', 'Halvorsen'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: name('Lars', 'Bakken'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: home, reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: { ...home, value: { ...home.value, description: 'Sørgard' } }, reason: REASON, save: true });
  // FS shows each fact's reason: the second name and residence are this record's
  const [, ourName] = w.document.querySelectorAll('[data-testid="conclusionDisplay:ALTERNATE_NAME"]');
  const [other, ourHome] = w.document.querySelectorAll('[data-testid="conclusionDisplay:RESIDENCE"]');
  ourName.querySelector('[data-testid="conclusion-body"]').append(' Reason:' + REASON);
  ourHome.querySelector('[data-testid="conclusion-body"]').append(' Reason:' + REASON);
  other.querySelector('[data-testid="conclusion-body"]').append(' Reason:From "Another", Digitalarkivet, Permanent ID pd99000000000002.');
  const NEW = REASON.replace('Birth"', 'Birth, 23 August 1846"');
  const rename = { fact: 'Name', action: 'edit', type: 'ALTERNATE_NAME', refresh: true, match: ['Lars Bakken', 'pd99000000000001'], value: { given: 'Lars', surname: 'Bakken nedre', nameType: 'AKA' } };
  const renamed = await step('addFact', { pid: 'TEST-LAR', addition: rename, reason: NEW, save: true });
  assert.equal(renamed.ok, true, renamed.error);
  assert.deepEqual(plain(saved[4]), { type: 'ALTERNATE_NAME', nameType: 'AKA', template: 'no', 'nameTemplate.no.firstName': 'Lars', 'nameTemplate.no.lastName': 'Bakken nedre', justification: NEW });
  assert.equal(ourName.querySelector('[data-testid="conclusion-name-template"]').textContent, 'Lars Bakken nedre');
  // the same values: only the reason written (the value given is not typed in)
  const reasonOnly = { ...home, action: 'edit', refresh: true, reasonOnly: true, match: ['1846', 'pd99000000000001'], value: { date: '1850', place: 'Lom, Oppland, Norway', description: 'Changed' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: reasonOnly, reason: NEW, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(saved[5]), { type: 'RESIDENCE', date: '1846', place: 'Vågå, Oppland, Norway', justification: NEW });
  // tagged: the renamed name by its name with the record's ID
  const tag = await step('tagFact', { pid: 'TEST-LAR', type: 'ALTERNATE_NAME', match: ['Lars', 'Bakken nedre', 'pd99000000000001'], sourceId: 'TEST-S01' });
  assert.equal(tag.ok, true, tag.error);
  assert.match(tagged[0].fact, /Lars Bakken nedre/);
});

test('addFact(), tagFact(): of two occupations of the year in the same words, the record\'s by its ID in the reason, not the first', async () => {
  const { step, saved, tagged, w } = factPage();
  const job = (description, place) => ({ fact: 'Occupation', action: 'add', type: 'OCCUPATION', value: { date: '1865', place, description } });
  // the user's own, without a place, first; the record's after it
  await step('addFact', { pid: 'TEST-LAR', addition: job('Snedker [carpenter]', ''), reason: 'Mine', save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: job('Snedker', 'Vågå, Oppland, Norway'), reason: REASON, save: true });
  const [mine, ours] = w.document.querySelectorAll('[data-testid="conclusionDisplay:OCCUPATION"]');
  mine.querySelector('[data-testid="conclusion-body"]').append(' Reason:From "Another", Digitalarkivet, Permanent ID pd99000000000002.');
  ours.querySelector('[data-testid="conclusion-body"]').append(' Reason:' + REASON);
  // tagged: the record's, by its ID; without the ID neither is clearly it
  const tag = await step('tagFact', { pid: 'TEST-LAR', type: 'OCCUPATION', match: ['Snedker', '1865', 'pd99000000000001'], sourceId: 'TEST-S01' });
  assert.equal(tag.ok, true, tag.error);
  assert.match(tagged[0].fact, /Vågå/);
  const unclear = await step('tagFact', { pid: 'TEST-LAR', type: 'OCCUPATION', match: ['Snedker', '1865'], sourceId: 'TEST-S01' });
  assert.equal(unclear.ok, false);
  assert.equal(tagged.length, 1);
  // changed: the place checked on the record's, not on the user's without one
  const NEW = REASON.replace('Birth"', 'Birth, 23 August 1846"');
  const edit = { ...job('Snedker', 'Lom, Oppland, Norway'), action: 'edit', refresh: true, match: ['1865', 'pd99000000000001'] };
  const changed = await step('addFact', { pid: 'TEST-LAR', addition: edit, reason: NEW, save: true });
  assert.equal(changed.ok, true, changed.error);
  assert.equal(saved.at(-1).place, 'Lom, Oppland, Norway');
  assert.equal(ours.querySelector('[data-testid="conclusion-place"]').textContent, 'Lom, Oppland, Norway');
  assert.equal(mine.querySelector('[data-testid="conclusion-place"]'), null);
});

test('addFact(), tagFact(): of two occupations of the year with the record\'s ID, the one at the place told (bug: "FamilySearch did not show the occupation to change in time")', async () => {
  const { step, saved, tagged, w } = factPage();
  const job = (place) => ({ fact: 'Occupation', action: 'add', type: 'OCCUPATION', value: { date: '1865', place, description: 'Snedker' } });
  // an earlier run's twice: in the same words and year, both with the record's ID
  await step('addFact', { pid: 'TEST-LAR', addition: job('Bakken, Vågå, Oppland, Norway'), reason: REASON, save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: job('Vågå, Oppland, Norway'), reason: REASON, save: true });
  const [other, ours] = w.document.querySelectorAll('[data-testid="conclusionDisplay:OCCUPATION"]');
  for (const el of [other, ours]) el.querySelector('[data-testid="conclusion-body"]').append(' Reason:' + REASON);
  // the reason updated on the one at the place told; without it neither is clearly it
  const NEW = REASON.replace('Birth"', 'Birth, 23 August 1846"');
  const edit = { ...job('Vågå, Oppland, Norway'), action: 'edit', refresh: true, reasonOnly: true, match: ['1865', 'pd99000000000001'] };
  const changed = await step('addFact', { pid: 'TEST-LAR', addition: { ...edit, matchPlace: 'Vågå, Oppland, Norway' }, reason: NEW, save: true });
  assert.equal(changed.ok, true, changed.error);
  // the form opened was the one at the place told (the reason alone: its fields as FS has them)
  assert.deepEqual([saved.at(-1).place, saved.at(-1).justification], ['Vågå, Oppland, Norway', NEW]);
  // without the place, neither is clearly the one to change
  const lost = await step('addFact', { pid: 'TEST-LAR', addition: edit, reason: NEW, save: true });
  assert.equal(lost.ok, false);
  const tag = await step('tagFact', { pid: 'TEST-LAR', type: 'OCCUPATION', match: ['Snedker', '1865', 'pd99000000000001'], place: 'Vågå, Oppland, Norway', sourceId: 'TEST-S01' });
  assert.equal(tag.ok, true, tag.error);
  assert.equal(tagged[0].fact, ours.textContent.replace(/\s+/g, ' ').trim());
  const unclear = await step('tagFact', { pid: 'TEST-LAR', type: 'OCCUPATION', match: ['Snedker', '1865', 'pd99000000000001'], sourceId: 'TEST-S01' });
  assert.equal(unclear.ok, false);
});

test('addFact(): the user\'s occupation of the year in the same words, by its words, changed to the record\'s', async () => {
  const { step, saved, w } = factPage();
  const job = (description, date, place = '') => ({ fact: 'Occupation', action: 'add', type: 'OCCUPATION', value: { date, place, description } });
  await step('addFact', { pid: 'TEST-LAR', addition: job('Murer', '1865', 'Lom, Oppland, Norway'), reason: 'Mine', save: true });
  await step('addFact', { pid: 'TEST-LAR', addition: job('Snedker [carpenter]', '1865', 'Vågå, Oppland, Norway'), reason: 'Mine', save: true });
  const [murer, snedker] = w.document.querySelectorAll('[data-testid="conclusionDisplay:OCCUPATION"]');
  const edit = { ...job('Snedker [joiner]', '1865', 'Vågå, Oppland, Norway'), action: 'edit', match: ['Snedker [carpenter]', '1865'] };
  const changed = await step('addFact', { pid: 'TEST-LAR', addition: edit, reason: REASON, save: true });
  assert.equal(changed.ok, true, changed.error);
  assert.equal(saved.at(-1).description, 'Snedker [joiner]');
  assert.match(snedker.textContent, /Snedker \[joiner\].*Vågå/);
  assert.doesNotMatch(murer.textContent, /Snedker/);
});

test('addFact(): a fact without sources, whose pencil opens the form itself, is changed and cancelled', async () => {
  const { step, saved, log, w } = factPage({ birthSources: false });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } };
  const checked = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: false });
  assert.equal(checked.ok, true, checked.error);
  assert.deepEqual(saved, []);
  assert.deepEqual(log, ['cancel BIRTH', 'close BIRTH'], 'Cancel leaves this form open: closed with its Close');
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(saved[0].date, '23 August 1846');
  assert.equal(w.document.querySelector('[data-testid="conclusion-dialog"]'), null);
});

test('addFact(): a form that doesn\'t open is closed again, so the next fact can open its own', async () => {
  const { step, log, w } = factPage();
  const d = w.document;
  // A view whose Edit button never comes (FS changed it, or it is slow)
  const pencil = d.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="pencil-edit-button"]');
  const bare = pencil.cloneNode(true);
  pencil.replaceWith(bare);
  bare.addEventListener('click', () => {
    const box = d.createElement('div');
    box.innerHTML = '<div data-testid="conclusion-dialog"><button aria-label="Close">×</button></div>';
    d.body.append(box);
    box.querySelector('[aria-label="Close"]').addEventListener('click', () => { log.push('close BIRTH'); box.remove(); });
  });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, false);
  // FS was slow, and nothing was saved: linker.js may try it again
  assert.equal(answer.timeout, true);
  assert.equal(answer.unsaved, true);
  assert.equal(answer.waits.at(-1).ranOut, true);  // the wait that ran out, for the report
  assert.deepEqual(log, ['close BIRTH']);
  const next = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: false });
  assert.equal(next.ok, true, next.error);
});

test('addFact(): a form FS doesn\'t close after Save is not answered as unsaved: trying again could add it twice', async () => {
  const { step } = factPage({ stuck: true });
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(answer.ok, false);
  assert.equal(answer.unsaved, undefined);
});

test('addFact(): a date in FS\'s own form, listed only as typed, is chosen without waiting for another entry (report: a long pause after each date)', async () => {
  for (const date of ['23 August 1846', 'August 1846', '1846']) {
    const { step, saved } = factPage();
    const addition = { ...CHRISTENING, value: { ...CHRISTENING.value, date } };
    const answer = await step('addFact', { pid: 'TEST-LAR', addition, reason: REASON, save: true });
    assert.equal(answer.ok, true, answer.error);
    assert.equal(saved[0].date, date);
    assert.equal((answer.waits || []).some((x) => x.what === 'the date'), false, date);
  }
});

// The time on the page's clock from the place typed to an entry of its list clicked.
// `covered`: a covered window's timers, slowed by the browser to one a second
async function placeTime({ covered = false, ...options } = {}) {
  const page = factPage(options);
  const { w } = page;
  if (covered) {
    const timer = w.setTimeout;
    w.setTimeout = (f, ms, ...args) => timer.call(w, f, Math.max(1000, ms || 0), ...args);
  }
  let typed = 0, ms = null;
  w.document.addEventListener('input', (e) => { if (e.target.name === 'place') typed = w.Date.now(); }, true);
  w.document.addEventListener('click', (e) => { if (typed && ms === null && e.target.closest('[role="option"]')) ms = w.Date.now() - typed; }, true);
  const answer = await page.step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(page.saved[0].place, CHRISTENING.value.place);
  assert.notEqual(ms, null, 'an entry was chosen');
  return ms;
}

test('addFact(): a place in an empty field is chosen as soon as FS\'s list holds still (report: a pause at the place)', async () => {
  for (const asFs of [false, true]) {
    const ms = await placeTime({ asFs });
    assert.ok(ms < 1000, ms + ' ms, asFs ' + asFs);
  }
});

test('addFact(): with the FS window covered, its timers one a second, a place takes a few seconds, not one for each look at the list', async () => {
  const ms = await placeTime({ covered: true, asFs: true });
  assert.ok(ms <= 4000, ms + ' ms');
});

test('editSource(): a date chosen from FS\'s list is not typed again, which would undo the choice', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  editDialog(page, { title: TITLE, citation: 'c; database, National Archives of Norway, Digitalarkivet' }, true);
  const typed = [];
  page.w.document.addEventListener('input', (e) => { if (e.target.dataset.testid === 'source-date-field') typed.push(e.target.value); }, true);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', title: TITLE, sameRecord: [], stamp: 'Arkivet2FS 1.9.1, 26 December 2026', reason: 'x',
    source: { title: TITLE, date: '14 January 1828', url: '', citation: 'c; database, National Archives of Norway, Digitalarkivet', notes: '' } });
  assert.deepEqual(typed, ['14 January 1828'], JSON.stringify(plain(answer)));
});

test('addFact(): a form FS takes 30 s to open is waited for, not given up; the slow wait is named in the answer', async () => {
  const { step, log, w } = factPage();
  const d = w.document;
  // The pencil answers 30 s after its click
  const pencil = d.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="pencil-edit-button"]');
  let held = false;
  pencil.addEventListener('click', (event) => {
    if (held) return;
    held = true;
    event.stopImmediatePropagation();
    w.setTimeout(() => pencil.click(), 30000);
  }, true);
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846' } };
  const answer = await step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: false });
  assert.equal(answer.ok, true, answer.error);
  const slow = answer.waits.find((x) => x.what === 'the birth to change');
  assert.ok(slow.ms >= 30000 && slow.ms < 45000);
  assert.equal(slow.ranOut, undefined);
  assert.ok(!log.some((l) => /^save/i.test(l)));
});

test('tagFact(): a view without Tag Sources is closed, and the facts after it are added and tagged', async () => {
  const { step, tagged, w } = factPage();
  const d = w.document;
  // The birth's view comes without Tag Sources (FS slow, its tab not drawn)
  const pencil = d.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="pencil-edit-button"]');
  const bare = pencil.cloneNode(true);
  pencil.replaceWith(bare);
  bare.addEventListener('click', () => {
    const box = d.createElement('div');
    box.innerHTML = '<div data-testid="conclusion-dialog"><button aria-label="Close">×</button></div>';
    d.body.append(box);
    box.querySelector('[aria-label="Close"]').addEventListener('click', () => box.remove());
  });
  const answer = await step('tagFact', { pid: 'TEST-LAR', type: 'BIRTH', match: ['1846'], sourceId: 'TEST-S01' });
  assert.equal(answer.ok, false);
  assert.equal(answer.timeout, true);
  assert.equal(d.querySelector('[data-testid="conclusion-dialog"]'), null);
  const added = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(added.ok, true, added.error);
  assert.equal((await step('tagFact', { pid: 'TEST-LAR', type: 'CHRISTENING', match: ['1846'], sourceId: 'TEST-S01' })).ok, true);
  assert.deepEqual(plain(tagged.map((t) => t.type)), ['CHRISTENING']);
});

test('addFact(), tagFact(): a fact\'s view left open is closed first, not waited for until the step fails', async () => {
  const { step, tagged, w } = factPage();
  const d = w.document;
  d.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="pencil-edit-button"]').click();
  assert.ok(d.querySelector('[data-testid="conclusion-dialog"]'));
  const added = await step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: true });
  assert.equal(added.ok, true, added.error);
  d.querySelector('[data-testid="conclusionDisplay:BIRTH"] [data-testid="pencil-edit-button"]').click();
  const answer = await step('tagFact', { pid: 'TEST-LAR', type: 'CHRISTENING', match: ['1846'], sourceId: 'TEST-S01' });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(tagged.map((t) => t.type)), ['CHRISTENING']);
});

test('addFact(): a date is picked only from FS\'s list for that date, not the old date\'s list still shown', async () => {
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1847' } };
  // FS's list for the new date comes after the list has held still for a while
  const slow = factPage({ late: 3000 });
  const answer = await slow.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(slow.saved[0].date, '23 August 1847');
  assert.match(answer.shown, /23 August 1847/);
  // No list for the new date at all: the date as typed, never the old one
  const none = factPage({ late: Infinity });
  const typed = await none.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(typed.ok, true, typed.error);
  assert.equal(none.saved[0].date, '23 August 1847');
});

test('addFact(): FS\'s question whether to save without explaining the changes is answered Yes', async () => {
  const page = factPage({ sameReason: true });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846' } };
  const answer = await page.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(page.saved[0].date, '23 August 1846');
  assert.ok(page.log.includes('yes') && !page.log.includes('no'));
  assert.equal(page.w.document.querySelector('[role="dialog"]'), null);
});

test('addFact(): a change FS saved with another year is an error, not reported as done', async () => {
  const page = factPage({ savedAs: '1846' });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1847' } };
  const answer = await page.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: true });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /^FamilySearch saved the birth as ".*1846.*", not 23 August 1847\. Change it by hand\.$/);
  assert.ok(!answer.unsaved);
});

test('addFact(): FS\'s standard place is read from its list for the typed text, not the list still shown for the old value', async () => {
  const changed = factPage({ late: true });
  const birth = { fact: 'Birth', action: 'edit', type: 'BIRTH', value: { date: '23 August 1846', place: 'Vågå, Oppland, Norway' } };
  const edit = await changed.step('addFact', { pid: 'TEST-LAR', addition: birth, reason: REASON, save: false });
  assert.equal(edit.ok, true, edit.error);
  assert.match(edit.fields.find((f) => f.name === 'place').standard, /Municipality, 1781 - 2019/);
  // An empty field: at first only the text as typed
  const added = await factPage({ late: true }).step('addFact', { pid: 'TEST-LAR', addition: CHRISTENING, reason: REASON, save: false });
  assert.match(added.fields.find((f) => f.name === 'place').standard, /Municipality, 1781 - 2019/);
});

// A marriage's couple relationship (FS's testids seen 2026-11-23): the couple's card on
// a spouse's page opens the relationship's dialog, its sources and Add Source, whose
// "Attach From Source Box" links to the SourceBox in the couple's context
const couplePerson = (pid, name) => `<div data-testid="person"><span data-testid="fullName">${name}</span><span data-testid="pid">${pid}</span></div>`;

function couplePage({ card = true, sources = ['TEST-S02'], href = '/en/tree/sources/sourceBox?entityId=TEST-C01&entityType=couple', spouse = 'TEST-KJE' } = {}) {
  const page = attachPage('https://www.familysearch.org/en/tree/person/details/TEST-LAR',
    '<section data-testid="section-card-family">' +
    (card ? `<div data-testid="family-TEST-LAR_${spouse}"><div data-testid="couple-persons"><a href="/tree/person/details/TEST-LAR">Lars Halvorsen</a>` +
      `<a href="/tree/person/details/${spouse}">Kjersti Olsdatter</a></div>` +
      '<button data-testid="couple-relationship-view-button">View Relationship</button></div>' : '') +
    '<div data-testid="family-TEST-HAL_TEST-AST"><div data-testid="couple-persons">Halvor Larsen, Astri Larsdatter</div></div></section>');
  const { w } = page;
  const d = w.document;
  const did = { deleted: false, menu: false, closed: false };
  const view = d.querySelector('[data-testid="couple-relationship-view-button"]');
  if (view) view.addEventListener('click', () => {
    const dialog = d.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.innerHTML = '<button aria-label="Close">×</button>' +
      `<div data-testid="person1-COUPLE-relationship">Lars Halvorsen TEST-LAR</div><div data-testid="person2-COUPLE-relationship">Kjersti Olsdatter ${spouse}</div>` +
      '<div data-testid="conclusionDisplay:MARRIAGE">Marriage 20 October 1870</div>' +
      sources.map((id) => `<button data-testid="source-button_view-${id}">View</button>`).join('') +
      '<button data-testid="source-list.add-button">Add Source</button>' +
      '<button data-testid="delete-couple-relationship-button">Delete Relationship</button>';
    d.body.append(dialog);
    dialog.querySelector('[data-testid="delete-couple-relationship-button"]').addEventListener('click', () => { did.deleted = true; });
    dialog.querySelector('[aria-label="Close"]').addEventListener('click', () => { did.closed = true; dialog.remove(); });
    dialog.querySelector('[data-testid="source-list.add-button"]').addEventListener('click', () => {
      did.menu = true;
      const menu = d.createElement('div');
      menu.setAttribute('role', 'menu');
      menu.innerHTML = `<a role="menuitem" href="${href}"><span data-testid="source-list.add-sourcebox-source-link">Attach From Source Box</span></a>`;
      dialog.append(menu);
    });
  });
  return { ...page, did };
}

test('coupleId(): the couple relationship\'s ID from its Add Source link, and its sources; the dialog closed, nothing else clicked', async () => {
  const { w, step, did } = couplePage();
  const answer = await step('coupleId', { pid: 'TEST-LAR', spouse: 'TEST-KJE' });
  assert.equal(answer.ok, true);
  assert.equal(answer.coupleId, 'TEST-C01');
  assert.deepEqual(plain(answer.sources), ['TEST-S02']);
  assert.equal(did.menu, true);
  assert.equal(did.closed, true);
  assert.equal(did.deleted, false);
  assert.equal(w.document.querySelector('[role="dialog"]'), null);
});

test('coupleId(): two who are no couple on FS give none', async () => {
  const { step, did } = couplePage({ card: false });
  const answer = await step('coupleId', { pid: 'TEST-LAR', spouse: 'TEST-KJE' });
  assert.deepEqual([answer.ok, answer.coupleId], [true, null]);
  assert.equal(did.menu, false);
});

test('coupleId(): a link without the couple\'s context is no ID; only on the spouse\'s page', async () => {
  let { step, did } = couplePage({ href: '/en/tree/sources/sourceBox' });
  let answer = await step('coupleId', { pid: 'TEST-LAR', spouse: 'TEST-KJE' });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /gave no couple relationship ID/);
  assert.equal(did.closed, true);  // closed all the same
  ({ step } = couplePage());
  answer = await step('coupleId', { pid: 'TEST-KJE', spouse: 'TEST-LAR' });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /did not open the tree person TEST-KJE/);
});

// The couple's marriages (FS's testids seen 2026-11-23): in the couple's dialog, each
// `conclusionDisplay:MARRIAGE` with its pencil, which opens the form in the same dialog
// (the event type, date, place, reason, the sources with Tag Sources, Delete Event,
// Cancel back to the couple, Save); Add Event an empty marriage's form. `marriages`:
// [{date, place, sources: [title]}]; `saveOff`: FS keeps Save off for an unchanged form
function coupleFacts({ marriages = [{ date: '11 Nov 1849', place: 'Halden, Ostfold, Norway', sources: [] }], couple = ['TEST-S07'] } = {}) {
  const page = attachPage('https://www.familysearch.org/en/tree/person/details/TEST-LAR',
    '<div data-testid="family-TEST-LAR_TEST-KJE"><div data-testid="couple-persons"><a href="/tree/person/details/TEST-LAR">Lars Halvorsen</a>' +
    '<a href="/tree/person/details/TEST-KJE">Kjersti Olsdatter</a></div><button data-testid="couple-relationship-view-button">View Relationship</button></div>', { clock: true });
  const { w } = page;
  const d = w.document;
  const did = { deleted: 0, saved: [], tagged: [], closed: false };
  let box = null;
  const view = () => {
    box.innerHTML = '<button aria-label="Close">×</button><div data-testid="person1-COUPLE-relationship">Lars Halvorsen TEST-LAR</div>' +
      '<div data-testid="person2-COUPLE-relationship">Kjersti Olsdatter TEST-KJE</div>' +
      marriages.map((m) => `<div data-testid="conclusionDisplay:MARRIAGE"><strong>Marriage</strong><div data-testid="conclusion-body"><span data-testid="conclusion-date">${m.date}</span>` +
        `<span data-testid="conclusion-place">${m.place}</span></div><button data-testid="pencil-edit-button">Edit</button></div>`).join('') +
      '<button data-testid="add-new-coupleEvent-button">Add Event</button><button data-testid="delete-couple-relationship-button">Delete</button>';
    box.querySelector('[aria-label="Close"]').addEventListener('click', () => { did.closed = true; box.remove(); box = null; });
    box.querySelector('[data-testid="delete-couple-relationship-button"]').addEventListener('click', () => did.deleted++);
    box.querySelectorAll('[data-testid="pencil-edit-button"]').forEach((b, i) => b.addEventListener('click', () => form(marriages[i])));
    box.querySelector('[data-testid="add-new-coupleEvent-button"]').addEventListener('click', () => form(null));
  };
  function form(m) {
    box.innerHTML = '<button aria-label="Close">×</button><div data-testid="conclusionDetailOverlay:addEditConclusion">' +
      '<select name="coupleEventType"><option value="ANNULMENT">Annulment</option><option value="MARRIAGE" selected>Marriage</option></select>' +
      `<input name="date" data-testid="conclusionDetailOverlay:date" value="${m ? m.date : ''}"><input name="place" data-testid="conclusionDetailOverlay:place" value="${m ? m.place : ''}">` +
      '<textarea name="justification" data-testid="conclusionDetailOverlay:reason"></textarea>' +
      `<div data-testid="conclusionDetailOverlay:sources-wrapper">Sources (${m ? m.sources.length : 0})` +
      (m ? m.sources.map((t) => `<div data-testid="source-heading-section">${t}</div>`).join('') : '') + (m ? '<button>Tag Sources</button>' : '') + '</div>' +
      '<button data-testid="conclusionDetailOverlay:delete:button">Delete Event</button>' +
      '<button data-testid="add-edit:cancel-action">Cancel</button><button data-testid="conclusionDetailOverlay:submit:button">Save</button></div>';
    const value = (name) => box.querySelector('[name="' + name + '"]').value;
    const submit = box.querySelector('[data-testid="conclusionDetailOverlay:submit:button"]');
    const opened = JSON.stringify([value('date'), value('place')]);
    let tags = 0;
    const dirty = () => { submit.disabled = !tags && JSON.stringify([value('date'), value('place')]) === opened; };
    box.querySelectorAll('input').forEach((i) => i.addEventListener('input', dirty));
    dirty();
    box.querySelector('[data-testid="conclusionDetailOverlay:delete:button"]').addEventListener('click', () => did.deleted++);
    box.querySelector('[data-testid="add-edit:cancel-action"]').addEventListener('click', view);
    const tag = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Tag Sources');
    if (tag) tag.addEventListener('click', () => {
      const list = d.createElement('div');
      list.innerHTML = couple.map((id) => `<div role="button" name="${id}">${id}</div>`).join('') +
        '<button data-testid="source-view-tag-button">Tag To</button><button data-testid="restore-source-cancel-button">Close</button>';
      d.body.append(list);
      let chosen = null;
      list.querySelectorAll('[role="button"]').forEach((b) => b.addEventListener('click', () => { chosen = b.getAttribute('name'); }));
      list.querySelector('[data-testid="source-view-tag-button"]').addEventListener('click', () => { if (chosen) { did.tagged.push(chosen); tags++; m.sources.push(chosen); dirty(); } list.remove(); });
    });
    submit.addEventListener('click', () => {
      if (submit.disabled) return;
      const saved = { date: value('date'), place: value('place'), reason: value('justification') };
      did.saved.push(saved);
      if (m) Object.assign(m, { date: saved.date, place: saved.place });
      else marriages.push({ ...saved, sources: [] });
      view();
    });
  }
  d.querySelector('[data-testid="couple-relationship-view-button"]').addEventListener('click', () => {
    box = d.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Couple Relationship');
    d.body.append(box);
    view();
  });
  return { ...page, did, marriages };
}
const MARRIAGE_EDIT = { fact: 'Marriage', action: 'edit', type: 'MARRIAGE', couple: 'TEST-KJE', match: ['1849'], value: { date: '11 November 1849', place: 'Fredrikshald, Smaalenene, Norway' } };

test('coupleFact(): the couple\'s marriage changed to the record\'s place and the source tagged to it; nothing deleted, the dialog closed', async () => {
  const { w, step, did, marriages } = coupleFacts();
  const answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: MARRIAGE_EDIT, reason: 'From the record.', save: true, sourceId: 'TEST-S07', title: TITLE });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(did.saved[0]), { date: '11 November 1849', place: 'Fredrikshald, Smaalenene, Norway', reason: 'From the record.' });
  assert.deepEqual(plain(did.tagged), ['TEST-S07']);
  assert.equal(answer.tagged, 'tagged');
  assert.deepEqual(plain(answer.others), []);
  assert.equal(marriages.length, 1);
  assert.equal(did.deleted, 0);
  assert.equal(did.closed, true);
  assert.equal(w.document.querySelector('[role="dialog"]'), null);
});

test('coupleFact(): save false reads the fields and cancels; FS\'s marriage as the record has it is unchanged, only tagged', async () => {
  let { step, did } = coupleFacts();
  let answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: MARRIAGE_EDIT, reason: 'From the record.', save: false });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.fields.map((f) => [f.name, f.value])), [['date', '11 November 1849'], ['place', 'Fredrikshald, Smaalenene, Norway']]);
  assert.deepEqual([did.saved.length, did.tagged.length, did.closed], [0, 0, true]);
  ({ step, did } = coupleFacts({ marriages: [{ date: '11 November 1849', place: 'Fredrikshald, Smaalenene, Norway', sources: [TITLE] }] }));
  answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: MARRIAGE_EDIT, reason: 'From the record.', save: true, sourceId: 'TEST-S07', title: TITLE });
  assert.deepEqual([answer.ok, answer.unchanged, answer.tagged], [true, true, 'already']);
  assert.deepEqual([did.saved.length, did.tagged.length, did.deleted], [0, 0, 0]);
});

test('coupleFact(): the action tag only tags FS\'s marriage of the date, whatever its place; none of the date changes nothing', async () => {
  const tag = (date) => ({ pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: { action: 'tag', value: { date } }, save: true, sourceId: 'TEST-S07', title: TITLE });
  let { step, did, marriages } = coupleFacts();
  let answer = await step('coupleFact', tag('11 November 1849'));
  assert.deepEqual([answer.ok, answer.tagged, answer.tagError], [true, 'tagged', '']);
  assert.deepEqual(plain(did.tagged), ['TEST-S07']);
  assert.deepEqual([marriages.length, marriages[0].date, marriages[0].place, did.deleted, did.closed], [1, '11 Nov 1849', 'Halden, Ostfold, Norway', 0, true]);
  ({ step, did, marriages } = coupleFacts({ marriages: [{ date: '1849', place: 'Lom', sources: [] }] }));
  answer = await step('coupleFact', tag('11 November 1849'));
  assert.deepEqual([answer.ok, answer.none, ...answer.others], [true, true, '1849, Lom']);
  assert.deepEqual([did.saved.length, did.tagged.length, marriages.length, did.closed], [0, 0, 1, true]);
});

test('coupleFact(): a marriage FS lacks is added, another of another year named, not changed; two of the year and none clear is an error', async () => {
  let { step, did, marriages } = coupleFacts({ marriages: [{ date: '1850', place: 'Lom, Oppland, Norway', sources: [] }] });
  const add = { ...MARRIAGE_EDIT, action: 'add', match: undefined };
  let answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: add, reason: 'From the record.', save: true, sourceId: 'TEST-S07', title: TITLE });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(marriages.map((m) => m.date)), ['1850', '11 November 1849']);
  assert.deepEqual(plain(answer.others), ['1850, Lom, Oppland, Norway']);
  assert.deepEqual(plain(did.tagged), ['TEST-S07']);
  ({ step, did } = coupleFacts({ marriages: [{ date: '1849', place: 'Lom', sources: [] }, { date: '1849', place: 'Vågå', sources: [] }] }));
  answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: MARRIAGE_EDIT, reason: 'From the record.', save: true, sourceId: 'TEST-S07', title: TITLE });
  assert.equal(answer.ok, false);
  assert.equal(answer.unsaved, true);
  assert.match(answer.error, /more than one marriage for the couple/);
  assert.deepEqual([did.saved.length, did.closed], [0, true]);
});

test('coupleFact(): FS\'s only marriage, without a date (no year to match), is the one changed', async () => {
  const { step, did, marriages } = coupleFacts({ marriages: [{ date: '', place: 'Halden, Ostfold, Norway', sources: [] }] });
  const answer = await step('coupleFact', { pid: 'TEST-LAR', spouse: 'TEST-KJE', addition: { ...MARRIAGE_EDIT, match: [] }, reason: 'From the record.', save: true, sourceId: 'TEST-S07', title: TITLE });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(did.saved[0]), { date: '11 November 1849', place: 'Fredrikshald, Smaalenene, Norway', reason: 'From the record.' });
  assert.equal(marriages.length, 1);
  assert.deepEqual(plain(did.tagged), ['TEST-S07']);
});

// The SourceBox in the couple's context: a row's Attach opens `dialog`: the couple's
// reason dialog ('couple'), FS's "already attached" ('already'), or, outside the
// couple's context, the search for a person ('person'). `late`: the couple's dialog
// shows FS's "[UNKNOWN NAME]" for the spouses first, the spouses that much later
// (Infinity: never), as FS did on 2026-11-24
function coupleSourceBox(dialog = 'couple', spouses = ['TEST-LAR', 'TEST-KJE'], late = 0) {
  const page = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox?context=TEST-CTX', row('TEST-S07', TITLE) +
    '<button data-testid="row-TEST-S07-attach-button">Attach</button>', { clock: !!late });
  const { w } = page;
  const d = w.document;
  const did = {};
  d.querySelector('[data-testid="row-TEST-S07-attach-button"]').addEventListener('click', () => {
    const box = d.createElement('div');
    box.setAttribute('role', 'dialog');
    box.innerHTML = dialog === 'already'
      ? '<p>This source is already attached.</p><button data-testid="reason-to-attach-already-attached-ok-button">OK</button>'
      : dialog === 'person'
        ? '<button data-testid="find-options-by-id-tab">Find by ID</button><button data-testid="find-options-cancel-button">Cancel</button>'
        : '<h2>Attach To Couple Relationship</h2>' +
          `<div data-testid="reason-to-attach-spouse1">Lars Halvorsen ${spouses[0]}</div><div data-testid="reason-to-attach-spouse2">Kjersti Olsdatter ${spouses[1]}</div>` +
          '<textarea data-testid="reason-to-attach-reason-field"></textarea>' +
          '<button data-testid="reason-to-attach-cancel-button">Cancel</button><button data-testid="reason-to-attach-attach-button">Attach</button>';
    d.body.append(box);
    if (late && dialog === 'couple') {
      const shown = ['spouse1', 'spouse2'].map((n) => box.querySelector(`[data-testid="reason-to-attach-${n}"]`));
      const names = shown.map((el) => el.textContent);
      for (const el of shown) el.textContent = '[UNKNOWN NAME]UNKNOWN SEXUNKNOWN';
      if (late !== Infinity) w.setTimeout(() => shown.forEach((el, i) => { el.textContent = names[i]; }), late);
    }
    for (const [id, what] of [['reason-to-attach-already-attached-ok-button', 'ok'], ['find-options-cancel-button', 'cancelled'], ['reason-to-attach-cancel-button', 'cancelled']]) {
      box.querySelector(`[data-testid="${id}"]`)?.addEventListener('click', () => { did[what] = true; box.remove(); });
    }
    box.querySelector('[data-testid="reason-to-attach-attach-button"]')?.addEventListener('click', () => {
      did.reason = box.querySelector('textarea').value;
      box.remove();
    });
  });
  return { ...page, did };
}
const COUPLE = { sourceId: 'TEST-S07', title: TITLE, coupleId: 'TEST-C01', pids: ['TEST-LAR', 'TEST-KJE'], reason: 'Marriage of Lars Halvorsen and Kjersti Olsdatter (1870)' };

test('attachCouple(): the source attached to the couple with the reason, both spouses checked', async () => {
  const { step, did } = coupleSourceBox();
  const answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, true);
  assert.equal(did.reason, COUPLE.reason);
});

test('attachCouple(): the couple FS shows with each PID spelled out after it is the couple (bug: "FamilySearch showed another couple (…•TEST-LART E S T L A R, …)")', async () => {
  let { step, did } = coupleSourceBox('couple', ['TEST-LAR', 'TEST-KJE'].map(spelled));
  let answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, true, answer.error);
  assert.equal(did.reason, COUPLE.reason);
  // another couple so shown is still another
  ({ step, did } = coupleSourceBox('couple', ['TEST-LAR', 'TEST-OTH'].map(spelled)));
  answer = await step('attachCouple', COUPLE);
  assert.match(answer.error, /FamilySearch showed another couple/);
  assert.equal(did.cancelled, true);
  // a PID of two or four after the dash, and one with a space before its spelling
  ({ step, did } = coupleSourceBox('couple', ['TEST-LA' + ' T E S T L A', 'TEST-KJEN' + 'T E S T K J E N']));
  answer = await step('attachCouple', { ...COUPLE, pids: ['TEST-LA', 'TEST-KJEN'] });
  assert.equal(answer.ok, true, answer.error);
});

test('attachCouple(): another couple in FS\'s dialog is cancelled, not attached', async () => {
  const { step, did } = coupleSourceBox('couple', ['TEST-LAR', 'TEST-OTH']);
  const answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, false);
  assert.match(answer.error, /FamilySearch showed another couple/);
  assert.equal(did.cancelled, true);
  assert.equal(did.reason, undefined);
});

test('attachCouple(): the spouses FS\'s dialog shows once loaded are waited for (bug: "another couple ([UNKNOWN NAME]…)")', async () => {
  let { step, did } = coupleSourceBox('couple', ['TEST-LAR', 'TEST-KJE'], 2000);
  let answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, true, answer.error);
  assert.equal(did.reason, COUPLE.reason);
  // Never loaded: cancelled, the couple left to the user
  ({ step, did } = coupleSourceBox('couple', ['TEST-LAR', 'TEST-KJE'], Infinity));
  answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, false);
  assert.equal(answer.error, 'FamilySearch\'s Attach dialog did not show the couple in time; attach the source to the couple by hand.');
  assert.equal(did.cancelled, true);
  assert.equal(did.reason, undefined);
});

test('attachCouple(): a couple that has the source already; a SourceBox without the couple is an error', async () => {
  let { step, did } = coupleSourceBox('already');
  let answer = await step('attachCouple', COUPLE);
  assert.deepEqual([answer.ok, answer.already, did.ok], [true, true, true]);
  ({ step, did } = coupleSourceBox('person'));
  answer = await step('attachCouple', COUPLE);
  assert.equal(answer.ok, false);
  assert.match(answer.error, /without the couple relationship/);
  assert.equal(did.cancelled, true);
});

test('attachedTo(): a couple relationship the source is attached to, its spouses not taken for persons attached', async () => {
  const couple = '<div data-testid="attach-to-TEST-C01-persons"><div data-testid="attach-to-TEST-C01-entity-type">Couple</div>' +
    couplePerson('TEST-LAR', 'Lars Halvorsen') + couplePerson('TEST-KJE', 'Kjersti Olsdatter') +
    '<div data-testid="attach-to-TEST-C01-reason">Marriage</div></div>';
  const { step } = attachPage('https://www.familysearch.org/en/tree/sources/attachedTo/TEST-S07',
    `<h1 data-testid="attach-to-title">${TITLE}</h1>` + couple + person('TEST-KJE', 'Kjersti Olsdatter'));
  const answer = await step('attachedTo', { sourceId: 'TEST-S07' });
  assert.deepEqual(plain(answer.persons.map((p) => p.pid)), ['TEST-KJE']);
  assert.deepEqual(plain(answer.couples), [{ id: 'TEST-C01', pids: ['TEST-LAR', 'TEST-KJE'] }]);
});

// FS's Places page searched for a place: the entries found (each a block of lines, the
// words searched for marked, so a line can be two text nodes), and on clicking one its
// timeline, a tab per period, and the chosen period's name and kind
function placesPage(entries) {
  const page = attachPage('https://www.familysearch.org/en/research/places/?text=Fredrikstad%2C+%C3%98stfold%2C+Norway',
    '<div id="results"></div><div id="details"></div>', { clock: true });
  const { w } = page;
  const d = w.document;
  const clicks = [];
  const show = (entry, id) => {
    w.history.pushState({}, '', w.location.pathname + w.location.search.replace(/&focusedId=[^&]*/, '') + '&focusedId=' + id);
    const period = entry.timeline.find((p) => p.id === id);
    d.getElementById('details').innerHTML =
      '<div role="tablist">' + entry.timeline.map((p) => `<button role="tab" value="${p.id}" aria-selected="${p.id === id}"><span>${p.period}</span><span>${p.name ? 'Accepted' : ''}</span></button>`).join('') + '</div>' +
      (period && period.name ? `<div><h2 data-testid="details-name">${period.name.split(', ').map((part, i, all) => `<span>${part}${i < all.length - 1 ? ',' : ''}</span>`).join('')}</h2><p>${period.kind}</p></div>` : '');
    for (const tab of d.querySelectorAll('[role=tab]')) tab.addEventListener('click', () => { clicks.push(tab.getAttribute('value')); show(entry, tab.getAttribute('value')); });
  };
  const results = d.getElementById('results');
  for (const entry of entries) {
    const item = d.createElement('div');
    item.setAttribute('data-testid', 'search-result-item');
    const [first, ...rest] = entry.name.split(/(?=stad)/);
    item.innerHTML = `<div><span>${first}</span><mark>${rest.join('')}</mark></div><div>${entry.where}</div><div>${entry.kind} (Top level), ${entry.years}</div>`;
    item.addEventListener('click', () => { clicks.push(entry.name + '/' + entry.where); show(entry, entry.timeline[entry.timeline.length - 1].id); });
    results.append(item);
  }
  return { ...page, clicks };
}
const FREDRIKSTAD = [
  { name: 'Fredrikstad', where: 'Fredrikstad, Østfold, Norway', kind: 'Municipality', years: '1838 - Today', timeline: [{ id: 'P1', period: '1838 - Today', name: 'Fredrikstad, Østfold, Norway', kind: 'Municipality' }] },
  { name: 'Fredrikstad', where: 'Sverige', kind: 'City', years: '1700 - Today', timeline: [{ id: 'P9', period: '1700 - Today', name: 'Fredrikstad, Sverige', kind: 'City' }] },
  { name: 'Fredrikstad', where: 'Østfold, Norway', kind: 'City', years: '1567 - Today', timeline: [
    { id: 'P0', period: 'Unknown Time Period', name: '', kind: '' },
    { id: 'P2', period: '1567 - 1918', name: 'Fredrikstad, Smaalenene, Norway', kind: 'City' },
    { id: 'P3', period: '1919 - 1993', name: 'Fredrikstad, Østfold, Norway', kind: 'City' },
    { id: 'P4', period: '1994 - Today', name: 'Fredrikstad, Fredrikstad, Østfold, Norway', kind: 'City' }] }
];

test('placeNames(): the town\'s entry in Norway of the kind asked for first, and its name in each period (reads only)', async () => {
  const { step, clicks } = placesPage(FREDRIKSTAD);
  const answer = await step('placeNames', { name: 'Fredrikstad', county: 'Østfold', kinds: ['City', 'Town', 'Independent City', 'Municipality'] });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.candidates), [
    { name: 'Fredrikstad', where: 'Østfold, Norway', kind: 'City' },
    { name: 'Fredrikstad', where: 'Fredrikstad, Østfold, Norway', kind: 'Municipality' }]);
  assert.deepEqual(plain(answer.timeline), [
    { from: 1567, to: 1918, name: 'Fredrikstad, Smaalenene, Norway', kind: 'City' },
    { from: 1919, to: 1993, name: 'Fredrikstad, Østfold, Norway', kind: 'City' },
    { from: 1994, to: null, name: 'Fredrikstad, Fredrikstad, Østfold, Norway', kind: 'City' }]);
  // the entry, then each period (the one first shown again, once another was); the
  // one in Sweden never
  assert.deepEqual(plain(clicks), ['Fredrikstad/Østfold, Norway', 'P2', 'P3', 'P4']);
});

test('placeNames(): `pick` reads the next entry; none of the name in Norway is an empty timeline', async () => {
  let { step } = placesPage(FREDRIKSTAD);
  let answer = await step('placeNames', { name: 'Fredrikstad', county: 'Østfold', kinds: ['City', 'Municipality'], pick: 1 });
  assert.deepEqual(plain(answer.timeline), [{ from: 1838, to: null, name: 'Fredrikstad, Østfold, Norway', kind: 'Municipality' }]);
  ({ step } = placesPage(FREDRIKSTAD));
  answer = await step('placeNames', { name: 'Fredrikshald', county: 'Østfold', kinds: ['City'] });
  assert.deepEqual([answer.ok, plain(answer.candidates), plain(answer.timeline)], [true, [], []]);
});

test('placeNames(): no `kinds` takes an entry of any kind, those in the `county` (a town, for a part of it) first', async () => {
  // made up: a part of the town, a parish there and a farm of the name in another town
  const PART = [
    { name: 'Søndre Fredrikstad', where: 'Sarpsborg, Østfold, Norway', kind: 'Farm', years: 'Unknown - Today', timeline: [{ id: 'S1', period: 'Unknown - Today', name: 'Søndre Fredrikstad, Sarpsborg, Østfold, Norway', kind: 'Farm' }] },
    { name: 'Søndre Fredrikstad', where: 'Fredrikstad, Østfold, Norway', kind: 'Lutheran Parish', years: '1880 - Today', timeline: [{ id: 'S2', period: '1880 - Today', name: 'Søndre Fredrikstad, Fredrikstad, Østfold, Norway', kind: 'Lutheran Parish' }] }];
  const { step } = placesPage(PART);
  const answer = await step('placeNames', { name: 'Søndre Fredrikstad', county: 'Fredrikstad', kinds: [] });
  assert.deepEqual(plain(answer.candidates.map((c) => c.kind)), ['Lutheran Parish', 'Farm']);
  assert.deepEqual(plain(answer.timeline), [{ from: 1880, to: null, name: 'Søndre Fredrikstad, Fredrikstad, Østfold, Norway', kind: 'Lutheran Parish' }]);
});

test('placeNames(): only on FS\'s Places page', async () => {
  const { step } = attachPage('https://www.familysearch.org/en/tree/sources/sourceBox', '');
  const answer = await step('placeNames', { name: 'Fredrikstad' });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Places page/);
});

// --- The mark on the extension's sources: "Created by" / "Modified by Arkivet2FS" ---
const MARKED = 'Old notes\n\nCreated by Arkivet2FS 1.9.0, 1 December 2026\nModified by Arkivet2FS 1.9.0, 5 December 2026';

test('editSource(): an update keeps FS\'s "Created by" and gives the latest "Modified by"', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, citation: 'Old citation', notes: MARKED });  // known by its mark alone
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed), ['citation', 'notes']);
  assert.equal(fs.saved.notes, 'New notes\n\nCreated by Arkivet2FS 1.9.0, 1 December 2026\nModified by Arkivet2FS 1.9.0, 21 December 2026');
});

test('editSource(): another field changed: FS\'s notes kept, marked as modified', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, notes: MARKED });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'Old notes' } });
  assert.deepEqual(plain(answer.changed), ['citation']);
  assert.equal(fs.saved.notes, 'Old notes\n\nCreated by Arkivet2FS 1.9.0, 1 December 2026\nModified by Arkivet2FS 1.9.0, 21 December 2026');
});

test('editSource(): the mark alone differing is no change: cancelled, not saved', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, notes: MARKED });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { date: ON_FS.date, title: TITLE, url: ON_FS['web-page'], citation: OLD_CITATION, notes: 'Old notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed), []);
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
});

test('editSource(): a source made before the mark is known by its citation or notes, and gets "Modified by" only', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, ON_FS);  // the citation's form
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], notes: 'New notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(fs.saved.notes, 'New notes\n\nModified by Arkivet2FS 1.9.0, 21 December 2026');
  // the notes' first line, the record's permanent ID, with a citation edited by hand
  const page2 = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs2 = editDialog(page2, { ...ON_FS, citation: 'Vågå parish register, baptisms 1846', notes: 'Permanent ID: pd99000000000001\nChild: Lars' });
  const answer2 = await page2.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation' } });
  assert.equal(answer2.ok, true, answer2.error);
  assert.equal(fs2.saved.citation, 'New citation');
});

test('editSource(): a source made before the mark gets its "Created by" from the citation\'s access day, without a version', async () => {
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, { ...ON_FS, citation: 'Vågå parish; database, National Archives of Norway, Digitalarkivet;\nPermanent ID: pd99000000000001 (https://www.digitalarkivet.no/en/pd99000000000001 : accessed 7 November 2026);' });
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(fs.saved.citation, 'New citation');
  assert.equal(fs.saved.notes, 'New notes\n\nCreated by Arkivet2FS, 7 November 2026\nModified by Arkivet2FS 1.9.0, 21 December 2026');
});

test('editSource(): a source of the record someone made by hand is left as it is, also when only read', async () => {
  const hand = { ...ON_FS, citation: 'Vågå parish register 1842-1856, p. 12 (https://www.digitalarkivet.no/view/255/pd99000000000001)', notes: 'Found with Lars\'s baptism.' };
  const page = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs = editDialog(page, hand);
  const answer = await page.step('editSource', { sourceId: 'TEST-S01', stamp: STAMP,
    source: { title: TITLE, url: ON_FS['web-page'], citation: 'New citation', notes: 'New notes' } });
  assert.equal(answer.ok, false);
  assert.equal(answer.notOurs, true);
  assert.match(answer.error, /wasn't made by Arkivet2FS; nothing was changed/);
  assert.equal(fs.saved, null);
  assert.equal(fs.cancelled, 1);
  const page2 = sourceBox([['TEST-S01', TITLE]], [['TEST-S01', TITLE]]);
  const fs2 = editDialog(page2, hand);
  const read = await page2.step('editSource', { sourceId: 'TEST-S01', read: true, source: { title: TITLE, url: ON_FS['web-page'] } });
  assert.equal(read.notOurs, true);
  assert.equal(read.fields, undefined);
  assert.equal(fs2.cancelled, 1);
});
