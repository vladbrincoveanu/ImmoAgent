export const SOURCE_LABELS: Record<string, string> = {
  willhaben: 'Willhaben',
  immo_kurier: 'Dibeo (Kurier)',
  derstandard: 'derStandard',
  wohnnet: 'wohnnet',
  findmyhome: 'FindMyHome',
  nachrichten: 'OÖNachrichten',
  immo_sn: 'Salzburger Nachrichten',
  tips: 'Tips Immobilien',
  ohne_makler: 'ohne-makler',
};

export function selectedSources(value: string | null) {
  const requested = new Set(value?.split(','));
  return Object.keys(SOURCE_LABELS).filter(name => requested.has(name));
}

export function formatPrice(priceTotal: number | null, isEstimated?: boolean): string {
  if (priceTotal == null) return 'Price on request';
  return `${isEstimated ? '~' : ''}€${priceTotal.toLocaleString('de-AT')}`;
}
