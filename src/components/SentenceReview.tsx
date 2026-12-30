import { usePersistentState } from '../hooks/usePersistentState';
import { playTTS, playAudioUrl } from '../utils/playTTS';
import { notify } from '../utils/feedback';
import localforage from 'localforage';
import { auth, db } from '../lib/firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import Markdown from 'react-markdown';
import React, { useState, useEffect, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { X, ArrowRight, ArrowLeft, Eye, Pen, Lightbulb, Volume2, Copy, Shuffle, Check, Trophy, RotateCcw, Sparkles, Upload, Trash2, Play, Pause, Brain, Clock, HelpCircle, VolumeX, Info, Flame } from "lucide-react";
import { IntensiveExample, IntensiveWord, KanjiCard } from "../types";
import { renderExampleHighlight, RelatedHighlight, HighlightProvider, HighlightVietnamese } from "../utils/highlight";
import { CelebrationBurst } from "./CelebrationBurst";

const fileToBase64 = (file: File): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = (error) => reject(error);
  });
};

interface SentenceReviewProps {
  deck: IntensiveWord[];
  mainDeck?: KanjiCard[];
  mode: "JA_TO_VI" | "VI_TO_JA";
  forceAll?: boolean;
  isRandom?: boolean;
  onClose: () => void;
  onUpdateWord?: (id: string, updates: Partial<IntensiveWord | KanjiCard | any>) => void;
  onRecordReview?: (isCorrect: boolean) => void;
}

interface ExampleWithWord extends IntensiveExample {
  word: string;
  wordId: string;
  sessionRepeat?: boolean;
  sessionRepeatCount?: number;
}

