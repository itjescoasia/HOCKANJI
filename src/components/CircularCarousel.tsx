import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import './CircularCarousel.css';

export type CarouselPreset = 'cylinder' | 'orbit' | 'wheel' | 'panorama';
export type CarouselIntro = 'assemble' | 'rise' | 'spin' | 'none';
export type CarouselAutoplay = 'off' | 'drift' | 'step';

export interface CircularCarouselItem {
  id: string;
  title?: string;
  subtitle?: string;
}

export interface CircularCarouselHandle {
  focusIndex: (index: number) => void;
  stepBy: (delta: number) => void;
}

interface PresetConfig {
  axis: 'x' | 'y';
  tilt: number;
  perspective: number;
  curve: number;
  spread: number;
  inward: boolean;
  billboard: boolean;
  backfaces: boolean;
  window: number;
}

const PRESETS: Record<CarouselPreset, PresetConfig> = {
  cylinder: {
    axis: 'y',
    tilt: -5,
    perspective: 2500,
    curve: 1,
    spread: 1,
    inward: false,
    billboard: false,
    backfaces: true,
    window: 0,
  },
  orbit: {
    axis: 'y',
    tilt: -14,
    perspective: 1500,
    curve: 0,
    spread: 1.42,
    inward: false,
    billboard: true,
    backfaces: false,
    window: 0,
  },
  wheel: {
    axis: 'x',
    tilt: 0,
    perspective: 1800,
    curve: 0,
    spread: 1.05,
    inward: false,
    billboard: false,
    backfaces: true,
    window: 1.7,
  },
  panorama: {
    axis: 'y',
    tilt: 0,
    perspective: 0,
    curve: 1,
    spread: 1,
    inward: true,
    billboard: false,
    backfaces: false,
    window: 0,
  },
};

const INTRO_LENGTH: Record<CarouselIntro, number> = {
  assemble: 1300,
  rise: 1200,
  spin: 1500,
  none: 0,
};

const TILES_DESKTOP = 4;
const TILES_COMPACT = 3;
const OVERLAP = 2.5;
const DRAG_THRESHOLD = 5;
const SPRING = 118;
const SETTLE_SPEED = 9;
const CAPTION_SPACE = 68;
const TO_RAD = Math.PI / 180;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;
const easeOut = (t: number) => 1 - Math.pow(1 - t, 4);
const easeOutQuint = (t: number) => 1 - Math.pow(1 - t, 5);

const rotateX = (p: [number, number, number], degrees: number): [number, number, number] => {
  const r = degrees * TO_RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
};

const rotateY = (p: [number, number, number], degrees: number): [number, number, number] => {
  const r = degrees * TO_RAD;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
};

const Digits = ({ value }: { value: number }) => (
  <span className="circular-carousel__digits">
    {String(value)
      .padStart(2, '0')
      .split('')
      .map((digit, index) => (
        <span key={index} className="circular-carousel__digit">
          <span
            className="circular-carousel__reel"
            style={{ transform: `translateY(${-Number(digit) * 10}%)` }}
          >
            {'0123456789'.split('').map((n) => (
              <span key={n}>{n}</span>
            ))}
          </span>
        </span>
      ))}
  </span>
);

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return undefined;
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return reduced;
}

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 639px)');
    if (!query) return undefined;
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return compact;
}

export interface CircularCarouselProps<T extends CircularCarouselItem> {
  items: T[];
  renderCard: (item: T, index: number, isActive: boolean) => React.ReactNode;
  renderCardBack?: (item: T, index: number) => React.ReactNode;
  preset?: CarouselPreset;
  intro?: CarouselIntro;
  cardWidth?: number;
  aspectRatio?: number;
  gap?: number;
  curve?: number;
  tilt?: number;
  perspective?: number;
  autoplay?: CarouselAutoplay;
  speed?: number;
  interval?: number;
  direction?: 'left' | 'right';
  draggable?: boolean;
  momentum?: number;
  snap?: boolean;
  pauseOnHover?: boolean;
  focusOnClick?: boolean;
  parallax?: number;
  stretch?: number;
  depthFade?: number;
  fadeColor?: string;
  innerShade?: number;
  cornerRadius?: number;
  captions?: boolean;
  onChange?: (index: number) => void;
  onItemClick?: (item: T, index: number, wasActive: boolean) => void;
  className?: string;
  style?: React.CSSProperties;
}

