import { indefinitelyRented, leasedLand } from './purchase-tenure';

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
    'Baurechtliche Bewilligung', 'Garten kann gepachtet werden',
  ])('keeps %s', text => expect(text).not.toMatch(leasedLand));
});
