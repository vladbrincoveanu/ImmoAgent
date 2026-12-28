'use client';

import { MapContainer, TileLayer, CircleMarker, Popup, Tooltip, GeoJSON, useMap, useMapEvents } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Feature, GeoJsonObject } from 'geojson';
import { locationLabel } from '@/lib/location-label';
import { freeListings } from '@/lib/site';
import { MapListing } from '@/lib/types';
import { priceToColor } from '@/lib/heatmap-color';
import { useEffect, useRef, useState, memo, useCallback } from 'react';

const STATION_COLOR = '#1d4ed8';
const SCHOOL_COLOR = '#16a34a';

export interface LayerState {
  listings: boolean;
  stations: boolean;
  schools: boolean;
  heatmap: boolean;
}

function formatPrice(price: number): string {
  if (price >= 1000000) return `${(price / 1000000).toFixed(1)}M`;
  if (price >= 1000) return `${Math.round(price / 1000)}k`;
  return String(price);
}

function createPriceIcon(price: number | null, selected: boolean, isCoop: boolean, source: MapListing['coordinate_source'], count: number): L.DivIcon {
  // A co-op pin's price is a MONTHLY RENT, not a purchase price — "/mo" keeps
  // €700 from reading as a €700 apartment next to a €450k one.
  const amount = price == null ? 'Price on request' : isCoop ? `€${price.toLocaleString('en-GB')}/mo` : `€${formatPrice(price)}`;
  const value = count > 1 ? `${count} listings` : amount;
  const label = source === 'exact' ? value : `${value} · ${source === 'district' ? 'District' : source === 'street' ? 'Street' : 'Area'}`;
  const width = Math.max(50, label.length * 7 + 16);
  return L.divIcon({
    html: `<div class="map-pin${selected ? ' is-selected' : ''}">${label}</div>`,
    iconSize: [width, 26],
    iconAnchor: [width / 2, source === 'exact' ? 36 : 13],
    className: source === 'exact' ? 'price-marker entrance-marker' : 'price-marker',
  });
}

export interface ViewportBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

export interface StationFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { kind: 'ubahn'; name: string; district?: string };
}

export interface SchoolFeature {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: { kind: 'school'; name: string; type?: string };
}

interface MapViewProps {
  viewKey: string;
  listings: MapListing[];
  selectedListingId: string | null;
  layers: LayerState;
  stationData?: StationFeature[] | null;
  schoolData?: SchoolFeature[] | null;
  onPinClick: (listing: MapListing) => void;
  onMapClick?: () => void;
  onHover?: (id: string) => void;
  onHoverEnd?: () => void;
  onBoundsChange?: (bounds: ViewportBounds) => void;
}

function MapClickHandler({ onMapClick }: { onMapClick?: () => void }) {
  useMapEvents({ click: () => { onMapClick?.(); } });
  return null;
}

function BoundsTracker({ onBoundsChange }: { onBoundsChange?: (bounds: ViewportBounds) => void }) {
  const map = useMap();

  const emit = useCallback(() => {
    if (!onBoundsChange) return;
    // Wait until Leaflet has measured the viewport.
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) return;
    const b = map.getBounds();
    onBoundsChange({
      north: b.getNorth(),
      south: b.getSouth(),
      east: b.getEast(),
      west: b.getWest(),
    });
  }, [map, onBoundsChange]);

  useEffect(() => {
    emit();
    map.on('moveend', emit);
    map.on('zoomend', emit);
    return () => {
      map.off('moveend', emit);
      map.off('zoomend', emit);
    };
  }, [map, emit]);

  return null;
}