function CircularCarouselInner<T extends CircularCarouselItem>(
  {
    items,
    renderCard,
    renderCardBack,
    preset = 'cylinder',
    intro = 'rise',
    cardWidth = 220,
    aspectRatio = 0.78,
    gap = 26,
    curve,
    tilt,
    perspective,
    autoplay = 'off',
    speed = 12,
    interval = 3.5,
    direction = 'left',
    draggable = true,
    momentum = 0.65,
    snap = true,
    pauseOnHover = true,
    focusOnClick = true,
    parallax = 0.28,
    stretch = 0.45,
    depthFade = 0.55,
    fadeColor = 'var(--bg-base-alt)',
    innerShade = 0.45,
    cornerRadius = 16,
    captions = false,
    onChange,
    onItemClick,
    className = '',
    style,
  }: CircularCarouselProps<T>,
  ref: React.Ref<CircularCarouselHandle>
) {
  const list = items;
  const count = Math.max(list.length, 1);
  const shape: CarouselPreset = PRESETS[preset] ? preset : 'cylinder';
  const layout = PRESETS[shape];
  const axis = layout.axis;
  const tiltValue = tilt ?? layout.tilt;
  const curveValue = layout.billboard ? 0 : clamp(curve ?? layout.curve, 0, 1);
  const reduced = usePrefersReducedMotion();
  const compactViewport = useCompactViewport();

  const cardW = Math.max(40, cardWidth);
  const cardH = cardW / clamp(aspectRatio, 0.2, 5);
  const along = axis === 'x' ? cardH : cardW;
  const step = 360 / count;

  const radius = useMemo(() => {
    const n = Math.max(count, 3);
    const pitch = (along + gap) * layout.spread;
    const chord = pitch / (2 * Math.sin(Math.PI / n));
    const arc = (n * pitch) / (2 * Math.PI);
    return Math.max(chord + (arc - chord) * curveValue, along * 0.65);
  }, [count, along, gap, curveValue, layout.spread]);

  const tileTotal = curveValue > 0.001 ? (compactViewport ? TILES_COMPACT : TILES_DESKTOP) : 1;
  const tiles = useMemo(() => {
    const total = tileTotal;
    const length = along / total;
    const bend = curveValue > 0.001 ? radius / curveValue : 0;
    return Array.from({ length: total }, (_, index) => {
      const start = index * length - (index > 0 ? OVERLAP / 2 : 0);
      const end = (index + 1) * length + (index < total - 1 ? OVERLAP / 2 : 0);
      const center = (start + end) / 2 - along / 2;
      const alpha = bend ? center / bend : 0;
      const shift = bend ? bend * Math.sin(alpha) : center;
      const sink = bend ? bend * (1 - Math.cos(alpha)) : 0;
      const depth = layout.inward ? sink : -sink;
      const turn = ((layout.inward ? -alpha : alpha) * 180) / Math.PI;
      const move =
        axis === 'x'
          ? `translate3d(0px, ${shift}px, ${depth}px) rotateX(${-turn}deg)`
          : `translate3d(${shift}px, 0px, ${depth}px) rotateY(${turn}deg)`;
      return { index, total, start, end, size: end - start, move };
    });
  }, [tileTotal, along, axis, curveValue, layout.inward, radius]);

  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const cameraRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const backGroupRefs = useRef<(HTMLDivElement | null)[]>([]);
  const shadeRefs = useRef<(HTMLDivElement | null)[][]>([]);
  const lastFadeRef = useRef<number[]>([]);
  const lastVisRef = useRef<boolean[]>([]);
  const lastBackVisRef = useRef<boolean[]>([]);
  const wakeRef = useRef<() => void>(() => {});
  const measureRef = useRef<() => void>(() => {});
  const activeRef = useRef(0);
  const reportedActiveRef = useRef(0);
  const lastReportTimeRef = useRef(0);
  const compactModeRef = useRef(false);

  const [active, setActive] = useState(0);
  const readyRef = useRef(false);

  const stateRef = useRef<{
    angle: number;
    velocity: number;
    target: number | null;
    dir: number;
    press: {
      id: number;
      x: number;
      y: number;
      origin: number;
      angle: number;
      moved: boolean;
      samples: { time: number; angle: number }[];
    } | null;
    drag: boolean;
    hover: boolean;
    pointer: { inside: boolean; x: number; y: number };
    yaw: number;
    pitch: number;
    intro: { type: CarouselIntro; start: number } | null;
    introDone: boolean;
    holdUntil: number;
    stepAt: number;
    suppressClick: boolean;
    wheelTimer: number;
    fit: number;
    shift: number;
    drop: number;
    last: number;
  }>({
    angle: 0,
    velocity: 0,
    target: null,
    dir: 0,
    press: null,
    drag: false,
    hover: false,
    pointer: { inside: false, x: 0, y: 0 },
    yaw: 0,
    pitch: 0,
    intro: null,
    introDone: false,
    holdUntil: 0,
    stepAt: 0,
    suppressClick: false,
    wheelTimer: 0,
    fit: 1,
    shift: 0,
    drop: 0,
    last: 0,
  });

  const settings = {
    count,
    step,
    radius,
    layout,
    axis,
    tilt: tiltValue,
    perspective: layout.inward ? radius : (perspective ?? layout.perspective),
    cardW,
    cardH,
    intro: (reduced ? 'none' : intro in INTRO_LENGTH ? intro : 'rise') as CarouselIntro,
    autoplay: (reduced ? 'off' : autoplay) as CarouselAutoplay,
    speed,
    interval: Math.max(0.5, interval),
    draggable,
    momentum: clamp(momentum, 0, 1),
    snap,
    pauseOnHover,
    parallax: reduced ? 0 : clamp(parallax, 0, 1),
    stretch: reduced ? 0 : clamp(stretch, 0, 1),
    depthFade: clamp(depthFade, 0, 1),
    captions,
    reduced,
  };

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const dragSign = layout.inward ? -1 : 1;
  const directionSign = (direction === 'right' ? 1 : -1) * dragSign;

  useEffect(() => {
    stateRef.current.dir = directionSign;
    wakeRef.current();
  }, [directionSign]);

  // Reset ring cleanly when item set changes (e.g. changing Kanji group/filter)
  const itemsSignature = useMemo(() => list.map((item) => item.id).join('|'), [list]);
  useEffect(() => {
    const state = stateRef.current;
    state.angle = 0;
    state.velocity = 0;
    state.target = null;
    state.intro = null;
    state.introDone = false;
    lastFadeRef.current = [];
    lastVisRef.current = [];
    lastBackVisRef.current = [];
    const prevCard = cardRefs.current[activeRef.current];
    if (prevCard) prevCard.removeAttribute('data-active');
    activeRef.current = 0;
    reportedActiveRef.current = 0;
    const firstCard = cardRefs.current[0];
    if (firstCard) firstCard.setAttribute('data-active', '');
    setActive(0);
    readyRef.current = false;
    rootRef.current?.removeAttribute('data-ready');
    const raf = requestAnimationFrame(() => {
      readyRef.current = true;
      rootRef.current?.setAttribute('data-ready', '');
      measureRef.current();
      wakeRef.current();
    });
    return () => cancelAnimationFrame(raf);
  }, [itemsSignature]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const stage = stageRef.current;
    const camera = cameraRef.current;
    const ring = ringRef.current;
    if (!root || !stage || !camera || !ring) return undefined;

    const state = stateRef.current;
    let raf = 0;
    let visible = true;

    const nearest = (angle: number) =>
      Math.round(angle / settingsRef.current.step) * settingsRef.current.step;

    const measure = () => {
      const s = settingsRef.current;
      const rect = root.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const room = s.captions ? CAPTION_SPACE : 0;
      const width = rect.width * 0.94;
      const height = (rect.height - room) * 0.9;
      const P = s.perspective;

      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      if (s.layout.inward) {
        minX = -width / 2;
        maxX = width / 2;
        minY = -s.cardH / 2;
        maxY = s.cardH / 2;
      } else {
        const corners: [number, number][] = [
          [-s.cardW / 2, -s.cardH / 2],
          [s.cardW / 2, -s.cardH / 2],
          [-s.cardW / 2, s.cardH / 2],
          [s.cardW / 2, s.cardH / 2],
        ];
        const limit = s.layout.window ? s.layout.window * s.step : 180;
        for (let a = -limit; a <= limit; a += Math.max(limit / 24, 1)) {
          for (const [cx, cy] of corners) {
            let p: [number, number, number];
            if (s.axis === 'x') {
              p = rotateY(rotateX([cx, cy, s.radius], -a), s.tilt);
            } else if (s.layout.billboard) {
              const c = rotateY([0, 0, s.radius], a);
              p = rotateX([c[0] + cx, cy, c[2]], s.tilt);
            } else {
              p = rotateX(rotateY([cx, cy, s.radius], a), s.tilt);
            }
            p = [p[0], p[1], p[2] - s.radius];
            if (P > 0 && p[2] >= P * 0.95) continue;
            const k = P > 0 ? P / (P - p[2]) : 1;
            minX = Math.min(minX, p[0] * k);
            maxX = Math.max(maxX, p[0] * k);
            minY = Math.min(minY, p[1] * k);
            maxY = Math.max(maxY, p[1] * k);
          }
        }
      }

      const spanX = Math.max(maxX - minX, 1);
      const spanY = Math.max(maxY - minY, 1);

      let effectiveSpanX = spanX;
      const isCompact = !s.layout.inward && s.axis === 'y' && rect.width <= 560;
      compactModeRef.current = isCompact;
      if (!s.layout.inward && s.axis === 'y') {
        const frontFramedSpanX = Math.max(s.cardW * 1.4, Math.min(spanX, s.cardW * 1.66));
        if (rect.width <= 560) {
          effectiveSpanX = frontFramedSpanX;
        } else if (rect.width < 660) {
          const blend = (rect.width - 560) / 100;
          effectiveSpanX = frontFramedSpanX + (spanX - frontFramedSpanX) * blend;
        }
      }

      const fit = Math.min(1.06, width / effectiveSpanX, height / spanY);
      state.fit = fit;
      state.shift = -((minY + maxY) / 2) * fit - room / 2;
      state.drop =
        s.axis === 'x'
          ? (rect.width / fit) * 0.55 + s.cardW
          : (rect.height / fit) * 0.55 + s.cardH;

      stage.style.perspective = P > 0 ? `${P}px` : 'none';
      stage.style.transform = `translate3d(0, ${state.shift}px, 0) scale(${fit})`;
    };

    measureRef.current = measure;

    const introCard = (elapsed: number, landing: number) => {
      if (!state.intro) return { radius: 1, lift: 0 };
      const type = state.intro.type;
      const reach = Math.abs(wrap(landing + state.angle));
      if (type === 'assemble') {
        const delay = (reach / 180) * 380;
        const p = easeOut(clamp((elapsed - delay) / 920, 0, 1));
        return { radius: 1 + 0.55 * (1 - p), lift: 0 };
      }
      if (type === 'rise') {
        const delay = (reach / 180) * 420;
        const p = easeOutQuint(clamp((elapsed - delay) / 780, 0, 1));
        return { radius: 1, lift: (1 - p) * state.drop };
      }
      if (type === 'spin') {
        const p = easeOut(clamp(elapsed / INTRO_LENGTH.spin, 0, 1));
        return { radius: 1 + 0.25 * (1 - p), lift: 0 };
      }
      return { radius: 1, lift: 0 };
    };

    const advance = (s: typeof settings, dt: number, now: number) => {
      if (!state.introDone && readyRef.current) {
        if (!state.intro) {
          if (s.intro === 'none') state.introDone = true;
          else state.intro = { type: s.intro, start: now };
        }
        if (state.intro && now - state.intro.start >= INTRO_LENGTH[state.intro.type]) {
          state.intro = null;
          state.introDone = true;
        }
      }

      const paused = (s.pauseOnHover && state.hover) || state.drag || now < state.holdUntil;
      const cruise = s.autoplay === 'drift' && !paused && !state.intro ? s.speed * state.dir : 0;
      let busy = Boolean(state.intro) || state.drag;

      if (state.drag || state.intro) {
        state.velocity = state.drag ? state.velocity : 0;
      } else if (state.target !== null) {
        let remaining = dt;
        const damping = 2 * Math.sqrt(SPRING);
        while (remaining > 0) {
          const h = Math.min(remaining, 1 / 240);
          const accel = SPRING * (state.target - state.angle) - damping * state.velocity;
          state.velocity += accel * h;
          state.angle += state.velocity * h;
          remaining -= h;
        }
        if (Math.abs(state.target - state.angle) < 0.004 && Math.abs(state.velocity) < 0.03) {
          state.angle = state.target;
          state.velocity = 0;
          state.target = null;
        }
        busy = true;
      } else {
        const tau = 0.18 + s.momentum * 1.5;
        state.velocity += (cruise - state.velocity) * (1 - Math.exp(-dt / tau));
        state.angle += state.velocity * dt;
        if (cruise === 0 && s.snap && Math.abs(state.velocity) < SETTLE_SPEED) {
          state.target = nearest(state.angle);
        }
        busy = busy || cruise !== 0 || Math.abs(state.velocity) > 0.01 || state.target !== null;
      }

      if (s.autoplay === 'step' && !paused && !state.intro && state.introDone) {
        if (!state.stepAt) state.stepAt = now + s.interval * 1000;
        if (now >= state.stepAt) {
          state.target = (state.target ?? nearest(state.angle)) + s.step * state.dir;
          state.stepAt = now + s.interval * 1000;
        }
        busy = true;
      } else {
        state.stepAt = 0;
      }

      if (now < state.holdUntil) busy = true;

      const ease = 1 - Math.exp(-dt / 0.35);
      const aimYaw = state.pointer.inside ? state.pointer.x * s.parallax * 8 : 0;
      const aimPitch = state.pointer.inside ? -state.pointer.y * s.parallax * 5 : 0;
      state.yaw += (aimYaw - state.yaw) * ease;
      state.pitch += (aimPitch - state.pitch) * ease;
      if (Math.abs(aimYaw - state.yaw) > 0.01 || Math.abs(aimPitch - state.pitch) > 0.01) busy = true;

      return busy;
    };

    const render = (s: typeof settings, now: number, busy: boolean) => {
      const elapsed = state.intro ? now - state.intro.start : 0;
      const swell = 1 + s.stretch * 0.08 * Math.min(1, Math.abs(state.velocity) / 420);

      let spinOffset = 0;
      if (state.intro?.type === 'spin') {
        const p = easeOut(clamp(elapsed / INTRO_LENGTH.spin, 0, 1));
        spinOffset = -280 * state.dir * (1 - p);
      } else if (state.intro?.type === 'assemble') {
        const p = easeOut(clamp(elapsed / INTRO_LENGTH.assemble, 0, 1));
        spinOffset = -32 * state.dir * (1 - p);
      }

      const angle = state.angle + spinOffset;
      const R = s.radius * swell;

      if (s.axis === 'x') {
        camera.style.transform = `translate3d(0, 0, ${-R}px) rotateY(${s.tilt + state.yaw}deg) rotateX(${state.pitch}deg)`;
        ring.style.transform = `rotateX(${-angle}deg)`;
      } else if (s.layout.inward) {
        camera.style.transform = `translate3d(0, 0, ${Math.max(s.perspective - 1, 200)}px) rotateX(${s.tilt + state.pitch}deg) rotateY(${state.yaw}deg)`;
        ring.style.transform = `rotateY(${angle}deg)`;
      } else {
        camera.style.transform = `translate3d(0, 0, ${-R}px) rotateX(${s.tilt + state.pitch}deg) rotateY(${state.yaw}deg)`;
        ring.style.transform = `rotateY(${angle}deg)`;
      }

      const cullCompact = compactModeRef.current && !state.intro;

      for (let index = 0; index < s.count; index++) {
        const card = cardRefs.current[index];
        if (!card) continue;
        const base = index * s.step;
        const world = wrap(base + angle);

        const isHidden = s.layout.inward
          ? Math.abs(world) > 86
          : cullCompact && Math.abs(world) > 96;

        if (lastVisRef.current[index] !== !isHidden) {
          lastVisRef.current[index] = !isHidden;
          card.style.visibility = isHidden ? 'hidden' : '';
        }
        if (isHidden) continue;

        const mod = introCard(elapsed, base);
        const r = R * mod.radius;

        let transform = '';
        if (s.axis === 'x') {
          transform = `rotateX(${-base}deg) translateZ(${r}px)`;
        } else if (s.layout.inward) {
          transform = `rotateY(${base}deg) translateZ(${-r}px)`;
        } else {
          transform = `rotateY(${base}deg) translateZ(${r}px)`;
          if (s.layout.billboard) transform += ` rotateY(${-(base + angle)}deg)`;
        }

        if (mod.lift) {
          transform +=
            s.axis === 'x' ? ` translateX(${mod.lift}px)` : ` translateY(${mod.lift}px)`;
        }
        card.style.transform = transform;

        const facing = Math.cos(world * TO_RAD);
        const backGroup = backGroupRefs.current[index];
        if (backGroup) {
          const backHidden = facing > 0.08;
          if (lastBackVisRef.current[index] !== !backHidden) {
            lastBackVisRef.current[index] = !backHidden;
            backGroup.style.visibility = backHidden ? 'hidden' : '';
          }
        }

        const fade = s.depthFade * Math.pow((1 - facing) / 2, 1.25);
        const prevFade = lastFadeRef.current[index] ?? -1;
        if (Math.abs(fade - prevFade) >= 0.01) {
          lastFadeRef.current[index] = fade;
          const fadeStr = fade.toFixed(3);
          const shades = shadeRefs.current[index];
          if (shades) {
            for (let k = 0; k < shades.length; k++) {
              const shadeEl = shades[k];
              if (shadeEl) shadeEl.style.opacity = fadeStr;
            }
          }
        }
      }

      const index = ((Math.round(-state.angle / s.step) % s.count) + s.count) % s.count || 0;
      if (index !== activeRef.current) {
        const prevEl = cardRefs.current[activeRef.current];
        if (prevEl) prevEl.removeAttribute('data-active');
        const nextEl = cardRefs.current[index];
        if (nextEl) nextEl.setAttribute('data-active', '');
        activeRef.current = index;
      }

      // Sync React parent only when settled or at gentle pace so 120Hz flicks stay 100% stutter-free
      if (reportedActiveRef.current !== activeRef.current) {
        const fastMotion = state.drag || Math.abs(state.velocity) > 190;
        const canNotifyNow = !busy || (!fastMotion && now - lastReportTimeRef.current >= 90);
        if (canNotifyNow) {
          reportedActiveRef.current = activeRef.current;
          lastReportTimeRef.current = now;
          setActive(activeRef.current);
          onChangeRef.current?.(activeRef.current);
        }
      }
    };

    const frame = (now: number) => {
      raf = 0;
      const s = settingsRef.current;
      const dt = state.last ? Math.min((now - state.last) / 1000, 0.05) : 1 / 120;
      state.last = now;
      const busy = advance(s, dt, now);
      render(s, now, busy);
      if (busy && visible && !document.hidden) raf = requestAnimationFrame(frame);
      else state.last = 0;
    };

    const wake = () => {
      if (!raf && visible && !document.hidden) raf = requestAnimationFrame(frame);
    };
    wakeRef.current = wake;

    const onVisibility = () => {
      if (document.hidden) {
        cancelAnimationFrame(raf);
        raf = 0;
        state.last = 0;
      } else {
        wake();
      }
    };

    const resize = new ResizeObserver(() => {
      measure();
      wake();
    });
    resize.observe(root);

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) wake();
      else {
        cancelAnimationFrame(raf);
        raf = 0;
        state.last = 0;
      }
    });
    io.observe(root);

    const onWheel = (event: WheelEvent) => {
      const s = settingsRef.current;
      if (!s.draggable) return;
      const delta =
        s.axis === 'x'
          ? event.deltaY
          : Math.abs(event.deltaX) > Math.abs(event.deltaY)
            ? event.deltaX
            : 0;
      if (!delta) return;
      event.preventDefault();
      const perPixel = 180 / (Math.PI * s.radius * Math.max(state.fit, 0.2));
      state.target = null;
      state.angle -= delta * perPixel * (s.layout.inward ? -1 : 1);
      state.velocity = -delta * perPixel * (s.layout.inward ? -1 : 1) * 28;
      state.holdUntil = performance.now() + 1800;
      window.clearTimeout(state.wheelTimer);
      state.wheelTimer = window.setTimeout(() => {
        if (settingsRef.current.snap) state.target = nearest(state.angle + state.velocity * 0.12);
        wake();
      }, 140);
      wake();
    };

    root.addEventListener('wheel', onWheel, { passive: false });
    document.addEventListener('visibilitychange', onVisibility);
    measure();
    render(settingsRef.current, performance.now(), true);
    wake();

    return () => {
      cancelAnimationFrame(raf);
      resize.disconnect();
      io.disconnect();
      window.clearTimeout(state.wheelTimer);
      root.removeEventListener('wheel', onWheel);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useLayoutEffect(() => {
    measureRef.current();
    wakeRef.current();
  }, [radius, cardW, cardH, tiltValue, perspective, shape, captions, count, tileTotal]);

  const focusIndex = useCallback((index: number) => {
    const state = stateRef.current;
    const s = settingsRef.current;
    let target = -index * s.step;
    target += 360 * Math.round((state.angle - target) / 360);
    state.target = target;
    state.holdUntil = performance.now() + 2600;
    wakeRef.current();
  }, []);

  const stepBy = useCallback((delta: number) => {
    const state = stateRef.current;
    const s = settingsRef.current;
    const base = state.target ?? Math.round(state.angle / s.step) * s.step;
    state.target = base - delta * s.step * (s.layout.inward ? -1 : 1);
    state.holdUntil = performance.now() + 2600;
    wakeRef.current();
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      focusIndex,
      stepBy,
    }),
    [focusIndex, stepBy]
  );

  const updatePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const root = rootRef.current;
    if (!root) return;
    const rect = root.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const pointer = stateRef.current.pointer;
    pointer.x = clamp(((event.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
    pointer.y = clamp(((event.clientY - rect.top) / rect.height) * 2 - 1, -1, 1);
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = stateRef.current;
    state.suppressClick = false;
    if (!draggable || event.button !== 0) return;
    state.press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      origin: 0,
      angle: state.angle,
      moved: false,
      samples: [{ time: performance.now(), angle: state.angle }],
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = stateRef.current;
    if (event.pointerType === 'mouse') {
      state.pointer.inside = true;
      updatePointer(event);
    }
    const press = state.press;
    if (!press || press.id !== event.pointerId) {
      wakeRef.current();
      return;
    }
    const s = settingsRef.current;
    const delta = s.axis === 'x' ? event.clientY - press.y : event.clientX - press.x;
    const cross = s.axis === 'x' ? event.clientX - press.x : event.clientY - press.y;

    if (!press.moved) {
      if (Math.abs(delta) < DRAG_THRESHOLD) return;
      if (Math.abs(cross) > Math.abs(delta) * 1.2 && event.pointerType !== 'mouse') {
        state.press = null;
        return;
      }
      press.moved = true;
      press.origin = delta;
      state.drag = true;
      state.target = null;
      state.velocity = 0;
      rootRef.current?.setAttribute('data-dragging', '');
      try {
        rootRef.current?.setPointerCapture(event.pointerId);
      } catch {}
    }

    const perPixel = 180 / (Math.PI * s.radius * Math.max(state.fit, 0.2));
    state.angle = press.angle + (delta - press.origin) * perPixel * (s.layout.inward ? -1 : 1);
    const now = performance.now();
    press.samples.push({ time: now, angle: state.angle });
    while (press.samples.length > 2 && now - press.samples[0].time > 110) press.samples.shift();
    wakeRef.current();
  };

  const releasePointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = stateRef.current;
    const press = state.press;
    if (!press || press.id !== event.pointerId) return;
    state.press = null;
    if (!press.moved) return;

    state.drag = false;
    rootRef.current?.removeAttribute('data-dragging');
    state.suppressClick = true;

    const s = settingsRef.current;
    const first = press.samples[0];
    const last = press.samples[press.samples.length - 1];
    const now = performance.now();
    const span = (last.time - first.time) / 1000;
    const isStaleStop = now - last.time > 90;
    const velocity =
      !isStaleStop && span > 0.008 ? clamp((last.angle - first.angle) / span, -1400, 1400) : 0;
    state.velocity = velocity;
    if (Math.abs(velocity) > 60) state.dir = Math.sign(velocity);

    const coasting =
      s.autoplay === 'drift' && !(s.pauseOnHover && state.hover && event.pointerType === 'mouse');
    if (s.snap && !coasting) {
      const tau = 0.18 + s.momentum * 1.5;
      state.target = Math.round((state.angle + velocity * tau * 0.55) / s.step) * s.step;
    }
    wakeRef.current();
  };

  const handlePointerEnter = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse') return;
    stateRef.current.hover = true;
    wakeRef.current();
  };

  const handlePointerLeave = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = stateRef.current;
    if (event.pointerType === 'mouse') {
      state.hover = false;
      state.pointer.inside = false;
    }
    wakeRef.current();
  };

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const state = stateRef.current;
    if (state.suppressClick) {
      state.suppressClick = false;
      return;
    }
    const target = event.target as HTMLElement | null;
    const card = target?.closest?.('[data-cc-index]');
    if (!card) return;
    const index = Number(card.getAttribute('data-cc-index'));
    if (Number.isNaN(index) || !list[index]) return;
    const wasActive = index === activeRef.current;
    if (focusOnClick && !wasActive) focusIndex(index);
    onItemClick?.(list[index], index, wasActive);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const forward = axis === 'x' ? 'ArrowDown' : 'ArrowRight';
    const backward = axis === 'x' ? 'ArrowUp' : 'ArrowLeft';
    if (event.key === forward) stepBy(1);
    else if (event.key === backward) stepBy(-1);
    else if (event.key === 'Home') focusIndex(0);
    else if (event.key === 'End') focusIndex(count - 1);
    else if (event.key === 'Enter' || event.key === ' ') {
      const currentItem = list[activeRef.current];
      if (currentItem) onItemClick?.(currentItem, activeRef.current, true);
    } else return;
    event.preventDefault();
  };

  const current = list[active] || list[0];
  const label = current ? current.title || `Card ${active + 1}` : '';

  const renderTile = (
    item: T,
    tile: (typeof tiles)[number],
    back: boolean,
    index: number,
    isActive: boolean
  ) => {
    const strip = back ? tile.total - 1 - tile.index : tile.index;
    const first = strip === 0;
    const last = strip === tile.total - 1;
    const r = 'var(--cc-radius)';
    const frameRadius =
      axis === 'x'
        ? `${first ? r : 0} ${first ? r : 0} ${last ? r : 0} ${last ? r : 0}`
        : `${first ? r : 0} ${last ? r : 0} ${last ? r : 0} ${first ? r : 0}`;
    const offset = back ? along - tile.end : tile.start;
    const size = tile.size;
    const box: React.CSSProperties =
      axis === 'x'
        ? { left: -cardW / 2, top: -size / 2, width: cardW, height: size }
        : { left: -size / 2, top: -cardH / 2, width: size, height: cardH };
    const surfaceStyle: React.CSSProperties =
      axis === 'x'
        ? { left: 0, top: -offset, width: cardW, height: cardH }
        : { left: -offset, top: 0, width: cardW, height: cardH };
    const flip = axis === 'x' ? ' rotateX(180deg)' : ' rotateY(180deg)';

    return (
      <div
        key={`${back ? 'b' : 'f'}${tile.index}`}
        className="circular-carousel__tile"
        style={{ ...box, transform: tile.move + (back ? flip : '') }}
        aria-hidden="true"
      >
        <div
          className="circular-carousel__frame"
          style={{ height: axis === 'x' ? size : cardH, borderRadius: frameRadius }}
        >
          <div className="circular-carousel__surface" style={surfaceStyle}>
            {back ? (
              renderCardBack ? (
                renderCardBack(item, index)
              ) : (
                <div className="w-full h-full bg-theme-panel border border-theme-subtle flex flex-col items-center justify-center gap-2">
                  <span className="font-serif text-4xl text-theme-accent/35">漢</span>
                  <span className="font-mono text-[11px] tabular-nums text-theme-muted/50">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                </div>
              )
            ) : (
              renderCard(item, index, isActive)
            )}
          </div>
          {back && <div className="circular-carousel__inner" />}
          <div
            ref={(el) => {
              if (!shadeRefs.current[index]) shadeRefs.current[index] = [];
              const slot = back ? tileTotal + tile.index : tile.index;
              shadeRefs.current[index][slot] = el;
            }}
            className="circular-carousel__shade"
          />
        </div>
      </div>
    );
  };

  const showBackfaces = layout.backfaces && !compactViewport;

  return (
    <div
      ref={rootRef}
      className={`circular-carousel ${className}`.trim()}
      style={{
        ...style,
        ['--cc-fade' as string]: fadeColor,
        ['--cc-radius' as string]: `${Math.max(0, cornerRadius)}px`,
        ['--cc-inner' as string]: (1 - clamp(innerShade, 0, 1)).toFixed(3),
      }}
      role="region"
      aria-roledescription="carousel"
      aria-label="Vòng xoay 3D Kanji"
      tabIndex={0}
      data-axis={axis}
      data-shape={shape}
      data-draggable={draggable ? '' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={releasePointer}
      onPointerCancel={releasePointer}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      <div className="circular-carousel__view">
        <div className="circular-carousel__edge circular-carousel__edge--left" aria-hidden="true" />
        <div className="circular-carousel__edge circular-carousel__edge--right" aria-hidden="true" />
        <div ref={stageRef} className="circular-carousel__stage">
          <div ref={cameraRef} className="circular-carousel__camera">
            <div ref={ringRef} className="circular-carousel__ring">
              {list.map((item, index) => {
                const isActive = index === activeRef.current;
                return (
                  <div
                    key={item.id}
                    ref={(element) => {
                      cardRefs.current[index] = element;
                    }}
                    className="circular-carousel__card"
                    data-cc-index={index}
                    data-active={isActive ? '' : undefined}
                    role="group"
                    aria-roledescription="slide"
                    aria-label={`${item.title || `Kanji ${index + 1}`}, ${index + 1} / ${list.length}`}
                  >
                    {tiles.map((tile) => renderTile(item, tile, false, index, isActive))}
                    {showBackfaces && (
                      <div
                        ref={(element) => {
                          backGroupRefs.current[index] = element;
                        }}
                        className="circular-carousel__back-group"
                      >
                        {tiles.map((tile) => renderTile(item, tile, true, index, isActive))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {captions && current && (
        <div className="circular-carousel__caption" aria-hidden="true">
          <span key={active} className="circular-carousel__title">
            {current.title}
            {current.subtitle && (
              <span className="circular-carousel__subtitle">{current.subtitle}</span>
            )}
          </span>
          <span className="circular-carousel__count">
            <Digits value={active + 1} />
            <span className="circular-carousel__slash">/</span>
            <span>{String(list.length).padStart(2, '0')}</span>
          </span>
        </div>
      )}

      <div className="circular-carousel__live" aria-live="polite" aria-atomic="true">
        {`${label}, ${active + 1} / ${list.length}`}
      </div>
    </div>
  );
}

const CircularCarousel = memo(forwardRef(CircularCarouselInner)) as <
  T extends CircularCarouselItem,
>(
  props: CircularCarouselProps<T> & { ref?: React.Ref<CircularCarouselHandle> }
) => React.ReactElement | null;

export default CircularCarousel;
