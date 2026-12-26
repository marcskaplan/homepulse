import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ChevronLeft,
  ChevronRight,
  Film,
  Loader2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Video,
  X,
} from 'lucide-react';
import { isCaltransImageHost, isCaltransUnavailableImage } from '../lib/caltransClient.js';

function withCacheBust(url, tick) {
  if (!url) return '';
  return `${url}${url.includes('?') ? '&' : '?'}hp_t=${tick}`;
}

export default function WebcamPlayerModal({
  camera,
  cameras = [],
  onSelectCamera,
  onClose,
}) {
  const camIndex = useMemo(
    () => cameras.findIndex((c) => c.id === camera?.id),
    [cameras, camera?.id]
  );

  const hasHls = Boolean(camera?.streamUrl);
  const timelapseFrames = useMemo(
    () => (Array.isArray(camera?.timelapseUrls) ? camera.timelapseUrls.filter(Boolean) : []),
    [camera?.timelapseUrls]
  );
  const hasTimelapse = timelapseFrames.length >= 2;

  const availableModes = useMemo(() => {
    const modes = [];
    if (hasHls) modes.push({ id: 'hls', label: 'Live Video', icon: Video });
    if (hasTimelapse) modes.push({ id: 'timelapse', label: 'Timelapse', icon: Film });
    modes.push({ id: 'live', label: 'Live Feed', icon: Radio });
    return modes;
  }, [hasHls, hasTimelapse]);

  const defaultMode = hasHls ? 'hls' : hasTimelapse ? 'timelapse' : 'live';
  const [mode, setMode] = useState(defaultMode);
  const [hlsStatus, setHlsStatus] = useState('loading'); // 'loading' | 'playing' | 'error'
  const [fallbackNotice, setFallbackNotice] = useState('');

  // Timelapse state
  const [tlPlaying, setTlPlaying] = useState(true);
  const [tlIndex, setTlIndex] = useState(0);

  // Live snapshot auto-refresh state
  const [livePlaying, setLivePlaying] = useState(true);
  const [liveSrc, setLiveSrc] = useState(() => withCacheBust(camera?.imageUrl, Date.now()));
  const [countdown, setCountdown] = useState(10);
  const [refreshing, setRefreshing] = useState(false);

  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const preloadTicketRef = useRef(0);

  // Reset state whenever the selected camera changes
  useEffect(() => {
    if (!camera) return;
    const nextDefault = camera.streamUrl
      ? 'hls'
      : Array.isArray(camera.timelapseUrls) && camera.timelapseUrls.length >= 2
        ? 'timelapse'
        : 'live';
    setMode(nextDefault);
    setHlsStatus('loading');
    setFallbackNotice('');
    setTlPlaying(true);
    setTlIndex(0);
    setLivePlaying(true);
    setCountdown(10);
    setRefreshing(false);
    preloadTicketRef.current += 1;
    setLiveSrc(withCacheBust(camera.imageUrl, Date.now()));
  }, [camera?.id]);

  // Step Prev / Next helpers
  const goPrev = useCallback(() => {
    if (!cameras.length || camIndex < 0) return;
    const nextIdx = (camIndex - 1 + cameras.length) % cameras.length;
    onSelectCamera?.(cameras[nextIdx]);
  }, [cameras, camIndex, onSelectCamera]);

  const goNext = useCallback(() => {
    if (!cameras.length || camIndex < 0) return;
    const nextIdx = (camIndex + 1) % cameras.length;
    onSelectCamera?.(cameras[nextIdx]);
  }, [cameras, camIndex, onSelectCamera]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
      else if (e.key === 'ArrowLeft') goPrev();
      else if (e.key === 'ArrowRight') goNext();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, goPrev, goNext]);

  // HLS Live Video playback with graceful fallback
  useEffect(() => {
    if (mode !== 'hls' || !camera?.streamUrl) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return undefined;
    }

    const video = videoRef.current;
    if (!video) return undefined;

    let cancelled = false;
    setHlsStatus('loading');
    setFallbackNotice('');

    const triggerFallback = (reason) => {
      if (cancelled) return;
      setHlsStatus('error');
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      const nextMode = hasTimelapse ? 'timelapse' : 'live';
      setFallbackNotice(
        `${reason} Switched to ${nextMode === 'timelapse' ? '12-frame Timelapse' : 'auto-refreshing Live Feed'}.`
      );
      setMode(nextMode);
    };

    const handlePlaying = () => {
      if (!cancelled) setHlsStatus('playing');
    };
    const handleVideoError = () => {
      triggerFallback('Live video stream is unavailable right now.');
    };

    video.addEventListener('playing', handlePlaying);
    video.addEventListener('loadeddata', handlePlaying);
    video.addEventListener('error', handleVideoError);

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 9000,
        fragLoadingTimeOut: 9000,
      });
      hlsRef.current = hls;
      hls.loadSource(camera.streamUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (cancelled) return;
        video.play().catch(() => {
          // Autoplay may be blocked; controls remain available
        });
      });
      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (data?.fatal) {
          triggerFallback('Live video stream could not connect.');
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = camera.streamUrl;
      video.play().catch(() => {});
    } else {
      triggerFallback('Browser does not support HLS live video.');
    }

    return () => {
      cancelled = true;
      video.removeEventListener('playing', handlePlaying);
      video.removeEventListener('loadeddata', handlePlaying);
      video.removeEventListener('error', handleVideoError);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.removeAttribute('src');
    };
  }, [mode, camera?.streamUrl, camera?.id, hasTimelapse]);

  // Timelapse loop playback
  useEffect(() => {
    if (mode !== 'timelapse' || !tlPlaying || timelapseFrames.length < 2) return undefined;
    const timer = setInterval(() => {
      setTlIndex((prev) => (prev + 1) % timelapseFrames.length);
    }, 1100);
    return () => clearInterval(timer);
  }, [mode, tlPlaying, timelapseFrames.length]);

  // Smooth off-screen preload for Live Feed auto-refresh
  const refreshLiveSnapshot = useCallback(() => {
    if (!camera?.imageUrl) return;
    const ticket = ++preloadTicketRef.current;
    const nextUrl = withCacheBust(camera.imageUrl, Date.now());
    const isCaltrans = isCaltransImageHost(camera.imageUrl);
    setRefreshing(true);
    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    if (isCaltrans) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (ticket !== preloadTicketRef.current) return;
      if (isCaltrans && isCaltransUnavailableImage(img)) {
        setFallbackNotice('Latest snapshot was temporarily unavailable — keeping previous frame.');
        setRefreshing(false);
        setCountdown(10);
        return;
      }
      setFallbackNotice((prev) =>
        prev === 'Latest snapshot was temporarily unavailable — keeping previous frame.' ? '' : prev
      );
      setLiveSrc(nextUrl);
      setRefreshing(false);
      setCountdown(10);
    };
    img.onerror = () => {
      if (ticket !== preloadTicketRef.current) return;
      setRefreshing(false);
      setCountdown(10);
    };
    img.src = nextUrl;
  }, [camera?.imageUrl]);

  useEffect(() => {
    if (mode !== 'live' || !livePlaying || !camera?.imageUrl) return undefined;
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          refreshLiveSnapshot();
          return 10;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [mode, livePlaying, camera?.imageUrl, refreshLiveSnapshot]);

  if (!camera) return null;

  const totalTl = timelapseFrames.length;
  const safeTlIdx = totalTl > 0 ? Math.min(tlIndex, totalTl - 1) : 0;
  const stepsAgo = totalTl - 1 - safeTlIdx;
  const tlLabel = stepsAgo === 0 ? 'Live Now' : `${stepsAgo} ${stepsAgo === 1 ? 'update' : 'updates'} ago`;

  const sectionStyle =
    camera.sectionLabel === 'Near Start'
      ? { background: 'rgba(13,148,136,0.2)', color: '#14b8a6' }
      : camera.sectionLabel === 'Near Home'
        ? { background: 'rgba(2,132,199,0.2)', color: '#38bdf8' }
        : { background: 'rgba(148,163,184,0.18)', color: 'var(--text-secondary)' };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-2 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={camera.name}
      onClick={() => onClose?.()}
    >
      <div
        className="hp-card w-full max-w-4xl rounded-2xl overflow-hidden shadow-2xl border border-[var(--border-strong)] flex flex-col max-h-[94vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-2.5 px-3.5 sm:px-5 py-3 sm:py-3.5 border-b border-[var(--border-subtle)]">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {camIndex >= 0 && (
                <span className="inline-flex items-center justify-center rounded-full bg-[var(--accent-primary)] text-white dark:text-[#082032] font-mono-num text-[11px] font-bold px-2 py-0.5 shrink-0">
                  #{camIndex + 1}
                </span>
              )}
              <h3 className="font-semibold text-sm sm:text-base text-[var(--text-primary)] truncate">
                {camera.name}
              </h3>
              {camera.sectionLabel && (
                <span className="rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0" style={sectionStyle}>
                  {camera.sectionLabel}
                </span>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5 font-mono-num">
              {camera.agency} · {camera.distanceMiles} mi off route · {Number(camera.lat).toFixed(4)},{' '}
              {Number(camera.lng).toFixed(4)}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {cameras.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label="Previous camera"
                  title="Previous camera (←)"
                  className="inline-flex items-center justify-center rounded-lg hp-btn-ghost p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  aria-label="Next camera"
                  title="Next camera (→)"
                  className="inline-flex items-center justify-center rounded-lg hp-btn-ghost p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => onClose?.()}
              aria-label="Close webcam player"
              title="Close (Esc)"
              className="inline-flex items-center justify-center rounded-lg hp-btn-ghost p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mode Switcher Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)]/70">
          <div className="inline-flex flex-wrap rounded-xl hp-well p-0.5 gap-0.5">
            {availableModes.map((m) => {
              const Icon = m.icon;
              const active = mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setFallbackNotice('');
                    setMode(m.id);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                    active
                      ? m.id === 'hls'
                        ? 'bg-rose-600 text-white font-semibold'
                        : 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>
          {camIndex >= 0 && cameras.length > 1 && (
            <span className="text-[11px] font-mono-num text-[var(--text-muted)]">
              Camera {camIndex + 1} of {cameras.length} along route
            </span>
          )}
        </div>

        {fallbackNotice && (
          <div className="px-4 sm:px-5 py-2 bg-[var(--alert-bg)] border-b border-[var(--alert-border)] text-[11px] text-[var(--alert-title)]">
            {fallbackNotice}
          </div>
        )}

        {/* Video / Image Stage */}
        <div className="relative bg-slate-950 flex items-center justify-center min-h-[200px] sm:min-h-[260px] max-h-[62vh] aspect-video w-full overflow-hidden">
          {mode === 'hls' && camera.streamUrl && (
            <>
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                controls
                poster={camera.imageUrl}
                className="w-full h-full object-contain bg-slate-950"
              />
              {hlsStatus === 'loading' && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/45 text-white text-xs gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Connecting to live video stream…</span>
                </div>
              )}
              {hlsStatus === 'playing' && (
                <span className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-rose-600/95 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow">
                  <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                  Live Video
                </span>
              )}
            </>
          )}

          {mode === 'timelapse' && hasTimelapse && (
            <>
              <img
                src={timelapseFrames[safeTlIdx]}
                alt={`${camera.name} (${tlLabel})`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
              <span className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-sky-600/90 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white shadow">
                <Film className="w-3 h-3" />
                Timelapse · {tlLabel}
              </span>
            </>
          )}

          {mode === 'live' && (
            <>
              <img
                src={liveSrc}
                alt={camera.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-contain"
              />
              <span className="pointer-events-none absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-slate-900/80 border border-white/15 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-300 shadow">
                <span className={`w-1.5 h-1.5 rounded-full ${livePlaying ? 'bg-sky-400 animate-pulse' : 'bg-slate-400'}`} />
                {livePlaying ? `Live Feed · ${countdown}s` : 'Live Feed · Paused'}
              </span>
            </>
          )}
        </div>

        {/* Footer Controls */}
        {mode === 'timelapse' && hasTimelapse && (
          <div className="flex flex-wrap items-center gap-3 px-4 sm:px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)]">
            <button
              type="button"
              onClick={() => setTlPlaying((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary px-3 py-1.5 text-xs font-semibold cursor-pointer shrink-0"
            >
              {tlPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{tlPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <input
              type="range"
              min="0"
              max={totalTl - 1}
              value={safeTlIdx}
              onChange={(e) => {
                setTlPlaying(false);
                setTlIndex(Number(e.target.value));
              }}
              className="flex-1 min-w-[120px] accent-[var(--accent-primary)]"
            />
            <span className="text-xs font-mono-num font-medium text-[var(--text-primary)] min-w-[110px] text-right">
              {tlLabel}
            </span>
          </div>
        )}

        {mode === 'live' && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setLivePlaying((p) => !p)}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary px-3 py-1.5 text-xs font-semibold cursor-pointer"
              >
                {livePlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{livePlaying ? 'Pause Auto-Refresh' : 'Play Auto-Refresh'}</span>
              </button>
              <span className="text-xs text-[var(--text-muted)] font-mono-num">
                {livePlaying ? `Next frame in ${countdown}s` : 'Auto-refresh paused'}
              </span>
            </div>
            <button
              type="button"
              onClick={refreshLiveSnapshot}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost disabled:opacity-60 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh Now</span>
            </button>
          </div>
        )}

        {mode === 'hls' && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[11px] text-[var(--text-muted)]">
            <span>Streaming live HLS video directly from {camera.agency}.</span>
            <span className="font-mono-num">Use ← / → keys to jump between route cameras</span>
          </div>
        )}
      </div>
    </div>
  );
}
