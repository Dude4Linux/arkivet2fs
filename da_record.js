// Reads a DigitalArkivet record page: extractRecord(document, pageUrl) returns the
// record's title, citation, notes and people (see ARCHITECTURE.md). Used in two places:
// - background.js injects this file into the open DA page (Phase 3), then runs
//   gatherData() there
// - search.html loads it to check the record pages of close search hits
//   (da_verify.js)
// It must not use anything from other files, and declares only functions at the top
// level (it's injected again on each click, and a second `const` would throw). `document` is a parameter, the open page
// or one fetched and parsed with DOMParser, so use textContent, not innerText.

// --- The words expandAbbreviations() adds English after, made once per injection ---
function positionWords() {
  if (positionWords.made) return positionWords.made;
  // Family words in census positions written out ("Hans Kone" → "Hans Kone [wife]",
  // "Husmoderens Tante" → "... Tante [aunt]"); only there, since occupations use them
  // in passing ("Gaar sin Moder tilhaande")
  const relatives = [
    [['Hosbonde', 'Husbonde', 'Huusbonde', 'Husbond', 'Hosbond', 'Huusbond', 'Husfader', 'Husfar', 'Familiens overhode', 'Familieoverhode'], 'head of household'],
    [['Husmoder', 'Husmor', 'Huusmoder'], 'woman of the house'],
    [['Søn', 'Sønn', 'Sön'], 'son'], [['Datter', 'Dotter', 'Dattér'], 'daughter'],
    [['Barn'], 'child'], [['Børn', 'Born'], 'children'],
    [['Fader', 'Far'], 'father'], [['Moder', 'Mor'], 'mother'],
    [['Broder', 'Bror'], 'brother'], [['Søster', 'Syster'], 'sister'],
    [['Svigersøn', 'Svigersønn', 'Svigersön'], 'son-in-law'], [['Svigerdatter', 'Sønnekone', 'Sönnekone'], 'daughter-in-law'],
    [['Svigerfader', 'Svigerfar'], 'father-in-law'], [['Svigermoder', 'Svigermor'], 'mother-in-law'],
    [['Sønnesøn', 'Sønnesønn', 'Dattersøn', 'Dattersønn', 'Sönnesön', 'Dattersön'], 'grandson'],
    [['Sønnedatter', 'Datterdatter', 'Sönnedatter'], 'granddaughter'],
    [['Pleiesøn', 'Plejesøn', 'Fostersøn', 'Fostersønn'], 'foster son'],
    [['Pleiedatter', 'Plejedatter', 'Fosterdatter'], 'foster daughter'],
    [['Pleiebarn', 'Fosterbarn', 'Plejebarn'], 'foster child'],
    [['Stedsøn', 'Stesønn'], 'stepson'], [['Steddatter', 'Stedatter'], 'stepdaughter'],
    [['Tante', 'Faster', 'Moster'], 'aunt'], [['Onkel', 'Farbroder', 'Morbroder', 'Farbror', 'Morbror'], 'uncle'],
    [['Søstersøn', 'Søstersønn', 'Systersøn', 'Söstersön'], "sister's son"], [['Søsterdatter', 'Systerdatter', 'Sösterdatter'], "sister's daughter"],
    [['Søsterbarn', 'Søstersbarn'], "sister's child"],
    [['Brodersøn', 'Brodersønn', 'Brorsøn', 'Brorsønn', 'Brodersön'], "brother's son"], [['Broderdatter', 'Brodersdatter', 'Brordatter', 'Brorsdatter'], "brother's daughter"],
    [['Broderbarn', 'Brodersbarn', 'Brorsbarn'], "brother's child"],
    [['Nevø', 'Nevö'], 'nephew'], [['Niese'], 'niece'],
    [['Søskendebarn', 'Sødskendebarn', 'Søskenbarn', 'Fætter', 'Fetter', 'Kusine'], 'cousin'],
    [['Søskende', 'Sødskende', 'Søsken'], 'siblings'],
    [['Halvbroder', 'Halvbror'], 'half-brother'], [['Halvsøster'], 'half-sister'],
    [['Svoger'], 'brother-in-law'], [['Svigerinde', 'Svigerinne'], 'sister-in-law'],
    [['Barnebarn', 'Sønnebarn', 'Datterbarn'], 'grandchild'], [['Barnebørn', 'Børnebørn'], 'grandchildren'],
    [['Oldebarn'], 'great-grandchild'],
    [['Bedstefader', 'Bedstefar', 'Bestefar', 'Farfar', 'Morfar'], 'grandfather'],
    [['Bedstemoder', 'Bedstemor', 'Bestemor', 'Farmor', 'Mormor'], 'grandmother'],
    [['Forældre', 'Foreldre'], 'parents'],
    [['Mand', 'Ægtemand', 'Ektemann'], 'husband'],
    [['Stedfader', 'Stefar'], 'stepfather'], [['Stedmoder', 'Stemor'], 'stepmother'], [['Stedbarn', 'Stebarn'], 'stepchild'],
    [['Pleiefader', 'Plejefader', 'Fosterfader', 'Fosterfar'], 'foster father'], [['Pleiemoder', 'Plejemoder', 'Fostermoder', 'Fostermor'], 'foster mother'],
    [['Huslægd', 'Lægd', 'Legd', 'Lægdslem'], 'pauper boarded by the parish']
  ];

  // --- Abbreviations in church-book positions and census occupations ---
  // These are transcribed from the original, so they're kept and the English is
  // added after them: "Gmd." → "Gmd. [farmer]", "... Hj. Søn" → "... Hj. Søn [son living at home]".
  // The point is often left out ("Gmd", "Husm"): one listed with it matches without too
  const abbreviations = [
    ['Gmd.', 'farmer'], ['Gaardm.', 'farmer'], ['Gdm.', 'farmer'],
    ['Hmd.', 'cottager'], ['Husm.', 'cottager'],
    ['Føderaadsm.', 'retired farmer'],
    ['Ugk.', 'bachelor'], ['Ungk.', 'bachelor'],
    ['Enkem.', 'widower'],
    ['Hj. Søn', 'son living at home'], ['Hj. Dtr.', 'daughter living at home'],
    ['Hj. Datter', 'daughter living at home']
  ];
  // Whole occupations and positions (any case, old and new spellings): "Murer" →
  // "Murer [mason]", "Hustru" → "Hustru [wife]", "Pladsfolk under X" → "Pladsfolk
  // [crofters] under X"
  const occupations = [
    [['Gaardmand', 'Gaardmann', 'Gårdmand', 'Gårdmann', 'Gaardbruger', 'Gaardbruker', 'Gårdbruker', 'Bonde', 'Gaardbeboer'], 'farmer'],
    [['Selveier', 'Selveiende', 'Selvejer', 'Selveiergaardmand'], 'freeholder'],
    [['Leilænding', 'Leilending', 'Bygselmand', 'Bygselmann'], 'tenant farmer'],
    [['Husmand', 'Husmann', 'Huusmand', 'Pladsmand', 'Plasmand', 'Plassmann'], 'cottager'],
    [['Husmandsfolk', 'Pladsfolk', 'Plasfolk', 'Plassfolk'], 'crofters'],
    [['med Jord'], 'with land'], [['uden Jord', 'uten Jord'], 'without land'],
    [['Husmandskone', 'Pladskone'], "cottager's wife"],
    [['Strandsidder', 'Strandsitter'], 'shore cottager'],
    [['Inderst', 'Inderste', 'Innerst', 'Innerste', 'Losjerende', 'Logerende'], 'lodger'],
    [['Føderaadsmand', 'Føderaadsmann', 'Kaarmand', 'Kårmand', 'Kårmann', 'Kaarmann'], 'retired farmer'],
    [['Føderaadskone', 'Kaarkone', 'Kårkone'], "retired farmer's wife"],
    [['Tjenestekarl', 'Tjenestedreng', 'Tjenestegut', 'Dreng', 'Gaardsgut'], 'farmhand'],
    [['Tjenestepige', 'Tjenestepike', 'Tjenestetøs', 'Tjenestejente', 'Tjenestekvinde', 'Tjenestekone'], 'maidservant'],
    [['Tjener', 'Tjenestefolk'], 'servant'],
    [['Arbeider', 'Arbeidsmand', 'Arbeidsmann', 'Arbeiderske'], 'labourer'],
    [['Dagarbeider', 'Daglønner', 'Dagløner', 'Dagleier'], 'day labourer'],
    [['Fabrikarbeider', 'Fabrikarbeiderske'], 'factory worker'],
    [['Sagarbeider'], 'sawmill worker'],
    [['Bergmand', 'Bergmann', 'Grubearbeider', 'Gruvearbeider'], 'miner'],
    [['Fisker', 'Fiskar'], 'fisherman'],
    [['Sømand', 'Sjømand', 'Sjømann', 'Matros', 'Baadsmand', 'Båtsmann'], 'sailor'],
    [['Styrmand', 'Styrmann'], 'mate'],
    [['Skibsfører', 'Skibscaptein', 'Skibskaptein', 'Skipsfører'], "ship's master"],
    [['Murer', 'Muurmester', 'Murmester'], 'mason'],
    [['Tømmermand', 'Tømmermann', 'Tømmerman'], 'carpenter'],
    [['Snedker', 'Snekker', 'Snedkermester'], 'joiner'],
    [['Smed', 'Smid', 'Grovsmed', 'Smedmester'], 'smith'],
    [['Skomager', 'Skomaker', 'Skomagermester'], 'shoemaker'],
    [['Skrædder', 'Skræder', 'Skredder', 'Skræddermester'], 'tailor'],
    [['Møller'], 'miller'],
    [['Bager', 'Baker', 'Bagermester'], 'baker'],
    [['Slagter', 'Slakter'], 'butcher'],
    [['Væver', 'Vever', 'Væverske'], 'weaver'],
    [['Sadelmager', 'Salmaker'], 'saddler'],
    [['Garver'], 'tanner'],
    [['Rørlegger', 'Blikkenslager'], 'plumber'],
    [['Budeie', 'Budeje', 'Fjøskone'], 'dairymaid'],
    [['Staldkarl', 'Stallkar'], 'stableman'],
    [['Kjører', 'Kjørekarl', 'Kjørekar'], 'carter'],
    [['Artillerist'], 'artilleryman'],
    [['Kjøbmand', 'Kjøpmand', 'Kjøpmann', 'Kiøbmand'], 'merchant'],
    [['Handelsmand', 'Handelsmann', 'Handlende'], 'trader'],
    [['Skolelærer', 'Skoleholder', 'Lærer', 'Lærerinde', 'Lærerinne', 'Omgangsskolelærer'], 'teacher'],
    [['Klokker', 'Kirkesanger'], 'parish clerk'],
    [['Sogneprest', 'Sognepræst', 'Prest', 'Præst'], 'priest'],
    [['Lensmand', 'Lensmann'], 'sheriff'],
    [['Soldat', 'Dragon', 'Musketeer'], 'soldier'],
    [['Hustru', 'Hustrue', 'Hustroe', 'Hustro', 'Kone'], 'wife'],
    [['Enke', 'Enkekone'], 'widow'],
    [['Enkemand', 'Enkemann'], 'widower'],
    [['Ungkarl', 'Ungkar'], 'bachelor'],
    // A betrothed ("Kiæresten", the sweetheart): the bride or groom at a betrothal, or
    // in a baptism a parent before the wedding
    [['Kiæreste', 'Kiæresten', 'Kjæreste', 'Kjæresten', 'Kiereste', 'Kieresten'], 'betrothed'],
    [['Pige', 'Pike', 'Jomfru', 'Jomfrue'], 'unmarried woman'],
    [['Fattiglem', 'Almisselem', 'Lægdslem', 'Legdslem'], 'pauper'],
    [['Hjemmeværende', 'Hjemmehørende'], 'living at home']
  ];
  // A craft's journeyman (svend, who has served his apprenticeship) and apprentice
  // (lærling, læregut, dreng), written as one word: "Sadelmagersvend" → "Sadelmagersvend
  // [journeyman saddler]", "Skomagerdreng" → "Skomagerdreng [apprentice shoemaker]"
  const crafts = [
    [['Murer'], 'mason'], [['Snedker', 'Snekker'], 'joiner'], [['Smed', 'Smede'], 'smith'],
    [['Skomager', 'Skomaker'], 'shoemaker'], [['Skrædder', 'Skræder', 'Skredder'], 'tailor'],
    [['Bager', 'Baker'], 'baker'], [['Sadelmager', 'Salmaker'], 'saddler'], [['Garver'], 'tanner'],
    [['Møller'], 'miller'], [['Slagter', 'Slakter'], 'butcher'], [['Væver', 'Vever'], 'weaver']
  ];
  for (const [stems, english] of crafts) {
    occupations.push([stems.flatMap((s) => [s + 'svend', s + 'svenn']), 'journeyman ' + english],
      [stems.flatMap((s) => [s + 'lærling', s + 'læregut', s + 'dreng']), 'apprentice ' + english]);
  }
  positionWords.made = { relatives, abbreviations, occupations };
  return positionWords.made;
}

