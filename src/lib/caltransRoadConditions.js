/**
 * Browser-side direct CORS reader for Caltrans Chain Controls & Active Lane/Full Closures.
 * cwwp2.dot.ca.gov serves Access-Control-Allow-Origin: * on all 12 districts, letting the browser
 * query live road readiness directly with zero custom headers (simple CORS GET).
 */

const CACHE_TTL_MS = 5 * 60 * 1000;
const districtCache = new Map();

const CALTRANS_DISTRICTS = [
  { d: 1, bounds: [38.7, 42.1, -124.5, -122.4] },
  { d: 2, bounds: [39.6, 42.1, -123.5, -119.9] },
  { d: 3, bounds: [38.0, 40.3, -122.6, -119.9] },
  { d: 4, bounds: [36.9, 38.9, -123.6, -121.2] },
  { d: 5, bounds: [34.2, 37.3, -122.3, -119.4] },
  { d: 6, bounds: [34.7, 37.5, -121.0, -118.0] },
  { d: 7, bounds: [33.7, 34.9, -119.5, -117.6] },
  { d: 8, bounds: [33.2, 35.8, -117.8, -114.1] },
  { d: 9, bounds: [35.0, 38.7, -119.7, -115.6] },
  { d: 10, bounds: [36.8, 38.8, -121.6, -119.3] },
  { d: 11, bounds: [32.5, 33.6, -117.6, -114.4] },
  { d: 12, bounds: [33.3, 34.0, -118.2, -117.4] },
];

function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0) return [];
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

function haversineMiles(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 3958.7613 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pointInBounds(lat, lng, b, pad = 0) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= b[0] - pad &&
    lat <= b[1] + pad &&
    lng >= b[2] - pad &&
    lng <= b[3] + pad
  );
}

function buildSampledPath(origin, destination, encodedPolyline) {
  const decoded = encodedPolyline ? decodePolyline(encodedPolyline) : [];
  if (decoded.length >= 2) {
    const target = 60;
    if (decoded.length <= target) return decoded;
    const sampled = [];
    for (let i = 0; i < target; i += 1) {
      const idx = Math.round((i / (target - 1)) * (decoded.length - 1));
      sampled.push(decoded[idx]);
    }
    return sampled;
  }
  if (origin && destination) {
    const steps = 16;
    const sampled = [];
    for (let i = 0; i < steps; i += 1) {
      const t = i / (steps - 1);
      sampled.push({
        lat: origin.lat + (destination.lat - origin.lat) * t,
        lng: origin.lng + (destination.lng - origin.lng) * t,
      });
    }
    return sampled;
  }
  return destination ? [destination] : [];
}

function closestOnPath(lat, lng, sampled) {
  let minMiles = Infinity;
  let closestIdx = 0;
  for (let i = 0; i < sampled.length; i += 1) {
    const d = haversineMiles(lat, lng, sampled[i].lat, sampled[i].lng);
    if (d < minMiles) {
      minMiles = d;
      closestIdx = i;
    }
  }
  return {
    distanceToRouteMiles: Math.round(minMiles * 10) / 10,
    routeProgress: sampled.length > 1 ? closestIdx / (sampled.length - 1) : 1,
  };
}

async function fetchDistrictRoadData(d) {
  const cached = districtCache.get(d);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.data;
  }
  const dd = String(d).padStart(2, '0');
  const ccUrl = `https://cwwp2.dot.ca.gov/data/d${d}/cc/ccStatusD${dd}.json`;
  const lcsUrl = `https://cwwp2.dot.ca.gov/data/d${d}/lcs/lcsStatusD${dd}.json`;

  // Simple CORS GET (no custom headers)
  const [ccRes, lcsRes] = await Promise.allSettled([
    fetch(ccUrl, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)),
    fetch(lcsUrl, { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)),
  ]);

  const data = {
    cc: ccRes.status === 'fulfilled' && Array.isArray(ccRes.value?.data) ? ccRes.value.data : [],
    lcs: lcsRes.status === 'fulfilled' && Array.isArray(lcsRes.value?.data) ? lcsRes.value.data : [],
  };
  districtCache.set(d, { expiresAt: Date.now() + CACHE_TTL_MS, data });
  return data;
}

