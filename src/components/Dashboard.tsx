import React, { useMemo, useEffect, useState, useRef } from "react";
import { playAudioUrl, deleteCloudAudio, ttsCache } from '../utils/playTTS';
import { resolveExampleAudioUrl, loadAudioContent, uploadResilientAudio } from '../utils/audioRegistry';
import localforage from 'localforage';
import heroWashiImg from '../assets/images/hero_washi_study_1798535923419.jpg';
import { KanjiCard, IntensiveWord, IntensiveExample, FuriganaMode } from "../types";
import { UserStats } from "../hooks/useStudyStats";
import { getLocalDateString, getVietnamDate } from "../lib/dateUtils";
import { renderExampleHighlight, RelatedHighlight, HighlightProvider, HighlightVietnamese } from "../utils/highlight";
import { notify } from "../utils/feedback";
import { FuriganaSentence, FuriganaToggle } from "./FuriganaSentence";
import { usePersistentState } from "../hooks/usePersistentState";
import { CelebrationBurst } from "./CelebrationBurst";
import { scoreKanjiCardMatch, scoreIntensiveWordMatch } from "../utils/searchMatcher";
import {
  BookOpen,
  Brain,
  Zap,
  Target,
  Search,
  X,
  ChevronRight,
  Volume2,
  CheckSquare,
  Sparkles,
  Play,
  Flame,
  CheckCircle2,
  Headphones,
  RotateCcw,
  Upload,
  Loader2,
  Trash2,
  Award,
  Trophy,
  Plus,
  Calendar,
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
  onNavigateToListening?: () => void;
}

const DAILY_GOAL_OPTIONS = [20, 40, 60, 80];

