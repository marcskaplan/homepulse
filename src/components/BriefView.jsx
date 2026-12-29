import React, { useEffect, useMemo, useState } from 'react';
import {
  Snowflake,
  Users,
  Car,
  PawPrint,
  ArrowRight,
  RefreshCw,
  Send,
  Loader2,
  Camera,
  ChevronDown,
  ChevronUp,
  Upload,
  X,
  Aperture,
  Video,
  Clock,
  Play,
  ExternalLink,
  Image as ImageIcon,
} from 'lucide-react';
import { resizeImageDataUrl } from '../lib/nestWebRtc.js';
import SnowCharts from './SnowCharts.jsx';
import { ArcGauge, MiniRingStat } from './Gauges.jsx';

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function VisitIcon({ category }) {
  if (category === 'person') return <Users className="w-4 h-4 text-[var(--accent-primary)]" />;
  if (category === 'vehicle') return <Car className="w-4 h-4 text-[var(--accent-warm)]" />;
  if (category === 'animal') return <PawPrint className="w-4 h-4 text-[var(--accent-ok)]" />;
  return <Camera className="w-4 h-4 text-[var(--text-muted)]" />;
}

function formatShortDate(dateKey) {
  if (!dateKey || typeof dateKey !== 'string') return '';
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${Number(parts[1])}/${Number(parts[2])}`;
}

export default function BriefView({
  brief,
  briefs = [],
  onSelectBriefDate,
  geminiCreditsDepleted = false,
  lakehouseName,
  isSample,
  isFamilyViewer = false,
  pubsubReady = false,
  liveWeather,
  cameras = [],
  snowHistory = [],
  cameraSnapshots = [],
  snowCamera,
  snowReferenceNote,
  settings,
  onRefreshBrief,
  onSendNow,
  onAnalyzeSnowPhoto,
  onRunAutoSnowCheck,
  onSnapLiveSnow,
  onSnapCamera,
  onSnapAllCameras,
  onWatchLive,
  getAuthHeaders,
  busyAction,
}) {
  const [showPhotoUpload, setShowPhotoUpload] = useState(false);
  const [todayImg, setTodayImg] = useState('');
  const [baseImg, setBaseImg] = useState('');
  const [lightbox, setLightbox] = useState(null);
  const [mediaLoadingId, setMediaLoadingId] = useState('');
  const [mediaError, setMediaError] = useState('');

  useEffect(() => {
    const objUrl = lightbox?.objectUrl;
    return () => {
      if (objUrl) {
        URL.revokeObjectURL(objUrl);
      }
    };
  }, [lightbox?.objectUrl]);

  const openVisitMedia = async (visit, kind) => {
    if (!visit?.eventId) return;
    setMediaError('');
    setMediaLoadingId(`${visit.eventId}:${kind}`);
    try {
      const headers = getAuthHeaders ? await getAuthHeaders() : {};
      const qs = kind === 'thumb' ? '?kind=thumb' : '';
      const res = await fetch(`/api/events/${encodeURIComponent(visit.eventId)}/media${qs}`, { headers });
      if (!res.ok) {
        throw new Error(kind === 'clip' ? 'Clip preview is no longer available.' : 'Snapshot is no longer available.');
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      const isVideo = kind === 'clip' && blob.type.toLowerCase().includes('video');
      const camLabel = Array.isArray(visit.cameras) && visit.cameras.length > 0 ? visit.cameras.join(' → ') : 'Lakehouse Camera';
      setLightbox({
        src: objectUrl,
        objectUrl,
        isVideo,
        title: `${camLabel} · ${visit.timeRange || ''}`.trim(),
        subtitle: visit.summary || '',
        googleHomeUrl: 'https://home.google.com/cameras',
      });
    } catch (err) {
      setMediaError(err?.message || 'Could not load camera clip.');
    } finally {
      setMediaLoadingId('');
    }
  };

  const visits = Array.isArray(brief?.deduplicatedVisits) ? brief.deduplicatedVisits : [];
  const animals = Array.isArray(brief?.animalBreakdown) ? brief.animalBreakdown : [];
  const linkedCameras = useMemo(
    () => cameras.filter((c) => c.sdmDeviceId && !String(c.id).startsWith('sample-')),
    [cameras]
  );

  // Build latest snapshot map per cameraId
  const latestSnapByCam = useMemo(() => {
    const map = new Map();
    for (const snap of cameraSnapshots) {
      if (!snap.cameraId || map.has(snap.cameraId)) continue;
      map.set(snap.cameraId, snap);
    }
    return map;
  }, [cameraSnapshots]);

  const isCameraAiMeasurement = (row) =>
    Boolean(
      row &&
        (row.captureSource === 'hourly_camera_ai' ||
          row.captureSource === 'manual_camera_ai' ||
          (row.thumbnailUrl && row.confidence && row.confidence !== 'Station Only'))
    );

  // Recent daily snowfall bars (1 entry per calendar day, oldest -> newest, up to 7 days)
  const recapBars = useMemo(() => {
    const byDate = new Map();
    for (const row of snowHistory) {
      const dk = String(row?.dateKey || '').slice(0, 10);
      if (!dk) continue;
      const existing = byDate.get(dk);
      if (!existing) {
        byDate.set(dk, row);
        continue;
      }
      const rowIsCam = isCameraAiMeasurement(row);
      const exIsCam = isCameraAiMeasurement(existing);
      if (rowIsCam && !exIsCam) {
        byDate.set(dk, row);
      } else if (rowIsCam === exIsCam && String(row.measuredAt || '') > String(existing.measuredAt || '')) {
        byDate.set(dk, row);
      }
    }
    const recent = Array.from(byDate.values())
      .sort((a, b) => String(a.dateKey || '').localeCompare(String(b.dateKey || '')))
      .slice(-7);
    const maxVal = Math.max(1, ...recent.map((r) => Number(r.newSnowInches) || 0));
    return { items: recent, maxVal };
  }, [snowHistory]);

  const latestSnowThumb =
    brief?.latestSnowThumbnail || snowHistory.find((s) => s.thumbnailUrl)?.thumbnailUrl || '';
  const baselineSnowThumb =
    brief?.baselineSnowThumbnail ||
    snowHistory.find((s) => s.baselineThumbnailUrl)?.baselineThumbnailUrl ||
    '';
  const latestSnowEntry = snowHistory[0] || null;
  const latestSnowIsCameraAi = isCameraAiMeasurement(latestSnowEntry);

  const peopleCount = brief?.countPeople ?? 0;
  const vehicleCount = brief?.countVehicles ?? 0;
  const animalCount = brief?.countAnimals ?? 0;
  const otherCount = brief?.countOther ?? 0;
  const classifiedCount = peopleCount + vehicleCount + animalCount;
  const activityMax = Math.max(5, classifiedCount);

  const handlePhotoCheck = async () => {
    await onAnalyzeSnowPhoto({
      currentImageBase64: todayImg || null,
      baselineImageBase64: baseImg || null,
      currentThumbnail: todayImg || null,
      baselineThumbnail: baseImg || null,
      cameraId: snowCamera?.id || 'primary-snow',
      cameraName: snowCamera?.name || '',
      scaleReferenceNote: snowReferenceNote || '',
      latitude: settings.latitude,
      longitude: settings.longitude,
    });
    setTodayImg('');
    setShowPhotoUpload(false);
  };

  const handlePickFile = async (e, setter) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const raw = await fileToDataUrl(f);
      const resized = await resizeImageDataUrl(raw, 640, 0.76);
      setter(resized);
    } catch {
      // ignore invalid file
    }
  };

  const isLatestBrief = !brief || !briefs.length || brief.dateKey === briefs[0]?.dateKey;
  const preferCalibratedWeather = !isSample && Boolean(liveWeather) && isLatestBrief && !latestSnowIsCameraAi;
  const freshSnow = preferCalibratedWeather
    ? Number(liveWeather?.snowfall24hInches ?? brief?.snowNewInches ?? 0)
    : Number(brief?.snowNewInches ?? liveWeather?.snowfall24hInches ?? 0);
  const totalDepth = preferCalibratedWeather
    ? Number(liveWeather?.snowDepthInches ?? brief?.snowTotalInches ?? 0)
    : Number(brief?.snowTotalInches ?? liveWeather?.snowDepthInches ?? 0);
  const stationSnow = Number(liveWeather?.snowfall24hInches ?? brief?.snowWeatherCrossCheckInches ?? 0);
  const depthSublabel =
    preferCalibratedWeather && liveWeather?.snowSource
      ? liveWeather.elevationFt
        ? `${liveWeather.sensorEstimate ? 'Sensors + ECMWF' : 'ECMWF + GFS'} · ~${Math.round(liveWeather.elevationFt).toLocaleString()} ft`
        : liveWeather.snowSource
      : latestSnowIsCameraAi
        ? 'Camera AI estimate'
        : 'Measured snowpack';
  const displayedSnowNote =
    preferCalibratedWeather && liveWeather?.sensorEstimate
      ? `Calibrated from ${liveWeather.snowSource}${liveWeather.elevationFt ? ` at ~${Math.round(liveWeather.elevationFt).toLocaleString()} ft` : ''}${liveWeather.sensorEstimate.stationsUsed?.length ? ` (${liveWeather.sensorEstimate.stationsUsed.slice(0, 2).map((s) => `${s.name}: ${Number(s.snowDepthInches).toFixed(0)}"`).join(', ')})` : ''}.`
      : brief?.snowNote || '';

  return (
    <div className="space-y-5">
      {isSample && (
        <div
          className="rounded-xl border px-4 py-2.5 text-xs"
          style={{
            background: 'var(--alert-bg)',
            borderColor: 'var(--alert-border)',
            color: 'var(--alert-text)',
          }}
        >
          Sample preview — sign in to save your cameras and receive your own daily HomePulse brief.
        </div>
      )}

      {isFamilyViewer && (
        <div className="inline-flex items-center gap-2 rounded-full hp-pill px-3.5 py-1.5 text-xs font-medium">
          Shared family view · Read-only
        </div>
      )}

      {/* Hero Overview Card */}
      <div className="hp-hero rounded-2xl p-4 sm:p-6 md:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-sky-300/90 font-mono-num">
              {lakehouseName} · {brief?.dateKey}
            </div>
            <h1 className="text-xl sm:text-2xl md:text-3xl font-semibold mt-1.5 leading-snug text-white">
              {brief?.headline || 'Quiet day at the lakehouse'}
            </h1>
          </div>

          {!isFamilyViewer && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                onClick={onRefreshBrief}
                disabled={Boolean(busyAction)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/18 border border-white/15 disabled:opacity-60 px-3 py-2 text-xs font-medium text-white transition cursor-pointer"
              >
                {busyAction === 'generate' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>Refresh</span>
              </button>
              <button
                onClick={onSendNow}
                disabled={Boolean(busyAction)}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-warm disabled:opacity-60 px-3.5 py-2 text-xs font-semibold cursor-pointer"
              >
                {busyAction === 'send' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Send Now</span>
              </button>
            </div>
          )}
        </div>

        <p className="mt-4 text-sm md:text-[15px] leading-relaxed text-slate-200/90 max-w-3xl">
          {brief?.overviewNarrative}
        </p>

        {!isSample && briefs.length > 1 && onSelectBriefDate && (
          <div className="mt-4 pt-3 border-t border-white/10 flex items-center gap-1.5 overflow-x-auto hp-scroll-hidden">
            {briefs.slice(0, 7).map((b) => {
              const active = b.dateKey === brief?.dateKey;
              return (
                <button
                  key={b.dateKey}
                  type="button"
                  onClick={() => onSelectBriefDate(b.dateKey)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-mono-num font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-slate-900 font-semibold'
                      : 'bg-white/10 text-slate-200 hover:bg-white/20'
                  }`}
                >
                  {formatShortDate(b.dateKey)}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* At-a-Glance: Snowfall Gauges + Activity Ring Dials */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
        {/* Snowfall Recap Card */}
        <div className="hp-card rounded-2xl p-4 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs uppercase tracking-[0.08em] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Snowflake className="w-4 h-4 text-[var(--accent-ice)]" />
                Snowfall Recap
              </span>
              {liveWeather && (
                <span className="font-mono-num font-semibold text-[var(--text-primary)] normal-case tracking-normal">
                  {liveWeather.temperatureF}°F · {liveWeather.conditionLabel}
                </span>
              )}
            </div>

            {/* Precision Arc Gauges */}
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="hp-well rounded-2xl py-3 px-2 flex items-center justify-center">
                <ArcGauge
                  value={freshSnow}
                  min={0}
                  max={Math.max(18, Math.ceil(freshSnow * 1.4))}
                  unit='"'
                  label="Fresh (24h)"
                  sublabel={`Station: ${stationSnow.toFixed(1)}"`}
                  size={128}
                  startColor="var(--accent-ice)"
                  endColor="var(--accent-primary)"
                  formatValue={(v) => Number(v).toFixed(1)}
                />
              </div>
              <div className="hp-well rounded-2xl py-3 px-2 flex items-center justify-center">
                <ArcGauge
                  value={totalDepth}
                  min={0}
                  max={Math.max(48, Math.ceil(totalDepth * 1.35))}
                  unit='"'
                  label="Total Depth"
                  sublabel={depthSublabel}
                  size={128}
                  startColor="var(--accent-primary)"
                  endColor="var(--accent-warm)"
                  formatValue={(v) => Number(v).toFixed(1)}
                />
              </div>
            </div>

            {/* Mini Snowfall History Bars */}
            {recapBars.items.length > 0 && (
              <div className="mt-4 pt-3 border-t border-[var(--border-subtle)]">
                <div className="flex items-end gap-2 h-14">
                  {recapBars.items.map((row) => {
                    const inches = Math.max(0, Number(row.newSnowInches) || 0);
                    const pct = Math.max(12, Math.round((inches / recapBars.maxVal) * 100));
                    return (
                      <div key={row.id || row.dateKey} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                        <div className="font-mono-num text-[10px] font-medium text-[var(--text-secondary)]">
                          {inches.toFixed(1)}&quot;
                        </div>
                        <div className="w-full h-7 flex items-end justify-center">
                          <div
                            className="w-full max-w-[26px] rounded-t-md"
                            style={{
                              height: `${pct}%`,
                              background: 'linear-gradient(180deg, var(--accent-ice) 0%, var(--accent-primary) 100%)',
                              opacity: 0.9,
                            }}
                            title={`${row.dateKey}: ${inches.toFixed(1)}" fresh`}
                          />
                        </div>
                        <div className="font-mono-num text-[9px] text-[var(--text-muted)] truncate">
                          {formatShortDate(row.dateKey)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Before / After or Latest Snowfall Screenshot */}
            {(latestSnowThumb || baselineSnowThumb) && (
              <div className="mt-4 grid grid-cols-2 gap-2">
                {baselineSnowThumb && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: baselineSnowThumb,
                        title: `Baseline · ${snowCamera?.name || 'Snow Camera'}`,
                        subtitle: 'Clear reference photo',
                      })
                    }
                    className="group relative rounded-xl overflow-hidden aspect-video bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] cursor-pointer text-left"
                  >
                    <img src={baselineSnowThumb} alt="Snow baseline" className="w-full h-full object-cover" />
                    <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/65 text-white text-[10px] font-medium px-1.5 py-0.5">
                      Baseline
                    </span>
                  </button>
                )}
                {latestSnowThumb && (
                  <button
                    type="button"
                    onClick={() =>
                      setLightbox({
                        src: latestSnowThumb,
                        title: `${latestSnowEntry?.dateKey || brief?.dateKey} · ${snowCamera?.name || 'Snow Camera'}`,
                        subtitle: `${Number(latestSnowEntry?.newSnowInches ?? brief?.snowNewInches ?? 0).toFixed(1)}" fresh · ${Number(latestSnowEntry?.totalDepthInches ?? brief?.snowTotalInches ?? 0).toFixed(1)}" total · ${latestSnowEntry?.reasoning || ''}`,
                      })
                    }
                    className={`group relative rounded-xl overflow-hidden aspect-video bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] cursor-pointer text-left ${
                      baselineSnowThumb ? '' : 'col-span-2'
                    }`}
                  >
                    <img src={latestSnowThumb} alt="Latest snow snapshot" className="w-full h-full object-cover" />
                    <span className="absolute bottom-1.5 left-1.5 rounded-md bg-black/65 text-white text-[10px] font-medium px-1.5 py-0.5">
                      Latest
                    </span>
                  </button>
                )}
              </div>
            )}

            {displayedSnowNote && (
              <p className="mt-3 text-xs leading-relaxed text-[var(--text-muted)]">{displayedSnowNote}</p>
            )}
          </div>

          {!isFamilyViewer && (
            <div className="mt-4 pt-3 border-t border-[var(--border-subtle)] space-y-2.5">
              <div className="flex flex-wrap items-center gap-3">
                {snowCamera?.sdmDeviceId && !String(snowCamera.id).startsWith('sample-') && (
                  <button
                    type="button"
                    onClick={() => onSnapLiveSnow(snowCamera)}
                    disabled={Boolean(busyAction)}
                    className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                  >
                    {busyAction === 'snap-snow' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Aperture className="w-3.5 h-3.5" />
                    )}
                    <span>Snap Live Snow Photo</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPhotoUpload((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline cursor-pointer"
                >
                  {showPhotoUpload ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  <span>Upload photo</span>
                </button>
              </div>

              {showPhotoUpload && (
                <div className="space-y-3 rounded-xl hp-well p-3.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] py-3 px-2 text-center cursor-pointer hover:border-[var(--accent-primary)]">
                      <Upload className="w-4 h-4 text-[var(--text-muted)]" />
                      <span className="mt-1 text-[11px] font-medium text-[var(--text-primary)]">
                        {todayImg ? 'Today’s photo ready' : 'Today’s photo'}
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handlePickFile(e, setTodayImg)}
                      />
                    </label>
                    <label className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)] py-3 px-2 text-center cursor-pointer hover:border-[var(--accent-primary)]">
                      <Upload className="w-4 h-4 text-[var(--text-muted)]" />
                      <span className="mt-1 text-[11px] font-medium text-[var(--text-secondary)]">
                        {baseImg ? 'Baseline ready' : 'Clear baseline (opt.)'}
                      </span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => handlePickFile(e, setBaseImg)}
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={handlePhotoCheck}
                    disabled={Boolean(busyAction)}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-2 text-xs font-semibold cursor-pointer"
                  >
                    {busyAction === 'snow' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Estimate Snowfall</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Unique Activity Counts Card */}
        <div className="hp-card rounded-2xl p-4 sm:p-6 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2 text-xs uppercase tracking-[0.08em] text-[var(--text-muted)] font-semibold">
              <span>Unique Activity Counts</span>
              <span className="font-mono-num normal-case tracking-normal text-[var(--text-secondary)]">
                {classifiedCount > 0
                  ? `${classifiedCount} classified${otherCount > 0 ? ` · ${otherCount} motion` : ''}`
                  : otherCount > 0
                    ? `${otherCount} motion trigger${otherCount === 1 ? '' : 's'}`
                    : '0 total'}
              </span>
            </div>

            <div className="mt-4 sm:mt-6 grid grid-cols-3 gap-2 sm:gap-3">
              <div className="hp-well rounded-2xl py-4 px-2 flex items-center justify-center">
                <MiniRingStat
                  value={peopleCount}
                  max={activityMax}
                  label="People"
                  color="var(--accent-primary)"
                  icon={Users}
                />
              </div>
              <div className="hp-well rounded-2xl py-4 px-2 flex items-center justify-center">
                <MiniRingStat
                  value={vehicleCount}
                  max={activityMax}
                  label="Vehicles"
                  color="var(--accent-warm)"
                  icon={Car}
                />
              </div>
              <div className="hp-well rounded-2xl py-4 px-2 flex items-center justify-center">
                <MiniRingStat
                  value={animalCount}
                  max={activityMax}
                  label="Animals"
                  color="var(--accent-ok)"
                  icon={PawPrint}
                />
              </div>
            </div>
          </div>

          <div className="mt-5 pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-2 min-h-[28px]">
            <div className="flex flex-wrap items-center gap-1.5">
              {animals.map((a) => (
                <span
                  key={a.species}
                  className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                  style={{
                    background: 'var(--accent-ok-soft)',
                    color: 'var(--accent-ok)',
                  }}
                >
                  {a.count} {a.species}
                </span>
              ))}
              {otherCount > 0 && (
                <span className="inline-flex items-center rounded-full hp-well px-2.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                  {otherCount} general motion / sound trigger{otherCount === 1 ? '' : 's'}
                </span>
              )}
              {animals.length === 0 && otherCount === 0 && (
                !pubsubReady &&
                !isSample &&
                !isFamilyViewer &&
                classifiedCount === 0 ? (
                  <span className="text-xs font-medium" style={{ color: 'var(--accent-warm)' }}>
                    Connect camera events in Setup to log visits automatically.
                  </span>
                ) : (
                  <span className="text-xs text-[var(--text-muted)]">
                    Cross-camera deduplicated — no overlapping sightings double-counted.
                  </span>
                )
              )}
            </div>
            {geminiCreditsDepleted && !isSample && !isFamilyViewer && (
              <div
                className="rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug"
                style={{
                  background: 'var(--alert-bg)',
                  borderColor: 'var(--alert-border)',
                  color: 'var(--alert-text)',
                }}
              >
                Gemini AI Studio prepay credits are depleted — Nest Person &amp; Motion triggers still log automatically, while AI Vehicle/Animal photo classification resumes once Gemini billing is active.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Interactive Hourly Snowfall & Depth Graphs */}
      <SnowCharts
        snowHistory={snowHistory}
        liveWeather={liveWeather}
        timezone={settings?.timezone || 'America/New_York'}
        onOpenLightbox={setLightbox}
        onRunAutoSnowCheck={isFamilyViewer ? undefined : onRunAutoSnowCheck}
        busyAction={busyAction}
        isSample={isSample}
      />

      {/* Live Cameras & Snapshots Strip */}
      {cameras.length > 0 && (
        <div className="hp-card rounded-2xl p-4 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-[var(--text-primary)]">
                  Live Cameras &amp; Snapshots
                </h2>
                {!isSample && linkedCameras.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full hp-pill px-2.5 py-0.5 text-[11px] font-medium">
                    <Clock className="w-3 h-3" />
                    Auto · Hourly
                  </span>
                )}
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Updates automatically every hour · Watch a live feed or tap any snapshot to expand.
              </p>
            </div>
            {!isFamilyViewer && linkedCameras.length > 1 && (
              <button
                type="button"
                onClick={onSnapAllCameras}
                disabled={Boolean(busyAction)}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost disabled:opacity-60 px-3 py-1.5 text-xs font-medium cursor-pointer"
              >
                {busyAction === 'snap-all' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Aperture className="w-3.5 h-3.5" />
                )}
                <span>Snap All</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
            {cameras.map((cam) => {
              const snap = latestSnapByCam.get(cam.id);
              const canStream = Boolean(cam.sdmDeviceId && !String(cam.id).startsWith('sample-'));
              const isSnapping = busyAction === `snap-${cam.id}` || busyAction === 'snap-all';
              const snapTimestampLabel = (() => {
                if (!snap?.capturedAt) return cam.location || 'Lakehouse';
                const d = new Date(snap.capturedAt);
                if (Number.isNaN(d.getTime())) return cam.location || 'Lakehouse';
                const isToday = d.toDateString() === new Date().toDateString();
                if (isToday) {
                  return `Updated ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
                }
                return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · ${d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
              })();
              return (
                <div
                  key={cam.id}
                  className="rounded-xl hp-well overflow-hidden flex flex-col"
                >
                  {snap?.thumbnailDataUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setLightbox({
                          src: snap.thumbnailDataUrl,
                          title: cam.name,
                          subtitle: `Captured ${new Date(snap.capturedAt).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit',
                          })}`,
                        })
                      }
                      className="aspect-video w-full overflow-hidden bg-slate-900/20 cursor-pointer"
                    >
                      <img
                        src={snap.thumbnailDataUrl}
                        alt={`${cam.name} snapshot`}
                        className="w-full h-full object-cover hover:scale-[1.02] transition-transform duration-300"
                      />
                    </button>
                  ) : (
                    <div className="aspect-video w-full bg-[var(--bg-surface-hover)] flex flex-col items-center justify-center text-[var(--text-muted)]">
                      <Camera className="w-6 h-6 opacity-50" />
                      <span className="text-[11px] mt-1">No snapshot yet</span>
                    </div>
                  )}

                  <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {cam.name}
                      </div>
                      <div className="text-[10px] text-[var(--text-muted)] font-mono-num truncate">
                        {snapTimestampLabel}
                      </div>
                    </div>
                    {canStream && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onWatchLive && (
                          <button
                            type="button"
                            onClick={() => onWatchLive(cam)}
                            className="inline-flex items-center gap-1 rounded-lg hp-btn-primary px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                            title="Watch live feed"
                          >
                            <Video className="w-3 h-3" />
                            <span>Live</span>
                          </button>
                        )}
                        {!isFamilyViewer && (
                          <button
                            type="button"
                            onClick={() => onSnapCamera(cam)}
                            disabled={Boolean(busyAction)}
                            className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost disabled:opacity-50 px-2 py-1 text-[11px] font-medium cursor-pointer"
                            title="Grab snapshot"
                          >
                            {isSnapping ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Aperture className="w-3 h-3" />
                            )}
                            <span>Snap</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Unified Timeline */}
      <div className="hp-card rounded-2xl p-4 sm:p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">What Happened</h2>
          <span className="font-mono-num text-xs text-[var(--text-muted)]">
            {visits.length} visit{visits.length === 1 ? '' : 's'}
          </span>
        </div>

        {mediaError && (
          <div className="mb-3 rounded-lg border px-3 py-2 text-xs" style={{ background: 'var(--error-bg)', borderColor: 'var(--error-border)', color: 'var(--error-text)' }}>
            {mediaError}
          </div>
        )}

        {visits.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)] py-4">No activity recorded today.</p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {visits.map((visit, idx) => {
              const firstCamName = Array.isArray(visit.cameras) && visit.cameras.length > 0
                ? String(visit.cameras[0]).trim().toLowerCase()
                : '';
              const matchedCam =
                (visit.cameraId && cameras.find((c) => c.id === visit.cameraId)) ||
                (firstCamName && cameras.find((c) => String(c.name || '').trim().toLowerCase() === firstCamName)) ||
                null;
              const isClipLoading = Boolean(visit.eventId && mediaLoadingId === `${visit.eventId}:clip`);
              const isThumbLoading = Boolean(visit.eventId && mediaLoadingId === `${visit.eventId}:thumb`);

              return (
                <div key={`${visit.timeRange}-${idx}`} className="py-3.5 first:pt-0 last:pb-0 flex gap-3.5 items-start">
                  <div className="w-8 h-8 rounded-lg hp-well flex items-center justify-center shrink-0 mt-0.5">
                    <VisitIcon category={visit.category} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs">
                      <span className="font-mono-num font-semibold text-[var(--accent-primary)]">
                        {visit.timeRange}
                      </span>
                      {Array.isArray(visit.cameras) && visit.cameras.length > 0 && (
                        <span className="inline-flex flex-wrap items-center gap-1 text-[var(--text-muted)]">
                          {visit.cameras.map((cam, cIdx) => (
                            <React.Fragment key={`${cam}-${cIdx}`}>
                              <span>{cam}</span>
                              {cIdx < visit.cameras.length - 1 && <ArrowRight className="w-3 h-3 opacity-60" />}
                            </React.Fragment>
                          ))}
                        </span>
                      )}
                    </div>
                    <p className="text-sm text-[var(--text-secondary)] mt-0.5 leading-relaxed">
                      {visit.summary}
                    </p>
                    {!isSample && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {visit.hasClip && visit.eventId ? (
                          <button
                            type="button"
                            onClick={() => openVisitMedia(visit, 'clip')}
                            disabled={Boolean(mediaLoadingId)}
                            className="inline-flex items-center gap-1 rounded-lg hp-btn-primary disabled:opacity-60 px-2.5 py-1 text-[11px] font-semibold cursor-pointer"
                          >
                            {isClipLoading ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Play className="w-3 h-3" />
                            )}
                            <span>Watch Clip</span>
                          </button>
                        ) : visit.hasMedia && visit.eventId ? (
                          <button
                            type="button"
                            onClick={() => openVisitMedia(visit, 'thumb')}
                            disabled={Boolean(mediaLoadingId)}
                            className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost disabled:opacity-60 px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                          >
                            {isThumbLoading ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <ImageIcon className="w-3 h-3" />
                            )}
                            <span>View Snapshot</span>
                          </button>
                        ) : null}
                        {matchedCam?.sdmDeviceId && onWatchLive && (
                          <button
                            type="button"
                            onClick={() => onWatchLive(matchedCam)}
                            className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                            title={`Watch ${matchedCam.name} live`}
                          >
                            <Video className="w-3 h-3" />
                            <span>Live</span>
                          </button>
                        )}
                        <a
                          href="https://home.google.com/cameras"
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-2.5 py-1 text-[11px] font-medium"
                          title={`Open Google Home camera history (check around ${visit.timeRange})`}
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Google Home</span>
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {!isSample && visits.length > 0 && (
          <p className="mt-4 pt-3 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
            Nest clip previews &amp; snapshots appear here automatically when captured; open Google Home for full Nest Aware timeline history.
          </p>
        )}
      </div>

      {/* Lightbox Modal */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setLightbox(null)}
        >
          <div
            className="bg-[var(--bg-surface)] border border-[var(--border-strong)] rounded-2xl max-w-2xl w-full overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="relative bg-black">
              {lightbox.isVideo ? (
                <video
                  src={lightbox.src}
                  controls
                  autoPlay
                  playsInline
                  loop
                  className="w-full max-h-[70vh] object-contain bg-black"
                />
              ) : (
                <img src={lightbox.src} alt={lightbox.title} className="w-full max-h-[70vh] object-contain" />
              )}
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="absolute top-3 right-3 rounded-full bg-black/65 text-white p-1.5 hover:bg-black/85 cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-[var(--text-primary)]">{lightbox.title}</div>
                {lightbox.subtitle && (
                  <div className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">{lightbox.subtitle}</div>
                )}
              </div>
              {lightbox.googleHomeUrl && (
                <a
                  href={lightbox.googleHomeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium shrink-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open Google Home History</span>
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
