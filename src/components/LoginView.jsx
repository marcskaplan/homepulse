import React from 'react';
import {
  Camera,
  ExternalLink,
  Eye,
  Flame,
  Loader2,
  LogIn,
  MapPin,
  Snowflake,
} from 'lucide-react';

const FEATURES = [
  {
    icon: Camera,
    title: 'Daily Camera Brief',
    description:
      'Multi-camera summary of visitors, wildlife, vehicles, and Nest live streams consolidated into one readable digest.',
    accent: 'text-[var(--accent-primary)]',
  },
  {
    icon: Snowflake,
    title: 'Snowpack & 60-Day History',
    description:
      'Hourly AI snow depth tracking paired with real CA CDEC & USDA SNOTEL gauges and 60-day historical weather charts.',
    accent: 'text-[var(--accent-ice)]',
  },
  {
    icon: MapPin,
    title: 'Live Road Webcams & Chain Controls',
    description:
      'Interactive route map with playable DOT highway cameras, live traffic times, Caltrans chain controls, and closures.',
    accent: 'text-[var(--accent-warm)]',
  },
  {
    icon: Flame,
    title: 'Air Quality & Wildfire Watch',
    description:
      'Real-time US AQI, PM2.5/ozone gauges, active NIFC wildfire perimeters, and NOAA smoke plume overlays year-round.',
    accent: 'text-rose-500',
  },
];

export default function LoginView({
  onSignIn,
  onOpenExample,
  authReady = true,
  isEmbedded = false,
  standaloneUrl = '',
}) {
  return (
    <div className="py-6 sm:py-10 space-y-6">
      {/* Primary Sign-In Card */}
      <div className="hp-card rounded-3xl p-5 sm:p-10 text-center max-w-2xl mx-auto space-y-5 sm:space-y-6">
        <div className="flex flex-col items-center gap-3.5">
          <img
            src="/favicon.svg"
            alt="HomePulse"
            className="w-16 h-16 rounded-2xl shadow-lg"
          />
          <div className="space-y-1.5">
            <h1 className="text-2xl sm:text-4xl font-bold tracking-tight text-[var(--text-primary)]">
              Sign in to HomePulse
            </h1>
            <p className="text-sm sm:text-base text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
              Your private mountain home &amp; lakehouse command center. Sign in with Google to view your cameras, snowpack, routes, and alerts.
            </p>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
          <button
            type="button"
            onClick={onSignIn}
            disabled={!authReady}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl hp-btn-primary disabled:opacity-60 px-6 py-3 text-sm font-semibold cursor-pointer shadow-sm"
          >
            {authReady ? (
              <LogIn className="w-4 h-4" />
            ) : (
              <Loader2 className="w-4 h-4 animate-spin" />
            )}
            <span>{authReady ? 'Sign in with Google' : 'Checking session…'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenExample}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl hp-btn-ghost px-5 py-3 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Eye className="w-4 h-4 text-[var(--accent-ice)]" />
            <span>Explore Example Dashboard</span>
          </button>
        </div>

        {isEmbedded && standaloneUrl && (
          <div className="pt-1">
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent-primary)] hover:underline"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open in Browser to Sign In</span>
            </a>
          </div>
        )}

        <p className="text-[11px] text-[var(--text-muted)]">
          Protected with Firebase Authentication. Only invited family members and property owners can access live camera feeds and saved addresses.
        </p>
      </div>

      {/* Feature Highlights */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 max-w-4xl mx-auto">
        {FEATURES.map((f) => {
          const Icon = f.icon;
          return (
            <div key={f.title} className="hp-card rounded-2xl p-5 flex items-start gap-3.5">
              <div className="hp-well rounded-xl w-10 h-10 flex items-center justify-center shrink-0">
                <Icon className={`w-5 h-5 ${f.accent}`} />
              </div>
              <div className="space-y-1 min-w-0">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  {f.title}
                </h2>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                  {f.description}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
