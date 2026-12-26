import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Loader2,
  Maximize2,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { startNestLiveStream } from '../lib/nestWebRtc.js';

export default function LiveCameraModal({
  camera,
  getAuthHeaders,
  isFamilyViewer = false,
  onSaveSnapshot,
  onClose,
}) {
  const videoRef = useRef(null);
  const containerRef = useRef(null);
  const sessionRef = useRef(null);
  const extendTimerRef = useRef(null);

  const [status, setStatus] = useState('connecting');
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;

    const cleanup = () => {
      if (extendTimerRef.current) {
        clearInterval(extendTimerRef.current);
        extendTimerRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (sessionRef.current) {
        const s = sessionRef.current;
        sessionRef.current = null;
        s.stop().catch(() => null);
      }
    };

    const connect = async () => {
      setStatus('connecting');
      setError('');
      try {
        const headers = await getAuthHeaders();
        const session = await startNestLiveStream(camera.id, headers);
        if (cancelled) {
          await session.stop().catch(() => null);
          return;
        }
        sessionRef.current = session;
        if (videoRef.current) {
          videoRef.current.srcObject = session.stream;
          await videoRef.current.play().catch(() => null);
        }
        setStatus('live');

        // Nest WebRTC sessions expire after ~5 min; auto-extend every 4 min.
        extendTimerRef.current = setInterval(async () => {
          try {
            const freshHeaders = await getAuthHeaders();
            await session.extend(freshHeaders);
          } catch {
            // ignore transient extend errors
          }
        }, 4 * 60 * 1000);
      } catch (err) {
        if (!cancelled) {
          setStatus('error');
          setError(err?.message || 'Could not connect to live camera stream.');
        }
      }
    };

    connect();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [camera.id, attempt]);

  const handleCapture = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    setSaving(true);
    try {
      const maxWidth = 640;
      const ratio = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(video.videoWidth * ratio));
      canvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.78);

      if (!isFamilyViewer && onSaveSnapshot) {
        await onSaveSnapshot(camera, dataUrl);
      } else {
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `${(camera.name || 'lakehouse').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-live.jpg`;
        a.click();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => null);
    } else {
      el.requestFullscreen?.().catch(() => null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        ref={containerRef}
        className="bg-[#0b111c] border border-white/10 rounded-2xl max-w-4xl w-full overflow-hidden shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="px-4 py-3 flex items-center justify-between gap-3 border-b border-white/10">
          <div className="flex items-center gap-2.5 min-w-0">
            {status === 'live' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600/90 px-2.5 py-0.5 text-[10px] font-semibold tracking-wider text-white uppercase shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                Live
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-medium text-white/80 uppercase shrink-0">
                {status === 'connecting' ? 'Connecting' : 'Offline'}
              </span>
            )}
            <div className="min-w-0">
              <div className="text-sm font-medium text-white truncate">{camera.name}</div>
              {camera.location && (
                <div className="text-[11px] text-white/55 truncate">{camera.location}</div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-white/10 hover:bg-white/20 text-white p-1.5 cursor-pointer shrink-0"
            title="Close live feed"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Video area */}
        <div className="relative aspect-video bg-black flex items-center justify-center">
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted={muted}
            className={`w-full h-full object-contain ${status === 'live' ? 'opacity-100' : 'opacity-0'}`}
          />

          {status === 'connecting' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-white/80 gap-2.5">
              <Loader2 className="w-7 h-7 animate-spin" />
              <span className="text-xs">Connecting live feed from {camera.name}…</span>
            </div>
          )}

          {status === 'error' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-6 gap-3">
              <p className="text-sm text-rose-200 max-w-md">{error}</p>
              <button
                type="button"
                onClick={() => setAttempt((a) => a + 1)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#ea580c] hover:bg-[#c2410c] px-3.5 py-2 text-xs font-medium text-white cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 bg-[#111827] border-t border-white/10">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              <span>{muted ? 'Unmute' : 'Mute'}</span>
            </button>

            <button
              type="button"
              onClick={handleCapture}
              disabled={status !== 'live' || saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-45 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Camera className="w-3.5 h-3.5" />
              )}
              <span>{isFamilyViewer ? 'Download Photo' : 'Save Snapshot'}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleFullscreen}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-3 py-1.5 text-xs font-medium text-white cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            <span>Fullscreen</span>
          </button>
        </div>
      </div>
    </div>
  );
}
