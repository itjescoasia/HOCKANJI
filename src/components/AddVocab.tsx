import AudioUpload from './AudioUpload';
import React, { useState, useEffect } from 'react';
import { KanjiExample, KanjiCard } from '../types';
import { Plus, X, AlertTriangle } from 'lucide-react';
import { toRomaji } from 'wanakana';
import { getApiEndpoint } from '../utils/playTTS';
import { safeFetchJson } from '../utils/safeFetch';
import { ensureCompleteForms } from '../utils/verbConjugation';
import { notify } from '../utils/feedback';

interface AddVocabProps {
  deck?: KanjiCard[];
  onNavigateToWord?: (kanji: string) => void;
  onAdd: (kanji: string, reading: string, meaning: string, sinoVietnamese?: string, examples?: KanjiExample[], wordType?: string, kanjiExplanation?: string, romaji?: string, forms?: any[], audioUrl?: string | null, hasAudio?: boolean) => void;
}

export default function AddVocab({ deck = [], onNavigateToWord, onAdd }: AddVocabProps) {
  const [kanji, setKanji] = useState('');
  const [reading, setReading] = useState('');
  const [romaji, setRomaji] = useState('');
  const [sinoVietnamese, setSinoVietnamese] = useState('');
  const [kanjiExplanation, setKanjiExplanation] = useState('');
  const [meaning, setMeaning] = useState('');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [examples, setExamples] = useState<{sentence: string, reading: string, romaji: string, translation: string}[]>([{ sentence: '', reading: '', romaji: '', translation: '' }]);
  const [forms, setForms] = useState<{name: string, value: string, reading: string, romaji: string, meaning: string, audioUrl?: string | null, hasAudio?: boolean}[]>([]);
  const [wordType, setWordType] = useState('');
  
  const [duplicateWarning, setDuplicateWarning] = useState(false);
  const [isGeneratingAI, setIsGeneratingAI] = useState(false);

  useEffect(() => {
    if (kanji.trim() && deck.some(card => card.kanji.trim().toLowerCase() === kanji.trim().toLowerCase())) {
      setDuplicateWarning(true);
    } else {
      setDuplicateWarning(false);
    }
  }, [kanji, deck]);

  
  const autoFillAI = async () => {
    if (!kanji.trim()) {
      notify.warning('Vui lòng nhập từ tiếng Nhật vào ô Kanji (Từ vựng) trước khi dùng AI tự động điền.');
      return;
    }
    
    try {
      setIsGeneratingAI(true);
      let res: Response | null = null;
      let data: any = null;

      // Try up to 2 attempts for transient network/5xx errors; stop immediately on 429/4xx
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          res = await fetch(getApiEndpoint('/api/generate-vocab'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word: kanji.trim() })
          });
          const parsed = await safeFetchJson(res);
          data = parsed.data || { error: parsed.error };
          if (parsed.ok) {
            break;
          }
          if (res.status === 429 || res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
            break;
          }
        } catch (fetchErr) {
          if (attempt === 2) throw fetchErr;
        }

        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 900));
        }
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

      if (data.reading) setReading(data.reading);
      if (data.romaji) setRomaji(data.romaji);
      if (data.meaning) setMeaning(data.meaning);
      if (data.sinoVietnamese !== undefined) setSinoVietnamese(data.sinoVietnamese);
      if (data.kanjiExplanation !== undefined) setKanjiExplanation(data.kanjiExplanation);
      if (data.examples && Array.isArray(data.examples) && data.examples.length > 0) {
        setExamples(data.examples.map((ex: any) => ({
          sentence: ex.sentence || '',
          reading: ex.reading || '',
          romaji: ex.romaji || '',
          translation: ex.translation || ''
        })));
      }
      if (data.wordType) {
        setWordType(data.wordType);
      }

      let rawForms = (data.forms && Array.isArray(data.forms)) ? data.forms.map((f: any) => ({
        name: f.name || '',
        value: f.value || '',
        reading: f.reading || '',
        romaji: f.romaji || '',
        meaning: f.meaning || ''
      })) : [];

      const completeForms = ensureCompleteForms({
        word: kanji.trim() || data.kanji || '',
        reading: data.reading || reading,
        romaji: data.romaji || romaji,
        meaning: data.meaning || meaning,
        wordType: data.wordType || wordType,
        forms: rawForms
      });

      setForms(completeForms);
    } catch (err: any) {
      if (err?.status === 429 || err?.code === 'QUOTA_EXHAUSTED') {
        console.warn('[AI Quota]', err?.message);
        notify.warning(err?.message || 'Đã hết hạn mức của gemini-4-hydrogen.');
      } else {
        console.warn('[AI AutoFill]', err?.message || err);
        notify.error(err?.message || 'Có lỗi xảy ra khi dùng AI.');
      }
    } finally {
      setIsGeneratingAI(false);
    }
  };

  const handleWordTypeChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newWordType = e.target.value;
    setWordType(newWordType);
    if (newWordType.includes('Động từ')) {
      if (forms.length === 0) {
        setForms([
          { name: 'Thể từ điển (thể る)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể lịch sự (thể ます)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể て', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể quá khứ (thể た)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể phủ định (thể ない)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể quá khứ phủ định (thể なかった)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể khả năng', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể khả năng (phủ định)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể khả năng (quá khứ phủ định)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể điều kiện (thể ば/たら)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể ý chí (thể よう)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể mệnh lệnh', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể cấm chỉ (thể な)', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể sai khiến', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể bị động', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể bị động sai khiến', value: '', reading: '', romaji: '', meaning: '' },
          { name: 'Thể muốn (thể たい)', value: '', reading: '', romaji: '', meaning: '' }
        ]);
      }
    } else if (newWordType === 'Danh từ') {
      if (forms.length === 0) {
        const rootK = kanji.trim();
        const rootR = reading.trim();
        const rootRom = romaji.trim();
        const rootM = meaning.trim();
        setForms([
          { name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `là ${rootM}` : '' },
          { name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `là ${rootM} (lịch sự)` : '' },
          { name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không phải là ${rootM}` : '' },
          { name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không phải là ${rootM} (lịch sự)` : '' },
          { name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã là ${rootM}` : '' },
          { name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã là ${rootM} (lịch sự)` : '' },
          { name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không phải là ${rootM}` : '' },
          { name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không phải là ${rootM} (lịch sự)` : '' },
          { name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `là ${rootM} và...` : '' }
        ]);
      }
    } else if (newWordType === 'Tính từ na') {
      if (forms.length === 0) {
        const rootK = kanji.trim();
        const rootR = reading.trim();
        const rootRom = romaji.trim();
        const rootM = meaning.trim();
        setForms([
          { name: 'Khẳng định hiện tại (thể ngắn - だ)', value: rootK ? `${rootK}だ` : '', reading: rootR ? `${rootR}だ` : '', romaji: rootRom ? `${rootRom} da` : '', meaning: rootM ? `(thể ngắn) ${rootM}` : '' },
          { name: 'Khẳng định hiện tại (thể lịch sự - です)', value: rootK ? `${rootK}です` : '', reading: rootR ? `${rootR}です` : '', romaji: rootRom ? `${rootRom} desu` : '', meaning: rootM ? `(thể lịch sự) ${rootM}` : '' },
          { name: 'Bổ nghĩa danh từ (thể な)', value: rootK ? `${rootK}な` : '', reading: rootR ? `${rootR}な` : '', romaji: rootRom ? `${rootRom} na` : '', meaning: rootM ? `(bổ nghĩa) ${rootM}` : '' },
          { name: 'Phủ định hiện tại (thể ngắn - ではない)', value: rootK ? `${rootK}ではない` : '', reading: rootR ? `${rootR}ではない` : '', romaji: rootRom ? `${rootRom} dewa nai` : '', meaning: rootM ? `không ${rootM}` : '' },
          { name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: rootK ? `${rootK}ではありません` : '', reading: rootR ? `${rootR}ではありません` : '', romaji: rootRom ? `${rootRom} dewa arimasen` : '', meaning: rootM ? `không ${rootM} (lịch sự)` : '' },
          { name: 'Quá khứ khẳng định (thể ngắn - だった)', value: rootK ? `${rootK}だった` : '', reading: rootR ? `${rootR}だった` : '', romaji: rootRom ? `${rootRom} datta` : '', meaning: rootM ? `đã ${rootM}` : '' },
          { name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: rootK ? `${rootK}でした` : '', reading: rootR ? `${rootR}でした` : '', romaji: rootRom ? `${rootRom} deshita` : '', meaning: rootM ? `đã ${rootM} (lịch sự)` : '' },
          { name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: rootK ? `${rootK}ではなかった` : '', reading: rootR ? `${rootR}ではなかった` : '', romaji: rootRom ? `${rootRom} dewa nakatta` : '', meaning: rootM ? `đã không ${rootM}` : '' },
          { name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: rootK ? `${rootK}ではありませんでした` : '', reading: rootR ? `${rootR}ではありませんでした` : '', romaji: rootRom ? `${rootRom} dewa arimasen deshita` : '', meaning: rootM ? `đã không ${rootM} (lịch sự)` : '' },
          { name: 'Thể て (thể nối - で)', value: rootK ? `${rootK}で` : '', reading: rootR ? `${rootR}で` : '', romaji: rootRom ? `${rootRom} de` : '', meaning: rootM ? `${rootM} và...` : '' }
        ]);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!kanji.trim() || !meaning.trim()) {
      notify.warning("Vui lòng điền đầy đủ Kanji (Từ vựng) và Ý nghĩa!");
      return;
    }
    
    if (deck.some(card => card.kanji.trim().toLowerCase() === kanji.trim().toLowerCase())) {
      notify.warning("Từ này đã tồn tại trong Kho từ vựng! Không thể thêm từ trùng lặp.");
      return;
    }
    
    // Filter out empty examples
    const validExamples = examples.filter(ex => ex.sentence.trim() || ex.translation.trim()).map(ex => ({
      id: crypto.randomUUID(),
      sentence: ex.sentence.trim(),
      reading: ex.reading.trim(),
      romaji: ex.romaji.trim(),
      translation: ex.translation.trim()
    }));

    const validForms = forms.filter(f => f.name.trim() && f.value.trim()).map(f => ({
      id: crypto.randomUUID(),
      name: f.name.trim(), reading: String(f.reading || "").trim(), romaji: String(f.romaji || "").trim(), meaning: String(f.meaning || "").trim(),
      value: f.value.trim()
    }));
    
    onAdd(
      kanji.trim(), reading.trim(), meaning.trim(), sinoVietnamese.trim(), 
      validExamples.length > 0 ? validExamples : undefined, 
      wordType, kanjiExplanation.trim(), romaji.trim(), 
      validForms.length > 0 ? validForms : undefined,
      audioUrl, !!audioUrl
    );
    setKanji('');
    setReading('');
    setRomaji('');
    setSinoVietnamese('');
    setKanjiExplanation('');
    setMeaning('');
    setExamples([{ sentence: '', reading: '', romaji: '', translation: '' }]);
    setForms([]);
    setWordType('');
    setAudioUrl(null);
  };

  const addExampleField = () => {
    setExamples([{ sentence: '', reading: '', romaji: '', translation: '' }, ...examples]);
  };

  const removeExampleField = (index: number) => {
    const newExamples = [...examples];
    newExamples.splice(index, 1);
    if (newExamples.length === 0) {
      newExamples.push({ sentence: '', reading: '', romaji: '', translation: '' });
    }
    setExamples(newExamples);
  };

  const updateExample = (index: number, field: string, value: any) => {
    setExamples(prev => {
      const newExamples = [...prev];
      newExamples[index] = { ...newExamples[index], [field]: value };
      return newExamples;
    });
  };

  return (
    <div className="max-w-xl mx-auto py-4 sm:py-8 px-2 sm:px-4">
      <div className="mb-8 text-center">
        <h2 className="text-2xl font-serif text-theme-accent mb-2 tracking-widest uppercase">Thêm từ mới</h2>
        <p className="text-[10px] uppercase tracking-[0.2em] opacity-50">Bổ sung Kanji vào danh sách học của bạn</p>
      </div>
      
      <form onSubmit={handleSubmit} className="bg-theme-panel p-4 sm:p-8 border border-theme-subtle flex flex-col gap-5 sm:gap-6 rounded-xl">
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Kanji (Từ vựng) <span className="text-[#8b0000]">*</span></label>
          <div className="flex flex-col sm:flex-row gap-2">
            <input 
              type="text" 
              required
              value={kanji}
              onChange={e => setKanji(e.target.value)}
              className={`flex-1 px-4 sm:px-5 py-3 sm:py-4 bg-theme-base border ${duplicateWarning ? 'border-red-500' : 'border-theme-subtle'} focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-2xl font-serif text-center`}
              placeholder="語"
            />
            <button
              type="button"
              onClick={autoFillAI}
              disabled={isGeneratingAI || !kanji.trim()}
              className="px-4 py-3 sm:py-4 bg-theme-accent text-theme-inverted font-bold text-xs tracking-wider disabled:opacity-50 hover:opacity-90 transition-opacity whitespace-nowrap cursor-pointer min-h-[44px]"
            >
              {isGeneratingAI ? 'ĐANG TẠO...' : 'AI TỰ ĐỘNG ĐIỀN'}
            </button>
          </div>
          {duplicateWarning && (
            <div className="mt-3 flex items-center justify-between p-3 bg-red-500/10 border border-red-500/30 rounded text-red-500 text-sm">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                <span>Từ này đã có trong Kho từ vựng!</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigateToWord && onNavigateToWord(kanji.trim())}
                className="px-3 py-1 bg-red-500 text-white rounded text-xs font-bold hover:bg-red-600 transition-colors"
              >
                Xem lại
              </button>
            </div>
          )}
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Cách đọc (Kunyomi / Onyomi)</label>
          <input 
            type="text" 
            value={reading}
            onChange={e => setReading(e.target.value)}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-serif italic text-center"
            placeholder="go, kataru"
          />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Romaji</label>
          <input 
            type="text" 
            value={romaji}
            onChange={e => setRomaji(e.target.value)}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-serif italic text-center"
            placeholder="Romaji"
          />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Từ loại</label>
          <select
            value={wordType}
            onChange={handleWordTypeChange}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-center"
          >
            <option value="">-- Chọn từ loại --</option>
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
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Hán Việt</label>
          <input 
            type="text" 
            value={sinoVietnamese}
            onChange={e => setSinoVietnamese(e.target.value)}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-accent font-serif uppercase tracking-widest text-center"
            placeholder="NGỘ"
          />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Giải thích Hán tự (Bản chất)</label>
          <textarea 
            value={kanjiExplanation}
            onChange={e => setKanjiExplanation(e.target.value)}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-sans text-sm"
            placeholder="Giải thích nguồn gốc, cách nhớ chữ Hán..."
            rows={3}
          />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Ý nghĩa (Tiếng Việt) <span className="text-[#8b0000]">*</span></label>
          <input 
            type="text" 
            required
            value={meaning}
            onChange={e => setMeaning(e.target.value)}
            className="w-full px-5 py-3 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-serif uppercase tracking-widest text-center"
            placeholder="NGÔN NGỮ"
          />
        </div>
        <div>
          <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80 mb-2">Âm thanh phát âm</label>
          <AudioUpload 
            audioUrl={audioUrl} 
            onAudioChange={setAudioUrl} 
          />
        </div>
        
        {(() => {
          const isVerbs = wordType?.includes('Động từ');
          const isAdjectivesOrNoun = wordType === 'Danh từ' || wordType === 'Tính từ i' || wordType === 'Tính từ na';
          const isFormsEnabled = isVerbs || isAdjectivesOrNoun;
          const formsLabel = isVerbs ? 'Các thể' : 'Các thì';
          const formsNamePlaceholder = isVerbs ? 'Tên thể (ví dụ: Thể て)' : 'Tên thì (ví dụ: Quá khứ)';
          const formsValuePlaceholder = isVerbs ? 'Sau khi chia (ví dụ: 教えて)' : 'Sau khi chia (ví dụ: だった)';

          if (!isFormsEnabled) return null;

          return (
            <div className="pt-4 border-t border-theme-subtle">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80">{formsLabel}</label>
                  
                </div>
                <button 
                  type="button" 
                  onClick={() => setForms([...forms, { name: '', value: '', reading: '', romaji: '', meaning: '' }])}
                  className="p-1.5 rounded-sm bg-theme-accent/10 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted transition-colors"
                  title="Thêm thể"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-col gap-4">
                {forms.map((f, index) => (
                  <div key={index} className="relative flex flex-col sm:flex-row gap-2 sm:gap-4 p-4 border border-theme-subtle/50 rounded-lg bg-theme-panel/30">
                    <div className="flex-1 space-y-2">
                      <input 
                        type="text" 
                        value={f.name}
                        onChange={e => {
                          const newForms = [...forms];
                          newForms[index].name = e.target.value;
                          setForms(newForms);
                        }}
                        className="w-full px-4 py-2 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm font-bold"
                        placeholder={formsNamePlaceholder}
                      />
                      <input 
                        type="text" 
                        value={f.value}
                        onChange={e => {
                          const newForms = [...forms];
                          newForms[index].value = e.target.value;
                          setForms(newForms);
                        }}
                        className="w-full px-4 py-2 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm"
                        placeholder={formsValuePlaceholder}
                      />
                    </div>
                    <div className="flex-1 space-y-2">
                      <input 
                        type="text" 
                        value={f.reading || ''}
                        onChange={e => {
                          const newForms = [...forms];
                          newForms[index].reading = e.target.value;
                          setForms(newForms);
                        }}
                        className="w-full px-4 py-2 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm"
                        placeholder="Phát âm (Hiragana)"
                      />
                      <input 
                        type="text" 
                        value={f.romaji || ''}
                        onChange={e => {
                          const newForms = [...forms];
                          newForms[index].romaji = e.target.value;
                          setForms(newForms);
                        }}
                        className="w-full px-4 py-2 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm"
                        placeholder="Phát âm (Romaji)"
                      />
                      <input 
                        type="text" 
                        value={f.meaning || ''}
                        onChange={e => {
                          const newForms = [...forms];
                          newForms[index].meaning = e.target.value;
                          setForms(newForms);
                        }}
                        className="w-full px-4 py-2 bg-theme-base border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm"
                        placeholder="Nghĩa (Tiếng Việt)"
                      />
                      <AudioUpload 
                        audioUrl={f.audioUrl} 
                        onAudioChange={(url) => {
                          const newForms = [...forms];
                          newForms[index].audioUrl = url;
                          newForms[index].hasAudio = !!url;
                          setForms(newForms);
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const newForms = [...forms];
                        newForms.splice(index, 1);
                        setForms(newForms);
                      }}
                      className="absolute top-2 right-2 p-1 rounded-full bg-theme-panel text-theme-primary/50 hover:text-red-500 hover:bg-red-500/10 transition-colors"
                      title="Xóa thể"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        <div className="pt-4 border-t border-theme-subtle">
          <div className="flex items-center justify-between mb-4">
            <label className="block text-[11px] uppercase tracking-[0.2em] text-theme-accent opacity-80">Các ví dụ (Tiếng Nhật - Tiếng Việt)</label>
            <button 
              type="button" 
              onClick={addExampleField}
              className="p-1.5 rounded-sm bg-theme-accent/10 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted transition-colors"
              title="Thêm ví dụ"
            >
              <Plus className="w-4 h-4" />
            </button>
          </div>
          
          <div className="flex flex-col gap-4">
            {examples.map((ex, index) => (
              <div key={index} className="relative p-4 pt-10 sm:pt-4 border border-theme-subtle bg-theme-base-alt rounded-lg">
                <button
                  type="button"
                  onClick={() => removeExampleField(index)}
                  className="absolute top-2 right-2 p-2 rounded-full bg-theme-panel border border-theme-subtle text-theme-primary/50 hover:text-red-500 transition-colors cursor-pointer"
                  title="Xóa ví dụ"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                <div className="flex flex-col gap-3 sm:pr-8">
                  <input 
                    type="text" 
                    value={ex.sentence}
                    onChange={e => updateExample(index, 'sentence', e.target.value)}
                    className="w-full px-4 py-2.5 bg-theme-panel border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-light text-center rounded-md"
                    placeholder="Câu ví dụ (Tiếng Nhật)"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <input 
                      type="text" 
                      value={ex.reading}
                      onChange={e => updateExample(index, 'reading', e.target.value)}
                      className="w-full px-4 py-2.5 bg-theme-panel border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm font-serif italic text-center rounded-md"
                      placeholder="Hiragana"
                    />
                    <input 
                      type="text" 
                      value={ex.romaji}
                      onChange={e => updateExample(index, 'romaji', e.target.value)}
                      className="w-full px-4 py-2.5 bg-theme-panel border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary text-sm font-serif italic text-center rounded-md"
                      placeholder="Romaji"
                    />
                  </div>
                  <input 
                    type="text" 
                    value={ex.translation}
                    onChange={e => updateExample(index, 'translation', e.target.value)}
                    className="w-full px-4 py-2.5 bg-theme-panel border border-theme-subtle focus:outline-none focus:border-theme-accent transition-colors text-theme-primary font-light text-center rounded-md"
                    placeholder="Dịch nghĩa (Tiếng Việt)"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
        <button 
          type="submit"
          disabled={!kanji.trim() || !meaning.trim()}
          className="mt-4 bg-theme-accent hover:bg-theme-accent-hover text-theme-inverted disabled:bg-theme-base-alt disabled:text-theme-primary/40 disabled:border-theme-subtle border border-theme-accent py-4 rounded-xl uppercase tracking-[0.2em] text-xs font-bold transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] cursor-pointer disabled:cursor-not-allowed"
        >
          Thêm vào danh sách
        </button>
      </form>
    </div>
  );
}
