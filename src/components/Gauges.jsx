import React, { useId } from 'react';

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx, cy, r, startAngle, endAngle) {
  const start = polarToCartesian(cx, cy, r, startAngle);
  const end = polarToCartesian(cx, cy, r, endAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export function ArcGauge({
  value = 0,
  min = 0,
  max = 100,
  unit = '',
  label = '',
  sublabel = '',
  size = 138,
  gradientId,
  startColor = 'var(--accent-ice)',
  endColor = 'var(--accent-primary)',
  markerValue = null,
  markerLabel = '',
  formatValue,
}) {
  const autoId = useId();
  const gradId = gradientId || `arc-grad-${autoId.replace(/:/g, '')}`;

  const cx = 64;
  const cy = 64;
  const r = 48;
  const startAngle = -120;
  const sweep = 240;
  const endAngle = startAngle + sweep;

  const numVal = Number.isFinite(Number(value)) ? Number(value) : min;
  const clamped = Math.max(min, Math.min(max, numVal));
  const ratio = max > min ? (clamped - min) / (max - min) : 0;

  const arcPath = describeArc(cx, cy, r, startAngle, endAngle);
  const arcLength = (2 * Math.PI * r * sweep) / 360;
  const dashOffset = arcLength * (1 - ratio);

  const tipAngle = startAngle + sweep * ratio;
  const tip = polarToCartesian(cx, cy, r, tipAngle);

  const ticks = Array.from({ length: 13 }, (_, idx) => {
    const a = startAngle + (sweep * idx) / 12;
    const isMajor = idx % 3 === 0;
    const outer = polarToCartesian(cx, cy, r + 9, a);
    const inner = polarToCartesian(cx, cy, isMajor ? r + 4.5 : r + 6.5, a);
    return { x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y, isMajor };
  });

  let marker = null;
  if (markerValue !== null && markerValue >= min && markerValue <= max && max > min) {
    const mr = (markerValue - min) / (max - min);
    const ma = startAngle + sweep * mr;
    const mIn = polarToCartesian(cx, cy, r - 6, ma);
    const mOut = polarToCartesian(cx, cy, r + 6, ma);
    const mTxt = polarToCartesian(cx, cy, r - 15, ma);
    marker = { x1: mIn.x, y1: mIn.y, x2: mOut.x, y2: mOut.y, tx: mTxt.x, ty: mTxt.y };
  }

  const displayVal = formatValue
    ? formatValue(numVal)
    : Number.isInteger(numVal)
      ? String(numVal)
      : numVal.toFixed(1);

  return (
    <div className="flex flex-col items-center select-none">
      <svg
        width={size}
        height={size * 0.88}
        viewBox="0 0 128 112"
        className="overflow-visible max-w-full h-auto"
        role="img"
        aria-label={`${label}: ${displayVal}${unit}`}
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="100%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={startColor} />
            <stop offset="100%" stopColor={endColor} />
          </linearGradient>
        </defs>

        {/* Subtle outer scale ticks */}
        {ticks.map((t, i) => (
          <line
            key={i}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke="var(--gauge-tick)"
            strokeWidth={t.isMajor ? 1.5 : 1}
            strokeOpacity={t.isMajor ? 0.85 : 0.45}
            strokeLinecap="round"
          />
        ))}

        {/* Track arc */}
        <path
          d={arcPath}
          fill="none"
          stroke="var(--gauge-track)"
          strokeWidth="8.5"
          strokeLinecap="round"
        />

        {/* Optional reference marker (e.g. 32° freezing) */}
        {marker && (
          <g>
            <line
              x1={marker.x1}
              y1={marker.y1}
              x2={marker.x2}
              y2={marker.y2}
              stroke="var(--accent-ice)"
              strokeWidth="1.8"
              strokeLinecap="round"
            />
            {markerLabel && (
              <text
                x={marker.tx}
                y={marker.ty + 2.5}
                textAnchor="middle"
                fontSize="7.5"
                fill="var(--accent-ice)"
                className="font-mono-num font-semibold"
              >
                {markerLabel}
              </text>
            )}
          </g>
        )}

        {/* Active value arc */}
        <path
          d={arcPath}
          fill="none"
          stroke={`url(#${gradId})`}
          strokeWidth="8.5"
          strokeLinecap="round"
          strokeDasharray={arcLength}
          strokeDashoffset={dashOffset}
          style={{ transition: 'stroke-dashoffset 0.65s cubic-bezier(0.22, 1, 0.36, 1)' }}
        />

        {/* Endpoint cap dot */}
        {ratio > 0.01 && (
          <circle
            cx={tip.x}
            cy={tip.y}
            r="3.2"
            fill="var(--bg-surface)"
            stroke={endColor}
            strokeWidth="2"
            style={{ transition: 'cx 0.65s cubic-bezier(0.22, 1, 0.36, 1), cy 0.65s cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        )}

        {/* Centered numeric readout */}
        <text
          x={cx}
          y={cy + 3}
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize={displayVal.length > 4 ? '20' : '24'}
          fontWeight="600"
          className="font-mono-num"
        >
          {displayVal}
          {unit && (
            <tspan fontSize="11.5" fill="var(--text-muted)" dx="1.5" dy="-6">
              {unit}
            </tspan>
          )}
        </text>

        {label && (
          <text
            x={cx}
            y={cy + 22}
            textAnchor="middle"
            fill="var(--text-muted)"
            fontSize="9.5"
            fontWeight="600"
            letterSpacing="0.06em"
            style={{ textTransform: 'uppercase' }}
          >
            {label}
          </text>
        )}
      </svg>
      {sublabel && (
        <div className="text-[11px] font-medium text-[var(--text-muted)] -mt-1 text-center leading-tight">
          {sublabel}
        </div>
      )}
    </div>
  );
}

export function WindCompassGauge({
  speedMph = 0,
  gustsMph = 0,
  directionDeg = 0,
  compassLabel = '',
  size = 138,
}) {
  const cx = 64;
  const cy = 64;
  const r = 46;
  const speed = Math.max(0, Math.round(Number(speedMph) || 0));
  const gusts = Math.max(0, Math.round(Number(gustsMph) || 0));
  const deg = Number.isFinite(Number(directionDeg)) ? Number(directionDeg) : 0;

  const ticks = Array.from({ length: 12 }, (_, idx) => {
    const a = idx * 30;
    const isCard = idx % 3 === 0;
    const outer = polarToCartesian(cx, cy, r + 2, a);
    const inner = polarToCartesian(cx, cy, isCard ? r - 5 : r - 2.5, a);
    return { x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y, isCard };
  });

  const cardinals = [
    { label: 'N', a: 0 },
    { label: 'E', a: 90 },
    { label: 'S', a: 180 },
    { label: 'W', a: 270 },
  ];

  return (
    <div className="flex flex-col items-center select-none">
      <svg
        width={size}
        height={size * 0.88}
        viewBox="0 0 128 118"
        className="overflow-visible max-w-full h-auto"
        role="img"
        aria-label={`Wind ${speed} mph ${compassLabel}`}
      >
        <circle
          cx={cx}
          cy={cy}
          r={r + 2}
          fill="var(--bg-surface-2)"
          stroke="var(--gauge-track)"
          strokeWidth="2"
        />
        <circle
          cx={cx}
          cy={cy}
          r={r - 12}
          fill="none"
          stroke="var(--border-subtle)"
          strokeWidth="1"
          strokeDasharray="2 3"
        />

        {ticks.map((t, i) => (
          <line
            key={i}
            x1={t.x1}
            y1={t.y1}
            x2={t.x2}
            y2={t.y2}
            stroke="var(--gauge-tick)"
            strokeWidth={t.isCard ? 1.5 : 1}
            strokeLinecap="round"
          />
        ))}

        {cardinals.map((c) => {
          const pos = polarToCartesian(cx, cy, r - 11, c.a);
          return (
            <text
              key={c.label}
              x={pos.x}
              y={pos.y + 3}
              textAnchor="middle"
              fontSize="7.5"
              fontWeight="700"
              fill={c.label === 'N' ? 'var(--accent-warm)' : 'var(--text-muted)'}
            >
              {c.label}
            </text>
          );
        })}

        {/* Directional indicator triangle on outer rim */}
        <g
          transform={`rotate(${deg} ${cx} ${cy})`}
          style={{ transition: 'transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)' }}
        >
          <polygon
            points={`${cx},${cy - r - 6} ${cx - 5.5},${cy - r + 4} ${cx + 5.5},${cy - r + 4}`}
            fill="var(--accent-primary)"
          />
          <circle cx={cx} cy={cy + r + 1.5} r="2.5" fill="var(--accent-warm)" opacity="0.85" />
        </g>

        <text
          x={cx}
          y={cy + 3}
          textAnchor="middle"
          fill="var(--text-primary)"
          fontSize="21"
          fontWeight="600"
          className="font-mono-num"
        >
          {speed}
        </text>
        <text
          x={cx}
          y={cy + 16}
          textAnchor="middle"
          fill="var(--text-muted)"
          fontSize="8.5"
          fontWeight="600"
          letterSpacing="0.06em"
        >
          MPH {compassLabel ? `· ${compassLabel}` : ''}
        </text>
      </svg>
      <div className="text-[11px] font-medium text-[var(--text-muted)] -mt-1 text-center leading-tight">
        {gusts > speed ? `Gusts ${gusts} mph` : 'Steady wind'}
      </div>
    </div>
  );
}

export function MiniRingStat({
  value = 0,
  max = 10,
  label = '',
  color = 'var(--accent-primary)',
  icon: Icon,
  size = 82,
}) {
  const numVal = Math.max(0, Number(value) || 0);
  const ratio = numVal === 0 ? 0 : Math.min(1, numVal / Math.max(1, max));
  const r = 30;
  const cx = 38;
  const cy = 38;
  const circumference = 2 * Math.PI * r;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div className="flex flex-col items-center gap-1.5 select-none">
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 76 76" className="w-full h-full -rotate-90">
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke="var(--gauge-track)"
            strokeWidth="6"
          />
          {ratio > 0 && (
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={color}
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              style={{ transition: 'stroke-dashoffset 0.6s cubic-bezier(0.22, 1, 0.36, 1)' }}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono-num text-xl font-semibold text-[var(--text-primary)] leading-none">
            {numVal}
          </span>
          {Icon && (
            <Icon className="w-3.5 h-3.5 mt-0.5 opacity-80" style={{ color }} />
          )}
        </div>
      </div>
      <div className="text-xs font-medium text-[var(--text-secondary)]">{label}</div>
    </div>
  );
}
