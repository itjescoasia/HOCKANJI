import { usePersistentState } from '../hooks/usePersistentState';
import { playAudioUrl, playGeminiTTS, getApiEndpoint } from '../utils/playTTS';
import { safeFetchJson } from '../utils/safeFetch';
import { notify, confirmAction } from '../utils/feedback';
import {
  cleanMarkdownForDisplay,
  cleanTextForSearch,
  isDictionaryForm,
  getEffectiveCardAudioUrl,
  getEffectiveFormAudioUrl,
  syncDictionaryAudioOnCardUpload,
  syncDictionaryAudioOnFormUpload,
  sanitizeCardFormsAudio
} from '../utils/stringUtils';
import Markdown from 'react-markdown';
import { KanjiCard, KanjiExample } from '../types';
import { Eye, EyeOff, Trash2, Search, Upload, Download, Edit2, Check, X, Plus, PlusCircle, Volume2, Brain, Sparkles, Loader2, CheckCircle2, Circle, Shuffle, Copy, Flame, Zap, Clock, LayoutList, MoreHorizontal, SlidersHorizontal, ChevronRight, ChevronDown, BookOpen, Play, Pause } from 'lucide-react';
import { doc, setDoc } from 'firebase/firestore';
import { db, auth, storage } from '../lib/firebase';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import React, { useState, useRef } from 'react';
import * as XLSX from 'xlsx';
import { scoreKanjiCardMatch } from '../utils/searchMatcher';
import { renderExampleHighlight, RelatedHighlight, HighlightProvider, HighlightVietnamese } from '../utils/highlight';
import { toRomaji } from 'wanakana';
import AudioUpload from './AudioUpload';
import { 
  getVerbTransitivity, 
  getBaseWordType, 
  getTransitivityBadgeStyle, 
  getTransitivityBadgeLabel 
} from '../utils/verbTransitivity';
import { ensureCompleteForms } from '../utils/verbConjugation';
import { CelebrationBurst } from './CelebrationBurst';

export function getWordTypeBadgeStyle(typeStr: string | undefined, defaultClasses: string) {
  if (!typeStr) return defaultClasses;
  const type = typeStr.trim();
  const base = "text-[10px] font-bold px-3 py-1 rounded-full whitespace-nowrap ";
  if (type.startsWith("Động từ nhóm I")) {
    return base + "bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300";
  } else if (type.startsWith("Động từ nhóm II")) {
    return base + "bg-purple-100 text-purple-700 dark:bg-purple-500/20 dark:text-purple-300";
  } else if (type.startsWith("Động từ nhóm III")) {
    return base + "bg-pink-100 text-pink-700 dark:bg-pink-500/20 dark:text-pink-300";
  } else if (type.startsWith("Danh từ")) {
    return base + "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300";
  } else if (type.startsWith("Tính từ đuôi-i") || type.startsWith("Tính từ i")) {
    return base + "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300";
  } else if (type.startsWith("Tính từ đuôi-na") || type.startsWith("Tính từ na")) {
    return base + "bg-orange-100 text-orange-700 dark:bg-orange-500/20 dark:text-orange-300";
  } else if (type.startsWith("Trạng từ")) {
    return base + "bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300";
  } else if (type.startsWith("Ngữ pháp")) {
    return base + "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300";
  }
  return base + "bg-theme-base-alt text-theme-primary opacity-80 border border-theme-subtle";
}

export function WordTypeBadges({ 
  wordType, 
  kanji, 
  reading, 
  meaning, 
  badgeSize = "normal",
  className = "" 
}: { 
  wordType?: string; 
  kanji?: string; 
  reading?: string; 
  meaning?: string; 
  badgeSize?: "normal" | "small" | "large";
  className?: string; 
}) {
  if (!wordType && !kanji) return null;

  const transitivity = getVerbTransitivity(kanji, reading, meaning, wordType);
  const baseType = getBaseWordType(wordType);

  const padClass = badgeSize === "small" 
    ? "text-[10px] px-1.5 py-0.5" 
    : badgeSize === "large" 
    ? "text-xs px-2.5 py-1" 
    : "text-[10px] px-2.5 py-0.5";

  return (
    <div className={`inline-flex items-center gap-1.5 flex-wrap ${className}`}>
      {baseType && (
        <span className={getWordTypeBadgeStyle(baseType, `${padClass} rounded-full border border-theme-subtle bg-theme-hover font-bold`)}>
          {baseType}
        </span>
      )}
      {transitivity && (
        <span className={`${getTransitivityBadgeStyle(transitivity)} ${padClass}`}>
          {getTransitivityBadgeLabel(transitivity)}
        </span>
      )}
    </div>
  );
}


interface VocabListProps {
  deck: KanjiCard[];
  onRemove: (id: string) => void;
  onUpdate?: (id: string, updates: Partial<KanjiCard>) => void | Promise<void>;
  onImport: (cards: { kanji: string; reading: string; romaji?: string; meaning: string; sinoVietnamese?: string; kanjiExplanation?: string; example?: string; exampleTranslation?: string; wordType?: string }[]) => Promise<{added: number, updated: number}>;
  initialSearchQuery?: string;
  initialEditId?: string | null;
  editCardReq?: { id: string, ts: number } | null;
  viewCardReq?: { id: string, ts: number } | null;
  onStartSentenceReview?: (mode: 'JA_TO_VI' | 'VI_TO_JA', targetDeck?: any[] | null, forceAll?: boolean, isRandom?: boolean) => void;
  onOpenAdd?: () => void;
}