function SelectionAnimator({ selectedListingId, listings, viewKey }:
  Pick<MapViewProps, 'selectedListingId' | 'listings' | 'viewKey'>) {
  const map = useMap();
  const lastView = useRef<string | null>(null);
  const target = listings.find(l => l._id === selectedListingId);
  const lat = target?.coordinates?.lat;
  const lon = target?.coordinates?.lon;
  const source = target?.coordinate_source;

  // Test hook: expose the live Leaflet map on its container element so E2E
  // tests can read map.getCenter(). Harmless in production.
  useEffect(() => {
    (map.getContainer() as unknown as { __map?: L.Map }).__map = map;
  }, [map]);

  useEffect(() => {
    // An outer district search can leave every home off screen. Fit once
    // per search so live updates and deselection never undo a visitor's pan.
    if (lastView.current === viewKey) return;
    lastView.current = viewKey;
    if (target?.coordinates) return;
    const points = listings.flatMap(l => l.coordinates ? [L.latLng(l.coordinates.lat, l.coordinates.lon)] : []);
    const inView = points.filter(p => map.getBounds().contains(p)).length;
    // A short list, such as a free search, would look nearly empty if only a few homes were central.
    if (points.length && (!inView || (points.length <= freeListings && inView < points.length))) {
      // On a phone held sideways the map is barely 100 px tall.
      const margin = Math.min(48, map.getSize().y / 6);
      map.fitBounds(L.latLngBounds(points), { padding: [margin, margin], maxZoom: 13, animate: false });
    }
  }, [map, listings, target, viewKey]);

  useEffect(() => {
    if (lat == null || lon == null) return;
    const zoom = source === 'exact' ? 18 : source === 'district' ? 12 : 14;
    // A card can cover the centre in landscape. Shift the camera, keeping
    // the marker anchored to the same point on the ground.
    const container = map.getContainer();
    const rect = container.getBoundingClientRect();
    const card = container.closest('.map-desktop')?.querySelector('.map-selection')?.getBoundingClientRect();
    let center = L.latLng(lat, lon);
    if (card && card.right + 64 > rect.left + rect.width / 2 && card.top < rect.top + rect.height / 2 + 16) {
      center = map.unproject(map.project(center, zoom).subtract([(card.right - rect.left) / 2, 0]), zoom);
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      map.setView(center, zoom, { animate: false });
      return;
    }
    map.flyTo(center, zoom, { duration: 1.2, easeLinearity: 0.25 });
  }, [map, selectedListingId, lat, lon, source]);

  return null;
}

function MarkerLayer({
  listings,
  selectedListingId,
  showPins,
  onPinClick,
  onHover,
  onHoverEnd,
}: {
  listings: MapListing[];
  selectedListingId: string | null;
  showPins: boolean;
  onPinClick: (listing: MapListing) => void;
  onHover?: (id: string) => void;
  onHoverEnd?: () => void;
}) {
  const map = useMap();
  const markerInstances = useRef<Map<string, L.Marker>>(new Map());
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!showPins) {
      if (layerGroupRef.current) {
        layerGroupRef.current.clearLayers();
      }
      markerInstances.current.clear();
      return;
    }
    if (!layerGroupRef.current) {
      layerGroupRef.current = L.layerGroup().addTo(map);
    }
    const layer = layerGroupRef.current;

    // Several adverts often share a development entrance or street median.
    // Keep one marker at the real point. Repeated clicks cycle the listings.
    const groups = new Map<string, MapListing[]>();
    for (const listing of listings) {
      if (!listing.coordinates) continue;
      const key = `${listing.coordinates.lat},${listing.coordinates.lon}`;
      const group = groups.get(key);
      if (group) group.push(listing);
      else groups.set(key, [listing]);
    }
    markerInstances.current.forEach((marker, key) => {
      if (groups.has(key)) return;
      layer.removeLayer(marker);
      markerInstances.current.delete(key);
    });

    groups.forEach((group, key) => {
      const current = group.findIndex(l => l._id === selectedListingId);
      const selected = current >= 0;
      const listing = group[selected ? current : 0];
      const { lat, lon } = listing.coordinates!;
      const source = listing.coordinate_source;
      const icon = createPriceIcon(listing.price_total, selected, listing.is_genossenschaft === true, source, group.length);
      const address = listing.entrance_label ?? listing.street_label;
      const title = group.length > 1
        ? `${locationLabel[source]} · ${group.length} listings · Click to cycle`
        : address ? [address, listing.title].filter(Boolean).join(' · ') : listing.title ?? locationLabel[source];
      let marker = markerInstances.current.get(key);
      if (!marker) {
        marker = L.marker([lat, lon], { icon, title });
        layer.addLayer(marker);
        markerInstances.current.set(key, marker);
      } else {
        marker.options.title = title;
        marker.setIcon(icon);
      }
      marker.getElement()?.setAttribute('title', title);
      marker.getElement()?.setAttribute('aria-label', group.length > 1 ? title : `${locationLabel[source]} · ${title}`);
      marker.off('click mouseover mouseout');
      marker.on('click', () => onPinClick(group[(current + 1) % group.length]));
      marker.on('mouseover', () => onHover?.(listing._id));
      marker.on('mouseout', () => onHoverEnd?.());
      marker.setZIndexOffset(selected ? 3000 : source === 'exact' ? 2000 : source === 'street' ? 1000 : 0);
    });
  }, [map, listings, selectedListingId, onPinClick, onHover, onHoverEnd, showPins]);

  return null;
}

