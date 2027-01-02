import { indefinitelyRented, leasedLand, moveInStatus, purchaseTenureConditions, tenureFacts } from './purchase-tenure';

describe('indefinite tenancy disclosures', () => {
  it.each([
    'UNBEFRISTET VERMIETETE ALTBAUWOHNUNG', 'Die Wohnung ist noch unbefristet vermietet.',
    'Unbefristet zum Mietzins von 500 Euro vermietet', 'Unbefristet an eine Familie vermietet',
    'Vermietet (unbefristet)', 'Mietvertrag: unbefristet',
    'Mit unbefristetem Hauptmietvertrag', 'Ein unbefristetes Mietverhältnis besteht.',
    'Auf unbestimmte Zeit vermietet', 'Rented indefinitely', 'unbefristet',
    'ANLAGE - Unbefristet vermiete Wohnung!', 'unbefristet  zum Kat.A Mietzins vermietet',
    'Rendite - Unbefristete Vermietung!', 'unbefristete 2 Zimmer Wohnung',
    'Unbefristete 2,5 Zimmer Altbauwohnung im 18.Bezirk', '| UNBEFRISTETER ALTBAU |',
    'Paket von Unbefristete Wohnungen im 5. Bezirk!',
  ])('recognizes %s', text => expect(text).toMatch(indefinitelyRented));

  it.each([
    'Befristet vermietet bis 2030', 'Vermietet', 'Unbefristet vermietbar', 'Nicht unbefristet vermietet',
    'Kein unbefristeter Mietvertrag', 'Mietvertrag: befristet', 'Unbefristetes Baurecht',
    'Unbefristeter Mietvertrag möglich', 'Unbefristete Vermietung möglich',
    'Unbefristet vermieten', 'Keine unbefristete Wohnung', 'Altbau, unbefristet', 'sofort',
    'Der Stellplatz ist unbefristet an den Nachbarn vergeben. Die Wohnung ist bis 2028 vermietet.',
    'Der Stellplatz ist unbefristet an den Nachbarn vergeben.Die Wohnung ist bis 2028 vermietet.',
  ])('keeps %s', text => expect(text).not.toMatch(indefinitelyRented));
});

describe('land ownership disclosures', () => {
  it.each([
    'Baurechtswohnung', 'Baurechtsgrundstück', 'Vermietete 2-Zimmer-Baurechtseigentumswohnung', 'Im Baurecht bis 2099', 'Baurechtszins: € 145',
    'Haus auf Pachtgrund', 'Erbpacht', 'Superädifikat', 'Auf gepachtetem Grundstück',
    'Auf fremdem Grund', 'Das Grundstück wird nicht mitverkauft', 'Leasehold apartment',
  ])('recognizes %s', text => expect(text).toMatch(leasedLand));

  it.each([
    'Eigengrund, kein Baurecht', 'Keine Baurechtswohnung', 'Kein Pachtgrundstück',
    'Eigengrund, weder Baurecht noch Pachtgrund', 'Nicht auf Pachtgrund', 'Baurecht: nein',
    'Baurechtliche Bewilligung', 'Garten kann gepachtet werden', 'KEINE PACHT ODER BAURECHT!',
  ])('keeps %s', text => expect(text).not.toMatch(leasedLand));
});

