// search.html / search.js: the page as a whole, with DA answered by the saved pages
// (fixtures/da) instead of the network
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { load, fixture, SHARED } = require('./harness.js');

// Lars Halvorsen, b. 16 July 1846 in Vågå; only the baptism and census queries
const QUERY = new URLSearchParams({
  'q.givenName': 'Lars', 'q.surname': 'Halvorsen', 'q.sex': 'Male', 'q.birthLikeDate': '16 July 1846',
  'q.birthLikeDate.from': '1845', 'q.birthLikeDate.to': '1847', 'q.birthLikePlace': 'Vågå, Oppland, Norway',
  'q.fatherGivenName': 'Halvor', 'q.fatherSurname': 'Larsen', 'q.motherGivenName': 'Astri', 'q.motherSurname': 'Larsdatter',
  treeref: 'TEST-001', off: 'confirmation,marriage,children,childmarriage,emigration,moving,burial,farm,other'
});
const NO_HITS = '<html><body><div id="resultListContainer">Your search resulted in 0 hits<div id="searchResultList"></div></div></body></html>';

// DA, as far as the fixtures go: the baptism search by first name, a census search,
// and the 1846 baptism's record page; any other search finds nothing, any other
// record isn't there. `parallel`: the baptism in the other church book too, or
// 'again', in the same book's other transcription.
function fakeDA({ parallel = false } = {}) {
  const again = parallel === 'again';
  const asked = [];
  const fetch = async (address) => {
    const url = new URL(String(address));
    asked.push(url);
    if (url.pathname === '/en/search/persons/advanced') {
      if (url.searchParams.getAll('roles[]').includes('barn') && !url.searchParams.has('related_first_name')) {
        return new Response(parallel ? inBothBooks(fixture('da/search-baptism.html'), again) : fixture('da/search-baptism.html'));
      }
      if (url.searchParams.getAll('jt[]').length) return new Response(fixture('da/search-census.html'));
      return new Response(NO_HITS);
    }
    if (url.pathname.endsWith('/pd99000000000018')) return new Response(fixture('da/baptism-1846.html'));
    if (parallel && url.pathname.endsWith('/pd99000000000990')) return new Response(otherBook(fixture('da/baptism-1846.html'), again));
    return new Response('Not found', { status: 404 });
  };
  return { fetch, asked };
}

// The 1846 baptism as the parish's other church book has it: its own ID and source;
// `again`, the same book transcribed again: its own ID, the same source
const otherBook = (html, again) => {
  const moved = html.replace(/pd99000000000018/g, 'pd99000000000990');
  return again ? moved : moved.replace(/\/en\/source\/9002/g, '/en/source/9099');
};
function inBothBooks(html, again) {
  const units = html.split(/(?=<div class="unit")/);
  const i = units.findIndex((u) => u.includes('pd99000000000018'));
  units.splice(i + 1, 0, otherBook(units[i], again));
  return units.join('');
}

