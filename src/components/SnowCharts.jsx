import React, { useMemo, useState } from 'react';
import {
  Activity,
  Camera,
  Clock,
  Loader2,
  Snowflake,
  Thermometer,
  RefreshCw,
} from 'lucide-react';

const RANGES = [
  { id: '24h', label: '24h', hours: 24 },
  { id: '48h', label: '48h', hours: 48 },
  { id: '7d', label: '7d', hours: 168 },
];

const METRICS = [
  { id: 'rate', label: 'Snow / Hour', icon: Snowflake },
  { id: 'depth', label: 'Total Depth', icon: Activity },
  { id: 'temp', label: 'Temp & Rate', icon: Thermometer },
];

function toLocalHourKey(isoStr, timeZone = 'America/New_York') {
  if (!isoStr) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(isoStr)) {
    return `${isoStr.slice(0, 13)}:00`;
  }
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    const rawHour = get('hour');
    const hour = rawHour === '24' ? '00' : rawHour;
    return `${get('year')}-${get('month')}-${get('day')}T${hour}:00`;
  } catch {
    return `${date.toISOString().slice(0, 13)}:00`;
  }
}

function formatHourAxis(hourKey, isLongRange = false) {
  if (!hourKey || hourKey.length < 13) return '';
  const month = Number(hourKey.slice(5, 7));
  const day = Number(hourKey.slice(8, 10));
  const hour24 = Number(hourKey.slice(11, 13));
  const suffix = hour24 >= 12 ? 'p' : 'a';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  if (isLongRange) return `${month}/${day}`;
  return `${hour12}${suffix}`;
}

