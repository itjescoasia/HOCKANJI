import React from 'react';
import { KanjiCard } from '../types';
import { Plus, X, Check } from 'lucide-react';
import { getApiEndpoint } from '../utils/playTTS';
import { safeFetchJson } from '../utils/safeFetch';
import { ensureCompleteForms } from '../utils/verbConjugation';
import { notify } from '../utils/feedback';

interface ReviewEditFormProps {
  editForm: Partial<KanjiCard>;
  setEditForm: (form: Partial<KanjiCard>) => void;
  onSave: () => void;
  onCancel: () => void;
}

export default function ReviewEditForm({ editForm, setEditForm, onSave, onCancel }: ReviewEditFormProps) {
  const [isGeneratingAI, setIsGeneratingAI] = React.useState(false);

  const autoFillAI = async () => {
    if (!editForm.kanji?.trim()) {
      notify.warning('Vui lòng nhập từ tiếng Nhật vào ô Kanji (Từ vựng) trước khi dùng AI tự động điền.');
      return;
    }
    
    try {
      setIsGeneratingAI(true);
      let res: Response | null = null;
      let data: any = null;

      // Try up to 2 attempts with a short backoff for transient server or network glitches
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          res = await fetch(getApiEndpoint('/api/generate-vocab'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word: editForm.kanji.trim() })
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

      // Process forms and guarantee complete forms (including 寝なかった, 眠らなかった, 朝だ, etc.)
      let incomingForms = Array.isArray(data.forms) ? data.forms.map((f: any) => ({
        ...f,
        id: f.id || crypto.randomUUID()
      })) : (editForm.forms || []);

      incomingForms = ensureCompleteForms({
        word: editForm.kanji.trim() || data.kanji || '',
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

      setEditForm({
        ...editForm,
        reading: data.reading !== undefined ? data.reading : editForm.reading,
        romaji: data.romaji !== undefined ? data.romaji : editForm.romaji,
        meaning: data.meaning !== undefined ? data.meaning : editForm.meaning,
        sinoVietnamese: data.sinoVietnamese !== undefined ? data.sinoVietnamese : editForm.sinoVietnamese,
        kanjiExplanation: data.kanjiExplanation !== undefined ? data.kanjiExplanation : editForm.kanjiExplanation,
        wordType: data.wordType !== undefined ? data.wordType : editForm.wordType,
        forms: incomingForms,
        examples: incomingExamples
      });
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

  return (
    <div className="w-full bg-theme-panel border border-theme-subtle p-4 sm:p-8 rounded-3xl shadow-2xl flex flex-col overflow-hidden max-h-[88dvh]">
      <div className="flex justify-between items-center mb-4 sm:mb-6 shrink-0 border-b border-theme-subtle/60 pb-3 sm:pb-4">
        <h2 className="text-lg sm:text-xl font-serif text-theme-primary font-bold tracking-tight">Chỉnh sửa từ vựng</h2>
        <button onClick={onCancel} className="p-2 rounded-xl text-theme-primary/50 hover:text-theme-primary hover:bg-theme-hover transition-colors cursor-pointer">
          <X className="w-5 h-5" />
        </button>
      </div>
      
      <div className="flex-1 overflow-y-auto flex flex-col gap-4 pr-1">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Kanji / Từ Vựng</label>
            <div className="flex flex-col sm:flex-row gap-2">
            <input 
              value={editForm.kanji || ''} 
              onChange={e => setEditForm({...editForm, kanji: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent font-serif text-lg"
            />
            <button
              type="button"
              onClick={autoFillAI}
              disabled={isGeneratingAI || !editForm.kanji?.trim()}
              className="px-3.5 py-2.5 bg-theme-accent text-theme-inverted font-bold text-[10px] tracking-wider rounded-xl disabled:opacity-50 hover:brightness-110 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] whitespace-nowrap cursor-pointer shadow-xs min-h-[42px]"
            >
              {isGeneratingAI ? 'ĐANG TẠO...' : 'AI TỰ ĐỘNG ĐIỀN'}
            </button>
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Hán Việt</label>
            <input 
              value={editForm.sinoVietnamese || ''} 
              onChange={e => setEditForm({...editForm, sinoVietnamese: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent"
              placeholder="VD: KIM NHẬT"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Cách đọc (Hiragana)</label>
            <input 
              value={editForm.reading || ''} 
              onChange={e => setEditForm({...editForm, reading: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent font-serif"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Romaji</label>
            <input 
              value={editForm.romaji || ''} 
              onChange={e => setEditForm({...editForm, romaji: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent font-mono text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Ý nghĩa (Tiếng Việt)</label>
            <input 
              value={editForm.meaning || ''} 
              onChange={e => setEditForm({...editForm, meaning: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent font-medium"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Loại từ</label>
            <input 
              value={editForm.wordType || ''} 
              onChange={e => setEditForm({...editForm, wordType: e.target.value})}
              className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary px-3.5 py-2.5 focus:outline-none focus:border-theme-accent"
              placeholder="VD: Danh từ, Động từ nhóm 1..."
            />
          </div>
        </div>
        
        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] uppercase font-bold tracking-widest text-theme-primary/60">Giải thích Kanji &amp; Ghi nhớ</label>
          <textarea 
            value={editForm.kanjiExplanation || ''} 
            onChange={e => setEditForm({...editForm, kanjiExplanation: e.target.value})}
            rows={2}
            className="w-full bg-theme-base-alt border border-theme-subtle rounded-xl text-theme-primary p-3 focus:outline-none focus:border-theme-accent text-sm"
          />
        </div>

        <div className="mt-4 pt-4 border-t border-theme-subtle">
          <div className="flex items-center justify-between mb-2">
            <label className="text-[10px] uppercase tracking-widest text-theme-accent opacity-80">Các ví dụ</label>
            <button 
              type="button" 
              onClick={() => {
                const newExamples = editForm.examples ? [...editForm.examples] : [];
                newExamples.unshift({ id: crypto.randomUUID(), sentence: '', reading: '', romaji: '', translation: '' });
                setEditForm({...editForm, examples: newExamples});
              }}
              className="p-1 rounded-sm bg-theme-accent/10 text-theme-accent hover:bg-theme-accent hover:text-theme-inverted transition-colors flex items-center gap-1 text-[10px]"
            >
              <Plus className="w-3 h-3" />
              <span>Thêm</span>
            </button>
          </div>
          
          <div className="flex flex-col gap-3">
            {editForm.examples?.map((ex, index) => (
              <div key={ex.id || index} className="relative p-3 border border-theme-subtle bg-theme-base/50 rounded-sm flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const newExamples = [...(editForm.examples || [])];
                    newExamples.splice(index, 1);
                    setEditForm({...editForm, examples: newExamples});
                  }}
                  className="absolute top-2 right-2 p-1 text-theme-primary/40 hover:text-red-500"
                >
                  <X className="w-4 h-4" />
                </button>
                
                <input 
                  value={ex.sentence || ''} 
                  onChange={e => {
                    const newExamples = [...(editForm.examples || [])];
                    newExamples[index] = { ...newExamples[index], sentence: e.target.value };
                    setEditForm({...editForm, examples: newExamples});
                  }}
                  className="w-full bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent pr-8"
                  placeholder="Câu ví dụ (Tiếng Nhật)"
                />
                
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input 
                    value={ex.reading || ''} 
                    onChange={e => {
                      const newExamples = [...(editForm.examples || [])];
                      newExamples[index] = { ...newExamples[index], reading: e.target.value };
                      setEditForm({...editForm, examples: newExamples});
                    }}
                    className="w-full bg-theme-base-alt border border-theme-subtle text-[11px] text-theme-primary px-2 py-1.5 focus:outline-none focus:border-theme-accent italic"
                    placeholder="Hiragana"
                  />
                  <input 
                    value={ex.romaji || ''} 
                    onChange={e => {
                      const newExamples = [...(editForm.examples || [])];
                      newExamples[index] = { ...newExamples[index], romaji: e.target.value };
                      setEditForm({...editForm, examples: newExamples});
                    }}
                    className="w-full bg-theme-base-alt border border-theme-subtle text-[11px] text-theme-primary px-2 py-1.5 focus:outline-none focus:border-theme-accent italic"
                    placeholder="Romaji"
                  />
                </div>
                
                <input 
                  value={ex.translation || ''} 
                  onChange={e => {
                    const newExamples = [...(editForm.examples || [])];
                    newExamples[index] = { ...newExamples[index], translation: e.target.value };
                    setEditForm({...editForm, examples: newExamples});
                  }}
                  className="w-full bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary px-3 py-2 focus:outline-none focus:border-theme-accent"
                  placeholder="Dịch nghĩa (Tiếng Việt)"
                />
              </div>
            ))}
          </div>
        </div>
      </div>
      
      <div className="mt-6 pt-4 border-t border-theme-subtle/60 shrink-0">
        <button 
          onClick={onSave}
          disabled={!editForm.kanji || !editForm.meaning}
          className="w-full bg-theme-accent text-theme-inverted py-3.5 rounded-xl uppercase tracking-wider text-xs font-bold hover:brightness-110 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer shadow-md"
        >
          <Check className="w-4 h-4" />
          <span>Lưu thay đổi</span>
        </button>
      </div>
    </div>
  );
}
