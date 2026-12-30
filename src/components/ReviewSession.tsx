import React, { useState, useEffect, Fragment, useRef } from 'react';
import { motion, AnimatePresence, useMotionValue, useSpring, useMotionTemplate } from 'motion/react';
import { KanjiCard, ReviewGrade } from '../types';
import { usePersistentState } from '../hooks/usePersistentState';
import { playAudioUrl } from '../utils/playTTS';
import { notify } from '../utils/feedback';
import { isDictionaryForm, getEffectiveCardAudioUrl, getEffectiveFormAudioUrl, syncDictionaryAudioOnCardUpload } from '../utils/stringUtils';
import { ref, uploadBytes, uploadBytesResumable, getDownloadURL } from 'firebase/storage';
import { doc, setDoc } from 'firebase/firestore';
import { storage, auth, db } from '../lib/firebase';
import Markdown from 'react-markdown';
import { 
  X, 
  Trash2, 
  Volume2, 
  VolumeX,
  Edit3, 
  ArrowLeft, 
  RotateCcw, 
  Check, 
  Sparkles, 
  Flame, 
  CheckCircle2, 
  Award, 
  ChevronRight,
  BookOpen,
  Keyboard,
  HelpCircle,
  Lightbulb,
  Layers,
  ArrowRight,
  Clock,
  Zap,
  Repeat,
  Upload,
  Loader2,
  Copy,
  MoreVertical
} from 'lucide-react';
import { renderExampleHighlight, RelatedHighlight, HighlightVietnamese, HighlightProvider } from '../utils/highlight';
import ReviewEditForm from './ReviewEditForm';
import { getWordTypeBadgeStyle, WordTypeBadges } from './VocabList';
import { CelebrationBurst } from './CelebrationBurst';

interface ReviewSessionProps {
  deck?: KanjiCard[];
  dueCards: KanjiCard[];
  allTopicCards?: KanjiCard[];
  onReviewAllTopicCards?: () => void;
  onReview: (id: string, grade: ReviewGrade) => void;
  onFreeStudyReview?: (id: string, isRemember: boolean) => void;
  onClose: () => void;
  onRemoveCard: (id: string) => void;
  onUpdateCard?: (id: string, data: Partial<KanjiCard>) => void;
  isFreeStudy?: boolean;
  isDifficultReview?: boolean;
  isTopicReview?: boolean;
  topicTitle?: string;
}

function getInitialCardTargetReps(card: KanjiCard, isTopicReview: boolean): number {
  if (!isTopicReview) return 3;
  const interval = card.interval || 0;
  const repetition = card.repetition || 0;
  const freeScore = card.freeStudyScore || 0;
  const diffScore = card.difficultScore || 0;

  if (
    card.isForgotten ||
    card.manualStatus === 'learning' ||
    diffScore < 0 ||
    freeScore < 0 ||
    interval <= 1 ||
    repetition === 0
  ) {
    return 3;
  }

  if (interval >= 14 || freeScore >= 2 || card.manualStatus === 'mastered') {
    return 1;
  }

  return 2;
}

function buildTargetRepsMap(cards: KanjiCard[], isTopicReview: boolean): Record<string, number> {
  const map: Record<string, number> = {};
  for (const c of cards) {
    if (c?.id && map[c.id] === undefined) {
      map[c.id] = getInitialCardTargetReps(c, isTopicReview);
    }
  }
  return map;
}

