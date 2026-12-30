import React, { useMemo, useRef, useState, useEffect, useCallback } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Volume2,
  Eye,
  EyeOff,
  Shuffle,
  RotateCcw,
  Check,
  X,
  Search,
  Play,
  Pause,
  ArrowUpRight,
  BookOpen,
  Lightbulb,
  Loader2,
} from 'lucide-react';
import CircularCarousel, { CircularCarouselHandle } from './CircularCarousel';
import { KanjiCard, ReviewGrade } from '../types';
import { playAudioUrl, playTTS, getApiEndpoint } from '../utils/playTTS';
import { safeFetchJson } from '../utils/safeFetch';
import { cleanMarkdownForDisplay, getEffectiveCardAudioUrl } from '../utils/stringUtils';
import { renderExampleHighlight } from '../utils/highlight';
import { usePersistentState } from '../hooks/usePersistentState';
import bundledN4Deck from '../data/n4VocabDeck.json';

interface KanjiStudyViewProps {
  deck: KanjiCard[];
  onReview: (id: string, grade: ReviewGrade) => void;
  onRecordReview?: (isCorrect: boolean) => void;
  onOpenInList?: (kanji: string, cardId: string) => void;
}

type KanjiFilterMode = 'all' | 'due' | 'learning' | 'mastered';

interface SingleKanjiEntry {
  id: string;
  char: string;
  sinoVietnamese: string;
  exactCard: KanjiCard | null;
  relatedCards: KanjiCard[];
  isDue: boolean;
  defaultMastered: boolean;
}

interface KanjiExplainData {
  kanji: string;
  sinoVietnamese: string;
  onyomi: string;
  kunyomi: string;
  coreMeaning: string;
  explanation: string;
}

const GROUP_SIZE = 10;
const KANJI_GLOBAL_REGEX = /[\u4e00-\u9faf\u3400-\u4dbf]/g;

const FILTER_OPTIONS: { id: KanjiFilterMode; label: string }[] = [
  { id: 'all', label: 'Tất cả' },
  { id: 'due', label: 'Cần ôn' },
  { id: 'learning', label: 'Chưa thuộc' },
  { id: 'mastered', label: 'Đã thuộc' },
];

function extractKanjiCharsInOrder(text?: string | null): string[] {
  if (!text) return [];
  return text.match(KANJI_GLOBAL_REGEX) || [];
}

function inferSinoForChar(
  ch: string,
  exactCard: KanjiCard | null,
  relatedCards: KanjiCard[]
): string {
  if (exactCard?.sinoVietnamese?.trim()) {
    return exactCard.sinoVietnamese.trim();
  }
  for (const card of relatedCards) {
    const rawSino = card.sinoVietnamese?.trim();
    if (!rawSino) continue;
    const kanjiChars = extractKanjiCharsInOrder(card.kanji);
    const sinoParts = rawSino.split(/[\s·,/|]+/).filter(Boolean);
    if (kanjiChars.length > 0 && kanjiChars.length === sinoParts.length) {
      const idx = kanjiChars.indexOf(ch);
      if (idx >= 0 && sinoParts[idx]) {
        return sinoParts[idx];
      }
    }
  }
  return '';
}