// --- Helper: English after abbreviations and whole words, keeping the text as
// written. `more`: further [words, English] pairs (positionWords().relatives for
// census positions). Top-level, as the search page shows DA's positions with it too
function expandAbbreviations(text, more = []) {
  let out = text || '';
  const annotate = (word, english, flags, point) => {
    let escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (point) escaped = escaped.replace(/\\\.$/, '\\.?');  // an abbreviation's last point, or none
    // Whole words only (\b is ASCII-only, so use Unicode letter classes), and not
    // again where the English already follows (also after a point: "Husm." before "Husm")
    const re = new RegExp('(^|[^\\p{L}])(' + escaped + ')(?![\\p{L}])(?!\\.? \\[)', flags);
    out = out.replace(re, '$1$2 [' + english + ']');
  };
  const { abbreviations, occupations } = positionWords();
  for (const [abbr, english] of abbreviations) annotate(abbr, english, 'gu', true);
  for (const [words, english] of [...more, ...occupations]) for (const word of words) annotate(word, english, 'giu');
  // "med Jord"/"uden Jord" abbreviated after a word, as written: "Husm m j", "Husm. m.J.",
  // "Skræder u. j." (only after a word, so a lone "m" or "u" elsewhere isn't read so)
  out = out.replace(/(?<=[\p{L}\]][.,]?\s+|\p{L}\.)([mu])(\.\s*|\s+)(j\.?)(?!\p{L})(?!\.?\s*\[)/giu,
    (all, m) => all + ' [' + (m.toLowerCase() === 'm' ? 'with land' : 'without land') + ']');
  return out;
}

// A woman's position starting "H.", as church books write a wife ("H.", "H. af Lars
// Olsen"): the position with Hustru in full; '' for any other, also a man's "H.", which
// can be another word. `woman`: whether she is one (womanInRecord(), linker.js recordSex()).
function wifePosition(position, woman) {
  const text = String(position || '').trim();
  return woman && /^H\.(?=[\s,;]|$)/.test(text) ? 'Hustru' + text.slice(2) : '';
}
// A position with English after the words known (expandAbbreviations()), a woman's
// "H." as "H. [wife]"
function positionInEnglish(position, woman, more) {
  return wifePosition(position, woman) ? 'H. [wife]' + expandAbbreviations(String(position).trim().slice(2), more)
    : expandAbbreviations(position, more);
}
// Whether a church book's person is a woman: by her role (mother, bride, wife, widow)
// or her patronymic (-datter; not a word DA starred, the transcriber's); the role DA's
// or in English (a search hit's)
function womanInRecord(person) {
  if (/^(mor|moder|brud|brur|hustru|kone|enke|mother|bride|wife|widow)$/i.test(person.role || '')) return true;
  return stripNameVariants(person.name || '').split(/\s+/).slice(1)
    .some(function(w) { return !w.endsWith('*') && patronymicSex(w) === 'Female'; });
}

// A town as clerks abbreviated it in emigrant protocols and moving lists, in full, as
// the town was named then: "Fhald" is Fredrikshald (Halden since 1928), "Thjem"
// Trondhjem. Only a place that is the abbreviation alone, a point after it or not;
// '' for any other place.
function townInFull(place) {
  const key = String(place || '').trim().toLowerCase().replace(/\.$/, '');
  const towns = {
    'fhald': 'Fredrikshald', 'fr.hald': 'Fredrikshald', 'frhald': 'Fredrikshald',
    'fstad': 'Fredrikstad', 'fr.stad': 'Fredrikstad', 'frstad': 'Fredrikstad',
    'chr.sand': 'Christianssand', 'chsand': 'Christianssand', 'kr.sand': 'Kristiansand',
    'chr.sund': 'Christianssund', 'chsund': 'Christianssund', 'kr.sund': 'Kristiansund',
    'chra': 'Christiania', 'chria': 'Christiania', 'chrania': 'Christiania', 'kria': 'Kristiania',
    'thjem': 'Trondhjem'
  };
  return Object.hasOwn(towns, key) ? towns[key] : '';
}
// A place with the town in full after an abbreviation, as the notes write it
// ("Fhald [Fredrikshald]"); other places as written
function placeWithTown(place) {
  const town = townInFull(place);
  return town ? String(place).trim() + ' [' + town + ']' : place;
}

