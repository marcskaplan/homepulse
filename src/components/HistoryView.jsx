import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSun,
  Droplets,
  Loader2,
  MountainSnow,
  RefreshCw,
  Snowflake,
  Sun,
  Thermometer,
  Wind,
} from 'lucide-react';

const WINDOWS = [
  { id: 7, label: '7D' },
  { id: 14, label: '14D' },
  { id: 30, label: '30D' },
  { id: 60, label: '60D' },
];

const FILTERS = [
  { id: 'all', label: 'All Days' },
  { id: 'snow', label: 'Snow Days' },
  { id: 'precip', label: 'Precip Days' },
  { id: 'freezing', label: 'Freezing (≤32°F)' },
];

function WeatherIcon({ code, className = 'w-4 h-4' }) {
  const c = Number(code);
  if (c === 0) return <Sun className={`${className} text-[var(--accent-warm)]`} />;
  if (c <= 2) return <CloudSun className={`${className} text-[var(--accent-warm)]`} />;
  if (c === 3 || c === 45 || c === 48) return <Cloud className={`${className} text-[var(--text-muted)]`} />;
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) {
    return <CloudRain className={`${className} text-[var(--accent-primary)]`} />;
  }
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) {
    return <Snowflake className={`${className} text-[var(--accent-ice)]`} />;
  }
  if (c >= 95) return <CloudLightning className={`${className} text-[var(--accent-warm)]`} />;
  return <CloudSun className={`${className} text-[var(--text-muted)]`} />;
}

