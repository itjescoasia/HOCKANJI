import React, { useMemo, useState, useEffect, useCallback, useRef } from 'react';
import {
  Headphones,
  Volume2,
  RotateCcw,
  ArrowRight,
  CheckCircle2,
  XCircle,
  Lock,
  Loader2,
  SlidersHorizontal,
  X,
  Turtle,
  Sparkles,
} from 'lucide-react';
import { KanjiCard, IntensiveWord, Conversation } from '../types';
import { playAudioUrl, playGeminiTTS, stopActiveAudio } from '../utils/playTTS';
import { CelebrationBurst } from './CelebrationBurst';
import { usePersistentState } from '../hooks/usePersistentState';

type SourceFilter = 'all' | 'vocab' | 'intensive' | 'conversation';
type SessionLimit = 10 | 20 | 0; // 0 = all

interface ListeningItem {
  id: string;
  japanese: string;
  reading?: string;
  romaji?: string;
  translation: string;
  audioUrl?: string | null;
  source: 'vocab' | 'intensive' | 'conversation';
  contextLabel?: string;
}

interface ListeningQuizViewProps {
  deck: KanjiCard[];
  intensiveDeck?: IntensiveWord[];
  conversations?: Conversation[];
  onRecordReview?: (isCorrect: boolean) => void;
  onExit?: () => void;
}

function normalizeText(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim();
}