function VocabCardExamples({ card, deck, playAudio, onEditCard }: { card: KanjiCard; deck: KanjiCard[]; playAudio: (e: React.MouseEvent, text: string | undefined | null, audioUrl?: string | null) => void; onEditCard?: (card: KanjiCard) => void }) {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [copied, setCopied] = useState(false);

  if (!card.examples || card.examples.length === 0) return null;

  const ex = card.examples[currentIndex];

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(ex.sentence);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handlePrev = (e: React.MouseEvent) => {
    e.stopPropagation();
    setCurrentIndex(prev => (prev > 0 ? prev - 1 : card.examples!.length - 1));
  };

  const handleNext = (e: React.MouseEvent) => {
    e.stopPropagation();
    setCurrentIndex(prev => (prev < card.examples!.length - 1 ? prev + 1 : 0));
  };

  return (
    <div className="mt-3 space-y-2 border-t border-theme-subtle pt-3 w-full sm:min-w-[300px] lg:min-w-[500px]">
      <HighlightProvider onEditCard={onEditCard}><div className="bg-theme-base-alt p-3 rounded-sm border border-theme-subtle group/ex relative">
        <div className="text-sm sm:text-base text-theme-primary opacity-90 mb-2 flex items-start gap-2 justify-between">
          <span title={ex.sentence}>{renderExampleHighlight(ex.sentence, card.kanji || card.reading, deck, card)}</span>
          <div className="flex items-center gap-1 shrink-0 -mt-0.5">
            <button
              onClick={(e) => playAudio(e, ex.sentence, ex.audioUrl)}
              className={`p-1.5 rounded-full transition-colors opacity-100 ${ex.audioUrl ? 'text-theme-accent bg-theme-accent/10 hover:bg-theme-accent/20' : 'text-theme-primary/40 hover:text-theme-accent hover:bg-theme-hover'}`}
              title={ex.audioUrl ? "Nghe file MP3" : "Nghe phát âm"}
            >
              <Volume2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                copied
                  ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                  : 'text-theme-primary/40 hover:text-theme-accent hover:bg-theme-hover'
              }`}
              title={copied ? "Đã copy câu tiếng Nhật!" : "Copy câu tiếng Nhật"}
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
            {ex.audioUrl && <span className="text-[8px] font-bold text-theme-accent uppercase leading-none tracking-widest">MP3</span>}
          </div>
        </div>
        {(ex.reading || ex.romaji) && (
          <div className="flex gap-2 mb-1.5 mt-1">
            {ex.reading && <span className="text-xs text-theme-primary opacity-60 italic"><RelatedHighlight text={ex.reading} type="hiragana" /></span>}
            {ex.romaji && <span className="text-xs text-theme-primary opacity-60 italic"><RelatedHighlight text={ex.romaji} type="romaji" /></span>}
          </div>
        )}
        <div className="text-xs sm:text-sm text-theme-accent opacity-80 italic" title={ex.translation}><HighlightVietnamese text={ex.translation || ""} /></div>
      </div></HighlightProvider>
      
      {card.examples.length > 1 && (
        <div className="flex justify-between items-center text-xs text-theme-primary/50 mt-1">
          <button onClick={handlePrev} className="px-2 py-1 hover:bg-theme-hover hover:text-theme-primary rounded transition-colors">&larr; Trước</button>
          <span>{currentIndex + 1} / {card.examples.length}</span>
          <button onClick={handleNext} className="px-2 py-1 hover:bg-theme-hover hover:text-theme-primary rounded transition-colors">Tiếp &rarr;</button>
        </div>

            )}
    </div>
  );
}

export default function VocabList({ deck, onRemove, onUpdate, onImport, initialSearchQuery = '', initialEditId = null, editCardReq = null, viewCardReq = null, onStartSentenceReview, onOpenAdd }: VocabListProps) {
  const isAdmin = auth.currentUser?.email === 'nguyenthetrung200126@gmail.com';
  const [search, setSearch] = usePersistentState('app_vocablist_search', initialSearchQuery);
  const deferredSearch = React.useDeferredValue(search);
  const [filterType, setFilterType] = usePersistentState('app_vocablist_filterType', 'all');
  const [audioFilter, setAudioFilter] = usePersistentState<'all' | 'has_audio' | 'no_audio'>('app_vocablist_audioFilter', 'all');
  const [completenessFilter, setCompletenessFilter] = useState<'all' | 'incomplete' | 'complete'>('all');
  const [onlyForgotten, setOnlyForgotten] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [viewMode, setViewMode] = usePersistentState<'reader' | 'compact'>('app_vocablist_browseStyle', 'reader');
  const [selectedReaderId, setSelectedReaderId] = useState<string | null>(null);
  const [expandedMobileId, setExpandedMobileId] = useState<string | null>(null);
  const [hideMeanings, setHideMeanings] = useState(false);
  const [isAutoReading, setIsAutoReading] = useState(false);
  const [deckActiveIndex, setDeckActiveIndex] = usePersistentState<number>('app_vocablist_deckIndex', 0);
  const [shuffledOrderIds, setShuffledOrderIds] = useState<string[] | null>(null);
  const [currentPage, setCurrentPage] = usePersistentState('app_vocablist_currentPage', 1);
  const itemsPerPage = viewMode === 'compact' ? 30 : 24;
  const readerItemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const autoReadTimerRef = useRef<number | null>(null);

  React.useEffect(() => {
    if (!showMoreMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [showMoreMenu]);
  const [isImporting, setIsImporting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTab, setEditTab] = useState<'basic' | 'forms' | 'examples'>('basic');
  const [viewingCard, setViewingCard] = useState<KanjiCard | null>(null);
  const [copiedSentenceKey, setCopiedSentenceKey] = useState<string | null>(null);
  const editingIdRef = useRef<string | null>(null);
  const handledEditReqRef = useRef<string | null>(null);
  const handledViewReqRef = useRef<string | null>(null);

  const handleCopySentence = (e: React.MouseEvent, text: string, key: string) => {
    e.stopPropagation();
    navigator.clipboard.writeText(text);
    setCopiedSentenceKey(key);
    setTimeout(() => {
      setCopiedSentenceKey(prev => prev === key ? null : prev);
    }, 2000);
  };

  // Sync initialSearchQuery if passed from parent navigation
  React.useEffect(() => {
    if (initialSearchQuery !== undefined) {
      setSearch(initialSearchQuery);
      setCurrentPage(1);
    }
  }, [initialSearchQuery]);

  const [editForm, setEditForm] = useState<Partial<Pick<KanjiCard, 'kanji' | 'reading' | 'romaji' | 'meaning' | 'sinoVietnamese' | 'kanjiExplanation' | 'example' | 'exampleTranslation' | 'examples' | 'wordType' | 'forms' | 'audioUrl' | 'hasAudio' | 'aiAutoFilledAt'>>>({});
  const editFormRef = useRef(editForm);
  editFormRef.current = editForm;
  editingIdRef.current = editingId;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [activeAudioText, setActiveAudioText] = useState<string | null>(null);

  const playAudio = async (e: React.MouseEvent, text: string | undefined | null, audioUrl?: string | null) => {
    e.stopPropagation();
    const clean = text?.trim() || '';
    if (clean) setActiveAudioText(clean);
    try {
      if (audioUrl) {
        await playAudioUrl(audioUrl, text);
      } else if (clean) {
        // Ưu tiên MP3 chính thức; nếu chưa có thì phát bằng giọng AI Gemini trên server (không dùng Google Translate TTS)
        const result = await playGeminiTTS(clean);
        if (!result.ok) {
          notify.warning(result.error || 'Không thể phát giọng đọc AI lúc này. Bạn có thể thử lại hoặc tải lên file MP3 chuẩn.');
        }
      } else {
        notify.warning('Mục này chưa có nội dung phát âm.');
      }
    } catch (err) {
      console.warn('Audio playback issue:', err);
      notify.warning('Không thể phát âm thanh lúc này.');
    } finally {
      setTimeout(() => setActiveAudioText((prev) => (prev === clean ? null : prev)), 1200);
    }
  };

  const [uploadingMainAudio, setUploadingMainAudio] = useState(false);
  const [uploadingExIdx, setUploadingExIdx] = useState<number | null>(null);
  const [uploadingFormIdx, setUploadingFormIdx] = useState<number | null>(null);

  const uploadAudioFile = async (file: File): Promise<string> => {
    if (!file.type.startsWith('audio/')) {
      throw new Error('Vui lòng chọn file âm thanh (mp3, m4a, wav, v.v.)');
    }
    const uid = auth.currentUser?.uid;
    try {
      if (!uid) throw new Error("Chưa đăng nhập");
      const filename = `users/${uid}/audio/${Date.now()}_${file.name}`;
      const storageRef = ref(storage, filename);
      await Promise.race([
        uploadBytes(storageRef, file),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout khi upload Cloud")), 8000))
      ]);
      return await getDownloadURL(storageRef);
    } catch (err) {
      console.warn("Storage upload failed, falling back to Firestore", err);
      if (file.size > 800 * 1024) {
        throw new Error('File mp3 quá lớn (Vượt quá 800KB). Vui lòng dùng file nhẹ hơn.');
      }
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = async () => {
          try {
            if (uid) {
              const audioId = Date.now() + "_" + Math.random().toString(36).substring(7);
              const audioDocRef = doc(db, 'global_audio', audioId);
              await setDoc(audioDocRef, { data: reader.result as string, createdAt: Date.now() });
              resolve('firestore:' + audioId);
            } else {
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

  const handleUploadViewingCardMainAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !viewingCard) return;
    try {
      setUploadingMainAudio(true);
      const url = await uploadAudioFile(file);
      // Synchronize with any dictionary form(s)
      const updatedCard = syncDictionaryAudioOnCardUpload(viewingCard, url);
      const updates = { audioUrl: url, hasAudio: true, forms: updatedCard.forms };
      if (onUpdate) await onUpdate(viewingCard.id, updates);
      setViewingCard(updatedCard);
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setUploadingMainAudio(false);
      e.target.value = '';
    }
  };

  const handleUploadViewingCardExampleAudio = async (e: React.ChangeEvent<HTMLInputElement>, index: number) => {
    const file = e.target.files?.[0];
    if (!file || !viewingCard) return;
    try {
      setUploadingExIdx(index);
      const url = await uploadAudioFile(file);
      const updatedExamples = [...(viewingCard.examples || [])];
      if (updatedExamples[index]) {
        updatedExamples[index] = { ...updatedExamples[index], audioUrl: url, hasAudio: true };
        const updates = { examples: updatedExamples };
        if (onUpdate) await onUpdate(viewingCard.id, updates);
        setViewingCard(prev => prev ? ({ ...prev, ...updates }) : null);
      }
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setUploadingExIdx(null);
      e.target.value = '';
    }
  };

  const handleUploadViewingCardSingleExampleAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !viewingCard) return;
    try {
      setUploadingExIdx(9999);
      const url = await uploadAudioFile(file);
      const updates = { audioUrl: url, hasAudio: true };
      if (onUpdate) await onUpdate(viewingCard.id, updates);
      setViewingCard(prev => prev ? ({ ...prev, ...updates }) : null);
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setUploadingExIdx(null);
      e.target.value = '';
    }
  };

  const handleUploadViewingCardFormAudio = async (e: React.ChangeEvent<HTMLInputElement>, index: number) => {
    const file = e.target.files?.[0];
    if (!file || !viewingCard || !viewingCard.forms) return;
    try {
      setUploadingFormIdx(index);
      const url = await uploadAudioFile(file);
      const targetForm = viewingCard.forms[index];
      const isDict = isDictionaryForm(targetForm?.name, targetForm?.value, viewingCard.kanji, viewingCard.reading);

      let updatedCard: KanjiCard;
      if (isDict) {
        // Synchronize with main card only if genuinely Dictionary form
        const res = syncDictionaryAudioOnFormUpload(viewingCard, index, url);
        updatedCard = res.updatedCard;
      } else {
        // Non-dictionary form (Thể phủ định, Thể quá khứ, v.v.): STRICTLY ISOLATED to only this form!
        const updatedForms = [...viewingCard.forms];
        updatedForms[index] = { ...updatedForms[index], audioUrl: url, hasAudio: true };
        updatedCard = { ...viewingCard, forms: updatedForms };
      }
      if (onUpdate) await onUpdate(viewingCard.id, updatedCard);
      setViewingCard(updatedCard);
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setUploadingFormIdx(null);
      e.target.value = '';
    }
  };

  const handleDeleteViewingCardFormAudio = async (index: number) => {
    if (!viewingCard || !viewingCard.forms) return;
    try {
      const updatedForms = [...viewingCard.forms];
      if (updatedForms[index]) {
        const oldUrl = updatedForms[index].audioUrl;
        const targetForm = updatedForms[index];
        const isDict = isDictionaryForm(targetForm?.name, targetForm?.value, viewingCard.kanji, viewingCard.reading);
        const { audioUrl, hasAudio, ...rest } = updatedForms[index];
        updatedForms[index] = rest;

        let updatedCard = { ...viewingCard, forms: updatedForms };
        if (isDict && viewingCard.audioUrl === oldUrl) {
          updatedCard.audioUrl = null;
          updatedCard.hasAudio = false;
        }
        if (onUpdate) await onUpdate(viewingCard.id, updatedCard);
        setViewingCard(updatedCard);
      }
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi xóa file âm thanh');
    }
  };


  const [isFetchingOjad, setIsFetchingOjad] = useState(false);
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchScope, setBatchScope] = useState<'missing' | 'never_ai' | 'few_examples'>('missing');
  const [batchLimit, setBatchLimit] = useState<10 | 20 | 50 | 'all'>('all');
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [isStoppingBatch, setIsStoppingBatch] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    total: number;
    current: number;
    succeeded: number;
    failed: number;
    currentWord: string;
    finished: boolean;
    stoppedByQuota?: boolean;
    activeModel?: string;
    waitingSeconds?: number;
    errorMessage?: string;
  }>({ total: 0, current: 0, succeeded: 0, failed: 0, currentWord: '', finished: false, stoppedByQuota: false });
  const stopBatchRef = useRef(false);

  const hasKanjiChar = (text: string) => /[\u4e00-\u9faf]/.test(text);
  const isPureKana = (text: string) => /^[\u3040-\u309f\u30a0-\u30ffー\s]+$/.test(text.trim());

  const getMissingFields = React.useCallback((card: KanjiCard): string[] => {
    const word = (card.kanji || card.reading || '').trim();
    if (!word) return [];

    const missing: string[] = [];
    if (!card.reading?.trim()) missing.push('reading');
    if (!card.romaji?.trim()) missing.push('romaji');
    if (!card.meaning?.trim()) missing.push('meaning');
    if (!card.wordType?.trim()) missing.push('wordType');
    if (hasKanjiChar(word) && !card.sinoVietnamese?.trim()) missing.push('sino');
    if (hasKanjiChar(word) && !card.kanjiExplanation?.trim()) missing.push('explanation');

    const validExamples = (card.examples || []).filter(
      (ex) => Boolean(ex?.sentence?.trim()) && Boolean(ex?.translation?.trim())
    );
    if (validExamples.length === 0) missing.push('examples');

    const wt = card.wordType || '';
    const needsForms = wt.includes('Động từ') || wt === 'Danh từ' || wt === 'Tính từ i' || wt === 'Tính từ na';
    if (needsForms && (!card.forms || card.forms.length === 0)) missing.push('forms');

    return missing;
  }, []);

  const isCardNeverAiFilled = React.useCallback((card: KanjiCard) => {
    const word = (card.kanji || card.reading || '').trim();
    return Boolean(word) && !card.aiAutoFilledAt;
  }, []);

  const isCardMissingAiData = React.useCallback((card: KanjiCard) => {
    return getMissingFields(card).length > 0;
  }, [getMissingFields]);

  const missingDataCards = React.useMemo(
    () => deck.filter(isCardMissingAiData),
    [deck, isCardMissingAiData]
  );

  const neverAiFilledCards = React.useMemo(
    () => deck.filter(isCardNeverAiFilled),
    [deck, isCardNeverAiFilled]
  );

  const fewExamplesCards = React.useMemo(() => {
    return deck.filter((card) => {
      const word = (card.kanji || card.reading || '').trim();
      if (!word) return false;
      const validExamples = (card.examples || []).filter(
        (ex) => Boolean(ex?.sentence?.trim()) && Boolean(ex?.translation?.trim())
      );
      return validExamples.length < 3;
    });
  }, [deck]);

  const missingBreakdown = React.useMemo(() => {
    let reading = 0, meaning = 0, wordType = 0, sino = 0, explanation = 0, examples = 0, forms = 0, romaji = 0;
    for (const c of missingDataCards) {
      const m = getMissingFields(c);
      if (m.includes('reading')) reading++;
      if (m.includes('romaji')) romaji++;
      if (m.includes('meaning')) meaning++;
      if (m.includes('wordType')) wordType++;
      if (m.includes('sino')) sino++;
      if (m.includes('explanation')) explanation++;
      if (m.includes('examples')) examples++;
      if (m.includes('forms')) forms++;
    }
    return { reading, romaji, meaning, wordType, sino, explanation, examples, forms };
  }, [missingDataCards, getMissingFields]);

  const openBatchModal = () => {
    setBatchScope(missingDataCards.length > 0 ? 'missing' : 'never_ai');
    setBatchLimit('all');
    setBatchProgress({
      total: 0,
      current: 0,
      succeeded: 0,
      failed: 0,
      currentWord: '',
      finished: false,
      stoppedByQuota: false,
      activeModel: undefined,
      waitingSeconds: undefined,
      errorMessage: undefined
    });
    setIsStoppingBatch(false);
    setShowBatchModal(true);
  };

  const fetchVocabFromAI = async (wordToQuery: string) => {
    let res: Response | null = null;
    let data: any = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        res = await fetch(getApiEndpoint('/api/generate-vocab'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ word: wordToQuery })
        });
        const parsed = await safeFetchJson(res);
        data = parsed.data || { error: parsed.error };
        if (parsed.ok) {
          if (data?.isFallback) {
            const fallbackErr: any = new Error('Hệ thống AI tạm thời không khả dụng.');
            fallbackErr.status = 503;
            throw fallbackErr;
          }
          return data;
        }
        // Do not retry non-transient client/quota/auth errors
        if (res.status === 429 || res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
          const fatalErr: any = new Error((data && data.error) || 'Lỗi lấy dữ liệu từ AI');
          fatalErr.status = res.status;
          fatalErr.code = data?.code;
          fatalErr.quotaType = data?.quotaType;
          fatalErr.retryAfterSeconds = data?.retryAfterSeconds;
          fatalErr.model = data?.model;
          throw fatalErr;
        }
      } catch (fetchErr: any) {
        if (fetchErr?.status === 429 || fetchErr?.status === 400 || fetchErr?.status === 401 || fetchErr?.status === 403 || fetchErr?.status === 404) {
          throw fetchErr;
        }
        if (attempt === 2) throw fetchErr;
      }

      if (attempt < 2) {
        await new Promise(r => setTimeout(r, 900));
      }
    }

    const err: any = new Error((data && data.error) || 'Lỗi lấy dữ liệu từ AI');
    err.status = res?.status || 500;
    err.code = data?.code;
    err.quotaType = data?.quotaType;
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  };

  const fetchVocabBatchFromAI = async (wordsToQuery: string[]): Promise<{ items: Array<{ word: string; data: any }>; modelUsed?: string }> => {
    let res: Response | null = null;
    let data: any = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        res = await fetch(getApiEndpoint('/api/generate-vocab-batch'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ words: wordsToQuery })
        });
        const parsed = await safeFetchJson(res);
        data = parsed.data || { error: parsed.error };
        if (parsed.ok && Array.isArray(data?.items)) {
          return { items: data.items, modelUsed: data.modelUsed };
        }
        if (res.status === 429 || res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
          const fatalErr: any = new Error((data && data.error) || 'Lỗi lấy dữ liệu từ AI');
          fatalErr.status = res.status;
          fatalErr.code = data?.code;
          fatalErr.quotaType = data?.quotaType;
          fatalErr.retryAfterSeconds = data?.retryAfterSeconds;
          fatalErr.model = data?.model;
          throw fatalErr;
        }
      } catch (fetchErr: any) {
        if (fetchErr?.status === 429 || fetchErr?.status === 400 || fetchErr?.status === 401 || fetchErr?.status === 403 || fetchErr?.status === 404) {
          throw fetchErr;
        }
        if (attempt === 2) throw fetchErr;
      }

      if (attempt < 2) {
        await new Promise(r => setTimeout(r, 900));
      }
    }

    const err: any = new Error((data && data.error) || 'Lỗi lấy dữ liệu hàng loạt từ AI');
    err.status = res?.status || 500;
    err.code = data?.code;
    err.quotaType = data?.quotaType;
    err.retryAfterSeconds = data?.retryAfterSeconds;
    throw err;
  };

  const applyAiResultToCard = async (card: KanjiCard, wordToQuery: string, data: any) => {
    if (!onUpdate) return;
    const existingForms = card.forms || [];
    let incomingForms = Array.isArray(data.forms)
      ? data.forms.map((f: any) => {
          const prevMatch = existingForms.find(
            (ef) => (ef.name && f.name && ef.name === f.name) || (ef.value && f.value && ef.value === f.value)
          );
          return {
            ...f,
            id: prevMatch?.id || f.id || crypto.randomUUID(),
            ...(prevMatch?.audioUrl ? { audioUrl: prevMatch.audioUrl, hasAudio: true } : {}),
          };
        })
      : existingForms;

    incomingForms = ensureCompleteForms({
      word: wordToQuery || data.kanji || '',
      reading: card.reading?.trim() || data.reading || '',
      romaji: card.romaji?.trim() || data.romaji || '',
      meaning: card.meaning?.trim() || data.meaning || '',
      wordType: card.wordType?.trim() || data.wordType || '',
      forms: incomingForms
    });

    const existingExamples = card.examples || [];
    let mergedExamples = [...existingExamples];
    if (Array.isArray(data.examples) && data.examples.length > 0) {
      const seenSentences = new Set(
        existingExamples
          .map((ee) => (ee.sentence || '').trim())
          .filter(Boolean)
      );
      for (const ex of data.examples) {
        const s = (ex?.sentence || '').trim();
        if (!s) continue;
        if (seenSentences.has(s)) {
          // Fill missing furigana/reading/romaji/translation on matching existing example without wiping audio/notes
          mergedExamples = mergedExamples.map((ee) => {
            if ((ee.sentence || '').trim() !== s) return ee;
            return {
              ...ee,
              furigana: ee.furigana?.trim() ? ee.furigana : (ex.furigana || ee.furigana || ''),
              reading: ee.reading?.trim() ? ee.reading : (ex.reading || ee.reading || ''),
              romaji: ee.romaji?.trim() ? ee.romaji : (ex.romaji || ee.romaji || ''),
              translation: ee.translation?.trim() ? ee.translation : (ex.translation || ee.translation || ''),
            };
          });
        } else {
          seenSentences.add(s);
          mergedExamples.push({
            id: ex.id || crypto.randomUUID(),
            ...ex,
          });
        }
      }
    }

    const nextReading = card.reading?.trim() ? card.reading : (data.reading || (isPureKana(wordToQuery) ? wordToQuery : '') || card.reading || '');
    const nextRomaji = card.romaji?.trim() ? card.romaji : (data.romaji || (nextReading ? toRomaji(nextReading) : '') || card.romaji || '');
    const nextMeaning = card.meaning?.trim() ? card.meaning : (data.meaning ?? card.meaning ?? '');
    const nextWordType = card.wordType?.trim() ? card.wordType : (data.wordType ?? card.wordType ?? '');

    const updates: Partial<KanjiCard> = {
      reading: nextReading,
      romaji: nextRomaji,
      meaning: nextMeaning,
      sinoVietnamese: card.sinoVietnamese?.trim()
        ? card.sinoVietnamese
        : (data.sinoVietnamese ?? card.sinoVietnamese ?? ''),
      kanjiExplanation: card.kanjiExplanation?.trim()
        ? card.kanjiExplanation
        : (data.kanjiExplanation ?? card.kanjiExplanation ?? ''),
      wordType: nextWordType,
      forms: incomingForms,
      examples: mergedExamples,
      ...(nextReading || nextMeaning ? { aiAutoFilledAt: Date.now() } : {}),
    };

    await onUpdate(card.id, updates);
  };

  // Zero-API local quick fix: fills kana reading, romaji, and deterministic conjugation forms immediately
  const runQuickLocalFix = async () => {
    if (!onUpdate || isBatchRunning) return;
    let fixedCount = 0;
    for (const card of deck) {
      const word = (card.kanji || '').trim();
      if (!word) continue;

      const updates: Partial<KanjiCard> = {};
      let changed = false;

      const nextReading = card.reading?.trim() || (isPureKana(word) ? word : '');
      if (!card.reading?.trim() && nextReading) {
        updates.reading = nextReading;
        changed = true;
      }

      if (!card.romaji?.trim() && nextReading) {
        updates.romaji = toRomaji(nextReading);
        changed = true;
      }

      const wt = card.wordType || '';
      const needsForms = wt.includes('Động từ') || wt === 'Danh từ' || wt === 'Tính từ i' || wt === 'Tính từ na';
      if (needsForms && (!card.forms || card.forms.length === 0)) {
        const genForms = ensureCompleteForms({
          word,
          reading: nextReading,
          romaji: updates.romaji || card.romaji || '',
          meaning: card.meaning || '',
          wordType: wt,
          forms: card.forms || [],
        });
        if (genForms.length > 0) {
          updates.forms = genForms.map((f) => ({
            ...f,
            id: f.id || crypto.randomUUID(),
          }));
          changed = true;
        }
      }

      if (changed) {
        try {
          await onUpdate(card.id, updates);
          fixedCount++;
        } catch {
          // continue cleanly
        }
      }
    }

    if (fixedCount > 0) {
      notify.success(`Đã bổ sung nhanh ${fixedCount} từ cục bộ (không tốn lượt AI)!`);
    } else {
      notify.info('Không còn mục nào có thể điền cục bộ — bạn hãy chạy AI tự động điền bên dưới.');
    }
  };

  const getActiveBatchEligible = () => {
    if (batchScope === 'missing') return missingDataCards;
    if (batchScope === 'few_examples') return fewExamplesCards;
    return neverAiFilledCards;
  };

  const runBatchAutoFillAI = async () => {
    if (!onUpdate || isBatchRunning) return;
    const allEligible = getActiveBatchEligible();
    const queue = batchLimit === 'all' ? allEligible.slice() : allEligible.slice(0, batchLimit);
    if (queue.length === 0) {
      notify.info('Tất cả từ vựng phù hợp đều đã hoàn thiện đầy đủ.');
      return;
    }

    const CHUNK_SIZE = 4; // 4 từ/lượt: cân bằng tốc độ, tránh cắt JSON & tiết kiệm hạn mức
    stopBatchRef.current = false;
    setIsStoppingBatch(false);
    setIsBatchRunning(true);
    setBatchProgress({
      total: queue.length,
      current: 0,
      succeeded: 0,
      failed: 0,
      currentWord: queue[0].kanji || queue[0].reading || '',
      finished: false,
      stoppedByQuota: false,
      activeModel: 'gemini-4-hydrogen',
      waitingSeconds: undefined,
      errorMessage: undefined
    });

    let succeeded = 0;
    let failed = 0;
    let processedCount = 0;
    let consecutiveErrors = 0;
    let minuteWaitsUsed = 0;
    let stoppedByQuota = false;
    let activeModel = 'gemini-4-hydrogen';
    let fatalErrorMsg: string | undefined;

    for (let startIdx = 0; startIdx < queue.length; startIdx += CHUNK_SIZE) {
      if (stopBatchRef.current) break;

      const chunkCards = queue.slice(startIdx, startIdx + CHUNK_SIZE);
      const validEntries = chunkCards
        .map(card => ({ card, word: (card.kanji || card.reading || '').trim() }))
        .filter(item => {
          if (!item.word) {
            failed++;
            processedCount++;
            return false;
          }
          return true;
        });

      if (validEntries.length === 0) continue;

      const chunkPreviewLabel = validEntries.map(v => v.word).join(', ');
      setBatchProgress({
        total: queue.length,
        current: processedCount,
        succeeded,
        failed,
        currentWord: chunkPreviewLabel,
        finished: false,
        stoppedByQuota: false,
        activeModel,
        waitingSeconds: undefined,
        errorMessage: undefined
      });

      let chunkResult: { items: Array<{ word: string; data: any }>; modelUsed?: string } | null = null;
      let chunkDone = false;

      while (!chunkDone && !stopBatchRef.current) {
        try {
          chunkResult = await fetchVocabBatchFromAI(validEntries.map(v => v.word));
          if (chunkResult.modelUsed) activeModel = chunkResult.modelUsed;
          consecutiveErrors = 0;
          chunkDone = true;
        } catch (err: any) {
          const isQuota = err?.status === 429 || err?.code === 'QUOTA_EXHAUSTED';
          const isAuth = err?.status === 403 || err?.status === 401 || err?.code === 'API_KEY_ERROR';

          if (isQuota && err?.quotaType === 'minute' && minuteWaitsUsed < 6) {
            minuteWaitsUsed++;
            const waitSec = Math.min(Math.max(Number(err?.retryAfterSeconds) || 60, 15), 75);
            for (let secLeft = waitSec; secLeft > 0; secLeft--) {
              if (stopBatchRef.current) break;
              setBatchProgress({
                total: queue.length,
                current: processedCount,
                succeeded,
                failed,
                currentWord: chunkPreviewLabel,
                finished: false,
                stoppedByQuota: false,
                activeModel,
                waitingSeconds: secLeft,
                errorMessage: undefined
              });
              await new Promise(r => setTimeout(r, 1000));
            }
            setBatchProgress(prev => ({ ...prev, waitingSeconds: undefined }));
            continue;
          }

          if (isQuota) {
            stoppedByQuota = true;
            fatalErrorMsg =
              err?.message ||
              'Đã hết hạn mức ngày của các model miễn phí (429). Các từ đã làm xong đã được lưu để chạy tiếp sau.';
            setBatchProgress({
              total: queue.length,
              current: processedCount,
              succeeded,
              failed,
              currentWord: chunkPreviewLabel,
              finished: false,
              stoppedByQuota: true,
              activeModel,
              waitingSeconds: undefined,
              errorMessage: fatalErrorMsg
            });
            break;
          }

          consecutiveErrors++;
          if (isAuth || consecutiveErrors >= 3) {
            fatalErrorMsg = err?.message || 'Đã tạm dừng do AI gặp lỗi kết nối.';
            setBatchProgress({
              total: queue.length,
              current: processedCount,
              succeeded,
              failed,
              currentWord: chunkPreviewLabel,
              finished: false,
              stoppedByQuota: false,
              activeModel,
              waitingSeconds: undefined,
              errorMessage: fatalErrorMsg
            });
            break;
          }

          // Fallback: retry each word individually instead of skipping the entire chunk
          for (const { card, word } of validEntries) {
            if (stopBatchRef.current) break;
            try {
              const singleData = await fetchVocabFromAI(word);
              if (singleData?._modelUsed) activeModel = singleData._modelUsed;
              await applyAiResultToCard(card, word, singleData);
              succeeded++;
              consecutiveErrors = 0;
            } catch (singleErr: any) {
              const sQuota = singleErr?.status === 429 || singleErr?.code === 'QUOTA_EXHAUSTED';
              if (sQuota) {
                stoppedByQuota = true;
                fatalErrorMsg = singleErr?.message || 'Đã hết hạn mức gọi AI (429).';
                break;
              }
              failed++;
            }
            processedCount++;
            setBatchProgress({
              total: queue.length,
              current: processedCount,
              succeeded,
              failed,
              currentWord: word,
              finished: false,
              stoppedByQuota: false,
              activeModel,
              waitingSeconds: undefined,
              errorMessage: undefined
            });
          }
          chunkDone = true;
        }
      }

      if (stoppedByQuota || fatalErrorMsg || stopBatchRef.current) break;

      if (chunkResult) {
        for (let idx = 0; idx < validEntries.length; idx++) {
          if (stopBatchRef.current) break;
          const { card, word } = validEntries[idx];
          let itemData = chunkResult.items[idx]?.data || chunkResult.items.find(it => it.word === word)?.data;

          if (!itemData) {
            try {
              itemData = await fetchVocabFromAI(word);
              if (itemData?._modelUsed) activeModel = itemData._modelUsed;
            } catch (singleErr: any) {
              const isQuota = singleErr?.status === 429 || singleErr?.code === 'QUOTA_EXHAUSTED';
              if (isQuota) {
                stoppedByQuota = true;
                fatalErrorMsg = singleErr?.message || 'Đã hết hạn mức gọi AI (429).';
                break;
              }
            }
          }

          if (itemData) {
            try {
              await applyAiResultToCard(card, word, itemData);
              succeeded++;
            } catch {
              failed++;
            }
          } else {
            failed++;
          }
          processedCount++;
          setBatchProgress({
            total: queue.length,
            current: processedCount,
            succeeded,
            failed,
            currentWord: word,
            finished: false,
            stoppedByQuota: false,
            activeModel,
            waitingSeconds: undefined,
            errorMessage: undefined
          });
        }
      }

      if (stoppedByQuota || fatalErrorMsg) break;

      if (startIdx + CHUNK_SIZE < queue.length && !stopBatchRef.current) {
        await new Promise(r => setTimeout(r, 1500));
      }
    }

    const stopped = stopBatchRef.current;
    stopBatchRef.current = false;
    setIsStoppingBatch(false);
    setIsBatchRunning(false);
    setBatchProgress(prev => ({
      ...prev,
      current: processedCount,
      succeeded,
      failed,
      finished: true,
      stoppedByQuota,
      activeModel,
      waitingSeconds: undefined,
      errorMessage: fatalErrorMsg
    }));

    if (stoppedByQuota) {
      notify.info(
        succeeded > 0
          ? `Đã lưu ${succeeded} từ và tạm dừng do hết hạn mức ngày. Hôm sau bạn bấm chạy tiếp nhé!`
          : 'Đã hết hạn mức ngày. Vui lòng đợi hoặc kiểm tra API Key trong Settings > Secrets.'
      );
    } else if (fatalErrorMsg) {
      notify.error(fatalErrorMsg);
    } else if (stopped) {
      notify.info(`Đã dừng. Đã điền thành công ${succeeded} từ.`);
    } else if (failed === 0) {
      notify.success(`Đã AI tự động điền hoàn tất ${succeeded} từ vựng!`);
    } else {
      notify.warning(`Hoàn tất: ${succeeded} từ thành công, ${failed} từ lỗi.`);
    }
  };

  const autoFillAI = async () => {
    const wordToQuery = (editFormRef.current.kanji || '').trim();
    if (!wordToQuery) {
      notify.warning('Vui lòng nhập từ (Kanji/Hiragana) trước khi dùng AI tự động điền.');
      return;
    }
    const targetEditId = editingIdRef.current;
    
    try {
      setIsGeneratingAI(true);
      const data = await fetchVocabFromAI(wordToQuery);

      if (editingIdRef.current !== targetEditId) return;

      setEditForm(prev => {
        const currentKanji = (prev.kanji || wordToQuery || '').trim();
        let incomingForms = Array.isArray(data.forms) ? data.forms.map((f: any) => ({
          ...f,
          id: f.id || crypto.randomUUID()
        })) : (prev.forms || []);

        incomingForms = ensureCompleteForms({
          word: currentKanji || data.kanji || '',
          reading: data.reading || prev.reading || '',
          romaji: data.romaji || prev.romaji || '',
          meaning: data.meaning || prev.meaning || '',
          wordType: data.wordType || prev.wordType || '',
          forms: incomingForms
        });

        const incomingExamples = Array.isArray(data.examples) && data.examples.length > 0
          ? data.examples.map((ex: any) => ({
              id: ex.id || crypto.randomUUID(),
              ...ex
            }))
          : prev.examples;

        return {
          ...prev,
          reading: data.reading !== undefined ? data.reading : prev.reading,
          romaji: data.romaji !== undefined ? data.romaji : prev.romaji,
          meaning: data.meaning !== undefined ? data.meaning : prev.meaning,
          sinoVietnamese: data.sinoVietnamese !== undefined ? data.sinoVietnamese : prev.sinoVietnamese,
          kanjiExplanation: data.kanjiExplanation !== undefined ? data.kanjiExplanation : prev.kanjiExplanation,
          wordType: data.wordType !== undefined ? data.wordType : prev.wordType,
          forms: incomingForms,
          examples: incomingExamples,
          aiAutoFilledAt: Date.now()
        };
      });
      notify.success('Đã tự động điền thông tin từ AI! Bạn có thể xem lại ở từng tab.');
    } catch (error: any) {
      if (error?.status === 429 || error?.code === 'QUOTA_EXHAUSTED') {
        console.warn('[AI Quota]', error?.message);
        notify.warning(error?.message || 'Đã hết hạn mức của gemini-4-hydrogen.');
      } else {
        console.warn('[AI AutoFill]', error?.message || error);
        notify.error(error?.message || 'Có lỗi xảy ra khi gọi AI.');
      }
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const fetchOjadData = async () => {
    const wordToQuery = (editFormRef.current.kanji || '').trim();
    if (!wordToQuery) {
      notify.warning('Vui lòng nhập từ (Kanji/Hiragana) trước khi lấy dữ liệu OJAD.');
      return;
    }
    const targetEditId = editingIdRef.current;
    try {
      setIsFetchingOjad(true);
      const res = await fetch(getApiEndpoint(`/api/ojad?word=${encodeURIComponent(wordToQuery)}`));
      const parsed = await safeFetchJson(res);
      if (!parsed.ok || !parsed.data) throw new Error(parsed.error || 'Không thể lấy dữ liệu OJAD');
      const data = parsed.data;
      if (editingIdRef.current !== targetEditId) return;

      if (data.results && data.results.length > 0) {
         const result = data.results[0];
         const ojadForms = result.forms;
         
         const getFormMeaning = (formName: string, base: string) => {
            if (!base) return '';
            const lowerBase = base.toLowerCase();
            if (formName.includes('thể た')) return `đã ${lowerBase}`;
            if (formName.includes('thể ない')) return `không ${lowerBase}`;
            if (formName.includes('thể ば')) return `nếu ${lowerBase}`;
            if (formName.includes('sai khiến')) return `bắt / cho phép ${lowerBase}`;
            if (formName.includes('bị động') && !formName.includes('sai khiến')) return `bị / được ${lowerBase}`;
            if (formName.includes('mệnh lệnh')) return `hãy ${lowerBase} (ra lệnh)`;
            if (formName.includes('khả năng')) return `có thể ${lowerBase}`;
            if (formName.includes('thể よう')) return `hãy cùng / định ${lowerBase}`;
            if (formName.includes('thể て')) return `${lowerBase} rồi...`;
            return '';
         };

         setEditForm(prev => {
           const updatedForms = [...(prev.forms || [])];
           const baseMeaning = prev.meaning || '';
           ojadForms.forEach((f: any) => {
             const romajiValue = f.reading ? toRomaji(f.reading) : '';
             const formMeaning = getFormMeaning(f.name, baseMeaning);
             const existingIdx = updatedForms.findIndex(uf => uf.name === f.name);
             if (existingIdx !== -1) {
               updatedForms[existingIdx] = {
                 ...updatedForms[existingIdx],
                 value: f.value,
                 reading: f.reading,
                 romaji: romajiValue,
                 meaning: formMeaning
               };
             } else {
               updatedForms.push({ id: crypto.randomUUID(), name: f.name, value: f.value, reading: f.reading, romaji: romajiValue, meaning: formMeaning });
             }
           });
           const newWordType = prev.wordType || 'Động từ';
           return { ...prev, forms: updatedForms, wordType: newWordType };
         });
         notify.success('Đã cập nhật các thể chia từ OJAD!');
      } else {
         notify.warning('Không tìm thấy dữ liệu OJAD cho từ này.');
      }
    } catch (err) {
      console.error(err);
      notify.error('Lỗi kết nối hoặc lấy dữ liệu OJAD.');
    } finally {
      setIsFetchingOjad(false);
    }
  };

  const startEdit = (card: KanjiCard) => {
    editingIdRef.current = card.id;
    setEditingId(card.id);
    setEditTab('basic');
    setEditForm({
      kanji: card.kanji,
      reading: card.reading || '',
      romaji: card.romaji || '',
      sinoVietnamese: card.sinoVietnamese || '',
      kanjiExplanation: card.kanjiExplanation || '',
      meaning: card.meaning,
      example: card.example || '',
      exampleTranslation: card.exampleTranslation || '',
      examples: card.examples ? JSON.parse(JSON.stringify(card.examples)) : [], // Deep copy
      forms: card.forms ? JSON.parse(JSON.stringify(card.forms)) : [], // Deep copy
      wordType: card.wordType || '',
      audioUrl: card.audioUrl || null,
      hasAudio: card.hasAudio || !!card.audioUrl,
      aiAutoFilledAt: card.aiAutoFilledAt,
    });
  };

  React.useEffect(() => {
    const reqKey = editCardReq ? `req:${editCardReq.id}:${editCardReq.ts}` : initialEditId ? `init:${initialEditId}` : null;
    if (reqKey && handledEditReqRef.current !== reqKey) {
      const targetId = editCardReq?.id || initialEditId;
      const card = deck.find(c => c.id === targetId);
      if (card) {
        handledEditReqRef.current = reqKey;
        startEdit(card);
        setSearch(card.kanji || card.reading);
        setCurrentPage(1);
      }
    }
  }, [editCardReq, initialEditId, deck]);

  
  // Đồng bộ Realtime (Thời gian thực) từ Firebase về UI cho thẻ đang xem/sửa
  React.useEffect(() => {
    if (viewingCard) {
      const updatedCard = deck.find(c => c.id === viewingCard.id);
      if (updatedCard) {
         const sanitized = sanitizeCardFormsAudio(updatedCard);
         if (JSON.stringify(sanitized) !== JSON.stringify(viewingCard)) {
            setViewingCard(sanitized);
         }
      }
    }
  }, [deck]);

  React.useEffect(() => {
    if (editingId) {
       const updatedCard = deck.find(c => c.id === editingId);
       if (updatedCard) {
          setEditForm(prev => {
             let changed = false;
             let newForms = prev.forms ? [...prev.forms] : [];
             let newExamples = prev.examples ? [...prev.examples] : [];
             
             if (updatedCard.forms) {
                updatedCard.forms.forEach((cloudForm, idx) => {
                   if (cloudForm.audioUrl && newForms[idx] && !newForms[idx].audioUrl) {
                      newForms[idx] = { ...newForms[idx], audioUrl: cloudForm.audioUrl, hasAudio: true };
                      changed = true;
                   }
                });
             }
             if (updatedCard.examples) {
                updatedCard.examples.forEach((cloudEx, idx) => {
                   if (cloudEx.audioUrl && newExamples[idx] && !newExamples[idx].audioUrl) {
                      newExamples[idx] = { ...newExamples[idx], audioUrl: cloudEx.audioUrl, hasAudio: true };
                      changed = true;
                   }
                });
             }
             if (updatedCard.audioUrl && !prev.audioUrl) {
                return { ...prev, audioUrl: updatedCard.audioUrl, forms: newForms, examples: newExamples };
             }
             if (changed) {
                return { ...prev, forms: newForms, examples: newExamples };
             }
             return prev;
          });
       }
    }
  }, [deck]);

  React.useEffect(() => {
    const reqKey = viewCardReq ? `${viewCardReq.id}:${viewCardReq.ts}` : null;
    if (reqKey && handledViewReqRef.current !== reqKey) {
      const card = deck.find(c => c.id === viewCardReq!.id);
      if (card) {
        handledViewReqRef.current = reqKey;
        setViewingCard(sanitizeCardFormsAudio(card));
        setSearch(card.kanji || card.reading);
        setCurrentPage(1);
      }
    }
  }, [viewCardReq, deck]);

  React.useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showBatchModal) {
        if (!isBatchRunning) {
          setShowBatchModal(false);
        }
      } else if (editingId) {
        editingIdRef.current = null;
        setEditingId(null);
        setEditForm({});
      } else if (viewingCard) {
        setViewingCard(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [showBatchModal, isBatchRunning, editingId, viewingCard]);

  const saveEdit = () => {
    if (!editingId) return;
    if (!String(editForm.kanji || '').trim() || !String(editForm.meaning || '').trim()) {
      notify.warning('Vui lòng nhập đầy đủ Từ vựng (Kanji) và Ý nghĩa!');
      return;
    }
    if (onUpdate) {
      const validExamples = editForm.examples?.filter(ex => String(ex.sentence || "").trim() || String(ex.translation || "").trim()).map(ex => ({
        id: ex.id || crypto.randomUUID(),
        sentence: String(ex.sentence || "").trim(),
        reading: String(ex.reading || "").trim() || '',
        romaji: String(ex.romaji || "").trim() || '',
        translation: String(ex.translation || "").trim(), audioUrl: ex.audioUrl || null, hasAudio: !!ex.audioUrl })) || [];
        
      const validForms = editForm.forms?.filter(f => String(f.name || "").trim() && String(f.value || "").trim()).map(f => ({
        id: f.id || crypto.randomUUID(),
        name: String(f.name || "").trim(), reading: String(f.reading || "").trim() || "", romaji: String(f.romaji || "").trim() || "", meaning: String(f.meaning || "").trim() || "",
        value: String(f.value || "").trim(), audioUrl: f.audioUrl || null, hasAudio: !!f.audioUrl })) || [];
        
      onUpdate(editingId, {
        kanji: String(editForm.kanji || "").trim(),
        reading: String(editForm.reading || "").trim() || '',
        romaji: String(editForm.romaji || "").trim() || '',
        sinoVietnamese: String(editForm.sinoVietnamese || "").trim() || '',
        kanjiExplanation: String(editForm.kanjiExplanation || "").trim() || '',
        meaning: String(editForm.meaning || "").trim(),
        example: String(editForm.example || "").trim() || '',
        exampleTranslation: String(editForm.exampleTranslation || "").trim() || '',
        examples: validExamples,
        forms: validForms,
        wordType: String(editForm.wordType || '').trim() || '', audioUrl: editForm.audioUrl || null, hasAudio: !!editForm.audioUrl,
        ...(editForm.aiAutoFilledAt ? { aiAutoFilledAt: editForm.aiAutoFilledAt } : {}) });
      editingIdRef.current = null;
      setEditingId(null);
      setEditForm({});
      notify.success('Đã lưu thay đổi từ vựng!');
    }
  };

  const cancelEdit = () => {
    editingIdRef.current = null;
    setEditingId(null);
    setEditForm({});
  };

  const filteredDeck = React.useMemo(() => {
    const q = String(deferredSearch || "").trim();

    // Deduplicate cards by id in deck first
    const seen = new Set<string>();
    const uniqueDeck: KanjiCard[] = [];
    for (const card of deck) {
      if (!card || !card.id) continue;
      if (!seen.has(card.id)) {
        seen.add(card.id);
        uniqueDeck.push(card);
      }
    }

    // 1. Filter by category/wordType, audio status, completeness, and forgotten flag
    const baseList = uniqueDeck.filter(c => {
      const matchesFilter = filterType === 'all' 
        || c.wordType === filterType 
        || (filterType.startsWith('Động từ') && (c.wordType?.startsWith(filterType) || false));
      let matchesAudio = true;
      if (audioFilter === 'has_audio') matchesAudio = !!c.audioUrl;
      else if (audioFilter === 'no_audio') matchesAudio = !c.audioUrl;
      let matchesCompleteness = true;
      if (completenessFilter === 'incomplete') matchesCompleteness = isCardMissingAiData(c);
      else if (completenessFilter === 'complete') matchesCompleteness = !isCardMissingAiData(c);
      const matchesForgotten = !onlyForgotten || Boolean(c.isForgotten);
      return matchesFilter && matchesAudio && matchesCompleteness && matchesForgotten;
    });

    if (!q) {
      return baseList;
    }

    // 2. Score each card using the Vietnamese & Japanese intelligent search matcher
    const scoredList: { card: KanjiCard; score: number }[] = [];
    for (const card of baseList) {
      const matchResult = scoreKanjiCardMatch(card, q);
      if (matchResult.matched) {
        scoredList.push({ card, score: matchResult.score });
      }
    }

    // 3. Sort descending by relevance score (exact phrase and whole words in meaning/Hán Việt first)
    scoredList.sort((a, b) => b.score - a.score);

    return scoredList.map(item => item.card);
  }, [deck, deferredSearch, filterType, audioFilter, completenessFilter, onlyForgotten, isCardMissingAiData]);

  const forgottenCount = React.useMemo(() => deck.filter(c => Boolean(c.isForgotten)).length, [deck]);
  const hasAudioCount = React.useMemo(() => deck.filter(c => Boolean(c.audioUrl)).length, [deck]);
  const completeCount = Math.max(0, deck.length - missingDataCards.length);
  const completionPct = deck.length > 0 ? Math.round((completeCount / deck.length) * 100) : 100;

  const orderedFilteredDeck = React.useMemo(() => {
    if (!shuffledOrderIds || shuffledOrderIds.length === 0) return filteredDeck;
    const rankMap = new Map<string, number>();
    shuffledOrderIds.forEach((id, idx) => rankMap.set(id, idx));
    return [...filteredDeck].sort((a, b) => {
      const ra = rankMap.get(a.id);
      const rb = rankMap.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0;
    });
  }, [filteredDeck, shuffledOrderIds]);

  const handleShuffleDeck = () => {
    if (filteredDeck.length <= 1) return;
    const ids = filteredDeck.map(c => c.id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    setShuffledOrderIds(ids);
    setDeckActiveIndex(0);
    setCurrentPage(1);
    notify.info('Đã xào ngẫu nhiên thứ tự bộ thẻ!');
  };

  const handleResetDeckOrder = () => {
    setShuffledOrderIds(null);
    setDeckActiveIndex(0);
    setCurrentPage(1);
  };

  const totalPages = Math.max(1, Math.ceil(orderedFilteredDeck.length / itemsPerPage));
  const safeCurrentPage = Math.min(Math.max(1, currentPage), totalPages);
  const safeDeckActiveIndex = orderedFilteredDeck.length > 0
    ? Math.min(Math.max(0, deckActiveIndex), orderedFilteredDeck.length - 1)
    : 0;

  React.useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(1);
    }
  }, [currentPage, totalPages]);

  React.useEffect(() => {
    if (orderedFilteredDeck.length > 0 && deckActiveIndex >= orderedFilteredDeck.length) {
      setDeckActiveIndex(0);
    }
  }, [orderedFilteredDeck.length, deckActiveIndex]);

  const handleSelectDeckIndex = React.useCallback((idx: number) => {
    setDeckActiveIndex(idx);
    const targetPage = Math.floor(idx / itemsPerPage) + 1;
    if (targetPage !== safeCurrentPage) {
      setCurrentPage(targetPage);
    }
  }, [itemsPerPage, safeCurrentPage]);

  const activeReaderIndex = React.useMemo(() => {
    if (orderedFilteredDeck.length === 0) return -1;
    if (selectedReaderId) {
      const idx = orderedFilteredDeck.findIndex(c => c.id === selectedReaderId);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [orderedFilteredDeck, selectedReaderId]);

  const activeReaderCard = activeReaderIndex >= 0 ? orderedFilteredDeck[activeReaderIndex] : null;

  // Keep selectedReaderId synced when filter results change
  React.useEffect(() => {
    if (orderedFilteredDeck.length === 0) {
      setSelectedReaderId(null);
      return;
    }
    if (!selectedReaderId || !orderedFilteredDeck.some(c => c.id === selectedReaderId)) {
      setSelectedReaderId(orderedFilteredDeck[0].id);
    }
  }, [orderedFilteredDeck, selectedReaderId]);

  // Smooth keyboard browsing (Up/Down arrow keys) in Đọc liền mode
  React.useEffect(() => {
    if (viewMode !== 'reader' || viewingCard || editingId || showBatchModal || orderedFilteredDeck.length === 0) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = Math.min(orderedFilteredDeck.length - 1, activeReaderIndex + 1);
        const nextCard = orderedFilteredDeck[nextIdx];
        if (nextCard) {
          setSelectedReaderId(nextCard.id);
          readerItemRefs.current[nextCard.id]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = Math.max(0, activeReaderIndex - 1);
        const prevCard = orderedFilteredDeck[prevIdx];
        if (prevCard) {
          setSelectedReaderId(prevCard.id);
          readerItemRefs.current[prevCard.id]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, viewingCard, editingId, showBatchModal, orderedFilteredDeck, activeReaderIndex]);

  // Hands-free auto-read tour (steps gently through words & plays MP3 when available)
  React.useEffect(() => {
    if (autoReadTimerRef.current) {
      window.clearTimeout(autoReadTimerRef.current);
      autoReadTimerRef.current = null;
    }
    if (!isAutoReading || orderedFilteredDeck.length === 0 || viewingCard || editingId || showBatchModal) {
      return;
    }
    let cancelled = false;
    const currentCard = activeReaderCard || orderedFilteredDeck[0];
    const currentIdx = activeReaderIndex >= 0 ? activeReaderIndex : 0;

    const runStep = async () => {
      const effectiveUrl = currentCard ? getEffectiveCardAudioUrl(currentCard) : null;
      const textToSpeak = (currentCard?.kanji || currentCard?.reading || '').trim();
      if (textToSpeak) {
        setActiveAudioText(textToSpeak);
        try {
          if (effectiveUrl) {
            await playAudioUrl(effectiveUrl, textToSpeak);
          } else {
            await playGeminiTTS(textToSpeak, { waitForEnd: true });
          }
        } catch {
          // silently continue tour
        } finally {
          if (!cancelled) setActiveAudioText(null);
        }
      }
      if (cancelled) return;
      autoReadTimerRef.current = window.setTimeout(() => {
        if (cancelled) return;
        const nextIdx = (currentIdx + 1) % orderedFilteredDeck.length;
        const nextCard = orderedFilteredDeck[nextIdx];
        if (nextCard) {
          setSelectedReaderId(nextCard.id);
          setExpandedMobileId(nextCard.id);
          readerItemRefs.current[nextCard.id]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
      }, effectiveUrl ? 1800 : 1200);
    };

    runStep();
    return () => {
      cancelled = true;
      if (autoReadTimerRef.current) {
        window.clearTimeout(autoReadTimerRef.current);
        autoReadTimerRef.current = null;
      }
    };
  }, [isAutoReading, activeReaderCard?.id, orderedFilteredDeck.length, viewingCard, editingId, showBatchModal]);

  const activeAdvancedFilterCount = (filterType !== 'all' ? 1 : 0) + (audioFilter !== 'all' ? 1 : 0) + (completenessFilter !== 'all' ? 1 : 0);
  const hasActiveFilter = Boolean(search?.trim() || activeAdvancedFilterCount > 0 || onlyForgotten);

  const handleClearAllFilters = () => {
    setSearch('');
    setFilterType('all');
    setAudioFilter('all');
    setCompletenessFilter('all');
    setOnlyForgotten(false);
    setCurrentPage(1);
    setDeckActiveIndex(0);
  };

  const uniqueWordTypes = React.useMemo(() => {
    return Array.from(new Set(deck.map(c => c.wordType).filter(Boolean)));
  }, [deck]);

  const handleExport = () => {
    const data = deck.map(d => ({
      Kanji: d.kanji,
      Reading: d.reading,
      "Hán Việt": d.sinoVietnamese || '',
      "Từ loại": d.wordType || '',
      Meaning: d.meaning,
      Example: d.example || '',
      "Ví dụ (Dịch)": d.exampleTranslation || ''
    }));
    
    const ws = data.length > 0 
      ? XLSX.utils.json_to_sheet(data) 
      : XLSX.utils.json_to_sheet([], { header: ["Kanji", "Reading", "Hán Việt", "Từ loại", "Meaning", "Example", "Ví dụ (Dịch)"] });
      
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Vocab");
    XLSX.writeFile(wb, "KanjiFlow_Vocab.xlsx");
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    const reader = new FileReader();
    reader.onload = async (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: 'binary' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data = XLSX.utils.sheet_to_json<any>(ws);

        const importedCards = data.map((row: any) => ({
          kanji: String(row.Kanji || row.kanji || '').trim(),
          reading: String(row.Reading || row.reading || '').trim(),
          meaning: String(row.Meaning || row.meaning || '').trim(),
          wordType: String(row['Từ loại'] || row.wordType || row.Từ_loại || '').trim(),
          sinoVietnamese: String(row['Hán Việt'] || row.hanviet || row.sinoVietnamese || '').trim(),
          example: String(row.Example || row.example || row['Ví dụ'] || '').trim(),
          exampleTranslation: String(row['Ví dụ (Dịch)'] || row.exampleTranslation || row.ExampleTranslation || '').trim()
        })).filter(c => c.kanji !== '');

        if (importedCards.length > 0) {
          const result = await onImport(importedCards);
          notify.success(`Đã thêm ${result.added} từ vựng mới và cập nhật thông tin cho ${result.updated} từ đã có.`);
        } else {
          notify.warning('Không tìm thấy từ vựng hợp lệ trong file.');
        }
      } catch (err) {
        console.error("Lỗi khi import file Excel:", err);
        notify.error('Có lỗi xảy ra khi đọc file Excel.');
      } finally {
        setIsImporting(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    };
    reader.readAsBinaryString(file);
  };

  return (
    <div className="max-w-6xl mx-auto py-4 sm:py-6 px-3 sm:px-5 w-full overflow-x-clip">
      {/* Calm, airy header */}
      <div className="mb-5 sm:mb-6 flex flex-col gap-3.5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex items-baseline gap-3 flex-wrap">
              <h2 className="text-2xl sm:text-3xl font-serif text-theme-primary font-bold tracking-tight whitespace-nowrap">
                Kho Từ Vựng
              </h2>
              <span className="text-xs text-theme-muted tabular-nums">
                {hasActiveFilter
                  ? `${orderedFilteredDeck.length} / ${deck.length} từ`
                  : `${deck.length} từ`}
                {deck.length > 0 && (
                  <>
                    <span aria-hidden="true" className="mx-1.5 opacity-45">·</span>
                    <span>Đủ {completionPct}%</span>
                  </>
                )}
              </span>
            </div>

            {/* Quiet hairline completion bar (only actionable when words still need info) */}
            {deck.length > 0 && missingDataCards.length > 0 && onUpdate && (
              <div className="flex items-center gap-2.5 max-w-sm">
                <div className="flex-1 h-1 bg-theme-subtle/80 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-theme-accent/75 rounded-full transition-[width] duration-300"
                    style={{ width: `${completionPct}%` }}
                  />
                </div>
                <button
                  type="button"
                  onClick={openBatchModal}
                  disabled={isBatchRunning}
                  className="text-[11px] font-semibold text-theme-accent hover:underline whitespace-nowrap shrink-0 cursor-pointer tabular-nums"
                >
                  Bổ sung {missingDataCards.length} từ →
                </button>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {/* Effortless 2-mode switcher (Zero card flipping!) */}
            <div className="inline-flex items-center gap-0.5 p-1 rounded-full bg-theme-base-alt border border-theme-subtle/80">
              <button
                type="button"
                onClick={() => { setViewMode('reader'); setCurrentPage(1); }}
                className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                  viewMode === 'reader'
                    ? 'bg-theme-panel text-theme-primary font-semibold shadow-xs'
                    : 'text-theme-muted hover:text-theme-primary'
                }`}
                title="Đọc liền mạch kiểu từ điển — không cần lật thẻ"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Đọc liền</span>
              </button>
              <button
                type="button"
                onClick={() => { setViewMode('compact'); setCurrentPage(1); }}
                className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                  viewMode === 'compact'
                    ? 'bg-theme-panel text-theme-primary font-semibold shadow-xs'
                    : 'text-theme-muted hover:text-theme-primary'
                }`}
                title="Tra cứu nhanh cả trang từ vựng"
              >
                <LayoutList className="w-3.5 h-3.5" />
                <span>Tra nhanh</span>
              </button>
            </div>

            {onOpenAdd && (
              <button
                id="vocablist-btn-add"
                type="button"
                onClick={onOpenAdd}
                className="min-h-[42px] sm:min-h-[40px] text-xs font-semibold bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover px-4 py-2 rounded-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] active:scale-[0.97] flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap shrink-0"
                title="Thêm thẻ từ vựng mới"
              >
                <PlusCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Thêm từ</span>
              </button>
            )}

            {/* Overflow tools menu (keeps utility actions calm & tidy) */}
            <div className="relative" ref={moreMenuRef}>
              <button
                type="button"
                onClick={() => setShowMoreMenu(prev => !prev)}
                className="min-h-[42px] min-w-[42px] sm:min-h-[40px] sm:min-w-[40px] p-2 rounded-full bg-theme-panel border border-theme-subtle hover:border-theme-accent/40 text-theme-muted hover:text-theme-primary transition-colors flex items-center justify-center cursor-pointer"
                title="Công cụ khác"
                aria-label="Công cụ khác"
                aria-expanded={showMoreMenu}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {showMoreMenu && (
                <div className="absolute right-0 mt-2 w-56 max-w-[calc(100vw-2rem)] rounded-2xl bg-theme-panel border border-theme-subtle shadow-lg py-1.5 z-30 animate-in fade-in zoom-in-95">
                  {onUpdate && deck.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        openBatchModal();
                      }}
                      disabled={isBatchRunning}
                      className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-theme-primary hover:bg-theme-hover flex items-center gap-2.5 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="w-4 h-4 text-theme-accent shrink-0" />
                      <span className="flex-1 truncate">
                        {missingDataCards.length > 0
                          ? `AI bổ sung (${missingDataCards.length} từ)`
                          : 'AI hoàn thiện kho từ'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false);
                      handleExport();
                    }}
                    className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-theme-primary hover:bg-theme-hover flex items-center gap-2.5 cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-theme-muted shrink-0" />
                    <span>Xuất file Excel</span>
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowMoreMenu(false);
                        fileInputRef.current?.click();
                      }}
                      disabled={isImporting}
                      className="w-full px-3.5 py-2.5 text-left text-xs font-medium text-theme-primary hover:bg-theme-hover flex items-center gap-2.5 cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-4 h-4 text-theme-muted shrink-0" />
                      <span>{isImporting ? 'Đang nhập...' : 'Nhập file Excel'}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            <input
              type="file"
              accept=".xlsx, .xls"
              className="hidden"
              ref={fileInputRef}
              onChange={handleImport}
            />
          </div>
        </div>

        {/* Light search bar + collapsible filter toggle */}
        <div className="flex items-center gap-2 w-full">
          <div className="relative flex-1 min-w-0">
            <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
              <Search className="h-4 w-4 text-theme-muted" />
            </div>
            <input
              type="text"
              placeholder="Tìm nghĩa tiếng Việt, Hán Việt, Kanji, cách đọc..."
              value={search}
              onChange={e => { setSearch(e.target.value); setCurrentPage(1); }}
              className="pl-11 pr-9 py-2.5 bg-theme-panel border border-theme-subtle/90 text-theme-primary w-full focus:outline-none focus:ring-2 focus:ring-theme-accent/30 focus:border-theme-accent/60 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] rounded-full placeholder:text-theme-muted/75 text-sm"
            />
            {search && (
              <button
                type="button"
                onClick={() => { setSearch(''); setCurrentPage(1); }}
                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-theme-muted hover:text-theme-primary cursor-pointer"
                title="Xóa tìm kiếm"
                aria-label="Xóa tìm kiếm"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowAdvancedFilters(prev => !prev)}
            className={`min-h-[42px] px-3.5 sm:px-4 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              showAdvancedFilters || activeAdvancedFilterCount > 0
                ? 'bg-theme-accent/10 border-theme-accent/35 text-theme-accent font-semibold'
                : 'bg-theme-panel border-theme-subtle text-theme-muted hover:text-theme-primary hover:border-theme-accent/40'
            }`}
            title="Bộ lọc nâng cao"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Lọc</span>
            {activeAdvancedFilterCount > 0 && (
              <span className="font-mono tabular-nums">({activeAdvancedFilterCount})</span>
            )}
          </button>
        </div>

        {/* Collapsible Advanced Filters (hidden until needed so page feels breezy) */}
        {showAdvancedFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-0.5 animate-in fade-in slide-in-from-bottom-2">
            <select
              value={filterType}
              onChange={(e) => { setFilterType(e.target.value); setCurrentPage(1); }}
              className="px-3.5 py-2.5 bg-theme-panel border border-theme-subtle text-theme-primary focus:outline-none focus:ring-2 focus:ring-theme-accent/30 focus:border-theme-accent rounded-xl text-sm cursor-pointer"
              aria-label="Lọc theo loại từ"
            >
              <option value="all">Tất cả loại từ</option>
              {uniqueWordTypes.map((type, idx) => (
                <option key={idx} value={type}>{type}</option>
              ))}
            </select>
            <select
              value={audioFilter}
              onChange={(e) => { setAudioFilter(e.target.value as any); setCurrentPage(1); }}
              className="px-3.5 py-2.5 bg-theme-panel border border-theme-subtle text-theme-primary focus:outline-none focus:ring-2 focus:ring-theme-accent/30 focus:border-theme-accent rounded-xl text-sm cursor-pointer"
              aria-label="Lọc theo âm thanh"
            >
              <option value="all">Mọi trạng thái âm thanh</option>
              <option value="has_audio">Đã có MP3 ({hasAudioCount})</option>
              <option value="no_audio">Chưa có MP3 ({Math.max(0, deck.length - hasAudioCount)})</option>
            </select>
            <select
              value={completenessFilter}
              onChange={(e) => { setCompletenessFilter(e.target.value as any); setCurrentPage(1); }}
              className="px-3.5 py-2.5 bg-theme-panel border border-theme-subtle text-theme-primary focus:outline-none focus:ring-2 focus:ring-theme-accent/30 focus:border-theme-accent rounded-xl text-sm cursor-pointer"
              aria-label="Lọc độ hoàn thiện dữ liệu"
            >
              <option value="all">Mọi độ hoàn thiện</option>
              <option value="incomplete">Còn thiếu dữ liệu ({missingDataCards.length})</option>
              <option value="complete">Đã đủ thông tin ({completeCount})</option>
            </select>
          </div>
        )}

        {/* Friendly 1-tap quick filter strip */}
        {deck.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
            <button
              type="button"
              onClick={() => {
                setOnlyForgotten(false);
                setAudioFilter('all');
                setCompletenessFilter('all');
                setCurrentPage(1);
              }}
              className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                !onlyForgotten && audioFilter === 'all' && completenessFilter === 'all'
                  ? 'bg-theme-primary text-theme-base font-semibold'
                  : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
              }`}
            >
              Tất cả <span className="tabular-nums opacity-75 ml-1">{deck.length}</span>
            </button>

            {forgottenCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setOnlyForgotten(prev => !prev);
                  setCurrentPage(1);
                }}
                className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                  onlyForgotten
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 font-semibold'
                    : 'text-theme-muted hover:text-rose-600 dark:hover:text-rose-300 hover:bg-rose-500/10'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                <span>Hay quên</span>
                <span className="tabular-nums opacity-75">{forgottenCount}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setAudioFilter(prev => prev === 'has_audio' ? 'all' : 'has_audio');
                setCurrentPage(1);
              }}
              className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                audioFilter === 'has_audio'
                  ? 'bg-theme-accent/12 text-theme-accent font-semibold'
                  : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
              }`}
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>Có MP3</span>
              <span className="tabular-nums opacity-75">{hasAudioCount}</span>
            </button>

            {missingDataCards.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCompletenessFilter(prev => prev === 'incomplete' ? 'all' : 'incomplete');
                  setCurrentPage(1);
                }}
                className={`min-h-[40px] sm:min-h-[34px] px-3.5 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                  completenessFilter === 'incomplete'
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold'
                    : 'text-theme-muted hover:text-amber-700 dark:hover:text-amber-300 hover:bg-amber-500/10'
                }`}
              >
                <span>Cần bổ sung</span>
                <span className="tabular-nums opacity-75">{missingDataCards.length}</span>
              </button>
            )}

            {/* Effortless study helpers right in the quick bar */}
            <div className="flex items-center gap-1 ml-auto pl-2 shrink-0">
              <button
                type="button"
                onClick={() => setHideMeanings(prev => !prev)}
                className={`min-h-[40px] sm:min-h-[34px] px-3 py-1 rounded-full text-xs font-medium inline-flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 ${
                  hideMeanings
                    ? 'bg-theme-accent/12 text-theme-accent font-semibold'
                    : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
                }`}
                title="Làm mờ nghĩa tiếng Việt — rê chuột hoặc chạm nhẹ để xem"
              >
                {hideMeanings ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>{hideMeanings ? 'Hiện nghĩa' : 'Ẩn nghĩa'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAutoReading(prev => !prev)}
                disabled={orderedFilteredDeck.length === 0}
                className={`min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-0 px-3 py-1 rounded-full text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 ${
                  isAutoReading
                    ? 'bg-theme-accent text-theme-inverted font-semibold'
                    : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
                }`}
                title="Tự động đi qua từng từ và phát âm rảnh tay"
                aria-label={isAutoReading ? 'Dừng nghe tự động' : 'Nghe tự động'}
              >
                {isAutoReading ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{isAutoReading ? 'Dừng nghe' : 'Nghe tự động'}</span>
              </button>

              {hasActiveFilter && (
                <button
                  type="button"
                  onClick={handleClearAllFilters}
                  className="min-h-[40px] min-w-[40px] sm:min-h-[34px] sm:min-w-0 px-2.5 py-1 rounded-full text-xs font-medium text-theme-muted hover:text-theme-accent inline-flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  aria-label="Xóa lọc"
                >
                  <X className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Xóa lọc</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {deck.length === 0 ? (
        <div className="bg-theme-panel border border-theme-subtle p-14 text-center rounded-3xl">
          <div className="w-16 h-16 bg-theme-accent/10 flex items-center justify-center mx-auto mb-5 rounded-full">
            <Search className="w-7 h-7 text-theme-accent opacity-60" />
          </div>
          <p className="text-lg font-serif font-bold text-theme-primary mb-2">Kho từ vựng đang trống</p>
          <p className="text-theme-muted max-w-sm mx-auto text-sm leading-relaxed">
            Thêm từ đầu tiên của bạn để bắt đầu tạo sổ tay tiếng Nhật riêng.
          </p>
          {onOpenAdd && (
            <button
              type="button"
              onClick={onOpenAdd}
              className="mt-6 min-h-[42px] px-5 py-2.5 rounded-full bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-xs"
            >
              <PlusCircle className="w-4 h-4" />
              <span>Thêm từ đầu tiên</span>
            </button>
          )}
        </div>
      ) : orderedFilteredDeck.length === 0 ? (
        <div className="bg-theme-panel border border-theme-subtle p-12 text-center rounded-3xl">
          <p className="text-lg font-serif font-bold text-theme-primary mb-1.5">Không tìm thấy từ nào khớp</p>
          <p className="text-theme-muted max-w-sm mx-auto text-sm leading-relaxed mb-5">
            Trong kho hiện có <strong className="text-theme-primary">{deck.length} từ</strong>. Thử xóa bộ lọc để xem lại toàn bộ.
          </p>
          <button
            type="button"
            onClick={handleClearAllFilters}
            className="min-h-[42px] px-5 py-2 bg-theme-accent text-theme-inverted font-semibold text-xs rounded-full hover:bg-theme-accent-hover transition-colors cursor-pointer inline-flex items-center gap-1.5"
          >
            <X className="w-3.5 h-3.5" />
            <span>Xem tất cả {deck.length} từ</span>
          </button>
        </div>
      ) : viewMode === 'reader' ? (
        <>
          {/* DESKTOP: Effortless Split Master-Detail Dictionary Reader (zero flipping, zero modal hopping) */}
          <div className="hidden lg:grid lg:grid-cols-12 gap-7 items-start">
            {/* Left Word Stream */}
            <aside className="lg:col-span-4 bg-theme-panel border border-theme-subtle/85 rounded-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-215px)] sticky top-4">
              <div className="px-4 py-3 border-b border-theme-subtle/70 flex items-center justify-between gap-2 shrink-0">
                <span className="text-xs font-medium text-theme-muted">
                  Chọn từ hoặc bấm ↑ ↓
                </span>
                <span className="text-xs font-mono tabular-nums text-theme-muted">
                  {activeReaderIndex + 1} / {orderedFilteredDeck.length}
                </span>
              </div>

              <div className="divide-y divide-theme-subtle/55 overflow-y-auto custom-scrollbar flex-1">
                {orderedFilteredDeck.map((card) => {
                  const isSelected = activeReaderCard?.id === card.id;
                  const isIncomplete = isCardMissingAiData(card);
                  return (
                    <button
                      key={`reader-item-${card.id}`}
                      ref={(el) => { readerItemRefs.current[card.id] = el; }}
                      type="button"
                      onClick={() => setSelectedReaderId(card.id)}
                      className={`group/item w-full text-left px-4 py-3 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-theme-accent/10 text-theme-primary'
                          : 'hover:bg-theme-hover/55 text-theme-primary'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <span className={`font-serif text-lg font-bold truncate ${isSelected ? 'text-theme-accent' : 'text-theme-primary'}`}>
                            {card.kanji || card.reading}
                          </span>
                          {card.kanji && card.reading && card.kanji !== card.reading && (
                            <span className="text-xs text-theme-muted truncate">
                              {card.reading}
                            </span>
                          )}
                        </div>
                        <p className={`text-xs truncate transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 ${
                          hideMeanings && !isSelected
                            ? 'blur-[5px] opacity-60 select-none group-hover/item:blur-none group-hover/item:opacity-90'
                            : 'text-theme-muted'
                        }`}>
                          {card.meaning || 'Chưa có nghĩa'}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {card.isForgotten && (
                          <Flame className="w-3.5 h-3.5 text-rose-500 fill-rose-500/20" aria-label="Hay quên" />
                        )}
                        {isIncomplete && (
                          <span className="text-[10px] font-medium text-amber-700 dark:text-amber-300">Thiếu</span>
                        )}
                        {card.audioUrl && (
                          <Volume2 className={`w-3.5 h-3.5 ${isSelected ? 'text-theme-accent' : 'text-theme-muted/55'}`} />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Reading Canvas */}
            <article className="lg:col-span-8 bg-theme-panel border border-theme-subtle/85 rounded-3xl p-8 xl:p-10 space-y-8">
              {activeReaderCard && (
                <>
                  {/* Header */}
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center gap-2 text-xs text-theme-muted flex-wrap">
                        {activeReaderCard.wordType && <span>{activeReaderCard.wordType}</span>}
                        {activeReaderCard.wordType && activeReaderCard.sinoVietnamese && <span aria-hidden="true">·</span>}
                        {activeReaderCard.sinoVietnamese && (
                          <span className="font-semibold text-theme-accent">
                            {activeReaderCard.sinoVietnamese.toUpperCase()}
                          </span>
                        )}
                        {activeReaderCard.isForgotten && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-rose-500 font-medium inline-flex items-center gap-1">
                              <Flame className="w-3.5 h-3.5 fill-rose-500/20" />
                              Hay quên
                            </span>
                          </>
                        )}
                      </div>

                      <h3 className="text-5xl font-serif font-bold text-theme-primary tracking-tight leading-tight break-words">
                        {activeReaderCard.kanji || activeReaderCard.reading}
                      </h3>

                      <div className="flex items-baseline gap-3 flex-wrap">
                        {activeReaderCard.kanji && activeReaderCard.reading && activeReaderCard.kanji !== activeReaderCard.reading && (
                          <span className="text-xl text-theme-japanese font-medium">{activeReaderCard.reading}</span>
                        )}
                        {activeReaderCard.romaji && (
                          <span className="text-sm font-mono text-theme-muted">[{activeReaderCard.romaji}]</span>
                        )}
                      </div>
                    </div>

                    {/* Quick reading controls */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => playAudio(e, activeReaderCard.kanji || activeReaderCard.reading, getEffectiveCardAudioUrl(activeReaderCard))}
                        className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                          getEffectiveCardAudioUrl(activeReaderCard)
                            ? 'bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover shadow-xs'
                            : 'bg-theme-accent/12 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted'
                        }`}
                        title={getEffectiveCardAudioUrl(activeReaderCard) ? 'Nghe phát âm (MP3)' : 'Nghe giọng AI'}
                        aria-label="Nghe phát âm"
                      >
                        <Volume2 className={`w-5 h-5 ${activeAudioText === (activeReaderCard.kanji || activeReaderCard.reading || '').trim() ? 'animate-pulse' : ''}`} />
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const isNow = !activeReaderCard.isForgotten;
                          if (onUpdate) {
                            await onUpdate(activeReaderCard.id, {
                              isForgotten: isNow,
                              forgottenAt: isNow ? Date.now() : activeReaderCard.forgottenAt,
                              forgottenCount: isNow ? (activeReaderCard.forgottenCount || 0) + 1 : activeReaderCard.forgottenCount,
                              difficultScore: isNow ? Math.min(-1, (activeReaderCard.difficultScore || 0) - 2) : activeReaderCard.difficultScore,
                            });
                          }
                        }}
                        className={`min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                          activeReaderCard.isForgotten
                            ? 'bg-rose-500/15 text-rose-500'
                            : 'text-theme-muted hover:text-rose-500 hover:bg-rose-500/10'
                        }`}
                        title={activeReaderCard.isForgotten ? 'Bỏ đánh dấu hay quên' : 'Đánh dấu hay quên'}
                        aria-label="Đánh dấu hay quên"
                      >
                        <Flame className={`w-4 h-4 ${activeReaderCard.isForgotten ? 'fill-rose-500/25' : ''}`} />
                      </button>

                      <button
                        type="button"
                        onClick={() => startEdit(activeReaderCard)}
                        className="min-w-[40px] min-h-[40px] rounded-full text-theme-muted hover:text-theme-accent hover:bg-theme-hover flex items-center justify-center transition-colors cursor-pointer"
                        title="Chỉnh sửa từ này"
                        aria-label="Chỉnh sửa từ này"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setViewingCard(activeReaderCard)}
                        className="min-w-[40px] min-h-[40px] rounded-full text-theme-muted hover:text-theme-primary hover:bg-theme-hover flex items-center justify-center transition-colors cursor-pointer"
                        title="Mở toàn màn hình / Tải MP3"
                        aria-label="Mở toàn màn hình"
                      >
                        <Upload className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Meaning */}
                  <div className="pt-5 border-t border-theme-subtle/75">
                    <p className="text-2xl font-semibold text-theme-primary leading-snug">
                      {activeReaderCard.meaning || 'Chưa có nghĩa'}
                    </p>
                  </div>

                  {/* Kanji Explanation */}
                  {activeReaderCard.kanjiExplanation && (
                    <section className="pt-6 border-t border-theme-subtle/65 space-y-2.5">
                      <h4 className="text-xs font-semibold text-theme-muted tracking-wide">
                        Giải thích Hán tự
                      </h4>
                      <div className="markdown-body text-[15px] leading-relaxed text-theme-primary/90">
                        <Markdown>{cleanMarkdownForDisplay(activeReaderCard.kanjiExplanation)}</Markdown>
                      </div>
                    </section>
                  )}

                  {/* Conjugation Forms */}
                  {activeReaderCard.forms && activeReaderCard.forms.length > 0 && (
                    <section className="pt-6 border-t border-theme-subtle/65 space-y-3">
                      <h4 className="text-xs font-semibold text-theme-muted tracking-wide">
                        Các thể chia
                      </h4>
                      <div className="grid grid-cols-2 gap-x-8 gap-y-3">
                        {activeReaderCard.forms.map((f, idx) => {
                          const effectiveFormAudio = getEffectiveFormAudioUrl(
                            f,
                            activeReaderCard.audioUrl,
                            activeReaderCard.forms,
                            activeReaderCard.kanji,
                            activeReaderCard.reading
                          );
                          return (
                            <div key={idx} className="flex items-start justify-between gap-2 pb-2.5 border-b border-theme-subtle/50">
                              <div className="min-w-0">
                                <div className="text-[11px] text-theme-muted">{f.name}</div>
                                <div className="text-lg font-serif font-semibold text-theme-primary leading-snug">{f.value}</div>
                                {f.reading && <div className="text-xs text-theme-muted">{f.reading}</div>}
                              </div>
                              <button
                                type="button"
                                onClick={(e) => playAudio(e, f.value, effectiveFormAudio)}
                                className={`p-1.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                                  effectiveFormAudio
                                    ? 'text-theme-accent hover:bg-theme-accent/12'
                                    : 'text-theme-muted/40 hover:text-theme-accent hover:bg-theme-hover'
                                }`}
                                title={effectiveFormAudio ? 'Nghe phát âm (MP3)' : 'Nghe giọng AI'}
                                aria-label="Nghe thể chia"
                              >
                                <Volume2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {/* Examples */}
                  {((activeReaderCard.examples && activeReaderCard.examples.length > 0) || activeReaderCard.example) && (
                    <section className="pt-6 border-t border-theme-subtle/65 space-y-4">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <h4 className="text-xs font-semibold text-theme-muted tracking-wide">
                          Câu ví dụ
                        </h4>
                        {onStartSentenceReview && (
                          <button
                            type="button"
                            onClick={() => onStartSentenceReview('VI_TO_JA', [activeReaderCard], true, true)}
                            className="min-h-[32px] px-3 py-1 rounded-full bg-theme-accent/10 hover:bg-theme-accent text-theme-accent hover:text-theme-inverted text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Brain className="w-3.5 h-3.5" />
                            <span>Luyện dịch câu này</span>
                          </button>
                        )}
                      </div>

                      <div className="divide-y divide-theme-subtle/55">
                        {activeReaderCard.examples && activeReaderCard.examples.length > 0 ? (
                          activeReaderCard.examples.map((ex, idx) => (
                            <div key={idx} className="py-4 first:pt-1 last:pb-0 flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="text-lg font-serif leading-relaxed text-theme-primary">
                                  <HighlightProvider onEditCard={startEdit}>
                                    {renderExampleHighlight(ex.sentence, activeReaderCard.kanji || activeReaderCard.reading, deck, activeReaderCard)}
                                  </HighlightProvider>
                                </div>
                                {(ex.reading || ex.romaji) && (
                                  <div className="text-xs text-theme-muted">
                                    {ex.reading && <span className="mr-3">{ex.reading}</span>}
                                    {ex.romaji && <span className="font-mono">[{ex.romaji}]</span>}
                                  </div>
                                )}
                                <div className="text-sm text-theme-accent/90 leading-relaxed pt-0.5">
                                  <HighlightProvider onEditCard={startEdit}>
                                    <HighlightVietnamese text={ex.translation || ''} />
                                  </HighlightProvider>
                                </div>
                              </div>
                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => playAudio(e, ex.sentence, ex.audioUrl)}
                                  className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                                    ex.audioUrl
                                      ? 'text-theme-accent hover:bg-theme-accent/12'
                                      : 'text-theme-muted/45 hover:text-theme-accent hover:bg-theme-hover'
                                  }`}
                                  title={ex.audioUrl ? 'Nghe MP3' : 'Nghe giọng AI'}
                                  aria-label="Nghe câu ví dụ"
                                >
                                  <Volume2 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => handleCopySentence(e, ex.sentence, `reader-ex-${activeReaderCard.id}-${idx}`)}
                                  className="p-1.5 rounded-full text-theme-muted/55 hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer"
                                  title="Sao chép câu"
                                  aria-label="Sao chép câu"
                                >
                                  {copiedSentenceKey === `reader-ex-${activeReaderCard.id}-${idx}` ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </div>
                          ))
                        ) : (
                          <div className="py-2 space-y-1">
                            <div className="text-lg font-serif leading-relaxed text-theme-primary">
                              <HighlightProvider onEditCard={startEdit}>
                                {renderExampleHighlight(activeReaderCard.example!, activeReaderCard.kanji || activeReaderCard.reading, deck, activeReaderCard)}
                              </HighlightProvider>
                            </div>
                            {activeReaderCard.exampleTranslation && (
                              <div className="text-sm text-theme-accent/90">
                                <HighlightProvider onEditCard={startEdit}>
                                  <HighlightVietnamese text={activeReaderCard.exampleTranslation} />
                                </HighlightProvider>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </section>
                  )}

                  {/* Footer Delete action (admin only, quiet) */}
                  {isAdmin && (
                    <div className="pt-4 border-t border-theme-subtle/50 flex justify-end">
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await confirmAction({
                            title: 'Xóa thẻ từ vựng?',
                            message: `Bạn có chắc chắn muốn xóa từ "${activeReaderCard.kanji || activeReaderCard.reading}" khỏi kho từ vựng không?`,
                            confirmText: 'Xóa thẻ',
                            danger: true,
                          });
                          if (ok && onRemove) {
                            onRemove(activeReaderCard.id);
                            notify.success('Đã xóa thẻ từ vựng.');
                          }
                        }}
                        className="text-xs text-theme-muted hover:text-red-500 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa từ này</span>
                      </button>
                    </div>
                  )}
                </>
              )}
            </article>
          </div>

          {/* MOBILE / iPhone Air: Smooth In-Place Accordion Dictionary (zero card flipping, zero modal ping-pong) */}
          <div className="lg:hidden space-y-4">
            <div className="bg-theme-panel border border-theme-subtle/85 rounded-2xl divide-y divide-theme-subtle/60 overflow-hidden">
              {orderedFilteredDeck
                .slice((safeCurrentPage - 1) * itemsPerPage, safeCurrentPage * itemsPerPage)
                .map((card) => {
                  const isOpen = expandedMobileId === card.id;
                  const isIncomplete = isCardMissingAiData(card);
                  const previewExamples = (card.examples || []).slice(0, 2);
                  return (
                    <div key={`acc-${card.id}`} className={isOpen ? 'bg-theme-base-alt/35' : ''}>
                      <div
                        onClick={() => setExpandedMobileId(prev => prev === card.id ? null : card.id)}
                        className="px-4 py-3.5 flex items-center justify-between gap-3 cursor-pointer active:bg-theme-hover/50 transition-colors"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <span className={`text-xl font-serif font-bold leading-snug ${isOpen ? 'text-theme-accent' : 'text-theme-primary'}`}>
                              {card.kanji || card.reading}
                            </span>
                            {card.kanji && card.reading && card.kanji !== card.reading && (
                              <span className="text-xs text-theme-muted">{card.reading}</span>
                            )}
                            {card.isForgotten && <Flame className="w-3.5 h-3.5 text-rose-500 fill-rose-500/20 self-center" />}
                          </div>
                          <p className={`text-sm leading-snug truncate transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 ${
                            hideMeanings && !isOpen
                              ? 'blur-[5px] opacity-60 select-none'
                              : 'text-theme-muted'
                          }`}>
                            {card.meaning || 'Chưa có nghĩa'}
                          </p>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => playAudio(e, card.kanji || card.reading, getEffectiveCardAudioUrl(card))}
                            className={`min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center cursor-pointer ${
                              getEffectiveCardAudioUrl(card) ? 'text-theme-accent' : 'text-theme-accent/65'
                            }`}
                            title={getEffectiveCardAudioUrl(card) ? 'Nghe MP3' : 'Nghe giọng AI'}
                            aria-label="Nghe phát âm"
                          >
                            <Volume2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setExpandedMobileId(prev => prev === card.id ? null : card.id)}
                            className="min-w-[40px] min-h-[42px] flex items-center justify-center text-theme-muted cursor-pointer"
                            aria-label={isOpen ? 'Thu gọn' : 'Mở rộng'}
                          >
                            <ChevronDown className={`w-4 h-4 transition-transform duration-200 ${isOpen ? 'rotate-180 text-theme-accent' : ''}`} />
                          </button>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="px-4 pb-4 pt-1 space-y-3 border-t border-theme-subtle/50 animate-in fade-in">
                          <div className="flex items-center gap-2 text-xs text-theme-muted flex-wrap">
                            {card.romaji && <span className="font-mono">[{card.romaji}]</span>}
                            {card.wordType && <span>· {card.wordType}</span>}
                            {card.sinoVietnamese && (
                              <span className="font-semibold text-theme-accent">· {card.sinoVietnamese.toUpperCase()}</span>
                            )}
                            {isIncomplete && (
                              <span className="text-amber-700 dark:text-amber-300 font-medium">· Thiếu thông tin</span>
                            )}
                          </div>

                          {card.kanjiExplanation && (
                            <div className="markdown-body text-xs leading-relaxed text-theme-primary/90 line-clamp-4">
                              <Markdown>{cleanMarkdownForDisplay(card.kanjiExplanation)}</Markdown>
                            </div>
                          )}

                          {previewExamples.length > 0 && (
                            <div className="space-y-2.5 pt-1">
                              {previewExamples.map((ex, idx) => (
                                <div key={idx} className="space-y-0.5 text-sm">
                                  <div className="font-serif text-theme-primary leading-relaxed">
                                    <HighlightProvider onEditCard={startEdit}>
                                      {renderExampleHighlight(ex.sentence, card.kanji || card.reading, deck, card)}
                                    </HighlightProvider>
                                  </div>
                                  <div className="text-xs text-theme-accent/90">
                                    <HighlightProvider onEditCard={startEdit}>
                                      <HighlightVietnamese text={ex.translation || ''} />
                                    </HighlightProvider>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-theme-subtle/50">
                            <button
                              type="button"
                              onClick={() => setViewingCard(card)}
                              className="min-h-[42px] px-4 rounded-full bg-theme-accent/10 text-theme-accent text-xs font-semibold cursor-pointer active:scale-[0.97] transition-[background-color,transform]"
                            >
                              Xem đầy đủ & MP3
                            </button>
                            <div className="flex items-center gap-1">
                              {onStartSentenceReview && (
                                <button
                                  type="button"
                                  onClick={() => onStartSentenceReview('VI_TO_JA', [card], true, true)}
                                  className="min-w-[42px] min-h-[42px] rounded-full text-theme-muted hover:text-theme-accent flex items-center justify-center cursor-pointer"
                                  aria-label="Luyện dịch"
                                >
                                  <Brain className="w-4 h-4" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => startEdit(card)}
                                className="min-w-[42px] min-h-[42px] rounded-full text-theme-muted hover:text-theme-accent flex items-center justify-center cursor-pointer"
                                aria-label="Sửa từ"
                              >
                                <Edit2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
            </div>

            {orderedFilteredDeck.length > itemsPerPage && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-theme-muted tabular-nums">
                  {(safeCurrentPage - 1) * itemsPerPage + 1}–{Math.min(safeCurrentPage * itemsPerPage, orderedFilteredDeck.length)} / {orderedFilteredDeck.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeCurrentPage <= 1}
                    onClick={() => { setCurrentPage(prev => Math.max(1, prev - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    className="min-h-[40px] px-4 py-1.5 rounded-full bg-theme-panel border border-theme-subtle disabled:opacity-40 text-xs font-semibold text-theme-primary cursor-pointer"
                  >
                    Trước
                  </button>
                  <span className="text-xs font-mono tabular-nums text-theme-muted">
                    {safeCurrentPage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeCurrentPage >= totalPages}
                    onClick={() => { setCurrentPage(prev => Math.min(totalPages, prev + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    className="min-h-[40px] px-4 py-1.5 rounded-full bg-theme-panel border border-theme-subtle disabled:opacity-40 text-xs font-semibold text-theme-primary cursor-pointer"
                  >
                    Tiếp
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="space-y-4">
          {/* Ultra-clean full-width scan list (Tra nhanh) */}
          <div className="bg-theme-panel border border-theme-subtle/85 rounded-2xl divide-y divide-theme-subtle/60 overflow-hidden">
            {orderedFilteredDeck
              .slice((safeCurrentPage - 1) * itemsPerPage, safeCurrentPage * itemsPerPage)
              .map((card) => {
                const isEditingThis = editingId === card.id;
                const isPlayingThis = activeAudioText === (card.kanji || card.reading)?.trim();
                const isIncomplete = isCardMissingAiData(card);
                const baseType = getBaseWordType(card.wordType);
                const metaParts: string[] = [];
                if (baseType) metaParts.push(baseType);
                if (card.sinoVietnamese) metaParts.push(card.sinoVietnamese.toUpperCase());

                return (
                  <div
                    key={`row-${card.id}`}
                    onClick={() => setViewingCard(card)}
                    className={`group/row px-4 sm:px-6 py-3 flex items-center justify-between gap-3 sm:gap-5 cursor-pointer transition-colors ${
                      isEditingThis ? 'bg-theme-accent/8' : 'hover:bg-theme-hover/45'
                    }`}
                  >
                    <div className="min-w-0 flex-1 grid grid-cols-1 sm:grid-cols-12 gap-0.5 sm:gap-4 items-baseline">
                      <div className="sm:col-span-3 flex items-baseline gap-2 min-w-0">
                        <span className="text-lg sm:text-xl font-serif font-bold text-theme-primary group-hover/row:text-theme-accent transition-colors truncate">
                          {card.kanji || card.reading}
                        </span>
                        {card.isForgotten && <Flame className="w-3.5 h-3.5 text-rose-500 fill-rose-500/20 shrink-0 self-center" />}
                      </div>

                      <div className="sm:col-span-2 text-xs text-theme-muted truncate">
                        {card.kanji && card.reading && card.kanji !== card.reading ? card.reading : ''}
                      </div>

                      <div className={`sm:col-span-4 text-sm font-medium truncate transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-150 ${
                        hideMeanings
                          ? 'blur-[5px] opacity-60 select-none group-hover/row:blur-none group-hover/row:opacity-100 text-theme-primary'
                          : 'text-theme-primary'
                      }`}>
                        {card.meaning || 'Chưa có nghĩa'}
                      </div>

                      <div className="hidden sm:block sm:col-span-3 text-[11px] text-theme-muted truncate">
                        {metaParts.join(' · ')}
                        {isIncomplete && (
                          <span className="text-amber-700 dark:text-amber-300 font-medium">
                            {metaParts.length > 0 ? ' · ' : ''}Thiếu
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button
                        id={`audio-btn-${card.id}`}
                        type="button"
                        onClick={(e) => playAudio(e, card.kanji || card.reading, card.audioUrl)}
                        className={`min-w-[36px] min-h-[36px] p-2 rounded-full transition-colors cursor-pointer inline-flex items-center justify-center ${
                          isPlayingThis
                            ? 'bg-theme-accent text-theme-inverted'
                            : card.audioUrl
                              ? 'text-theme-accent hover:bg-theme-accent/12'
                              : 'text-theme-accent/65 hover:text-theme-accent hover:bg-theme-hover'
                        }`}
                        title={card.audioUrl ? 'Nghe MP3' : 'Nghe giọng AI'}
                        aria-label="Nghe phát âm"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>

                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => startEdit(card)}
                            className="hidden sm:inline-flex min-w-[36px] min-h-[36px] p-2 rounded-full text-theme-muted/70 hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer items-center justify-center"
                            title="Sửa từ"
                            aria-label="Sửa từ"
                          >
                            <Edit2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await confirmAction({
                                title: 'Xóa thẻ từ vựng?',
                                message: `Bạn có chắc chắn muốn xóa từ "${card.kanji || card.reading}" khỏi kho từ vựng không?`,
                                confirmText: 'Xóa thẻ',
                                danger: true,
                              });
                              if (ok && onRemove) {
                                onRemove(card.id);
                                notify.success('Đã xóa thẻ từ vựng.');
                              }
                            }}
                            className="hidden sm:inline-flex min-w-[36px] min-h-[36px] p-2 rounded-full text-theme-muted/60 hover:text-red-500 hover:bg-red-500/10 transition-colors cursor-pointer items-center justify-center"
                            title="Xóa từ"
                            aria-label="Xóa từ"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>

          {orderedFilteredDeck.length > itemsPerPage && (
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-theme-muted tabular-nums">
                {(safeCurrentPage - 1) * itemsPerPage + 1}–{Math.min(safeCurrentPage * itemsPerPage, orderedFilteredDeck.length)} / {orderedFilteredDeck.length} từ
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeCurrentPage <= 1}
                  onClick={() => { setCurrentPage(prev => Math.max(1, prev - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="min-h-[40px] px-4 py-1.5 rounded-full bg-theme-panel border border-theme-subtle hover:bg-theme-hover disabled:opacity-40 text-xs font-semibold text-theme-primary transition-colors cursor-pointer"
                >
                  Trước
                </button>
                <span className="text-xs font-mono tabular-nums text-theme-muted px-1">
                  {safeCurrentPage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safeCurrentPage >= totalPages}
                  onClick={() => { setCurrentPage(prev => Math.min(totalPages, prev + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                  className="min-h-[40px] px-4 py-1.5 rounded-full bg-theme-panel border border-theme-subtle hover:bg-theme-hover disabled:opacity-40 text-xs font-semibold text-theme-primary transition-colors cursor-pointer"
                >
                  Tiếp
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {viewingCard && (
        <div id="view-card-modal-overlay" className="fixed inset-0 bg-theme-base z-50 flex flex-col w-full h-full overflow-hidden pb-safe">
          <div className="bg-theme-base w-full h-full flex flex-col relative overflow-y-auto custom-scrollbar" onClick={e => e.stopPropagation()}>
            {/* Light Sticky Action Bar */}
            <div className="sticky top-0 bg-theme-base/95 backdrop-blur-md z-20 border-b border-theme-subtle/80 px-4 sm:px-8 py-2.5 sm:py-3 pt-safe flex items-center justify-between gap-2 sm:gap-3 shrink-0">
              <div className="min-w-0 flex items-center gap-2.5">
                <span className="text-lg sm:text-xl font-serif font-bold text-theme-primary truncate">
                  {viewingCard.kanji || viewingCard.reading}
                </span>
                {viewingCard.meaning && (
                  <span className="hidden sm:inline text-xs text-theme-muted truncate max-w-[260px] md:max-w-[420px]">
                    · {viewingCard.meaning}
                  </span>
                )}
              </div>

              <div className="flex gap-1.5 sm:gap-2 items-center shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    const isNow = !viewingCard.isForgotten;
                    const updates = {
                      isForgotten: isNow,
                      forgottenAt: isNow ? Date.now() : viewingCard.forgottenAt,
                      forgottenCount: isNow ? (viewingCard.forgottenCount || 0) + 1 : viewingCard.forgottenCount,
                      difficultScore: isNow ? Math.min(-1, (viewingCard.difficultScore || 0) - 2) : viewingCard.difficultScore,
                    };
                    setViewingCard(prev => prev ? { ...prev, ...updates } : null);
                    if (onUpdate) await onUpdate(viewingCard.id, updates);
                  }}
                  className={`min-h-[42px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition-colors cursor-pointer ${
                    viewingCard.isForgotten
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/35'
                      : 'bg-transparent text-theme-muted hover:text-rose-500 border-theme-subtle hover:border-rose-500/35'
                  }`}
                  title={viewingCard.isForgotten ? "Đang gán nhãn HAY QUÊN (Bấm để gỡ bỏ)" : "Đánh dấu hay quên"}
                >
                  <Flame className={`w-3.5 h-3.5 ${viewingCard.isForgotten ? 'fill-rose-500/30' : ''}`} />
                  <span>{viewingCard.isForgotten ? 'Hay quên' : 'Đánh dấu'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const cardToEdit = viewingCard;
                    setViewingCard(null);
                    startEdit(cardToEdit);
                  }}
                  className="min-h-[42px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border border-theme-subtle bg-transparent hover:border-theme-accent/40 hover:text-theme-accent text-theme-primary/80 transition-colors cursor-pointer"
                  title="Chỉnh sửa nội dung từ vựng này"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Sửa</span>
                </button>

                <button
                  type="button"
                  onClick={() => setViewingCard(null)}
                  className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] p-1.5 text-theme-muted hover:text-theme-primary hover:bg-theme-hover rounded-full transition-colors cursor-pointer flex items-center justify-center"
                  aria-label="Đóng"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Clean Editorial Dictionary Body (whitespace + hairline dividers) */}
            <div className="max-w-3xl mx-auto w-full px-5 sm:px-8 pt-7 pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] sm:py-10 flex flex-col gap-10">
              {/* Hero Word */}
              <section className="space-y-4">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1 space-y-2">
                    <h2 className="text-4xl sm:text-6xl font-serif font-bold text-theme-primary tracking-tight break-words leading-tight">
                      {viewingCard.kanji || viewingCard.reading}
                    </h2>
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-theme-muted">
                      {viewingCard.kanji && viewingCard.reading && viewingCard.kanji !== viewingCard.reading && (
                        <span className="text-lg text-theme-japanese font-medium">{viewingCard.reading}</span>
                      )}
                      {viewingCard.romaji && (
                        <span className="font-mono text-xs sm:text-sm">[{viewingCard.romaji}]</span>
                      )}
                    </div>
                  </div>

                  {/* Main Word Audio & Upload */}
                  {(() => {
                    const effectiveMainAudio = getEffectiveCardAudioUrl(viewingCard);
                    const isSharedFromDict = !viewingCard.audioUrl && !!effectiveMainAudio;

                    return (
                      <div className="flex items-center gap-1.5 shrink-0 pt-1">
                        <button
                          type="button"
                          onClick={(e) => playAudio(e, viewingCard.kanji || viewingCard.reading, effectiveMainAudio)}
                          className={`min-w-[44px] min-h-[44px] rounded-full flex items-center justify-center transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                            effectiveMainAudio
                              ? 'bg-theme-accent text-theme-inverted hover:bg-theme-accent-hover shadow-xs'
                              : 'bg-theme-accent/12 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted'
                          }`}
                          title={effectiveMainAudio ? (isSharedFromDict ? "Nghe MP3 (dùng chung từ Thể từ điển)" : "Nghe MP3") : "Nghe giọng AI"}
                          aria-label="Nghe phát âm"
                        >
                          <Volume2 className="w-5 h-5" />
                        </button>

                        <label
                          className="min-w-[40px] min-h-[40px] rounded-full cursor-pointer transition-colors flex items-center justify-center text-theme-muted hover:text-theme-accent hover:bg-theme-hover"
                          title={effectiveMainAudio ? "Đổi file MP3 cho từ này" : "Tải lên file MP3 cho từ này"}
                        >
                          {uploadingMainAudio ? (
                            <Loader2 className="w-4 h-4 animate-spin text-theme-accent" />
                          ) : (
                            <Upload className="w-4 h-4" />
                          )}
                          <input
                            type="file"
                            accept="audio/*"
                            className="hidden"
                            disabled={uploadingMainAudio}
                            onChange={handleUploadViewingCardMainAudio}
                          />
                        </label>
                      </div>
                    );
                  })()}
                </div>

                <div className="text-xl sm:text-2xl text-theme-primary font-semibold leading-snug break-words">
                  {viewingCard.meaning}
                </div>

                <div className="flex flex-wrap items-center gap-2 text-xs text-theme-muted">
                  {viewingCard.sinoVietnamese && (
                    <span className="font-semibold text-theme-accent">
                      Hán Việt: {viewingCard.sinoVietnamese.toUpperCase()}
                    </span>
                  )}
                  {viewingCard.sinoVietnamese && viewingCard.wordType && <span aria-hidden="true">·</span>}
                  {viewingCard.wordType && <span>{viewingCard.wordType}</span>}
                </div>
              </section>

              {/* Kanji Explanation */}
              {viewingCard.kanjiExplanation && (
                <section className="pt-8 border-t border-theme-subtle/80 space-y-3">
                  <h3 className="text-xs font-semibold text-theme-muted tracking-wide">
                    Giải thích Hán tự
                  </h3>
                  <div className="markdown-body text-sm sm:text-[15px] leading-relaxed text-theme-primary/90">
                    <Markdown>{cleanMarkdownForDisplay(viewingCard.kanjiExplanation)}</Markdown>
                  </div>
                </section>
              )}

              {/* Forms / Conjugation */}
              {viewingCard.forms && viewingCard.forms.length > 0 && (
                <section className="pt-8 border-t border-theme-subtle/80 space-y-4">
                  <div className="flex items-baseline justify-between gap-2 flex-wrap">
                    <h3 className="text-xs font-semibold text-theme-muted tracking-wide">
                      Các thể chia
                    </h3>
                    <span className="text-[11px] text-theme-muted">
                      Thể từ điển dùng chung MP3 với từ chính
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {viewingCard.forms.map((f, idx) => {
                      const isDict = isDictionaryForm(f.name, f.value, viewingCard.kanji, viewingCard.reading);
                      const effectiveFormAudio = getEffectiveFormAudioUrl(f, viewingCard.audioUrl, viewingCard.forms, viewingCard.kanji, viewingCard.reading);
                      const isShared = isDict && !f.audioUrl && !!viewingCard.audioUrl;

                      return (
                        <div key={idx} className="bg-theme-panel rounded-2xl p-4 border border-theme-subtle/80 flex flex-col gap-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-theme-muted">
                              {f.name}{isDict ? ' · dùng chung MP3' : ''}
                            </span>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={(e) => playAudio(e, f.value, effectiveFormAudio)}
                                className={`p-1.5 rounded-full transition-colors cursor-pointer ${
                                  effectiveFormAudio
                                    ? 'text-theme-accent hover:bg-theme-accent/12'
                                    : 'text-theme-muted/45 hover:text-theme-accent hover:bg-theme-hover'
                                }`}
                                title={effectiveFormAudio ? (isShared ? "Nghe phát âm (chung từ từ chính)" : "Nghe MP3") : "Nghe giọng AI"}
                                aria-label="Nghe thể chia"
                              >
                                <Volume2 className="w-3.5 h-3.5" />
                              </button>
                              <label
                                className="p-1.5 rounded-full cursor-pointer transition-colors flex items-center justify-center text-theme-muted/60 hover:text-theme-accent hover:bg-theme-hover"
                                title={effectiveFormAudio ? "Đổi MP3" : "Tải lên MP3"}
                              >
                                {uploadingFormIdx === idx ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-theme-accent" />
                                ) : (
                                  <Upload className="w-3.5 h-3.5" />
                                )}
                                <input
                                  type="file"
                                  accept="audio/*"
                                  className="hidden"
                                  disabled={uploadingFormIdx !== null}
                                  onChange={(e) => handleUploadViewingCardFormAudio(e, idx)}
                                />
                              </label>
                              {f.audioUrl && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteViewingCardFormAudio(idx)}
                                  className="p-1.5 rounded-full text-theme-muted/50 hover:text-rose-500 hover:bg-rose-500/10 transition-colors cursor-pointer"
                                  title="Xóa file MP3 của thể này"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="text-xl font-serif font-semibold text-theme-primary leading-snug">
                            {f.value}
                          </div>
                          {(f.reading || f.romaji) && (
                            <div className="text-xs text-theme-muted flex items-baseline gap-2 flex-wrap">
                              {f.reading && <span>{f.reading}</span>}
                              {f.romaji && <span className="font-mono text-[11px]">{f.romaji}</span>}
                            </div>
                          )}
                          {f.meaning && (
                            <div className="text-xs text-theme-primary/80 pt-1">
                              {f.meaning}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Examples */}
              {((viewingCard.examples && viewingCard.examples.length > 0) || (viewingCard.example || viewingCard.exampleTranslation)) && (
                <section className="pt-8 border-t border-theme-subtle/80 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-theme-muted tracking-wide">
                      Câu ví dụ
                    </h3>
                    {onStartSentenceReview && (
                      <button
                        type="button"
                        onClick={() => {
                          const targetCard = viewingCard;
                          setViewingCard(null);
                          onStartSentenceReview('VI_TO_JA', [targetCard], true, true);
                        }}
                        className="min-h-[34px] flex items-center gap-1.5 px-3.5 py-1.5 bg-theme-accent/10 hover:bg-theme-accent text-theme-accent hover:text-theme-inverted rounded-full text-xs font-semibold transition-colors cursor-pointer"
                        title="Luyện dịch các câu ví dụ của từ này"
                      >
                        <Brain className="w-3.5 h-3.5" />
                        <span>Luyện dịch câu này</span>
                      </button>
                    )}
                  </div>

                  <div className="divide-y divide-theme-subtle/65">
                    {viewingCard.examples && viewingCard.examples.length > 0 ? (
                      viewingCard.examples.map((ex, idx) => (
                        <div key={idx} className="py-5 first:pt-1 last:pb-0 flex flex-col gap-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="text-base sm:text-lg font-serif leading-relaxed text-theme-primary break-words">
                                <HighlightProvider onEditCard={startEdit}>
                                  {renderExampleHighlight(ex.sentence, viewingCard.kanji || viewingCard.reading, deck, viewingCard)}
                                </HighlightProvider>
                              </div>
                              {(ex.reading || ex.romaji) && (
                                <div className="text-xs sm:text-sm text-theme-muted leading-relaxed">
                                  {ex.reading && <span className="mr-3 inline-block">{ex.reading}</span>}
                                  {ex.romaji && <span className="font-mono text-xs inline-block">[{ex.romaji}]</span>}
                                </div>
                              )}
                              <div className="text-sm sm:text-[15px] text-theme-accent/90 leading-relaxed pt-0.5 break-words">
                                <HighlightProvider onEditCard={startEdit}>
                                  <HighlightVietnamese text={ex.translation || ""} />
                                </HighlightProvider>
                              </div>
                            </div>

                            <div className="flex items-center gap-0.5 shrink-0 pt-0.5">
                              <button
                                type="button"
                                onClick={(e) => playAudio(e, ex.sentence, ex.audioUrl)}
                                className={`min-w-[34px] min-h-[34px] p-1.5 rounded-full transition-colors cursor-pointer flex items-center justify-center ${
                                  ex.audioUrl
                                    ? 'text-theme-accent hover:bg-theme-accent/12'
                                    : 'text-theme-muted/50 hover:text-theme-accent hover:bg-theme-hover'
                                }`}
                                title={ex.audioUrl ? "Nghe MP3" : "Nghe giọng AI"}
                                aria-label="Nghe câu ví dụ"
                              >
                                <Volume2 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => handleCopySentence(e, ex.sentence, `view-ex-${idx}`)}
                                className="min-w-[34px] min-h-[34px] p-1.5 rounded-full text-theme-muted/60 hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer flex items-center justify-center"
                                title={copiedSentenceKey === `view-ex-${idx}` ? "Đã sao chép!" : "Sao chép câu"}
                                aria-label="Sao chép câu"
                              >
                                {copiedSentenceKey === `view-ex-${idx}` ? (
                                  <Check className="w-4 h-4 text-emerald-500" />
                                ) : (
                                  <Copy className="w-4 h-4" />
                                )}
                              </button>
                              <label
                                className="min-w-[34px] min-h-[34px] p-1.5 rounded-full cursor-pointer transition-colors flex items-center justify-center text-theme-muted/55 hover:text-theme-accent hover:bg-theme-hover"
                                title={ex.audioUrl ? "Đổi file MP3" : "Tải lên file MP3"}
                              >
                                {uploadingExIdx === idx ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-theme-accent" />
                                ) : (
                                  <Upload className="w-3.5 h-3.5" />
                                )}
                                <input
                                  type="file"
                                  accept="audio/*"
                                  className="hidden"
                                  disabled={uploadingExIdx !== null}
                                  onChange={(e) => handleUploadViewingCardExampleAudio(e, idx)}
                                />
                              </label>
                            </div>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="py-2 flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="text-base sm:text-lg text-theme-primary font-serif leading-relaxed break-words">
                            <HighlightProvider>
                              {renderExampleHighlight(viewingCard.example!, viewingCard.kanji || viewingCard.reading, deck, viewingCard)}
                            </HighlightProvider>
                          </div>
                          {viewingCard.exampleTranslation && (
                            <div className="text-sm sm:text-[15px] text-theme-accent/90 break-words">
                              <HighlightProvider>
                                <HighlightVietnamese text={viewingCard.exampleTranslation} />
                              </HighlightProvider>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => playAudio(e, viewingCard.example!, viewingCard.audioUrl)}
                            className={`min-w-[34px] min-h-[34px] p-1.5 rounded-full transition-colors cursor-pointer flex items-center justify-center ${
                              viewingCard.audioUrl
                                ? 'text-theme-accent hover:bg-theme-accent/12'
                                : 'text-theme-muted/50 hover:text-theme-accent hover:bg-theme-hover'
                            }`}
                            title={viewingCard.audioUrl ? "Nghe MP3" : "Nghe giọng AI"}
                            aria-label="Nghe câu ví dụ"
                          >
                            <Volume2 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleCopySentence(e, viewingCard.example!, 'view-ex-single')}
                            className="min-w-[34px] min-h-[34px] p-1.5 rounded-full text-theme-muted/60 hover:text-theme-accent hover:bg-theme-hover transition-colors cursor-pointer flex items-center justify-center"
                            title="Sao chép câu"
                            aria-label="Sao chép câu"
                          >
                            {copiedSentenceKey === 'view-ex-single' ? (
                              <Check className="w-4 h-4 text-emerald-500" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>
                          <label
                            className="min-w-[34px] min-h-[34px] p-1.5 rounded-full cursor-pointer transition-colors flex items-center justify-center text-theme-muted/55 hover:text-theme-accent hover:bg-theme-hover"
                            title={viewingCard.audioUrl ? "Đổi MP3" : "Tải lên MP3"}
                          >
                            {uploadingExIdx === 9999 ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-theme-accent" />
                            ) : (
                              <Upload className="w-3.5 h-3.5" />
                            )}
                            <input
                              type="file"
                              accept="audio/*"
                              className="hidden"
                              disabled={uploadingExIdx !== null}
                              onChange={handleUploadViewingCardSingleExampleAudio}
                            />
                          </label>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Unified Edit Card Modal (Desktop & Mobile) */}
      {editingId && (
        <div
          id="edit-card-modal-overlay"
          onClick={cancelEdit}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-theme-panel border border-theme-subtle w-full sm:max-w-3xl h-[92dvh] sm:h-auto sm:max-h-[90dvh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Modal Sticky Header */}
            <div className="px-4 sm:px-6 py-3.5 pt-safe border-b border-theme-subtle bg-theme-panel flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0 flex items-center gap-2">
                <h3 className="text-base sm:text-lg font-bold text-theme-primary truncate">
                  <span className="sm:hidden">Sửa thẻ</span>
                  <span className="hidden sm:inline">Sửa thẻ từ vựng</span>
                </h3>
                {(editForm.kanji || editForm.reading) && (
                  <span className="text-sm sm:text-base font-serif font-bold text-theme-accent bg-theme-accent/10 border border-theme-accent/20 px-2 py-0.5 rounded-lg truncate max-w-[110px] sm:max-w-[220px]">
                    {editForm.kanji || editForm.reading}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  onClick={autoFillAI}
                  disabled={isGeneratingAI || !editForm.kanji?.trim()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[38px] min-w-[126px] sm:min-w-[146px] px-2.5 sm:px-3 py-1.5 bg-theme-accent text-theme-inverted font-bold text-xs rounded-xl hover:opacity-90 disabled:opacity-50 transition-opacity cursor-pointer shadow-xs whitespace-nowrap"
                  title="Tự động điền nghĩa, cách đọc, các thể và câu ví dụ bằng AI"
                >
                  {isGeneratingAI ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{isGeneratingAI ? 'Đang tạo AI...' : 'AI tự động điền'}</span>
                </button>
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="p-2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center text-theme-primary/55 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-colors cursor-pointer"
                  title="Đóng"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Segmented Tab Bar */}
            <div className="px-4 sm:px-6 py-2 bg-theme-base-alt/60 border-b border-theme-subtle flex items-center gap-1.5 shrink-0 overflow-x-auto">
              <button
                type="button"
                onClick={() => setEditTab('basic')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                  editTab === 'basic'
                    ? 'bg-theme-accent text-theme-inverted shadow-xs'
                    : 'text-theme-primary/70 hover:text-theme-primary hover:bg-theme-hover'
                }`}
              >
                Thông tin & Âm thanh
              </button>
              <button
                type="button"
                onClick={() => setEditTab('forms')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer inline-flex items-center gap-1.5 ${
                  editTab === 'forms'
                    ? 'bg-theme-accent text-theme-inverted shadow-xs'
                    : 'text-theme-primary/70 hover:text-theme-primary hover:bg-theme-hover'
                }`}
              >
                <span>Các thể / Chia thì</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                  editTab === 'forms' ? 'bg-black/20 text-theme-inverted' : 'bg-theme-base border border-theme-subtle text-theme-primary/70'
                }`}>
                  {editForm.forms?.length || 0}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setEditTab('examples')}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer inline-flex items-center gap-1.5 ${
                  editTab === 'examples'
                    ? 'bg-theme-accent text-theme-inverted shadow-xs'
                    : 'text-theme-primary/70 hover:text-theme-primary hover:bg-theme-hover'
                }`}
              >
                <span>Ví dụ</span>
                <span className={`px-1.5 py-0.5 rounded-md text-[10px] ${
                  editTab === 'examples' ? 'bg-black/20 text-theme-inverted' : 'bg-theme-base border border-theme-subtle text-theme-primary/70'
                }`}>
                  {editForm.examples && editForm.examples.length > 0 ? editForm.examples.length : (editForm.example ? 1 : 0)}
                </span>
              </button>
            </div>

            {/* Modal Scrollable Body (overflow-anchor:none prevents scroll jumps when items change) */}
            <div className="flex-1 overflow-y-auto [overflow-anchor:none] p-4 sm:p-6 space-y-4 custom-scrollbar">
              {editTab === 'basic' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                        Từ vựng (Kanji / Từ gốc) *
                      </label>
                      <input
                        value={editForm.kanji || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, kanji: e.target.value }))}
                        className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-lg font-serif text-theme-primary px-3.5 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent"
                        placeholder="Ví dụ: 教える"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                        Cách đọc (Hiragana)
                      </label>
                      <input
                        value={editForm.reading || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, reading: e.target.value }))}
                        className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-sm text-theme-primary px-3.5 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent"
                        placeholder="Ví dụ: おしえる"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                        Romaji
                      </label>
                      <input
                        value={editForm.romaji || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, romaji: e.target.value }))}
                        className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-sm text-theme-primary px-3.5 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent"
                        placeholder="oshieru"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                        Hán Việt
                      </label>
                      <input
                        value={editForm.sinoVietnamese || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, sinoVietnamese: e.target.value }))}
                        className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-sm text-theme-accent uppercase px-3.5 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent"
                        placeholder="GIÁO"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                        Loại từ
                      </label>
                      <select
                        value={editForm.wordType || ''}
                        onChange={e => {
                          const newWordType = e.target.value;
                          setEditForm(prev => {
                            let newForms = prev.forms || [];
                            if (newWordType.includes('Động từ') && newForms.length === 0) {
                              newForms = [
                                { id: crypto.randomUUID(), name: 'Thể từ điển (thể る)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể lịch sự (thể ます)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể て', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể quá khứ (thể た)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể phủ định (thể ない)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể quá khứ phủ định (thể なかった)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể khả năng', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể khả năng (phủ định)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể khả năng (quá khứ phủ định)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể điều kiện (thể ば/たら)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể ý chí (thể よう)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể mệnh lệnh', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể cấm chỉ (thể な)', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể sai khiến', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể bị động', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể bị động sai khiến', value: '', reading: '', romaji: '', meaning: '' },
                                { id: crypto.randomUUID(), name: 'Thể muốn (thể たい)', value: '', reading: '', romaji: '', meaning: '' }
                              ];
                            } else if (newWordType === 'Danh từ' && newForms.length === 0) {
                              const rootK = prev.kanji?.trim() || '';
                              const rootR = prev.reading?.trim() || '';
                              const rootRom = prev.romaji?.trim() || '';
                              const rootM = prev.meaning?.trim() || '';
                              newForms = [
                                { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `là ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `là ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không phải là ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không phải là ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã là ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã là ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không phải là ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không phải là ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `là ${rootM} và...` : '' }
                              ];
                            } else if (newWordType === 'Tính từ na' && newForms.length === 0) {
                              const rootK = prev.kanji?.trim() || '';
                              const rootR = prev.reading?.trim() || '';
                              const rootRom = prev.romaji?.trim() || '';
                              const rootM = prev.meaning?.trim() || '';
                              newForms = [
                                { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `(thể ngắn) ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `(thể lịch sự) ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Bổ nghĩa danh từ (thể な)', value: rootK ? `${rootK}な` : '', reading: rootR ? `${rootR}な` : '', romaji: rootRom ? `${rootRom} na` : '', meaning: rootM ? `(bổ nghĩa) ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không ${rootM}` : '' },
                                { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không ${rootM} (lịch sự)` : '' },
                                { id: crypto.randomUUID(), name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `${rootM} và...` : '' }
                              ];
                            }
                            return { ...prev, wordType: newWordType, forms: newForms };
                          });
                        }}
                        className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-sm text-theme-primary px-3 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent cursor-pointer"
                      >
                        <option value="">Chọn loại từ</option>
                        <option value="Động từ nhóm I (Tha động từ)">Động từ nhóm I (Tha động từ)</option>
                        <option value="Động từ nhóm I (Tự động từ)">Động từ nhóm I (Tự động từ)</option>
                        <option value="Động từ nhóm I">Động từ nhóm I</option>
                        <option value="Động từ nhóm II (Tha động từ)">Động từ nhóm II (Tha động từ)</option>
                        <option value="Động từ nhóm II (Tự động từ)">Động từ nhóm II (Tự động từ)</option>
                        <option value="Động từ nhóm II">Động từ nhóm II</option>
                        <option value="Động từ nhóm III (Tha động từ)">Động từ nhóm III (Tha động từ)</option>
                        <option value="Động từ nhóm III (Tự động từ)">Động từ nhóm III (Tự động từ)</option>
                        <option value="Động từ nhóm III">Động từ nhóm III</option>
                        <option value="Danh từ">Danh từ</option>
                        <option value="Tính từ i">Tính từ i</option>
                        <option value="Tính từ na">Tính từ na</option>
                        <option value="Trạng từ">Trạng từ</option>
                        <option value="Ngữ pháp">Ngữ pháp</option>
                        <option value="Khác">Khác</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                      Ý nghĩa (Tiếng Việt) *
                    </label>
                    <input
                      value={editForm.meaning || ''}
                      onChange={e => setEditForm(prev => ({ ...prev, meaning: e.target.value }))}
                      className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-sm text-theme-primary px-3.5 py-2.5 min-h-[44px] focus:outline-none focus:border-theme-accent"
                      placeholder="Ví dụ: Dạy, chỉ bảo"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-primary/65 mb-1.5">
                      Giải thích Hán tự
                    </label>
                    <textarea
                      value={editForm.kanjiExplanation || ''}
                      onChange={e => setEditForm(prev => ({ ...prev, kanjiExplanation: e.target.value }))}
                      className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-xs sm:text-sm text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent leading-relaxed"
                      placeholder="Phân tích bộ thủ, âm Hán Việt, mẹo ghi nhớ..."
                      rows={3}
                    />
                  </div>

                  <div className="bg-theme-base-alt/60 border border-theme-subtle rounded-xl p-3.5">
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-theme-accent mb-2">
                      Âm thanh phát âm từ chính
                    </label>
                    <AudioUpload
                      audioUrl={editForm.audioUrl}
                      onAudioChange={(url) => setEditForm(prev => ({ ...prev, audioUrl: url, hasAudio: !!url }))}
                    />
                  </div>
                </div>
              )}

              {editTab === 'forms' && (() => {
                const isVerbs = editForm.wordType?.includes('Động từ');
                const formsLabel = isVerbs ? 'Các thể động từ' : 'Các thể / Chia thì';
                const formsNamePlaceholder = isVerbs ? 'Tên thể (vd: Thể て)' : 'Tên thì (vd: Quá khứ)';
                const formsValuePlaceholder = isVerbs ? 'Sau khi chia (vd: 教えて)' : 'Sau khi chia (vd: だった)';

                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-theme-subtle">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-bold uppercase tracking-wider text-theme-accent">{formsLabel}</span>
                        {isVerbs && (
                          <button
                            type="button"
                            onClick={fetchOjadData}
                            disabled={isFetchingOjad}
                            className="inline-flex items-center justify-center gap-1.5 min-w-[122px] min-h-[34px] text-xs font-semibold bg-[#1a5f7a] text-white px-3 py-1 rounded-lg hover:bg-[#227b9e] transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
                          >
                            {isFetchingOjad && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                            <span>{isFetchingOjad ? 'Đang lấy...' : 'Lấy từ OJAD'}</span>
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditForm(prev => ({
                            ...prev,
                            forms: [...(prev.forms || []), { id: crypto.randomUUID(), name: '', value: '', reading: '', romaji: '', meaning: '' }]
                          }));
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg bg-theme-accent/10 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted transition-colors text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Thêm thể</span>
                      </button>
                    </div>

                    {(!editForm.forms || editForm.forms.length === 0) ? (
                      <div className="py-10 text-center bg-theme-base-alt/50 border border-dashed border-theme-subtle rounded-xl px-4">
                        <p className="text-sm text-theme-primary/70 mb-3">
                          Chưa có thể chia nào. Bấm <strong>"AI tự động điền"</strong> ở góc trên hoặc bấm <strong>"+ Thêm thể"</strong> để tự nhập.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {editForm.forms.map((f, index) => (
                          <div key={f.id || index} className="relative p-3.5 border border-theme-subtle bg-theme-base-alt/60 rounded-xl space-y-2.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditForm(prev => {
                                  const newForms = [...(prev.forms || [])];
                                  newForms.splice(index, 1);
                                  return { ...prev, forms: newForms };
                                });
                              }}
                              className="absolute top-2.5 right-2.5 p-1.5 text-theme-primary/45 hover:text-red-500 hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer"
                              title="Xóa thể này"
                            >
                              <X className="w-4 h-4" />
                            </button>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pr-8">
                              <input
                                value={f.name || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditForm(prev => {
                                    const newForms = [...(prev.forms || [])];
                                    newForms[index] = { ...newForms[index], name: val };
                                    return { ...prev, forms: newForms };
                                  });
                                }}
                                className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                                placeholder={formsNamePlaceholder}
                              />
                              <input
                                value={f.value || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditForm(prev => {
                                    const newForms = [...(prev.forms || [])];
                                    newForms[index] = { ...newForms[index], value: val };
                                    return { ...prev, forms: newForms };
                                  });
                                }}
                                className="w-full bg-theme-base border border-theme-subtle rounded-lg text-sm font-serif text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                                placeholder={formsValuePlaceholder}
                              />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <input
                                value={f.reading || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditForm(prev => {
                                    const newForms = [...(prev.forms || [])];
                                    newForms[index] = { ...newForms[index], reading: val };
                                    return { ...prev, forms: newForms };
                                  });
                                }}
                                className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent italic"
                                placeholder="Hiragana"
                              />
                              <input
                                value={f.romaji || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditForm(prev => {
                                    const newForms = [...(prev.forms || [])];
                                    newForms[index] = { ...newForms[index], romaji: val };
                                    return { ...prev, forms: newForms };
                                  });
                                }}
                                className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent italic"
                                placeholder="Romaji"
                              />
                              <input
                                value={f.meaning || ''}
                                onChange={e => {
                                  const val = e.target.value;
                                  setEditForm(prev => {
                                    const newForms = [...(prev.forms || [])];
                                    newForms[index] = { ...newForms[index], meaning: val };
                                    return { ...prev, forms: newForms };
                                  });
                                }}
                                className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                                placeholder="Nghĩa (Tiếng Việt)"
                              />
                            </div>

                            <AudioUpload
                              audioUrl={f.audioUrl}
                              onAudioChange={(url) => {
                                setEditForm(prev => {
                                  const newForms = [...(prev.forms || [])];
                                  newForms[index] = { ...newForms[index], audioUrl: url, hasAudio: !!url };
                                  return { ...prev, forms: newForms };
                                });
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {editTab === 'examples' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-theme-subtle">
                    <span className="text-xs font-bold uppercase tracking-wider text-theme-accent">Các câu ví dụ</span>
                    <button
                      type="button"
                      onClick={() => {
                        setEditForm(prev => ({
                          ...prev,
                          examples: [{ id: crypto.randomUUID(), sentence: '', reading: '', romaji: '', translation: '' }, ...(prev.examples || [])]
                        }));
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[34px] px-3 py-1 rounded-lg bg-theme-accent/10 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted transition-colors text-xs font-bold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Thêm ví dụ</span>
                    </button>
                  </div>

                  {(!editForm.examples || editForm.examples.length === 0) ? (
                    <div className="space-y-2.5 p-3.5 border border-theme-subtle bg-theme-base-alt/60 rounded-xl">
                      <p className="text-[11px] text-theme-primary/60">
                        Chưa có danh sách ví dụ mở rộng (đang hiển thị ô ví dụ cũ nếu có, hoặc bấm <strong>"+ Thêm ví dụ"</strong>).
                      </p>
                      <input
                        value={editForm.example || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, example: e.target.value }))}
                        className="w-full bg-theme-base border border-theme-subtle rounded-lg text-sm text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                        placeholder="Ví dụ (Tiếng Nhật)"
                      />
                      <input
                        value={editForm.exampleTranslation || ''}
                        onChange={e => setEditForm(prev => ({ ...prev, exampleTranslation: e.target.value }))}
                        className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                        placeholder="Dịch nghĩa (Tiếng Việt)"
                      />
                      <AudioUpload
                        audioUrl={editForm.audioUrl}
                        onAudioChange={(url) => setEditForm(prev => ({ ...prev, audioUrl: url, hasAudio: !!url }))}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {editForm.examples.map((ex, index) => (
                        <div key={ex.id || index} className="relative p-3.5 border border-theme-subtle bg-theme-base-alt/60 rounded-xl space-y-2.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditForm(prev => {
                                const newExamples = [...(prev.examples || [])];
                                newExamples.splice(index, 1);
                                return { ...prev, examples: newExamples };
                              });
                            }}
                            className="absolute top-2.5 right-2.5 p-1.5 text-theme-primary/45 hover:text-red-500 hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer"
                            title="Xóa ví dụ này"
                          >
                            <X className="w-4 h-4" />
                          </button>

                          <div className="pr-8">
                            <input
                              value={ex.sentence || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setEditForm(prev => {
                                  const newExamples = [...(prev.examples || [])];
                                  newExamples[index] = { ...newExamples[index], sentence: val };
                                  return { ...prev, examples: newExamples };
                                });
                              }}
                              className="w-full bg-theme-base border border-theme-subtle rounded-lg text-sm font-serif text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                              placeholder="Câu ví dụ (Tiếng Nhật)"
                            />
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <input
                              value={ex.reading || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setEditForm(prev => {
                                  const newExamples = [...(prev.examples || [])];
                                  newExamples[index] = { ...newExamples[index], reading: val };
                                  return { ...prev, examples: newExamples };
                                });
                              }}
                              className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent italic"
                              placeholder="Hiragana"
                            />
                            <input
                              value={ex.romaji || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setEditForm(prev => {
                                  const newExamples = [...(prev.examples || [])];
                                  newExamples[index] = { ...newExamples[index], romaji: val };
                                  return { ...prev, examples: newExamples };
                                });
                              }}
                              className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent italic"
                              placeholder="Romaji"
                            />
                          </div>

                          <input
                            value={ex.translation || ''}
                            onChange={e => {
                              const val = e.target.value;
                              setEditForm(prev => {
                                const newExamples = [...(prev.examples || [])];
                                newExamples[index] = { ...newExamples[index], translation: val };
                                return { ...prev, examples: newExamples };
                              });
                            }}
                            className="w-full bg-theme-base border border-theme-subtle rounded-lg text-xs sm:text-sm text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                            placeholder="Dịch nghĩa (Tiếng Việt)"
                          />

                          <AudioUpload
                            audioUrl={ex.audioUrl}
                            onAudioChange={(url) => {
                              setEditForm(prev => {
                                const newExamples = [...(prev.examples || [])];
                                newExamples[index] = { ...newExamples[index], audioUrl: url, hasAudio: !!url };
                                return { ...prev, examples: newExamples };
                              });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Modal Sticky Footer */}
            <div className="px-4 sm:px-6 py-3 pb-safe border-t border-theme-subtle bg-theme-panel flex items-center justify-between gap-2.5 shrink-0">
              <div>
                {onUpdate && (missingDataCards.length > 0 || neverAiFilledCards.length > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      cancelEdit();
                      openBatchModal();
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl bg-theme-accent/10 border border-theme-accent/25 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                    title="Chạy AI tự động điền hàng loạt cho các từ chưa có dữ liệu"
                  >
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                    <span className="hidden sm:inline">Điền hàng loạt ({missingDataCards.length > 0 ? missingDataCards.length : neverAiFilledCards.length})</span>
                    <span className="sm:hidden">Hàng loạt ({missingDataCards.length > 0 ? missingDataCards.length : neverAiFilledCards.length})</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={cancelEdit}
                  className="min-h-[44px] px-5 py-2 border border-theme-subtle text-theme-primary hover:bg-theme-hover rounded-xl text-sm font-medium transition-colors cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={saveEdit}
                  disabled={!editForm.kanji?.trim() || !editForm.meaning?.trim()}
                  className="min-h-[44px] px-6 py-2 bg-theme-accent text-theme-inverted hover:opacity-90 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-opacity cursor-pointer shadow-sm"
                >
                  <Check className="w-4 h-4" />
                  <span>Lưu thay đổi</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Batch AI Auto-Fill Modal */}
      {showBatchModal && (
        <div
          id="batch-autofill-modal-overlay"
          onClick={() => {
            if (!isBatchRunning) setShowBatchModal(false);
          }}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-theme-panel border border-theme-subtle w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="px-5 py-4 pt-safe border-b border-theme-subtle flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-theme-accent/15 border border-theme-accent/25 flex items-center justify-center text-theme-accent shrink-0">
                  <Sparkles className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base font-bold text-theme-primary truncate">Hoàn thiện kho từ vựng</h3>
                  <p className="text-xs text-theme-muted truncate tabular-nums">
                    {batchProgress.activeModel || 'gemini-4-hydrogen'} · 4 từ/lượt · Đủ {Math.max(0, deck.length - missingDataCards.length)} / {deck.length} từ
                  </p>
                </div>
              </div>
              {!isBatchRunning && (
                <button
                  type="button"
                  onClick={() => setShowBatchModal(false)}
                  className="p-2 text-theme-primary/55 hover:text-red-500 hover:bg-red-500/10 rounded-xl transition-colors cursor-pointer shrink-0"
                  title="Đóng"
                >
                  <X className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Body */}
            <div className="p-5 space-y-4">
              {!isBatchRunning && !batchProgress.finished ? (
                <>
                  {/* Quick local zero-API fix + missing breakdown */}
                  {missingDataCards.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-theme-base-alt/70 border border-theme-subtle flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-theme-muted tabular-nums">
                        {missingBreakdown.reading > 0 && <span>Cách đọc: <strong className="text-theme-primary">{missingBreakdown.reading}</strong></span>}
                        {missingBreakdown.romaji > 0 && <span>Romaji: <strong className="text-theme-primary">{missingBreakdown.romaji}</strong></span>}
                        {missingBreakdown.meaning > 0 && <span>Nghĩa: <strong className="text-theme-primary">{missingBreakdown.meaning}</strong></span>}
                        {missingBreakdown.wordType > 0 && <span>Loại từ: <strong className="text-theme-primary">{missingBreakdown.wordType}</strong></span>}
                        {missingBreakdown.sino > 0 && <span>Hán Việt: <strong className="text-theme-primary">{missingBreakdown.sino}</strong></span>}
                        {missingBreakdown.explanation > 0 && <span>Giải thích Kanji: <strong className="text-theme-primary">{missingBreakdown.explanation}</strong></span>}
                        {missingBreakdown.forms > 0 && <span>Thể chia: <strong className="text-theme-primary">{missingBreakdown.forms}</strong></span>}
                        {missingBreakdown.examples > 0 && <span>Ví dụ: <strong className="text-theme-primary">{missingBreakdown.examples}</strong></span>}
                      </div>
                      <button
                        type="button"
                        onClick={runQuickLocalFix}
                        className="self-start text-xs font-semibold text-theme-accent hover:underline cursor-pointer"
                      >
                        Điền nhanh cục bộ trước (cách đọc kana, romaji, thể chia — 0 lượt AI) →
                      </button>
                    </div>
                  )}

                  <div className="space-y-2">
                    <label
                      onClick={() => setBatchScope('missing')}
                      className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${
                        batchScope === 'missing'
                          ? 'bg-theme-accent/10 border-theme-accent/50 shadow-xs'
                          : 'bg-theme-base-alt/60 border-theme-subtle hover:border-theme-accent/30'
                      }`}
                    >
                      <input
                        type="radio"
                        name="batchScope"
                        checked={batchScope === 'missing'}
                        onChange={() => setBatchScope('missing')}
                        className="mt-1 accent-theme-accent cursor-pointer"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-theme-primary">Mọi từ thực sự còn thiếu dữ liệu</span>
                          <span className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-md bg-theme-accent/15 text-theme-accent shrink-0">
                            {missingDataCards.length} từ
                          </span>
                        </div>
                        <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                          Bao gồm cả từ từng chạy AI nhưng vẫn thiếu nghĩa, cách đọc, Hán Việt, giải thích Kanji, thể chia hoặc ví dụ.
                        </p>
                      </div>
                    </label>

                    <label
                      onClick={() => setBatchScope('few_examples')}
                      className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${
                        batchScope === 'few_examples'
                          ? 'bg-theme-accent/10 border-theme-accent/50 shadow-xs'
                          : 'bg-theme-base-alt/60 border-theme-subtle hover:border-theme-accent/30'
                      }`}
                    >
                      <input
                        type="radio"
                        name="batchScope"
                        checked={batchScope === 'few_examples'}
                        onChange={() => setBatchScope('few_examples')}
                        className="mt-1 accent-theme-accent cursor-pointer"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-theme-primary">Từ có ít hơn 3 câu ví dụ</span>
                          <span className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-md bg-theme-base border border-theme-subtle text-theme-primary/80 shrink-0">
                            {fewExamplesCards.length} từ
                          </span>
                        </div>
                        <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                          Bổ sung thêm câu ví dụ tự nhiên kèm Furigana &amp; dịch nghĩa (giữ nguyên mọi ví dụ &amp; MP3 cũ).
                        </p>
                      </div>
                    </label>

                    <label
                      onClick={() => setBatchScope('never_ai')}
                      className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${
                        batchScope === 'never_ai'
                          ? 'bg-theme-accent/10 border-theme-accent/50 shadow-xs'
                          : 'bg-theme-base-alt/60 border-theme-subtle hover:border-theme-accent/30'
                      }`}
                    >
                      <input
                        type="radio"
                        name="batchScope"
                        checked={batchScope === 'never_ai'}
                        onChange={() => setBatchScope('never_ai')}
                        className="mt-1 accent-theme-accent cursor-pointer"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-theme-primary">Từ chưa từng chạy AI</span>
                          <span className="text-xs font-bold tabular-nums px-2 py-0.5 rounded-md bg-theme-base border border-theme-subtle text-theme-primary/80 shrink-0">
                            {neverAiFilledCards.length} từ
                          </span>
                        </div>
                        <p className="text-xs text-theme-muted mt-1 leading-relaxed">
                          Chạy bổ sung cho các từ chưa được đánh dấu hoàn tất bởi AI.
                        </p>
                      </div>
                    </label>
                  </div>

                  {/* Batch limit selector */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-theme-primary/80">Số từ mỗi lần chạy</span>
                      <span className="text-theme-muted">Gom 4 từ / lượt · Tự retry từng từ nếu lỗi</span>
                    </div>
                    <div className="grid grid-cols-4 gap-2">
                      {([10, 20, 50, 'all'] as const).map((limitOption) => (
                        <button
                          key={String(limitOption)}
                          type="button"
                          onClick={() => setBatchLimit(limitOption)}
                          className={`min-h-[38px] px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer ${
                            batchLimit === limitOption
                              ? 'bg-theme-accent text-theme-inverted border-theme-accent shadow-xs'
                              : 'bg-theme-base-alt/60 border-theme-subtle text-theme-primary/75 hover:border-theme-accent/40'
                          }`}
                        >
                          {limitOption === 'all' ? 'Tất cả' : `${limitOption} từ`}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <div className="space-y-4 py-1">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                    <span className="text-theme-primary/80 flex items-center gap-2 min-w-0">
                      {isBatchRunning ? (
                        batchProgress.waitingSeconds ? (
                          <>
                            <Clock className="w-4 h-4 text-amber-500 shrink-0 animate-pulse" />
                            <span className="text-amber-600 dark:text-amber-300 truncate">
                              Chạm giới hạn phút — tự chạy tiếp sau <strong>{batchProgress.waitingSeconds}s</strong>
                            </span>
                          </>
                        ) : (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin text-theme-accent shrink-0" />
                            <span className="truncate">
                              {isStoppingBatch ? 'Đang dừng sau lượt hiện tại...' : 'Đang xử lý: '}
                              {!isStoppingBatch && <strong className="text-theme-accent font-serif text-sm">{batchProgress.currentWord}</strong>}
                            </span>
                          </>
                        )
                      ) : batchProgress.stoppedByQuota ? (
                        <>
                          <Clock className="w-4 h-4 text-amber-500 shrink-0" />
                          <span className="text-amber-700 dark:text-amber-300">Đã tạm dừng do hết hạn mức ngày</span>
                        </>
                      ) : (
                        <>
                          {!batchProgress.stoppedByQuota && !batchProgress.errorMessage && batchProgress.succeeded > 0 && (
                            <CelebrationBurst active={true} showStamp={false} />
                          )}
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                          <span>Đã hoàn tất quá trình xử lý</span>
                        </>
                      )}
                    </span>
                    <span className="text-theme-accent font-bold tabular-nums shrink-0">
                      {batchProgress.current} / {batchProgress.total}
                    </span>
                  </div>

                  <div className="w-full h-2.5 bg-theme-base-alt border border-theme-subtle rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 ${batchProgress.stoppedByQuota || batchProgress.waitingSeconds ? 'bg-amber-500' : 'bg-theme-accent'}`}
                      style={{
                        width: `${batchProgress.total > 0 ? Math.min(100, Math.round((batchProgress.current / batchProgress.total) * 100)) : 0}%`
                      }}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-center">
                    <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
                      <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{batchProgress.succeeded}</div>
                      <div className="text-[11px] text-theme-primary/70 font-medium">Đã lưu thành công</div>
                    </div>
                    <div className="p-3 rounded-xl bg-theme-base-alt border border-theme-subtle">
                      <div className="text-lg font-bold text-theme-primary tabular-nums">
                        {getActiveBatchEligible().length}
                      </div>
                      <div className="text-[11px] text-theme-muted font-medium">
                        Còn lại cho lần sau{batchProgress.failed > 0 ? ` (${batchProgress.failed} lỗi)` : ''}
                      </div>
                    </div>
                  </div>
                  {batchProgress.errorMessage && (
                    <div
                      className={`p-3 rounded-xl border text-xs leading-relaxed space-y-1.5 ${
                        batchProgress.stoppedByQuota
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-200'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-300'
                      }`}
                    >
                      <p>{batchProgress.errorMessage}</p>
                      {batchProgress.stoppedByQuota && (
                        <p className="opacity-85">
                          Mẹo tăng hạn mức: Nếu dùng khóa miễn phí, hạn mức ngày bị giới hạn theo dự án Google AI Studio. Bạn có thể chuyển sang API Key có bật thanh toán (Pay-as-you-go) trong <strong>Settings &gt; Secrets</strong> để xử lý hàng trăm từ mỗi ngày.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-5 py-3.5 pb-safe border-t border-theme-subtle bg-theme-base-alt/40 flex items-center justify-end gap-2.5">
              {isBatchRunning ? (
                <button
                  type="button"
                  disabled={isStoppingBatch}
                  onClick={() => {
                    stopBatchRef.current = true;
                    setIsStoppingBatch(true);
                  }}
                  className="min-h-[44px] px-5 py-2 bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30 hover:bg-rose-600 hover:text-white rounded-xl text-sm font-bold transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {isStoppingBatch ? 'Đang dừng...' : 'Dừng lại'}
                </button>
              ) : batchProgress.finished ? (
                <button
                  type="button"
                  onClick={() => setShowBatchModal(false)}
                  className="min-h-[44px] px-6 py-2 bg-theme-accent text-theme-inverted hover:opacity-90 rounded-xl text-sm font-bold transition-opacity cursor-pointer"
                >
                  Đóng
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setShowBatchModal(false)}
                    className="min-h-[44px] px-5 py-2 border border-theme-subtle text-theme-primary hover:bg-theme-hover rounded-xl text-sm font-medium transition-colors cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    onClick={runBatchAutoFillAI}
                    disabled={getActiveBatchEligible().length === 0}
                    className="min-h-[44px] px-5 py-2 bg-theme-accent text-theme-inverted hover:opacity-90 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 disabled:opacity-50 transition-opacity cursor-pointer shadow-sm"
                  >
                    <Sparkles className="w-4 h-4 shrink-0" />
                    <span>
                      {(() => {
                        const eligible = getActiveBatchEligible().length;
                        const planned = batchLimit === 'all' ? eligible : Math.min(eligible, batchLimit);
                        return `Bắt đầu (${planned} từ)`;
                      })()}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
