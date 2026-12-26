// The DA Linker (Phase 3): a DA record as a FamilySearch source, attached to the tree
// persons it names, the way FS's own Source Linker attaches a record. The page is the
// pause before anything is saved: the source's title, date, web page, citation and
// notes can be edited, and each person in the record is paired with a tree person (the
// FS person and their family, suggested by role and name), with the tags and the
// reason for the attachment. A child baptized by given name only can get a surname
// (the father's patronymic, or the FS name), and the new name goes into the title,
// citation and notes. Nothing goes to FS until "Create source and attach"; then the
// page drives an FS tab step by step (fs_attach.js): create the source in the
// SourceBox, attach it to each paired person by PID, and set their tags.
//
// Opened as linker.html?rec=<DA record page>&pid=<FS PID> (the search page's "Review &
// Attach": the record's open person is the FS person), or linker.html?draft=<key> (the
// toolbar icon on a DA page: background.js keeps gatherData()'s result in
// chrome.storage.session). The FS person and family come from chrome.storage.local
// (`person:<PID>`, kept by background.js when the search page is opened from FS).
// Uses extractRecord() (da_record.js), fetchResultPage(), patronymicOf(),
// isPatronymic() (da_search.js), relativesInRecord(), roleKind(), hasGivenName(),
// birthYearOf() (da_verify.js).

const SOURCEBOX_URL = 'https://www.familysearch.org/en/tree/sources/sourceBox';
// FS's own way to its sign-in page (where its pages send a signed-out user), back to the SourceBox
const SIGN_IN_URL = 'https://www.familysearch.org/auth/familysearch/login?returnUrl=' + encodeURIComponent(SOURCEBOX_URL);
const personSourcesUrl = (pid) => 'https://www.familysearch.org/en/tree/person/sources/' + encodeURIComponent(pid);

// FS's vital tags (the tag dialog's chips: source-vital-tag-chip-<Name>), and a
// residence (one of the person's other conclusions)
const TAGS = [['Name', 'Name'], ['Gender', 'Sex'], ['Birth', 'Birth'], ['Christening', 'Christening'],
  ['Death', 'Death'], ['Burial', 'Burial'], ['Residence', 'Residence']];

const PID_PATTERN = /^[A-Z0-9]{4}-[A-Z0-9]{2,4}$/i;

// --- Names ----------------------------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A name in a title or citation: "1845, Ole, son of ...", "baptism of Ole, 3 January",
// "Lars Halvorsen and Kari", "Lars Halvorsen household" (whole names only, so "Lars" isn't
// found in "Lars Halvorsen")
function renamePhrase(text, oldName, newName) {
  if (!oldName || oldName === newName) return text;
  const re = new RegExp('(^|, | and | of )' + escapeRe(oldName) + '(?=$|,| -| and | household|;|\\.)');
  return text.replace(re, (all, before) => before + newName);
}

// A person's line in the notes: "Child: Ole *", "Father: Halvor Larsen (b. 1810)"
function renameNoteLine(notes, role, oldName, newName) {
  if (!oldName || oldName === newName) return notes;
  // (with da_record.js's notes on DA's "!!" and "??": "!! [no name in the source]")
  const written = oldName.split(' ').map((w) => escapeRe(w) + (w === '!!' ? '(?: \\[no name in the source\\])?'
    : /!!$/.test(w) ? '(?: \\[evidently wrong in the source\\])?'
    : /\?\?/.test(w) ? '(?: \\[illegible\\])?' : '')).join(' ');
  const re = new RegExp('^(' + escapeRe(role) + ': )' + written + '(?= \\*| \\(|$)', 'm');
  return notes.replace(re, (all, before) => before + newName);
}

// A baptized child's title without ", son of Halvor Larsen" (once the child has a surname)
const dropChildOf = (title) => title.replace(/, (son|daughter|child) of [^-]+?(?= - |$)/, '');

// --- The record and its people --------------------------------------------------------

// The record's people for pairing: the record's family (extractRecord's people), and
// the open person when the principal's page left them out (a godparent). Each gets a
// `key`, and `current` marks the anchor (whose relatives relativesInRecord() finds).
// In a census, the residence's other households follow (`household`: 0 the record's
// own, 1, 2, ... the others, as DA lists them): `state.residence`, for finding the FS
// person's household and pairing the others' links (showOtherHouseholds()).
function recordPeople(record, anchorId, openPerson) {
  const people = (record.people || []).map((p) => ({ ...p, household: 0 }));
  (record.others || []).forEach((h, i) => { for (const p of h) people.push({ ...p, household: i + 1, primary: false }); });
  if (openPerson && openPerson.id && !people.some((p) => p.id === openPerson.id)) people.push({ ...openPerson, primary: false, household: 0 });
  people.forEach((p, i) => {
    p.key = p.id || 'person' + i;
    p.current = anchorId ? p.id === anchorId : !!p.current;
  });
  return people;
}

// The rows: the record's own household. A census source is one household's, attached
// to its members only; each other household at the residence is a source of its own.
function ownHousehold(people) { return people.filter((p) => !p.household); }

// The FS person and their family, as options: [{pid, name, relation, year, gender}]
function treeFamily(fs) {
  if (!fs) return [];
  const year = (lifespan) => Number(((lifespan || '').match(/^\d{4}/) || [])[0]) || null;
  const out = [{ pid: fs.pid, name: fs.name, relation: 'person', gender: fs.gender, year: year((fs.birth || fs.christening || {}).date) }];
  const add = (p, relation) => {
    if (p && p.pid && !out.some((o) => o.pid === p.pid)) out.push({ pid: p.pid, name: p.name, relation, gender: p.gender, year: year(p.lifespan), lifespan: p.lifespan });
  };
  add(fs.father, 'father');
  add(fs.mother, 'mother');
  for (const f of fs.families || []) add(f.spouse, 'spouse');
  for (const f of fs.families || []) for (const c of f.children || []) add(c, 'child');
  return out;
}

// Which record person is the FS person: the anchor (the search hit), or, from the
// toolbar icon, the record person with the FS person's given name (the anchor first)
function findSelf(people, fs, trusted) {
  const anchor = people.find((p) => p.current);
  if (trusted || !fs) return anchor || null;
  const given = splitName(fs.name).given;
  if (anchor && hasGivenName(anchor, given)) return anchor;
  return people.find((p) => hasGivenName(p, given)) || null;
}

// What the record says against the FS person being the record person opened: buried
// before this record (a father a year before his child's baptism), or, as a baptism's
// child, christened more than a year from it or born years from it, a child named
// after a brother who died ("was buried 6 March 1753"), or anyone else born more than
// FAR_BIRTH years from the record's age or birth year; '' when nothing does
// (ages in the church books are often a few years off, seldom this many)
const FAR_BIRTH = 8;
function selfContradicted(record, person, fs) {
  if (!record || !person || !fs) return '';
  const at = String(record.recordDate || '').match(/^(\d{4})(?:-(\d\d)-(\d\d))?/);
  if (!at) return '';
  const year = Number(at[1]);
  const day = at[2] ? Date.UTC(year, at[2] - 1, at[3]) : null;
  const dayOf = (d) => (d && d.exact ? Date.UTC(d.year, d.month - 1, d.day) : null);
  const kind = roleKind(person);
  const fact = (key) => (fs[key] && fs[key].date ? { text: fs[key].date, date: parseFsDate(fs[key].date) } : null);
  const dead = [['death', 'died {date}'], ['burial', 'was buried {date}']].map(([key, text]) => ({ f: fact(key), text }))
    .find((d) => d.f && d.f.date && d.f.date.year);
  if (dead && kind !== 'deceased') {
    const spare = kind === 'father' ? 1 : 0;
    const d = dead.f.date;
    if (d.year + spare < year || (!spare && d.year === year && day && dayOf(d) && dayOf(d) < day)) return t(dead.text, { date: dead.f.text });
  }
  if (record.recordTypeInfo && record.recordTypeInfo.prefix === 'pd' && kind === 'child') {
    const chr = fact('christening');
    if (chr && chr.date && day && dayOf(chr.date) && Math.abs(dayOf(chr.date) - day) > 366 * 86400000) return t('was christened {date}', { date: chr.text });
    const born = fact('birth');
    if (born && born.date && born.date.year && Math.abs(born.date.year - year) > 2) return t('was born {date}', { date: born.text });
  } else {
    const here = birthYearOf(person, record);
    const born = fact(fs.birth && fs.birth.date ? 'birth' : 'christening');
    if (here && born && born.date && born.date.year && Math.abs(born.date.year - here) > FAR_BIRTH) {
      return t('was born {date}, the person in the record about {year}', { date: born.text, year: here });
    }
  }
  return '';
}

// The one record person besides `self` who has the FS person's given name and
// surname (a patronymic of the same father, else the same word), is old enough for
// their role (MIN_AGE) and whom the record doesn't contradict (selfContradicted())
function namesakeSelf(record, people, self, fs, chosen = {}) {
  const name = splitName(stripNameVariants(fs.name));
  if (!name.surname) return null;
  const born = treeYear(fs);
  const recordYear = recordYearOf(record);
  const sameSurname = (word) => {
    const a = fold(word || ''), b = fold(name.surname);
    if (!a) return false;
    if (isPatronymic(a) && isPatronymic(b)) return sameFather(patronymicBase(a), patronymicBase(b));
    return a === b;
  };
  const fits = people.filter((p) => p !== self && !(p.key in chosen) && hasGivenName(p, name.given) &&
    sameSurname(splitName(stripNameVariants(p.name)).surname) && !selfContradicted(record, p, fs) &&
    !(born && recordYear && MIN_AGE[p.roleEnglish] && recordYear - born < MIN_AGE[p.roleEnglish]));
  return fits.length === 1 ? fits[0] : null;
}

// The FS person's brothers and sisters, from the parents' FS pages when read (`trees`)
function siblingsOf(fs, trees) {
  const out = [];
  for (const parent of fs ? [fs.father, fs.mother] : []) {
    const tree = parent && parent.pid && (trees || {})[parent.pid];
    for (const f of (tree && tree.families) || []) {
      for (const c of f.children || []) if (c.pid && c.pid !== fs.pid && !out.some((o) => o.pid === c.pid)) out.push(c);
    }
  }
  return out;
}

// The FS person's brothers (or sisters) the record person `self` could be about as well:
// the same sex, a similar given name, alive and of age for the role, and a birth year as
// near the record's as the FS person's (a year's leeway for an age). Without a birth year
// in the record, the names tell. None when the record names the FS person's own spouse,
// a child of theirs of that age, or, in a burial, only they died that year. `relatives`:
// relativesInRecord()'s of `self`
function siblingsLike(record, self, fs, trees, relatives) {
  const siblings = siblingsOf(fs, trees);
  if (!siblings.length) return [];
  const given = (tree) => splitName(stripNameVariants(tree.name)).given;
  const fit = (tree) => givenFit(self, given(tree)) || (givenNameFit(self, tree) ? 1 : 0);
  const families = fs.families || [];
  if (families.some((f) => f.spouse && relatives.spouse.some((p) => hasGivenName(p, given(f.spouse))))) return [];
  if (families.some((f) => (f.children || []).some((c) => relatives.child.some((p) => {
    const here = birthYearOf(p, record), there = treeYear(c);
    return here && there && Math.abs(here - there) <= 2 && givenFit(p, given(c)) === 2;
  })))) return [];
  const recordYear = recordYearOf(record);
  const kind = roleKind(self);
  const diedIn = (tree) => {
    const own = parseFsDate(((tree.death && tree.death.date ? tree.death : tree.burial) || {}).date);
    return (own && own.year) || Number((String(tree.lifespan || '').match(/[–-]\s*(\d{4})/) || [])[1]) || null;
  };
  const buried = (tree) => kind === 'deceased' && recordYear && diedIn(tree) && Math.abs(diedIn(tree) - recordYear) <= 1;
  const here = birthYearOf(self, record);
  const leeway = /^\d{1,3}\b|calculated|\*/.test(String(self.birthYear || '').trim()) ? 1 : 0;
  const off = (tree) => (here && treeYear(tree) ? Math.abs(treeYear(tree) - here) : null);
  const mine = { fit: fit(fs), off: off(fs) };
  return siblings.filter((c) => {
    if (fs.gender && c.gender && fs.gender.toLowerCase() !== c.gender.toLowerCase()) return false;
    const its = { fit: fit(c), off: off(c) };
    if (!its.fit || its.off > FAR_BIRTH) return false;
    if (recordYear) {
      const died = diedIn(c), born = treeYear(c);
      if (kind === 'deceased' ? died && Math.abs(died - recordYear) > 1 : died && died + (kind === 'father' ? 1 : 0) < recordYear) return false;
      if (born && recordYear - born < (MIN_AGE[self.roleEnglish] || 0)) return false;
    }
    if (buried(fs) && !buried(c)) return false;
    if (its.off === null || mine.off === null) return its.fit >= mine.fit;
    return its.off < mine.off || (its.off <= mine.off + leeway && its.fit >= mine.fit);
  });
}

// Suggested pairs {key: pid}: the FS person, and the relatives the record names (by
// relativesInRecord() from the FS person's entry) with an FS relative's given name
// (children by the best fitting given name and birth year ±2, and the sex where both
// tell it: givenFit(), childSex()). A single father, mother or spouse in a church
// book with another name isn't paired (a second wife, a namesake), but named in the
// hint, since DA's transcriptions of names can be far off; in a census, where the
// head and spouse could be either parent, only names count. Then the same from each
// paired relative's entry with their own FS family, once read (`trees`): a marriage's
// bride's father through the FS wife. `need`: the paired relatives whose families
// could pair someone still unpaired whom only their entry names as a relative.
// The FS person isn't paired when the record speaks against them (selfContradicted()) or
// a brother or sister fits about as well (siblingsLike(), once a parent's page is read).
// `chosen` {key: pid}: the rows the user paired by hand ('' not attached), which stand
// and are paired from like the others (the bride chosen as the FS wife by hand).
function suggestPairs(record, people, self, fs, trees = {}, chosen = {}) {
  const pairs = {};
  const why = {};
  if (!fs) return { pairs, why, need: [] };
  const census = record.recordTypeInfo && record.recordTypeInfo.type === 'census';
  const used = new Set();
  const blocked = new Set();
  for (const [key, pid] of Object.entries(chosen)) {
    if (pid) { pairs[key] = pid; used.add(pid); } else blocked.add(key);
  }
  // The record against the FS person (buried before this baptism): not paired, but
  // their parents are still the record person's, and the parents' FS families, read
  // as `need`, can pair the namesake brother or sister who fits
  const open = self && !(self.key in chosen) && !used.has(fs.pid);
  let against = open && !census ? selfContradicted(record, self, fs) : '';
  // Opened on a namesake (the child Halvor, FS's Halvor Larsen his father):
  // the record person of the FS person's full name whom nothing contradicts is them
  const namesake = against ? namesakeSelf(record, people, self, fs, chosen) : null;
  if (namesake) { self = namesake; against = ''; }
  const relativesOf = (person) => {
    const view = { ...record, people: people.map((p) => ({ ...p, current: p === person })) };
    const found = relativesInRecord(view);
    const back = (p) => people[view.people.indexOf(p)];
    return Object.fromEntries(Object.entries(found).map(([k, list]) => [k, list.map(back)]));
  };
  // A brother of a similar name who fits about as well: neither is paired, the user
  // chooses (a marriage opened from the elder of two brothers went to him)
  const alike = open && !census && !against ? siblingsLike(record, self, fs, trees, relativesOf(self)).filter((c) => !used.has(c.pid)) : [];
  if (alike.length) {
    const named = (tree) => stripNameVariants(tree.name) + ' (' + (treeYear(tree) ? t('b.') + ' ' + treeYear(tree) + ', ' : '') + tree.pid + ')';
    why[self.key] = t('could be {names}, of the same parents: not paired; choose the one the record is about', { names: [fs, ...alike].map(named).join(t(' or ')) });
    blocked.add(self.key);
    used.add(fs.pid);
  } else if (open) {
    if (!against) pairs[self.key] = fs.pid;
    why[self.key] = against ? t('FamilySearch {name} {what}: not paired; choose them if it\'s the same person', { name: stripNameVariants(fs.name), what: against })
      : t('the FamilySearch person');
    used.add(fs.pid);
  }
  // From one paired person's entry, with their FS family
  const pairFrom = (person, tree, own = tree === fs) => {
    const found = relativesOf(person);
    const reason = (text) => (own ? text : t('{why} (of {name} in FamilySearch)', { why: text, name: tree.name }));
    const pair = (p, relative, text) => {
      if (!p || !relative || pairs[p.key] || blocked.has(p.key) || used.has(relative.pid)) return;
      pairs[p.key] = relative.pid;
      why[p.key] = reason(text);
      used.add(relative.pid);
    };
    // Named in the hint, not paired
    const other = (p, relative, relation) => {
      if (pairs[p.key] || why[p.key] || blocked.has(p.key) || used.has(relative.pid)) return;
      const whose = own ? t(relation) : t('{relation} of {name}', { relation: t(relation), name: tree.name });
      why[p.key] = t('FamilySearch {relation} is {name}, another name: choose them if it\'s the same person', { relation: whose, name: relative.name });
    };
    const single = (relation, relative) => {
      if (!relative || !relative.pid) return;
      const candidates = found[relation];
      const byName = candidates.find((p) => hasGivenName(p, splitName(relative.name).given));
      if (byName) pair(byName, relative, t(relation + ', same given name'));
      // DA couldn't read the given name, the surname agrees (report #10)
      else if (!census && candidates.length === 1 && unreadGivenFits(candidates[0], splitName(relative.name))) {
        pair(candidates[0], relative, t(relation + ', no legible given name on DA, same surname'));
      } else if (!census && candidates.length === 1) other(candidates[0], relative, relation);
    };
    single('father', tree.father);
    single('mother', tree.mother);
    const spouses = (tree.families || []).map((f) => f.spouse).filter((x) => x && x.pid);
    for (const x of spouses) {
      const match = found.spouse.find((p) => hasGivenName(p, splitName(x.name).given));
      if (match) pair(match, x, t('spouse, same given name'));
    }
    if (spouses.length === 1 && !census && found.spouse.length === 1) {
      if (unreadGivenFits(found.spouse[0], splitName(spouses[0].name))) pair(found.spouse[0], spouses[0], t('spouse, no legible given name on DA, same surname'));
      else other(found.spouse[0], spouses[0], 'spouse');
    }
    // Each record child with the FS child that fits best: the first given name before a
    // later one (Johan Peder is FS's Johan Peder, not his sister Marte Johanne), then
    // the year; never one of the other sex
    const children = (tree.families || []).flatMap((f) => f.children || []).filter((c) => c.pid);
    for (const child of found.child) {
      const year = birthYearOf(child, record);
      const sex = childSex(child, record);
      let best = null;
      for (const c of children) {
        if (used.has(c.pid) || (sex && c.gender && c.gender !== sex)) continue;
        const born = Number(((c.lifespan || '').match(/^\d{4}/) || [])[0]) || null;
        const fit = givenFit(child, splitName(c.name).given);
        if (!fit || (born && year && Math.abs(born - year) > 2)) continue;
        const off = born && year ? Math.abs(born - year) : 3;
        if (!best || fit > best.fit || (fit === best.fit && off < best.off)) best = { c, fit, off };
      }
      if (best) pair(child, best.c, t(year ? 'child, same given name and birth year' : 'child, same given name'));
    }
    // A child the source gives no name ("!! Halvorsd.*", an unnamed child's burial or
    // baptism): the record can't tell which FS child it is, so the ones it could be are
    // named in the hint, not paired: of the child's sex, born by the burial (for a
    // baptism, that year or the one before), and not dead in another year
    const recordYear = recordYearOf(record);
    const prefix = record.recordTypeInfo && record.recordTypeInfo.prefix;
    for (const child of found.child) {
      if (!namelessInSource(child) || pairs[child.key] || why[child.key] || blocked.has(child.key)) continue;
      const sex = childSex(child, record);
      const could = children.filter((c) => {
        if (used.has(c.pid) || (sex && c.gender && c.gender !== sex)) return false;
        const [born, died] = (String(c.lifespan || '').match(/\b1[5-9]\d\d\b/g) || []).map(Number);
        const dead = /[–-]\s*\d{4}/.test(c.lifespan || '') ? died || null : null;
        if (!recordYear) return true;
        if (prefix === 'pd') return !born || (born >= recordYear - 1 && born <= recordYear);
        if (prefix === 'pg') return (!born || born <= recordYear) && (!dead || Math.abs(dead - recordYear) <= 1);
        return true;
      });
      const names = could.map((c) => stripNameVariants(c.name) + (c.lifespan ? ' (' + c.lifespan + ')' : '')).join(t(' or '));
      why[child.key] = reason(names
        ? t('no name in the source; FamilySearch children it could be: {names}. Choose one if you know which', { names })
        : t('no name in the source, and no FamilySearch child fits'));
    }
  };
  // From the FS person's entry, then outward through the paired relatives whose FS
  // families have been read
  const treeOf = (pid) => (pid === fs.pid ? fs : trees[pid]);
  const done = new Set();
  const from = (p) => {
    const pid = pairs[p.key];
    if (!pid || done.has(pid) || !treeOf(pid)) return false;
    done.add(pid);
    pairFrom(p, treeOf(pid));
    return true;
  };
  const me = people.find((p) => pairs[p.key] === fs.pid);
  if (me) from(me);
  else if (against || alike.length) pairFrom(self, { ...fs, families: [] }, true);  // their parents only
  for (let more = true; more;) {
    more = false;
    for (const p of people) if (from(p)) more = true;
  }
  if (against && pairs[self.key] && !(self.key in chosen)) {
    why[self.key] = t('{why}; not FamilySearch {name}, who {what}', { why: why[self.key], name: stripNameVariants(fs.name), what: against });
  }
  // Someone unpaired whom only their entry reaches (the bride's father: not the
  // groom's), so a baptism's new child doesn't have the mother's family read too
  const reached = new Set(people.filter((p) => done.has(pairs[p.key]))
    .flatMap((p) => Object.values(relativesOf(p)).flat()));
  const need = people.filter((p) => pairs[p.key] && !done.has(pairs[p.key]))
    .filter((p) => Object.values(relativesOf(p)).some((list) => list.some((r) => !pairs[r.key] && !blocked.has(r.key) && !reached.has(r))))
    .map((p) => pairs[p.key]);
  return { pairs, why, need };
}

// A record child's sex: the gender field when the record's fields are the child's own
// (the principal's page of a baptism), else the patronymic or family position
function childSex(person, record) {
  const fields = record.fields || {};
  if (person && person.primary && /^(barn|child)$/i.test(fields.role || '')) {
    if (/^m/i.test(fields.gender || '')) return 'Male';
    if (/^(k|f)/i.test(fields.gender || '')) return 'Female';
  }
  return person ? recordSex(person, record) : '';
}

// --- A census residence ---------------------------------------------------------------
// A residence often holds related households (the old parents on føderaad, a married
// son's family, a lodger who is a brother). Its residents are paired outward from the
// FS person through the tree: the FS person's relatives, then each paired relative's
// own relatives (their tree families, read from FS: `trees`), wherever they live at the
// residence. A relative is paired with a resident of the same given name (one of its
// forms) whose age fits: the FS birth year ±3, and where FS has none, older or younger
// than the relative by 15 years for a parent or child. In the relative's own household
// the roles must fit too (the head's wife isn't paired with an FS daughter); a close
// given name (Astri for Astrid) is paired only with a fitting year and household role.

const treeYear = (t) => Number(((t && (t.lifespan || (t.birth || t.christening || {}).date)) || '').match(/\b1[5-9]\d\d\b/)?.[0]) || null;

// The tree person's relatives: [{tree, rel}] (rel: father, mother, spouse, child)
function treeRelatives(tree) {
  const out = [];
  if (tree.father && tree.father.pid) out.push({ tree: tree.father, rel: 'father' });
  if (tree.mother && tree.mother.pid) out.push({ tree: tree.mother, rel: 'mother' });
  for (const f of tree.families || []) if (f.spouse && f.spouse.pid) out.push({ tree: f.spouse, rel: 'spouse' });
  for (const f of tree.families || []) for (const c of f.children || []) if (c.pid) out.push({ tree: c, rel: 'child' });
  return out.filter((r, i) => out.findIndex((o) => o.tree.pid === r.tree.pid) === i);
}

// 2: a record person has the tree person's given name (or a form of it); 1: a close
// one (the record's name is a stem of FS's: Astri for Astrid); 0: another name
function givenNameFit(person, tree) {
  const given = splitName(stripNameVariants(tree.name)).given;
  if (hasGivenName(person, given)) return 2;
  const first = stripNameVariants(person.name).split(/\s+/)[0] || '';
  return first && given.split(/\s+/).some((g) => nameMatch(g, first) || nameNear(first, g) || illegibleFits(first, g)) ? 1 : 0;
}

// A resident's sex where the record tells it: a woman's patronymic (Olsdatter), the
// family position (hans Kone, deres Søn; the census codes d, s, hm, hf), a woman's
// occupation (Husholderske, Tjenestepige, Telefonistinde), else a man's patronymic
// (Halvorsen) → 'Male', 'Female' or ''. A -sen says nothing from 1865 on: in the towns'
// censuses a wife has her husband's surname and a daughter her father's (Kjersti
// Halvorsen, hm), and a wrong sex keeps a resident from being paired at all.
// (Whole words between letters, not \b, to which ø, å and æ aren't letters: "avdød"
// would end in the code d)
const FEMALE_ROLE = /(?<!\p{L})(kone|hustru|hustrue|hustroe|hustro|datter|dotter|daughter|wife|woman|mother|moder|mor|enke|widow|søster|søstre|sister|pige|tjenestepige|husmor|husmoder|hm|d)(?!\p{L})/iu;
const MALE_ROLE = /(?<!\p{L})(søn|son|fader|far|father|man|mand|husband|husbond|hosbond|huusbond|husbonde|hosbonde|husfader|hf|enkemand|widower|broder|bror|brother|dreng|tjenestedreng|s)(?!\p{L})/iu;
// A compound kin word is the sex of its last part: Søstersøn, Svigersøn, Stedfader;
// Søsterdatter, Sønnekone, Bedstemoder
const MALE_KIN_END = /(?<=\p{L})(søn|sønn|fader|broder)(?!\p{L})/iu;
const FEMALE_KIN_END = /(?<=\p{L})(datter|dotter|moder|søster|kone|hustru)(?!\p{L})/iu;
const FEMALE_WORK = /(pige|inde|inne|erske|kone|enke|jomfru|madame|jordmor|budeie)(?!\p{L})/iu;
const FAMILY_NAMES_FROM = 1865;
function recordSex(person, record) {
  // a bride or groom (not their fathers: "Bride's Father")
  if (/^(brur|brud|bride)$/i.test(person.role || '') || /^bride$/i.test(person.roleEnglish || '')) return 'Female';
  if (/^(brudgom|brudgum|groom)$/i.test(person.role || '') || /^groom$/i.test(person.roleEnglish || '')) return 'Male';
  // A word DA starred ("!! Halvorsd.*") is the transcriber's guess, not the book's: it
  // tells no sex
  const told = stripNameVariants(person.name).split(/\s+/).slice(1).filter((w) => !w.endsWith('*')).map(patronymicSex);
  if (told.includes('Female')) return 'Female';
  const role = foldRole((person.role || '') + ' ' + (person.roleEnglish || '').replace(/\[.*?\]/g, ''));
  const female = FEMALE_ROLE.test(role) || FEMALE_KIN_END.test(role);
  const male = MALE_ROLE.test(role) || MALE_KIN_END.test(role);
  if (female && !male) return 'Female';
  if (male && !female) return 'Male';
  if (FEMALE_WORK.test(foldRole(person.position || ''))) return 'Female';
  const year = Number(((record && record.recordDate) || '').slice(0, 4)) || 0;
  if (told.includes('Male') && !(year >= FAMILY_NAMES_FROM)) return 'Male';
  return '';
}

// Two names with patronymics of different fathers (Ingri Gulbrandsdatter isn't
// Ingrid Larsdr; Lars Jakobsen isn't Lars Halvorsen). Spellings of one father's name
// agree (sameFather()): Halvardsen/Halvorsen, Olsson/Olsen, Torsdatter/Tordsdatter,
// Jonsdatter/Johannesdatter. A farm in the patronymic's place says nothing.
function patronymicClash(recordName, treeName) {
  const pats = (name) => stripNameVariants(name).split(/\s+/).slice(1).filter(isPatronymic)
    .map((w) => patronymicBase(w).toLowerCase()).filter(Boolean);
  const a = pats(recordName), b = pats(treeName);
  if (!a.length || !b.length) return false;
  return !a.some((x) => b.some((y) => sameFather(x, y)));
}

// A record name with the patronymic of a father of this given name (Iver Olsen, Ole)
function patronymicFrom(name, fatherGiven) {
  const base = patronymicBase(patronymicOf(firstWord(stripNameVariants(fatherGiven)))).toLowerCase();
  if (!base) return false;
  return stripNameVariants(name).split(/\s+/).slice(1).filter(isPatronymic).map((w) => patronymicBase(w).toLowerCase())
    .some((x) => sameFather(x, base));
}

// The household of a record person as relativesInRecord() sees it: the household's
// first resident is its head when no family position says otherwise (1865's "hans
// Fader" heading the old parents' household)
function householdRelatives(record, people, me) {
  const members = people.filter((p) => p.household === me.household);
  const view = { ...record, people: members.map((p, i) => ({ ...p, current: p === me,
    roleEnglish: i === 0 && !['head', 'spouse', 'child'].includes(roleKind(p)) ? 'Head of household' : p.roleEnglish })) };
  const found = relativesInRecord(view);
  const back = (list) => list.map((v) => members[view.people.indexOf(v)]);
  return { father: back(found.father), mother: back(found.mother), spouse: back(found.spouse), child: back(found.child) };
}

// --- How the census says the residents are related -----------------------------------
// A family position names a relation to the household's head ("hans Moder", "Konens
// Søster"); a household's first resident with one is related to the residence's first
// household's head instead: 1865's "hans Fader" heading household 02 is the father of
// Halvor Larsen, head of household 01, and his wife ("hans Kone") Halvor's mother. Heads
// that are only "Husbond" or "Logerende" (1801's farm) say nothing of the others.
const KIN_TERMS = [
  ['father', /^(fader|far)$/], ['mother', /^(moder|mor)$/],
  ['child', /^(søn|sønn|datter|dotter|barn|børn|born)$/],
  ['sibling', /^(broder|bror|søster|syster|søskende|sødskende)$/],
  ['kin', /^(sviger\S*|svoger|sted\S+|pleie\S+|foster\S*|sønne\S+|datter\S+|barnebarn|bedste\S+|farbro(de)?r|morbro(de)?r|faster|moster|tante|onkel|nevø|niece|broder\S+|søster\S+|fætter|kusine|frænde|sl(e|æ)gt\S*)$/]
];
function censusKin(person) {
  const role = foldRole(person.role).split(',')[0].replace(/\[.*?\]/g, '').trim().toLowerCase();
  const m = role.match(new RegExp('^(?:(' + REFERRING + '|husbondens|husfaderens|husmoderens|konens|hustruens|mandens)\\s+)?(\\S+)$', 'u'));
  if (!m) return '';
  for (const [kind, re] of KIN_TERMS) if (re.test(m[2])) return /^(konens|hustruens|mandens)$/.test(m[1] || '') ? 'kin' : kind;
  return '';
}

// The relations the census states: [{a, rel, b}] (a is b's rel). The residence's
// first household is the one with the lowest number (else the record's own).
function residenceKin(people) {
  const households = [...new Set(people.map((p) => p.household))];
  const members = (h) => people.filter((p) => p.household === h && p.name);
  const headOf = (h) => members(h).find((p) => roleKind(p) === 'head') || members(h)[0];
  const no = (h) => Number((members(h)[0] || {}).householdNo) || Infinity;
  const main = households.slice().sort((x, y) => no(x) - no(y) || x - y)[0];
  const edges = [];
  for (const h of households) {
    const list = members(h), head = headOf(h);
    list.forEach((p, i) => {
      const kin = censusKin(p);
      if (!kin) return;
      if (i === 0 && h !== main) {
        const ref = headOf(main);
        if (!ref) return;
        edges.push({ a: p, rel: kin, b: ref });
        // The household's others: the head's wife is the other parent, their children
        // the main head's siblings
        const parent = kin === 'father' || kin === 'mother';
        for (const q of list.slice(1)) {
          const k = roleKind(q);
          if (k === 'spouse') edges.push({ a: q, rel: kin === 'father' ? 'mother' : kin === 'mother' ? 'father' : 'kin', b: ref });
          else if (k === 'child') edges.push({ a: q, rel: parent ? 'sibling' : 'kin', b: ref });
        }
      } else if (p !== head && kin !== 'child') {
        edges.push({ a: p, rel: kin, b: head });  // "deres Søn" is roleKind's
      }
    });
  }
  return edges;
}
const kinCache = new WeakMap();
function residenceKinOf(people) {
  if (!kinCache.has(people)) kinCache.set(people, residenceKin(people));
  return kinCache.get(people);
}

// What the census says x is to y: 'father', 'mother', 'parent', 'child', 'sibling', 'kin' or ''
function censusRelation(people, x, y) {
  for (const e of residenceKinOf(people)) {
    if (e.a === x && e.b === y) return e.rel;
    if (e.a === y && e.b === x) return e.rel === 'father' || e.rel === 'mother' ? 'child' : e.rel === 'child' ? 'parent' : e.rel;
  }
  return '';
}

const REL_WORDS = { father: 'father', mother: 'mother', spouse: 'spouse', child: 'child' };
function relWord(rel, gender) {
  if (rel === 'spouse') return /^m/i.test(gender || '') ? 'husband' : /^f/i.test(gender || '') ? 'wife' : 'spouse';
  if (rel === 'child') return /^m/i.test(gender || '') ? 'son' : /^f/i.test(gender || '') ? 'daughter' : 'child';
  return REL_WORDS[rel];
}

// A -sen surname the resident shares with the paired resident of their household, from
// 1865 on: the family's surname (the husband's on his wife, the father's on his
// children), not the resident's own patronymic, so it doesn't clash with FS's
function familySurname(candidate, from, year) {
  if (!(year >= FAMILY_NAMES_FROM) || candidate.household !== from.household) return false;
  const surnames = (p) => stripNameVariants(p.name).toLowerCase().split(/\s+/).slice(1);
  const theirs = surnames(from);
  return surnames(candidate).some((w) => isPatronymic(w) && theirs.includes(w));
}

