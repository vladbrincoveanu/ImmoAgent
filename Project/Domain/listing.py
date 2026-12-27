from dataclasses import dataclass, field
from typing import Optional, List, Dict, Any
from Domain.sources import Source
from Domain.location import Coordinates

@dataclass(frozen=True)
class ContributionEstimate:
    """Advertiser's estimate in euros. Equal bounds represent one approximate quote."""
    min: float
    max: float


@dataclass(frozen=True)
class ComparableContribution:
    """Low-confidence estimate from other buildings. Never a quoted price."""
    amount_eur: int
    sample_size: int


@dataclass(frozen=True)
class OriginalContribution:
    """A previous tenant's share, never a quote for a new contract."""
    amount: float


@dataclass
class Listing:
    """Represents a single real estate listing."""
    url: str
    source: Source
    title: Optional[str] = None
    bezirk: Optional[str] = None
    address: Optional[str] = None
    price_total: Optional[float] = None
    area_m2: Optional[float] = None
    rooms: Optional[float] = None
    year_built: Optional[int] = None
    floor: Optional[int] = None
    condition: Optional[str] = None
    heating: Optional[str] = None
    parking: Optional[str] = None
    betriebskosten: Optional[float] = None
    betriebskosten_estimated: Optional[bool] = None
    energy_class: Optional[str] = None
    hwb_value: Optional[float] = None
    fgee_value: Optional[float] = None
    heating_type: Optional[str] = None
    energy_carrier: Optional[str] = None
    available_from: Optional[str] = None
    # None means the source omitted the list. An explicit [] clears old features.
    special_features: Optional[List[str]] = None
    monatsrate: Optional[float] = None
    own_funds: Optional[float] = None
    contribution_estimate_eur: Optional[ContributionEstimate] = None
    original_contribution_eur: Optional[float] = None
    comparable_contribution: Optional[ComparableContribution] = None
    price_per_m2: Optional[float] = None
    ubahn_walk_minutes: Optional[int] = None
    school_walk_minutes: Optional[int] = None
    calculated_monatsrate: Optional[float] = None
    mortgage_details: Optional[Dict[str, Any]] = field(default_factory=dict)
    total_monthly_cost: Optional[float] = None
    infrastructure_distances: Dict[str, Any] = field(default_factory=dict)
    image_url: Optional[str] = None
    image_urls: Optional[List[str]] = None  # Saved to listing_photos, never on the listing itself.
    structured_analysis: Optional[Dict[str, Any]] = field(default_factory=dict)
    sent_to_telegram: bool = False
    processed_at: Optional[float] = None
    local_image_path: Optional[str] = None
    coordinates: Optional[Coordinates] = None
    coordinate_source: Optional[str] = None  # 'exact' | 'street' | 'publisher' | 'landmark' | 'none'
    coordinate_precision_m: Optional[int] = None  # legacy source estimate, not GPS accuracy
    coordinate_precision_basis: Optional[str] = None
    landmark_hint: Optional[str] = None
    source_enum: Optional[Source] = None
    score: Optional[float] = None
    potential_growth_rating: Optional[int] = None
    renovation_needed_rating: Optional[int] = None
    balcony_terrace: Optional[bool] = None
    floor_level: Optional[int] = None
    street_view: Optional[int] = None
    orientation: Optional[int] = None
    lift_present: Optional[bool] = None
    facade_renovated: Optional[bool] = None
    parifizierung_complete: Optional[bool] = None
    roof_renovated: Optional[bool] = None
    building_condition:    Optional[str]        = None
    floor_surface:         Optional[str]        = None
    free_area_m2:          Optional[float]      = None
    unit_number:           Optional[str]        = None
    ruecklage_eur_month:   Optional[float]      = None
    kitchen_included:      Optional[bool]       = None
    window_type:           Optional[str]        = None
    sonderumlage_risk:     Optional[bool]       = None
    doppelmakler:          Optional[bool]       = None
    maklerprovision_pct:   Optional[float]      = None
    document_urls:         Optional[Dict[str, str]] = None
    parent_project_id:     Optional[int]        = None
    belehnungswert_factor:   Optional[float]    = None
    estimated_down_pct:      Optional[float]    = None  # 80% LTV standard
    estimated_down_pct_kimv: Optional[float]    = None  # 90% LTV KIM-V program
    estimated_equity_eur:    Optional[int]      = None
    bank_score_confidence:   Optional[str]      = None  # "low" | "medium" | "high"
    betriebskosten_breakdown: Optional[Dict[str, Any]] = field(default_factory=dict)
    is_provisionsfrei:      Optional[bool]       = None
    seller_type:             Optional[str]  = None   # 'private' | 'agency' | 'bautraeger' | 'unknown'
    bezirk_score:           Optional[float]      = None
    # --- Genossenschaft / co-op vertical (v1) ---
    is_genossenschaft:      Optional[bool]  = None
    bautraeger:             Optional[str]   = None   # "ÖVW" | "BWSG" | "Familienwohnbau" | ...
    allocation_model:       Optional[str]   = None   # 'first_come' | 'wohn_ticket'
    coop_source:            Optional[str]   = None   # 'bautraeger_direct' | 'willhaben'
    coop_kind:              Optional[str]   = None   # 'mygewo' | 'private_transfer' — routes the Telegram feed; see Application/coop_alert_router.py
    description:            Optional[str]   = None   # ad free text, bounded; searched by /coop/private (title alone misses "Nachmieter gesucht" buried in the body)
    builder_url:            Optional[str]   = None   # builder's own reservation URL (mygewo → "Original-Anzeige")
    image_probe_v:          Optional[int]   = None   # photo-resolution strategy that last probed this unit; see run_coop.IMAGE_PROBE_V
    buyable:                Optional[bool]  = None   # mygewo "mit Kaufoption"; True = purchase-option unit (excluded from the rent-only feed)
    content_fingerprint_xsrc: Optional[str] = None   # source-independent dedup key
    first_seen_at:          Optional[str]   = None   # ISO8601; earliest date the source recorded this unit (mygewo: `first_seen`) — proxy for a "posted" date, not the Bauträger's own publish date
    unit_fingerprint:        Optional[str]   = None   # cross-source dedup key; see compute_unit_fingerprint
    ubahn_walk_source: Optional[str] = None
    # Advertised payment to the outgoing tenant, or the provider's Investitionsablöse.
    abloese_eur: Optional[float] = None
    # Private transfers historically stored one-off fees in price_total.
    monthly_rent_eur: Optional[float] = None
    # True only for an explicitly labelled HWB class in the source advert.
    hwb_class_verified: bool = False
    # DerStandard and ImmoKurier ad bodies for purchase search. The legacy
    # description field also feeds unrelated notification exclusion rules.
    purchase_description: Optional[str] = None
    monthly_charges_eur: Optional[float] = None
    # Corroborated size from an ad body or attributes not retained in the public listing.
    purchase_area: Optional[Dict[str, float]] = None
    availability_status: Optional[str] = None
    agency_name: Optional[str] = None
    # The ad explicitly says 'Preis auf Anfrage'.
    price_on_request: bool = False
    # Validated against the detail response during this scrape. Never restore from storage.
    validated_url: Optional[str] = field(default=None, init=False, repr=False, compare=False)