async function until(done, ms = 10000) {
  const start = Date.now();
  while (!done()) {
    if (Date.now() - start > ms) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function searched(options) {
  const da = fakeDA(options);
  const w = load([...SHARED, 'search.js'], { html: 'search.html', url: 'https://arkivet2fs.test/search.html?' + QUERY, fetch: da.fetch, fast: true });
  const status = () => (w.document.querySelector('.check-status') || {}).textContent || '';
  await until(() => /^Checked/.test(status()));
  return { w, asked: da.asked, status: status() };
}

test('the sidebar is filled from the address, and gives the same address back', () => {
  const w = load([...SHARED, 'search.js'], { html: 'search.html', url: 'https://arkivet2fs.test/search.html?' + QUERY, fast: true });
  const params = w.formToParams(w.document.getElementById('criteria'), 'TEST-001');
  const sorted = (p) => [...p].map(([k, v]) => k + '=' + v).sort();
  assert.deepEqual(sorted(params), sorted(QUERY));
  assert.equal(w.document.getElementById('fs-person').textContent, 'Open TEST-001 on FamilySearch');
});

test('displayDate(): DA dates as FS writes them', () => {
  const w = load([...SHARED, 'search.js'], { html: 'search.html', fast: true });
  assert.equal(w.displayDate('1845-04-06'), '6 April 1845');
  assert.equal(w.displayDate('1845-04'), 'April 1845');
  assert.equal(w.displayDate('1845'), '1845');
});

test("positionText(): a census's kin words with English in the English UI, as written otherwise", () => {
  const page = (lang) => load([...SHARED, 'search.js'], { html: 'search.html', lang, fast: true });
  const en = page('en');
  assert.equal(en.positionText({ position: 'hans Søstersøn ug', type: 'Census' }), "hans Søstersøn [sister's son] ug");
  assert.equal(en.positionText({ position: 'Gmd.', type: 'Baptism' }), 'Gmd. [farmer]');
  // a woman's "H." is Hustru, a wife; a man's left as written
  assert.equal(en.positionText({ position: 'H.', type: 'Baptism', role: 'Mother', name: 'Guri Tollofsdatter' }), 'H. [wife]');
  assert.equal(en.positionText({ position: 'H.', type: 'Baptism', role: 'Father', name: 'Pehr Aslaksen' }), 'H.');
  assert.equal(en.positionText({ position: 'hans Søstersøn', type: 'Baptism' }), 'hans Søstersøn');
  assert.equal(page('nb').positionText({ position: 'hans Søstersøn ug', type: 'Census' }), 'hans Søstersøn ug');
});

test('a search: the plan runs strict to wide, and the record checks find the baptism', async () => {
  const { w, asked, status } = await searched();
  const searches = asked.filter((u) => u.pathname.includes('/search/'));
  // the baptism with the father, in the parish first
  const first = searches[0].searchParams;
  assert.equal(first.get('related_first_name'), 'Halv*');
  assert.deepEqual(first.getAll('m[]'), ['0515']);
  // the record pages read after the searches
  const records = asked.filter((u) => !u.pathname.includes('/search/'));
  assert.ok(records.length > 0 && records.length <= 40);
  assert.ok(asked.indexOf(records[0]) > asked.indexOf(searches[searches.length - 1]));
  assert.match(status, /^Checked the records of the best \d+ hits/);

  const groups = [...w.document.querySelectorAll('section')].filter((s) => /^(Baptism|Census) \(\d+\)/.test(s.textContent.trim()));
  assert.deepEqual(groups.map((s) => s.textContent.trim().match(/^\w+ \(\d+\)/)[0]), ['Baptism (4)', 'Census (26)']);
  const bestText = groups[0].textContent;
  const checked = bestText.indexOf('father Halvor Larsen in the record'), other = bestText.indexOf('23 January 1844');
  assert.ok(checked >= 0 && other > checked, 'the checked baptism comes first');
  assert.match(bestText, /record checked/);
  assert.match(groups[1].textContent, /record not read: Digital Arkivet answered 404\./);
});

test('searchReport(): the criteria, each query with its searches on DA, and the hits shown with their reasons', async () => {
  const { w } = await searched();
  const text = w.searchReport();
  assert.match(text, /\n- Page: search\n/);
  assert.match(text, /#### Criteria \(the page address\)\n\n- q\.givenName: Lars\n- q\.surname: Halvorsen\n/);
  assert.match(text, /\n- treeref: TEST-001\n/);
  assert.match(text, /#### Searches\n\n- Baptism · /);
  assert.match(text, /\n {2}- [^\n]+: (none|\d+ hits?)[^\n]* <https:\/\/www\.digitalarkivet\.no\/[^>]*search\/persons\/advanced\?[^>]+>\n/);  // each search, linked
  assert.match(text, /#### Record checks\n\nChecked the records of the best \d+ hits/);
  assert.match(text, /#### Hits shown\n\n- \*\*Baptism \(4\)\*\*\n {2}- Lars · Child · [^\n]+ · score -?\d+ <https:\/\/www\.digitalarkivet\.no\/[^>]*pd99000000000018>\n {4}- Events: Baptism 23 August 1846\n/);
  assert.match(text, /\n {4}- ✓ father Halvor Larsen in the record/);
  assert.match(text, /\n- \*\*Census \(26\)\*\* \(1–10 of 26\)\n/);  // its first page only
});

test('"Review & Attach" opens the linker on the record, for the FS person', async () => {
  const { w } = await searched();
  const link = w.document.querySelector('a.hit-attach');
  const params = new URL(link.href).searchParams;
  assert.match(params.get('rec'), /^https:\/\/www\.digitalarkivet\.no\/.*pd99000000000018$/);
  assert.equal(params.get('pid'), 'TEST-001');
});

test('a record done in the linker: its hit says so, in any search, and a run ending redraws only its row', async () => {
  const listeners = [];
  const kept = { done: [{ key: 'pd99000000000018', ids: ['pd99000000000018', 'pd99000000000019'], time: new Date(2026, 10, 10, 12).getTime(), ok: true, attach: true,
    sources: [{ id: 'TEST-S05', title: 'A title', book: '', persons: [{ pid: 'TEST-001', name: 'Lars Halvorsen' }, { pid: 'TEST-HAL', name: 'Halvor Larsen' }] }],
    changes: [{ pid: 'TEST-001', name: 'Lars Halvorsen', what: 'add the christening: 1846' }] }] };
  const chrome = { storage: {
    local: { async get(key) { return { [key]: kept[key] }; } },
    onChanged: { addListener: (fn) => listeners.push(fn) }
  } };
  const da = fakeDA();
  const w = load([...SHARED, 'search.js'], { html: 'search.html', url: 'https://arkivet2fs.test/search.html?' + QUERY, fetch: da.fetch, chrome, fast: true });
  await until(() => /^Checked/.test((w.document.querySelector('.check-status') || {}).textContent || ''));
  const rowOf = (id) => [...w.document.querySelectorAll('li.hit')].find((li) => li.querySelector('a.hit-name').href.endsWith(id));
  const row = rowOf('pd99000000000018');
  assert.ok(row.classList.contains('done'));
  assert.ok(row.classList.contains('mine'));  // the FS person searched for has the source
  const line = row.querySelector('.hit-done a');
  assert.equal(line.textContent, '✓ Attached 10 November 2026 to Lars Halvorsen, Halvor Larsen · 1 fact added or changed');
  assert.equal(line.href, 'https://www.familysearch.org/en/tree/sources/attachedTo/TEST-S05');
  assert.equal(row.querySelector('a.hit-attach').textContent, 'Review again');
  // another hit, done in a linker now: only its row is redrawn, partly done, not the person's
  const other = [...w.document.querySelectorAll('li.hit')].find((li) => !li.classList.contains('done'));
  const otherId = other.querySelector('a.hit-name').href.match(/[a-z]{2}\d{14,}$/)[0];
  assert.equal(other.querySelector('a.hit-attach').textContent, 'Review & Attach');
  const done = [{ key: otherId, ids: [otherId], time: new Date(2026, 10, 11).getTime(), ok: false, attach: true,
    sources: [{ id: 'TEST-S06', title: 'B', persons: [{ pid: 'TEST-HAL', name: 'Halvor Larsen' }] }], changes: [] }, ...kept.done];
  listeners.forEach((fn) => fn({ done: { newValue: done } }, 'local'));
  const redrawn = rowOf(otherId);
  assert.notEqual(redrawn, other);
  assert.ok(redrawn.classList.contains('done') && !redrawn.classList.contains('mine'));
  assert.equal(redrawn.querySelector('.hit-done').textContent, '⚠ Not all done 11 November 2026; attached to Halvor Larsen');
  assert.equal(rowOf('pd99000000000018'), row);  // unchanged, not redrawn
});

test('an entry in both of the parish\'s church books is one row, and "Review & Attach" opens both', async () => {
  const { w } = await searched({ parallel: true });
  const groups = [...w.document.querySelectorAll('section')].filter((s) => /^Baptism \(\d+\)/.test(s.textContent.trim()));
  assert.match(groups[0].textContent.trim(), /^Baptism \(4\)/);
  const also = groups[0].querySelector('.hit-also');
  assert.ok(also, 'the other book is named under the hit');
  assert.match(also.textContent, /Also in the other church book:/);
  assert.match(also.querySelector('a').href, /pd99000000000990$/);
  const params = new URL(groups[0].querySelector('a.hit-attach').href).searchParams;
  assert.match(params.get('rec'), /pd99000000000018$/);
  assert.match(params.get('also'), /^https:\/\/www\.digitalarkivet\.no\/.*pd99000000000990$/);
  assert.equal(params.get('pid'), 'TEST-001');
  assert.equal(groups[0].querySelectorAll('.hit-also').length, 1);
});

// Report: an entry DA has in two transcriptions of one book (a volunteer's and a
// historical society's): one row once both records are read
test('an entry in a book\'s two transcriptions is one row, and "Review & Attach" opens both', async () => {
  const { w } = await searched({ parallel: 'again' });
  const groups = [...w.document.querySelectorAll('section')].filter((s) => /^Baptism \(\d+\)/.test(s.textContent.trim()));
  assert.match(groups[0].textContent.trim(), /^Baptism \(4\)/);
  const also = groups[0].querySelector('.hit-also');
  assert.ok(also, 'the other transcription is named under the hit');
  assert.equal(also.textContent, 'Also in another transcription of the book: Lars');
  assert.match(also.querySelector('a').href, /pd99000000000990$/);
  const params = new URL(groups[0].querySelector('a.hit-attach').href).searchParams;
  assert.match(params.get('rec'), /pd99000000000018$/);
  assert.match(params.get('also'), /pd99000000000990$/);
});

test('DA down: the search stops with a warning, sends nothing more, and "Try again now" searches again', async () => {
  let down = true;
  const da = fakeDA();
  const asked = [];
  const fetch = (address) => {
    if (!down) return da.fetch(address);
    asked.push(String(address));
    return Promise.resolve(new Response('Service Unavailable', { status: 503 }));
  };
  const w = load([...SHARED, 'search.js'], { html: 'search.html', url: 'https://arkivet2fs.test/search.html?' + QUERY, fetch, fast: true });
  const warning = () => w.document.querySelector('.da-warning');
  await until(() => warning());
  assert.match(warning().textContent, /it seems to be down/);
  // the first search, then DA's front page; the other queries aren't run, no record checked
  assert.deepEqual(asked, [asked[0], 'https://www.digitalarkivet.no/en/']);
  const statuses = [...w.document.querySelectorAll('.query-status')].map((n) => n.textContent);
  assert.match(statuses[0], /it seems to be down/);
  const rest = statuses.slice(1).filter((s) => !/Turned off/.test(s));
  assert.ok(rest.length && rest.every((s) => s === 'Not run'), statuses.join(' | '));
  assert.equal(w.document.querySelector('.check-status').textContent, '');

  // a new search while paused asks DA nothing
  w.render();
  await until(() => warning());
  assert.match(warning().textContent, /was not answering at \d\d:\d\d \(503\)/);
  assert.equal(asked.length, 2);

  // DA is back: "Try again now" ends the pause and runs the search
  down = false;
  warning().querySelector('button').click();
  await until(() => /^Checked/.test(w.document.querySelector('.check-status').textContent));
  assert.equal(warning(), null);
  assert.ok(da.asked.length > 2);
});

test("recordAnchors(): the places of the FS person's records done in the linker, and of hits whose record names a relative", () => {
  const w = load([...SHARED, 'search.js'], { html: 'search.html', url: 'https://arkivet2fs.test/search.html', fast: true });
  w.setDone([
    { key: 'pd99000000000941', ids: ['pd99000000000941'], time: 2, ok: true, place: '1029',
      sources: [{ id: 'TEST-S07', title: 'A', persons: [{ pid: 'test-001', name: 'Lars Halvorsen' }] }] },
    // another person's record, and one done before the place was kept
    { key: 'pd99000000000942', ids: ['pd99000000000942'], time: 1, ok: true, place: '1301', sources: [{ id: 'TEST-S08', title: 'B', persons: [{ pid: 'TEST-HAL' }] }] },
    { key: 'pd99000000000943', ids: ['pd99000000000943'], time: 0, ok: true, sources: [{ id: 'TEST-S09', title: 'C', persons: [{ pid: 'TEST-001' }] }] }
  ]);
  const merged = new Map([
    ['pf99000000000944', { id: 'pf99000000000944', type: 'Census', source: '1865 census for Vågå', checks: [{ points: 3, text: 'father Halvor Larsen', ok: true, checked: true }] }],
    // a relative close (≈ +2) only, or one named and one contradicted: not known to be the person's
    ['pf99000000000945', { id: 'pf99000000000945', type: 'Census', source: '1801 census for 0514P Lom', checks: [{ points: 2, text: 'mother Astri', ok: null, checked: true }] }],
    ['pf99000000000946', { id: 'pf99000000000946', type: 'Census', source: '1801 census for 0301P Oslo',
      checks: [{ points: 3, text: 'father Halvor Larsen', ok: true }, { points: -3, text: 'mother Kari', ok: false }] }]
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(w.recordAnchors(merged, 'TEST-001'))), [
    { code: '1029', label: 'Sør-Audnedal', id: 'pd99000000000941' },
    { code: '0515', label: 'Vågå', id: 'pf99000000000944' }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(w.recordAnchors(merged, ''))), [{ code: '0515', label: 'Vågå', id: 'pf99000000000944' }]);
});
