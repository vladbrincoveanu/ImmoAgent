// Exclude explicit disclosures only. Keep the negations fixed-width for
// MongoDB's regex engine, and scope them to the term they precede.
function disclosure(phrases) {
  const affirmative = String.raw`\b(?<!kein\s|keine\s|keine[mnrs]\s|ohne\s|nicht\s|nicht auf\s|weder\s|no\s|not\s)`;
  return new RegExp(affirmative + '(?:' + phrases.join('|') + String.raw`)\b(?!\s*:\s*(?:nein|no)\b|\s+(?:ist\s+)?möglich\b)`, 'i');
}

// "Vermietet" alone can mean a fixed-term let. "Vermietbar" is an option.
const indefinitelyRented = disclosure([
  // "vermiete" is a common typo. The gap may hold a period inside a word: "zum Kat.A Mietzins".
  String.raw`unbefristet\s+(?:(?:an|zum)\s+(?:[^.!?;]|\.(?=\S)){1,60}\s+)?vermiet(?:et(?:e[mnrs]?)?|e)`,
  String.raw`unbefristete[mnrs]?\s+(?:(?:haupt)?miet(?:vertrag|verh(?:ä|ae)ltnis|er|e)|vermietung)`,
  // A sale ad calling the home itself open-ended means its tenancy: "unbefristete 2 Zimmer Wohnung".
  String.raw`unbefristete[mnrs]?\s+(?:\d[\d,.]*[\s-]*zimmer[\s-]*)?(?:altbau)?(?:wohnung(?:en)?|altbau)`,
  // Willhaben's attribute table states the tenancy term with this one word.
  String.raw`^unbefristet$`,
  String.raw`(?:vermietet|vermietung|(?:haupt)?mietvertrag|mietverhältnis)[\s:(,–-]+(?:ist\s+)?(?:unbefristet|auf unbestimmte zeit)`,
  String.raw`auf unbestimmte zeit vermietet`,
  String.raw`(?:rented|let) indefinitely|indefinitely (?:rented|let)|(?:open-ended|indefinite) tenancy`,
]);

// List actual Baurecht compounds to avoid "baurechtliche Bewilligung".
const leasedLand = disclosure([
  String.raw`(?<!noch\s)(?:erb)?baurecht(?:s(?:wohnung(?:seigentum)?|eigentum(?:swohnung)?|grund(?:stück)?|liegenschaft|objekt|vertrag|zins(?:en)?|modell|basis))?`,
  String.raw`(?<!noch\s)(?:erb)?pacht(?:grund(?:stück)?|land)|erbpacht(?:recht)?|grund(?:stücks)?pacht|fremdgrund`,
  String.raw`super(?:ä|ae)difikat|(?:gepachtete[mnrs]?|fremde[mnrs]?)\s+grund(?:stück)?`,
  String.raw`grund(?:stück)?\s+(?:ist|wird)\s+(?:gepachtet|nicht mitverkauft|nicht im eigentum)`,
  String.raw`kein eigengrund|ohne grundanteil|leasehold|(?:leased|rented) land|ground lease`,
]);

module.exports = { disclosure, indefinitelyRented, leasedLand };