interface AchievementBadge {
  id: string;
  kanji: string;
  title: string;
  desc: string;
  progressText: string;
  unlocked: boolean;
}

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
  onNavigateToListening,
}: DashboardProps) {
  const [furiganaMode, setFuriganaMode] = usePersistentState<FuriganaMode>('app_furigana_mode', 'always');
  const [dailyGoalTarget, setDailyGoalTarget] = usePersistentState<number>('app_daily_goal', 40);
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearchQuery = React.useDeferredValue(searchQuery);
  const [selectedBadgeId, setSelectedBadgeId] = useState<string | null>(null);
  const [showGoalCelebration, setShowGoalCelebration] = useState(false);

  const searchResults = useMemo(() => {
    const q = deferredSearchQuery.trim();
    if (!q) return [];

    const scoredResults: {
      type: 'normal' | 'intensive';
      word: string;
      reading: string;
      meaning: string;
      id: string;
      score: number;
    }[] = [];

    for (const c of deck) {
      const match = scoreKanjiCardMatch(c, q);
      if (match.matched) {
        scoredResults.push({
          type: 'normal',
          word: c.kanji,
          reading: c.reading,
          meaning: c.meaning,
          id: c.id,
          score: match.score,
        });
      }
    }

    for (const c of intensiveDeck) {
      const match = scoreIntensiveWordMatch(c, q);
      if (match.matched) {
        scoredResults.push({
          type: 'intensive',
          word: c.word,
          reading: c.reading || '',
          meaning: c.explanation || '',
          id: c.id,
          score: match.score,
        });
      }
    }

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

  const isDue = dueCards.length > 0;
  const totalCards = deck.length;

  // Single-pass mastery tier calculation
  const { matureCards, consolidatingCards, learningCards, newCards } = useMemo(() => {
    let mature = 0;
    let consolidating = 0;
    let learning = 0;
    let fresh = 0;
    for (const c of deck) {
      if (c.interval >= 21) mature++;
      else if (c.interval >= 7) consolidating++;
      else if (c.interval > 0) learning++;
      else fresh++;
    }
    return {
      matureCards: mature,
      consolidatingCards: consolidating,
      learningCards: learning,
      newCards: fresh,
    };
  }, [deck]);

  const taggedForgottenWords = useMemo(() => deck.filter((c) => c.isForgotten), [deck]);

  const difficultWordsCount = useMemo(() => {
    return deck.filter(
      (c) =>
        c.isForgotten ||
        (c.difficultScore !== undefined && c.difficultScore < 0) ||
        (c.interval <= 1 && c.repetition === 0)
    ).length;
  }, [deck]);

  const todayStr = getLocalDateString();
  const yesterdayDate = new Date();
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayStr = getLocalDateString(yesterdayDate);

  const todayStats = stats[todayStr] || {
    reviewed: 0,
    correct: 0,
    mastered: 0,
    newLearned: 0,
    audioListens: 0,
  };
  const yesterdayStats = stats[yesterdayStr] || {
    reviewed: 0,
    correct: 0,
    mastered: 0,
    newLearned: 0,
    audioListens: 0,
  };

  const studiedToday = Number(todayStats.reviewed) || 0;
  const todayAudioListens = Number(todayStats.audioListens) || 0;
  const goalTarget = DAILY_GOAL_OPTIONS.includes(dailyGoalTarget) ? dailyGoalTarget : 40;
  const goalPercent = Math.min(100, Math.round((studiedToday / goalTarget) * 100));
  const goalCompleted = studiedToday >= goalTarget;

  const correctRateToday =
    studiedToday > 0 ? Math.round(((Number(todayStats.correct) || 0) / studiedToday) * 100) : 0;
  const correctRateYesterday =
    (Number(yesterdayStats.reviewed) || 0) > 0
      ? Math.round(((Number(yesterdayStats.correct) || 0) / Number(yesterdayStats.reviewed)) * 100)
      : 0;
  const accuracyDelta =
    studiedToday > 0 && (Number(yesterdayStats.reviewed) || 0) > 0
      ? correctRateToday - correctRateYesterday
      : null;

  // Compute real streak & total active days from stats
  const { streakDays, totalActiveDays, bestStreak } = useMemo(() => {
    const isActive = (s?: UserStats[string]) =>
      Boolean(
        s &&
          ((Number(s.reviewed) || 0) > 0 ||
            (Number(s.newLearned) || 0) > 0 ||
            (Number(s.audioListens) || 0) > 0)
      );

    // Current streak (start from today if active, otherwise yesterday so streak stays alive during the day)
    let streak = 0;
    const cursor = new Date();
    cursor.setHours(0, 0, 0, 0);
    if (!isActive(stats[getLocalDateString(cursor)])) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (isActive(stats[getLocalDateString(cursor)])) {
      streak++;
      cursor.setDate(cursor.getDate() - 1);
    }

    // Total active days & best streak across recorded stats
    const activeDates = Object.keys(stats)
      .filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && isActive(stats[k]))
      .sort();

    let maxStreak = 0;
    let running = 0;
    let prevTime: number | null = null;
    for (const dStr of activeDates) {
      const [y, m, d] = dStr.split('-').map(Number);
      const t = new Date(y, m - 1, d).getTime();
      if (prevTime !== null && Math.round((t - prevTime) / 86400000) === 1) {
        running++;
      } else {
        running = 1;
      }
      if (running > maxStreak) maxStreak = running;
      prevTime = t;
    }

    return {
      streakDays: streak,
      totalActiveDays: activeDates.length,
      bestStreak: Math.max(maxStreak, streak),
    };
  }, [stats, todayStr]);

  // 7-day study & listening history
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
      const reviewed = Number(s.reviewed) || 0;
      const audioListens = Number(s.audioListens) || 0;
      const newLearned = Number(s.newLearned) || 0;
      return {
        date: d.toLocaleDateString("vi-VN", { weekday: "short" }),
        shortDay: i === 6 ? 'Nay' : d.toLocaleDateString("vi-VN", { weekday: "narrow" }),
        fullDate: dStr,
        audioListens,
        reviewed,
        correct: Number(s.correct) || 0,
        newLearned,
        isToday: i === 6,
        active: reviewed > 0 || newLearned > 0 || audioListens > 0,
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

  // Celebrate daily goal once per day
  useEffect(() => {
    if (!goalCompleted) return;
    const key = `app_goal_celebrated_${todayStr}`;
    try {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, '1');
        setShowGoalCelebration(true);
        const timer = window.setTimeout(() => setShowGoalCelebration(false), 4500);
        return () => window.clearTimeout(timer);
      }
    } catch {
      // Ignore storage quota issues
    }
  }, [goalCompleted, todayStr]);

  const replayGoalCelebration = () => {
    setShowGoalCelebration(false);
    window.setTimeout(() => setShowGoalCelebration(true), 20);
    window.setTimeout(() => setShowGoalCelebration(false), 4500);
  };

  // Real achievement badges derived from actual data
  const badges: AchievementBadge[] = useMemo(() => {
    const accuracyEligible = studiedToday >= 10 && correctRateToday >= 85;
    return [
      {
        id: 'first-day',
        kanji: '初',
        title: 'Khởi đầu',
        desc: 'Có ít nhất 1 ngày học tiếng Nhật',
        progressText: `${Math.min(totalActiveDays, 1)} / 1 ngày`,
        unlocked: totalActiveDays >= 1,
      },
      {
        id: 'streak-3',
        kanji: '三',
        title: 'Nhịp điệu 3 ngày',
        desc: 'Duy trì chuỗi học 3 ngày liên tiếp',
        progressText: `${Math.min(bestStreak, 3)} / 3 ngày`,
        unlocked: bestStreak >= 3,
      },
      {
        id: 'streak-7',
        kanji: '七',
        title: 'Kiên trì 7 ngày',
        desc: 'Giữ vững thói quen học 1 tuần liền',
        progressText: `${Math.min(bestStreak, 7)} / 7 ngày`,
        unlocked: bestStreak >= 7,
      },
      {
        id: 'streak-30',
        kanji: '月',
        title: 'Bền bỉ 30 ngày',
        desc: 'Chuỗi học ấn tượng suốt một tháng',
        progressText: `${Math.min(bestStreak, 30)} / 30 ngày`,
        unlocked: bestStreak >= 30,
      },
      {
        id: 'mature-50',
        kanji: '熟',
        title: '50 từ thành thạo',
        desc: 'Đưa 50 thẻ từ lên mốc nhớ ≥21 ngày',
        progressText: `${Math.min(matureCards, 50)} / 50 từ`,
        unlocked: matureCards >= 50,
      },
      {
        id: 'mature-100',
        kanji: '百',
        title: '100 từ thành thạo',
        desc: 'Khắc sâu dài hạn 100 thẻ từ vựng',
        progressText: `${Math.min(matureCards, 100)} / 100 từ`,
        unlocked: matureCards >= 100,
      },
      {
        id: 'sharp-mind',
        kanji: '正',
        title: 'Phản xạ chuẩn',
        desc: 'Đạt ≥85% chính xác với ít nhất 10 từ hôm nay',
        progressText: studiedToday >= 10 ? `${correctRateToday}% chính xác` : `${studiedToday} / 10 từ hôm nay`,
        unlocked: accuracyEligible,
      },
      {
        id: 'listener',
        kanji: '耳',
        title: 'Tai nghe nhạy',
        desc: 'Nghe ≥20 lượt phát âm MP3 trong 7 ngày',
        progressText: `${Math.min(totalWeekAudioListens, 20)} / 20 lượt`,
        unlocked: totalWeekAudioListens >= 20,
      },
    ];
  }, [totalActiveDays, bestStreak, matureCards, studiedToday, correctRateToday, totalWeekAudioListens]);

  const unlockedCount = badges.filter((b) => b.unlocked).length;
  const selectedBadge = badges.find((b) => b.id === selectedBadgeId) || null;

  // Chart: Word Type Distribution
  const wordTypeData = useMemo(() => {
    const counts: Record<string, number> = {
      "Danh từ": 0,
      "Động từ": 0,
      "Tính từ": 0,
      "Ngữ pháp": 0,
      "Khác": 0,
    };

    const processType = (type?: string) => {
      if (!type) {
        counts["Khác"]++;
        return;
      }
      if (type.includes("Danh từ")) counts["Danh từ"]++;
      else if (type.includes("Động từ")) counts["Động từ"]++;
      else if (type.includes("Tính từ")) counts["Tính từ"]++;
      else if (type.includes("Ngữ pháp")) counts["Ngữ pháp"]++;
      else counts["Khác"]++;
    };

    (deck || []).forEach((word) => processType(word?.wordType));
    (intensiveDeck || []).forEach((word) => processType(word?.category));

    const colors = ["#b42318", "#2a6f97", "#15663e", "#c27c12", "#6d597a"];
    return Object.entries(counts)
      .map(([name, value], index) => ({
        name,
        value,
        color: colors[index % colors.length],
      }))
      .filter((item) => item.value > 0);
  }, [deck, intensiveDeck]);

  // Chart: 7-Day Review Forecast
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
      date: i === 0 ? "Hôm nay" : dayStartTimestamps[i].label,
      count,
      name: "Số từ",
    }));
  }, [deck, todayStr]);

  // Sentence of the Day
  const todayForSeed = getVietnamDate();
  const seed =
    todayForSeed.getFullYear() * 10000 +
    (todayForSeed.getMonth() + 1) * 100 +
    todayForSeed.getDate();

  const sentenceOfTheDay = useMemo(() => {
    const allExamples: { word: IntensiveWord; example: IntensiveExample }[] = [];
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
      if (cached) return cached;
    }

    const unmastered = allExamples.filter((item) => item.example.viToJaMastered === false);
    const selectedList = unmastered.length > 0 ? unmastered : allExamples;
    return selectedList[seed % selectedList.length];
  }, [intensiveDeck, seed, stats, todayStr]);

  const wotdAttemptedRef = useRef<string | null>(null);
  useEffect(() => {
    if (sentenceOfTheDay && onRecordWordOfTheDay && !stats[todayStr]?.wotdId) {
      const wotdId = sentenceOfTheDay.example.id;
      if (wotdAttemptedRef.current !== wotdId) {
        wotdAttemptedRef.current = wotdId;
        onRecordWordOfTheDay(wotdId);
      }
    }
  }, [sentenceOfTheDay, onRecordWordOfTheDay, stats, todayStr]);

  // Resolve MP3 audio for Sentence of the Day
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

  const playAudio = async (e: React.MouseEvent, _text: string, audioUrl?: string | null) => {
    e.stopPropagation();
    const playable =
      (resolvedWotdAudio?.exampleId === sentenceOfTheDay?.example.id
        ? resolvedWotdAudio.audioContent || resolvedWotdAudio.audioUrl
        : null) || audioUrl;

    if (playable) {
      const el = await playAudioUrl(playable, null, false);
      if (!el && sentenceOfTheDay) {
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
    notify.warning('Mục này chưa có file MP3. Hãy bấm "Tải lên MP3" để tải file của bạn.');
  };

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
    if (e.target) e.target.value = '';
    if (file) await handleWotdFileUpload(file);
  };

  const handleRemoveWotdAudio = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!sentenceOfTheDay) return;
    const { word, example } = sentenceOfTheDay;
    const targetUrl =
      (resolvedWotdAudio?.exampleId === example.id ? resolvedWotdAudio.audioUrl : null) ||
      example.audioUrl;

    if (targetUrl) deleteCloudAudio(targetUrl).catch(() => {});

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

  const hour = getVietnamDate().getHours();
  const greeting =
    hour < 11 ? 'Chào buổi sáng' : hour < 18 ? 'Chào buổi chiều' : 'Chào buổi tối';

  const masterySegments = useMemo(() => {
    const safeTotal = Math.max(totalCards, 1);
    return [
      {
        label: 'Mới',
        sub: 'Chưa học',
        count: newCards,
        pct: Math.round((newCards / safeTotal) * 100),
        color: '#a39784',
      },
      {
        label: 'Đang học',
        sub: '1–6 ngày',
        count: learningCards,
        pct: Math.round((learningCards / safeTotal) * 100),
        color: '#c27c12',
      },
      {
        label: 'Củng cố',
        sub: '7–20 ngày',
        count: consolidatingCards,
        pct: Math.round((consolidatingCards / safeTotal) * 100),
        color: '#2a6f97',
      },
      {
        label: 'Thành thạo',
        sub: '≥21 ngày',
        count: matureCards,
        pct: Math.round((matureCards / safeTotal) * 100),
        color: '#15663e',
      },
    ];
  }, [totalCards, newCards, learningCards, consolidatingCards, matureCards]);

  return (
    <div className="max-w-5xl mx-auto py-4 sm:py-6 px-2 sm:px-4 w-full flex flex-col gap-6 sm:gap-7">
      {showGoalCelebration && (
        <CelebrationBurst active={true} showStamp={false} />
      )}

      {/* 1. Hero Banner — Warm Washi Editorial & Single Dominant CTA */}
      <section className="relative rounded-2xl overflow-hidden border border-theme-subtle shadow-sm min-h-[220px] sm:min-h-[248px] flex items-center bg-gradient-to-br from-[#f6efe2] to-[#eadcc6] dark:from-[#1b1c1f] dark:to-[#141518]">
        <img
          src={heroWashiImg}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-right select-none pointer-events-none"
        />
        {/* Theme-aware scrim ensures strong WCAG AA contrast in both light and dark modes */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#f7f2e8]/95 via-[#f7f2e8]/85 to-[#f7f2e8]/30 dark:from-[#121417]/94 dark:via-[#121417]/84 dark:to-[#121417]/40"
        />

        <div className="relative z-10 w-full p-5 sm:p-8 lg:p-10 flex flex-col md:flex-row md:items-center md:justify-between gap-5 sm:gap-6">
          <div className="max-w-xl">
            <div className="flex items-center gap-3 mb-3">
              <span className="hanko-seal w-8 h-8 text-xs select-none" aria-hidden="true">
                日々
              </span>
              <span className="text-xs font-semibold tracking-wide text-theme-accent">
                {greeting} · {todayForSeed.toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'numeric' })}
              </span>
            </div>

            <h1 className="text-2xl sm:text-4xl font-serif font-bold text-[#1f1a16] dark:text-[#f5f0e6] leading-tight tracking-tight text-balance">
              {isDue
                ? `Hôm nay có ${dueCards.length} từ đến hạn ôn`
                : totalCards === 0
                  ? 'Bắt đầu kho từ vựng tiếng Nhật của bạn'
                  : 'Tuyệt vời — bạn đã ôn xong bài đến hạn'}
            </h1>

            <p className="text-sm text-[#4f4539] dark:text-[#c7c0b5] mt-2.5 leading-relaxed max-w-lg">
              {isDue
                ? 'Ôn đúng lúc sắp quên giúp ghi nhớ sâu hơn với ít thời gian hơn. Bắt đầu một phiên ngắn ngay nhé.'
                : totalCards === 0
                  ? 'Thêm thẻ Kanji đầu tiên hoặc nhập nhanh từ file Excel để khởi động lịch ôn tập ngắt quãng.'
                  : 'Bạn đã hoàn tất lượt ôn hôm nay. Giữ nhịp bằng cách luyện dịch câu hoặc làm một bài trắc nghiệm N4.'}
            </p>

            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-3 mt-5">
              {isDue ? (
                <button
                  type="button"
                  onClick={onStartReview}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 min-h-[50px] sm:min-h-[44px] py-3 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-semibold text-sm shadow-md shadow-theme-accent/20 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current shrink-0" />
                  <span>Bắt đầu ôn ngay</span>
                  <span className="tabular-nums opacity-90 pl-2 ml-0.5 border-l border-white/25 font-mono text-xs">
                    {dueCards.length} từ
                  </span>
                </button>
              ) : onNavigateToN4Vocab && totalCards > 0 ? (
                <button
                  type="button"
                  onClick={onNavigateToN4Vocab}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2.5 px-6 min-h-[50px] sm:min-h-[44px] py-3 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-semibold text-sm shadow-md transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer"
                >
                  <BookOpen className="w-4 h-4 shrink-0" />
                  <span>Luyện từ vựng N4</span>
                  <ChevronRight className="w-4 h-4 shrink-0" />
                </button>
              ) : (
                onNavigateAdd && (
                  <button
                    type="button"
                    onClick={onNavigateAdd}
                    className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 min-h-[50px] sm:min-h-[44px] py-3 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-semibold text-sm shadow-md transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 active:scale-[0.98] cursor-pointer"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Thêm từ vựng mới</span>
                  </button>
                )
              )}

              {leftoverNewCards > 0 && (
                <span className="text-xs font-medium text-[#5a4e41] dark:text-[#bdb4a7]">
                  Còn <strong className="tabular-nums text-theme-accent">{leftoverNewCards}</strong> từ mới chờ ngày mai
                </span>
              )}
            </div>
          </div>

          {/* Right compact completed hanko stamp when daily goal is reached */}
          {goalCompleted && (
            <button
              type="button"
              onClick={replayGoalCelebration}
              title="Bấm để xem lại hiệu ứng chúc mừng"
              className="self-start md:self-center flex flex-col items-center gap-1.5 cursor-pointer group shrink-0"
            >
              <span className="hanko-seal-solid w-16 h-16 text-xl tracking-tight group-hover:scale-105 transition-transform animate-hanko-stamp">
                達成
              </span>
              <span className="text-[11px] font-semibold text-theme-accent">
                Đạt mục tiêu ngày
              </span>
            </button>
          )}
        </div>
      </section>

      {/* 2. Quick Search Bar */}
      <div className={`relative ${searchQuery.trim() ? 'z-30' : 'z-10'}`}>
        <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none">
          <Search className="h-4 w-4 text-theme-muted" />
        </div>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Tra nhanh Kanji, Hán Việt, hoặc nghĩa tiếng Việt..."
          className="w-full bg-theme-panel border border-theme-subtle py-3 pl-10 pr-10 text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent transition-colors text-sm shadow-2xs rounded-xl"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute inset-y-0 right-0 min-w-[44px] flex items-center justify-center text-theme-muted hover:text-theme-primary cursor-pointer"
            title="Xóa tìm kiếm"
          >
            <X className="w-4 h-4" />
          </button>
        )}
        {searchQuery.trim() && (
          <>
            <div className="fixed inset-0 z-20 bg-black/20" onClick={() => setSearchQuery('')} />
            {searchResults.length > 0 ? (
              <div className="absolute top-full left-0 right-0 mt-1.5 bg-theme-panel border border-theme-subtle shadow-xl overflow-hidden rounded-xl max-h-[300px] overflow-y-auto z-30 divide-y divide-theme-subtle">
                {searchResults.map((res, i) => (
                  <button
                    key={`${res.type}-${res.id}-${i}`}
                    type="button"
                    className="w-full text-left px-4 py-3 hover:bg-theme-hover flex items-center justify-between cursor-pointer transition-colors"
                    onClick={() => {
                      setSearchQuery("");
                      if (onNavigateToWord) onNavigateToWord(res.word, res.type === 'intensive', res.id);
                    }}
                  >
                    <div className="flex flex-col min-w-0 pr-4">
                      <span className="text-sm font-serif font-bold text-theme-primary truncate">{res.word}</span>
                      <span className="text-xs text-theme-muted truncate">
                        {res.reading} {res.reading && res.meaning ? '·' : ''} {res.meaning}
                      </span>
                    </div>
                    <span className="shrink-0 text-[11px] font-medium text-theme-muted">
                      {res.type === 'intensive' ? 'Chuyên sâu' : 'Từ vựng'}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="absolute top-full left-0 right-0 mt-1.5 bg-theme-panel border border-theme-subtle shadow-lg rounded-xl px-4 py-3 z-30">
                <span className="text-xs text-theme-muted italic">Không tìm thấy từ vựng nào phù hợp</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* 3. Motivation Strip — 4 Balanced KPIs (Streak, Daily Goal, Accuracy, Mastery) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Streak + 7-day Rhythm */}
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-xs font-medium text-theme-muted">Chuỗi ngày học</div>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-3xl font-serif font-bold tabular-nums text-theme-primary">
                  {streakDays}
                </span>
                <span className="text-xs text-theme-muted">ngày</span>
              </div>
            </div>
            <Flame className={`w-5 h-5 ${streakDays > 0 ? 'text-theme-accent fill-theme-accent/20' : 'text-theme-muted/50'}`} />
          </div>

          <div className="flex items-center justify-between gap-1 pt-2 border-t border-theme-subtle/70">
            {studyHistoryData.map((day) => (
              <div key={day.fullDate} className="flex flex-col items-center gap-1" title={`${day.fullDate}: ${day.reviewed} từ, ${day.audioListens} lượt nghe`}>
                <span
                  className={`w-3.5 h-3.5 rounded-sm transition-colors ${
                    day.active
                      ? 'bg-theme-accent'
                      : 'bg-theme-base-alt border border-theme-subtle'
                  } ${day.isToday ? 'ring-1 ring-theme-accent ring-offset-1 ring-offset-theme-panel' : ''}`}
                />
                <span className={`text-[10px] ${day.isToday ? 'font-bold text-theme-accent' : 'text-theme-muted'}`}>
                  {day.shortDay}
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Editable Daily Goal Progress */}
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-medium text-theme-muted">Mục tiêu hôm nay</div>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-3xl font-serif font-bold tabular-nums text-theme-primary">
                  {studiedToday}
                </span>
                <span className="text-sm tabular-nums text-theme-muted">/ {goalTarget}</span>
              </div>
            </div>
            {goalCompleted ? (
              <CheckCircle2 className="w-5 h-5 text-theme-success shrink-0" />
            ) : (
              <Target className="w-5 h-5 text-theme-accent shrink-0" />
            )}
          </div>

          <div>
            <div className="h-2 w-full bg-theme-base-alt rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-500 ease-out"
                style={{
                  width: `${goalPercent}%`,
                  backgroundColor: goalCompleted ? 'var(--text-success)' : 'var(--accent)',
                }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 mt-2.5">
              <span className="text-[11px] font-medium tabular-nums text-theme-muted">
                {goalCompleted ? 'Hoàn thành!' : `${goalPercent}%`}
              </span>
              <div className="flex items-center gap-1" role="group" aria-label="Chọn mục tiêu mỗi ngày">
                {DAILY_GOAL_OPTIONS.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => setDailyGoalTarget(opt)}
                    className={`px-1.5 py-0.5 text-[10px] tabular-nums rounded cursor-pointer transition-colors ${
                      goalTarget === opt
                        ? 'bg-theme-accent text-theme-inverted font-semibold'
                        : 'text-theme-muted hover:bg-theme-hover'
                    }`}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Today Accuracy */}
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-xs font-medium text-theme-muted">Độ chính xác hôm nay</div>
              <div className="flex items-baseline gap-1 mt-1">
                <span className="text-3xl font-serif font-bold tabular-nums text-theme-primary">
                  {studiedToday > 0 ? `${correctRateToday}%` : '—'}
                </span>
              </div>
            </div>
            <Sparkles className="w-5 h-5 text-theme-accent shrink-0" />
          </div>
          <div className="text-xs text-theme-muted pt-2 border-t border-theme-subtle/70">
            {accuracyDelta !== null ? (
              <span className="tabular-nums">
                {accuracyDelta >= 0 ? `Tăng +${accuracyDelta}%` : `Giảm ${accuracyDelta}%`} so với hôm qua
              </span>
            ) : studiedToday > 0 ? (
              <span className="tabular-nums">
                Đúng {Number(todayStats.correct) || 0}/{studiedToday} lượt ôn
              </span>
            ) : (
              <span>Chưa có lượt ôn hôm nay</span>
            )}
          </div>
        </div>

        {/* Mature Mastery */}
        <div className="bg-theme-panel border border-theme-subtle rounded-2xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-xs font-medium text-theme-muted">Đã thành thạo</div>
              <div className="flex items-baseline gap-1.5 mt-1">
                <span className="text-3xl font-serif font-bold tabular-nums text-theme-primary">
                  {matureCards}
                </span>
                <span className="text-sm tabular-nums text-theme-muted">/ {totalCards}</span>
              </div>
            </div>
            <Brain className="w-5 h-5 text-theme-success shrink-0" />
          </div>
          <div className="text-xs text-theme-muted pt-2 border-t border-theme-subtle/70 tabular-nums">
            {totalCards > 0
              ? `${Math.round((matureCards / totalCards) * 100)}% kho từ nhớ ≥21 ngày`
              : 'Chưa có thẻ từ nào'}
          </div>
        </div>
      </section>

      {/* 4. Quick Launch Study Modes */}
      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-lg font-serif font-bold text-theme-primary">
            Bắt đầu nhanh
          </h2>
          <span className="text-xs text-theme-muted">Chọn chế độ bạn muốn tập trung</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {/* Card 1: Ôn Kanji */}
          <button
            type="button"
            onClick={onStartReview}
            className="text-left bg-theme-panel border border-theme-subtle hover:border-theme-accent/60 rounded-2xl p-5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 shadow-2xs hover:shadow-md cursor-pointer group flex flex-col justify-between gap-4"
          >
            <div>
              <div className="w-10 h-10 rounded-xl bg-theme-accent/10 text-theme-accent flex items-center justify-center mb-3.5">
                <Play className="w-4 h-4 fill-current ml-0.5" />
              </div>
              <h3 className="text-sm font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                Ôn Kanji SRS
              </h3>
              <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                Lặp lại ngắt quãng các thẻ đến hạn ghi nhớ.
              </p>
            </div>
            <div className="text-xs font-semibold text-theme-accent flex items-center justify-between pt-2 border-t border-theme-subtle/70">
              <span className="tabular-nums">{dueCards.length} từ cần ôn</span>
              <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
            </div>
          </button>

          {/* Card 2: Từ vựng N4 */}
          {onNavigateToN4Vocab && (
            <button
              type="button"
              onClick={onNavigateToN4Vocab}
              className="text-left bg-theme-panel border border-theme-subtle hover:border-theme-accent/60 rounded-2xl p-5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 shadow-2xs hover:shadow-md cursor-pointer group flex flex-col justify-between gap-4"
            >
              <div>
                <div className="w-10 h-10 rounded-xl bg-amber-500/12 text-amber-700 dark:text-amber-300 flex items-center justify-center mb-3.5">
                  <BookOpen className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                  Từ vựng N4
                </h3>
                <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                  424 từ chia theo 16 chủ đề thực tế HanoiLink.
                </p>
              </div>
              <div className="text-xs font-semibold text-theme-muted group-hover:text-theme-accent flex items-center justify-between pt-2 border-t border-theme-subtle/70 transition-colors">
                <span>16 chủ đề</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {/* Card 3: Dịch câu SRS */}
          {onStartSentenceReview && (
            <button
              type="button"
              onClick={() => onStartSentenceReview("VI_TO_JA", null, false, true)}
              className="text-left bg-theme-panel border border-theme-subtle hover:border-theme-accent/60 rounded-2xl p-5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 shadow-2xs hover:shadow-md cursor-pointer group flex flex-col justify-between gap-4"
            >
              <div>
                <div className="w-10 h-10 rounded-xl bg-sky-500/12 text-sky-700 dark:text-sky-300 flex items-center justify-center mb-3.5">
                  <Brain className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                  Dịch câu SRS
                </h3>
                <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                  Việt → Nhật kèm MP3, tự lặp lại câu chưa vững.
                </p>
              </div>
              <div className="text-xs font-semibold text-theme-muted group-hover:text-theme-accent flex items-center justify-between pt-2 border-t border-theme-subtle/70 transition-colors">
                <span>Luyện phản xạ</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}

          {/* Card 4: Trắc nghiệm N4 */}
          {onNavigateToQuiz && (
            <button
              type="button"
              onClick={onNavigateToQuiz}
              className="text-left bg-theme-panel border border-theme-subtle hover:border-theme-accent/60 rounded-2xl p-5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] hover:-translate-y-0.5 shadow-2xs hover:shadow-md cursor-pointer group flex flex-col justify-between gap-4"
            >
              <div>
                <div className="w-10 h-10 rounded-xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 flex items-center justify-center mb-3.5">
                  <CheckSquare className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-theme-primary group-hover:text-theme-accent transition-colors">
                  Trắc nghiệm N4
                </h3>
                <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                  Bộ đề ngữ pháp, trợ từ, thể khả năng &amp; vô tận.
                </p>
              </div>
              <div className="text-xs font-semibold text-theme-muted group-hover:text-theme-accent flex items-center justify-between pt-2 border-t border-theme-subtle/70 transition-colors">
                <span>Làm bài test</span>
                <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
              </div>
            </button>
          )}
        </div>

        {/* Quiet secondary study modes row */}
        {deck.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {onStartShortStudy && (
              <button
                type="button"
                onClick={onStartShortStudy}
                className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-theme-base-alt/70 hover:bg-theme-hover text-xs font-medium text-theme-primary transition-colors cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span className="truncate">Học ngắn 5 phút</span>
              </button>
            )}
            {onStartDifficultReview && (
              <button
                type="button"
                onClick={onStartDifficultReview}
                className="flex items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-theme-base-alt/70 hover:bg-theme-hover text-xs font-medium text-theme-primary transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Flame className="w-3.5 h-3.5 text-theme-accent shrink-0" />
                  <span className="truncate">Từ hay quên</span>
                </span>
                <span className="tabular-nums text-[11px] text-theme-accent font-semibold shrink-0">
                  {taggedForgottenWords.length > 0 ? taggedForgottenWords.length : difficultWordsCount}
                </span>
              </button>
            )}
            {onNavigateToListening ? (
              <button
                type="button"
                onClick={onNavigateToListening}
                className="flex items-center gap-2.5 px-4 min-h-[44px] sm:min-h-0 py-2.5 rounded-xl bg-theme-base-alt/70 hover:bg-theme-hover text-xs font-medium text-theme-primary transition-colors cursor-pointer"
              >
                <Headphones className="w-3.5 h-3.5 text-theme-accent shrink-0" />
                <span className="truncate">Nghe &amp; Chọn nghĩa</span>
              </button>
            ) : onStartSentenceReview && (
              <button
                type="button"
                onClick={() => onStartSentenceReview("JA_TO_VI", null, false, true)}
                className="flex items-center gap-2.5 px-4 min-h-[44px] sm:min-h-0 py-2.5 rounded-xl bg-theme-base-alt/70 hover:bg-theme-hover text-xs font-medium text-theme-primary transition-colors cursor-pointer"
              >
                <Headphones className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                <span className="truncate">Nghe câu (Nhật → Việt)</span>
              </button>
            )}
            {onStartFreeStudy && (
              <button
                type="button"
                onClick={onStartFreeStudy}
                className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-theme-base-alt/70 hover:bg-theme-hover text-xs font-medium text-theme-primary transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-theme-muted shrink-0" />
                <span className="truncate">Ôn tập tự do (Học nhồi)</span>
              </button>
            )}
          </div>
        )}
      </section>

      {/* 5. Sentence of the Day — Warm Reading Card */}
      {sentenceOfTheDay && (
        <section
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
            if (file) await handleWotdFileUpload(file);
          }}
          className={`bg-theme-panel rounded-2xl border p-5 sm:p-7 transition-colors ${
            isDraggingWotdAudio
              ? 'border-dashed border-2 border-theme-accent bg-theme-accent/5'
              : 'border-theme-subtle'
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

          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2.5">
              <Calendar className="w-4 h-4 text-theme-accent shrink-0" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-theme-accent">
                Mỗi ngày 1 câu
              </h2>
              <span className="text-xs text-theme-muted hidden sm:inline">
                · {sentenceOfTheDay.word.word}
              </span>
            </div>
            <FuriganaToggle mode={furiganaMode} onChange={setFuriganaMode} />
          </div>

          <HighlightProvider>
            <>
              <div className="flex items-start justify-between gap-4">
                <div className="flex-1 min-w-0 text-xl sm:text-2xl text-theme-japanese leading-relaxed font-serif whitespace-pre-wrap">
                  {furiganaMode === 'off' ? (
                    renderExampleHighlight(
                      sentenceOfTheDay.example.sentence,
                      sentenceOfTheDay.word.word,
                      deck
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
                  className={`min-h-[42px] min-w-[42px] rounded-xl border transition-colors shrink-0 flex items-center justify-center cursor-pointer ${
                    activeWotdAudioUrl
                      ? 'border-theme-accent/40 bg-theme-accent/10 text-theme-accent hover:bg-theme-accent/20'
                      : 'border-theme-subtle bg-theme-base-alt text-theme-muted hover:text-theme-accent hover:border-theme-accent/40'
                  }`}
                  title={activeWotdAudioUrl ? 'Nghe file MP3' : 'Chưa có MP3'}
                >
                  <Volume2 className="w-5 h-5" />
                </button>
              </div>

              {furiganaMode === 'off' && (sentenceOfTheDay.example.reading || sentenceOfTheDay.example.romaji) && (
                <div className="flex flex-wrap gap-3 mt-2 text-sm text-theme-muted italic">
                  {sentenceOfTheDay.example.reading && (
                    <RelatedHighlight text={sentenceOfTheDay.example.reading} type="hiragana" />
                  )}
                  {sentenceOfTheDay.example.romaji && (
                    <span className="font-serif opacity-80">
                      <RelatedHighlight text={sentenceOfTheDay.example.romaji} type="romaji" />
                    </span>
                  )}
                </div>
              )}

              <p className="text-sm sm:text-base text-theme-primary/85 mt-3 leading-relaxed">
                <HighlightVietnamese text={sentenceOfTheDay.example.translation || ""} />
              </p>
            </>
          </HighlightProvider>

          {/* Compact MP3 Audio Bar */}
          <div className="mt-5 pt-4 border-t border-theme-subtle/70 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 text-xs min-w-0 text-theme-muted">
              {isUploadingWotdAudio ? (
                <>
                  <Loader2 className="w-4 h-4 text-theme-accent animate-spin shrink-0" />
                  <span className="text-theme-accent font-medium">Đang tải lên &amp; lưu MP3...</span>
                </>
              ) : activeWotdAudioUrl ? (
                <>
                  <Headphones className="w-4 h-4 text-theme-success shrink-0" />
                  <span className="truncate max-w-[240px] sm:max-w-xs text-theme-primary/80">
                    {activeWotdFileName ? `MP3: ${activeWotdFileName}` : 'Đã gắn file MP3 phát âm'}
                  </span>
                </>
              ) : (
                <>
                  <Volume2 className="w-4 h-4 text-theme-muted shrink-0" />
                  <span>Kéo thả hoặc tải lên file MP3 để luyện nghe câu này</span>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {activeWotdAudioUrl && (
                <button
                  type="button"
                  onClick={(e) => playAudio(e, sentenceOfTheDay.example.sentence, activeWotdAudioUrl)}
                  disabled={isUploadingWotdAudio}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] sm:min-h-[36px] rounded-lg bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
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
                className="inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[42px] sm:min-h-[36px] rounded-lg border border-theme-subtle bg-theme-base-alt hover:border-theme-accent hover:text-theme-accent text-theme-primary text-xs font-medium transition-colors cursor-pointer disabled:opacity-50"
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
                  className="inline-flex items-center justify-center min-h-[42px] min-w-[42px] sm:min-h-[36px] sm:min-w-[36px] rounded-lg border border-theme-subtle bg-theme-base-alt text-theme-muted hover:text-theme-danger hover:border-theme-danger/40 transition-colors cursor-pointer disabled:opacity-50"
                  title="Xóa file MP3 này"
                  aria-label="Xóa file MP3"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </section>
      )}

      {/* 6. Level Mastery Progress & Achievement Badges */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Mastery Tiers */}
        <div className="lg:col-span-5 bg-theme-panel border border-theme-subtle rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-5">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Award className="w-4 h-4 text-theme-accent" />
              <h2 className="text-base font-serif font-bold text-theme-primary">
                Tiến độ từng cấp độ
              </h2>
            </div>
            <p className="text-xs text-theme-muted">
              Phân bố {totalCards} thẻ từ theo khoảng cách ôn nhớ SRS
            </p>
          </div>

          {/* Segmented Horizontal Bar */}
          <div className="h-3.5 w-full rounded-full overflow-hidden flex bg-theme-base-alt">
            {totalCards > 0 ? (
              masterySegments.map((seg) =>
                seg.count > 0 ? (
                  <div
                    key={seg.label}
                    style={{
                      width: `${(seg.count / totalCards) * 100}%`,
                      backgroundColor: seg.color,
                    }}
                    title={`${seg.label}: ${seg.count} từ (${seg.pct}%)`}
                    className="h-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-500 first:rounded-l-full last:rounded-r-full"
                  />
                ) : null
              )
            ) : (
              <div className="w-full h-full bg-theme-base-alt" />
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            {masterySegments.map((seg) => (
              <div key={seg.label} className="flex items-start gap-2.5">
                <span
                  className="w-2.5 h-2.5 rounded-full mt-1.5 shrink-0"
                  style={{ backgroundColor: seg.color }}
                />
                <div className="min-w-0">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-lg font-serif font-bold tabular-nums text-theme-primary">
                      {seg.count}
                    </span>
                    <span className="text-[11px] tabular-nums text-theme-muted">
                      {totalCards > 0 ? `${seg.pct}%` : '0%'}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-theme-primary/90">{seg.label}</div>
                  <div className="text-[11px] text-theme-muted">{seg.sub}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Achievement Badges */}
        <div className="lg:col-span-7 bg-theme-panel border border-theme-subtle rounded-2xl p-5 sm:p-6 flex flex-col gap-4">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-center gap-2">
              <Trophy className="w-4 h-4 text-theme-accent" />
              <h2 className="text-base font-serif font-bold text-theme-primary">
                Huy hiệu thành tích
              </h2>
            </div>
            <span className="text-xs font-semibold tabular-nums text-theme-muted">
              {unlockedCount} / {badges.length} đã mở
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {badges.map((badge) => {
              const isSelected = selectedBadgeId === badge.id;
              return (
                <button
                  key={badge.id}
                  type="button"
                  onClick={() => setSelectedBadgeId(isSelected ? null : badge.id)}
                  className={`flex flex-col items-center text-center p-3 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                    badge.unlocked
                      ? 'bg-theme-base-alt/90 hover:bg-theme-hover text-theme-primary'
                      : 'bg-theme-base/70 text-theme-muted opacity-65 hover:opacity-90'
                  } ${isSelected ? 'ring-1 ring-theme-accent' : ''}`}
                >
                  <span
                    className={`w-10 h-10 mb-2 flex items-center justify-center font-serif font-bold text-lg select-none ${
                      badge.unlocked
                        ? 'hanko-seal'
                        : 'rounded-lg border border-dashed border-theme-strong/40 text-theme-muted'
                    }`}
                  >
                    {badge.kanji}
                  </span>
                  <span className="text-xs font-semibold leading-tight line-clamp-2">
                    {badge.title}
                  </span>
                  <span className="text-[10px] tabular-nums text-theme-muted mt-1">
                    {badge.unlocked ? 'Đã đạt' : badge.progressText}
                  </span>
                </button>
              );
            })}
          </div>

          {selectedBadge && (
            <div className="px-3.5 py-2.5 rounded-xl bg-theme-base-alt text-xs text-theme-primary/90 flex items-center justify-between gap-3">
              <span>
                <strong className="font-semibold">{selectedBadge.title}:</strong> {selectedBadge.desc}
              </span>
              <span className="tabular-nums font-semibold text-theme-accent shrink-0">
                {selectedBadge.unlocked ? 'Đã hoàn thành' : selectedBadge.progressText}
              </span>
            </div>
          )}
        </div>
      </section>

      {/* 7. Analytics Charts Section */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Audio & Review Activity (7 days) */}
        <div className="bg-theme-panel p-5 sm:p-6 border border-theme-subtle rounded-2xl flex flex-col justify-between">
          <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-bold text-theme-primary">
                Hoạt động 7 ngày qua
              </h3>
              <p className="text-xs text-theme-muted mt-0.5">
                Lượt nghe MP3 và số từ vựng đã ôn mỗi ngày
              </p>
            </div>
            <div className="text-xs font-medium tabular-nums text-theme-muted">
              Hôm nay: <strong className="text-theme-accent">{todayAudioListens}</strong> · Tuần: <strong>{totalWeekAudioListens}</strong> lượt nghe
            </div>
          </div>

          <div className="h-[230px] w-full flex-1 relative">
            <ResponsiveContainer width="100%" height={230}>
              <LineChart data={studyHistoryData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <XAxis
                  dataKey="date"
                  stroke="var(--border-subtle)"
                  tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                />
                <YAxis
                  stroke="var(--border-subtle)"
                  tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                  tickLine={false}
                  axisLine={false}
                  allowDecimals={false}
                />
                <RechartsTooltip
                  cursor={{ stroke: "var(--border-subtle)", strokeWidth: 1 }}
                  contentStyle={{
                    backgroundColor: "var(--bg-panel)",
                    borderColor: "var(--border-subtle)",
                    borderRadius: "10px",
                    boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
                  }}
                  itemStyle={{ fontSize: "12px" }}
                  labelStyle={{ color: "var(--text-muted)", fontSize: "12px", fontWeight: 600 }}
                />
                <Line
                  type="monotone"
                  dataKey="audioListens"
                  name="Lượt nghe MP3"
                  stroke="#2a6f97"
                  strokeWidth={2.5}
                  dot={{ fill: "#2a6f97", r: 3.5 }}
                  activeDot={{ r: 5.5 }}
                />
                <Line
                  type="monotone"
                  dataKey="reviewed"
                  name="Từ đã ôn"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  strokeDasharray="4 4"
                  dot={{ fill: "var(--accent)", r: 3 }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="mt-3 pt-3 border-t border-theme-subtle/70 text-xs text-theme-muted">
            {totalWeekAudioListens > 0 ? (
              <span>
                Ngày nghe nhiều nhất: <strong className="text-theme-primary">{busiestListeningDay.date}</strong> (<span className="tabular-nums">{busiestListeningDay.audioListens}</span> lượt)
              </span>
            ) : (
              <span>Bấm loa ở câu ví dụ hoặc từ vựng để bắt đầu ghi nhận lượt nghe.</span>
            )}
          </div>
        </div>

        {/* 7-Day Review Forecast */}
        <div className="bg-theme-panel p-5 sm:p-6 border border-theme-subtle rounded-2xl flex flex-col">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-theme-primary">
              Lịch ôn 7 ngày tới
            </h3>
            <p className="text-xs text-theme-muted mt-0.5">
              Số từ dự kiến đến hạn ôn tập theo chu kỳ SRS
            </p>
          </div>
          <div className="h-[230px] w-full flex-1 relative">
            {deck.length > 0 ? (
              <ResponsiveContainer width="100%" height={230}>
                <BarChart data={forecastData} margin={{ top: 10, right: 6, left: -20, bottom: 0 }}>
                  <XAxis
                    dataKey="date"
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip
                    cursor={{ fill: "var(--bg-hover)" }}
                    contentStyle={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      borderRadius: "10px",
                    }}
                    itemStyle={{ color: "var(--accent)", fontSize: "12px" }}
                    labelStyle={{ color: "var(--text-muted)", fontSize: "12px", fontWeight: 600 }}
                  />
                  <Bar dataKey="count" name="Số từ" fill="var(--accent)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-theme-muted">
                Chưa có dữ liệu lịch ôn
              </div>
            )}
          </div>
        </div>

        {/* Word Type Distribution */}
        <div className="bg-theme-panel p-5 sm:p-6 border border-theme-subtle rounded-2xl flex flex-col">
          <div className="mb-3">
            <h3 className="text-sm font-bold text-theme-primary">
              Phân loại từ vựng
            </h3>
            <p className="text-xs text-theme-muted mt-0.5">
              Tỷ trọng các nhóm từ trong kho dữ liệu
            </p>
          </div>
          <div className="h-[220px] w-full flex-1 relative">
            {wordTypeData.length > 0 ? (
              <ResponsiveContainer width="100%" height={220}>
                <PieChart>
                  <Pie
                    data={wordTypeData}
                    cx="50%"
                    cy="50%"
                    innerRadius={56}
                    outerRadius={82}
                    paddingAngle={4}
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
                      borderRadius: "10px",
                    }}
                    itemStyle={{ color: "var(--text-primary)", fontSize: "12px" }}
                  />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-theme-muted">
                Chưa có dữ liệu từ loại
              </div>
            )}
          </div>
          {wordTypeData.length > 0 && (
            <div className="flex flex-wrap justify-center gap-x-4 gap-y-1.5 mt-2">
              {wordTypeData.map((item) => (
                <div key={item.name} className="flex items-center gap-1.5 text-xs text-theme-muted">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: item.color }} />
                  <span>{item.name}</span>
                  <span className="tabular-nums font-semibold text-theme-primary">{item.value}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Free Study Time */}
        <div className="bg-theme-panel p-5 sm:p-6 border border-theme-subtle rounded-2xl flex flex-col">
          <div className="mb-4">
            <h3 className="text-sm font-bold text-theme-primary">
              Thời gian học tự do (7 ngày qua)
            </h3>
            <p className="text-xs text-theme-muted mt-0.5">
              Tổng số phút ôn tập nhồi ngoài lịch SRS
            </p>
          </div>
          <div className="h-[220px] w-full flex-1 relative">
            {studyHistoryData.some((d) => d.freeStudyTimeMinutes > 0) ? (
              <ResponsiveContainer width="100%" height={220}>
                <BarChart data={studyHistoryData} margin={{ top: 10, right: 6, left: -20, bottom: 0 }}>
                  <XAxis
                    dataKey="date"
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                  />
                  <YAxis
                    stroke="var(--border-subtle)"
                    tick={{ fill: "var(--text-muted)", fontSize: 11 }}
                    tickLine={false}
                    axisLine={false}
                    allowDecimals={false}
                  />
                  <RechartsTooltip
                    cursor={{ fill: "var(--bg-hover)" }}
                    contentStyle={{
                      backgroundColor: "var(--bg-panel)",
                      borderColor: "var(--border-subtle)",
                      borderRadius: "10px",
                    }}
                    itemStyle={{ color: "#2a6f97", fontSize: "12px" }}
                    labelStyle={{ color: "var(--text-muted)", fontSize: "12px", fontWeight: 600 }}
                  />
                  <Bar
                    dataKey="freeStudyTimeMinutes"
                    name="Phút"
                    fill="#2a6f97"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={36}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-xs text-theme-muted text-center px-4">
                Bạn chưa học tự do trong 7 ngày qua.
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
