import { playTTS , playAudioUrl, getApiEndpoint } from '../utils/playTTS';
import { safeFetchJson } from './safeFetch';
import { ensureCompleteForms } from './verbConjugation';
import { notify } from './feedback';
import React, { Fragment, useState, useRef, useEffect, useContext } from 'react';
import { createPortal } from 'react-dom';
export const HighlightContext = React.createContext<{
  hoveredCard: { card: KanjiCard, index: number, matchedForm?: { id: string, name: string, value: string, reading?: string, romaji?: string, meaning?: string } } | null;
  setHoveredCard: (info: { card: KanjiCard, index: number, matchedForm?: { id: string, name: string, value: string, reading?: string, romaji?: string, meaning?: string } } | null, force?: boolean) => void;
  isLocked: boolean;
  setLocked: (locked: boolean) => void;
  onEditCard?: (card: KanjiCard) => void;
}>({
  hoveredCard: null,
  setHoveredCard: () => {},
  isLocked: false,
  setLocked: () => {},
});

export const HighlightProvider: React.FC<{ children: React.ReactNode, onEditCard?: (card: KanjiCard) => void }> = ({ children, onEditCard }) => {
  const [hoveredCard, setHoveredCardState] = useState<{ card: KanjiCard, index: number, matchedForm?: { id: string, name: string, value: string, reading?: string, romaji?: string, meaning?: string } } | null>(null);
  const [isLocked, setLocked] = useState(false);
  
  const setHoveredCard = (info: any, force = false) => {
    if (isLocked && !force) return;
    setHoveredCardState(info);
  };
  
  return (
    <HighlightContext.Provider value={{ hoveredCard, setHoveredCard, isLocked, setLocked, onEditCard }}>
      {children}
    </HighlightContext.Provider>
  );
};

