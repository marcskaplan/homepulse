import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  Camera,
  Car,
  ChevronDown,
  ChevronUp,
  CloudRain,
  ExternalLink,
  Film,
  Flame,
  Home,
  Link2,
  Loader2,
  LocateFixed,
  MapPin,
  Maximize2,
  Navigation,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Satellite,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  Video,
  Wind,
  X,
} from 'lucide-react';
import PlacesAutocompleteInput from './PlacesAutocompleteInput.jsx';
import WebcamPlayerModal from './WebcamPlayerModal.jsx';
import {
  fetchAndMergeCaltransWebcams,
  isCaltransImageHost,
  isCaltransUnavailableImage,
} from '../lib/caltransClient.js';
import { fetchCaltransRoadConditions } from '../lib/caltransRoadConditions.js';

const NEXRAD_FRAMES = [
  { label: '-50m', layer: 'nexrad-n0q-900913-m50m' },
  { label: '-45m', layer: 'nexrad-n0q-900913-m45m' },
  { label: '-40m', layer: 'nexrad-n0q-900913-m40m' },
  { label: '-35m', layer: 'nexrad-n0q-900913-m35m' },
  { label: '-30m', layer: 'nexrad-n0q-900913-m30m' },
  { label: '-25m', layer: 'nexrad-n0q-900913-m25m' },
  { label: '-20m', layer: 'nexrad-n0q-900913-m20m' },
  { label: '-15m', layer: 'nexrad-n0q-900913-m15m' },
  { label: '-10m', layer: 'nexrad-n0q-900913-m10m' },
  { label: '-5m', layer: 'nexrad-n0q-900913-m05m' },
  { label: 'Now', layer: 'nexrad-n0q-900913' },
];

const WEATHER_LAYERS = [
  { id: 'nexrad', label: 'NOAA NEXRAD', shortLabel: 'NEXRAD', icon: CloudRain },
  { id: 'rainviewer', label: 'RainViewer Radar', shortLabel: 'RainViewer', icon: CloudRain },
  { id: 'goes', label: 'GOES Satellite', shortLabel: 'GOES', icon: Satellite },
  { id: 'none', label: 'None', shortLabel: 'None', icon: MapPin },
];

const DEFAULT_HOME_ZOOM = 14;

function formatDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return '—';
  const mins = Math.round(totalSeconds / 60);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem === 0 ? `${hrs} hr` : `${hrs} hr ${rem} min`;
}

function formatMiles(meters) {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  const miles = meters / 1609.344;
  return miles >= 10 ? `${miles.toFixed(1)} mi` : `${miles.toFixed(2)} mi`;
}

function parseDurSec(durStr) {
  if (typeof durStr !== 'string') return null;
  const m = durStr.match(/^(\d+(?:\.\d+)?)s$/);
  return m ? Math.round(Number(m[1])) : null;
}