function formatShortDate(dateStr) {
  if (!dateStr) return '—';
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function formatRowDate(dateStr) {
  if (!dateStr) return '—';
  const [y, m, d] = String(dateStr).split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function computeSummary(days) {
  let totalSnowfallInches = 0;
  let totalPrecipInches = 0;
  let snowDays = 0;
  let precipDays = 0;
  let freezingDays = 0;
  let peakSnowDepthInches = 0;
  let peakSnowDepthDate = '';
  let biggestSnowDayInches = 0;
  let biggestSnowDayDate = '';
  let highestTempF = -Infinity;
  let highestTempDate = '';
  let lowestTempF = Infinity;
  let lowestTempDate = '';
  let highSum = 0;
  let highCount = 0;
  let lowSum = 0;
  let lowCount = 0;
  let maxWindGustMph = 0;
  let maxWindGustDate = '';

  for (const d of days) {
    totalSnowfallInches += Number(d.snowfallInches) || 0;
    totalPrecipInches += Number(d.precipInches) || 0;
    if ((Number(d.snowfallInches) || 0) >= 0.1) snowDays += 1;
    if ((Number(d.precipInches) || 0) >= 0.01) precipDays += 1;
    if (d.tempMinF !== null && Number.isFinite(d.tempMinF) && d.tempMinF <= 32) freezingDays += 1;
    if ((Number(d.snowDepthMaxInches) || 0) >= peakSnowDepthInches && d.snowDepthMaxInches > 0) {
      peakSnowDepthInches = Number(d.snowDepthMaxInches);
      peakSnowDepthDate = d.date;
    }
    if ((Number(d.snowfallInches) || 0) > biggestSnowDayInches) {
      biggestSnowDayInches = Number(d.snowfallInches);
      biggestSnowDayDate = d.date;
    }
    if (d.tempMaxF !== null && Number.isFinite(d.tempMaxF)) {
      highSum += d.tempMaxF;
      highCount += 1;
      if (d.tempMaxF > highestTempF) {
        highestTempF = d.tempMaxF;
        highestTempDate = d.date;
      }
    }
    if (d.tempMinF !== null && Number.isFinite(d.tempMinF)) {
      lowSum += d.tempMinF;
      lowCount += 1;
      if (d.tempMinF < lowestTempF) {
        lowestTempF = d.tempMinF;
        lowestTempDate = d.date;
      }
    }
    if ((Number(d.gustMaxMph) || 0) > maxWindGustMph) {
      maxWindGustMph = Number(d.gustMaxMph);
      maxWindGustDate = d.date;
    }
  }

  const latestDepth = days.length > 0 ? Number(days[days.length - 1].snowDepthEndInches) || 0 : 0;

  return {
    totalSnowfallInches: Math.round(totalSnowfallInches * 10) / 10,
    totalPrecipInches: Math.round(totalPrecipInches * 100) / 100,
    snowDays,
    precipDays,
    freezingDays,
    peakSnowDepthInches: Math.round(peakSnowDepthInches * 10) / 10,
    peakSnowDepthDate,
    latestSnowDepthInches: Math.round(latestDepth * 10) / 10,
    biggestSnowDayInches: Math.round(biggestSnowDayInches * 10) / 10,
    biggestSnowDayDate,
    highestTempF: Number.isFinite(highestTempF) ? Math.round(highestTempF * 10) / 10 : null,
    highestTempDate,
    lowestTempF: Number.isFinite(lowestTempF) ? Math.round(lowestTempF * 10) / 10 : null,
    lowestTempDate,
    avgHighF: highCount > 0 ? Math.round((highSum / highCount) * 10) / 10 : null,
    avgLowF: lowCount > 0 ? Math.round((lowSum / lowCount) * 10) / 10 : null,
    maxWindGustMph: Math.round(maxWindGustMph * 10) / 10,
    maxWindGustDate,
  };
}

function SnowHistoryChart({ days }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const W = 820;
  const H = 220;
  const PAD = { top: 20, right: 44, bottom: 28, left: 42 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const maxSnow = Math.max(4, ...days.map((d) => Number(d.snowfallInches) || 0)) * 1.15;
  const maxDepth = Math.max(4, ...days.map((d) => Number(d.snowDepthMaxInches) || 0)) * 1.15;

  const xFor = (i) =>
    days.length <= 1 ? PAD.left + plotW / 2 : PAD.left + (i / (days.length - 1)) * plotW;
  const ySnowFor = (v) => PAD.top + plotH - (Math.max(0, v) / maxSnow) * plotH;
  const yDepthFor = (v) => PAD.top + plotH - (Math.max(0, v) / maxDepth) * plotH;

  const barW = Math.max(3, Math.min(22, (plotW / Math.max(1, days.length)) * 0.68));

  const depthPoints = days.map((d, i) => `${xFor(i).toFixed(1)},${yDepthFor(d.snowDepthMaxInches || 0).toFixed(1)}`);
  const depthLine = depthPoints.length > 0 ? `M ${depthPoints.join(' L ')}` : '';
  const depthArea =
    depthPoints.length > 1
      ? `${depthLine} L ${xFor(days.length - 1).toFixed(1)},${(PAD.top + plotH).toFixed(1)} L ${xFor(0).toFixed(1)},${(PAD.top + plotH).toFixed(1)} Z`
      : '';

  const tickStep = Math.max(1, Math.floor(days.length / 6));
  const activeDay = hoverIdx !== null && days[hoverIdx] ? days[hoverIdx] : days[days.length - 1];
  const activeX = hoverIdx !== null ? xFor(hoverIdx) : null;

  return (
    <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-base text-[var(--text-primary)] inline-flex items-center gap-2">
            <Snowflake className="w-4 h-4 text-[var(--accent-ice)]" />
            <span>Snowfall &amp; Snowpack Depth</span>
          </h3>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Daily new snowfall bars (left axis) with max snowpack depth line (right axis)
          </p>
        </div>

        {activeDay && (
          <div className="hp-well rounded-xl px-3 py-1.5 text-[11px] flex flex-wrap items-center gap-3 font-mono-num">
            <span className="font-semibold text-[var(--text-primary)]">{formatShortDate(activeDay.date)}</span>
            <span className="text-[var(--accent-ice)]">+{Number(activeDay.snowfallInches).toFixed(1)}&quot; snow</span>
            <span className="text-[var(--accent-primary)]">{Number(activeDay.snowDepthMaxInches).toFixed(1)}&quot; pack</span>
            <span className="text-[var(--text-muted)]">{Number(activeDay.precipInches).toFixed(2)}&quot; precip</span>
          </div>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full min-w-[520px] h-[215px] select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="hpSnowpackFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.24" />
              <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal Grid */}
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = PAD.top + plotH * (1 - t);
            return (
              <g key={t}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={PAD.left + plotW}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={t === 0 ? undefined : '3 4'}
                />
                <text x={PAD.left - 8} y={y + 3.5} textAnchor="end" fontSize="10" fill="var(--text-muted)">
                  {(maxSnow * t).toFixed(t === 0 ? 0 : 1)}&quot;
                </text>
                <text x={PAD.left + plotW + 8} y={y + 3.5} textAnchor="start" fontSize="10" fill="var(--accent-primary)">
                  {(maxDepth * t).toFixed(0)}&quot;
                </text>
              </g>
            );
          })}

          {/* Snowpack Area & Line */}
          {depthArea && <path d={depthArea} fill="url(#hpSnowpackFill)" />}
          {depthLine && (
            <path d={depthLine} fill="none" stroke="var(--accent-primary)" strokeWidth="2.2" strokeLinejoin="round" />
          )}

          {/* Daily New Snow Bars */}
          {days.map((d, i) => {
            const val = Number(d.snowfallInches) || 0;
            const y = ySnowFor(val);
            const h = Math.max(0, PAD.top + plotH - y);
            const isHover = hoverIdx === i;
            return (
              <rect
                key={d.date}
                x={xFor(i) - barW / 2}
                y={y}
                width={barW}
                height={h}
                rx="2"
                fill="var(--accent-ice)"
                opacity={isHover ? 1 : 0.78}
              />
            );
          })}

          {/* Hover Crosshair */}
          {activeX !== null && activeDay && (
            <g>
              <line
                x1={activeX}
                y1={PAD.top}
                x2={activeX}
                y2={PAD.top + plotH}
                stroke="var(--text-muted)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              <circle
                cx={activeX}
                cy={yDepthFor(activeDay.snowDepthMaxInches || 0)}
                r="4"
                fill="var(--accent-primary)"
                stroke="var(--bg-surface)"
                strokeWidth="1.5"
              />
            </g>
          )}

          {/* X-axis Labels */}
          {days.map((d, i) => {
            if (i % tickStep !== 0 && i !== days.length - 1) return null;
            return (
              <text key={`x-${d.date}`} x={xFor(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--text-muted)">
                {formatShortDate(d.date)}
              </text>
            );
          })}

          {/* Invisible Hover Zones */}
          {days.map((d, i) => {
            const stepW = days.length <= 1 ? plotW : plotW / (days.length - 1);
            return (
              <rect
                key={`hz-${d.date}`}
                x={Math.max(PAD.left, xFor(i) - stepW / 2)}
                y={PAD.top}
                width={stepW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

function TempRangeChart({ days }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const W = 820;
  const H = 220;
  const PAD = { top: 20, right: 20, bottom: 28, left: 42 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  let minT = Infinity;
  let maxT = -Infinity;
  for (const d of days) {
    if (Number.isFinite(d.tempMinF) && d.tempMinF < minT) minT = d.tempMinF;
    if (Number.isFinite(d.tempMaxF) && d.tempMaxF > maxT) maxT = d.tempMaxF;
  }
  if (!Number.isFinite(minT)) minT = 10;
  if (!Number.isFinite(maxT)) maxT = 60;
  const yMin = Math.floor((Math.min(minT, 30) - 5) / 10) * 10;
  const yMax = Math.ceil((Math.max(maxT, 35) + 5) / 10) * 10;
  const span = Math.max(10, yMax - yMin);

  const xFor = (i) =>
    days.length <= 1 ? PAD.left + plotW / 2 : PAD.left + (i / (days.length - 1)) * plotW;
  const yFor = (t) => PAD.top + plotH - ((t - yMin) / span) * plotH;

  const valid = days
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => Number.isFinite(d.tempMaxF) && Number.isFinite(d.tempMinF));

  const highLine = valid.length > 0 ? `M ${valid.map(({ d, i }) => `${xFor(i).toFixed(1)},${yFor(d.tempMaxF).toFixed(1)}`).join(' L ')}` : '';
  const lowLine = valid.length > 0 ? `M ${valid.map(({ d, i }) => `${xFor(i).toFixed(1)},${yFor(d.tempMinF).toFixed(1)}`).join(' L ')}` : '';
  const bandPath =
    valid.length > 1
      ? `${highLine} L ${[...valid].reverse().map(({ d, i }) => `${xFor(i).toFixed(1)},${yFor(d.tempMinF).toFixed(1)}`).join(' L ')} Z`
      : '';

  const showFreeze = 32 >= yMin && 32 <= yMax;
  const tickStep = Math.max(1, Math.floor(days.length / 6));
  const activeDay = hoverIdx !== null && days[hoverIdx] ? days[hoverIdx] : days[days.length - 1];
  const activeX = hoverIdx !== null ? xFor(hoverIdx) : null;

  return (
    <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold text-base text-[var(--text-primary)] inline-flex items-center gap-2">
            <Thermometer className="w-4 h-4 text-[var(--accent-warm)]" />
            <span>Daily High &amp; Low Temperature</span>
          </h3>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Daily temperature range band with dashed 32°F freezing reference line
          </p>
        </div>

        {activeDay && (
          <div className="hp-well rounded-xl px-3 py-1.5 text-[11px] flex flex-wrap items-center gap-3 font-mono-num">
            <span className="font-semibold text-[var(--text-primary)]">{formatShortDate(activeDay.date)}</span>
            <span className="text-[var(--accent-warm)]">
              Hi {activeDay.tempMaxF !== null ? `${Math.round(activeDay.tempMaxF)}°` : '—'}
            </span>
            <span className="text-[var(--accent-primary)]">
              Lo {activeDay.tempMinF !== null ? `${Math.round(activeDay.tempMinF)}°` : '—'}
            </span>
            <span className="text-[var(--text-muted)]">
              Avg {activeDay.tempMeanF !== null ? `${Math.round(activeDay.tempMeanF)}°` : '—'}
            </span>
          </div>
        )}
      </div>

      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full min-w-[520px] h-[215px] select-none"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id="hpTempBandFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-warm)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0.18" />
            </linearGradient>
          </defs>

          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const temp = yMin + span * t;
            const y = yFor(temp);
            return (
              <g key={t}>
                <line
                  x1={PAD.left}
                  y1={y}
                  x2={PAD.left + plotW}
                  y2={y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={t === 0 ? undefined : '3 4'}
                />
                <text x={PAD.left - 8} y={y + 3.5} textAnchor="end" fontSize="10" fill="var(--text-muted)">
                  {Math.round(temp)}°
                </text>
              </g>
            );
          })}

          {showFreeze && (
            <g>
              <line
                x1={PAD.left}
                y1={yFor(32)}
                x2={PAD.left + plotW}
                y2={yFor(32)}
                stroke="var(--accent-ice)"
                strokeWidth="1.2"
                strokeDasharray="5 4"
                opacity="0.85"
              />
              <text x={PAD.left + 6} y={yFor(32) - 4} fontSize="9.5" fill="var(--accent-ice)" fontWeight="600">
                32°F Freeze
              </text>
            </g>
          )}

          {bandPath && <path d={bandPath} fill="url(#hpTempBandFill)" />}
          {highLine && <path d={highLine} fill="none" stroke="var(--accent-warm)" strokeWidth="2.1" strokeLinejoin="round" />}
          {lowLine && <path d={lowLine} fill="none" stroke="var(--accent-primary)" strokeWidth="2.1" strokeLinejoin="round" />}

          {activeX !== null && activeDay && (
            <g>
              <line
                x1={activeX}
                y1={PAD.top}
                x2={activeX}
                y2={PAD.top + plotH}
                stroke="var(--text-muted)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
              {Number.isFinite(activeDay.tempMaxF) && (
                <circle cx={activeX} cy={yFor(activeDay.tempMaxF)} r="3.8" fill="var(--accent-warm)" stroke="var(--bg-surface)" strokeWidth="1.5" />
              )}
              {Number.isFinite(activeDay.tempMinF) && (
                <circle cx={activeX} cy={yFor(activeDay.tempMinF)} r="3.8" fill="var(--accent-primary)" stroke="var(--bg-surface)" strokeWidth="1.5" />
              )}
            </g>
          )}

          {days.map((d, i) => {
            if (i % tickStep !== 0 && i !== days.length - 1) return null;
            return (
              <text key={`tx-${d.date}`} x={xFor(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--text-muted)">
                {formatShortDate(d.date)}
              </text>
            );
          })}

          {days.map((d, i) => {
            const stepW = days.length <= 1 ? plotW : plotW / (days.length - 1);
            return (
              <rect
                key={`thz-${d.date}`}
                x={Math.max(PAD.left, xFor(i) - stepW / 2)}
                y={PAD.top}
                width={stepW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
              />
            );
          })}
        </svg>
      </div>
    </div>
  );
}

export default function HistoryView({
  lakehouseName = 'Lakehouse',
  latitude = 44.3125,
  longitude = -74.1292,
}) {
  const [historyData, setHistoryData] = useState(null);
  const [snowSensors, setSnowSensors] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [windowDays, setWindowDays] = useState(60);
  const [filterMode, setFilterMode] = useState('all');
  const [sortMode, setSortMode] = useState('newest');
  const [showAllRows, setShowAllRows] = useState(false);

  const loadHistory = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const qs = new URLSearchParams({
          lat: String(latitude),
          lon: String(longitude),
          days: '60',
          ...(forceRefresh ? { refresh: '1' } : {}),
        });
        const sensorQs = new URLSearchParams({
          lat: String(latitude),
          lon: String(longitude),
          ...(forceRefresh ? { refresh: '1' } : {}),
        });
        const [res, sensorRes] = await Promise.all([
          fetch(`/api/weather/history?${qs.toString()}`),
          fetch(`/api/weather/snow-sensors?${sensorQs.toString()}`).catch(() => null),
        ]);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `History unavailable (HTTP ${res.status}).`);
        }
        setHistoryData(data);
        if (sensorRes && sensorRes.ok) {
          const sensorData = await sensorRes.json().catch(() => null);
          if (sensorData) setSnowSensors(sensorData);
        }
      } catch (err) {
        setError(err?.message || 'Could not load historical weather right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [latitude, longitude]
  );

  useEffect(() => {
    loadHistory(false);
  }, [loadHistory]);

  const windowSlice = useMemo(() => {
    const all = Array.isArray(historyData?.days) ? historyData.days : [];
    if (all.length === 0) return [];
    return all.slice(Math.max(0, all.length - windowDays));
  }, [historyData, windowDays]);

  const summary = useMemo(() => computeSummary(windowSlice), [windowSlice]);

  const tempBounds = useMemo(() => {
    let min = Infinity;
    let max = -Infinity;
    for (const d of windowSlice) {
      if (Number.isFinite(d.tempMinF) && d.tempMinF < min) min = d.tempMinF;
      if (Number.isFinite(d.tempMaxF) && d.tempMaxF > max) max = d.tempMaxF;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
      return { min: (Number.isFinite(min) ? min : 20) - 5, max: (Number.isFinite(max) ? max : 50) + 5 };
    }
    return { min, max };
  }, [windowSlice]);

  const filteredRows = useMemo(() => {
    const filtered = windowSlice.filter((d) => {
      if (filterMode === 'snow') return (Number(d.snowfallInches) || 0) >= 0.1;
      if (filterMode === 'precip') return (Number(d.precipInches) || 0) >= 0.01;
      if (filterMode === 'freezing') return d.tempMinF !== null && d.tempMinF <= 32;
      return true;
    });
    if (sortMode === 'snow') {
      return [...filtered].sort(
        (a, b) => (Number(b.snowfallInches) || 0) - (Number(a.snowfallInches) || 0) || b.date.localeCompare(a.date)
      );
    }
    return [...filtered].sort((a, b) => b.date.localeCompare(a.date));
  }, [windowSlice, filterMode, sortMode]);

  const visibleRows = showAllRows ? filteredRows : filteredRows.slice(0, 15);

  if (loading && !historyData) {
    return (
      <div className="hp-card rounded-2xl p-10 flex items-center justify-center gap-3 text-sm text-[var(--text-muted)]">
        <Loader2 className="w-5 h-5 animate-spin text-[var(--accent-primary)]" />
        <span>Loading 60 days of historical weather for {lakehouseName}…</span>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--error-border)] bg-[var(--error-bg)] px-4 py-3 text-xs text-[var(--error-text)] flex items-center justify-between gap-3"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadHistory(true)}
            className="font-semibold hover:underline cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Header & Range Switcher */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="font-semibold text-xl sm:text-2xl text-[var(--text-primary)]">
            Weather History
          </h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5 font-mono-num">
            {lakehouseName}
            {windowSlice.length > 0 &&
              ` · ${formatShortDate(windowSlice[0].date)} – ${formatShortDate(windowSlice[windowSlice.length - 1].date)} (${windowSlice.length} days)`}
            {historyData?.source ? ` · ${historyData.source}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl hp-well p-0.5 gap-0.5">
            {WINDOWS.map((w) => {
              const active = windowDays === w.id;
              return (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => {
                    setWindowDays(w.id);
                    setShowAllRows(false);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-xs font-mono-num transition cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {w.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => loadHistory(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost disabled:opacity-60 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* 4 Summary Telemetry Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3.5">
        <div className="hp-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="flex items-center justify-between text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>Total Snowfall</span>
            <Snowflake className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--accent-ice)] shrink-0" />
          </div>
          <div className="font-mono-num text-2xl sm:text-3xl font-semibold text-[var(--text-primary)]">
            {summary.totalSnowfallInches.toFixed(1)}<span className="text-base sm:text-lg text-[var(--text-muted)]">&quot;</span>
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-[var(--text-muted)] leading-snug">
            {summary.snowDays} snow {summary.snowDays === 1 ? 'day' : 'days'}
            {summary.biggestSnowDayInches > 0 &&
              ` · Peak ${summary.biggestSnowDayInches.toFixed(1)}" on ${formatShortDate(summary.biggestSnowDayDate)}`}
          </div>
        </div>

        <div className="hp-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="flex items-center justify-between text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>Peak Snowpack</span>
            <MountainSnow className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--accent-primary)] shrink-0" />
          </div>
          <div className="font-mono-num text-2xl sm:text-3xl font-semibold text-[var(--text-primary)]">
            {summary.peakSnowDepthInches.toFixed(1)}<span className="text-base sm:text-lg text-[var(--text-muted)]">&quot;</span>
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-[var(--text-muted)] leading-snug">
            {summary.peakSnowDepthDate ? `Peak ${formatShortDate(summary.peakSnowDepthDate)}` : 'No measurable pack'}
            {` · Latest ${summary.latestSnowDepthInches.toFixed(1)}"`}
          </div>
        </div>

        <div className="hp-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="flex items-center justify-between text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>Temp Range</span>
            <Thermometer className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--accent-warm)] shrink-0" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-semibold flex items-baseline gap-1.5 sm:gap-2">
            <span className="text-[var(--accent-warm)]">
              {summary.highestTempF !== null ? `${Math.round(summary.highestTempF)}°` : '—'}
            </span>
            <span className="text-xs sm:text-sm text-[var(--text-muted)]">/</span>
            <span className="text-[var(--accent-primary)]">
              {summary.lowestTempF !== null ? `${Math.round(summary.lowestTempF)}°` : '—'}
            </span>
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-[var(--text-muted)] leading-snug">
            Avg {summary.avgHighF !== null ? `${Math.round(summary.avgHighF)}°` : '—'} /{' '}
            {summary.avgLowF !== null ? `${Math.round(summary.avgLowF)}°` : '—'} · {summary.freezingDays} freeze
          </div>
        </div>

        <div className="hp-card rounded-2xl p-3.5 sm:p-4 space-y-1">
          <div className="flex items-center justify-between text-[10px] sm:text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            <span>Precip &amp; Gust</span>
            <Droplets className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--accent-ok)] shrink-0" />
          </div>
          <div className="font-mono-num text-xl sm:text-2xl font-semibold text-[var(--text-primary)] flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span>{summary.totalPrecipInches.toFixed(2)}&quot;</span>
            <span className="text-xs sm:text-sm font-normal text-[var(--text-muted)] inline-flex items-center gap-1">
              <Wind className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              {Math.round(summary.maxWindGustMph)} mph
            </span>
          </div>
          <div className="text-[10.5px] sm:text-[11px] text-[var(--text-muted)] leading-snug">
            {summary.precipDays} wet {summary.precipDays === 1 ? 'day' : 'days'}
            {summary.maxWindGustDate && ` · Max ${formatShortDate(summary.maxWindGustDate)}`}
          </div>
        </div>
      </div>

      {/* Real Measured Snowpack Sensors (CA CDEC & USDA SNOTEL) */}
      {snowSensors?.stations?.length > 0 && (
        <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-3.5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="font-semibold text-lg text-[var(--text-primary)] inline-flex items-center gap-2">
                <MountainSnow className="w-4.5 h-4.5 text-[var(--accent-ice)]" />
                <span>Measured Sierra Snowpack Sensors</span>
              </h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Live ultrasonic depth gauges &amp; snow pillows ({snowSensors.sourcesChecked?.join(' + ') || 'CDEC / SNOTEL'}) — QC-filtered and fused with elevation-adjusted models.
              </p>
            </div>
          </div>

          {history?.sensorEstimate?.estimatedDepthInches != null && (
            <div className="hp-well rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-[var(--text-secondary)]">
                <span className="font-semibold text-[var(--text-primary)]">
                  Elevation-Adjusted Estimate (~{Number(history.sensorEstimate.targetElevationFt).toLocaleString()} ft):
                </span>{' '}
                <span className="font-mono-num font-semibold text-[var(--accent-ice)]">
                  {Number(history.sensorEstimate.estimatedDepthInches).toFixed(1)}&quot; snowpack
                </span>
                {' · '}
                <span className="font-mono-num text-[var(--text-primary)]">
                  24h: +{Number(history.sensorEstimate.estimated24hSnowInches || 0).toFixed(1)}&quot;
                </span>
              </div>
              <span className="text-[11px] text-[var(--text-muted)] font-mono-num">
                {history.sensorEstimate.stationCount} verified nearby {history.sensorEstimate.stationCount === 1 ? 'gauge' : 'gauges'}
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {snowSensors.stations.map((st) => {
              const d24 = st.change24hInches;
              const d7 = st.change7dInches;
              return (
                <div
                  key={st.id}
                  className="hp-well rounded-xl p-3.5 space-y-2 flex flex-col justify-between"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[var(--text-primary)] truncate">
                        {st.name}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] font-mono-num">
                        {st.elevationFt ? `${st.elevationFt.toLocaleString()} ft` : '—'} · {st.distanceMiles} mi away
                      </div>
                    </div>
                    <span
                      className={`text-[10px] font-bold uppercase tracking-wide rounded-full px-2 py-0.5 shrink-0 ${
                        st.network === 'CA CDEC'
                          ? 'bg-sky-500/15 text-sky-500'
                          : 'bg-emerald-500/15 text-emerald-500'
                      }`}
                    >
                      {st.network}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between gap-3">
                    <div>
                      <div className="font-mono-num text-2xl font-semibold text-[var(--text-primary)]">
                        {st.snowDepthInches !== null ? (
                          <>
                            {st.snowDepthInches.toFixed(1)}
                            <span className="text-sm text-[var(--text-muted)]">&quot;</span>
                          </>
                        ) : (
                          '—'
                        )}
                      </div>
                      <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">
                        Snow Depth
                      </div>
                    </div>

                    <div className="text-right font-mono-num text-[11px] space-y-0.5">
                      {st.sweInches !== null && (
                        <div className="text-[var(--accent-primary)] font-semibold">
                          {st.sweInches.toFixed(1)}&quot; SWE
                        </div>
                      )}
                      <div className="text-[var(--text-muted)]">
                        {d24 !== null && (
                          <span className={d24 > 0 ? 'text-[var(--accent-ice)] font-semibold' : ''}>
                            24h: {d24 > 0 ? '+' : ''}{d24.toFixed(1)}&quot;
                          </span>
                        )}
                        {d24 !== null && d7 !== null && ' · '}
                        {d7 !== null && (
                          <span>
                            7d: {d7 > 0 ? '+' : ''}{d7.toFixed(1)}&quot;
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] font-mono-num pt-1 border-t border-[var(--border-subtle)]">
                    <span>Station {st.stationCode}</span>
                    <span>
                      {st.observedDate ? `Obs ${formatShortDate(st.observedDate)}` : ''}
                      {st.tempF !== null ? ` · ${Math.round(st.tempF)}°F` : ''}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Interactive SVG Charts */}
      {windowSlice.length > 0 && (
        <div className="space-y-4">
          <SnowHistoryChart days={windowSlice} />
          <TempRangeChart days={windowSlice} />
        </div>
      )}

      {/* Filterable Daily Weather Log */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-lg text-[var(--text-primary)]">
              Daily Weather Log
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Showing {visibleRows.length} of {filteredRows.length} matching days
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 max-w-full">
            <div className="inline-flex flex-nowrap overflow-x-auto hp-scroll-hidden max-w-full rounded-xl hp-well p-0.5 gap-0.5">
              {FILTERS.map((f) => {
                const active = filterMode === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setFilterMode(f.id);
                      setShowAllRows(false);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setSortMode((s) => (s === 'newest' ? 'snow' : 'newest'))}
              className="rounded-lg hp-btn-ghost px-2.5 py-1.5 text-[11px] font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              Sort: {sortMode === 'newest' ? 'Newest First' : 'Most Snow'}
            </button>
          </div>
        </div>

        {filteredRows.length === 0 ? (
          <div className="hp-well rounded-xl px-4 py-6 text-center text-xs text-[var(--text-muted)]">
            No days match this filter inside the selected {windowDays}-day window.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {visibleRows.map((d) => {
              const rangeSpan = Math.max(1, tempBounds.max - tempBounds.min);
              const leftPct = Number.isFinite(d.tempMinF)
                ? Math.max(0, Math.min(100, ((d.tempMinF - tempBounds.min) / rangeSpan) * 100))
                : 0;
              const widthPct =
                Number.isFinite(d.tempMaxF) && Number.isFinite(d.tempMinF)
                  ? Math.max(4, Math.min(100 - leftPct, ((d.tempMaxF - d.tempMinF) / rangeSpan) * 100))
                  : 10;

              return (
                <div
                  key={d.date}
                  className="py-2.5 grid grid-cols-1 md:grid-cols-[135px_1.1fr_1.4fr_auto] items-center gap-2 md:gap-4 text-xs"
                >
                  <div className="font-mono-num font-semibold text-[var(--text-primary)]">
                    {formatRowDate(d.date)}
                    {d.isPartialToday && (
                      <span className="ml-1.5 text-[10px] font-medium text-[var(--text-muted)] font-sans">
                        (so far)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2 min-w-0">
                    <WeatherIcon code={d.weatherCode} className="w-4 h-4 shrink-0" />
                    <span className="text-[var(--text-secondary)] truncate">{d.conditionLabel}</span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <span className="font-mono-num text-[var(--accent-primary)] w-8 text-right shrink-0">
                      {d.tempMinF !== null ? `${Math.round(d.tempMinF)}°` : '—'}
                    </span>
                    <div className="flex-1 h-2 rounded-full hp-well relative overflow-hidden min-w-[70px]">
                      <div
                        className="absolute top-0 bottom-0 rounded-full"
                        style={{
                          left: `${leftPct}%`,
                          width: `${widthPct}%`,
                          background: 'linear-gradient(90deg, var(--accent-primary), var(--accent-warm))',
                        }}
                      />
                    </div>
                    <span className="font-mono-num text-[var(--accent-warm)] w-8 shrink-0">
                      {d.tempMaxF !== null ? `${Math.round(d.tempMaxF)}°` : '—'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 font-mono-num text-[11px] md:justify-end">
                    <span className={d.snowfallInches >= 0.1 ? 'text-[var(--accent-ice)] font-semibold' : 'text-[var(--text-muted)]'}>
                      ❄ {Number(d.snowfallInches).toFixed(1)}&quot;
                    </span>
                    <span className="text-[var(--text-secondary)]" title="Max snowpack depth">
                      Pack {Number(d.snowDepthMaxInches).toFixed(1)}&quot;
                    </span>
                    <span className="text-[var(--text-muted)]">
                      {Number(d.precipInches).toFixed(2)}&quot;
                    </span>
                    <span className="text-[var(--text-muted)]">
                      {Math.round(d.gustMaxMph)} mph
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {filteredRows.length > 15 && (
          <div className="pt-1 flex justify-center">
            <button
              type="button"
              onClick={() => setShowAllRows((prev) => !prev)}
              className="rounded-lg hp-btn-ghost px-4 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              {showAllRows ? 'Show fewer days' : `Show all ${filteredRows.length} days`}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