function extractRecord(document, pageUrl) {

  // --- Helper: Validate permanent ID format (2 alpha + 14+ digits) ---
  function validatePermanentId(id) {
    if (!id) return { valid: false, id: null, error: 'No permanent ID found on page' };
    const trimmed = id.trim();
    const pattern = /^[a-z]{2}\d{14,}$/;
    if (!pattern.test(trimmed)) {
      return { valid: false, id: trimmed, error: 'Invalid permanent ID format: ' + trimmed };
    }
    return { valid: true, id: trimmed, error: null };
  }

  // --- Helper: Determine record type from permanent ID prefix ---
  function parseRecordType(permanentId) {
    if (!permanentId || permanentId.length < 2) return { prefix: null, type: 'unknown' };
    const prefix = permanentId.substring(0, 2);
    const typeMap = {
      'pd': 'birth_baptism',
      'pf': 'census',
      'pg': 'death_burial',
      'pv': 'marriage',
      'pk': 'confirmation',
      'pe': 'emigration',
      'pu': 'out_migration',
      'pi': 'in_migration',
      'pt': 'tax',
      'pl': 'school',
      'pm': 'landed_property',
      'pa': 'probate',
      'pb': 'fire_insurance',
      'pc': 'other',
      'om': 'administrative_area',
      'bf': 'residence_farm',
      'tf': 'census_district',
      'gm': 'farm_records',
      'kb': 'church_book_image',
      'ft': 'census_image'
    };
    return { prefix: prefix, type: typeMap[prefix] || 'unknown' };
  }

  // --- Helper: Format date, handling partial/missing dates ---
  function formatDate(dateStr) {
    if (!dateStr || !dateStr.trim()) return '';
    const trimmed = dateStr.trim();
    const months = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    const parts = trimmed.split('-');
    if (parts.length === 3 && parts[1] && parts[2]) {
      const monthIdx = parseInt(parts[1]) - 1;
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${parseInt(parts[2])} ${months[monthIdx]} ${parts[0]}`;
      }
    }
    if (parts.length === 2 && parts[1]) {
      const monthIdx = parseInt(parts[1]) - 1;
      if (monthIdx >= 0 && monthIdx < 12) {
        return `${months[monthIdx]} ${parts[0]}`;
      }
    }
    // Uncertain dates like "1846-20??.09" can't be parsed by FamilySearch — keep the year
    const yearMatch = trimmed.match(/^(\d{4})\b/);
    if (yearMatch && trimmed.includes('?')) return yearMatch[1];
    // Year only, year range (e.g. "1740-1743"), or unrecognized format — return as-is
    return trimmed;
  }

  // --- Helper: Translate Norwegian role terms to English ---
  function translateRole(role) {
    if (!role) return 'Unknown';
    const translations = {
      'barn': 'Child',
      'konfirmant': 'Confirmand',
      'far': 'Father', 'fader': 'Father',
      'mor': 'Mother', 'moder': 'Mother',
      'fadder': 'Godparent',
      'brudgom': 'Groom',
      'brur': 'Bride', 'brud': 'Bride',
      'ektemann': 'Husband', 'ektemand': 'Husband',
      'brudgommens far': "Groom's Father",
      'bruras far': "Bride's Father",
      'brudgommens mor': "Groom's Mother",
      'bruras mor': "Bride's Mother",
      'forlovere': 'Witness/Sponsor', 'forløvere': 'Witness/Sponsor',
      'avdøde': 'Deceased', 'avdød': 'Deceased',
      'utflytter': 'Out-migrant', 'utflyttar': 'Out-migrant',
      'innflytter': 'In-migrant', 'innflyttar': 'In-migrant',
      'husfader': 'Head of Household',
      'husmoder': 'Wife of Head', 'hans kone': 'His Wife',
      'tjenestekarl': 'Male Servant', 'tjenestepige': 'Female Servant',
      'logerende': 'Lodger',
      'inderst': 'Lodger/Crofter',
      'medhjelper': 'Assistant'
    };
    const lower = role.toLowerCase();
    if (translations[lower]) return translations[lower];
    // Check for partial matches (e.g., "brudgommens far" in longer text)
    for (const [key, value] of Object.entries(translations)) {
      if (lower.includes(key)) return value;
    }
    return role; // Return original if no translation found
  }

  // --- Helper: Collapse whitespace and trim ---
  function cleanText(s) {
    return (s || '').replace(/\s+/g, ' ').trim();
  }

  // --- Helper: Clean a field value; DA shows '-' for empty fields ---
  function cleanValue(s) {
    const v = cleanText(s);
    return v === '-' ? '' : v;
  }

  // --- Helper: Read labeled fields from a DA page region ---
  // DA renders every field as a pair of sibling elements:
  //   <div>Label:</div><div class="ssp-semibold">Value</div>
  // This reads the DOM structure directly, so it works when sections are
  // collapsed and isn't confused by labels that contain other labels
  // (e.g. "Given name" vs "Name", "Birth year" vs "Year").
  // `skip` is an optional selector; values inside matching elements are ignored.
  function readFields(root, skip) {
    const fields = [];
    if (!root) return fields;
    for (const valueEl of root.querySelectorAll('.ssp-semibold')) {
      if (skip && valueEl.closest(skip)) continue;
      const labelEl = valueEl.previousElementSibling;
      if (!labelEl) continue;
      const label = cleanText(labelEl.textContent);
      if (!label.endsWith(':')) continue;
      fields.push({ label: label.slice(0, -1).trim(), value: cleanValue(valueEl.textContent) });
    }
    return fields;
  }

  // --- Helper: Turn a field list into a lowercase-label → value map (first wins) ---
  function fieldMap(fields) {
    const map = {};
    for (const f of fields) {
      const key = f.label.toLowerCase();
      if (!(key in map)) map[key] = f.value;
    }
    return map;
  }

  // --- Helper: Get the permanent ID from a person link's href ---
  function idFromLink(link) {
    const href = link ? link.getAttribute('href') : '';
    return href ? href.split('/').pop() : '';
  }

  // Roles to include in output (family members only, not witnesses/godparents).
  // The person whose page is being viewed is always included, whatever their role.
  const familyRoles = new Set([
    'barn', 'far', 'fader', 'mor', 'moder',
    'brudgom', 'brur', 'brud',
    'brudgommens far', 'bruras far', 'brudgommens mor', 'bruras mor',
    'avdøde', 'avdød', 'konfirmant'
  ]);

  // --- Helper: Extract all people from church record pages ---
  // The persons section (#collapse-section-0) can be displayed as either
  // a TABLE or a LIST (user toggles via button). Detect which and parse accordingly.
  // Each person is flagged `current` when it is the person whose page is open.
  function extractChurchPeople(permanentId) {
    const people = [];
    const section = document.querySelector("#collapse-section-0");
    if (!section) return people;

    const hasTdCells = section.querySelector("td") !== null;

    if (hasTdCells) {
      // --- TABLE FORMAT ---
      // Columns: Serial no(0), Role(1), Name(2), Position(3), Birth year(4), Birth place(5), Residence(6)
      for (const row of section.querySelectorAll("tr")) {
        const cells = row.querySelectorAll("td");
        if (cells.length < 3) continue;

        const role = cleanValue(cells[1]?.textContent).toLowerCase();
        const personId = idFromLink(row.querySelector("a[href]"));
        const current = personId !== '' && personId === permanentId;
        if (!familyRoles.has(role) && !current) continue;

        people.push({
          id: personId, name: cleanValue(cells[2]?.textContent), role: role,
          roleEnglish: translateRole(role),
          position: cleanValue(cells[3]?.textContent),
          birthYear: cleanValue(cells[4]?.textContent),
          birthPlace: cleanValue(cells[5]?.textContent),
          residence: cleanValue(cells[6]?.textContent),
          current: current, primary: false
        });
      }
    } else {
      // --- LIST FORMAT ---
      // One .data-item per person: <h4><a href=".../pdXXX">Serial no. N</a></h4>
      // followed by labeled fields. The open person's item has class "current".
      // Probate items instead put the name in the heading: <h4><a><span>Name</span> Lars Halvorsen</a></h4>
      for (const item of section.querySelectorAll(".data-item")) {
        const link = item.querySelector("h4 a[href]");
        const personId = idFromLink(link);
        const f = fieldMap(readFields(item));
        if (!f['name'] && link) {
          const label = link.querySelector(".de-emphasized");
          if (label && /^name$/i.test(cleanText(label.textContent))) {
            const nameEl = link.cloneNode(true);
            nameEl.querySelector(".de-emphasized").remove();
            f['name'] = cleanValue(nameEl.textContent);
          }
        }
        const role = (f['role'] || '').toLowerCase();
        const current = item.classList.contains('current') ||
                        (personId !== '' && personId === permanentId);
        if (!familyRoles.has(role) && !current) continue;

        people.push({
          id: personId, name: f['name'] || '', role: role,
          roleEnglish: translateRole(role),
          position: f['position'] || '',
          birthYear: f['birth year'] || f['year of birth'] || '',
          birthPlace: f['birth place'] || '',
          residence: f['residence'] || '',
          current: current, primary: false
        });
      }
    }
    return people;
  }

  // --- Helper: Extract record details from #collapse-section-1 ---
  // Church records have event-specific details. Returns a lowercase-label map
  // of non-empty fields, e.g. 'page', 'year', 'baptism date', 'parish/church',
  // 'marriage date', 'death date', 'burial date', 'introduction', 'remarks'.
  // Emigrant protocols keep their page and line under "More information"
  // (#collapse-more-info), read with `more`.
  function extractRecordDetails(more) {
    const map = fieldMap(readFields(document.querySelector("#collapse-section-1")));
    if (more) Object.assign(map, fieldMap(readFields(document.querySelector("#collapse-more-info"))));
    const details = {};
    for (const [key, value] of Object.entries(map)) {
      if (value) details[key] = value;
    }
    return details;
  }

  // --- Helper: Extract primary person details from always-visible section ---
  // The open person's own fields live in div.left-view-column but NOT inside
  // the collapsible sections, the header, or the persons list.
  // Returns { isPrimary: bool, fields: [{label, value}, ...] } with all non-empty fields.
  // isPrimary is true when the open person is Serial no. 1 of the record.
  function extractPrimaryPersonDetails() {
    const result = { isPrimary: false, fields: [] };
    const leftCol = document.querySelector("div.left-view-column");
    if (!leftCol) return result;

    const skip = "[id^='collapse'], div.parent-post, .data-item";
    for (const field of readFields(leftCol, skip)) {
      if (!field.value) continue;
      // Check Serial no. for primary verification but don't include in output
      if (/^serial no\.?$/i.test(field.label)) {
        result.isPrimary = (field.value === '1');
        continue;
      }
      result.fields.push(field);
    }
    return result;
  }

  // --- Census codes (HISTFORM standard), by field ---
  // From DA's key, https://www.digitalarkivet.no/en/content/abbreviations-census.
  // The same letter means different things in different fields ("b" is a visitor
  // as family position but resident as residential status), so codes are per field.
  const FIELD_CODES = {
    'family position': {
      'hf': 'Man of the House', 'hm': 'Woman of the House', 'hp': 'Head of Household',
      'hu': 'Wife', 's': 'Son', 'd': 'Daughter', 'tj': 'Servant',
      'fl': 'Lodger', 'el': 'Single Lodger', 'l': 'Lodger', 'b': 'Visitor'
    },
    'residential status': { 'b': 'Resident', 'mt': 'Temporarily Resident', 'f': 'Absent' },
    // Codes, and the words some censuses write out (1870: "Ugift", "Enke")
    'marital status': {
      'ug': 'Unmarried', 'g': 'Married', 'e': 'Widowed', 's': 'Separated', 'f': 'Divorced',
      'ugift': 'Unmarried', 'ugivt': 'Unmarried', 'gift': 'Married', 'givt': 'Married',
      'enke': 'Widow', 'enkemand': 'Widower', 'enkemann': 'Widower', 'skilt': 'Divorced', 'separert': 'Separated'
    },
    'gender': { 'm': 'Male', 'k': 'Female', '!!': 'Unspecified' },
    // Church books: ekte / uekte
    'legitimate/illegitimate born': { 'e': 'Legitimate', 'u': 'Illegitimate' }
  };

  // --- Helper: Translate census family-position codes (e.g. "hp", "d, fl") ---
  // Codes are matched exactly (they're too short for substring matching);
  // free text such as "Husmoderens Tante" is kept as-is.
  function translateCensusPosition(position) {
    if (!position) return 'Resident';
    const codes = FIELD_CODES['family position'];
    return position.split(',').map(function(c) {
      const code = c.trim();
      // A code, or the position written out (1801: "Hans Kone", "Deres Søn")
      return codes[code.toLowerCase()] || expandAbbreviations(code, positionWords().relatives);
    }).join(', ');
  }

  // --- Helper: English for a field's coded value, e.g. Gender "m" → "Male" ---
  function translateFieldValue(label, value) {
    const key = label.toLowerCase();
    if (!value) return value;
    if (key === 'role') return translateRole(value);
    if (key === 'family position') return translateCensusPosition(value);
    if (key === 'position' || key === 'occupation') return expandAbbreviations(value);
    if (/place|residence|destination|migrating/.test(key)) return placeWithTown(value);
    // Ages in years/months/weeks/days (år, måneder, uker, dager): "57 a", "3 m 2 u", "27 A."
    if (key === 'age' && /^(\d+\s*[amud]\b\.?\s*)+$/i.test(value)) {
      const units = { 'a': 'year', 'm': 'month', 'u': 'week', 'd': 'day' };
      return value.replace(/(\d+)\s*([amud])\b\.?\s*/gi, function(_, n, u) {
        return n + ' ' + units[u.toLowerCase()] + (n === '1' ? '' : 's') + ' ';
      }).trim();
    }
    const codes = FIELD_CODES[key];
    return (codes && codes[value.toLowerCase()]) || value;
  }

  // --- Helper: Extract all people from census record pages ---
  // Census records use #collapse-persons with one .data-item per resident:
  //   <h4><a href=".../pfXXX"><span class="de-emphasized">001</span> Name</a></h4>
  // followed by labeled fields (Age/born, Place of birth, Family position, Occupation).
  function extractCensusPeople(permanentId) {
    const people = [];
    const section = document.querySelector("#collapse-persons");
    if (!section) return people;

    // DA shows the residents as cards (an h4 link, then label/value fields) or, as
    // its table view, as rows under column headings (H.no., Age/born, ...)
    for (const item of section.querySelectorAll(".data-item")) {
      const isRow = item.tagName === 'TR';
      const link = item.querySelector(isRow ? "td a[href]" : "h4 a[href]");
      const personId = idFromLink(link);
      if (!personId || !personId.startsWith('p')) continue;

      // Name without the leading person number
      const nameEl = link.cloneNode(true);
      nameEl.querySelectorAll(".de-emphasized").forEach(function(el) { el.remove(); });

      const f = isRow ? rowFields(item) : fieldMap(readFields(item));
      const familyPosition = f['family position'] || '';
      people.push({
        id: personId,
        name: cleanText(nameEl.textContent),
        role: familyPosition,
        roleEnglish: translateCensusPosition(familyPosition),
        position: f['occupation'] || '',
        birthYear: f['age/born'] || '',
        birthPlace: f['place of birth'] || '',
        residence: '',
        // "000" is DA's empty household number (1891: the head has "1", the rest "000")
        householdNo: /^0+$/.test(f['h.no.'] || '') ? '' : f['h.no.'] || '',
        current: item.classList.contains('current') || personId === permanentId,
        primary: false
      });
    }
    return people;
  }

  // --- Helper: A table row's cells as a lowercase-heading → value map ---
  // (fieldMap()'s shape), the headings from the th cells. On the open page DA's
  // floatThead script moves the heading texts into a copy of the table (for the
  // sticky header) and leaves the table's own th cells empty, so then the copy's
  // are used; a fetched page has them in place.
  function rowFields(row) {
    function headings(table) {
      return Array.from(table.querySelectorAll('th')).map(function(th) {
        return cleanText(th.textContent).replace(/:$/, '').toLowerCase();
      });
    }
    const table = row.closest('table');
    let heads = table ? headings(table) : [];
    if (!heads.some(Boolean)) {
      const section = row.closest('#collapse-persons') || document;
      for (const other of section.querySelectorAll('table')) {
        const h = headings(other);
        if (h.some(Boolean)) { heads = h; break; }
      }
    }
    const map = {};
    Array.from(row.cells).forEach(function(cell, i) {
      if (heads[i] && !(heads[i] in map)) map[heads[i]] = cleanValue(cell.textContent);
    });
    return map;
  }

  // --- Helper: A census residence's residents as households ---
  // DA lists everyone at the residence, which may hold several households (a family,
  // lodgers, the old parents, ...). In most censuses each household starts at a
  // resident with "H.no." set (usually, but not always, the "hp"; lodger households
  // have "1" too). In 1801 and 1865 every resident has one (01, 01, 02, ...), and a
  // household starts where it changes. When no resident has an H.no., each "hp"
  // starts one, and when only some have one, each head too. A household's first resident with no family position (1865 leaves
  // the head's empty) is its head.
  function censusHouseholds(people) {
    const hasHouseholdNo = people.some(function(p) { return p.householdNo; });
    const allHaveNo = people.every(function(p) { return p.householdNo; });
    let lastNo = '';
    // a head by the family position: the code hp, 1891's "Familiens overhode"
    const isHead = function(p) { return /^(hp\b|familiens overhode)/i.test(p.role || ''); };
    const startsHousehold = function(p) {
      if (!hasHouseholdNo) return isHead(p);
      // a town census of 1891 numbers only the residence's first household ("1", the
      // rest "000"): each head starts one too
      const starts = allHaveNo ? p.householdNo !== lastNo : !!p.householdNo || isHead(p);
      lastNo = p.householdNo;
      return starts;
    };
    const households = [];
    for (const p of people) {
      if (startsHousehold(p) || !households.length) households.push([]);
      households[households.length - 1].push(p);
    }
    for (const household of households) {
      const head = household[0];
      if (hasHouseholdNo && !head.role) head.roleEnglish = 'Head of Household';
    }
    return households;
  }

  // The open person's household, or all residents if the open person isn't among them
  function censusHousehold(households) {
    const own = households.find(function(h) { return h.some(function(p) { return p.current; }); });
    return own || [].concat.apply([], households);
  }

  // --- Helper: Extract source information ---
  // Primary source is the right-hand ".infobox" ("Source information:"), which has
  // the source title plus County / Municipality (1947) / Parish/Church fields.
  // Falls back to the page title, whose last segment before
  // " - The Digital Archive" is the source title for both church and census pages:
  //   "Name - Church book from X parish 1828-1841 (0301M4) - The Digital Archive"
  //   "001 Name - farm - district - ... - 1891 census for 0529 Vestre Toten - The Digital Archive"
  function extractSourceInfo() {
    const info = { sourceTitle: '', county: '', municipality: '', parish: '', startYear: '', sourceUrl: '' };

    const infobox = document.querySelector(".right-view-column .infobox");
    if (infobox) {
      info.sourceTitle = cleanValue(infobox.querySelector(":scope > p.ssp-semibold")?.textContent);
      const f = fieldMap(readFields(infobox));
      // "Hele Norge", a source of all Norway (the Danish chancery's registers), is no county
      info.county = /^hele norge$/i.test(f['county'] || '') ? '' : f['county'] || '';
      const muniKey = Object.keys(f).find(function(k) { return k.startsWith('municipality'); });
      info.municipality = muniKey ? f[muniKey] : '';
      info.parish = f['parish/church'] || f['parish'] || '';
      info.startYear = f['start year'] || '';
      // The source's own page ("Go to complete source information"), which names the
      // book: a ministerialbok or a klokkerbok of the parish (da_verify.js readSourcePage())
      const link = infobox.querySelector('#source-link');
      const href = link ? link.getAttribute('href') || '' : '';
      if (/^https:\/\/www\.digitalarkivet\.no\/.*\/source\/\d+$/.test(href)) info.sourceUrl = href;
    }

    if (!info.sourceTitle) {
      const parts = document.title.split(' - ').map(cleanText);
      if (parts.length && /^the digital archive$/i.test(parts[parts.length - 1])) parts.pop();
      if (parts.length >= 2) info.sourceTitle = parts[parts.length - 1];
    }

    // Jurisdiction named in the source title:
    //   "Church book from Folda parish 1836-1856 (1845P)"            → "Folda Parish"
    //   "Parish register (official) for Halden parish 1845-1856"     → "Halden Parish"
    //   "Probate register for Ytre Sogn judicial district 1698-1853" → "Ytre Sogn Judicial District"
    //   "1891 census for 0529 Vestre Toten"                          → "Vestre Toten"
    const t = info.sourceTitle;
    let m;
    if ((m = t.match(/\b(?:from|for) (.+?) parish\b/i))) info.jurisdiction = m[1] + ' Parish';
    else if ((m = t.match(/\bfor (.+?) judicial district\b/i))) info.jurisdiction = m[1] + ' Judicial District';
    else if ((m = t.match(/\bcensus for (?:\d{3,4} )?(.+)$/i))) info.jurisdiction = m[1];
    else info.jurisdiction = '';

    return info;
  }

  // --- Helper: Extract links to the scanned original image(s) ---
  // DA's "Scanned" toolbar button: <a id="scannedImageLink" href="https://goto.digitalarkivet.no/kb..."
  // data-scans='["kb..."]'>. Image IDs are permanent (kb = church book, ft = census).
  // The button is disabled (href="#", data-scans="[]") when the record has no scan.
  function extractScans() {
    const link = document.querySelector("#scannedImageLink");
    const href = link ? link.getAttribute("href") || '' : '';
    if (!/^https?:\/\//.test(href)) return [];
    let ids = [];
    try { ids = JSON.parse(link.getAttribute("data-scans") || '[]'); } catch (e) { ids = []; }
    if (!Array.isArray(ids) || ids.length === 0) ids = [href.split('/').pop()];
    const base = href.substring(0, href.lastIndexOf('/') + 1);
    return ids.map(function(id) { return { id: id, url: base + id }; });
  }

  // --- Helper: The person(s) a record is about, whichever person's page is open ---
  // Returns { event, persons } — the child of a baptism, the couple of a marriage, the
  // deceased of a burial, the confirmand of a confirmation, the head of a census
  // household (people is already that household, see censusHousehold()) — or null
  // for other records (probate, ...), whose entry is the open person's own.
  function recordPrincipal(type, people) {
    const withRole = function(roles) {
      return people.find(function(p) { return roles.includes(p.role) && p.name; });
    };
    let event = '', persons = [];
    if (type === 'birth_baptism') {
      event = 'baptism'; persons = [withRole(['barn'])];
    } else if (type === 'marriage') {
      event = 'marriage'; persons = [withRole(['brudgom']), withRole(['brur', 'brud'])];
    } else if (type === 'death_burial') {
      event = 'burial'; persons = [withRole(['avdøde', 'avdød'])];
    } else if (type === 'confirmation') {
      event = 'confirmation'; persons = [withRole(['konfirmant'])];
    } else if (type === 'census') {
      event = 'household'; persons = [people.find(function(p) { return p.name; })];
    } else if (type === 'emigration' || type === 'out_migration' || type === 'in_migration') {
      // Each emigrant and each person moving has an entry of their own
      event = { emigration: 'emigration', out_migration: 'out-migration', in_migration: 'in-migration' }[type];
      persons = [people.find(function(p) { return p.current && p.name; })];
    }
    persons = persons.filter(Boolean);
    return persons.length ? { event: event, persons: persons } : null;
  }

  // --- Helper: Name(s) of the record's principal, e.g. "Peder Andersen and Johanne Andreasd." ---
  function principalNames(principal) {
    return principal.persons.map(function(p) { return stripNameVariants(p.name); }).join(' and ');
  }

  // --- Helper: a child without a name in the source ---
  // DA writes "!!" alone for what the source doesn't give; a baptized or buried child
  // without a name (an unbaptized child's burial; "!! Halvorsd.*", the starred patronymic
  // the transcriber's, not the book's) is
  // "child of Halvor Larsen" ("son"/"daughter" by the child's own gender field), '' when
  // it has a name or no parent is named
  function childsParent(people) {
    return people.find(function(p) { return ['far', 'fader'].includes(p.role) && p.name; }) ||
           people.find(function(p) { return ['mor', 'moder'].includes(p.role) && p.name; });
  }
  function childRelation(gender) {
    gender = (gender || '').toLowerCase();
    return gender === 'm' ? 'son' : (gender === 'k' || gender === 'f') ? 'daughter' : 'child';
  }
  function unnamedChild(principal, people, gender) {
    if (!principal || !['baptism', 'burial'].includes(principal.event) || principal.persons.length !== 1) return '';
    const child = principal.persons[0];
    if (!/^!!(\s|$)/.test(String(child.name || '').trim())) return '';
    const parent = childsParent(people);
    return parent ? childRelation(child.current ? gender : '') + ' of ' + stripNameVariants(parent.name) : '';
  }

  // --- Helper: Describe the record entry by its principal person(s) ---
  // e.g. "baptism of Peder Martin", "marriage of Peder Andersen and Johanne Andreasd.",
  // "Andreas Olsen household". Falls back to "entry for <open person>" for other record types.
  function describeEntry(type, people, pageName, gender) {
    const principal = recordPrincipal(type, people);
    if (principal && principal.event === 'household') return principalNames(principal) + ' household';
    const unnamed = unnamedChild(principal, people, gender);
    if (unnamed) return principal.event + ' of a ' + unnamed;  // "burial of a child of Halvor Larsen"
    if (principal) return principal.event + ' of ' + principalNames(principal);
    pageName = stripNameVariants(pageName);
    return pageName ? 'entry for ' + pageName : '';
  }

  // --- Helper: Build a citation in Evidence Explained style (see citation.md) ---
  // Layers: original record (place, source, locator, entry) → repository
  // (National Archives of Norway, Digitalarkivet) + Permanent ID link + access date
  // → scanned original image(s). Place runs from most general to most specific.
  // FamilySearch citations are plain text, so titles are quoted rather than italicized.
  // The Permanent ID and each scanned image get a line of their own, to be read at a glance.
  //   Church: Norway, Oslo, Garnisonsmenigheten Parish, Garnisonskirken, "Church book from
  //           Garnisonsmenigheten parish 1828-1841 (0301M4)," Births and baptisms, p. 55, entry 6,
  //           baptism of Peder Martin, 3 January 1836; database, National Archives of Norway, Digitalarkivet;
  //           Permanent ID: pd99000000000001 (https://www.digitalarkivet.no/en/pd99000000000001 : accessed 2 November 2026);
  //           Scanned image: kb99000000000002 (https://goto.digitalarkivet.no/kb99000000000002).
  //   Census: Norway, Oppland, Vestre Toten, "1891 census for 0529 Vestre Toten," census district
  //           01 Fjellsmarkas skolekrets, rural residence 009 Hager af Drager,
  //           Andreas Olsen household; database, ...
  // A page as Evidence Explained writes it: "p. 24", and two pages "pp. 260–261"
  // (DA gives an entry across a spread as "260, 261"; a comma would read as another
  // part of the citation), or "pp. 12 and 15"; anything else as DA writes it.
  function citePage(page) {
    const text = String(page).trim();
    const two = text.match(/^(\d+)([a-z]?)\s*(?:,|-|–|\/|&|and|og)\s*(\d+)([a-z]?)$/i);
    if (!two) return 'p. ' + text;
    const [, a, aa, b, bb] = two;
    const range = !aa && !bb && Number(b) === Number(a) + 1;
    return 'pp. ' + a + aa + (range || /[-–]/.test(text) ? '–' : ' and ') + b + bb;
  }

  function buildCitation(c) {
    const parts = [];
    const details = c.recordDetails || {};
    const isCensus = c.recordTypeInfo.type === 'census';

    // Place, general → specific (skipping repeats, e.g. county "Oslo" and church "Oslo")
    const place = [];
    for (const p of ['Norway', c.sourceInfo.county, c.sourceInfo.jurisdiction,
                     details['parish/church'] || c.sourceInfo.parish]) {
      if (p && !place.includes(p)) place.push(p);
    }
    parts.push(place.join(', '));

    if (c.sourceInfo.sourceTitle) parts.push('"' + c.sourceInfo.sourceTitle + '"');
    // Record section (e.g. "Births and baptisms"), unless the source title already says it
    if (c.recordType && !c.sourceInfo.sourceTitle.toLowerCase().includes(c.recordType.toLowerCase())) {
      parts.push(c.recordType);
    }
    parts.push.apply(parts, c.censusLocation);
    if (details['protocol reference']) parts.push('protocol ' + details['protocol reference']);
    if (details['page'] || details['page number']) parts.push(citePage(details['page'] || details['page number']));
    if (details['line number']) parts.push('line ' + details['line number']);
    if (details['serial no.']) parts.push('entry ' + details['serial no.']);
    parts.push(describeEntry(c.recordTypeInfo.type, c.people, c.pageName, c.gender));
    if (c.date && !isCensus) parts.push(c.date);  // census year is already in the title

    // Evidence Explained puts the comma inside the closing quote: "Title," next
    let citation = parts.filter(Boolean).join(', ').replace('", ', '," ');
    citation += '; database, National Archives of Norway, Digitalarkivet;\n' +
                (c.permanentId ? 'Permanent ID: ' + c.permanentId + ' ' : '') +
                '(' + c.permalink + ' : accessed ' + c.accessDate + ')';
    for (const scan of c.scans) {
      citation += ';\nScanned image: ' + scan.id + ' (' + scan.url + ')';
    }
    return citation + '.';
  }

  // Record detail fields already used in the citation (left out of the notes).
  // Partial event dates like "Baptism date: 01-03" are covered by the full date in the citation.
  const citedDetailKeys = new Set(['page', 'page number', 'line number', 'serial no.', 'year', 'parish/church', 'protocol reference']);

  // --- Helper: Build enriched notes with people and details not in the citation ---
  // Notes contain: permanent ID, the open person's own fields, remaining record
  // details (introduction, banns, remarks, ...), and the persons section.
  // DA puts everything after the first given name in "Last name" ("Hans" +
  // "Sørensen Lindemann"); the tradition is that only the last word is the
  // surname ("Hans Sørensen" + "Lindemann"). A word telling parts of a farm
  // apart stays with it ("Nedre Lunde"). Returns {index: value} for the
  // two fields, or null when nothing moves.
  function noteNames(fields) {
    const find = function(re) { return fields.findIndex(function(f) { return re.test(f.label); }); };
    const gi = find(/^given names?$/i), li = find(/^(last name|surname)$/i);
    if (gi < 0 || li < 0) return null;
    const words = fields[li].value.trim().split(/\s+/);
    let keep = 1;
    if (words.length > 2 && /^(nedre|øvre|ovre|søndre|nordre|vestre|østre|store|lille|indre|ytre|mellom|mellem)$/i.test(words[words.length - 2])) keep = 2;
    if (words.length <= keep) return null;
    const out = {};
    out[gi] = [fields[gi].value.trim()].concat(words.slice(0, -keep)).filter(Boolean).join(' ');
    out[li] = words.slice(-keep).join(' ');
    return out;
  }

  // --- Helper: What DA's special signs in a text mean, one line for each used ---
  // (its key: digitalarkivet.no/en/content/abbreviations-census). The notes' own " *",
  // after the open person's name, isn't DA's: its "*" follows the value
  function signsLegend(text) {
    const signs = [
      [/\?\?/, '"??" letters illegible in the source'],
      [/!!/, '"!!" evidently wrong in the source; alone, missing from it'],
      [/\S\*/, '"*" after a value: not in the source, added by the transcriber from the persons around it'],
      [/%[^%\n]*%/, '"%...%" struck out in the source'],
      [/\S@\S/, '"@" between two readings the transcriber couldn\'t choose between'],
      [/(^|\s)E:\s/m, '"E:" the transcriber\'s note, not in the source']
    ];
    return signs.filter(function(sign) { return sign[0].test(text); }).map(function(sign) { return sign[1]; });
  }

  function buildNotes(permanentId, people, recordDetails, primaryDetails, others, recordDate, censusLines) {
    // Full dates like "1812-10-11" read as "11 October 1812"; codes and
    // abbreviations get their English (see translateFieldValue)
    const noteValue = function(label, v) {
      return /^\d{4}-\d{1,2}-\d{1,2}$/.test(v) ? formatDate(v) : translateFieldValue(label, v);
    };
    const lines = [];
    if (permanentId) lines.push('Permanent ID: ' + permanentId);
    // A census's district and residence ("Census district: 005 Nordlien")
    lines.push.apply(lines, censusLines || []);

    // Primary person details from always-visible section — all non-empty fields.
    // DA splits some dates into "Date of death: 04-12" + "Year of death: 1854";
    // those are combined into one line, "Date of death: 12 April 1854".
    // Without a year field (a baptism's "Date of birth: 04-02", "Birth year: -")
    // the year is the record's, or the year before when the day comes after the
    // record's own (born in December, baptised or buried in January).
    const recDate = (recordDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const fromRecord = function(md) {
      if (!recDate) return null;
      const p = md.split('-').map(Number);
      const after = p[0] * 100 + p[1] > Number(recDate[2]) * 100 + Number(recDate[3]);
      return formatDate((Number(recDate[1]) - (after ? 1 : 0)) + '-' + md);
    };
    if (primaryDetails && primaryDetails.fields) {
      const fields = primaryDetails.fields;
      const yearFor = {};  // event ("death", "birth") -> index of its year field
      fields.forEach(function(field, i) {
        const m = field.label.match(/^year of (.+)$/i) || field.label.match(/^(.+?) year$/i);
        if (m) yearFor[m[1].toLowerCase()] = i;
      });
      const merged = new Set();
      const names = noteNames(fields);
      // a woman by her Gender field, else her role or patronymic: her "H." is a wife's
      const own = fieldMap(fields);
      const woman = /^[kf]$/i.test(own.gender || '') || (!own.gender &&
        womanInRecord({ role: own.role || '', name: [own['given name'] || own['first name'], own['last name']].join(' ') }));
      const values = fields.map(function(field, i) {
        if (names && i in names) return names[i];
        const m = field.label.match(/^date of (.+)$/i);
        const yearIdx = m ? yearFor[m[1].toLowerCase()] : undefined;
        const year = yearIdx !== undefined && fields[yearIdx].value.match(/^\d{4}$/);
        if (year && /^\d{1,2}-\d{1,2}$/.test(field.value)) {
          merged.add(yearIdx);
          return formatDate(year[0] + '-' + field.value);
        }
        // Only the event the record is about: a burial's date of birth is decades earlier
        const near = { pd: /^birth$/i, pg: /^death$/i }[(permanentId || '').slice(0, 2)];
        if (m && near && near.test(m[1]) && /^\d{1,2}-\d{1,2}$/.test(field.value)) {
          const full = fromRecord(field.value);
          if (full) return full;
        }
        if (/^(position|occupation)$/i.test(field.label)) return positionInEnglish(field.value, woman);
        return noteValue(field.label, field.value);
      });
      fields.forEach(function(field, i) {
        if (!merged.has(i)) lines.push(field.label + ': ' + values[i]);
      });
      // A baptism dated before the birth it gives: a slip of one of the two years, the
      // clerk's or a transcriber's, said here since the title and citation keep DA's date
      const birthIdx = fields.findIndex(function(field) { return /^date of birth$/i.test(field.label); });
      if ((permanentId || '').slice(0, 2) === 'pd' && recDate && merged.has(yearFor.birth) && birthIdx >= 0) {
        const md = fields[birthIdx].value.split('-').map(Number);
        const born = Number(fields[yearFor.birth].value) * 10000 + md[0] * 100 + md[1];
        if (born > Number(recDate[1] + recDate[2] + recDate[3])) {
          lines.push('Remark: the baptism, ' + formatDate(recordDate) + ', is dated before the birth, ' + values[birthIdx]
            + ': one of the two years is wrong in the source or its transcription.');
        }
      }
    }

    // Remaining record details, in page order
    for (const [key, value] of Object.entries(recordDetails || {})) {
      if (citedDetailKeys.has(key) || / date$/.test(key) || /^date\b/.test(key)) continue;
      lines.push(key.charAt(0).toUpperCase() + key.slice(1) + ': ' + noteValue(key, value));
    }

    // People section — family members with full details
    if (people.length > 0) {
      if (lines.length > 0) lines.push('');
      lines.push('--- Persons ---');
      people.forEach(function(person) { lines.push(personLine(person)); });
    }
    // A census residence's other households, each under its number
    (others || []).forEach(function(household) {
      if (!household.length) return;
      const no = household[0].householdNo;
      lines.push('');
      lines.push('--- Also at the residence' + (no ? ', household no. ' + no : '') + ' ---');
      household.forEach(function(person) { lines.push(personLine(person)); });
    });

    // What DA's signs in the lines above mean, those used
    const legend = signsLegend(lines.join('\n'));
    if (legend.length) lines.push('', '--- Signs in DigitalArkivet\'s transcription ---', ...legend);

    return lines.join('\n');

    // "Role: Name (position, b. 1841 or age 35, birthplace, res. ...)"
    function personLine(person) {
      const role = person.roleEnglish || person.role || 'Unknown';
      // DA's signs for what the source lacks (report #10): "!!" alone a name it doesn't
      // give, after a word one evidently wrong; "??" letters illegible
      const name = String(person.name || '').replace(/(^|\s)!!(?=\s|$)/g, '$1!! [no name in the source]')
        .replace(/(\S+!!)(?=\s|$)/g, '$1 [evidently wrong in the source]')
        .replace(/(\S*\?\?\S*)/g, '$1 [illegible]');
      let line = role + ': ' + name + (person.primary ? ' *' : '');
      const details = [];
      if (person.position) details.push(positionInEnglish(person.position, womanInRecord(person)));
      // Censuses give a birth year or an age ("35", "3 m"), 1910 a full date, church books a year
      const born = fullBirthDate(person.birthYear);
      if (born) {
        details.push('b. ' + formatDate(born.year + '-' + born.month + '-' + born.day));
      } else if (person.birthYear) {
        details.push(/^\d{4}/.test(person.birthYear) ? 'b. ' + person.birthYear
          : 'age ' + translateFieldValue('Age', person.birthYear));
      }
      if (person.birthPlace) details.push(placeWithTown(person.birthPlace));
      if (person.residence) details.push('res. ' + placeWithTown(person.residence));
      if (details.length > 0) line += ' (' + details.join(', ') + ')';
      return line;
    }
  }

  // --- Main extraction logic (wrapped in try/catch) ---
  try {
    // Extract and validate permanent ID
    const rawPermanentId = document.querySelector("#permanentId")?.textContent;
    const idValidation = validatePermanentId(rawPermanentId);
    const permanentId = idValidation.id;
    const recordTypeInfo = parseRecordType(permanentId);

    const isCensus = recordTypeInfo.type === 'census';

    // Extract source information for citation
    const sourceInfo = extractSourceInfo();

    // Extract record type and date from parent-post header (church records),
    // e.g. "Births and baptisms: 1836-01-03".
    // Census pages also have a parent-post, but it holds the census district and
    // residence ("Census district: 01 ..."), not a date — so skip it for census.
    let recordType = '';
    let recordDate = '';
    const parentPost = isCensus ? null : cleanText(document.querySelector("div.parent-post > h4")?.textContent) || null;
    if (parentPost && parentPost.includes(':')) {
      const colonIdx = parentPost.indexOf(':');
      recordType = parentPost.substring(0, colonIdx).trim();
      recordDate = parentPost.substring(colonIdx + 1).trim();
    } else if (parentPost) {
      recordType = parentPost.trim();
    }
    // A header naming the record this one belongs to, by its permanent ID ("Type of
    // letter: oc99000000000375", a royal resolution's letter, linked) gives neither a
    // type nor a date: the type is what it names ("Letter"), the date the record's own
    // Date field ("Date: 1715")
    if (/^[a-z]{2}\d{14,}$/i.test(recordDate)) {
      const named = recordType.match(/^type of (.+)$/i);
      recordType = named ? named[1].charAt(0).toUpperCase() + named[1].slice(1) : '';
      recordDate = '';
      const own = fieldMap(readFields(document.querySelector('#collapse-section-1'))).date || '';
      if (/^\d{4}(?!\d)/.test(own)) recordDate = own;
    }
    // Emigrant protocols' header holds group, date and ship: "00115/1882-09-16/Kong Ring"
    if (recordDate && !/^\d{4}(?!\d)/.test(recordDate)) {
      const dated = recordDate.match(/(?:^|[^\d])(\d{4}(?:-\d{2}){0,2})(?![\d])/);
      if (dated) recordDate = dated[1];
    }
    // A date DA wrote wrong ("1803-2702", the day and month run together) is only its
    // year; a range of years ("1740-1743", "1740-43") and a partial date ("1846-08") stay
    const parts = recordDate.match(/^(\d{4})-(\d+)(?:-(\d+))?$/);
    if (parts) {
      const [, year, second, day] = parts;
      const range = !day && (second.length === 4 ? Number(second) >= Number(year) && Number(second) <= Number(year) + 150
        : second.length === 2 && Number(second) > 12 && Number(second) >= Number(year.slice(2)));
      const valid = second.length <= 2 && Number(second) >= 1 && Number(second) <= 12 && (!day || (day.length <= 2 && Number(day) >= 1 && Number(day) <= 31));
      if (!range && !valid) recordDate = year;
    }

    // Census: date is the census year ("1891 census for ..." / Start year), and the
    // parent-post headings give the location, e.g. ["census district 01 Fjellsmarkas
    // skolekrets", "rural residence 009 Hager af Drager"]
    const censusLocation = [];
    const censusLines = [];  // as DA writes them, for the notes
    const census = { district: '', residence: '' };  // names without their numbers
    if (isCensus) {
      const yearMatch = sourceInfo.sourceTitle.match(/\b(\d{4})\b/);
      recordDate = sourceInfo.startYear || (yearMatch ? yearMatch[1] : '');
      for (const h4 of document.querySelectorAll("div.parent-post > h4")) {
        const text = cleanText(h4.textContent);
        const colonIdx = text.indexOf(':');
        if (colonIdx > 0) {
          const label = text.substring(0, colonIdx).trim();
          const value = text.substring(colonIdx + 1).trim();
          censusLocation.push(label.toLowerCase() + ' ' + value);
          censusLines.push(label + ': ' + value);
          // The name after the number ("005 Nordlien"); none in "001*" or "082 B"
          const rest = value.replace(/^\d+\S*\s*/, '');
          const name = rest.length >= 2 ? rest : '';
          if (/district/i.test(label)) census.district = name;
          else if (/residence/i.test(label)) census.residence = name;
        }
      }
    }

    // For records without a parent-post header, derive type from recordTypeInfo
    if (!recordType && recordTypeInfo.type !== 'unknown') {
      const typeLabels = {
        'birth_baptism': 'Births and baptisms',
        'census': 'Census',
        'death_burial': 'Deaths and burials',
        'marriage': 'Marriages',
        'confirmation': 'Confirmations',
        'emigration': 'Emigration',
        'out_migration': 'Out-migration',
        'in_migration': 'In-migration',
        'probate': 'Probate',
        'tax': 'Tax records',
        'school': 'School records',
        'landed_property': 'Landed property',
        'fire_insurance': 'Fire insurance',
        'other': 'Other records'
      };
      recordType = typeLabels[recordTypeInfo.type] || recordTypeInfo.type;
    }

    const date = formatDate(recordDate);
    // Permanent link (as shown in DA's Share box) — stable, unlike the browser URL
    const url = idValidation.valid ? 'https://www.digitalarkivet.no/en/' + permanentId : pageUrl;
    const now = new Date();
    const accessDate = formatDate(now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate());

    // Extract people from collapsible section (census: the open person's household;
    // the residence's other households, often the old parents or a married child,
    // are kept apart in `others`)
    const households = isCensus ? censusHouseholds(extractCensusPeople(permanentId)) : [];
    const people = isCensus ? censusHousehold(households) : extractChurchPeople(permanentId);
    const others = households.filter(function(h) { return h.indexOf(people[0]) < 0; });

    // Extract record details from #collapse-section-1 (church records)
    const recordDetails = extractRecordDetails(recordTypeInfo.type === 'emigration');

    // Extract primary person details from always-visible section
    const primaryDetails = extractPrimaryPersonDetails();

    const ownFields = fieldMap(primaryDetails.fields);
    const ownGiven = ownFields['first name'] || ownFields['given name'];

    // An emigrant protocol lists all its emigrants, 50 at a time ("Load more"), so
    // the open person (no. 0064) is often not among the persons shown: add them
    // from their own fields
    if (!isCensus && !people.some(function(p) { return p.current; })) {
      const ownName = [ownGiven, ownFields['surname'] || ownFields['last name']]
        .filter(Boolean).join(' ');
      if (ownName) {
        const ownRole = (ownFields['role'] || '').toLowerCase();
        people.unshift({
          id: idValidation.valid ? permanentId : '', name: ownName, role: ownRole,
          roleEnglish: ownRole ? translateRole(ownRole) : '',
          position: ownFields['position'] || ownFields['occupation'] || '',
          birthYear: ownFields['year of birth'] || ownFields['birth year'] || '',
          birthPlace: ownFields['birth place'] || ownFields['place of birth'] || '',
          residence: ownFields['residence'] || '',
          current: true, primary: false
        });
      }
    }

    // A colon closing a name's word is a point: "Larsdat:" is "Larsdat."
    people.forEach(function(p) { p.name = abbreviationPoint(p.name); });

    // Mark the person whose page is open as primary (falls back to the first person)
    const primaryPerson = people.find(function(p) { return p.current; }) || people[0];
    const primaryPersonId = primaryPerson ? primaryPerson.id : null;
    if (primaryPerson) primaryPerson.primary = true;

    // Name of the open person: from the persons list, else Given name + Last name fields
    const scans = extractScans();

    const pageName = (primaryPerson && primaryPerson.current && primaryPerson.name) ||
                     abbreviationPoint([ownFields['given name'], ownFields['last name']].filter(Boolean).join(' '));
    // Migration lists give the open person's role only in their own fields, and
    // emigrant protocols give none
    if (primaryPerson && primaryPerson.current && !primaryPerson.role) {
      if (ownFields['role']) {
        primaryPerson.role = ownFields['role'].toLowerCase();
        primaryPerson.roleEnglish = translateRole(primaryPerson.role);
      } else if (recordTypeInfo.type === 'emigration') {
        primaryPerson.roleEnglish = 'Emigrant';
      }
    }

    const citation = buildCitation({
      recordTypeInfo: recordTypeInfo, recordType: recordType, date: date,
      sourceInfo: sourceInfo, recordDetails: recordDetails, people: people,
      pageName: pageName, censusLocation: censusLocation, gender: ownFields['gender'],
      permanentId: idValidation.valid ? permanentId : '',
      permalink: url, accessDate: accessDate, scans: scans
    });

    // FS title: "<principal> - <source title> - <record type>", as FamilySearch titles
    // its own records' sources (the name first; the year is in the source's date), e.g.
    //   "John, child of John Aslaksen - Nord-Audnedal parish, ... (1028P) - Birth, 3 November 1816"
    //   "Andreas Olsen household - 0529 Vestre Toten - "Norway, Census, 1891""
    // "Church book from" / "1891 census for" are dropped to keep titles short (the
    // citation keeps the full source title); a census ends as FS's own census sources
    // do, "Norway, Census, 1801", whose year tells one household's censuses apart, and
    // the others with the record's date. The type is left off when the source title
    // already names it (probate). The SourceBox shows the source date's year in front
    // of the title. Before 1.6.0 the year came first in the title, and 1.6.0's first
    // builds had no date (linker.js formerTitles()).
    const titleTypes = {
      'birth_baptism': 'Birth', 'marriage': 'Marriage', 'death_burial': 'Burial',
      'confirmation': 'Confirmation',
      'census': 'Census', 'probate': 'Probate', 'emigration': 'Emigration',
      'out_migration': 'Out-migration', 'in_migration': 'In-migration',
      'tax': 'Tax', 'school': 'School', 'landed_property': 'Property',
      'fire_insurance': 'Fire Insurance'
    };
    // Unmapped types (e.g. migration records): singular of DA's section header
    const titleType = titleTypes[recordTypeInfo.type] || recordType.replace(/s$/, '');
    const censusYear = (sourceInfo.sourceTitle.match(/^(\d{4}) census for\s/i) || [])[1] ||
                       (recordTypeInfo.type === 'census' ? (recordDate.match(/\d{4}/) || [''])[0] : '');
    const titleSource = sourceInfo.sourceTitle
      .replace(/^church book from\s+/i, '')
      .replace(/^\d{4} census for\s+/i, '');  // the year goes at the end
    // Name the record's principal (the child of a baptism, not the father whose page
    // may be open). A child is often recorded by given name only ("John"); then the
    // parent is added — "John, child of John Aslaksen" — rather than guessing a surname.
    const principal = recordPrincipal(recordTypeInfo.type, people);
    // When the open page isn't the principal's, point to the principal's page so
    // gatherData() can extract the record from that person's perspective: a marriage
    // from the groom's, also when the bride's is open, so both give one source
    // (Not when the open person isn't among the people at all, as when a census
    // page's "Load more" couldn't be read: the principal would be another household's.)
    const principalUrl = principal && people.some(function(p) { return p.current; }) &&
                         !principal.persons[0].current &&
                         principal.persons[0].id ? new URL(pageUrl).origin + '/en/' + principal.persons[0].id : '';
    let titleName = principal ? principalNames(principal) : stripNameVariants(pageName);
    // A census household with where it lived: "Halvor Larsen household, Bakken nedre, Nordlien"
    if (principal && principal.event === 'household') {
      titleName = [titleName + ' household', census.residence, census.district].filter(Boolean).join(', ');
    }
    // A child without a name in the source ("!! Halvorsd.*": "!!" for the name, the
    // starred patronymic the transcriber's) is "child of Halvor Larsen", baptized or buried
    const unnamed = unnamedChild(principal, people, ownFields['gender']);
    if (unnamed) titleName = unnamed;
    else if (principal && principal.event === 'baptism') {
      const child = principal.persons[0];
      // A surname is known only from the child's own page (its "Last name" field, with a
      // given name: a name alone there is the given name filed as the last name, "Lars")
      const knownSurname = child.current && ownGiven && ownFields['last name'];
      const parent = childsParent(people);
      if (!knownSurname && parent) titleName += ', ' + childRelation(child.current ? ownFields['gender'] : '') + ' of ' + stripNameVariants(parent.name);
    }
    const titleParts = [titleName, titleSource];
    if (titleType && titleSource && !titleSource.toLowerCase().includes(titleType.toLowerCase())) {
      titleParts.push(censusYear ? '"Norway, Census, ' + censusYear + '"' : titleType);
    }
    // The record's date last (a census's year is there already): two records of one
    // name, parents and parish, as a child named after a brother who died, otherwise
    // have one title
    if (date && !censusYear && titleSource) titleParts[titleParts.length - 1] += ', ' + date;
    const title = titleParts.filter(Boolean).join(' - ') ||
                  document.title.replace(/\s*-\s*The Digital Archive\s*$/i, '').trim();

    // Build enriched notes with all people and details
    const notes = buildNotes(permanentId, people, recordDetails, primaryDetails, others, recordDate, censusLines);

    return {
      date: date,
      title: title,
      url: url,
      citation: citation,
      notes: notes,
      permanentId: permanentId,
      scans: scans,
      recordTypeInfo: recordTypeInfo,
      recordType: recordType,
      recordDate: recordDate,
      primaryPersonId: primaryPersonId,
      people: people,
      others: others,
      census: isCensus ? census : null,
      fields: ownFields,
      principalUrl: principalUrl,
      sourceTitle: sourceInfo.sourceTitle,
      sourceUrl: sourceInfo.sourceUrl,
      county: sourceInfo.county,
      church: recordDetails['parish/church'] || '',
      error: idValidation.valid ? null : idValidation.error
    };
  } catch (err) {
    return {
      error: 'Failed to extract data: ' + err.message,
      url: pageUrl,
      date: '', title: '', citation: '', notes: '',
      permanentId: null, recordTypeInfo: { prefix: null, type: 'unknown' },
      recordType: '', recordDate: '', primaryPersonId: null, people: [], scans: []
    };
  }
}

// Phase 3, in the open DA page: the record as extractRecord() reads it. The open
// page may be a parent's or godparent's entry in the record. Citation,
// notes and title should describe the record's principal (e.g. the baptized
// child), so fetch the principal's own page of the same record and extract
// from that instead. On any failure, keep the open page's result.
// A census page shows the residence's first 50 residents; "Load more" (a
// .load-more with a data-url) fetches the next 50 as JSON, {view: their HTML,
// nextPage: the next URL or false}. Adds them all to doc's #collapse-persons (at most
// 20 pages), so that a resident past the 50th, the open person among them, and their
// households are read too. fetchText(url) gives a URL's text. Cards go before the
// .load-more; rows (DA's table view) go into the table. A failure leaves the rest out.
// (An emigrant protocol's "Load more" lists the whole protocol, thousands of
// emigrants who aren't family, so it isn't followed.)
// Whether an address (absolute, or relative to DA) is a page on DigitalArkivet
// (www.digitalarkivet.no, the manifest's host)
function onDigitalArkivet(address) {
  try {
    const url = new URL(address, 'https://www.digitalarkivet.no/');
    return url.protocol === 'https:' && url.hostname === 'www.digitalarkivet.no';
  } catch (e) {
    return false;
  }
}

// A census's full date of birth (1910's "Age/born: 1845-04-06"; of two readings,
// DA's "1892-11-14@17", the first) as {year, month, day}; null for a year or an age
function fullBirthDate(text) {
  const m = String(text || '').trim().match(/^(1[5-9]\d\d)-(\d{1,2})-(\d{1,2})(?![\d?.])/);
  if (!m) return null;
  const month = Number(m[2]), day = Number(m[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { year: Number(m[1]), month, day } : null;
}

async function loadMoreResidents(doc, fetchText) {
  const section = doc.querySelector('#collapse-persons');
  const more = section && section.querySelector('.load-more[data-url]');
  if (!more) return;
  let url = more.getAttribute('data-url');
  for (let page = 0; url && page < 20; page++) {
    // Only DA's own pages are read (the address comes from the page)
    if (!onDigitalArkivet(url)) {
      console.warn('arkivet2fs: not loading more residents from ' + url);
      break;
    }
    let data;
    try {
      data = JSON.parse(await fetchText(url));
    } catch (err) {
      console.warn('arkivet2fs: could not load more residents from ' + url, err);
      return;
    }
    // DA's HTML, parsed in an inert document (DOMParser: no scripts run, nothing loads)
    // inside a template, which keeps table rows as rows
    const parsed = new DOMParser().parseFromString('<template>' + (data.view || '') + '</template>', 'text/html');
    const template = { content: doc.importNode(parsed.querySelector('template').content, true) };
    const rows = template.content.querySelector('tr');
    const table = rows && Array.from(section.querySelectorAll('tbody')).filter(function(body) {
      return body.querySelector('tr.data-item');
    }).pop();
    if (table) table.appendChild(template.content);
    else more.parentNode.insertBefore(template.content, more);
    url = data.nextPage || '';
  }
  more.remove();
}

// The English page of a DA address: Bokmål pages have no language prefix, Nynorsk
// /nn/, English /en/ ("https://www.digitalarkivet.no/view/255/pd..." →
// ".../en/view/255/pd...")
function englishPageUrl(href) {
  const url = new URL(href);
  if (/^\/en(\/|$)/.test(url.pathname)) return href;
  url.pathname = '/en' + (url.pathname.replace(/^\/(nn|nb|no)(?=\/|$)/, '') || '/');
  return url.href;
}

async function gatherData() {
  const fetchText = async function(url) {
    const response = await fetch(url, { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    if (!response.ok) throw new Error('Digital Arkivet answered ' + response.status + '.');
    return response.text();
  };
  // The record is read from DA's English page (the labels and roles extractRecord()
  // knows): on a Bokmål or Nynorsk page, the English page of the same address is
  // fetched; if that fails, that is the error (the Norwegian page's labels aren't read)
  let page = document;
  let pageUrl = location.href;
  const englishUrl = englishPageUrl(location.href);
  if (englishUrl !== location.href) {
    try {
      const response = await fetch(englishUrl, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Digital Arkivet answered ' + response.status + '.');
      page = new DOMParser().parseFromString(await response.text(), 'text/html');
      pageUrl = englishUrl;
    } catch (err) {
      console.warn('arkivet2fs: could not load the English page ' + englishUrl, err);
      return { error: 'Could not read the English page of this record: ' + (err && err.message || err) };
    }
    await loadMoreResidents(page, fetchText);
  }
  // Else a copy of the open page, with all of a census residence's residents (the
  // page itself stays as it is)
  if (page === document && document.querySelector('#collapse-persons .load-more[data-url]')) {
    page = document.cloneNode(true);
    await loadMoreResidents(page, fetchText);
  }
  const result = extractRecord(page, pageUrl);
  // The person whose page is open (the linker pairs the record's people from them)
  result.openPerson = result.people.find(function(p) { return p.current; }) || null;
  if (!result.error && result.principalUrl) {
    try {
      const response = await fetch(result.principalUrl, { credentials: 'same-origin' });
      if (response.ok) {
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        await loadMoreResidents(doc, fetchText);
        const principalResult = extractRecord(doc, result.principalUrl);
        if (!principalResult.error) {
          principalResult.openPerson = result.openPerson;
          return principalResult;
        }
      }
      console.warn('arkivet2fs: could not use principal page ' + result.principalUrl);
    } catch (err) {
      console.warn('arkivet2fs: could not load principal page ' + result.principalUrl, err);
    }
  }
  return result;
}
