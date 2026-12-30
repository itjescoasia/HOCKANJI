import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  motion,
  useMotionValue,
  useTransform,
  useReducedMotion,
  PanInfo,
} from 'motion/react';
import {
  ChevronLeft,
  ChevronRight,
  Shuffle,
  Play,
  Pause,
  Volume2,
  Eye,
  Copy,
  Check,
  Edit2,
  Trash2,
  Brain,
  Flame,
  ArrowUpRight,
} from 'lucide-react';
import { KanjiCard } from '../types';
import { renderExampleHighlight, HighlightProvider, HighlightVietnamese } from '../utils/highlight';
import { getVerbTransitivity, getBaseWordType, getTransitivityBadgeLabel } from '../utils/verbTransitivity';

interface CardShuffleDeckProps {
  cards: KanjiCard[];
  allDeck: KanjiCard[];
  activeIndex: number;
  onChangeIndex: (index: number) => void;
  onShuffleOrder: () => void;
  isShuffled: boolean;
  onResetOrder: () => void;
  onViewCard: (card: KanjiCard) => void;
  onEditCard?: (card: KanjiCard) => void;
  onDeleteCard?: (card: KanjiCard) => void;
  onPlayAudio: (e: React.MouseEvent, text: string | undefined | null, audioUrl?: string | null) => void;
  activeAudioText: string | null;
  onCopyWord: (e: React.MouseEvent, text: string, key: string) => void;
  copiedKey: string | null;
  onStartSentenceReview?: (mode: 'JA_TO_VI' | 'VI_TO_JA', targetDeck?: any[] | null, forceAll?: boolean, isRandom?: boolean) => void;
  isAdmin: boolean;
  isModalOpen: boolean;
}

interface DepartingCardItem {
  uid: number;
  card: KanjiCard;
  displayIndex: number;
  phase: 'fling' | 'tuck';
  startX: number;
  startY: number;
  startRotate: number;
  startScale: number;
}

const VISIBLE_DEPTH = 3;

// iOS-style critically-damped springs (swift response, zero robotic bounce)
const IOS_STACK_SPRING = {
  type: 'spring' as const,
  stiffness: 260,
  damping: 30,
  mass: 0.85,
};

const IOS_FLING_TRANSITION = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 32,
  mass: 0.65,
};

const IOS_TUCK_TRANSITION = {
  type: 'spring' as const,
  stiffness: 230,
  damping: 29,
  mass: 0.92,
};

