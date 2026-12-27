import { operator } from './operator';
import contact from './contact.json';
import { site, proName } from './site';

export function withdrawalNotice() {
  const business = operator();
  const address = [business?.name ?? proName, business?.address, contact.email].filter(Boolean).join(', ');
  return [
    'Widerrufsbelehrung für ' + proName,
    'Als Verbraucher können Sie den Vertrag binnen 14 Tagen ab Vertragsabschluss ohne Angabe von Gründen widerrufen. Senden Sie uns dazu vor Ablauf der Frist eine eindeutige Erklärung per E-Mail oder Post an ' + address + ' oder verwenden Sie die Funktion „Vertrag widerrufen“ unter ' + site + '/withdraw. Zur Fristwahrung genügt die rechtzeitige Absendung. Wir bestätigen den Eingang über die Online-Funktion unverzüglich per E-Mail.',
    'Wir erstatten erhaltene Zahlungen unverzüglich, spätestens binnen 14 Tagen ab Eingang Ihres Widerrufs, mit demselben Zahlungsmittel, sofern nichts anderes ausdrücklich vereinbart wurde. Für die Erstattung entstehen keine Gebühren. Haben Sie den Beginn der Dienstleistung während der Frist ausdrücklich verlangt, kann ein anteiliger Betrag für bis zum Widerruf erbrachte Leistungen anfallen.',
    'Muster-Widerrufsformular (freiwillig)\nAn ' + address + '\nHiermit widerrufe ich den von mir abgeschlossenen Vertrag über ' +
      proName + '.\nBestellt am __________\nName und Anschrift __________\nDatum __________\nUnterschrift (nur auf Papier) __________',
  ].join('\n\n');
}
export function declaration(name: string, contract: string, email: string) {
  return ['Hiermit widerrufe ich meinen Vertrag über ' + proName + '.', name, contract, email].join('\n');
}