export default function KanjiStudyView({
  deck,
  onReview,
  onRecordReview,
  onOpenInList,
}: KanjiStudyViewProps) {
  const carouselRef = useRef<CircularCarouselHandle>(null);
  const detailScrollRef = useRef<HTMLDivElement>(null);

  const [filterMode, setFilterMode] = useState<KanjiFilterMode>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [groupIndex, setGroupIndex] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [autoRotate, setAutoRotate] = useState(false);
  const [recallMode, setRecallMode] = usePersistentState<boolean>('kanji_recall_mode_v1', false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [shuffleSeed, setShuffleSeed] = useState(0);
  const [playingAudioKey, setPlayingAudioKey] = useState<string | null>(null);
  const [charMasteryMap, setCharMasteryMap] = usePersistentState<
    Record<string, 'mastered' | 'learning'>
  >('kanji_single_char_mastery_v1', {});
  const [explainedCache, setExplainedCache] = usePersistentState<Record<string, KanjiExplainData>>(
    'kanji_single_explain_cache_v1',
    {}
  );
  const [openExplainChars, setOpenExplainChars] = useState<Record<string, boolean>>({});
  const [stageExplainOpen, setStageExplainOpen] = useState(false);
  const [explainingChar, setExplainingChar] = useState<string | null>(null);
  const [explainErrorMap, setExplainErrorMap] = useState<Record<string, string>>({});

  // Build 1-character-per-card Kanji entries from user deck (or fallback N4 deck if empty)
  const { singleKanjiPool, isUsingFallbackN4 } = useMemo(() => {
    const hasDeckKanji = deck.some((c) => extractKanjiCharsInOrder(c.kanji).length > 0);
    const sourceCards: KanjiCard[] = hasDeckKanji
      ? deck
      : (((bundledN4Deck as any).words || []) as any[])
          .filter((w) => extractKanjiCharsInOrder(w.kanji).length > 0)
          .map((w, idx) => ({
            id: w.id || `n4-kanji-${idx}`,
            kanji: w.kanji,
            reading: w.reading || '',
            romaji: w.romaji || '',
            meaning: w.meaning || '',
            wordType: w.wordType || 'Từ vựng N4',
            examples: [],
            interval: 0,
            repetition: 0,
            easeFactor: 2.5,
            nextReviewDate: 0,
            createdAt: idx,
          }));

    const now = Date.now();
    const charMap = new Map<string, KanjiCard[]>();

    for (const card of sourceCards) {
      const uniqueChars = Array.from(new Set(extractKanjiCharsInOrder(card.kanji)));
      for (const ch of uniqueChars) {
        const list = charMap.get(ch);
        if (list) list.push(card);
        else charMap.set(ch, [card]);
      }
    }

    const entries: SingleKanjiEntry[] = [];
    for (const [ch, related] of charMap.entries()) {
      const sortedRelated = [...related].sort((a, b) => {
        const aExact = a.kanji.trim() === ch ? 0 : 1;
        const bExact = b.kanji.trim() === ch ? 0 : 1;
        if (aExact !== bExact) return aExact - bExact;
        return a.kanji.length - b.kanji.length;
      });
      const exactCard = sortedRelated.find((c) => c.kanji.trim() === ch) || null;
      const sinoVietnamese = inferSinoForChar(ch, exactCard, sortedRelated);
      const isDue = exactCard
        ? exactCard.nextReviewDate <= now
        : sortedRelated.some((c) => c.nextReviewDate <= now);
      const defaultMastered = exactCard
        ? exactCard.manualStatus === 'mastered' || exactCard.interval >= 7
        : sortedRelated.every((c) => c.manualStatus === 'mastered' || c.interval >= 7);

      entries.push({
        id: `kanji-char-${ch}`,
        char: ch,
        sinoVietnamese,
        exactCard,
        relatedCards: sortedRelated,
        isDue,
        defaultMastered,
      });
    }

    return { singleKanjiPool: entries, isUsingFallbackN4: !hasDeckKanji };
  }, [deck]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const base = singleKanjiPool.filter((entry) => {
      const savedStatus = charMasteryMap[entry.char];
      const isMastered =
        savedStatus === 'mastered' || (savedStatus !== 'learning' && entry.defaultMastered);

      if (filterMode === 'due' && !entry.isDue) return false;
      if (filterMode === 'learning' && isMastered) return false;
      if (filterMode === 'mastered' && !isMastered) return false;

      if (!q) return true;
      if (entry.char.toLowerCase().includes(q)) return true;
      if (entry.sinoVietnamese.toLowerCase().includes(q)) return true;
      return entry.relatedCards.some(
        (c) =>
          c.kanji.toLowerCase().includes(q) ||
          (c.reading && c.reading.toLowerCase().includes(q)) ||
          (c.romaji && c.romaji.toLowerCase().includes(q)) ||
          (c.meaning && c.meaning.toLowerCase().includes(q))
      );
    });

    if (shuffleSeed === 0) return base;

    const copy = [...base];
    let s = shuffleSeed;
    for (let i = copy.length - 1; i > 0; i--) {
      s = (s * 1664525 + 1013904223) % 4294967296;
      const j = s % (i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }, [singleKanjiPool, filterMode, searchQuery, shuffleSeed, charMasteryMap]);

  const totalGroups = Math.max(1, Math.ceil(filteredEntries.length / GROUP_SIZE));
  const safeGroupIndex = Math.min(groupIndex, totalGroups - 1);

  const ringEntries = useMemo(() => {
    const start = safeGroupIndex * GROUP_SIZE;
    return filteredEntries.slice(start, start + GROUP_SIZE);
  }, [filteredEntries, safeGroupIndex]);

  useEffect(() => {
    setGroupIndex(0);
    setActiveIndex(0);
  }, [filterMode, searchQuery, shuffleSeed]);

  useEffect(() => {
    if (groupIndex !== safeGroupIndex) {
      setGroupIndex(safeGroupIndex);
    }
  }, [groupIndex, safeGroupIndex]);

  const safeActiveIndex = Math.min(activeIndex, Math.max(ringEntries.length - 1, 0));
  const activeEntry = ringEntries[safeActiveIndex] || null;

  useEffect(() => {
    setStageExplainOpen(false);
    if (detailScrollRef.current) {
      detailScrollRef.current.scrollTop = 0;
    }
  }, [activeEntry?.id]);

  const carouselItems = useMemo(
    () =>
      ringEntries.map((entry) => ({
        id: entry.id,
        title: entry.char,
        subtitle: entry.sinoVietnamese,
        entry,
      })),
    [ringEntries]
  );

  const handlePlayAudio = useCallback(
    async (text: string | undefined | null, audioUrl?: string | null, key = 'main') => {
      if (!text?.trim()) return;
      setPlayingAudioKey(key);
      try {
        if (audioUrl) {
          await playAudioUrl(audioUrl, text, true);
        } else {
          await playTTS(text);
        }
      } finally {
        window.setTimeout(() => {
          setPlayingAudioKey((prev) => (prev === key ? null : prev));
        }, 900);
      }
    },
    []
  );

  const isEntryRevealed = useCallback(
    (entryId: string) => !recallMode || Boolean(revealedIds[entryId]),
    [recallMode, revealedIds]
  );

  const toggleRevealEntry = useCallback((entryId: string) => {
    setRevealedIds((prev) => ({ ...prev, [entryId]: !prev[entryId] }));
  }, []);

  const handleToggleRecallMode = useCallback(() => {
    setRecallMode((prev) => {
      const next = !prev;
      setRevealedIds({});
      if (next) {
        setOpenExplainChars({});
        setStageExplainOpen(false);
      }
      return next;
    });
  }, [setRecallMode]);

  const fetchKanjiExplanation = useCallback(async (entry: SingleKanjiEntry) => {
    const ch = entry.char;
    setExplainingChar(ch);
    setExplainErrorMap((prev) => {
      const next = { ...prev };
      delete next[ch];
      return next;
    });
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 25000);
    try {
      const rawRes = await fetch(getApiEndpoint('/api/explain-kanji'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kanji: ch,
          relatedWords: entry.relatedCards.slice(0, 6).map((c) => ({
            kanji: c.kanji,
            reading: c.reading,
            meaning: c.meaning,
          })),
        }),
        signal: controller.signal,
      });
      const res = await safeFetchJson<Partial<KanjiExplainData> & { error?: string }>(rawRes);

      if (!res.ok || !res.data || res.error || res.data.error) {
        throw new Error(res.data?.error || res.error || 'Không thể tải giải thích chữ Kanji lúc này.');
      }

      const payload: KanjiExplainData = {
        kanji: ch,
        sinoVietnamese: String(res.data.sinoVietnamese || entry.sinoVietnamese || '').trim(),
        onyomi: String(res.data.onyomi || '').trim(),
        kunyomi: String(res.data.kunyomi || '').trim(),
        coreMeaning: String(res.data.coreMeaning || entry.exactCard?.meaning || '').trim(),
        explanation: String(res.data.explanation || '').trim(),
      };
      setExplainedCache((prev) => ({ ...prev, [ch]: payload }));
    } catch (err: any) {
      const msg =
        err?.name === 'AbortError'
          ? 'Yêu cầu mất quá lâu, vui lòng thử lại.'
          : err?.message || 'Không thể tải giải thích lúc này.';
      setExplainErrorMap((prev) => ({
        ...prev,
        [ch]: msg,
      }));
    } finally {
      window.clearTimeout(timeoutId);
      setExplainingChar((prev) => (prev === ch ? null : prev));
    }
  }, [setExplainedCache]);

  const openExplanationForEntry = useCallback(
    (entry: SingleKanjiEntry) => {
      const ch = entry.char;
      setOpenExplainChars((prev) => ({ ...prev, [ch]: true }));
      const cached = explainedCache[ch];
      const hasLocalExplanation = Boolean(
        entry.sinoVietnamese?.trim() &&
          entry.relatedCards.some((c) => c.kanjiExplanation?.trim())
      );
      if (!cached && !hasLocalExplanation && explainingChar !== ch) {
        void fetchKanjiExplanation(entry);
      }
    },
    [explainedCache, explainingChar, fetchKanjiExplanation]
  );

  const handleToggleExplain = useCallback(
    (entry: SingleKanjiEntry) => {
      const ch = entry.char;
      const isOpen = Boolean(openExplainChars[ch]);
      if (isOpen) {
        setOpenExplainChars((prev) => ({ ...prev, [ch]: false }));
        return;
      }
      openExplanationForEntry(entry);
    },
    [openExplainChars, openExplanationForEntry]
  );

  const handleToggleStageExplain = useCallback(() => {
    if (!activeEntry) return;
    const next = !stageExplainOpen;
    setStageExplainOpen(next);
    if (next) {
      if (recallMode && !revealedIds[activeEntry.id]) {
        setRevealedIds((r) => ({ ...r, [activeEntry.id]: true }));
      }
      openExplanationForEntry(activeEntry);
    }
  }, [activeEntry, stageExplainOpen, recallMode, revealedIds, openExplanationForEntry]);

  const handleCarouselItemClick = useCallback(
    (item: (typeof carouselItems)[number], _index: number, wasActive: boolean) => {
      if (!wasActive) return;
      if (recallMode && !revealedIds[item.id]) {
        setRevealedIds((prev) => ({ ...prev, [item.id]: true }));
        return;
      }
      const next = !stageExplainOpen;
      setStageExplainOpen(next);
      if (next) {
        openExplanationForEntry(item.entry);
      }
    },
    [recallMode, revealedIds, stageExplainOpen, openExplanationForEntry]
  );

  const renderCarouselCard = useCallback(
    (item: (typeof carouselItems)[number], idx: number) => {
      const entry = item.entry;
      const savedStatus = charMasteryMap[entry.char];
      const isMastered =
        savedStatus === 'mastered' || (savedStatus !== 'learning' && entry.defaultMastered);
      const cardRevealed = !recallMode || Boolean(revealedIds[item.id]);

      const activePrompt =
        recallMode && !cardRevealed
          ? 'Chạm thẻ để hiện đáp án'
          : 'Chạm để xem giải thích';

      return (
        <div className="kanji-3d-card w-full h-full flex flex-col justify-between p-4 select-none rounded-[18px] border bg-theme-base-alt border-theme-subtle">
          {/* Top minimal index & mastery status */}
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-theme-muted tabular-nums">
            <span>{String(safeGroupIndex * GROUP_SIZE + idx + 1).padStart(2, '0')}</span>
            <span>
              {recallMode && !cardRevealed ? 'Ẩn đáp án' : isMastered ? 'Đã thuộc' : 'Đang học'}
            </span>
          </div>

          {/* Clean Single-Kanji Centerpiece */}
          <div className="flex-1 flex items-center justify-center">
            <span className="font-serif font-bold text-[84px] sm:text-[78px] leading-none text-theme-japanese">
              {entry.char}
            </span>
          </div>

          {/* Bottom prompt toggled purely via CSS [data-active] without React re-render */}
          <div className="pt-2.5 border-t border-theme-subtle text-center min-h-[30px] flex items-center justify-center">
            <span className="cc-only-active text-xs font-medium text-theme-accent">
              {activePrompt}
            </span>
            <span className="cc-only-idle text-xs font-medium text-theme-accent">
              Chạm để xoay
            </span>
          </div>
        </div>
      );
    },
    [charMasteryMap, recallMode, revealedIds, safeGroupIndex]
  );

  const handleMarkKanji = useCallback(
    (remembered: boolean) => {
      if (!activeEntry) return;
      setCharMasteryMap((prev) => ({
        ...prev,
        [activeEntry.char]: remembered ? 'mastered' : 'learning',
      }));

      if (!remembered && recallMode) {
        setRevealedIds((prev) => {
          if (!prev[activeEntry.id]) return prev;
          const next = { ...prev };
          delete next[activeEntry.id];
          return next;
        });
        setOpenExplainChars((prev) => {
          if (!prev[activeEntry.char]) return prev;
          const next = { ...prev };
          delete next[activeEntry.char];
          return next;
        });
      }

      if (!isUsingFallbackN4 && activeEntry.exactCard) {
        onReview(activeEntry.exactCard.id, remembered ? 'good' : 'forgot');
      } else {
        onRecordReview?.(remembered);
      }

      if (ringEntries.length > 1) {
        carouselRef.current?.stepBy(1);
      }
    },
    [activeEntry, recallMode, setCharMasteryMap, isUsingFallbackN4, onReview, onRecordReview, ringEntries.length]
  );

  const activeIsRevealed = activeEntry ? isEntryRevealed(activeEntry.id) : true;
  const activePrimaryCard = activeEntry
    ? activeEntry.exactCard || activeEntry.relatedCards[0] || null
    : null;
  const activeExactAudioUrl = activeEntry?.exactCard
    ? getEffectiveCardAudioUrl(activeEntry.exactCard)
    : null;
  const activeEntryStatus = activeEntry
    ? charMasteryMap[activeEntry.char] || (activeEntry.defaultMastered ? 'mastered' : 'learning')
    : 'learning';

  const explanationCards = useMemo(() => {
    if (!activeEntry) return [];
    return activeEntry.relatedCards.filter((c) => c.kanjiExplanation?.trim()).slice(0, 2);
  }, [activeEntry]);

  const activeExplainCached = activeEntry ? explainedCache[activeEntry.char] : undefined;
  const activeIsExplainOpen = activeEntry ? Boolean(openExplainChars[activeEntry.char]) : false;
  const activeIsExplaining = activeEntry ? explainingChar === activeEntry.char : false;
  const activeExplainError = activeEntry ? explainErrorMap[activeEntry.char] : undefined;
  const resolvedSino =
    activeExplainCached?.sinoVietnamese || activeEntry?.sinoVietnamese || '';
  const resolvedExplanationText =
    activeExplainCached?.explanation ||
    (explanationCards[0]?.kanjiExplanation
      ? cleanMarkdownForDisplay(explanationCards[0].kanjiExplanation)
      : '');

  const exampleItems = useMemo(() => {
    if (!activeEntry) return [];
    const list: { id: string; sentence: string; reading?: string; translation: string; audioUrl?: string | null; targetKanji: string }[] = [];
    for (const card of activeEntry.relatedCards) {
      if (card.examples && card.examples.length > 0) {
        for (const ex of card.examples) {
          list.push({
            id: ex.id || `${card.id}-${list.length}`,
            sentence: ex.sentence,
            reading: ex.reading,
            translation: ex.translation,
            audioUrl: ex.audioUrl,
            targetKanji: card.kanji,
          });
          if (list.length >= 3) return list;
        }
      } else if (card.example) {
        list.push({
          id: `${card.id}-legacy`,
          sentence: card.example,
          translation: card.exampleTranslation || '',
          targetKanji: card.kanji,
        });
        if (list.length >= 3) return list;
      }
    }
    return list;
  }, [activeEntry]);

  return (
    <div className="max-w-7xl mx-auto w-full px-3 sm:px-5 py-4 sm:py-6 flex flex-col gap-4 sm:gap-5">
      {/* Top Workspace Control Bar */}
      <section
        aria-label="Bộ lọc và điều khiển học Kanji"
        className="bg-theme-panel border border-theme-subtle rounded-2xl p-3 sm:p-4 flex flex-col gap-3"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold font-serif tracking-wide text-theme-primary">
              Học Từng Chữ Kanji
            </h1>
            <p className="text-xs text-theme-muted mt-0.5 tabular-nums">
              {filteredEntries.length} chữ Kanji · Nhóm {safeGroupIndex + 1}/{totalGroups} ({ringEntries.length} thẻ trên trụ tròn 3D)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial sm:w-56 min-w-[180px]">
              <Search className="w-4 h-4 text-theme-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm chữ Kanji, Hán Việt, nghĩa..."
                className="w-full pl-9 pr-3 min-h-[40px] bg-theme-base border border-theme-subtle rounded-xl text-xs sm:text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-theme-base-alt border border-theme-subtle rounded-xl overflow-x-auto no-scrollbar">
              {FILTER_OPTIONS.map((opt) => {
                const active = filterMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setFilterMode(opt.id)}
                    className={`px-3 min-h-[42px] sm:min-h-[34px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-theme-accent text-theme-inverted'
                        : 'text-theme-primary/75 hover:text-theme-primary hover:bg-theme-hover'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="pt-2.5 border-t border-theme-subtle flex flex-wrap items-center justify-between gap-2.5">
          {totalGroups > 1 ? (
            <div className="inline-flex items-center gap-1 bg-theme-base-alt border border-theme-subtle rounded-xl p-1">
              <button
                type="button"
                onClick={() => {
                  setGroupIndex((g) => (g - 1 + totalGroups) % totalGroups);
                  setActiveIndex(0);
                }}
                className="p-1.5 min-h-[42px] min-w-[42px] sm:min-h-[32px] sm:min-w-[32px] rounded-lg text-theme-primary/80 hover:text-theme-primary hover:bg-theme-hover flex items-center justify-center cursor-pointer"
                aria-label="Nhóm Kanji trước"
                title="Nhóm trước"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <select
                aria-label="Chọn nhóm Kanji"
                value={safeGroupIndex}
                onChange={(e) => {
                  setGroupIndex(Number(e.target.value));
                  setActiveIndex(0);
                }}
                className="bg-transparent text-xs font-semibold text-theme-primary px-1.5 py-1 focus:outline-none cursor-pointer tabular-nums"
              >
                {Array.from({ length: totalGroups }, (_, idx) => {
                  const startNum = idx * GROUP_SIZE + 1;
                  const endNum = Math.min((idx + 1) * GROUP_SIZE, filteredEntries.length);
                  return (
                    <option key={idx} value={idx} className="bg-theme-panel text-theme-primary">
                      Nhóm {idx + 1} ({startNum}–{endNum})
                    </option>
                  );
                })}
              </select>
              <button
                type="button"
                onClick={() => {
                  setGroupIndex((g) => (g + 1) % totalGroups);
                  setActiveIndex(0);
                }}
                className="p-1.5 min-h-[42px] min-w-[42px] sm:min-h-[32px] sm:min-w-[32px] rounded-lg text-theme-primary/80 hover:text-theme-primary hover:bg-theme-hover flex items-center justify-center cursor-pointer"
                aria-label="Nhóm Kanji tiếp theo"
                title="Nhóm tiếp"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <span className="text-xs text-theme-muted tabular-nums">
              Hiển thị {ringEntries.length} chữ Kanji
            </span>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleToggleRecallMode}
              aria-pressed={recallMode}
              title={
                recallMode
                  ? 'Đang ẩn đáp án để bạn tự nhớ Kanji. Bấm để quay lại chế độ hiển thị từ ghép và ví dụ.'
                  : 'Bật chế độ tự nhớ Kanji (ẩn hết đáp án, từ ghép và giải thích để tự kiểm tra trí nhớ)'
              }
              className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                recallMode
                  ? 'bg-theme-accent text-theme-inverted border-theme-accent shadow-xs'
                  : 'bg-theme-base-alt text-theme-primary border-theme-subtle hover:bg-theme-hover'
              }`}
            >
              {recallMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{recallMode ? 'Đang ẩn đáp án' : 'Tự nhớ Kanji'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoRotate((v) => !v)}
              aria-pressed={autoRotate}
              className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                autoRotate
                  ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                  : 'bg-theme-base-alt text-theme-primary border-theme-subtle hover:bg-theme-hover'
              }`}
              title="Tự động xoay trụ tròn nhẹ"
            >
              {autoRotate ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{autoRotate ? 'Đang xoay' : 'Tự xoay'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShuffleSeed((s) => (s === 0 ? Date.now() : 0))}
              aria-pressed={shuffleSeed !== 0}
              className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                shuffleSeed !== 0
                  ? 'bg-theme-accent/15 text-theme-accent border-theme-accent/40'
                  : 'bg-theme-base-alt text-theme-primary border-theme-subtle hover:bg-theme-hover'
              }`}
              title={shuffleSeed === 0 ? 'Xáo trộn thứ tự thẻ' : 'Quay về thứ tự ban đầu'}
            >
              {shuffleSeed === 0 ? <Shuffle className="w-3.5 h-3.5" /> : <RotateCcw className="w-3.5 h-3.5" />}
              <span>{shuffleSeed === 0 ? 'Xáo trộn' : 'Mặc định'}</span>
            </button>
          </div>
        </div>
      </section>

      {ringEntries.length === 0 || !activeEntry ? (
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-10 text-center flex flex-col items-center justify-center gap-3 min-h-[360px]">
          <BookOpen className="w-8 h-8 text-theme-muted" />
          <p className="text-sm font-semibold text-theme-primary">
            Không có chữ Kanji nào phù hợp với bộ lọc hiện tại.
          </p>
          <button
            type="button"
            onClick={() => {
              setFilterMode('all');
              setSearchQuery('');
              setShuffleSeed(0);
            }}
            className="px-4 py-2 rounded-xl bg-theme-accent text-theme-inverted text-xs font-bold uppercase tracking-wider cursor-pointer"
          >
            Xem tất cả Kanji
          </button>
        </div>
      ) : (
        /* Two-Zone Educational Layout: Locked heights prevent layout bounce while spinning 3D ring */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
          {/* Zone 1: 3D Trụ tròn Circular Carousel */}
          <section
            aria-label="Sân khấu trụ tròn 3D Kanji"
            className="lg:col-span-7 bg-theme-panel border border-theme-subtle rounded-2xl relative flex flex-col overflow-hidden h-[430px] sm:h-[520px] lg:h-[600px]"
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-48 opacity-40"
              style={{
                background:
                  'radial-gradient(ellipse at 50% 0%, var(--accent-light, rgba(224,182,96,0.18)), transparent 72%)',
              }}
            />

            {/* Quick Stage Top Actions: Audio & Instant In-Stage Explanation */}
            <div className="relative z-20 px-3 sm:px-4 pt-2.5 sm:pt-3 flex items-center justify-between gap-2 pointer-events-none">
              <div className="pointer-events-auto text-[11px] font-medium text-theme-muted tabular-nums">
                {recallMode && !activeIsRevealed ? 'Tự nhớ Kanji · Đang ẩn' : 'Trụ tròn 3D'}
              </div>
              <div className="pointer-events-auto flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    handlePlayAudio(
                      activeEntry.char,
                      activeExactAudioUrl,
                      `stage-${activeEntry.id}`
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 min-h-[34px] rounded-xl border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    playingAudioKey === `stage-${activeEntry.id}`
                      ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                      : 'bg-theme-base-alt/90 text-theme-primary border-theme-subtle hover:bg-theme-hover'
                  }`}
                  title="Nghe phát âm chữ Kanji này"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Nghe</span>
                </button>
                <button
                  type="button"
                  onClick={handleToggleStageExplain}
                  aria-expanded={stageExplainOpen}
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 min-h-[34px] rounded-xl border text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    stageExplainOpen
                      ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                      : 'bg-theme-base-alt/90 text-theme-primary border-theme-subtle hover:bg-theme-hover hover:border-theme-accent/50'
                  }`}
                  title="Xem giải thích ngay tại đây không cần cuộn xuống"
                >
                  <Lightbulb className={`w-3.5 h-3.5 shrink-0 ${stageExplainOpen ? '' : 'text-theme-accent'}`} />
                  <span>{stageExplainOpen ? 'Đóng giải thích' : 'Giải thích'}</span>
                </button>
              </div>
            </div>

            <div className="relative flex-1 min-h-0 w-full">
              <CircularCarousel
                ref={carouselRef}
                items={carouselItems}
                preset="cylinder"
                intro="rise"
                cardWidth={216}
                aspectRatio={0.78}
                gap={24}
                autoplay={autoRotate ? 'drift' : 'off'}
                speed={10}
                momentum={0.68}
                snap={true}
                pauseOnHover={true}
                focusOnClick={true}
                parallax={0.26}
                stretch={0.45}
                depthFade={0.58}
                fadeColor="var(--bg-panel)"
                innerShade={0.45}
                cornerRadius={18}
                captions={false}
                onChange={setActiveIndex}
                onItemClick={handleCarouselItemClick}
                renderCard={renderCarouselCard}
              />

              {/* In-Stage Quick Explanation Overlay (eliminates scrolling down on mobile/desktop) */}
              {stageExplainOpen && activeEntry && (
                <div
                  role="dialog"
                  aria-label={`Giải thích chữ ${activeEntry.char}`}
                  className="absolute inset-2 sm:inset-3 z-20 rounded-2xl bg-theme-panel border border-theme-accent/55 shadow-xl flex flex-col overflow-hidden"
                >
                  {/* Overlay Header */}
                  <div className="shrink-0 px-3.5 py-2.5 border-b border-theme-subtle bg-theme-base-alt/80 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-theme-base border border-theme-subtle flex items-center justify-center shrink-0">
                        <span className="font-serif font-bold text-2xl text-theme-japanese leading-none">
                          {activeEntry.char}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs sm:text-sm font-bold text-theme-accent uppercase tracking-wide truncate">
                          {resolvedSino ? `Hán Việt: ${resolvedSino}` : `Chữ ${activeEntry.char}`}
                        </div>
                        {activeExplainCached?.coreMeaning && (
                          <div className="text-xs text-theme-primary/90 truncate">
                            {activeExplainCached.coreMeaning}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          handlePlayAudio(
                            activeEntry.char,
                            activeExactAudioUrl,
                            `overlay-${activeEntry.id}`
                          )
                        }
                        className={`p-2 min-h-[36px] min-w-[36px] rounded-xl border transition-colors cursor-pointer ${
                          playingAudioKey === `overlay-${activeEntry.id}`
                            ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                            : 'bg-theme-panel border-theme-subtle text-theme-primary hover:bg-theme-hover'
                        }`}
                        aria-label="Nghe phát âm chữ Kanji"
                        title="Nghe phát âm"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setStageExplainOpen(false)}
                        className="p-2 min-h-[36px] min-w-[36px] rounded-xl bg-theme-panel border border-theme-subtle text-theme-muted hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer"
                        aria-label="Đóng giải thích"
                        title="Đóng"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Overlay Scrollable Content */}
                  <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-3.5 space-y-3 text-xs sm:text-sm">
                    {activeIsExplaining && !resolvedExplanationText ? (
                      <div className="flex items-center justify-center gap-2 text-theme-muted py-10">
                        <Loader2 className="w-4 h-4 animate-spin text-theme-accent shrink-0" />
                        <span>Đang phân tích Hán Việt, âm đọc và bộ thủ chữ {activeEntry.char}...</span>
                      </div>
                    ) : (
                      <>
                        {(activeExplainCached?.onyomi || activeExplainCached?.kunyomi) && (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 p-2.5 rounded-xl bg-theme-base-alt/70 border border-theme-subtle text-xs">
                            {activeExplainCached?.onyomi && (
                              <span>
                                <span className="text-theme-muted">On:</span>{' '}
                                <strong className="text-theme-primary">{activeExplainCached.onyomi}</strong>
                              </span>
                            )}
                            {activeExplainCached?.kunyomi && (
                              <span>
                                <span className="text-theme-muted">Kun:</span>{' '}
                                <strong className="text-theme-primary">{activeExplainCached.kunyomi}</strong>
                              </span>
                            )}
                          </div>
                        )}

                        {resolvedExplanationText ? (
                          <div className="text-xs sm:text-sm text-theme-primary/95 leading-relaxed whitespace-pre-line">
                            {resolvedExplanationText}
                          </div>
                        ) : activeExplainError ? (
                          <div className="space-y-2 text-xs text-theme-danger">
                            <p>{activeExplainError}</p>
                            <button
                              type="button"
                              onClick={() => fetchKanjiExplanation(activeEntry)}
                              className="px-3 py-1.5 rounded-lg bg-theme-base-alt border border-theme-subtle text-theme-primary hover:bg-theme-hover font-semibold cursor-pointer"
                            >
                              Thử lại
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-2 text-xs text-theme-muted">
                            <p>Chưa có giải thích chi tiết cho chữ {activeEntry.char}.</p>
                            <button
                              type="button"
                              onClick={() => fetchKanjiExplanation(activeEntry)}
                              className="px-3 py-1.5 rounded-lg bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover font-semibold cursor-pointer"
                            >
                              Tải giải thích ngay
                            </button>
                          </div>
                        )}

                        {activeEntry.relatedCards.length > 0 && (
                          <div className="pt-2 border-t border-theme-subtle space-y-1.5">
                            <div className="text-[11px] font-semibold text-theme-muted uppercase tracking-wide">
                              Từ ghép tiêu biểu
                            </div>
                            <div className="space-y-1.5">
                              {activeEntry.relatedCards.slice(0, 3).map((card) => {
                                const audioUrl = getEffectiveCardAudioUrl(card);
                                const isPlaying = playingAudioKey === `ov-word-${card.id}`;
                                return (
                                  <div
                                    key={card.id}
                                    className="px-2.5 py-2 rounded-xl bg-theme-base-alt/65 border border-theme-subtle flex items-center justify-between gap-2"
                                  >
                                    <div className="min-w-0">
                                      <div className="flex items-baseline gap-2 flex-wrap">
                                        <span className="font-serif font-bold text-sm text-theme-japanese">
                                          {card.kanji}
                                        </span>
                                        {card.reading && (
                                          <span className="text-xs text-theme-primary/80">
                                            {card.reading}
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-xs text-theme-primary/90 truncate">
                                        {card.meaning}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handlePlayAudio(card.kanji, audioUrl, `ov-word-${card.id}`)
                                      }
                                      className={`p-1.5 min-h-[32px] min-w-[32px] rounded-lg border shrink-0 cursor-pointer ${
                                        isPlaying
                                          ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                                          : 'bg-theme-panel border-theme-subtle text-theme-primary/80 hover:text-theme-accent'
                                      }`}
                                      aria-label={`Nghe ${card.kanji}`}
                                    >
                                      <Volume2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* Overlay Quick Grade Footer */}
                  <div className="shrink-0 px-3.5 py-2 border-t border-theme-subtle bg-theme-base-alt/70 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleMarkKanji(false)}
                      className="min-h-[38px] px-3 rounded-xl border border-theme-subtle bg-theme-panel hover:bg-theme-hover text-theme-primary text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <X className="w-3.5 h-3.5 text-theme-danger shrink-0" />
                      <span>Chưa nhớ · Tiếp</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMarkKanji(true)}
                      className="min-h-[38px] px-3 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>Đã nhớ · Tiếp</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Stage Bottom Control Bar */}
            <div className="relative z-10 px-3 sm:px-4 py-2.5 sm:py-3 border-t border-theme-subtle bg-theme-base-alt/60 flex items-center justify-between gap-2 sm:gap-3">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => carouselRef.current?.stepBy(-1)}
                  className="inline-flex items-center gap-1 px-2.5 sm:px-3 min-h-[40px] rounded-xl bg-theme-panel border border-theme-subtle text-theme-primary hover:bg-theme-hover text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Trước</span>
                </button>
                <button
                  type="button"
                  onClick={() => carouselRef.current?.stepBy(1)}
                  className="inline-flex items-center gap-1 px-2.5 sm:px-3 min-h-[40px] rounded-xl bg-theme-panel border border-theme-subtle text-theme-primary hover:bg-theme-hover text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  <span>Tiếp</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-1.5 text-xs text-theme-muted">
                <span className="hidden sm:inline">Kéo ngang hoặc cuộn để xoay trụ tròn</span>
                <span className="hidden sm:inline" aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-theme-primary font-semibold text-xs">
                  {String(safeActiveIndex + 1).padStart(2, '0')} / {String(ringEntries.length).padStart(2, '0')}
                </span>
              </div>

              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar max-w-[110px] sm:max-w-[200px]">
                {ringEntries.map((entry, idx) => {
                  const current = idx === safeActiveIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => carouselRef.current?.focusIndex(idx)}
                      aria-label={`Chọn chữ ${entry.char}`}
                      className={`h-2 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shrink-0 ${
                        current
                          ? 'w-5 bg-theme-accent'
                          : 'w-2 bg-theme-strong/45 hover:bg-theme-primary/70'
                      }`}
                    />
                  );
                })}
              </div>
            </div>
          </section>

          {/* Zone 2: Single Kanji Detail & Related Vocabulary (Locked height prevents jumping) */}
          <section
            aria-label="Chi tiết học từng chữ Kanji"
            className="lg:col-span-5 bg-theme-panel border border-theme-subtle rounded-2xl p-3.5 sm:p-5 flex flex-col gap-3.5 h-[500px] sm:h-[560px] lg:h-[600px] overflow-hidden"
          >
            {/* Fixed Top Header */}
            <div className="shrink-0 space-y-2.5 sm:space-y-3">
              {/* Quiet unboxed metadata line */}
              <div className="flex items-center justify-between gap-2 text-xs text-theme-muted">
                <div className="flex items-center gap-2 min-w-0 truncate">
                  {recallMode && !activeIsRevealed ? (
                    <span className="font-semibold text-theme-accent truncate">
                      Tự nhớ Kanji · Đang ẩn đáp án
                    </span>
                  ) : (
                    <>
                      <span>Kanji đơn</span>
                      {activeIsExplainOpen && resolvedSino ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-theme-accent uppercase tracking-wide truncate">
                            Hán Việt: {resolvedSino}
                          </span>
                        </>
                      ) : (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">Bấm Giải thích để xem chi tiết</span>
                        </>
                      )}
                    </>
                  )}
                </div>
                <span className="font-mono tabular-nums shrink-0">
                  {activeEntryStatus === 'mastered' ? 'Đã thuộc' : 'Đang học'}
                </span>
              </div>

              {/* Single Kanji & Pronunciation Header */}
              <div className="flex items-center justify-between gap-2.5 sm:gap-3 pb-3 sm:pb-3.5 border-b border-theme-subtle h-[88px] sm:h-[104px]">
                <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                  <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-theme-base-alt border border-theme-subtle flex items-center justify-center shrink-0">
                    <span className="text-4xl sm:text-5xl font-serif font-bold text-theme-japanese leading-none">
                      {activeEntry.char}
                    </span>
                  </div>
                  <div className="min-w-0">
                    {recallMode && !activeIsRevealed ? (
                      <>
                        <div className="text-sm sm:text-base font-bold text-theme-primary">
                          Chữ {activeEntry.char}
                        </div>
                        <p className="mt-1 text-xs text-theme-muted line-clamp-2">
                          Thử nhớ Hán Việt, cách đọc và nghĩa trước khi hiện đáp án
                        </p>
                      </>
                    ) : (
                      <>
                        {activeIsExplainOpen && resolvedSino ? (
                          <div className="text-base sm:text-lg font-bold text-theme-accent uppercase tracking-wide truncate">
                            {resolvedSino}
                          </div>
                        ) : (
                          <div className="text-sm sm:text-base font-bold text-theme-primary">
                            Chữ {activeEntry.char}
                          </div>
                        )}

                        {activeIsExplainOpen && (activeExplainCached?.coreMeaning || activeEntry.exactCard) ? (
                          <div className="mt-1 space-y-0.5">
                            {(activeExplainCached?.kunyomi || activeEntry.exactCard?.reading) && (
                              <div className="text-xs sm:text-sm font-semibold text-theme-primary truncate">
                                {activeExplainCached?.kunyomi || activeEntry.exactCard?.reading}
                              </div>
                            )}
                            <p className="text-xs sm:text-sm text-theme-primary/90 line-clamp-2">
                              {activeExplainCached?.coreMeaning || activeEntry.exactCard?.meaning}
                            </p>
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-theme-muted">
                            Xuất hiện trong {activeEntry.relatedCards.length} từ vựng bên dưới
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handlePlayAudio(
                      activeEntry.char,
                      activeExactAudioUrl,
                      `detail-${activeEntry.id}`
                    )
                  }
                  className={`min-h-[40px] sm:min-h-[44px] px-3 sm:px-3.5 rounded-xl border inline-flex items-center gap-1.5 sm:gap-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    playingAudioKey === `detail-${activeEntry.id}`
                      ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                      : 'bg-theme-base-alt text-theme-primary border-theme-subtle hover:bg-theme-hover'
                  }`}
                  title="Nghe phát âm chữ Kanji"
                >
                  <Volume2 className="w-4 h-4 shrink-0" />
                  <span>Phát âm</span>
                </button>
              </div>
            </div>

            {/* Scrollable Middle Details */}
            <div ref={detailScrollRef} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pr-1 space-y-4">
              {recallMode && !activeIsRevealed ? (
                <div className="p-4 sm:p-5 rounded-2xl bg-theme-base-alt/70 border border-theme-subtle flex flex-col items-center text-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-theme-accent/15 text-theme-accent flex items-center justify-center">
                    <EyeOff className="w-5 h-5" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-theme-primary">
                      Đang ẩn đáp án chữ {activeEntry.char}
                    </p>
                    <p className="text-xs text-theme-muted leading-relaxed">
                      Tất cả từ ghép ({activeEntry.relatedCards.length} từ), câu ví dụ và phần giải thích đang tạm ẩn để bạn tự kiểm tra trí nhớ.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleRevealEntry(activeEntry.id)}
                    className="w-full sm:w-auto min-h-[42px] px-5 py-2 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
                  >
                    <Eye className="w-4 h-4 shrink-0" />
                    <span>Hiện đáp án</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* On-Demand Kanji Explanation Button & Expandable Content */}
                  <div className="space-y-2.5">
                    <button
                      id="btn-kanji-explain"
                      type="button"
                      onClick={() => handleToggleExplain(activeEntry)}
                      disabled={activeIsExplaining}
                      className={`w-full min-h-[42px] px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                        activeIsExplainOpen
                          ? 'bg-theme-accent/15 text-theme-accent border-theme-accent/40 hover:bg-theme-accent/20'
                          : 'bg-theme-base-alt text-theme-primary border-theme-subtle hover:bg-theme-hover hover:border-theme-accent/40'
                      }`}
                    >
                      {activeIsExplaining ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          <span>Đang tải giải thích chữ {activeEntry.char}...</span>
                        </>
                      ) : (
                        <>
                          <Lightbulb className="w-4 h-4 text-theme-accent shrink-0" />
                          <span>
                            {activeIsExplainOpen
                              ? 'Ẩn giải thích'
                              : 'Giải thích chữ Kanji này'}
                          </span>
                        </>
                      )}
                    </button>

                    {activeIsExplainOpen && (
                      <div className="p-3.5 rounded-xl bg-theme-base-alt/70 border border-theme-subtle space-y-2.5 text-xs sm:text-sm">
                        {activeIsExplaining && !resolvedExplanationText ? (
                          <div className="flex items-center gap-2 text-theme-muted py-2">
                            <Loader2 className="w-4 h-4 animate-spin text-theme-accent shrink-0" />
                            <span>Đang phân tích Hán Việt, âm đọc và cấu tạo bộ thủ...</span>
                          </div>
                        ) : (
                          <>
                            {(resolvedSino || activeExplainCached?.onyomi || activeExplainCached?.kunyomi) && (
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pb-2 border-b border-theme-subtle text-xs">
                                {resolvedSino && (
                                  <span>
                                    <span className="text-theme-muted">Hán Việt:</span>{' '}
                                    <strong className="text-theme-accent uppercase">{resolvedSino}</strong>
                                  </span>
                                )}
                                {activeExplainCached?.onyomi && (
                                  <span>
                                    <span className="text-theme-muted">On:</span>{' '}
                                    <span className="font-semibold text-theme-primary">{activeExplainCached.onyomi}</span>
                                  </span>
                                )}
                                {activeExplainCached?.kunyomi && (
                                  <span>
                                    <span className="text-theme-muted">Kun:</span>{' '}
                                    <span className="font-semibold text-theme-primary">{activeExplainCached.kunyomi}</span>
                                  </span>
                                )}
                              </div>
                            )}

                            {activeExplainCached?.coreMeaning && (
                              <div className="text-xs sm:text-sm font-semibold text-theme-primary">
                                Nghĩa gốc: {activeExplainCached.coreMeaning}
                              </div>
                            )}

                            {resolvedExplanationText ? (
                              <div className="text-xs sm:text-sm text-theme-primary/90 leading-relaxed whitespace-pre-line">
                                {resolvedExplanationText}
                              </div>
                            ) : activeExplainError ? (
                              <div className="space-y-2 text-xs text-theme-danger">
                                <p>{activeExplainError}</p>
                                <button
                                  type="button"
                                  onClick={() => fetchKanjiExplanation(activeEntry)}
                                  className="px-3 py-1.5 rounded-lg bg-theme-panel border border-theme-subtle text-theme-primary hover:bg-theme-hover font-semibold cursor-pointer"
                                >
                                  Thử lại
                                </button>
                              </div>
                            ) : (
                              <div className="space-y-2 text-xs text-theme-muted">
                                <p>Chưa có giải thích chi tiết cho chữ {activeEntry.char}.</p>
                                <button
                                  type="button"
                                  onClick={() => fetchKanjiExplanation(activeEntry)}
                                  className="px-3 py-1.5 rounded-lg bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover font-semibold cursor-pointer"
                                >
                                  Tải giải thích ngay
                                </button>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Vocabulary Words Using This Kanji */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-theme-muted">
                        Từ vựng chứa chữ <strong className="text-theme-japanese font-serif">{activeEntry.char}</strong> ({activeEntry.relatedCards.length})
                      </span>
                      {recallMode && (
                        <button
                          type="button"
                          onClick={() => toggleRevealEntry(activeEntry.id)}
                          className="text-xs font-semibold text-theme-accent hover:underline cursor-pointer"
                        >
                          Ẩn lại đáp án
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      {activeEntry.relatedCards.slice(0, 8).map((card) => {
                        const audioUrl = getEffectiveCardAudioUrl(card);
                        const isPlaying = playingAudioKey === `word-${card.id}`;
                        return (
                          <div
                            key={card.id}
                            className="p-2.5 rounded-xl bg-theme-base-alt/60 border border-theme-subtle flex items-center justify-between gap-2.5"
                          >
                            <div className="min-w-0">
                              <div className="flex items-baseline gap-2 flex-wrap">
                                <span className="text-base font-serif font-bold text-theme-japanese">
                                  {card.kanji}
                                </span>
                                {card.reading && (
                                  <span className="text-xs font-medium text-theme-primary/85">
                                    {card.reading}
                                  </span>
                                )}
                                {card.sinoVietnamese && (
                                  <span className="text-[11px] font-semibold text-theme-accent uppercase">
                                    {card.sinoVietnamese}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-theme-primary/90 truncate mt-0.5">
                                {card.meaning}
                              </p>
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  handlePlayAudio(card.kanji, audioUrl, `word-${card.id}`)
                                }
                                className={`p-2 min-h-[36px] min-w-[36px] rounded-lg border transition-colors cursor-pointer ${
                                  isPlaying
                                    ? 'bg-theme-accent text-theme-inverted border-theme-accent'
                                    : 'bg-theme-panel border-theme-subtle text-theme-primary/80 hover:text-theme-accent hover:bg-theme-hover'
                                }`}
                                aria-label={`Nghe ${card.kanji}`}
                                title="Nghe phát âm từ ghép"
                              >
                                <Volume2 className="w-3.5 h-3.5" />
                              </button>
                              {!isUsingFallbackN4 && onOpenInList && (
                                <button
                                  type="button"
                                  onClick={() => onOpenInList(card.kanji, card.id)}
                                  className="p-2 min-h-[36px] min-w-[36px] rounded-lg bg-theme-panel border border-theme-subtle text-theme-muted hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer"
                                  aria-label={`Mở ${card.kanji} trong Kho từ`}
                                  title="Mở trong Kho từ vựng"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Example Sentences */}
                  {exampleItems.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <span className="text-xs font-semibold text-theme-muted block">
                        Câu ví dụ thực tế
                      </span>
                      <div className="space-y-2">
                        {exampleItems.map((ex) => (
                          <div
                            key={ex.id}
                            className="p-2.5 rounded-xl bg-theme-base-alt/55 border border-theme-subtle flex items-start justify-between gap-2.5"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="text-sm font-medium text-theme-japanese leading-relaxed">
                                {renderExampleHighlight(ex.sentence, ex.targetKanji)}
                              </div>
                              {ex.reading && (
                                <div className="text-xs text-theme-muted">{ex.reading}</div>
                              )}
                              {ex.translation && (
                                <div className="text-xs text-theme-primary/90">{ex.translation}</div>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                handlePlayAudio(ex.sentence, ex.audioUrl, `ex-${ex.id}`)
                              }
                              className="p-2 min-h-[36px] min-w-[36px] rounded-lg bg-theme-panel border border-theme-subtle text-theme-primary/80 hover:text-theme-accent hover:bg-theme-hover shrink-0 cursor-pointer"
                              aria-label="Nghe câu ví dụ"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Learning Action Footer */}
            <div className="shrink-0 pt-3 border-t border-theme-subtle space-y-2">
              <div className="grid grid-cols-2 gap-2 sm:gap-2.5">
                <button
                  type="button"
                  onClick={() => handleMarkKanji(false)}
                  className="min-h-[44px] px-2.5 sm:px-4 py-2 rounded-xl border border-theme-subtle bg-theme-base-alt hover:bg-theme-hover text-theme-primary text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 sm:gap-2 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <X className="w-4 h-4 text-theme-danger shrink-0" />
                  <span>Chưa nhớ · Tiếp</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleMarkKanji(true)}
                  className="min-h-[44px] px-2.5 sm:px-4 py-2 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 sm:gap-2 transition-colors cursor-pointer whitespace-nowrap shadow-xs"
                >
                  <Check className="w-4 h-4 shrink-0" />
                  <span>Đã nhớ · Tiếp</span>
                </button>
              </div>

              {!isUsingFallbackN4 && activePrimaryCard && onOpenInList && (
                <button
                  type="button"
                  onClick={() => onOpenInList(activeEntry.char, activePrimaryCard.id)}
                  className="w-full min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium text-theme-muted hover:text-theme-primary hover:bg-theme-hover inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                >
                  <span>Tìm tất cả thẻ chứa {activeEntry.char} trong Kho từ vựng</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
