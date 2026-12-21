import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { DISTRICT_CENTROIDS } from '@/lib/district-centroids';
import { districts } from '@/lib/district-names';
import { icons } from '@/lib/place-icons';
import {
  kinds, layers, profileKeys, stations, vertices, type Assessment, type Kind, type Profile, type Zone,
} from '@/lib/location-score';
import type { Pin } from './LocationExplorer';
import styles from './location.module.css';

const paths = {
  ...icons, primary: icons.primary_school, secondary: icons.primary_school, university: icons.primary_school,
  gp: 'M12 5v14M5 12h14', pool: 'M2 12q3-3 5 0t5 0 5 0 5 0M2 18q3-3 5 0t5 0 5 0 5 0M7 10V4h3m4 6V4h3',
  taxi: 'M3 11l2-6h14l2 6v7H3zM3 11h18M7 15h1m8 0h1M5 18v2m14-2v2M10 3h4',
  library: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
};
const palette = ['#d46849', '#eea355', '#f4d774', '#96cf99', '#39ae97', '#007568'];
const thresholds = [0, 40, 50, 60, 70, 80];
const pollutants = { no2: 'NO₂', pm25: 'PM2.5', pm10: 'PM10' };
const point = ({ lat, lon }: { lat: number; lon: number }): L.LatLngTuple => [lat, lon];

function overview(map: L.Map, air = false) {
  if (air) {
    map.fitBounds(stations.map(point), { paddingTopLeft: [28, 86], paddingBottomRight: [78, 90], animate: false });
  } else {
    map.fitBounds([[48.125, 16.205], [48.295, 16.55]], { padding: [12, 12], animate: false });
  }
}

function label(text: string) {
  const node = document.createElement('span');
  node.textContent = text;
  return node;
}

type Props = {
  zones: Zone[];
  pin: Pin;
  example: boolean;
  score: number;
  profile: Profile;
  result: Assessment;
  highlight?: { kind: Kind };
  select: (pin: Pin) => void;
};

