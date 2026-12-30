import type { Package } from './purchase-package';
import type { tenureFacts } from './purchase-tenure';
import type { Financing } from './financing';
export type CoordinateSource = 'exact' | 'street' | 'publisher' | 'landmark' | 'district' | 'none';

export type BankScoreConfidence = 'low' | 'medium' | 'high';

export interface Coordinates {
  lat: number;
  lon: number;
}

export interface NearbyPlace {
  name: string;
  distance_m: number;
  coordinates?: Coordinates;
}

export type Places = Record<'park' | 'pharmacy' | 'primary_school' | 'playground', NearbyPlace> &
  Partial<Record<'supermarket' | 'kindergarten', NearbyPlace>>;

export interface TransitStop extends NearbyPlace {
  lines: string;
}

export interface Transit {
  origin: 'exact' | 'publisher' | 'street';
  bus: TransitStop;
  metro: TransitStop;
  tram: TransitStop;
}

export interface PurchaseFacts extends Partial<Package>, Partial<ReturnType<typeof tenureFacts>> {
  unit_count?: number;
  lowest_owner_price?: number | null;
  price_sample?: { n: number; median: number; lower?: number; upper?: number };
  price_vs_avg_pct?: number | null;
  betriebskosten?: number | null;
  betriebskosten_estimated?: boolean;
  ruecklage_eur_month?: number | null;
  monthly_charges_eur?: number | null;
  building_loan_eur_month?: number | null;
  price_warning?: 'project' | 'low';
  commission_free?: boolean | null;
  hwb_grade?: string | null;
}

export type PreviousAsk = {
  price_total: number | null;
  price_on_request?: boolean;
  recorded_at?: string | number;
  date?: number;
};

export interface ListingBase extends PurchaseFacts {
  ranking?: import('./purchase-ranking').Ranking;
  places?: Places | null;
  transit?: Transit | null;
  _id: string;
  title: string | null;
  url: string;
  source_enum: string;
  bezirk: string | null;
  price_total: number | null;
  area_m2: number | null;
  rooms: number | null;
  year_built?: number | null;
  score: number | null;
  processed_at: number | null;
  first_scraped_at?: number | string | null;
  image_url: string | null;
  url_is_valid: boolean;
  price_is_estimated?: boolean;
  financing?: Financing;
  customLtv?: boolean;
  estimated_down_pct?: number;
  estimated_down_pct_kimv?: number;
  estimated_equity_eur?: number;
  bank_score_confidence?: BankScoreConfidence;
  entrance_label?: string;
  street_label?: string;
  coordinate_source?: CoordinateSource;
  price_vs_avg_pct?: number | null;
  ubahn_walk_minutes?: number | null;
  coordinates?: Coordinates | null;
  price_history?: PreviousAsk[] | null;
  address?: string | null;
  street_view?: number | null;
}

export interface MapListing extends PurchaseFacts {
  ranking?: import('./purchase-ranking').Ranking;
  transit?: Transit | null;
  financing?: Financing;
  _id: string;
  title: string | null;
  url: string;
  source_enum: string;
  bezirk: string | null;
  price_total: number | null;
  area_m2: number | null;
  rooms: number | null;
  score: number | null;
  image_url: string | null;
  coordinates: Coordinates | null;
  entrance_label?: string;
  street_label?: string;
  coordinate_source: CoordinateSource;
  landmark_hint: string | null;
  price_is_estimated?: boolean;
  estimated_down_pct?: number;
  estimated_down_pct_kimv?: number;
  estimated_equity_eur?: number;
  bank_score_confidence?: BankScoreConfidence;
  price_vs_avg_pct?: number | null;
  ubahn_walk_minutes?: number | null;
  price_history?: PreviousAsk[] | null;
  is_genossenschaft?: boolean | null;
}

export interface MortgageDetails {
  own_funds?: number | null;
  monatsrate?: number | null;
  interest_rate?: number | null;
  loan_years?: number | null;
  down_payment_pct?: number | null;
  calculated_monatsrate?: number | null;
  total_monthly_cost?: number | null;
}