function formatHourReadout(hourKey, measuredAt) {
  if (measuredAt) {
    const d = new Date(measuredAt);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    }
  }
  if (!hourKey || hourKey.length < 13) return '—';
  const month = Number(hourKey.slice(5, 7));
  const day = Number(hourKey.slice(8, 10));
  const hour24 = Number(hourKey.slice(11, 13));
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${month}/${day} · ${hour12}:00 ${suffix}`;
}

function isCameraAiRow(row) {
  if (!row) return false;
  if (row.captureSource === 'hourly_camera_ai' || row.captureSource === 'manual_camera_ai') {
    return true;
  }
  return Boolean(row.thumbnailUrl) && row.confidence !== 'Station Only';
}

export default function SnowCharts({
  snowHistory = [],
  liveWeather,
  timezone = 'America/New_York',
  onOpenLightbox,
  onRunAutoSnowCheck,
  busyAction,
  isSample,
}) {
  const [range, setRange] = useState('24h');
  const [metric, setMetric] = useState('rate');
  const [selectedIdx, setSelectedIdx] = useState(null);

  const series = useMemo(() => {
    const byHour = new Map();

    // Seed with Open-Meteo hourly station readings (up to 48h)
    const weatherHours = Array.isArray(liveWeather?.hourlySeries) ? liveWeather.hourlySeries : [];
    for (const w of weatherHours) {
      const hk = toLocalHourKey(w.time, timezone);
      if (!hk) continue;
      byHour.set(hk, {
        hourKey: hk,
        stationRate: Math.max(0, Number(w.snowfallInches) || 0),
        stationDepth: Math.max(0, Number(w.snowDepthInches) || 0),
        tempF: Number.isFinite(Number(w.temperatureF)) ? Number(w.temperatureF) : null,
        cameraRate: null,
        cameraDepth: null,
        hasCameraAi: false,
        thumbnailUrl: '',
        measuredAt: '',
        reasoning: '',
        confidence: '',
        cameraName: '',
      });
    }

    // Layer snowMeasurements (oldest -> newest so newest wins within the same hour)
    const sortedMeasurements = [...snowHistory].sort((a, b) =>
      String(a.measuredAt || '').localeCompare(String(b.measuredAt || ''))
    );
    for (const row of sortedMeasurements) {
      const hk = row.hourKey || toLocalHourKey(row.measuredAt || row.dateKey, timezone);
      if (!hk) continue;
      const existing = byHour.get(hk) || {
        hourKey: hk,
        stationRate: Number.isFinite(Number(row.weatherHourlySnowInches))
          ? Math.max(0, Number(row.weatherHourlySnowInches))
          : 0,
        stationDepth: Number.isFinite(Number(row.weatherDepthInches))
          ? Math.max(0, Number(row.weatherDepthInches))
          : null,
        tempF: Number.isFinite(Number(row.temperatureF)) ? Number(row.temperatureF) : null,
        cameraRate: null,
        cameraDepth: null,
        hasCameraAi: false,
        thumbnailUrl: '',
        measuredAt: '',
        reasoning: '',
        confidence: '',
        cameraName: '',
      };

      const cameraAi = isCameraAiRow(row);
      const hourlyRate = Number.isFinite(Number(row.hourlySnowInches))
        ? Math.max(0, Number(row.hourlySnowInches))
        : null;
      const depth = Number.isFinite(Number(row.totalDepthInches))
        ? Math.max(0, Number(row.totalDepthInches))
        : null;

      byHour.set(hk, {
        ...existing,
        stationRate:
          existing.stationRate > 0 || !Number.isFinite(Number(row.weatherHourlySnowInches))
            ? existing.stationRate
            : Math.max(0, Number(row.weatherHourlySnowInches)),
        stationDepth:
          existing.stationDepth !== null
            ? existing.stationDepth
            : Number.isFinite(Number(row.weatherDepthInches))
              ? Math.max(0, Number(row.weatherDepthInches))
              : null,
        tempF: Number.isFinite(Number(row.temperatureF)) ? Number(row.temperatureF) : existing.tempF,
        cameraRate: cameraAi && hourlyRate !== null ? hourlyRate : existing.cameraRate,
        cameraDepth: cameraAi && depth !== null ? depth : existing.cameraDepth,
        hasCameraAi: cameraAi || existing.hasCameraAi,
        thumbnailUrl: row.thumbnailUrl || existing.thumbnailUrl,
        measuredAt: row.measuredAt || existing.measuredAt,
        reasoning: row.reasoning || existing.reasoning,
        confidence: row.confidence || existing.confidence,
        cameraName: row.cameraName || existing.cameraName,
      });
    }

    const ordered = Array.from(byHour.values()).sort((a, b) => a.hourKey.localeCompare(b.hourKey));
    const maxCount = range === '24h' ? 24 : range === '48h' ? 48 : 168;
    return ordered.slice(-maxCount);
  }, [liveWeather, snowHistory, timezone, range]);

  const summary = useMemo(() => {
    let peakRate = 0;
    let totalSnow = 0;
    for (const pt of series) {
      const effectiveRate = pt.hasCameraAi && pt.cameraRate !== null ? pt.cameraRate : pt.stationRate;
      if (effectiveRate > peakRate) peakRate = effectiveRate;
      totalSnow += effectiveRate;
    }
    const latestMeasured = snowHistory[0]?.measuredAt || '';
    const lastCheckLabel = latestMeasured
      ? new Date(latestMeasured).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : 'Waiting';
    return {
      peakRate: Math.round(peakRate * 10) / 10,
      totalSnow: Math.round(totalSnow * 10) / 10,
      lastCheckLabel,
    };
  }, [series, snowHistory]);

  const activePoint =
    selectedIdx !== null && series[selectedIdx]
      ? series[selectedIdx]
      : series.length > 0
        ? series[series.length - 1]
        : null;

  // SVG chart dimensions
  const W = 720;
  const H = 220;
  const PAD_L = 40;
  const PAD_R = 16;
  const PAD_T = 18;
  const PAD_B = 30;
  const INNER_W = W - PAD_L - PAD_R;
  const INNER_H = H - PAD_T - PAD_B;

  const n = series.length;
  const stepX = n > 0 ? INNER_W / n : INNER_W;
  const xCenter = (i) => PAD_L + i * stepX + stepX / 2;

  const maxRate = useMemo(
    () =>
      Math.max(
        0.5,
        ...series.map((p) => Math.max(p.stationRate || 0, p.cameraRate || 0))
      ) * 1.15,
    [series]
  );

  const maxDepth = useMemo(
    () =>
      Math.max(
        2,
        ...series.map((p) => Math.max(p.stationDepth || 0, p.cameraDepth || 0))
      ) * 1.15,
    [series]
  );

  const tempBounds = useMemo(() => {
    const temps = series.map((p) => p.tempF).filter((t) => t !== null);
    if (temps.length === 0) return { min: 10, max: 40 };
    const min = Math.floor(Math.min(...temps, 32) - 4);
    const max = Math.ceil(Math.max(...temps, 32) + 4);
    return { min, max: max === min ? min + 10 : max };
  }, [series]);

  const yRate = (v) => PAD_T + INNER_H - (Math.max(0, v) / maxRate) * INNER_H;
  const yDepth = (v) => PAD_T + INNER_H - (Math.max(0, v) / maxDepth) * INNER_H;
  const yTemp = (v) =>
    PAD_T + INNER_H - ((v - tempBounds.min) / (tempBounds.max - tempBounds.min)) * INNER_H;

  const buildPolyline = (getter, yFn) => {
    const segments = [];
    let current = [];
    series.forEach((pt, idx) => {
      const val = getter(pt);
      if (val === null || val === undefined || !Number.isFinite(val)) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
        return;
      }
      current.push({ x: xCenter(idx), y: yFn(val) });
    });
    if (current.length > 0) segments.push(current);
    return segments;
  };

  const labelInterval = n <= 12 ? 2 : n <= 24 ? 4 : n <= 48 ? 8 : Math.ceil(n / 6);

  const cameraDepthSegments = useMemo(
    () => buildPolyline((p) => p.cameraDepth, yDepth),
    [series, maxDepth]
  );
  const stationDepthSegments = useMemo(
    () => buildPolyline((p) => p.stationDepth, yDepth),
    [series, maxDepth]
  );
  const tempSegments = useMemo(
    () => buildPolyline((p) => p.tempF, yTemp),
    [series, tempBounds]
  );

  return (
    <div className="hp-card rounded-2xl p-4 sm:p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">
            Hourly Snowfall &amp; Depth
          </h2>
          <span className="inline-flex items-center gap-1 rounded-full hp-pill px-2.5 py-0.5 text-[11px] font-medium">
            <Clock className="w-3 h-3" />
            Auto · Hourly
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg hp-well p-0.5">
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setRange(r.id);
                  setSelectedIdx(null);
                }}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold font-mono-num transition cursor-pointer ${
                  range === r.id
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>

          {!isSample && onRunAutoSnowCheck && (
            <button
              type="button"
              onClick={onRunAutoSnowCheck}
              disabled={Boolean(busyAction)}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {busyAction === 'auto-snow' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>Run Check</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Pills + Metric Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div className="inline-flex flex-nowrap overflow-x-auto hp-scroll-hidden max-w-full rounded-xl hp-well p-0.5 gap-0.5">
          {METRICS.map((m) => {
            const Icon = m.icon;
            const active = metric === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setMetric(m.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="rounded-full hp-well px-2.5 py-1 text-[var(--text-secondary)]">
            Peak:{' '}
            <strong className="font-mono-num text-[var(--text-primary)]">
              {summary.peakRate.toFixed(1)}&quot;/hr
            </strong>
          </span>
          <span className="rounded-full hp-well px-2.5 py-1 text-[var(--text-secondary)]">
            {range} Total:{' '}
            <strong className="font-mono-num text-[var(--text-primary)]">
              {summary.totalSnow.toFixed(1)}&quot;
            </strong>
          </span>
          <span className="rounded-full hp-well px-2.5 py-1 text-[var(--text-secondary)]">
            Last Check:{' '}
            <strong className="font-mono-num text-[var(--text-primary)]">
              {summary.lastCheckLabel}
            </strong>
          </span>
        </div>
      </div>

      {/* SVG Chart */}
      {n === 0 ? (
        <div className="h-[220px] rounded-xl hp-well flex items-center justify-center text-xs text-[var(--text-muted)]">
          Hourly snow readings will appear here after the first check.
        </div>
      ) : (
        <div className="rounded-xl hp-well p-2 sm:p-3 overflow-x-auto">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full min-w-[460px] sm:min-w-0 h-auto block select-none"
            role="img"
            aria-label="Hourly snowfall and snowpack depth chart"
            onMouseLeave={() => setSelectedIdx(null)}
          >
            <defs>
              <linearGradient id="snowDepthFill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent-ice)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--accent-ice)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal Gridlines & Y-Axis Labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = PAD_T + INNER_H - t * INNER_H;
              const valLabel =
                metric === 'rate'
                  ? `${(t * maxRate).toFixed(1)}"`
                  : metric === 'depth'
                    ? `${(t * maxDepth).toFixed(0)}"`
                    : `${Math.round(tempBounds.min + t * (tempBounds.max - tempBounds.min))}°`;
              return (
                <g key={t}>
                  <line
                    x1={PAD_L}
                    x2={W - PAD_R}
                    y1={y}
                    y2={y}
                    stroke="var(--border-subtle)"
                    strokeWidth="1"
                    strokeDasharray={t === 0 ? undefined : '3 3'}
                  />
                  <text
                    x={PAD_L - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fill="var(--text-muted)"
                    className="font-mono-num"
                  >
                    {valLabel}
                  </text>
                </g>
              );
            })}

            {/* Metric 1: Snow / Hour Bars */}
            {metric === 'rate' &&
              series.map((pt, i) => {
                const cx = xCenter(i);
                const pairW = Math.min(18, Math.max(4, stepX * 0.72));
                const barW = pt.hasCameraAi && pt.cameraRate !== null ? pairW / 2 - 0.5 : pairW * 0.85;
                const stationH = Math.max(0, PAD_T + INNER_H - yRate(pt.stationRate));
                const camH =
                  pt.cameraRate !== null ? Math.max(0, PAD_T + INNER_H - yRate(pt.cameraRate)) : 0;
                const isSelected = selectedIdx === i;

                return (
                  <g key={pt.hourKey}>
                    {isSelected && (
                      <rect
                        x={PAD_L + i * stepX}
                        y={PAD_T}
                        width={stepX}
                        height={INNER_H}
                        fill="var(--accent-primary)"
                        fillOpacity="0.09"
                        rx="3"
                      />
                    )}
                    {/* Station bar (amber) */}
                    {stationH > 0.5 && (
                      <rect
                        x={pt.hasCameraAi && pt.cameraRate !== null ? cx - barW - 0.5 : cx - barW / 2}
                        y={PAD_T + INNER_H - stationH}
                        width={Math.max(2, barW)}
                        height={stationH}
                        rx="2"
                        fill="var(--accent-warm)"
                        fillOpacity={isSelected ? '1' : '0.78'}
                      />
                    )}
                    {/* Camera AI bar (glacier cyan) */}
                    {pt.cameraRate !== null && camH > 0.5 && (
                      <rect
                        x={cx + 0.5}
                        y={PAD_T + INNER_H - camH}
                        width={Math.max(2, barW)}
                        height={camH}
                        rx="2"
                        fill="var(--accent-ice)"
                        fillOpacity={isSelected ? '1' : '0.95'}
                      />
                    )}
                  </g>
                );
              })}

            {/* Metric 2: Total Depth Area/Lines */}
            {metric === 'depth' && (
              <>
                {stationDepthSegments.map((seg, sIdx) => (
                  <polyline
                    key={`st-${sIdx}`}
                    fill="none"
                    stroke="var(--accent-warm)"
                    strokeWidth="2"
                    strokeDasharray="5 4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                ))}
                {cameraDepthSegments.map((seg, sIdx) => {
                  const ptsStr = seg.map((p) => `${p.x},${p.y}`).join(' ');
                  const first = seg[0];
                  const last = seg[seg.length - 1];
                  const areaD = `M ${first.x},${PAD_T + INNER_H} L ${seg.map((p) => `${p.x},${p.y}`).join(' L ')} L ${last.x},${PAD_T + INNER_H} Z`;
                  return (
                    <g key={`cam-${sIdx}`}>
                      {seg.length > 1 && <path d={areaD} fill="url(#snowDepthFill)" />}
                      <polyline
                        fill="none"
                        stroke="var(--accent-ice)"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={ptsStr}
                      />
                    </g>
                  );
                })}
                {series.map((pt, i) => {
                  if (pt.cameraDepth === null) return null;
                  const cx = xCenter(i);
                  const cy = yDepth(pt.cameraDepth);
                  const hasPhoto = Boolean(pt.thumbnailUrl);
                  return (
                    <circle
                      key={`dot-${pt.hourKey}`}
                      cx={cx}
                      cy={cy}
                      r={selectedIdx === i ? 5.5 : hasPhoto ? 4.5 : 3}
                      fill={hasPhoto ? 'var(--accent-warm)' : 'var(--accent-ice)'}
                      stroke="var(--bg-surface)"
                      strokeWidth="1.5"
                      className={hasPhoto ? 'cursor-pointer' : ''}
                    />
                  );
                })}
              </>
            )}

            {/* Metric 3: Temperature Line + Freezing Line + Rate Bars */}
            {metric === 'temp' && (
              <>
                {32 >= tempBounds.min && 32 <= tempBounds.max && (
                  <g>
                    <line
                      x1={PAD_L}
                      x2={W - PAD_R}
                      y1={yTemp(32)}
                      y2={yTemp(32)}
                      stroke="var(--accent-ice)"
                      strokeWidth="1.2"
                      strokeDasharray="4 4"
                      strokeOpacity="0.8"
                    />
                    <text
                      x={W - PAD_R - 2}
                      y={yTemp(32) - 4}
                      textAnchor="end"
                      fontSize="9.5"
                      fill="var(--accent-ice)"
                      fontWeight="600"
                      className="font-mono-num"
                    >
                      32°F freezing
                    </text>
                  </g>
                )}
                {series.map((pt, i) => {
                  const rate = pt.hasCameraAi && pt.cameraRate !== null ? pt.cameraRate : pt.stationRate;
                  const h = (Math.min(maxRate, Math.max(0, rate)) / maxRate) * (INNER_H * 0.45);
                  if (h <= 0.5) return null;
                  return (
                    <rect
                      key={`tb-${pt.hourKey}`}
                      x={xCenter(i) - Math.max(2, stepX * 0.35)}
                      y={PAD_T + INNER_H - h}
                      width={Math.max(4, stepX * 0.7)}
                      height={h}
                      rx="2"
                      fill="var(--accent-primary)"
                      fillOpacity="0.22"
                    />
                  );
                })}
                {tempSegments.map((seg, sIdx) => (
                  <polyline
                    key={`temp-${sIdx}`}
                    fill="none"
                    stroke="var(--accent-warm)"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                ))}
                {series.map((pt, i) => {
                  if (pt.tempF === null || selectedIdx !== i) return null;
                  return (
                    <circle
                      key={`tdot-${pt.hourKey}`}
                      cx={xCenter(i)}
                      cy={yTemp(pt.tempF)}
                      r="4.5"
                      fill="var(--accent-warm)"
                      stroke="var(--bg-surface)"
                      strokeWidth="1.5"
                    />
                  );
                })}
              </>
            )}

            {/* X-Axis Labels */}
            {series.map((pt, i) => {
              if (i !== 0 && i !== n - 1 && i % labelInterval !== 0) return null;
              return (
                <text
                  key={`xl-${pt.hourKey}`}
                  x={xCenter(i)}
                  y={H - 9}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--text-muted)"
                  className="font-mono-num"
                >
                  {formatHourAxis(pt.hourKey, range === '7d')}
                </text>
              );
            })}

            {/* Interactive Hit Targets */}
            {series.map((pt, i) => (
              <rect
                key={`hit-${pt.hourKey}`}
                x={PAD_L + i * stepX}
                y={PAD_T}
                width={stepX}
                height={INNER_H + 14}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => setSelectedIdx(i)}
                onClick={() => {
                  setSelectedIdx(i);
                  if (pt.thumbnailUrl && onOpenLightbox) {
                    onOpenLightbox({
                      src: pt.thumbnailUrl,
                      title: `${formatHourReadout(pt.hourKey, pt.measuredAt)} · ${pt.cameraName || 'Snow Camera'}`,
                      subtitle: `${(pt.cameraRate ?? pt.stationRate).toFixed(1)}"/hr · ${pt.cameraDepth !== null ? `${pt.cameraDepth.toFixed(1)}" total` : ''} · ${pt.reasoning || ''}`,
                    });
                  }
                }}
              />
            ))}
          </svg>

          {/* Legend */}
          <div className="mt-2 px-1 flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)]">
            {metric === 'rate' && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs" style={{ background: 'var(--accent-ice)' }} /> Camera AI (in/hr)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs" style={{ background: 'var(--accent-warm)' }} /> {liveWeather?.snowSource || 'Calibrated Station'} (in/hr)
                </span>
              </>
            )}
            {metric === 'depth' && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-0.5" style={{ background: 'var(--accent-ice)' }} /> Snowpack Depth (in)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-0.5 border-t-2 border-dashed" style={{ borderColor: 'var(--accent-warm)' }} /> {liveWeather?.sensorEstimate ? 'Sensors + ECMWF Depth' : 'Model Depth'}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--accent-warm)' }} /> Click point for photo
                </span>
              </>
            )}
            {metric === 'temp' && (
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-4 h-0.5" style={{ background: 'var(--accent-warm)' }} /> Temperature (°F)
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-xs" style={{ background: 'var(--accent-primary)', opacity: 0.35 }} /> Snow Rate (in/hr)
                </span>
              </>
            )}
          </div>
        </div>
      )}

      {/* Selected Hour Readout */}
      {activePoint && (
        <div className="mt-3 rounded-xl hp-well px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-secondary)]">
            <span className="font-mono-num font-semibold text-[var(--text-primary)]">
              {formatHourReadout(activePoint.hourKey, activePoint.measuredAt)}
            </span>
            <span>
              Rate:{' '}
              <strong className="font-mono-num text-[var(--accent-ice)]">
                {(activePoint.cameraRate ?? activePoint.stationRate).toFixed(1)}&quot;/hr
              </strong>
            </span>
            <span>
              Depth:{' '}
              <strong className="font-mono-num text-[var(--text-primary)]">
                {(activePoint.cameraDepth ?? activePoint.stationDepth ?? 0).toFixed(1)}&quot;
              </strong>
            </span>
            <span>
              Station:{' '}
              <strong className="font-mono-num text-[var(--accent-warm)]">
                {activePoint.stationRate.toFixed(1)}&quot;/hr
              </strong>
            </span>
            {activePoint.tempF !== null && (
              <span>
                Temp:{' '}
                <strong className="font-mono-num text-[var(--text-primary)]">
                  {activePoint.tempF.toFixed(0)}°F
                </strong>
              </span>
            )}
            <span
              className="rounded-full px-2 py-0.5 text-[10px] font-semibold"
              style={
                activePoint.hasCameraAi
                  ? { background: 'var(--accent-ice-soft)', color: 'var(--accent-ice)' }
                  : { background: 'var(--accent-warm-soft)', color: 'var(--accent-warm)' }
              }
            >
              {activePoint.hasCameraAi ? 'Camera AI' : 'Station'}
            </span>
          </div>

          {activePoint.thumbnailUrl && onOpenLightbox && (
            <button
              type="button"
              onClick={() =>
                onOpenLightbox({
                  src: activePoint.thumbnailUrl,
                  title: `${formatHourReadout(activePoint.hourKey, activePoint.measuredAt)} · ${activePoint.cameraName || 'Snow Camera'}`,
                  subtitle: activePoint.reasoning || '',
                })
              }
              className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-2.5 py-1 text-[11px] font-medium cursor-pointer"
            >
              <Camera className="w-3 h-3" />
              <span>View photo</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
