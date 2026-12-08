import { playTTS , playAudioUrl, deleteCloudAudio, ttsCache } from '../utils/playTTS';
import { resolveExampleAudioUrl, loadAudioContent, uploadResilientAudio } from '../utils/audioRegistry';
import localforage from 'localforage';
import React, { useMemo, useEffect, useState, useRef, Fragment } from "react";
import { KanjiCard, IntensiveWord, IntensiveExample, FuriganaMode } from "../types";
import { UserStats } from "../hooks/useStudyStats";
import { getLocalDateString, getVietnamDate } from "../lib/dateUtils";
import { renderExampleHighlight, RelatedHighlight, HighlightProvider, HighlightVietnamese } from "../utils/highlight";
import { notify } from "../utils/feedback";
import { FuriganaSentence, FuriganaToggle } from "./FuriganaSentence";
import { usePersistentState } from "../hooks/usePersistentState";
import {
  BookOpen,
  Brain,
  Clock,
  Zap,
  Target,
  TrendingUp,
  TrendingDown,
  RefreshCw,
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  Volume2,
  Shuffle,
  CheckSquare,
  Sparkles,
  ArrowRight,
  Play,
  Flame,
  CheckCircle2,
  Headphones,
  RotateCcw,
  Upload,
  Music,
  Loader2,
  Trash2
} from "lucide-react";
import {
  PieChart,
  Pie,
  Cell,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip as RechartsTooltip,
  ResponsiveContainer,
  LineChart,
  Line,
} from "recharts";

interface DashboardProps {
  deck: KanjiCard[];
  intensiveDeck?: IntensiveWord[];
  dueCards: KanjiCard[];
  leftoverNewCards?: number;
  stats?: UserStats;
  onStartReview: () => void;
  onStartFreeStudy?: () => void;
  onStartDifficultReview?: () => void;
  onStartShortStudy?: () => void;
  onStartSentenceReview?: (mode: "JA_TO_VI" | "VI_TO_JA", targetDeck?: any[] | null, forceAll?: boolean, isRandom?: boolean) => void;
  onNavigateAdd?: () => void;
  onRecordWordOfTheDay?: (id: string) => void;
  onUpdateIntensiveWord?: (id: string, updates: Partial<IntensiveWord>) => void | Promise<void>;
  onNavigateToWord?: (word: string, isIntensive: boolean, id: string) => void;
  onNavigateToQuiz?: () => void;
  onNavigateToN4Vocab?: () => void;
}

import { cleanTextForSearch } from "../utils/stringUtils";
import { scoreKanjiCardMatch, scoreIntensiveWordMatch, matchTextScore, hasVietnameseDiacritics } from "../utils/searchMatcher";

