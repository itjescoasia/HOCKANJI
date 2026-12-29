import React, { useMemo } from 'react';

interface CelebrationBurstProps {
  /** Key/trigger value to restart the burst animation cleanly */
  active?: boolean;
  /** Subtle Japanese seal stamp badge shown inline with completion screens */
  showStamp?: boolean;
  stampKanji?: string;
  stampLabel?: string;
}

const PETAL_COLORS = ['#f9a8d4', '#f472b6', '#e07a5f', '#e2a856', '#fda4af'];

/**
 * Lightweight CSS-only sakura petal & vermilion hanko stamp celebration.
 * Uses only transform/opacity and automatically disables animation under
 * prefers-reduced-motion.
 */
export const CelebrationBurst: React.FC<CelebrationBurstProps> = ({
  active = true,
  showStamp = false,
  stampKanji = '完了',
  stampLabel,
}) => {
  const petals = useMemo(
    () =>
      Array.from({ length: 18 }).map((_, i) => {
        const left = ((i * 37) % 94) + 3;
        const size = 10 + (i % 4) * 3;
        const drift = (i % 2 === 0 ? 1 : -1) * (24 + ((i * 19) % 52));
        const rot = (i % 2 === 0 ? 1 : -1) * (160 + ((i * 43) % 210));
        const delay = (i % 6) * 0.14;
        const dur = 2.4 + (i % 5) * 0.36;
        const color = PETAL_COLORS[i % PETAL_COLORS.length];
        return { id: i, left, size, drift, rot, delay, dur, color };
      }),
    []
  );

  if (!active && !showStamp) return null;

  return (
    <>
      {active && (
        <div
          aria-hidden="true"
          className="fixed inset-0 pointer-events-none z-50 overflow-hidden"
        >
          {petals.map((p) => (
            <span
              key={p.id}
              className="sakura-petal absolute -top-4 block opacity-0"
              style={
                {
                  left: `${p.left}%`,
                  width: `${p.size}px`,
                  height: `${Math.round(p.size * 1.35)}px`,
                  backgroundColor: p.color,
                  borderRadius: '60% 40% 60% 40% / 55% 45% 55% 45%',
                  '--petal-drift': `${p.drift}px`,
                  '--petal-rot': `${p.rot}deg`,
                  '--petal-delay': `${p.delay}s`,
                  '--petal-dur': `${p.dur}s`,
                } as React.CSSProperties
              }
            />
          ))}
        </div>
      )}

      {showStamp && (
        <div className="inline-flex items-center gap-2.5 animate-hanko-stamp">
          <span
            aria-hidden="true"
            className="hanko-seal w-12 h-12 text-lg tracking-tight select-none"
          >
            {stampKanji}
          </span>
          {stampLabel && (
            <span className="text-xs font-semibold text-theme-accent">
              {stampLabel}
            </span>
          )}
        </div>
      )}
    </>
  );
};

export default CelebrationBurst;
