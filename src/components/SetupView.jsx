import React, { useEffect, useState } from 'react';
import {
  Camera,
  RefreshCw,
  X,
  Plus,
  Search,
  Bell,
  Mail,
  Save,
  Copy,
  Check,
  Loader2,
  ChevronDown,
  Users,
} from 'lucide-react';
import PlacesAutocompleteInput from './PlacesAutocompleteInput.jsx';
import { FIREBASE_PROJECT_ID } from '../firebase.js';

const QUICK_CAMERA_OPTIONS = [
  'Driveway',
  'Front Porch',
  'Back Deck',
  'Dock / Lakeside',
  'Boathouse',
  'Garage',
  'Side Yard',
  'Back Yard',
];

const SCALE_PRESETS = [
  { label: 'Deck railing (4" bottom gap)', value: 'Deck railing bottom gap is 4 in above deck boards.' },
  { label: 'Snow stake (2" markings)', value: 'Snow stake in center frame marked every 2 inches.' },
  { label: 'Patio table (28" tall)', value: 'Outdoor patio table top is 28 in tall; chair seat is 15 in.' },
  { label: 'Porch step (7" riser)', value: 'Each porch step riser is 7 in tall.' },
];

const BRIEF_HOURS = [
  { label: '7:00 AM', value: 7 },
  { label: '8:00 AM', value: 8 },
  { label: '6:00 PM', value: 18 },
  { label: '7:00 PM', value: 19 },
  { label: '8:00 PM', value: 20 },
  { label: '9:00 PM', value: 21 },
];

const PUBSUB_TOPIC_ID = FIREBASE_PROJECT_ID
  ? `projects/${FIREBASE_PROJECT_ID}/topics/lakehouse-nest-events`
  : 'projects/<your-gcp-project-id>/topics/lakehouse-nest-events';