function formatUnixTime(sec) {
  if (!sec) return '';
  return new Date(sec * 1000).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function MapOverlaysAndRoute({
  layerType,
  radarHost,
  radarPath,
  nexradLayer,
  opacity,
  showTraffic,
  encodedPolyline,
  viewport,
  homePosition,
  recenterTick = 0,
  theme = 'light',
}) {
  const map = useMap('weather-radar-map');
  const mapsLib = useMapsLibrary('maps');
  const geometryLib = useMapsLibrary('geometry');
  const overlayRef = useRef(null);
  const trafficRef = useRef(null);

  // Weather image tile overlay (with overzoom upscaling so RainViewer never requests z > 7)
  useEffect(() => {
    if (!map || !window.google?.maps?.Size) return undefined;

    if (overlayRef.current) {
      const idx = map.overlayMapTypes.getArray().indexOf(overlayRef.current);
      if (idx >= 0) map.overlayMapTypes.removeAt(idx);
      overlayRef.current = null;
    }

    let buildTileUrl = null;
    let overlayName = '';
    let maxNativeZoom = 12;
    let maxDisplayZoom = 16;

    if (layerType === 'rainviewer' && radarHost && radarPath) {
      buildTileUrl = (x, y, z) =>
        `${radarHost}${radarPath}/256/${z}/${x}/${y}/2/1_1.png`;
      overlayName = 'RainViewer Radar';
      maxNativeZoom = 7;
      maxDisplayZoom = 12;
    } else if (layerType === 'nexrad' && nexradLayer) {
      buildTileUrl = (x, y, z) =>
        `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/${nexradLayer}/${z}/${x}/${y}.png`;
      overlayName = 'NOAA NEXRAD';
      maxNativeZoom = 12;
      maxDisplayZoom = 16;
    } else if (layerType === 'goes') {
      buildTileUrl = (x, y, z) =>
        `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes-east-ir-4km-900913/${z}/${x}/${y}.png`;
      overlayName = 'GOES Infrared';
      maxNativeZoom = 12;
      maxDisplayZoom = 16;
    }

    if (!buildTileUrl) return undefined;

    const tileLayer = {
      name: overlayName,
      tileSize: new window.google.maps.Size(256, 256),
      minZoom: 2,
      maxZoom: maxDisplayZoom,
      getTile(coord, zoom, ownerDocument) {
        const div = ownerDocument.createElement('div');
        div.style.width = '256px';
        div.style.height = '256px';
        div.style.overflow = 'hidden';
        div.style.position = 'relative';
        div.style.pointerEvents = 'none';

        if (!coord || zoom < 2 || zoom > maxDisplayZoom) return div;
        const numTiles = 1 << zoom;
        if (coord.y < 0 || coord.y >= numTiles) return div;

        const normX = ((coord.x % numTiles) + numTiles) % numTiles;
        const fetchZoom = Math.min(zoom, maxNativeZoom);
        const scale = 1 << (zoom - fetchZoom);
        const tileX = Math.floor(normX / scale);
        const tileY = Math.floor(coord.y / scale);
        const offsetX = (normX - tileX * scale) * 256;
        const offsetY = (coord.y - tileY * scale) * 256;

        const img = ownerDocument.createElement('img');
        img.src = buildTileUrl(tileX, tileY, fetchZoom);
        img.alt = '';
        img.draggable = false;
        img.style.width = `${256 * scale}px`;
        img.style.height = `${256 * scale}px`;
        img.style.maxWidth = 'none';
        img.style.display = 'block';
        img.style.opacity = String(opacity);
        img.style.transform = `translate(${-offsetX}px, ${-offsetY}px)`;
        img.onerror = () => {
          img.style.display = 'none';
        };

        div.appendChild(img);
        return div;
      },
      releaseTile() {},
    };

    map.overlayMapTypes.push(tileLayer);
    overlayRef.current = tileLayer;

    return () => {
      if (overlayRef.current) {
        const idx = map.overlayMapTypes.getArray().indexOf(overlayRef.current);
        if (idx >= 0) map.overlayMapTypes.removeAt(idx);
        overlayRef.current = null;
      }
    };
  }, [map, layerType, radarHost, radarPath, nexradLayer, opacity]);

  // Google Live Traffic layer
  useEffect(() => {
    if (!map || !mapsLib) return undefined;
    if (!showTraffic) {
      if (trafficRef.current) {
        trafficRef.current.setMap(null);
        trafficRef.current = null;
      }
      return undefined;
    }
    const traffic = new mapsLib.TrafficLayer();
    traffic.setMap(map);
    trafficRef.current = traffic;
    return () => {
      traffic.setMap(null);
      if (trafficRef.current === traffic) trafficRef.current = null;
    };
  }, [map, mapsLib, showTraffic]);

  // Route polyline + fitBounds
  useEffect(() => {
    if (!map || !geometryLib || !encodedPolyline) return undefined;
    const path = geometryLib.encoding.decodePath(encodedPolyline);
    const polyline = new window.google.maps.Polyline({
      path,
      map,
      strokeColor: theme === 'dark' ? '#38bdf8' : '#0284c7',
      strokeOpacity: 0.94,
      strokeWeight: 5,
    });

    if (viewport?.low && viewport?.high) {
      map.fitBounds(
        {
          south: viewport.low.latitude,
          west: viewport.low.longitude,
          north: viewport.high.latitude,
          east: viewport.high.longitude,
        },
        48
      );
    } else if (path.length > 0 && window.google?.maps?.LatLngBounds) {
      const bounds = new window.google.maps.LatLngBounds();
      path.forEach((pt) => bounds.extend(pt));
      map.fitBounds(bounds, 48);
    }

    return () => polyline.setMap(null);
  }, [map, geometryLib, encodedPolyline, viewport, theme]);

  // Re-center gently if no active route and home coords change or recenter requested
  useEffect(() => {
    if (!map || encodedPolyline || !homePosition) return;
    map.panTo(homePosition);
    if (recenterTick > 0) {
      map.setZoom(DEFAULT_HOME_ZOOM);
    }
  }, [map, homePosition.lat, homePosition.lng, encodedPolyline, recenterTick]);

  return null;
}

function geoJsonGeometryToPaths(geometry) {
  if (!geometry?.type || !Array.isArray(geometry?.coordinates)) return [];
  const toRing = (ring) =>
    (Array.isArray(ring) ? ring : [])
      .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
      .map((pt) => ({ lat: pt[1], lng: pt[0] }));
  if (geometry.type === 'Polygon') {
    const outer = toRing(geometry.coordinates[0]);
    return outer.length >= 3 ? [outer] : [];
  }
  if (geometry.type === 'MultiPolygon') {
    const out = [];
    for (const poly of geometry.coordinates) {
      if (!Array.isArray(poly) || !poly[0]) continue;
      const outer = toRing(poly[0]);
      if (outer.length >= 3) out.push(outer);
    }
    return out;
  }
  return [];
}

function smokeOpacityForClass(cls) {
  const s = String(cls || '').toLowerCase();
  if (s.includes('heavy') || s.includes('105') || s.includes('27')) return 0.34;
  if (s.includes('medium') || s.includes('25')) return 0.24;
  return 0.14;
}

function aqiBadgeStyle(level) {
  if (level === 'good') return { background: 'rgba(16,185,129,0.16)', color: '#10b981', borderColor: 'rgba(16,185,129,0.35)' };
  if (level === 'moderate') return { background: 'rgba(245,158,11,0.16)', color: '#f59e0b', borderColor: 'rgba(245,158,11,0.35)' };
  if (level === 'sensitive' || level === 'unhealthy') {
    return { background: 'rgba(249,115,22,0.18)', color: '#f97316', borderColor: 'rgba(249,115,22,0.4)' };
  }
  if (level === 'very_unhealthy' || level === 'hazardous') {
    return { background: 'rgba(225,29,72,0.18)', color: '#f43f5e', borderColor: 'rgba(225,29,72,0.4)' };
  }
  return { background: 'var(--bg-surface-2)', color: 'var(--text-muted)', borderColor: 'var(--border-subtle)' };
}

function HazardPolygonsOverlay({ visible, firePerimeters = [], smokePlumes = [] }) {
  const map = useMap('weather-radar-map');

  useEffect(() => {
    if (!map || !visible || !window.google?.maps?.Polygon) return undefined;
    const polys = [];

    for (const smoke of smokePlumes) {
      const paths = geoJsonGeometryToPaths(smoke.geometry);
      const fillOpacity = smokeOpacityForClass(smoke.smokeClass);
      for (const path of paths) {
        polys.push(
          new window.google.maps.Polygon({
            paths: path,
            map,
            strokeColor: '#94a3b8',
            strokeOpacity: 0.45,
            strokeWeight: 1,
            fillColor: '#f59e0b',
            fillOpacity,
            clickable: false,
            zIndex: 2,
          })
        );
      }
    }

    for (const perim of firePerimeters) {
      const paths = geoJsonGeometryToPaths(perim.geometry);
      for (const path of paths) {
        polys.push(
          new window.google.maps.Polygon({
            paths: path,
            map,
            strokeColor: '#dc2626',
            strokeOpacity: 0.85,
            strokeWeight: 2,
            fillColor: '#ef4444',
            fillOpacity: 0.28,
            clickable: false,
            zIndex: 4,
          })
        );
      }
    }

    return () => {
      for (const p of polys) p.setMap(null);
    };
  }, [map, visible, firePerimeters, smokePlumes]);

  return null;
}

function RouteWebcamMapController({
  encodedPolyline,
  originLatLng,
  homePosition,
  cameras = [],
  fitTick = 0,
  theme = 'light',
}) {
  const map = useMap('route-webcam-map');
  const geometryLib = useMapsLibrary('geometry');
  const polylineRef = useRef(null);

  useEffect(() => {
    if (!map || !geometryLib || !encodedPolyline) {
      if (polylineRef.current) {
        polylineRef.current.setMap(null);
        polylineRef.current = null;
      }
      return undefined;
    }
    const path = geometryLib.encoding.decodePath(encodedPolyline);
    const polyline = new window.google.maps.Polyline({
      path,
      map,
      strokeColor: theme === 'dark' ? '#38bdf8' : '#0284c7',
      strokeOpacity: 0.92,
      strokeWeight: 4,
    });
    polylineRef.current = polyline;
    return () => {
      polyline.setMap(null);
      if (polylineRef.current === polyline) polylineRef.current = null;
    };
  }, [map, geometryLib, encodedPolyline, theme]);

  useEffect(() => {
    if (!map || !window.google?.maps?.LatLngBounds) return;
    const bounds = new window.google.maps.LatLngBounds();
    let hasPoint = false;
    if (homePosition && Number.isFinite(homePosition.lat) && Number.isFinite(homePosition.lng)) {
      bounds.extend(homePosition);
      hasPoint = true;
    }
    if (originLatLng && Number.isFinite(originLatLng.lat) && Number.isFinite(originLatLng.lng)) {
      bounds.extend(originLatLng);
      hasPoint = true;
    }
    if (geometryLib && encodedPolyline) {
      const path = geometryLib.encoding.decodePath(encodedPolyline);
      const step = Math.max(1, Math.floor(path.length / 40));
      for (let i = 0; i < path.length; i += step) {
        bounds.extend(path[i]);
        hasPoint = true;
      }
      if (path.length > 0) bounds.extend(path[path.length - 1]);
    }
    for (const cam of cameras) {
      const lat = Number(cam?.lat);
      const lng = Number(cam?.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        bounds.extend({ lat, lng });
        hasPoint = true;
      }
    }
    if (hasPoint) {
      map.fitBounds(bounds, 44);
    }
  }, [map, geometryLib, encodedPolyline, originLatLng?.lat, originLatLng?.lng, homePosition?.lat, homePosition?.lng, cameras.length, fitTick]);

  return null;
}

export default function WeatherRoutesView({
  lakehouseName = 'Lakehouse',
  latitude = 44.3125,
  longitude = -74.1292,
  savedLocations = [],
  user,
  isFamilyViewer = false,
  theme = 'light',
  getAuthHeaders,
  onAddSavedLocation,
  onDeleteSavedLocation,
  onUpdateHomeLocation,
  onSetDefaultStartLocation,
}) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const mapId = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';

  const homePosition = useMemo(
    () => ({ lat: Number(latitude) || 44.3125, lng: Number(longitude) || -74.1292 }),
    [latitude, longitude]
  );

  const biasCenter = useMemo(
    () => ({ latitude: homePosition.lat, longitude: homePosition.lng }),
    [homePosition.lat, homePosition.lng]
  );

  const defaultStartLocation = useMemo(
    () => savedLocations.find((l) => l.isDefault) || savedLocations[0] || null,
    [savedLocations]
  );

  const isDefaultCoords =
    Math.abs(homePosition.lat - 44.3125) < 0.0005 &&
    Math.abs(homePosition.lng - -74.1292) < 0.0005;

  const [authError, setAuthError] = useState('');
  const [apiError, setApiError] = useState('');

  // Home address editor & manual re-center
  const [editingHome, setEditingHome] = useState(false);
  const [homeQuery, setHomeQuery] = useState('');
  const [homePicked, setHomePicked] = useState(null);
  const [savingHome, setSavingHome] = useState(false);
  const [recenterTick, setRecenterTick] = useState(0);

  // Weather layers & animation state
  const [layerType, setLayerType] = useState('nexrad');
  const [showTraffic, setShowTraffic] = useState(true);
  const [showWebcams, setShowWebcams] = useState(true);
  const [opacity, setOpacity] = useState(0.62);
  const [radarData, setRadarData] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [expandedAlertId, setExpandedAlertId] = useState('');
  const [frameIdx, setFrameIdx] = useState(NEXRAD_FRAMES.length - 1);
  const [playing, setPlaying] = useState(false);

  // Route webcams state
  const [routeWebcams, setRouteWebcams] = useState([]);
  const [loadingWebcams, setLoadingWebcams] = useState(false);
  const [webcamSources, setWebcamSources] = useState([]);
  const [webcamRefreshTick, setWebcamRefreshTick] = useState(() => Date.now());
  const [webcamContextLabel, setWebcamContextLabel] = useState('');
  const [webcamLightbox, setWebcamLightbox] = useState(null);
  const [brokenCamIds, setBrokenCamIds] = useState(() => new Set());
  const [newLocDefault, setNewLocDefault] = useState(false);
  const [corridorRoute, setCorridorRoute] = useState(null);
  const [hoveredCamId, setHoveredCamId] = useState(null);
  const [webcamFitTick, setWebcamFitTick] = useState(0);
  const corridorCacheRef = useRef(new Map());

  // Sierra Drive Readiness (Chain Controls / Closures) & Hazards (AQI / Wildfires / Smoke)
  const [hazards, setHazards] = useState(null);
  const [roadConditions, setRoadConditions] = useState(null);
  const [showRoadConditions, setShowRoadConditions] = useState(true);
  const [showFireSmoke, setShowFireSmoke] = useState(true);
  const [showMapOptions, setShowMapOptions] = useState(false);
  const roadReqIdRef = useRef(0);

  // Known locations & traffic matrix
  const [matrixById, setMatrixById] = useState({});
  const [matrixCheckedAt, setMatrixCheckedAt] = useState('');
  const [checkingTraffic, setCheckingTraffic] = useState(false);
  const failedMatrixKeyRef = useRef('');

  // Add Known Location form
  const [newLocName, setNewLocName] = useState('');
  const [newLocQuery, setNewLocQuery] = useState('');
  const [newLocPicked, setNewLocPicked] = useState(null);
  const [savingLoc, setSavingLoc] = useState(false);

  // Active route planner
  const [quickOriginQuery, setQuickOriginQuery] = useState('');
  const [quickOriginPicked, setQuickOriginPicked] = useState(null);
  const [avoidTolls, setAvoidTolls] = useState(false);
  const [avoidHighways, setAvoidHighways] = useState(false);
  const [activeRoute, setActiveRoute] = useState(null);
  const [planningRoute, setPlanningRoute] = useState(false);
  const [showSteps, setShowSteps] = useState(false);
  const [infoOpen, setInfoOpen] = useState(null);
  const failedRouteKeyRef = useRef('');

  useEffect(() => {
    window.gm_authFailure = () => {
      setAuthError(
        'Google Maps authentication failed. Check API key referrer restrictions and enabled Maps JavaScript API.'
      );
    };
    return () => {
      if (window.gm_authFailure) delete window.gm_authFailure;
    };
  }, []);

  // Load RainViewer radar frames & NWS active alerts
  useEffect(() => {
    fetch('/api/weather/radar')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.host) {
          setRadarData(data);
        }
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    fetch(
      `/api/weather/alerts?lat=${encodeURIComponent(homePosition.lat)}&lon=${encodeURIComponent(homePosition.lng)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (Array.isArray(data?.alerts)) setAlerts(data.alerts);
      })
      .catch(() => null);
  }, [homePosition.lat, homePosition.lng]);

  const rainViewerFrames = useMemo(() => {
    if (!radarData) return [];
    return [...(radarData.past || []), ...(radarData.nowcast || [])];
  }, [radarData]);

  const totalFrames = layerType === 'rainviewer' ? rainViewerFrames.length : layerType === 'nexrad' ? NEXRAD_FRAMES.length : 0;

  useEffect(() => {
    if (layerType === 'rainviewer' && rainViewerFrames.length > 0) {
      setFrameIdx(Math.max(0, (radarData?.past?.length || rainViewerFrames.length) - 1));
    } else if (layerType === 'nexrad') {
      setFrameIdx(NEXRAD_FRAMES.length - 1);
    }
    setPlaying(false);
  }, [layerType, rainViewerFrames.length, radarData?.past?.length]);

  useEffect(() => {
    if (!playing || totalFrames <= 1) return undefined;
    const timer = setInterval(() => {
      setFrameIdx((prev) => (prev + 1) % totalFrames);
    }, 650);
    return () => clearInterval(timer);
  }, [playing, totalFrames]);

  const currentRadarFrame =
    layerType === 'rainviewer' ? rainViewerFrames[frameIdx] || rainViewerFrames[rainViewerFrames.length - 1] : null;
  const currentNexradFrame =
    layerType === 'nexrad' ? NEXRAD_FRAMES[frameIdx] || NEXRAD_FRAMES[NEXRAD_FRAMES.length - 1] : null;

  const frameLabel = useMemo(() => {
    if (layerType === 'rainviewer' && currentRadarFrame) {
      const isNowcast = (radarData?.past || []).length > 0 && frameIdx >= radarData.past.length;
      return `${formatUnixTime(currentRadarFrame.time)}${isNowcast ? ' (forecast)' : ''}`;
    }
    if (layerType === 'nexrad' && currentNexradFrame) {
      return `NEXRAD ${currentNexradFrame.label}`;
    }
    if (layerType === 'goes') return 'GOES-East IR (live)';
    return '';
  }, [layerType, currentRadarFrame, currentNexradFrame, radarData, frameIdx]);

  const handleCheckAllTraffic = useCallback(async () => {
    if (!user || savedLocations.length === 0) return;
    const reqKey = JSON.stringify({
      d: homePosition,
      o: savedLocations.map((l) => [l.id, l.latitude, l.longitude]),
    });
    if (failedMatrixKeyRef.current === reqKey) {
      failedMatrixKeyRef.current = '';
    }
    setCheckingTraffic(true);
    setApiError('');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeaders()) };
      const resp = await fetch('/api/routes/matrix', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          origins: savedLocations.slice(0, 10).map((l) => ({
            id: l.id,
            name: l.name,
            latitude: l.latitude,
            longitude: l.longitude,
          })),
          destination: { latitude: homePosition.lat, longitude: homePosition.lng },
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        if (resp.status === 400 || resp.status === 403 || resp.status === 429) {
          failedMatrixKeyRef.current = reqKey;
        }
        setApiError(data?.error || `Could not load live traffic (HTTP ${resp.status}).`);
        return;
      }
      const next = {};
      for (const r of data?.results || []) {
        if (r.id) next[r.id] = r;
      }
      setMatrixById(next);
      setMatrixCheckedAt(data?.checkedAt || new Date().toISOString());
    } catch (err) {
      setApiError(err?.message || 'Could not check live traffic.');
    } finally {
      setCheckingTraffic(false);
    }
  }, [user, savedLocations, homePosition, getAuthHeaders]);

  const webcamReqIdRef = useRef(0);

  const fetchRouteWebcams = useCallback(
    async ({ origin, destination, encodedPolyline = '', label = '' }) => {
      if (!user || !origin || !destination) return;
      const oLat = Number(origin.latitude ?? origin.lat);
      const oLng = Number(origin.longitude ?? origin.lng);
      const dLat = Number(destination.latitude ?? destination.lat);
      const dLng = Number(destination.longitude ?? destination.lng);
      if (!Number.isFinite(oLat) || !Number.isFinite(oLng) || !Number.isFinite(dLat) || !Number.isFinite(dLng)) {
        return;
      }
      const reqId = ++webcamReqIdRef.current;
      setLoadingWebcams(true);
      setWebcamContextLabel(label || 'Start');
      try {
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeaders()) };
        const resp = await fetch('/api/routes/webcams', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            origin: { latitude: oLat, longitude: oLng },
            destination: { latitude: dLat, longitude: dLng },
            encodedPolyline,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (reqId !== webcamReqIdRef.current) return;
        if (resp.ok && Array.isArray(data?.cameras)) {
          const initialSources = Array.isArray(data.sourcesChecked) ? data.sourcesChecked : [];
          setRouteWebcams(data.cameras);
          setWebcamSources(initialSources);
          setBrokenCamIds(new Set());
          setWebcamRefreshTick(Date.now());

          if (Array.isArray(data.clientCaltransDistricts) && data.clientCaltransDistricts.length > 0) {
            const merged = await fetchAndMergeCaltransWebcams({
              districts: data.clientCaltransDistricts,
              origin: { lat: oLat, lng: oLng },
              destination: { lat: dLat, lng: dLng },
              encodedPolyline,
              existingCameras: data.cameras,
              maxCameras: 12,
            });
            if (reqId !== webcamReqIdRef.current) return;
            if (merged.addedSources.length > 0) {
              setRouteWebcams(merged.cameras);
              setWebcamSources(Array.from(new Set([...initialSources, ...merged.addedSources])));
              setBrokenCamIds(new Set());
              setWebcamRefreshTick(Date.now());
            }
          }
        }
      } catch {
        // fail soft for public webcams
      } finally {
        if (reqId === webcamReqIdRef.current) {
          setLoadingWebcams(false);
        }
      }
    },
    [user, getAuthHeaders]
  );

  // Auto-load real driving corridor + webcams between saved default Start From and Home when no active route is shown
  useEffect(() => {
    if (!user || !defaultStartLocation || activeRoute) return undefined;
    let cancelled = false;
    const oLat = Number(defaultStartLocation.latitude);
    const oLng = Number(defaultStartLocation.longitude);
    const cacheKey = `${defaultStartLocation.id}:${oLat.toFixed(4)},${oLng.toFixed(4)}->${homePosition.lat.toFixed(4)},${homePosition.lng.toFixed(4)}`;

    const run = async () => {
      let cached = corridorCacheRef.current.get(cacheKey);
      if (!cached) {
        let encodedPolyline = '';
        let viewport = null;
        try {
          const headers = { 'Content-Type': 'application/json', ...(await getAuthHeaders()) };
          const resp = await fetch('/api/routes/plan', {
            method: 'POST',
            headers,
            body: JSON.stringify({
              origin: { latitude: oLat, longitude: oLng },
              destination: { latitude: homePosition.lat, longitude: homePosition.lng },
              travelMode: 'DRIVE',
            }),
          });
          if (resp.ok) {
            const data = await resp.json().catch(() => ({}));
            const r0 = data?.routes?.[0];
            encodedPolyline = r0?.polyline?.encodedPolyline || '';
            viewport = r0?.viewport || null;
          }
        } catch {
          // fail soft to straight-line corridor
        }
        cached = {
          encodedPolyline,
          viewport,
          originLatLng: { lat: oLat, lng: oLng },
          label: defaultStartLocation.name,
        };
        corridorCacheRef.current.set(cacheKey, cached);
      }
      if (cancelled) return;
      setCorridorRoute(cached);
      fetchRouteWebcams({
        origin: { latitude: oLat, longitude: oLng },
        destination: homePosition,
        encodedPolyline: cached.encodedPolyline,
        label: defaultStartLocation.name,
      });
    };

    run();
    return () => {
      cancelled = true;
    };
  }, [
    user,
    defaultStartLocation?.id,
    defaultStartLocation?.latitude,
    defaultStartLocation?.longitude,
    defaultStartLocation?.name,
    homePosition.lat,
    homePosition.lng,
    activeRoute,
    getAuthHeaders,
    fetchRouteWebcams,
  ]);

  const computeRoute = useCallback(
    async (originObj, label) => {
      if (!user) {
        setApiError('Sign in with Google to calculate live traffic routes.');
        return;
      }
      const reqKey = JSON.stringify({ originObj, homePosition, avoidTolls, avoidHighways });
      if (failedRouteKeyRef.current === reqKey) {
        failedRouteKeyRef.current = '';
      }
      setPlanningRoute(true);
      setApiError('');
      setShowSteps(false);
      try {
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeaders()) };
        const resp = await fetch('/api/routes/plan', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            origin: originObj,
            destination: { latitude: homePosition.lat, longitude: homePosition.lng },
            travelMode: 'DRIVE',
            avoidTolls,
            avoidHighways,
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (resp.status === 400 || resp.status === 403 || resp.status === 429) {
            failedRouteKeyRef.current = reqKey;
          }
          setApiError(data?.error || `Could not plan route (HTTP ${resp.status}).`);
          return;
        }
        const route = data?.routes?.[0];
        if (!route) {
          setApiError('No driving route found for that origin.');
          return;
        }
        const durSec = parseDurSec(route.duration);
        const staticSec = parseDurSec(route.staticDuration);
        const delaySec = durSec !== null && staticSec !== null ? Math.max(0, durSec - staticSec) : 0;
        const steps = (route.legs || []).flatMap((leg) =>
          (leg.steps || []).map((st) => ({
            instruction: st?.navigationInstruction?.instructions || '',
            distanceMeters: Number(st?.distanceMeters) || 0,
            durationSec: parseDurSec(st?.staticDuration),
          }))
        );
        const originLatLng =
          Number.isFinite(Number(originObj.latitude)) && Number.isFinite(Number(originObj.longitude))
            ? { lat: Number(originObj.latitude), lng: Number(originObj.longitude) }
            : null;
        const polylineStr = route.polyline?.encodedPolyline || '';
        const routeLabel = label || 'Selected origin';
        setActiveRoute({
          label: routeLabel,
          originLatLng,
          description: route.description || '',
          distanceMeters: Number(route.distanceMeters) || 0,
          durationSeconds: durSec,
          staticDurationSeconds: staticSec,
          delaySeconds: delaySec,
          encodedPolyline: polylineStr,
          viewport: route.viewport || null,
          steps: steps.filter((s) => s.instruction),
          mapsUrl: originLatLng
            ? `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(`${originLatLng.lat},${originLatLng.lng}`)}&destination=${encodeURIComponent(`${homePosition.lat},${homePosition.lng}`)}&travelmode=driving`
            : `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${homePosition.lat},${homePosition.lng}`)}&travelmode=driving`,
        });
        if (originLatLng) {
          fetchRouteWebcams({
            origin: { latitude: originLatLng.lat, longitude: originLatLng.lng },
            destination: homePosition,
            encodedPolyline: polylineStr,
            label: routeLabel,
          });
        }
      } catch (err) {
        setApiError(err?.message || 'Could not calculate route.');
      } finally {
        setPlanningRoute(false);
      }
    },
    [user, homePosition, avoidTolls, avoidHighways, getAuthHeaders, fetchRouteWebcams]
  );

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setApiError('Location services are not available in this browser.');
      return;
    }
    setPlanningRoute(true);
    setApiError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        computeRoute(
          { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
          'Current Location'
        );
      },
      () => {
        setPlanningRoute(false);
        setApiError('Could not read your current location. Check browser location permissions.');
      },
      { timeout: 10000 }
    );
  };

  const handleSaveNewLocation = async (e) => {
    e.preventDefault();
    if (!newLocPicked || !onAddSavedLocation) return;
    setSavingLoc(true);
    setApiError('');
    try {
      const ok = await onAddSavedLocation({
        name: (newLocName.trim() || newLocPicked.label || 'Saved Spot').slice(0, 60),
        address: newLocPicked.address.slice(0, 240),
        placeId: newLocPicked.placeId || '',
        latitude: newLocPicked.latitude,
        longitude: newLocPicked.longitude,
        isDefault: newLocDefault || savedLocations.length === 0,
      });
      if (ok) {
        setNewLocName('');
        setNewLocQuery('');
        setNewLocPicked(null);
        setNewLocDefault(false);
      }
    } finally {
      setSavingLoc(false);
    }
  };

  const handleSaveHomeLocation = async (e) => {
    e.preventDefault();
    if (!homePicked || !onUpdateHomeLocation) return;
    setSavingHome(true);
    setApiError('');
    try {
      await onUpdateHomeLocation({
        latitude: homePicked.latitude,
        longitude: homePicked.longitude,
      });
      setActiveRoute(null);
      setMatrixById({});
      setMatrixCheckedAt('');
      setHomePicked(null);
      setHomeQuery('');
      setEditingHome(false);
      setRecenterTick((t) => t + 1);
    } finally {
      setSavingHome(false);
    }
  };

  const handleSetSavedAsHome = async (loc) => {
    if (!loc || !onUpdateHomeLocation) return;
    setSavingHome(true);
    setApiError('');
    try {
      await onUpdateHomeLocation({
        latitude: loc.latitude,
        longitude: loc.longitude,
        removeSavedLocationId: loc.id,
      });
      setActiveRoute(null);
      setMatrixById({});
      setMatrixCheckedAt('');
      setInfoOpen(null);
      setRecenterTick((t) => t + 1);
    } finally {
      setSavingHome(false);
    }
  };

  const bannerError = authError || apiError;
  const visibleWebcams = useMemo(
    () => routeWebcams.filter((c) => !brokenCamIds.has(c.id)),
    [routeWebcams, brokenCamIds]
  );
  const routeMapPolyline = activeRoute?.encodedPolyline || corridorRoute?.encodedPolyline || '';
  const routeMapOrigin =
    activeRoute?.originLatLng ||
    corridorRoute?.originLatLng ||
    (defaultStartLocation
      ? { lat: Number(defaultStartLocation.latitude), lng: Number(defaultStartLocation.longitude) }
      : null);
  const routeMapOriginLabel =
    activeRoute?.label || corridorRoute?.label || defaultStartLocation?.name || 'Start';

  // Load AQI, active wildfires, fire perimeters, and smoke forecast
  useEffect(() => {
    let cancelled = false;
    fetch(
      `/api/weather/hazards?lat=${encodeURIComponent(homePosition.lat)}&lon=${encodeURIComponent(homePosition.lng)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setHazards(data);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [homePosition.lat, homePosition.lng]);

  // Load live Caltrans Chain Controls & Active Closures directly via CORS
  useEffect(() => {
    const reqId = ++roadReqIdRef.current;
    fetchCaltransRoadConditions({
      origin: routeMapOrigin,
      destination: homePosition,
      encodedPolyline: routeMapPolyline,
    })
      .then((res) => {
        if (reqId === roadReqIdRef.current) setRoadConditions(res);
      })
      .catch(() => {
        if (reqId === roadReqIdRef.current) setRoadConditions(null);
      });
  }, [
    homePosition.lat,
    homePosition.lng,
    routeMapOrigin?.lat,
    routeMapOrigin?.lng,
    routeMapPolyline,
  ]);

  const roadMarkers = useMemo(() => {
    if (!roadConditions?.applicable) return [];
    return [
      ...(roadConditions.chainControls || []),
      ...(roadConditions.closures || []),
      ...(roadConditions.nearbyPasses || []),
    ];
  }, [roadConditions]);

  const activeWildfires100 = useMemo(
    () =>
      (hazards?.wildfires || []).filter(
        (w) => w.distanceMiles <= 100 && w.categoryCode !== 'RX'
      ),
    [hazards]
  );

  const prescribedBurns100 = useMemo(
    () =>
      (hazards?.wildfires || []).filter(
        (w) => w.distanceMiles <= 100 && w.categoryCode === 'RX'
      ),
    [hazards]
  );

  const activeOverlayCount =
    (showTraffic ? 1 : 0) +
    (user && showWebcams ? 1 : 0) +
    (roadConditions?.applicable && showRoadConditions ? 1 : 0) +
    (showFireSmoke ? 1 : 0);

  const content = (
    <div className="space-y-4 sm:space-y-5">
      {/* Visible Maps/Routes error banner */}
      {bannerError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--error-border)] bg-[var(--error-bg)] px-4 py-3 text-xs text-[var(--error-text)] flex items-center justify-between gap-3"
        >
          <span>{bannerError}</span>
          {!authError && (
            <button
              type="button"
              onClick={() => setApiError('')}
              className="text-[var(--error-text)] font-medium hover:underline cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Active NWS Weather Alerts */}
      {alerts.length > 0 && (
        <div className="rounded-2xl border border-[var(--alert-border)] bg-[var(--alert-bg)] p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--alert-title)]">
            <AlertTriangle className="w-4 h-4" />
            <span>Active Weather Alerts ({alerts.length})</span>
          </div>
          <div className="space-y-2">
            {alerts.map((al) => {
              const isOpen = expandedAlertId === al.id;
              return (
                <div key={al.id} className="rounded-xl bg-[var(--bg-surface)]/80 border border-[var(--alert-border)] p-3">
                  <button
                    type="button"
                    onClick={() => setExpandedAlertId(isOpen ? '' : al.id)}
                    className="w-full flex items-start justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--alert-title)]">{al.event}</div>
                      <div className="text-xs text-[var(--alert-text)] mt-0.5">{al.headline}</div>
                      {al.ends && (
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          Until {new Date(al.ends).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                        </div>
                      )}
                    </div>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 text-[var(--alert-title)] shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[var(--alert-title)] shrink-0" />
                    )}
                  </button>
                  {isOpen && (
                    <div className="mt-2 pt-2 border-t border-[var(--alert-border)] text-xs text-[var(--alert-text)] space-y-1.5 whitespace-pre-line">
                      {al.instruction && (
                        <p className="font-medium text-[var(--alert-title)]">{al.instruction}</p>
                      )}
                      {al.description && <p className="leading-relaxed">{al.description}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Drive Readiness & Sierra Hazards Summary Card */}
      {(roadConditions?.applicable || hazards) && (
        <div className="hp-card rounded-2xl p-3.5 sm:p-5 space-y-2.5 sm:space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2.5 sm:gap-3">
            {roadConditions?.applicable ? (
              <div className="flex items-start gap-2.5 sm:gap-3 min-w-0 flex-1">
                <div
                  className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    roadConditions.level === 'closed'
                      ? 'bg-rose-500/15 text-rose-500'
                      : roadConditions.level === 'caution'
                        ? 'bg-amber-500/15 text-amber-500'
                        : 'bg-emerald-500/15 text-emerald-500'
                  }`}
                >
                  {roadConditions.level === 'clear' ? (
                    <ShieldCheck className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
                  ) : (
                    <ShieldAlert className="w-4.5 h-4.5 sm:w-5 sm:h-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                        roadConditions.level === 'closed'
                          ? 'bg-rose-500/15 text-rose-500'
                          : roadConditions.level === 'caution'
                            ? 'bg-amber-500/15 text-amber-500'
                            : 'bg-emerald-500/15 text-emerald-500'
                      }`}
                    >
                      {roadConditions.level === 'closed'
                        ? 'Closure on Route'
                        : roadConditions.level === 'caution'
                          ? 'Chains / Pass Advisory'
                          : 'Clear Drive'}
                    </span>
                    <span className="text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
                      {roadConditions.headline}
                    </span>
                  </div>
                  <p className="hidden sm:block text-xs text-[var(--text-muted)] mt-0.5">
                    {roadConditions.subtext}
                  </p>
                </div>
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">
                Air Quality &amp; Regional Wildfire Watch for {lakehouseName}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 shrink-0">
              {hazards?.airQuality && hazards.airQuality.usAqi !== null && (
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2 sm:px-2.5 py-0.5 sm:py-1 text-[10.5px] sm:text-[11px] font-semibold font-mono-num"
                  style={aqiBadgeStyle(hazards.airQuality.level)}
                >
                  <Wind className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  <span>
                    AQI {hazards.airQuality.usAqi} · {hazards.airQuality.category}
                  </span>
                </span>
              )}
              {hazards && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2 sm:px-2.5 py-0.5 sm:py-1 text-[10.5px] sm:text-[11px] font-semibold font-mono-num ${
                    activeWildfires100.length > 0
                      ? 'bg-rose-500/15 text-rose-500 border-rose-500/35'
                      : 'bg-emerald-500/15 text-emerald-500 border-emerald-500/35'
                  }`}
                >
                  <Flame className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  <span>
                    {activeWildfires100.length > 0
                      ? `${activeWildfires100.length} active fire${activeWildfires100.length === 1 ? '' : 's'} (${activeWildfires100[0].distanceMiles} mi)`
                      : `0 wildfires <100 mi${prescribedBurns100.length > 0 ? ` · ${prescribedBurns100.length} Rx` : ''}`}
                  </span>
                </span>
              )}
            </div>
          </div>

          {roadMarkers.length > 0 && (
            <div className="flex flex-nowrap sm:flex-wrap items-center gap-1.5 pt-2 border-t border-[var(--border-subtle)] overflow-x-auto pb-0.5 -mx-0.5 px-0.5">
              {roadMarkers.slice(0, 8).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setShowRoadConditions(true);
                    setInfoOpen({
                      id: item.id,
                      title: `${item.route} · ${item.status}`,
                      subtitle: [
                        item.locationName,
                        item.nearbyPlace ? `near ${item.nearbyPlace}` : '',
                        item.lanesClosed ? `Lanes: ${item.lanesClosed}` : '',
                        item.description || item.typeOfWork || '',
                      ]
                        .filter(Boolean)
                        .join(' — '),
                      position: { lat: item.lat, lng: item.lng },
                    });
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium cursor-pointer transition hover:opacity-85 shrink-0 whitespace-nowrap ${
                    item.isClosed
                      ? 'bg-rose-500/12 border-rose-500/35 text-rose-500'
                      : 'bg-amber-500/12 border-amber-500/35 text-amber-500'
                  }`}
                >
                  <Link2 className="w-3 h-3 shrink-0" />
                  <span className="font-semibold">{item.route}</span>
                  <span>{item.status}</span>
                  {item.locationName && (
                    <span className="text-[var(--text-muted)] truncate max-w-[110px] sm:max-w-[160px]">
                      · {item.locationName}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Weather Radar & Live Map Card */}
      <div className="hp-card rounded-2xl p-3.5 sm:p-6 space-y-3 sm:space-y-4">
        <div className="flex items-center justify-between gap-2 sm:gap-3">
          <div className="min-w-0">
            <h2 className="font-semibold text-base sm:text-xl text-[var(--text-primary)] whitespace-nowrap">
              <span className="sm:hidden">Radar &amp; Map</span>
              <span className="hidden sm:inline">Weather Radar &amp; Live Map</span>
            </h2>
            <p className="hidden sm:block text-xs text-[var(--text-muted)] mt-0.5">
              Open-source radar and satellite loops paired with live highway traffic.
            </p>
          </div>

          {/* Mobile compact controls */}
          <div className="flex sm:hidden items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveRoute(null);
                setRecenterTick((t) => t + 1);
              }}
              className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-primary)] cursor-pointer"
              aria-label="Center on Home"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              <span>Center</span>
            </button>
            <button
              type="button"
              onClick={() => setShowMapOptions((prev) => !prev)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer transition ${
                showMapOptions
                  ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]/50 text-[var(--accent-primary)]'
                  : 'hp-btn-ghost border-[var(--border-strong)] text-[var(--text-secondary)]'
              }`}
              aria-expanded={showMapOptions}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Layers ({activeOverlayCount})</span>
              {showMapOptions ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              )}
            </button>
          </div>

          {/* Desktop full controls */}
          <div className="hidden sm:flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveRoute(null);
                setRecenterTick((t) => t + 1);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              <LocateFixed className="w-3.5 h-3.5" />
              <span>Center on Home</span>
            </button>
            {!isFamilyViewer && user && onUpdateHomeLocation && (
              <button
                type="button"
                onClick={() => {
                  setEditingHome((prev) => !prev);
                  setHomePicked(null);
                  setHomeQuery('');
                }}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
              >
                <Home className="w-3.5 h-3.5" />
                <span>Set Home Address</span>
              </button>
            )}
            <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={showTraffic}
                onChange={(e) => setShowTraffic(e.target.checked)}
              />
              <Car className="w-3.5 h-3.5" />
              <span>Live Traffic</span>
            </label>
            {user && (
              <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs font-medium text-[var(--accent-ice)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showWebcams}
                  onChange={(e) => setShowWebcams(e.target.checked)}
                />
                <Camera className="w-3.5 h-3.5" />
                <span>Road Webcams</span>
              </label>
            )}
            {roadConditions?.applicable && (
              <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs font-medium text-amber-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRoadConditions}
                  onChange={(e) => setShowRoadConditions(e.target.checked)}
                />
                <Link2 className="w-3.5 h-3.5" />
                <span>Chain / Closures</span>
              </label>
            )}
            <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs font-medium text-rose-500 cursor-pointer">
              <input
                type="checkbox"
                checked={showFireSmoke}
                onChange={(e) => setShowFireSmoke(e.target.checked)}
              />
              <Flame className="w-3.5 h-3.5" />
              <span>Wildfires &amp; Smoke</span>
            </label>
          </div>
        </div>

        {/* Collapsible Mobile Map Options Drawer */}
        {showMapOptions && (
          <div className="sm:hidden rounded-xl hp-well p-3 space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-2.5 py-2 text-[11px] font-medium text-[var(--accent-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showTraffic}
                  onChange={(e) => setShowTraffic(e.target.checked)}
                />
                <Car className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Live Traffic</span>
              </label>
              {user && (
                <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-2.5 py-2 text-[11px] font-medium text-[var(--accent-ice)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showWebcams}
                    onChange={(e) => setShowWebcams(e.target.checked)}
                  />
                  <Camera className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Webcams</span>
                </label>
              )}
              {roadConditions?.applicable && (
                <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-2.5 py-2 text-[11px] font-medium text-amber-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showRoadConditions}
                    onChange={(e) => setShowRoadConditions(e.target.checked)}
                  />
                  <Link2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Chains / Closures</span>
                </label>
              )}
              <label className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] hp-input px-2.5 py-2 text-[11px] font-medium text-rose-500 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showFireSmoke}
                  onChange={(e) => setShowFireSmoke(e.target.checked)}
                />
                <Flame className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Fire &amp; Smoke</span>
              </label>
            </div>

            {((!isFamilyViewer && user && onUpdateHomeLocation) || layerType !== 'none') && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
                {!isFamilyViewer && user && onUpdateHomeLocation && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingHome((prev) => !prev);
                      setHomePicked(null);
                      setHomeQuery('');
                      setShowMapOptions(false);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-primary)] cursor-pointer"
                  >
                    <Home className="w-3.5 h-3.5" />
                    <span>Set Home Address</span>
                  </button>
                )}
                {layerType !== 'none' && (
                  <div className="inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)] ml-auto">
                    <span>Opacity</span>
                    <input
                      type="range"
                      min="0.2"
                      max="0.9"
                      step="0.05"
                      value={opacity}
                      onChange={(e) => setOpacity(Number(e.target.value))}
                      className="w-24 accent-[var(--accent-primary)]"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Default Location Hint */}
        {isDefaultCoords && !isFamilyViewer && user && !editingHome && onUpdateHomeLocation && (
          <div className="rounded-xl border border-[var(--alert-border)] bg-[var(--alert-bg)] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--alert-title)]">
            <span>
              Map is centered on the default location (Lake Placid, NY). Set your lakehouse address to center the map, radar, and drive times.
            </span>
            <button
              type="button"
              onClick={() => {
                setEditingHome(true);
                setHomePicked(null);
                setHomeQuery('');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-warm px-3 py-1.5 text-xs font-semibold cursor-pointer shrink-0"
            >
              <Home className="w-3.5 h-3.5" />
              <span>Set Home Address</span>
            </button>
          </div>
        )}

        {/* Inline Home Address Editor */}
        {editingHome && !isFamilyViewer && user && onUpdateHomeLocation && (
          <form
            onSubmit={handleSaveHomeLocation}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 space-y-2"
          >
            <div className="text-xs font-medium text-[var(--accent-primary)]">
              Set {lakehouseName} address (centers map, radar, alerts &amp; route destination)
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <PlacesAutocompleteInput
                placeholder="Search your lakehouse street address…"
                value={homeQuery}
                onChange={(v) => {
                  setHomeQuery(v);
                  setHomePicked(null);
                }}
                onSelectPlace={(pl) => setHomePicked(pl)}
                getAuthHeaders={getAuthHeaders}
                biasCenter={biasCenter}
                onError={setApiError}
              />
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="submit"
                  disabled={!homePicked || savingHome}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer"
                >
                  {savingHome && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Home Location</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingHome(false);
                    setHomePicked(null);
                    setHomeQuery('');
                  }}
                  className="rounded-lg hp-btn-ghost px-3 py-2 text-xs font-medium text-[var(--text-muted)] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </div>
          </form>
        )}

        {/* Layer Switcher */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-xl hp-well p-0.5 gap-0.5 overflow-x-auto hp-scroll-hidden max-w-full">
            {WEATHER_LAYERS.map((layer) => {
              const Icon = layer.icon;
              const active = layerType === layer.id;
              return (
                <button
                  key={layer.id}
                  type="button"
                  onClick={() => setLayerType(layer.id)}
                  className={`inline-flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    active ? 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">{layer.shortLabel}</span>
                  <span className="hidden sm:inline">{layer.label}</span>
                </button>
              );
            })}
          </div>

          {layerType !== 'none' && (
            <div className="hidden sm:inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)] ml-auto shrink-0">
              <span>Opacity</span>
              <input
                type="range"
                min="0.2"
                max="0.9"
                step="0.05"
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-20 accent-[var(--accent-primary)]"
              />
            </div>
          )}
        </div>

        {/* Interactive Map Container */}
        {!apiKey ? (
          <div
            role="alert"
            className="h-[280px] sm:h-[360px] rounded-xl border border-[var(--error-border)] bg-[var(--error-bg)] flex items-center justify-center p-6 text-center text-sm text-[var(--error-text)]"
          >
            Missing VITE_GOOGLE_MAPS_API_KEY. Configure a restricted Maps Client Key to display the interactive map.
          </div>
        ) : (
          <div className="h-[310px] sm:h-[460px] w-full rounded-xl overflow-hidden border border-[var(--border-subtle)]">
            <GoogleMap
              id="weather-radar-map"
              key={`gmap-${theme}`}
              colorScheme={theme === 'dark' ? 'DARK' : 'LIGHT'}
              defaultCenter={homePosition}
              defaultZoom={DEFAULT_HOME_ZOOM}
              mapId={mapId}
              internalUsageAttributionIds={['gmp_git_agentskills_v1']}
              gestureHandling="greedy"
              style={{ width: '100%', height: '100%' }}
            >
                <MapOverlaysAndRoute
                  layerType={layerType}
                  radarHost={radarData?.host}
                  radarPath={currentRadarFrame?.path}
                  nexradLayer={currentNexradFrame?.layer}
                  opacity={opacity}
                  showTraffic={showTraffic}
                  encodedPolyline={activeRoute?.encodedPolyline}
                  viewport={activeRoute?.viewport}
                  homePosition={homePosition}
                  recenterTick={recenterTick}
                  theme={theme}
                />

                <HazardPolygonsOverlay
                  visible={showFireSmoke}
                  firePerimeters={hazards?.firePerimeters || []}
                  smokePlumes={hazards?.smokePlumes || []}
                />

                {/* Caltrans Chain Controls & Active Closures */}
                {showRoadConditions &&
                  roadMarkers.map((item) => (
                    <AdvancedMarker
                      key={item.id}
                      position={{ lat: item.lat, lng: item.lng }}
                      title={`${item.route} · ${item.status} — ${item.locationName}`}
                      zIndex={item.isClosed ? 35 : 25}
                      onClick={() =>
                        setInfoOpen({
                          id: item.id,
                          title: `${item.route} · ${item.status}`,
                          subtitle: [
                            item.locationName,
                            item.nearbyPlace ? `near ${item.nearbyPlace}` : '',
                            item.elevationFt ? `${item.elevationFt.toLocaleString()} ft` : '',
                            item.lanesClosed ? `Lanes: ${item.lanesClosed}` : '',
                            item.description || item.typeOfWork || '',
                          ]
                            .filter(Boolean)
                            .join(' — '),
                          position: { lat: item.lat, lng: item.lng },
                        })
                      }
                    >
                      <div
                        className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold text-white border border-white shadow-md cursor-pointer whitespace-nowrap ${
                          item.isClosed ? 'bg-rose-600' : 'bg-amber-500'
                        }`}
                      >
                        {item.isClosed ? 'CLOSED' : item.status}
                      </div>
                    </AdvancedMarker>
                  ))}

                {/* NIFC Active Wildfires & Prescribed Burns */}
                {showFireSmoke &&
                  (hazards?.wildfires || []).map((wf) => (
                    <AdvancedMarker
                      key={wf.id}
                      position={{ lat: wf.lat, lng: wf.lon }}
                      title={`${wf.name} (${wf.categoryLabel})`}
                      zIndex={wf.categoryCode === 'RX' ? 18 : 30}
                      onClick={() =>
                        setInfoOpen({
                          id: wf.id,
                          title: `${wf.name} (${wf.categoryLabel})`,
                          subtitle: [
                            `${wf.distanceMiles} mi away`,
                            wf.acres !== null ? `${wf.acres.toLocaleString()} acres` : '',
                            wf.percentContained !== null ? `${wf.percentContained}% contained` : '',
                            [wf.county, wf.state].filter(Boolean).join(', '),
                          ]
                            .filter(Boolean)
                            .join(' · '),
                          position: { lat: wf.lat, lng: wf.lon },
                        })
                      }
                    >
                      <div
                        className={`w-6 h-6 rounded-full flex items-center justify-center text-white border-2 border-white shadow-md cursor-pointer ${
                          wf.categoryCode === 'RX' ? 'bg-orange-500' : 'bg-red-600'
                        }`}
                      >
                        <Flame className="w-3.5 h-3.5" />
                      </div>
                    </AdvancedMarker>
                  ))}

                {/* Home / Lakehouse Marker */}
                <AdvancedMarker
                  position={homePosition}
                  title={lakehouseName}
                  onClick={() => setInfoOpen({ id: 'home', title: lakehouseName, subtitle: 'Destination', position: homePosition })}
                >
                  <Pin background="#0284c7" borderColor="#0369a1" glyphColor="#ffffff" />
                </AdvancedMarker>

                {/* Saved Known Location Markers */}
                {savedLocations.map((loc) => {
                  const pos = { lat: Number(loc.latitude), lng: Number(loc.longitude) };
                  return (
                    <AdvancedMarker
                      key={loc.id}
                      position={pos}
                      title={loc.name}
                      onClick={() =>
                        setInfoOpen({
                          id: loc.id,
                          title: loc.name,
                          subtitle: loc.address,
                          position: pos,
                        })
                      }
                    >
                      <Pin background="#ea580c" borderColor="#c2410c" glyphColor="#ffffff" />
                    </AdvancedMarker>
                  );
                })}

                {/* Active Route Custom Origin Marker */}
                {activeRoute?.originLatLng && (
                  <AdvancedMarker
                    position={activeRoute.originLatLng}
                    title={activeRoute.label}
                  >
                    <Pin background="#0d9488" borderColor="#0f766e" glyphColor="#ffffff" />
                  </AdvancedMarker>
                )}

                {/* Public Highway Webcam Markers */}
                {showWebcams &&
                  visibleWebcams.map((cam) => (
                    <AdvancedMarker
                      key={cam.id}
                      position={{ lat: cam.lat, lng: cam.lng }}
                      title={cam.name}
                      onClick={() =>
                        setInfoOpen({
                          id: cam.id,
                          title: cam.name,
                          subtitle: `${cam.agency} · ${cam.distanceMiles} mi off route`,
                          position: { lat: cam.lat, lng: cam.lng },
                          webcam: cam,
                        })
                      }
                    >
                      <Pin background={cam.streamUrl ? '#e11d48' : '#0891b2'} borderColor={cam.streamUrl ? '#be123c' : '#0e7490'} glyphColor="#ffffff" />
                    </AdvancedMarker>
                  ))}

                {infoOpen && (
                  <InfoWindow position={infoOpen.position} onCloseClick={() => setInfoOpen(null)}>
                    <div className="p-0.5 text-slate-900 max-w-[240px]">
                      <div className="text-xs font-semibold leading-snug">{infoOpen.title}</div>
                      {infoOpen.subtitle && (
                        <div className="text-[11px] text-slate-600 mt-0.5">{infoOpen.subtitle}</div>
                      )}
                      {infoOpen.webcam && (
                        <div className="mt-2 space-y-1.5">
                          <img
                            src={`${infoOpen.webcam.imageUrl}${infoOpen.webcam.imageUrl.includes('?') ? '&' : '?'}hp_t=${webcamRefreshTick}`}
                            alt={infoOpen.webcam.name}
                            referrerPolicy="no-referrer"
                            crossOrigin={isCaltransImageHost(infoOpen.webcam.imageUrl) ? 'anonymous' : undefined}
                            className="w-full h-28 object-cover rounded-md bg-slate-200"
                            onLoad={(e) => {
                              if (
                                isCaltransImageHost(infoOpen.webcam.imageUrl) &&
                                isCaltransUnavailableImage(e.currentTarget)
                              ) {
                                setBrokenCamIds((prev) => new Set(prev).add(infoOpen.webcam.id));
                                setInfoOpen(null);
                              }
                            }}
                            onError={() =>
                              setBrokenCamIds((prev) => new Set(prev).add(infoOpen.webcam.id))
                            }
                          />
                          <button
                            type="button"
                            onClick={() => setWebcamLightbox(infoOpen.webcam)}
                            className="w-full rounded-md bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold py-1 cursor-pointer"
                          >
                            {infoOpen.webcam.streamUrl ? 'Play Live Video' : 'Play Live Feed'}
                          </button>
                        </div>
                      )}
                    </div>
                  </InfoWindow>
                )}
            </GoogleMap>
          </div>
        )}

        {/* Radar Timeline Playback Controls */}
        {totalFrames > 1 && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl hp-well px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary px-2.5 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{playing ? 'Pause' : 'Play'}</span>
            </button>
            <input
              type="range"
              min="0"
              max={totalFrames - 1}
              value={Math.min(frameIdx, totalFrames - 1)}
              onChange={(e) => {
                setPlaying(false);
                setFrameIdx(Number(e.target.value));
              }}
              className="flex-1 min-w-[120px] accent-[var(--accent-primary)]"
            />
            <span className="text-xs font-medium text-[var(--text-primary)] min-w-[96px] text-right">
              {frameLabel}
            </span>
          </div>
        )}
      </div>

      {/* Traffic & Road Webcams Along the Way */}
      {user && (
        <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-xl text-[var(--text-primary)] inline-flex items-center gap-2">
                <Camera className="w-5 h-5 text-[var(--accent-ice)]" />
                <span>Road Webcams Along the Way</span>
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                {webcamContextLabel
                  ? `From ${webcamContextLabel} to ${lakehouseName}`
                  : 'Save a default Start From address below or plan a route to load public DOT highway cameras.'}
                {webcamSources.length > 0 && ` · ${webcamSources.join(', ')}`}
              </p>
            </div>
            {(routeWebcams.length > 0 || defaultStartLocation || activeRoute) && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {apiKey && visibleWebcams.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setWebcamFitTick((t) => t + 1)}
                    className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span>Fit All Cameras</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={loadingWebcams}
                  onClick={() => {
                    setWebcamRefreshTick(Date.now());
                    if (activeRoute?.originLatLng) {
                      fetchRouteWebcams({
                        origin: { latitude: activeRoute.originLatLng.lat, longitude: activeRoute.originLatLng.lng },
                        destination: homePosition,
                        encodedPolyline: activeRoute.encodedPolyline,
                        label: activeRoute.label,
                      });
                    } else if (defaultStartLocation) {
                      fetchRouteWebcams({
                        origin: {
                          latitude: defaultStartLocation.latitude,
                          longitude: defaultStartLocation.longitude,
                        },
                        destination: homePosition,
                        encodedPolyline: routeMapPolyline,
                        label: defaultStartLocation.name,
                      });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
                >
                  {loadingWebcams ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>Refresh Webcams</span>
                </button>
              </div>
            )}
          </div>

          {loadingWebcams && routeWebcams.length === 0 ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-ice)]" />
              <span>Finding live highway webcams along the driving route…</span>
            </div>
          ) : visibleWebcams.length === 0 ? (
            <div className="hp-well rounded-xl px-4 py-5 text-xs text-[var(--text-muted)]">
              {defaultStartLocation || activeRoute
                ? 'No public DOT camera snapshots were returned along this corridor right now (coverage varies by state — currently NY, NYC, MA, MN, IA, CO, MD, WA, and CA (Caltrans + ALERTCalifornia)).'
                : 'Add a default Start From location below to automatically preview public road conditions on your drive.'}
            </div>
          ) : (
            <div className="space-y-4">
              {/* Interactive Route & Webcam Map */}
              {apiKey && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-teal-600 inline-block" />
                        <span>Start</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-600 inline-block" />
                        <span>{lakehouseName}</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-rose-600 inline-block" />
                        <span>Live Video</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-full bg-cyan-600 inline-block" />
                        <span>Timelapse / Live Feed</span>
                      </span>
                    </div>
                    <span className="hidden sm:inline">Click any numbered camera pin to play its live feed</span>
                  </div>

                  <div className="h-[250px] sm:h-[340px] w-full rounded-xl overflow-hidden border border-[var(--border-subtle)]">
                    <GoogleMap
                      id="route-webcam-map"
                      key={`rwmap-${theme}`}
                      colorScheme={theme === 'dark' ? 'DARK' : 'LIGHT'}
                      defaultCenter={homePosition}
                      defaultZoom={9}
                      mapId={mapId}
                      internalUsageAttributionIds={['gmp_git_agentskills_v1']}
                      gestureHandling="greedy"
                      style={{ width: '100%', height: '100%' }}
                    >
                      <RouteWebcamMapController
                        encodedPolyline={routeMapPolyline}
                        originLatLng={routeMapOrigin}
                        homePosition={homePosition}
                        cameras={visibleWebcams}
                        fitTick={webcamFitTick}
                        theme={theme}
                      />

                      {routeMapOrigin && (
                        <AdvancedMarker position={routeMapOrigin} title={routeMapOriginLabel}>
                          <Pin background="#0d9488" borderColor="#0f766e" glyphColor="#ffffff" />
                        </AdvancedMarker>
                      )}

                      <AdvancedMarker position={homePosition} title={lakehouseName}>
                        <Pin background="#0284c7" borderColor="#0369a1" glyphColor="#ffffff" />
                      </AdvancedMarker>

                      {visibleWebcams.map((cam, idx) => {
                        const isHovered = hoveredCamId === cam.id;
                        const hasVideo = Boolean(cam.streamUrl);
                        return (
                          <AdvancedMarker
                            key={cam.id}
                            position={{ lat: Number(cam.lat), lng: Number(cam.lng) }}
                            title={`#${idx + 1} ${cam.name} (${cam.distanceMiles} mi off route)`}
                            zIndex={isHovered ? 40 : hasVideo ? 20 : 10}
                            onClick={() => setWebcamLightbox(cam)}
                          >
                            <div
                              onMouseEnter={() => setHoveredCamId(cam.id)}
                              onMouseLeave={() => setHoveredCamId(null)}
                              className={`relative flex items-center justify-center rounded-full font-mono-num text-[11px] font-bold text-white border-2 border-white shadow-lg transition-transform duration-150 cursor-pointer ${
                                isHovered ? 'w-8 h-8 scale-110 ring-4 ring-sky-400/50' : 'w-7 h-7 hover:scale-110'
                              } ${hasVideo ? 'bg-rose-600' : 'bg-cyan-600'}`}
                            >
                              {idx + 1}
                              {hasVideo && (
                                <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-rose-300 border border-white animate-pulse" />
                              )}
                            </div>
                          </AdvancedMarker>
                        );
                      })}

                      {showRoadConditions &&
                        roadMarkers.map((item) => (
                          <AdvancedMarker
                            key={`rw-${item.id}`}
                            position={{ lat: item.lat, lng: item.lng }}
                            title={`${item.route} · ${item.status} — ${item.locationName}${item.description ? `: ${item.description}` : ''}`}
                            zIndex={item.isClosed ? 35 : 28}
                          >
                            <div
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold text-white border border-white shadow-md whitespace-nowrap ${
                                item.isClosed ? 'bg-rose-600' : 'bg-amber-500'
                              }`}
                            >
                              {item.isClosed ? 'CLOSED' : item.status}
                            </div>
                          </AdvancedMarker>
                        ))}
                    </GoogleMap>
                  </div>
                </div>
              )}

              {/* Numbered Playable Camera Gallery */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {visibleWebcams.map((cam, idx) => {
                  const imgSrc = `${cam.imageUrl}${cam.imageUrl.includes('?') ? '&' : '?'}hp_t=${webcamRefreshTick}`;
                  const hasVideo = Boolean(cam.streamUrl);
                  const hasTl = Array.isArray(cam.timelapseUrls) && cam.timelapseUrls.length >= 2;
                  const isHovered = hoveredCamId === cam.id;
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      onClick={() => setWebcamLightbox(cam)}
                      onMouseEnter={() => setHoveredCamId(cam.id)}
                      onMouseLeave={() => setHoveredCamId(null)}
                      className={`group text-left rounded-xl hp-well overflow-hidden flex flex-col transition cursor-pointer ${
                        isHovered
                          ? 'ring-2 ring-[var(--accent-primary)] border-[var(--accent-primary)]'
                          : 'hover:border-[var(--accent-ice)]/60'
                      }`}
                    >
                      <div className="relative aspect-video w-full bg-slate-900/20 overflow-hidden">
                        <img
                          src={imgSrc}
                          alt={cam.name}
                          referrerPolicy="no-referrer"
                          crossOrigin={isCaltransImageHost(cam.imageUrl) ? 'anonymous' : undefined}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                          onLoad={(e) => {
                            if (
                              isCaltransImageHost(cam.imageUrl) &&
                              isCaltransUnavailableImage(e.currentTarget)
                            ) {
                              setBrokenCamIds((prev) => new Set(prev).add(cam.id));
                            }
                          }}
                          onError={() =>
                            setBrokenCamIds((prev) => new Set(prev).add(cam.id))
                          }
                        />

                        {/* Number Badge matching Route Map Pin */}
                        <span
                          className={`absolute top-2 left-2 inline-flex items-center justify-center rounded-full w-6 h-6 text-[11px] font-mono-num font-bold text-white border border-white/80 shadow ${
                            hasVideo ? 'bg-rose-600/95' : 'bg-cyan-600/95'
                          }`}
                        >
                          {idx + 1}
                        </span>

                        {/* Playback Mode Pill */}
                        {hasVideo ? (
                          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-rose-600/92 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow">
                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                            Live Video
                          </span>
                        ) : hasTl ? (
                          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-sky-600/90 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white shadow">
                            <Film className="w-2.5 h-2.5" />
                            Timelapse
                          </span>
                        ) : (
                          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-slate-900/75 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-200 shadow">
                            <Radio className="w-2.5 h-2.5" />
                            Live Feed
                          </span>
                        )}

                        {/* Play Button Hover Overlay */}
                        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/0 group-hover:bg-slate-950/35 transition-colors">
                          <span className="inline-flex items-center justify-center w-11 h-11 rounded-full bg-white/90 text-slate-900 shadow-lg opacity-0 group-hover:opacity-100 scale-90 group-hover:scale-100 transition-all">
                            <Play className="w-5 h-5 fill-current ml-0.5" />
                          </span>
                        </div>

                        <span
                          className="absolute bottom-2 left-2 rounded-full px-2 py-0.5 text-[10px] font-semibold backdrop-blur-md"
                          style={
                            cam.sectionLabel === 'Near Start'
                              ? { background: 'rgba(13,148,136,0.88)', color: '#ffffff' }
                              : cam.sectionLabel === 'Near Home'
                                ? { background: 'rgba(2,132,199,0.88)', color: '#ffffff' }
                                : { background: 'rgba(15,23,42,0.72)', color: '#e2e8f0' }
                          }
                        >
                          {cam.sectionLabel}
                        </span>
                      </div>
                      <div className="px-3 py-2.5 space-y-0.5 w-full">
                        <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                          {cam.name}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)] flex items-center justify-between gap-2">
                          <span className="truncate">{cam.agency}</span>
                          <span className="font-mono-num shrink-0">{cam.distanceMiles} mi off route</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Known Locations & Live Traffic Board */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-xl text-[var(--text-primary)]">
              Traffic to {lakehouseName}
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Compare live drive times from starting points (like your main home, office, or airport) to {lakehouseName}.
            </p>
          </div>
          {savedLocations.length > 0 && user && (
            <button
              type="button"
              onClick={handleCheckAllTraffic}
              disabled={checkingTraffic}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {checkingTraffic ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>Check All Traffic</span>
            </button>
          )}
        </div>

        {/* Usual Drive Quick Bar */}
        {defaultStartLocation && user && (
          <div className="rounded-xl hp-well px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--accent-primary)] flex items-center gap-1">
                <Star className="w-3 h-3 fill-current" />
                <span>Usual Drive</span>
              </div>
              <div className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] truncate mt-0.5">
                {defaultStartLocation.name} → {lakehouseName}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] truncate">
                {defaultStartLocation.address}
              </div>
            </div>
            <button
              type="button"
              disabled={planningRoute}
              onClick={() =>
                computeRoute(
                  { latitude: defaultStartLocation.latitude, longitude: defaultStartLocation.longitude },
                  defaultStartLocation.name
                )
              }
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer shrink-0"
            >
              {planningRoute ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Navigation className="w-3.5 h-3.5" />
              )}
              <span>Plan Usual Drive</span>
            </button>
          </div>
        )}

        {matrixCheckedAt && (
          <div className="text-[11px] text-[var(--text-muted)]">
            Last traffic check:{' '}
            {new Date(matrixCheckedAt).toLocaleTimeString('en-US', {
              hour: 'numeric',
              minute: '2-digit',
            })}
          </div>
        )}

        {savedLocations.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)] py-2">
            {isFamilyViewer
              ? 'No saved starting locations yet. Use the Route Planner below to check traffic from any address.'
              : 'Add a starting location below (like Home, Office, or Airport) to check live traffic times and road webcams in one click.'}
          </p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {savedLocations.map((loc) => {
              const m = matrixById[loc.id];
              const delayMin = m ? Math.round((m.delaySeconds || 0) / 60) : null;
              const isDefaultStart = defaultStartLocation?.id === loc.id;
              return (
                <div
                  key={loc.id}
                  className="py-3 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--text-primary)]">{loc.name}</span>
                      {isDefaultStart && (
                        <span className="inline-flex items-center gap-1 rounded-full hp-pill px-2 py-0.5 text-[10px] font-semibold">
                          <Star className="w-2.5 h-2.5 fill-current" />
                          <span>Default Start</span>
                        </span>
                      )}
                      {m?.durationSeconds != null && (
                        <>
                          <span className="text-xs font-semibold text-[var(--accent-primary)] font-mono-num">
                            {formatDuration(m.durationSeconds)}
                          </span>
                          <span className="text-xs text-[var(--text-muted)] font-mono-num">
                            {formatMiles(m.distanceMeters)}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              delayMin >= 15
                                ? 'bg-[var(--accent-danger-soft)] text-[var(--accent-danger)]'
                                : delayMin >= 5
                                  ? 'bg-[var(--alert-bg)] text-[var(--alert-title)]'
                                  : 'bg-[var(--accent-ok-soft)] text-[var(--accent-ok)]'
                            }`}
                          >
                            {delayMin >= 5 ? `+${delayMin} min traffic` : 'Normal traffic'}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] truncate mt-0.5">{loc.address}</div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {!isFamilyViewer && onSetDefaultStartLocation && !isDefaultStart && (
                      <button
                        type="button"
                        onClick={() => onSetDefaultStartLocation(loc.id)}
                        className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] cursor-pointer"
                        title="Use this as your default Start From address"
                      >
                        <Star className="w-3 h-3" />
                        <span>Set Default Start</span>
                      </button>
                    )}
                    {!isFamilyViewer && onUpdateHomeLocation && (
                      <button
                        type="button"
                        disabled={savingHome}
                        onClick={() => handleSetSavedAsHome(loc)}
                        className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
                        title="Use this address as the map center and destination"
                      >
                        <Home className="w-3 h-3" />
                        <span>Set as Home</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={planningRoute}
                      onClick={() =>
                        computeRoute(
                          { latitude: loc.latitude, longitude: loc.longitude },
                          loc.name
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
                    >
                      <Navigation className="w-3 h-3" />
                      <span>Show Route</span>
                    </button>
                    {!isFamilyViewer && onDeleteSavedLocation && (
                      <button
                        type="button"
                        onClick={() => onDeleteSavedLocation(loc.id)}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)] cursor-pointer"
                        title="Remove saved location"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Owner-only Add Known Location Form */}
        {!isFamilyViewer && user && (
          <form
            onSubmit={handleSaveNewLocation}
            className="pt-4 border-t border-[var(--border-subtle)] space-y-2.5"
          >
            <div className="text-xs font-medium text-[var(--text-secondary)]">Add a starting location (origin)</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={newLocName}
                onChange={(e) => setNewLocName(e.target.value)}
                placeholder="Label (e.g. Home, Airport)"
                maxLength={60}
                className="rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-xs sm:w-44"
              />
              <PlacesAutocompleteInput
                placeholder="Search address or place…"
                value={newLocQuery}
                onChange={(v) => {
                  setNewLocQuery(v);
                  setNewLocPicked(null);
                }}
                onSelectPlace={(pl) => {
                  setNewLocPicked(pl);
                  if (!newLocName.trim() && pl.label) setNewLocName(pl.label.slice(0, 60));
                }}
                getAuthHeaders={getAuthHeaders}
                biasCenter={biasCenter}
                onError={setApiError}
              />
              <button
                type="submit"
                disabled={!newLocPicked || savingLoc}
                className="inline-flex items-center justify-center gap-1 rounded-lg hp-btn-warm disabled:opacity-50 px-3.5 py-2 text-xs font-semibold cursor-pointer shrink-0"
              >
                {savingLoc ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Plus className="w-3.5 h-3.5" />
                )}
                <span>Save</span>
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer">
              <input
                type="checkbox"
                checked={newLocDefault || savedLocations.length === 0}
                onChange={(e) => setNewLocDefault(e.target.checked)}
                disabled={savedLocations.length === 0}
              />
              <span>Set as default Start From address (auto-loads road webcams &amp; Usual Drive)</span>
            </label>
          </form>
        )}
      </div>

      {/* Quick Route Planner */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-lg text-[var(--text-primary)]">
              Plan a Route to {lakehouseName}
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Pick any starting address or use your current location.
            </p>
          </div>
          <button
            type="button"
            onClick={handleUseMyLocation}
            disabled={planningRoute}
            className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
          >
            <LocateFixed className="w-3.5 h-3.5" />
            <span>Use My Location</span>
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <PlacesAutocompleteInput
            placeholder="Start address or city…"
            value={quickOriginQuery}
            onChange={(v) => {
              setQuickOriginQuery(v);
              setQuickOriginPicked(null);
            }}
            onSelectPlace={(pl) => setQuickOriginPicked(pl)}
            getAuthHeaders={getAuthHeaders}
            biasCenter={biasCenter}
            onError={setApiError}
          />
          <button
            type="button"
            disabled={!quickOriginPicked || planningRoute}
            onClick={() =>
              computeRoute(
                { latitude: quickOriginPicked.latitude, longitude: quickOriginPicked.longitude },
                quickOriginPicked.label || quickOriginPicked.address
              )
            }
            className="inline-flex items-center justify-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-50 px-4 py-2 text-xs font-semibold cursor-pointer shrink-0"
          >
            {planningRoute ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Navigation className="w-3.5 h-3.5" />
            )}
            <span>Plan Route</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={avoidTolls}
              onChange={(e) => setAvoidTolls(e.target.checked)}
            />
            <span>Avoid tolls</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="checkbox"
              checked={avoidHighways}
              onChange={(e) => setAvoidHighways(e.target.checked)}
            />
            <span>Avoid highways</span>
          </label>
        </div>

        {/* Active Route Summary */}
        {activeRoute && (
          <div className="rounded-xl hp-well p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-xs uppercase tracking-[0.08em] text-[var(--text-muted)] font-medium">
                  From {activeRoute.label}
                  {activeRoute.description ? ` · via ${activeRoute.description}` : ''}
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-3">
                  <span className="font-mono-num font-semibold text-2xl text-[var(--accent-primary)]">
                    {formatDuration(activeRoute.durationSeconds)}
                  </span>
                  <span className="text-sm text-[var(--text-secondary)]">
                    {formatMiles(activeRoute.distanceMeters)}
                  </span>
                  {activeRoute.delaySeconds >= 300 ? (
                    <span className="rounded-full bg-[var(--alert-bg)] text-[var(--alert-title)] px-2.5 py-0.5 text-[11px] font-medium">
                      +{Math.round(activeRoute.delaySeconds / 60)} min traffic delay
                    </span>
                  ) : (
                    <span className="rounded-full bg-[var(--accent-ok-soft)] text-[var(--accent-ok)] px-2.5 py-0.5 text-[11px] font-medium">
                      Clear / normal traffic
                    </span>
                  )}
                </div>
                {activeRoute.staticDurationSeconds != null && (
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    Typical without traffic: {formatDuration(activeRoute.staticDurationSeconds)}
                  </div>
                )}
              </div>

              <a
                href={activeRoute.mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-warm px-3 py-1.5 text-xs font-semibold shrink-0"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Open in Google Maps</span>
              </a>
            </div>

            {activeRoute.steps.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowSteps((s) => !s)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {showSteps ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  <span>
                    {showSteps ? 'Hide' : 'Show'} turn-by-turn steps ({activeRoute.steps.length})
                  </span>
                </button>
                {showSteps && (
                  <ol className="mt-2 space-y-1.5 text-xs text-[var(--text-secondary)] list-decimal list-inside max-h-60 overflow-y-auto pr-1">
                    {activeRoute.steps.map((st, idx) => (
                      <li key={idx} className="leading-relaxed">
                        <span>{st.instruction}</span>
                        {st.distanceMeters > 0 && (
                          <span className="text-[var(--text-muted)]"> ({formatMiles(st.distanceMeters)})</span>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Webcam Player Modal (HLS Video / Timelapse / Auto-Refresh Live Feed) */}
      {webcamLightbox && (
        <WebcamPlayerModal
          camera={webcamLightbox}
          cameras={visibleWebcams}
          onSelectCamera={(cam) => setWebcamLightbox(cam)}
          onClose={() => setWebcamLightbox(null)}
        />
      )}
    </div>
  );

  return apiKey ? (
    <APIProvider apiKey={apiKey} language="en" region="US">
      {content}
    </APIProvider>
  ) : (
    content
  );
}
