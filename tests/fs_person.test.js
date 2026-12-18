// fs_person.js: the tree person as the linker reads them ({action: 'readPerson'}), on a
// made-up FS details page built with FS's data-testids (never a saved FS page)
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { load, plain } = require('./harness.js');

const REASON = 'From "Lars Halvorsen - Vågå - Birth, 23 August 1846", Digitalarkivet, Permanent ID pd99000000000001.';

// A details page of the facts given as [type, body]; the person read through the message
async function readPerson(facts, family = '<div data-testid="family-TEST-HAL_TEST-ING"></div>') {
  let listener = null;
  const chrome = { runtime: { id: 'test', getURL: (p) => 'chrome-extension://test/' + p, onMessage: { addListener: (f) => { listener = f; } }, sendMessage: () => {} } };
  const html = '<div data-testid="conclusionDisplay:NAME"><div data-testid="conclusion-body">Lars Halvorsen</div></div>' +
    facts.map(([type, body]) => `<div data-testid="conclusionDisplay:${type}"><div data-testid="conclusion-body">${body}</div></div>`).join('') +
    '<div data-testid="section-card-family">' + family + '</div>';
  const w = load([], { url: 'https://www.familysearch.org/en/tree/person/details/TEST-LAR', chrome, fast: true });
  w.document.body.innerHTML = html;
  w.runFile('fs_person.js');
  const answer = await new Promise((resolve) => listener({ action: 'readPerson' }, {}, resolve));
  return plain(answer.person);
}

test('gatherPerson(): the facts a record gave carry its permanent ID and the reason, as FS shows it (with "More" after it)', async () => {
  const date = (d) => `<span data-testid="conclusion-date">${d}</span>`;
  const place = (p) => `<span data-testid="conclusion-place">${p}</span>`;
  const person = await readPerson([
    ['BIRTH', date('23 August 1846') + place('Vågå, Oppland, Norway') + ' Reason:' + REASON.replace(/\.$/, '') + 'More'],
    ['CHRISTENING', date('30 August 1846') + place('Vågå, Oppland, Norway') + ' Reason:Found in the parish register'],
    ['RESIDENCE', date('1865') + place('Vågå, Oppland, Norway')],
    ['RESIDENCE', date('1865') + place('Vågå, Oppland, Norway') + ' Reason:' + REASON],
    ['OCCUPATION', 'Husmand ' + date('1865') + ' Reason:' + REASON],
    ['ALTERNATE_NAME', '<span data-testid="conclusion-name-template">Lars Bakken</span> Reason:' + REASON],
    ['ALTERNATE_NAME', '<span data-testid="conclusion-name-template">Lars Halvorsøn</span>']
  ]);
  const from = { id: 'pd99000000000001', reason: REASON.replace(/\.$/, '') };
  assert.deepEqual(person.birth.from, from);
  assert.equal(person.christening.from, undefined);
  // a duplicate residence FS shows twice: the one kept has the record's reason
  assert.deepEqual(person.residences, [{ date: '1865', place: 'Vågå, Oppland, Norway', from: { ...from, reason: REASON } }]);
  assert.deepEqual(person.occupations[0].from.id, 'pd99000000000001');
  assert.deepEqual(person.altNames, ['Lars Bakken', 'Lars Halvorsøn']);
  assert.deepEqual(person.altNamesFrom, [{ name: 'Lars Bakken', from: { ...from, reason: REASON } }]);
});

test('gatherPerson(): an occupation\'s words without FS\'s "Non-standardized Place" (bug: "SnedkerNon-standardized Place", offered as another occupation)', async () => {
  const date = (d) => `<span data-testid="conclusion-date">${d}</span>`;
  const place = (p) => `<span data-testid="conclusion-place">${p}</span>`;
  const warning = '<span data-testid="conclusion:standards-warning"><p>Non-standardized Place</p></span>';
  const person = await readPerson([
    // as FS shows it: the words in their own element
    ['OCCUPATION', date('1865') + place('Bakken, Vågå, Oppland, Norway') + '<span data-testid="conclusion-description">Snedker</span>' + warning],
    // without that element: the body's text but the date, place and warning
    ['OCCUPATION', date('1866') + place('Bakken, Vågå, Oppland, Norway') + 'Snedker' + warning]
  ]);
  assert.deepEqual(person.occupations, [
    { date: '1865', place: 'Bakken, Vågå, Oppland, Norway', description: 'Snedker' },
    { date: '1866', place: 'Bakken, Vågå, Oppland, Norway', description: 'Snedker' }]);
});

test('gatherPerson(): the parents from their card, not from the person rows FS wraps in "family-member-<PID>" (bug: a marriage\'s fathers not paired, the wife read as the groom\'s mother)', async () => {
  const row = (pid, name, sex, years) => `<div data-testid="family-member-${pid}"><div data-testid="person"><span data-testid="fullName">${name}</span>` +
    `<span>${sex}</span><span data-testid="lifespan">${years}</span><span>•</span><span data-testid="pid">${pid}</span><span>${pid.replace('-', '').split('').join(' ')}</span></div></div>`;
  const card = (pids, couple, children = []) => `<div data-testid="family-${pids}"><div data-testid="couple-persons">${couple.join('')}</div>` +
    `<div data-testid="children-person-list">${children.map((c) => `<div data-testid="child-person">${c}</div>`).join('')}</div></div>`;
  const person = await readPerson([], card('TEST-LAR_TEST-KJE', [row('TEST-LAR', 'Lars Halvorsen', 'Male', '1846–1920'), row('TEST-KJE', 'Kjersti Olsdatter', 'Female', '1848–1930')],
    [row('TEST-HAN', 'Halvor Larsen', 'Male', '1872–1950')]) +
    card('TEST-HAL_TEST-ING', [row('TEST-HAL', 'Halvor Larsen', 'Male', '1815–1880'), row('TEST-ING', 'Ingeborg Larsdatter', 'Female', '1818–1890')],
      [row('TEST-LAR', 'Lars Halvorsen', 'Male', '1846–1920')]));
  assert.deepEqual([person.father?.pid, person.mother?.pid], ['TEST-HAL', 'TEST-ING']);
  assert.deepEqual(person.families.map((f) => [f.spouse?.pid, f.children.map((c) => c.pid)]), [['TEST-KJE', ['TEST-HAN']]]);
});