describe('move-in status', () => {
  const now = Date.UTC(2026, 11, 27);
  const status = (ad: object) => moveInStatus(tenureFacts({ ...ad }, now));

  it.each([
    ['Hauptmietzins: € 61,99', 'Let · end date not stated'],
    ['Vermietete Anlagewohnung. Monatliche Nettomiete: € 61,99', 'Let · end date not stated'],
    ['Die Miete beträgt derzeit € 61,99 monatlich', 'Let · end date not stated'],
    ['Hauptmietzins:\n€ 61,99', 'Let · end date not stated'],
    ['Miete: € 61,99', 'Let · end date not stated'],
    ['Aufrechtes Bestandsverhältnis', 'Let · end date not stated'],
    ['Befristet auf 5 Jahre vermietet', 'Let · end date not stated'],
    ['Das Mietverhältnis wurde unbefristet abgeschlossen', 'Let without an end date'],
    ['Unbefristete Mietverträge', 'Let without an end date'],
    ['Vermietet bis zum 30. Juni 2028', 'Let until 30. Juni 2028'],
    ['Die Wohnung ist bis Ende 2028 vermietet', 'Let until Ende 2028'],
    ['Aktuell vermietet. Der Mietvertrag endet am 30.06.2028.', 'Let until 30.06.2028'],
    ['Vermietet bis 30.06.2028, danach bestandsfrei', 'Let until 30.06.2028'],
    ['Vermietet bis 30.06.2028, Übergabe am 30.06.2028', 'Let until 30.06.2028'],
    ['Vermietet bis 30.06.2028 auf Baurechtsgrund', 'Leased land · Let until 30.06.2028'],
    ['Vermietet auf Baurechtsgrund bis 2099', 'Leased land · Let · end date not stated'],
    ['Rented until December 2028', 'Let until December 2028'],
    ['Die Wohnung auf Baurechtsgrund ist derzeit vermietet, und zwar bis 30.06.2028', 'Leased land · Let until 30.06.2028'],
    ['Der Mietvertrag der Baurechtswohnung läuft noch bis 2028.', 'Leased land · Let until 2028'],
    ['Baurecht läuft noch bis 2099, vermietet bis 2028', 'Leased land · Let until 2028'],
    ['Baurecht bis 2099, vermietet bis 2028.', 'Leased land · Let until 2028'],
    ['Baurechtsgeber ist die Stadt Wien. Vermietet bis 2028.', 'Leased land · Let until 2028'],
    ['Bestandsfrei nach Ablauf des Mietvertrags 2028', 'Let until 2028'],
    ['Leerstehend', 'Advertised vacant'],
    ['Bestandsfreie Übergabe', 'Advertised vacant'],
    ['Ab sofort verfügbar', 'Advertised as available now'],
    ['Bestandsfrei ab 01.07.2027', 'Available from 01.07.2027'],
    ['Mieterfrei ab 01.07.2028', 'Available from 01.07.2028'],
    ['Ab 01.07.2028 frei', 'Available from 01.07.2028'],
    ['Fertigstellung Q3/Q4 2028', 'Planned handover · Q3–Q4 2028'],
    ['Baufertigstellung: Ende Q4 2028', 'Planned handover · Q4 2028'],
    ['Geplante Fertigstellung: 4. Quartal 2028', 'Planned handover · Q4 2028'],
    ['Fertigstellung voraussichtlich im 2. Halbjahr 2028', 'Planned handover · 2. Halbjahr 2028'],
    ['Übergabe Q4/2028', 'Planned handover · Q4 2028'],
    ['Fertigstellung ist für das IV. Quartal 2028 geplant', 'Planned handover · Q4 2028'],
    ['Fertigstellung: Dezember 2028', 'Planned handover · Dezember 2028'],
    ['Baubeginn Q1 2026, Fertigstellung Q4 2028', 'Planned handover · Q4 2028'],
    ['Eine Hauptwohnsitzmeldung ist leider nicht möglich', 'No full-time residence · Move-in status not stated'],
    ['Ein Hauptwohnsitz kann nicht begründet werden', 'No full-time residence · Move-in status not stated'],
    ['Hauptwohnsitz: nein', 'No full-time residence · Move-in status not stated'],
    ['Dauerhaftes Wohnen ist nicht gestattet', 'No full-time residence · Move-in status not stated'],
  ])('reads "%s"', (purchase_description, expected) => expect(status({ purchase_description })).toBe(expected));

  it.each([
    'Nicht mehr vermietet', 'Die Wohnung war bisher vermietet', 'Der Stellplatz ist vermietet',
    'Kein aufrechtes Mietverhältnis', 'Vermietet: nein', 'Mögliche Mieteinnahmen € 900', 'Nettomiete € 900 erzielbar',
    'Geschätzte Mieteinnahmen € 900', 'Zu erwartende Mieteinnahmen € 900', 'Kaufen statt Miete, Kaufpreis € 250.000',
    'Darf befristet vermietet werden', 'Kann unbefristet vermietet werden', 'Vermieter saniert das Haus bis 2027',
    'Die Liegenschaft steht nicht im Baurecht', 'Kein Pacht- oder Baurechtsgrund',
    'Hauptwohnsitz erforderlich, Zweitwohnsitz nicht erlaubt', 'Ganzjähriges Wohnen, Tierhaltung nicht erlaubt',
    'Nicht bestandsfrei', 'Bezugsfrei: nein', 'Fertigstellung 2020', 'Fertigstellung Q3 2026', 'U5 (Fertigstellung 2032)', 'U-Bahn-Fertigstellung 2028',
    'Nicht nur als Ferienwohnsitz geeignet', 'Kein Hauptwohnsitz erforderlich',
    'Hauptwohnsitz möglich. Haustiere sind nicht erlaubt.', 'Als Dauerwohnsitz geeignet, Haustiere nicht erlaubt',
  ])('makes no claim from "%s"', purchase_description => {
    expect(status({ purchase_description })).toBe('Move-in status not stated');
  });

  // Ads for one flat often describe the whole building. These are real sentences about its neighbours.
  const neighbours = [
    'Freie Wohnungen sowie ausgewählte vermietete Bestandsobjekte',
    'Die vermieteten Bestandsobjekte werden mit ihren bestehenden Mietverhältnissen angeboten.',
    'In der Liegenschaft sind 27 Wohnungen derzeit sofort bezugsfrei, während eine Einheit unbefristet vermietet ist.',
    'Darüber hinaus werden 10 unsanierte Einheiten sowie 5 unbefristet vermietete Objekte angeboten',
    'Einheiten: 32 * davon 14 im Erstbezug * davon 13 unbefristet vermietete Altbauwohnungen',
    'Das Angebot umfasst leerstehende, sanierungsbedürftige Wohnungen sowie unbefristet vermietete Anlagewohnungen.',
    'Zum Angebot gehören freie und vermietete Wohnungen sowie ein Geschäftslokal.',
    'Weitere vier derzeit leerstehende Einheiten folgen. Die übrigen, aktuell vermieteten Wohnungen sind auf Anfrage verfügbar.',
  ];
  const hidden = (purchase_description: string) => {
    // MongoDB applies the same patterns to the whole text for assistants and price cuts.
    const [{ $nor }] = purchaseTenureConditions(new URLSearchParams()) as { $nor: Record<string, unknown>[] }[];
    return $nor.map(rule => rule.purchase_description).some(rule => rule instanceof RegExp && rule.test(purchase_description));
  };
  it.each(neighbours)('does not take the neighbours for this home: "%s"', purchase_description => {
    expect(status({ purchase_description })).toBe('Move-in status not stated');
    expect(hidden(purchase_description)).toBe(false);
  });

  it.each(['Die Wohnung wird mit ihren bestehenden Mietverhältnissen verkauft', 'Paket aus 4 Wohnungen, davon 3 unbefristet vermietet',
    'Paket: 2 freie sowie 3 unbefristet vermietete Wohnungen'])('still hides the let homes on offer: "%s"', purchase_description => {
    expect(status({ purchase_description })).toMatch(/^Let/);
    expect(hidden(purchase_description)).toBe(true);
  });

  it('keeps the tenancy of this home next to the neighbours', () => {
    for (const text of neighbours) {
      expect(status({ purchase_description: text + ' Die Wohnung ist unbefristet vermietet.' })).toBe('Let without an end date');
      expect(status({ title: 'Vermietete Bestandswohnung', purchase_description: text })).toBe('Let · end date not stated');
    }
    expect(status({ purchase_description: 'Willkommen! Befristet vermietete Eigentumswohnungen!' })).toBe('Let · end date not stated');
    expect(status({ purchase_description: 'Paket aus 6 unbefristet vermieteten Wohnungen' })).toBe('Let without an end date');
    expect(status({ purchase_description: '1 Wohnung ist derzeit befristet vermietet, die anderen Einheiten sind bestandsfrei.' })).toBe('Let · end date not stated');
  });

  it('lets this home be vacant in a building with let homes', () => {
    const building = 'Unbefristet vermietete Wohnungen für eine langfristige Anlage.';
    const vacant = building + ' Die Einheit ist leerstehend und sanierungsbedürftig.';
    expect([status({ purchase_description: vacant }), hidden(vacant), hidden(building)]).toEqual(['Advertised vacant', false, true]);
    expect(status({ purchase_description: building })).toBe('Let without an end date');
    expect(status({ purchase_description: 'Zum Angebot gehören freie und vermietete Wohnungen. Die Wohnung ist bezugsfrei.' })).toBe('Advertised vacant');
  });

  it('lets a promise of vacant handover outweigh a rent figure, never a tenancy', () => {
    expect(status({ title: 'Bestandsfrei', purchase_description: 'Hauptmietzins: € 900' })).toBe('Advertised vacant');
    expect(status({ title: 'Bestandsfrei', purchase_description: 'Unbefristet vermietet' })).toBe('Let without an end date');
  });

  it('does not read a handover deadline as the end of a tenancy', () => {
    for (const text of ['Die Wohnung ist nicht vermietet, Übergabe bis spätestens 30.06.2027', 'Kein Mietvertrag, Übergabe bis 30.06.2027',
      'Die Wohnungen können vermietet werden, Fertigstellung bis Ende 2027']) expect(status({ purchase_description: text })).toMatch(/2027/);
    expect(tenureFacts({ purchase_description: 'Die Wohnung ist unvermietet, Übergabe bis 30.06.2027' }).possession).toBe('unknown');
  });

  it('reads the handover of a building that does not exist yet', () => {
    const now = Date.UTC(2026, 11, 29);
    const completion = (ad: object) => tenureFacts(ad, now).completion;
    expect(completion({ purchase_description: 'Fertigstellung: Erstes Quartal 2027' })).toBe('Q1 2027');
    expect(completion({ purchase_description: 'Fertigstellung im vierten Quartal 2028' })).toBe('Q4 2028');
    expect(completion({ purchase_description: 'Wohnung in einem Ende 2027 fertig werdenden Neubau' })).toBe('Ende 2027');
    expect(completion({ title: 'Neubau', year_built: 2028 })).toBe('2028');
    expect(completion({ title: 'Penthouse', year_built: 2027, purchase_description: 'Übergabe 12/2028' })).toBe('12/2028');
    expect(completion({ title: 'Neubau', year_built: 2026 })).toBeNull();
    expect(completion({ title: 'Neubau', year_built: 2027, available_from: 'sofort' })).toBeNull();
    expect(tenureFacts({ title: 'Neubau', year_built: 2027 }, Date.UTC(2027, 1, 1)).completion).toBe('2027');
    expect(tenureFacts({ title: 'Neubau', year_built: 2027 }, Date.UTC(2027, 4, 1)).completion).toBeNull();
    expect(completion({ title: 'Hofseitige Altbauwohnung', year_built: 2027 })).toBeNull();
  });

  it('keeps the quarter and the year of the availability field', () => {
    expect(status({ available_from: 'Q4 2028' })).toBe('Planned handover · Q4 2028');
    expect(status({ available_from: 'Q4', purchase_description: 'Fertigstellung 2028' })).toBe('Planned handover · 2028');
    expect(status({ available_from: 'Q4' })).toBe('Planned handover · Q4, year not stated');
    expect(status({ available_from: '2028-12-01' })).toBe('Available from 2028-12-01');
    expect(status({ available_from: 'befristet' })).toBe('Let · end date not stated');
  });
});