// How well a resident fits as the tree relative of a paired resident → {score, why} or null
function residentFit(record, people, from, fromTree, candidate, rel, tree) {
  const name = givenNameFit(candidate, tree);
  if (!name) return null;
  // The sex, where both tell it; a close given name needs it (Johanne isn't Johannes)
  const sex = recordSex(candidate, record), fsSex = /^(male|female)$/i.test(tree.gender || '') ? tree.gender : '';
  if (sex && fsSex && sex.toLowerCase() !== fsSex.toLowerCase()) return null;
  if (name === 1 && !(sex && fsSex)) return null;
  const recordYear = recordYearOf(record);
  if (!familySurname(candidate, from, recordYear) && patronymicClash(candidate.name, tree.name)) return null;
  const yc = birthYearOf(candidate, record), yt = treeYear(tree), yf = birthYearOf(from, record);
  let score = name === 2 ? 3 : 1;
  const why = [t('{relation} of {name} in FamilySearch', { relation: t(relWord(rel, tree.gender)), name: stripNameVariants(fromTree.name) }),
    name === 2 ? t('same given name') : t('close given name (FamilySearch: {name})', { name: tree.name })];
  const yearFits = !!(yc && yt);
  if (yearFits) {
    const d = Math.abs(yc - yt);
    if (d > 3) return null;
    score += [3, 3, 2, 1][d];
    why.push(t('birth year {year}', { year: yt }));
  }
  // What the census says of the two (across households too); else the roles in the
  // paired resident's own household
  let roleFits = false;
  const told = censusRelation(people, candidate, from);
  if (told) {
    const wanted = rel === 'father' || rel === 'mother' ? [rel, 'parent'] : [rel];
    if (wanted.includes(told)) roleFits = true;
    else if (told !== 'kin') return null;  // the census says otherwise
    if (candidate.household !== from.household) why.push(t('household no. {n}', { n: candidate.householdNo || '?' }));
  } else if (candidate.household === from.household) {
    const rels = householdRelatives(record, people, from);
    const kinds = Object.keys(rels).filter((k) => rels[k].includes(candidate));
    const wanted = rel === 'father' || rel === 'mother' ? ['father', 'mother'] : [rel];
    if (kinds.some((k) => wanted.includes(k))) roleFits = true;
    else if (kinds.length) return null;  // another relation in the household
  } else {
    why.push(t('household no. {n}', { n: candidate.householdNo || '?' }));
  }
  if (roleFits) score += 2;
  // Ages: a parent 15 years older, a child 15 younger, a spouse within 25
  if (yc && yf) {
    if ((rel === 'father' || rel === 'mother') && yc > yf - 15) return null;
    if (rel === 'child' && yc < yf + 15) return null;
    if (rel === 'spouse' && Math.abs(yc - yf) > 25) return null;
  }
  // A spouse: both grown up at the census, and in the same household or of FS's year
  // (a five-year-old in another household isn't the wife, whatever her name)
  if (rel === 'spouse') {
    if (recordYear && ((yc && recordYear - yc < 16) || (yf && recordYear - yf < 16))) return null;
    if (!yearFits && !roleFits) return null;
  }
  if (name === 1 && !(yearFits && roleFits)) return null;
  // Only the name and plausible ages: in the paired resident's household; elsewhere at
  // the residence the year, the census or the patronymic must tell (Iver Olsen, a
  // lodger, son of Lars Halvorsen in the next household)
  const named = (rel === 'father' && patronymicFrom(from.name, candidate.name)) ||
    (rel === 'child' && /^m/i.test(fromTree.gender || '') && patronymicFrom(candidate.name, from.name));
  if (named && !yearFits && !roleFits) why.push(t('patronymic'));
  if (!yearFits && !roleFits && !(yc && yf && (candidate.household === from.household || named))) return null;
  return { score, why: why.join(', ') };
}

// Pairs for a census residence {pairs, why, need}: `people` are all the residents
// (with `household`), `trees` the known tree persons by PID (the FS person's and
// relatives' families). `need` are paired relatives whose families aren't known yet,
// while residents are left unpaired.
// A resident's census age against the age FS's full birth date gives on census day
// (countDay()): {off, here, fs}, or null without an age or an exact FS date. With
// them, more than a year off rules the resident out as the FS person
function ageOff(person, record, tree) {
  const age = String(person.birthYear || '').trim().match(/^(\d{1,3})\b/);
  const born = parseFsDate(((tree && tree.birth) || {}).date);
  const on = countDay(true, record.recordDate);
  if (!age || !born || !born.exact || !on) return null;
  const fs = ageOn(on, born), here = Number(age[1]);
  return { off: Math.abs(here - fs), here, fs };
}

function suggestResidencePairs(record, people, fs, trees, trusted) {
  const pairs = {}, why = {}, need = [];
  if (!fs) return { pairs, why, need };
  const known = (pid) => (pid === fs.pid ? fs : trees[pid]) || null;
  const used = new Set();
  const paired = new Set();
  const take = (person, tree, reason) => {
    pairs[person.key] = tree.pid;
    why[person.key] = reason;
    used.add(tree.pid);
    paired.add(person);
  };
  // The relatives of one paired resident, best fits first
  const pairAround = (from, fromTree, dry) => {
    const options = [];
    for (const { tree, rel } of treeRelatives(fromTree)) {
      if (used.has(tree.pid)) continue;
      for (const candidate of people) {
        if (paired.has(candidate) || candidate === from) continue;
        const fit = residentFit(record, people, from, fromTree, candidate, rel, tree);
        if (fit) options.push({ candidate, tree, ...fit });
      }
    }
    options.sort((a, b) => b.score - a.score);
    const got = [];
    const takenHere = new Set(), treesHere = new Set();
    for (const o of options) {
      if (takenHere.has(o.candidate) || treesHere.has(o.tree.pid)) continue;
      takenHere.add(o.candidate);
      treesHere.add(o.tree.pid);
      got.push(o);
    }
    if (!dry) for (const o of got) take(o.candidate, o.tree, o.why);
    return got;
  };

  // The FS person: the anchor when it is theirs (a search hit) and the record doesn't
  // contradict FS, else the resident with their given name, birth year and patronymic
  // (FS's, or the FS father's) around whom their family fits best
  const year = treeYear(fs);
  const fsSex = /^(male|female)$/i.test(fs.gender || '') ? fs.gender : '';
  const fsNames = [fs.name, fs.father ? splitName(fs.name).given + ' ' + patronymicOf(fs.father.name, fsSex) : ''].filter(Boolean);
  const contradicts = (p) => {
    const y = birthYearOf(p, record), sex = recordSex(p, record), age = ageOff(p, record, fs);
    if (age && age.off > 1) return t('age {age} on census day, here {here}', { age: age.fs, here: age.here });
    if (!age && year && y && Math.abs(y - year) > 3) return t('b. {year}, here b. about {here}', { year, here: y });
    if (sex && fsSex && sex.toLowerCase() !== fsSex.toLowerCase()) return t('{fs}, here {here}', { fs: t(fsSex).toLowerCase(), here: t(sex).toLowerCase() });
    if (fsNames.some((n) => patronymicClash(p.name, n))) return t('another patronymic');
    // another given name altogether (the page of the residence's first resident
    // opened for FS's man of another name), unless DA couldn't read it
    const first = firstWord(stripNameVariants(p.name));
    if (first && !unreadableWord(first) && !givenNameFit(p, fs)) return t('another given name');
    return '';
  };
  const anchor = people.find((p) => p.current);
  const fits = people.filter((p) => givenNameFit(p, fs) === 2 && !contradicts(p));
  // A trusted anchor stays when no one else fits, but not when FS's full birth date
  // makes their age on census day more than a year off
  const ageRules = (p) => { const age = ageOff(p, record, fs); return !!age && age.off > 1; };
  const candidates = trusted && anchor && (!contradicts(anchor) || (!fits.length && !ageRules(anchor))) ? [anchor] : fits;
  let self = null, best = -Infinity;
  for (const c of candidates) {
    paired.add(c);
    const y = birthYearOf(c, record), age = ageOff(c, record, fs);
    const n = pairAround(c, fs, true).reduce((s, o) => s + o.score, 0) + (age ? 3 - age.off : year && y ? 3 - Math.abs(y - year) : 0) + (c.current ? 0.5 : 0);
    paired.delete(c);
    if (n > best) { best = n; self = c; }
  }
  if (!self) {
    if (trusted && anchor) why[anchor.key] = t('the record opened, but FamilySearch {fs} is {what}: not paired; choose them if it\'s the same person', { fs: stripNameVariants(fs.name), what: contradicts(anchor) });
    return { pairs, why, need };
  }
  take(self, fs, t('the FamilySearch person'));
  // The opened record person, who the search took for the FS person, but isn't
  if (trusted && anchor && self !== anchor) {
    why[anchor.key] = t('the record opened, but FamilySearch {fs} is {what}; paired with {name} instead', {
      fs: stripNameVariants(fs.name), what: contradicts(anchor),
      name: stripNameVariants(self.name) + (self.householdNo ? ', ' + t('household no. {n}', { n: self.householdNo }) : '')
    });
  }

  // Outward through the tree: each paired resident's relatives, while their tree
  // families are known
  const queue = [{ person: self, tree: fs }];
  while (queue.length) {
    const { person, tree } = queue.shift();
    for (const o of pairAround(person, tree, false)) {
      const theirs = known(o.tree.pid);
      if (theirs) queue.push({ person: o.candidate, tree: theirs });
      else need.push(o.tree.pid);
    }
  }
  hintOthers(record, people, paired, why, (pid) => (pid === fs.pid ? fs : trees[pid]) || null, pairs);
  const left = people.some((p) => !paired.has(p) && p.name);
  return { pairs, why, need: left ? need : [] };
}

// The parents and spouse of a paired resident in their own household whom FS has
// otherwise (another name, or another age: Halvor Moen, 66, for an FS father born 1762)
// are named in the hint, not paired: the record or the tree may be wrong
function hintOthers(record, people, paired, why, known, pairs) {
  for (const person of people) {
    const tree = paired.has(person) ? known(pairs[person.key]) : null;
    if (!tree) continue;
    const rels = householdRelatives(record, people, person);
    const fsOf = { father: tree.father ? [tree.father] : [], mother: tree.mother ? [tree.mother] : [],
      spouse: (tree.families || []).map((f) => f.spouse).filter(Boolean) };
    for (const rel of ['father', 'mother', 'spouse']) {
      const sexWanted = rel === 'father' ? 'Male' : rel === 'mother' ? 'Female' : '';
      const here = rels[rel].filter((p) => !paired.has(p) && !why[p.key] && (!sexWanted || recordSex(p, record) === sexWanted));
      if (here.length !== 1 || fsOf[rel].length !== 1) continue;
      const fsRel = fsOf[rel][0], p = here[0];
      const y = birthYearOf(p, record), fy = treeYear(fsRel);
      const word = t('{relation} of {name}', { relation: t(relWord(rel, fsRel.gender)), name: stripNameVariants(tree.name) });
      const fsName = fsRel.name + (fy ? ', ' + t('b.') + ' ' + fy : '');
      why[p.key] = !givenNameFit(p, fsRel)
        ? t('FamilySearch {relation} is {name}, another name: choose them if it\'s the same person', { relation: word, name: fsName })
        : patronymicClash(p.name, fsRel.name)
          ? t('FamilySearch {relation} is {name}, another patronymic: choose them if it\'s the same person', { relation: word, name: fsName })
          : t('FamilySearch {relation} is {name}; here b. about {year}: choose them if it\'s the same person', { relation: word, name: fsName, year: y || '?' });
    }
  }
}

// The tree persons to choose from: the FS person's family, then each read relative's
// (labelled by whose they are: "wife of Halvor Larsen"); the FS person's brothers and
// sisters as such
function treePool(fs, trees) {
  const out = treeFamily(fs);
  for (const c of siblingsOf(fs, trees)) {
    if (out.some((o) => o.pid === c.pid)) continue;
    out.push({ pid: c.pid, name: c.name, relation: /^m/i.test(c.gender || '') ? 'brother' : /^f/i.test(c.gender || '') ? 'sister' : 'sibling',
      gender: c.gender, year: treeYear(c), lifespan: c.lifespan });
  }
  for (const tree of Object.values(trees || {})) {
    if (!tree || !tree.pid || (fs && tree.pid === fs.pid)) continue;
    for (const { tree: other, rel } of treeRelatives(tree)) {
      if (!out.some((o) => o.pid === other.pid)) {
        out.push({ pid: other.pid, name: other.name, relation: t('{relation} of {name}', { relation: t(relWord(rel, other.gender)), name: tree.name }),
          gender: other.gender, year: treeYear(other), lifespan: other.lifespan });
      }
    }
  }
  return out;
}

// The tags a record gives a person (they can be changed before attaching)
function defaultTags(type, kind) {
  if (type === 'birth_baptism') return kind === 'child' ? ['Name', 'Gender', 'Birth', 'Christening'] : ['Name'];
  if (type === 'death_burial') return kind === 'deceased' ? ['Name', 'Death', 'Burial'] : ['Name'];
  if (type === 'census') return ['Name', 'Gender', 'Residence'];
  return ['Name'];
}

// (whole phrases, for the translations: "this baptism", "denne dåpen")
const RECORD_WORDS = {
  birth_baptism: 'this baptism', marriage: 'this marriage', death_burial: 'this burial', confirmation: 'this confirmation',
  census: 'this census', emigration: 'this emigration', out_migration: 'this moving record', in_migration: 'this moving record',
  probate: 'this probate'
};

// A DA role in the user's language: the English one, or in Norwegian a translation of
// it, else DA's own Norwegian word ("Barn", "Hosbonde")
function roleText(person) {
  const english = person.roleEnglish || '';
  if (english && (uiLanguage() === 'en' || hasTranslation(english))) return t(english);
  return person.role || english;
}

// The reason for attaching, as FS asks for one: "Father in the baptism of Ole (1845),
// Digitalarkivet pd00000012345678."
function defaultReason(record, person) {
  const role = roleText(person) || t('Named');
  const what = t(RECORD_WORDS[record.recordTypeInfo && record.recordTypeInfo.type] || 'this record');
  const year = ((record.recordDate || '').match(/^\d{4}/) || [])[0];
  // A census: where ("at Bakken nedre, Nordlien")
  const census = record.census || {};
  const where = [census.residence, census.district].filter(Boolean).join(', ');
  return t('{role} in {record}', { role, record: what }) + (year ? ' (' + year + ')' : '') + (where ? ' ' + t('at {place}', { place: where }) : '') +
    ' ' + t('on Digitalarkivet, {id}.', { id: record.permanentId || record.url });
}

// Surnames to offer for a person recorded by given name only: the father's
// patronymic (from the record's father, by the sex the record or the paired FS person
// gives; both when neither does), and the paired FS person's own name
function surnameSuggestions(person, people, record, tree) {
  const name = stripNameVariants(person.name);
  if (!name || nameParts(name, { givenOnly: givenNamesOnly(person, record) }).surname) return [];
  const out = [];
  if (tree && tree.name && tree.name.split(/\s+/).length > 1 && hasGivenName(person, splitName(tree.name).given)) {
    out.push({ name: tree.name, label: t('FamilySearch name') });
  }
  if (roleKind(person) === 'child' && record.recordTypeInfo && record.recordTypeInfo.type !== 'census') {
    const father = people.find((p) => roleKind(p) === 'father' && p.name);
    if (father) {
      const own = person.primary ? (record.fields || {})['gender'] : '';  // the fields are the primary person's
      const sex = tree && tree.gender ? tree.gender : /^m/i.test(own || '') ? 'Male' : /^(k|f)/i.test(own || '') ? 'Female' : '';
      for (const s of sex ? [sex] : ['Male', 'Female']) {
        const pat = patronymicOf(stripNameVariants(father.name), s);
        if (pat && !out.some((o) => o.name === name + ' ' + pat)) out.push({ name: name + ' ' + pat, label: t('father\'s patronymic') });
      }
    }
  }
  return out;
}

// --- Loading --------------------------------------------------------------------------

// The record from DA: the page `rec` (a search hit, the FS person's own entry), and
// for the source fields the principal's page of it (the baptized child's, ...)
async function loadFromDA(rec) {
  const read = async (url) => {
    const doc = new DOMParser().parseFromString(await fetchResultPage(url, false), 'text/html');
    await loadMoreResidents(doc, (more) => fetchResultPage(more, false));  // a census's residents past the 50th
    return extractRecord(doc, url);
  };
  const open = await read(rec);
  if (open.error) throw new Error(open.error);
  let record = open;
  if (open.principalUrl) {
    try {
      const principal = await read(open.principalUrl);
      if (!principal.error) record = principal;
    } catch (e) { console.warn('arkivet2fs: could not read the principal page ' + open.principalUrl, e); }
  }
  const openPerson = open.people.find((p) => p.current) || null;
  return { record, openPerson, anchorId: openPerson ? openPerson.id : '' };
}

async function loadDraft(key) {
  const stored = (await chrome.storage.session.get(key))[key];
  if (!stored) throw new Error(t('The record is no longer here. Click the extension icon on the DA page again.'));
  const openPerson = stored.openPerson || null;
  return { record: stored, openPerson, anchorId: openPerson ? openPerson.id : stored.primaryPersonId };
}

async function storedPerson(pid) {
  if (!pid) return null;
  try { return (await chrome.storage.local.get('person:' + pid))['person:' + pid] || null; } catch (e) { return null; }
}

async function recentPersons() {
  try {
    const { persons = [] } = await chrome.storage.local.get('persons');
    return persons;
  } catch (e) { return []; }
}