export default function Dashboard({
  deck,
  intensiveDeck = [],
  dueCards,
  leftoverNewCards = 0,
  stats = {},
  onStartReview,
  onStartFreeStudy,
  onStartDifficultReview,
  onStartShortStudy,
  onStartSentenceReview,
  onNavigateAdd,
  onRecordWordOfTheDay,
  onUpdateIntensiveWord,
  onNavigateToWord,
  onNavigateToQuiz,
  onNavigateToN4Vocab,
}: DashboardProps) {

  const [furiganaMode, setFuriganaMode] = usePersistentState<FuriganaMode>('app_furigana_mode', 'always');
  const [searchQuery, setSearchQuery] = React.useState("");
  const deferredSearchQuery = React.useDeferredValue(searchQuery);

  const searchResults = React.useMemo(() => {
    const q = deferredSearchQuery.trim();
    if (!q) return [];
    
    const queryHasDiacritics = hasVietnameseDiacritics(q);
    const scoredResults: {
      type: 'normal' | 'intensive';
      word: string;
      reading: string;
      meaning: string;
      id: string;
      item: any;
      score: number;
    }[] = [];

    // 1. Normal Deck
    for (const c of deck) {
      const match = scoreKanjiCardMatch(c, q);
      if (match.matched) {
        scoredResults.push({
          type: 'normal',
          word: c.kanji,
          reading: c.reading,
          meaning: c.meaning,
          id: c.id,
          item: c,
          score: match.score,
        });
      }
    }

    // 2. Intensive Deck
    for (const c of intensiveDeck) {
      const match = scoreIntensiveWordMatch(c, q);
      if (match.matched) {
        scoredResults.push({
          type: 'intensive',
          word: c.word,
          reading: c.reading || '',
          meaning: c.explanation || '',
          id: c.id,
          item: c,
          score: match.score,
        });
      }
    }


    // Sort descending by relevance score
    scoredResults.sort((a, b) => b.score - a.score);

    return scoredResults.slice(0, 8);
  }, [deferredSearchQuery, deck, intensiveDeck]);

  const wotdAudioInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingWotdAudio, setIsUploadingWotdAudio] = useState(false);
  const [isDraggingWotdAudio, setIsDraggingWotdAudio] = useState(false);
  const [resolvedWotdAudio, setResolvedWotdAudio] = useState<{
    exampleId: string;
    audioUrl: string | null;
    audioContent: string | null;
    fileName?: string;
  } | null>(null);

  const playAudio = async (e: React.MouseEvent, text: string, audioUrl?: string | null) => {
    e.stopPropagation();
    const playable =
      (resolvedWotdAudio?.exampleId === sentenceOfTheDay?.example.id
        ? resolvedWotdAudio.audioContent || resolvedWotdAudio.audioUrl
        : null) || audioUrl;

    if (playable) {
      // Pass null for fallbackText so uploaded MP3 is never overridden by cached TTS
      const el = await playAudioUrl(playable, null, false);
      if (!el && sentenceOfTheDay) {
        // Attempt recovery from resilient storage (localforage / Firestore) if primary URL failed
        const fallbackResolved = await resolveExampleAudioUrl(
          { ...sentenceOfTheDay.example, audioUrl: null },
          sentenceOfTheDay.word.id,
          deck
        );
        if (fallbackResolved) {
          const content = await loadAudioContent(fallbackResolved);
          if (content) {
            await playAudioUrl(content, null, false);
            return;
          }
        }
        notify.warning('Không thể phát file MP3 này. Bạn hãy thử tải lên lại file MP3.');
      }
      return;
    }
    // Tuyệt đối không phát bằng bộ phát âm thanh mặc định của google nếu chưa có file mp3 hoàn chỉnh
    notify.warning('Mục này chưa có file MP3. Hãy bấm "Tải lên MP3" để tải file của bạn.');
  };

  const isDue = dueCards.length > 0;

  // Cấp độ ghi nhớ (single-pass memoized)
  const { matureCards, learningCards, newCards } = useMemo(() => {
    let mature = 0;
    let learning = 0;
    let fresh = 0;
    for (const c of deck) {
      if (c.interval >= 21) mature++;
      else if (c.interval > 0) learning++;
      else fresh++;
    }
    return { matureCards: mature, learningCards: learning, newCards: fresh };
  }, [deck]);

  const totalCards = deck.length;

  const taggedForgottenWords = useMemo(() => {
    return deck.filter((c) => c.isForgotten);
  }, [deck]);

  const difficultWordsCount = useMemo(() => {
    return deck.filter(
      (c) =>
        c.isForgotten ||
        (c.difficultScore !== undefined && c.difficultScore < 0) ||
        (c.interval <= 1 && c.repetition === 0),
    ).length;
  }, [deck]);

  // Chart 1: Word Type Distribution Data
  const wordTypeData = useMemo(() => {
    const stats: Record<string, number> = {
      "Danh từ": 0,
      "Động từ": 0,
      "Tính từ": 0,
      "Ngữ pháp": 0,
      "Khác/Chưa phân loại": 0,
    };

    const processType = (type?: string) => {
      if (!type) {
        stats["Khác/Chưa phân loại"]++;
        return;
      }
      if (type.includes("Danh từ")) stats["Danh từ"]++;
      else if (type.includes("Động từ")) stats["Động từ"]++;
      else if (type.includes("Tính từ")) stats["Tính từ"]++;
      else if (type.includes("Ngữ pháp")) stats["Ngữ pháp"]++;
      else stats["Khác/Chưa phân loại"]++;
    };

    (deck || []).forEach((word) => processType(word?.wordType));
    (intensiveDeck || []).forEach((word) => processType(word?.category));

    const colors = ["#d97706", "#0284c7", "#10b981", "#e11d48", "#8b5cf6"];

    return Object.entries(stats)
      .map(([name, value], index) => ({
        name,
        value,
        color: colors[index % colors.length],
      }))
      .filter((item) => item.value > 0);
  }, [deck, intensiveDeck]);

  // Calculate Progress Stats
  const todayStr = getLocalDateString();

  // Chart 2: 7-Day Forecast Data
  const forecastData = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const dayStartTimestamps = Array.from({ length: 8 }, (_, i) => {
      const d = new Date(today);
      d.setDate(d.getDate() + i);
      return { time: d.getTime(), label: d.toLocaleDateString("vi-VN", { weekday: "short" }) };
    });

    const counts = new Array(7).fill(0);
    for (const c of deck) {
      const nextReview = c.nextReviewDate;
      if (nextReview < dayStartTimestamps[1].time) {
        counts[0]++;
      } else {
        for (let i = 1; i < 7; i++) {
          if (nextReview >= dayStartTimestamps[i].time && nextReview < dayStartTimestamps[i + 1].time) {
            counts[i]++;
            break;
          }
        }
      }
    }

    return counts.map((count, i) => ({
      date: dayStartTimestamps[i].label,
      count,
      name: "Số từ",
    }));
  }, [deck, todayStr]);

  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayStr = getLocalDateString(yesterdayDate);

  const todayStats = stats[todayStr] || {
    reviewed: 0,
    correct: 0,
    mastered: 0,
    newLearned: 0,
  };
  const yesterdayStats = stats[yesterdayStr] || {
    reviewed: 0,
    correct: 0,
    mastered: 0,
    newLearned: 0,
  };

  // Tiến độ ôn tập hôm nay
  const studiedToday = Number(todayStats.reviewed) || 0;
  const todayGoal = studiedToday + dueCards.length;
  const todayProgressRate =
    todayGoal > 0 ? Math.round((studiedToday / todayGoal) * 100) : 100;

  const reviewedDiff = (Number(todayStats.reviewed) || 0) - (Number(yesterdayStats.reviewed) || 0);
  const correctRateToday =
    todayStats.reviewed > 0
      ? Math.round(((todayStats.correct || 0) / todayStats.reviewed) * 100)
      : 0;
  const correctRateYesterday =
    yesterdayStats.reviewed > 0
      ? Math.round(((yesterdayStats.correct || 0) / yesterdayStats.reviewed) * 100)
      : 0;
  const errorRateDiff = 100 - correctRateToday - (100 - correctRateYesterday); // negative means fewer errors today

  const { studyHistoryData, totalWeekAudioListens, busiestListeningDay } = useMemo(() => {
    const history = Array.from({ length: 7 }).map((_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      const dStr = getLocalDateString(d);
      const s = stats[dStr] || {
        reviewed: 0,
        correct: 0,
        mastered: 0,
        newLearned: 0,
        freeStudyTime: 0,
        audioListens: 0,
      };
      return {
        date: d.toLocaleDateString("vi-VN", { weekday: "short" }),
        fullDate: dStr,
        audioListens: Number(s.audioListens) || 0,
        reviewed: Number(s.reviewed) || 0,
        correct: Number(s.correct) || 0,
        newLearned: Number(s.newLearned) || 0,
        freeStudyTimeMinutes: Math.ceil((Number(s.freeStudyTime) || 0) / 60),
      };
    });

    const totalAudio = history.reduce((acc, curr) => acc + curr.audioListens, 0);
    let busiest = history[0];
    for (const day of history) {
      if (day.audioListens > busiest.audioListens) busiest = day;
    }

    return {
      studyHistoryData: history,
      totalWeekAudioListens: totalAudio,
      busiestListeningDay: busiest,
    };
  }, [stats, todayStr]);

  const todayAudioListens = Number(todayStats.audioListens) || 0;

  // Calculate Sentence of the Day
  const todayForSeed = getVietnamDate();
  const seed =
    todayForSeed.getFullYear() * 10000 +
    (todayForSeed.getMonth() + 1) * 100 +
    todayForSeed.getDate();

  const sentenceOfTheDay = useMemo(() => {
    let allExamples: { word: IntensiveWord, example: IntensiveExample }[] = [];
    (intensiveDeck || []).forEach((word) => {
      if (Array.isArray(word?.examples)) {
        word.examples.forEach((ex) => {
          allExamples.push({ word, example: ex });
        });
      }
    });

    if (allExamples.length === 0) return null;

    const syncedWotdId = stats[todayStr]?.wotdId;
    if (syncedWotdId) {
      const cached = allExamples.find((c) => c.example.id === syncedWotdId);
      if (cached) {
        return cached;
      }
    }

    const unmastered = allExamples.filter(item => item.example.viToJaMastered === false);
    
    let selectedList = unmastered.length > 0 ? unmastered : allExamples;
    
    return selectedList[seed % selectedList.length];
  }, [intensiveDeck, seed, stats, todayStr]);

  const wotdAttemptedRef = React.useRef<string | null>(null);

  // Sync back to stats if WOTD changes and we have a function
  useEffect(() => {
    if (sentenceOfTheDay && onRecordWordOfTheDay && !stats[todayStr]?.wotdId) {
      const wotdId = sentenceOfTheDay.example.id;
      if (wotdAttemptedRef.current !== wotdId) {
        wotdAttemptedRef.current = wotdId;
        onRecordWordOfTheDay(wotdId);
      }
    }
  }, [sentenceOfTheDay, onRecordWordOfTheDay, stats, todayStr]);

  // Resolve existing or cached MP3 audio for Sentence of the Day
  useEffect(() => {
    let active = true;
    const resolveWotdAudio = async () => {
      if (!sentenceOfTheDay) {
        if (active) setResolvedWotdAudio(null);
        return;
      }
      const { word, example } = sentenceOfTheDay;
      const resolvedUrl = await resolveExampleAudioUrl(example, word.id, deck);
      if (!active) return;

      if (!resolvedUrl) {
        setResolvedWotdAudio({ exampleId: example.id, audioUrl: null, audioContent: null });
        return;
      }

      const content = await loadAudioContent(resolvedUrl);
      if (!active) return;
      setResolvedWotdAudio({
        exampleId: example.id,
        audioUrl: resolvedUrl,
        audioContent: content,
      });
    };

    resolveWotdAudio();
    return () => {
      active = false;
    };
  }, [
    sentenceOfTheDay?.example.id,
    sentenceOfTheDay?.example.audioUrl,
    sentenceOfTheDay?.example.hasAudio,
    sentenceOfTheDay?.word.id,
    deck,
  ]);

  const handleWotdFileUpload = async (file: File) => {
    if (!sentenceOfTheDay) return;
    const isAudioFile =
      file.type.startsWith('audio/') ||
      /\.(mp3|wav|m4a|aac|ogg|flac|webm)$/i.test(file.name || '');

    if (!isAudioFile) {
      notify.warning('Vui lòng chọn đúng file âm thanh (.mp3, .m4a, .wav...)');
      return;
    }

    if (file.size > 15 * 1024 * 1024) {
      notify.warning('File âm thanh quá lớn (tối đa 15MB).');
      return;
    }

    const { word, example } = sentenceOfTheDay;
    setIsUploadingWotdAudio(true);
    try {
      const { audioUrl: uploadedUrl, audioContent } = await uploadResilientAudio(
        file,
        example.id,
        word.id
      );

      if (onUpdateIntensiveWord) {
        const updatedExamples = (word.examples || []).map((ex) =>
          ex.id === example.id ? { ...ex, hasAudio: true, audioUrl: uploadedUrl } : ex
        );
        await onUpdateIntensiveWord(word.id, { examples: updatedExamples });
      }

      setResolvedWotdAudio({
        exampleId: example.id,
        audioUrl: uploadedUrl,
        audioContent,
        fileName: file.name,
      });

      notify.success(`Đã tải lên "${file.name}" và đang phát âm thanh!`);
      await playAudioUrl(audioContent || uploadedUrl, null, false);
    } catch (err) {
      console.error('[Dashboard] Upload WOTD MP3 failed:', err);
      notify.error('Không thể tải lên file MP3. Vui lòng thử lại.');
    } finally {
      setIsUploadingWotdAudio(false);
    }
  };

  const handleWotdInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (e.target) {
      e.target.value = '';
    }
    if (file) {
      await handleWotdFileUpload(file);
    }
  };

  const handleRemoveWotdAudio = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!sentenceOfTheDay) return;
    const { word, example } = sentenceOfTheDay;
    const targetUrl =
      (resolvedWotdAudio?.exampleId === example.id ? resolvedWotdAudio.audioUrl : null) ||
      example.audioUrl;

    if (targetUrl) {
      deleteCloudAudio(targetUrl).catch(() => {});
    }

    const cleanId = example.id.replace(/^example-/, '').replace(/^ex-/, '');
    await localforage.removeItem(`audio_intensive_${word.id}_${example.id}`).catch(() => {});
    await localforage.removeItem(`audio_intensive_${word.id}_${cleanId}`).catch(() => {});
    await localforage.removeItem(`audio_intensive_${example.id}`).catch(() => {});
    await ttsCache.removeItem(`intensive_${word.id}_${cleanId}`).catch(() => {});

    if (onUpdateIntensiveWord) {
      const updatedExamples = (word.examples || []).map((ex) =>
        ex.id === example.id ? { ...ex, hasAudio: false, audioUrl: null } : ex
      );
      await onUpdateIntensiveWord(word.id, { examples: updatedExamples });
    }

    setResolvedWotdAudio({ exampleId: example.id, audioUrl: null, audioContent: null });
    notify.info('Đã xóa file MP3 khỏi câu này.');
  };

  const activeWotdAudioUrl = sentenceOfTheDay
    ? (resolvedWotdAudio?.exampleId === sentenceOfTheDay.example.id
        ? resolvedWotdAudio.audioContent || resolvedWotdAudio.audioUrl
        : null) || sentenceOfTheDay.example.audioUrl || null
    : null;
  const activeWotdFileName =
    resolvedWotdAudio?.exampleId === sentenceOfTheDay?.example.id
      ? resolvedWotdAudio.fileName
      : undefined;


  return (
    <div className="max-w-5xl mx-auto py-4 sm:py-8 px-2 sm:px-4 w-full flex flex-col gap-6">
      {/* Search Bar */}
      <div className={`relative mb-2 transition-all ${searchQuery.trim() ? 'z-30' : 'z-0'}`}>
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
          <Search className="h-4 w-4 text-theme-primary opacity-40" />
        </div>
        <input 
          type="text" 
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Tìm kiếm tiếng Việt (có/không dấu), Hán Việt, Kanji..." 
          className="w-full bg-theme-panel border border-theme-subtle py-3 pl-10 pr-10 text-theme-primary placeholder-theme-primary/30 focus:outline-none focus:border-theme-accent transition-colors text-base sm:text-sm shadow-sm rounded-xl"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute inset-y-0 right-0 pr-3 flex items-center text-theme-primary/40 hover:text-theme-primary cursor-pointer p-2"
            title="Xóa tìm kiếm (hoặc bấm Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        )}
        {searchQuery.trim() && (
          <>
            <div 
              className="fixed inset-0 z-20 bg-black/20" 
              onClick={() => setSearchQuery('')}
            />
            {searchResults.length > 0 ? (
              <div className="absolute top-full left-0 right-0 mt-1 bg-theme-panel border border-theme-subtle shadow-2xl overflow-hidden rounded-xl max-h-[300px] overflow-y-auto z-30 divide-y divide-theme-subtle">
                {searchResults.map((res, i) => (
                  <button 
                    key={`${res.type}-${res.id}-${i}`}
                    className="w-full text-left px-4 py-3 hover:bg-theme-hover flex items-center justify-between cursor-pointer transition-colors"
                    onClick={() => {
                      setSearchQuery("");
                      if (onNavigateToWord) onNavigateToWord(res.word, res.type === 'intensive', res.id);
                    }}
                  >
                    <div className="flex flex-col min-w-0 pr-4">
                      <span className="text-sm font-serif font-bold text-theme-primary truncate">{res.word}</span>
                      <span className="text-xs text-theme-primary/60 truncate">{res.reading} {res.reading && res.meaning ? '•' : ''} {res.meaning}</span>
                    </div>
                    <span className={`shrink-0 text-[10px] font-bold px-2 py-0.5 uppercase tracking-widest rounded-md ${res.type === 'intensive' ? 'bg-[var(--badge-amber-bg)] text-[var(--badge-amber-text)] border border-[var(--badge-amber-border)]' : 'bg-[var(--badge-emerald-bg)] text-[var(--badge-emerald-text)] border border-[var(--badge-emerald-border)]'}`}>
                      {res.type === 'intensive' ? 'Chuyên sâu' : 'Từ vựng'}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="absolute top-full left-0 right-0 mt-1 bg-theme-panel border border-theme-subtle shadow-xl overflow-hidden rounded-xl px-4 py-3 z-30">
                <span className="text-xs text-theme-primary/60 italic">Không tìm thấy từ vựng nào phù hợp</span>
              </div>
            )}
          </>
        )}
      </div>
      {/* Search Bar End */}

      <div className="mb-2 text-center sm:text-left">
        <h1 className="text-3xl sm:text-4xl font-serif text-theme-accent tracking-widest mb-3 uppercase">
          Thống Kê Học Tập
        </h1>
        <p className="text-[11px] text-theme-primary opacity-50 uppercase tracking-[0.2em]">
          Tiến độ học và biểu diễn dữ liệu
        </p>
      </div>

      {/* Feature Banners Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Specialized N4 Vocabulary Banner (HanoiLink Source + Backend SRS) */}
        {onNavigateToN4Vocab && (
          <div 
            onClick={onNavigateToN4Vocab}
            className="bg-gradient-to-r from-amber-50/90 dark:from-amber-950/35 via-theme-panel to-amber-50/50 dark:to-amber-950/20 border border-amber-500/45 p-4 sm:p-5 flex flex-col justify-between gap-4 cursor-pointer hover:border-amber-600 dark:hover:border-amber-400 transition-all rounded-xl group shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-amber-500/15 border border-amber-500/40 flex items-center justify-center text-amber-700 dark:text-amber-300 group-hover:scale-110 transition-transform shrink-0 mt-0.5">
                <BookOpen className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  Nguồn HanoiLink · 424 từ N4 · Lưu Backend
                </div>
                <h3 className="text-sm sm:text-base font-bold text-theme-primary group-hover:text-amber-700 dark:group-hover:text-amber-300 transition-colors mt-1">
                  Ôn Chuyên Từ Vựng N4
                </h3>
                <p className="text-xs text-theme-primary/80 mt-1 line-clamp-2">
                  Ôn từng từ một theo 16 chủ đề N4 • Nhớ thì bỏ qua ngay • Quên tự động lặp lại khoa học.
                </p>
              </div>
            </div>
            <button 
              type="button"
              onClick={(e) => { e.stopPropagation(); onNavigateToN4Vocab(); }}
              className="px-4 py-2 bg-amber-700 group-hover:bg-amber-600 text-white text-xs font-semibold uppercase tracking-wider rounded-lg transition-colors whitespace-nowrap self-end flex items-center gap-1.5 cursor-pointer shadow"
            >
              Ôn từ vựng N4 ngay
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Forgotten Words Specialized Banner */}
        {onStartDifficultReview && (
          <div 
            onClick={onStartDifficultReview}
            className="bg-gradient-to-r from-rose-50/90 dark:from-rose-950/40 via-theme-panel to-rose-50/50 dark:to-rose-950/25 border border-rose-500/45 p-4 sm:p-5 flex flex-col justify-between gap-4 cursor-pointer hover:border-rose-600 dark:hover:border-rose-400 transition-all rounded-xl group shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-rose-500/15 border border-rose-500/40 flex items-center justify-center text-rose-700 dark:text-rose-300 group-hover:scale-110 transition-transform shrink-0 mt-0.5">
                <Flame className="w-5 h-5 fill-rose-500/25" />
              </div>
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase bg-rose-500/15 text-rose-800 dark:text-rose-300 border border-rose-500/35 rounded">
                    Khoa học Active Recall
                  </span>
                  <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-theme-base text-rose-800 dark:text-rose-300 border border-rose-500/35 rounded">
                    {taggedForgottenWords.length > 0 ? `${taggedForgottenWords.length} từ gán Quên` : `${difficultWordsCount} từ khó`}
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-bold text-theme-primary group-hover:text-rose-700 dark:group-hover:text-rose-300 transition-colors mt-1">
                  Ôn Các Từ Vựng Hay Quên
                </h3>
                <p className="text-xs text-theme-primary/80 mt-1 line-clamp-2">
                  Chu kỳ ngắt quãng ngắn Ebbinghaus • Trắc nghiệm 4 đáp án &amp; nghe MP3 • Tự động phục hồi trí nhớ khi nhớ đúng.
                </p>
              </div>
            </div>
            <button 
              onClick={(e) => { e.stopPropagation(); onStartDifficultReview(); }}
              className="px-4 py-2 bg-rose-700 group-hover:bg-rose-600 text-white text-xs font-semibold uppercase tracking-wider rounded-lg transition-colors whitespace-nowrap self-end flex items-center gap-1.5 cursor-pointer shadow"
            >
              Ôn từ hay quên ngay
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Sentence SRS Translation Banner */}
        {onStartSentenceReview && (
          <div 
            onClick={() => onStartSentenceReview("VI_TO_JA", null, false, true)}
            className="bg-gradient-to-r from-indigo-50/90 dark:from-indigo-950/40 via-theme-panel to-indigo-50/50 dark:to-indigo-950/25 border border-indigo-500/45 p-4 sm:p-5 flex flex-col justify-between gap-4 cursor-pointer hover:border-indigo-600 dark:hover:border-indigo-400 transition-all rounded-xl group shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-indigo-500/15 border border-indigo-500/40 flex items-center justify-center text-indigo-700 dark:text-indigo-300 group-hover:scale-110 transition-transform shrink-0 mt-0.5">
                <Brain className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase bg-indigo-500/15 text-indigo-800 dark:text-indigo-300 border border-indigo-500/35 rounded">
                    Khoa học SRS Ebbinghaus
                  </span>
                  <span className="px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider bg-theme-base text-theme-primary/70 border border-theme-subtle rounded">
                    MP3 Chuẩn
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-bold text-theme-primary group-hover:text-indigo-700 dark:group-hover:text-indigo-300 transition-colors mt-1">
                  Luyện Dịch Câu: Việt → Nhật
                </h3>
                <p className="text-xs text-theme-primary/80 mt-1 line-clamp-2">
                  Lấy ngẫu nhiên câu ví dụ có MP3 • Tự động lặp lại câu quên theo chu kỳ Ebbinghaus • Giảm lặp câu đã nhớ.
                </p>
              </div>
            </div>
            <button 
              onClick={(e) => { e.stopPropagation(); onStartSentenceReview("VI_TO_JA", null, false, true); }}
              className="px-4 py-2 bg-indigo-700 group-hover:bg-indigo-600 text-white text-xs font-semibold uppercase tracking-wider rounded-lg transition-colors whitespace-nowrap self-end flex items-center gap-1.5 cursor-pointer shadow"
            >
              Luyện dịch ngay
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* N4 Quiz Quick Launch Banner */}
        {onNavigateToQuiz && (
          <div 
            onClick={onNavigateToQuiz}
            className="bg-gradient-to-r from-emerald-50/90 dark:from-emerald-950/40 via-theme-panel to-emerald-50/50 dark:to-emerald-950/25 border border-emerald-500/45 p-4 sm:p-5 flex flex-col justify-between gap-4 cursor-pointer hover:border-emerald-600 dark:hover:border-emerald-400 transition-all rounded-xl group shadow-sm"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center text-emerald-700 dark:text-emerald-300 group-hover:scale-110 transition-transform shrink-0 mt-0.5">
                <CheckSquare className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 text-[10px] font-bold tracking-wider uppercase bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/35 rounded">
                    Đề thi N4
                  </span>
                </div>
                <h3 className="text-sm sm:text-base font-bold text-theme-primary group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition-colors mt-1">
                  Trắc Nghiệm Tiếng Nhật N4
                </h3>
                <p className="text-xs text-theme-primary/80 mt-1 line-clamp-2">
                  Luyện tập thể khả năng (Bài 27), trợ từ (が, しか), tự/tha động từ, ý chí, bị động kèm audio chuẩn.
                </p>
              </div>
            </div>
            <button 
              onClick={(e) => { e.stopPropagation(); onNavigateToQuiz(); }}
              className="px-4 py-2 bg-emerald-700 group-hover:bg-emerald-600 text-white text-xs font-semibold uppercase tracking-wider rounded-lg transition-colors whitespace-nowrap self-end flex items-center gap-1.5 cursor-pointer shadow"
            >
              Làm bài test
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Sentence of the Day */}
      {sentenceOfTheDay && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!isDraggingWotdAudio) setIsDraggingWotdAudio(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingWotdAudio(false);
          }}
          onDrop={async (e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDraggingWotdAudio(false);
            const file = e.dataTransfer?.files?.[0];
            if (file) {
              await handleWotdFileUpload(file);
            }
          }}
          className={`bg-theme-panel border p-5 sm:p-6 relative overflow-hidden group transition-colors ${
            isDraggingWotdAudio
              ? 'border-dashed border-2 border-theme-accent bg-theme-accent/5'
              : 'border-theme-accent'
          }`}
        >
          <input
            ref={wotdAudioInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg"
            onChange={handleWotdInputChange}
            className="sr-only"
            aria-label="Tải lên file MP3 cho câu mỗi ngày"
          />
          <div className="absolute top-0 right-0 p-2 opacity-5 pointer-events-none hidden sm:block">
            <span className="text-8xl font-serif whitespace-nowrap max-w-full overflow-hidden text-ellipsis block">
              {sentenceOfTheDay.word.word}
            </span>
          </div>
          <div className="relative z-10 flex flex-col gap-4">
            <div className="flex justify-between items-start">
              <div className="w-full">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-[10px] uppercase tracking-widest text-theme-accent flex items-center gap-2">
                    <span className="w-1.5 h-1.5 bg-theme-accent rounded-full inline-block"></span>
                    Mỗi ngày 1 câu
                  </h2>
                  <FuriganaToggle mode={furiganaMode} onChange={setFuriganaMode} />
                </div>
                
                <HighlightProvider><>
                <div className="flex items-start justify-between gap-3 mt-2">
                  <div className="flex-1 min-w-0 text-xl sm:text-2xl text-theme-primary leading-relaxed font-serif whitespace-pre-wrap">
                    {furiganaMode === 'off' ? (
                      renderExampleHighlight(
                        sentenceOfTheDay.example.sentence,
                        sentenceOfTheDay.word.word,
                        deck,
                      )
                    ) : (
                      <FuriganaSentence
                        sentence={sentenceOfTheDay.example.sentence}
                        furigana={sentenceOfTheDay.example.furigana}
                        mode={furiganaMode}
                        deck={deck}
                        autoFetch={true}
                      />
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => playAudio(e, sentenceOfTheDay.example.sentence, activeWotdAudioUrl)}
                    className={`min-h-[40px] min-w-[40px] p-2 rounded-lg border transition-colors shrink-0 mt-0.5 flex items-center justify-center cursor-pointer ${
                      activeWotdAudioUrl
                        ? 'border-theme-accent/40 bg-theme-accent/10 text-theme-accent hover:bg-theme-accent/20'
                        : 'border-theme-subtle bg-theme-base-alt text-theme-primary/50 hover:text-theme-accent hover:border-theme-accent/40'
                    }`}
                    title={activeWotdAudioUrl ? 'Nghe file MP3' : 'Chưa có MP3'}
                  >
                    <Volume2 className="w-5 h-5" />
                  </button>
                </div>

                {furiganaMode === 'off' && (
                  <div className="flex gap-3 mt-2">
                    {sentenceOfTheDay.example.reading && (
                      <span className="text-sm text-theme-primary opacity-70 italic">
                        <RelatedHighlight text={sentenceOfTheDay.example.reading} type="hiragana" />
                      </span>
                    )}
                    {sentenceOfTheDay.example.romaji && (
                      <span className="text-sm text-theme-primary opacity-50 font-serif italic">
                        <RelatedHighlight text={sentenceOfTheDay.example.romaji} type="romaji" />
                      </span>
                    )}
                  </div>
                )}
                <p className="text-base text-theme-primary/80 mt-3 leading-relaxed">
                  <HighlightVietnamese text={sentenceOfTheDay.example.translation || ""} />
                </p></></HighlightProvider>

                {/* Direct MP3 Upload & Playback Bar */}
                <div className="mt-4 pt-3.5 border-t border-theme-subtle/70 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 text-xs min-w-0">
                    {isUploadingWotdAudio ? (
                      <>
                        <Loader2 className="w-4 h-4 text-theme-accent animate-spin shrink-0" />
                        <span className="text-theme-accent font-medium">
                          Đang tải lên &amp; lưu file MP3...
                        </span>
                      </>
                    ) : activeWotdAudioUrl ? (
                      <>
                        <Music className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <span className="text-theme-primary/80 font-medium truncate max-w-[240px] sm:max-w-xs">
                          {activeWotdFileName ? `MP3: ${activeWotdFileName}` : 'Đã có file MP3 phát âm'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Music className="w-4 h-4 text-theme-muted shrink-0" />
                        <span className="text-theme-muted">
                          Kéo thả hoặc tải trực tiếp file MP3 của bạn tại đây để phát âm
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {activeWotdAudioUrl && (
                      <button
                        type="button"
                        onClick={(e) => playAudio(e, sentenceOfTheDay.example.sentence, activeWotdAudioUrl)}
                        disabled={isUploadingWotdAudio}
                        className="inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-lg bg-theme-accent text-theme-inverted hover:opacity-90 text-xs font-bold transition-opacity cursor-pointer disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5 fill-current shrink-0" />
                        <span>Nghe MP3</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        wotdAudioInputRef.current?.click();
                      }}
                      disabled={isUploadingWotdAudio}
                      className={`inline-flex items-center gap-1.5 px-3.5 min-h-[38px] rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                        activeWotdAudioUrl
                          ? 'bg-theme-base-alt border border-theme-subtle text-theme-primary hover:border-theme-accent hover:text-theme-accent'
                          : 'bg-theme-accent text-theme-inverted hover:opacity-90 font-bold'
                      }`}
                    >
                      {isUploadingWotdAudio ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Upload className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{activeWotdAudioUrl ? 'Đổi MP3' : 'Tải lên MP3'}</span>
                    </button>

                    {activeWotdAudioUrl && (
                      <button
                        type="button"
                        onClick={handleRemoveWotdAudio}
                        disabled={isUploadingWotdAudio}
                        className="inline-flex items-center justify-center min-h-[38px] min-w-[38px] px-2.5 rounded-lg border border-theme-subtle bg-theme-base-alt text-theme-primary/65 hover:text-red-600 dark:hover:text-red-400 hover:border-red-500/40 transition-colors cursor-pointer disabled:opacity-50"
                        title="Xóa file MP3 này"
                        aria-label="Xóa file MP3"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col relative overflow-hidden">
          <BookOpen className="w-6 h-6 text-theme-accent mb-4" />
          <div className="flex items-end gap-2 mb-2">
            <span className="text-4xl font-serif text-theme-primary">
              {deck.length}
            </span>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-widest text-theme-accent">
            Tổng Số Thẻ Từ
          </span>
        </div>
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <Clock className="w-6 h-6 text-red-700 dark:text-red-400 mb-4" />
          <div className="flex items-end gap-2 mb-2">
            <span className="text-4xl font-serif text-theme-primary">
              {dueCards.length}
            </span>
            <span className="text-[11px] text-theme-muted uppercase tracking-widest mb-1">
              / 150
            </span>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-widest text-red-700 dark:text-red-400">
            Cần Ôn Tập
          </span>
        </div>
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <Zap className="w-6 h-6 text-theme-accent mb-4" />
          <div className="flex items-end gap-2 mb-2">
            <span className="text-4xl font-serif text-theme-primary">
              {todayStats.newLearned || 0}
            </span>
            <span className="text-[11px] text-theme-muted uppercase tracking-widest mb-1">
              / 15
            </span>
          </div>
          <span className="text-[10px] font-semibold uppercase tracking-widest text-theme-muted">
            Thẻ Mới Đã Học
          </span>
        </div>
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <Brain className="w-6 h-6 text-theme-accent mb-4" />
          <span className="text-4xl font-serif text-theme-primary mb-2">
            {matureCards}
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-widest text-theme-accent">
            Từ Đã Khắc Sâu (&gt;21 ngày)
          </span>
        </div>
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <Target className="w-6 h-6 text-theme-accent mb-4" />
          <span className="text-4xl font-serif text-theme-primary mb-2">
            {todayProgressRate}%
          </span>
          <span className="text-[10px] font-semibold uppercase tracking-widest text-theme-accent">
            Tiến độ hôm nay
          </span>
        </div>
      </div>

      {/* Charts Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col justify-between">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <div>
              <div className="flex items-center gap-2">
                <Headphones className="w-4 h-4 text-theme-accent shrink-0" />
                <h3 className="text-[12px] font-sans font-bold text-theme-primary uppercase tracking-wider">
                  Hành vi học tập theo lượt nghe MP3 (7 ngày qua)
                </h3>
              </div>
              <p className="text-[10px] text-theme-primary/60 mt-1">
                Ghi nhận +1 mỗi khi bấm biểu tượng 🔊 Loa của câu ví dụ / từ vựng có MP3
              </p>
            </div>
            
            <div className="flex items-center gap-2 shrink-0">
              <div className="px-2.5 py-1 bg-theme-accent/15 border border-theme-accent/30 rounded-full flex items-center gap-1.5 shadow-2xs">
                <Volume2 className="w-3.5 h-3.5 text-theme-accent" />
                <span className="text-[11px] font-mono font-bold text-theme-accent">
                  Hôm nay: {todayAudioListens} lượt
                </span>
              </div>
              {totalWeekAudioListens > 0 && (
                <div className="px-2 py-1 bg-theme-base border border-theme-subtle rounded-full text-[10px] text-theme-primary/70 font-mono">
                  Tuần: {totalWeekAudioListens}
                </div>
              )}
            </div>
          </div>

          <div className="h-[250px] w-full flex-1 relative">
            <ResponsiveContainer width="100%" height={250}>
              <LineChart
                data={studyHistoryData}
                margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
              >
                <XAxis
                  dataKey="date"
                  stroke="var(--border-subtle)"
                  tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  stroke="var(--border-subtle)"
                  tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                />
                <RechartsTooltip
                  cursor={{ stroke: "var(--border-subtle)", strokeWidth: 1 }}
                  contentStyle={{
                    backgroundColor: "var(--bg-panel)",
                    borderColor: "var(--border-subtle)",
                    borderRadius: "6px",
                    boxShadow: "0 4px 12px rgba(0,0,0,0.15)",
                  }}
                  itemStyle={{ fontSize: "12px" }}
                  labelStyle={{
                    color: "var(--text-muted)",
                    fontSize: "12px",
                    marginBottom: "4px",
                    fontWeight: "bold",
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="audioListens"
                  name="Lượt nghe MP3"
                  stroke="#38bdf8"
                  strokeWidth={3}
                  dot={{ fill: "#38bdf8", r: 4 }}
                  activeDot={{ r: 6, stroke: "#38bdf8", strokeWidth: 2 }}
                />
                <Line
                  type="monotone"
                  dataKey="reviewed"
                  name="Từ vựng đã ôn"
                  stroke="var(--text-muted)"
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                  dot={{ fill: "var(--text-muted)", r: 3 }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 pt-3 border-t border-theme-subtle/60 flex items-center justify-between text-[11px] text-theme-primary/70">
            {totalWeekAudioListens > 0 ? (
              <span className="truncate">
                💡 Ngày nghe nhiều nhất: <strong className="text-theme-accent">{busiestListeningDay.date}</strong> ({busiestListeningDay.audioListens} lượt nghe)
              </span>
            ) : (
              <span className="text-theme-primary/50 italic">
                💡 Bấm biểu tượng 🔊 Loa ở câu ví dụ hoặc từ vựng để theo dõi biểu đồ học tập hàng ngày
              </span>
            )}
            <span className="text-[10px] font-mono text-theme-primary/50 shrink-0">
              Đơn vị: Lần bấm
            </span>
          </div>
        </div>

        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <h3 className="text-[11px] font-sans text-theme-primary opacity-60 tracking-widest uppercase mb-8">
            Tỉ lệ loại từ trong CSDL
          </h3>
          <div className="h-[250px] w-full flex-1 relative">
            {wordTypeData.length > 0 ? (
              <ResponsiveContainer width="100%" height={250}>
                <PieChart>
                  <Pie
                    data={wordTypeData}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={85}
                    paddingAngle={5}
                    dataKey="value"
                    stroke="none"
                  >
                    {wordTypeData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  <RechartsTooltip
                    contentStyle={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      borderRadius: "4px",
                    }}
                    itemStyle={{
                      color: "var(--text-primary)",
                      fontSize: "12px",
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs opacity-40 uppercase tracking-widest">
                Chưa có dữ liệu từ loại
              </div>
            )}
          </div>
          {wordTypeData.length > 0 && (
            <div className="flex flex-wrap justify-center gap-4 mt-4">
              {wordTypeData.map((item) => (
                <div key={item.name} className="flex items-center gap-2">
                  <div
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: item.color }}
                  />
                  <span className="text-[10px] text-theme-primary opacity-70 tracking-widest uppercase">
                    {item.name} ({item.value})
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Forecast & Free Study Time Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <h3 className="text-[11px] font-sans text-theme-primary opacity-60 tracking-widest uppercase mb-6">
            Lịch trình ôn tập (7 ngày tới)
          </h3>
          <div className="h-[250px] w-full flex-1 mt-6 relative">
            {deck.length > 0 ? (
              <ResponsiveContainer width="100%" height={250}>
                <BarChart
                  data={forecastData}
                  margin={{ top: 0, right: 0, left: -20, bottom: 0 }}
                >
                  <XAxis
                    dataKey="date"
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip
                    cursor={{ fill: "var(--bg-hover)" }}
                    contentStyle={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      borderRadius: "4px",
                    }}
                    itemStyle={{ color: "#c5a059", fontSize: "12px" }}
                    labelStyle={{
                      color: "var(--text-muted)",
                      fontSize: "12px",
                      marginBottom: "4px",
                    }}
                  />
                  <Bar
                    dataKey="count"
                    name="Số từ"
                    fill="var(--accent)"
                    radius={[2, 2, 0, 0]}
                    maxBarSize={40}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs opacity-40 uppercase tracking-widest">
                Chưa có dữ liệu
              </div>
            )}
          </div>
        </div>

        <div className="bg-theme-panel p-6 border border-theme-subtle flex flex-col">
          <h3 className="text-[11px] font-sans text-theme-primary opacity-60 tracking-widest uppercase mb-6">
            Thời gian học nhồi (7 ngày qua)
          </h3>
          <div className="h-[250px] w-full flex-1 mt-6 relative">
            {studyHistoryData.some((d) => d.freeStudyTimeMinutes > 0) ? (
              <ResponsiveContainer width="100%" height={250}>
                <BarChart
                  data={studyHistoryData}
                  margin={{ top: 0, right: 0, left: -20, bottom: 0 }}
                >
                  <XAxis
                    dataKey="date"
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 10 }}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip
                    cursor={{ fill: "var(--bg-hover)" }}
                    contentStyle={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      borderRadius: "4px",
                    }}
                    itemStyle={{ color: "#4a90e2", fontSize: "12px" }}
                    labelStyle={{
                      color: "var(--text-muted)",
                      fontSize: "12px",
                      marginBottom: "4px",
                    }}
                  />
                  <Bar
                    dataKey="freeStudyTimeMinutes"
                    name="Phút"
                    fill="#4a90e2"
                    radius={[2, 2, 0, 0]}
                    maxBarSize={40}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs opacity-40 uppercase tracking-widest text-theme-primary text-center px-4">
                Bạn chưa học nhồi trong 7 ngày qua.
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="bg-gradient-to-b from-theme-panel to-theme-base/80 border border-theme-subtle rounded-3xl p-6 sm:p-10 text-center relative overflow-hidden shadow-xl mt-2">
        {/* Subtle decorative glow */}
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-96 h-32 bg-theme-accent/10 blur-3xl pointer-events-none rounded-full" />

        {/* Status Header */}
        <div className="relative z-10 flex flex-col items-center mb-6">
          <div className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-3 shadow-md ${
            isDue 
              ? 'bg-amber-500/15 border border-amber-500/40 text-amber-700 dark:text-amber-300' 
              : 'bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
          }`}>
            {isDue ? <Flame className="w-7 h-7 stroke-[2.2]" /> : <CheckCircle2 className="w-7 h-7 stroke-[2.2]" />}
          </div>

          <h2 className="text-2xl sm:text-3xl font-serif font-bold text-theme-primary mb-2 tracking-tight">
            {isDue ? (
              <span>Cần ôn tập hôm nay: <strong className="text-theme-accent">{dueCards.length} từ vựng</strong></span>
            ) : (
              <span>Tuyệt vời! Bạn đã hoàn thành các từ cần ôn</span>
            )}
          </h2>

          <p className="text-theme-primary/70 max-w-xl mx-auto text-xs sm:text-sm leading-relaxed">
            {isDue
              ? "Ứng dụng thuật toán ngắt quãng (Spaced Repetition) để củng cố trí nhớ dài hạn vào đúng thời điểm bạn sắp quên."
              : deck.length === 0
                ? "Kho từ vựng trống. Hãy bắt đầu thêm từ mới hoặc nhập file Excel để bắt đầu học nhé!"
                : "Không còn từ vựng nào đến hạn ôn hôm nay. Bạn có thể luyện tập tự do hoặc ôn câu âm thanh bên dưới."}
          </p>
        </div>

        {/* Leftover cards pill if available */}
        {leftoverNewCards > 0 && (
          <div className="mb-8 w-full flex justify-center relative z-10">
            <div className="bg-theme-hover/80 border border-theme-subtle inline-flex items-center gap-2 px-4 py-2 rounded-full shadow-xs">
              <span className="w-2 h-2 rounded-full bg-theme-accent animate-pulse" />
              <span className="text-xs text-theme-primary/80">
                Đang có <strong className="text-theme-accent font-bold">{leftoverNewCards} từ mới</strong> chờ bạn khám phá vào ngày mai!
              </span>
            </div>
          </div>
        )}

        {/* Study Actions Container (div:nth-of-type(2)) */}
        <div className="flex flex-col gap-6 items-center relative z-10 w-full max-w-3xl mx-auto">
          {/* Primary Action Button (button:nth-of-type(1)) */}
          {isDue ? (
            <button
              onClick={onStartReview}
              className="relative group w-full sm:w-auto min-w-0 sm:min-w-[340px] px-5 sm:px-12 py-4 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold text-sm sm:text-base tracking-wide rounded-2xl shadow-xl shadow-theme-accent/20 hover:shadow-2xl hover:shadow-theme-accent/30 hover:scale-[1.02] active:scale-[0.98] transition-all duration-300 flex items-center justify-between sm:justify-center gap-3 sm:gap-4 cursor-pointer overflow-hidden border border-theme-strong/30"
            >
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-black/15 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                </div>
                <div className="text-left">
                  <div className="uppercase tracking-wider font-extrabold text-xs sm:text-sm leading-tight">
                    Bắt đầu phiên ôn tập
                  </div>
                  <div className="text-[11px] font-normal opacity-90 leading-tight mt-0.5">
                    Thuật toán ghi nhớ ngắt quãng SRS
                  </div>
                </div>
              </div>
              <span className="text-xs font-mono bg-black/20 text-theme-inverted px-3 py-1.5 rounded-xl font-bold border border-black/15 flex items-center gap-1.5 shrink-0">
                <span className="w-2 h-2 rounded-full bg-emerald-300 animate-pulse" />
                {dueCards.length} từ
              </span>
            </button>
          ) : (
            <button
              onClick={onNavigateAdd}
              className="w-full sm:w-auto px-8 sm:px-12 py-3.5 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold text-xs sm:text-sm uppercase tracking-wider rounded-2xl shadow-md hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center justify-center gap-2.5 cursor-pointer border border-theme-strong/30"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span>Thêm từ vựng mới vào kho</span>
            </button>
          )}

          {/* Secondary Study Modes Grid */}
          <div className="w-full pt-4 border-t border-theme-subtle/80">
            <div className="text-[11px] font-bold text-theme-primary/50 uppercase tracking-widest mb-3 text-center sm:text-left">
              Chế độ học &amp; luyện tập bổ trợ
            </div>
            
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 w-full text-left">
              {deck.length > 0 && onStartShortStudy && (
                <button
                  type="button"
                  onClick={onStartShortStudy}
                  className="p-3.5 rounded-xl border border-theme-subtle bg-theme-panel/70 hover:bg-theme-hover hover:border-theme-accent/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400 group-hover:scale-110 transition-transform shrink-0">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                      Học ngắn 5 phút
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Củng cố nhanh 5 từ hay quên nhất
                    </div>
                  </div>
                </button>
              )}

              {deck.length > 0 && onStartFreeStudy && (
                <button
                  type="button"
                  onClick={onStartFreeStudy}
                  className="p-3.5 rounded-xl border border-theme-subtle bg-theme-panel/70 hover:bg-theme-hover hover:border-theme-accent/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-400 group-hover:scale-110 transition-transform shrink-0">
                    <RotateCcw className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                      Ôn tập tự do (Học nhồi)
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Luyện trắc nghiệm không tính SRS
                    </div>
                  </div>
                </button>
              )}

              {deck.length > 0 && onStartDifficultReview && (
                <button
                  type="button"
                  onClick={onStartDifficultReview}
                  className="p-3.5 rounded-xl border border-rose-500/35 bg-rose-50/85 dark:bg-rose-950/20 hover:bg-rose-100/80 dark:hover:bg-rose-950/35 hover:border-rose-500/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 group-hover:scale-110 transition-transform shrink-0">
                    <Flame className="w-4 h-4 fill-rose-500/25" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold text-rose-800 group-hover:text-rose-950 dark:text-rose-300 dark:group-hover:text-rose-200 group-hover:underline">
                        Ôn các từ hay quên
                      </span>
                      {taggedForgottenWords.length > 0 && (
                        <span className="text-[10px] font-bold px-1.5 py-0.2 rounded-full bg-rose-500/20 text-rose-800 dark:text-rose-300 border border-rose-500/35">
                          {taggedForgottenWords.length} từ
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Khoa học Active Recall &amp; phục hồi trí nhớ
                    </div>
                  </div>
                </button>
              )}

              {onStartSentenceReview && (
                <button
                  type="button"
                  onClick={() => onStartSentenceReview("JA_TO_VI", null, false, true)}
                  className="p-3.5 rounded-xl border border-theme-subtle bg-theme-panel/70 hover:bg-theme-hover hover:border-theme-accent/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-purple-500/15 text-purple-700 dark:text-purple-300 group-hover:scale-110 transition-transform shrink-0">
                    <Headphones className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                      Ôn ngẫu nhiên MP3 (Nhật → Việt)
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Nghe hiểu phản xạ câu tiếng Nhật
                    </div>
                  </div>
                </button>
              )}

              {onStartSentenceReview && (
                <button
                  type="button"
                  onClick={() => onStartSentenceReview("VI_TO_JA", null, false, true)}
                  className="p-3.5 rounded-xl border border-indigo-500/35 bg-indigo-50/85 dark:bg-indigo-950/20 hover:bg-indigo-100/80 dark:hover:bg-indigo-950/35 hover:border-indigo-500/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 group-hover:scale-110 transition-transform shrink-0">
                    <Brain className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-xs font-bold text-indigo-800 group-hover:text-indigo-950 dark:text-indigo-300 dark:group-hover:text-indigo-200 group-hover:underline">
                        Dịch câu Khoa học SRS (Việt → Nhật)
                      </span>
                      <span className="text-[9px] font-bold px-1.5 py-0.2 rounded-sm bg-indigo-500/20 text-indigo-800 dark:text-indigo-300 border border-indigo-500/35 uppercase tracking-widest">
                        Ebbinghaus
                      </span>
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Lấy ngẫu nhiên ví dụ có MP3 • Lặp lại câu quên theo khoa học
                    </div>
                  </div>
                </button>
              )}

              {onNavigateToQuiz && (
                <button
                  type="button"
                  onClick={onNavigateToQuiz}
                  className="p-3.5 rounded-xl border border-emerald-500/35 bg-emerald-50/85 dark:bg-emerald-950/20 hover:bg-emerald-100/80 dark:hover:bg-emerald-950/35 hover:border-emerald-500/60 transition-all flex items-start gap-3 cursor-pointer group text-left shadow-xs"
                >
                  <div className="p-2 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 group-hover:scale-110 transition-transform shrink-0">
                    <CheckSquare className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-emerald-800 group-hover:text-emerald-950 dark:text-emerald-300 dark:group-hover:text-emerald-200 group-hover:underline">
                      Trắc nghiệm N4 (Đề thi)
                    </div>
                    <div className="text-[11px] text-theme-primary/80 truncate mt-0.5">
                      Bài test ngữ pháp &amp; từ vựng N4
                    </div>
                  </div>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