export default function LocationMap({ zones, pin, example, score, profile, result, select, highlight }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map>();
  const [mode, setMode] = useState<'heat' | 'air' | 'plain'>('heat');
  const [pollutant, setPollutant] = useState<keyof typeof pollutants>('no2');
  const [places, setPlaces] = useState<Kind | 'nearest' | 'none'>('nearest');
  const [zoom, setZoom] = useState(11);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = container.current!;
    const scene = L.map(node, {
      zoomControl: false, attributionControl: false, preferCanvas: true, zoomSnap: 0.25,
      minZoom: 10, maxZoom: 18, maxBounds: [[47.98, 15.95], [48.45, 16.8]],
    });
    scene.on('zoomend', () => setZoom(scene.getZoom()));
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png')
      .on('load', () => setFailed(!node.querySelector('.leaflet-tile-loaded'))).addTo(scene);
    overview(scene);
    setMap(scene);
    const observer = new ResizeObserver(() => scene.invalidateSize({ pan: false }));
    observer.observe(node);
    return () => {
      observer.disconnect();
      scene.remove();
    };
  }, []);

  useEffect(() => {
    if (!map || example) return;
    setMode(current => current === 'air' ? 'heat' : current);
    const level = pin.precision === 'district' ? 12 : pin.precision === 'street' ? 14 : 15;
    map.setView(point(pin), pin.label ? level : Math.max(14, map.getZoom()), { animate: false });
  }, [map, pin, example]);

  useEffect(() => {
    if (!map || mode !== 'heat') return;
    const heat = L.layerGroup().addTo(map);
    const index = profileKeys.indexOf(profile);
    for (const [lat, lon, code, ...totals] of zones) {
      const value = totals[index];
      const color = palette[thresholds.filter(t => t <= value).length - 1];
      L.polygon(vertices(lat, lon), { fillColor: color, fillOpacity: 0.8, weight: 0.6,
        color: '#fff', opacity: 0.55, smoothFactor: 0 })
        .bindTooltip(code + ' Wien · ' + value + ' / 100', { sticky: true })
        .on('click', () => select({ lat, lon, code })).addTo(heat);
    }
    return () => { heat.remove(); };
  }, [map, zones, mode, profile, select]);

  useEffect(() => {
    if (!map || mode !== 'heat' || zoom >= 14) return;
    const names = L.layerGroup().addTo(map);
    const used: L.Point[] = [map.project(point(pin))];
    for (const [code, centre] of Object.entries(DISTRICT_CENTROIDS)) {
      const here = map.project(point(centre));
      if (used.some(p => Math.abs(here.x - p.x) < 116 && Math.abs(here.y - p.y) < 42)) continue;
      used.push(here);
      const name = districts[Number(code.slice(1, 3)) - 1];
      const icon = L.divIcon({ className: styles.district, iconSize: [112, 22], html: label(name) });
      L.marker(point(centre), { icon, interactive: false, keyboard: false }).addTo(names);
    }
    return () => { names.remove(); };
  }, [map, mode, zoom, pin]);

  useEffect(() => {
    if (!map || mode !== 'air') return;
    const monitors = L.layerGroup().addTo(map);
    for (const station of stations) {
      const level = station[pollutant];
      if (level === null) continue;
      const reduced = station.name === 'Stadlau';
      const text = station.name + ' · 2025 · NO₂ ' + station.no2 +
        (station.pm25 === null ? '' : ' · PM2.5 ' + station.pm25 + ' · PM10 ' + station.pm10) +
        ' µg/m³' + (reduced ? ' · Reduced PM10 coverage' : '');
      const icon = L.divIcon({ className: styles.station, iconSize: [30, 30],
        html: label(String(level) + (reduced && pollutant === 'pm10' ? '*' : '')) });
      L.marker(point(station), { icon, title: text })
        .bindPopup(label(text), { autoPanPaddingTopLeft: [12, 80], autoPanPaddingBottomRight: [12, 80] }).addTo(monitors);
    }
    return () => { monitors.remove(); };
  }, [map, mode, pollutant]);

  useEffect(() => {
    if (!map || mode === 'air') return;
    const icon = L.divIcon({ className: styles.pin, iconSize: [48, 48], iconAnchor: [24, 53], html: label(String(score)) });
    const marker = L.marker(point(pin), { icon, zIndexOffset: 1000, title: 'Zoom to selected location' })
      .on('click', () => map.setView(point(pin), 15)).addTo(map);
    return () => { marker.remove(); };
  }, [map, pin, score, mode]);

  useEffect(() => {
    if (!map || !highlight) return;
    setMode('plain');
    setPlaces(highlight.kind);
    const { point: destination } = result.nearby[highlight.kind];
    map.fitBounds([point(pin), point(destination)], { padding: [54, 80], maxZoom: 16, animate: false });
  }, [map, pin, highlight, result]);

  useEffect(() => {
    if (!map || mode === 'air' || places === 'none') return;
    const markers = L.layerGroup().addTo(map);
    const scene = map;
    function draw() {
      markers.clearLayers();
      const bounds = scene.getBounds().pad(0.1);
      const detail = scene.getZoom() >= 14;
      if (places === 'nearest' && !detail) return;
      for (const kind of kinds) {
        if (places !== 'nearest' && places !== kind) continue;
        const closest = result.nearby[kind].point;
        const icon = L.divIcon({ className: styles.placePin, iconSize: [30, 30],
          html: '<svg viewBox="0 0 24 24"><path d="' + paths[kind] + '"/></svg>' });
        for (const site of places === 'nearest' ? [closest] : layers[kind].points) {
          if (!bounds.contains(point(site))) continue;
          const name = layers[kind].label + ' · ' + site.name;
          const marker = detail || site === closest
            ? L.marker(point(site), { icon, title: name, zIndexOffset: site === closest ? 500 : 0 })
            : L.circleMarker(point(site), { radius: 5, color: 'white', weight: 1.5, fillColor: '#283e68', fillOpacity: 1 });
          // A popup belongs to the map so a pan can redraw the visible markers without closing it.
          const show = () => L.popup({ autoPanPaddingTopLeft: [16, 86], autoPanPaddingBottomRight: [16, 80] })
            .setLatLng(point(site)).setContent(label(name)).openOn(scene);
          marker.on('click', show).addTo(markers);
        }
      }
    }
    draw();
    map.on('moveend', draw);
    return () => {
      map.closePopup();
      map.off('moveend', draw);
      markers.remove();
    };
  }, [map, mode, places, result, profile]);

  return <>
    <div ref={container} className={styles.canvas} data-mode={mode} data-detail={zoom >= 14} aria-label="Interactive Vienna map" />
    <div className={styles.toolbar}>
      <button aria-pressed={mode === 'heat'} onClick={() => setMode(mode === 'heat' ? 'plain' : 'heat')}>Heat map</button>
      <button aria-pressed={mode === 'air'} onClick={() => {
        if (map) overview(map, mode !== 'air');
        setMode(mode === 'air' ? 'heat' : 'air');
      }}>Air levels</button>
      {mode === 'air' ? <select aria-label="Pollutant" value={pollutant}
        onChange={event => setPollutant(event.target.value as keyof typeof pollutants)}>
        {Object.entries(pollutants).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select> : <select aria-label="Places on map" value={places}
        onChange={event => setPlaces(event.target.value as typeof places)}>
        <option value="nearest">Nearest places</option>
        <option value="none">Hide places</option>
        {kinds.map(k => <option key={k} value={k}>{layers[k].label}</option>)}
      </select>}
    </div>
    <div className={styles.tools}>
      <button aria-label="Zoom in" onClick={() => map?.zoomIn()}>+</button>
      <button aria-label="Zoom out" onClick={() => map?.zoomOut()}>−</button>
      <button title="Vienna overview" aria-label="Vienna overview" onClick={() => map && overview(map, mode === 'air')}>
        <svg viewBox="0 0 24 24"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>
      </button>
      <button title="Show selected location" aria-label="Show selected location" onClick={() => {
        if (mode === 'air') setMode('heat');
        map?.setView(point(pin), 15);
      }}>
        <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3"/><circle cx="12" cy="12" r="1"/></svg>
      </button>
    </div>
    {mode === 'heat' && <div className={styles.legend}>
      <strong>{profile} score</strong> · Select a zone
      <div>{palette.map((color, i) => <span key={color} style={{ borderColor: color }}>{thresholds[i]}+</span>)}</div>
    </div>}
    {mode === 'air' && <div className={styles.legend}>
      <strong>{pollutants[pollutant]}</strong> · 2025 annual mean · µg/m³
      {pollutant === 'pm10' && <p>* Reduced data coverage</p>}
    </div>}
    <div className={styles.credit}>{failed && 'Base map unavailable · '}
      <a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> · Stadt Wien
    </div>
  </>;
}
