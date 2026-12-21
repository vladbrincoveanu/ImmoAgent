'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type * as Leaflet from 'leaflet';
import { locationLabel } from '@/lib/location-label';
import type { Coordinates, ListingDetail, Places, Transit } from '@/lib/types';
import { displayDistance } from './TransitDistances';
import { icons } from '@/lib/place-icons';
import styles from './NearbyMap.module.css';

type Listing = Pick<ListingDetail, 'coordinates' | 'coordinate_source' | 'places' | 'transit'>;
type Kind = Exclude<keyof Transit, 'origin'> | keyof Places;

const labels = {
  bus: 'Bus', metro: 'U-Bahn', tram: 'Tram', supermarket: 'Supermarket', kindergarten: 'Kindergarten',
  primary_school: 'School', pharmacy: 'Pharmacy', park: 'Park', playground: 'Playground',
};
function destinations(transit: Transit | null | undefined, places: Places | null | undefined) {
  if (!transit) return [];
  const modes = (['bus', 'metro', 'tram'] as const).slice().sort((a, b) => transit[a].distance_m - transit[b].distance_m);
  const kinds: Kind[] = [...modes, 'supermarket', 'kindergarten', 'primary_school', 'pharmacy', 'park', 'playground'];
  return kinds.flatMap(kind => {
    const item = kind === 'bus' || kind === 'metro' || kind === 'tram' ? transit[kind] : places?.[kind];
    if (!item?.coordinates) return [];
    const label = kind === 'primary_school' ? 'Public primary school' : labels[kind];
    const title = 'lines' in item ? label + ' ' + item.lines : label;
    return [{ kind, title, name: item.name, distance: item.distance_m, point: item.coordinates }];
  });
}

function pair({ lat, lon }: Coordinates): [number, number] {
  return [lat, lon];
}

export function NearbyMap({ listing, mapHref }: { listing: Listing; mapHref?: string }) {
  const { coordinates: home, coordinate_source: source, places, transit } = listing;
  const container = useRef<HTMLDivElement>(null);
  const [selected, select] = useState<Kind>();
  const points = useMemo(() => destinations(transit, places), [transit, places]);
  const active = points.find(p => p.kind === selected) ?? points[0];
  const overview = source === 'district' || source === 'landmark';
  const [failed, setFailed] = useState(false);
  const [layer, setLayer] = useState<{ map: Leaflet.Map; markers: Map<Kind, Leaflet.Marker>; tiles: Leaflet.TileLayer }>();
  const exact = source === 'exact';

  // Details are a single scrollable document. Only load tiles when the map comes into view.
  useEffect(() => {
    const node = container.current;
    if (!node || !home) return;
    let cancelled = false;
    let instance: Leaflet.Map | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      import('leaflet').then(L => {
        if (cancelled) return;
        instance = L.map(node, { scrollWheelZoom: false, zoomControl: false, attributionControl: false });
        L.control.zoom({ position: 'topright' }).addTo(instance);
        // Only fixed SVG paths go into divIcon HTML. Leaflet assigns titles as text.
        function icon(kind: Kind | 'home') {
          return L.divIcon({
            className: kind === 'home' ? (exact ? styles.home : styles.estimate) : styles.marker,
            iconAnchor: kind === 'home' && exact ? [24, 48] : [24, 24], iconSize: [48, 48],
            html: '<span><svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + icons[kind] + '"/></svg></span>',
          });
        }
        if (!overview) {
          L.marker(pair(home), { icon: icon('home'), title: locationLabel[source], interactive: false,
            keyboard: false, zIndexOffset: 2000 }).addTo(instance);
        }
        const markers = new Map<Kind, Leaflet.Marker>();
        for (const { kind, point, title, name } of points) {
          const marker = L.marker(pair(point), { icon: icon(kind), keyboard: false, title: title + ' · ' + name })
            .on('click', () => select(kind)).addTo(instance);
          markers.set(kind, marker);
        }
        const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 })
          .on('load', () => setFailed(!node.querySelector('.leaflet-tile-loaded'))).addTo(instance);
        setLayer({ map: instance, markers, tiles });
      }).catch(() => { if (!cancelled) setFailed(true); });
    });
    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
      instance?.remove();
    };
  }, [home, overview, points, source, exact]);

  useEffect(() => {
    if (!layer || !home) return;
    const { map, markers } = layer;
    const fit = () => {
      map.invalidateSize({ pan: false });
      if (active) {
        map.fitBounds([pair(home), pair(active.point)], {
          animate: false, paddingTopLeft: [40, 56], paddingBottomRight: [84, 48], maxZoom: 17,
        });
      } else {
        map.setView(pair(home), overview ? 12 : 16);
      }
    };
    fit();
    for (const [kind, marker] of markers) {
      marker.setZIndexOffset(kind === active?.kind ? 1000 : 0);
      marker.getElement()?.classList.toggle(styles.active, kind === active?.kind);
    }
    const observer = new ResizeObserver(fit);
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [layer, home, active, overview]);

  if (!home) return null;
  const origin = exact ? 'entrance' : source === 'street' ? 'street midpoint' : 'approximate pin';
  const directions = active && (exact || source === 'publisher') && new URLSearchParams({
    api: '1', origin: pair(home).join(','), destination: pair(active.point).join(','), travelmode: 'walking',
  });

  return (
    <div role="region" aria-label="Location map" className={styles.block}>
      <div className={styles.top}>
        <strong>{overview ? 'Area overview' : 'Nearby places'}</strong>
        {mapHref && <a href={mapHref} aria-label="Show on map">City map ↗</a>}
      </div>
      <div className={styles.frame}>
        {/* Focus before Leaflet can scroll the dialog and move a marker mid-click. */}
        <div ref={container} className={styles.map} aria-label="Interactive street map"
          onMouseDownCapture={event => event.currentTarget.focus({ preventScroll: true })} />
        <a className={styles.credit} href="https://www.openstreetmap.org/copyright"
          target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a>
      </div>
      {failed && <div role="status" className={styles.top}>
        <span>Map unavailable</span>
        {layer && <button type="button" className="min-h-11 underline" onClick={() => layer.tiles.redraw()}>Retry map</button>}
      </div>}
      {active && <>
        <div className={styles.choice} aria-live="polite">
          <div>
            <span>{active === points[0] && 'Closest stop · '}{active.title}</span>
            <strong>{active.name}</strong>
            <span>{displayDistance(active.distance, !exact)} straight line from {origin}</span>
          </div>
          {directions && <a target="_blank" rel="noopener noreferrer"
            href={'https://www.google.com/maps/dir/?' + directions}>
            Walking minutes in Google Maps ↗
          </a>}
        </div>
        <p className={styles.hint}>{directions
          ? `Pick a place, then open Google Maps in a new tab to see the walking minutes from the ${origin}.`
          : 'Pick a place to see how far away it is.'}</p>
        <div role="group" aria-label="Nearest places" className={styles.options}>
          {points.map(({ kind }) => <button key={kind} type="button" aria-pressed={kind === active.kind}
            onClick={() => {
              select(kind);
              container.current?.scrollIntoView({ block: 'nearest' });
            }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d={icons[kind]} /></svg>
            {labels[kind]}
          </button>)}
        </div>
        <a href="/vienna-supermarkets.json" className={styles.download} download>Supermarkets · OpenStreetMap · ODbL</a>
      </>}
    </div>
  );
}