function generateTopic() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return `lakehouse-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export default function SetupView({
  settings,
  user,
  userEmail,
  getAuthHeaders,
  cameras,
  health,
  nestStatus,
  familyMembers = [],
  onSaveSettings,
  onAddCamera,
  onDeleteCamera,
  onSelectSnowCamera,
  onConnectOrSyncNest,
  onSendTestPush,
  onSendTestEmail,
  onAddFamilyMember,
  onToggleFamilyEmail,
  onRemoveFamilyMember,
  onResendFamilyInvite,
  busyAction,
}) {
  const [form, setForm] = useState({
    lakehouseName: settings.lakehouseName || 'Birchwood Lakehouse',
    latitude: settings.latitude ?? 44.3125,
    longitude: settings.longitude ?? -74.1292,
    timezone: settings.timezone || 'America/New_York',
    briefHourLocal: settings.briefHourLocal ?? 20,
    emailEnabled: Boolean(settings.emailEnabled),
    ntfyEnabled: settings.ntfyEnabled !== false,
    ntfyServer: settings.ntfyServer || 'https://ntfy.sh',
    ntfyTopic: settings.ntfyTopic || '',
    nestProjectId: settings.nestProjectId || '',
    snowReferenceNote: settings.snowReferenceNote || SCALE_PRESETS[0].value,
  });

  const [selectedQuickCam, setSelectedQuickCam] = useState(QUICK_CAMERA_OPTIONS[0]);
  const [customCamName, setCustomCamName] = useState('');
  const [showCustomCam, setShowCustomCam] = useState(false);

  const [townQuery, setTownQuery] = useState('');
  const [townResults, setTownResults] = useState([]);
  const [searchingTown, setSearchingTown] = useState(false);
  const [selectedTownLabel, setSelectedTownLabel] = useState('');
  const [placesError, setPlacesError] = useState('');
  const [copiedTopic, setCopiedTopic] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [copiedTopicId, setCopiedTopicId] = useState(false);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);

  const [famEmail, setFamEmail] = useState('');
  const [famLabel, setFamLabel] = useState('');
  const [famReceiveEmail, setFamReceiveEmail] = useState(true);

  useEffect(() => {
    setForm({
      lakehouseName: settings.lakehouseName || 'Birchwood Lakehouse',
      latitude: settings.latitude ?? 44.3125,
      longitude: settings.longitude ?? -74.1292,
      timezone: settings.timezone || 'America/New_York',
      briefHourLocal: settings.briefHourLocal ?? 20,
      emailEnabled: Boolean(settings.emailEnabled),
      ntfyEnabled: settings.ntfyEnabled !== false,
      ntfyServer: settings.ntfyServer || 'https://ntfy.sh',
      ntfyTopic: settings.ntfyTopic || '',
      nestProjectId: settings.nestProjectId || '',
      snowReferenceNote: settings.snowReferenceNote || SCALE_PRESETS[0].value,
    });
  }, [settings]);

  const snowCam = cameras.find((c) => c.isSnowReference) || cameras[0];
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const pubsubUrl = `${origin}/api/nest/pubsub`;

  const handleTownSearch = async () => {
    const q = townQuery.trim();
    if (q.length < 2) return;
    setSearchingTown(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const data = await res.json();
      setTownResults(Array.isArray(data.results) ? data.results : []);
    } finally {
      setSearchingTown(false);
    }
  };

  const handlePickTown = (place) => {
    setForm((prev) => ({
      ...prev,
      latitude: place.latitude,
      longitude: place.longitude,
      timezone: place.timezone || prev.timezone,
    }));
    setSelectedTownLabel(place.label);
    setTownResults([]);
    setTownQuery('');
  };

  const handleQuickAddCamera = async () => {
    const name = showCustomCam ? customCamName.trim() : selectedQuickCam;
    if (!name) return;
    await onAddCamera({
      name,
      location: 'Lakehouse',
      captureMode: 'auto',
      isSnowReference: cameras.length === 0,
      scaleReferenceNote: '',
    });
    setCustomCamName('');
    setShowCustomCam(false);
  };

  const handleSave = (e) => {
    e.preventDefault();
    const topic = form.ntfyTopic.trim() || generateTopic();
    const next = {
      ...settings,
      ...form,
      recipientEmail: userEmail || settings.recipientEmail || '',
      ntfyTopic: topic,
    };
    setForm((prev) => ({ ...prev, ntfyTopic: topic }));
    onSaveSettings(next);
  };

  return (
    <form onSubmit={handleSave} className="space-y-5">
      {/* Card 1: Cameras & Snow Reference */}
      <div className="hp-card rounded-2xl p-4 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-xl text-[var(--text-primary)]">Cameras</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Import cameras automatically from Google Home, or pick them from the dropdown below.
            </p>
          </div>
          <button
            type="button"
            onClick={onConnectOrSyncNest}
            disabled={Boolean(busyAction)}
            className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3.5 py-2 text-xs font-semibold cursor-pointer"
          >
            {busyAction === 'nest-sync' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>
              {nestStatus?.connected ? 'Sync Cameras from Google Home' : 'Import from Google Home'}
            </span>
          </button>
        </div>

        {/* Camera Chips */}
        {cameras.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {cameras.map((cam) => (
              <span
                key={cam.id}
                className="inline-flex items-center gap-2 rounded-full hp-well pl-3 pr-2 py-1.5 text-xs font-medium text-[var(--text-primary)]"
              >
                <Camera className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                <span>{cam.name}</span>
                {!String(cam.id).startsWith('sample-') && (
                  <button
                    type="button"
                    onClick={() => onDeleteCamera(cam.id)}
                    className="p-0.5 rounded-full text-[var(--text-muted)] hover:text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)] cursor-pointer"
                    title="Remove camera"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </span>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--text-muted)]">No cameras added yet.</p>
        )}

        {/* Quick Dropdown Add */}
        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--border-subtle)]">
          {showCustomCam ? (
            <input
              type="text"
              value={customCamName}
              onChange={(e) => setCustomCamName(e.target.value)}
              placeholder="Camera name (e.g., Guest Cabin)"
              className="rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs w-full sm:w-52"
            />
          ) : (
            <select
              value={selectedQuickCam}
              onChange={(e) => {
                if (e.target.value === '__custom__') {
                  setShowCustomCam(true);
                } else {
                  setSelectedQuickCam(e.target.value);
                }
              }}
              className="rounded-lg border border-[var(--border-strong)] hp-input px-3 py-1.5 text-xs max-w-full"
            >
              {QUICK_CAMERA_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>{opt}</option>
              ))}
              <option value="__custom__">Custom name…</option>
            </select>
          )}
          <button
            type="button"
            onClick={handleQuickAddCamera}
            disabled={Boolean(busyAction)}
            className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
          {showCustomCam && (
            <button
              type="button"
              onClick={() => setShowCustomCam(false)}
              className="text-xs text-[var(--text-muted)] hover:underline cursor-pointer"
            >
              Use list
            </button>
          )}
        </div>

        {/* Snow Reference Dropdowns */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[var(--border-subtle)]">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Snowfall Camera
            </label>
            <select
              value={snowCam?.id || ''}
              onChange={(e) => onSelectSnowCamera(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm"
            >
              {cameras.length === 0 ? (
                <option value="">Add a camera above</option>
              ) : (
                cameras.map((cam) => (
                  <option key={cam.id} value={cam.id}>{cam.name}</option>
                ))
              )}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
              Height Reference in View
            </label>
            <select
              value={SCALE_PRESETS.some((p) => p.value === form.snowReferenceNote) ? form.snowReferenceNote : SCALE_PRESETS[0].value}
              onChange={(e) => setForm({ ...form, snowReferenceNote: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm"
            >
              {SCALE_PRESETS.map((p) => (
                <option key={p.label} value={p.value}>{p.label}</option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Card 2: Location & Daily Delivery */}
      <div className="hp-card rounded-2xl p-6 space-y-5">
        <div>
          <h2 className="font-semibold text-xl text-[var(--text-primary)]">Location &amp; Delivery</h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Search your lakehouse town for local snow checks and choose how you want your daily brief delivered.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Lakehouse Name</label>
            <input
              type="text"
              value={form.lakehouseName}
              onChange={(e) => setForm({ ...form, lakehouseName: e.target.value })}
              className="w-full rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">Daily Brief Time</label>
            <select
              value={form.briefHourLocal}
              onChange={(e) => setForm({ ...form, briefHourLocal: Number(e.target.value) })}
              className="w-full rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm"
            >
              {BRIEF_HOURS.map((h) => (
                <option key={h.value} value={h.value}>{h.label}</option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 relative">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-[var(--text-secondary)]">
                Lakehouse Address or Town (Map Center &amp; Local Weather)
                {selectedTownLabel && (
                  <span className="ml-2 text-[var(--accent-primary)] font-normal">
                    · Selected {selectedTownLabel} — click Save Settings below
                  </span>
                )}
              </label>
              <span className="text-[11px] text-[var(--text-muted)]">
                Current pin: {Number(form.latitude).toFixed(4)}, {Number(form.longitude).toFixed(4)}
                {Math.abs(Number(form.latitude) - 44.3125) < 0.0005 &&
                  Math.abs(Number(form.longitude) - -74.1292) < 0.0005 &&
                  ' (default Lake Placid, NY)'}
              </span>
            </div>
            {user && health?.mapsConfigured && getAuthHeaders ? (
              <div className="space-y-1.5">
                <PlacesAutocompleteInput
                  placeholder="Search your lakehouse street address or town…"
                  value={townQuery}
                  onChange={(v) => {
                    setTownQuery(v);
                    setPlacesError('');
                  }}
                  onSelectPlace={(pl) => {
                    setForm((prev) => ({
                      ...prev,
                      latitude: pl.latitude,
                      longitude: pl.longitude,
                    }));
                    setSelectedTownLabel(pl.address || pl.label || '');
                    setPlacesError('');
                  }}
                  getAuthHeaders={getAuthHeaders}
                  biasCenter={{ latitude: Number(form.latitude), longitude: Number(form.longitude) }}
                  onError={setPlacesError}
                  inputClassName="w-full rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm pr-8"
                />
                {placesError && (
                  <p className="text-xs text-[var(--accent-danger)]">{placesError}</p>
                )}
              </div>
            ) : (
              <>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={townQuery}
                    onChange={(e) => setTownQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleTownSearch();
                      }
                    }}
                    placeholder="e.g., Lake Placid, NY"
                    className="flex-1 rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    onClick={handleTownSearch}
                    disabled={searchingTown}
                    className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-2 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
                  >
                    {searchingTown ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    <span>Find</span>
                  </button>
                </div>
                {townResults.length > 0 && (
                  <div className="mt-1 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-xl divide-y divide-[var(--border-subtle)] overflow-hidden">
                    {townResults.map((place) => (
                      <button
                        key={`${place.label}-${place.latitude}`}
                        type="button"
                        onClick={() => handlePickTown(place)}
                        className="w-full text-left px-3.5 py-2 text-sm hover:bg-[var(--bg-surface-2)] flex items-center justify-between cursor-pointer"
                      >
                        <span>{place.label}</span>
                        <span className="text-xs text-[var(--text-muted)]">{place.timezone}</span>
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Delivery Channels */}
        <div className="space-y-3 pt-4 border-t border-[var(--border-subtle)]">
          {/* Android Push */}
          <div className="rounded-xl hp-well p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.ntfyEnabled}
                  onChange={(e) => setForm({ ...form, ntfyEnabled: e.target.checked })}
                />
                <Bell className="w-4 h-4 text-[var(--accent-primary)]" />
                <span>Android Push (ntfy)</span>
              </label>
              <div className="text-xs text-[var(--text-muted)] mt-1">
                {form.ntfyTopic ? (
                  <span className="inline-flex items-center gap-1.5">
                    Topic: <code className="font-mono text-[var(--text-primary)]">{form.ntfyTopic}</code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(form.ntfyTopic);
                        setCopiedTopic(true);
                        setTimeout(() => setCopiedTopic(false), 1500);
                      }}
                      className="text-[var(--accent-primary)] hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                    >
                      {copiedTopic ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedTopic ? 'Copied' : 'Copy'}</span>
                    </button>
                  </span>
                ) : (
                  <span>A private topic will be created automatically when you save.</span>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const topic = form.ntfyTopic || generateTopic();
                setForm((prev) => ({ ...prev, ntfyTopic: topic }));
                onSendTestPush(form.ntfyServer, topic);
              }}
              disabled={Boolean(busyAction)}
              className="rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              Test
            </button>
          </div>

          {/* Email */}
          <div className="rounded-xl hp-well p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <label className="inline-flex items-center gap-2 text-sm font-medium text-[var(--text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.emailEnabled}
                  onChange={(e) => setForm({ ...form, emailEnabled: e.target.checked })}
                />
                <Mail className="w-4 h-4 text-[var(--accent-warm)]" />
                <span>Email Brief</span>
              </label>
              <div className="text-xs text-[var(--text-muted)] mt-1">
                {health?.emailConfigured
                  ? `Delivers to ${userEmail || 'your signed-in Google email'}.`
                  : `Needs a Gmail App Password or Resend key on the server to send to ${userEmail || 'your Google email'}.`}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onSendTestEmail(userEmail)}
              disabled={Boolean(busyAction) || !userEmail || !health?.emailConfigured}
              className="rounded-lg hp-btn-ghost disabled:opacity-45 px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer"
            >
              Test
            </button>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <button
            type="submit"
            disabled={Boolean(busyAction)}
            className="inline-flex items-center gap-1.5 rounded-lg hp-btn-warm disabled:opacity-60 px-4 py-2 text-sm font-semibold cursor-pointer"
          >
            {busyAction === 'settings' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            <span>Save Changes</span>
          </button>
        </div>
      </div>

      {/* Card 3: Family Sharing */}
      <div className="hp-card rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold text-xl text-[var(--text-primary)] inline-flex items-center gap-2">
              <Users className="w-5 h-5 text-[var(--accent-primary)]" />
              <span>Family Sharing</span>
            </h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Invite family members by their Google email for read-only access to the Brief, Forecast, Map &amp; Routes, snapshots, and live camera feeds. Adding someone automatically emails them an invite link.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(window.location.origin);
              setCopiedShareUrl(true);
              setTimeout(() => setCopiedShareUrl(false), 1500);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-3 py-1.5 text-xs font-medium text-[var(--accent-primary)] cursor-pointer shrink-0"
          >
            {copiedShareUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedShareUrl ? 'Link Copied' : 'Copy Share Link'}</span>
          </button>
        </div>

        {/* Add Family Member */}
        <div className="rounded-xl hp-well p-3.5 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="email"
              value={famEmail}
              onChange={(e) => setFamEmail(e.target.value)}
              placeholder="family@gmail.com"
              className="rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={famLabel}
              onChange={(e) => setFamLabel(e.target.value)}
              placeholder="Name or label (optional, e.g. Mom)"
              maxLength={60}
              className="rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-xs"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={famReceiveEmail}
                onChange={(e) => setFamReceiveEmail(e.target.checked)}
              />
              <span>Also email daily briefs</span>
            </label>
            <button
              type="button"
              disabled={Boolean(busyAction) || !famEmail.trim()}
              onClick={async () => {
                if (!onAddFamilyMember) return;
                const ok = await onAddFamilyMember({
                  email: famEmail.trim(),
                  label: famLabel.trim(),
                  receiveBriefEmail: famReceiveEmail,
                });
                if (ok) {
                  setFamEmail('');
                  setFamLabel('');
                }
              }}
              className="inline-flex items-center gap-1 rounded-lg hp-btn-primary disabled:opacity-50 px-3 py-1.5 text-xs font-semibold cursor-pointer"
            >
              {busyAction === 'family-add' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              <span>Add</span>
            </button>
          </div>
        </div>

        {/* Invited Members List */}
        {familyMembers.length > 0 ? (
          <div className="divide-y divide-[var(--border-subtle)]">
            {familyMembers.map((member) => (
              <div
                key={member.id || member.memberEmail}
                className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text-primary)] truncate">
                    {member.label ? `${member.label} · ${member.memberEmail}` : member.memberEmail}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">Read-only viewer</div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:gap-3 shrink-0">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(member.receiveBriefEmail)}
                      disabled={Boolean(busyAction)}
                      onChange={(e) =>
                        onToggleFamilyEmail?.(member, e.target.checked)
                      }
                    />
                    <span>Email briefs</span>
                  </label>
                  {health?.emailConfigured && onResendFamilyInvite && (
                    <button
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => onResendFamilyInvite(member)}
                      className="inline-flex items-center gap-1 rounded-lg hp-btn-ghost disabled:opacity-50 px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                      title="Send invite email again"
                    >
                      {busyAction === `family-invite-${member.memberEmail}` ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Mail className="w-3 h-3" />
                      )}
                      <span>Resend Invite</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(busyAction)}
                    onClick={() => onRemoveFamilyMember?.(member.memberEmail)}
                    className="rounded-lg px-2 py-1 text-[11px] font-medium text-[var(--accent-danger)] hover:bg-[var(--accent-danger-soft)] cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-[var(--text-muted)]">No family members added yet.</p>
        )}
      </div>

      {/* Collapsed Advanced Nest Link Section */}
      <details className="hp-card rounded-2xl p-5 group">
        <summary className="list-none flex items-center justify-between cursor-pointer text-sm font-medium text-[var(--text-secondary)]">
          <span>Advanced: Live Google Home Connection</span>
          <ChevronDown className="w-4 h-4 transition group-open:rotate-180" />
        </summary>
        <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] space-y-3 text-xs text-[var(--text-secondary)]">
          <div>
            <label className="block font-medium text-[var(--text-secondary)] mb-1">Device Access Project ID</label>
            <input
              type="text"
              value={form.nestProjectId}
              onChange={(e) => setForm({ ...form, nestProjectId: e.target.value })}
              placeholder="Paste from Google Device Access Console"
              className="w-full max-w-md rounded-lg border border-[var(--border-strong)] hp-input px-3 py-2 text-xs font-mono"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--text-secondary)]">Pub/Sub Topic ID:</span>
            <code className="bg-[var(--bg-surface-2)] px-2 py-1 rounded text-[11px] break-all">{PUBSUB_TOPIC_ID}</code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(PUBSUB_TOPIC_ID);
                setCopiedTopicId(true);
                setTimeout(() => setCopiedTopicId(false), 1500);
              }}
              className="text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedTopicId ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedTopicId ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--text-secondary)]">Event Webhook:</span>
            <code className="bg-[var(--bg-surface-2)] px-2 py-1 rounded text-[11px] truncate max-w-md">{pubsubUrl}</code>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(pubsubUrl);
                setCopiedWebhook(true);
                setTimeout(() => setCopiedWebhook(false), 1500);
              }}
              className="text-[var(--accent-primary)] hover:underline inline-flex items-center gap-1 cursor-pointer"
            >
              {copiedWebhook ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedWebhook ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
      </details>
    </form>
  );
}