function StationsLayer({ stations }: { stations: StationFeature[] }) {
  if (!stations || stations.length === 0) return null;
  return (
    <>
      {stations.map((f, i) => {
        const [lon, lat] = f.geometry.coordinates;
        return (
          <CircleMarker
            key={`station-${i}`}
            center={[lat, lon]}
            radius={7}
            pathOptions={{ color: STATION_COLOR, fillColor: STATION_COLOR, fillOpacity: 0.7, weight: 2 }}
            data-testid={`infra-station-${i}`}
            data-infra-kind="ubahn"
            data-infra-name={f.properties.name}
          >
            <Tooltip
              permanent
              direction="right"
              offset={[6, 0]}
              className="leaflet-infra-label"
              opacity={1}
              sticky
            >
              <span className="text-[10px] font-semibold text-blue-700">
                {f.properties.name}
              </span>
            </Tooltip>
            <Popup>
              <div className="text-sm">
                <div className="font-medium">{f.properties.name}</div>
                <div className="text-gray-500 text-xs">
                  U-Bahn station
                  {f.properties.district ? ` · ${f.properties.district}` : ''}
                </div>
                <div className="text-xs text-gray-400 mt-1">transit</div>
              </div>
            </Popup>
          </CircleMarker>
        );
      })}
    </>
  );
}

function SchoolsLayer({ schools }: { schools: SchoolFeature[] }) {
  if (!schools || schools.length === 0) return null;
  return (
    <>
      {schools.map((f, i) => {
        const [lon, lat] = f.geometry.coordinates;
        return (
          <CircleMarker
            key={`school-${i}`}
            center={[lat, lon]}
            radius={5}
            pathOptions={{ color: SCHOOL_COLOR, fillColor: SCHOOL_COLOR, fillOpacity: 0.7, weight: 2 }}
            data-testid={`infra-school-${i}`}
            data-infra-kind="school"
            data-infra-name={f.properties.name}
          >
            <Tooltip direction="top" offset={[0, -4]} opacity={1}>
              <span className="text-[10px] font-medium">
                {f.properties.name}
                {f.properties.type ? ` · ${f.properties.type}` : ''}
              </span>
            </Tooltip>
            <Popup>
              <div className="text-sm">
                <div className="font-medium">{f.properties.name}</div>
                <div className="text-gray-500 text-xs">
                  School
                  {f.properties.type ? ` · ${f.properties.type}` : ''}
                </div>
                <div className="text-xs text-gray-400 mt-1">education</div>
              </div>
            </Popup>
          </CircleMarker>
        );
      })}
    </>
  );
}

type DistrictStats = Record<string, { median_per_m2: number; count: number }>;