export default function CardShuffleDeck({
  cards,
  allDeck,
  activeIndex,
  onChangeIndex,
  onShuffleOrder,
  isShuffled,
  onResetOrder,
  onViewCard,
  onEditCard,
  onDeleteCard,
  onPlayAudio,
  activeAudioText,
  onCopyWord,
  copiedKey,
  onStartSentenceReview,
  isAdmin,
  isModalOpen,
}: CardShuffleDeckProps) {
  const prefersReducedMotion = useReducedMotion();
  const [isAutoPlay, setIsAutoPlay] = useState(false);
  const [isHovering, setIsHovering] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 640 : false
  );
  const [departingCards, setDepartingCards] = useState<DepartingCardItem[]>([]);
  const [incomingPrevId, setIncomingPrevId] = useState<string | null>(null);
  const uidCounterRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const stageRef = useRef<HTMLDivElement>(null);

  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const dragRotate = useTransform(dragX, [-220, 0, 220], [-13, 0, 13]);
  const dragScale = useTransform(dragX, [-220, 0, 220], [0.96, 1, 0.96]);

  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 640);
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const total = cards.length;
  const safeIndex = total > 0 ? ((activeIndex % total) + total) % total : 0;

  const spawnDeparting = useCallback(
    (card: KanjiCard, displayIndex: number, startX = 0, startY = 0, startRotate = 0, startScale = 1) => {
      const uid = ++uidCounterRef.current;
      setDepartingCards((prev) => [
        ...prev.slice(-3),
        { uid, card, displayIndex, phase: 'fling', startX, startY, startRotate, startScale },
      ]);

      const tuckTimer = window.setTimeout(() => {
        setDepartingCards((prev) =>
          prev.map((item) => (item.uid === uid ? { ...item, phase: 'tuck' } : item))
        );
      }, 175);

      const cleanupTimer = window.setTimeout(() => {
        setDepartingCards((prev) => prev.filter((item) => item.uid !== uid));
      }, 620);

      timersRef.current.push(tuckTimer, cleanupTimer);
    },
    []
  );

  const goNext = useCallback(
    (fromDrag = false) => {
      if (total <= 1) return;
      const current = cards[safeIndex];
      const startX = fromDrag ? dragX.get() : 0;
      const startY = fromDrag ? dragY.get() : 0;
      const startRotate = fromDrag ? dragRotate.get() : 0;
      const startScale = fromDrag ? dragScale.get() : 1;

      if (current && !prefersReducedMotion) {
        spawnDeparting(current, safeIndex, startX, startY, startRotate, startScale);
      }
      setIncomingPrevId(null);
      dragX.set(0);
      dragY.set(0);
      onChangeIndex((safeIndex + 1) % total);
    },
    [total, cards, safeIndex, prefersReducedMotion, spawnDeparting, dragX, dragY, dragRotate, dragScale, onChangeIndex]
  );

  const goPrev = useCallback(() => {
    if (total <= 1) return;
    const prevIdx = (safeIndex - 1 + total) % total;
    const incoming = cards[prevIdx];
    if (incoming && !prefersReducedMotion) {
      setIncomingPrevId(`${incoming.id}-${Date.now()}`);
    }
    dragX.set(0);
    dragY.set(0);
    onChangeIndex(prevIdx);
  }, [total, cards, safeIndex, prefersReducedMotion, dragX, dragY, onChangeIndex]);

  // Clear transient flight states if filtered deck size changes
  useEffect(() => {
    setDepartingCards([]);
    setIncomingPrevId(null);
  }, [cards.length]);

  // Auto-play with pause on hover / drag / modal open
  useEffect(() => {
    if (!isAutoPlay || isHovering || isDragging || isModalOpen || total <= 1) return;
    const timer = window.setInterval(() => {
      goNext(false);
    }, 3600);
    return () => window.clearInterval(timer);
  }, [isAutoPlay, isHovering, isDragging, isModalOpen, total, goNext]);

  // Keyboard navigation (ArrowLeft / ArrowRight / Space audio)
  useEffect(() => {
    if (isModalOpen || total === 0) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext(false);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === ' ' && stageRef.current?.contains(document.activeElement)) {
        e.preventDefault();
        const active = cards[safeIndex];
        if (active) {
          onPlayAudio({ stopPropagation: () => {} } as React.MouseEvent, active.kanji || active.reading, active.audioUrl);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModalOpen, total, goNext, goPrev, cards, safeIndex, onPlayAudio]);

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    setIsDragging(false);
    const { offset, velocity } = info;
    if (offset.x < -68 || velocity.x < -340 || offset.y > 88) {
      goNext(true);
    } else if (offset.x > 68 || velocity.x > 340) {
      goPrev();
    }
  };

  if (total === 0) return null;

  const stackCount = Math.min(VISIBLE_DEPTH, total);
  const stackSlots = Array.from({ length: stackCount }, (_, depth) => {
    const idx = (safeIndex + depth) % total;
    return {
      depth,
      idx,
      card: cards[idx],
    };
  });

  // Render back-to-front while keeping explicit zIndex
  const renderSlots = [...stackSlots].reverse();

  const renderCardMetaLine = (card: KanjiCard, displayIndex: number) => {
    const baseType = getBaseWordType(card.wordType);
    const transitivity = getVerbTransitivity(card.kanji, card.reading, card.meaning, card.wordType);
    const transLabel = transitivity ? getTransitivityBadgeLabel(transitivity) : null;
    const parts: string[] = [];
    if (baseType) parts.push(baseType);
    if (transLabel) parts.push(transLabel);
    if (card.sinoVietnamese) parts.push(`Hán Việt: ${card.sinoVietnamese.toUpperCase()}`);

    return (
      <div className="flex items-center justify-between gap-2 text-xs text-theme-muted border-b border-theme-subtle/70 pb-3">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <span className="font-mono tabular-nums font-semibold text-theme-accent shrink-0">
            {String(displayIndex + 1).padStart(2, '0')} / {String(total).padStart(2, '0')}
          </span>
          {parts.length > 0 && (
            <>
              <span aria-hidden="true" className="opacity-40">·</span>
              <span className="truncate">{parts.join(' · ')}</span>
            </>
          )}
        </div>
        {card.isForgotten && (
          <span className="inline-flex items-center gap-1 text-rose-500 font-semibold shrink-0">
            <Flame className="w-3.5 h-3.5 fill-rose-500/25" />
            <span>Hay quên</span>
          </span>
        )}
      </div>
    );
  };

  const renderCardContent = (card: KanjiCard, displayIndex: number, isFront: boolean) => {
    const firstExample = card.examples && card.examples.length > 0 ? card.examples[0] : null;
    const exampleText = firstExample?.sentence || card.example || '';
    const exampleTranslation = firstExample?.translation || card.exampleTranslation || '';
    const exampleAudio = firstExample?.audioUrl ?? card.audioUrl;
    const isPlayingThis = activeAudioText === (card.kanji || card.reading)?.trim();

    return (
      <div className="flex flex-col h-full justify-between gap-4 p-6 sm:p-8 select-none">
        {renderCardMetaLine(card, displayIndex)}

        {/* Primary Word Display (Scrollable if exceptionally long) */}
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-0.5 flex flex-col justify-center gap-3.5">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <h3 className="text-4xl sm:text-5xl font-serif font-bold text-theme-primary tracking-tight leading-tight break-words">
                {card.kanji || card.reading}
              </h3>
              <div className="mt-1.5 flex items-baseline gap-2.5 flex-wrap">
                {card.reading && (
                  <span className="text-base sm:text-lg font-medium text-theme-japanese">
                    {card.reading}
                  </span>
                )}
                {card.romaji && (
                  <span className="text-xs sm:text-sm font-mono text-theme-muted">
                    [{card.romaji}]
                  </span>
                )}
              </div>
            </div>

            {isFront && (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => onPlayAudio(e, card.kanji || card.reading, card.audioUrl)}
                className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 transition-transform duration-150 active:scale-95 cursor-pointer border ${
                  isPlayingThis
                    ? 'bg-theme-accent text-theme-inverted border-theme-accent scale-105'
                    : card.audioUrl
                      ? 'bg-theme-accent/12 text-theme-accent border-theme-accent/35 hover:bg-theme-accent hover:text-theme-inverted'
                      : 'bg-theme-base-alt text-theme-muted border-theme-subtle hover:text-theme-accent hover:border-theme-accent/40'
                }`}
                title={card.audioUrl ? 'Nghe phát âm MP3 (Space)' : 'Chưa có file MP3'}
                aria-label="Nghe phát âm"
              >
                <Volume2 className="w-5 h-5" />
              </button>
            )}
          </div>

          <p className="text-base sm:text-lg font-semibold text-theme-primary leading-snug">
            {card.meaning}
          </p>

          {/* Featured Example Sentence */}
          {exampleText && (
            <div
              onPointerDown={(e) => e.stopPropagation()}
              className="mt-1 pt-3.5 border-t border-theme-subtle/70 flex flex-col gap-1.5"
            >
              <HighlightProvider onEditCard={isAdmin ? onEditCard : undefined}>
                <div className="flex items-start justify-between gap-2 text-sm sm:text-[15px] text-theme-primary/90 leading-relaxed">
                  <div className="min-w-0 flex-1 select-text">
                    {renderExampleHighlight(exampleText, card.kanji || card.reading, allDeck, card)}
                  </div>
                  {isFront && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => onPlayAudio(e, exampleText, exampleAudio)}
                        className={`p-1.5 rounded-lg transition-transform duration-150 active:scale-90 cursor-pointer ${
                          exampleAudio
                            ? 'text-theme-accent hover:bg-theme-accent/15'
                            : 'text-theme-muted hover:text-theme-accent hover:bg-theme-hover'
                        }`}
                        title="Nghe câu ví dụ"
                        aria-label="Nghe câu ví dụ"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => onCopyWord(e, exampleText, `deck-ex-${card.id}`)}
                        className="p-1.5 rounded-lg text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-transform duration-150 active:scale-90 cursor-pointer"
                        title="Sao chép câu ví dụ"
                        aria-label="Sao chép câu ví dụ"
                      >
                        {copiedKey === `deck-ex-${card.id}` ? (
                          <Check className="w-3.5 h-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
                {exampleTranslation && (
                  <p className="text-xs sm:text-sm text-theme-accent/90 leading-snug">
                    <HighlightVietnamese text={exampleTranslation} />
                  </p>
                )}
              </HighlightProvider>
              {card.examples && card.examples.length > 1 && (
                <span className="text-[11px] font-mono tabular-nums text-theme-muted">
                  +{card.examples.length - 1} câu ví dụ khác trong chi tiết
                </span>
              )}
            </div>
          )}
        </div>

        {/* Footer Actions */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="pt-3 border-t border-theme-subtle/70 flex items-center justify-between gap-2 flex-wrap shrink-0"
        >
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onViewCard(card);
              }}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover text-xs font-semibold inline-flex items-center gap-1.5 transition-transform duration-150 active:scale-[0.97] cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Xem chi tiết</span>
              <ArrowUpRight className="w-3.5 h-3.5 opacity-80" />
            </button>

            {onStartSentenceReview && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onStartSentenceReview('VI_TO_JA', [card], true, true);
                }}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-theme-base-alt hover:bg-theme-hover border border-theme-subtle text-theme-primary text-xs font-medium inline-flex items-center gap-1.5 transition-transform duration-150 active:scale-[0.97] cursor-pointer"
                title="Luyện dịch câu này"
              >
                <Brain className="w-3.5 h-3.5 text-theme-accent" />
                <span className="hidden sm:inline">Luyện dịch</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={(e) => onCopyWord(e, card.kanji || card.reading, `deck-word-${card.id}`)}
              className="min-w-[36px] min-h-[36px] p-2 rounded-lg text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-transform duration-150 active:scale-90 cursor-pointer inline-flex items-center justify-center"
              title="Sao chép từ"
              aria-label="Sao chép từ"
            >
              {copiedKey === `deck-word-${card.id}` ? (
                <Check className="w-4 h-4 text-emerald-500" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
            </button>

            {isAdmin && onEditCard && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditCard(card);
                }}
                className="min-w-[36px] min-h-[36px] p-2 rounded-lg text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-transform duration-150 active:scale-90 cursor-pointer inline-flex items-center justify-center"
                title="Chỉnh sửa từ"
                aria-label="Chỉnh sửa từ"
              >
                <Edit2 className="w-4 h-4" />
              </button>
            )}

            {isAdmin && onDeleteCard && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteCard(card);
                }}
                className="min-w-[36px] min-h-[36px] p-2 rounded-lg text-theme-muted hover:text-red-500 hover:bg-red-500/10 transition-transform duration-150 active:scale-90 cursor-pointer inline-flex items-center justify-center"
                title="Xóa thẻ"
                aria-label="Xóa thẻ"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    );
  };

  const fanStepX = isNarrow ? 9 : 15;
  const fanStepY = isNarrow ? 4 : 5;
  const fanStepRotate = isNarrow ? 2.2 : 3.0;
  const flingX = isNarrow ? -135 : -215;

  return (
    <div
      ref={stageRef}
      tabIndex={0}
      onMouseEnter={() => setIsHovering(true)}
      onMouseLeave={() => setIsHovering(false)}
      className="flex flex-col items-center w-full focus:outline-none"
    >
      {/* Fanned Card Shuffle Deck Stage */}
      <div className="relative w-full max-w-[540px] mx-auto pt-2 pb-8 sm:pb-10 px-2 sm:px-5 overflow-visible">
        <div
          className="relative w-full h-[390px] sm:h-[430px]"
          style={{ perspective: 1400 }}
        >
          {/* Departing Cards: Two-stage continuous iOS spring (fling out -> tuck behind) */}
          {departingCards.map((item, idx) => {
            const rearDepth = Math.min(VISIBLE_DEPTH - 1, Math.max(1, total - 1));
            const rearX = rearDepth * fanStepX;
            const rearY = rearDepth * fanStepY;
            const rearRotate = rearDepth * fanStepRotate;
            const rearScale = 1 - rearDepth * 0.042;
            const isTucking = item.phase === 'tuck';

            return (
              <motion.div
                key={`depart-${item.uid}`}
                aria-hidden="true"
                initial={{
                  x: item.startX,
                  y: item.startY,
                  rotate: item.startRotate,
                  scale: item.startScale,
                  opacity: 1,
                }}
                animate={
                  isTucking
                    ? {
                        x: rearX,
                        y: rearY,
                        rotate: rearRotate,
                        scale: rearScale,
                        opacity: total > VISIBLE_DEPTH ? 0 : 0.52,
                      }
                    : {
                        x: flingX,
                        y: 44,
                        rotate: -15,
                        scale: 0.94,
                        opacity: 0.98,
                      }
                }
                transition={isTucking ? IOS_TUCK_TRANSITION : IOS_FLING_TRANSITION}
                className="pointer-events-none absolute inset-0 rounded-3xl bg-theme-panel border border-theme-subtle/80 shadow-md overflow-hidden"
                style={{
                  zIndex: isTucking ? 4 : 60 + idx,
                  transformOrigin: 'center bottom',
                  willChange: 'transform, opacity',
                }}
              >
                {renderCardContent(item.card, item.displayIndex, false)}
              </motion.div>
            );
          })}

          {/* Active Fanned Stack (Outer handles silky spring stack transitions; Inner handles live gesture drag) */}
          {renderSlots.map(({ card, depth, idx }) => {
            const isFront = depth === 0;
            const targetX = depth * fanStepX;
            const targetY = depth * fanStepY;
            const targetRotate = depth * fanStepRotate;
            const targetScale = 1 - depth * 0.042;
            const isBeingFlungBehind = !isFront && departingCards.some((item) => item.card.id === card.id);
            const targetOpacity = isBeingFlungBehind ? 0 : Math.max(0.46, 1 - depth * 0.135);
            const isIncomingPrev = isFront && incomingPrevId?.startsWith(`${card.id}-`);

            return (
              <motion.div
                key={card.id}
                style={{
                  zIndex: isFront ? 50 : 40 - depth * 8,
                  transformOrigin: 'center bottom',
                  willChange: 'transform, opacity',
                }}
                initial={
                  isIncomingPrev && !prefersReducedMotion
                    ? {
                        x: flingX * 0.78,
                        y: 34,
                        rotate: -12,
                        scale: 0.94,
                        opacity: 0.85,
                      }
                    : false
                }
                animate={{
                  x: targetX,
                  y: targetY,
                  rotate: targetRotate,
                  scale: targetScale,
                  opacity: targetOpacity,
                }}
                transition={IOS_STACK_SPRING}
                onClick={() => {
                  if (!isFront && total > 1) {
                    onChangeIndex(idx);
                  }
                }}
                className="absolute inset-0"
              >
                <motion.div
                  style={
                    isFront && !prefersReducedMotion
                      ? {
                          x: dragX,
                          y: dragY,
                          rotate: dragRotate,
                          scale: dragScale,
                          transformOrigin: 'center bottom',
                          willChange: 'transform',
                        }
                      : undefined
                  }
                  drag={isFront && total > 1 && !prefersReducedMotion}
                  dragConstraints={{ left: 0, right: 0, top: 0, bottom: 0 }}
                  dragElastic={0.38}
                  dragTransition={{ bounceStiffness: 340, bounceDamping: 28 }}
                  onDragStart={() => setIsDragging(true)}
                  onDragEnd={handleDragEnd}
                  whileDrag={{ cursor: 'grabbing' }}
                  className={`w-full h-full rounded-3xl bg-theme-panel border overflow-hidden transition-colors duration-200 ${
                    isFront
                      ? 'border-theme-subtle shadow-[0_14px_34px_-16px_rgba(0,0,0,0.14)] dark:shadow-[0_18px_40px_-16px_rgba(0,0,0,0.48)] cursor-grab active:cursor-grabbing'
                      : 'border-theme-subtle/70 shadow-xs cursor-pointer hover:border-theme-accent/40'
                  }`}
                >
                  {renderCardContent(card, idx, isFront)}
                </motion.div>
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Deck Controls & Scrubber Bar */}
      <div className="w-full max-w-[540px] flex flex-col gap-3 px-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={goPrev}
              disabled={total <= 1}
              className="min-h-[42px] px-4 py-2 rounded-full bg-theme-panel hover:bg-theme-hover border border-theme-subtle text-theme-primary disabled:opacity-40 text-xs font-semibold inline-flex items-center gap-1 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 active:scale-[0.96] cursor-pointer whitespace-nowrap shrink-0"
              title="Thẻ trước (Phím mũi tên trái)"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Trước</span>
            </button>

            <button
              type="button"
              onClick={() => goNext(false)}
              disabled={total <= 1}
              className="min-h-[42px] px-5 py-2 rounded-full bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted disabled:opacity-40 text-xs font-semibold inline-flex items-center gap-1 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 active:scale-[0.96] cursor-pointer whitespace-nowrap shrink-0 shadow-xs"
              title="Xào sang thẻ kế tiếp (Phím mũi tên phải hoặc kéo thẻ)"
            >
              <span>Tiếp</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={isShuffled ? onResetOrder : onShuffleOrder}
              disabled={total <= 1}
              className={`min-h-[40px] px-3.5 py-2 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 active:scale-[0.96] cursor-pointer whitespace-nowrap shrink-0 ${
                isShuffled
                  ? 'bg-theme-accent/12 text-theme-accent border-theme-accent/35 font-semibold'
                  : 'bg-transparent hover:bg-theme-hover text-theme-muted hover:text-theme-primary border-transparent hover:border-theme-subtle'
              }`}
              title={isShuffled ? 'Khôi phục thứ tự gốc' : 'Xào ngẫu nhiên toàn bộ thẻ đang lọc'}
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span>{isShuffled ? 'Đã xào' : 'Xào bộ'}</span>
            </button>

            <button
              type="button"
              onClick={() => setIsAutoPlay((prev) => !prev)}
              disabled={total <= 1}
              className={`min-h-[40px] px-3.5 py-2 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 active:scale-[0.96] cursor-pointer whitespace-nowrap shrink-0 ${
                isAutoPlay
                  ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                  : 'bg-transparent hover:bg-theme-hover text-theme-muted hover:text-theme-primary border-transparent hover:border-theme-subtle'
              }`}
              title={isAutoPlay ? 'Tạm dừng lật tự động (tự dừng khi rê chuột)' : 'Tự động lật chuyển thẻ'}
            >
              {isAutoPlay ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isAutoPlay ? 'Đang chạy' : 'Tự chạy'}</span>
            </button>
          </div>
        </div>

        {/* Hairline progress bar + subtle gesture hint */}
        <div className="space-y-1.5 px-1">
          <div className="w-full h-1 bg-theme-subtle/70 rounded-full overflow-hidden">
            <div
              className="h-full bg-theme-accent/80 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300"
              style={{ width: `${total > 0 ? Math.round(((safeIndex + 1) / total) * 100) : 0}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-3 text-[11px] text-theme-muted">
            <span>Vuốt thẻ hoặc dùng phím ← →</span>
            <span className="font-mono tabular-nums">
              {safeIndex + 1} / {total}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
