import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';

export default function PlacesAutocompleteInput({
  placeholder,
  value,
  onChange,
  onSelectPlace,
  getAuthHeaders,
  biasCenter,
  onError,
  disabled,
  inputClassName = 'w-full rounded-lg hp-input px-3 py-2 text-xs pr-8',
}) {
  const [suggestions, setSuggestions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const sessionTokenRef = useRef(null);
  const lastFailedInputRef = useRef('');
  const debounceRef = useRef(null);

  const biasLat = biasCenter?.latitude;
  const biasLng = biasCenter?.longitude;

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const trimmed = String(value || '').trim();
    if (trimmed.length < 3 || !open) {
      setSuggestions([]);
      return undefined;
    }
    if (trimmed === lastFailedInputRef.current) {
      return undefined;
    }

    debounceRef.current = setTimeout(async () => {
      setLoading(true);
      try {
        sessionTokenRef.current ??= crypto.randomUUID?.() || String(Date.now());
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeaders()) };
        const hasBias = Number.isFinite(Number(biasLat)) && Number.isFinite(Number(biasLng));
        const resp = await fetch('/api/places/autocomplete', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            input: trimmed,
            sessionToken: sessionTokenRef.current,
            ...(hasBias
              ? {
                  locationBias: {
                    center: { latitude: Number(biasLat), longitude: Number(biasLng) },
                    radiusMeters: 50000,
                  },
                }
              : {}),
          }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          if (resp.status === 400 || resp.status === 403 || resp.status === 429) {
            lastFailedInputRef.current = trimmed;
          }
          onError?.(data?.error || `Address search failed (HTTP ${resp.status}).`);
          setSuggestions([]);
          return;
        }
        setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
      } catch (err) {
        onError?.(err?.message || 'Address search failed.');
      } finally {
        setLoading(false);
      }
    }, 320);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value, open, biasLat, biasLng, getAuthHeaders, onError]);

  const handlePick = async (prediction) => {
    const placeId = prediction?.placeId;
    if (!placeId) return;
    setOpen(false);
    setSuggestions([]);
    setLoading(true);
    try {
      const headers = await getAuthHeaders();
      const token = sessionTokenRef.current || '';
      const q = token ? `?sessionToken=${encodeURIComponent(token)}` : '';
      const resp = await fetch(`/api/places/${encodeURIComponent(placeId)}${q}`, { headers });
      const data = await resp.json().catch(() => ({}));
      sessionTokenRef.current = null;
      if (!resp.ok) {
        onError?.(data?.error || `Could not load place details (HTTP ${resp.status}).`);
        return;
      }
      if (data?.location) {
        const display = data.formattedAddress || prediction?.text?.text || '';
        onChange(display);
        onSelectPlace({
          placeId: data.id || placeId,
          address: display,
          label: data.displayName?.text || prediction?.structuredFormat?.mainText?.text || '',
          latitude: Number(data.location.latitude),
          longitude: Number(data.location.longitude),
        });
      }
    } catch (err) {
      onError?.(err?.message || 'Could not load place details.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex-1 min-w-0">
      <div className="relative">
        <input
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => {
            onChange(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          placeholder={placeholder}
          className={inputClassName}
        />
        {loading && (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--text-muted)] absolute right-2.5 top-1/2 -translate-y-1/2" />
        )}
      </div>

      {open && suggestions.length > 0 && (
        <ul className="absolute z-30 left-0 right-0 mt-1 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl overflow-hidden divide-y divide-[var(--border-subtle)] max-h-56 overflow-y-auto">
          {suggestions.map((s) => {
            const pred = s?.placePrediction;
            if (!pred?.placeId) return null;
            return (
              <li key={pred.placeId}>
                <button
                  type="button"
                  onClick={() => handlePick(pred)}
                  className="w-full text-left px-3 py-2 hover:bg-[var(--bg-surface-hover)] cursor-pointer transition"
                >
                  <div className="text-xs font-medium text-[var(--text-primary)] truncate">
                    {pred.structuredFormat?.mainText?.text || pred.text?.text}
                  </div>
                  {pred.structuredFormat?.secondaryText?.text && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {pred.structuredFormat.secondaryText.text}
                    </div>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
