// Exclude explicit disclosures only. Keep the negations fixed-width for
// MongoDB's regex engine, and scope them to the term they precede.
function disclosure(phrases: string[]) {
  const affirmative = String.raw`\b(?<!kein\s|keine\s|keine[mnrs]\s|ohne\s|nicht\s|nicht auf\s|weder\s|no\s|not\s)`;
  return new RegExp(affirmative + '(?:' + phrases.join('|') + String.raw`)\b(?!\s*:\s*(?:nein|no)\b|\s+(?:ist\s+)?möglich\b)`, 'i');
}

// "Vermietet" alone can mean a fixed-term let. "Vermietbar" is an option.
export const indefinitelyRented = disclosure([
  String.raw`unbefristet\s+(?:(?:an|zum mietzins)\s+[^.!?;]{1,60}\s+)?vermietet(?:e[mnrs]?)?`,
  String.raw`unbefristete[mnrs]?\s+(?:haupt)?miet(?:vertrag|verh(?:ä|ae)ltnis|er|e)`,
  String.raw`(?:vermietet|vermietung|(?:haupt)?mietvertrag|mietverhältnis)[\s:(,–-]+(?:ist\s+)?(?:unbefristet|auf unbestimmte zeit)`,
  String.raw`auf unbestimmte zeit vermietet`,
  String.raw`(?:rented|let) indefinitely|indefinitely (?:rented|let)|(?:open-ended|indefinite) tenancy`,
]);

// List actual Baurecht compounds to avoid "baurechtliche Bewilligung".
export const leasedLand = disclosure([
  String.raw`(?<!noch\s)(?:erb)?baurecht(?:s(?:wohnung(?:seigentum)?|eigentum|grund(?:stück)?|liegenschaft|objekt|vertrag|zins(?:en)?|modell|basis))?`,
  String.raw`(?<!noch\s)(?:erb)?pacht(?:grund(?:stück)?|land)|erbpacht(?:recht)?|grund(?:stücks)?pacht|fremdgrund`,
  String.raw`super(?:ä|ae)difikat|(?:gepachtete[mnrs]?|fremde[mnrs]?)\s+grund(?:stück)?`,
  String.raw`grund(?:stück)?\s+(?:ist|wird)\s+(?:gepachtet|nicht mitverkauft|nicht im eigentum)`,
  String.raw`kein eigengrund|ohne grundanteil|leasehold|(?:leased|rented) land|ground lease`,
]);

// Regex queries also match individual entries in the special_features array.
function adFields(pattern: RegExp) {
  return [{ title: pattern }, { description: pattern }, { purchase_description: pattern }, { special_features: pattern }];
}

export function purchaseTenureConditions(params: URLSearchParams) {
  const exclude = [];
  if (params.get('include_indefinitely_rented') !== 'true') {
    exclude.push({ availability_status: 'rented_unbefristet' }, { available_from: indefinitelyRented },
      ...adFields(indefinitelyRented));
  }
  if (params.get('include_leasehold') !== 'true') exclude.push(...adFields(leasedLand));
  return exclude.length ? [{ $nor: exclude }] : [];
}