export interface RegulatoryProfile {
  rent_regulated: boolean | null;
  rent_regulated_source: 'regex' | 'inferred' | null;
}

export interface GreenInfraProfile {
  nearest_wieneu_zone: string | null;
  anergy_distance_m: number | null;
  subsidy_eligible: boolean | null;
}

export interface InvestmentProfile {
  estimated_rental_yield_pct: number | null;
  estimated_monthly_rent_eur: number | null;
  price_per_m2_history: Array<{ date: string; eur_per_m2: number }> | null;
}

export interface ListingDetail extends PurchaseFacts {
  road_noise_night_db?: [number, number] | null;
  ranking?: import('./purchase-ranking').Ranking;
  photos?: string[];
  price_sources?: import('./property-prices').PriceSource[];
  places?: Places | null;
  transit?: Transit | null;
  is_genossenschaft?: boolean;
  _id: string;
  url: string;
  title: string | null;
  bezirk: string | null;
  address: string | null;
  source_enum: string;
  price_total: number | null;
  area_m2: number | null;
  rooms: number | null;
  year_built: number | null;
  floor: number | string | null;
  condition: string | null;
  heating: string | null;
  parking: string | null;
  betriebskosten: number | null;
  betriebskosten_estimated?: boolean;
  coop_kind?: string | null;
  builder_url?: string | null;
  bautraeger?: string | null;
  hwb_value: number | null;
  fgee_value: number | null;
  energy_class: string | null;
  heating_type: string | null;
  energy_carrier: string | null;
  available_from: string | null;
  special_features: string[];
  price_per_m2: number | null;
  monatsrate: number | null;
  own_funds: number | null;
  deposit_eur?: number | null;
  deposit_months?: number | null;
  abloese_eur?: number | null;
  provider_checked_at?: string | null;
  provider_terms_checked_at?: number | null;
  transfer_checked_at?: string | null;
  contribution_estimate_eur?: import('./contribution').ContributionEstimate | null;
  original_contribution_eur?: number | null;
  comparable_contribution?: import('./contribution').ComparableContribution | null;
  profile?: string;
  score: number | null;
  image_url: string | null;
  minio_image_path?: string | null;
  sent_to_telegram: boolean;
  processed_at: number | null;
  first_scraped_at?: number | string | null;
  local_image_path: string | null;
  coordinates: Coordinates | null;
  entrance_label?: string;
  street_label?: string;
  coordinate_source: CoordinateSource;
  landmark_hint: string | null;
  potential_growth_rating: number | null;
  renovation_needed_rating: number | null;
  balcony_terrace: boolean | 0 | 1 | null;
  floor_level: number | null;
  street_view: number | null;
  orientation: number | null;
  lift_present: boolean | null;
  facade_renovated: boolean | null;
  parifizierung_complete: boolean | null;
  roof_renovated: boolean | null;
  building_condition: string | null;
  floor_surface: string | null;
  free_area_m2: number | null;
  unit_number: string | null;
  ruecklage_eur_month: number | null;
  kitchen_included: boolean | null;
  window_type: string | null;
  sonderumlage_risk: boolean | null;
  doppelmakler: boolean | null;
  maklerprovision_pct: number | null;
  document_urls: Record<string, string> | null;
  parent_project_id: number | null;
  belehnungswert_factor: number | null;
  estimated_down_pct: number | null;
  estimated_down_pct_kimv: number | null;
  estimated_equity_eur: number | null;
  bank_score_confidence: BankScoreConfidence | null;
  betriebskosten_breakdown: Record<string, number> | null;
  score_breakdown: Record<string, unknown> | null;
  ubahn_walk_minutes: number | null;
  school_walk_minutes: number | null;
  infrastructure_distances: Record<string, number | string | { distance_m: number | null; raw: string }>;
  mortgage_details: MortgageDetails | null;
  structured_analysis: Record<string, unknown> | null;
  price_history: PreviousAsk[] | null;
  url_is_valid?: boolean | null;
  price_is_estimated: boolean | null;
  regulatory: RegulatoryProfile | null;
  green_infra: GreenInfraProfile | null;
  gratzl_id: string | null;
  investment: InvestmentProfile | null;
}