function normalizeForDedupe(text: string): string {
  return normalizeText(text).toLowerCase().replace(/[。、！!？?.,'"「」『』（）()]/g, '');
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function buildChoiceOptions(target: ListeningItem, pool: ListeningItem[]): ListeningItem[] {
  const targetNorm = normalizeForDedupe(target.translation);
  const targetLen = target.translation.length;

  // Prefer distinct Vietnamese meanings with somewhat comparable length for fairer practice
  const candidates = pool.filter(
    (item) => item.id !== target.id && normalizeForDedupe(item.translation) !== targetNorm
  );

  // Deduplicate distractor meanings
  const seenMeanings = new Set<string>([targetNorm]);
  const uniqueCandidates: ListeningItem[] = [];
  for (const item of shuffle(candidates)) {
    const key = normalizeForDedupe(item.translation);
    if (!key || seenMeanings.has(key)) continue;
    seenMeanings.add(key);
    uniqueCandidates.push(item);
  }

  // Sort loosely by length similarity while keeping randomness
  uniqueCandidates.sort((a, b) => {
    const diffA = Math.abs(a.translation.length - targetLen) + Math.random() * 24;
    const diffB = Math.abs(b.translation.length - targetLen) + Math.random() * 24;
    return diffA - diffB;
  });

  const distractors = uniqueCandidates.slice(0, 3);
  return shuffle([target, ...distractors]);
}

export default function ListeningQuizView({
  deck,
  intensiveDeck = [],
  conversations = [],
  onRecordReview,
  onExit,
}: ListeningQuizViewProps) {
  const [sourceFilter, setSourceFilter] = usePersistentState<SourceFilter>('app_listening_source', 'all');
  const [onlyWithMp3, setOnlyWithMp3] = usePersistentState<boolean>('app_listening_onlyMp3', false);
  const [sessionLimit, setSessionLimit] = usePersistentState<SessionLimit>('app_listening_limit', 10);
  const [autoPlay, setAutoPlay] = usePersistentState<boolean>('app_listening_autoPlay', true);
  const [showFilters, setShowFilters] = useState(false);

  // Build full real sentence pool from user's collections
  const allItems = useMemo<ListeningItem[]>(() => {
    const result: ListeningItem[] = [];
    const seen = new Set<string>();

    const pushItem = (item: ListeningItem) => {
      const jp = normalizeText(item.japanese);
      const vi = normalizeText(item.translation);
      if (!jp || !vi || vi.length < 2) return;
      const key = `${normalizeForDedupe(jp)}::${normalizeForDedupe(vi)}`;
      if (seen.has(key)) {
        // Keep the entry that has an official MP3 if previously missing
        if (item.audioUrl) {
          const existingIdx = result.findIndex(
            (r) => `${normalizeForDedupe(r.japanese)}::${normalizeForDedupe(r.translation)}` === key
          );
          if (existingIdx >= 0 && !result[existingIdx].audioUrl) {
            result[existingIdx].audioUrl = item.audioUrl;
          }
        }
        return;
      }
      seen.add(key);
      result.push({ ...item, japanese: jp, translation: vi });
    };

    // 1. Vocab deck examples
    for (const card of deck) {
      const contextLabel = card.kanji
        ? `${card.kanji}${card.meaning ? ` · ${card.meaning}` : ''}`
        : card.reading || undefined;
      if (card.examples && card.examples.length > 0) {
        card.examples.forEach((ex, idx) => {
          pushItem({
            id: `v-${card.id}-${ex.id || idx}`,
            japanese: ex.sentence,
            reading: ex.reading,
            romaji: ex.romaji,
            translation: ex.translation,
            audioUrl: ex.audioUrl || null,
            source: 'vocab',
            contextLabel,
          });
        });
      } else if (card.example && card.exampleTranslation) {
        pushItem({
          id: `v-${card.id}-single`,
          japanese: card.example,
          translation: card.exampleTranslation,
          audioUrl: null,
          source: 'vocab',
          contextLabel,
        });
      }
    }

    // 2. Intensive study examples
    for (const word of intensiveDeck) {
      const contextLabel = word.word ? `Chuyên đề: ${word.word}` : undefined;
      for (const ex of word.examples || []) {
        pushItem({
          id: `i-${word.id}-${ex.id}`,
          japanese: ex.sentence,
          reading: ex.reading,
          romaji: ex.romaji,
          translation: ex.translation,
          audioUrl: ex.audioUrl || null,
          source: 'intensive',
          contextLabel,
        });
      }
    }

    // 3. Conversations dialogues
    for (const conv of conversations) {
      const contextLabel = conv.title ? `Hội thoại: ${conv.title}` : undefined;
      for (const d of conv.dialogues || []) {
        pushItem({
          id: `c-${conv.id}-${d.id}`,
          japanese: d.japanese,
          reading: d.hiragana,
          romaji: d.romaji,
          translation: d.vietnamese,
          audioUrl: d.audioUrl || null,
          source: 'conversation',
          contextLabel,
        });
      }
    }

    return result;
  }, [deck, intensiveDeck, conversations]);

  const filteredPool = useMemo(() => {
    return allItems.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (onlyWithMp3 && !item.audioUrl) return false;
      return true;
    });
  }, [allItems, sourceFilter, onlyWithMp3]);

  const mp3Count = useMemo(
    () => allItems.filter((i) => (sourceFilter === 'all' || i.source === sourceFilter) && Boolean(i.audioUrl)).length,
    [allItems, sourceFilter]
  );

  // Active session state
  const [queue, setQueue] = useState<ListeningItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [wrongIds, setWrongIds] = useState<string[]>([]);
  const [isSolved, setIsSolved] = useState(false);
  const [isFinished, setIsFinished] = useState(false);
  const [firstTryCorrectCount, setFirstTryCorrectCount] = useState(0);
  const [streak, setStreak] = useState(0);
  const [bestStreak, setBestStreak] = useState(0);
  const [missedItems, setMissedItems] = useState<ListeningItem[]>([]);
  const [sessionSeed, setSessionSeed] = useState(0);

  // Audio feedback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioRate, setAudioRate] = useState<number>(1);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [hasUserInteracted, setHasUserInteracted] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopActiveAudio();
    };
  }, []);

  const filteredPoolRef = useRef<ListeningItem[]>(filteredPool);
  filteredPoolRef.current = filteredPool;
  const lastBuildKeyRef = useRef<string>('');

  // Rebuild queue only when user changes filters/limit, restarts, or data arrives initially
  useEffect(() => {
    const buildKey = `${sourceFilter}|${onlyWithMp3}|${sessionLimit}|${sessionSeed}`;
    const pool = filteredPoolRef.current;
    if (pool.length === 0) {
      setQueue([]);
      lastBuildKeyRef.current = '';
      return;
    }
    if (lastBuildKeyRef.current === buildKey) return;
    lastBuildKeyRef.current = buildKey;

    const shuffled = shuffle(pool);
    const sliced = sessionLimit > 0 ? shuffled.slice(0, sessionLimit) : shuffled;
    setQueue(sliced);
    setCurrentIndex(0);
    setWrongIds([]);
    setIsSolved(false);
    setIsFinished(false);
    setFirstTryCorrectCount(0);
    setStreak(0);
    setBestStreak(0);
    setMissedItems([]);
    setAudioError(null);
    stopActiveAudio();
  }, [sourceFilter, onlyWithMp3, sessionLimit, sessionSeed, filteredPool.length]);

  const currentItem = queue[currentIndex] || null;

  const choices = useMemo<ListeningItem[]>(() => {
    if (!currentItem) return [];
    // Use full pool as distractor source if filtered pool is tiny
    const distractorPool = filteredPool.length >= 4 ? filteredPool : allItems;
    return buildChoiceOptions(currentItem, distractorPool);
  }, [currentItem, filteredPool, allItems]);

  const playCurrentAudio = useCallback(
    async (rate: number = 1, isAuto: boolean = false) => {
      if (!currentItem) return;
      if (!isAuto) setHasUserInteracted(true);
      setAudioError(null);
      setAudioRate(rate);
      setIsLoadingAudio(true);
      setIsPlaying(false);

      try {
        if (currentItem.audioUrl) {
          const audio = await playAudioUrl(currentItem.audioUrl, currentItem.japanese, false);
          if (!mountedRef.current) return;
          if (audio) {
            audio.playbackRate = rate;
            setIsLoadingAudio(false);
            setIsPlaying(true);
            audio.onended = () => {
              if (mountedRef.current) setIsPlaying(false);
            };
            audio.onerror = () => {
              if (mountedRef.current) {
                setIsPlaying(false);
                setAudioError('Không tải được file MP3. Hãy thử phát lại.');
              }
            };
          } else {
            // Fallback to Gemini AI TTS if URL failed to resolve
            const res = await playGeminiTTS(currentItem.japanese, {
              playbackRate: rate,
              waitForEnd: true,
            });
            if (!mountedRef.current) return;
            setIsLoadingAudio(false);
            if (!res.ok) {
              setAudioError(res.error || 'Chưa phát được âm thanh lúc này.');
            }
          }
        } else {
          setIsPlaying(true);
          const res = await playGeminiTTS(currentItem.japanese, {
            playbackRate: rate,
            waitForEnd: true,
          });
          if (!mountedRef.current) return;
          setIsLoadingAudio(false);
          setIsPlaying(false);
          if (!res.ok) {
            if (!isAuto) {
              setAudioError(res.error || 'Không thể tạo giọng đọc AI lúc này.');
            }
          }
        }
      } catch {
        if (!mountedRef.current) return;
        setIsLoadingAudio(false);
        setIsPlaying(false);
        if (!isAuto) {
          setAudioError('Chưa phát được âm thanh, bạn bấm nghe lại nhé.');
        }
      }
    },
    [currentItem]
  );

  // Auto-play each new sentence gently when user has enabled autoPlay and interacted once (respects iOS Safari autoplay rules)
  useEffect(() => {
    if (!currentItem || isFinished || isSolved || !autoPlay || !hasUserInteracted) return;
    const timer = window.setTimeout(() => {
      playCurrentAudio(1, true);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [currentItem?.id, isFinished, autoPlay, hasUserInteracted]);

  const handleSelectChoice = useCallback(
    (choice: ListeningItem) => {
      if (!currentItem || isSolved || wrongIds.includes(choice.id)) return;
      setHasUserInteracted(true);

      if (choice.id === currentItem.id) {
        setIsSolved(true);
        const isFirstTry = wrongIds.length === 0;
        if (isFirstTry) {
          setFirstTryCorrectCount((c) => c + 1);
          setStreak((s) => {
            const next = s + 1;
            setBestStreak((b) => Math.max(b, next));
            return next;
          });
        } else {
          setStreak(0);
          setMissedItems((prev) =>
            prev.some((m) => m.id === currentItem.id) ? prev : [...prev, currentItem]
          );
        }
        onRecordReview?.(isFirstTry);
      } else {
        setWrongIds((prev) => [...prev, choice.id]);
        setStreak(0);
        // Subtle replay prompt via toast? Keep calm inline banner instead so iPhone stays uncluttered
      }
    },
    [currentItem, isSolved, wrongIds, onRecordReview]
  );

  const handleNext = useCallback(() => {
    stopActiveAudio();
    setIsPlaying(false);
    setAudioError(null);
    if (currentIndex + 1 >= queue.length) {
      setIsFinished(true);
      return;
    }
    setCurrentIndex((i) => i + 1);
    setWrongIds([]);
    setIsSolved(false);
  }, [currentIndex, queue.length]);

  const handleRetryMissed = () => {
    if (missedItems.length === 0) return;
    stopActiveAudio();
    setQueue(shuffle(missedItems));
    setCurrentIndex(0);
    setWrongIds([]);
    setIsSolved(false);
    setIsFinished(false);
    setFirstTryCorrectCount(0);
    setStreak(0);
    setBestStreak(0);
    setMissedItems([]);
    setAudioError(null);
  };

  const handleRestart = () => {
    stopActiveAudio();
    setSessionSeed((s) => s + 1);
  };

  // Keyboard shortcuts for desktop comfort
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isFinished || !currentItem) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        playCurrentAudio(1);
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        playCurrentAudio(0.8);
      } else if ((e.key === 'Enter' || e.key === ' ') && isSolved) {
        e.preventDefault();
        handleNext();
      } else if (!isSolved && ['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (choices[idx]) {
          e.preventDefault();
          handleSelectChoice(choices[idx]);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFinished, isSolved, currentItem, choices, playCurrentAudio, handleNext, handleSelectChoice]);

  const progressPct = queue.length > 0 ? Math.round(((currentIndex + (isSolved ? 1 : 0)) / queue.length) * 100) : 0;
  const accuracyPct = queue.length > 0 ? Math.round((firstTryCorrectCount / queue.length) * 100) : 0;

  // Empty state if user has fewer than 2 sentences
  if (allItems.length < 2) {
    return (
      <div className="max-w-xl mx-auto w-full px-4 py-12 text-center space-y-5">
        <div className="w-16 h-16 rounded-full bg-theme-accent/10 text-theme-accent flex items-center justify-center mx-auto">
          <Headphones className="w-8 h-8" />
        </div>
        <h1 className="text-2xl font-serif font-bold text-theme-primary">Chưa đủ câu ví dụ để luyện nghe</h1>
        <p className="text-sm text-theme-muted leading-relaxed">
          Hãy thêm ít nhất 2 câu ví dụ có nghĩa tiếng Việt trong Kho từ vựng, Chuyên đề hoặc Hội thoại để bắt đầu luyện nghe chọn nghĩa.
        </p>
        {onExit && (
          <button
            type="button"
            onClick={onExit}
            className="min-h-[46px] px-6 rounded-full bg-theme-accent text-theme-inverted text-sm font-semibold cursor-pointer"
          >
            Về Trang chủ
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto w-full px-4 sm:px-6 pt-5 sm:pt-8 pb-[calc(6.5rem+env(safe-area-inset-bottom,0px))] sm:pb-12 flex flex-col gap-5">
      {/* Top Calm Editorial Header */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-serif font-bold text-theme-primary tracking-tight">
            Nghe &amp; Chọn nghĩa
          </h1>
          <p className="text-xs sm:text-sm text-theme-muted mt-1 leading-snug">
            Nghe câu tiếng Nhật, chọn đúng nghĩa Việt để mở chữ.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          className={`min-h-[42px] px-3.5 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
            showFilters
              ? 'bg-theme-accent text-theme-inverted border-theme-accent'
              : 'bg-theme-panel text-theme-primary border-theme-subtle hover:border-theme-accent/50'
          }`}
          aria-expanded={showFilters}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Lọc</span>
        </button>
      </div>

      {/* Collapsible Settings Drawer */}
      {showFilters && (
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-4 space-y-4 animate-in fade-in">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-theme-muted">Tùy chỉnh buổi luyện nghe</span>
            <button
              type="button"
              onClick={() => setShowFilters(false)}
              className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-full text-theme-muted hover:text-theme-primary hover:bg-theme-hover cursor-pointer"
              aria-label="Đóng bộ lọc"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-medium text-theme-muted">Nguồn câu</div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: `Tất cả (${allItems.length})` },
                  { id: 'vocab', label: 'Kho từ' },
                  { id: 'intensive', label: 'Chuyên đề' },
                  { id: 'conversation', label: 'Hội thoại' },
                ] as { id: SourceFilter; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSourceFilter(opt.id)}
                  className={`min-h-[40px] sm:min-h-[34px] px-3.5 rounded-full text-xs font-medium cursor-pointer transition-colors ${
                    sourceFilter === opt.id
                      ? 'bg-theme-primary text-theme-base font-semibold'
                      : 'bg-theme-base-alt text-theme-muted hover:text-theme-primary'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-theme-muted">Số câu mỗi lượt</div>
              <div className="flex gap-1.5">
                {([10, 20, 0] as SessionLimit[]).map((limit) => (
                  <button
                    key={limit}
                    type="button"
                    onClick={() => setSessionLimit(limit)}
                    className={`flex-1 min-h-[40px] sm:min-h-[34px] px-3 rounded-full text-xs font-medium cursor-pointer transition-colors tabular-nums ${
                      sessionLimit === limit
                        ? 'bg-theme-accent text-theme-inverted font-semibold'
                        : 'bg-theme-base-alt text-theme-muted hover:text-theme-primary'
                    }`}
                  >
                    {limit === 0 ? 'Tất cả' : `${limit} câu`}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col justify-end gap-2">
              <label className="flex items-center justify-between gap-3 min-h-[40px] px-3 rounded-xl bg-theme-base-alt/70 cursor-pointer">
                <span className="text-xs font-medium text-theme-primary">Chỉ câu có MP3 gốc ({mp3Count})</span>
                <input
                  type="checkbox"
                  checked={onlyWithMp3}
                  onChange={(e) => setOnlyWithMp3(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between gap-3 min-h-[40px] px-3 rounded-xl bg-theme-base-alt/70 cursor-pointer">
                <span className="text-xs font-medium text-theme-primary">Tự động phát khi sang câu mới</span>
                <input
                  type="checkbox"
                  checked={autoPlay}
                  onChange={(e) => setAutoPlay(e.target.checked)}
                  className="w-4 h-4 accent-[var(--accent)] cursor-pointer"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Filtered empty state */}
      {filteredPool.length === 0 ? (
        <div className="bg-theme-panel border border-theme-subtle rounded-3xl p-8 text-center space-y-4">
          <p className="text-sm text-theme-muted">
            Không có câu nào khớp với bộ lọc hiện tại{onlyWithMp3 ? ' (thử tắt “Chỉ câu có MP3 gốc” để dùng giọng AI Gemini)' : ''}.
          </p>
          <button
            type="button"
            onClick={() => {
              setSourceFilter('all');
              setOnlyWithMp3(false);
            }}
            className="min-h-[44px] px-5 rounded-full bg-theme-accent text-theme-inverted text-xs font-semibold cursor-pointer"
          >
            Xem tất cả câu
          </button>
        </div>
      ) : isFinished ? (
        /* Completion Celebration Screen */
        <div className="bg-theme-panel border border-theme-subtle rounded-3xl p-7 sm:p-10 text-center space-y-6 relative overflow-hidden">
          <CelebrationBurst active={true} showStamp={true} stampKanji="聴了" />
          <div className="space-y-1.5">
            <h2 className="text-2xl sm:text-3xl font-serif font-bold text-theme-primary">
              Hoàn thành lượt luyện nghe!
            </h2>
            <p className="text-sm text-theme-muted">
              Bạn đã nghe và mở khóa toàn bộ <span className="tabular-nums font-semibold text-theme-primary">{queue.length}</span> câu.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 max-w-md mx-auto pt-2 border-t border-theme-subtle/70">
            <div className="pt-3">
              <div className="text-2xl sm:text-3xl font-serif font-bold tabular-nums text-theme-primary">
                {firstTryCorrectCount}/{queue.length}
              </div>
              <div className="text-[11px] text-theme-muted mt-0.5">Đúng lần đầu</div>
            </div>
            <div className="pt-3">
              <div className="text-2xl sm:text-3xl font-serif font-bold tabular-nums text-theme-accent">
                {accuracyPct}%
              </div>
              <div className="text-[11px] text-theme-muted mt-0.5">Độ chính xác</div>
            </div>
            <div className="pt-3">
              <div className="text-2xl sm:text-3xl font-serif font-bold tabular-nums text-theme-success">
                {bestStreak}
              </div>
              <div className="text-[11px] text-theme-muted mt-0.5">Chuỗi đúng</div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-center gap-2.5 pt-2">
            {missedItems.length > 0 && (
              <button
                type="button"
                onClick={handleRetryMissed}
                className="min-h-[48px] px-6 rounded-full bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Nghe lại {missedItems.length} câu nhầm</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleRestart}
              className={`min-h-[48px] px-6 rounded-full text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer ${
                missedItems.length > 0
                  ? 'border border-theme-subtle bg-theme-base-alt text-theme-primary hover:bg-theme-hover'
                  : 'bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted'
              }`}
            >
              <Sparkles className="w-4 h-4" />
              <span>Lượt nghe mới</span>
            </button>
          </div>
        </div>
      ) : currentItem ? (
        /* Active Listening Quiz */
        <div className="flex flex-col gap-4 sm:gap-5">
          {/* Hairline progress & quiet counter */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-theme-muted tabular-nums">
              <span>
                Câu <strong className="text-theme-primary font-semibold">{currentIndex + 1}</strong> / {queue.length}
              </span>
              <span className="inline-flex items-center gap-3">
                {streak >= 2 && (
                  <span className="text-theme-accent font-semibold">Chuỗi {streak}</span>
                )}
                <span>{currentItem.audioUrl ? 'MP3 gốc' : 'Giọng AI'}</span>
              </span>
            </div>
            <div className="h-1 bg-theme-subtle/80 rounded-full overflow-hidden">
              <div
                className="h-full bg-theme-accent rounded-full transition-[width] duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>

          {/* Central Audio / Reveal Stage */}
          <div className="bg-theme-panel border border-theme-subtle rounded-3xl px-5 py-7 sm:px-8 sm:py-9 flex flex-col items-center text-center gap-5 shadow-2xs">
            {/* Big thumb-friendly Play Button */}
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => playCurrentAudio(1)}
                aria-label="Nghe câu tiếng Nhật"
                className={`w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted flex items-center justify-center shadow-md shadow-theme-accent/20 transition-[background-color,transform,box-shadow] active:scale-[0.94] cursor-pointer ${
                  isPlaying ? 'ring-4 ring-theme-accent/25 scale-[1.03]' : ''
                }`}
              >
                {isLoadingAudio ? (
                  <Loader2 className="w-8 h-8 sm:w-9 sm:h-9 animate-spin" />
                ) : (
                  <Volume2 className={`w-8 h-8 sm:w-9 sm:h-9 ${isPlaying ? 'animate-pulse' : ''}`} />
                )}
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => playCurrentAudio(1)}
                  className={`min-h-[40px] px-4 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    audioRate === 1 && isPlaying
                      ? 'border-theme-accent text-theme-accent bg-theme-accent/10'
                      : 'border-theme-subtle bg-theme-base-alt text-theme-primary hover:border-theme-accent/50'
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Nghe lại</span>
                </button>
                <button
                  type="button"
                  onClick={() => playCurrentAudio(0.8)}
                  className={`min-h-[40px] px-4 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    audioRate < 1 && isPlaying
                      ? 'border-theme-accent text-theme-accent bg-theme-accent/10'
                      : 'border-theme-subtle bg-theme-base-alt text-theme-primary hover:border-theme-accent/50'
                  }`}
                >
                  <Turtle className="w-3.5 h-3.5" />
                  <span>Chậm 0.8x</span>
                </button>
              </div>
            </div>

            {audioError && (
              <p className="text-xs text-rose-600 dark:text-rose-300 font-medium">{audioError}</p>
            )}

            {/* Locked Japanese sentence vs. Revealed Japanese sentence */}
            {!isSolved ? (
              <div className="w-full pt-4 border-t border-theme-subtle/60 flex flex-col items-center gap-1.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-theme-muted">
                  <Lock className="w-3.5 h-3.5" />
                  <span>
                    {wrongIds.length > 0
                      ? 'Chưa đúng — nghe lại rồi chọn tiếp để mở câu nhé'
                      : 'Chọn đúng nghĩa tiếng Việt để mở câu tiếng Nhật'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="w-full pt-5 border-t border-theme-subtle/70 space-y-2 animate-in fade-in slide-in-from-bottom-2">
                <div className="text-2xl sm:text-3xl font-serif font-bold text-theme-primary leading-relaxed break-words">
                  {currentItem.japanese}
                </div>
                {(currentItem.reading || currentItem.romaji) && (
                  <div className="text-xs sm:text-sm text-theme-muted space-x-3 leading-relaxed">
                    {currentItem.reading && <span>{currentItem.reading}</span>}
                    {currentItem.romaji && <span className="font-mono opacity-85">[{currentItem.romaji}]</span>}
                  </div>
                )}
                {currentItem.contextLabel && (
                  <div className="text-xs font-medium text-theme-accent pt-1">
                    {currentItem.contextLabel}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 4 Vietnamese Meaning Options */}
          <div className="grid grid-cols-1 gap-2.5">
            {choices.map((choice, idx) => {
              const isWrong = wrongIds.includes(choice.id);
              const isCorrectChoice = isSolved && choice.id === currentItem.id;
              const isDimmed = isSolved && choice.id !== currentItem.id;

              return (
                <button
                  key={choice.id}
                  type="button"
                  disabled={isWrong || isSolved}
                  onClick={() => handleSelectChoice(choice)}
                  className={`w-full min-h-[58px] px-4 py-3.5 rounded-2xl border text-left flex items-center gap-3.5 transition-[color,background-color,border-color,transform,opacity] active:scale-[0.985] ${
                    isCorrectChoice
                      ? 'bg-emerald-500/12 border-emerald-600/45 text-theme-primary cursor-default'
                      : isWrong
                        ? 'bg-rose-500/[0.08] border-rose-500/35 text-theme-muted line-through cursor-not-allowed opacity-75'
                        : isDimmed
                          ? 'bg-theme-panel/60 border-theme-subtle/50 text-theme-muted opacity-45 cursor-default'
                          : 'bg-theme-panel border-theme-subtle hover:border-theme-accent/60 hover:bg-theme-hover/50 text-theme-primary cursor-pointer'
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-full text-xs font-semibold tabular-nums flex items-center justify-center shrink-0 ${
                      isCorrectChoice
                        ? 'bg-emerald-600 text-white'
                        : isWrong
                          ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                          : 'bg-theme-base-alt text-theme-muted'
                    }`}
                  >
                    {isCorrectChoice ? (
                      <CheckCircle2 className="w-4 h-4" />
                    ) : isWrong ? (
                      <XCircle className="w-4 h-4" />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span className="text-sm sm:text-[15px] leading-snug font-medium flex-1 min-w-0 break-words">
                    {choice.translation}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Sticky thumb-zone Next button once solved */}
          {isSolved && (
            <div className="fixed bottom-[calc(3.5rem+env(safe-area-inset-bottom,0px))] inset-x-0 z-20 px-4 py-2.5 bg-theme-base/95 backdrop-blur-md border-t border-theme-subtle/70 sm:static sm:p-0 sm:bg-transparent sm:backdrop-blur-none sm:border-0 sm:pt-2 animate-in fade-in slide-in-from-bottom-2">
              <button
                type="button"
                onClick={handleNext}
                className="w-full min-h-[50px] px-6 rounded-2xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm active:scale-[0.985] transition-[background-color,transform] cursor-pointer"
              >
                <span>{currentIndex + 1 >= queue.length ? 'Xem kết quả' : 'Câu tiếp theo'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Subtle keyboard hint on desktop */}
          <p className="hidden sm:block text-center text-[11px] text-theme-muted pt-1">
            Phím tắt: 1–4 chọn đáp án · R nghe lại · S nghe chậm · Enter sang câu tiếp
          </p>
        </div>
      ) : null}
    </div>
  );
}