function DistrictHeatmapLayer({ visible }: { visible: boolean }) {
  const [geojson, setGeojson] = useState<GeoJsonObject | null>(null);
  const [stats, setStats] = useState<DistrictStats>({});

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    Promise.all([
      fetch('/vienna-districts.geojson').then((r) => r.json()),
      fetch('/api/district-heatmap').then((r) => r.json()),
    ])
      .then(([gj, s]) => {
        if (cancelled) return;
        setGeojson(gj as GeoJsonObject);
        // A response cached before a release can lack the median.
        setStats(Object.fromEntries(Object.entries((s?.districts ?? {}) as DistrictStats).filter(([, stat]) => stat.median_per_m2 > 0)));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [visible]);

  if (!visible || !geojson) return null;

  const styleFn = (feature?: Feature): L.PathOptions => {
    const bezirk = feature?.properties?.bezirk as string | undefined;
    const stat = bezirk ? stats[bezirk] : undefined;
    if (!stat) return { fillOpacity: 0, weight: 0, opacity: 0 };
    return { fillColor: priceToColor(stat.median_per_m2), fillOpacity: 0.45, color: '#ffffff', weight: 1 };
  };

  const onEachFeature = (feature: Feature, layer: L.Layer) => {
    const bezirk = feature.properties?.bezirk as string | undefined;
    const stat = bezirk ? stats[bezirk] : undefined;
    if (bezirk && stat) {
      layer.bindTooltip(
        `${bezirk} · median asking price €${stat.median_per_m2.toLocaleString('en-GB')}/m² · ${stat.count} homes`,
        { sticky: true, direction: 'top' },
      );
    }
  };

  // key forces GeoJSON to re-apply styles once async stats arrive (it snapshots
  // style/onEachFeature at mount).
  return <GeoJSON key={Object.keys(stats).length} data={geojson} style={styleFn} onEachFeature={onEachFeature} />;
}

export const MapView = memo(function MapView({
  viewKey,
  listings,
  selectedListingId,
  layers,
  stationData = null,
  schoolData = null,
  onPinClick,
  onMapClick,
  onHover,
  onHoverEnd,
  onBoundsChange,
}: MapViewProps) {
  const viennaCenter: [number, number] = [48.2082, 16.3738];
  const mapRef = useRef<L.Map | null>(null);

  return (
    <div className="relative h-full w-full">
      <MapContainer
        id="map"
        center={viennaCenter}
        zoom={13}
        style={{ height: '100%', width: '100%' }}
        className="rounded-lg"
        ref={mapRef}
      >
        <TileLayer
          maxNativeZoom={19}
          maxZoom={20}
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · <a href="https://www.data.gv.at/katalog/datasets/1d5c2411-9719-4c8f-b99d-57a5f4a4ae41">Datenquelle: Stadt Wien – data.wien.gv.at</a> · <a href="/legal">Privacy, terms &amp; legal notice</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        {layers.heatmap && <DistrictHeatmapLayer visible={layers.heatmap} />}

        <BoundsTracker onBoundsChange={onBoundsChange} />
        <SelectionAnimator viewKey={viewKey} selectedListingId={selectedListingId} listings={listings} />
        <MapClickHandler onMapClick={onMapClick} />
        {layers.stations && <StationsLayer stations={stationData ?? []} />}
        {layers.schools && <SchoolsLayer schools={schoolData ?? []} />}
        <MarkerLayer
          listings={listings}
          selectedListingId={selectedListingId}
          onPinClick={onPinClick}
          onHover={onHover}
          onHoverEnd={onHoverEnd}
          showPins={layers.listings}
        />
      </MapContainer>

      {layers.heatmap && (
        <div
          data-testid="heatmap-legend"
          className="absolute bottom-4 left-3 z-[1000] bg-[var(--p-card)] rounded-lg shadow px-3 py-2 text-[11px]"
        >
          <div className="font-semibold mb-1">Median asking price per m²</div>
          <div
            className="h-2 w-32 rounded"
            style={{ background: 'linear-gradient(to right, rgb(26,152,80), rgb(255,221,100), rgb(215,48,39))' }}
          />
          <div className="flex justify-between w-32 mt-0.5">
            <span>3.5k</span>
            <span>8k+</span>
          </div>
        </div>
      )}
    </div>
  );
});