export const RelatedHighlight: React.FC<{ text: string, type: 'hiragana' | 'romaji' }> = ({ text, type }) => {
  const { hoveredCard } = React.useContext(HighlightContext);
  if (!hoveredCard || !text) {
      const clean = text.replace(/\*/g, '');
      return <Fragment>{clean}</Fragment>;
  }

  let cleanText = text;
  let manualMatch = { index: -1, length: 0, str: '' };
  const firstStar = text.indexOf('*');
  if (firstStar !== -1) {
      const secondStar = text.indexOf('*', firstStar + 1);
      if (secondStar !== -1) {
          const matchedPhrase = text.substring(firstStar + 1, secondStar);
          cleanText = text.substring(0, firstStar) + matchedPhrase + text.substring(secondStar + 1);
          manualMatch = { index: firstStar, length: matchedPhrase.length, str: matchedPhrase };
      }
  }

  let target = '';
  let index = 0;
  
  if (type === 'hiragana') {
    target = (hoveredCard.matchedForm && hoveredCard.matchedForm.reading) ? hoveredCard.matchedForm.reading : hoveredCard.card.reading;
    index = hoveredCard.index || 0;
  } else {
    target = (hoveredCard.matchedForm && hoveredCard.matchedForm.romaji) ? hoveredCard.matchedForm.romaji : hoveredCard.card.romaji;
    index = hoveredCard.index || 0;
  }

  if (!target) {
    return <Fragment>{cleanText}</Fragment>;
  }
  
  target = String(target || "").trim();
  let matchStr = target;
  let lowerText = cleanText.toLowerCase();
  
  if (!lowerText.includes(matchStr.toLowerCase())) {
    // Try prefix matching for conjugated verbs/adjectives
    let found = false;
    const minPrefixLength = type === 'hiragana' ? 2 : 3;
    for (let i = matchStr.length - 1; i >= Math.max(minPrefixLength, Math.floor(matchStr.length / 2)); i--) {
      const prefix = matchStr.substring(0, i);
      if (lowerText.includes(prefix.toLowerCase())) {
        if (type === 'hiragana') {
            const regex = new RegExp(`(${prefix}[ぁ-ん]*)`, 'i');
            const match = cleanText.match(regex);
            if (match) {
                matchStr = match[1];
                found = true;
                break;
            }
        } else if (type === 'romaji') {
            const regex = new RegExp(`(?:^|[^a-z])(${prefix}[a-z]*)`, 'i');
            const match = cleanText.match(regex);
            if (match) {
                matchStr = match[1];
                found = true;
                break;
            }
        }
        matchStr = prefix;
        found = true;
        break;
      }
    }
    if (!found && manualMatch.index === -1) {
      return <Fragment>{cleanText}</Fragment>;
    }
  }

  if (manualMatch.index !== -1) {
      const before = cleanText.substring(0, manualMatch.index);
      const match = manualMatch.str;
      const after = cleanText.substring(manualMatch.index + manualMatch.length);
      return (
        <Fragment>
          {before}
          <span className="rounded transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-200 bg-theme-accent text-theme-inverted font-semibold shadow-sm relative">
            {match}
          </span>
          {after}
        </Fragment>
      );
  }

  // To prevent regex errors with special characters
  const safeMatchStr = matchStr.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${safeMatchStr})`, 'gi');
  const parts = cleanText.split(regex);
  let matchCount = 0;

  return (
    <Fragment>
      {parts.map((part, i) => {
        if (part.toLowerCase() === matchStr.toLowerCase()) {
          const isCurrentMatch = matchCount === index;
          matchCount++;
          return <span key={i} className={`rounded transition-colors duration-200 ${isCurrentMatch ? 'bg-theme-accent text-theme-inverted font-semibold shadow-sm relative z-10' : 'bg-theme-accent/20 text-theme-accent'}`}>{part}</span>;
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </Fragment>
  );
};

import { KanjiCard } from '../types';
import { Volume2, Edit2, Eye, X, BookOpen, Sparkles, Lightbulb, Copy, Check, CheckCircle, Upload, Loader2, Flame, Save, Plus, Trash2, Layers } from 'lucide-react';
import Markdown from 'react-markdown';
import {
  cleanMarkdownForDisplay,
  isDictionaryForm,
  getEffectiveCardAudioUrl,
  getEffectiveFormAudioUrl,
  syncDictionaryAudioOnCardUpload,
  syncDictionaryAudioOnFormUpload
} from './stringUtils';
import { doc, setDoc } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, auth, storage, removeUndefined } from '../lib/firebase';


interface VocabularyDetailWindowProps {
  card: KanjiCard;
  text: string;
  matchedForm?: any;
  isOpen: boolean;
  onClose: () => void;
  onEditCard?: (card: KanjiCard) => void;
}

const VocabularyDetailWindow: React.FC<VocabularyDetailWindowProps> = ({
  card,
  text,
  matchedForm,
  isOpen,
  onClose,
  onEditCard,
}) => {
  const [currentCard, setCurrentCard] = useState<KanjiCard>(card);
  const [currentMatchedForm, setCurrentMatchedForm] = useState<any>(matchedForm);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedSentenceKey, setCopiedSentenceKey] = useState<string | null>(null);
  const [uploadingMainAudio, setUploadingMainAudio] = useState(false);
  const [uploadingFormKey, setUploadingFormKey] = useState<string | null>(null);
  const [uploadingExIdx, setUploadingExIdx] = useState<number | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState<Partial<KanjiCard>>({
    ...card,
    forms: card.forms ? JSON.parse(JSON.stringify(card.forms)) : [],
    examples: card.examples ? JSON.parse(JSON.stringify(card.examples)) : []
  });
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);

  useEffect(() => {
    setCurrentCard(card);
    setCurrentMatchedForm(matchedForm);
    setEditForm({
      ...card,
      forms: card.forms ? JSON.parse(JSON.stringify(card.forms)) : [],
      examples: card.examples ? JSON.parse(JSON.stringify(card.examples)) : []
    });
    setIsEditing(false);
  }, [card, matchedForm]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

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

  const persistCardUpdate = async (updated: KanjiCard) => {
    setCurrentCard(updated);
    if (updated.id) {
      try {
        const cardRef = doc(db, 'global_kanjiDeck', updated.id);
        await setDoc(cardRef, removeUndefined(updated), { merge: true });
      } catch (e) {
        console.warn('Could not save to global_kanjiDeck, trying global_intensiveVocab:', e);
        try {
          const intRef = doc(db, 'global_intensiveVocab', updated.id);
          await setDoc(intRef, removeUndefined(updated), { merge: true });
        } catch (e2) {
          console.error('Error persisting card update:', e2);
        }
      }
    }
    if (onEditCard) {
      onEditCard(updated);
    }
  };

  const showToast = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 3000);
  };

  const handleUploadCardMainAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploadingMainAudio(true);
      const url = await uploadAudioFile(file);
      // Synchronize MP3 between main vocabulary word and any Dictionary forms (thể từ điển / thể ngắn)
      const updated = syncDictionaryAudioOnCardUpload(currentCard, url);
      
      let updatedMatched = currentMatchedForm;
      if (updatedMatched && isDictionaryForm(updatedMatched.name, updatedMatched.value, currentCard.kanji, currentCard.reading)) {
        updatedMatched = { ...updatedMatched, audioUrl: url, hasAudio: true };
        setCurrentMatchedForm(updatedMatched);
      }

      await persistCardUpdate(updated);
      showToast('Đã tải lên MP3 thành công cho từ vựng lớn & đồng bộ Thể từ điển (ngắn)!');
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file âm thanh');
    } finally {
      setUploadingMainAudio(false);
      e.target.value = '';
    }
  };

  const handleUploadFormAudio = async (formIndexOrName: number | string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploadingFormKey(String(formIndexOrName));
      const url = await uploadAudioFile(file);
      
      // If uploading for a Dictionary form, automatically share & synchronize with main card word
      const { updatedCard, isDictionary } = syncDictionaryAudioOnFormUpload(currentCard, formIndexOrName, url);
      
      let updatedMatched = currentMatchedForm;
      if (updatedMatched) {
        if (typeof formIndexOrName === 'number' && updatedCard.forms?.[formIndexOrName]) {
          if (updatedMatched.id === updatedCard.forms[formIndexOrName].id || updatedMatched.name === updatedCard.forms[formIndexOrName].name || (isDictionary && isDictionaryForm(updatedMatched.name, updatedMatched.value, currentCard.kanji, currentCard.reading))) {
            updatedMatched = { ...updatedMatched, audioUrl: url, hasAudio: true };
          }
        } else if (typeof formIndexOrName === 'string') {
          if (updatedMatched.name === formIndexOrName || updatedMatched.id === formIndexOrName || (isDictionary && isDictionaryForm(updatedMatched.name, updatedMatched.value, currentCard.kanji, currentCard.reading))) {
            updatedMatched = { ...updatedMatched, audioUrl: url, hasAudio: true };
          }
        }
      }
      setCurrentMatchedForm(updatedMatched);

      await persistCardUpdate(updatedCard);
      showToast(
        isDictionary
          ? 'Đã tải lên MP3 cho Thể từ điển (ngắn) & đồng bộ dùng chung cho từ vựng lớn!'
          : 'Đã tải lên MP3 thành công cho thể chia!'
      );
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file MP3 cho thể chia');
    } finally {
      setUploadingFormKey(null);
      e.target.value = '';
    }
  };


  const handleUploadExampleAudio = async (exIndex: number, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      setUploadingExIdx(exIndex);
      const url = await uploadAudioFile(file);
      let updated: KanjiCard;
      if (currentCard.examples && currentCard.examples.length > 0) {
        const newExamples = [...currentCard.examples];
        if (newExamples[exIndex]) {
          newExamples[exIndex] = {
            ...newExamples[exIndex],
            audioUrl: url,
            hasAudio: true,
          };
        }
        updated = {
          ...currentCard,
          examples: newExamples,
        };
      } else {
        updated = {
          ...currentCard,
          audioUrl: url,
          hasAudio: true,
        };
      }
      await persistCardUpdate(updated);
      showToast('Đã tải lên MP3 thành công cho câu ví dụ!');
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi tải file MP3 cho câu ví dụ');
    } finally {
      setUploadingExIdx(null);
      e.target.value = '';
    }
  };

  const handleSpeak = async (e: React.MouseEvent, textToSpeak: string, audioUrl?: string | null) => {
    e.stopPropagation();
    if (!audioUrl) {
      // Tuyệt đối không phát bằng bộ phát âm thanh mặc định của google nếu chưa có file mp3 hoàn chỉnh
      notify.warning('Mục này chưa có file MP3 phát âm hoàn chỉnh. Hãy tải file MP3 lên bằng nút Tải MP3 bên cạnh.');
      return;
    }
    setIsPlayingAudio(true);
    try {
      await playAudioUrl(audioUrl, textToSpeak);
    } catch (err) {
      console.warn("Audio playback error:", err);
    } finally {
      setTimeout(() => setIsPlayingAudio(false), 1200);
    }
  };

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    const wordToCopy = (currentCard.kanji || currentCard.reading || '').trim();
    if (!wordToCopy) return;

    navigator.clipboard.writeText(wordToCopy).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      showToast(`Đã sao chép từ vựng: ${wordToCopy}`);
    }).catch(err => console.error("Copy error:", err));
  };

  const handleCopySentence = (e: React.MouseEvent, text: string, key: string) => {
    e.stopPropagation();
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
      setCopiedSentenceKey(key);
      setTimeout(() => {
        setCopiedSentenceKey(prev => (prev === key ? null : prev));
      }, 2000);
    }).catch(err => console.error("Copy sentence error:", err));
  };

  const handleToggleForgotten = async () => {
    const isNow = !currentCard.isForgotten;
    const updated: KanjiCard = {
      ...currentCard,
      isForgotten: isNow,
      forgottenAt: isNow ? Date.now() : currentCard.forgottenAt,
      forgottenCount: isNow ? (currentCard.forgottenCount || 0) + 1 : currentCard.forgottenCount,
      difficultScore: isNow ? Math.min(-1, (currentCard.difficultScore || 0) - 2) : currentCard.difficultScore,
    };
    await persistCardUpdate(updated);
    showToast(
      isNow
        ? 'Đã gán nhãn [HAY QUÊN]! Từ này sẽ xuất hiện ưu tiên trong mục "Ôn các từ hay quên" ở Trang chủ.'
        : 'Đã gỡ nhãn Hay quên cho từ này.'
    );
  };

  const handleSaveEdit = async () => {
    const rawKanji = (editForm.kanji || '').trim();
    const rawReading = (editForm.reading || '').trim();
    if (!rawKanji && !rawReading) {
      notify.warning('Vui lòng nhập Kanji hoặc Cách đọc cho từ vựng!');
      return;
    }

    const updatedForms = (editForm.forms || [])
      .filter((f: any) => (f.name && f.name.trim()) || (f.value && f.value.trim()))
      .map((f: any) => ({
        id: f.id || crypto.randomUUID(),
        name: (f.name || '').trim(),
        value: (f.value || '').trim(),
        reading: (f.reading || '').trim(),
        romaji: (f.romaji || '').trim(),
        meaning: (f.meaning || '').trim(),
        audioUrl: f.audioUrl || null,
        hasAudio: !!f.audioUrl
      }));

    const updatedExamples = (editForm.examples || [])
      .filter((ex: any) => (ex.sentence && ex.sentence.trim()) || (ex.translation && ex.translation.trim()))
      .map((ex: any) => ({
        id: ex.id || crypto.randomUUID(),
        sentence: (ex.sentence || '').trim(),
        furigana: (ex.furigana || '').trim(),
        reading: (ex.reading || '').trim(),
        romaji: (ex.romaji || '').trim(),
        translation: (ex.translation || '').trim(),
        audioUrl: ex.audioUrl || null,
        hasAudio: !!ex.audioUrl
      }));

    const updated: KanjiCard = {
      ...currentCard,
      kanji: rawKanji,
      reading: rawReading,
      romaji: (editForm.romaji || '').trim(),
      sinoVietnamese: (editForm.sinoVietnamese || '').trim(),
      meaning: (editForm.meaning || '').trim(),
      wordType: editForm.wordType || '',
      kanjiExplanation: (editForm.kanjiExplanation || '').trim(),
      forms: updatedForms,
      examples: updatedExamples
    };

    try {
      await persistCardUpdate(updated);
      setIsEditing(false);
      showToast('Đã cập nhật nội dung từ vựng thành công!');
    } catch (err: any) {
      notify.error(err.message || 'Lỗi khi lưu từ vựng');
    }
  };

  const autoFillAI = async () => {
    const targetWord = (editForm.kanji || editForm.reading || '').trim();
    if (!targetWord) {
      notify.warning('Vui lòng nhập từ (Kanji/Hiragana) trước khi dùng AI tự động điền.');
      return;
    }
    
    try {
      setIsGeneratingAI(true);
      let res: Response | null = null;
      let data: any = null;

      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          res = await fetch(getApiEndpoint('/api/generate-vocab'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word: targetWord })
          });
          const parsed = await safeFetchJson(res);
          data = parsed.data || { error: parsed.error };
          if (parsed.ok) break;
          if (res.status === 429 || res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
            break;
          }
        } catch (fetchErr) {
          if (attempt === 2) throw fetchErr;
        }
        if (attempt < 2) await new Promise(r => setTimeout(r, 900));
      }

      if (!res || !res.ok) {
        const isQuota = res?.status === 429 || data?.code === 'QUOTA_EXHAUSTED';
        const msg = (data && data.error) || 'Lỗi lấy dữ liệu từ AI';
        if (isQuota) {
          console.warn('[AI Quota]', msg);
          notify.warning(msg);
          return;
        }
        const err: any = new Error(msg);
        err.status = res?.status;
        err.code = data?.code;
        throw err;
      }

      let incomingForms = Array.isArray(data.forms) ? data.forms.map((f: any) => ({
        ...f,
        id: f.id || crypto.randomUUID()
      })) : (editForm.forms || []);

      incomingForms = ensureCompleteForms({
        word: targetWord || data.kanji || '',
        reading: data.reading || editForm.reading || '',
        romaji: data.romaji || editForm.romaji || '',
        meaning: data.meaning || editForm.meaning || '',
        wordType: data.wordType || editForm.wordType || '',
        forms: incomingForms
      });

      const incomingExamples = Array.isArray(data.examples) && data.examples.length > 0
        ? data.examples.map((ex: any) => ({
            id: ex.id || crypto.randomUUID(),
            ...ex
          }))
        : editForm.examples;

      setEditForm(prev => ({
        ...prev,
        reading: data.reading !== undefined ? data.reading : prev.reading,
        romaji: data.romaji !== undefined ? data.romaji : prev.romaji,
        meaning: data.meaning !== undefined ? data.meaning : prev.meaning,
        sinoVietnamese: data.sinoVietnamese !== undefined ? data.sinoVietnamese : prev.sinoVietnamese,
        kanjiExplanation: data.kanjiExplanation !== undefined ? data.kanjiExplanation : prev.kanjiExplanation,
        wordType: data.wordType !== undefined ? data.wordType : prev.wordType,
        forms: incomingForms,
        examples: incomingExamples
      }));
      showToast('Đã tải thông tin từ AI thành công!');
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

  const handleWordTypeChange = (newWordType: string) => {
    let newForms = editForm.forms ? [...editForm.forms] : [];
    if (newWordType.includes('Động từ') && newForms.length === 0) {
      newForms = [
        { id: crypto.randomUUID(), name: 'Thể từ điển (thể る)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể lịch sự (thể ます)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể て', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể quá khứ ngắn (thể た)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể quá khứ khẳng định lịch sự (ました)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể phủ định ngắn (thể ない)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể phủ định hiện tại lịch sự (ません)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể quá khứ phủ định ngắn (thể なかった)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể quá khứ phủ định lịch sự (thể ませんでした)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể khả năng', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể khả năng (phủ định)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể khả năng (quá khứ phủ định)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể điều kiện (thể ば/たら)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể ý chí (thể よう)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể ý chí lịch sự (ましょう)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể mệnh lệnh', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể cấm chỉ (thể な)', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể sai khiến', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể bị động', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể bị động sai khiến', value: '', reading: '', romaji: '', meaning: '' },
        { id: crypto.randomUUID(), name: 'Thể muốn (thể たい)', value: '', reading: '', romaji: '', meaning: '' }
      ];
    } else if (newWordType === 'Danh từ' && newForms.length === 0) {
      const rootK = editForm.kanji?.trim() || '';
      const rootR = editForm.reading?.trim() || '';
      const rootRom = editForm.romaji?.trim() || '';
      const rootM = editForm.meaning?.trim() || '';
      newForms = [
        { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `là ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `là ${rootM} (lịch sự)` : '' },
        { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không phải là ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không phải là ${rootM} (lịch sự)` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã là ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã là ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không phải là ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không phải là ${rootM} (lịch sự)` : '' },
        { id: crypto.randomUUID(), name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `là ${rootM} và...` : '' }
      ];
    } else if (newWordType === 'Tính từ na' && newForms.length === 0) {
      const rootK = editForm.kanji?.trim() || '';
      const rootR = editForm.reading?.trim() || '';
      const rootRom = editForm.romaji?.trim() || '';
      const rootM = editForm.meaning?.trim() || '';
      newForms = [
        { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `(thể ngắn) ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `(thể lịch sự) ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Bổ nghĩa danh từ (thể な)', value: rootK ? `${rootK}な` : '', reading: rootR ? `${rootR}な` : '', romaji: rootRom ? `${rootRom} na` : '', meaning: rootM ? `(bổ nghĩa) ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không ${rootM}` : '' },
        { id: crypto.randomUUID(), name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `${rootM} và...` : '' }
      ];
    }
    setEditForm(prev => ({ ...prev, wordType: newWordType, forms: newForms }));
  };

  const modalTarget = typeof document !== 'undefined' ? (document.getElementById('root') || document.body) : null;
  if (!modalTarget) return null;

  return createPortal(
    <div
      id="word-detail-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-6 pt-safe pb-safe bg-black/75 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        id="word-detail-modal-container"
        className="bg-theme-panel border border-theme-subtle text-theme-primary rounded-2xl shadow-2xl w-full max-w-2xl sm:max-w-3xl max-h-[92dvh] sm:max-h-[90dvh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150 relative z-10 select-text"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div id="word-detail-modal-header" className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-theme-subtle bg-theme-panel/95 shrink-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            {isEditing ? (
              <span className="flex items-center gap-1.5 text-xs uppercase tracking-widest font-bold text-amber-500 bg-amber-500/15 border border-amber-500/30 px-2.5 py-1 rounded-full">
                <Edit2 className="w-3.5 h-3.5" />
                Chỉnh Sửa Từ Vựng
              </span>
            ) : (
              <span className="flex items-center gap-1.5 text-xs uppercase tracking-widest font-bold text-theme-primary/80">
                <BookOpen className="w-4 h-4 text-theme-accent" />
                Chi Tiết Từ Vựng
              </span>
            )}
            {currentCard.isForgotten && (
              <span className="flex items-center gap-1 text-[10px] font-bold text-rose-500 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-full uppercase tracking-wider shadow-xs">
                <Flame className="w-3 h-3 fill-rose-500/40" />
                Hay quên
              </span>
            )}
            {currentCard.sinoVietnamese && (
              <span className="text-[10px] font-bold text-theme-inverted bg-theme-accent px-2 py-0.5 rounded-full uppercase tracking-wider shadow-xs">
                {currentCard.sinoVietnamese}
              </span>
            )}
            {currentCard.wordType && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-theme-subtle bg-theme-base-alt text-theme-primary/80">
                {currentCard.wordType}
              </span>
            )}
            {currentMatchedForm && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full border border-theme-accent/40 bg-theme-accent/15 text-theme-accent">
                Dạng chia: {currentMatchedForm.name}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 justify-end shrink-0">
            {isEditing ? (
              <>
                <button
                  id="word-detail-cancel-edit-btn"
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditForm({
                      ...currentCard,
                      forms: currentCard.forms ? JSON.parse(JSON.stringify(currentCard.forms)) : [],
                      examples: currentCard.examples ? JSON.parse(JSON.stringify(currentCard.examples)) : []
                    });
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold border border-theme-subtle text-theme-primary/70 hover:bg-theme-subtle/40 transition-colors cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  id="word-detail-save-btn"
                  type="button"
                  onClick={handleSaveEdit}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Lưu thay đổi</span>
                </button>
              </>
            ) : (
              <>
                {/* Nút Sửa trực tiếp từ vựng */}
                <button
                  id="word-detail-edit-btn"
                  type="button"
                  onClick={() => {
                    setEditForm({
                      ...currentCard,
                      forms: currentCard.forms ? JSON.parse(JSON.stringify(currentCard.forms)) : [],
                      examples: currentCard.examples ? JSON.parse(JSON.stringify(currentCard.examples)) : []
                    });
                    setIsEditing(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-theme-subtle bg-theme-base-alt hover:border-theme-accent hover:text-theme-accent text-theme-primary/80 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs"
                  title="Chỉnh sửa nội dung từ vựng này"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Sửa</span>
                </button>

                {/* Nút QUÊN / HAY QUÊN */}
                <button
                  id="word-detail-toggle-forgotten-btn"
                  type="button"
                  onClick={handleToggleForgotten}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs ${
                    currentCard.isForgotten
                      ? 'bg-rose-500/20 text-rose-500 border-rose-500/50 hover:bg-rose-500/30'
                      : 'bg-theme-base-alt text-theme-primary/75 hover:text-rose-500 border-theme-subtle hover:border-rose-500/40 hover:bg-rose-500/5'
                  }`}
                  title={
                    currentCard.isForgotten
                      ? "Từ này đang được gán nhãn HAY QUÊN (Bấm để gỡ bỏ)"
                      : "Bấm để gán nhãn QUÊN - Từ này sẽ được đưa vào chuyên mục 'Ôn các từ vựng hay quên' ở trang chủ"
                  }
                >
                  <Flame className={`w-3.5 h-3.5 ${currentCard.isForgotten ? 'text-rose-500 fill-rose-500/30' : 'text-theme-primary/60'}`} />
                  <span>{currentCard.isForgotten ? 'Đã gán: Hay Quên' : 'QUÊN'}</span>
                </button>

                <button
                  id="word-detail-copy-btn"
                  onClick={handleCopy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-theme-primary/80 hover:text-theme-accent bg-theme-base-alt hover:bg-theme-subtle/50 border border-theme-subtle transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs"
                  title={`Sao chép từ vựng: ${currentCard.kanji || currentCard.reading}`}
                >
                  {copied ? (
                    <>
                      <CheckCircle className="w-3.5 h-3.5 text-theme-success" />
                      <span className="text-theme-success font-semibold">Đã chép từ</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Sao chép từ</span>
                    </>
                  )}
                </button>
              </>
            )}
            <button
              id="word-detail-close-btn"
              onClick={onClose}
              className="p-1.5 rounded-lg text-theme-primary/60 hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer"
              title="Đóng (ESC)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 custom-scrollbar">
          {successToast && (
            <div className="bg-emerald-500/15 border border-emerald-500/40 text-emerald-600 dark:text-emerald-400 text-xs px-3.5 py-2.5 rounded-xl font-medium flex items-center gap-2 animate-in fade-in duration-200">
              <CheckCircle className="w-4 h-4 shrink-0 text-emerald-500" />
              <span>{successToast}</span>
            </div>
          )}

          {isEditing ? (
            <div id="word-detail-edit-form" className="space-y-6">
              {/* Notice & AI autofill banner */}
              <div className="bg-theme-base-alt border border-theme-subtle rounded-xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
                <div>
                  <h4 className="text-sm font-bold text-theme-primary flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-theme-accent" />
                    <span>AI tự động tra cứu & điền nội dung</span>
                  </h4>
                  <p className="text-xs text-theme-primary/70 mt-0.5">
                    Nhập Kanji hoặc Cách đọc rồi bấm nút để AI tự động phân tích loại từ, tạo các thể chia và câu ví dụ minh họa chuẩn.
                  </p>
                </div>
                <button
                  id="word-detail-ai-autofill-btn"
                  type="button"
                  disabled={isGeneratingAI}
                  onClick={autoFillAI}
                  className="px-3.5 py-2 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted rounded-lg font-bold text-xs flex items-center gap-1.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs shrink-0 disabled:opacity-50"
                >
                  {isGeneratingAI ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Đang tra cứu AI...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>AI Tự Động Điền</span>
                    </>
                  )}
                </button>
              </div>

              {/* Basic Info Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Kanji / Từ vựng gốc <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editForm.kanji || ''}
                    onChange={(e) => setEditForm({ ...editForm, kanji: e.target.value })}
                    placeholder="vd: 眠る, 朝, 食べる..."
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors font-serif"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Cách đọc (Hiragana / Katakana) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editForm.reading || ''}
                    onChange={(e) => setEditForm({ ...editForm, reading: e.target.value })}
                    placeholder="vd: ねむる, あさ, たべる..."
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors font-serif"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Romaji
                  </label>
                  <input
                    type="text"
                    value={editForm.romaji || ''}
                    onChange={(e) => setEditForm({ ...editForm, romaji: e.target.value })}
                    placeholder="vd: nemuru, asa, taberu..."
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Âm Hán Việt
                  </label>
                  <input
                    type="text"
                    value={editForm.sinoVietnamese || ''}
                    onChange={(e) => setEditForm({ ...editForm, sinoVietnamese: e.target.value })}
                    placeholder="vd: MIÊN, TRIỀU, THỰC..."
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors uppercase"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Loại từ
                  </label>
                  <select
                    value={editForm.wordType || ''}
                    onChange={(e) => handleWordTypeChange(e.target.value)}
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors"
                  >
                    <option value="">-- Chọn loại từ --</option>
                    <option value="Danh từ">Danh từ (Noun)</option>
                    <option value="Động từ nhóm 1">Động từ nhóm 1 (Godan)</option>
                    <option value="Động từ nhóm 2">Động từ nhóm 2 (Ichidan)</option>
                    <option value="Động từ nhóm 3">Động từ nhóm 3 (Bất quy tắc)</option>
                    <option value="Tính từ i">Tính từ đuôi い</option>
                    <option value="Tính từ na">Tính từ đuôi な</option>
                    <option value="Phó từ">Phó từ</option>
                    <option value="Trợ từ">Trợ từ</option>
                    <option value="Cụm từ">Cụm từ</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                    Ý nghĩa Tiếng Việt <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={editForm.meaning || ''}
                    onChange={(e) => setEditForm({ ...editForm, meaning: e.target.value })}
                    placeholder="vd: ngủ, buổi sáng, ăn..."
                    className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl px-3.5 py-2.5 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors font-medium"
                  />
                </div>
              </div>

              {/* Kanji Explanation */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-theme-primary/70 mb-1.5">
                  Giải thích chữ Hán
                </label>
                <textarea
                  rows={3}
                  value={editForm.kanjiExplanation || ''}
                  onChange={(e) => setEditForm({ ...editForm, kanjiExplanation: e.target.value })}
                  placeholder="Giải thích bộ thủ, ý nghĩa chiết tự của chữ Hán..."
                  className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl p-3 text-sm text-theme-primary focus:outline-none focus:border-theme-accent transition-colors leading-relaxed"
                />
              </div>

              {/* Forms / Conjugation Editor */}
              <div className="space-y-3 pt-2 border-t border-theme-subtle">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-widest font-bold text-theme-primary/80 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-theme-accent" />
                    <span>Các dạng chia / Thể từ ({editForm.forms?.length || 0})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const newForm = {
                        id: crypto.randomUUID(),
                        name: '',
                        value: '',
                        reading: '',
                        romaji: '',
                        meaning: ''
                      };
                      setEditForm(prev => ({
                        ...prev,
                        forms: [...(prev.forms || []), newForm]
                      }));
                    }}
                    className="flex items-center gap-1 text-xs font-bold text-theme-accent hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Thêm dạng chia</span>
                  </button>
                </div>

                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                  {(!editForm.forms || editForm.forms.length === 0) ? (
                    <div className="text-center py-4 text-xs text-theme-primary/50 bg-theme-base-alt rounded-xl border border-dashed border-theme-subtle">
                      Chưa có dạng chia nào. Nhấn "Thêm dạng chia" hoặc chọn Loại từ / dùng AI tự động điền.
                    </div>
                  ) : (
                    editForm.forms.map((f: any, idx: number) => (
                      <div key={f.id || idx} className="bg-theme-base-alt border border-theme-subtle rounded-xl p-3 space-y-2 relative">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-theme-accent uppercase tracking-wider">
                            #{idx + 1} Dạng chia
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditForm(prev => ({
                                ...prev,
                                forms: prev.forms?.filter((_, fIdx) => fIdx !== idx)
                              }));
                            }}
                            className="p-1 text-theme-primary/40 hover:text-rose-500 rounded-lg transition-colors cursor-pointer"
                            title="Xóa dạng chia này"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={f.name || ''}
                            onChange={(e) => {
                              const newForms = [...(editForm.forms || [])];
                              newForms[idx] = { ...newForms[idx], name: e.target.value };
                              setEditForm({ ...editForm, forms: newForms });
                            }}
                            placeholder="Tên thể (vd: Thể quá khứ, Thể từ điển...)"
                            className="bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                          <input
                            type="text"
                            value={f.value || ''}
                            onChange={(e) => {
                              const newForms = [...(editForm.forms || [])];
                              newForms[idx] = { ...newForms[idx], value: e.target.value };
                              setEditForm({ ...editForm, forms: newForms });
                            }}
                            placeholder="Từ sau khi chia (vd: 眠った, 朝だ...)"
                            className="bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent font-serif"
                          />
                          <input
                            type="text"
                            value={f.reading || ''}
                            onChange={(e) => {
                              const newForms = [...(editForm.forms || [])];
                              newForms[idx] = { ...newForms[idx], reading: e.target.value };
                              setEditForm({ ...editForm, forms: newForms });
                            }}
                            placeholder="Cách đọc Hiragana"
                            className="bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent font-serif"
                          />
                          <input
                            type="text"
                            value={f.meaning || ''}
                            onChange={(e) => {
                              const newForms = [...(editForm.forms || [])];
                              newForms[idx] = { ...newForms[idx], meaning: e.target.value };
                              setEditForm({ ...editForm, forms: newForms });
                            }}
                            placeholder="Ý nghĩa của thể này"
                            className="bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Examples Editor */}
              <div className="space-y-3 pt-2 border-t border-theme-subtle">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-widest font-bold text-theme-primary/80 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-theme-accent" />
                    <span>Câu ví dụ minh họa ({editForm.examples?.length || 0})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const newEx = {
                        id: crypto.randomUUID(),
                        sentence: '',
                        reading: '',
                        translation: ''
                      };
                      setEditForm(prev => ({
                        ...prev,
                        examples: [...(prev.examples || []), newEx]
                      }));
                    }}
                    className="flex items-center gap-1 text-xs font-bold text-theme-accent hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Thêm ví dụ</span>
                  </button>
                </div>

                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                  {(!editForm.examples || editForm.examples.length === 0) ? (
                    <div className="text-center py-4 text-xs text-theme-primary/50 bg-theme-base-alt rounded-xl border border-dashed border-theme-subtle">
                      Chưa có câu ví dụ nào. Nhấn "Thêm ví dụ" hoặc dùng AI tự động điền.
                    </div>
                  ) : (
                    editForm.examples.map((ex: any, idx: number) => (
                      <div key={ex.id || idx} className="bg-theme-base-alt border border-theme-subtle rounded-xl p-3 space-y-2 relative">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold text-theme-accent uppercase tracking-wider">
                            #{idx + 1} Câu ví dụ
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditForm(prev => ({
                                ...prev,
                                examples: prev.examples?.filter((_, exIdx) => exIdx !== idx)
                              }));
                            }}
                            className="p-1 text-theme-primary/40 hover:text-rose-500 rounded-lg transition-colors cursor-pointer"
                            title="Xóa ví dụ này"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="space-y-2">
                          <input
                            type="text"
                            value={ex.sentence || ''}
                            onChange={(e) => {
                              const newExs = [...(editForm.examples || [])];
                              newExs[idx] = { ...newExs[idx], sentence: e.target.value };
                              setEditForm({ ...editForm, examples: newExs });
                            }}
                            placeholder="Câu tiếng Nhật (vd: 昨日はよく眠れなかった。)"
                            className="w-full bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent font-serif"
                          />
                          <input
                            type="text"
                            value={ex.reading || ''}
                            onChange={(e) => {
                              const newExs = [...(editForm.examples || [])];
                              newExs[idx] = { ...newExs[idx], reading: e.target.value };
                              setEditForm({ ...editForm, examples: newExs });
                            }}
                            placeholder="Cách đọc Hiragana / Phiên âm"
                            className="w-full bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent font-serif"
                          />
                          <input
                            type="text"
                            value={ex.translation || ''}
                            onChange={(e) => {
                              const newExs = [...(editForm.examples || [])];
                              newExs[idx] = { ...newExs[idx], translation: e.target.value };
                              setEditForm({ ...editForm, examples: newExs });
                            }}
                            placeholder="Dịch nghĩa tiếng Việt"
                            className="w-full bg-theme-panel border border-theme-subtle rounded-lg px-2.5 py-1.5 text-xs text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Action buttons inside form */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-theme-subtle">
                <button
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditForm({
                      ...currentCard,
                      forms: currentCard.forms ? JSON.parse(JSON.stringify(currentCard.forms)) : [],
                      examples: currentCard.examples ? JSON.parse(JSON.stringify(currentCard.examples)) : []
                    });
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-theme-subtle text-theme-primary/70 hover:bg-theme-subtle/40 transition-colors cursor-pointer"
                >
                  Hủy bỏ
                </button>
                <button
                  type="button"
                  onClick={handleSaveEdit}
                  className="flex items-center gap-1.5 px-5 py-2 rounded-xl text-xs font-bold bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Lưu thay đổi</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Hero Section */}
              {(() => {
                const effectiveMainAudio = getEffectiveCardAudioUrl(currentCard);
                const isMainAudioSharedFromDict = !currentCard.audioUrl && !!effectiveMainAudio;
                return (
                  <div id="word-detail-hero-section" className="bg-theme-base-alt border border-theme-subtle rounded-2xl p-6 sm:p-8 shadow-inner flex flex-col sm:flex-row items-center sm:items-center justify-between gap-6">
                <div className="flex-1 min-w-0 text-center sm:text-left space-y-3">
                  <div className="flex items-baseline justify-center sm:justify-start gap-3 flex-wrap">
                    <h3 className="text-5xl sm:text-6xl md:text-7xl lg:text-8xl font-serif text-theme-primary font-extrabold tracking-tight leading-none break-words select-all drop-shadow-xs">
                      {currentCard.kanji || currentCard.reading}
                    </h3>
                    {isMainAudioSharedFromDict && (
                      <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 whitespace-nowrap self-center">
                        Sài chung MP3 thể từ điển (ngắn)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-center sm:justify-start gap-3 flex-wrap">
                    {currentCard.reading && (
                      <span className="text-lg sm:text-xl font-serif font-medium text-theme-accent">
                        {currentCard.reading}
                      </span>
                    )}
                    {currentCard.romaji && (
                      <span className="text-sm font-sans text-theme-primary/70 italic">
                        ({currentCard.romaji})
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-col items-center sm:items-end gap-2 shrink-0">
                  <div className="flex items-center gap-2 flex-wrap justify-center sm:justify-end">
                    {/* Audio button */}
                    <button
                      id="word-detail-audio-btn"
                      onClick={(e) => handleSpeak(e, text || currentCard.kanji || currentCard.reading, effectiveMainAudio)}
                      className={`flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-xs uppercase tracking-wider transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs ${
                        isPlayingAudio
                          ? 'bg-theme-accent text-theme-inverted ring-2 ring-theme-accent/50 scale-105'
                          : effectiveMainAudio
                            ? 'bg-theme-accent text-theme-inverted hover:brightness-110 hover:scale-105 active:scale-95'
                            : 'bg-theme-subtle/40 text-theme-primary/50 hover:bg-theme-subtle/60'
                      }`}
                      title={effectiveMainAudio ? (isMainAudioSharedFromDict ? "Nghe file âm thanh MP3 (sài chung từ Thể từ điển ngắn)" : "Nghe file âm thanh MP3 chuẩn") : "Chưa có file MP3 - hãy bấm Tải MP3"}
                    >
                      <Volume2 className="w-4 h-4" />
                      <span>{effectiveMainAudio ? "Nghe MP3 chuẩn" : "Chưa có MP3"}</span>
                    </button>

                    {/* Direct MP3 Upload Button */}
                    <label
                      id="word-detail-upload-mp3-btn"
                      className={`flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl font-bold text-xs transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer shadow-xs border ${
                        uploadingMainAudio
                          ? 'opacity-70 pointer-events-none bg-theme-base-alt border-theme-subtle text-theme-primary'
                          : effectiveMainAudio
                            ? 'border-theme-subtle bg-theme-panel text-theme-primary/80 hover:text-theme-accent hover:border-theme-accent/50 hover:scale-105 active:scale-95'
                            : 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400 hover:bg-amber-500/25 hover:scale-105 active:scale-95'
                      }`}
                      title={effectiveMainAudio ? "Tải lên file MP3 mới (sài chung & đồng bộ cả Thể từ điển ngắn)" : "Tải file âm thanh MP3 trực tiếp (sài chung cho cả Thể từ điển ngắn)"}
                    >
                      {uploadingMainAudio ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-theme-accent" />
                          <span>Đang tải...</span>
                        </>
                      ) : (
                        <>
                          <Upload className="w-4 h-4" />
                          <span>{effectiveMainAudio ? "Đổi MP3" : "Tải MP3"}</span>
                        </>
                      )}
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        disabled={uploadingMainAudio}
                        onChange={handleUploadCardMainAudio}
                      />
                    </label>
                  </div>

                  {effectiveMainAudio && (
                    <div className="flex flex-col items-center sm:items-end">
                      <span className="text-[8px] font-bold text-theme-accent uppercase tracking-widest">
                        Âm thanh chất lượng cao (MP3)
                      </span>
                      {isMainAudioSharedFromDict && (
                        <span className="text-[9px] text-emerald-600 dark:text-emerald-400 font-medium">
                          Sài chung MP3 từ Thể từ điển (ngắn)
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Meaning Section */}
          <div id="word-detail-meaning-section" className="space-y-2">
            <span className="text-xs uppercase tracking-widest font-bold text-theme-accent flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5" />
              <span>Ý nghĩa tiếng Việt</span>
            </span>
            <div className="text-lg sm:text-xl font-medium text-theme-primary leading-relaxed bg-theme-base-alt/60 p-4 rounded-xl border border-theme-subtle">
              {currentCard.meaning}
            </div>
          </div>

          {/* Matched Conjugation Form (if any) */}
          {currentMatchedForm && (() => {
            const isDict = isDictionaryForm(currentMatchedForm.name, currentMatchedForm.value, currentCard.kanji, currentCard.reading);
            const formAudio = getEffectiveFormAudioUrl(currentMatchedForm, currentCard.audioUrl, currentCard.forms, currentCard.kanji, currentCard.reading);
            const isShared = isDict && !currentMatchedForm.audioUrl && !!currentCard.audioUrl;
            return (
              <div id="word-detail-matched-form-section" className="p-4 rounded-xl bg-theme-accent/10 border border-theme-accent/30 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs uppercase font-bold text-theme-accent tracking-wider flex items-center gap-1.5">
                    <span>Thể chia xuất hiện trong câu: {currentMatchedForm.name}</span>
                  </span>
                  {isDict && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30">
                      Sài chung MP3 với từ vựng lớn
                    </span>
                  )}
                </div>
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="text-2xl font-serif font-bold text-theme-primary">{currentMatchedForm.value}</span>
                    {currentMatchedForm.reading && <span className="text-sm font-serif text-theme-accent">{currentMatchedForm.reading}</span>}
                    {currentMatchedForm.romaji && <span className="text-xs text-theme-primary/60 italic font-sans">({currentMatchedForm.romaji})</span>}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={(e) => handleSpeak(e, currentMatchedForm.value || currentMatchedForm.reading || '', formAudio)}
                      className={`p-2 rounded-lg cursor-pointer transition-colors ${
                        formAudio
                          ? 'text-theme-accent hover:bg-theme-accent/15'
                          : 'text-theme-primary/40 hover:bg-theme-subtle/50'
                      }`}
                      title={formAudio ? (isShared ? "Nghe phát âm (sài chung MP3 từ vựng lớn)" : "Nghe dạng chia này") : "Chưa có file MP3"}
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <label
                      className="p-2 text-theme-primary/50 hover:text-theme-accent hover:bg-theme-accent/10 rounded-lg cursor-pointer transition-colors"
                      title={isDict ? "Tải/Đổi MP3 (đồng bộ tự động cho từ vựng lớn)" : "Tải MP3 cho dạng chia này"}
                    >
                      {uploadingFormKey === String(currentMatchedForm.name) ? (
                        <Loader2 className="w-4 h-4 animate-spin text-theme-accent" />
                      ) : (
                        <Upload className="w-4 h-4" />
                      )}
                      <input
                        type="file"
                        accept="audio/*"
                        className="hidden"
                        disabled={uploadingFormKey !== null}
                        onChange={(e) => handleUploadFormAudio(currentMatchedForm.name, e)}
                      />
                    </label>
                  </div>
                </div>
                {currentMatchedForm.meaning && (
                  <p className="text-sm text-theme-primary/90 mt-0.5">{currentMatchedForm.meaning}</p>
                )}
              </div>
            );
          })()}

          {/* Detailed Explanation / Kanji Origin */}
          {currentCard.kanjiExplanation && (
            <div id="word-detail-explanation-section" className="p-4 sm:p-5 rounded-xl bg-theme-base-alt border border-theme-subtle space-y-2">
              <span className="text-xs uppercase tracking-widest font-bold text-theme-accent flex items-center gap-1.5">
                <Lightbulb className="w-4 h-4" />
                <span>Giải thích chi tiết & Phân tích chữ Hán</span>
              </span>
              <div className="text-sm sm:text-base text-theme-primary leading-relaxed whitespace-pre-wrap break-words font-sans">
                <Markdown>{cleanMarkdownForDisplay(currentCard.kanjiExplanation)}</Markdown>
              </div>
            </div>
          )}

          {/* Conjugation Forms Grid */}
          {currentCard.forms && currentCard.forms.length > 0 && (
            <div id="word-detail-conjugations-section" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs uppercase tracking-widest font-bold text-theme-primary/70 flex items-center gap-1.5">
                  <span>Các dạng biến thể / Thể chia ({currentCard.forms.length})</span>
                </span>
                <span className="text-[11px] text-theme-accent font-medium">
                  Chỉ riêng Thể từ điển (ngắn) tự động sài chung MP3 với từ vựng lớn. Thể phủ định, quá khứ,... hoàn toàn độc lập.
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {currentCard.forms.map((form, fIdx) => {
                  const isDict = isDictionaryForm(form.name, form.value, currentCard.kanji, currentCard.reading);
                  const effectiveAudio = getEffectiveFormAudioUrl(form, currentCard.audioUrl, currentCard.forms, currentCard.kanji, currentCard.reading);
                  const isSharedAudio = isDict && !form.audioUrl && !!currentCard.audioUrl;
                  return (
                    <div
                      key={form.id || form.name || fIdx}
                      className={`p-3 rounded-xl border flex items-center justify-between gap-2.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] ${
                        currentMatchedForm?.name === form.name
                          ? 'border-theme-accent bg-theme-accent/15 shadow-xs'
                          : 'border-theme-subtle bg-theme-base-alt/50 hover:border-theme-accent/40'
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[10px] uppercase font-bold text-theme-primary/60 block">
                            {form.name}
                          </span>
                          {isDict && (
                            <span className="text-[9px] font-bold px-1.5 py-0.2 rounded bg-theme-accent/15 text-theme-accent border border-theme-accent/25">
                              Sài chung MP3 (Thể từ điển)
                            </span>
                          )}
                        </div>
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="font-serif font-bold text-theme-primary text-base">
                            {form.value}
                          </span>
                          {form.reading && (
                            <span className="text-xs font-serif text-theme-accent">
                              {form.reading}
                            </span>
                          )}
                        </div>
                        {form.meaning && (
                          <p className="text-xs text-theme-primary/70 truncate">{form.meaning}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => handleCopySentence(e, form.value || form.reading || '', `form-${fIdx}`)}
                          className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                            copiedSentenceKey === `form-${fIdx}`
                              ? 'text-emerald-500 bg-emerald-500/15'
                              : 'text-theme-primary/40 hover:text-theme-accent hover:bg-theme-subtle/50'
                          }`}
                          title={copiedSentenceKey === `form-${fIdx}` ? "Đã copy dạng chia!" : "Copy dạng chia"}
                        >
                          {copiedSentenceKey === `form-${fIdx}` ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          onClick={(e) => handleSpeak(e, form.value || form.reading || '', effectiveAudio)}
                          className={`p-2 rounded-lg cursor-pointer transition-colors ${
                            effectiveAudio
                              ? 'text-theme-accent hover:bg-theme-accent/15'
                              : 'text-theme-primary/40 hover:bg-theme-subtle/50'
                          }`}
                          title={effectiveAudio ? (isSharedAudio ? "Nghe phát âm (sài chung MP3 từ vựng lớn)" : "Nghe phát âm dạng chia") : "Chưa có file MP3"}
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                        <label
                          className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                            effectiveAudio
                              ? 'text-theme-primary/50 hover:text-theme-accent hover:bg-theme-accent/10'
                              : 'text-amber-600 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20'
                          }`}
                          title={isDict ? "Tải/Đổi file MP3 (sài chung và đồng bộ cho cả từ vựng lớn)" : (form.audioUrl ? "Đổi file MP3 thể chia này" : "Tải file MP3 thể chia này")}
                        >
                          {uploadingFormKey === String(fIdx) ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-theme-accent" />
                          ) : (
                            <Upload className="w-3.5 h-3.5" />
                          )}
                          <input
                            type="file"
                            accept="audio/*"
                            className="hidden"
                            disabled={uploadingFormKey !== null}
                            onChange={(e) => handleUploadFormAudio(fIdx, e)}
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Examples */}
          {(currentCard.examples?.length || currentCard.example) && (
            <div id="word-detail-examples-section" className="space-y-2.5">
              <span className="text-xs uppercase tracking-widest font-bold text-theme-primary/70 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-theme-accent" />
                <span>Câu ví dụ minh họa</span>
              </span>
              <div className="space-y-2.5">
                {currentCard.examples && currentCard.examples.length > 0 ? (
                  currentCard.examples.map((ex, idx) => (
                    <div
                      key={ex.id || idx}
                      className="p-4 rounded-xl bg-theme-base-alt border border-theme-subtle flex items-start justify-between gap-3 text-left shadow-xs"
                    >
                      <div className="space-y-1 min-w-0">
                        <p className="font-serif text-base sm:text-lg text-theme-primary font-medium leading-relaxed">
                          {ex.sentence}
                        </p>
                        {ex.reading && (
                          <p className="text-xs text-theme-accent font-serif">{ex.reading}</p>
                        )}
                        {ex.translation && (
                          <p className="text-xs sm:text-sm text-theme-primary/80 italic pt-1 border-t border-theme-subtle/50">
                            {ex.translation}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => handleCopySentence(e, ex.sentence, `ex-${idx}`)}
                          className={`p-2 rounded-xl cursor-pointer transition-colors ${
                            copiedSentenceKey === `ex-${idx}`
                              ? 'text-emerald-500 bg-emerald-500/15'
                              : 'text-theme-primary/40 hover:text-theme-accent hover:bg-theme-subtle/50'
                          }`}
                          title={copiedSentenceKey === `ex-${idx}` ? "Đã copy câu ví dụ!" : "Copy câu ví dụ tiếng Nhật"}
                        >
                          {copiedSentenceKey === `ex-${idx}` ? (
                            <Check className="w-4 h-4 text-emerald-500" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </button>
                        <button
                          onClick={(e) => handleSpeak(e, ex.sentence, ex.audioUrl)}
                          className={`p-2 rounded-xl cursor-pointer transition-colors ${
                            ex.audioUrl
                              ? 'text-theme-accent hover:bg-theme-accent/15'
                              : 'text-theme-primary/40 hover:bg-theme-subtle/50'
                          }`}
                          title={ex.audioUrl ? "Nghe câu ví dụ" : "Chưa có file MP3"}
                        >
                          <Volume2 className="w-4 h-4" />
                        </button>
                        <label
                          className="p-2 text-theme-primary/50 hover:text-theme-accent hover:bg-theme-accent/10 rounded-xl cursor-pointer transition-colors"
                          title={ex.audioUrl ? "Đổi file MP3 cho câu ví dụ này" : "Tải lên file MP3 cho câu ví dụ này"}
                        >
                          {uploadingExIdx === idx ? (
                            <Loader2 className="w-4 h-4 animate-spin text-theme-accent" />
                          ) : (
                            <Upload className="w-4 h-4" />
                          )}
                          <input
                            type="file"
                            accept="audio/*"
                            className="hidden"
                            disabled={uploadingExIdx !== null}
                            onChange={(e) => handleUploadExampleAudio(idx, e)}
                          />
                        </label>
                      </div>
                    </div>
                  ))
                ) : currentCard.example ? (
                  <div className="p-4 rounded-xl bg-theme-base-alt border border-theme-subtle flex items-start justify-between gap-3 text-left shadow-xs">
                    <div className="space-y-1 min-w-0">
                      <p className="font-serif text-base sm:text-lg text-theme-primary font-medium leading-relaxed">
                        {currentCard.example}
                      </p>
                      {currentCard.exampleTranslation && (
                        <p className="text-xs sm:text-sm text-theme-primary/80 italic pt-1 border-t border-theme-subtle/50">
                          {currentCard.exampleTranslation}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => handleCopySentence(e, currentCard.example!, 'single-ex')}
                        className={`p-2 rounded-xl cursor-pointer transition-colors ${
                          copiedSentenceKey === 'single-ex'
                            ? 'text-emerald-500 bg-emerald-500/15'
                            : 'text-theme-primary/40 hover:text-theme-accent hover:bg-theme-subtle/50'
                        }`}
                        title={copiedSentenceKey === 'single-ex' ? "Đã copy câu ví dụ!" : "Copy câu ví dụ tiếng Nhật"}
                      >
                        {copiedSentenceKey === 'single-ex' ? (
                          <Check className="w-4 h-4 text-emerald-500" />
                        ) : (
                          <Copy className="w-4 h-4" />
                        )}
                      </button>
                      <button
                        onClick={(e) => handleSpeak(e, currentCard.example!, currentCard.audioUrl)}
                        className={`p-2 rounded-xl cursor-pointer transition-colors ${
                          currentCard.audioUrl
                            ? 'text-theme-accent hover:bg-theme-accent/15'
                            : 'text-theme-primary/40 hover:bg-theme-subtle/50'
                        }`}
                        title={currentCard.audioUrl ? "Nghe câu ví dụ" : "Chưa có file MP3"}
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                      <label
                        className="p-2 text-theme-primary/50 hover:text-theme-accent hover:bg-theme-accent/10 rounded-xl cursor-pointer transition-colors"
                        title="Tải file MP3 cho câu ví dụ"
                      >
                        {uploadingExIdx === 0 ? (
                          <Loader2 className="w-4 h-4 animate-spin text-theme-accent" />
                        ) : (
                          <Upload className="w-4 h-4" />
                        )}
                        <input
                          type="file"
                          accept="audio/*"
                          className="hidden"
                          disabled={uploadingExIdx !== null}
                          onChange={(e) => handleUploadExampleAudio(0, e)}
                        />
                      </label>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
            </>
          )}
        </div>

        {/* Footer */}
        <div id="word-detail-modal-footer" className="px-5 sm:px-6 py-3.5 border-t border-theme-subtle bg-theme-panel/95 flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-theme-primary/50 hidden sm:inline">
            Bấm ESC hoặc nhấn ra ngoài để đóng cửa sổ
          </span>
          <div className="flex items-center gap-2 ml-auto">
            {isEditing ? (
              <>
                <button
                  id="word-detail-footer-cancel-btn"
                  type="button"
                  onClick={() => {
                    setIsEditing(false);
                    setEditForm({
                      ...currentCard,
                      forms: currentCard.forms ? JSON.parse(JSON.stringify(currentCard.forms)) : [],
                      examples: currentCard.examples ? JSON.parse(JSON.stringify(currentCard.examples)) : []
                    });
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-theme-subtle hover:bg-theme-subtle/40 text-theme-primary/80 transition-colors cursor-pointer"
                >
                  Hủy bỏ
                </button>
                <button
                  id="word-detail-footer-save-btn"
                  type="button"
                  onClick={handleSaveEdit}
                  className="px-5 py-2 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold text-xs uppercase tracking-wider rounded-xl transition-colors cursor-pointer shadow-xs flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Lưu thay đổi</span>
                </button>
              </>
            ) : (
              <>
                <button
                  id="word-detail-footer-edit-btn"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEditForm({
                      ...currentCard,
                      forms: currentCard.forms ? JSON.parse(JSON.stringify(currentCard.forms)) : [],
                      examples: currentCard.examples ? JSON.parse(JSON.stringify(currentCard.examples)) : []
                    });
                    setIsEditing(true);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-bold border border-theme-subtle hover:border-theme-accent hover:text-theme-accent text-theme-primary/80 transition-colors cursor-pointer flex items-center gap-1.5 shadow-xs"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>Chỉnh sửa từ vựng</span>
                </button>
                <button
                  id="word-detail-close-footer-btn"
                  onClick={onClose}
                  className="px-5 py-2 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted font-bold text-xs uppercase tracking-wider rounded-xl transition-colors cursor-pointer shadow-xs"
                >
                  Đóng
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    modalTarget
  );
};

const InteractiveWord: React.FC<{ text: string, status: 'good' | 'bad' | 'target' | 'new', card?: KanjiCard, occurrenceIndex?: number, matchedForm?: any }> = ({ text, status, card, occurrenceIndex = 0, matchedForm }) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLSpanElement>(null);
  const { setHoveredCard, onEditCard, isLocked, setLocked } = useContext(HighlightContext);

  useEffect(() => {
    if (isOpen && card) {
      setLocked(true);
      setHoveredCard({ card, index: occurrenceIndex, matchedForm }, true);
    } else if (!isOpen && card) {
      setLocked(false);
      setHoveredCard(null, true);
    }
  }, [isOpen]);

  let colorClass = "text-theme-accent";
  if (status === 'good') colorClass = "text-theme-success text-green-600 dark:text-green-400";
  if (status === 'bad') colorClass = "text-theme-danger text-red-500";
  if (status === 'new') colorClass = "text-theme-primary/90";

  if (!card) {
    return <span className={`${colorClass} font-bold`}>{text}</span>;
  }

  return (
    <span
      className="relative inline-block"
      ref={containerRef}
      onMouseEnter={() => card && setHoveredCard({ card, index: occurrenceIndex, matchedForm })}
      onMouseLeave={() => setHoveredCard(null)}
    >
      <span 
        className={`${colorClass} font-bold cursor-pointer hover:underline border-b border-dashed border-current/60 hover:border-current hover:bg-theme-accent/10 rounded-xs px-0.5 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]`}
        onClick={(e) => {
           e.stopPropagation();
           setIsOpen(true);
        }}
        title="Nhấn để mở cửa sổ chi tiết từ vựng"
      >
        {text}
      </span>

      {isOpen && (
        <VocabularyDetailWindow
          card={card}
          text={text}
          matchedForm={matchedForm}
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          onEditCard={onEditCard}
        />
      )}
    </span>
  );
};


export const HighlightVietnamese: React.FC<{ text: string }> = ({ text }) => {
  const { hoveredCard } = React.useContext(HighlightContext);
  if (!hoveredCard || !text) {
      // If there are manual asterisks but no hover, we could just render without them,
      // but typically without hover we don't highlight. Let's just strip asterisks if no hover.
      const clean = text.replace(/\*/g, '');
      return <Fragment>{clean}</Fragment>;
  }

  // Check for manual *highlights* in Vietnamese text first
  let cleanText = text;
  let manualMatch = { index: -1, length: 0, str: '' };
  const firstStar = text.indexOf('*');
  if (firstStar !== -1) {
      const secondStar = text.indexOf('*', firstStar + 1);
      if (secondStar !== -1) {
          const matchedPhrase = text.substring(firstStar + 1, secondStar);
          cleanText = text.substring(0, firstStar) + matchedPhrase + text.substring(secondStar + 1);
          manualMatch = { index: firstStar, length: matchedPhrase.length, str: matchedPhrase };
      }
  }

  const card = hoveredCard.card;
  if (!card || !card.meaning) return <Fragment>{text}</Fragment>;

  let meanings = card.meaning.split(/[;,]/).map(s => String(s || "").trim()).filter(s => s.length > 0);
  
  if (hoveredCard.matchedForm && hoveredCard.matchedForm.meaning) {
    meanings = hoveredCard.matchedForm.meaning.split(/[;,]/).map(s => String(s || "").trim()).filter(s => s.length > 0);
  }
  
  let bestMatch = manualMatch;
  const lowerText = cleanText.toLowerCase();

  // 1. Exact match for each meaning segment
  if (manualMatch.index === -1) {
    meanings.forEach(m => {
      const lowerM = m.toLowerCase();
      const idx = lowerText.indexOf(lowerM);
      if (idx !== -1 && m.length > bestMatch.length) {
        bestMatch = { index: idx, length: m.length, str: cleanText.substring(idx, idx + m.length) };
      }
    });
  }

  // 2. Partial / word-sequence matching if no exact match is found
  if (bestMatch.index === -1 && manualMatch.index === -1) {
    meanings.forEach(m => {
      let lowerM = m.toLowerCase();
      // Remove common Vietnamese prefix words that might prevent a match
      const prefixes = ['sự ', 'niềm ', 'cái ', 'con ', 'việc ', 'làm ', 'người '];
      prefixes.forEach(p => {
        if (lowerM.startsWith(p)) lowerM = lowerM.substring(p.length);
      });
      
      const words = lowerM.split(/[\s\.\,\!\?]+/).filter(w => w.length > 0);
      
      // Try combinations of words from longest to shortest. Limit to max 6 words to prevent UI freeze
      const maxPhraseLength = Math.min(words.length, 6);
      for (let numWords = maxPhraseLength; numWords >= 1; numWords--) {
        let foundMatch = false;
        for (let start = 0; start <= words.length - numWords; start++) {
          const phrase = words.slice(start, start + numWords).join(' ');
          
          // Skip very short single words
          if (phrase.length < 3 && numWords === 1) continue; 
          
          // Skip common stop words if it's a single word
          const ignoreWords = [
            'một', 'những', 'các', 'để', 'và', 'của', 'là', 'có', 'không', 
            'sự', 'niềm', 'việc', 'làm', 'cái', 'trong', 'trên', 'dưới', 
            'với', 'cho', 'vào', 'ra', 'ở', 'tại', 'thì', 'mà', 'như', 
            'đã', 'đang', 'sẽ', 'bị', 'được', 'người', 'nhà', 'khi'
          ];
          if (numWords === 1 && ignoreWords.includes(phrase)) continue;

          let searchIdx = 0;
          const phraseLower = phrase.toLowerCase();
          while (searchIdx < lowerText.length) {
            const idx = lowerText.indexOf(phraseLower, searchIdx);
            if (idx === -1) break;
            const before = idx === 0 ? ' ' : lowerText[idx - 1];
            const after = idx + phrase.length >= lowerText.length ? ' ' : lowerText[idx + phrase.length];
            const isWordChar = (c) => /[\p{L}\p{N}]/u.test(c);
            if (!isWordChar(before) && !isWordChar(after)) {
              if (phrase.length > bestMatch.length) {
                bestMatch = { index: idx, length: phrase.length, str: cleanText.substring(idx, idx + phrase.length) };
                foundMatch = true;
              }
            }
            searchIdx = idx + 1;
          }
        }
        if (foundMatch) break;
      }
    });
  }

  if (bestMatch.index === -1) {
      return <Fragment>{cleanText}</Fragment>;
  }

  const matchStr = bestMatch.str;
  const safeMatchStr = matchStr.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${safeMatchStr})`, 'gi');
  const parts = cleanText.split(regex);
  let matchCount = 0;
  const targetIndex = hoveredCard.index || 0;

  return (
    <Fragment>
      {parts.map((part, i) => {
        if (part.toLowerCase() === matchStr.toLowerCase()) {
          const isCurrentMatch = matchCount === targetIndex;
          matchCount++;
          return <span key={i} className={`rounded transition-colors duration-200 ${isCurrentMatch ? 'bg-theme-accent text-theme-inverted font-semibold shadow-sm relative z-10' : 'bg-theme-accent/20 text-theme-accent'}`}>{part}</span>;
        }
        return <Fragment key={i}>{part}</Fragment>;
      })}
    </Fragment>
  );
};


const suffixes = [
  "させられませんでした", "させられません", "させられました", "させられる", "させられた", "させられて", "させられない",
  "させませんでした", "させません", "させました", "させます", "させる", "させた", "させて", "させない",
  "られませんでした", "られません", "られました", "られます", "られる", "られた", "られて", "られない",
  "れませんでした", "れません", "れました", "れます", "れる", "れた", "れて", "れない",
  "ませんでした", "ません", "ました", "ます", "ましょう",
  "しまいました", "しましょう", "しません", "しました", "します", "しまう", "しまった", "しまって",
  "いました", "いません", "います", "いる", "いた", "いて", "いない",
  "ありました", "ありません", "あります", "ある", "あった", "あって",
  "おきました", "おきません", "おきます", "おく", "おいた", "おいて", "おかない",
  "みました", "みません", "みます", "みる", "みた", "みて", "みない",
  "いきました", "いきません", "いきます", "いく", "いった", "いって", "いかない",
  "きました", "きません", "きます", "くる", "きた", "きて", "こない",
  "やすいです", "やすい", "やすかった", "やすく",
  "にくいです", "にくい", "にくかった", "にくく",
  "すぎます", "すぎました", "すぎません", "すぎる", "すぎた", "すぎて",
  "なさい", "なさいました", "なさいません", "なさる", "なさった", "なさって",
  "たいです", "たい", "たかった", "たく", "たくない", "たくありません", "たくなかった", "たくありませんでした",
  "たがります", "たがりました", "たがりません", "たがる", "たがった", "たがって",
  "かもしれない", "かもしれません",
  "でしょう", "だろう", "でしょうか",
  "らしいです", "らしい", "らしかった", "らしく",
  "そうです", "そう", "そうだった", "そうに", "そうな",
  "みたいです", "みたい", "みたいだった", "みたいに", "みたいな",
  "ではありません", "じゃありません", "ではない", "じゃない",
  "です", "でした", "だ", "だった",
  "から", "ので", "のに", "けれども", "けれど", "けど", "が", "と", "ば", "たら", "なら"
].sort((a, b) => b.length - a.length);


export function trimTrailingParticles(text: string) {
  const particles = [
    "から", "ので", "のに", "けれども", "けれど", "けど", "が", "と", "ば", "たら", "なら",
    "し", "ね", "よ", "わ", "ぞ", "ぜ", "か", "かしら", "さ", "くらい", "ぐらい", "だけ",
    "ばかり", "など", "まで", "でも", "とか", "や", "の", "に", "を", "へ", "で", "は", "も", "って"
  ].sort((a, b) => b.length - a.length);
  
  let changed = true;
  let result = text;
  while (changed) {
    changed = false;
    for (const p of particles) {
      if (result.endsWith(p) && result.length > p.length) {
        // Ensure we don't trim the entire string
        if (result === p) break;
        result = result.substring(0, result.length - p.length);
        changed = true;
        break;
      }
    }
  }
  return result;
}

export function trimAuxiliary(text: string) {
  let changed = true;
  let result = text;
  while (changed) {
    changed = false;
    for (const suffix of suffixes) {
      if (result.endsWith(suffix) && result.length > suffix.length) {
        result = result.substring(0, result.length - suffix.length);
        changed = true;
        break;
      }
    }
  }
  return result;
}

type TokenizeResult = { text: string; status: 'good' | 'bad' | 'neutral' | 'target' | 'new', card?: KanjiCard, occurrenceIndex?: number, matchedForm?: any }[];
const tokenizeCache = new WeakMap<KanjiCard[], Map<string, TokenizeResult>>();

const tokenizeExampleTextInternal = (example: string, targetWord: string, mainDeck?: KanjiCard[], fallbackTargetCard?: KanjiCard, vocabScores?: Record<string, number>): TokenizeResult => {
  if (!example) return [];

  const uniqueWords = new Map<string, KanjiCard>();
  mainDeck?.forEach(card => {
    const wordStr = card.kanji || card.reading;
    if (!wordStr || wordStr.length === 0) return;
    
    let isMatch = example.includes(wordStr);
    
    if (!isMatch && card.reading && card.reading.length > 1 && example.includes(card.reading)) {
      isMatch = true;
    }
    
    if (!isMatch && card.kanji) {
      const stem = card.kanji.replace(/[ぁ-ん]+$/, '');
      if (stem && stem !== card.kanji && /[\u4e00-\u9faf々]/.test(stem) && example.includes(stem)) {
        isMatch = true;
      }
    }

    if (!isMatch && card.forms) {
      for (const form of card.forms) {
        if ((form.value && example.includes(form.value)) || (form.reading && example.includes(form.reading))) {
          isMatch = true;
          break;
        }
      }
    }

    if (isMatch) {
      if (!uniqueWords.has(wordStr)) {
        uniqueWords.set(wordStr, card);
      } else {
        const existing = uniqueWords.get(wordStr)!;
        const eScore = (existing.interval || 0) + (existing.repetition || 0);
        const cScore = (card.interval || 0) + (card.repetition || 0);
        if (cScore > eScore) {
          uniqueWords.set(wordStr, card);
        }
      }
    }
  });

  const deckWordsInExample = Array.from(uniqueWords.values());

  const allMatchCandidates: { matchStr: string, card: KanjiCard, isStem?: boolean, matchedForm?: any }[] = [];

  deckWordsInExample.forEach(card => {
    if (card.kanji) allMatchCandidates.push({ matchStr: card.kanji, card });
    if (card.reading && card.reading !== card.kanji && (card.reading.length > 1 || !card.kanji)) allMatchCandidates.push({ matchStr: card.reading, card });
    if (card.kanji) {
      // Remove trailing hiragana for verbs/adjectives if no forms are provided
      const stem = card.kanji.replace(/[ぁ-ん]+$/, '');
      if (stem && stem !== card.kanji && /[\u4e00-\u9faf々]/.test(stem)) {
        allMatchCandidates.push({ matchStr: stem, card, isStem: true });
      }
    }
    if (card.forms) {
      card.forms.forEach(f => {
        if (f.value) {
          allMatchCandidates.push({ matchStr: f.value, card, matchedForm: f });
        }
        if (f.reading && f.reading !== f.value) {
          allMatchCandidates.push({ matchStr: f.reading, card, matchedForm: f });
        }
      });
    }
  });

  // Remove duplicates and sort globally by length descending
  const uniqueCandidates = Array.from(new Map(allMatchCandidates.map(c => [c.matchStr, c])).values());
  uniqueCandidates.sort((a, b) => b.matchStr.length - a.matchStr.length);

  let tokens: TokenizeResult = [];
  
  // Parse manual *highlights* first
  let currentExample = example;
  let nextAsterisk = currentExample.indexOf('*');
  while (nextAsterisk !== -1) {
    const endAsterisk = currentExample.indexOf('*', nextAsterisk + 1);
    if (endAsterisk !== -1) {
      if (nextAsterisk > 0) {
        tokens.push({ text: currentExample.substring(0, nextAsterisk), status: 'neutral' });
      }
      const markedText = currentExample.substring(nextAsterisk + 1, endAsterisk);
      tokens.push({ text: markedText, status: 'target', card: fallbackTargetCard });
      currentExample = currentExample.substring(endAsterisk + 1);
      nextAsterisk = currentExample.indexOf('*');
    } else {
      break;
    }
  }
  if (currentExample.length > 0) {
    tokens.push({ text: currentExample, status: 'neutral' });
  }

  // Fallback for the targetWord of this intensive item
  let targetWordCard: KanjiCard | undefined = undefined;
  if (targetWord) {
     targetWordCard = mainDeck?.find(c => c.kanji === targetWord || c.reading === targetWord) || fallbackTargetCard;
  }

  uniqueCandidates.forEach(({ matchStr, card, isStem, matchedForm }) => {
    let status: 'good' | 'bad' | 'neutral' | 'new' | 'target' = 'good';
    if (targetWord && (card.kanji === targetWord || card.reading === targetWord || card.id === targetWordCard?.id)) {
      status = 'target';
    } else if (vocabScores && vocabScores[card.id] !== undefined) {
      const score = vocabScores[card.id];
      if (score < 0) {
        status = 'bad';
      } else if (score > 0) {
        status = 'good';
      } else {
        status = 'new';
      }
    } else {
      const rep = card.repetition || 0;
      const int = card.interval || 0;
      if (rep === 0 && int === 0) {
        status = 'new';
      } else if (rep === 0 || int === 0) {
        status = 'bad';
      }
    }

    const newTokens: typeof tokens = [];
    tokens.forEach(token => {
      if (token.status !== 'neutral') {
        newTokens.push(token);
        return;
      }
      
      let currentText = token.text;
      let searchIndex = 0;
      
      while (currentText.length > 0) {
        const idx = currentText.indexOf(matchStr, searchIndex);
        if (idx === -1) {
          newTokens.push({ text: currentText, status: 'neutral' });
          break;
        }
        
        // If it's a stem, check if it's followed by another Kanji
        if (isStem) {
          const nextChar = currentText[idx + matchStr.length];
          if (nextChar && /[\u4e00-\u9faf々]/.test(nextChar)) {
            // Invalid match, skip and continue searching
            searchIndex = idx + 1;
            continue;
          }
        }
        
        // Valid match found!
        if (idx > 0) {
          newTokens.push({ text: currentText.substring(0, idx), status: 'neutral' });
        }
        
        let matchLen = matchStr.length;
        if (isStem) {
           // Consume trailing hiragana
           while (idx + matchLen < currentText.length) {
              const c = currentText[idx + matchLen];
              if (/[ぁ-ん]/.test(c)) {
                 matchLen++;
              } else {
                 break;
              }
           }
        }
        
        let actualMatchStr = matchStr;
        
        if (isStem) {
          actualMatchStr = currentText.substring(idx, idx + matchLen);
          let trimmed = trimTrailingParticles(actualMatchStr);
          if (trimmed && trimmed.length >= matchStr.length) {
            actualMatchStr = trimmed;
          }
        }
        
        newTokens.push({ text: actualMatchStr, status, card, matchedForm });
        
        currentText = currentText.substring(idx + actualMatchStr.length);
        searchIndex = 0;
      }
    });
    tokens = newTokens;
  });

  

  const newTokens: typeof tokens = [];
  tokens.forEach(token => {
    if (token.status !== 'neutral' || !targetWord) {
      newTokens.push(token);
      return;
    }
    
    let targetToHighlight = targetWord;
    
    if (!token.text.includes(targetToHighlight)) {
       // Try removing trailing okurigana
       const stem = targetWord.replace(/[ぁ-ん]+$/, '');
       if (stem && stem !== targetWord && /[\u4e00-\u9faf々]/.test(stem) && token.text.includes(stem)) {
           targetToHighlight = stem;
       } else {
           const kanjiChars = targetWord.match(/[\u4e00-\u9faf]+/g);
           if (kanjiChars && kanjiChars.length > 0) {
               const justKanji = kanjiChars.join('');
               targetToHighlight = token.text.includes(justKanji) ? justKanji : kanjiChars[0];
           }
       }
    }

    if (targetToHighlight !== targetWord && targetToHighlight.length > 0 && token.text.includes(targetToHighlight)) {
      const safeStem = targetToHighlight.replace(/[.*+?^\$\{\}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`(${safeStem}[ぁ-ん]*)`, 'g');
      const parts = token.text.split(regex);
      parts.forEach((part) => {
        if (part.length > 0) {
          if (part.startsWith(targetToHighlight)) {
            let trimmed = trimAuxiliary(part);
            if (!trimmed) trimmed = part;
            newTokens.push({ text: trimmed, status: 'target', card: targetWordCard });
            const remainder = part.substring(trimmed.length);
            if (remainder.length > 0) {
              newTokens.push({ text: remainder, status: 'neutral' });
            }
          } else {
            newTokens.push({ text: part, status: 'neutral' });
          }
        }
      });

    } else if (token.text.includes(targetToHighlight)) {
      const parts = token.text.split(targetToHighlight);
      parts.forEach((part, i) => {
        if (part.length > 0) newTokens.push({ text: part, status: 'neutral' });
        if (i < parts.length - 1) newTokens.push({ text: targetToHighlight, status: 'target', card: targetWordCard });
      });
    } else {
      newTokens.push(token);
    }
  });
  tokens = newTokens;

  const cardCounts = new Map<string, number>();
  tokens.forEach(token => {
    if (token.card) {
      const key = token.card.id || token.text;
      const count = cardCounts.get(key) || 0;
      token.occurrenceIndex = count;
      cardCounts.set(key, count + 1);
    }
  });

  return tokens;
};

export const tokenizeExampleText = (example: string, targetWord: string, mainDeck?: KanjiCard[], fallbackTargetCard?: KanjiCard, vocabScores?: Record<string, number>) => {
  if (!example) return [];
  if (mainDeck && !vocabScores) {
    let deckCache = tokenizeCache.get(mainDeck);
    if (!deckCache) {
      deckCache = new Map();
      tokenizeCache.set(mainDeck, deckCache);
    }
    const cacheKey = `${example}\u0000${targetWord || ''}\u0000${fallbackTargetCard?.id || ''}`;
    const cached = deckCache.get(cacheKey);
    if (cached) return cached;
    const result = tokenizeExampleTextInternal(example, targetWord, mainDeck, fallbackTargetCard, vocabScores);
    if (deckCache.size >= 500) {
      const firstKey = deckCache.keys().next().value;
      if (firstKey !== undefined) deckCache.delete(firstKey);
    }
    deckCache.set(cacheKey, result);
    return result;
  }
  return tokenizeExampleTextInternal(example, targetWord, mainDeck, fallbackTargetCard, vocabScores);
};

export const renderExampleHighlight = (example: string, targetWord: string, mainDeck?: KanjiCard[], fallbackTargetCard?: KanjiCard, vocabScores?: Record<string, number>) => {
  if (!example) return <Fragment>“{example}”</Fragment>;
  const tokens = tokenizeExampleText(example, targetWord, mainDeck, fallbackTargetCard, vocabScores);
  
  return (
    <Fragment>
      {tokens.map((t, i) => {
        if (t.status === 'neutral') return <Fragment key={i}>{t.text}</Fragment>;
        return <InteractiveWord key={i} text={t.text} status={t.status} card={t.card} occurrenceIndex={t.occurrenceIndex} matchedForm={t.matchedForm} />;
      })}
    </Fragment>
  );
};