// --- Page -----------------------------------------------------------------------------

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (value === true) node.setAttribute(key, '');
    else if (value !== false && value != null) node.setAttribute(key, value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

const state = { record: null, parallel: null, transcription: null, people: [], fs: null, trees: {}, rows: [], running: false, trusted: false, fsCheck: null, books: [''] };
const $ = (id) => document.getElementById(id);

function relationLabel(tree) {
  return tree.name + ' (' + (tree.relation === 'person' ? t('FamilySearch person') : t(tree.relation)) +
    (tree.year ? ', ' + t('b.') + ' ' + tree.year : '') + ') · ' + tree.pid;
}

// --- The record person beside the tree person -----------------------------------------
// As FS's Source Linker shows them: what the record says of the person (DA) and what FS
// has of the tree person paired (their own page, read from FS: state.details; until then
// the family card's lifespan), fact by fact, the agreements and differences marked.

const FACTS = ['Name', 'Sex', 'Birth', 'Christening', 'Confirmation', 'Marriage', 'Residence', 'Emigration', 'Death', 'Burial', 'Occupation'];

// "1845-04-06" → { year, month, day }; "1801" → { year }
function daDateParts(text) {
  const m = String(text || '').match(/^(1[5-9]\d\d|20\d\d)(?:-(\d{1,2}))?(?:-(\d{1,2}))?/);
  return m ? { year: Number(m[1]), month: m[2] ? Number(m[2]) : null, day: m[3] ? Number(m[3]) : null } : null;
}
// The year of the record's date, null without one
const recordYearOf = (record) => (daDateParts(record && record.recordDate) || {}).year || null;
// A date as FS writes it: "6 April 1845", "April 1845", "1845"
function dateText(d) {
  if (!d || !d.year) return '';
  return d.month ? formatDate(d.year, d.month, d.day) : String(d.year);
}
// A baptism dated before the birth it records (DA's "Date of birth: 07-29", "Birth
// year: 1892", baptized "1892-03-12"): a slip of one of the two years, the clerk's (a
// church book copied from the other) or a transcriber's. The baptism's day in the first
// year that puts it after the birth ({year, month, day}); null when it comes after it,
// or either lacks a day.
function baptismAfterBirth(baptized, born) {
  const full = (d) => Boolean(d && d.year && d.month && d.day);
  if (!full(baptized) || !full(born)) return null;
  const key = (d) => d.year * 10000 + d.month * 100 + d.day;
  if (key(baptized) >= key(born)) return null;
  const year = born.year + (baptized.month * 100 + baptized.day < born.month * 100 + born.day ? 1 : 0);
  return { year, month: baptized.month, day: baptized.day };
}
// The other reading: the birth's day in the last year that puts it before the baptism
function birthBeforeBaptism(born, baptized) {
  return { year: baptized.year - (born.month * 100 + born.day > baptized.month * 100 + baptized.day ? 1 : 0), month: born.month, day: born.day };
}
// A baptized child's baptism dated before the birth (the record's own date of birth,
// else FS's full date): which year is the slip only the scan or other evidence tells,
// so both readings are kept for the user to choose from (slipChoice()): the baptism a
// year later (`baptism`, the birth as written) or the birth earlier (`birth`, the
// baptism as written); `born`, `baptized` as written, `fromFs` when the birth is FS's.
// Null: no clash.
function dateSlip(person, record, full, da = recordFacts(person, record)) {
  const c = da.Christening;
  if (!c) return null;
  const own = da.Birth && da.Birth.date && da.Birth.date.day ? da.Birth.date : null;
  const fsBorn = !own && full && full.birth && parseFsDate(full.birth.date || '');
  const born = own || (fsBorn && fsBorn.exact ? fsBorn : null);
  const baptism = baptismAfterBirth(c.date, born);
  return baptism && { baptized: c.date, born, fromFs: !own, baptism, birth: birthBeforeBaptism(born, c.date) };
}
// FS's christening (`fs`, parsed) on the day of birth the record gives, where the record
// gives the baptism's year alone (the record's christening `c`, its `bornOn` from
// recordFacts()): the birth date copied into the christening, not a baptism on the day
// of birth, so the record's year is offered (factAdditions()) and the christening is
// near at best (compareFact()), never FS's day under this source
function birthDayChristening(c, fs) {
  const born = c && c.bornOn;
  return Boolean(born && fs && fs.exact && fs.year === born.year && fs.month === born.month && fs.day === born.day);
}
// The user's reading of a row's slip: 'baptism' (its year is wrong), 'birth', or '' (not sure)
function slipChoice(person) {
  return (state.slipChoices || {})[person.key] || '';
}
// The record's facts by a reading of the slip, the date chosen in its text
function slipReading(da, slip, which) {
  const fact = which === 'baptism' ? 'Christening' : 'Birth';
  if (!da[fact]) return da;
  const date = slip[which];
  return { ...da, [fact]: { ...da[fact], date, year: date.year, approx: false, text: da[fact].text + ' (' + t('read as {date}', { date: dateText(date) }) + ')' } };
}
// The record's facts to compare with FS's: as written, or with a slip by the reading
// chosen, or each of the three while none is (bestMark())
function factReadings(da, person, record, tree) {
  const slip = dateSlip(person, record, tree && fullTree(tree.pid), da);
  if (!slip) return [da];
  const choice = slipChoice(person);
  return choice ? [slipReading(da, slip, choice)] : [da, slipReading(da, slip, 'baptism'), slipReading(da, slip, 'birth')];
}
function bestMark(fact, readings, fs, ...rest) {
  const rank = { same: 3, near: 2, differs: 1 };
  // the readings differ only in these two
  if (fact !== 'Birth' && fact !== 'Christening') readings = readings.slice(0, 1);
  return readings.map((da) => compareFact(fact, da[fact], fs[fact], ...rest)).reduce((a, b) => ((rank[b] || 0) > (rank[a] || 0) ? b : a));
}

// The record's place, from the source title: "Church book from Vågå parish, ..." → Vågå
function recordPlace(record) {
  const title = record.sourceTitle || '';
  const m = title.match(/\bcensus for (?:\d{3,4} )?(.+?)(?: \(|$)/i);
  return sourceParish(title) || (m ? m[1] : '');
}
const joined = (...parts) => parts.filter(Boolean).join(', ');
// The renamed town of the record's parish and its name in the record's year
// (`{code, name}`), or null
function parishTown(record) {
  const code = parishMunicipality(record.sourceTitle);
  if (!code) return null;
  const fs = fsNameOfYear(code, recordYearOf(record));
  if (fs) return { code, name: placeParts(fs)[0] };
  const town = TOWN_NAMES[code] && townIn(code, recordYearOf(record));
  return town ? { code, name: town.name } : null;
}
// The parish's name as the record's year had it: DA names a town's parish by the town's
// present name ("Halden parish"), the town Fredrikshald in 1875
function parishName(record) {
  const name = recordPlace(record);
  const town = parishTown(record);
  return town && foldPlace(name) === foldPlace(municipalityName(town.code)) ? town.name : name;
}

// The title's parish by the town's name of the record's year, as parishName() gives
// it ("… - Fredrikshald parish 1869-1884 (0101P) - Birth, 17 May 1875", "… - Parish
// register (official) for Fredrikshald parish 1845-1856 - …"); the citation keeps DA's
// name of the book, as the archive names it
function titleOfYear(title, record) {
  const town = parishTown(record);
  return town && town.name !== municipalityName(town.code) ? renameParish(title, municipalityName(town.code), town.name) : title;
}
// The title as it was before titleOfYear(): the town's parish by its present name
function presentParishTitle(title) {
  for (const code of new Set([...Object.keys(TOWN_NAMES), ...Object.keys(placeTimelines)])) {
    const names = [...(TOWN_NAMES[code] || []).map(([n]) => n), ...(placeTimelines[code] || []).map((p) => placeParts(p.name)[0])];
    for (const name of new Set(names.filter((n) => n && n !== municipalityName(code)))) {
      const renamed = renameParish(title, name, municipalityName(code));
      if (renamed !== title) return renamed;
    }
  }
  return title;
}
// The title with the parish `from` named `to`: the source title's parish, after " - ",
// "from" or "for" ("Church book from …", "Parish register (official) for …")
function renameParish(title, from, to) {
  return String(title || '').replace(new RegExp('( - |\\bfrom |\\bfor )' + escapeRe(from) + ' parish\\b', 'g'), '$1' + to + ' parish');
}

// The record's parish as FS names it: a parish that is a municipality ("Vågå,
// Oppland, Norway"), else the municipality the parish code in the source title names
// (a parish of Oslo, 0301M…: "Oslo, Norway"), else the parish in the county
function parishPlace(record) {
  const name = cleanPlace(recordPlace(record));
  if (!name) return '';
  const own = fsMunicipality(name, record);
  if (own) return own;
  const code = parishMunicipality(record.sourceTitle);
  if (code && DA_MUNICIPALITIES[code]) return townPlace(code, record);
  return fsPlace(name, record);
}

// Whether the person is the record's open person, whose own fields the record has: by
// their permanent ID, never by an ID that is missing ('' on both)
function isOpenPerson(person, record) {
  const own = (record.people || []).find((p) => p.current);
  return !!own && (own === person || (!!own.id && own.id === person.id));
}

// What the record says of a person: { Fact: { text, date, year, approx, value } }
function recordFacts(person, record) {
  const facts = {};
  const type = (record.recordTypeInfo || {}).type;
  const kind = roleKind(person);
  const recorded = daDateParts(record.recordDate);
  const place = parishName(record);
  const mine = isOpenPerson(person, record);  // the open person: their own fields too
  const fields = mine ? record.fields || {} : {};
  facts.Name = { text: stripNameVariants(person.name) };
  const gender = String(fields.gender || '');
  const sex = /^m/i.test(gender) ? 'Male' : /^(k|f)/i.test(gender) ? 'Female' : childSex(person, record);
  if (sex) facts.Sex = { text: t(sex), value: sex };

  // Birth: the person's own date of birth, else a year (an age gives one about)
  const raw = String(person.birthYear || '').trim();
  const born = (mine ? ownBirthDate(record) : null) || fullBirthDate(raw);
  const year = born ? born.year : birthYearOf(person, record);
  const fromAge = !born && /^\d{1,3}\b/.test(raw);
  const birthPlace = person.birthPlace || fields['birth place'] || fields['place of birth'] || '';
  if (born || raw || birthPlace) {
    const when = born ? dateText(born) || formatDate('', born.month, born.day)
      : fromAge && year ? t('about {year}', { year }) + ' (' + t('age {age}', { age: raw.match(/^\d+/)[0] }) + ')'
        : raw.replace(/\s*\(calculated\)/, '');
    // a clerk's abbreviation of a town in full ("Fhald": Fredrikshald)
    facts.Birth = { text: joined(when, townInFull(birthPlace) || birthPlace), date: born, year, approx: fromAge || /calculated|\*/.test(raw), place: birthPlace };
    // An age, with the day it was counted on (countDay()), for FS's full date
    if (fromAge) Object.assign(facts.Birth, { age: Number(raw.match(/^\d+/)[0]), on: countDay(type === 'census', recorded) });
  }

  // The record's event, for the one it is about
  const event = (label, extra) => { facts[label] = { text: joined(dateText(recorded), place, extra), date: recorded, year: recorded && recorded.year }; };
  if (type === 'birth_baptism' && kind === 'child') {
    event('Christening');
    // a baptism of the year alone: the day of birth, for FS's christening on it (birthDayChristening())
    if (recorded && recorded.year && !recorded.day && born && born.year && born.month && born.day) facts.Christening.bornOn = born;
    // dated before the birth the record gives: one of the years is a slip (dateSlip())
    if (baptismAfterBirth(recorded, born)) facts.Christening.text += ' (' + t('before the birth, {born}', { born: dateText(born) }) + ')';
  } else if (type === 'confirmation' && kind === 'child') event('Confirmation');
  else if (type === 'marriage' && (kind === 'groom' || kind === 'bride')) event('Marriage');
  else if (type === 'death_burial' && kind === 'deceased') {
    event('Burial');
    const died = String(fields['date of death'] || '').match(/^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/);
    // no year of death: the burial's year, or the year before when the day comes after it
    const before = died && recorded && recorded.month && Number(died[2]) * 100 + Number(died[3]) > recorded.month * 100 + (recorded.day || 0);
    const diedYear = Number((died && died[1]) || String(fields['year of death'] || '').match(/\b1[5-9]\d\d\b/)?.[0]) ||
      (died && recorded && recorded.year ? recorded.year - (before ? 1 : 0) : null);
    if (died || diedYear) {
      const d = { year: diedYear, month: died ? Number(died[2]) : null, day: died ? Number(died[3]) : null };
      facts.Death = { text: dateText(d), date: d, year: diedYear };
    }
  } else if (type === 'emigration' && mine) {
    event('Emigration', emigrationDestination(record));
  }
  // Where they lived: a census's residence, else the record's residence of the person
  const census = record.census || {};
  if (type === 'census') {
    facts.Residence = { text: joined(recorded && recorded.year, census.residence, census.district, place), year: recorded && recorded.year };
  } else if (person.residence) {
    facts.Residence = { text: joined(recorded && recorded.year, townInFull(person.residence) || person.residence), year: recorded && recorded.year };
  }
  const occupation = occupationOf(person.position, type === 'marriage', recordSex(person, record) === 'Female');
  if (occupation) facts.Occupation = { text: occupation };
  return facts;
}

// The occupation a position gives: none for a family word or a marital status alone,
// which censuses and church books write in its place (1900's "Søn", "Datter", a
// baptism's "Pige", "Barnet", "Hustru", 1865's "Smedens Kone"), and without a leading
// marital status ("Gift Murerarbeider"), or a betrothed ("Kiæresten", a baptism's mother
// before the wedding); none either for a relation to someone named
// before it, which church books write there ("Serg. Halvor Larsens D.B.", the sergeant's
// boy child; "Husmand Ole Olsens Enke"), also abbreviated: D.B. and P.B. (drengebarn,
// pigebarn), B., S., D., Dr., Dtr., Dat., Hustr. That is the family the tree's links
// hold, and the occupation in it someone else's
const KIN_WORD = '(?:søn|sønn|datter|dotter|barn|barnet|børn|pige|pigen|pigebarn|dreng|drengen|drengebarn|gut|guten|hustru|hustrue|hustr|kone|konen|ugift|ugifte|gift|enke|enkemand|enkemann|kiæreste|kiæresten|kjæreste|kjæresten|kiereste|kieresten)';
// (after the final full stop is dropped: "D.B." is "d.b")
const KIN_ABBREVIATION = '(?:d\\.? ?b|p\\.? ?b|b|s|d|dr|dtr|dat|hustr)';
// In a marriage, "Cop." (copulerede, married), as the book notes the couple's wedding,
// also stands where the position would, and DA can read it "Corp."; not elsewhere,
// where "Corp." is a corporal
const MARRIED_WORD = /^(?:cop|copul|copulerede?|copuleret|copulert|copulirt|corp)$/u;
function occupationOf(position, marriage = false, woman = false) {
  const text = asInSource(position).replace(/^(?:u?gift)\s+(?=\S)/iu, '').trim();
  // a woman's "H." is Hustru, a wife (da_record.js wifePosition())
  const bare = (wifePosition(text, woman) || text).replace(/[.,;:]+$/u, '').replace(/\s+/g, ' ').toLowerCase();
  const kin = new RegExp('^(?:hj\\. ?|(?:hjemmev\\.?|hjemmeværende|' + REFERRING + '|\\p{L}+s) )?' + KIN_WORD + '$', 'iu');
  const relation = new RegExp('(?:^|\\s)\\p{L}+s\\s+(?:' + KIN_WORD + '|' + KIN_ABBREVIATION + ')$', 'iu');
  return !bare || kin.test(bare) || relation.test(bare) || (marriage && MARRIED_WORD.test(bare)) ? '' : text;
}

// The tree person's whole page when known (the FS person, a relative's family read
// for a census, or details read for the comparison), else null
function fullTree(pid) {
  if (!pid) return null;
  if (state.fs && state.fs.pid === pid) return state.fs;
  return (state.trees && state.trees[pid]) || (state.details && state.details[pid]) || null;
}

// What FS has of a tree person: their page's facts, or the family card's lifespan
// ("1810-1880": the birth and death years)
function treeFacts(tree, record) {
  const facts = {};
  if (!tree) return facts;
  const full = fullTree(tree.pid);
  facts.Name = { text: (full || tree).name };
  const gender = (full || tree).gender;
  if (gender) facts.Sex = { text: t(gender), value: gender };
  if (!full) {
    const years = String(tree.lifespan || '').match(/\b1[5-9]\d\d\b|\b20\d\d\b/g) || [];
    const [from, to] = String(tree.lifespan || '').split(/[-–]/);
    if (years.length && /\d{4}/.test(from || '')) facts.Birth = { text: from.trim(), year: Number(from.match(/\d{4}/)[0]) };
    if (/\d{4}/.test(to || '')) facts.Death = { text: to.trim(), year: Number(to.match(/\d{4}/)[0]) };
    return facts;
  }
  const event = (e) => (e && (e.date || e.place) ? { text: joined(e.date, e.place), date: parseFsDate(e.date), place: e.place } : null);
  for (const [fact, key] of [['Birth', 'birth'], ['Christening', 'christening'], ['Death', 'death'], ['Burial', 'burial']]) {
    const f = event(full[key]);
    if (f) facts[fact] = { ...f, year: f.date && f.date.year };
  }
  const recordYear = recordYearOf(record);
  const nearest = (list) => {  // the one nearest the record's year
    const dated = (list || []).filter(Boolean);
    return dated.sort((a, b) => Math.abs(((parseFsDate(a.date) || {}).year || 9999) - recordYear) - Math.abs(((parseFsDate(b.date) || {}).year || 9999) - recordYear))[0];
  };
  const marriages = (full.families || []).filter((f) => f.marriage && (f.marriage.date || f.marriage.place))
    .map((f) => ({ ...f.marriage, spouse: f.spouse && f.spouse.name }));
  const married = nearest(marriages);
  if (married) {
    facts.Marriage = { ...event(married), year: (parseFsDate(married.date) || {}).year };
    if (married.spouse) facts.Marriage.text += ' (' + t('with {name}', { name: married.spouse }) + ')';
  }
  const lived = nearest(full.residences);
  if (lived) {
    facts.Residence = { ...event(lived), year: (parseFsDate(lived.date) || {}).year };
    if (full.residences.length > 1) facts.Residence.text += ' ' + t('(and {n} more)', { n: full.residences.length - 1 });
  }
  const left = nearest(full.emigration);
  if (left) facts.Emigration = { ...event(left), year: (parseFsDate(left.date) || {}).year };
  return facts;
}

// How a record fact compares with FS's: 'same' ✓, 'near' ≈, 'differs' ✗, or '' (no
// comparison: one side doesn't have it, or it isn't compared, as places and occupations).
// A name is the same when the given names agree and the record's is no other name
// than FS's (otherName(), which offers it as an alternate name; with the page read).
// `name`: the row's name as the user edited it, which the additions use too.
function compareFact(fact, da, fs, person, tree, record, name) {
  if (!da || !fs) return '';
  if (fact === 'Name') {
    // (a given name DA couldn't read, "!!", neither agrees nor differs)
    if (/^!!/.test(String(name || stripNameVariants(person.name)).trim())) return '';
    // a PID typed by hand comes without a name: the one on the page read
    const full = tree && fullTree(tree.pid);
    const named = tree && tree.name ? tree : full;
    if (!named || !named.name) return '';
    const fit = givenNameFit(name ? { ...person, name } : person, named);
    if (fit === 2 && record && full && otherName(person, record, full, name)) return 'near';
    return fit === 2 ? 'same' : fit === 1 ? 'near' : 'differs';
  }
  if (fact === 'Sex') return da.value && fs.value ? (da.value === fs.value ? 'same' : 'differs') : '';
  if (!da.year || !fs.year) return '';
  const mark = dateMark(fact, da, fs);
  if (fact === 'Christening' && mark === 'same' && birthDayChristening(da, fs.date)) return 'near';
  // a renamed town under another name than the year's ("Halden, Østfold, Norway" for
  // 1858) is near at best: the linker offers the town of the year
  const place = fs.place && placeText(norwegianSpelling(fs.place));
  return mark === 'same' && place && placeText(fsPlaceOfYear(fs.place, fs.year)) !== place ? 'near' : mark;
}
function dateMark(fact, da, fs) {
  const a = da.date || {}, b = fs.date || {};
  // An age against FS's full birth date: the age on the day it was counted, one off ≈
  if (fact === 'Birth' && da.age != null && da.on && b.exact) {
    const off = Math.abs(da.age - ageOn(da.on, b));
    return off === 0 ? 'same' : off === 1 ? 'near' : 'differs';
  }
  // Both with a day: the same day; else the years, an age's within one
  if (a.day && b.day && a.month && b.month && da.year === fs.year) return a.month === b.month && a.day === b.day ? 'same' : 'near';
  const off = Math.abs(da.year - fs.year);
  if (fact === 'Residence') return off === 0 ? 'same' : '';  // FS's nearest residence may be another year's
  if (off === 0 || (da.approx && off <= 1)) return 'same';
  return off <= 2 || (da.approx && off <= 3) ? 'near' : 'differs';
}

const MARKS = { same: '✓', near: '≈', differs: '✗' };

// The facts table of a row: fact | DigitalArkivet | FamilySearch; the name as the row
// has it (`name`, edited by the user), as the additions take it
function factsTable(person, record, tree, reading, name) {
  const da = recordFacts(person, record);
  if (name) da.Name = { text: name };
  const fs = treeFacts(tree, record);
  // a baptism dated before the birth: by the reading chosen, else by either (dateSlip())
  const readings = tree ? factReadings(da, person, record, tree) : [da];
  const shown = readings[0];
  const head = el('tr', {}, [el('th', {}), el('th', { text: 'DigitalArkivet' }), el('th', { text: 'FamilySearch' })]);
  const rows = FACTS.filter((f) => da[f] || fs[f]).map((f) => {
    const how = bestMark(f, readings, fs, person, tree, record, name);
    const fsCell = el('td', {}, how ? [el('span', { class: 'mark ' + how, text: MARKS[how] + ' ' }), document.createTextNode(fs[f].text)]
      : [document.createTextNode(fs[f] ? fs[f].text : '')]);
    return el('tr', { class: how }, [el('th', { text: t(f) }), el('td', { text: shown[f] ? shown[f].text : '' }), fsCell]);
  });
  const note = !tree ? '' : reading ? t('Reading the details from FamilySearch…')
    : !fullTree(tree.pid) ? t('Only the years are known here; the details could not be read from FamilySearch.') : '';
  if (note) rows.push(el('tr', { class: 'note' }, [el('th', {}), el('td', {}), el('td', { class: 'muted', text: note })]));
  return el('table', { class: 'facts' }, [el('thead', {}, [head]), el('tbody', {}, rows)]);
}

// --- Adding the record's facts to FamilySearch ----------------------------------------
// What a row's record facts could add to the tree person, or change, each with a
// suggested entry the user edits and ticks: [{fact, action, type, title, current,
// value: {date, place, description} or {given, surname}}]. The actions: 'name' (an
// alternate name), 'add' (a fact FS doesn't have) and 'edit' (FS's birth, christening,
// death or burial written over: FS keeps one of each, so the suggestion combines the
// two). Only once the tree person's page is read: the lifespan can't tell what's there.

const VITAL_TYPES = { Birth: 'BIRTH', Christening: 'CHRISTENING', Death: 'DEATH', Burial: 'BURIAL' };
const FS_APPROX = /\b(abt|about|ca|circa|est|estimated|calc|calculated|omkring|omtrent)\b/i;

// A date combining the record's and FS's: the more specific where they agree, the
// record's where they disagree (the same date in the record's form: "23 August 1846"
// for FS's "23 AUG 1846"). A year from an age doesn't replace FS's within three.
function mergeDate(da, approx, fsText) {
  const has = String(fsText || '').trim();
  if (!da || !da.year) return has;
  const mine = fsDateText(da, approx);
  if (!has) return mine;
  const fs = parseFsDate(has);
  if (!fs) return approx ? has : mine;  // FS's before, after or between
  if (approx) return Math.abs(fs.year - da.year) <= 3 ? has : mine;
  if (fs.year !== da.year || (da.month && fs.month && da.month !== fs.month) || (da.day && fs.day && da.day !== fs.day)) return mine;
  const detail = (d) => (d.month ? 1 : 0) + (d.day ? 1 : 0);
  return detail(da) >= detail(fs) ? mine : has;
}
// Whether two dates are one date, perhaps written differently ("23 AUG 1846" and
// "23 August 1846"); "about 1846" isn't 1846
function sameDateText(has, want) {
  const a = String(has || '').trim(), b = String(want || '').trim();
  return a === b || (Boolean(a && b && parseFsDate(a)) && !FS_APPROX.test(a) && !FS_APPROX.test(b) && sameFsDate(a, b));
}

// DA's place name without its marks: "Vågå herred*" → "Vågå", "1029P Audnedal" → "Audnedal"
function cleanPlace(place) {
  return asInSource(place).replace(/\*/g, '').replace(/^\d{3,4}[A-Z]?\s+/, '')
    .replace(/\s+(prgj\.?|prestegjeld|sogn|herred|s\.)$/i, '').trim();
}
// Whether FS's place names the record's (by any of its names: Vaage, Vågå, Vaga),
// also more closely, by a direction word before it: FS's "Ostre Moss" names
// the record's Moss (never the other way round, nor Vestre for Østre)
function placeIn(name, fsText) {
  const words = placeWords(name);
  if (words) return words.every((w) => placeIn(w, fsText));
  const names = new Set(placeAliases(name).flatMap((n) => [foldPlace(n), asciiPlace(n)]));
  const named = (p) => names.has(foldPlace(p)) || names.has(asciiPlace(p));
  return String(fsText || '').split(',').some((part) => {
    const p = part.replace(/\b(church|kirke|kirkested|prestegjeld|parish|sogn|herred|municipality|kommune)\b/gi, '').trim();
    const d = placeDirection(p);
    return named(p) || Boolean(d && named(d.rest));
  });
}
// Whether FS's place names the record's (placeIn()), or has a part the record's is
// a clerk's spelling of ("Ringsager" for Ringsaker, placeSpelling()): that place, not
// a farm to put before it. Never a municipality of DA's own name: placeSpelling()
// takes Larvik for Narvik and Vestre for Østre Gausdal.
function namesPlace(name, fsText) {
  if (placeIn(name, fsText)) return true;
  return !municipalityCodes(name).length && String(fsText || '').split(',').some((part) => placeSpelling(name, part.trim()));
}
// A place's parts joined by ", " ("Vågå,Oppland,Norway" → "Vågå, Oppland, Norway")
const placeText = (place) => String(place || '').split(',').map((p) => p.trim()).filter(Boolean).join(', ');
// A place DA gives as one name written twice, perhaps with a letter after it
// ("Christiansund Christiansund N", the town Kristiansund N): its words, else null
function placeWords(name) {
  const text = String(name || '').trim();
  if (/,/.test(text)) return null;
  const words = text.split(/\s+/).filter((w) => w.replace(/\./g, '').length > 1);
  return words.length > 1 && new Set(words.map(foldPlace)).size === 1 ? [words[0]] : null;
}
// A place combining the record's and FS's: FS's when it names the record's place,
// else the record's in FS's form. A place the record only implies (`weak`: a death in
// the parish of the burial) fills an empty one only. `elsewhere`: a place the record
// names but isn't in (a census's birthplace), so not given the record's county.
// A farm (a place no municipality is named by) goes before FS's municipality ("Holten"
// and FS's "Vågå, Oppland, Norway"), never over a place of FS's that says more or
// names another country; `within`, when given, is the place FS's must name for that
// (a death: the parish, not the town of a hospital). `suggested` is the place to give
// when FS has none.
function mergePlace(daPlace, fsText, record, weak, elsewhere, within, suggested) {
  // FS's own with its Norwegian letters ("Ostfold" → "Østfold")
  const has = norwegianSpelling(fsText);
  const name = cleanPlace(daPlace);
  if (!name) return has;
  if (!has) return suggested || fsPlace(name, record, elsewhere);
  if (weak || namesPlace(name, has)) return has;
  if (!fsMunicipality(name, record, elsewhere)) {
    const parts = has.split(',').map((x) => x.trim());
    const municipal = parts.length <= 3 && parts[parts.length - 1] === 'Norway';
    return municipal && (!within || placeIn(within, has)) ? joined(name, has) : has;
  }
  return fsPlace(name, record, elsewhere);
}

// Whether a place DA writes is a clerk's spelling of a place of FS's: the same consonants
// but for one (one changed, added or left out: "Ringsager" for Ringsaker), both of four
// or more, and the two words alike (Jaro-Winkler 0.85; a farm "Ringstad" in Ringsaker
// differs by two and stays a farm)
function placeSpelling(a, b) {
  const x = skeleton(a), y = skeleton(b);
  if (x.length < 4 || y.length < 4 || Math.abs(x.length - y.length) > 1 || jaroWinkler(a, b) < 0.85) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(i + (short.length === long.length ? 1 : 0)) === long.slice(i + 1);
}

// Whether two farm names are one farm in two spellings: the same consonants, with d
// and t as one (Holden and Holten; clerks wrote a name as it was said)
function sameFarm(a, b) {
  const key = (s) => skeleton(s).replace(/d/g, 't');
  const k = key(a);
  return k.length >= 3 && k === key(b);
}

// Where the deceased died, as the record has it: its place of death, else their
// residence, else the farm in their name (the words after the patronymic are an
// address: "Lars Larsen Holten"), in the birthplace's spelling when that is the same
// farm (DA's "Holten" for the name's "Holden"); '' when none
function deathFarm(person, record) {
  const fields = isOpenPerson(person, record) ? record.fields || {} : {};
  const given = cleanPlace(fields['place of death'] || fields['death place'] || person.residence || '');
  if (given) return given;
  // in a town's church book the word after the patronymic is a family name
  // (Lars Larsen Lindemann), not a farm he died on
  if (townParish(record)) return '';
  const farm = nameParts(stripNameVariants(person.name)).rest;
  if (!farm) return '';
  const born = cleanPlace(person.birthPlace || fields['birth place'] || '');
  return born && sameFarm(farm, born) ? born : farm;
}

// Whether the record's parish is a town's: DA's municipality numbers give a town
// (a kjøpstad or ladested) a number below 11 in its county (Arendal 0903, Oslo 0301),
// a rural municipality 11 and up (Gjerstad 0911)
function townParish(record) {
  const code = parishMunicipality(record.sourceTitle);
  return !!code && Number(code.slice(2)) < 11;
}

// Where a church-book event took place, as FS names it: the record's church when it
// gives one (a municipality of its own, else in the parish), else the parish
function churchPlace(record) {
  const parish = parishPlace(record);
  const church = cleanPlace(record.church);
  // the parish by the name FS has for it: a town's parish (one of Oslo's) is the town
  if (!church || namesPlace(church, parish)) return { name: parish.split(',')[0].trim() || recordPlace(record), place: parish };
  return { name: church, place: fsMunicipality(church, record) || joined(church, parish) };
}

// A name split as FS's form takes it, by splitName() (names.js); the words after the
// surname (a farm, an address) left out. With `fathers` (the record's father's given names), of two
// patronymics the one of that father is the surname ("Astri Pedersdatter Larsdatter",
// father Lars: Larsdatter); with `family` (the tree's surname, not a patronymic), a
// last word that is the family name in another spelling is the surname, the
// patronymic a given name ("Lars Halvorsen Lindeman", FS's Lindemann).
// With `givenOnly` (the record gives given names only, givenNamesOnly()), a name
// without a patronymic is all given names ("Ana Margrethe", not Ana + Margrethe).
function nameParts(name, { fathers = [], family = '', givenOnly = false } = {}) {
  const words = nameWords(name);
  const last = words[words.length - 1];
  const sameWord = (a, b) => fold(a) === fold(b) || nameNear(a, b);
  if (family && words.length > 2 && !isPatronymic(last) && sameWord(last, family)) {
    return { given: words.slice(0, -1).join(' '), surname: last, rest: '' };
  }
  if (givenOnly && !words.slice(1).some(isPatronymic)) return { given: words.join(' '), surname: '', rest: '' };
  // the father's name as a patronymic's base reads it, without its genitive s (Johannes)
  return splitName(name, (w) => fathers.some((f) => [f, f.replace(/s$/i, '')].some((g) => sameFather(patronymicBase(w), g))));
}
// Whether the record names a person by given names only: the principal's own fields
// with a given name and no last name (the fields are the principal's), else a baptized
// child, whom church books name by the given names (DA's Last name field holds a
// surname when the book gives one)
function givenNamesOnly(person, record) {
  const fields = record.fields || {};
  const filled = (v) => !/^[-\s]*$/.test(v || '');
  if (person.primary && filled(fields['given name'] || fields['first name'])) return !filled(fields['last name'] || fields['surname']);
  return roleKind(person) === 'child' && (record.recordTypeInfo || {}).type === 'birth_baptism';
}
// The given names of a person's fathers in the record (a baptism's father, a groom's
// or bride's father), for nameParts()
function recordFathers(person, record) {
  const view = { ...record, people: (record.people || []).map((p) => ({ ...p, current: p.id === person.id })) };
  return relativesInRecord(view).father.map((p) => stripNameVariants(p.name).split(/\s+/)[0]).filter(Boolean);
}
// The tree's family name: the last word of FS's name when it isn't a patronymic
function treeFamilyName(name) {
  const words = String(name || '').split(/\s+/).filter(Boolean);
  const last = words[words.length - 1];
  return words.length > 1 && !isPatronymic(last) ? last : '';
}
const sameNameKey = (name) => String(name || '').toLowerCase().replace(/[.,'"]/g, '').replace(/\s+/g, ' ').trim();
// An occupation's words without the English in brackets: FS's "Snedker" or "Snedker
// [carpenter]" is the record's "Snedker [joiner]"
const occupationKey = (text) => sameNameKey(String(text || '').replace(/\s*\[[^\]]*\]/g, ' '));
// FS's occupations that may be the record's (factAdditions(), onTreeAlready()): in the
// same words (the English aside) of the record's year, at its place or with none
function sameOccupations(list, value) {
  return (list || []).filter((o) => occupationKey(o.description) === occupationKey(value.description) &&
    fsYear(o.date) === fsYear(value.date) && (!String(o.place || '').trim() || sameFsPlace(o.place, value.place)));
}
// FS's occupation that is the record's already: these words as written, at its place
const isRecordsOccupation = (o, value) => sameNameKey(o.description) === sameNameKey(value.description) && sameFsPlace(o.place, value.place);

// The emigrant protocol's place of departure: "Oslo police district, ..." → Oslo; DA
// leaves some titles Norwegian: "Bergen Politidistrikt, ..." → Bergen
function departurePlace(record) {
  const m = String(record.sourceTitle || '').match(/^(.+?)\s+(?:police\s+(?:district|station|chamber)|politi(?:distrikt|kammer|stasjon|mester))/i);
  return m ? m[1].trim() : '';
}
// Where an emigrant went: the record's destination ("Minnesota"), else the protocol's
// own ("Emigrants to America", when the record leaves the destination empty), or ''
function emigrationDestination(record) {
  const fields = record.fields || {};
  const own = fields['destination'] || fields['migrating to'] || '';
  if (own) return own;
  const m = String(record.sourceTitle || '').match(/\bEmigrants to ([^,]+?)(?:,|$)/i);
  return m ? m[1].trim() : '';
}

// The year of an FS date, or null
const fsYear = (text) => (parseFsDate(text) || {}).year || Number((String(text || '').match(/\b1[5-9]\d\d\b|\b20\d\d\b/) || [])[0]) || null;

// The record's name as FS's form takes it ({given, surname}) when FS has it neither as
// the name nor as an alternate one (`full`: the tree person as read), else null. A
// name of FS's given names only (a baptism's "Lars Ole" for FS's Lars Ole Halvorsen)
// has no surname: its last word isn't one, and it's no other name.
function otherName(person, record, full, name) {
  const asWritten = name || stripNameVariants(person.name);
  // (DA's "!!" and "??", missing or illegible in the source, are no name to keep: report
  // #10; nor is a word of two readings, "Even/Sven")
  if (asWritten.split(/\s+/).some((w) => unreadableWord(w) || readingsOf(w).length > 1)) return null;
  // (given names only, as a baptism names the child: kept together, no surname)
  const only = givenNamesOnly(person, record);
  const parts = nameParts(asWritten, { fathers: recordFathers(person, record), family: treeFamilyName(full.name), givenOnly: only });
  const fsGiven = String(full.name || '').split(/\s+/).filter(Boolean).slice(0, -1);
  const givenOnly = fsGiven.length > 0 && asWritten.split(/\s+/).filter(Boolean).every((w) => fsGiven.some((g) => nameMatch(w, g)));
  if ((!parts.surname && !only) || givenOnly) return null;
  const known = [full.name, ...(full.altNames || [])].map(sameNameKey);
  return known.includes(sameNameKey([parts.given, parts.surname].filter(Boolean).join(' '))) ? null : { given: parts.given, surname: parts.surname };
}

// Where a person's residence is, as FS names places ({place, census}): a residence
// that is a town or municipality ("Chr": Kristiania; "Fhald": Fredrikshald) is the
// town, else the farm in the parish ("Bakken nedre, Vågå, Oppland, Norway"; not when
// it is the parish's own name). A record of no parish (the Danish chancery's
// registers) takes the municipality from DA's "Residence normalized" of the open
// person, or of the one living at the same place: "Frederichstad" normalized
// Fredrikstad is the town, of which it is an old spelling (skeleton(): the same
// consonants), another name a farm in it;
// else the residence in Norway. `census`: a census's residence, always in the parish.
function homePlace(home, person, record, parish) {
  const census = home && !namesPlace(home, parish) ? joined(home, parish) : parish;
  if (!home) return { place: parish, census };
  const town = fsMunicipality(home, record);
  if (town) return { place: town, census };
  if (parish) return { place: census, census };
  const open = (record.people || []).find((p) => p.current);
  const fields = record.fields || {};
  const normalized = open && (isOpenPerson(person, record) || cleanPlace(open.residence) === home)
    ? cleanPlace(fields['residence normalized']) : '';
  const municipality = normalized && fsMunicipality(normalized, record, true);
  if (!municipality) return { place: fsPlace(home, record, true), census };
  const same = namesPlace(home, municipality) || skeleton(home) === skeleton(normalized);
  return { place: same ? municipality : joined(home, municipality), census };
}

// `opts`: `ids`, the record's DA permanent IDs (doneIds()), and `reason`, the reason
// written with the changes (additionReason()). A fact FS has from this record (an
// earlier run's: its reason names one of `ids`, fs_person.js fromRecord()) is updated
// on a run again (`refresh`, ticked at first): to the record's values where they
// differ, else its reason alone (`reasonOnly`) when that is another (a new title).
function factAdditions(person, record, tree, name, opts = {}) {
  const full = tree && fullTree(tree.pid);
  if (!full) return [];
  const da = recordFacts(person, record);
  const out = [];
  const place = recordPlace(record);
  const year = recordYearOf(record);
  const kind = (record.recordTypeInfo || {}).type;
  const ids = opts.ids || [];
  const ours = (f) => Boolean(f && f.from && ids.includes(f.from.id));
  const stale = (f) => reasonFrom(f.from.reason) !== reasonFrom(opts.reason);
  // an update of FS's fact from this record: where to find it (its year, the record's
  // ID in its reason; its place, should FS have two such), and only the reason when the
  // values are the same
  const refresh = (f, changed) => ({ refresh: true, from: f.from.id, ...(changed ? {} : { reasonOnly: true }),
    match: [fsYear(f.date) ? String(fsYear(f.date)) : '', f.from.id].filter(Boolean), matchPlace: f.place || '' });

  // A name FS has neither as the name nor as an alternate one; the one this record gave
  // changed to it, or its reason updated
  const other = otherName(person, record, full, name);
  const ourName = (full.altNamesFrom || []).find(ours);
  if (ourName) {
    const renamed = other && sameNameKey([other.given, other.surname].filter(Boolean).join(' ')) !== sameNameKey(ourName.name);
    if (renamed || stale(ourName)) {
      const split = splitName(ourName.name);
      out.push({ fact: 'Name', action: 'edit', type: 'ALTERNATE_NAME', current: ourName.name, ...refresh(ourName, renamed),
        match: [ourName.name, ourName.from.id], // by the name, not refresh()'s year
        value: renamed ? { ...other, nameType: 'AKA' } : { given: split.given, surname: [split.surname, split.rest].filter(Boolean).join(' '), nameType: 'AKA' } });
    }
  } else if (other) out.push({ fact: 'Name', action: 'name', type: 'ALTERNATE_NAME', current: full.name, value: { ...other, nameType: 'AKA' } });

  // Birth, christening, death, burial: added, or FS's combined with the record's.
  // A birthplace can lie anywhere (a census's, a burial's). A death took place at the
  // record's place of death, the residence or the farm in the name, in the parish; a
  // record with none of them only implies the parish (`weak`). Christening and burial
  // were at the church.
  const church = churchPlace(record);
  const parish = parishPlace(record);
  const died = deathFarm(person, record);
  const diedAt = died && !namesPlace(died, parish) ? joined(died, parish) : parish;
  const bornAt = da.Birth && cleanPlace(da.Birth.place);
  // a birth farm FS has no place for: in the parish when he died on the same farm
  const bornSuggested = bornAt && !fsMunicipality(bornAt, record, true) && died && sameFarm(bornAt, died) ? diedAt : '';
  // A baptism that names no birthplace, of a child FS has no birth for: born in the
  // parish the child was baptized in, since FS takes no birth added without a place
  // (reports #8, #9); FS's own birth, placeless or not, is left its place
  const fsBirth = full.birth && String(full.birth.date || full.birth.place || '').trim();
  const baptized = !bornAt && !fsBirth && (record.recordTypeInfo || {}).type === 'birth_baptism' && roleKind(person) === 'child' && parish;
  const vitalPlace = {
    Birth: baptized ? [parish.split(',')[0].trim(), true, false, '', parish] : [bornAt, false, true, '', bornSuggested],
    Christening: [church.name, false, false, '', church.place],
    Death: [died || place, !died, false, place, died ? diedAt : ''],
    Burial: [church.name, false, false, '', church.place]
  };
  // A baptism dated before the birth: neither date offered until the user says which
  // year is the slip (dateSlip()); then that one by the reading chosen
  const slip = dateSlip(person, record, full);
  const choice = slip ? slipChoice(person) : '';
  const read = choice ? { [choice === 'baptism' ? 'Christening' : 'Birth']: slip[choice] } : {};
  for (const [fact, type] of Object.entries(VITAL_TYPES)) {
    if (slip && !choice && (fact === 'Christening' || (fact === 'Birth' && !slip.fromFs))) continue;
    const f = read[fact] ? { ...(da[fact] || {}), date: read[fact], year: read[fact].year, approx: false } : da[fact];
    if (!f) continue;
    const fs = full[fact.toLowerCase()] || null;
    // no year in the record (a marriage's birthplace): only a place FS's dated fact lacks
    const placeOnly = fs && String(fs.date || '').trim() && !String(fs.place || '').trim() && cleanPlace(vitalPlace[fact][0]);
    if (!f.year && !placeOnly) continue;
    const date = !f.year ? null : f.date && f.date.year ? f.date : { year: f.year };
    // (FS's christening on the record's day of birth is the birth's date, not kept)
    const fsDate = fs && !(fact === 'Christening' && birthDayChristening(f, parseFsDate(fs.date))) && fs.date;
    const value = { date: mergeDate(date, f.approx || !(f.date && f.date.year), fsDate), place: mergePlace(...[vitalPlace[fact][0], fs && fs.place, record].concat(vitalPlace[fact].slice(1))) };
    // a renamed town by its name of the fact's year, also where FS has it by another
    // ("Halden, Østfold, Norway" for a birth in 1875: Fredrikshald, Smaalenene)
    value.place = townOfYear(value.place, (parseFsDate(value.date || '') || {}).year || f.year || year);
    // FS's fact with neither date nor place ("Deceased", of an old import) is changed:
    // FS keeps one of each and has no Add for it
    if (!fs) out.push({ fact, action: 'add', type, value });
    // not for FS's date in another form or its place's spacing alone
    else if (!sameDateText(fs.date, value.date) || value.place !== placeText(fs.place)) {
      out.push({ fact, action: 'edit', type, current: joined(fs.date, fs.place), ...(ours(fs) ? refresh(fs, true) : {}), value });
    } else if (ours(fs) && stale(fs)) {
      out.push({ fact, action: 'edit', type, current: joined(fs.date, fs.place), ...refresh(fs, false), value });
    }
  }
  // The vitals the record is about (the source's tags: a burial's death and burial, a
  // baptism's birth and christening) that the record gives no date for (a burial's death):
  // FS's place of a renamed town by its name of FS's year ("Fredrikstad, Østfold, Norway"
  // for a death in 1782: Fredrikstad, Smaalenene), FS's date kept
  for (const fact of defaultTags(kind, roleKind(person))) {
    const type = VITAL_TYPES[fact];
    const fs = type && !out.some((a) => a.type === type) && full[fact.toLowerCase()];
    const fsYearOf = fs && fsYear(fs.date);
    if (!fsYearOf || !placeText(fs.place) || !notOfYear(fs.place, fsYearOf)) continue;
    out.push({ fact, action: 'edit', type, current: joined(fs.date, fs.place),
      value: { date: String(fs.date).trim(), place: fsPlaceOfYear(fs.place, fsYearOf) } });
  }

  // A marriage: on the couple relationship of the groom and the bride paired with him
  // (`opts.spouse`), where FS keeps it; added, or FS's (the one its family card shows)
  // combined with the record's, in the church, a renamed town by its name of the year
  // ("Halden, Østfold, Norway" for 1849: Fredrikshald, Smaalenene)
  const family = da.Marriage && da.Marriage.year && opts.spouse &&
    (full.families || []).find((f) => f.spouse && String(f.spouse.pid || '').toUpperCase() === String(opts.spouse).toUpperCase());
  if (family) {
    const fs = family.marriage && (family.marriage.date || family.marriage.place) ? family.marriage : null;
    const date = da.Marriage.date && da.Marriage.date.year ? da.Marriage.date : { year: da.Marriage.year };
    const value = { date: mergeDate(date, false, fs && fs.date), place: mergePlace(church.name, fs && fs.place, record, false, false, '', church.place) };
    value.place = townOfYear(value.place, (parseFsDate(value.date) || {}).year || da.Marriage.year);
    const couple = { couple: String(opts.spouse).toUpperCase() };
    if (!fs) out.push({ fact: 'Marriage', action: 'add', type: 'MARRIAGE', ...couple, value });
    else if (!sameDateText(fs.date, value.date) || value.place !== placeText(fs.place)) {
      out.push({ fact: 'Marriage', action: 'edit', type: 'MARRIAGE', ...couple, current: joined(fs.date, fs.place),
        ...(ours(fs) ? refresh(fs, true) : { match: fsYear(fs.date) ? [String(fsYear(fs.date))] : [] }), value });
    } else if (ours(fs) && stale(fs)) {
      out.push({ fact: 'Marriage', action: 'edit', type: 'MARRIAGE', ...couple, current: joined(fs.date, fs.place), ...refresh(fs, false), value });
    }
  }

  // A residence of a year FS has none of: the farm in the place ("Bakken nedre, Vågå,
  // Oppland, Norway"; not when it is the parish's own name), and as its description.
  // An emigrant protocol's residence is the emigrant's home, anywhere in Norway, not in
  // the police district; one abroad ("Amerika": an American going back) isn't added,
  // since FS would place it in a village of that name somewhere.
  const isCensus = kind === 'census';
  const home = cleanPlace(isCensus ? (record.census || {}).residence : person.residence);
  const homeAt = homePlace(home, person, record, parish);
  // a residence that is a town ("Chr": Kristiania; "Fhald": Fredrikshald) is the town,
  // not a farm in the parish; an emigrant's home anywhere in Norway; none abroad
  const where = placeAbroad(home) ? '' : kind === 'emigration' ? fsPlace(home, record, true) : isCensus ? homeAt.census : homeAt.place;
  const ofYear = (full.residences || []).filter((r) => fsYear(r.date) === year);
  const ourHome = ofYear.find(ours);
  if (da.Residence && year && !placeAbroad(home) && (ofYear.length < 2 || ourHome)) {
    const census = record.census || {};
    // The description is the residence as the record writes it ("Fhald", "Chr", a farm),
    // so the source's name stays with the fact
    const written = String(person.residence || '').replace(/\s+/g, ' ').trim();
    const description = isCensus ? joined(census.residence, census.district) : written;
    const fs = ourHome || ofYear[0];
    if (!fs) {
      if (where) out.push({ fact: 'Residence', action: 'add', type: 'RESIDENCE', value: { date: String(year), place: where, description } });
    } else if (ourHome) {
      // this record's: its place and description as the record has them now (a town
      // by its name of the year), FS's standard form of the same place kept
      const has = placeText(fs.place);
      const samePlace = !where || (has && sameFsPlace(has, where) && !notOfYear(has, year));
      const changed = !samePlace || (description && sameNameKey(description) !== sameNameKey(fs.description));
      if (changed || stale(fs)) {
        out.push({ fact: 'Residence', action: 'edit', type: 'RESIDENCE', current: joined(fs.date, fs.place), ...refresh(fs, changed),
          value: { date: fs.date || String(year), place: samePlace ? has || where : where, description: description || fs.description || '' } });
      }
    } else {
      // FS's residence of the year (an earlier run's, tagged with the source) changed
      // only where it is wanting: no place (saved without it), the place as the record
      // writes it, not standardized ("Fhald"), or a renamed town by another name than
      // the year's ("Halden, Østfold, Norway" for 1874). Another place is FS's to keep.
      const has = placeText(fs.place);
      const renamed = has && placeText(fsPlaceOfYear(fs.place, year));
      const place = !has || (written && sameNameKey(has) === sameNameKey(written)) ? where
        : renamed !== has ? renamed : '';
      if (place && place !== has) {
        out.push({ fact: 'Residence', action: 'edit', type: 'RESIDENCE', current: joined(fs.date, fs.place),
          match: [String(year)], value: { date: fs.date || String(year), place, description: fs.description || description } });
      }
    }
  }
  // An emigration: a custom event (FS has no Emigration to add), unless FS has one that
  // year; this record's updated
  if (da.Emigration && da.Emigration.year) {
    const to = emigrationDestination(record);
    const value = { date: fsDateText(da.Emigration.date), place: fsPlace(departurePlace(record), record), description: to ? 'Destination: ' + to : '' };
    const fs = (full.emigration || []).find(ours);
    if (fs) {
      const changed = !sameFsDate(fs.date, value.date) || !sameFsPlace(fs.place, value.place);
      if (changed || stale(fs)) {
        out.push({ fact: 'Emigration', action: 'edit', type: 'OTHER_EVENT', title: 'Emigration', current: joined(fs.date, fs.place), ...refresh(fs, changed),
          value: changed ? value : { ...value, date: fs.date, place: fs.place } });
      }
    } else if (!(full.emigration || []).some((e) => fsYear(e.date) === da.Emigration.year)) {
      out.push({ fact: 'Emigration', action: 'add', type: 'OTHER_EVENT', title: 'Emigration', value });
    }
  }
  // An occupation, written with the English after the words, as the notes have it
  // ("Snedker [joiner]"); this record's updated
  if (da.Occupation) {
    // at the parish; a record of no parish (the Danish chancery's registers) at the
    // person's residence
    const value = { date: year ? String(year) : '', place: parish || where, description: expandAbbreviations(da.Occupation.text) };
    // of two from this record (an earlier run's twice), the one that is the record's already
    const mine = (full.occupations || []).filter(ours);
    const fs = mine.find((o) => fsYear(o.date) === fsYear(value.date) && isRecordsOccupation(o, value)) || mine[0];
    const edit = (o, rest) => out.push({ fact: 'Occupation', action: 'edit', type: 'OCCUPATION', current: joined(o.description, o.date, o.place), ...rest });
    if (fs) {
      const changed = sameNameKey(fs.description) !== sameNameKey(value.description) || fsYear(fs.date) !== fsYear(value.date) ||
        !sameFsPlace(fs.place, value.place);
      if (changed || stale(fs)) edit(fs, { ...refresh(fs, changed), value: changed ? value : { ...value, date: fs.date, place: fs.place } });
    } else {
      // FS's in the same words (the English aside: "Snedker [carpenter]") of the record's
      // year, at its place or with none, is changed to the record's; one already in these
      // words and place is left; another year or place (none too) is a new one, which
      // tells the occupation over the years and places
      const [o, other] = sameOccupations(full.occupations, value);
      if (!o) out.push({ fact: 'Occupation', action: 'add', type: 'OCCUPATION', value });
      else if (!other && !isRecordsOccupation(o, value)) {
        edit(o, { match: [o.description, fsYear(o.date) ? String(fsYear(o.date)) : ''].filter(Boolean), value: { ...value, date: o.date || value.date } });
      }
    }
  }
  return out;
}

// The part of a reason the linker writes (additionReason()) that names the record, as
// FS shows it: 'From "<title>", Digitalarkivet, Permanent ID <id>'; '' for none
function reasonFrom(text) {
  return (String(text || '').replace(/\s+/g, ' ').match(/From ".*", Digitalarkivet, Permanent ID:? ?[a-z]{2}\d{14,}/i) || [''])[0];
}

// The reason written on FS with an addition (English, as the source is)
function additionReason(record, title) {
  return 'From "' + (title || record.title || record.sourceTitle || '') + '", Digitalarkivet, Permanent ID ' + (record.permanentId || '') + '.';
}

// The additions' fields and ticks as the user left them, by row, tree person and
// fact, so a redrawn row (details read, a name edited) keeps them
const NAME_TYPES = [['AKA', 'Also known as'], ['BIRTH', 'Birth name'], ['MARRIED', 'Married name'], ['NICK', 'Nickname']];
const additionKey = (person, pid, a) => [person.key, pid, a ? a.fact + ':' + a.action : 'reason'].join('|');
const hasDescription = (a) => ['RESIDENCE', 'OCCUPATION', 'OTHER_EVENT'].includes(a.type);

// What an addition says, as the row's tickbox and the summary write it
function additionLabel(a) {
  if (a.refresh && a.type === 'ALTERNATE_NAME') return t('Update the alternate name from this record');
  if (a.refresh) return t('Update the {fact} from this record', { fact: t(a.fact).toLowerCase() });
  if (a.action === 'name') return t('Add the alternate name');
  if (a.type === 'OTHER_EVENT') return t('Add the {fact} as a custom event', { fact: t(a.fact).toLowerCase() });
  if (a.action === 'edit') return t('Change the {fact}', { fact: t(a.fact).toLowerCase() });
  return t('Add the {fact}', { fact: t(a.fact).toLowerCase() });
}
function additionText(a) {
  const v = a.value;
  if (a.type === 'ALTERNATE_NAME') return [v.given, v.surname].filter(Boolean).join(' ') + ' (' + t((NAME_TYPES.find(([id]) => id === v.nameType) || NAME_TYPES[0])[1]) + ')';
  return [v.description, v.date, v.place].filter(Boolean).join(', ');
}

// A baptism dated before the birth (dateSlip()): which year is wrong is the user's to
// say, from the scan or other evidence; a reading FS has is marked. Until one is
// chosen neither date is offered to FS. A choice redraws the row, and drops what the
// user had made of the birth and christening for the other reading.
function slipBox(row, person, pid, slip) {
  const full = fullTree(pid);
  const fsDate = (fact) => full && full[fact] && parseFsDate(full[fact].date || '');
  // the reading FS has: the years of its christening (and birth, when the record's)
  const onFs = (which) => {
    const pairs = [[which === 'baptism' ? slip.baptism : slip.baptized, fsDate('christening')]];
    if (!slip.fromFs) pairs.push([which === 'birth' ? slip.birth : slip.born, fsDate('birth')]);
    const known = pairs.filter(([, fs]) => fs && fs.year);
    return known.length > 0 && known.every(([d, fs]) => fs.year === d.year);
  };
  const choice = slipChoice(person);
  const name = 'slip-' + person.key + '-' + pid;
  const option = (value, text) => {
    const radio = el('input', { type: 'radio', name, value });
    radio.checked = choice === value;
    radio.addEventListener('change', () => {
      (state.slipChoices || (state.slipChoices = {}))[person.key] = value;
      const store = state.additionEdits || {};
      for (const key of Object.keys(store)) if (key.startsWith(person.key + '|') && /\|(Birth|Christening):/.test(key)) delete store[key];
      row.showFacts();
    });
    const mark = value && onFs(value) ? [el('span', { class: 'muted', text: ' ' + t('(as FamilySearch has it)') })] : [];
    return el('li', {}, [el('label', {}, [radio, document.createTextNode(text), ...mark])]);
  };
  const born = dateText(slip.born), baptized = dateText(slip.baptized);
  const scan = (state.record.scans || [])[0];
  return el('div', { class: 'slip' }, [
    el('div', { text: slip.fromFs
      ? t('The baptism, {baptized}, is dated before the birth FamilySearch has, {born}. Which year is wrong?', { baptized, born })
      : t('The baptism, {baptized}, is dated before the birth, {born}: one of the two years is wrong in the source or its transcription. Which one?', { baptized, born }) }),
    ...(scan ? [el('a', { href: scan.url, target: '_blank', rel: 'noopener', text: t('See the scanned image') })] : []),
    el('ul', {}, [
      option('baptism', t('The baptism\'s: born {born}, baptized {baptized}', { born, baptized: dateText(slip.baptism) })),
      option('birth', t('The birth\'s: born {born}, baptized {baptized}', { born: dateText(slip.birth), baptized })),
      option('', t('Not sure: neither date is offered to FamilySearch'))
    ])
  ]);
}

// The additions of a row paired with a tree person whose page was read: a tickbox
// (unticked, but an update and a new couple's marriage) and the suggested entry,
// editable, each; one reason for them all
function additionsBox(row, person, pid, list) {
  const store = state.additionEdits || (state.additionEdits = {});
  const changed = () => { showChanges(); };
  const items = list.map((a) => {
    const key = additionKey(person, pid, a);
    // an update of a fact this record gave is ticked at first: a run on the record
    // again brings them all up to date (its new title in their reasons). So is the
    // marriage of a couple FS has none for (a spouse just created): it is what the
    // record is about, and the source has nothing to be tagged to without it
    const kept = store[key] || { checked: Boolean(a.refresh || (a.couple && a.action === 'add')), value: { ...a.value } };
    // ticked at first, its tag too, once per row (the user may untick the tag after)
    const auto = row.autoTagged || (row.autoTagged = new Map());
    if (!store[key] && kept.checked && !auto.has(key)) auto.set(key, row.tickTag(a.fact, true));
    // Filled in FS's own dialog (prepareAdditions()): its standard date and place
    const checkedNote = el('div', { class: 'muted small checked-note', hidden: !kept.fs, text: kept.fs ? fsCheckedText(kept.fs) : '' });
    const box = el('input', { type: 'checkbox' });
    box.checked = kept.checked;
    const input = (field, label, cls) => {
      const node = el('input', { type: 'text', class: cls || field, placeholder: t(label), 'aria-label': t(label) });
      node.value = kept.value[field] || '';
      node.addEventListener('input', () => { kept.value[field] = node.value; delete kept.fs; store[key] = kept; checkedNote.hidden = true; changed(); });
      return node;
    };
    let fields;
    if (a.type === 'ALTERNATE_NAME') {
      const type = el('select', { 'aria-label': t('Name type') }, NAME_TYPES.map(([id, label]) => el('option', { value: id, text: t(label) })));
      type.value = kept.value.nameType || 'AKA';
      type.addEventListener('change', () => { kept.value.nameType = type.value; store[key] = kept; changed(); });
      fields = [input('given', 'Given names'), input('surname', 'Surname'), type];
    } else {
      fields = [...(hasDescription(a) ? [input('description', 'Description')] : []), input('date', 'Date'), input('place', 'Place')];
    }
    const body = el('div', { class: 'add-fields', hidden: !kept.checked }, [...fields, checkedNote]);
    box.addEventListener('change', () => {
      kept.checked = box.checked;
      // The fact's tag ticked with it, and unticked with it when ticked by it
      if (box.checked) kept.tagged = row.tickTag(a.fact, true);
      else if (kept.tagged || auto.get(key)) { row.tickTag(a.fact, false); kept.tagged = false; auto.set(key, false); }
      store[key] = kept;
      body.hidden = !box.checked;
      changed();
    });
    const current = a.action === 'edit' ? el('span', { class: 'muted', text: ' ' + t('FamilySearch has: {current}', { current: a.current || t(a.fact === 'Death' ? 'Deceased' : 'no date or place') }) }) : null;
    return { a, kept, node: el('li', {}, [el('label', {}, [box, document.createTextNode(additionLabel(a))]), current, body]) };
  });
  const reasonKey = additionKey(person, pid, null);
  const reason = el('textarea', { rows: '2', class: 'reason', 'aria-label': t('Reason for the changes') });
  reason.value = store[reasonKey] != null ? store[reasonKey] : additionReason(state.record, $('f-title') && $('f-title').value.trim());
  reason.addEventListener('input', () => { store[reasonKey] = reason.value; changed(); });
  const reasonWrap = el('div', { class: 'add-reason' }, [el('div', { class: 'label muted', text: t('Reason for the changes') }), reason]);
  const anyTicked = () => items.some((i) => i.kept.checked);
  reasonWrap.hidden = !anyTicked();
  for (const i of items) i.node.querySelector('input[type=checkbox]').addEventListener('change', () => { reasonWrap.hidden = !anyTicked(); });
  row.additions = () => items.filter((i) => i.kept.checked).map((i) => ({ ...i.a, key: additionKey(person, pid, i.a), value: { ...i.kept.value }, reason: reason.value.trim() }));
  return el('div', { class: 'additions' }, [
    el('div', { class: 'label muted', text: t('Add to FamilySearch') }),
    el('ul', {}, items.map((i) => i.node)), reasonWrap]);
}

// What FS's dialog made of an addition's date and place
function fsCheckedText(fs) {
  if (fs.error) return t('Not checked with FamilySearch: {error}', { error: fs.error });
  const standard = (fs.fields || []).filter((f) => (f.name === 'date' || f.name === 'place'));
  if (!standard.length) return t('Checked with FamilySearch.');
  return t('Checked with FamilySearch: {fields}', {
    fields: standard.map((f) => t(f.name === 'date' ? 'Date' : 'Place') + ': ' + checkedValue(f)).join('; ')
  });
}
function checkedValue(f) {
  if (f.picked) return f.value;
  // a place kept as the record writes it (fs_attach.js fillFactForm()), with the place
  // FS would take it for, its kind and years after it
  if (f.standard !== undefined) {
    const standard = String(f.standard || '').replace(/\s+/g, ' ').trim();
    return standard ? t('{value} (kept as written; FamilySearch\'s standard place: {standard})', { value: f.value, standard })
      : t('{value} (kept as written; not one of FamilySearch\'s standard places)', { value: f.value });
  }
  return t('{value} (not standardized)', { value: f.value });
}

// The ticked additions filled in FS's own dialogs in the hidden window, each cancelled:
// FS's standard date goes into the box, to be looked over before anything is saved; the
// place stays as the record writes it (FS recognizes most and standardizes them itself),
// the note naming FS's standard place for it. run() fills them the same way.
async function prepareAdditions() {
  if (state.running || state.preparing) return;
  const store = state.additionEdits || {};
  const todo = (state.rows || []).map((row) => ({ row, pid: row.pid(), additions: row.additions ? row.additions() : [] }))
    .map((r) => ({ ...r, additions: r.additions.filter((a) => a.type !== 'ALTERNATE_NAME' && !a.reasonOnly && (a.value.date || a.value.place)) }))
    .filter((r) => /^[A-Z0-9]{4}-[A-Z0-9]{2,4}$/i.test(r.pid || '') && r.additions.length);
  const status = $('changes-status');
  if (!todo.length) { status.textContent = t('Nothing with a date or place to check.'); return; }
  state.preparing = true;
  $('check-changes').disabled = true;
  status.textContent = t('Filling the changes in FamilySearch\'s forms (nothing is saved)…');
  let tab = null, done = 0, failed = 0;
  const fill = async (pid, a) => {
    // a marriage in the couple relationship's own form
    const answer = a.couple ? await step(tab.id, 'coupleFact', { pid, spouse: a.couple, addition: a, reason: a.reason, save: false })
      : await step(tab.id, 'addFact', { pid, addition: a, reason: a.reason, save: false });
    if (!answer.ok) throw stepError(answer);
    return answer.fields || [];
  };
  try {
    tab = await hiddenTab();
    for (const { row, pid, additions } of todo) {
      await navigate(tab.id, personDetailsUrl(pid));
      for (const a of additions) {
        const kept = store[a.key];
        if (!kept) continue;
        let fields;
        try {
          fields = await shownRetry(tab, () => fill(pid, a), async () => { await navigate(tab.id, personDetailsUrl(pid)); return fill(pid, a); });
        } catch (e) {
          kept.fs = { error: e.message || String(e) };
          failed++;
          continue;
        }
        for (const f of fields) if ((f.name === 'date' || f.name === 'place') && f.picked && f.value) kept.value[f.name] = f.value;
        kept.fs = { fields };
        done++;
      }
      row.showFacts();
    }
    status.textContent = failed ? t('Checked with FamilySearch: {done}; not checked: {failed}.', { done, failed })
      : t('Checked with FamilySearch: look the dates and places over before saving.');
  } catch (e) {
    status.textContent = t('Not checked with FamilySearch: {error}', { error: e.message || String(e) });
  } finally {
    if (tab) tab.close();
    state.preparing = false;
    $('check-changes').disabled = false;
    showChanges();
  }
}

// Above the buttons: every change ticked, by tree person, made after the attach
function showChanges() {
  const box = $('changes');
  if (!box) return;
  const lines = [];
  for (const row of state.rows || []) {
    const pid = row.pid();
    if (!pid || !row.additions) continue;
    for (const a of row.additions()) lines.push(row.label() + ' (' + pid + '): ' + additionLabel(a).toLowerCase() + ': ' + additionText(a));
  }
  box.hidden = !lines.length;
  $('changes-list').replaceChildren(...lines.map((line) => el('li', { text: line })));
}

// One person of the record: name (editable, with surname suggestions), role, the
// tree person to attach to, tags, reason
function personRow(person, family, suggestion, why) {
  const row = { person, name: stripNameVariants(person.name), noteName: person.name };
  const role = roleText(person);

  const nameInput = el('input', { type: 'text', class: 'name', value: row.name, 'aria-label': t('Name in the source') });
  const suggest = el('div', { class: 'suggest' });
  const select = el('select', { 'aria-label': t('Tree person for {name}', { name: row.name }) });
  const otherPid = el('input', { type: 'text', class: 'pid', placeholder: t('PID, e.g. XXXX-XXX'), hidden: true, 'aria-label': t('FamilySearch ID') });
  const hint = el('div', { class: 'why muted', text: why || '' });
  const fsStatus = el('div', { class: 'fs-status', hidden: true });  // attached on FS already?
  // The tree persons to choose from, and the suggested one
  const fill = (suggested) => {
    select.replaceChildren(el('option', { value: '', text: t('— don\'t attach —') }),
      ...family.map((tree) => el('option', { value: tree.pid, text: relationLabel(tree) })),
      el('option', { value: 'other', text: t('Another person (PID)…') }),
      el('option', { value: 'new', text: t('New person on FamilySearch…') }));
    if (suggested && family.some((tree) => tree.pid === suggested)) select.value = suggested;
    else if (suggested) { select.value = 'other'; otherPid.value = suggested; }
    else select.value = '';
  };
  fill(suggestion);
  let touched = false;  // the user chose: later suggestions leave the row as it is

  const kind = roleKind(person);
  const tagBoxes = {};
  const tags = el('div', { class: 'tags' }, TAGS.map(([id, label]) => {
    const box = el('input', { type: 'checkbox' });
    box.checked = defaultTags(state.record.recordTypeInfo.type, kind).includes(id);
    tagBoxes[id] = box;
    return el('label', {}, [box, document.createTextNode(t(label))]);
  }));
  const reason = el('textarea', { rows: '2', class: 'reason', 'aria-label': t('Reason for attaching') });
  reason.value = defaultReason(state.record, person);

  const attachCell = el('div', { class: 'attach' }, [select, otherPid, hint, fsStatus]);
  const facts = el('div', { class: 'facts-wrap' });
  const detail = el('div', { class: 'attach-detail' }, [
    el('div', {}, [el('div', { class: 'label muted', text: t('Tags') }), tags]),
    el('div', {}, [el('div', { class: 'label muted', text: t('Reason') }), reason])]);
  const node = el('li', { class: 'person' + (person.current ? ' anchor' : '') }, [
    el('div', { class: 'who' }, [nameInput, el('div', { class: 'role muted', text: role }), suggest]),
    attachCell, facts, detail
  ]);

  row.pid = () => (select.value === 'other' ? otherPid.value.trim().toUpperCase() : select.value);
  row.touched = () => touched;
  row.tags = () => TAGS.map(([id]) => id).filter((id) => tagBoxes[id].checked);
  // A fact ticked to be added ticks its tag (additionsBox()); true when it changed the box
  row.tickTag = (id, on) => {
    const box = tagBoxes[id];
    if (!box || box.checked === on) return false;
    box.checked = on;
    return true;
  };
  row.reason = () => reason.value.trim();
  row.tree = () => family.find((tree) => tree.pid === select.value) || null;
  row.label = () => nameInput.value.trim() || role;
  row.why = () => hint.textContent;
  row.status = () => (fsStatus.hidden ? '' : fsStatus.textContent);
  // The record's facts beside FS's of the tree person chosen (a PID typed: once read)
  row.showFacts = () => {
    const pid = row.pid();
    const tree = row.tree() || (PID_PATTERN.test(pid) ? { pid, name: '' } : null);
    const reading = !!state.detailsPending && state.detailsPending.has(pid);
    const name = nameInput.value.trim();
    unnamedChildTitle(row);  // before the additions, whose reasons quote the title
    const list = tree && !reading ? factAdditions(person, state.record, tree, name,
      { ids: doneIds(), reason: additionReason(state.record, $('f-title') && $('f-title').value.trim()), spouse: pairedBride(row) }) : [];
    row.offered = list;
    row.additions = () => [];
    const slip = tree && dateSlip(person, state.record, fullTree(tree.pid));
    facts.replaceChildren(factsTable(person, state.record, tree, reading, name), ...(slip ? [slipBox(row, person, pid, slip)] : []),
      ...(list.length ? [additionsBox(row, person, pid, list)] : []));
    showChanges();
  };
  row.showCheck = () => {
    const check = rowCheckText(state.fsCheck, row.pid());
    fsStatus.hidden = !check;
    if (check) { fsStatus.textContent = check.text; fsStatus.className = 'fs-status ' + check.kind; }
    // Highlighted as FS's Source Linker does: attached to every source here, or to some
    node.classList.toggle('linked', !!check && check.linked === 'all');
    node.classList.toggle('partly', !!check && check.linked === 'some');
  };

  const refresh = () => {
    otherPid.hidden = select.value !== 'other';
    node.classList.toggle('off', !row.pid() && select.value !== 'other');
    row.showCheck();
    row.showFacts();
    detail.hidden = !row.pid() && select.value !== 'other';
    suggest.replaceChildren(...surnameSuggestions({ ...person, name: nameInput.value }, state.people, state.record, row.tree()).map((s) =>
      el('button', { type: 'button', class: 'chip', title: t('Use {what}', { what: s.label }) }, [document.createTextNode(s.name), el('span', { class: 'muted', text: ' ' + s.label })])));
    for (const [i, b] of [...suggest.children].entries()) {
      b.addEventListener('click', () => {
        nameInput.value = surnameSuggestions({ ...person, name: nameInput.value }, state.people, state.record, row.tree())[i].name;
        rename(row, nameInput.value);
        refresh();
      });
    }
  };
  let chosen = select.value;
  select.addEventListener('change', () => {
    // A new tree person: the sidebar's form, the row as it was until one is made
    if (select.value === 'new') { select.value = chosen; openNewPerson(row); return; }
    chosen = select.value;
    touched = true; hint.textContent = ''; refresh(); pairedByHand(); pairingsChanged(); showFsCheck(); readDetails();
  });
  // Paired with a person made (or found) on FamilySearch from the sidebar
  row.pairWith = (pid, why) => {
    touched = true;
    select.value = 'other';
    chosen = 'other';
    otherPid.value = pid;
    hint.textContent = why || '';
    refresh(); pairedByHand(); pairingsChanged(); showFsCheck(); readDetails();
  };
  otherPid.addEventListener('input', () => { touched = true; refresh(); pairingsChanged(); showFsCheck(); });
  otherPid.addEventListener('change', () => { pairedByHand(); pairingsChanged(); readDetails(); });
  nameInput.addEventListener('change', () => { rename(row, nameInput.value.trim()); refresh(); showFsCheck(); });
  // New tree persons to choose from (relatives' families read from FS), and a new
  // suggestion unless the user has chosen
  row.update = (newFamily, newSuggestion, newWhy) => {
    const keep = touched ? { value: select.value, other: otherPid.value } : null;
    family = newFamily;
    if (keep) {
      fill(keep.value === 'other' ? keep.other : keep.value);
      if (keep.value === '' || keep.value === 'other' && !keep.other.trim()) select.value = keep.value;  // a PID yet to be typed
    } else {
      fill(newSuggestion);
      hint.textContent = newWhy || '';
    }
    chosen = select.value;
    refresh();
  };
  row.node = node;
  refresh();
  return row;
}

// A marriage's groom: the PID of the one bride paired, whose couple relationship with
// him holds the marriage (factAdditions()); '' for anyone else
function pairedBride(row) {
  if (((state.record || {}).recordTypeInfo || {}).type !== 'marriage' || roleKind(row.person) !== 'groom') return '';
  const brides = (state.rows || []).filter((r) => r !== row && roleKind(r.person) === 'bride' && PID_PATTERN.test(r.pid()));
  return brides.length === 1 ? brides[0].pid().toUpperCase() : '';
}

// A baptized or buried child whose name DA couldn't read ("!! Halvorsd.*") starts the
// title as "child of Halvor Larsen" (da_record.js unnamedChild()). Paired with a tree
// person, the title takes their FS name instead, or the name typed in the row, and the
// "child of" again when unpaired; a title edited there by hand stays. True when changed.
function unnamedChildTitle(row) {
  const person = row.person;
  if (!['barn', 'avdød', 'avdøde'].includes(person.role) || !/^!!(\s|$)/.test(String(person.name || '').trim())) return false;
  const pid = row.pid();
  const tree = PID_PATTERN.test(pid) ? row.tree() || fullTree(pid) : null;
  const typed = row.name && !/^!!(\s|$)/.test(row.name) ? row.name : '';
  const name = typed || (tree && tree.name ? stripNameVariants(tree.name) : '');
  state.unnamedTitles = state.unnamedTitles || {};
  let changed = false;
  for (const id of ['f-title', 'g-title']) {
    const box = $(id);
    if (!box || !box.value) continue;
    let entry = state.unnamedTitles[id];
    if (!entry) {
      const first = box.value.split(' - ')[0];
      if (!/^(child|son|daughter) of /.test(first)) continue;
      entry = state.unnamedTitles[id] = { base: first, now: first };
    }
    const want = name || entry.base;
    if (want === entry.now || !box.value.startsWith(entry.now + ' - ')) continue;
    box.value = want + box.value.slice(entry.now.length);
    entry.now = want;
    changed = true;
  }
  return changed;
}

// A person's new name in the title, citation and notes
function rename(row, newName) {
  if (!newName || newName === row.name) return;
  const title = $('f-title'), citation = $('f-citation'), notes = $('f-notes');
  const oldName = row.name;
  title.value = renamePhrase(title.value, oldName, newName);
  // A baptized child with a surname no longer needs ", son of ..."
  if (state.record.recordTypeInfo.type === 'birth_baptism' && roleKind(row.person) === 'child' && newName.split(/\s+/).length > oldName.split(/\s+/).length) {
    title.value = dropChildOf(title.value);
  }
  citation.value = renamePhrase(citation.value, oldName, newName);
  notes.value = renameNoteLine(notes.value, row.person.roleEnglish || row.person.role || 'Unknown', row.noteName, newName);
  // The other church book's source: the same person there, as that book spells them
  const other = counterpart(row.person);
  if (other) {
    const g = (id) => $('g-' + id);
    const otherOld = row.otherName || stripNameVariants(other.name);
    g('title').value = renamePhrase(g('title').value, otherOld, newName);
    if (state.record.recordTypeInfo.type === 'birth_baptism' && roleKind(other) === 'child' && newName.split(/\s+/).length > otherOld.split(/\s+/).length) {
      g('title').value = dropChildOf(g('title').value);
    }
    g('citation').value = renamePhrase(g('citation').value, otherOld, newName);
    g('notes').value = renameNoteLine(g('notes').value, other.roleEnglish || other.role || 'Unknown', row.otherNoteName || other.name, newName);
    row.otherName = newName;
    row.otherNoteName = newName;
  }
  row.name = newName;
  row.noteName = newName;
}

const isCensus = () => !!(state.record && state.record.recordTypeInfo && state.record.recordTypeInfo.type === 'census');

// The suggested pairs: in a census across the residence's households, through the
// relatives' families read so far (state.trees); else from the record's family
function suggestions() {
  if (isCensus()) {
    // the rows are the own household's; only its paired relatives' families are read
    const { pairs, why, need } = residencePairs();
    const own = new Set(state.people.map((p) => p.key));
    const mine = (o) => Object.fromEntries(Object.entries(o).filter(([key]) => own.has(key)));
    const paired = new Set(Object.values(mine(pairs)));
    return { pairs: mine(pairs), why: mine(why), need: need.filter((pid) => paired.has(pid)) };
  }
  const self = findSelf(state.people, state.fs, state.trusted);
  const chosen = Object.fromEntries((state.rows || []).filter((r) => r.touched()).map((r) => [r.person.key, r.pid()]));
  return suggestPairs(state.record, state.people, self, state.fs, state.trees, chosen);
}

// A census is paired over the whole residence: the FS person may live in another
// household than the one opened (switchHousehold()), and the others' links name theirs
// (kept until one of its inputs changes: switchHousehold(), suggestions() and
// showOtherHouseholds() ask for it in turn)
let residenceMemo = null;
function residencePairs() {
  const key = [state.record, state.residence || state.people, state.fs, state.trees, state.trusted];
  const names = Object.keys(state.trees || {}).join();
  if (residenceMemo && residenceMemo.names === names && key.every((v, i) => v === residenceMemo.key[i])) return residenceMemo.result;
  const result = suggestResidencePairs(...key);
  residenceMemo = { key, names, result };
  return result;
}

// A census resident's own page on DA, '' for a resident without one
const censusPersonUrl = (p) => /^pf\d+$/.test(p.id || '') ? 'https://www.digitalarkivet.no/en/census/person/' + p.id : '';

// A row paired by hand in a church record: the others paired again from it, with that
// relative's FS family read when it may pair someone still unpaired (the bride's father
// once the bride is the FS wife). A census's residence keeps its own pairing.
function pairedByHand() {
  if (isCensus() || !state.rows || !state.fs) return;
  const next = suggestions();
  const pool = treePool(state.fs, state.trees);
  for (const row of state.rows) row.update(pool, next.pairs[row.person.key], next.why[row.person.key]);
  const need = next.need.filter((p) => PID_PATTERN.test(p) && !state.trees[p]);
  if (!need.length) return;
  const generation = state.generation;
  state.residenceRead = Promise.resolve(state.residenceRead).then(() => generation === state.generation && readResidence(need, generation));
}

async function showPeople() {
  const list = $('people');
  state.trees = {};
  state.rows = [];  // a new record or FS person: no choices made yet
  if (await switchHousehold()) state.trusted = true;
  const { pairs, why, need } = suggestions();
  const pool = treePool(state.fs, state.trees);
  // Without a stored FS person, a PID typed above still pairs the anchor
  const pid = $('fs-pid').value.trim().toUpperCase();
  if (!state.fs && pid) {
    const anchor = state.people.find((p) => p.current);
    if (anchor) { pairs[anchor.key] = pid; why[anchor.key] = t('the PID above'); }
  }
  if (state.adding && !state.adding.busy) closeNewPerson();  // its row is gone
  state.rows = state.people.map((p) => personRow(p, pool, pairs[p.key], why[p.key]));
  state.showAll = false;
  list.replaceChildren(...state.rows.map((r) => r.node));
  showWaitingRows();
  showOtherHouseholds();
  showFsCheck();
  const family = treeFamily(state.fs);
  $('fs-name').textContent = state.fs ? state.fs.name + (family.length > 1 ? ' ' + t(family.length === 2 ? 'and {n} relative' : 'and {n} relatives', { n: family.length - 1 }) : '')
    : pid ? t('family not known here (open the search from this person\'s FamilySearch page to have it)') : '';
  $('tree-status').hidden = true;
  state.generation = (state.generation || 0) + 1;
  pairingsChanged();
  const parents = siblingParents();
  state.residenceRead = parents.length ? readFamilies(parents, state.generation)  // the rows are there meanwhile
    : need.length ? readResidence(need, state.generation) : null;
}

// Whose FS page gives the FS person's brothers and sisters, in a church record (a
// census tells them apart by the household): the father's, else the mother's; none when
// one is read already
function siblingParents() {
  if (isCensus() || !state.fs || !findSelf(state.people, state.fs, state.trusted)) return [];
  const parents = [state.fs.father, state.fs.mother].filter((p) => p && PID_PATTERN.test(p.pid || ''));
  return parents.some((p) => state.trees[p.pid]) ? [] : parents;
}

// The FS person's brothers and sisters, to choose from and to tell namesakes apart
// (siblingsLike()), then the paired relatives' families
async function readFamilies(parents, generation) {
  const status = $('tree-status');
  status.classList.remove('near');
  status.hidden = false;
  status.textContent = t('Reading the brothers and sisters of {name} from FamilySearch…', { name: stripNameVariants(state.fs.name) }) + ' ' + windowNote();
  let read = {};
  for (const parent of parents) {
    read = await readTreePersons([parent.pid]);
    if (generation !== state.generation) return;  // another FS person was chosen meanwhile
    if (read[parent.pid]) break;
  }
  Object.assign(state.trees, read);
  const next = suggestions();
  updateRows(next);
  const failed = Object.keys(read).length ? [] : [parents[0].pid];
  const need = next.need.filter((p) => !state.trees[p]);
  if (need.length) { await readResidence(need, generation, failed); return; }
  status.hidden = !failed.length;
  status.textContent = failed.length ? t('The brothers and sisters of {name} could not be read from FamilySearch (are you signed in?): check that the right one is paired.', { name: stripNameVariants(state.fs.name) }) : '';
  status.classList.toggle('near', failed.length > 0);
  if (!$('linker').hidden) readDetails();
}

// The rows with new tree persons to choose from and new suggestions
function updateRows(next) {
  const pool = treePool(state.fs, state.trees);
  for (const row of state.rows) row.update(pool, next.pairs[row.person.key], next.why[row.person.key]);
  pairingsChanged();
  showWaitingRows();
  showOtherHouseholds();
  showFsCheck();
}

// A census household's residents whom the census gives no family position
// (`outsideFamily()`: 1801's "Tienestefolk", a "Huusholderske", "Logerende", one
// "Værende i huuset") wait behind a button, unless they are paired, the open person,
// or named in a hint: they are seldom FS's relatives.
function showWaitingRows() {
  const waiting = state.rows.filter(waitingRow);
  for (const r of state.rows) r.node.hidden = !state.showAll && waitingRow(r);
  const button = $('other-households');
  button.hidden = !waiting.length;
  button.textContent = t(state.showAll ? 'Hide the {people} at the residence not related in the census or FamilySearch'
    : 'Show {people} more at the residence, not related in the census or FamilySearch', { people: waiting.length });
}

const waitingRow = (r) => isCensus() && outsideFamily(r.person, state.people) && !r.pid() && !r.person.current && !r.why();

// The residence's other households, each with a link to review it in the linker as a
// source of its own: opened on the resident paired with the FS family (the FS person
// first) and that PID, else on the household's first resident. The pairing is the whole
// residence's (suggestResidencePairs()), as switchHousehold() finds the FS person's.
function showOtherHouseholds() {
  const box = $('households');
  const residence = state.residence || state.people;
  const households = [...new Set(residence.map((p) => p.household).filter(Boolean))];
  box.hidden = !isCensus() || !households.length;
  if (box.hidden) return;
  const { pairs } = state.fs ? residencePairs() : { pairs: {} };
  $('households-list').replaceChildren(...households.map((h) => {
    const members = residence.filter((p) => p.household === h);
    const paired = members.filter((p) => pairs[p.key] && censusPersonUrl(p));
    const open = paired.find((p) => pairs[p.key] === state.fs.pid) || paired[0] || members.find(censusPersonUrl);
    const no = members[0].householdNo;
    const names = members.slice(0, 3).map((p) => stripNameVariants(p.name)).join(', ') +
      (members.length > 3 ? ' ' + t('and {n} more', { n: members.length - 3 }) : '');
    const item = el('li', { text: (no ? t('Household no. {n}', { n: no }) : t('Another household')) + ': ' + names + ' ' });
    if (open) {
      const params = { rec: censusPersonUrl(open) };
      if (pairs[open.key]) params.pid = pairs[open.key];
      item.append(el('a', { href: 'linker.html?' + new URLSearchParams(params), target: '_blank', text: t('Review in the linker') }));
    }
    return item;
  }));
}

// A census resident whose family position says they aren't of the family: not a head,
// spouse, child, grandchild, child-in-law or parent (roleKind()), no kin word
// (censusKin(): "hans Søster", "Pleiebarn"), and not the first of their household (its
// head when no position says otherwise). A resident with no position is family.
const FAMILY_KINDS = new Set(['head', 'spouse', 'child', 'grandchild', 'childInLaw', 'father', 'mother']);
function outsideFamily(person, people) {
  if (!String(person.role || '').trim() || FAMILY_KINDS.has(roleKind(person)) || censusKin(person)) return false;
  return people.find((p) => p.household === person.household) !== person;
}

// The source describes the FS person's household. When they live in another household
// at the residence than the one opened (a namesake's hit: three Lars Halvorsens at one
// farm), the record is read again from their own page, while the source is as filled.
const sourceFields = () => ['f-title', 'f-date', 'f-url', 'f-citation', 'f-notes'].map((id) => $(id).value).join('\n');
async function switchHousehold() {
  if (!isCensus() || !state.fs || sourceFields() !== state.filled) return false;
  const residence = state.residence || state.people;
  const { pairs } = residencePairs();
  const self = residence.find((p) => pairs[p.key] === state.fs.pid);
  if (!self || !self.household || !censusPersonUrl(self)) return false;
  const opened = residence.find((p) => p.current);
  let loaded;
  try {
    loaded = await loadFromDA(censusPersonUrl(self));
  } catch (e) {
    console.warn('arkivet2fs: could not read ' + self.id, e);
    return false;
  }
  if (!loaded.record || loaded.record.error) return false;
  const people = recordPeople(loaded.record, self.id, loaded.openPerson);
  if (!people.some((p) => p.current && !p.household)) return false;
  state.record = loaded.record;
  state.residence = people;
  state.people = ownHousehold(people);
  fillSource(loaded.record);
  const note = $('record-note');
  note.hidden = false;
  const who = (p) => stripNameVariants(p.name) + (p.birthYear ? ', ' + p.birthYear : '') +
    (p.householdNo ? ', ' + t('household no. {n}', { n: p.householdNo }) : '');
  note.textContent = t(opened ? 'The record opened was {opened}. FamilySearch {fs} fits {self}, so the source is for that household.'
    : 'The record opened was another person\'s. FamilySearch {fs} fits {self}, so the source is for that household.',
  { opened: opened ? who(opened) : '', fs: stripNameVariants(state.fs.name), self: who(self) });
  return true;
}

// --- Relatives' families from FS (a census residence, a church book's in-laws) ----------
// The residents the FS person's family doesn't reach (Lars Halvorsen's other son's family
// as lodgers) are paired through the paired relatives' own families: read from their FS
// details pages in a background tab (fs_person.js answers {action: 'readPerson'}),
// kept in chrome.storage.session (`tree:<PID>`), at most MAX_TREE_READS for a record.

const MAX_TREE_READS = 8;
const MAX_TREE_ROUNDS = 3;

async function readResidence(need, generation, failed = []) {
  const status = $('tree-status');
  status.classList.remove('near');
  const tried = new Set();
  for (let round = 0; round < MAX_TREE_ROUNDS && need.length && tried.size < MAX_TREE_READS; round++) {
    const pids = treesToRead(need, tried).slice(0, MAX_TREE_READS - tried.size);
    if (!pids.length) break;
    for (const p of pids) tried.add(p);
    const names = pids.map((p) => (treePool(state.fs, state.trees).find((tree) => tree.pid === p) || { name: p }).name);
    status.hidden = false;
    status.textContent = t(isCensus() ? 'Reading the FamilySearch families of {names} to pair the others in the household…'
      : 'Reading the FamilySearch families of {names} to pair the others in the record…', { names: names.join(', ') }) + ' ' + windowNote();
    const read = await readTreePersons(pids);
    for (const p of pids) if (!read[p]) failed.push(p);
    if (generation !== state.generation) return;  // another FS person was chosen meanwhile
    Object.assign(state.trees, read);
    const next = suggestions();
    updateRows(next);
    need = next.need.filter((p) => !state.trees[p]);
  }
  const shown = isCensus() ? state.rows.filter((r) => !waitingRow(r)) : state.rows;
  const paired = shown.filter((r) => r.pid()).length;
  const counts = { paired, n: shown.length };
  status.textContent = t(isCensus() ? '{paired} of {n} in the household paired' : '{paired} of {n} in the record paired', counts) +
    (failed.length ? '; ' + t('could not read {pids} from FamilySearch (are you signed in?)', { pids: failed.join(', ') }) : '') + '.';
  status.classList.toggle('near', failed.length > 0);
  if (!$('linker').hidden) readDetails();  // the newly paired relatives' facts
}

// Whose families to read: paired relatives among the rows while someone named is
// still unpaired; else the two eldest (a parent's family reaches furthest)
function treesToRead(need, tried) {
  const rows = state.rows;
  const open = rows.some((r) => !r.pid() && r.person.name);
  const who = need.filter((p) => !tried.has(p) && !state.trees[p]).map((pid) => {
    const row = rows.find((r) => r.pid() === pid);
    return { pid, near: Boolean(row) && open, year: row ? birthYearOf(row.person, state.record) || 9999 : 9999 };
  });
  // A child at the census heads no household there: their FS family pairs no one new
  const recordYear = recordYearOf(state.record) || 0;
  const grown = who.filter((w) => !recordYear || w.year === 9999 || recordYear - w.year >= 16);
  const near = grown.filter((w) => w.near);
  return (near.length ? near : grown.sort((a, b) => a.year - b.year).slice(0, 2)).map((w) => w.pid);
}

const personDetailsUrl = (pid) => 'https://www.familysearch.org/en/tree/person/details/' + encodeURIComponent(pid);

// The FS persons (gatherPerson()'s shape) by PID: stored, or read in one background tab
async function readTreePersons(pids, fresh = []) {
  const out = {};
  const toRead = [];
  for (const pid of pids) {
    const kept = !fresh.includes(pid) && await storedPerson(pid) || await sessionTree(pid);
    if (kept) out[pid] = kept;
    else toRead.push(pid);
  }
  if (!toRead.length) return out;
  let tab = null;
  try {
    tab = await hiddenTab();
    for (const pid of toRead) {
      let answer = await readInTab(tab.id, pid);
      // A hidden tab FS hasn't drawn: show it for a moment
      if (!answer.person) {
        await tab.show();
        answer = await readInTab(tab.id, pid);
        await tab.back();
      }
      if (answer.person && answer.person.pid === pid) {
        out[pid] = answer.person;
        try { await chrome.storage.session.set({ ['tree:' + pid]: answer.person }); } catch (e) { /* only a cache */ }
      } else {
        console.warn('arkivet2fs: could not read ' + pid, answer.error);
      }
    }
  } catch (e) {
    console.warn('arkivet2fs: reading FS persons', e);
  } finally {
    if (tab) tab.close();
  }
  return out;
}

// The paired tree persons' own pages, for the facts beside the record's: read in the
// background once the page is shown (one hidden window at a time, after a census's
// families), at most MAX_DETAIL_READS for a record; the rows are redrawn as they come
const MAX_DETAIL_READS = 12;
let detailsQueue = Promise.resolve();
function readDetails() {
  state.details = state.details || {};
  state.detailsPending = state.detailsPending || new Set();
  state.detailsAsked = state.detailsAsked || new Set();
  const pids = [...new Set(state.rows.map((r) => r.pid()))]
    .filter((pid) => PID_PATTERN.test(pid) && !fullTree(pid) && !state.detailsAsked.has(pid))
    .slice(0, Math.max(0, MAX_DETAIL_READS - state.detailsAsked.size));
  readCouple();
  if (!pids.length) return detailsQueue;
  for (const pid of pids) { state.detailsAsked.add(pid); state.detailsPending.add(pid); }
  for (const row of state.rows) row.showFacts();
  detailsQueue = detailsQueue.then(() => state.residenceRead).then(async () => {
    const read = await readTreePersons(pids.filter((pid) => !fullTree(pid))).catch(() => ({}));
    Object.assign(state.details, read);
    for (const pid of pids) state.detailsPending.delete(pid);
    for (const row of state.rows) row.showFacts();
    readCouple();
    showFsCheck();  // a title may have taken a tree person's name (unnamedChildTitle())
    readPlaceNames();  // FS's names of the places the tree persons' facts name
  });
  return detailsQueue;
}

// A marriage's groom whose page, as kept, doesn't have the bride paired with him (they
// were made a couple since): read again, once for the two, or the marriage would never
// be offered (factAdditions()). Not while his page is still to be read.
function readCouple() {
  state.couplesAsked = state.couplesAsked || new Set();
  for (const row of state.rows) {
    const pid = row.pid().toUpperCase(), bride = pairedBride(row);
    const full = bride && PID_PATTERN.test(pid) && fullTree(pid);
    const key = pid + ' ' + bride;
    if (!full || state.couplesAsked.has(key)) continue;
    if ((full.families || []).some((f) => f.spouse && String(f.spouse.pid || '').toUpperCase() === bride)) continue;
    state.couplesAsked.add(key);
    detailsQueue = detailsQueue.then(() => state.residenceRead).then(async () => {
      const person = (await readTreePersons([pid], [pid]).catch(() => ({})))[pid];
      if (!person) return;
      await keepTree(pid, person);
      for (const r of state.rows) r.showFacts();
    });
  }
}

async function sessionTree(pid) {
  try { return (await chrome.storage.session.get('tree:' + pid))['tree:' + pid] || null; } catch (e) { return null; }
}

// Open the person's details page in the tab and ask fs_person.js for the person
async function readInTab(tabId, pid) {
  try {
    await Promise.race([navigate(tabId, personDetailsUrl(pid), false), new Promise((resolve) => setTimeout(resolve, 30000))]);
  } catch (e) {
    return { error: e.message || String(e) };
  }
  for (let tries = 0; tries < 10; tries++) {
    try {
      const answer = await Promise.race([
        chrome.tabs.sendMessage(tabId, { action: 'readPerson' }),
        new Promise((resolve) => setTimeout(() => resolve({ error: 'no answer' }), 30000))
      ]);
      if (answer) return answer;
    } catch (e) { /* the content script isn't there yet */ }
    // FS sent the tab to sign in after its page loaded
    if (await sentToSignIn(tabId)) {
      try {
        await backAfterSignIn(tabId);
      } catch (e) {
        return { error: e.message || String(e) };
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return { error: t('FamilySearch did not answer.') };
}

// The source's fields (`prefix` f; g for the other church book's)
function fillSource(record, prefix = 'f') {
  $(prefix + '-title').value = titleOfYear(record.title || '', record);
  if (state.unnamedTitles) delete state.unnamedTitles[prefix + '-title'];  // a new title: unnamedChildTitle() reads it again
  $(prefix + '-date').value = record.date || '';
  $(prefix + '-url').value = record.url || '';
  $(prefix + '-citation').value = record.citation || '';
  $(prefix + '-notes').value = record.notes || '';
  if (prefix !== 'f') return;
  state.filled = sourceFields();
  const link = $('da-link');
  link.href = daPageUrl(record.url);
  link.hidden = !record.url;
}

// --- An entry in both of a parish's church books ---------------------------------------
// A search hit can come with `also`, the same event in the parish's other church book
// (pairParallel(), da_match.js): the priest's ministerialbok and the parish clerk's
// klokkerbok, transcribed apart, with their own IDs and spellings. Both become
// sources, attached to the same people, the ministerialbok's first and tagged; each
// names its book and in its notes the other's entry and where the two differ.

// The other book's record and both books (their DA source pages, readSourcePage());
// the ministerialbok's record is `main`, the other `parallel`. A book that can't be
// read is null. An entry of the same book (DA's source), in its other transcription:
// `transcription`, the opened record `main`.
async function loadParallel(loaded, also) {
  if (!onDigitalArkivet(also)) throw new Error('Not a Digitalarkivet address: ' + also);
  const other = await loadFromDA(also);
  if (sameBook(loaded.record, other.record)) return { main: loaded, transcription: other };
  const book = async (record) => {
    try { return record.sourceUrl ? await fetchSource(record.sourceUrl) : null; } catch (e) {
      console.warn('arkivet2fs: could not read the source page ' + record.sourceUrl, e);
      return null;
    }
  };
  const first = { ...loaded, book: await book(loaded.record) };
  const second = { ...other, book: await book(other.record) };
  const ministerial = (x) => !!(x.book && x.book.series === 'ministerial');
  return ministerial(second) && !ministerial(first) ? { main: second, parallel: first } : { main: first, parallel: second };
}

// A book's name for the source: "Ministerialbok A-13"; without its page, the source title
const bookName = (book, record) => (book && book.book) || record.sourceTitle || '';
// Where it is: "Kristiansand domprosti, AV/SAK-1112-0006/F/Fa/L0013"
const bookPlace = (book) => (book ? [book.archive.replace(/^[^:]*:\s*/, ''), book.reference].filter(Boolean).join(', ') : '');

// The title and citation with the book named: after the source title in both
// ("… (1001P), Ministerialbok A-13 - Birth"; "…(1001P)," Ministerialbok A-13, …"),
// so that the two sources are told apart (FS's SourceBox by title, too)
function withBook(record, book) {
  const name = bookName(book, record);
  if (!name || !book) return record;
  const parts = record.title.split(' - ');
  if (parts.length >= 3) parts[parts.length - 2] += ', ' + name;
  else parts.push(name);
  const place = book.reference ? ', ' + book.reference : '';
  const citation = record.citation.includes('," ') ? record.citation.replace('," ', '," ' + name + place + ', ')
    : name + place + '; ' + record.citation;
  return { ...record, title: parts.join(' - '), citation };
}

// The notes' entries: "Label: value" lines before "--- Persons ---" (the person's own
// fields, the record's details; not the permanent ID), and the persons after it
function noteEntries(notes) {
  const fields = [], persons = [];
  let inPersons = false;
  for (const line of String(notes || '').split('\n')) {
    if (line.trim() === '--- Persons ---') { inPersons = true; continue; }
    if (inPersons && !line.trim()) break;
    const m = line.match(/^([^:]+): (.*)$/);
    if (!m || /^permanent id$/i.test(m[1])) continue;
    (inPersons ? persons : fields).push({ label: m[1], value: m[2].replace(/ \*(?= \(|$)/, '').trim() });
  }
  return { fields, persons };
}

// Two lists' items paired: by role (`role`), then the first given name (`name`), else
// in order; [a, b] with null for one the other list lacks
function matchByRole(as, bs, role, name) {
  const left = [...bs];
  const pairs = as.map((a) => {
    const same = left.filter((b) => role(b) === role(a));
    const b = same.find((x) => sameGiven(firstGiven(name(x)), firstGiven(name(a)))) || same[0] || null;
    if (b) left.splice(left.indexOf(b), 1);
    return [a, b];
  });
  return pairs.concat(left.map((b) => [null, b]));
}

// The two entries side by side, from what their sources say: the date, the page (the
// citation's), each field of the notes, each person → [{ label, a, b, same }]
function compareRecords(a, b) {
  const rows = [];
  const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const add = (label, x, y) => { if (x || y) rows.push({ label, a: x || '', b: y || '', same: norm(x) === norm(y) }); };
  const page = (r) => (String(r.citation || '').match(/, (pp?\. [^,;]+),/) || [])[1];
  add('Date', a.date, b.date);
  add('Page', page(a), page(b));
  const ea = noteEntries(a.notes), eb = noteEntries(b.notes);
  const value = (list, label) => list.filter((f) => f.label === label).map((f) => f.value).join('; ');
  for (const label of new Set([...ea.fields, ...eb.fields].map((f) => f.label))) add(label, value(ea.fields, label), value(eb.fields, label));
  for (const [p, q] of matchByRole(ea.persons, eb.persons, (x) => x.label, (x) => x.value)) {
    add((p || q).label, p ? p.value : '', q ? q.value : '');
  }
  return rows;
}

// The notes' section on the other book's entry (English, as the source is), with
// where it differs: "Mother: Astri Larsdtr. (here: Astri Larsdatter)"
function parallelNote(other, book, rows, theirs) {
  const place = bookPlace(book);
  return entryNote(RECORDED,
    bookName(book, other) + (place ? ' (' + place + ')' : '') + (other.permanentId ? ', Permanent ID ' + other.permanentId : '') + ', ' + other.url, rows, theirs);
}

// The notes' section on the entry in the book's other transcription, the same way
const RECORDED = '--- Also recorded in ---';
const TRANSCRIBED = '--- Also transcribed as ---';
function transcriptionNote(other, rows, theirs) {
  return entryNote(TRANSCRIBED, (other.permanentId ? 'Permanent ID ' + other.permanentId + ', ' : '') + other.url, rows, theirs);
}

// The other entry's section: its heading, where it is, and the rows (compareRecords())
// where it differs from this one (`theirs`, 'a' or 'b', is its side)
function entryNote(heading, where, rows, theirs) {
  const ours = theirs === 'a' ? 'b' : 'a';
  const lines = [heading, where];
  const differs = rows.filter((r) => !r.same);
  if (!differs.length) lines.push('The two entries agree.');
  else {
    lines.push('Differences there:');
    for (const r of differs) {
      lines.push(r.label + ': ' + (r[theirs] || 'not there') + ' (' + (r[ours] ? 'here: ' + r[ours] : 'not here') + ')');
    }
  }
  return lines.join('\n');
}

// The other book's person for a person of the main record (renames carry over)
function counterpart(person) {
  if (!state.parallel) return null;
  const pair = matchByRole(state.record.people, state.parallel.record.people, (p) => p.roleEnglish || p.role, (p) => p.name)
    .find(([p]) => p && p.id === person.id);
  return pair ? pair[1] : null;
}

// --- An entry transcribed twice ---------------------------------------------------
// DA had some church books transcribed again, years apart (a historical society's
// after a volunteer's), and has both, an entry in each with its own IDs: the same
// title, the same people. One source is made of it, or the SourceBox's source of the
// other transcription is used (its fields kept, this one's entry added to its notes,
// withFsChoices()); its notes name the other transcription's entry and where the two
// differ. Found by the search (a hit's `also` of the same source, pairParallel()) or by
// the SourceBox check (transcribedAgain()).

// The other transcription's entry: in `state.transcription` ({record, rows}), in the
// notes ("--- Also transcribed as ---") and side by side under the source
function fillTranscription(other) {
  const rows = compareRecords(state.record, other.record);
  state.transcription = { record: other.record, rows };
  const notes = $('f-notes');
  if (!notes.value.includes(TRANSCRIBED)) notes.value = notes.value.trim() + '\n\n' + transcriptionNote(other.record, rows, 'b');
  showComparison(rows, t('This transcription'), t('The other transcription'), $('compare-t'));
  $('transcription').hidden = false;
}

// The SourceBox's source of this title is of another record, made by this extension
// from the same book (its citation quotes the source title): when its record (its web
// page, read from DA) is this entry in the book's other transcription, that's taken as
// such (fillTranscription()), and the check is made again
async function transcribedAgain(found) {
  const fields = found && found.otherFields;
  const record = state.record;
  if (!fields || state.parallel || state.transcription || !record || !record.sourceTitle) return false;
  if (!String(fields.citation || '').includes('"' + record.sourceTitle + ',"') || !onDigitalArkivet(fields.url)) return false;
  try {
    const tried = state.transcriptionTried = state.transcriptionTried || new Set();
    if (tried.has(fields.url)) return false;
    const other = await loadFromDA(fields.url);
    tried.add(fields.url);
    if (!sameBook(record, other.record) || other.record.date !== record.date || !sameEntry(record, other.record)) return false;
    fillTranscription(other);
    return true;
  } catch (e) {
    console.warn('arkivet2fs: could not read the record of the SourceBox\'s source ' + fields.url, e);
    return false;
  }
}

// FS's copy of the source is of the other transcription's entry: its web page and
// citation name that entry's IDs, none of this one's
function ofOtherTranscription(fields) {
  if (!state.transcription || !fields) return false;
  const text = (fields.url || '') + '\n' + (fields.citation || '');
  const named = (record) => recordPersonIds(record).some((id) => text.includes(id));
  return named(state.transcription.record) && !named(state.record);
}

// FS's notes (the other transcription's entry) with this entry's section added, once
function withThisTranscription(fsNotes) {
  const notes = fsNotes.trim();
  const id = state.record.permanentId;
  if (notes.includes(TRANSCRIBED) && (!id || notes.includes(id))) return notes;
  return notes + '\n\n' + transcriptionNote(state.record, state.transcription.rows, 'a');
}

// The comparison table: what each book says, differences marked
function showComparison(rows, mainName, otherName, table = $('compare')) {
  const cell = (tag, text) => el(tag, { text });
  table.replaceChildren(
    el('thead', {}, [el('tr', {}, [cell('th', ''), cell('th', mainName), cell('th', otherName)])]),
    el('tbody', {}, rows.map((r) => el('tr', { class: r.same ? '' : 'differs' },
      [cell('th', ['Date', 'Page'].includes(r.label) ? t(r.label) : r.label), cell('td', r.a || '—'), cell('td', r.b || '—')])))
  );
}

// --- Running on FS --------------------------------------------------------------------

function log(text, kind = '') {
  const li = el('li', { class: kind, text });
  $('log').append(li);
  li.scrollIntoView({ block: 'nearest' });
  return li;
}

function waitForLoad(tabId) {
  let listener;
  const loaded = new Promise((resolve) => {
    listener = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  loaded.cancel = () => chrome.tabs.onUpdated.removeListener(listener);
  return loaded;
}

// Until the tab has stopped loading. Firefox reports a new tab's or window's first page,
// about:blank, as complete, at times only after the page asked for has started loading:
// a load is done only when the tab isn't loading still
async function settled(tabId) {
  for (let i = 0; i < 5; i++) {
    const next = waitForLoad(tabId);
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.status !== 'loading') {
      next.cancel();
      return;
    }
    await next;
  }
}

async function openTab(url) {
  const here = await chrome.tabs.getCurrent();
  const tab = await chrome.tabs.create({ url, active: true, index: here ? here.index + 1 : undefined });
  await waitForLoad(tab.id);
  await settled(tab.id);
  asked.set(tab.id, { url, active: true });
  if (onFamilySearch(url) && await sentToSignIn(tab.id)) await backAfterSignIn(tab.id);
  return tab.id;
}

// The FS tab run() worked in, closed, and the linker's own tab brought forward
async function closeWorkTab(tabId) {
  asked.delete(tabId);
  await chrome.tabs.remove(tabId).catch(() => {});  // the user may have closed it
  await backToLinker();
}

// The linker's own tab and window brought forward
async function backToLinker() {
  const here = await chrome.tabs.getCurrent();
  if (!here) return;
  await chrome.tabs.update(here.id, { active: true }).catch(() => {});
  await chrome.windows.update(here.windowId, { focused: true }).catch(() => {});
}

// The slow waits on FS (3 s or more: fs_attach.js `waits`, and pages loading) since the
// record was opened or the last run started, for the report: which waits make the pauses
const slowWaits = [];
function noteWaits(name, waits) {
  for (const { what, ms, ranOut } of waits) {
    if (ms >= 3000) slowWaits.push(name + ': ' + what + ', ' + (ms / 1000).toFixed(1) + ' s' + (ranOut ? ' (ran out)' : ''));
  }
}

// A tab to a page, and its load. Chrome sometimes refuses to start the navigation
// ("Navigation rejected.", nothing more said, while FS's page is busy), so it's tried
// again a moment later. `active` brings the tab forward in its window (run()'s tab: a
// tab in the background has its timers throttled); a hidden tab is alone in its window.
async function navigate(tabId, url, active = true, again = true) {
  const start = Date.now();
  for (let attempt = 1; ; attempt++) {
    const loaded = waitForLoad(tabId);
    try {
      await chrome.tabs.update(tabId, active ? { url, active: true } : { url });
    } catch (e) {
      loaded.cancel();
      if (attempt >= NAVIGATE_TRIES) throw e;
      console.info('arkivet2fs: navigating to ' + url + ' failed (' + (e.message || e) + '); trying again');
      await sleep(attempt * 1000);
      continue;
    }
    await loaded;
    await settled(tabId);
    noteWaits('navigate', [{ what: 'the page to load', ms: Date.now() - start }]);
    asked.set(tabId, { url, active });
    // signed out: FS's page sent the tab to sign in; the page again once signed in
    if (again && onFamilySearch(url) && await sentToSignIn(tabId)) await backAfterSignIn(tabId);
    return;
  }
}

const NAVIGATE_TRIES = 3;

// --- Signing in to FamilySearch. A signed-out user's FS page sends the tab to FS's
// sign-in (/auth/…, then ident.familysearch.org, a site the extension can't read: the tab
// has no url). The linker waits for the user to sign in, then goes on where it was.

// The page each FS tab was last sent to (navigate(), openTab()), and whether it's in front
const asked = new Map();

// Whether an address is FS's sign-in: its /auth/ pages, or none (a site the extension
// can't read, as FS's sign-in page)
function atSignIn(address) {
  return !address || (onFamilySearch(address) && new URL(address).pathname.startsWith('/auth/'));
}

// Whether FS sent a tab the linker sent to a page (navigate(), openTab()) to its sign-in
async function sentToSignIn(tabId) {
  if (!asked.has(tabId)) return false;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  return !!tab && atSignIn(tab.url);
}

// The user signed in, then the tab sent to its page again; throws when the user closes
// the sign-in tab
async function backAfterSignIn(tabId) {
  const page = asked.get(tabId);
  await signIn(page.active ? tabId : null);
  await navigate(tabId, page.url, page.active, false);
}

// One sign-in at a time, which every FS tab waiting for it shares. A tab in front (run()'s)
// shows the sign-in page itself; for a hidden one, FS's sign-in opens in a tab next to the
// linker's (with its address bar, as a sign-in page should be), closed once signed in
let signingIn = null;
function signIn(tabId = null) {
  if (!signingIn) signingIn = waitForSignIn(tabId).finally(() => { signingIn = null; });
  return signingIn;
}

async function waitForSignIn(tabId) {
  const status = $('status');
  const shown = !status.hidden;  // main()'s stages, else the run's log
  const before = status.textContent;
  const note = t('Please sign in to FamilySearch in its tab; the linker goes on once you have.');
  if (shown) status.textContent = note;
  else log(note);
  let own = null;
  if (tabId === null) {
    const here = await chrome.tabs.getCurrent();
    own = await chrome.tabs.create({ url: SIGN_IN_URL, active: true, index: here ? here.index + 1 : undefined });
    tabId = own.id;
  }
  try {
    await signedIn(tabId);
  } finally {
    if (own) await closeWorkTab(own.id);
    if (shown) status.textContent = before;
  }
  if (!shown) log(t('Signed in to FamilySearch.'), 'ok');
}

// Until the tab is on an FS page other than the sign-in, loaded
function signedIn(tabId) {
  return new Promise((resolve, reject) => {
    const done = (end) => {
      chrome.tabs.onUpdated.removeListener(updated);
      if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.removeListener(removed);
      end();
    };
    const check = () => chrome.tabs.get(tabId).then((tab) => {
      if (tab.status !== 'loading' && onFamilySearch(tab.url) && !atSignIn(tab.url)) done(resolve);
    }, () => removed(tabId));
    const updated = (id) => { if (id === tabId) check(); };
    const removed = (id) => {
      if (id === tabId) done(() => reject(new Error(t('The FamilySearch tab was closed before you signed in.'))));
    };
    chrome.tabs.onUpdated.addListener(updated);
    if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(removed);
    check();  // signed in already
  });
}

// How long a step may take to answer: more than its waits together when FS is slow
// (fs_attach.js FORM_WAIT for each form), so a step still at work, perhaps saving, isn't
// given up
const STEP_LIMIT = 240000;
// One step in the FS tab (fs_attach.js); only while the tab is still on FamilySearch (the
// user may have taken it elsewhere)
async function step(tabId, name, args, again = true) {
  const tab = await chrome.tabs.get(tabId);
  // FS sent the tab to sign in after its page loaded: once signed in, the page again
  const resumed = async () => {
    try {
      await backAfterSignIn(tabId);
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
    return step(tabId, name, args, false);
  };
  if (again && atSignIn(tab.url) && asked.has(tabId)) return resumed();
  if (!onFamilySearch(tab.url)) {
    // (no url: a site the extension has no access to, as FS's sign-in page)
    console.info('arkivet2fs: the FamilySearch tab is not on FamilySearch for ' + name + ' (' + (tab.url || 'no address') + ', ' + tab.status + ')');
    return { ok: false, error: tab.url ? t('The FamilySearch tab is no longer on FamilySearch.')
      : t('The FamilySearch tab is on a page the extension cannot read, perhaps the sign-in page. Please sign in to FamilySearch and try again.') };
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['fs_attach.js'] });
  } catch (e) {
    // the tab sent to sign in meanwhile: no access to the page
    if (again && await sentToSignIn(tabId)) return resumed();
    throw e;
  }
  const answer = await Promise.race([
    chrome.tabs.sendMessage(tabId, { linker: name, args }),
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: t('FamilySearch did not answer in time.') }), STEP_LIMIT))
  ]);
  noteWaits(name, (answer && answer.waits) || []);
  // (a step that may have saved before it failed isn't run again: factStep()'s rule)
  const rerun = !answer || !ONCE_SAVED.has(name) || answer.unsaved;
  if (!(answer && answer.ok) && again && rerun && await sentToSignIn(tabId)) return resumed();
  if (!answer) return { ok: false, error: t('FamilySearch did not answer.') };
  return answer.ok ? answer : { ...answer, error: fsMessage(answer.error) };
}

// Whether an address is on FamilySearch (https, www.familysearch.org: the manifest's
// host). Without the extension's access to a tab's site, its url is empty: not
// FamilySearch (its sign-in page, ident.familysearch.org, is such a site).
function onFamilySearch(address) {
  try {
    const url = new URL(address || '');
    return url.protocol === 'https:' && url.hostname === 'www.familysearch.org';
  } catch (e) {
    return false;
  }
}

// The plan from the page: the source, and each paired person (PIDs checked)
// (with the other church book's entry, `parallel`, its source: no tags, a distinct title)
function readPlan(attach) {
  const sourceOf = (prefix, i) => withFsChoices(reviewedSource(prefix), i);
  const source = sourceOf('f', 0);
  if (!source.title) throw new Error(t('The source needs a title.'));
  const parallel = state.parallel ? sourceOf('g', 1) : null;
  if (parallel && !parallel.title) throw new Error(t('The source of the other church book needs a title.'));
  if (parallel && parallel.title === source.title) throw new Error(t('The two sources need different titles: FamilySearch would take them for one.'));
  // Without attaching ("Create source only", "Update source only"): only the pairs with
  // facts ticked, added for those who have the source already (report #11: they were
  // dropped without a word)
  const pairs = [];
  {
    for (const row of state.rows) {
      const pid = row.pid();
      if (!pid) continue;
      if (!attach && !(row.additions ? row.additions() : []).length) continue;
      if (!PID_PATTERN.test(pid)) throw new Error(t('"{pid}" (for {name}) is not a FamilySearch ID like XXXX-XXX.', { pid, name: row.label() }));
      if (pairs.some((p) => p.pid === pid)) throw new Error(t('{pid} is chosen for two people in the record.', { pid }));
      const tags = row.tags();
      const additions = row.additions ? row.additions() : [];
      for (const a of additions) {
        const v = a.value;
        const empty = a.type === 'ALTERNATE_NAME' ? !(v.given || v.surname) : !(v.date || v.place || v.description);
        if (empty) throw new Error(t('"{what}" for {name} is empty: fill it in or untick it.', { what: additionLabel(a), name: row.label() }));
        // FS's form keeps Save off for a birth added with a date and no place (reports #8, #9)
        if (!empty && a.action === 'add' && a.type === 'BIRTH' && !String(v.place || '').trim()) {
          throw new Error(t('FamilySearch takes no birth without a place: fill in the place of "{what}" for {name}, or untick it.', { what: additionLabel(a), name: row.label() }));
        }
      }
      // A fact added is tagged once saved (saveAdditions()), not when attaching: the
      // person hasn't it yet, or has another (a residence of another year)
      const later = additions.filter((a) => a.action === 'add').map((a) => a.fact);
      const now = tags.filter((tag) => !later.includes(tag));
      const kind = row.person ? roleKind(row.person) : '';
      pairs.push({ pid, label: row.label(), kind, reason: row.reason(), additions,
        tags: attach ? now.filter((tag) => tag !== 'Residence') : [], residence: attach && now.includes('Residence') });
    }
    if (attach && !pairs.length) throw new Error(t('Choose a tree person for someone in the record, or use "Create source only".'));
  }
  const couple = attach ? marriageCouple(pairs) : null;
  return { source, ...(parallel ? { parallel } : {}), pairs, ...(couple ? { couple } : {}) };
}

// A marriage's groom and bride, both paired: the source goes to their couple
// relationship too, as FS attaches its own marriage records ({pids, label, date, reason})
function marriageCouple(pairs) {
  const record = state.record || {};
  if ((record.recordTypeInfo || {}).type !== 'marriage') return null;
  const groom = pairs.filter((p) => p.kind === 'groom'), bride = pairs.filter((p) => p.kind === 'bride');
  if (groom.length !== 1 || bride.length !== 1) return null;
  const year = recordYear();
  const label = t('{a} and {b}', { a: groom[0].label, b: bride[0].label });
  // the marriage's date, for its tag (tagCouple()); not when it is ticked to be saved
  const row = (state.rows || []).find((r) => roleKind(r.person) === 'groom');
  const married = row && recordFacts(row.person, record).Marriage;
  const ticked = (groom[0].additions || []).some((a) => a.couple);
  const date = married && married.year && !ticked ? mergeDate(married.date && married.date.year ? married.date : { year: married.year }, false, null) : '';
  return { pids: [groom[0].pid, bride[0].pid], label, date,
    reason: t('Marriage of {names}', { names: label }) + (year ? ' (' + year + ')' : '') + ' ' + t('on Digitalarkivet, {id}.', { id: record.permanentId || record.url }) };
}

// Both books' sources: each named by its book, with the other's entry in the notes,
// side by side above the other's fields
function fillParallel(main, parallel) {
  const rows = compareRecords(main.record, parallel.record);
  const mainName = bookName(main.book, main.record), otherName = bookName(parallel.book, parallel.record);
  const named = (x) => withBook(x.record, x.book);
  const a = named(main), b = named(parallel);
  fillSource({ ...a, notes: a.notes + '\n\n' + parallelNote(parallel.record, parallel.book, rows, 'b') });
  fillSource({ ...b, notes: b.notes + '\n\n' + parallelNote(main.record, main.book, rows, 'a') }, 'g');
  $('source-heading').textContent = t('Source: {book}', { book: mainName });
  $('parallel-heading').textContent = t('Also in {book}', { book: otherName });
  showComparison(rows, mainName, otherName);
  state.books = [mainName, otherName];
  $('parallel').hidden = false;
}

const logTags = (pair, result) => log(t('Tags for {name}: {tags}', { name: pair.label,
  tags: result.changed.length ? result.changed.map(fsMessage).join(' ') : t('as they were') }) +
  (result.notes.length ? '. ' + t('Not tagged: {tags}', { tags: result.notes.map(fsMessage).join(', ') }) : '') + '.', result.notes.length ? 'near' : 'ok');

// fs_attach.js's messages (it runs in the FS page, without i18n.js) in the user's
// language: its fixed texts, the ones with a name or number in them, and the tags
function fsMessage(text) {
  if (!text || uiLanguage() === 'en') return text;
  const tagLabel = (id) => t((TAGS.find(([tag]) => tag === id) || [id, id])[1]);
  let m;
  if ((m = text.match(/^\+(\w+)$/))) return '+' + tagLabel(m[1]);
  if ((m = text.match(/^(\w+) \(the person has none\)$/))) return t('{tag} (the person has none)', { tag: tagLabel(m[1]) });
  if ((m = text.match(/^Residence \(the person has (\d+); tag the right one by hand\)$/))) {
    return t('Residence (the person has {n}; tag the right one by hand)', { n: m[1] });
  }
  if ((m = text.match(/^FamilySearch showed another person \((.*)\) for (.*)\.$/))) {
    return t('FamilySearch showed another person ({shown}) for {pid}.', { shown: m[1], pid: m[2] });
  }
  if ((m = text.match(/^FamilySearch did not show the person (\S+) \(is the ID right, and is the source not already attached\?\) in time\.$/))) {
    return t('FamilySearch did not show the person {pid} (is the ID right, and is the source not already attached?) in time.', { pid: m[1] });
  }
  if ((m = text.match(/^FamilySearch did not open the tree person (\S*)\. Please sign in to FamilySearch and try again\.$/))) {
    return t('FamilySearch did not open the tree person {pid}. Please sign in to FamilySearch and try again.', { pid: m[1] });
  }
  // The couple steps'
  if ((m = text.match(/^FamilySearch showed another couple \((.*)\) for (.*) and (.*)\.$/))) {
    return t('FamilySearch showed another couple ({shown}) for {a} and {b}.', { shown: m[1], a: m[2], b: m[3] });
  }
  if ((m = text.match(/^FamilySearch (shows no couple relationship to open|gave no couple relationship ID) for (\S+) and (\S+)\.$/))) {
    return t(m[1] === 'gave no couple relationship ID' ? 'FamilySearch gave no couple relationship ID for {a} and {b}.'
      : 'FamilySearch shows no couple relationship to open for {a} and {b}.', { a: m[2], b: m[3] });
  }
  // The fact steps' messages, with the fact's English name
  const fact = (name) => t(name === 'custom event' ? 'Custom event' : name.charAt(0).toUpperCase() + name.slice(1)).toLowerCase();
  if ((m = text.match(/^FamilySearch already has a (.+) for this person; change it instead\.$/))) {
    return t('FamilySearch already has a {fact} for this person; change it instead.', { fact: fact(m[1]) });
  }
  if ((m = text.match(/^FamilySearch shows no button to (add|change) the (.+)\.$/))) {
    return t(m[1] === 'add' ? 'FamilySearch shows no button to add the {fact}.' : 'FamilySearch shows no button to change the {fact}.', { fact: fact(m[2]) });
  }
  if ((m = text.match(/^FamilySearch has more than one (.+) and none is clearly this one; tag the source to it by hand\.$/))) {
    return t('FamilySearch has more than one {fact} and none is clearly this one; tag the source to it by hand.', { fact: fact(m[1]) });
  }
  if ((m = text.match(/^FamilySearch shows no way to open the (.+)\.$/))) return t('FamilySearch shows no way to open the {fact}.', { fact: fact(m[1]) });
  if ((m = text.match(/^FamilySearch did not save the ([a-z ]+)(?:\.|: (.*))$/s))) {
    return m[2] === undefined ? t('FamilySearch did not save the {fact}.', { fact: fact(m[1]) })
      : t('FamilySearch did not save the {fact}: {detail}', { fact: fact(m[1]), detail: m[2] });
  }
  if ((m = text.match(/^FamilySearch saved the ([a-z ]+) as "(.*)", not (.*)\. Change it by hand\.$/s))) {
    return t('FamilySearch saved the {fact} as "{shown}", not {value}. Change it by hand.', { fact: fact(m[1]), shown: m[2], value: m[3] });
  }
  if ((m = text.match(/^FamilySearch saved the ([a-z ]+) without its place \((.*)\)\. Add the place by hand\.$/s))) {
    return t('FamilySearch saved the {fact} without its place ({place}). Add the place by hand.', { fact: fact(m[1]), place: m[2] });
  }
  if ((m = text.match(/^FamilySearch did not take the ([a-z ]+)(?:\.|: (.*))$/s))) {
    return m[2] === undefined ? t('FamilySearch did not take the {fact}.', { fact: fact(m[1]) })
      : t('FamilySearch did not take the {fact}: {detail}', { fact: fact(m[1]), detail: m[2] });
  }
  if ((m = text.match(/^FamilySearch's security service blocked the page(?: \((.*)\))?\. Open FamilySearch in this browser to see why; its page says what to do\.$/))) {
    if (m[1] === undefined) return t("FamilySearch's security service blocked the page. Open FamilySearch in this browser to see why; its page says what to do.");
    const detail = m[1].replace(/^error /, t('error') + ' ').replace(/incident ID /, t('incident ID') + ' ');
    return t("FamilySearch's security service blocked the page ({detail}). Open FamilySearch in this browser to see why; its page says what to do.", { detail });
  }
  if ((m = text.match(/^FamilySearch did not show (.*) in time\.$/))) return t('FamilySearch did not show {what} in time.', { what: t(m[1]) });
  return tMessage(text);
}

// --- What FS already has ------------------------------------------------------------
// As FS's own Source Linker flags a record already attached: the SourceBox is searched
// for the source's title (and the other church book's), in all folders, and each one
// found is read on its Attached To page (fs_attach.js findSource, attachedTo). In
// state.fsCheck: {sources: [{title, book, id, ids, persons: [{pid, name}]}]} (`id` null:
// not in the SourceBox; `ids`: all of that title), {checking: true}, or {error}. The
// source's note says so, each row whether its tree person has the source already, and
// "Create source and attach" uses the source and attaches only those who lack it.

const attachedToUrl = (id) => 'https://www.familysearch.org/en/tree/sources/attachedTo/' + encodeURIComponent(id);

// The paired PIDs (valid ones, once each)
function pairedPids(rows) {
  return [...new Set((rows || []).map((r) => (r.pid() || '').toUpperCase()).filter((p) => PID_PATTERN.test(p)))];
}

// Who a source found in the SourceBox is attached to, against the people paired here
function attachedText(source, paired) {
  const on = new Set(source.persons.map((p) => p.pid.toUpperCase()));
  const n = paired.filter((pid) => on.has(pid)).length, m = paired.length;
  const names = (persons) => persons.map((p) => (p.name ? p.name + ' ' : '') + '(' + p.pid + ')').join(', ');
  const parts = [];
  if (!source.persons.length) parts.push(t('It is not attached to anyone yet.'));
  else if (!m) parts.push(t('It is attached to {names}.', { names: names(source.persons) }));
  else {
    if (n === m) parts.push(t(m === 1 ? 'It is already attached to the person paired here.' : 'It is already attached to all {m} people paired here.', { m }));
    else if (!n) parts.push(t(m === 1 ? 'It is not attached to the person paired here yet.' : 'It is not attached to the {m} people paired here yet.', { m }));
    else parts.push(t('It is attached to {n} of the {m} people paired here; the others will be attached.', { n, m }));
    const others = source.persons.filter((p) => !paired.includes(p.pid.toUpperCase()));
    if (others.length) parts.push(t('Also attached to {names}, not paired here.', { names: names(others) }));
  }
  if (source.ids.length > 1) parts.push(t('The SourceBox has {n} sources with this title; the first is used.', { n: source.ids.length }));
  return parts.join(' ');
}

// A row's tree person and the sources found: {text, kind, linked} or null (nothing to say);
// linked is 'all' (attached to every source here), 'some' (to one of two, or one of two
// not in the SourceBox yet) or 'none'
function rowCheckText(check, pid) {
  pid = (pid || '').toUpperCase();
  if (!check || !check.sources || !PID_PATTERN.test(pid)) return null;
  const found = check.sources.filter((s) => s.id);
  if (!found.length) return null;
  const on = found.map((s) => s.persons.some((p) => p.pid.toUpperCase() === pid));
  if (check.sources.length === 1) {
    return on[0] ? { text: t('Already has this source on FamilySearch'), kind: 'ok', linked: 'all' }
      : { text: t('Not attached to this source yet'), kind: 'muted', linked: 'none' };
  }
  if (found.length === check.sources.length && on.every(Boolean)) return { text: t('Already has both sources on FamilySearch'), kind: 'ok', linked: 'all' };
  return { text: found.map((s, i) => t(on[i] ? '{book}: already attached' : '{book}: not attached yet', { book: s.book })).join('; '),
    kind: on.some(Boolean) ? 'ok' : 'muted', linked: on.some(Boolean) ? 'some' : 'none' };
}

// A translated text with a link in place of one of its values
function withLink(text, params, key, href) {
  const [before, after] = t(text, { ...params, [key]: '\u0000' }).split('\u0000');
  return [document.createTextNode(before), el('a', { href, target: '_blank', rel: 'noopener', text: params[key] }), document.createTextNode(after || '')];
}

// What the check found, on each source's box and on the rows: a box whose source is in
// the SourceBox is tinted (as the rows of people who have it), with a link to the
// source's Attached To page whose tooltip tells who has it; a note only while checking
// again, when the check failed, or when the title has changed since
function showFsCheck() {
  const check = state.fsCheck;
  const paired = pairedPids(state.rows);
  const known = [];  // per source: whether it's in the SourceBox
  [['source', 'fs-check', 'fs-link', 'f-title'], ['parallel', 'fs-check-g', 'fs-link-g', 'g-title']].forEach(([boxId, noteId, linkId, titleId], i) => {
    const box = $(boxId), note = $(noteId), link = $(linkId);
    const source = check && check.sources && check.sources[i];
    const changed = !!source && $(titleId).value.trim() !== source.title;
    const found = !!source && !!source.id && !changed;
    if (i === 0 || state.parallel) known.push(found);
    box.classList.toggle('in-sourcebox', found);
    link.hidden = !found;
    if (found) {
      link.href = fsPageUrl(attachedToUrl(source.id));
      link.title = t('Already in your SourceBox ({id}).', { id: source.id }) + ' ' + attachedText(source, paired);
    }
    let text = null, kind = 'muted';
    if (check && check.checking && !$('linker').hidden) text = t('Checking your SourceBox on FamilySearch…') + ' ' + windowNote();
    else if (check && check.error && i === 0) { text = t('Not checked on FamilySearch: {error}', { error: check.error }); kind = 'bad'; }
    else if (changed) { text = t('The title has changed since the SourceBox was checked.'); kind = 'near'; }
    note.hidden = !text;
    if (!text) return;
    note.className = 'fs-check small ' + kind;
    const again = el('button', { type: 'button', class: 'link small', text: t('Check the SourceBox again') });
    again.addEventListener('click', () => checkOnFamilySearch());
    note.replaceChildren(document.createTextNode(text), ...(check.checking ? [] : [again]));
  });
  const [withAttach, only] = actionLabels(known);
  $('attach').textContent = $('intro-action').textContent = t(withAttach);
  $('create-only').textContent = t(only);
  for (const row of state.rows || []) row.showCheck();
  showSourceDiffs();
}

// --- The SourceBox's copy of the source, field by field ----------------------------
const SOURCE_FIELDS = [['title', 'Title'], ['date', 'Date'], ['url', 'Web page'], ['citation', 'Citation'], ['notes', 'Notes']];

// The source's fields as reviewed here ('f' the main one, 'g' the other church book's)
function reviewedSource(prefix) {
  const v = (id) => $(prefix + '-' + id).value.trim();
  return { title: v('title'), date: v('date'), url: v('url'), citation: v('citation'), notes: v('notes') };
}

// The SourceBox's copy of source i, when the check read it and the title is still the one checked
function fsSource(i) {
  const check = state.fsCheck;
  const source = check && check.sources && check.sources[i];
  if (!source || !source.id || !source.fields) return null;
  return $(i ? 'g-title' : 'f-title').value.trim() === source.title ? source : null;
}

// A field as compared with FS's (fs_attach.js does the same): a citation without the
// day it was accessed (" : accessed 2 November 2026)"), which changes each run; notes
// without the extension's mark ("Created by Arkivet2FS …", "Modified by …")
function comparable(key, text) {
  const s = String(text || '').replace(/\r\n/g, '\n');
  if (key === 'citation') return s.replace(/ : accessed [^)]*\)/g, ' : accessed)').trim();
  if (key === 'notes') return s.split('\n').filter((l) => !/^(Created|Modified) by Arkivet2FS\b/.test(l.trim())).join('\n').trim();
  return s.trim();
}

// The fields that differ, both filled (an empty one here keeps FS's; one empty on FS is
// filled from here): [{key, label, fs, ours}]
function sourceDiffs(fs, ours) {
  const same = (key) => comparable(key, fs[key]) === comparable(key, ours[key]);
  return SOURCE_FIELDS.filter(([key]) => (ours[key] || '').trim() && (fs[key] || '').trim() && !same(key))
    .map(([key, label]) => ({ key, label, fs: fs[key].replace(/\r\n/g, '\n').trim(), ours: ours[key] }));
}

// FS's notes with the record's lines they lack added below
function mergeNotes(fs, ours) {
  const have = new Set(fs.split('\n').map((l) => l.trim()).filter(Boolean));
  const added = ours.split('\n').filter((l) => l.trim() && !have.has(l.trim()));
  return added.length ? fs.trim() + '\n\n' + added.join('\n') : fs.trim();
}

// FS's notes are an older copy of the extension's: they start with the same line
// ("Permanent ID: pd…"), so the record's are written over them
function olderCopy(fs, ours) {
  const first = (text) => (String(text).split('\n').find((l) => l.trim()) || '').trim();
  return /^Permanent ID: /.test(first(ours)) && first(fs) === first(ours);
}

// The choice for a differing field: 'record', 'fs', or for the notes 'merge'. FS's
// source of the other transcription's entry keeps its fields, the notes with this
// entry added.
function fieldChoice(i, d) {
  const kept = (state.fieldChoices || {})[i + ':' + d.key];
  if (kept) return kept;
  if (!i && ofOtherTranscription((fsSource(0) || {}).fields)) return d.key === 'notes' ? 'merge' : 'fs';
  return d.key === 'notes' && !olderCopy(d.fs, d.ours) ? 'merge' : 'record';
}

// The source as it will be written: the choices applied to the fields here
function withFsChoices(source, i) {
  const fs = fsSource(i);
  if (!fs) return source;
  const out = { ...source };
  const transcribed = !i && ofOtherTranscription(fs.fields);
  for (const d of sourceDiffs(fs.fields, source)) {
    const choice = fieldChoice(i, d);
    if (choice === 'fs') out[d.key] = d.fs;
    else if (choice === 'merge') out[d.key] = transcribed ? withThisTranscription(d.fs) : mergeNotes(d.fs, d.ours);
  }
  return out;
}

// Under each source found in the SourceBox: its differing fields, FS's beside a choice
function showSourceDiffs() {
  [['fs-fields', 'f'], ['fs-fields-g', 'g']].forEach(([id, prefix], i) => {
    const box = $(id);
    if (!box) return;
    const fs = fsSource(i);
    const other = state.fsCheck && state.fsCheck.sources && state.fsCheck.sources[i];
    if (other && (other.otherRecord || other.notOurs) && $(prefix + '-title').value.trim() === other.title) {
      box.hidden = false;
      box.replaceChildren(el('p', { class: 'small bad', text: other.otherRecord
        ? t('The source of this title in your SourceBox is of another record; give this source another title (add a name or the date).')
        : t('The source of this title in your SourceBox wasn\'t made by Arkivet2FS, so it is left as it is; give this source another title (add a name or the date).') }));
      return;
    }
    const diffs = fs ? sourceDiffs(fs.fields, reviewedSource(prefix)) : [];
    box.hidden = !diffs.length;
    if (!diffs.length) { box.replaceChildren(); return; }
    const choices = state.fieldChoices || (state.fieldChoices = {});
    const transcribed = !i && ofOtherTranscription(fs.fields);
    box.replaceChildren(
      el('div', { class: 'label muted', text: transcribed
        ? t('Your SourceBox has this source, made from the entry in the book\'s other transcription; it is used, with this entry added to its notes. For each field: keep FamilySearch\'s, or use this record\'s as below?')
        : t('Your SourceBox has this source with other fields. For each: keep FamilySearch\'s, or use the record\'s as below?') }),
      ...diffs.map((d) => {
        const select = el('select', { 'aria-label': t(d.label) }, [
          el('option', { value: 'record', text: t('Use the record\'s (as below)') }),
          ...(d.key === 'notes' ? [el('option', { value: 'merge', text: transcribed
            ? t('Keep FamilySearch\'s, with this transcription\'s entry added')
            : t('Keep FamilySearch\'s, with the record\'s new lines added') })] : []),
          el('option', { value: 'fs', text: t('Keep FamilySearch\'s') })]);
        select.value = fieldChoice(i, d);
        select.addEventListener('change', () => { choices[i + ':' + d.key] = select.value; });
        return el('div', { class: 'fs-field' }, [
          el('div', { class: 'fs-field-head' }, [el('strong', { text: t(d.label) }), select]),
          el('pre', { class: 'fs-field-value', text: d.fs })]);
      }));
  });
}

// The buttons' words: a source already in the SourceBox is updated, not created
function actionLabels(known) {
  if (known.length && known.every(Boolean)) return ['Update source and attach', 'Update source only'];
  if (known.some(Boolean)) return ['Create or update sources and attach', 'Create or update sources only'];
  return ['Create source and attach', 'Create source only'];
}

// A tab out of the user's way, for reading FS (a new tab in the tab strip distracts):
// alone in an unfocused popup window with the linker window's own position and size.
// The window manager stacks a window that doesn't take the focus just below the
// focused one (GNOME's does), so the linker covers it. Not minimized, and not moved off
// the screen: Chrome doesn't draw a minimized window, or a tab in the background, so
// FS's SourceBox list never loads there, and GNOME pulls a window back on screen. A
// covered window is still drawn on Linux; where Chrome stops drawing it (Windows and
// macOS track covered windows), show() raises it for the step tried again, back()
// raises the linker again; close() removes it.
// Said while FS is read in that window: it comes up in front of the linker's in Firefox,
// and in Chrome on desktops that don't stack it below
function windowNote() {
  return t('A FamilySearch window may come up meanwhile; leave it, it closes by itself.');
}
// `run()` in the hidden tab, and on a failure once more (`again()`, else `run()`) with the
// tab shown, as a covered window may not be drawn; not on FS's block page, which comes
// again when shown
async function shownRetry(tab, run, again = run) {
  try { return await run(); } catch (e) {
    if (e.blocked) throw e;
    await tab.show();
    try { return await again(); } finally { await tab.back(); }
  }
}

async function hiddenTab() {
  const here = await chrome.tabs.getCurrent();
  const options = { url: 'about:blank', type: 'popup', focused: false };
  let win;
  try {
    const own = here && await chrome.windows.get(here.windowId);
    win = await chrome.windows.create(own && own.state === 'normal'
      ? { ...options, left: own.left, top: own.top, width: own.width, height: own.height } : options);
  } catch (e) {
    win = await chrome.windows.create(options);  // bounds refused: where Chrome puts it
  }
  // Firefox ignores `focused: false` and focuses the new window: the linker's back on top
  if (here && win.focused) await chrome.windows.update(here.windowId, { focused: true }).catch(() => {});
  const tab = (win.tabs && win.tabs[0]) || (await chrome.tabs.query({ windowId: win.id }))[0];
  await settled(tab.id);  // its about:blank loaded, so its 'complete' isn't taken for FS's
  return {
    id: tab.id,
    show: () => { console.info('arkivet2fs: FamilySearch is read in a window on top for a moment'); return chrome.windows.update(win.id, { focused: true }).catch(() => {}); },
    back: async () => { if (here) await chrome.windows.update(here.windowId, { focused: true }).catch(() => {}); },
    close: () => { asked.delete(tab.id); return chrome.windows.remove(win.id).catch(() => {}); }
  };
}

// The DA permanent IDs of the people of the record a source is of (`i` 0: the record,
// 1: the other church book's): a source made from another person's entry of it, such
// as the bride's of a marriage, is of the same record
function sameRecordIds(i) {
  // the entry's in the book's other transcription, too: one source of both
  const records = i ? [state.parallel && state.parallel.record] : [state.record, state.transcription && state.transcription.record];
  return [...new Set(records.flatMap(recordPersonIds))];
}

// A record's DA person IDs: the page's and its people's
function recordPersonIds(record) {
  if (!record) return [];
  return [record.primaryPersonId, ...(record.people || []).map((p) => p.id)].filter((id) => DA_ID.test(id || ''));
}

// The mark's version and day for the notes of a source created or updated, "1.9.0,
// 21 December 2026" (fs_attach.js writes "Created by Arkivet2FS 1.9.0, 21 December
// 2026"), in English as the source is
function sourceStamp(now = new Date()) {
  let version = '';
  try { version = chrome.runtime.getManifest().version; } catch (e) { /* not in the extension */ }
  return [version, now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(', ');
}

// A source already in the SourceBox, written over with the fields as reviewed here;
// fs_attach.js leaves it as it is when it names another record (a title shared by two)
// or wasn't made by this extension
async function updateSource(tabId, sourceId, source, title, sameRecord = []) {
  const edited = await step(tabId, 'editSource', { sourceId, source, title, sameRecord, stamp: sourceStamp(), reason: t('Updated from the record on Digitalarkivet.') });
  if (edited.otherRecord) {
    throw new Error(t('The source {id} in your SourceBox has this title but is of another record{other}; nothing was changed. Give this source another title (add a name or the date) and try again.',
      { id: sourceId, other: edited.other ? ' (' + edited.other + ')' : '' }));
  }
  if (edited.notOurs) {
    throw new Error(t('The source {id} in your SourceBox has this title but wasn\'t made by Arkivet2FS; nothing was changed. Give this source another title (add a name or the date) and try again.', { id: sourceId }));
  }
  if (!edited.ok) throw new Error(t('The source could not be updated: {error}', { error: edited.error }));
  log(edited.changed.length ? t('Source updated: {fields}.', { fields: edited.changed.map((f) => t(f)).join(', ') })
    : t('The source on FamilySearch already has these fields.'), 'ok');
}

// The sources of these titles in the SourceBox, and who each is attached to (in the
// tab, which goes to each page in turn)
async function lookUpSources(tabId, titles, active = false, sources = []) {
  const out = [];
  for (const [i, title] of titles.entries()) {
    await navigate(tabId, SOURCEBOX_URL, active);
    const found = { ...(await lookUpSource(tabId, title, active, sources[i], sameRecordIds(i))), book: state.books[i] || '' };
    if (found.id && sources[i] && !found.fields) Object.assign(found, await readSourceFields(tabId, found.id, sources[i], active, found.formerTitle, sameRecordIds(i)));
    out.push(found);
  }
  return out;
}

// FS's fields of a source found by its title (the Edit Source dialog, cancelled):
// `fields`, or `otherRecord` when it names another record (with `otherFields`, FS's,
// when this extension made it: transcribedAgain()), `notOurs` when this extension
// didn't make it
async function readSourceFields(tabId, sourceId, source, active = false, title, sameRecord = []) {
  await navigate(tabId, SOURCEBOX_URL, active);
  const read = await step(tabId, 'editSource', { sourceId, source, title, sameRecord, read: true });
  if (read.otherRecord) return { otherRecord: read.other || true, ...(read.fields ? { otherFields: read.fields } : {}) };
  if (read.notOurs) return { notOurs: true };
  if (!read.ok) return { fieldsError: read.error };
  return { fields: read.fields };
}

// A step's failure as an error, `blocked` when FS's security service blocked the page
function stepError(answer) {
  const error = new Error(answer.error);
  if (answer.blocked) error.blocked = true;
  return error;
}

// The titles this extension gave a source before, which a source made then may still
// have: before 1.6.0 the record's year in front, "1846, Lars, son of Halvor Larsen -
// Vågå parish ... - Birth", a census also ending "- Census" ("1865, Halvor Larsen
// household, Bakken nedre, Nordlien - Vågå - Census"); in 1.6.0's first builds no date
// at the end, "Lars, son of Halvor Larsen - Vågå parish ... - Birth". [] for a title
// with a year in front.
function formerTitles(title, year) {
  if (!title || /^\d{4}, /.test(title)) return [];
  const census = title.match(/^(.+) - "Norway, Census, (\d{4})"$/);
  if (census) return [census[2] + ', ' + title, census[2] + ', ' + census[1] + ' - Census'];
  // the date at the end: a full date, a month, a year or a range of years ("1740-1743")
  const dated = title.match(/^(.+ - .+), (?:(?:\d{1,2} )?\p{L}+ )?(\d{4})(?:-\d{2,4})?$/u);
  if (dated) return [dated[1], dated[2] + ', ' + dated[1]];
  return year ? [year + ', ' + title] : [];
}

// The record's year, for formerTitles()
function recordYear() {
  const record = state.record || {};
  return (String(record.recordDate || record.date || '').match(/\d{4}/) || [''])[0];
}

// The source of this title in the SourceBox, or one made before under a former title
// (`formerTitle`: an update gives it this one), and who it is attached to. One search
// finds the title and the former ones it shares a part with; a census's former title
// that doesn't is searched for itself. Sources of a former title, which had no date
// and could be another record's (a child named after a brother who died), are read
// with `source` (the Edit Source dialog, cancelled) and only this record's are kept;
// their `fields` come along.
async function lookUpSource(tabId, title, active = true, source = null, sameRecord = []) {
  const present = presentParishTitle(title);
  const former = [...new Set([...formerTitles(title, recordYear()), ...(present !== title ? [present, ...formerTitles(present, recordYear())] : [])])];
  const forms = [title, ...former];
  const first = title.split(' - ')[0];
  const search = forms.find((f) => forms.every((o) => o.includes(f))) || (present !== title && forms.every((o) => o.includes(first)) ? first : title);
  let found = await step(tabId, 'findSource', { title, older: former, search });
  if (!found.ok) throw stepError(found);
  for (const older of former.filter((f) => !f.includes(search))) {
    if (found.sources.length) break;
    await navigate(tabId, SOURCEBOX_URL, active);
    found = await step(tabId, 'findSource', { title: older });
    if (!found.ok) throw stepError(found);
    found.title = older;
  }
  let ids = found.sources.map((s) => s.id);
  const old = found.title && found.title !== title ? { formerTitle: found.title } : {};
  let fields = null;
  if (old.formerTitle && source && ids.length) {
    const mine = [];
    for (const id of ids) {
      const read = await readSourceFields(tabId, id, source, active, old.formerTitle, sameRecord);
      if (read.otherRecord || read.notOurs) continue;
      if (!read.fields) throw new Error(read.fieldsError);
      mine.push(id);
      if (!fields) fields = read.fields;
    }
    ids = mine;
  }
  if (!ids.length) return { title, id: null, ids, persons: [] };
  await navigate(tabId, attachedToUrl(ids[0]), active);
  const read = await step(tabId, 'attachedTo', { sourceId: ids[0] });
  if (!read.ok) throw stepError(read);
  return { title, id: ids[0], ids, persons: read.persons, couples: read.couples || [], ...old, ...(fields ? { fields } : {}) };
}

// The source in the SourceBox for run(), and who has it: searched for, and once more
// on the SourceBox loaded again when FS was slow. Still not searched: the SourceBox
// check made before (`state.fsCheck`, when the page opened, or the last run's), when it
// answered for this title; else null, and run() stops: a source created then could be
// a second copy of one the SourceBox has.
async function sourceForRun(tabId, source, i) {
  const title = source.title;
  for (let tries = 1; ; tries++) {
    try {
      return await lookUpSource(tabId, title, true, source, sameRecordIds(i));
    } catch (e) {
      log(t('The SourceBox could not be searched for the title: {error}', { error: e.message || String(e) }), 'near');
      if (e.blocked || tries >= 2) break;
      await navigate(tabId, SOURCEBOX_URL);
    }
  }
  const before = ((state.fsCheck && state.fsCheck.sources) || [])[i];
  if (!before || before.title !== title || before.error) return null;
  log(before.id ? t('Going by the SourceBox check made before, which found this source ({id}).', { id: before.id })
    : t('Going by the SourceBox check made before, which found no source with this title.'), 'near');
  return { title, id: before.id || null, ids: before.ids || [], persons: before.persons || [], couples: before.couples || [],
    ...(before.formerTitle ? { formerTitle: before.formerTitle } : {}) };
}

// The check before anything is saved: in a hidden tab (shown for a moment if FS didn't
// draw it there), closed after
async function checkOnFamilySearch() {
  if (state.running) return;
  const titles = [$('f-title').value.trim()];
  if (state.parallel) titles.push($('g-title').value.trim());
  if (!titles.every(Boolean)) return;
  const sources = ['f', ...(state.parallel ? ['g'] : [])].map(reviewedSource);
  const generation = state.checkGeneration = (state.checkGeneration || 0) + 1;
  state.fsCheck = { checking: true };
  showFsCheck();
  let result, tab = null;
  try {
    tab = await hiddenTab();
    result = { sources: await shownRetry(tab, () => lookUpSources(tab.id, titles, false, sources)) };
  } catch (e) {
    result = { error: e.message || String(e) };
  } finally {
    if (tab) tab.close();
  }
  if (generation !== state.checkGeneration) return;
  state.fsCheck = result;
  // the source of another record: this entry in the book's other transcription? Then
  // FS's fields, read already, are the source's
  const first = result.sources && result.sources[0];
  if (await transcribedAgain(first)) {
    if (generation !== state.checkGeneration) return;
    const { otherRecord, otherFields, ...rest } = first;
    result.sources[0] = { ...rest, fields: otherFields };
  }
  showFsCheck();
}

// A pair's additions saved on the tree person's page, each then tagged with the source
// from the fact's own view (so a residence is tagged even when the person has several);
// what was changed on FS ("alternate name: Lars Halvorsen"), for rememberDone()
async function saveAdditions(tabId, pair, sourceId, title) {
  // What FS has now: an earlier run (or the user) may have added it since the person's
  // page was read, and the same change made twice changes nothing
  const fresh = await readNow(tabId, pair.pid);
  if (!fresh) await navigate(tabId, personDetailsUrl(pair.pid));
  const changes = [];
  for (const a of pair.additions) {
    const what = additionLabel(a).toLowerCase() + ': ' + additionText(a);
    // A marriage: in the couple relationship, saved and tagged by one step (the source
    // is the couple's by now, attachToCouple()); FS's other marriages of the couple
    // are named, not changed
    if (a.couple) {
      // to be added, but FS has a marriage of the two by now (its own record hints add
      // one): no second one, only the tag when it is of the record's date
      const now = a.action === 'add' && fresh && (fresh.families || []).find((f) => f.spouse && String(f.spouse.pid || '').toUpperCase() === a.couple);
      if (now && now.marriage && (now.marriage.date || now.marriage.place)) {
        log(t('FamilySearch has a marriage for the couple by now ({marriage}), so none is added.', { marriage: [now.marriage.date, now.marriage.place].filter(Boolean).join(', ') }), 'near');
        await tagCouple(tabId, { pids: [pair.pid, a.couple], date: a.value.date }, sourceId, title);
        continue;
      }
      const saved = await factStep(tabId, 'coupleFact', { pid: pair.pid, spouse: a.couple, addition: a, reason: a.reason, save: true, sourceId, title });
      if (!saved.ok) { log(t('Not changed for {name} ({what}): {error}', { name: pair.label, what, error: saved.error }), 'bad'); continue; }
      if (saved.unchanged) log(t('{name} has this on FamilySearch already ({what}); not changed.', { name: pair.label, what }), 'ok');
      else { log(t('{name}: {what}.', { name: pair.label, what }), 'ok'); changes.push(what); }
      if (saved.others && saved.others.length) {
        log(t('FamilySearch has another marriage for the couple, left as it is: {others}. Delete it there if it is a copy.', { others: saved.others.join('; ') }), 'near');
      }
      if (saved.tagError) log(t('The source is not tagged to it: {error}', { error: saved.tagError }), 'near');
      else log(t(saved.tagged === 'already' ? 'The source was tagged to it already.' : 'The source is tagged to it.'), 'ok');
      continue;
    }
    if (fresh && onTreeAlready(fresh, a)) {
      log(t('{name} has this on FamilySearch already ({what}); not changed.', { name: pair.label, what }), 'ok');
    } else {
      const saved = await factStep(tabId, 'addFact', { pid: pair.pid, addition: a, reason: a.reason, save: true });
      if (!saved.ok) { log(t('Not changed for {name} ({what}): {error}', { name: pair.label, what, error: saved.error }), 'bad'); continue; }
      if (saved.unchanged) log(t('{name} has this on FamilySearch already ({what}); not changed.', { name: pair.label, what }), 'ok');
      else { log(t('{name}: {what}.', { name: pair.label, what }), 'ok'); changes.push(what); }
    }
    // by the record's ID in the reason it has now, too: of two facts of the year with the
    // same words (one the user's or another record's), the one just added or changed
    const id = (reasonFrom(a.reason).match(/[a-z]{2}\d{14,}$/i) || [])[0];
    const match = (a.type === 'ALTERNATE_NAME' ? [a.value.given, a.value.surname] : [a.value.description, (String(a.value.date || '').match(/\d{4}/) || [])[0]]).concat(id ? [id] : []);
    const tagged = await factStep(tabId, 'tagFact', { pid: pair.pid, type: a.type, match, place: (a.value || {}).place, sourceId, title });
    if (!tagged.ok) log(t('The source is not tagged to it: {error}', { error: tagged.error }), 'near');
    else log(t(tagged.already ? 'The source was tagged to it already.' : 'The source is tagged to it.'), 'ok');
  }
  // The person as FS has them now, for the rows and the next time the record is opened
  if (changes.length) await readNow(tabId, pair.pid);
  for (const row of state.rows || []) if (row.pid() === pair.pid && row.showFacts) row.showFacts();
  return changes;
}

// A fact step tried once more when FS was slow (`timeout`: its tab not drawn, a busy
// page), on the person's page loaded again with the tab in front, so no form of the
// first try is left over; an addition or an attach only when it failed before its Save
// or Attach click (`unsaved`), so it can't be done twice. Tagging is safe to try again:
// a source tagged already is left as it is.
const ONCE_SAVED = new Set(['addFact', 'coupleFact', 'attach']);
async function factStep(tabId, name, args, url = personDetailsUrl(args.pid)) {
  const answer = await step(tabId, name, args);
  if (answer.ok || !answer.timeout || (ONCE_SAVED.has(name) && !answer.unsaved)) return answer;
  log(t('{error} Trying once more, with the page loaded again.', { error: withDialog(answer) }), 'near');
  await navigate(tabId, url);
  return step(tabId, name, args);
}
// A step's error with what FS's dialog showed when it gave up (attach)
const withDialog = (answer) => answer.error + (answer.dialog ? ' ' + t('FamilySearch showed: "{text}"', { text: answer.dialog }) : '');

// The SourceBox in a couple relationship's context: its Attach attaches to the couple
const coupleSourceBoxUrl = (id) => SOURCEBOX_URL + '?entityId=' + encodeURIComponent(id) + '&entityType=couple';

// A marriage's source attached to the couple relationship (after the persons): its ID
// read from the groom's page (fs_attach.js coupleId), then the SourceBox opened for the
// couple. Not when the source is on the couple already (`couples`, from its Attached To
// page, or the couple's own sources), nor when FS has no couple of the two (said in the
// log). The couple as {id, pids}, or null.
async function attachToCouple(tabId, couple, sourceId, title, couples) {
  const [a, b] = couple.pids.map((p) => p.toUpperCase());
  const already = async () => {
    log(t('The couple {names} already has this source on FamilySearch; left as it is.', { names: couple.label }), 'ok');
    await tagCouple(tabId, couple, sourceId, title);
  };
  const on = couples.find((c) => c.pids.includes(a) && c.pids.includes(b));
  if (on) { await already(); return on; }
  await navigate(tabId, personDetailsUrl(a));
  const found = await step(tabId, 'coupleId', { pid: a, spouse: b });
  if (!found.ok) { log(t('Not attached to the couple {names}: {error}', { names: couple.label, error: found.error }), 'bad'); return null; }
  if (!found.coupleId) {
    log(t('{names} are not a couple on FamilySearch, so the source is attached to each of them but not to their marriage. Add them as a couple on FamilySearch, then attach the source to the couple there.', { names: couple.label }), 'near');
    return null;
  }
  const relation = { id: found.coupleId, pids: [a, b] };
  if ((found.sources || []).includes(String(sourceId).toUpperCase())) { await already(); return relation; }
  await navigate(tabId, coupleSourceBoxUrl(found.coupleId));
  const result = await step(tabId, 'attachCouple', { sourceId, title, coupleId: found.coupleId, pids: [a, b], reason: couple.reason });
  if (!result.ok) { log(t('Not attached to the couple {names}: {error}', { names: couple.label, error: result.error }), 'bad'); return null; }
  if (result.already) { await already(); return relation; }
  log(t('Attached to the couple {names} ({id}).', { names: couple.label, id: found.coupleId }) + (result.tagged ? ' ' + t('The marriage is tagged.') : ''), 'ok');
  if (!result.tagged) await tagCouple(tabId, couple, sourceId, title);
  return relation;
}

// The couple's source tagged to their marriage of the record's date, when FS has it
// (`couple.date`; '' when the marriage is ticked to be added or changed, which tags it:
// saveAdditions()). With none of the date nothing is added: the log says so, and the
// groom's page is read again, so his row offers the marriage.
async function tagCouple(tabId, couple, sourceId, title) {
  if (!couple.date) return;
  const [pid, spouse] = couple.pids.map((p) => p.toUpperCase());
  await navigate(tabId, personDetailsUrl(pid));
  const result = await factStep(tabId, 'coupleFact', { pid, spouse, addition: { action: 'tag', value: { date: couple.date } }, save: true, sourceId, title });
  if (!result.ok || result.tagError) {
    log(t('The marriage is not tagged: {error}', { error: result.error || result.tagError }), 'near');
  } else if (result.none) {
    log(t('FamilySearch has no marriage of {date} for the couple, so there is none to tag. Tick the marriage in the groom\'s row and click "{button}" again: it is saved with the source tagged to it.', { date: couple.date, button: $('attach').textContent }), 'near');
    await readNow(tabId, pid);
    for (const row of state.rows || []) if (row.showFacts) row.showFacts();
  } else {
    log(t('The marriage is tagged.'), 'ok');
  }
}

// The tree person read again in the work tab (fs_person.js), kept for the page and
// for later linker pages (`tree:<PID>`, `person:<PID>`); null when FS didn't answer
async function readNow(tabId, pid) {
  const answer = await readInTab(tabId, pid);
  if (!answer.person || answer.person.pid !== pid) return null;
  await keepTree(pid, answer.person);
  return answer.person;
}
async function keepTree(pid, person) {
  if (state.fs && state.fs.pid === pid) state.fs = { ...state.fs, ...person };
  if (state.trees && state.trees[pid]) state.trees[pid] = person;
  (state.details || (state.details = {}))[pid] = person;
  try { await chrome.storage.session.set({ ['tree:' + pid]: person }); } catch (e) { /* only a cache */ }
  try {
    const key = 'person:' + pid;
    const kept = (await chrome.storage.local.get(key))[key];
    if (kept) await chrome.storage.local.set({ [key]: { ...kept, ...person } });
  } catch (e) { /* only a cache */ }
}

// Whether the tree person (gatherPerson()'s shape) has an addition already: the name,
// the vital with the same date and place, a residence of the year, the occupation, an
// emigration of the year
function onTreeAlready(tree, a) {
  // a marriage: the couple's dialog lists them all (fs_attach.js coupleFact() checks)
  if (a.couple) return false;
  const v = a.value || {};
  // an update of this record's fact: not done until its reason is the one to write
  if (a.refresh) {
    const facts = { ALTERNATE_NAME: tree.altNamesFrom, RESIDENCE: tree.residences, OCCUPATION: tree.occupations, OTHER_EVENT: tree.emigration }[a.type] ||
      [tree[(Object.keys(VITAL_TYPES).find((k) => VITAL_TYPES[k] === a.type) || '').toLowerCase()]];
    const want = reasonFrom(a.reason);
    const found = (facts || []).filter((x) => x && x.from && (x.from.id === a.from || reasonFrom(x.from.reason) === want));
    // of two, the one at the addition's place (factAdditions()'s choice)
    const f = found.find((x) => sameFsPlace(x.place, v.place)) || found[0];
    if (!f || reasonFrom(f.from.reason) !== want) return false;
    if (a.reasonOnly) return true;
  }
  if (a.type === 'ALTERNATE_NAME') {
    return [tree.name, ...(tree.altNames || [])].map(sameNameKey).includes(sameNameKey([v.given, v.surname].filter(Boolean).join(' ')));
  }
  const vital = Object.keys(VITAL_TYPES).find((k) => VITAL_TYPES[k] === a.type);
  if (vital) {
    const fs = tree[vital.toLowerCase()];
    // FS's place not in the form an addition writes isn't the one to be saved (without
    // its Norwegian letters; a town under another name than the year's, "Halden,
    // Østfold, Norway" for 1875, which sameFsPlace() takes for the same place)
    const stale = fs && notOfYear(fs.place, fsYear(v.date)) && placeText(fs.place) !== placeText(v.place);
    return Boolean(fs && (fs.date || fs.place) && !stale && sameFsDate(fs.date, v.date) && sameFsPlace(fs.place, v.place));
  }
  const year = fsYear(v.date);
  // a residence changed (factAdditions()): FS's of the year has the place by now
  if (a.type === 'RESIDENCE') return Boolean(year) && (tree.residences || []).some((r) => fsYear(r.date) === year && (a.action !== 'edit' || placeText(r.place) === placeText(v.place)));
  // as factAdditions() decides: an add, one that may be the record's has come since; an
  // edit, FS's is the record's in its words and place by now
  if (a.type === 'OCCUPATION') {
    const same = sameOccupations(tree.occupations, v);
    return a.action === 'edit' ? same.some((o) => isRecordsOccupation(o, v)) : same.length > 0;
  }
  if (a.type === 'OTHER_EVENT') return Boolean(year) && (tree.emigration || []).some((e) => fsYear(e.date) === year);
  return false;
}
// Two FS dates the same (none asked: any); two places the same when each one's first
// part is named in the other ("Oslo, Oslo, Norway" and FS's standard "Oslo, Norway";
// not "Bakken nedre, Vågå, ..." and "Vågå, ...")
function sameFsDate(has, want) {
  if (!String(want || '').trim()) return true;
  const a = parseFsDate(has), b = parseFsDate(want);
  if (!a || !b) return sameNameKey(has) === sameNameKey(want);
  return a.year === b.year && (a.month || 0) === (b.month || 0) && (a.day || 0) === (b.day || 0);
}
function sameFsPlace(has, want) {
  if (!String(want || '').trim()) return true;
  const first = (text) => String(text || '').split(',')[0].trim();
  return Boolean(first(has)) && placeIn(first(want), has) && placeIn(first(has), want);
}

// What a run did, for the search page (search.js doneLine()): chrome.storage.local
// `done`, the latest first, at most MAX_DONE: {key, ids, time, ok, attach, sources:
// [{id, title, book, persons: [{pid, name}]}], changes: [{pid, name, what}]}. `ids` are
// the DA permanent IDs of everyone in the record and the other church book's entry, so
// a hit of any of them is marked, in any search; `key` (the record's principal) is the
// record, whose older entry the new one replaces. Only PIDs, names and source IDs.
const MAX_DONE = 300;
const DA_ID = /^[a-z]{2}\d{14,}$/;
function doneIds() {
  const ids = new Set();
  const add = (id) => { if (DA_ID.test(id || '')) ids.add(id); };
  for (const p of state.people || []) add(p.id);
  for (const record of [state.record, state.parallel && state.parallel.record, state.transcription && state.transcription.record]) {
    for (const id of recordPersonIds(record)) add(id);
  }
  const params = new URLSearchParams(location.search);
  for (const name of ['rec', 'also']) add(((params.get(name) || '').match(/([a-z]{2}\d{14,})(?:[/?#]|$)/) || [])[1]);
  return [...ids];
}
// The municipality the record is from (da_match.js hitPlace()), for the search page's
// distances: the code in its source title, else an emigrant's residence or birthplace
function recordMunicipality(record) {
  if (!record) return '';
  const fields = record.fields || {};
  const type = (record.recordTypeInfo || {}).type;
  return hitPlace({
    source: record.sourceTitle, type: type === 'emigration' ? 'Emigration' : type,
    domicile: fields.residence || '', born: fields['birth place'] || fields['place of birth'] || ''
  });
}
async function rememberDone({ sources, changes, ok, attach }) {
  const ids = doneIds();
  if (!ids.length) return;
  const key = (state.record && state.record.primaryPersonId) || ids[0];
  const entry = {
    key, ids, time: Date.now(), ok, attach,
    sources: sources.map((s) => ({ id: s.id, title: s.title, book: s.book || '', persons: s.persons.map((p) => ({ pid: p.pid, name: p.name || '' })) })),
    changes,
    place: recordMunicipality(state.record)
  };
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
  try {
    const { done = [] } = await chrome.storage.local.get('done');
    await chrome.storage.local.set({ done: [entry, ...done.filter((e) => e && e.key !== key)].slice(0, MAX_DONE) });
  } catch (e) {
    console.warn('arkivet2fs: what was done is not kept for the search page', e);
  }
}

async function run(attach) {
  if (state.running || (state.adding && state.adding.busy)) return;
  let plan;
  try { plan = readPlan(attach); } catch (e) { log(e.message, 'bad'); return; }
  state.running = true;
  document.body.classList.add('running');
  $('log').replaceChildren();
  slowWaits.length = 0;
  $('progress').hidden = false;
  let tabId = null;
  const checked = [];  // each source as FS has it now
  const changes = [];  // the facts changed on the tree persons
  try {
    log(t('Opening the SourceBox on FamilySearch…'));
    tabId = await openTab(SOURCEBOX_URL);
    // The source, then the other church book's (attached to the same people, untagged)
    const sources = [{ source: plan.source, pairs: plan.pairs, book: state.parallel ? $('source-heading').textContent : '' }];
    if (plan.parallel) {
      sources.push({ source: plan.parallel, pairs: plan.pairs.map((p) => ({ ...p, tags: [], residence: false })), book: $('parallel-heading').textContent });
    }
    for (const [i, { source, pairs, book }] of sources.entries()) {
      if (i > 0) await navigate(tabId, SOURCEBOX_URL);
      if (book) log(book);
      // The source as the SourceBox has it, in any folder, and who has it already
      const known = await sourceForRun(tabId, source, i);
      if (!known) throw new Error(t('Nothing was created: the SourceBox could not be searched, so a new source might be a second copy of one already there. Try again.'));
      await navigate(tabId, SOURCEBOX_URL);
      let sourceId = known.id;
      if (sourceId) {
        log((known.formerTitle
          ? t('The SourceBox has this source under its former title "{title}"; using it ({id}) and giving it the new title.', { id: sourceId, title: known.formerTitle })
          : t('The SourceBox already has a source with this title; using it ({id}).', { id: sourceId })) +
          (known.ids.length > 1 ? ' ' + t('The SourceBox has {n} sources with this title; the first is used.', { n: known.ids.length }) : ''), 'ok');
        // Written over with the fields as reviewed here
        await updateSource(tabId, sourceId, source, known.formerTitle, sameRecordIds(i));
      } else {
        const created = await step(tabId, 'createSource', { ...source, stamp: sourceStamp() });
        if (!created.ok) throw new Error(created.error);
        sourceId = created.sourceId;
        if (created.existing) {
          // Found by its title on Home: written over too, once it's this record's
          log(t('The SourceBox already has a source with this title; using it ({id}).', { id: sourceId }), 'ok');
          await updateSource(tabId, sourceId, source, undefined, sameRecordIds(i));
        } else {
          log(t('Source created ({id}).', { id: sourceId }) +
            (created.missing && created.missing.length ? ' ' + t('Not filled: {fields}.', { fields: created.missing.map((f) => t(f)).join(', ') }) : ''), 'ok');
        }
      }
      const has = new Set(known.persons.map((p) => p.pid.toUpperCase()));
      const persons = [...known.persons];
      checked.push({ title: source.title, book: state.books[i] || '', id: sourceId, ids: known.ids.length ? known.ids : [sourceId], persons });
      const attached = [];
      const leftAsItIs = (pair) => log(t('{name} ({pid}) already has this source on FamilySearch; left as it is.', { name: pair.label, pid: pair.pid }), 'ok');
      for (const pair of attach ? pairs : []) {
        // Partly attached before: only those who lack it, and their tags stay as they are
        if (has.has(pair.pid.toUpperCase())) { leftAsItIs(pair); continue; }
        // FS slow to find the person (a busy day): tried once more on the SourceBox loaded again
        const result = await factStep(tabId, 'attach', { sourceId, title: source.title, pid: pair.pid, reason: pair.reason, tags: pair.tags, residence: pair.residence }, SOURCEBOX_URL);
        if (!result.ok) { log(t('Not attached to {name} ({pid}): {error}', { name: pair.label, pid: pair.pid, error: withDialog(result) }), 'bad'); continue; }
        persons.push({ pid: pair.pid, name: pair.label });
        // FS says so, though the Attached To page read before didn't list them: left as it is
        if (result.already) { leftAsItIs(pair); continue; }
        log(t('Attached to {name} ({pid}).', { name: pair.label, pid: pair.pid }), 'ok');
        // Tagged in FS's own dialog after attaching, or later on the Sources tab
        if (result.tagged) { if (pair.tags.length || pair.residence) logTags(pair, result.tagged); }
        else attached.push(pair);
      }
      // A marriage: the couple's relationship too
      const couples = [...(known.couples || [])];
      if (attach && plan.couple) {
        const couple = await attachToCouple(tabId, plan.couple, sourceId, source.title, couples);
        if (couple && !couples.some((c) => c.id === couple.id)) couples.push(couple);
      }
      checked[checked.length - 1].couples = couples;
      for (const pair of attached) {
        if (!pair.tags.length && !pair.residence) continue;
        await navigate(tabId, personSourcesUrl(pair.pid));
        const result = await step(tabId, 'tag', { sourceId, title: source.title, tags: pair.tags, residence: pair.residence });
        if (result.ok) logTags(pair, result);
        else log(t('Tags for {name} not set: {error}', { name: pair.label, error: result.error }), 'bad');
      }
      // The record's facts ticked for the tree persons who have the (main) source now
      if (i === 0) {
        const withSource = new Set(persons.map((p) => p.pid.toUpperCase()));
        for (const pair of pairs) {
          if (!(pair.additions || []).length) continue;
          if (!withSource.has(pair.pid.toUpperCase())) {
            if (attach) log(t('Nothing added to {name} ({pid}): the source is not attached.', { name: pair.label, pid: pair.pid }), 'bad');
            else log(t('Nothing added to {name} ({pid}): the source is not attached to them yet. "{button}" attaches it and adds the changes.', { name: pair.label, pid: pair.pid, button: $('attach').textContent }), 'near');
            continue;
          }
          const made = await saveAdditions(tabId, pair, sourceId, source.title);
          for (const what of made || []) changes.push({ pid: pair.pid, name: pair.label, what });
        }
      }
    }
    // What FS has now, for the notes and rows
    state.fsCheck = { sources: checked };
    state.checkGeneration = (state.checkGeneration || 0) + 1;
    showFsCheck();
    if (!attach) log(t(sources.length > 1 ? 'The sources are in your SourceBox; attach them there when you like.' : 'The source is in your SourceBox; attach it there when you like.'));
    log(t('Done.'), 'ok');
  } catch (e) {
    log(e.message || String(e), 'bad');
  } finally {
    const failed = Boolean($('log').querySelector('.bad'));
    // For the search page: the hits of this record say what was done
    if (checked.length) await rememberDone({ sources: checked, changes, ok: !failed, attach });
    // All done: the FS tab is closed and the linker shown again. A step that failed
    // leaves it open where it stopped, for the user to see.
    if (tabId !== null) {
      if (failed) log(t('The FamilySearch tab is left open where it stopped.'), 'near');
      else await closeWorkTab(tabId);
    }
    state.running = false;
    document.body.classList.remove('running');
  }
}

// --- A new person on FamilySearch -------------------------------------------------
// A record person not in the tree yet: the sidebar's form, filled from the record
// (the name split by the patronymic, sex, birth and death as FS's form takes them) and
// the relationship to someone paired here, as the record tells it. Find on FamilySearch
// opens the tree person's page in a tab, where FS's own Add Child / Add Spouse / Add
// Parent form is filled and searched (nothing saved); FS's possible matches come back
// here. Create person makes the new person on FS and pairs the row with them; a match
// chosen instead is only paired (FS's family is left as it is).

const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// A date as FS's English form takes it: "16 July 1846", "July 1846", "1846", "about 1848"
function fsDateText(d, approx) {
  if (!d || !d.year) return '';
  if (d.month && d.day) return d.day + ' ' + MONTHS_EN[d.month - 1] + ' ' + d.year;
  if (d.month) return MONTHS_EN[d.month - 1] + ' ' + d.year;
  return (approx ? 'about ' : '') + d.year;
}

// A record's place as FS names places, municipality, county, Norway: DA's own name
// when it knows the municipality ("Vaage" → "Vågå, Oppland, Norway"; one in the
// record's county first), else the place with the record's county. `elsewhere`: a place
// the record names but isn't in, such as a census's birthplace, which can lie in any
// county ("Christiania" in a census of Troms is Oslo): the record's county only when
// the place is found there, else "<place>, Norway". Bergen, a county of its own on DA,
// is in Hordaland as FS has it; a renamed town has its name of the record's year
// (townPlace(): "Fredrikshald, Smaalenene" before 1919, "Kristiania, Norway" 1877-1924), or without
// a year the old name when the record writes one (Christiania, Chra., Fhald, ...).
function fsPlace(place, record, elsewhere) {
  const name = asInSource(place).replace(/\*/g, '').replace(/\s+(prgj\.?|prestegjeld|sogn|herred|s\.)$/i, '').trim();
  if (!name) return '';
  if (/,/.test(name)) return name;
  const county = record.county && !/,/.test(record.county) ? record.county : '';
  return fsMunicipality(name, record, elsewhere) || joined(name, elsewhere ? '' : county, 'Norway');
}
// The municipality a place names, as FS writes it ("Vågå, Oppland, Norway"), or ''
// (a farm, a place DA's tables don't have)
function fsMunicipality(place, record, elsewhere) {
  const name = asInSource(place).replace(/\*/g, '').replace(/\s+(prgj\.?|prestegjeld|sogn|herred|s\.)$/i, '').trim();
  if (!name || /,/.test(name)) return '';
  const county = record.county && !/,/.test(record.county) ? record.county : '';
  // "Chr", as clerks wrote Christiania, in a record of Oslo or Akershus
  if (/^chr\.?$/i.test(name) && /^(Oslo|Akershus)$/.test(county)) return townPlace('0301', record);
  const one = (placeWords(name) || [name])[0];
  const names = [...new Set([one, one.replace(/s$/, ''), one.replace(/\.$/, '')])];
  // with the record's county first; one anywhere also alone (the county Bergen is also
  // the town, which makes "Vaage, Bergen" two places). Only the codes the name itself
  // gives: the counties Oslo and Bergen are towns too, and a farm there isn't the town.
  const tries = [...names.map((n) => [n, joined(n, county)]), ...(elsewhere && county ? names.map((n) => [n, n]) : [])];
  for (const [own, tryName] of tries) {
    const mine = municipalityCodes(own);
    const code = oneMunicipality(municipalityCodes(tryName).filter((c) => mine.includes(c)));
    if (!code) continue;
    return townPlace(code, record, name);
  }
  return '';
}
// A municipality as FS writes it, a renamed town by its name and county in the
// record's year (townIn(): "Fredrikshald, Smaalenene, Norway" before 1919), Oslo in no
// county ("Kristiania, Norway" 1877-1924, else "Oslo, Norway"); `written`, the place as
// the record has it, for a record without a year
function townPlace(code, record, written) {
  return townPlaceIn(code, recordYearOf(record), written);
}
function townPlaceIn(code, year, written) {
  const fs = fsNameOfYear(code, year);
  if (fs) return fs;
  const town = townIn(code, year, written);
  const county = town ? town.county : '';
  return joined(town ? town.name : municipalityName(code), county === null ? '' : county || fsCounty(countyName(code.slice(0, 2))), 'Norway');
}
// FS's place as an addition would write it: with its Norwegian letters, a renamed town
// by its name of the year (onTreeAlready(): what FS hasn't yet)
function fsPlaceOfYear(place, year) {
  return townOfYear(norwegianSpelling(place), year);
}
// FS's place not as an addition of `year` would write it (fsPlaceOfYear())
const notOfYear = (place, year) => placeText(fsPlaceOfYear(place, year)) !== placeText(place);

// A place's parts, without a final point ("Halden, Østfold." of FS's place not standardized)
const placeParts = (place) => String(place || '').split(',').map((x) => x.trim().replace(/\.$/, '')).filter(Boolean);

// FS's place of a renamed town under another of its names (its present one, "Halden,
// Østfold, Norway", for a birth in 1875) as the town was named in `year`: "Fredrikshald,
// Smaalenene, Norway"; a place in the town too, the town's part renamed ("Aasen,
// Halden, Østfold, Norway" for 1858: "Aasen, Fredrikshald, Smaalenene, Norway").
// Anything else as it is.
function townOfYear(place, year) {
  if (!year) return place;
  const code = townCode(place);
  if (code) return fsNameOfYear(code, year) || (TOWN_NAMES[code] ? townPlaceIn(code, year) : place);
  const parts = placeParts(place);
  const part = townPartOfYear(parts, year);
  if (part) return part;
  // a place in the town: the town, its county (none for Oslo) and Norway after it
  if (parts.length >= 3 && parts[parts.length - 1] === 'Norway') {
    for (const size of [3, 2]) {
      const tail = parts.slice(-size).join(', ');
      const of = parts.length > size && townCode(tail);
      if (!of) continue;
      // the town's part by a direction word ("Østre Fredrikstad, Fredrikstad, …"): FS's
      // name of it in the year, else kept before the town of the year, as any place in it
      const named = parts.length === size + 1 && townPartIn(parts[0], of) ? partOfYear(of, parts[0], year) : null;
      return named || joined(...parts.slice(0, -size), townOfYear(tail, year));
    }
    // a place in a part of the town by a direction word (a church: "<church>, Østre
    // Fredrikstad, Østfold, Norway"): the part renamed as alone
    for (const size of [3, 2]) {
      const named = parts.length > size && townPartOfYear(parts.slice(-size), year);
      if (named) return joined(...parts.slice(0, -size), named);
    }
  }
  return place;
}
// A part of a town by a direction word, alone in `parts` ("Østre Fredrikstad, Østfold,
// Norway"), in `year`: FS's name of it in the year, else (FS has the part only in other
// years, or isn't read yet) the direction word kept before the town's name of the year
// ("Østre Fredrikstad, Smaalenene, Norway"): FS's users wrote it, and the record doesn't
// say it's wrong. null for any other place.
function townPartOfYear(parts, year) {
  const dir = parts.length >= 2 && parts.length <= 3 && placeDirection(parts[0]);
  if (!dir) return null;
  const town = [dir.rest, ...parts.slice(1)].join(', ');
  const of = townCode(town);
  if (!of || !townPartIn(parts[0], of)) return null;
  const named = partOfYear(of, parts[0], year);
  if (named) return named;
  const [first, ...rest] = placeParts(townOfYear(town, year));
  return joined(dir.word + dir.sep + first, ...rest);
}
// The municipality or town that a place of it alone names (two or three parts, a county
// the municipality's, now or then, by DA's tables, TOWN_NAMES or FS's names of it read
// before), or '': one whose names FS or TOWN_NAMES gives (a municipality FS's names of
// aren't read yet is asked for, placeNamesWanted). A place that is one of FS's names of
// it, whatever its parts ("Fredrikstad, Fredrikstad, Østfold, Norway"), is it too.
function townCode(place) {
  const text = placeText(place);
  for (const [code, timeline] of Object.entries(placeTimelines)) {
    if (timeline.some((period) => placeText(period.name) === text)) return code;
  }
  const parts = placeParts(place);
  // also FS's place not standardized, the town and its county without Norway ("Halden,
  // Østfold."; the county checked below, so not a farm of the town's name elsewhere)
  if (parts.length === 2 && parts[1] !== 'Norway') parts.push('Norway');
  if (parts.length < 2 || parts.length > 3) return '';
  const town = foldPlace(parts[0]);
  const county = parts.length === 3 ? foldPlace(parts[1]) : null;
  const known = [];
  for (const code of municipalitiesNamed(town)) {
    const { towns, counties } = namesOf(code);
    if (!towns.includes(town) || (county !== null && !counties.includes(county))) continue;
    if (TOWN_NAMES[code] || (placeTimelines[code] && placeTimelines[code].length)) known.push(code);
    else if (!placeTimelines[code] && DA_MUNICIPALITIES[code]) placeNamesWanted.add(code);
  }
  // "Halden, Norway": the town only when no other has that name
  return county === null && parts[1] === 'Norway' && known.length > 1 ? '' : known[0] || '';
}
// A municipality's names and counties, folded: DA's, TOWN_NAMES's and FS's of each period
function namesOf(code) {
  const towns = [municipalityName(code), ...(TOWN_NAMES[code] || []).map((n) => n[0])];
  const counties = [fsCounty(countyName(code.slice(0, 2))), countyName(code.slice(0, 2)), ...(TOWN_NAMES[code] || []).map((n) => n[1]).filter(Boolean)];
  for (const period of placeTimelines[code] || []) {
    const parts = placeParts(period.name);
    towns.push(parts[0]);
    if (parts.length >= 3) counties.push(parts[parts.length - 2]);
  }
  return { towns: towns.map(foldPlace), counties: counties.map(foldPlace) };
}
// The codes of the municipalities a folded name is one of the names of (DA's,
// TOWN_NAMES's, FS's read before)
function municipalitiesNamed(name) {
  const codes = new Set(Object.keys(TOWN_NAMES).concat(Object.keys(placeTimelines)).filter((code) => namesOf(code).towns.includes(name)));
  for (const [code, own] of Object.entries(DA_MUNICIPALITIES)) if (foldPlace(own) === name) codes.add(code);
  return [...codes];
}

// --- FS's names of places over time -----------------------------------------------
// FamilySearch's own name of a municipality or town in each period, read from its
// Places page (fs_attach.js placeNames): "Fredrikstad, Smaalenene, Norway" until 1918,
// "Tromsø, Finnmark, Norway" before Tromsø amt, so a place is as FS standardizes it in
// the record's year without rules of our own. Kept in chrome.storage.local `places`
// ({code: {read, timeline}}) for PLACES_KEEP_MS; a municipality FS has no entry for is
// kept as an empty timeline (TOWN_NAMES and the present county then). The names are
// asked for as they're needed (placeNamesWanted) and read by readPlaceNames().
const PLACES_KEEP_MS = 90 * 24 * 3600 * 1000;
const MAX_PLACE_READS = 8;
const placeTimelines = {};
const placeNamesWanted = new Set();
const placeNamesAsked = new Set();
async function loadPlaceNames() {
  try {
    const { places = {}, placeParts = {} } = await chrome.storage.local.get(['places', 'placeParts']);
    const keep = (entries, into) => {
      for (const [key, entry] of Object.entries(entries)) {
        if (entry && Array.isArray(entry.timeline) && Date.now() - entry.read < PLACES_KEEP_MS) into[key] = entry.timeline;
      }
    };
    keep(places, placeTimelines);
    keep(placeParts, partTimelines);
  } catch (e) { /* only a cache */ }
}
// The periods of a timeline holding `year`, the latest-starting first
const periodsOf = (timeline, year) => timeline.filter((p) => (p.from === null || p.from <= year) && (p.to === null || year <= p.to))
  .sort((a, b) => (b.from ?? -Infinity) - (a.from ?? -Infinity));
// FS's name of the municipality `code` in `year` (the latest period holding the year,
// else the last before it), or null: none read yet (asked for), none for that year
function fsNameOfYear(code, year) {
  if (!code || !year) return null;
  const timeline = placeTimelines[code];
  if (!timeline) {
    if (DA_MUNICIPALITIES[code]) placeNamesWanted.add(code);
    return null;
  }
  const holding = periodsOf(timeline, year);
  if (holding.length) return holding[0].name;
  const before = timeline.filter((p) => p.to !== null && p.to < year);
  return before.length ? before.reduce((a, b) => (b.to > a.to ? b : a)).name : null;
}
// The municipality's timeline from FS's Places page in the tab: the entry of its name in
// its county (a town's city, else the municipality), [] when FS has none
async function placeTimeline(tab, code) {
  const name = municipalityName(code);
  const county = fsCounty(countyName(code.slice(0, 2)));
  const text = foldPlace(name) === foldPlace(county) ? name + ', Norway' : name + ', ' + county + ', Norway';
  const kinds = Number(code.slice(2)) < 11 ? ['City', 'Town', 'Independent City', 'Municipality'] : ['Municipality', 'City', 'Town', 'Independent City'];
  const counties = [county, countyName(code.slice(0, 2))].map(foldPlace);
  // an entry of another county (a farm or parish of the name elsewhere): the next
  return readTimeline(tab, text, { name, county, kinds },
    (p) => placeParts(p.name).map(foldPlace).some((part) => counties.includes(part)));
}
const PLACES_URL = 'https://www.familysearch.org/en/research/places/?text=';
// The timeline of FS's first entry for `text` (`args` of placeNames, picks 0–2) of which
// a period `fits`, [] when FS has none
async function readTimeline(tab, text, args, fits) {
  for (const pick of [0, 1, 2]) {
    await navigate(tab.id, PLACES_URL + encodeURIComponent(text), false);
    const answer = await step(tab.id, 'placeNames', { ...args, pick });
    if (!answer.ok) throw stepError(answer);
    if (!answer.timeline.length) return [];
    if (answer.timeline.some(fits)) return answer.timeline;
  }
  return [];
}

// A part of a town named by a direction word before the town's name ("Østre
// Fredrikstad"), as FS's users write a parish of the town: "Østre Fredrikstad, Østfold,
// Norway", a place FS doesn't have. FS's entries of that name in the town (any kind: FS
// has Østre Fredrikstad as a parish in Fredrikstad from 1880), read from its Places page
// as for a municipality and kept in chrome.storage.local `placeParts` by partKey().
const partTimelines = {};
const partsWanted = new Map();
const partsAsked = new Set();
const partKey = (code, name) => code + '/' + foldPlace(name);
// FS's name of the part `name` of the town `code` in `year`: its period's name, '' when
// FS has it in no period holding the year (the town then), null when not read (asked for)
function partOfYear(code, name, year) {
  const timeline = partTimelines[partKey(code, name)];
  if (!timeline) {
    partsWanted.set(partKey(code, name), { code, name });
    return null;
  }
  const holding = periodsOf(timeline, year);
  return holding.length ? holding[0].name : '';
}
// A place part that is a direction word before a name of the town `code` (and no
// municipality of its own: Østre Toten), or null
function townPartIn(part, code) {
  const dir = placeDirection(part);
  return dir && namesOf(code).towns.includes(foldPlace(dir.rest)) && !municipalitiesNamed(foldPlace(part)).length ? dir : null;
}
// The part's timeline from FS's Places page: the entries of its name in the town
async function partTimeline(tab, { code, name }) {
  const town = municipalityName(code);
  const county = fsCounty(countyName(code.slice(0, 2)));
  const text = name + ', ' + (foldPlace(town) === foldPlace(county) ? '' : town + ', ') + county + ', Norway';
  const towns = namesOf(code).towns;
  // one in another town (a farm of the name elsewhere): the next
  return readTimeline(tab, text, { name, county: town, kinds: [] },
    (p) => placeParts(p.name).slice(1).map(foldPlace).some((x) => towns.includes(x)));
}
// Read FS's names of the municipalities asked for (`codes`, else all wanted), in one
// hidden window after the other FS reads, at most MAX_PLACE_READS a page; kept, and the
// rows redrawn by `done` (or showFacts()) when any was read
function readPlaceNames(codes = [...placeNamesWanted], done) {
  const todo = [...new Set(codes)].filter((code) => DA_MUNICIPALITIES[code] && !placeTimelines[code] && !placeNamesAsked.has(code))
    .slice(0, Math.max(0, MAX_PLACE_READS - placeNamesAsked.size));
  // and the towns' parts asked for (only of a town whose names are known)
  const parts = [...partsWanted].filter(([key]) => !partTimelines[key] && !partsAsked.has(key))
    .slice(0, Math.max(0, MAX_PLACE_READS - partsAsked.size));
  if (!todo.length && !parts.length) return detailsQueue;
  for (const code of todo) placeNamesAsked.add(code);
  for (const [key] of parts) partsAsked.add(key);
  detailsQueue = detailsQueue.then(() => state.residenceRead).then(async () => {
    const read = {};
    const readParts = {};
    let tab = null;
    try {
      tab = await hiddenTab();
      const named = (what) => (e) => { console.warn('arkivet2fs: FS\'s names of ' + what, e); return null; };
      for (const code of todo) {
        const timeline = await shownRetry(tab, () => placeTimeline(tab, code)).catch(named(municipalityName(code)));
        if (timeline) { placeTimelines[code] = timeline; read[code] = { read: Date.now(), timeline }; }
      }
      for (const [key, part] of parts) {
        const timeline = await shownRetry(tab, () => partTimeline(tab, part)).catch(named(part.name));
        if (timeline) { partTimelines[key] = timeline; readParts[key] = { read: Date.now(), timeline }; }
      }
    } catch (e) {
      console.warn('arkivet2fs: reading FS\'s place names', e);
    } finally {
      if (tab) tab.close();
    }
    if (!Object.keys(read).length && !Object.keys(readParts).length) return;
    try {
      const { places = {}, placeParts = {} } = await chrome.storage.local.get(['places', 'placeParts']);
      await chrome.storage.local.set({ places: { ...places, ...read }, placeParts: { ...placeParts, ...readParts } });
    } catch (e) { /* only a cache */ }
    if (done) done();
    else for (const row of state.rows) row.showFacts();
  }).catch((e) => console.warn('arkivet2fs: reading FS\'s place names', e));
  return detailsQueue;
}
// The source titles by FS's name of the parish's town in the record's year, once read
// (before the SourceBox is checked)
function retitleByYear() {
  if (state.record) $('f-title').value = titleOfYear(presentParishTitle($('f-title').value), state.record);
  const other = state.parallel && state.parallel.record;
  if (other) $('g-title').value = titleOfYear(presentParishTitle($('g-title').value), other);
  for (const row of state.rows) row.showFacts();
}

// A DA county as FS names it: DA's Bergen is FS's Hordaland
const fsCounty = (name) => (name === 'Bergen' ? 'Hordaland' : name);
// The one municipality of a place's codes, leaving out the neighbours
// municipalityCodes() adds for searching (Oslo's Aker), or null
function oneMunicipality(codes) {
  const own = codes.filter((code) => !codes.some((other) => (MUNICIPALITY_NEIGHBOURS[other] || []).includes(code)));
  return own.length === 1 ? own[0] : null;
}

// The form's values for a row: {given, surname, sex, birthDate, birthPlace, deathDate,
// deathPlace, surnames (to choose from), notes}
function newPersonDraft(row) {
  const person = row.person;
  const record = state.record;
  const facts = recordFacts(person, record);
  const notes = [];
  // DA's "!!" and "??", missing, wrong or illegible in the source (report #10), are left
  // out; of two readings ("Even/Sven") the first is taken
  const written = (row.name || stripNameVariants(person.name)).split(/\s+/).filter(Boolean);
  const kept = written.filter((w) => !unreadableWord(w));
  if (kept.length < written.length) notes.push(t('Missing, wrong or illegible on DigitalArkivet, left out of the name: {words}.', { words: written.filter(unreadableWord).join(' ') }));
  const twoReadings = kept.filter((w) => readingsOf(w).length > 1);
  if (twoReadings.length) notes.push(t('Two readings on DigitalArkivet, the first taken: {words}.', { words: twoReadings.join(' ') }));
  const words = kept.map((w) => readingsOf(w)[0]);
  // The patronymic is the surname; a word after it (a farm, an address) is left out
  let { given, surname, rest } = nameParts(words.join(' '), { givenOnly: givenNamesOnly(person, record) });
  if (rest) notes.push(t('Left out of the name: {rest} (a farm is an address; add it if it is a family name).', { rest }));
  // A child by given names only: the father's patronymic (one suggestion: taken)
  const surnames = !surname ? surnameSuggestions({ ...person, name: words.join(' ') }, state.people, record, null).map((x) => x.name.split(/\s+/).pop()) : [];
  if (!surname && surnames.length === 1) surname = surnames[0];
  const sex = facts.Sex ? facts.Sex.value.toLowerCase() : 'unknown';
  let birthDate = '';
  if (facts.Birth && facts.Birth.date) birthDate = fsDateText(facts.Birth.date);
  else if (facts.Birth && facts.Birth.year) birthDate = fsDateText({ year: facts.Birth.year }, facts.Birth.approx);
  else if (facts.Christening && facts.Christening.year) birthDate = fsDateText({ year: facts.Christening.year }, true);
  const bornAt = facts.Birth && facts.Birth.place;
  const birthPlace = bornAt ? fsPlace(bornAt, record, true) : facts.Christening ? parishPlace(record) : '';
  const deathDate = facts.Death ? fsDateText(facts.Death.date) : '';
  const deathPlace = facts.Burial || facts.Death ? parishPlace(record) : '';
  // What FS's form doesn't take: add it on the person's page later
  for (const fact of ['Christening', 'Burial', 'Residence']) {
    if (facts[fact]) notes.push(t('{fact}: {text}. FamilySearch\'s form doesn\'t take it: add it on the person\'s page.', { fact: t(fact), text: facts[fact].text }));
  }
  return { given, surname, sex, birthDate, birthPlace, deathDate, deathPlace, surnames, notes };
}

// "Child of Halvor Larsen (XXXX-XXX) and …": who a new person is linked to, always with
// the PID, which alone tells two of a name apart. `a`, `b`: {name, pid}
function relationText(relation, a, b) {
  const who = (x) => (x.name && x.name !== x.pid ? x.name + ' (' + x.pid + ')' : x.pid);
  if (relation === 'child') return b ? t('Child of {a} and {b}', { a: who(a), b: who(b) }) : t('Child of {name}', { name: who(a) });
  return relation === 'parent' ? t('Parent of {name}', { name: who(a) }) : t('Spouse of {name}', { name: who(a) });
}

// What the new person is to the people paired here, as the record tells it (from
// each paired person's entry): [{relation, anchor, other, label, record}], the record's
// first (a child of both paired parents, in their family card; of one; a spouse; a
// parent), then each paired person as child, spouse or parent, for the user to choose
function newPersonRelations(row) {
  const people = state.people;
  const me = people.indexOf(row.person);
  const paired = state.rows.filter((r) => r !== row && PID_PATTERN.test(r.pid()));
  const seen = (r) => {
    // A census: within the household's own relations (a grandchild's parents are the
    // head's son and his wife, not the head and his)
    if (isCensus()) {
      const found = householdRelatives(state.record, people, r.person);
      const has = (list) => list.includes(row.person);
      return { child: has(found.child), spouse: has(found.spouse), parent: has(found.father) || has(found.mother) };
    }
    const view = { ...state.record, people: people.map((p) => ({ ...p, current: p === r.person })) };
    const found = relativesInRecord(view);
    const has = (list) => list.some((p) => view.people.indexOf(p) === me);
    return { child: has(found.child), spouse: has(found.spouse), parent: has(found.father) || has(found.mother) };
  };
  const how = new Map(paired.map((r) => [r, seen(r)]));
  const out = [];
  const add = (relation, a, b, fromRecord) => {
    const anchor = a.pid(), other = b ? b.pid() : '';
    if (out.some((o) => o.relation === relation && o.anchor === anchor && o.other === other)) return;
    const as = (r) => r && { name: r.label(), pid: r.pid() };
    out.push({ relation, anchor, other, label: relationText(relation, as(a), as(b)), record: fromRecord });
  };
  const parents = paired.filter((r) => how.get(r).child);
  if (parents.length >= 2) add('child', parents[0], parents[1], true);
  for (const p of parents) add('child', p, null, true);
  for (const r of paired.filter((x) => how.get(x).spouse)) add('spouse', r, null, true);
  for (const r of paired.filter((x) => how.get(x).parent)) add('parent', r, null, true);
  for (const r of paired) for (const relation of ['child', 'spouse', 'parent']) add(relation, r, null, false);
  return out;
}

const personPageUrl = (pid) => 'https://www.familysearch.org/en/tree/person/details/' + encodeURIComponent(pid);

// The sidebar for a row: the form, then FS's possible matches
function openNewPerson(row) {
  if (state.running || (state.adding && state.adding.busy)) return;
  closeNewPerson();
  const draft = newPersonDraft(row);
  const relations = newPersonRelations(row);
  state.adding = { row, draft, relations, tabId: null, busy: false, pids: otherPairs(row), choice: null };
  const side = $('new-person');
  const field = (id, label, value, attrs = {}) => el('label', { class: 'field' }, [document.createTextNode(t(label) + ' '),
    el('input', { id: 'np-' + id, type: 'text', value: value || '', ...attrs })]);
  const sexes = [['male', 'Male'], ['female', 'Female'], ['unknown', 'Unknown']].map(([v, label]) => {
    const r = el('input', { type: 'radio', name: 'np-sex', value: v });
    r.checked = draft.sex === v;
    return el('label', {}, [r, document.createTextNode(' ' + t(label))]);
  });
  const relation = relationFields(relations);
  const chips = el('div', { class: 'suggest' }, (draft.surnames.length > 1 ? draft.surnames : []).map((name) => {
    const b = el('button', { type: 'button', class: 'chip', text: name });
    b.addEventListener('click', () => { $('np-surname').value = name; });
    return b;
  }));
  const find = el('button', { type: 'button', class: 'primary', id: 'np-find', text: t('Find on FamilySearch') });
  const cancel = el('button', { type: 'button', class: 'secondary', text: t('Cancel') });
  find.disabled = !relations.length;
  const hints = [el('p', { id: 'np-about', class: 'muted small', text: t('Deceased. FamilySearch\'s own Add Person form is filled with these in a tab (dates and places as FamilySearch suggests them), and it looks for people who may be the same. Nothing is saved before you choose.') }),
    el('p', { id: 'np-unpaired', class: 'small bad', text: t('Pair someone in the record first: the new person is added to the tree as their relative.') })];
  hints[relations.length ? 1 : 0].hidden = true;
  find.addEventListener('click', () => findNewPerson());
  cancel.addEventListener('click', () => closeNewPerson());
  side.replaceChildren(
    el('div', { class: 'side-head' }, [el('h2', { text: t('New person on FamilySearch') }),
      el('button', { type: 'button', class: 'link close', text: '×', title: t('Cancel'), 'aria-label': t('Cancel') })]),
    el('p', { class: 'muted small', text: t('From the record: {name}, {role}.', { name: row.label(), role: roleText(row.person) }) }),
    field('given', 'Given names', draft.given),
    field('surname', 'Surname', draft.surname), chips,
    el('div', { class: 'field' }, [el('div', { text: t('Sex') }), el('div', { class: 'radios' }, sexes)]),
    field('birthDate', 'Birth date', draft.birthDate),
    field('birthPlace', 'Birthplace', draft.birthPlace),
    field('deathDate', 'Death date', draft.deathDate),
    field('deathPlace', 'Death place', draft.deathPlace),
    relation,
    ...hints,
    ...draft.notes.map((n) => el('p', { class: 'muted small', text: n })),
    el('div', { id: 'np-results' }),
    el('div', { class: 'actions' }, [find, cancel]));
  side.querySelector('.close').addEventListener('click', () => closeNewPerson());
  side.hidden = false;
  document.body.classList.add('with-sidebar');
  $('np-given').focus();
}

// A paired row's sex: FS's, else the record's (a church book's father or mother, a
// patronymic, a census position)
function rowSex(r) {
  const tree = fullTree(r.pid()) || treePool(state.fs, state.trees).find((o) => o.pid === r.pid());
  if (tree && /^(male|female)$/i.test(tree.gender || '')) return tree.gender.charAt(0).toUpperCase() + tree.gender.slice(1).toLowerCase();
  const kind = roleKind(r.person);
  return kind === 'father' ? 'Male' : kind === 'mother' ? 'Female' : recordSex(r.person, state.record);
}

// The relationship: child (a father and a mother, each any paired person or none),
// spouse or parent (of a paired person), set to the record's suggestion; the
// record's suggestions are chips that set it again. What the user chose is kept in
// state.adding.choice, by row, so it follows a row whose PID changes (pairingsChanged())
function relationFields(relations) {
  const paired = state.rows.filter((r) => r !== state.adding.row && PID_PATTERN.test(r.pid()));
  const person = (id, label) => el('label', { class: 'field' }, [document.createTextNode(t(label) + ' '),
    el('select', { id: 'np-' + id }, [el('option', { value: '', text: t('None') }),
      ...paired.map((r) => el('option', { value: r.pid(), text: r.label() + ' (' + r.pid() + ')' }))])]);
  const kind = el('select', { id: 'np-kind', 'aria-label': t('Relationship') },
    [['child', 'Child'], ['spouse', 'Spouse'], ['parent', 'Parent']].map(([v, label]) => el('option', { value: v, text: t(label) })));
  const childBox = el('div', { id: 'np-parents' }, [person('father', 'Father'), person('mother', 'Mother')]);
  const ofBox = el('div', { id: 'np-of-box' }, [person('of', 'Of')]);
  const note = el('p', { id: 'np-couple', class: 'small near' });
  const show = () => {
    childBox.hidden = kind.value !== 'child';
    ofBox.hidden = kind.value === 'child';
    const { father, mother } = { father: childBox.querySelector('#np-father').value, mother: childBox.querySelector('#np-mother').value };
    const couple = kind.value === 'child' && father && mother && father !== mother ? coupleOnFs(father, mother) : null;
    note.textContent = couple === false ? t('{a} and {b} aren\'t a couple on FamilySearch: add their marriage there first, or choose one parent.',
      { a: labelOf(father), b: labelOf(mother) }) : '';
    note.hidden = !note.textContent;
    dropOldMatches();
  };
  const chose = () => {
    const rowOf = (id) => paired.find((r) => r.pid() === box.querySelector('#np-' + id).value) || null;
    state.adding.choice = { kind: kind.value, father: rowOf('father'), mother: rowOf('mother'), of: rowOf('of') };
    show();
  };
  const labelOf = (pid) => (paired.find((r) => r.pid() === pid) || { label: () => pid }).label();
  const apply = (o) => {
    kind.value = o.relation;
    if (o.relation === 'child') {
      // which of the two is the father: by sex, else as the record lists them
      const two = [o.anchor, o.other].map((pid) => paired.find((r) => r.pid() === pid)).filter(Boolean);
      let father = two.find((r) => rowSex(r) === 'Male'), mother = two.find((r) => rowSex(r) === 'Female');
      for (const r of two.filter((x) => x !== father && x !== mother)) {
        if (!father) father = r;
        else if (!mother) mother = r;
      }
      childBox.querySelector('#np-father').value = father ? father.pid() : '';
      childBox.querySelector('#np-mother').value = mother ? mother.pid() : '';
    } else ofBox.querySelector('#np-of').value = o.anchor;
    show();
  };
  for (const s of childBox.querySelectorAll('select')) s.addEventListener('change', chose);
  ofBox.querySelector('select').addEventListener('change', chose);
  kind.addEventListener('change', chose);
  const suggested = relations.filter((o) => o.record);
  const chips = el('div', { class: 'suggest' }, suggested.map((o) => {
    const b = el('button', { type: 'button', class: 'chip', text: o.label });
    b.addEventListener('click', () => { apply(o); chose(); });
    return b;
  }));
  const box = el('div', { id: 'np-relation', class: 'field' }, [el('div', { text: t('Relationship') }), kind,
    ...(suggested.length ? [el('div', { class: 'muted small', text: t('The record suggests:') }), chips] : []), childBox, ofBox, note]);
  const choice = state.adding.choice;
  if (choice) {
    kind.value = choice.kind;
    for (const id of ['father', 'mother', 'of']) box.querySelector('#np-' + id).value = choice[id] && paired.includes(choice[id]) ? choice[id].pid() : '';
    show();
  } else if (relations.length) apply(relations[0]);
  else show();
  return box;
}

// The PIDs the other rows are paired with, as the sidebar's relationship offers them
const otherPairs = (row) => state.rows.filter((r) => r !== row && PID_PATTERN.test(r.pid())).map((r) => r.person.key + '=' + r.pid()).join();

// A row paired with another tree person: the open sidebar's relationship is made again
// from the rows as they are (the fields typed stay), the matches found for the old one
// dropped; and a person already linked to the old one is warned of (showOldLinks())
function pairingsChanged() {
  const adding = state.adding;
  const box = $('np-relation');
  if (adding && box && adding.pids !== otherPairs(adding.row)) {
    adding.pids = otherPairs(adding.row);
    adding.relations = newPersonRelations(adding.row);
    box.replaceWith(relationFields(adding.relations));
    $('np-about').hidden = !adding.relations.length;
    $('np-unpaired').hidden = adding.relations.length > 0;
    if (!adding.busy) $('np-find').disabled = !adding.relations.length;
    dropOldMatches();
  }
  showOldLinks();
}

// Matches FS found for a relationship no longer the one chosen can't be used: Create
// person would link the new one as before the change. FS's form is filled again
function dropOldMatches() {
  const adding = state.adding;
  if (!adding || adding.busy || !adding.relation || !$('np-relation')) return;
  const now = readRelation();
  if (['relation', 'anchor', 'other'].every((k) => now[k] === adding.relation[k])) return;
  adding.relation = null;
  $('np-results').replaceChildren(el('p', { class: 'small bad', text: t('The relationship changed: search again, so the new person is linked to the right one.') }));
}

// The persons linked on FS from the sidebar (state.links: {pid, name, relation, label,
// to: [{key, pid}]}) whose relative's row is paired with someone else now. The linker
// takes no link away, so it says what to correct
function showOldLinks() {
  const box = $('old-links');
  const lines = oldLinks();
  box.hidden = !lines.length;
  box.replaceChildren(...lines.map((text) => el('p', { text })));
}
function oldLinks() {
  return (state.links || []).map((link) => {
    const rows = link.to.map((x) => state.rows.find((r) => r.person.key === x.key));
    if (rows.every((r, i) => r && r.pid() === link.to[i].pid)) return '';
    const was = { name: link.name, pid: link.pid, relation: lowerFirst(link.label) };
    const now = rows.every((r) => r && PID_PATTERN.test(r.pid())) ? rows.map((r) => ({ name: r.label(), pid: r.pid() })) : null;
    return now ? t('{name} ({pid}) was linked on FamilySearch as {relation}, before the pairing changed. Correct it there: remove that relationship (not the person), and add {name} as {now}. The linker removes nothing.',
      { ...was, now: lowerFirst(relationText(link.relation, ...now)) })
      : t('{name} ({pid}) was linked on FamilySearch as {relation}, who is no longer paired here. If that is wrong, remove the relationship there (not the person). The linker removes nothing.', was);
  }).filter(Boolean);
}
// A link made on FS from the sidebar, for `relation` ({relation, anchor, other, label,
// keys: the rows' then})
function keepLink(pid, name, relation) {
  state.links = [...(state.links || []).filter((l) => l.pid !== pid), { pid, name, relation: relation.relation, label: relation.label,
    to: [relation.anchor, relation.other].filter(Boolean).map((p, i) => ({ key: relation.keys[i], pid: p })) }];
}
// The sidebar's row, or the one in its place when the rows were made again meanwhile
const addingRow = (adding) => state.rows.find((r) => r.person.key === adding.row.person.key) || adding.row;

// Whether two tree persons are a couple on FS, as far as their pages read here tell
// (FS adds a child of two only in the couple's family card): null when unknown
function coupleOnFs(a, b) {
  for (const [x, y] of [[a, b], [b, a]]) {
    const tree = fullTree(x);
    if (tree && Array.isArray(tree.families)) return tree.families.some((f) => f.spouse && f.spouse.pid === y);
  }
  return null;
}

// The relationship chosen: {relation, anchor, other, label}, or {error}
function readRelation() {
  const kind = $('np-kind').value;
  const as = (pid) => pid && { name: (state.rows.find((r) => r.pid() === pid) || { label: () => '' }).label(), pid };
  if (kind === 'child') {
    const father = $('np-father').value, mother = $('np-mother').value;
    if (!father && !mother) return { error: t('Choose the father, the mother or both.') };
    if (father && father === mother) return { error: t('The father and the mother are the same person.') };
    const [a, b] = father ? [father, mother] : [mother, ''];
    return { relation: 'child', anchor: a, other: b, label: relationText('child', as(a), as(b)) };
  }
  const of = $('np-of').value;
  if (!of) return { error: t('Choose the person the new one is related to.') };
  return { relation: kind, anchor: of, other: '', label: relationText(kind, as(of)) };
}

// The form's values as fs_attach.js findPerson takes them
function readNewPerson() {
  const v = (id) => $('np-' + id).value.trim();
  const sex = (document.querySelector('input[name="np-sex"]:checked') || {}).value || 'unknown';
  return { person: { given: v('given'), surname: v('surname'), sex, birthDate: v('birthDate'), birthPlace: v('birthPlace'), deathDate: v('deathDate'), deathPlace: v('deathPlace') }, relation: readRelation() };
}

async function findNewPerson() {
  const adding = state.adding;
  if (!adding || adding.busy) return;
  const { person, relation } = readNewPerson();
  const results = $('np-results');
  if (!person.given && !person.surname) { results.replaceChildren(el('p', { class: 'small bad', text: t('A name is needed.') })); return; }
  if (!relation || relation.error) { results.replaceChildren(el('p', { class: 'small bad', text: relation ? relation.error : '' })); return; }
  adding.busy = true;
  relation.keys = [relation.anchor, relation.other].filter(Boolean).map((pid) => (state.rows.find((r) => r.pid() === pid) || { person: {} }).person.key);
  adding.relation = relation;
  adding.person = person;
  $('np-find').disabled = true;
  results.replaceChildren(el('p', { class: 'muted small', text: t('Filling FamilySearch\'s form and looking for matches…') }));
  try {
    if (adding.tabId !== null) { await chrome.tabs.remove(adding.tabId).catch(() => {}); adding.tabId = null; }
    adding.tabId = await openTab(personPageUrl(relation.anchor));
    const found = await step(adding.tabId, 'findPerson', { relation: relation.relation, anchor: relation.anchor, other: relation.other, person });
    if (!found.ok) throw new Error(found.error);
    await backToLinker();
    showMatches(found);
    $('np-find').textContent = t('Search again');
    $('np-find').className = 'secondary';
  } catch (e) {
    results.replaceChildren(el('p', { class: 'small bad', text: e.message || String(e) }));
    if (adding.tabId !== null) results.append(el('p', { class: 'muted small', text: t('The FamilySearch tab is left open where it stopped.') }));
  } finally {
    adding.busy = false;
    if ($('np-find')) $('np-find').disabled = !adding.relations.length;
    dropOldMatches();  // a row changed while FS was searching
  }
}

// FS's possible matches, each to pair with instead, and Create person
function showMatches(found) {
  const results = $('np-results');
  const items = [];
  // the places as written, with FS's standard place for each (fs_attach.js keeps them)
  const kept = (found.fields || []).filter((f) => f.value && f.standard !== undefined);
  if (kept.length) items.push(el('p', { class: 'muted small', text: kept.map((f) => t('Place') + ': ' + checkedValue(f)).join('; ') }));
  const unpicked = (found.fields || []).filter((f) => f.value && f.picked === '' && f.standard === undefined);
  if (unpicked.length) items.push(el('p', { class: 'small near', text: t('FamilySearch suggested nothing for: {fields}. They stay as typed.', { fields: unpicked.map((f) => f.value).join('; ') }) }));
  const picked = (found.fields || []).filter((f) => f.picked);
  if (picked.length) items.push(el('p', { class: 'muted small', text: t('As FamilySearch has them: {fields}', { fields: picked.map((f) => f.picked).join('; ') }) }));
  const matches = found.matches || [];
  items.push(el('h3', { text: matches.length ? t('FamilySearch found {n} who may be the same', { n: matches.length }) : t('FamilySearch found no one who may be the same.') }));
  const list = el('ul', { class: 'matches' });
  for (const m of matches) {
    const use = el('button', { type: 'button', class: 'secondary', text: t('Use this person') });
    use.addEventListener('click', () => useMatch(m, use));
    list.append(el('li', {}, [
      el('a', { href: fsPageUrl(personPageUrl(m.pid)), target: '_blank', rel: 'noopener', text: m.name || m.pid }),
      el('div', { class: 'muted small', text: joined(m.lifespan, m.pid) }),
      ...(m.events || []).map((e) => el('div', { class: 'small', text: e })),
      ...(m.spouses && m.spouses.length ? [el('div', { class: 'small', text: t('Spouse: {names}', { names: m.spouses.join(', ') }) })] : []),
      use]));
  }
  if (matches.length) {
    const relation = state.adding && state.adding.relation;
    if (relation) items.push(el('p', { class: 'muted small', text: t('Using one adds them on FamilySearch as {relation}, unless they are already.', { relation: lowerFirst(relation.label) }) }));
    items.push(list);
  }
  const create = el('button', { type: 'button', class: 'primary', id: 'np-create', text: t('Create person') });
  create.addEventListener('click', () => createNewPerson());
  items.push(el('p', { class: 'muted small', text: matches.length ? t('None of them? Create the person as a new one.') : t('Create the person on FamilySearch:') }), create);
  results.replaceChildren(...items);
}

async function createNewPerson() {
  const adding = state.adding;
  dropOldMatches();
  if (!adding || adding.busy || adding.tabId === null || !adding.relation) return;
  adding.busy = true;
  $('np-create').disabled = true;
  const results = $('np-results');
  results.append(el('p', { class: 'muted small', text: t('Creating the person on FamilySearch…') }));
  try {
    await chrome.tabs.update(adding.tabId, { active: true });
    const made = await step(adding.tabId, 'createPerson', {});
    if (!made.ok) throw new Error(made.error);
    await refreshFamily(adding.tabId, [adding.relation.anchor, adding.relation.other]);
    await closeWorkTab(adding.tabId);
    adding.tabId = null;
    const name = (adding.person.given + ' ' + adding.person.surname).trim();
    keepLink(made.pid, name, adding.relation);
    addingRow(adding).pairWith(made.pid, t('new on FamilySearch: {name}, {relation}', { name, relation: lowerFirst(adding.relation.label) }));
    adding.busy = false;
    closeNewPerson();
  } catch (e) {
    results.append(el('p', { class: 'small bad', text: e.message || String(e) }),
      el('p', { class: 'muted small', text: t('The FamilySearch tab is left open where it stopped.') }));
    adding.busy = false;
  }
}

const lowerFirst = (text) => text.charAt(0).toLowerCase() + text.slice(1);

// A match FS found is the person: linked in the relation chosen (FS's Add Match in
// its open dialog: a person made before, whose links were taken off, would otherwise
// stay outside the family), unless FS shows them so already, then paired
async function useMatch(match, button) {
  const adding = state.adding;
  dropOldMatches();
  if (!adding || adding.busy || adding.tabId === null || !adding.relation) return;
  const relation = adding.relation;
  adding.busy = true;
  if (button) button.disabled = true;
  const results = $('np-results');
  results.append(el('p', { class: 'muted small', text: t('Linking {name} on FamilySearch as {relation}…', { name: match.name || match.pid, relation: lowerFirst(relation.label) }) }));
  try {
    await chrome.tabs.update(adding.tabId, { active: true });
    const done = await step(adding.tabId, 'addMatch', { pid: match.pid, relation: relation.relation, anchor: relation.anchor, other: relation.other });
    if (!done.ok) throw new Error(done.error);
    // The family as FS has it now (the cached pages left out the link)
    if (done.linked) await refreshFamily(adding.tabId, [relation.anchor, relation.other, match.pid]);
    await closeWorkTab(adding.tabId);
    adding.tabId = null;
    const why = done.already ? t('found on FamilySearch: {name}, {relation} there already', { name: match.name || match.pid, relation: lowerFirst(relation.label) })
      : t('found on FamilySearch: {name}, linked as {relation}', { name: match.name || match.pid, relation: lowerFirst(relation.label) });
    if (!done.already) keepLink(match.pid, match.name || match.pid, relation);
    addingRow(adding).pairWith(match.pid, why);
    adding.busy = false;
    closeNewPerson();
  } catch (e) {
    results.append(el('p', { class: 'small bad', text: fsMessage(e.message || String(e)) }),
      el('p', { class: 'muted small', text: t('The FamilySearch tab is left open where it stopped.') }));
    adding.busy = false;
    if (button) button.disabled = false;
  }
}

// The tree persons read again after a link was added on FS (the pages kept from
// before don't have it)
async function refreshFamily(tabId, pids) {
  for (const pid of pids.filter(Boolean)) {
    if (!(await readNow(tabId, pid))) {
      if (state.details) delete state.details[pid];
      try { await chrome.storage.session.remove('tree:' + pid); } catch (e) { /* only a cache */ }
    }
  }
}

// The sidebar closed; FS's dialog cancelled and its tab closed (nothing was saved)
function closeNewPerson() {
  const adding = state.adding;
  if (adding && adding.busy) return;
  state.adding = null;
  $('new-person').hidden = true;
  $('new-person').replaceChildren();
  document.body.classList.remove('with-sidebar');
  if (adding && adding.tabId !== null) {
    const tabId = adding.tabId;
    step(tabId, 'cancelAdd', {}).catch(() => {}).then(() => chrome.tabs.remove(tabId).catch(() => {}));
  }
}

// --- The problem report (report.js) ---------------------------------------------------
// What the linker read from DA, what it shows (the source, each person's pairing, facts
// and changes) and what it did on FS (the log), for "Copy report"
function linkerReport() {
  const params = new URLSearchParams(location.search);
  const sections = [];
  const shown = (id) => { const node = $(id); return node && !node.hidden && node.textContent.trim() ? node.textContent.trim() : null; };
  sections.push(['Opened with', ['rec', 'also', 'pid', 'draft'].filter((k) => params.get(k)).map((k) => '- ' + k + ': ' + params.get(k))]);
  sections.push(['Page status', shown('status')]);

  // The record as read: its people with every field the reader gave them
  const r = state.record;
  if (r) {
    const own = (p) => Object.entries(p).filter(([k, v]) => k !== 'key' && v != null && v !== '' && typeof v !== 'object')
      .map(([k, v]) => k + ': ' + v).join('; ');
    const fields = Object.entries(r.fields || {}).map(([k, v]) => k + ': ' + v).join('; ');
    sections.push(['Record as read', [
      '- Permanent ID: ' + (r.permanentId || '?') + ', ' + ((r.recordTypeInfo || {}).type || '?') + ', ' + (r.recordDate || 'no date'),
      ...(r.sourceTitle ? ['- DA source: ' + r.sourceTitle + (r.sourceUrl ? ' (' + r.sourceUrl + ')' : '')] : []),
      ...(r.county || r.church ? ['- County: ' + (r.county || '-') + '; church: ' + (r.church || '-')] : []),
      ...(fields ? ['- Open person\'s fields: ' + fields] : []),
      ...state.people.map((p) => '- ' + own(p))]]);
  }

  // The sources as they stand in the boxes, with what the SourceBox check found
  const check = state.fsCheck || {};
  const sourceLines = (prefix, i) => {
    const v = reviewedSource(prefix);
    const found = check.sources && check.sources[i];
    const fs = fsSource(i);
    const diffs = fs ? sourceDiffs(fs.fields, v) : [];
    return ['- Title: ' + v.title, '- Date: ' + v.date, '- Web page: ' + v.url, '- Citation:', ...reportBlock(v.citation), '- Notes:', ...reportBlock(v.notes),
      '- SourceBox: ' + (check.checking ? 'still checking' : check.error ? 'check failed: ' + check.error
        : !found ? 'not checked' : found.otherRecord ? 'a source of this title is of another record'
          : found.notOurs ? 'a source of this title was not made by Arkivet2FS'
          : !found.id ? 'not there' : found.id + ', attached to ' + (found.persons.map((p) => p.pid).join(', ') || 'no one') + (found.ids.length > 1 ? ' (' + found.ids.length + ' sources of the title)' : '')),
      ...diffs.map((d) => '- Differs from the SourceBox: ' + d.key + ' (' + fieldChoice(i, d) + ')'),
      // What the SourceBox has where it isn't the same, also empty there (an update writes those too)
      ...(fs ? SOURCE_FIELDS.filter(([key]) => comparable(key, fs.fields[key]) !== comparable(key, v[key])).flatMap(([key, label]) => {
        const theirs = String(fs.fields[key] || '').trim();
        if (!theirs) return ['- SourceBox\'s ' + label + ': (empty)'];
        return theirs.includes('\n') || theirs.length > 80 ? ['- SourceBox\'s ' + label + ':', ...reportBlock(theirs)] : ['- SourceBox\'s ' + label + ': ' + JSON.stringify(theirs)];
      }) : [])];
  };
  if (r) sections.push(['Source', sourceLines('f', 0)]);
  if (state.parallel) sections.push(['Source of the other church book', sourceLines('g', 1)]);

  // Each person: the pairing, why, the facts side by side, tags and the changes offered
  const people = (state.rows || []).map((row) => {
    const pid = row.pid();
    const tree = row.tree() || (PID_PATTERN.test(pid) ? { pid, name: '' } : null);
    const lines = ['- ' + row.label() + ' (' + (row.person.roleEnglish || row.person.role || '?') + ')'
      + (row.node.hidden ? ' [hidden]' : '') + ' → ' + (pid ? pid + (tree && tree.relation ? ' (' + relationLabel(tree) + ')' : '') : 'not attached')
      + (row.touched() ? ' [chosen by hand]' : '')];
    const say = (label, text) => { if (text) lines.push('  - ' + label + ': ' + text); };
    say('Why', row.why());
    say('FamilySearch', row.status());
    if (tree) {
      const name = row.name;
      const da = recordFacts(row.person, state.record), fs = treeFacts(tree, state.record);
      if (name) da.Name = { text: name };
      const readings = factReadings(da, row.person, state.record, tree);
      for (const f of FACTS.filter((f) => da[f] || fs[f])) {
        const how = bestMark(f, readings, fs, row.person, tree, state.record, name);
        lines.push('  - ' + f + ': ' + (readings[0][f] ? readings[0][f].text : '—') + ' | FS: ' + (fs[f] ? fs[f].text : '—') + (how ? ' ' + MARKS[how] : ''));
      }
      const slip = dateSlip(row.person, state.record, fullTree(tree.pid));
      if (slip) lines.push('  - Baptism before the birth; the year that is wrong: ' + ({ baptism: 'the baptism\'s', birth: 'the birth\'s' }[slipChoice(row.person)] || 'not chosen'));
      if (!fullTree(tree.pid)) lines.push('  - (the FS person\'s page was not read)');
      say('Tags', row.tags().join(', '));
      const ticked = new Map((row.additions ? row.additions() : []).map((a) => [a.key, a]));
      for (const a of row.offered || []) {
        const done = ticked.get(additionKey(row.person, pid, a));
        lines.push('  - [' + (done ? 'x' : ' ') + '] ' + additionLabel(a) + ': ' + additionText(done || a) + (a.current ? ' (FS has: ' + a.current + ')' : ''));
        // what "Check with FamilySearch" made of it, while the boxes hold its picks
        const kept = (state.additionEdits || {})[additionKey(row.person, pid, a)];
        if (kept && kept.fs) lines.push('    - ' + fsCheckedText(kept.fs));
      }
    }
    return lines.join('\n');
  });
  sections.push(['People', people]);
  sections.push(['Links to correct on FamilySearch', oldLinks().map((text) => '- ' + text)]);
  sections.push(['On FamilySearch (the log)', [...document.querySelectorAll('#log li')].map((li) => '- ' + (li.className ? '[' + li.className + '] ' : '') + li.textContent)]);
  sections.push(['Slow waits on FamilySearch (3 s or more)', slowWaits.map((w) => '- ' + w)]);
  return reportText('linker', sections.filter(([, body]) => body && (!Array.isArray(body) || body.length)), navigator);
}

// The FS person and their family: kept by the search (fs_person.js's searchDA), else,
// for a linker opened with a PID never searched from (a link made by hand), read from
// their FS page in a hidden window (readTreePersons(): `tree:<PID>` if read before)
async function setPerson(pid) {
  state.fs = await storedPerson(pid);
  if (!state.fs && PID_PATTERN.test(pid || '')) {
    const status = $('status');
    if (status && !status.hidden) status.textContent = t('Reading the FamilySearch family…') + ' ' + windowNote();
    state.fs = (await readTreePersons([pid]))[pid] || null;
  }
  await showPeople();
}

async function main() {
  const params = new URLSearchParams(location.search);
  const status = $('status');
  try {
    await loadPlaceNames();  // FS's names of places read before
    if (params.get('rec')) status.textContent = t('Reading the record on DigitalArkivet…');
    let loaded = params.get('draft') ? await loadDraft(params.get('draft')) : params.get('rec') ? await loadFromDA(params.get('rec')) : null;
    if (!loaded) throw new Error(t('No record given. Open the linker from a search hit, or with the extension icon on a DA record.'));
    // The same entry in the parish's other church book (a search hit's `also`):
    // the ministerialbok's is the main record
    let parallel = null, transcription = null;
    if (params.get('rec') && params.get('also')) {
      try {
        status.textContent = t('Reading the entry in the other church book…');
        const both = await loadParallel(loaded, params.get('also'));
        loaded = both.main;
        parallel = both.parallel || null;
        transcription = both.transcription || null;
      } catch (e) {
        const note = $('source-note');
        note.textContent = t('The entry in the other church book could not be read: {error}', { error: tMessage(e.message || String(e)) });
        note.classList.add('bad');
        note.hidden = false;
      }
    }
    state.record = loaded.record;
    state.parallel = parallel;
    state.residence = recordPeople(loaded.record, loaded.anchorId, loaded.openPerson);
    state.people = ownHousehold(state.residence);
    if (parallel) fillParallel(loaded, parallel);
    else fillSource(loaded.record);
    if (transcription) fillTranscription(transcription);

    // The FS person: the search's (the hit is theirs), or the last one searched
    const recent = await recentPersons();
    $('fs-recent').replaceChildren(...recent.map((p) => el('option', { value: p.pid, text: p.name })));
    let pid = (params.get('pid') || '').toUpperCase();
    state.trusted = !!pid;
    if (!pid && recent.length) {
      const last = await storedPerson(recent[0].pid);
      if (last && findSelf(state.residence, last, false)) pid = last.pid;
    }
    $('fs-pid').value = pid;
    status.textContent = t('Pairing the people with the FamilySearch family…');
    await setPerson(pid);
    // FS's names of the record's places in its year, before the SourceBox is checked
    // for the title
    if (placeNamesWanted.size || partsWanted.size) {
      status.textContent = t("Reading FamilySearch's place names…") + ' ' + windowNote();
      await readPlaceNames(undefined, retitleByYear);
    }
    // Shown when the SourceBox has told what FS has already
    status.textContent = t('Checking your SourceBox on FamilySearch…') + ' ' + windowNote();
    await checkOnFamilySearch();
    status.hidden = true;
    $('linker').hidden = false;
    readDetails();  // the paired tree persons' facts, filled in as they're read
  } catch (e) {
    status.textContent = daStopped(e) ? e.message : tMessage(e.message || String(e));
    status.classList.add('bad');
    if (daStopped(e)) {
      // DA down or refusing requests (da_search.js daPause()): read the record again now
      const retry = el('button', { type: 'button', text: t('Try again now') });
      retry.addEventListener('click', () => { clearDaPause(); location.reload(); });
      status.append(' ', retry);
    }
  }
}

if (typeof chrome !== 'undefined' && chrome.storage) {
  watchErrors(window);  // for the problem report
  $('fs-pid').addEventListener('change', async () => {
    state.trusted = true;
    await setPerson($('fs-pid').value.trim().toUpperCase());
    if (!$('linker').hidden) readDetails();
  });
  $('attach').addEventListener('click', () => run(true));
  $('create-only').addEventListener('click', () => run(false));
  $('check-changes').addEventListener('click', () => prepareAdditions());
  for (const id of ['f-title', 'g-title']) $(id).addEventListener('change', () => showFsCheck());
  for (const p of ['f', 'g']) for (const f of ['date', 'url', 'citation', 'notes']) $(p + '-' + f).addEventListener('change', () => showSourceDiffs());
  $('other-households').addEventListener('click', () => { state.showAll = !state.showAll; showWaitingRows(); });
  localizePage();
  document.querySelector('.topbar').append(languageMenu());
  addVersionLink(document.querySelector('.topbar'));
  reportButton(document.querySelector('.topbar'), linkerReport);
  whenSiteAccess(document, main);  // access.js: the sites granted first
}
