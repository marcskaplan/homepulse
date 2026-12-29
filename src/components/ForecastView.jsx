import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSun,
  Flame,
  Loader2,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Snowflake,
  Sun,
  Sunrise,
  Sunset,
  Wind,
} from 'lucide-react';
import { ArcGauge, WindCompassGauge } from './Gauges.jsx';

function WeatherIcon({ code, className = 'w-5 h-5' }) {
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

function formatHourLabel(isoLocal, index) {
  if (index === 0) return { label: 'Now', dayTag: '' };
  if (!isoLocal) return { label: '—', dayTag: '' };
  const [datePart, timePart] = String(isoLocal).split('T');
  const hour24 = Number((timePart || '0:00').split(':')[0]);
  if (!Number.isFinite(hour24)) return { label: '—', dayTag: '' };
  const suffix = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;
  let dayTag = '';
  if (hour24 === 0 && datePart) {
    const [y, m, d] = datePart.split('-').map(Number);
    if (y && m && d) {
      dayTag = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
        weekday: 'short',
        timeZone: 'UTC',
      });
    }
  }
  return { label: `${hour12} ${suffix}`, dayTag };
}

function formatDayLabel(dateStr, index) {
  if (index === 0) return 'Today';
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

function formatClockFromLocalIso(isoLocal) {
  if (!isoLocal || !String(isoLocal).includes('T')) return '—';
  const timePart = String(isoLocal).split('T')[1] || '';
  const [hStr, mStr] = timePart.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '—';
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour12 = h % 12 || 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export default function ForecastView({
  lakehouseName = 'Lakehouse',
  latitude = 44.3125,
  longitude = -74.1292,
  onOpenMap,
}) {
  const [forecast, setForecast] = useState(null);
  const [hazards, setHazards] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [expandedAlertId, setExpandedAlertId] = useState('');
  const [expandedDay, setExpandedDay] = useState('');
  const [showAllPeriods, setShowAllPeriods] = useState(false);

  const loadForecast = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setError('');
      try {
        const qs = new URLSearchParams({
          lat: String(latitude),
          lon: String(longitude),
          ...(forceRefresh ? { refresh: '1' } : {}),
        });
        const [res, hazRes] = await Promise.all([
          fetch(`/api/weather/forecast?${qs.toString()}`),
          fetch(`/api/weather/hazards?${qs.toString()}`).catch(() => null),
        ]);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.error || `Forecast unavailable (HTTP ${res.status}).`);
        }
        setForecast(data);
        if (hazRes && hazRes.ok) {
          const hazData = await hazRes.json().catch(() => null);
          if (hazData) setHazards(hazData);
        }
      } catch (err) {
        setError(err?.message || 'Could not load forecast right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [latitude, longitude]
  );

  useEffect(() => {
    loadForecast(false);
  }, [loadForecast]);

  const weekBounds = useMemo(() => {
    const days = forecast?.daily || [];
    if (days.length === 0) return { min: 0, max: 100 };
    let min = Infinity;
    let max = -Infinity;
    for (const d of days) {
      if (Number.isFinite(d.tempMinF) && d.tempMinF < min) min = d.tempMinF;
      if (Number.isFinite(d.tempMaxF) && d.tempMaxF > max) max = d.tempMaxF;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) {
      return { min: (Number.isFinite(min) ? min : 20) - 5, max: (Number.isFinite(max) ? max : 40) + 5 };
    }
    return { min, max };
  }, [forecast?.daily]);

  const current = forecast?.current;
  const summary = forecast?.summary;
  const hourly = forecast?.hourly || [];
  const daily = forecast?.daily || [];
  const alerts = forecast?.alerts || [];
  const nwsPeriods = forecast?.nws?.periods || [];
  const visiblePeriods = showAllPeriods ? nwsPeriods : nwsPeriods.slice(0, 6);

  const updatedLabel = useMemo(() => {
    if (!forecast?.fetchedAt) return '';
    return new Date(forecast.fetchedAt).toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
    });
  }, [forecast?.fetchedAt]);

  const snowGaugeMax = Math.max(24, Math.ceil((summary?.currentSnowDepthInches || 0) * 1.4));

  return (
    <div className="space-y-5">
      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="rounded-xl border px-4 py-3 text-xs flex items-center justify-between gap-3"
          style={{
            background: 'var(--error-bg)',
            borderColor: 'var(--error-border)',
            color: 'var(--error-text)',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => loadForecast(true)}
            className="font-semibold hover:underline cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Active NWS Alerts */}
      {alerts.length > 0 && (
        <div
          className="rounded-2xl border p-4 space-y-2.5"
          style={{
            background: 'var(--alert-bg)',
            borderColor: 'var(--alert-border)',
          }}
        >
          <div
            className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.08em]"
            style={{ color: 'var(--alert-title)' }}
          >
            <AlertTriangle className="w-4 h-4" />
            <span>Active Weather Alerts ({alerts.length})</span>
          </div>
          <div className="space-y-2">
            {alerts.map((al) => {
              const isOpen = expandedAlertId === al.id;
              return (
                <div
                  key={al.id}
                  className="rounded-xl bg-[var(--bg-surface)]/80 border p-3"
                  style={{ borderColor: 'var(--alert-border)' }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedAlertId(isOpen ? '' : al.id)}
                    className="w-full flex items-start justify-between gap-2 text-left cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold" style={{ color: 'var(--alert-title)' }}>
                        {al.event}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--alert-text)' }}>
                        {al.headline}
                      </div>
                      {al.ends && (
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          Until{' '}
                          {new Date(al.ends).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}
                        </div>
                      )}
                    </div>
                    {isOpen ? (
                      <ChevronUp className="w-4 h-4 shrink-0" style={{ color: 'var(--alert-title)' }} />
                    ) : (
                      <ChevronDown className="w-4 h-4 shrink-0" style={{ color: 'var(--alert-title)' }} />
                    )}
                  </button>
                  {isOpen && (
                    <div
                      className="mt-2 pt-2 border-t text-xs space-y-1.5 whitespace-pre-line"
                      style={{ borderColor: 'var(--alert-border)', color: 'var(--alert-text)' }}
                    >
                      {al.instruction && (
                        <p className="font-semibold" style={{ color: 'var(--alert-title)' }}>
                          {al.instruction}
                        </p>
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

      {/* Current Conditions & 4-Gauge Instrument Cluster */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-5 sm:space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl sm:text-2xl font-semibold text-[var(--text-primary)]">
              Weather Forecast
            </h1>
            <p className="text-xs text-[var(--text-muted)] mt-0.5 flex flex-wrap items-center gap-x-1.5">
              <span>{lakehouseName}</span>
              {forecast?.locationLabel && <span>· Near {forecast.locationLabel}</span>}
              {Number.isFinite(Number(forecast?.elevationFt)) && (
                <span className="font-mono-num">· Cabin ~{Math.round(forecast.elevationFt).toLocaleString()} ft</span>
              )}
              {Number.isFinite(Number(summary?.currentSnowLevelFt)) && (
                <span className="font-mono-num text-[var(--accent-ice)]">
                  · Snow level ~{Math.round(summary.currentSnowLevelFt).toLocaleString()} ft
                </span>
              )}
              {current?.conditionLabel && <span>· {current.conditionLabel}</span>}
              {updatedLabel && <span className="font-mono-num">· {updatedLabel}</span>}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onOpenMap && (
              <button
                type="button"
                onClick={onOpenMap}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                <span>Radar Map</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => loadForecast(true)}
              disabled={loading || refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {refreshing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {loading && !forecast ? (
          <div className="py-12 flex items-center justify-center gap-2 text-sm text-[var(--text-muted)]">
            <Loader2 className="w-4 h-4 animate-spin text-[var(--accent-primary)]" />
            <span>Loading latest forecasts…</span>
          </div>
        ) : current ? (
          <>
            {/* 4-Gauge Instrument Cluster */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
              <div className="hp-well rounded-2xl px-2 py-4 flex items-center justify-center">
                <ArcGauge
                  value={Math.round(current.temperatureF)}
                  min={-15}
                  max={105}
                  unit="°F"
                  label="Temperature"
                  sublabel={`Feels like ${Math.round(current.feelsLikeF)}°`}
                  markerValue={32}
                  markerLabel="32°"
                  startColor="var(--accent-ice)"
                  endColor="var(--accent-warm)"
                  formatValue={(v) => String(Math.round(v))}
                />
              </div>

              <div className="hp-well rounded-2xl px-2 py-4 flex items-center justify-center">
                <WindCompassGauge
                  speedMph={current.windSpeedMph}
                  gustsMph={current.windGustsMph}
                  directionDeg={current.windDirectionDeg}
                  compassLabel={current.windDirectionCompass}
                />
              </div>

              <div className="hp-well rounded-2xl px-2 py-4 flex items-center justify-center">
                <ArcGauge
                  value={current.humidityPct}
                  min={0}
                  max={100}
                  unit="%"
                  label="Humidity"
                  sublabel={current.conditionLabel}
                  startColor="var(--accent-primary)"
                  endColor="var(--accent-ice)"
                  formatValue={(v) => String(Math.round(v))}
                />
              </div>

              <div className="hp-well rounded-2xl px-2 py-4 flex items-center justify-center">
                <ArcGauge
                  value={summary?.currentSnowDepthInches ?? 0}
                  min={0}
                  max={snowGaugeMax}
                  unit='"'
                  label="Snowpack"
                  sublabel={
                    summary?.snowDepthSource
                      ? summary.snowDepthSource.includes('Sensors')
                        ? 'Sensors + ECMWF'
                        : summary.snowDepthSource
                      : `+${summary?.sevenDaySnowInches ?? 0}" 7-day`
                  }
                  startColor="var(--accent-ice)"
                  endColor="var(--accent-primary)"
                  formatValue={(v) => Number(v).toFixed(1)}
                />
              </div>
            </div>

            {/* 3 Outlook Stat Tiles */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 border-t border-[var(--border-subtle)]">
              <div className="hp-well rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-[var(--text-muted)] font-semibold">
                    Next 24h Snow
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-[var(--text-primary)] mt-0.5">
                    {summary?.next24hSnowInches ?? 0}&quot;
                  </div>
                  {summary?.snowSource && (
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5">{summary.snowSource}</div>
                  )}
                </div>
                <Snowflake className="w-5 h-5 text-[var(--accent-ice)] opacity-80" />
              </div>

              <div className="hp-well rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-[var(--text-muted)] font-semibold">
                    7-Day Snow Total
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-[var(--accent-primary)] mt-0.5">
                    {summary?.sevenDaySnowInches ?? 0}&quot;
                  </div>
                  {Number.isFinite(Number(summary?.currentSnowLevelFt)) && (
                    <div className="text-[10px] text-[var(--text-muted)] mt-0.5 font-mono-num">
                      Snow level ~{Math.round(summary.currentSnowLevelFt).toLocaleString()} ft
                    </div>
                  )}
                </div>
                <Snowflake className="w-5 h-5 text-[var(--accent-primary)] opacity-80" />
              </div>

              <div className="hp-well rounded-xl px-4 py-3 flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-[0.08em] text-[var(--text-muted)] font-semibold">
                    Next 24h Precip
                  </div>
                  <div className="font-mono-num text-2xl font-semibold text-[var(--text-primary)] mt-0.5">
                    {summary?.next24hPrecipInches ?? 0}&quot;
                  </div>
                </div>
                <CloudRain className="w-5 h-5 text-[var(--accent-warm)] opacity-80" />
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* Air Quality & Regional Wildfire Watch */}
      {hazards && (hazards.airQuality || Array.isArray(hazards.wildfires)) && (() => {
        const aq = hazards.airQuality;
        const level = aq?.level || 'unknown';
        const aqColors =
          level === 'good'
            ? { start: '#34d399', end: '#10b981' }
            : level === 'moderate'
              ? { start: '#fbbf24', end: '#f59e0b' }
              : level === 'sensitive' || level === 'unhealthy'
                ? { start: '#fb923c', end: '#f97316' }
                : { start: '#fb7185', end: '#e11d48' };
        const activeFires = (hazards.wildfires || []).filter(
          (w) => w.distanceMiles <= 100 && w.categoryCode !== 'RX'
        );
        const rxBurns = (hazards.wildfires || []).filter(
          (w) => w.distanceMiles <= 100 && w.categoryCode === 'RX'
        );
        return (
          <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold text-[var(--text-primary)] inline-flex items-center gap-2">
                  <Wind className="w-4.5 h-4.5 text-[var(--accent-ok)]" />
                  <span>Air Quality &amp; Wildfire Watch</span>
                </h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Year-round Sierra air quality (Open-Meteo) &amp; active NIFC fire incidents
                </p>
              </div>
              {onOpenMap && (
                <button
                  type="button"
                  onClick={onOpenMap}
                  className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
                >
                  <Flame className="w-3.5 h-3.5 text-rose-500" />
                  <span>Open Fire &amp; Smoke Map</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4">
              {aq && aq.usAqi !== null && (
                <div className="hp-well rounded-2xl p-4 flex flex-col sm:flex-row items-center gap-4">
                  <div className="shrink-0">
                    <ArcGauge
                      value={aq.usAqi}
                      min={0}
                      max={300}
                      unit="AQI"
                      label="US AQI"
                      sublabel={aq.category}
                      startColor={aqColors.start}
                      endColor={aqColors.end}
                      markerValue={100}
                      markerLabel="100"
                      formatValue={(v) => String(Math.round(v))}
                    />
                  </div>
                  <div className="flex-1 w-full space-y-2.5">
                    {aq.advice && (
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        {aq.advice}
                      </p>
                    )}
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">PM2.5</div>
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                          {aq.pm25 ?? '—'} <span className="text-[10px] font-normal text-[var(--text-muted)]">µg/m³</span>
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">PM10</div>
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                          {aq.pm10 ?? '—'} <span className="text-[10px] font-normal text-[var(--text-muted)]">µg/m³</span>
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">Ozone</div>
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                          {aq.ozone ?? '—'} <span className="text-[10px] font-normal text-[var(--text-muted)]">µg/m³</span>
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">UV Index</div>
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                          {aq.uvIndex ?? '—'}
                        </div>
                      </div>
                      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 col-span-2 sm:col-span-2">
                        <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)] font-semibold">24h Peak AQI</div>
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)] mt-0.5">
                          {aq.peak24hAqi ?? '—'}
                          <span className="text-[10px] font-normal text-[var(--text-muted)] ml-1.5">
                            ({hazards.smokePlumes?.length || 0} regional smoke plume{hazards.smokePlumes?.length === 1 ? '' : 's'})
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="hp-well rounded-2xl p-4 flex flex-col justify-between gap-3">
                {activeFires.length === 0 ? (
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
                      <ShieldCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        All Clear — No active wildfires within 100 mi
                      </div>
                      <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
                        Monitoring live NIFC interagency fire incidents, perimeters, and NOAA smoke forecasts around {lakehouseName}.
                      </p>
                      {rxBurns.length > 0 && (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-orange-500/12 border border-orange-500/30 px-2.5 py-0.5 text-[11px] font-medium text-orange-500">
                          <Flame className="w-3 h-3" />
                          <span>
                            {rxBurns.length} prescribed burn{rxBurns.length === 1 ? '' : 's'} within 100 mi
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-rose-500">
                      <Flame className="w-4 h-4" />
                      <span>{activeFires.length} Active Wildfire{activeFires.length === 1 ? '' : 's'} Within 100 mi</span>
                    </div>
                    <div className="space-y-1.5">
                      {activeFires.slice(0, 4).map((wf) => (
                        <div
                          key={wf.id}
                          className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[var(--text-primary)] truncate">{wf.name}</div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {[wf.county, wf.state].filter(Boolean).join(', ')}
                              {wf.acres !== null ? ` · ${wf.acres.toLocaleString()} ac` : ''}
                              {wf.percentContained !== null ? ` · ${wf.percentContained}% contained` : ''}
                            </div>
                          </div>
                          <span className="font-mono-num text-[11px] font-semibold text-rose-500 shrink-0">
                            {wf.distanceMiles} mi
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Hourly Forecast (Next 36 Hours) */}
      {hourly.length > 0 && (
        <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">
              Hourly Forecast
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">Next 36 hours (Open-Meteo)</p>
          </div>
          <div className="flex gap-2.5 overflow-x-auto pb-2 -mx-1 px-1">
            {hourly.map((h, idx) => {
              const { label, dayTag } = formatHourLabel(h.time, idx);
              return (
                <div
                  key={h.time || idx}
                  className={`shrink-0 w-[88px] rounded-xl border px-2.5 py-2.5 text-center space-y-1.5 transition ${
                    idx === 0
                      ? 'bg-[var(--accent-primary-soft)] border-[var(--accent-primary)]/40'
                      : 'bg-[var(--bg-surface-2)] border-[var(--border-subtle)]'
                  }`}
                >
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)] leading-tight">
                    {label}
                    {dayTag && (
                      <span className="block text-[10px] font-normal text-[var(--text-muted)]">
                        {dayTag}
                      </span>
                    )}
                  </div>
                  <div className="flex justify-center">
                    <WeatherIcon code={h.weatherCode} className="w-5 h-5" />
                  </div>
                  <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {Math.round(h.temperatureF)}°
                  </div>
                  <div className="min-h-[18px] flex items-center justify-center">
                    {h.snowfallInches > 0 ? (
                      <span
                        className="rounded-full px-1.5 py-0.5 text-[10px] font-semibold font-mono-num"
                        style={{
                          background: 'var(--accent-ice-soft)',
                          color: 'var(--accent-ice)',
                        }}
                      >
                        {h.snowfallInches}&quot;
                      </span>
                    ) : h.precipProb > 0 ? (
                      <span className="font-mono-num text-[10px] font-medium text-[var(--accent-primary)]">
                        {h.precipProb}%
                      </span>
                    ) : (
                      <span className="text-[10px] text-[var(--text-muted)]">—</span>
                    )}
                  </div>
                  <div className="font-mono-num text-[10px] text-[var(--text-muted)]">
                    {Math.round(h.windSpeedMph)} mph
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 7-Day Forecast */}
      {daily.length > 0 && (
        <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">
              7-Day Forecast
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Tap any day for sunrise, sunset, wind gusts, and precipitation details.
            </p>
          </div>
          <div className="divide-y divide-[var(--border-subtle)]">
            {daily.map((day, idx) => {
              const span = Math.max(1, weekBounds.max - weekBounds.min);
              const leftPct = Math.max(0, Math.min(100, ((day.tempMinF - weekBounds.min) / span) * 100));
              const widthPct = Math.max(6, Math.min(100 - leftPct, ((day.tempMaxF - day.tempMinF) / span) * 100));
              const isOpen = expandedDay === day.date;

              return (
                <div key={day.date || idx} className="py-2 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    onClick={() => setExpandedDay(isOpen ? '' : day.date)}
                    className="w-full flex flex-wrap sm:flex-nowrap items-center gap-3 text-left hover:bg-[var(--bg-surface-hover)] rounded-xl px-2.5 py-2 -mx-2.5 transition cursor-pointer"
                  >
                    <div className="w-24 shrink-0 text-xs sm:text-sm font-semibold text-[var(--text-primary)]">
                      {formatDayLabel(day.date, idx)}
                    </div>

                    <div className="flex items-center gap-2 min-w-[130px] flex-1">
                      <WeatherIcon code={day.weatherCode} className="w-5 h-5 shrink-0" />
                      <span className="text-xs text-[var(--text-secondary)] truncate">
                        {day.conditionLabel}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 shrink-0 w-24 justify-end">
                      {day.snowfallInches > 0 ? (
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px] font-semibold font-mono-num"
                          style={{
                            background: 'var(--accent-ice-soft)',
                            color: 'var(--accent-ice)',
                          }}
                        >
                          {day.snowfallInches}&quot; snow
                        </span>
                      ) : day.precipProbMax > 0 ? (
                        <span className="font-mono-num text-[11px] font-medium text-[var(--accent-primary)]">
                          {day.precipProbMax}%
                        </span>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 shrink-0 w-36 sm:w-44">
                      <span className="font-mono-num text-xs text-[var(--text-muted)] w-8 text-right">
                        {day.tempMinF}°
                      </span>
                      <div
                        className="relative h-1.5 flex-1 rounded-full overflow-hidden"
                        style={{ background: 'var(--gauge-track)' }}
                      >
                        <div
                          className="absolute top-0 bottom-0 rounded-full"
                          style={{
                            left: `${leftPct}%`,
                            width: `${widthPct}%`,
                            background: 'linear-gradient(90deg, var(--accent-ice) 0%, var(--accent-primary) 48%, var(--accent-warm) 100%)',
                          }}
                        />
                      </div>
                      <span className="font-mono-num text-xs font-semibold text-[var(--text-primary)] w-8">
                        {day.tempMaxF}°
                      </span>
                    </div>

                    <div className="shrink-0 text-[var(--text-muted)]">
                      {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </div>
                  </button>

                  {isOpen && (
                    <div className="mt-2 mx-1 hp-well rounded-xl px-3.5 py-2.5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div>
                        <div className="text-[var(--text-muted)] flex items-center gap-1">
                          <Sunrise className="w-3.5 h-3.5 text-[var(--accent-warm)]" />
                          <span>Sunrise</span>
                        </div>
                        <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                          {formatClockFromLocalIso(day.sunrise)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-muted)] flex items-center gap-1">
                          <Sunset className="w-3.5 h-3.5 text-[var(--accent-warm)]" />
                          <span>Sunset</span>
                        </div>
                        <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                          {formatClockFromLocalIso(day.sunset)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-muted)]">Total Precip</div>
                        <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                          {day.precipInches}&quot; ({day.precipProbMax}% max)
                        </div>
                      </div>
                      <div>
                        <div className="text-[var(--text-muted)]">Wind / Gusts</div>
                        <div className="font-mono-num font-medium text-[var(--text-primary)] mt-0.5">
                          {day.windMaxMph} / {day.windGustMaxMph} mph
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Official NWS Narrative Forecasts */}
      {nwsPeriods.length > 0 && (
        <div className="hp-card rounded-2xl p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-[var(--text-primary)]">
              Official NWS Detailed Forecasts
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              National Weather Service period-by-period forecast
              {forecast?.nws?.updatedAt
                ? ` · Issued ${new Date(forecast.nws.updatedAt).toLocaleString('en-US', {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}`
                : ''}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {visiblePeriods.map((period) => (
              <div
                key={period.number || period.name}
                className="hp-well rounded-xl p-4 space-y-1.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="text-sm font-semibold text-[var(--text-primary)]">{period.name}</div>
                  {period.temperature != null && (
                    <span
                      className="rounded-full px-2.5 py-0.5 text-[11px] font-semibold font-mono-num shrink-0"
                      style={{
                        background: period.isDaytime ? 'var(--accent-warm-soft)' : 'var(--accent-primary-soft)',
                        color: period.isDaytime ? 'var(--accent-warm)' : 'var(--accent-primary)',
                      }}
                    >
                      {period.temperature}°{period.temperatureUnit}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
                  <span>{period.shortForecast}</span>
                  {(period.windSpeed || period.windDirection) && (
                    <span className="font-mono-num">
                      Wind {period.windDirection} {period.windSpeed}
                    </span>
                  )}
                  {period.precipChance != null && period.precipChance > 0 && (
                    <span className="font-mono-num text-[var(--accent-primary)] font-medium">
                      {period.precipChance}% precip
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed pt-1">
                  {period.detailedForecast}
                </p>
              </div>
            ))}
          </div>

          {nwsPeriods.length > 6 && (
            <div className="pt-1 flex justify-center">
              <button
                type="button"
                onClick={() => setShowAllPeriods((prev) => !prev)}
                className="rounded-lg hp-btn-ghost px-4 py-1.5 text-xs font-medium cursor-pointer"
              >
                {showAllPeriods ? 'Show fewer periods' : `Show all ${nwsPeriods.length} periods`}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