export async function fetchCaltransRoadConditions({
  origin = null,
  destination,
  encodedPolyline = '',
}) {
  if (!destination || !Number.isFinite(Number(destination.lat)) || !Number.isFinite(Number(destination.lng))) {
    return {
      applicable: false,
      level: 'clear',
      headline: '',
      subtext: '',
      chainControls: [],
      closures: [],
      nearbyPasses: [],
      districtsChecked: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  const dest = { lat: Number(destination.lat), lng: Number(destination.lng) };
  const orig =
    origin && Number.isFinite(Number(origin.lat)) && Number.isFinite(Number(origin.lng))
      ? { lat: Number(origin.lat), lng: Number(origin.lng) }
      : null;

  const sampled = buildSampledPath(orig, dest, encodedPolyline);
  const hasPolyline = Boolean(encodedPolyline && decodePolyline(encodedPolyline).length >= 2);
  const routeCorridorMiles = orig ? (hasPolyline ? 2.5 : 6.0) : 0;

  const matchingDistricts = CALTRANS_DISTRICTS.filter((dist) =>
    sampled.some((pt) => pointInBounds(pt.lat, pt.lng, dist.bounds, 0.25))
  ).map((dist) => dist.d);

  if (matchingDistricts.length === 0) {
    return {
      applicable: false,
      level: 'clear',
      headline: '',
      subtext: '',
      chainControls: [],
      closures: [],
      nearbyPasses: [],
      districtsChecked: [],
      fetchedAt: new Date().toISOString(),
    };
  }

  const settled = await Promise.allSettled(matchingDistricts.map((d) => fetchDistrictRoadData(d)));
  const districtsChecked = [];
  const seenCc = new Set();
  const seenLcs = new Set();
  const chainControls = [];
  const closures = [];
  const nearbyPasses = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (let i = 0; i < matchingDistricts.length; i += 1) {
    const d = matchingDistricts[i];
    const res = settled[i];
    if (res.status !== 'fulfilled') continue;
    districtsChecked.push(`Caltrans D${d}`);

    // Chain Controls (R-1, R-2, R-3, ROAD CLOSED)
    for (const row of res.value.cc) {
      const c = row?.cc;
      if (!c || String(c.inService).toLowerCase() === 'false') continue;
      const status = String(c?.statusData?.status || '').trim();
      if (!status || status.toUpperCase() === 'R-0') continue;

      const lat = Number(c?.location?.latitude);
      const lng = Number(c?.location?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const route = String(c?.location?.route || '').trim();
      const locName = String(c?.location?.locationName || '').trim();
      const direction = String(c?.location?.direction || '').trim();
      const dedupeKey = `${route}|${direction}|${lat.toFixed(3)},${lng.toFixed(3)}|${status}`;
      if (seenCc.has(dedupeKey)) continue;
      seenCc.add(dedupeKey);

      const { distanceToRouteMiles, routeProgress } = closestOnPath(lat, lng, sampled);
      const distanceToHomeMiles = Math.round(haversineMiles(lat, lng, dest.lat, dest.lng) * 10) / 10;
      const isClosed = /closed/i.test(status);

      const item = {
        id: `cc-${c.index || dedupeKey}`,
        kind: 'chain',
        status,
        isClosed,
        route,
        direction,
        locationName: locName || `${route} ${direction}`.trim(),
        nearbyPlace: String(c?.location?.nearbyPlace || '').trim(),
        elevationFt: Number.isFinite(Number(c?.location?.elevation))
          ? Math.round(Number(c.location.elevation))
          : null,
        description: String(c?.statusData?.statusDescription || '').trim(),
        updatedDate: String(c?.statusData?.statusTimestamp?.statusDate || '').trim(),
        lat,
        lng,
        distanceToRouteMiles,
        distanceToHomeMiles,
        routeProgress,
      };

      const isOnRoute = orig && distanceToRouteMiles <= routeCorridorMiles && routeProgress < 0.98;
      if (isOnRoute) {
        chainControls.push(item);
      } else if (distanceToHomeMiles <= 25) {
        nearbyPasses.push(item);
      }
    }

    // Active Lane / Full Closures (LCS)
    for (const row of res.value.lcs) {
      const l = row?.lcs;
      const cl = l?.closure;
      if (!l || !cl) continue;
      if (String(cl?.code1022?.isCode1022).toLowerCase() === 'true') continue;
      if (String(cl?.code1098?.isCode1098).toLowerCase() === 'true') continue;

      const ts = cl.closureTimestamp || {};
      const startEpoch = Number(ts.closureStartEpoch) || 0;
      const endEpoch = Number(ts.closureEndEpoch) || 0;
      const indefinite = String(ts.isClosureEndIndefinite).toLowerCase() === 'true';
      const is1097 = String(cl?.code1097?.isCode1097).toLowerCase() === 'true';
      const isActiveNow = is1097 || (startEpoch > 0 && startEpoch <= nowSec && (indefinite || endEpoch >= nowSec));
      if (!isActiveNow) continue;

      const b = l?.location?.begin || {};
      const lat = Number(b.beginLatitude);
      const lng = Number(b.beginLongitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const id = `lcs-${l.index || `${lat.toFixed(4)},${lng.toFixed(4)}`}`;
      if (seenLcs.has(id)) continue;
      seenLcs.add(id);

      const { distanceToRouteMiles, routeProgress } = closestOnPath(lat, lng, sampled);
      const distanceToHomeMiles = Math.round(haversineMiles(lat, lng, dest.lat, dest.lng) * 10) / 10;
      const onRoute = orig && distanceToRouteMiles <= (hasPolyline ? 2.5 : 5.0) && routeProgress < 0.98;
      if (!onRoute && distanceToHomeMiles > 15) continue;

      const typeOfClosure = String(cl.typeOfClosure || 'Closure').trim();
      const isFullClosure = /full/i.test(typeOfClosure);
      const route = String(b.beginRoute || '').trim();

      const item = {
        id,
        kind: 'closure',
        status: isFullClosure ? 'FULL CLOSURE' : `${typeOfClosure} Closure`,
        isClosed: isFullClosure,
        route,
        direction: String(l?.location?.travelFlowDirection || b.beginDirection || '').trim(),
        locationName: String(b.beginLocationName || '').trim(),
        nearbyPlace: String(b.beginNearbyPlace || '').trim(),
        typeOfWork: String(cl.typeOfWork || '').trim(),
        lanesClosed: String(cl.lanesClosed || '').trim(),
        estimatedDelay: String(cl.estimatedDelay || '').trim(),
        endDate: indefinite ? 'Indefinite' : String(ts.closureEndDate || '').trim(),
        lat,
        lng,
        distanceToRouteMiles,
        distanceToHomeMiles,
        routeProgress,
        onRoute,
      };

      if (onRoute) {
        closures.push(item);
      } else {
        const overlapsExisting = nearbyPasses.some(
          (p) => p.route === route && haversineMiles(p.lat, p.lng, lat, lng) <= 0.5
        );
        if (!overlapsExisting) {
          nearbyPasses.push(item);
        }
      }
    }
  }

  chainControls.sort((a, b) => a.routeProgress - b.routeProgress);
  closures.sort((a, b) => a.distanceToRouteMiles - b.distanceToRouteMiles);
  nearbyPasses.sort((a, b) => a.distanceToHomeMiles - b.distanceToHomeMiles);

  const onRouteClosures = closures.filter((c) => c.onRoute);
  const hasClosedOnRoute =
    chainControls.some((c) => c.isClosed) || onRouteClosures.some((c) => c.isClosed);
  const hasCautionOnRoute = chainControls.length > 0 || onRouteClosures.length > 0;
  const hasVeryNearPass = nearbyPasses.some((p) => p.distanceToHomeMiles <= 10);

  let level = 'clear';
  let headline = 'Clear Drive — No Chain Controls on Route';
  let subtext = `Checked ${districtsChecked.join(', ')} live status.`;

  if (hasClosedOnRoute) {
    level = 'closed';
    const firstClosed =
      chainControls.find((c) => c.isClosed) || onRouteClosures.find((c) => c.isClosed);
    headline = `Closure on Route: ${firstClosed.route} ${firstClosed.locationName}`.trim();
    subtext = 'Verify Caltrans QuickMap before departing.';
  } else if (hasCautionOnRoute) {
    level = 'caution';
    const chainSummary = chainControls.map((c) => `${c.route} ${c.status}`).slice(0, 3).join(', ');
    headline = chainSummary
      ? `Chain Controls Active: ${chainSummary}`
      : `${onRouteClosures.length} Active Closure${onRouteClosures.length === 1 ? '' : 's'} on Route`;
    subtext = 'Check traction requirements and drive times before leaving.';
  } else if (hasVeryNearPass) {
    level = 'caution';
    const np = nearbyPasses[0];
    headline = `Drive Clear · Pass Advisory Nearby (${np.route} ${np.status})`;
    subtext = `${np.locationName} is ${np.distanceToHomeMiles} mi from the lakehouse.`;
  }

  return {
    applicable: true,
    level,
    headline,
    subtext,
    chainControls,
    closures,
    nearbyPasses: nearbyPasses.slice(0, 6),
    districtsChecked,
    fetchedAt: new Date().toISOString(),
  };
}