export default function ReviewSession({
  deck = [],
  dueCards = [],
  allTopicCards,
  onReviewAllTopicCards,
  onReview,
  onFreeStudyReview,
  onClose,
  onRemoveCard,
  onUpdateCard,
  isFreeStudy = false,
  isDifficultReview = false,
  isTopicReview = false,
  topicTitle = ''
}: ReviewSessionProps) {
  // Always ensure reviewQueue has cards if deck has cards
  const [reviewQueue, setReviewQueue] = useState<KanjiCard[]>(() => {
    if (dueCards && dueCards.length > 0) return dueCards;
    if (deck && deck.length > 0) return deck;
    return [];
  });

  const [persistentCurrentIndex, setPersistentCurrentIndex] = usePersistentState('app_reviewsession_currentIndex', 0);
  const [persistentFlippedState, setPersistentFlippedState] = usePersistentState<Record<number, boolean>>('app_reviewsession_flippedState', {});
  const [topicCurrentIndex, setTopicCurrentIndex] = useState(0);
  const [topicFlippedState, setTopicFlippedState] = useState<Record<number, boolean>>({});

  const currentIndexRaw = isTopicReview ? topicCurrentIndex : persistentCurrentIndex;
  const setCurrentIndex = isTopicReview ? setTopicCurrentIndex : setPersistentCurrentIndex;
  const flippedState = isTopicReview ? topicFlippedState : persistentFlippedState;
  const setFlippedState = isTopicReview ? setTopicFlippedState : setPersistentFlippedState;

  const [autoPlayAudio, setAutoPlayAudio] = usePersistentState<boolean>('app_reviewsession_autoplay_audio', true);
  const [showShortcutHelp, setShowShortcutHelp] = useState(false);

  const deckRef = useRef<KanjiCard[]>(deck);
  deckRef.current = deck;
  const dueCardsRef = useRef<KanjiCard[]>(dueCards);
  dueCardsRef.current = dueCards;

  const sessionSignature = `${isTopicReview ? 'topic' : isDifficultReview ? 'diff' : isFreeStudy ? 'free' : 'srs'}::${(dueCards || []).map(c => c.id).join(',')}`;
  const lastSyncedSignatureRef = useRef<string>('');

  // Sync reviewQueue only when the incoming session cards actually change (not on background deck updates)
  useEffect(() => {
    if (sessionSignature !== lastSyncedSignatureRef.current) {
      lastSyncedSignatureRef.current = sessionSignature;
      if (dueCards && dueCards.length > 0) {
        setReviewQueue(dueCards);
        setTargetRepsMap(buildTargetRepsMap(dueCards, isTopicReview));
        if (isTopicReview) {
          setTopicCurrentIndex(0);
          setTopicFlippedState({});
          setSuccessCounts({});
        }
      } else if (!isTopicReview && deck && deck.length > 0) {
        setReviewQueue(deck);
        setTargetRepsMap(buildTargetRepsMap(deck, false));
      }
    }
  }, [sessionSignature, dueCards, deck, isTopicReview]);

  // Keep existing cards inside reviewQueue synchronized with background deck updates without resetting index/order
  useEffect(() => {
    if (!deck || deck.length === 0) return;
    const deckMap = new Map(deck.map(c => [c.id, c]));
    setReviewQueue(prev => {
      if (prev.length === 0) {
        return !isTopicReview && (!dueCardsRef.current || dueCardsRef.current.length === 0) ? deck : prev;
      }
      let changed = false;
      const next = prev.map(card => {
        const updated = deckMap.get(card.id);
        if (!updated || updated === card) return card;
        changed = true;
        return {
          ...updated,
          examples: updated.examples && updated.examples.length > 0 ? updated.examples : card.examples,
          kanjiExplanation: updated.kanjiExplanation || card.kanjiExplanation,
        };
      });
      return changed ? next : prev;
    });
  }, [deck, isTopicReview]);

  // Safe index calculation
  const safeIndex = reviewQueue.length > 0 ? Math.min(Math.max(0, currentIndexRaw), reviewQueue.length - 1) : 0;
  const currentCard = reviewQueue[safeIndex] || (!isTopicReview ? deck[0] : undefined);
  const showAnswer = flippedState[safeIndex] || false;
  const setShowAnswer = (val: boolean) => setFlippedState(prev => ({ ...prev, [safeIndex]: val }));

  const [successCounts, setSuccessCounts] = useState<Record<string, number>>({});
  const [targetRepsMap, setTargetRepsMap] = useState<Record<string, number>>(() =>
    buildTargetRepsMap(dueCards && dueCards.length > 0 ? dueCards : deck, isTopicReview)
  );
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<Partial<KanjiCard>>({});
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [editingExampleId, setEditingExampleId] = useState<string | null>(null);
  const [editExampleForm, setEditExampleForm] = useState<{ sentence: string; translation?: string; reading?: string; romaji?: string }>({ sentence: "" });
  const [copiedExampleId, setCopiedExampleId] = useState<string | null>(null);
  const [copiedWord, setCopiedWord] = useState(false);

  const handleCopyCurrentWord = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!currentCard) return;
    const textToCopy = currentCard.kanji || currentCard.reading || '';
    if (!textToCopy) return;
    navigator.clipboard.writeText(textToCopy);
    setCopiedWord(true);
    setTimeout(() => {
      setCopiedWord(false);
    }, 2000);
  };

  const handleCopySentence = (e: React.MouseEvent, text: string, id: string) => {
    e.stopPropagation();
    navigator.clipboard.writeText(text);
    setCopiedExampleId(id);
    setTimeout(() => {
      setCopiedExampleId(prev => prev === id ? null : prev);
    }, 2000);
  };

  const [readingInput, setReadingInput] = useState('');
  const [inputError, setInputError] = useState(false);
  const [wrongMcqOption, setWrongMcqOption] = useState<string | null>(null);
  
  const [exerciseType, setExerciseType] = useState<'typing_reading' | 'mcq_meaning' | 'mcq_reading' | 'flip'>('flip');
  const [mcqOptions, setMcqOptions] = useState<string[]>([]);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [showDetailedGrades, setShowDetailedGrades] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const cardContentRef = useRef<HTMLDivElement>(null);
  const pointerTiltX = useMotionValue(0);
  const pointerTiltY = useMotionValue(0);
  const spotX = useMotionValue(50);
  const spotY = useMotionValue(50);
  const smoothTiltX = useSpring(pointerTiltX, { stiffness: 260, damping: 24 });
  const smoothTiltY = useSpring(pointerTiltY, { stiffness: 260, damping: 24 });
  const spotlightBg = useMotionTemplate`radial-gradient(420px circle at ${spotX}% ${spotY}%, rgba(255, 255, 255, 0.14), transparent 65%)`;
  const [flippedCardKey, setFlippedCardKey] = useState<string | null>(null);
  const activeCardKey = currentCard ? `${currentCard.id}-${safeIndex}` : '';
  const isReturningToFront = !showAnswer && flippedCardKey === activeCardKey && activeCardKey !== '';

  useEffect(() => {
    if (showAnswer && activeCardKey) {
      setFlippedCardKey(activeCardKey);
    }
  }, [showAnswer, activeCardKey]);

  const handleCardMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (showAnswer) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    pointerTiltX.set((0.5 - ny) * 6);
    pointerTiltY.set((nx - 0.5) * 7);
    spotX.set(nx * 100);
    spotY.set(ny * 100);
  };

  const resetCardTilt = () => {
    pointerTiltX.set(0);
    pointerTiltY.set(0);
    spotX.set(50);
    spotY.set(50);
  };

  // Close more menu when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        setShowMoreMenu(false);
      }
    }
    if (showMoreMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [showMoreMenu]);

  // Sync TTS events
  useEffect(() => {
    const handleTTSGenerated = (e: any) => {
      const { text, audioUrl } = e.detail;
      if (!text || !audioUrl) return;
      
      setReviewQueue(prev => prev.map(card => {
        let updated = false;
        const newCard = { ...card };
        
        if (newCard.examples) {
          newCard.examples = newCard.examples.map(ex => {
            if (ex.sentence === text && ex.audioUrl !== audioUrl) {
              updated = true;
              return { ...ex, audioUrl, hasAudio: true };
            }
            return ex;
          });
        }
        
        if (newCard.forms) {
          newCard.forms = newCard.forms.map(form => {
            if (form.value === text && form.audioUrl !== audioUrl) {
              updated = true;
              return { ...form, audioUrl, hasAudio: true };
            }
            return form;
          });
        }
        
        return updated ? newCard : card;
      }));
    };
    
    window.addEventListener('tts-generated', handleTTSGenerated);
    return () => window.removeEventListener('tts-generated', handleTTSGenerated);
  }, []);

  // Reset internal states when current card/index changes (never re-shuffle on background deck updates)
  const currentCardId = currentCard?.id;
  const currentCardMeaning = currentCard?.meaning;
  useEffect(() => {
    setReadingInput('');
    setInputError(false);
    setWrongMcqOption(null);
    if (cardContentRef.current) {
      cardContentRef.current.scrollTop = 0;
    }

    if (isFreeStudy && currentCardId) {
      const correctAnswer = String(currentCardMeaning || '').trim();
      if (!correctAnswer) {
        setExerciseType('flip');
        setMcqOptions([]);
        return;
      }

      const correctLower = correctAnswer.toLowerCase();
      const seenLower = new Set<string>([correctLower]);
      const distractorPool: string[] = [];

      const collectFromList = (list: KanjiCard[]) => {
        for (const c of list) {
          const m = String(c?.meaning || '').trim();
          if (!m) continue;
          const lower = m.toLowerCase();
          if (!seenLower.has(lower)) {
            seenLower.add(lower);
            distractorPool.push(m);
          }
        }
      };

      // Prioritize distractors from current session cards, then supplement from full mainDeck
      collectFromList(dueCardsRef.current || []);
      if (distractorPool.length < 12) {
        collectFromList(deckRef.current || []);
      }

      if (distractorPool.length === 0) {
        setExerciseType('flip');
        setMcqOptions([]);
      } else {
        setExerciseType('mcq_meaning');
        for (let i = distractorPool.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [distractorPool[i], distractorPool[j]] = [distractorPool[j], distractorPool[i]];
        }

        const shuffledWrong = distractorPool.slice(0, 3);
        const finalOptions = [correctAnswer, ...shuffledWrong];

        for (let i = finalOptions.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [finalOptions[i], finalOptions[j]] = [finalOptions[j], finalOptions[i]];
        }

        setMcqOptions(finalOptions);
      }
    } else {
      setExerciseType('flip');
      setMcqOptions([]);
    }
  }, [safeIndex, currentCardId, currentCardMeaning, isFreeStudy, isDifficultReview, isTopicReview]);

  // Auto-play audio when card flips to back (only if MP3 exists)
  useEffect(() => {
    if (showAnswer && autoPlayAudio && currentCard && currentCard.audioUrl) {
      const timer = setTimeout(() => {
        handleSpeak(null, currentCard.kanji || currentCard.reading, currentCard.audioUrl, true);
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [showAnswer, autoPlayAudio, safeIndex, currentCard]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }
      if (isEditing || confirmingDeleteId || editingExampleId) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (showShortcutHelp) {
          setShowShortcutHelp(false);
        } else {
          onClose();
        }
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setShowShortcutHelp(prev => !prev);
        return;
      }

      if (e.key === ' ' || e.key === 'Enter') {
        if (!showAnswer) {
          e.preventDefault();
          setShowAnswer(true);
        }
        return;
      }

      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        if (currentCard) {
          handleSpeak(null, currentCard.kanji || currentCard.reading, currentCard.audioUrl);
        }
        return;
      }

      if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        if (currentCard) {
          startEdit();
        }
        return;
      }

      if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        if (currentCard) {
          handleCopyCurrentWord();
        }
        return;
      }

      if (showAnswer) {
        if (!isFreeStudy) {
          if (showDetailedGrades) {
            if (e.key === '1') {
              e.preventDefault();
              handleGrade('forgot');
            } else if (e.key === '2') {
              e.preventDefault();
              handleGrade('hard');
            } else if (e.key === '3') {
              e.preventDefault();
              handleGrade('good');
            } else if (e.key === '4') {
              e.preventDefault();
              handleGrade('easy');
            }
          } else {
            if (e.key === '1') {
              e.preventDefault();
              handleGrade('forgot');
            } else if (e.key === '2') {
              e.preventDefault();
              handleGrade('good');
            }
          }
        } else {
          if (e.key === '1') {
            e.preventDefault();
            handleFreeStudyForgot();
          } else if (e.key === '2' || e.key === '3') {
            e.preventDefault();
            handleFreeStudyRemember();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showAnswer, isEditing, confirmingDeleteId, editingExampleId, isFreeStudy, currentCard, safeIndex, showShortcutHelp]);

  // Empty or loading state if queue has no cards
  if (!currentCard && reviewQueue.length === 0) {
    if (isTopicReview) {
      return (
        <div className="fixed inset-0 bg-theme-base z-50 flex flex-col items-center justify-center p-6 text-center">
          <h3 className="text-lg font-serif font-bold text-theme-primary mb-2">Không còn từ vựng trong phiên ôn chuyên đề</h3>
          <p className="text-xs text-theme-primary/60 max-w-sm mb-6">Tất cả thẻ trong chuyên đề này đã được bỏ khỏi phiên ôn hiện tại.</p>
          <button onClick={onClose} className="px-6 py-2.5 rounded-xl bg-theme-accent text-theme-inverted text-xs font-bold uppercase tracking-wider cursor-pointer">
            Quay lại Chuyên đề
          </button>
        </div>
      );
    }
    return (
      <div className="fixed inset-0 bg-theme-base z-50 flex flex-col items-center justify-center p-6 text-center">
        <div className="w-12 h-12 border-4 border-theme-subtle border-t-theme-accent rounded-full animate-spin mb-4" />
        <h3 className="text-lg font-serif font-bold text-theme-primary mb-2">Đang tải từ vựng...</h3>
        <p className="text-xs text-theme-primary/60 max-w-sm mb-6">Hệ thống đang chuẩn bị danh sách thẻ học cho bạn.</p>
        <button onClick={onClose} className="px-6 py-2.5 rounded-xl border border-theme-subtle hover:bg-theme-hover text-xs font-bold uppercase tracking-wider">
          Quay lại Trang Chủ
        </button>
      </div>
    );
  }

  // Truly finished session view (when user reviewed all cards)
  const isFinished = reviewQueue.length > 0 && currentIndexRaw >= reviewQueue.length;
  if (isFinished) {
    return (
      <div className="fixed inset-0 bg-theme-base z-50 flex flex-col items-center justify-center p-4 sm:p-6 overflow-y-auto">
        <CelebrationBurst active={true} showStamp={false} />
        <div className="bg-theme-panel border border-theme-subtle p-8 sm:p-12 text-center max-w-lg w-full rounded-3xl shadow-2xl relative overflow-hidden">
          <div className="flex flex-col items-center justify-center gap-3 mb-5">
            <span className="hanko-seal-solid w-16 h-16 text-2xl tracking-tight animate-hanko-stamp select-none" aria-hidden="true">
              完了
            </span>
            <span className="text-xs font-semibold uppercase tracking-widest text-theme-accent">
              Hoàn tất xuất sắc
            </span>
          </div>

          <h2 className="text-2xl sm:text-3xl font-serif text-theme-primary font-bold mb-3 tracking-tight">
            Phiên Học Đã Hoàn Thành!
          </h2>

          <p className="text-theme-primary/70 mb-6 text-xs sm:text-sm leading-relaxed max-w-sm mx-auto">
            {isTopicReview 
              ? <>Bạn đã ôn tập xong toàn bộ <strong>{Object.keys(targetRepsMap).length || reviewQueue.length} từ vựng</strong> ưu tiên trong chuyên đề này!</>
              : <>Bạn đã ôn tập xong toàn bộ <strong>{reviewQueue.length} từ vựng</strong> trong phiên này. Sự kiên trì mỗi ngày là chìa khóa để phản xạ tự nhiên.</>
            }
          </p>

          {isTopicReview && allTopicCards && allTopicCards.length > (dueCards?.length || 0) && (
            <div className="mb-6 px-3.5 py-2.5 rounded-2xl bg-theme-base-alt border border-theme-subtle text-xs text-theme-primary/75 flex flex-col sm:flex-row items-center justify-between gap-2">
              <span>
                Đã tự động giãn bớt <strong>{allTopicCards.length - (dueCards?.length || 0)}</strong> từ đã thuộc vững.
              </span>
              {onReviewAllTopicCards && (
                <button
                  type="button"
                  onClick={onReviewAllTopicCards}
                  className="text-theme-accent hover:underline font-bold shrink-0 cursor-pointer"
                >
                  Ôn toàn bộ ({allTopicCards.length} từ)
                </button>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 mb-8 bg-theme-base-alt/70 p-4 rounded-2xl border border-theme-subtle">
            <div className="text-center p-2">
              <div className="text-3xl font-serif font-bold text-theme-accent">{reviewQueue.length}</div>
              <div className="text-[11px] text-theme-primary/60 uppercase tracking-wider font-medium mt-1">Lượt đã ôn tập</div>
            </div>
            <div className="text-center p-2">
              <div className="text-3xl font-serif font-bold text-emerald-600 dark:text-emerald-400">100%</div>
              <div className="text-[11px] text-theme-primary/60 uppercase tracking-wider font-medium mt-1">Mục tiêu phiên</div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <button 
              onClick={() => {
                const initialList = dueCards && dueCards.length > 0 ? dueCards : deck;
                setSuccessCounts({});
                setReviewQueue(initialList);
                setTargetRepsMap(buildTargetRepsMap(initialList, isTopicReview));
                setCurrentIndex(0);
                setFlippedState({});
              }}
              className="flex-1 py-3.5 px-4 rounded-2xl border border-theme-subtle hover:bg-theme-hover text-theme-primary text-xs font-bold uppercase tracking-wider transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Ôn lại từ đầu</span>
            </button>
            <button 
              onClick={onClose}
              className="flex-1 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold py-3.5 px-4 rounded-2xl uppercase tracking-wider text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] shadow-md cursor-pointer flex items-center justify-center gap-2"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>{isTopicReview ? 'Quay lại Chuyên đề' : 'Trở về Trang Chủ'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const handleGrade = (grade: ReviewGrade) => {
    onReview(currentCard.id, grade);
    setFlippedState(fs => ({ ...fs, [safeIndex + 1]: false }));
    setCurrentIndex(prev => prev + 1);
  };

  const handleFreeStudyRemember = () => {
    if (onFreeStudyReview) onFreeStudyReview(currentCard.id, true);
    
    const targetReps = targetRepsMap[currentCard.id] ?? getInitialCardTargetReps(currentCard, isTopicReview);
    const count = (successCounts[currentCard.id] || 0) + 1;
    setSuccessCounts(prev => ({ ...prev, [currentCard.id]: count }));

    if (count < targetReps) {
      setReviewQueue(prev => {
        const newQueue = [...prev];
        const offset = count === 1 ? 4 : 6;
        const insertIndex = Math.min(newQueue.length, safeIndex + offset);
        newQueue.splice(insertIndex, 0, currentCard);
        return newQueue;
      });
    }

    setFlippedState(fs => ({ ...fs, [safeIndex + 1]: false }));
    setCurrentIndex(prev => prev + 1);
  };

  const handleFreeStudyForgot = () => {
    if (onFreeStudyReview) onFreeStudyReview(currentCard.id, false);
    // Forgotten mid-session -> enforce full 3-step active recall & insert soon for immediate correction
    setTargetRepsMap(prev => ({ ...prev, [currentCard.id]: 3 }));
    setReviewQueue(prev => {
      const newQueue = [...prev];
      const insertIndex = Math.min(newQueue.length, safeIndex + 3);
      newQueue.splice(insertIndex, 0, currentCard);
      return newQueue;
    });
    setFlippedState(fs => ({ ...fs, [safeIndex + 1]: false }));
    setCurrentIndex(prev => prev + 1);
  };

  const handleCheckReading = () => {
    if (String(readingInput || "").trim() === String(currentCard.reading || "").trim()) {
      setInputError(false);
      setShowAnswer(true);
    } else {
      setInputError(true);
    }
  };

  const handleMcqSelect = (option: string) => {
    const field = exerciseType === 'mcq_meaning' ? 'meaning' : 'reading';
    if (String(option || '').trim() === String(currentCard[field] || '').trim()) {
      setInputError(false);
      setWrongMcqOption(null);
      setShowAnswer(true);
    } else {
      setInputError(true);
      setWrongMcqOption(option);
    }
  };

  const handleDelete = () => {
    if (currentCard.id.startsWith('topic-')) {
      setReviewQueue(prev => prev.filter(c => c.id !== currentCard.id));
      setShowAnswer(false);
      notify.info('Đã bỏ thẻ này khỏi phiên ôn tập hiện tại.');
      return;
    }
    setConfirmingDeleteId(currentCard.id);
  };

  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadingExampleId, setUploadingExampleId] = useState<string | null>(null);
  const [exampleUploadProgress, setExampleUploadProgress] = useState(0);

  const uploadAudioFile = async (file: File, onProgress?: (percent: number) => void): Promise<string> => {
    if (!file.type.startsWith('audio/')) {
      throw new Error('Vui lòng chọn file âm thanh hợp lệ (mp3, m4a, wav, v.v.)');
    }
    const uid = auth.currentUser?.uid;
    onProgress?.(12);

    try {
      if (!uid) throw new Error("Chưa đăng nhập");
      const filename = `users/${uid}/audio/${Date.now()}_${file.name}`;
      const storageRef = ref(storage, filename);

      const uploadTask = uploadBytesResumable(storageRef, file);

      const downloadUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          try { uploadTask.cancel(); } catch {}
          reject(new Error("Timeout khi upload Cloud"));
        }, 15000);

        uploadTask.on(
          'state_changed',
          (snapshot) => {
            if (snapshot.totalBytes > 0) {
              const p = Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 85);
              onProgress?.(Math.max(15, p));
            }
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
          async () => {
            clearTimeout(timer);
            onProgress?.(92);
            try {
              const url = await getDownloadURL(uploadTask.snapshot.ref);
              onProgress?.(100);
              resolve(url);
            } catch (err) {
              reject(err);
            }
          }
        );
      });

      return downloadUrl;
    } catch (err) {
      console.warn("Storage upload failed, falling back to Firestore", err);
      if (file.size > 800 * 1024) {
        throw new Error('File mp3 quá lớn (Vượt quá 800KB). Vui lòng dùng file nhẹ hơn.');
      }
      onProgress?.(30);
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onprogress = (event) => {
          if (event.lengthComputable && event.total > 0) {
            const p = Math.round((event.loaded / event.total) * 55) + 30;
            onProgress?.(Math.min(85, p));
          }
        };
        reader.onloadend = async () => {
          try {
            onProgress?.(90);
            if (uid) {
              const audioId = Date.now() + "_" + Math.random().toString(36).substring(7);
              const audioDocRef = doc(db, 'global_audio', audioId);
              await setDoc(audioDocRef, { data: reader.result as string, createdAt: Date.now() });
              onProgress?.(100);
              resolve('firestore:' + audioId);
            } else {
              onProgress?.(100);
              resolve(reader.result as string);
            }
          } catch (e) {
            reject(e);
          }
        };
        reader.onerror = () => reject(new Error("Lỗi đọc file âm thanh"));
        reader.readAsDataURL(file);
      });
    }
  };

  const handleUploadCardAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !currentCard) return;
    try {
      setIsUploadingAudio(true);
      setUploadProgress(10);
      const url = await uploadAudioFile(file, (p) => setUploadProgress(p));
      setUploadProgress(100);
      const updatedCard = syncDictionaryAudioOnCardUpload(currentCard, url);
      const updates = { audioUrl: url, hasAudio: true, forms: updatedCard.forms };
      if (onUpdateCard) {
        onUpdateCard(currentCard.id, updates);
      }
      setReviewQueue(prev => prev.map(c => c.id === currentCard.id ? { ...c, ...updates } : c));
      
      // Short delay so user perceives 100% completion before playing
      await new Promise(r => setTimeout(r, 400));
      playAudioUrl(url, currentCard.kanji || currentCard.reading);
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setIsUploadingAudio(false);
      setUploadProgress(0);
      if (e.target) e.target.value = '';
    }
  };

  const handleUploadExampleAudio = async (e: React.ChangeEvent<HTMLInputElement>, exampleId: string) => {
    const file = e.target.files?.[0];
    if (!file || !currentCard || !currentCard.examples) return;
    try {
      setUploadingExampleId(exampleId);
      setExampleUploadProgress(15);
      const url = await uploadAudioFile(file, (p) => setExampleUploadProgress(p));
      setExampleUploadProgress(100);
      const updatedExamples = currentCard.examples.map(ex => 
        ex.id === exampleId ? { ...ex, audioUrl: url, hasAudio: true } : ex
      );
      if (onUpdateCard) {
        onUpdateCard(currentCard.id, { examples: updatedExamples });
      }
      setReviewQueue(prev => prev.map(c => c.id === currentCard.id ? { ...c, examples: updatedExamples } : c));
      await new Promise(r => setTimeout(r, 400));
      playAudioUrl(url);
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh câu ví dụ');
    } finally {
      setUploadingExampleId(null);
      setExampleUploadProgress(0);
      if (e.target) e.target.value = '';
    }
  };

  const handleSpeak = (e: React.MouseEvent | null, text: string, audioUrl?: string | null, silentIfNoAudio: boolean = false) => {
    if (e) e.stopPropagation();

    if (audioUrl) {
      setIsPlayingAudio(true);
      setTimeout(() => setIsPlayingAudio(false), 1200);
      playAudioUrl(audioUrl, text);
      return;
    }

    // Tuyệt đối không phát bằng bộ phát âm thanh mặc định của google nếu chưa có file mp3 hoàn chỉnh
    if (!silentIfNoAudio && e) {
      notify.warning('Từ vựng này chưa có file MP3 hoàn chỉnh. Vui lòng bấm nút "Tải lên file MP3" để nạp file âm thanh chuẩn.');
    }
  };

  const sessionSourceCards = dueCards && dueCards.length > 0 ? dueCards : deck;
  const totalGoal = sessionSourceCards.reduce((sum, c) => {
    const t = targetRepsMap[c.id] ?? getInitialCardTargetReps(c, isTopicReview);
    return sum + t;
  }, 0);
  const currentProgress = Object.entries(successCounts).reduce((acc: number, [id, count]: [string, number]) => {
    const t = targetRepsMap[id] ?? 3;
    return acc + Math.min(count, t);
  }, 0);
  const progressPercent = isFreeStudy 
    ? (totalGoal > 0 ? (currentProgress / totalGoal) * 100 : 0)
    : (reviewQueue.length > 0 ? ((safeIndex) / reviewQueue.length) * 100 : 0);
  const currentCardProgress = successCounts[currentCard?.id] || 0;
  const currentCardTargetReps = currentCard ? (targetRepsMap[currentCard.id] ?? getInitialCardTargetReps(currentCard, isTopicReview)) : 3;

  const startEdit = () => {
    setEditForm(currentCard);
    setIsEditing(true);
  };

  const handleSaveEdit = () => {
    if (onUpdateCard && currentCard) {
      onUpdateCard(currentCard.id, editForm);
      setReviewQueue(prev => prev.map(c => c.id === currentCard.id ? { ...c, ...editForm } : c));
    }
    setIsEditing(false);
  };

  const modeTitle = isTopicReview
    ? `Ôn từ vựng chuyên đề${topicTitle ? `: ${topicTitle}` : ''}`
    : isDifficultReview 
      ? 'Ôn từ hay quên (Khó)'
      : isFreeStudy 
        ? 'Ôn tập tự do (Học nhồi)' 
        : 'Ôn tập ngắt quãng SRS';

  // Fallback word display
  const primaryDisplayWord = currentCard.kanji || currentCard.reading || currentCard.meaning || 'Từ vựng';

  return (
    <div className="fixed inset-0 bg-theme-base z-50 font-sans text-theme-primary flex flex-col overflow-hidden select-none pt-safe pl-safe pr-safe">
      
      {/* Top App Bar Header */}
      <header className="shrink-0 w-full bg-theme-panel/95 backdrop-blur-md border-b border-theme-subtle px-3 sm:px-6 py-2.5 z-20 flex items-center justify-between gap-2 sm:gap-3 shadow-xs">
        
        {/* Left: Exit & Mode */}
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button 
            onClick={onClose}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-theme-subtle hover:bg-theme-hover text-theme-primary/70 hover:text-theme-primary transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] text-xs font-medium cursor-pointer"
            title="Thoát phiên học (Esc)"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Thoát</span>
            <kbd className="hidden md:inline text-[10px] font-mono opacity-50 px-1 rounded bg-theme-base-alt">Esc</kbd>
          </button>

          <div
            className="hidden sm:flex items-center gap-2 px-3 py-1 rounded-xl bg-theme-base-alt border border-theme-subtle max-w-[180px] md:max-w-[260px]"
            title={modeTitle}
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${isDifficultReview ? 'bg-red-500' : isFreeStudy ? 'bg-blue-500' : 'bg-amber-500'}`} />
            <span className="text-[11px] font-semibold text-theme-primary/80 truncate">{modeTitle}</span>
          </div>
        </div>

        {/* Center: Progress & Counter */}
        <div className="flex-1 max-w-md mx-auto flex flex-col items-center gap-1 px-2">
          <div className="w-full flex items-center justify-between text-[11px] font-mono text-theme-primary/70">
            <span className="font-semibold text-theme-accent">
              Từ {safeIndex + 1} <span className="opacity-50">/</span> {reviewQueue.length}
            </span>
            <span className="opacity-60 text-[10px]">
              {reviewQueue.length - safeIndex} từ còn lại ({Math.round(progressPercent)}%)
            </span>
          </div>
          
          <div className="w-full h-2 bg-theme-base-alt rounded-full overflow-hidden border border-theme-subtle/50">
            <div 
              className={`h-full rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ${isDifficultReview ? 'bg-red-500' : isFreeStudy ? 'bg-blue-500' : 'bg-theme-accent'}`}
              style={{ width: `${Math.max(5, progressPercent)}%` }}
            />
          </div>
        </div>

        {/* Right: Actions (Clean & Minimalist for Mobile) */}
        <div className="flex items-center gap-1 sm:gap-2 shrink-0">
          
          {/* Replay Current Word Audio */}
          {currentCard && (
            <button
              type="button"
              onClick={(e) => handleSpeak(e, currentCard.kanji || currentCard.reading, currentCard.audioUrl)}
              className={`p-2 rounded-xl border border-theme-subtle hover:bg-theme-hover transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                isPlayingAudio ? 'bg-theme-accent/15 border-theme-accent/40 text-theme-accent' : 'text-theme-primary/70 hover:text-theme-accent'
              }`}
              title="Phát âm từ vựng"
            >
              <Volume2 className={`w-4 h-4 ${isPlayingAudio ? 'animate-pulse text-theme-accent' : ''}`} />
            </button>
          )}

          {/* Quick Edit (Desktop only, mobile has it in More menu) */}
          {!isEditing && (
            <button
              type="button"
              onClick={startEdit}
              className="hidden sm:flex p-2 rounded-xl border border-theme-subtle hover:bg-theme-hover text-theme-primary/70 hover:text-theme-primary transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer"
              title="Chỉnh sửa từ vựng"
            >
              <Edit3 className="w-4 h-4" />
            </button>
          )}

          {/* More Options Dropdown (Tùy chọn) */}
          <div className="relative" ref={moreMenuRef}>
            <button
              type="button"
              onClick={() => setShowMoreMenu(prev => !prev)}
              className={`p-2 rounded-xl border transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                showMoreMenu 
                  ? 'bg-theme-accent/15 border-theme-accent text-theme-accent' 
                  : 'border-theme-subtle text-theme-primary/70 hover:bg-theme-hover hover:text-theme-primary'
              }`}
              title="Tùy chọn khác"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {showMoreMenu && (
              <div className="absolute right-0 top-full mt-2 w-52 bg-theme-panel border border-theme-subtle rounded-2xl shadow-2xl p-1.5 z-50 flex flex-col gap-1 text-xs">
                {!isEditing && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false);
                      startEdit();
                    }}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl hover:bg-theme-hover text-theme-primary transition-colors cursor-pointer text-left w-full"
                  >
                    <Edit3 className="w-4 h-4 text-theme-accent" />
                    <span className="font-medium">Chỉnh sửa từ vựng</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setAutoPlayAudio(!autoPlayAudio);
                    setShowMoreMenu(false);
                  }}
                  className="flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-theme-hover text-theme-primary transition-colors cursor-pointer text-left w-full"
                >
                  <div className="flex items-center gap-2.5">
                    {autoPlayAudio ? <Volume2 className="w-4 h-4 text-theme-accent" /> : <VolumeX className="w-4 h-4 text-theme-primary/50" />}
                    <span className="font-medium">Tự phát âm thanh</span>
                  </div>
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${autoPlayAudio ? 'bg-theme-accent/20 text-theme-accent' : 'bg-theme-base-alt text-theme-primary/50'}`}>
                    {autoPlayAudio ? 'BẬT' : 'TẮT'}
                  </span>
                </button>

                {isTopicReview && allTopicCards && allTopicCards.length > (dueCards?.length || 0) && onReviewAllTopicCards && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false);
                      onReviewAllTopicCards();
                    }}
                    className="flex items-center justify-between px-3 py-2.5 rounded-xl hover:bg-theme-hover text-theme-accent transition-colors cursor-pointer text-left w-full"
                  >
                    <div className="flex items-center gap-2.5">
                      <Layers className="w-4 h-4" />
                      <span className="font-medium">Ôn tất cả từ ({allTopicCards.length})</span>
                    </div>
                  </button>
                )}

                <div className="h-px bg-theme-subtle/60 my-0.5" />

                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    handleDelete();
                  }}
                  className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl hover:bg-red-500/10 text-red-500 transition-colors cursor-pointer text-left w-full"
                >
                  <Trash2 className="w-4 h-4" />
                  <span className="font-medium">
                    {currentCard?.id?.startsWith('topic-') ? 'Bỏ khỏi phiên ôn này' : 'Xóa từ vựng này'}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 min-h-0 w-full overflow-y-auto px-2.5 sm:px-6 py-2 sm:py-4 flex flex-col items-center">
        
        <div className="w-full max-w-3xl flex-1 flex flex-col items-center justify-center my-auto py-1 sm:py-2">
          
          {isEditing ? (
            <ReviewEditForm 
              editForm={editForm}
              setEditForm={setEditForm}
              onSave={handleSaveEdit}
              onCancel={() => setIsEditing(false)}
            />
          ) : (
            <div className="w-full flex flex-col items-center">
              
              {/* 3D Flip Flashcard Stage */}
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={`${currentCard.id}-${safeIndex}`}
                  initial={{ opacity: 0, y: 18, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -14, scale: 0.97 }}
                  transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                  onMouseMove={handleCardMouseMove}
                  onMouseLeave={resetCardTilt}
                  className="w-full relative group pb-5"
                  style={{ perspective: 1800 }}
                >
                  {/* Tactile Stacked Deck Edges Behind Active Card */}
                  {!showAnswer && (
                    <>
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-8 bottom-2 h-8 rounded-3xl bg-theme-panel/60 border border-theme-subtle/70 shadow-sm transition-transform duration-300 group-hover:translate-y-0.5"
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-x-4 bottom-3.5 h-8 rounded-3xl bg-theme-panel/85 border border-theme-subtle/90 shadow-md transition-transform duration-300 group-hover:translate-y-0.5"
                      />
                    </>
                  )}

                  {/* Dynamic Desk Floor Shadow (narrows at 90deg edge-on, lands softly at 0/180deg) */}
                  <motion.div
                    aria-hidden="true"
                    initial={false}
                    animate={{
                      scaleX: showAnswer ? [1, 0.28, 1] : isReturningToFront ? [1, 0.32, 1] : 1,
                      opacity: showAnswer ? [0.45, 0.16, 0.55] : isReturningToFront ? [0.4, 0.16, 0.4] : 0.4,
                    }}
                    transition={{
                      duration: 0.72,
                      times: [0, 0.45, 1],
                      ease: 'easeInOut',
                    }}
                    className="pointer-events-none absolute inset-x-10 bottom-0 h-5 rounded-full bg-black/25 dark:bg-black/60 blur-lg"
                  />

                  {/* Interactive Tilt Layer */}
                  <motion.div
                    style={{
                      rotateX: showAnswer ? 0 : smoothTiltX,
                      rotateY: showAnswer ? 0 : smoothTiltY,
                      transformStyle: 'preserve-3d',
                    }}
                    className="w-full relative"
                  >
                    {/* Physical 3D Flipping Card (Locked identical height on both sides -> ZERO mid-flip height jump) */}
                    <motion.div
                      initial={false}
                      animate={{
                        rotateY: showAnswer ? 180 : 0,
                        rotateX: showAnswer ? [0, 7, 0] : isReturningToFront ? [0, -5, 0] : 0,
                        rotateZ: showAnswer ? [0, -1.8, 0] : isReturningToFront ? [0, 1.4, 0] : 0,
                        scale: showAnswer ? [1, 0.93, 1.035, 1] : isReturningToFront ? [1, 0.94, 1.02, 1] : 1,
                      }}
                      transition={{
                        rotateY: {
                          type: 'spring',
                          stiffness: 165,
                          damping: 19,
                          mass: 1.05,
                        },
                        rotateX: {
                          duration: 0.68,
                          times: [0, 0.42, 1],
                          ease: 'easeInOut',
                        },
                        rotateZ: {
                          duration: 0.68,
                          times: [0, 0.42, 1],
                          ease: 'easeInOut',
                        },
                        scale: {
                          duration: 0.72,
                          times: [0, 0.28, 0.68, 1],
                          ease: [0.22, 1, 0.36, 1],
                        },
                      }}
                      style={{ transformStyle: 'preserve-3d' }}
                      className="w-full grid grid-cols-1 relative"
                    >
                      {/* FRONT FACE */}
                      <div
                        onClick={() => {
                          if (!(isFreeStudy && exerciseType !== 'flip')) {
                            if (!showAnswer) {
                              resetCardTilt();
                              setShowAnswer(true);
                            }
                          }
                        }}
                        style={{
                          backfaceVisibility: 'hidden',
                          WebkitBackfaceVisibility: 'hidden',
                          transform: 'rotateY(0deg) translateZ(1px)',
                        }}
                        className={`col-start-1 row-start-1 w-full h-[54dvh] min-h-[330px] max-h-[540px] sm:h-[60dvh] sm:min-h-[430px] sm:max-h-[600px] md:h-[63dvh] md:max-h-[640px] bg-theme-panel border border-theme-subtle rounded-3xl shadow-xl shadow-black/8 dark:shadow-black/45 overflow-hidden flex flex-col relative transition-colors duration-300 ${
                          showAnswer
                            ? 'pointer-events-none select-none'
                            : !(isFreeStudy && exerciseType !== 'flip')
                              ? 'cursor-pointer hover:border-theme-accent/55'
                              : ''
                        }`}
                      >
                        {/* Interactive Cursor Spotlight */}
                        {!showAnswer && (
                          <motion.div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-20 opacity-0 group-hover:opacity-100 transition-opacity duration-300"
                            style={{ background: spotlightBg }}
                          />
                        )}

                        {/* Mid-Flip Shading Veil */}
                        <motion.div
                          aria-hidden="true"
                          initial={false}
                          animate={{ opacity: showAnswer ? [0, 0.22, 0] : 0 }}
                          transition={{ duration: 0.45 }}
                          className="pointer-events-none absolute inset-0 bg-black z-20"
                        />

                        {/* Subtle Top Ambient Aura */}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-theme-accent/[0.07] via-theme-accent/[0.02] to-transparent"
                        />

                        {/* Front Card Interior Header */}
                        <div className="w-full px-3.5 sm:px-6 pt-3.5 sm:pt-5 pb-2.5 sm:pb-3 flex items-center justify-between flex-wrap gap-2 border-b border-theme-subtle/50 shrink-0 bg-theme-panel/95 relative z-10">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-theme-accent">
                              Mặt trước (Từ vựng)
                            </span>
                            <WordTypeBadges
                              wordType={currentCard.wordType}
                              kanji={currentCard.kanji}
                              reading={currentCard.reading}
                              meaning={currentCard.meaning}
                            />
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={handleCopyCurrentWord}
                              className={`p-1.5 px-2.5 rounded-lg text-xs font-semibold border transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                                copiedWord
                                  ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border-emerald-500/40'
                                  : 'bg-theme-base-alt hover:bg-theme-hover text-theme-primary/80 hover:text-theme-accent border-theme-subtle'
                              }`}
                              title="Sao chép từ vựng (Phím C)"
                            >
                              {copiedWord ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-500 stroke-[3]" />
                                  <span className="text-emerald-600 dark:text-emerald-400 font-bold text-[11px]">Đã chép từ</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span className="text-[11px]">Sao chép</span>
                                </>
                              )}
                            </button>

                            <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono text-theme-primary/60">
                              {isTopicReview && (
                                <span
                                  className={`text-[10px] font-sans font-semibold px-2 py-0.5 rounded-md border ${
                                    currentCardTargetReps === 1
                                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                      : currentCardTargetReps === 2
                                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25'
                                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25'
                                  }`}
                                  title={
                                    currentCardTargetReps === 1
                                      ? 'Từ đã nhớ: chỉ kiểm tra nhanh 1 lần'
                                      : currentCardTargetReps === 2
                                        ? 'Từ đang củng cố: nhắc lại 2 lần'
                                        : 'Từ mới hoặc hay quên: ôn kỹ 3 lần'
                                  }
                                >
                                  {currentCardTargetReps === 1 ? 'Đã nhớ (1 lần)' : currentCardTargetReps === 2 ? 'Củng cố (2 lần)' : 'Ôn kỹ (3 lần)'}
                                </span>
                              )}
                              {isFreeStudy && (
                                <div className="flex items-center gap-1 mr-1">
                                  {Array.from({ length: currentCardTargetReps }, (_, i) => (
                                    <span
                                      key={i}
                                      className={`w-1.5 h-1.5 rounded-full ${i < currentCardProgress ? 'bg-theme-accent' : 'bg-theme-subtle'}`}
                                    />
                                  ))}
                                </div>
                              )}
                              <span className="text-theme-accent font-bold">{safeIndex + 1}</span>
                              <span>/</span>
                              <span>{reviewQueue.length}</span>
                            </div>
                          </div>
                        </div>

                        {/* Front Body */}
                        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-10 sm:py-8 flex flex-col items-center justify-center text-center relative z-10 custom-scrollbar">
                          <div className="w-full flex-1 flex flex-col items-center justify-center text-center my-auto gap-5 py-2 sm:py-4">
                            {/* Hero Kanji / Word */}
                            <div className="flex flex-col items-center gap-3">
                              <h1 className="text-5xl sm:text-7xl md:text-8xl font-serif text-theme-primary font-bold tracking-tight break-words max-w-full leading-tight select-text transition-transform duration-300 group-hover:scale-[1.03]">
                                {primaryDisplayWord}
                              </h1>

                              {/* Audio Play Button */}
                              {currentCard.audioUrl && (
                                <div className="flex flex-col items-center mt-2">
                                  <button
                                    type="button"
                                    onClick={(e) => handleSpeak(e, currentCard.kanji || currentCard.reading, currentCard.audioUrl)}
                                    className="w-12 h-12 rounded-2xl flex items-center justify-center transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-200 cursor-pointer shadow-md bg-theme-accent text-theme-inverted hover:scale-105 shadow-theme-accent/20"
                                    title="Nghe phát âm chuẩn MP3"
                                  >
                                    <Volume2 className="w-6 h-6" />
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* Flip instruction badge */}
                            {!(isFreeStudy && exerciseType !== 'flip') && (
                              <div className="mt-2 inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-theme-base-alt border border-theme-subtle text-theme-primary/70 text-xs transition-colors group-hover:border-theme-accent/45 group-hover:text-theme-primary">
                                <Repeat className="w-3.5 h-3.5 text-theme-accent shrink-0 transition-transform duration-500 group-hover:rotate-180" />
                                <span>Chạm vào thẻ để lật xem đáp án <span className="hidden sm:inline opacity-60">(hoặc Space)</span></span>
                              </div>
                            )}

                            {isFreeStudy && exerciseType !== 'flip' && (
                              <div className="text-theme-accent text-xs font-bold uppercase tracking-widest mt-2">
                                {exerciseType === 'mcq_meaning' ? 'Chọn nghĩa đúng của từ bên dưới' : 'Nhập cách đọc Hiragana bên dưới'}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* BACK FACE */}
                      <div
                        style={{
                          backfaceVisibility: 'hidden',
                          WebkitBackfaceVisibility: 'hidden',
                          transform: 'rotateY(180deg) translateZ(1px)',
                        }}
                        className={`col-start-1 row-start-1 w-full h-[54dvh] min-h-[330px] max-h-[540px] sm:h-[60dvh] sm:min-h-[430px] sm:max-h-[600px] md:h-[63dvh] md:max-h-[640px] bg-theme-panel border-2 border-theme-accent/45 rounded-3xl shadow-2xl shadow-theme-accent/15 dark:shadow-black/55 overflow-hidden flex flex-col relative ${
                          showAnswer
                            ? 'pointer-events-auto'
                            : 'pointer-events-none select-none'
                        }`}
                      >
                        {/* Specular Silk Light Sweep on Reveal */}
                        {showAnswer && (
                          <motion.div
                            key={`sheen-${currentCard.id}-${safeIndex}-${showAnswer}`}
                            aria-hidden="true"
                            initial={{ x: '-140%', opacity: 0.95 }}
                            animate={{ x: '170%', opacity: 0 }}
                            transition={{ duration: 0.9, delay: 0.22, ease: [0.22, 1, 0.36, 1] }}
                            className="pointer-events-none absolute inset-y-0 w-1/2 -skew-x-12 z-20"
                            style={{
                              background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.26) 50%, transparent 100%)',
                            }}
                          />
                        )}

                        {/* Back Top Radial Accent Glow */}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-0 h-48 bg-gradient-to-b from-theme-accent/[0.11] via-theme-accent/[0.03] to-transparent"
                        />

                        {/* Back Card Interior Header */}
                        <div className="w-full px-3.5 sm:px-6 pt-3.5 sm:pt-5 pb-2.5 sm:pb-3 flex items-center justify-between flex-wrap gap-2 border-b border-theme-subtle/50 shrink-0 bg-theme-panel/95 relative z-10">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] font-bold uppercase tracking-widest text-theme-accent flex items-center gap-1.5">
                              <Sparkles className="w-3 h-3 shrink-0" />
                              <span>Mặt sau (Đáp án &amp; Chi tiết)</span>
                            </span>
                            <WordTypeBadges
                              wordType={currentCard.wordType}
                              kanji={currentCard.kanji}
                              reading={currentCard.reading}
                              meaning={currentCard.meaning}
                            />
                          </div>

                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setShowAnswer(false)}
                              className="p-1.5 px-2.5 rounded-lg text-xs font-semibold border border-theme-subtle bg-theme-base-alt hover:bg-theme-hover text-theme-primary/80 hover:text-theme-accent transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer flex items-center gap-1.5 shadow-2xs"
                              title="Lật lại mặt trước"
                            >
                              <Repeat className="w-3.5 h-3.5" />
                              <span className="text-[11px] hidden sm:inline">Mặt trước</span>
                            </button>

                            <button
                              type="button"
                              onClick={handleCopyCurrentWord}
                              className={`p-1.5 px-2.5 rounded-lg text-xs font-semibold border transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                                copiedWord
                                  ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border-emerald-500/40'
                                  : 'bg-theme-base-alt hover:bg-theme-hover text-theme-primary/80 hover:text-theme-accent border-theme-subtle'
                              }`}
                              title="Sao chép từ vựng (Phím C)"
                            >
                              {copiedWord ? (
                                <>
                                  <Check className="w-3.5 h-3.5 text-emerald-500 stroke-[3]" />
                                  <span className="text-emerald-600 dark:text-emerald-400 font-bold text-[11px]">Đã chép từ</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3.5 h-3.5" />
                                  <span className="text-[11px]">Sao chép</span>
                                </>
                              )}
                            </button>

                            <div className="hidden sm:flex items-center gap-2 text-[11px] font-mono text-theme-primary/60">
                              {isTopicReview && (
                                <span
                                  className={`text-[10px] font-sans font-semibold px-2 py-0.5 rounded-md border ${
                                    currentCardTargetReps === 1
                                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
                                      : currentCardTargetReps === 2
                                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25'
                                        : 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25'
                                  }`}
                                  title={
                                    currentCardTargetReps === 1
                                      ? 'Từ đã nhớ: chỉ kiểm tra nhanh 1 lần'
                                      : currentCardTargetReps === 2
                                        ? 'Từ đang củng cố: nhắc lại 2 lần'
                                        : 'Từ mới hoặc hay quên: ôn kỹ 3 lần'
                                  }
                                >
                                  {currentCardTargetReps === 1 ? 'Đã nhớ (1 lần)' : currentCardTargetReps === 2 ? 'Củng cố (2 lần)' : 'Ôn kỹ (3 lần)'}
                                </span>
                              )}
                              {isFreeStudy && (
                                <div className="flex items-center gap-1 mr-1">
                                  {Array.from({ length: currentCardTargetReps }, (_, i) => (
                                    <span
                                      key={i}
                                      className={`w-1.5 h-1.5 rounded-full ${i < currentCardProgress ? 'bg-theme-accent' : 'bg-theme-subtle'}`}
                                    />
                                  ))}
                                </div>
                              )}
                              <span className="text-theme-accent font-bold">{safeIndex + 1}</span>
                              <span>/</span>
                              <span>{reviewQueue.length}</span>
                            </div>
                          </div>
                        </div>

                        {/* Scrollable Back Card Body */}
                        <div ref={cardContentRef} className="flex-1 min-h-0 overflow-y-auto px-4 py-4 sm:px-10 sm:py-8 flex flex-col items-center relative z-10 custom-scrollbar">
                          <motion.div
                            initial={false}
                            animate={{
                              opacity: showAnswer ? 1 : 0,
                              y: showAnswer ? 0 : 10,
                            }}
                            transition={{
                              duration: 0.35,
                              delay: showAnswer ? 0.18 : 0,
                              ease: [0.22, 1, 0.36, 1],
                            }}
                            className="w-full flex flex-col items-center text-center gap-6 py-2 my-auto"
                          >
                        
                        {/* Back Top: Kanji & Pronunciation Header */}
                        <div className="w-full flex flex-col items-center gap-3 pb-6 border-b border-theme-subtle/50">
                          
                          <div className="flex items-center justify-center gap-3 flex-wrap">
                            <h2 className="text-4xl sm:text-6xl font-serif text-theme-primary font-bold tracking-tight break-words max-w-full">
                              {currentCard.kanji || currentCard.reading}
                            </h2>

                            {currentCard.audioUrl ? (
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => handleSpeak(e, currentCard.kanji || currentCard.reading, currentCard.audioUrl)}
                                  className="p-2.5 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer bg-theme-accent/15 text-theme-accent hover:bg-theme-accent/25"
                                  title="Phát âm file MP3 chuẩn"
                                >
                                  <Volume2 className="w-5 h-5" />
                                </button>

                                {isUploadingAudio ? (
                                  <div className="flex flex-col gap-1 min-w-[150px] sm:min-w-[180px] p-2 px-3 rounded-xl bg-theme-base-alt border border-theme-accent/40 shadow-xs animate-in fade-in duration-200">
                                    <div className="flex items-center justify-between text-[11px] font-semibold text-theme-primary">
                                      <span className="flex items-center gap-1.5 text-theme-accent">
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>{uploadProgress >= 100 ? 'Đã xong!' : 'Đang đổi MP3...'}</span>
                                      </span>
                                      <span className="font-mono font-bold text-theme-accent">{uploadProgress}%</span>
                                    </div>
                                    <div className="w-full h-1.5 bg-theme-panel rounded-full overflow-hidden border border-theme-subtle/50">
                                      <div 
                                        className="h-full bg-gradient-to-r from-theme-accent to-emerald-500 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out"
                                        style={{ width: `${Math.max(6, uploadProgress)}%` }}
                                      />
                                    </div>
                                  </div>
                                ) : (
                                  <label
                                    onClick={(e) => e.stopPropagation()}
                                    className="p-2 text-theme-primary/40 hover:text-theme-accent rounded-xl hover:bg-theme-hover cursor-pointer transition-colors"
                                    title="Đổi file MP3 khác cho từ này"
                                  >
                                    <Upload className="w-4 h-4" />
                                    <input
                                      type="file"
                                      accept="audio/*"
                                      className="hidden"
                                      disabled={isUploadingAudio}
                                      onChange={handleUploadCardAudio}
                                    />
                                  </label>
                                )}
                              </div>
                            ) : (
                              isUploadingAudio ? (
                                <div className="flex flex-col gap-1.5 min-w-[190px] sm:min-w-[230px] p-2.5 px-4 rounded-2xl bg-theme-base-alt border border-theme-accent/50 shadow-md animate-in fade-in duration-200">
                                  <div className="flex items-center justify-between text-xs font-semibold text-theme-primary">
                                    <span className="flex items-center gap-1.5 text-theme-accent">
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>{uploadProgress >= 100 ? 'Đã nạp xong!' : 'Đang tải lên MP3...'}</span>
                                    </span>
                                    <span className="font-mono font-bold text-theme-accent text-xs">{uploadProgress}%</span>
                                  </div>
                                  <div className="w-full h-2 bg-theme-panel rounded-full overflow-hidden border border-theme-subtle/60">
                                    <div 
                                      className="h-full bg-gradient-to-r from-theme-accent via-amber-400 to-emerald-500 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out"
                                      style={{ width: `${Math.max(6, uploadProgress)}%` }}
                                    />
                                  </div>
                                </div>
                              ) : (
                                <label
                                  onClick={(e) => e.stopPropagation()}
                                  className="px-3.5 py-2 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer bg-amber-500/15 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25 border border-amber-500/30 flex items-center gap-1.5 text-xs font-bold hover:scale-[1.02] active:scale-[0.98] shadow-xs"
                                  title="Từ vựng này chưa có MP3. Bấm để tải lên file MP3 chuẩn"
                                >
                                  <Upload className="w-4 h-4" />
                                  <span>Tải lên MP3</span>
                                  <input
                                    type="file"
                                    accept="audio/*"
                                    className="hidden"
                                    disabled={isUploadingAudio}
                                    onChange={handleUploadCardAudio}
                                  />
                                </label>
                              )
                            )}

                          </div>

                          {/* Reading & Romaji & Sino-Vietnamese */}
                          <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-4 mt-1">
                            {currentCard.reading && (
                              <div className="px-3.5 py-1.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-lg sm:text-2xl font-serif text-theme-accent font-semibold tracking-wide">
                                {currentCard.reading}
                              </div>
                            )}

                            {currentCard.sinoVietnamese && (
                              <div className="px-3.5 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-xs sm:text-sm uppercase tracking-wider font-extrabold">
                                Hán Việt: {currentCard.sinoVietnamese}
                              </div>
                            )}

                            {currentCard.romaji && (
                              <div className="text-xs sm:text-sm text-theme-primary/50 italic font-mono">
                                [{currentCard.romaji}]
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Primary Meaning */}
                        <div className="w-full flex flex-col items-center gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-widest text-theme-accent/70">
                            Ý nghĩa chính
                          </span>
                          <h3 className="text-xl sm:text-3xl font-bold text-theme-primary tracking-tight leading-relaxed max-w-xl break-words">
                            {currentCard.meaning}
                          </h3>
                        </div>

                        {/* Kanji Explanation & Memory Tips */}
                        {(currentCard.kanjiExplanation || currentCard.wordType) && (
                          <div className="w-full max-w-2xl bg-theme-base-alt/60 border border-theme-subtle/70 rounded-2xl p-4 sm:p-5 text-left text-sm text-theme-primary/90 leading-relaxed shadow-xs">
                            <div className="flex items-center gap-2 text-theme-accent text-xs font-bold uppercase tracking-wider mb-2">
                              <BookOpen className="w-4 h-4" />
                              <span>Giải thích &amp; Cách ghi nhớ</span>
                            </div>
                            <div className="markdown-body text-xs sm:text-sm leading-relaxed">
                              <Markdown>
                                {(currentCard.wordType ? `**Từ loại:** ${currentCard.wordType}\n\n` : "") + (currentCard.kanjiExplanation || "")}
                              </Markdown>
                            </div>
                          </div>
                        )}

                        {/* Conjugation Forms (if any) */}
                        {currentCard.forms && currentCard.forms.length > 0 && (
                          <div className="w-full max-w-2xl flex flex-col items-start gap-2 text-left">
                            <span className="text-[11px] font-bold uppercase tracking-widest text-theme-primary/50 flex items-center gap-1.5">
                              <Layers className="w-3.5 h-3.5 text-theme-accent" />
                              <span>Các dạng biến đổi (Forms)</span>
                            </span>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 w-full">
                              {currentCard.forms.map((form, fIdx) => {
                                const isDict = isDictionaryForm(form.name, form.value, currentCard.kanji, currentCard.reading);
                                const formAudio = getEffectiveFormAudioUrl(form, currentCard.audioUrl, currentCard.forms, currentCard.kanji, currentCard.reading);
                                const isShared = isDict && !form.audioUrl && !!currentCard.audioUrl;
                                return (
                                  <div key={fIdx} className="p-2.5 rounded-xl bg-theme-base-alt border border-theme-subtle flex items-center justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1">
                                        <span className="text-[10px] text-theme-primary/50 truncate uppercase font-bold">{form.name || 'Dạng'}</span>
                                        {isDict && <span className="text-[8px] font-bold text-theme-accent">CHUNG</span>}
                                      </div>
                                      <div className="text-xs font-serif font-bold text-theme-primary truncate">{form.value}</div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => handleSpeak(e, form.value, formAudio)}
                                      className="p-1 rounded text-theme-primary/40 hover:text-theme-accent cursor-pointer shrink-0"
                                      title={formAudio ? (isShared ? "Nghe phát âm (sài chung MP3 từ vựng gốc)" : "Nghe dạng này") : "Chưa có file MP3"}
                                    >
                                      <Volume2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Example Sentences */}
                        {((currentCard.examples && currentCard.examples.length > 0) || currentCard.example) && (
                          <div className="w-full max-w-2xl flex flex-col items-start gap-3 text-left pt-2">
                            <span className="text-[11px] font-bold uppercase tracking-widest text-theme-primary/50 flex items-center gap-1.5">
                              <Sparkles className="w-3.5 h-3.5 text-theme-accent" />
                              <span>Câu ví dụ thực tế trong bài</span>
                            </span>

                            <div className="flex flex-col gap-3 w-full">
                              {currentCard.examples && currentCard.examples.length > 0 ? (
                                currentCard.examples.map((ex) => {
                                  const isEditingExample = editingExampleId === ex.id;
                                  return (
                                    <HighlightProvider key={ex.id}>
                                      <div className="w-full p-4 sm:p-5 rounded-2xl bg-theme-base-alt border border-theme-subtle flex flex-col gap-2.5 sm:grid sm:grid-cols-[1fr_auto] sm:gap-x-3 sm:gap-y-2.5 relative group/ex text-left shadow-xs">
                                        {isEditingExample ? (
                                          <div className="w-full sm:col-span-2 flex flex-col gap-2.5">
                                            <input
                                              type="text"
                                              value={editExampleForm.sentence}
                                              onChange={e => setEditExampleForm({...editExampleForm, sentence: e.target.value})}
                                              className="w-full bg-theme-panel border border-theme-subtle rounded-xl p-2.5 text-sm sm:text-base text-theme-primary focus:outline-none focus:border-theme-accent"
                                              placeholder="Câu tiếng Nhật..."
                                            />
                                            <div className="flex flex-col sm:flex-row gap-2">
                                              <input
                                                type="text"
                                                value={editExampleForm.reading || ''}
                                                onChange={e => setEditExampleForm({...editExampleForm, reading: e.target.value})}
                                                className="w-full sm:w-1/2 bg-theme-panel border border-theme-subtle rounded-xl p-2 text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                                                placeholder="Cách đọc Hiragana..."
                                              />
                                              <input
                                                type="text"
                                                value={editExampleForm.romaji || ''}
                                                onChange={e => setEditExampleForm({...editExampleForm, romaji: e.target.value})}
                                                className="w-full sm:w-1/2 bg-theme-panel border border-theme-subtle rounded-xl p-2 text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                                                placeholder="Romaji..."
                                              />
                                            </div>
                                            <textarea
                                              value={editExampleForm.translation || ''}
                                              onChange={e => setEditExampleForm({...editExampleForm, translation: e.target.value})}
                                              className="w-full bg-theme-panel border border-theme-subtle rounded-xl p-2 text-sm sm:text-base text-theme-primary focus:outline-none focus:border-theme-accent"
                                              placeholder="Nghĩa tiếng Việt..."
                                              rows={2}
                                            />
                                            <div className="flex justify-end gap-2 mt-1">
                                              <button
                                                type="button"
                                                onClick={() => setEditingExampleId(null)}
                                                className="px-3 py-1.5 text-xs text-theme-muted hover:text-theme-primary cursor-pointer"
                                              >
                                                Hủy
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  if (!onUpdateCard) return;
                                                  const updatedExamples = currentCard.examples!.map(e => 
                                                    e.id === ex.id ? { ...e, ...editExampleForm } : e
                                                  );
                                                  onUpdateCard(currentCard.id, { examples: updatedExamples });
                                                  setReviewQueue(prev => prev.map(c => c.id === currentCard.id ? { ...c, examples: updatedExamples } : c));
                                                  setEditingExampleId(null);
                                                }}
                                                className="px-4 py-1.5 text-xs font-bold bg-theme-accent text-theme-inverted rounded-xl hover:brightness-110 cursor-pointer"
                                              >
                                                Lưu thay đổi
                                              </button>
                                            </div>
                                          </div>
                                        ) : (
                                          <>
                                            <p className="w-full min-w-0 text-lg sm:text-[21px] text-theme-primary font-serif leading-relaxed break-words font-semibold sm:col-start-1 sm:row-start-1">
                                              {renderExampleHighlight(ex.sentence, currentCard.kanji || currentCard.reading, deck, currentCard)}
                                            </p>

                                            {(ex.reading || ex.romaji) && (
                                              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm sm:text-base font-serif sm:col-span-2">
                                                {ex.reading && <span className="text-theme-primary font-medium"><RelatedHighlight text={ex.reading} type="hiragana" /></span>}
                                                {ex.romaji && <span className="text-theme-muted font-mono text-xs sm:text-sm"><RelatedHighlight text={ex.romaji} type="romaji" /></span>}
                                              </div>
                                            )}

                                            {ex.translation && (
                                              <p className="text-sm sm:text-base text-theme-accent font-medium leading-relaxed pt-2.5 border-t border-theme-subtle/75 sm:col-span-2">
                                                <HighlightVietnamese text={ex.translation} />
                                              </p>
                                            )}

                                            <div className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-1.5 sm:gap-1 flex-wrap pt-2.5 mt-0.5 border-t border-theme-subtle/50 sm:border-t-0 sm:pt-0 sm:mt-0 sm:-mt-1 shrink-0 sm:col-start-2 sm:row-start-1 sm:self-start">
                                              <div className="flex items-center gap-1.5 sm:gap-1 flex-wrap">
                                                {ex.audioUrl ? (
                                                  <div className="flex items-center gap-1">
                                                    <button
                                                      type="button"
                                                      onClick={(e) => handleSpeak(e, ex.sentence, ex.audioUrl)}
                                                      className="px-2.5 py-2 sm:p-2 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer bg-theme-accent/15 text-theme-accent hover:bg-theme-accent/25 flex items-center gap-1.5 sm:gap-1 shadow-xs"
                                                      title="Nghe file MP3 chuẩn câu ví dụ"
                                                    >
                                                      <Volume2 className="w-4 h-4" />
                                                      <span className="text-[10px] sm:text-[9px] font-bold uppercase tracking-wider">MP3</span>
                                                    </button>
                                                    {uploadingExampleId === ex.id ? (
                                                      <div className="flex items-center gap-1.5 p-1 px-2.5 rounded-xl bg-theme-panel border border-theme-accent/40 shadow-2xs animate-in fade-in duration-150">
                                                        <Loader2 className="w-3 h-3 animate-spin text-theme-accent shrink-0" />
                                                        <div className="w-14 h-1.5 bg-theme-base-alt rounded-full overflow-hidden">
                                                          <div 
                                                            className="h-full bg-gradient-to-r from-theme-accent to-emerald-500 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out" 
                                                            style={{ width: `${Math.max(8, exampleUploadProgress)}%` }} 
                                                          />
                                                        </div>
                                                        <span className="text-[10px] font-mono font-bold text-theme-accent">{exampleUploadProgress}%</span>
                                                      </div>
                                                    ) : (
                                                      <label
                                                        onClick={(e) => e.stopPropagation()}
                                                        className="p-2 sm:p-1.5 rounded-xl text-theme-primary/50 hover:text-theme-accent hover:bg-theme-hover cursor-pointer transition-colors"
                                                        title="Đổi file MP3 cho câu ví dụ này"
                                                      >
                                                        <Upload className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                                                        <input
                                                          type="file"
                                                          accept="audio/*"
                                                          className="hidden"
                                                          disabled={uploadingExampleId !== null}
                                                          onChange={(e) => handleUploadExampleAudio(e, ex.id)}
                                                        />
                                                      </label>
                                                    )}
                                                  </div>
                                                ) : (
                                                  uploadingExampleId === ex.id ? (
                                                    <div className="flex items-center gap-2 p-1.5 px-3 rounded-xl bg-theme-base-alt border border-theme-accent/40 shadow-2xs animate-in fade-in duration-150">
                                                      <Loader2 className="w-3 h-3 animate-spin text-theme-accent shrink-0" />
                                                      <div className="w-16 h-1.5 bg-theme-panel rounded-full overflow-hidden">
                                                        <div 
                                                          className="h-full bg-gradient-to-r from-theme-accent to-emerald-500 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ease-out" 
                                                          style={{ width: `${Math.max(8, exampleUploadProgress)}%` }} 
                                                        />
                                                      </div>
                                                      <span className="text-[10px] font-mono font-bold text-theme-accent">{exampleUploadProgress}%</span>
                                                    </div>
                                                  ) : (
                                                    <label
                                                      onClick={(e) => e.stopPropagation()}
                                                      className="px-3 py-1.5 sm:px-2.5 sm:py-1.5 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-500/25 border border-amber-500/30 flex items-center gap-1.5 text-xs font-bold shadow-xs hover:scale-[1.02] active:scale-[0.98]"
                                                      title="Câu ví dụ này chưa có file MP3. Bấm để tải lên file MP3 chuẩn"
                                                    >
                                                      <Upload className="w-3.5 h-3.5" />
                                                      <span>Tải lên MP3</span>
                                                      <input
                                                        type="file"
                                                        accept="audio/*"
                                                        className="hidden"
                                                        disabled={uploadingExampleId !== null}
                                                        onChange={(e) => handleUploadExampleAudio(e, ex.id)}
                                                      />
                                                    </label>
                                                  )
                                                )}
                                              </div>

                                              <div className="flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  onClick={() => {
                                                    setEditingExampleId(ex.id);
                                                    setEditExampleForm({
                                                      sentence: ex.sentence,
                                                      translation: ex.translation || "",
                                                      reading: ex.reading || "",
                                                      romaji: ex.romaji || ""
                                                    });
                                                  }}
                                                  className="p-2 rounded-xl text-theme-muted hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer"
                                                  title="Chỉnh sửa câu ví dụ"
                                                >
                                                  <Edit3 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                                                </button>

                                                <button
                                                  type="button"
                                                  onClick={(e) => handleCopySentence(e, ex.sentence, ex.id)}
                                                  className={`p-2 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                                                    copiedExampleId === ex.id
                                                      ? 'bg-emerald-500/15 text-emerald-500 font-bold'
                                                      : 'text-theme-muted hover:text-theme-accent hover:bg-theme-hover'
                                                  }`}
                                                  title={copiedExampleId === ex.id ? "Đã copy câu ví dụ!" : "Copy câu ví dụ tiếng Nhật"}
                                                >
                                                  {copiedExampleId === ex.id ? (
                                                    <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-emerald-500" />
                                                  ) : (
                                                    <Copy className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                                                  )}
                                                </button>
                                              </div>
                                            </div>
                                          </>
                                        )}
                                      </div>
                                    </HighlightProvider>
                                  );
                                })
                              ) : (
                                /* Legacy single example fallback */
                                <HighlightProvider>
                                  <div className="w-full p-4 sm:p-5 rounded-2xl bg-theme-base-alt border border-theme-subtle flex flex-col gap-2.5 sm:grid sm:grid-cols-[1fr_auto] sm:gap-x-3 sm:gap-y-2.5 relative text-left shadow-xs">
                                    {currentCard.example && (
                                      <p className="w-full min-w-0 text-lg sm:text-[21px] text-theme-primary font-serif leading-relaxed break-words font-semibold sm:col-start-1 sm:row-start-1">
                                        {renderExampleHighlight(currentCard.example, currentCard.kanji || currentCard.reading, deck, currentCard)}
                                      </p>
                                    )}
                                    {currentCard.exampleTranslation && (
                                      <p className="text-sm sm:text-base text-theme-accent font-medium leading-relaxed pt-2.5 border-t border-theme-subtle/75 sm:col-span-2">
                                        <HighlightVietnamese text={currentCard.exampleTranslation} />
                                      </p>
                                    )}
                                    {currentCard.example && (
                                      <div className="w-full sm:w-auto flex items-center justify-between sm:justify-end gap-1.5 sm:gap-1 flex-wrap pt-2.5 mt-0.5 border-t border-theme-subtle/50 sm:border-t-0 sm:pt-0 sm:mt-0 sm:-mt-1 shrink-0 sm:col-start-2 sm:row-start-1 sm:self-start">
                                        <div className="flex items-center gap-1">
                                          {currentCard.audioUrl ? (
                                            <button
                                              type="button"
                                              onClick={(e) => handleSpeak(e, currentCard.example!, currentCard.audioUrl)}
                                              className="px-2.5 py-2 sm:p-2 rounded-xl text-theme-accent bg-theme-accent/15 hover:bg-theme-accent/25 cursor-pointer shadow-xs flex items-center gap-1.5 sm:gap-1"
                                              title="Nghe file MP3 câu ví dụ"
                                            >
                                              <Volume2 className="w-4 h-4" />
                                              <span className="text-[10px] font-bold uppercase tracking-wider sm:hidden">MP3</span>
                                            </button>
                                          ) : (
                                            <label
                                              onClick={(e) => e.stopPropagation()}
                                              className="px-3 py-1.5 sm:px-2.5 sm:py-1 rounded-xl cursor-pointer bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1.5 shadow-xs"
                                              title="Tải lên file MP3 cho câu ví dụ"
                                            >
                                              <Upload className="w-3.5 h-3.5" />
                                              <span>Tải MP3</span>
                                              <input
                                                type="file"
                                                accept="audio/*"
                                                className="hidden"
                                                onChange={handleUploadCardAudio}
                                              />
                                            </label>
                                          )}
                                        </div>

                                        <button
                                          type="button"
                                          onClick={(e) => handleCopySentence(e, currentCard.example!, 'legacy')}
                                          className={`p-2 rounded-xl transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                                            copiedExampleId === 'legacy'
                                              ? 'bg-emerald-500/15 text-emerald-500 font-bold'
                                              : 'text-theme-primary/50 sm:text-theme-primary/40 hover:text-theme-accent hover:bg-theme-hover'
                                          }`}
                                          title={copiedExampleId === 'legacy' ? "Đã copy câu ví dụ!" : "Copy câu ví dụ tiếng Nhật"}
                                        >
                                          {copiedExampleId === 'legacy' ? (
                                            <Check className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-emerald-500" />
                                          ) : (
                                            <Copy className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                                          )}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </HighlightProvider>
                              )}
                            </div>
                          </div>
                        )}

                          </motion.div>
                        </div>
                      </div>
                    </motion.div>
                  </motion.div>
                </motion.div>
              </AnimatePresence>

            </div>
          )}

        </div>
      </main>

      {/* Pinned Bottom Response & Grading Actions (Always 100% visible on Mobile / iPhone 14 Pro & Desktop) */}
      {!isEditing && (
        <footer 
          id="review-action-dock" 
          className="shrink-0 w-full bg-theme-panel/95 backdrop-blur-md border-t border-theme-subtle shadow-2xl px-3 sm:px-6 pt-2.5 z-30 flex justify-center"
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 16px))' }}
        >
          <div className="w-full max-w-3xl flex flex-col items-center gap-1.5">
            {!showAnswer ? (
              isFreeStudy && exerciseType !== 'flip' ? (
                exerciseType === 'typing_reading' ? (
                  <div className="w-full flex flex-col items-center gap-2">
                    <div className="flex w-full gap-2 relative h-12">
                      <input 
                        type="text"
                        value={readingInput}
                        onChange={(e) => { setReadingInput(e.target.value); setInputError(false); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') handleCheckReading(); }}
                        placeholder="Nhập Hiragana..."
                        className={`flex-1 bg-theme-panel border ${inputError ? 'border-red-500' : 'border-theme-accent/40 focus:border-theme-accent'} rounded-2xl text-theme-primary px-5 py-2 focus:outline-none text-center text-lg font-serif shadow-sm`}
                        autoFocus
                      />
                      <button 
                        type="button"
                        onClick={handleCheckReading}
                        className="bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted px-6 rounded-2xl uppercase tracking-wider font-bold text-xs transition-colors cursor-pointer shadow-md"
                      >
                        Kiểm tra
                      </button>
                    </div>
                    {inputError && (
                      <span className="text-red-500 text-xs font-medium">Đáp án chưa chính xác, hãy thử lại!</span>
                    )}
                  </div>
                ) : (
                  <div className="w-full flex flex-col gap-2">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
                      {mcqOptions.map((opt, i) => {
                        const isWrong = inputError && wrongMcqOption === opt;
                        return (
                          <button 
                            key={i}
                            type="button"
                            onClick={() => handleMcqSelect(opt)}
                            className={`p-3 sm:p-3.5 rounded-2xl border transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] text-left flex items-center gap-3 cursor-pointer ${
                              isWrong 
                                ? 'border-red-600 dark:border-red-500 bg-red-500/15 text-red-700 dark:text-red-300' 
                                : 'border-theme-subtle bg-theme-panel hover:border-theme-accent/60 hover:bg-theme-hover text-theme-primary'
                            }`}
                          >
                            <span className="w-6 h-6 rounded-full bg-theme-base-alt border border-theme-subtle flex items-center justify-center text-xs font-mono font-bold shrink-0">
                              {String.fromCharCode(65 + i)}
                            </span>
                            <span className="text-xs sm:text-sm font-medium line-clamp-2">{opt}</span>
                          </button>
                        );
                      })}
                    </div>
                    {inputError && (
                      <span className="text-red-700 dark:text-red-300 text-xs font-semibold text-center">Đáp án chưa đúng, chọn lại nhé!</span>
                    )}
                  </div>
                )
              ) : (
                /* Big Reveal Answer Button */
                <button
                  type="button"
                  onClick={() => {
                    resetCardTilt();
                    setShowAnswer(true);
                  }}
                  className="w-full py-3.5 sm:py-4 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold text-sm sm:text-base uppercase tracking-wider rounded-2xl shadow-lg shadow-theme-accent/20 hover:scale-[1.01] active:scale-[0.99] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] flex items-center justify-center gap-3 cursor-pointer border border-theme-strong/30"
                >
                  <span>Lật thẻ xem đáp án</span>
                  <span className="hidden sm:inline-block text-xs font-mono bg-black/20 text-theme-inverted px-2.5 py-0.5 rounded-xl font-bold">
                    Phím Space
                  </span>
                </button>
              )
            ) : showDetailedGrades && !isFreeStudy ? (
              /* Expanded 4-button detailed grading */
              <div className="w-full flex flex-col items-center gap-2">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 w-full">
                  <button 
                    type="button"
                    onClick={() => handleGrade('forgot')}
                    className="py-3 px-2.5 rounded-2xl border border-red-500/35 bg-red-500/10 hover:bg-red-500/20 text-red-700 dark:text-red-300 flex flex-col items-center justify-center gap-0.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer group shadow-xs active:scale-95"
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
                      <RotateCcw className="w-3.5 h-3.5 group-hover:-rotate-45 transition-transform" />
                      <span>Lặp lại</span>
                      <kbd className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-red-500/20">1</kbd>
                    </div>
                    <span className="text-[10px] font-mono text-red-700/90 dark:text-red-300/90">&lt; 10 phút</span>
                  </button>

                  <button 
                    type="button"
                    onClick={() => handleGrade('hard')}
                    className="py-3 px-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 flex flex-col items-center justify-center gap-0.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer group shadow-xs active:scale-95"
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
                      <Flame className="w-3.5 h-3.5 group-hover:scale-110 transition-transform" />
                      <span>Khó</span>
                      <kbd className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-amber-500/20">2</kbd>
                    </div>
                    <span className="text-[10px] font-mono text-amber-800/90 dark:text-amber-300/90">1 - 2 ngày</span>
                  </button>

                  <button 
                    type="button"
                    onClick={() => handleGrade('good')}
                    className="py-3 px-2.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 flex flex-col items-center justify-center gap-0.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer group shadow-xs active:scale-95"
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
                      <CheckCircle2 className="w-3.5 h-3.5 group-hover:scale-110 transition-transform" />
                      <span>Tốt</span>
                      <kbd className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-emerald-500/20">3</kbd>
                    </div>
                    <span className="text-[10px] font-mono text-emerald-800/90 dark:text-emerald-300/90">3 - 4 ngày</span>
                  </button>

                  <button 
                    type="button"
                    onClick={() => handleGrade('easy')}
                    className="py-3 px-2.5 rounded-2xl border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-800 dark:text-sky-300 flex flex-col items-center justify-center gap-0.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer group shadow-xs active:scale-95"
                  >
                    <div className="flex items-center gap-1.5 font-bold text-xs sm:text-sm">
                      <Sparkles className="w-3.5 h-3.5 group-hover:scale-110 transition-transform" />
                      <span>Rất dễ</span>
                      <kbd className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-sky-500/20">4</kbd>
                    </div>
                    <span className="text-[10px] font-mono text-sky-800/90 dark:text-sky-300/90">6 - 7 ngày</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDetailedGrades(false)}
                  className="text-[11px] text-theme-primary/70 hover:text-theme-accent transition-colors underline cursor-pointer"
                >
                  ← Dùng 2 nút gọn: Không nhớ / Nhớ
                </button>
              </div>
            ) : (
              /* 2 BIG BUTTONS: "Không nhớ" (Red) & "Nhớ" (Green) - Optimized for Mobile & iPhone 14 Pro */
              <div className="w-full flex flex-col items-center gap-1.5">
                <div className="grid grid-cols-2 gap-2.5 sm:gap-4 w-full">
                  <motion.button 
                    type="button"
                    id="btn-review-forgot"
                    onClick={() => isFreeStudy ? handleFreeStudyForgot() : handleGrade('forgot')}
                    whileHover={{
                      x: [0, -4, 4, -3, 3, -1.5, 1.5, 0],
                      rotate: [0, -1.5, 1.5, -1, 1, -0.4, 0.4, 0],
                      scale: 1.02,
                      transition: { duration: 0.48, ease: 'easeInOut' },
                    }}
                    whileTap={{ scale: 0.96 }}
                    className="py-3.5 sm:py-4 px-3 sm:px-4 rounded-2xl border-2 border-red-500/45 bg-red-500/10 hover:bg-red-500/15 hover:border-red-500/70 active:bg-red-500/25 text-red-700 hover:text-red-800 dark:text-red-300 dark:hover:text-red-200 flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer group shadow-sm select-none"
                    title="Chưa nhớ từ này, sẽ lặp lại sớm để học kỹ (Phím 1)"
                  >
                    <div className="flex items-center gap-2 font-bold text-sm sm:text-base">
                      <RotateCcw className="w-4 h-4 sm:w-5 sm:h-5 group-hover:-rotate-45 transition-transform shrink-0" />
                      <span>Không nhớ</span>
                      <kbd className="hidden sm:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-red-500/20 font-bold">1</kbd>
                    </div>
                    <span className="text-[10px] sm:text-[11px] opacity-90 font-medium leading-none">
                      {isFreeStudy ? 'Sẽ lặp lại sớm trong phiên' : 'Lặp lại (< 10 phút)'}
                    </span>
                  </motion.button>

                  <motion.button 
                    type="button"
                    id="btn-review-remember"
                    onClick={() => isFreeStudy ? handleFreeStudyRemember() : handleGrade('good')}
                    whileHover={{
                      x: [0, -4, 4, -3, 3, -1.5, 1.5, 0],
                      rotate: [0, -1.5, 1.5, -1, 1, -0.4, 0.4, 0],
                      scale: 1.02,
                      transition: { duration: 0.48, ease: 'easeInOut' },
                    }}
                    whileTap={{ scale: 0.96 }}
                    className="py-3.5 sm:py-4 px-3 sm:px-4 rounded-2xl border-2 border-emerald-500/50 bg-emerald-500/15 hover:bg-emerald-500/22 hover:border-emerald-500/75 active:bg-emerald-500/30 text-emerald-800 hover:text-emerald-900 dark:text-emerald-300 dark:hover:text-emerald-200 flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer group shadow-sm select-none"
                    title="Đã nhớ từ này, chuyển sang từ tiếp theo (Phím 2 hoặc Space)"
                  >
                    <div className="flex items-center gap-2 font-bold text-sm sm:text-base">
                      <CheckCircle2 className="w-4 h-4 sm:w-5 sm:h-5 group-hover:scale-110 transition-transform shrink-0" />
                      <span>Nhớ</span>
                      <kbd className="hidden sm:inline-block text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 font-bold">2</kbd>
                    </div>
                    <span className="text-[10px] sm:text-[11px] opacity-90 font-medium leading-none">
                      {isTopicReview
                        ? currentCardProgress + 1 >= currentCardTargetReps
                          ? 'Hoàn tất từ này trong phiên (+ điểm)'
                          : `Nhớ thêm ${currentCardTargetReps - (currentCardProgress + 1)} lần nữa`
                        : isFreeStudy
                          ? 'Đã thuộc từ này (+ điểm)'
                          : 'Ghi nhận thuộc (3 - 4 ngày)'}
                    </span>
                  </motion.button>
                </div>

                {!isFreeStudy && (
                  <button
                    type="button"
                    onClick={() => setShowDetailedGrades(true)}
                    className="text-[11px] text-theme-primary/50 hover:text-theme-accent transition-colors underline cursor-pointer pt-0.5"
                  >
                    Tùy chọn: 4 mức chi tiết (Khó / Tốt / Rất dễ)
                  </button>
                )}
              </div>
            )}
          </div>
        </footer>
      )}

      {/* Delete Confirmation Modal */}
      {confirmingDeleteId && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 pt-safe pb-safe">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setConfirmingDeleteId(null)} />
          <div className="bg-theme-panel border border-theme-subtle rounded-3xl shadow-2xl p-5 sm:p-8 w-full max-w-md max-h-[88dvh] overflow-y-auto relative z-10 flex flex-col gap-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-red-500/10 text-red-500 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-xl font-serif font-bold text-theme-primary">Xóa từ vựng này?</h3>
            <p className="text-sm text-theme-primary/70">
              Từ vựng này sẽ bị xóa khỏi kho học của bạn và không thể phục hồi.
            </p>
            <div className="flex items-center gap-3 justify-center mt-2">
              <button 
                onClick={() => setConfirmingDeleteId(null)} 
                className="px-5 py-2.5 rounded-xl border border-theme-subtle hover:bg-theme-hover text-theme-primary text-xs font-bold uppercase tracking-wider cursor-pointer"
              >
                Hủy
              </button>
              <button 
                onClick={() => {
                  if (confirmingDeleteId) {
                    onRemoveCard(confirmingDeleteId);
                    setReviewQueue(prev => prev.filter(c => c.id !== confirmingDeleteId));
                    setShowAnswer(false);
                  }
                  setConfirmingDeleteId(null);
                }}
                className="px-6 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold uppercase tracking-wider shadow-md cursor-pointer"
              >
                Xác nhận xóa
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcut Help Modal */}
      {showShortcutHelp && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 pt-safe pb-safe">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setShowShortcutHelp(false)} />
          <div className="bg-theme-panel border border-theme-subtle rounded-3xl shadow-2xl p-5 sm:p-8 w-full max-w-md max-h-[88dvh] overflow-y-auto relative z-10 flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-theme-subtle pb-3">
              <div className="flex items-center gap-2">
                <Keyboard className="w-5 h-5 text-theme-accent" />
                <h3 className="font-serif font-bold text-theme-primary text-base">Phím tắt khi ôn tập</h3>
              </div>
              <button onClick={() => setShowShortcutHelp(false)} className="p-1 rounded text-theme-primary/50 hover:text-theme-primary cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-col gap-2.5 text-xs">
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Lật thẻ xem đáp án</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold">Space / Enter</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Không nhớ (Lặp lại sớm)</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold text-red-500">1</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Nhớ (Ghi nhận thuộc)</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold text-emerald-500">2 / Space</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Chế độ 4 mức chi tiết</span>
                <span className="font-mono text-[11px] text-theme-muted">1 (Lặp lại) - 2 (Khó) - 3 (Tốt) - 4 (Dễ)</span>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Nghe lại phát âm âm thanh</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold">R</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Chỉnh sửa nhanh thông tin từ</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold">E</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-xl bg-theme-base-alt">
                <span className="text-theme-primary/80">Thoát phiên học</span>
                <kbd className="font-mono px-2 py-1 rounded bg-theme-panel border border-theme-subtle font-bold">Esc</kbd>
              </div>
            </div>

            <button 
              onClick={() => setShowShortcutHelp(false)}
              className="mt-2 w-full py-2.5 bg-theme-accent text-theme-inverted font-bold rounded-xl text-xs uppercase tracking-wider hover:brightness-110 cursor-pointer"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