export const SentenceReview: React.FC<SentenceReviewProps> = ({
  deck,
  mainDeck,
  mode,
  forceAll,
  isRandom = false,
  onClose,
  onUpdateWord,
  onRecordReview,
}) => {
  const [examples, setExamples] = useState<ExampleWithWord[]>([]);
  const [currentIndexRaw, setCurrentIndex] = usePersistentState(`app_sentencereview_currentIndex_${mode}`, 0);
  
  // Dedicated state for card flipping - ALWAYS starts false (Front card first!)
  const [isCardFlipped, setIsCardFlipped] = useState(false);
  const [randomCurrentIndex, setRandomCurrentIndex] = useState(0);
  const [userTranslation, setUserTranslation] = useState("");
  const [sessionStats, setSessionStats] = useState({ correct: 0, wrong: 0, total: 0, requeuedCount: 0 });
  const [isSessionFinished, setIsSessionFinished] = useState(false);
  const [autoPlayAudio, setAutoPlayAudio] = usePersistentState('app_sentencereview_autoplay_audio', true);
  const [audioOnlyFilter, setAudioOnlyFilter] = usePersistentState('app_sentencereview_audio_only', true);
  const [showScienceModal, setShowScienceModal] = useState(false);
  const [requeuedNotice, setRequeuedNotice] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'sentence-front' | 'sentence-back' | 'word' | null>(null);

  const currentIndex = isRandom
    ? (examples.length > 0 ? Math.min(randomCurrentIndex, examples.length - 1) : 0)
    : (examples.length > 0 ? Math.min(currentIndexRaw, examples.length - 1) : 0);

  const showAnswer = isCardFlipped;
  const setShowAnswer = (val: boolean) => {
    setIsCardFlipped(val);
  };
  const [isInitialized, setIsInitialized] = useState(false);

  // Clear any legacy persistent flipped state on mount
  useEffect(() => {
    try {
      localStorage.removeItem('app_sentencereview_flippedState');
    } catch (_) {}
  }, []);

  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0); // 0 to 100
  const [audioCurrentTime, setAudioCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const activeAudioRef = React.useRef<HTMLAudioElement | null>(null);

  const formatAudioTime = (sec: number) => {
    if (!sec || isNaN(sec)) return "0:00";
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${s < 10 ? '0' : ''}${s}`;
  };

  const handleSeekAudio = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!activeAudioRef.current || !activeAudioRef.current.duration) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const pct = Math.max(0, Math.min(1, clickX / rect.width));
    activeAudioRef.current.currentTime = pct * activeAudioRef.current.duration;
    setAudioProgress(pct * 100);
    setAudioCurrentTime(activeAudioRef.current.currentTime);
  };

  useEffect(() => {
    const handleAudioStarted = (e: any) => {
      const audio: HTMLAudioElement = e.detail?.audio;
      if (!audio) return;
      activeAudioRef.current = audio;
      setIsPlayingAudio(true);
      setAudioProgress(0);
      setAudioCurrentTime(0);

      const onTimeUpdate = () => {
        if (audio.duration && !isNaN(audio.duration) && audio.duration > 0) {
          setAudioDuration(audio.duration);
          setAudioCurrentTime(audio.currentTime);
          setAudioProgress(Math.min(100, (audio.currentTime / audio.duration) * 100));
        }
      };

      const onLoadedMetadata = () => {
        if (audio.duration && !isNaN(audio.duration)) {
          setAudioDuration(audio.duration);
        }
      };

      const onEnded = () => {
        setIsPlayingAudio(false);
        setAudioProgress(100);
        setTimeout(() => {
          setAudioProgress(0);
          setAudioCurrentTime(0);
        }, 500);
      };

      const onPause = () => {
        setIsPlayingAudio(false);
      };

      const onPlay = () => {
        setIsPlayingAudio(true);
      };

      audio.addEventListener('timeupdate', onTimeUpdate);
      audio.addEventListener('loadedmetadata', onLoadedMetadata);
      audio.addEventListener('ended', onEnded);
      audio.addEventListener('pause', onPause);
      audio.addEventListener('play', onPlay);
    };

    window.addEventListener('app-audio-started', handleAudioStarted);
    return () => {
      window.removeEventListener('app-audio-started', handleAudioStarted);
      if (activeAudioRef.current) {
        try {
          activeAudioRef.current.pause();
          activeAudioRef.current.currentTime = 0;
        } catch (_) {}
      }
    };
  }, []);

  // When index or mode changes, reset flip and translation and stop any active audio
  useEffect(() => {
    setIsCardFlipped(false);
    setUserTranslation("");
    if (activeAudioRef.current) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.currentTime = 0;
      } catch (_) {}
      activeAudioRef.current = null;
    }
    setIsPlayingAudio(false);
    setAudioProgress(0);
    setAudioCurrentTime(0);
    setAudioDuration(0);
  }, [currentIndex, mode]);

  const handleTTS = async (text: string, e?: React.MouseEvent) => {
    if (e) {
      e.stopPropagation();
      e.preventDefault();
    }
    
    // Toggle pause/stop if audio is actively playing
    if (activeAudioRef.current && isPlayingAudio && !activeAudioRef.current.paused) {
      try {
        activeAudioRef.current.pause();
        activeAudioRef.current.currentTime = 0;
      } catch (_) {}
      setIsPlayingAudio(false);
      setAudioProgress(0);
      setAudioCurrentTime(0);
      return;
    }

    // Check if we have an example with audio
    const currentExample = examples[currentIndex];
    
    if (currentExample && (currentExample.audioUrl || currentExample.hasAudio)) {
        try {
            let urlToPlay = null;
            if (currentExample.audioUrl) {
                if (currentExample.audioUrl.startsWith('firestore:') && auth.currentUser) {
                    const audioId = currentExample.audioUrl.split(':')[1];
                    const docSnap = await getDoc(doc(db, 'global_audio', audioId));
                    if (docSnap.exists()) {
                        urlToPlay = docSnap.data().data;
                    }
                } else {
                    urlToPlay = currentExample.audioUrl;
                }
            } else if (currentExample.hasAudio) {
                const blob = await localforage.getItem<Blob>(`audio_intensive_${currentExample.wordId}_${currentExample.id}`);
                if (blob) {
                    urlToPlay = URL.createObjectURL(blob);
                }
            }
            
            if (urlToPlay) {
                if (activeAudioRef.current) {
                  try {
                    activeAudioRef.current.pause();
                    activeAudioRef.current.currentTime = 0;
                  } catch (_) {}
                }
                await playAudioUrl(urlToPlay, text || currentExample?.sentence);
                return;
            }
        } catch (err) {
            console.error("Failed to load/play audio", err);
        }
    }
    
    // Tuyệt đối không phát bằng bộ phát âm thanh mặc định của Google nếu chưa có file mp3 hoàn chỉnh
    if (e) {
      notify.warning('Câu ví dụ này chưa có file âm thanh MP3 hoàn chỉnh. Bạn hãy bấm vào nút "Sửa câu" để tải lên file MP3.');
    }
  };
  
  const [isEditing, setIsEditing] = useState(false);
  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const [previewAudioBlobUrl, setPreviewAudioBlobUrl] = useState<string | null>(null);
  const editAudioInputRef = React.useRef<HTMLInputElement>(null);

  const [editData, setEditData] = useState<{
    sentence: string;
    reading: string;
    romaji: string;
    translation: string;
    audioUrl: string | null;
    hasAudio: boolean;
  }>({
    sentence: "",
    reading: "",
    romaji: "",
    translation: "",
    audioUrl: null,
    hasAudio: false,
  });

  useEffect(() => {
    const handleTTSGenerated = (e: any) => {
      const { text, audioUrl } = e.detail;
      if (!text || !audioUrl) return;
      
      setExamples(prev => prev.map(ex => {
        if (ex.sentence === text && ex.audioUrl !== audioUrl) {
          return { ...ex, audioUrl, hasAudio: true };
        }
        return ex;
      }));
    };
    
    window.addEventListener('tts-generated', handleTTSGenerated);
    return () => window.removeEventListener('tts-generated', handleTTSGenerated);
  }, []);

  const deckRef = React.useRef(deck);
  const mainDeckRef = React.useRef(mainDeck);
  deckRef.current = deck;
  mainDeckRef.current = mainDeck;

  const initializedConfigRef = React.useRef<string | null>(null);

  const initExamples = useCallback(() => {
    const currentDeck = deckRef.current;
    const currentMainDeck = mainDeckRef.current;

    // Extract all examples from the deck
    const allExamples: ExampleWithWord[] = [];
    currentDeck.forEach((word) => {
      (word.examples || []).forEach((ex) => {
        if (ex.sentence && ex.translation) {
          allExamples.push({
            ...ex,
            audioUrl: ex.audioUrl || null,
            hasAudio: !!ex.audioUrl || !!ex.hasAudio,
            word: word.word,
            wordId: word.id
          });
        }
      });
    });

    // If reviewing generally without a specific single-word restriction, or in isRandom mode, also pull examples from mainDeck
    const isSingleWordReview = currentDeck.length === 1 && !isRandom;
    if (currentMainDeck && !isSingleWordReview) {
      currentMainDeck.forEach((card) => {
        if (card.examples && Array.isArray(card.examples)) {
          card.examples.forEach((ex) => {
            if (ex.sentence && ex.translation && !allExamples.some(e => e.sentence === ex.sentence)) {
              allExamples.push({
                id: ex.id || crypto.randomUUID(),
                sentence: ex.sentence,
                reading: ex.reading || '',
                romaji: ex.romaji || '',
                translation: ex.translation,
                audioUrl: ex.audioUrl || null,
                hasAudio: !!ex.audioUrl || !!ex.hasAudio,
                word: card.kanji || card.reading,
                wordId: card.id,
              });
            }
          });
        } else if (card.example && card.exampleTranslation && !allExamples.some(e => e.sentence === card.example)) {
          allExamples.push({
            id: `card_${card.id}`,
            sentence: card.example,
            reading: card.reading || '',
            romaji: card.romaji || '',
            translation: card.exampleTranslation,
            audioUrl: null, // Card's audioUrl belongs to the vocabulary word, NOT to this example sentence
            hasAudio: false,
            word: card.kanji || card.reading,
            wordId: card.id,
          });
        }
      });
    }

    const hasAudioMp3 = (ex: ExampleWithWord) => {
      if (ex.audioUrl && typeof ex.audioUrl === 'string') {
        const trimmed = ex.audioUrl.trim();
        if (trimmed && trimmed !== 'null' && trimmed !== 'undefined' && trimmed !== '') {
          if (
            trimmed.startsWith('http://') ||
            trimmed.startsWith('https://') ||
            trimmed.startsWith('firestore:') ||
            trimmed.startsWith('blob:') ||
            trimmed.startsWith('data:audio') ||
            trimmed.startsWith('/') ||
            trimmed.startsWith('./')
          ) {
            return true;
          }
        }
      }
      return !!ex.hasAudio;
    };

    // Theo yêu cầu: Chức năng "Dịch câu Khoa học SRS: Việt → Nhật" CHỈ đưa vào những câu ví dụ THỰC SỰ có file MP3 hoàn chỉnh.
    const eligibleExamples = (mode === "VI_TO_JA" || isRandom || audioOnlyFilter)
      ? allExamples.filter(hasAudioMp3)
      : allExamples;

    if (isRandom) {
      const pool = eligibleExamples;

      const now = Date.now();
      const forgottenList: ExampleWithWord[] = [];
      const dueList: ExampleWithWord[] = [];
      const newList: ExampleWithWord[] = [];
      const learningList: ExampleWithWord[] = [];
      const matureList: ExampleWithWord[] = [];

      pool.forEach((ex) => {
        const interval = mode === "VI_TO_JA" ? (ex.viToJaInterval ?? 0) : (ex.jaToViInterval ?? 0);
        const failCount = mode === "VI_TO_JA" ? (ex.viToJaFailCount ?? 0) : (ex.jaToViFailCount ?? 0);
        const nextReview = mode === "VI_TO_JA" ? (ex.viToJaNextReviewDate ?? 0) : (ex.jaToViNextReviewDate ?? 0);
        const repetition = mode === "VI_TO_JA" ? (ex.viToJaRepetition ?? 0) : (ex.jaToViRepetition ?? 0);
        const isDue = nextReview > 0 && nextReview <= now;

        if (interval === 0 && failCount > 0) {
          forgottenList.push(ex); // 1. Từng bị quên: ưu tiên lặp lại cao nhất
        } else if (isDue) {
          dueList.push(ex); // 2. Đến hạn ôn theo đường cong quên lãng Ebbinghaus
        } else if (repetition === 0 && !nextReview) {
          newList.push(ex); // 3. Câu mới tinh chưa học
        } else if (interval <= 6) {
          learningList.push(ex); // 4. Trí nhớ ngắn hạn (1-6 ngày)
        } else {
          matureList.push(ex); // 5. Đã nhớ vững (>= 7 ngày) -> ít lặp lại hơn theo nguyên tắc khoa học
        }
      });

      const shuffle = <T,>(arr: T[]): T[] => {
        const res = [...arr];
        for (let i = res.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [res[i], res[j]] = [res[j], res[i]];
        }
        return res;
      };

      // Tỷ lệ chọn lọc khoa học:
      // - 100% câu đang quên + 100% câu đến hạn
      // - Tối đa 15 câu mới
      // - Tối đa 10 câu đang học
      // - Tối đa 3-4 câu đã nhớ vững (rất ít lặp lại)
      const selected = [
        ...shuffle(forgottenList),
        ...shuffle(dueList),
        ...shuffle(newList).slice(0, 15),
        ...shuffle(learningList).slice(0, 10),
        ...shuffle(matureList).slice(0, 3),
      ];

      // Bổ sung thêm nếu danh sách còn ít hơn 15 câu mà tổng pool còn nhiều
      if (selected.length < 15 && pool.length > selected.length) {
        const selectedIds = new Set(selected.map(s => s.id));
        const unselected = shuffle(pool.filter(p => !selectedIds.has(p.id)));
        selected.push(...unselected.slice(0, Math.min(25 - selected.length, unselected.length)));
      }

      const finalQueue = shuffle(selected.length > 0 ? selected : pool);
      setExamples(finalQueue);
      setRandomCurrentIndex(0);
      setIsCardFlipped(false);
      setUserTranslation("");
      setSessionStats({ correct: 0, wrong: 0, total: 0, requeuedCount: 0 });
      setIsSessionFinished(false);
      setIsInitialized(true);
      return;
    }

    const now = Date.now();
    const dueExamples = forceAll ? eligibleExamples : eligibleExamples.filter((ex) => {
      const nextReviewDate =
        mode === "VI_TO_JA" ? ex.viToJaNextReviewDate : ex.jaToViNextReviewDate;
      
      // Nếu chưa từng học (chưa có nextReviewDate), thì hiển thị để học mới
      if (!nextReviewDate) return true; 

      // Nếu đã có nextReviewDate, chỉ hiển thị khi đã đến hạn (<= now)
      return nextReviewDate <= now;
    });

    // Shuffle examples to randomize (both unmastered and due mastered)
    for (let i = dueExamples.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [dueExamples[i], dueExamples[j]] = [dueExamples[j], dueExamples[i]];
    }

    // Sort by priority to ensure new and forgotten sentences appear first
    dueExamples.sort((a, b) => {
      const getPriority = (ex: ExampleWithWord) => {
        const interval = mode === "VI_TO_JA" ? ex.viToJaInterval : ex.jaToViInterval;
        if (interval === undefined || interval === null) return 0; // Chưa học (New)
        if (interval === 0) return 1; // Quên (Forgot)
        return 2; // Đến hạn ôn (Due)
      };
      return getPriority(a) - getPriority(b);
    });

    setExamples(dueExamples);
    setIsInitialized(true);
  }, [mode, forceAll, isRandom, audioOnlyFilter]);

  const sessionConfig = `${mode}_${forceAll}_${isRandom}_${audioOnlyFilter}`;

  useEffect(() => {
    // Chỉ khởi tạo lại khi cấu hình phiên thay đổi (mode, filter, random),
    // hoặc khi danh sách examples còn trống và dữ liệu đã sẵn sàng.
    // Tuyệt đối không tự xáo trộn hoặc chuyển câu khi đang sửa câu / lưu câu trong phiên học.
    if (
      initializedConfigRef.current !== sessionConfig ||
      (examples.length === 0 && (deck.length > 0 || (mainDeck && mainDeck.length > 0)))
    ) {
      initializedConfigRef.current = sessionConfig;
      initExamples();
    }
  }, [sessionConfig, deck.length, mainDeck?.length, examples.length, initExamples]);

  const handleNext = () => {
    setIsCardFlipped(false);
    setUserTranslation("");
    if (isRandom) {
      if (randomCurrentIndex < examples.length - 1) {
        setRandomCurrentIndex(prev => prev + 1);
      } else {
        setIsSessionFinished(true);
      }
      return;
    }
    if (currentIndex < examples.length - 1) {
      setCurrentIndex((prev) => prev + 1);
    } else {
      setCurrentIndex(0);
    }
  };

  const handlePrev = () => {
    setIsCardFlipped(false);
    setUserTranslation("");
    if (isRandom) {
      if (randomCurrentIndex > 0) {
        setRandomCurrentIndex(prev => prev - 1);
      }
      return;
    }
    if (currentIndex > 0) {
      setCurrentIndex((prev) => prev - 1);
    }
  };

  const handleConfirmResult = (isCorrect: boolean) => {
    handleGrade(isCorrect ? 'good' : 'forgot');
  };

  const handleGrade = (grade: 'forgot' | 'hard' | 'good' | 'easy') => {
    if (onRecordReview) {
      onRecordReview(grade !== 'forgot');
    }

    const currentExample = examples[currentIndex];
    if (!currentExample) return;

    // Calculate Spaced Repetition values using SM-2
    const currentInterval = mode === "VI_TO_JA" ? (currentExample.viToJaInterval || 0) : (currentExample.jaToViInterval || 0);
    const currentFailCount = mode === "VI_TO_JA" ? (currentExample.viToJaFailCount || 0) : (currentExample.jaToViFailCount || 0);
    const currentRepetition = mode === "VI_TO_JA" ? (currentExample.viToJaRepetition || 0) : (currentExample.jaToViRepetition || 0);
    const currentEaseFactor = mode === "VI_TO_JA" ? (currentExample.viToJaEaseFactor || 2.5) : (currentExample.jaToViEaseFactor || 2.5);

    let nextInterval = currentInterval;
    let nextRepetition = currentRepetition;
    let nextEaseFactor = currentEaseFactor;
    let newFailCount = currentFailCount;
    let isMastered = false;

    if (grade === 'forgot') {
      nextInterval = 0; // Học lại ngay
      nextRepetition = 0;
      newFailCount += 1;
      nextEaseFactor = Math.max(1.3, nextEaseFactor - 0.2);
      isMastered = false;
    } else if (grade === 'hard') {
      nextInterval = 1;
      newFailCount += 1;
      nextEaseFactor = Math.max(1.3, nextEaseFactor - 0.15);
      isMastered = false;
    } else if (grade === 'good') {
      if (nextRepetition === 0) {
        nextInterval = 1;
      } else if (nextRepetition === 1) {
        nextInterval = 3;
      } else if (nextRepetition === 2) {
        nextInterval = 7;
      } else {
        nextInterval = Math.round(Math.max(1, nextInterval) * nextEaseFactor);
      }
      nextRepetition += 1;
      isMastered = true;
    } else if (grade === 'easy') {
      if (nextRepetition === 0) {
        nextInterval = 3;
      } else if (nextRepetition === 1) {
        nextInterval = 7;
      } else {
        nextInterval = Math.round(Math.max(2, nextInterval) * (nextEaseFactor + 0.3));
      }
      nextRepetition += 1;
      nextEaseFactor = Math.min(3.0, nextEaseFactor + 0.15);
      isMastered = true;
    }

    let nextReviewDate = Date.now();
    if (nextInterval > 0) {
      nextReviewDate = Date.now() + nextInterval * 24 * 60 * 60 * 1000;
    }

    const srsUpdates = mode === "VI_TO_JA"
      ? {
          viToJaMastered: isMastered,
          viToJaInterval: nextInterval,
          viToJaNextReviewDate: nextReviewDate,
          viToJaFailCount: newFailCount,
          viToJaRepetition: nextRepetition,
          viToJaEaseFactor: nextEaseFactor
        }
      : {
          jaToViMastered: isMastered,
          jaToViInterval: nextInterval,
          jaToViNextReviewDate: nextReviewDate,
          jaToViFailCount: newFailCount,
          jaToViRepetition: nextRepetition,
          jaToViEaseFactor: nextEaseFactor
        };

    if (onUpdateWord) {
      const targetId = currentExample.wordId;
      const word = deck.find((w) => w.id === targetId);
      if (word) {
        const updatedExamples = (word.examples || []).map((ex) => {
          if (ex.id === currentExample.id) {
            return { ...ex, ...srsUpdates };
          }
          return ex;
        });
        const oldScore = word.reviewScore || 0;
        let scoreDelta = grade === 'good' || grade === 'easy' ? 1 : (grade === 'hard' ? -1 : -2);
        const newScore = Math.max(0, oldScore + scoreDelta);
        onUpdateWord(word.id, { examples: updatedExamples, reviewScore: newScore });
      } else if (mainDeck) {
        const card = mainDeck.find((c) => c.id === targetId);
        if (card) {
          if (card.examples && Array.isArray(card.examples)) {
            const updatedExamples = card.examples.map((ex) => {
              if (ex.id === currentExample.id) {
                return { ...ex, ...srsUpdates };
              }
              return ex;
            });
            onUpdateWord(card.id, { examples: updatedExamples });
          }
        }
      }
    }

    // Update local state to reflect the change immediately
    setExamples((prev) =>
      prev.map((ex, i) => {
        if (i === currentIndex) {
          return { ...ex, ...srsUpdates };
        }
        return ex;
      })
    );

    // Update session stats
    setSessionStats((prev) => ({
      ...prev,
      correct: (grade === 'good' || grade === 'easy') ? prev.correct + 1 : prev.correct,
      wrong: (grade === 'forgot' || grade === 'hard') ? prev.wrong + 1 : prev.wrong,
      total: prev.total + 1,
      requeuedCount: grade === 'forgot' ? (prev.requeuedCount || 0) + 1 : (prev.requeuedCount || 0)
    }));

    // In-session re-queueing for forgotten sentences
    if (grade === 'forgot') {
      setRequeuedNotice(true);
      setTimeout(() => setRequeuedNotice(false), 3000);

      setExamples((prev) => {
        const copy = [...prev];
        const repeatItem: ExampleWithWord = {
          ...copy[currentIndex],
          sessionRepeat: true,
          sessionRepeatCount: ((copy[currentIndex] as any).sessionRepeatCount || 0) + 1
        };
        const insertPos = Math.min(copy.length, currentIndex + 4);
        copy.splice(insertPos, 0, repeatItem);
        return copy;
      });
    }

    handleNext();
  };

  const handleReveal = () => {
    setShowAnswer(true);
  };

  const handleStartEdit = async () => {
    const currentExample = examples[currentIndex];
    if (!currentExample) return;
    setEditData({
      sentence: currentExample.sentence,
      reading: currentExample.reading || "",
      romaji: currentExample.romaji || "",
      translation: currentExample.translation || "",
      audioUrl: currentExample.audioUrl || null,
      hasAudio: !!currentExample.hasAudio || !!currentExample.audioUrl,
    });

    if (currentExample.audioUrl) {
      if (currentExample.audioUrl.startsWith('firestore:')) {
        const audioId = currentExample.audioUrl.split(':')[1];
        try {
          const docSnap = await getDoc(doc(db, 'global_audio', audioId));
          if (docSnap.exists()) {
            setPreviewAudioBlobUrl(docSnap.data().data);
          } else {
            setPreviewAudioBlobUrl(null);
          }
        } catch {
          setPreviewAudioBlobUrl(null);
        }
      } else {
        setPreviewAudioBlobUrl(currentExample.audioUrl);
      }
    } else if (currentExample.hasAudio) {
      try {
        const blob = await localforage.getItem<Blob>(`audio_intensive_${currentExample.wordId}_${currentExample.id}`);
        if (blob) {
          setPreviewAudioBlobUrl(URL.createObjectURL(blob));
        } else {
          setPreviewAudioBlobUrl(null);
        }
      } catch {
        setPreviewAudioBlobUrl(null);
      }
    } else {
      setPreviewAudioBlobUrl(null);
    }

    setIsEditing(true);
  };

  const handleCancelEdit = () => {
    setPreviewAudioBlobUrl(null);
    setIsEditing(false);
  };

  const handleUploadEditAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsUploadingAudio(true);
    try {
      const base64 = await fileToBase64(file);
      const audioId = `sentence_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      if (auth.currentUser) {
        try {
          await setDoc(doc(db, 'global_audio', audioId), {
            data: base64,
            createdAt: Date.now(),
            filename: file.name
          });
          const firestoreUrl = `firestore:${audioId}`;
          setEditData(prev => ({ ...prev, audioUrl: firestoreUrl, hasAudio: true }));
          setPreviewAudioBlobUrl(base64);
        } catch (storageErr) {
          console.warn("Firestore audio upload failed, falling back to data URL:", storageErr);
          setEditData(prev => ({ ...prev, audioUrl: base64, hasAudio: true }));
          setPreviewAudioBlobUrl(base64);
        }
      } else {
        setEditData(prev => ({ ...prev, audioUrl: base64, hasAudio: true }));
        setPreviewAudioBlobUrl(base64);
      }
    } catch (err: any) {
      console.error("Audio upload error:", err);
      notify.error("Lỗi khi tải file âm thanh lên: " + (err.message || "Vui lòng thử lại"));
    } finally {
      setIsUploadingAudio(false);
      if (e.target) e.target.value = '';
    }
  };

  const handleUploadSentenceAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const currentEx = examples[currentIndex];
    if (!file || !currentEx) return;
    try {
      const base64 = await fileToBase64(file);
      const audioId = `sentence_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      let finalAudioUrl = base64;
      if (auth.currentUser) {
        try {
          await setDoc(doc(db, 'global_audio', audioId), {
            data: base64,
            createdAt: Date.now(),
            filename: file.name
          });
          finalAudioUrl = `firestore:${audioId}`;
        } catch (storageErr) {
          console.warn("Firestore audio upload failed, falling back to data URL:", storageErr);
        }
      }

      const updates = { audioUrl: finalAudioUrl, hasAudio: true };
      setExamples(prev => prev.map((ex, i) => i === currentIndex ? { ...ex, ...updates } : ex));

      if (onUpdateWord) {
        const targetId = currentEx.wordId;
        const word = deck.find(w => w.id === targetId);
        if (word && word.examples) {
          const updatedExamples = word.examples.map(ex => ex.id === currentEx.id ? { ...ex, ...updates } : ex);
          onUpdateWord(word.id, { examples: updatedExamples });
        } else if (mainDeck) {
          const card = mainDeck.find(c => c.id === targetId);
          if (card && card.examples) {
            const updatedExamples = card.examples.map(ex => ex.id === currentEx.id ? { ...ex, ...updates } : ex);
            onUpdateWord(card.id, { examples: updatedExamples });
          }
        }
      }
      playAudioUrl(finalAudioUrl);
    } catch (err: any) {
      notify.error("Lỗi khi tải file âm thanh lên: " + (err.message || "Vui lòng thử lại"));
    } finally {
      if (e.target) e.target.value = '';
    }
  };

  const handleRemoveEditAudio = () => {
    setEditData(prev => ({ ...prev, audioUrl: null, hasAudio: false }));
    setPreviewAudioBlobUrl(null);
  };

  const handlePlayPreviewAudio = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (previewAudioBlobUrl) {
      playAudioUrl(previewAudioBlobUrl, editData.sentence);
    } else if (editData.audioUrl) {
      playAudioUrl(editData.audioUrl, editData.sentence);
    } else if (editData.sentence) {
      playTTS(editData.sentence);
    }
  };

  const handleSaveEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!String(editData.sentence || "").trim()) return;

    const currentExample = examples[currentIndex];
    if (!currentExample) return;

    if (onUpdateWord) {
      const targetId = currentExample.wordId;
      const word = deck.find((w) => w.id === targetId);
      if (word) {
        const updatedExamples = (word.examples || []).map((ex) => {
          if (ex.id === currentExample.id) {
            return {
              ...ex,
              sentence: String(editData.sentence || "").trim(),
              reading: String(editData.reading || "").trim(),
              romaji: String(editData.romaji || "").trim(),
              translation: String(editData.translation || "").trim(),
              audioUrl: editData.audioUrl,
              hasAudio: editData.hasAudio,
            };
          }
          return ex;
        });
        onUpdateWord(word.id, { examples: updatedExamples });
      } else if (mainDeck) {
        const card = mainDeck.find((c) => c.id === targetId);
        if (card) {
          if (card.examples && Array.isArray(card.examples)) {
            const updatedExamples = card.examples.map((ex) => {
              if (ex.id === currentExample.id) {
                return {
                  ...ex,
                  sentence: String(editData.sentence || "").trim(),
                  reading: String(editData.reading || "").trim(),
                  romaji: String(editData.romaji || "").trim(),
                  translation: String(editData.translation || "").trim(),
                  audioUrl: editData.audioUrl,
                  hasAudio: editData.hasAudio,
                };
              }
              return ex;
            });
            onUpdateWord(card.id, { examples: updatedExamples });
          } else {
            onUpdateWord(card.id, {
              example: String(editData.sentence || "").trim(),
              exampleTranslation: String(editData.translation || "").trim(),
              exampleAudioUrl: editData.audioUrl,
            } as any);
          }
        }
      }
    }

    setExamples((prev) =>
      prev.map((ex, i) => {
        if (i === currentIndex) {
          return {
            ...ex,
            sentence: String(editData.sentence || "").trim(),
            reading: String(editData.reading || "").trim(),
            romaji: String(editData.romaji || "").trim(),
            translation: String(editData.translation || "").trim(),
            audioUrl: editData.audioUrl,
            hasAudio: editData.hasAudio,
          };
        }
        return ex;
      }),
    );

    setPreviewAudioBlobUrl(null);
    setIsEditing(false);
  };

  // Keyboard navigation & shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isEditing) {
          e.preventDefault();
          handleCancelEdit();
          return;
        }
        if (showScienceModal) {
          e.preventDefault();
          setShowScienceModal(false);
          return;
        }
        e.preventDefault();
        onClose();
        return;
      }

      if (isEditing || showScienceModal) return;

      const activeEl = document.activeElement;
      const isInputActive = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

      // If user is inside the textarea and presses Ctrl+Enter or Cmd+Enter: flip card
      if (isInputActive && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        setShowAnswer(true);
        (activeEl as HTMLElement).blur();
        return;
      }

      // If typing normally in textarea/input, don't trigger global review hotkeys
      if (isInputActive) return;

      if (!showAnswer) {
        // Front face: Space or Enter flips to back
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          setShowAnswer(true);
        }
      } else {
        // Back face: 4-tier scientific SRS rating
        if (e.key === '1' || e.key === 'ArrowLeft') {
          e.preventDefault();
          handleGrade('forgot');
        } else if (e.key === '2') {
          e.preventDefault();
          handleGrade('hard');
        } else if (e.key === '3' || e.key === 'ArrowRight') {
          e.preventDefault();
          handleGrade('good');
        } else if (e.key === '4') {
          e.preventDefault();
          handleGrade('easy');
        }
      }

      // Press 'r' or 'R' to play audio
      if (e.key === 'r' || e.key === 'R') {
        const cur = examples[currentIndex];
        if (cur) {
          handleTTS(cur.sentence);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showAnswer, isEditing, showScienceModal, currentIndex, examples, isRandom, onClose]);

  if (isSessionFinished) {
    const accuracy = sessionStats.total > 0 ? Math.round((sessionStats.correct / sessionStats.total) * 100) : 0;
    return (
      <div className="flex flex-col items-center justify-center min-h-[75dvh] p-5 sm:p-6 pt-safe max-w-lg mx-auto text-center">
        <CelebrationBurst active={true} showStamp={false} />
        <span className="hanko-seal-solid w-16 h-16 text-2xl mb-5 animate-hanko-stamp select-none" aria-hidden="true">
          完了
        </span>
        <h2 className="text-2xl font-serif font-bold text-theme-primary mb-2">
          Hoàn thành phiên dịch câu!
        </h2>
        <p className="text-theme-muted text-xs mb-6">
          {mode === "JA_TO_VI" ? "Nhật → Việt" : "Việt → Nhật"} · Lặp lại ngắt quãng Ebbinghaus
        </p>

        {/* Thẻ thống kê 4 ô */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full bg-theme-panel border border-theme-subtle p-5 rounded-xl mb-6 shadow-sm">
          <div className="flex flex-col items-center p-2 rounded-lg bg-theme-base/50">
            <span className="text-2xl font-bold text-theme-primary">{sessionStats.total}</span>
            <span className="text-[10px] text-theme-primary/60 uppercase tracking-wider mt-1 font-semibold">Đã luyện</span>
          </div>
          <div className="flex flex-col items-center p-2 rounded-lg bg-emerald-500/10">
            <span className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{sessionStats.correct}</span>
            <span className="text-[10px] text-emerald-600 dark:text-emerald-400 uppercase tracking-wider mt-1 font-semibold">Dịch tốt</span>
          </div>
          <div className="flex flex-col items-center p-2 rounded-lg bg-red-500/10">
            <span className="text-2xl font-bold text-red-500">{sessionStats.wrong}</span>
            <span className="text-[10px] text-red-500 uppercase tracking-wider mt-1 font-semibold">Dịch sai</span>
          </div>
          <div className="flex flex-col items-center p-2 rounded-lg bg-indigo-500/10">
            <span className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">{sessionStats.requeuedCount || 0}</span>
            <span className="text-[10px] text-indigo-600 dark:text-indigo-400 uppercase tracking-wider mt-1 font-semibold">Đã ôn lại</span>
          </div>
        </div>

        <div className="w-full bg-theme-panel/70 border border-theme-subtle rounded-xl p-4 mb-6 text-left text-xs text-theme-primary/80 leading-relaxed">
          <div className="flex items-center gap-2 mb-1.5 font-bold text-theme-accent">
            <Brain className="w-4 h-4" />
            <span>Ghi nhớ khoa học Ebbinghaus</span>
          </div>
          <p>
            Các câu bạn dịch tốt đã được tự động kéo dài chu kỳ giãn cách (3 &ndash; 7 &ndash; 16+ ngày). Các câu bạn từng quên đã được lặp lại ngay trong phiên để kịp thời củng cố trước khi kết thúc!
          </p>
        </div>

        <div className="text-sm text-theme-primary/80 mb-6 font-medium">
          Độ chính xác: <span className="text-theme-accent text-xl font-bold ml-1">{accuracy}%</span>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 w-full">
          <button
            onClick={initExamples}
            className="flex-1 flex items-center justify-center gap-2 py-3 px-6 bg-theme-accent text-theme-inverted font-bold uppercase tracking-widest text-xs rounded-xl hover:bg-theme-accent-hover transition-colors shadow-sm cursor-pointer"
          >
            <Shuffle className="w-4 h-4" />
            <span>Luyện phiên mới (SRS)</span>
          </button>
          <button
            onClick={onClose}
            className="flex-1 py-3 px-6 border border-theme-subtle text-theme-primary/70 hover:text-theme-primary hover:bg-theme-hover font-bold uppercase tracking-widest text-xs rounded-xl transition-colors cursor-pointer"
          >
            Quay lại
          </button>
        </div>
      </div>
    );
  }

  if (examples.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60dvh] text-center p-4 sm:p-6 max-w-md mx-auto">
        <div className="w-14 h-14 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mb-4 text-amber-500">
          <Volume2 className="w-7 h-7" />
        </div>
        <h3 className="text-lg font-bold font-serif text-theme-primary mb-2">
          {mode === "VI_TO_JA" ? "Chưa có câu ví dụ nào có file MP3" : "Chưa có câu ví dụ đến hạn"}
        </h3>
        <p className="text-theme-primary/60 mb-6 text-sm leading-relaxed">
          {mode === "VI_TO_JA"
            ? "Chức năng Dịch câu Khoa học SRS: Việt → Nhật chỉ chọn lọc những câu ví dụ thực sự có file âm thanh MP3 hoàn chỉnh. Bạn hãy vào danh sách từ vựng và bổ sung file MP3 cho các câu ví dụ nhé!"
            : (deck.some((word) => (word.examples || []).length > 0)
              ? "Tuyệt vời, bạn đã hoàn thành hết các câu đến hạn!"
              : "Chưa có câu ví dụ nào trong dữ liệu để ôn tập.")}
        </p>
        <button
          onClick={onClose}
          className="border border-theme-subtle hover:border-theme-accent text-theme-accent bg-theme-panel px-8 py-3 rounded-xl uppercase tracking-[0.2em] text-xs transition-colors cursor-pointer"
        >
          Quay lại
        </button>
      </div>
    );
  }

  const currentExample = examples[currentIndex];
  const questionText =
    mode === "JA_TO_VI" ? currentExample.sentence : currentExample.translation;
  const answerText =
    mode === "JA_TO_VI" ? currentExample.translation : currentExample.sentence;

  const srsInterval = mode === "VI_TO_JA" ? (currentExample.viToJaInterval ?? 0) : (currentExample.jaToViInterval ?? 0);
  const srsRepetition = mode === "VI_TO_JA" ? (currentExample.viToJaRepetition ?? 0) : (currentExample.jaToViRepetition ?? 0);
  const srsFailCount = mode === "VI_TO_JA" ? (currentExample.viToJaFailCount ?? 0) : (currentExample.jaToViFailCount ?? 0);
  const srsNextReview = mode === "VI_TO_JA" ? currentExample.viToJaNextReviewDate : currentExample.jaToViNextReviewDate;
  const stageMeta = (() => {
    if (currentExample.sessionRepeat) return { label: "Lặp lại câu quên", className: "text-theme-danger font-semibold" };
    if (srsInterval === 0 && srsFailCount > 0) return { label: "Cần ôn gấp", className: "text-theme-danger font-semibold" };
    if (srsRepetition === 0 && !srsNextReview) return { label: "Câu mới", className: "text-sky-700 dark:text-sky-300 font-medium" };
    if (srsInterval <= 3) return { label: `Ngắn hạn · ${srsInterval}d`, className: "text-amber-700 dark:text-amber-300 font-medium" };
    if (srsInterval <= 14) return { label: `Trung hạn · ${srsInterval}d`, className: "text-emerald-700 dark:text-emerald-300 font-medium" };
    return { label: `Dài hạn · ${srsInterval}d`, className: "text-theme-muted font-medium" };
  })();

  const progressPct = Math.round(((currentIndex + 1) / examples.length) * 100);

  return (
    <div className="flex flex-col flex-1 w-full bg-theme-base">
      {/* Compact single-row mobile-first header */}
      <div className="sticky top-0 z-30 pt-safe md:pt-0 bg-theme-panel/95 backdrop-blur-md border-b border-theme-subtle">
        <div className="max-w-3xl mx-auto px-2.5 sm:px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={onClose}
              className="w-10 h-10 -ml-1 flex items-center justify-center rounded-xl text-theme-muted hover:text-theme-primary hover:bg-theme-hover active:scale-95 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shrink-0"
              title="Đóng ôn tập"
              aria-label="Đóng ôn tập"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <h2 className="text-sm font-serif font-bold text-theme-primary truncate">
                  {mode === "JA_TO_VI" ? "Nhật → Việt" : "Việt → Nhật"}
                </h2>
                {mode === "VI_TO_JA" && (
                  <span className="hidden sm:inline text-[11px] text-theme-muted shrink-0">· Có MP3</span>
                )}
              </div>
              <p className="text-[11px] text-theme-muted tabular-nums leading-tight truncate">
                {currentIndex + 1} / {examples.length} · còn {examples.length - currentIndex - 1}
                {sessionStats.requeuedCount > 0 && (
                  <span className="text-theme-accent font-semibold"> · {sessionStats.requeuedCount} lặp</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setAutoPlayAudio(!autoPlayAudio)}
              className={`w-9 h-9 flex items-center justify-center rounded-xl transition-colors cursor-pointer ${
                autoPlayAudio
                  ? 'bg-theme-accent/12 text-theme-accent'
                  : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
              }`}
              title={autoPlayAudio ? "Tự động phát MP3: Đang BẬT" : "Tự động phát MP3: Đang TẮT"}
              aria-label={autoPlayAudio ? "Tắt tự động phát MP3" : "Bật tự động phát MP3"}
            >
              {autoPlayAudio ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>

            {isRandom && (
              <button
                type="button"
                onClick={initExamples}
                title="Xáo trộn lại câu ngẫu nhiên"
                aria-label="Xáo trộn lại"
                className="w-9 h-9 flex items-center justify-center rounded-xl text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowScienceModal(true)}
              className="w-9 h-9 flex items-center justify-center rounded-xl text-theme-muted hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer"
              title="Nguyên tắc khoa học SRS"
              aria-label="Nguyên tắc khoa học SRS"
            >
              <HelpCircle className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Hairline progress track fused cleanly to header */}
        <div className="w-full h-[2.5px] bg-theme-subtle/70">
          <div
            className="h-full bg-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Main Card Scroll Area */}
      <div className="flex-1 flex flex-col justify-start sm:justify-center w-full max-w-2xl mx-auto px-3.5 sm:px-5 pt-4 sm:pt-6 pb-28 sm:pb-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={`${currentIndex}-${showAnswer ? 'back' : 'front'}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="w-full"
          >
            {!showAnswer ? (
              /* Front Face */
              <div
                id="sentence-review-card-front"
                className="w-full bg-theme-panel border border-theme-subtle p-5 sm:p-7 rounded-2xl shadow-xs flex flex-col"
              >
                {/* Clean single-line card meta + Edit */}
                <div className="flex items-center justify-between gap-2 pb-3.5 mb-4 border-b border-theme-subtle/60">
                  <span className={`text-xs ${stageMeta.className}`}>
                    {stageMeta.label}
                  </span>
                  <button
                    id="btn-edit-sentence-front"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleStartEdit(); }}
                    className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg text-xs font-medium text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer"
                    title="Chỉnh sửa câu ví dụ này"
                  >
                    <Pen className="w-3.5 h-3.5" />
                    <span>Sửa</span>
                  </button>
                </div>

                <HighlightProvider>
                  <div className="flex flex-col">
                    <div
                      id="sentence-review-question-text"
                      className={`font-serif whitespace-pre-wrap break-words text-center py-2 sm:py-3 ${
                        mode === "JA_TO_VI"
                          ? "text-theme-japanese text-[22px] sm:text-3xl leading-[1.65]"
                          : "text-theme-primary text-lg sm:text-2xl leading-[1.6]"
                      }`}
                    >
                      {mode === "JA_TO_VI"
                        ? renderExampleHighlight(currentExample.sentence, currentExample.word, mainDeck)
                        : <HighlightVietnamese text={questionText} />}
                    </div>

                    {mode === "JA_TO_VI" && currentExample.reading && (
                      <p className="text-theme-accent/85 text-center mt-1.5 text-sm leading-relaxed">
                        <RelatedHighlight text={currentExample.reading} type="hiragana" />
                      </p>
                    )}

                    {/* Audio Controls (JA_TO_VI) */}
                    {mode === "JA_TO_VI" && (
                      <div className="flex flex-col items-center gap-2 mt-4 w-full max-w-md mx-auto">
                        <div className="flex items-center justify-center gap-2">
                          {currentExample.audioUrl ? (
                            <button
                              id="btn-sentence-audio"
                              type="button"
                              onClick={(e) => handleTTS(currentExample.sentence, e)}
                              className={`min-h-[42px] px-5 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] inline-flex items-center gap-2 cursor-pointer text-xs font-semibold ${
                                isPlayingAudio
                                  ? 'bg-theme-accent text-theme-inverted shadow-md'
                                  : 'text-theme-accent bg-theme-accent/10 hover:bg-theme-accent/18 border border-theme-accent/25'
                              }`}
                              title={isPlayingAudio ? "Bấm để dừng" : "Nghe file MP3"}
                            >
                              {isPlayingAudio ? <Pause className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                              <span>{isPlayingAudio ? "Đang phát · Dừng" : "Nghe MP3"}</span>
                            </button>
                          ) : (
                            <label
                              onClick={(e) => e.stopPropagation()}
                              className="min-h-[42px] px-4 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/30 inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>Tải MP3</span>
                              <input
                                type="file"
                                accept="audio/*"
                                className="hidden"
                                onChange={handleUploadSentenceAudio}
                              />
                            </label>
                          )}

                          <button
                            id="btn-copy-sentence"
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(currentExample.sentence);
                              setCopiedKey('sentence-front');
                              notify.success('Đã sao chép câu tiếng Nhật!');
                              setTimeout(() => setCopiedKey(prev => prev === 'sentence-front' ? null : prev), 2000);
                            }}
                            className="w-[42px] h-[42px] flex items-center justify-center text-theme-muted hover:text-theme-accent hover:bg-theme-hover rounded-full transition-colors cursor-pointer"
                            title="Sao chép câu"
                            aria-label="Sao chép câu"
                          >
                            {copiedKey === 'sentence-front' ? <Check className="w-4 h-4 text-theme-success" /> : <Copy className="w-4 h-4" />}
                          </button>
                        </div>

                        {currentExample.audioUrl && (
                          <div className="w-full">
                            <div
                              onClick={handleSeekAudio}
                              className="w-full py-2.5 cursor-pointer group"
                              title="Chạm để tua MP3"
                            >
                              <div className="w-full h-1.5 bg-theme-base-alt rounded-full overflow-hidden relative">
                                <div
                                  className="h-full bg-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-75 rounded-full"
                                  style={{ width: `${audioProgress}%` }}
                                />
                              </div>
                            </div>
                            {(isPlayingAudio || audioDuration > 0) && (
                              <div className="flex justify-end text-[11px] font-mono tabular-nums text-theme-muted -mt-1">
                                {formatAudioTime(audioCurrentTime)} / {formatAudioTime(audioDuration)}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Translation scratchpad (16px font on mobile prevents iOS Safari auto-zoom) */}
                    <div className="w-full mt-5 pt-4 border-t border-theme-subtle/60" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="sentence-review-user-translation-input"
                          className="text-xs font-medium text-theme-muted"
                        >
                          {mode === "JA_TO_VI" ? "Bản dịch nháp (tùy chọn)" : "Gõ câu tiếng Nhật (hoặc dịch nhẩm)"}
                        </label>
                        {userTranslation && (
                          <button
                            type="button"
                            onClick={() => setUserTranslation("")}
                            className="text-xs text-theme-muted hover:text-theme-danger transition-colors cursor-pointer px-1"
                          >
                            Xóa
                          </button>
                        )}
                      </div>
                      <textarea
                        id="sentence-review-user-translation-input"
                        value={userTranslation}
                        onChange={(e) => setUserTranslation(e.target.value)}
                        placeholder={
                          mode === "JA_TO_VI"
                            ? "Nhập nghĩa tiếng Việt của bạn..."
                            : "Nhập câu tiếng Nhật của bạn..."
                        }
                        rows={2}
                        className="w-full bg-theme-base border border-theme-subtle focus:border-theme-accent rounded-xl px-3.5 py-3 text-base sm:text-sm text-theme-primary placeholder:text-theme-muted/60 outline-none transition-colors resize-none"
                      />
                      <p className="hidden sm:block text-[11px] text-theme-muted mt-1.5 text-right">
                        Nhấn <kbd className="px-1.5 py-0.5 bg-theme-base-alt border border-theme-subtle rounded text-[10px] font-mono">Ctrl</kbd> + <kbd className="px-1.5 py-0.5 bg-theme-base-alt border border-theme-subtle rounded text-[10px] font-mono">Enter</kbd> để xem đáp án
                      </p>
                    </div>
                  </div>
                </HighlightProvider>
              </div>
            ) : (
              /* Back Face */
              <div className="w-full bg-theme-panel border border-theme-subtle p-5 sm:p-7 rounded-2xl shadow-xs flex flex-col gap-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-theme-subtle/60">
                  <span className="text-xs font-semibold text-theme-accent">
                    Đáp án chuẩn
                  </span>
                  <button
                    id="btn-edit-sentence-back"
                    type="button"
                    onClick={(e) => { e.stopPropagation(); handleStartEdit(); }}
                    className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg text-xs font-medium text-theme-muted hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer"
                    title="Chỉnh sửa câu ví dụ này"
                  >
                    <Pen className="w-3.5 h-3.5" />
                    <span>Sửa</span>
                  </button>
                </div>

                <HighlightProvider>
                  <div className="flex flex-col gap-4">
                    {/* Original Prompt */}
                    <div className="text-sm text-theme-muted leading-relaxed">
                      <span className="text-[11px] block mb-0.5">
                        {mode === "JA_TO_VI" ? "Câu tiếng Nhật" : "Câu tiếng Việt"}
                      </span>
                      <div className={`font-serif ${mode === "JA_TO_VI" ? "text-theme-japanese/90" : "text-theme-primary/85"}`}>
                        {mode === "JA_TO_VI"
                          ? renderExampleHighlight(currentExample.sentence, currentExample.word, mainDeck)
                          : currentExample.translation}
                      </div>
                    </div>

                    {/* User's draft translation if typed */}
                    {userTranslation && (
                      <div className="bg-theme-base-alt/70 rounded-xl px-4 py-3 text-left">
                        <span className="text-[11px] font-medium text-theme-muted block mb-1">
                          Bản dịch của bạn
                        </span>
                        <p className="text-sm text-theme-primary whitespace-pre-wrap leading-relaxed">
                          {userTranslation}
                        </p>
                      </div>
                    )}

                    {/* Standard Answer */}
                    <div className="bg-emerald-500/8 border border-emerald-500/25 rounded-xl p-4 sm:p-5">
                      <div className={`font-serif whitespace-pre-wrap break-words ${
                        mode === "VI_TO_JA"
                          ? "text-theme-japanese text-[21px] sm:text-2xl leading-[1.65]"
                          : "text-theme-primary text-lg sm:text-xl font-medium leading-[1.55]"
                      }`}>
                        {mode === "VI_TO_JA"
                          ? renderExampleHighlight(currentExample.sentence, currentExample.word, mainDeck)
                          : <HighlightVietnamese text={answerText} />}
                      </div>

                      {mode === "VI_TO_JA" && currentExample.reading && (
                        <p className="text-theme-accent/90 mt-2 text-sm leading-relaxed">
                          <RelatedHighlight text={currentExample.reading} type="hiragana" />
                        </p>
                      )}
                      {mode === "VI_TO_JA" && currentExample.romaji && (
                        <p className="text-theme-muted mt-1 text-xs leading-relaxed">
                          <RelatedHighlight text={currentExample.romaji} type="romaji" />
                        </p>
                      )}

                      {/* Audio & Copy bar */}
                      <div className="mt-3.5 pt-3 border-t border-emerald-500/20">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-2">
                            {currentExample.audioUrl ? (
                              <button
                                type="button"
                                onClick={(e) => handleTTS(currentExample.sentence, e)}
                                className={`min-h-[40px] px-4 rounded-full inline-flex items-center gap-2 text-xs font-semibold cursor-pointer transition-colors ${
                                  isPlayingAudio
                                    ? 'bg-emerald-700 text-white shadow-sm'
                                    : 'text-emerald-800 dark:text-emerald-300 bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/30'
                                }`}
                              >
                                {isPlayingAudio ? <Pause className="w-3.5 h-3.5" /> : <Volume2 className="w-4 h-4" />}
                                <span>{isPlayingAudio ? "Dừng phát" : "Nghe MP3"}</span>
                              </button>
                            ) : (
                              <label
                                onClick={(e) => e.stopPropagation()}
                                className="min-h-[40px] px-3.5 rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/30 inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer"
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>Tải MP3</span>
                                <input
                                  type="file"
                                  accept="audio/*"
                                  className="hidden"
                                  onChange={handleUploadSentenceAudio}
                                />
                              </label>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigator.clipboard.writeText(currentExample.sentence);
                                setCopiedKey('sentence-back');
                                notify.success('Đã sao chép câu tiếng Nhật!');
                                setTimeout(() => setCopiedKey(prev => prev === 'sentence-back' ? null : prev), 2000);
                              }}
                              className="min-h-[40px] px-2.5 text-theme-muted hover:text-theme-accent rounded-lg inline-flex items-center gap-1.5 text-xs cursor-pointer transition-colors"
                              title="Sao chép câu tiếng Nhật"
                            >
                              {copiedKey === 'sentence-back' ? (
                                <Check className="w-4 h-4 text-theme-success" />
                              ) : (
                                <Copy className="w-4 h-4" />
                              )}
                              <span>{copiedKey === 'sentence-back' ? 'Đã chép' : 'Chép'}</span>
                            </button>
                          </div>

                          {currentExample.audioUrl && (isPlayingAudio || audioDuration > 0) && (
                            <span className="text-[11px] font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                              {formatAudioTime(audioCurrentTime)} / {formatAudioTime(audioDuration)}
                            </span>
                          )}
                        </div>

                        {currentExample.audioUrl && (
                          <div onClick={handleSeekAudio} className="w-full pt-3 pb-1 cursor-pointer">
                            <div className="w-full h-1.5 bg-emerald-500/18 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-emerald-600 dark:bg-emerald-400 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-75 rounded-full"
                                style={{ width: `${audioProgress}%` }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Special note & Memo */}
                    {currentExample.specialNote && (
                      <div className="p-4 bg-theme-accent/6 border border-theme-accent/20 rounded-xl text-left">
                        <div className="flex items-center gap-1.5 mb-1.5 text-xs font-semibold text-theme-accent">
                          <Lightbulb className="w-3.5 h-3.5" />
                          <span>Lưu ý</span>
                        </div>
                        <div className="text-sm text-theme-primary/85 leading-relaxed font-serif markdown-body whitespace-pre-wrap">
                          <Markdown>{currentExample.specialNote}</Markdown>
                        </div>
                      </div>
                    )}
                    {currentExample.memo && (
                      <div className="px-4 py-3 bg-theme-base-alt/70 rounded-xl text-left text-xs text-theme-primary/85 leading-relaxed">
                        <span className="font-semibold text-theme-muted block mb-1">Ghi chú</span>
                        <Markdown>{currentExample.memo}</Markdown>
                      </div>
                    )}

                    {/* Source word + quiet mobile prev/next skip links */}
                    <div className="pt-3 border-t border-theme-subtle/60 flex items-center justify-between gap-2 text-xs text-theme-muted">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="shrink-0">Từ gốc:</span>
                        <strong className="text-theme-primary font-serif text-sm truncate">
                          {currentExample.word}
                        </strong>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigator.clipboard.writeText(currentExample.word);
                            setCopiedKey('word');
                            notify.success(`Đã sao chép từ: ${currentExample.word}`);
                            setTimeout(() => setCopiedKey(prev => prev === 'word' ? null : prev), 1500);
                          }}
                          className="p-1.5 rounded-lg hover:bg-theme-hover hover:text-theme-accent transition-colors cursor-pointer shrink-0"
                          title="Sao chép từ vựng gốc"
                          aria-label="Sao chép từ vựng gốc"
                        >
                          {copiedKey === 'word' ? <Check className="w-3.5 h-3.5 text-theme-success" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={handlePrev}
                          disabled={isRandom ? randomCurrentIndex === 0 : currentIndex === 0}
                          className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-theme-hover disabled:opacity-30 cursor-pointer transition-colors"
                          title="Câu trước"
                          aria-label="Câu trước"
                        >
                          <ArrowLeft className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={handleNext}
                          className="w-8 h-8 flex items-center justify-center rounded-lg hover:bg-theme-hover cursor-pointer transition-colors"
                          title="Câu tiếp"
                          aria-label="Câu tiếp"
                        >
                          <ArrowRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                </HighlightProvider>
              </div>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Native-feeling fixed bottom thumb dock on mobile, clean inline row on desktop */}
        {!isEditing && (
          <div className="fixed bottom-0 inset-x-0 z-30 bg-theme-panel/95 backdrop-blur-lg border-t border-theme-subtle px-3 pt-2.5 pb-[calc(env(safe-area-inset-bottom,0px)+10px)] sm:static sm:bg-transparent sm:backdrop-blur-none sm:border-0 sm:p-0 sm:mt-5">
            {showAnswer ? (
              <div className="max-w-2xl mx-auto grid grid-cols-4 gap-2 sm:gap-2.5">
                <button
                  id="btn-sentence-forgot"
                  type="button"
                  onClick={() => handleGrade('forgot')}
                  className="min-h-[56px] sm:min-h-[60px] px-1.5 py-2 rounded-xl bg-red-500/10 hover:bg-red-600 text-red-700 dark:text-red-300 hover:text-white border border-red-500/30 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex flex-col items-center justify-center cursor-pointer"
                  title="Phím tắt: 1"
                >
                  <span className="text-xs sm:text-sm font-bold leading-tight">Quên</span>
                  <span className="text-[10px] opacity-80 mt-0.5 tabular-nums">Lặp lại</span>
                </button>

                <button
                  id="btn-sentence-hard"
                  type="button"
                  onClick={() => handleGrade('hard')}
                  className="min-h-[56px] sm:min-h-[60px] px-1.5 py-2 rounded-xl bg-amber-500/10 hover:bg-amber-600 text-amber-800 dark:text-amber-300 hover:text-white border border-amber-500/30 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex flex-col items-center justify-center cursor-pointer"
                  title="Phím tắt: 2"
                >
                  <span className="text-xs sm:text-sm font-bold leading-tight">Khó</span>
                  <span className="text-[10px] opacity-80 mt-0.5 tabular-nums">1 ngày</span>
                </button>

                <button
                  id="btn-sentence-good"
                  type="button"
                  onClick={() => handleGrade('good')}
                  className="min-h-[56px] sm:min-h-[60px] px-1.5 py-2 rounded-xl bg-emerald-500/12 hover:bg-emerald-600 text-emerald-800 dark:text-emerald-300 hover:text-white border border-emerald-500/35 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex flex-col items-center justify-center cursor-pointer"
                  title="Phím tắt: 3"
                >
                  <span className="text-xs sm:text-sm font-bold leading-tight">Tốt</span>
                  <span className="text-[10px] opacity-80 mt-0.5 tabular-nums">3–6 ngày</span>
                </button>

                <button
                  id="btn-sentence-easy"
                  type="button"
                  onClick={() => handleGrade('easy')}
                  className="min-h-[56px] sm:min-h-[60px] px-1.5 py-2 rounded-xl bg-sky-500/12 hover:bg-sky-600 text-sky-800 dark:text-sky-300 hover:text-white border border-sky-500/30 active:scale-[0.97] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex flex-col items-center justify-center cursor-pointer"
                  title="Phím tắt: 4"
                >
                  <span className="text-xs sm:text-sm font-bold leading-tight">Dễ</span>
                  <span className="text-[10px] opacity-80 mt-0.5 tabular-nums">10+ ngày</span>
                </button>
              </div>
            ) : (
              <div className="max-w-2xl mx-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={handlePrev}
                  disabled={isRandom ? randomCurrentIndex === 0 : currentIndex === 0}
                  className="w-12 h-12 shrink-0 flex items-center justify-center rounded-xl border border-theme-subtle bg-theme-panel text-theme-muted hover:text-theme-primary hover:border-theme-accent disabled:opacity-30 active:scale-95 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer"
                  title="Câu trước"
                  aria-label="Câu trước"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>

                <button
                  id="btn-flip-card"
                  type="button"
                  onClick={handleReveal}
                  className="flex-1 h-12 px-4 rounded-xl bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-semibold text-sm flex items-center justify-center gap-2 shadow-sm active:scale-[0.98] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer"
                >
                  <Eye className="w-4 h-4 shrink-0" />
                  <span>{mode === "JA_TO_VI" ? "Xem nghĩa" : "Xem đáp án"}</span>
                </button>

                <button
                  type="button"
                  onClick={handleNext}
                  className="w-12 h-12 shrink-0 flex items-center justify-center rounded-xl border border-theme-subtle bg-theme-panel text-theme-muted hover:text-theme-primary hover:border-theme-accent active:scale-95 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer"
                  title="Câu tiếp"
                  aria-label="Câu tiếp"
                >
                  <ArrowRight className="w-5 h-5" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal Chế độ Bút Sửa Chữa Câu Ví Dụ */}
      <AnimatePresence>
        {isEditing && (
          <div 
            id="sentence-review-edit-modal-overlay"
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
            onClick={handleCancelEdit}
          >
            <motion.div
              id="sentence-review-edit-modal"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-theme-panel border border-theme-subtle rounded-xl max-w-xl w-full p-4 sm:p-7 shadow-2xl relative my-auto max-h-[90dvh] overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3.5 mb-4 border-b border-theme-subtle gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="p-2 rounded-lg bg-theme-accent/10 text-theme-accent shrink-0">
                    <Pen className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm sm:text-base font-bold text-theme-primary truncate">Chế độ sửa câu ví dụ</h3>
                    <p className="text-xs text-theme-primary/50 truncate">Chỉnh sửa câu tiếng Nhật và nghĩa tiếng Việt</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCancelEdit}
                  className="p-1.5 text-theme-primary/50 hover:text-theme-primary transition-colors rounded-lg hover:bg-theme-hover cursor-pointer shrink-0"
                  title="Đóng"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="space-y-4">
                <div className="space-y-2">
                  <label className="text-xs uppercase tracking-wider text-theme-primary/70 font-bold block">
                    Câu ví dụ (Nhật) *
                  </label>
                  <textarea 
                    id="edit-sentence-input"
                    required 
                    rows={2} 
                    value={editData.sentence} 
                    onChange={(e) => setEditData({ ...editData, sentence: e.target.value })} 
                    className="w-full bg-theme-base border border-theme-subtle rounded-lg p-3 text-base sm:text-sm focus:outline-none focus:border-theme-accent text-theme-japanese font-serif resize-none" 
                    placeholder="Nhập câu tiếng Nhật..." 
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-wider text-theme-primary/70 font-bold">Cách đọc (Hiragana)</label>
                    <input 
                      id="edit-reading-input"
                      type="text" 
                      value={editData.reading} 
                      onChange={(e) => setEditData({ ...editData, reading: e.target.value })} 
                      className="w-full bg-theme-base border border-theme-subtle rounded-lg p-3 text-base sm:text-sm focus:outline-none focus:border-theme-accent" 
                      placeholder="VD: にほんりょうり..." 
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs uppercase tracking-wider text-theme-primary/70 font-bold">Romaji</label>
                    <input 
                      id="edit-romaji-input"
                      type="text" 
                      value={editData.romaji} 
                      onChange={(e) => setEditData({ ...editData, romaji: e.target.value })} 
                      className="w-full bg-theme-base border border-theme-subtle rounded-lg p-3 text-base sm:text-sm focus:outline-none focus:border-theme-accent font-mono" 
                      placeholder="VD: nihonryouri..." 
                    />
                  </div>
                </div>

                <div className="space-y-2">
                  <label className="text-xs uppercase tracking-wider text-theme-primary/70 font-bold">Nghĩa tiếng Việt *</label>
                  <textarea 
                    id="edit-translation-input"
                    required
                    rows={2} 
                    value={editData.translation} 
                    onChange={(e) => setEditData({ ...editData, translation: e.target.value })} 
                    className="w-full bg-theme-base border border-theme-subtle rounded-lg p-3 text-base sm:text-sm focus:outline-none focus:border-theme-accent resize-none" 
                    placeholder="Nhập bản dịch tiếng Việt..." 
                  />
                </div>

                {/* Audio MP3 section */}
                <div id="edit-sentence-audio-section" className="space-y-2 pt-3 border-t border-theme-subtle">
                  <div className="flex items-center justify-between">
                    <label className="text-xs uppercase tracking-wider text-theme-primary/70 font-bold flex items-center gap-1.5">
                      <Volume2 className="w-3.5 h-3.5 text-theme-accent" />
                      <span>File âm thanh MP3 phát âm</span>
                    </label>
                    {editData.audioUrl && (
                      <span className="text-[10px] font-bold text-emerald-500 uppercase tracking-widest bg-emerald-500/10 px-2 py-0.5 rounded border border-emerald-500/30">
                        Đã có MP3
                      </span>
                    )}
                  </div>

                  <input
                    id="edit-sentence-audio-file-input"
                    type="file"
                    accept="audio/*,.mp3,.wav,.m4a"
                    ref={editAudioInputRef}
                    onChange={handleUploadEditAudio}
                    className="hidden"
                  />

                  {previewAudioBlobUrl || editData.audioUrl ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-theme-base rounded-lg border border-theme-subtle">
                      <div className="flex items-center gap-2">
                        <button
                          id="btn-play-preview-audio"
                          type="button"
                          onClick={handlePlayPreviewAudio}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover rounded-md text-xs font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] shadow-xs cursor-pointer"
                          title="Nghe thử file âm thanh này"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>Nghe thử MP3</span>
                        </button>
                        <span className="text-[11px] text-theme-primary/60 font-mono truncate max-w-[140px] sm:max-w-[200px]">
                          {editData.audioUrl?.startsWith('firestore:') ? 'Firebase Cloud Audio' : 'Audio MP3'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          id="btn-replace-audio"
                          type="button"
                          onClick={() => editAudioInputRef.current?.click()}
                          disabled={isUploadingAudio}
                          className="text-xs text-theme-primary/70 hover:text-theme-accent px-2.5 py-1 rounded border border-theme-subtle hover:border-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer disabled:opacity-50"
                          title="Thay thế file MP3 khác"
                        >
                          {isUploadingAudio ? 'Đang tải...' : 'Đổi file...'}
                        </button>
                        <button
                          id="btn-delete-audio"
                          type="button"
                          onClick={handleRemoveEditAudio}
                          className="p-1.5 text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300 hover:bg-red-500/10 rounded transition-colors cursor-pointer"
                          title="Xóa file âm thanh này"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 bg-theme-base/60 border border-dashed border-theme-subtle rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <p className="text-xs text-theme-primary/60 font-medium">Chưa có file âm thanh MP3 cho câu này.</p>
                        <p className="text-[11px] text-theme-primary/40">Tải file MP3 của bạn lên từ thiết bị.</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          id="btn-upload-audio-modal"
                          type="button"
                          onClick={() => editAudioInputRef.current?.click()}
                          disabled={isUploadingAudio}
                          className="flex items-center gap-1.5 px-3 py-1.5 bg-theme-panel border border-theme-subtle hover:border-theme-accent text-theme-primary/80 hover:text-theme-accent rounded-md text-xs font-bold uppercase tracking-wider transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer disabled:opacity-50"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>{isUploadingAudio ? 'Đang tải...' : 'Tải file MP3'}</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-3 pt-4 border-t border-theme-subtle">
                  <button 
                    id="btn-cancel-edit-sentence"
                    type="button" 
                    onClick={handleCancelEdit} 
                    className="flex-1 px-4 py-2.5 text-xs tracking-widest uppercase font-bold border border-theme-subtle text-theme-primary/70 hover:bg-theme-hover rounded-lg transition-colors cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button 
                    id="btn-save-edit-sentence"
                    type="submit" 
                    className="flex-1 px-4 py-2.5 text-xs tracking-widest uppercase font-bold bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover rounded-lg transition-colors cursor-pointer shadow-sm"
                  >
                    Lưu thay đổi
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {/* Toast thông báo lặp lại câu quên */}
      <AnimatePresence>
        {requeuedNotice && (
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            className="fixed bottom-24 sm:bottom-6 left-4 right-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 max-w-sm z-40 px-4 py-2.5 rounded-xl bg-theme-panel border border-theme-accent/40 text-theme-accent shadow-lg flex items-center justify-center gap-2 text-xs font-semibold text-center"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>Đã xếp lại câu này để ôn lại trong phiên!</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Modal giải thích nguyên tắc khoa học Ebbinghaus & SRS */}
      <AnimatePresence>
        {showScienceModal && (
          <div
            className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
            onClick={() => setShowScienceModal(false)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              onClick={(e) => e.stopPropagation()}
              className="bg-theme-panel border border-theme-subtle rounded-2xl max-w-lg w-full p-4 sm:p-7 shadow-2xl relative my-auto max-h-[90dvh] overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3.5 mb-4 border-b border-theme-subtle">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 rounded-xl">
                    <Brain className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-theme-primary">Nguyên tắc khoa học Ebbinghaus &amp; SRS</h3>
                    <p className="text-xs text-theme-primary/50">Hệ thống lặp lại ngắt quãng (Spaced Repetition)</p>
                  </div>
                </div>
                <button
                  onClick={() => setShowScienceModal(false)}
                  className="p-1.5 text-theme-primary/50 hover:text-theme-primary rounded-lg cursor-pointer hover:bg-theme-hover transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3.5 text-xs text-theme-primary/80 leading-relaxed">
                <p>
                  Theo nghiên cứu kinh điển của nhà tâm lý học Đức <strong>Hermann Ebbinghaus</strong>, não bộ con người có xu hướng <strong>quên đi hơn 70% kiến thức mới sau 24 giờ</strong> nếu không được tái kích hoạt đúng thời điểm.
                </p>

                <div className="p-3.5 bg-theme-base rounded-xl border border-theme-subtle space-y-2.5">
                  <div className="font-bold text-theme-accent text-[11px] uppercase tracking-wider flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    Thuật toán thông minh của chế độ này:
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-red-500 font-bold shrink-0">1.</span>
                    <span><strong>Lặp lại câu quên ngay trong phiên:</strong> Khi bạn chọn &ldquo;Quên&rdquo;, câu đó sẽ tự động chèn lại vào cuối phiên để não bộ kịp thời tái kích hoạt đường mòn thần kinh trước khi bạn kết thúc.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-amber-500 font-bold shrink-0">2.</span>
                    <span><strong>Củng cố trí nhớ ngắn hạn:</strong> Các câu khó hoặc vừa học sẽ được lặp lại sau 1 &ndash; 3 ngày.</span>
                  </div>
                  <div className="flex items-start gap-2">
                    <span className="text-emerald-500 font-bold shrink-0">3.</span>
                    <span><strong>Giãn cách câu đã nhớ (Ít lặp lại hơn):</strong> Các câu bạn đã dịch trôi chảy sẽ tự động được kéo dài chu kỳ (3 ngày &rarr; 7 ngày &rarr; 16 ngày &rarr; 35 ngày...). Chúng sẽ xuất hiện với tần suất rất thấp để tránh làm mất thời gian quý báu của bạn, nhưng đảm bảo lưu giữ vĩnh viễn vào trí nhớ dài hạn.</span>
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-theme-accent/10 border border-theme-accent/20 text-theme-accent flex items-center gap-2">
                  <Info className="w-4 h-4 shrink-0" />
                  <span>Hãy luyện tập đều đặn mỗi ngày 5-10 phút để đạt phản xạ ngôn ngữ tự nhiên nhất!</span>
                </div>
              </div>

              <div className="mt-5 pt-3 border-t border-theme-subtle flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowScienceModal(false)}
                  className="px-5 py-2 bg-theme-accent text-theme-inverted font-bold text-xs uppercase tracking-wider rounded-lg hover:bg-theme-accent-hover transition-colors cursor-pointer"
                >
                  Đã hiểu
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
