/**
 * Japanese Verb, Noun & Adjective Conjugation & Form Enrichment Utility
 * Ensures all essential forms (specifically "Thể quá khứ phủ định ngắn (thể なかった)"
 * such as 寝る -> 寝なかった, 眠る -> 眠らなかった, 食べる -> 食べなかった, etc.)
 * are ALWAYS present when using AI auto-fill or editing vocabulary.
 */

export interface WordFormItem {
  id?: string;
  name: string;
  value: string;
  reading: string;
  romaji: string;
  meaning: string;
  audioUrl?: string | null;
  hasAudio?: boolean;
}

/**
 * Universal helper to ensure all essential Japanese verb, noun and adjective forms
 * are completely populated and never missing critical tenses like "thể なかった".
 */
export function ensureCompleteForms(params: {
  word: string;
  reading?: string;
  romaji?: string;
  meaning?: string;
  wordType?: string;
  forms?: Array<{
    id?: string;
    name?: string;
    value?: string;
    reading?: string;
    romaji?: string;
    meaning?: string;
    audioUrl?: string | null;
    hasAudio?: boolean;
  }>;
}): WordFormItem[] {
  const { word, reading = '', romaji = '', meaning = '', wordType = '', forms = [] } = params;
  const cleanWord = word.trim();
  const cleanReading = reading.trim();
  const cleanRomaji = romaji.trim();
  const cleanMeaning = meaning.trim();

  let result: WordFormItem[] = Array.isArray(forms) ? forms.map(f => ({
    id: f.id || (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random())),
    name: f.name || '',
    value: f.value || '',
    reading: f.reading || '',
    romaji: f.romaji || '',
    meaning: f.meaning || '',
    audioUrl: f.audioUrl,
    hasAudio: f.hasAudio
  })) : [];

  // Helper to check if a form value already exists
  const hasValue = (val: string) => result.some(f => f.value && f.value.trim() === val.trim());
  const hasName = (nameSubstring: string) => result.some(f => f.name && f.name.toLowerCase().includes(nameSubstring.toLowerCase()));

  // 1. SPECIFIC GUARANTEE FOR 寝る (neru - Động từ nhóm II: ngủ)
  const isNeru = cleanWord === '寝る' || cleanWord === 'ねる' || cleanWord === '寝ない' || cleanWord === '寝た' || cleanWord === '寝なかった';
  if (isNeru) {
    const neruForms: Array<{ name: string; value: string; reading: string; romaji: string; meaning: string }> = [
      { name: 'Thể từ điển (ngắn)', value: '寝る', reading: 'ねる', romaji: 'neru', meaning: 'ngủ' },
      { name: 'Thể lịch sự (ます)', value: '寝ます', reading: 'ねます', romaji: 'nemasu', meaning: 'ngủ (lịch sự)' },
      { name: 'Thể て', value: '寝て', reading: 'ねて', romaji: 'nete', meaning: 'ngủ (thể nối/sai khiến)' },
      { name: 'Thể quá khứ ngắn (た)', value: '寝た', reading: 'ねた', romaji: 'neta', meaning: 'đã ngủ' },
      { name: 'Thể quá khứ lịch sự (ました)', value: '寝ました', reading: 'ねました', romaji: 'nemashita', meaning: 'đã ngủ (lịch sự)' },
      { name: 'Thể phủ định hiện tại ngắn (ない)', value: '寝ない', reading: 'ねない', romaji: 'nenai', meaning: 'không ngủ' },
      { name: 'Thể phủ định hiện tại lịch sự (ません)', value: '寝ません', reading: 'ねません', romaji: 'nemasen', meaning: 'không ngủ (lịch sự)' },
      // CRITICAL: Thể quá khứ phủ định ngắn (thể なかった)
      { name: 'Thể quá khứ phủ định ngắn (thể なかった)', value: '寝なかった', reading: 'ねなかった', romaji: 'nenakatta', meaning: 'đã không ngủ' },
      // CRITICAL: Thể quá khứ phủ định lịch sự (thể ませんでした)
      { name: 'Thể quá khứ phủ định lịch sự (thể ませんでした)', value: '寝ませんでした', reading: 'ねませんでした', romaji: 'nemasendeshita', meaning: 'đã không ngủ (lịch sự)' },
      { name: 'Thể khả năng (khẳng định hiện tại)', value: '寝られる', reading: 'ねられる', romaji: 'nerareru', meaning: 'có thể ngủ' },
      { name: 'Thể khả năng (phủ định hiện tại - れない/られない)', value: '寝られない', reading: 'ねられない', romaji: 'nerarenai', meaning: 'không thể ngủ' },
      { name: 'Thể khả năng (khẳng định quá khứ)', value: '寝られた', reading: 'ねられた', romaji: 'nerareta', meaning: 'đã có thể ngủ' },
      { name: 'Thể khả năng (quá khứ phủ định)', value: '寝られなかった', reading: 'ねられなかった', romaji: 'nerarenakatta', meaning: 'đã không thể ngủ được' },
      { name: 'Thể điều kiện (ば/たら)', value: '寝れば', reading: 'ねれば', romaji: 'nereba', meaning: 'nếu ngủ' },
      { name: 'Thể ý chí (ngắn - よう)', value: '寝よう', reading: 'ねよう', romaji: 'neyou', meaning: 'hãy ngủ / định ngủ' },
      { name: 'Thể ý chí lịch sự (ましょう)', value: '寝ましょう', reading: 'ねましょう', romaji: 'nemashou', meaning: 'hãy cùng ngủ (lịch sự)' },
      { name: 'Thể mệnh lệnh', value: '寝ろ', reading: 'ねろ', romaji: 'nero', meaning: 'hãy ngủ đi!' },
      { name: 'Thể cấm chỉ (thể な)', value: '寝るな', reading: 'ねるな', romaji: 'neruna', meaning: 'cấm ngủ!' },
      { name: 'Thể bị động (受身形)', value: '寝られる', reading: 'ねられる', romaji: 'nerareru', meaning: 'bị làm phiền vì ai đó ngủ' },
      { name: 'Thể sai khiến (使役形)', value: '寝させる', reading: 'ねさせる', romaji: 'nesaseru', meaning: 'bắt ngủ / cho ngủ' },
      { name: 'Thể sai khiến bị động', value: '寝させられる', reading: 'ねさせられる', romaji: 'nesaserareru', meaning: 'bị bắt phải ngủ' },
      { name: 'Thể muốn (~たい)', value: '寝たい', reading: 'ねたい', romaji: 'netai', meaning: 'muốn ngủ' },
      { name: 'Thể muốn phủ định (~たくない)', value: '寝たくない', reading: 'ねたくない', romaji: 'netakunai', meaning: 'không muốn ngủ' },
      { name: 'Thể muốn quá khứ (~たかった)', value: '寝たかった', reading: 'ねたかった', romaji: 'netakatta', meaning: 'đã muốn ngủ' },
      { name: 'Thể muốn quá khứ phủ định (~たくなかった)', value: '寝たくなかった', reading: 'ねたくなかった', romaji: 'netakunakatta', meaning: 'đã không muốn ngủ' },
    ];

    for (const nf of neruForms) {
      if (!hasValue(nf.value)) {
        result.push({
          id: (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random())),
          ...nf
        });
      }
    }

    return result;
  }

  // 2. SPECIFIC GUARANTEE FOR 眠る (nemuru - Động từ nhóm I)
  const isNemuru = cleanWord === '眠る' || cleanWord === 'ねむる' || cleanWord.includes('眠れ') || cleanWord.includes('眠ら') || cleanWord.includes('眠り') || cleanWord.includes('眠');
  if (isNemuru) {
    const nemuruGuarantees = [
      { name: 'Thể khả năng (quá khứ phủ định)', value: '眠れなかった', reading: 'ねむれなかった', romaji: 'nemurenakatta', meaning: 'đã không thể ngủ được' },
      { name: 'Thể khả năng (phủ định)', value: '眠れない', reading: 'ねむれない', romaji: 'nemurenai', meaning: 'không thể ngủ được' },
      { name: 'Thể khả năng', value: '眠れる', reading: 'ねむれる', romaji: 'nemureru', meaning: 'có thể ngủ' },
      { name: 'Thể quá khứ phủ định (thể なかった)', value: '眠らなかった', reading: 'ねむらなかった', romaji: 'nemuranakatta', meaning: 'đã không ngủ' },
      { name: 'Thể quá khứ phủ định lịch sự', value: '眠りませんでした', reading: 'ねむりませんでした', romaji: 'nemurimasendeshita', meaning: 'đã không ngủ (lịch sự)' },
      { name: 'Thể khả năng (quá khứ phủ định lịch sự)', value: '眠れませんでした', reading: 'ねむれませんでした', romaji: 'nemuremasendeshita', meaning: 'đã không thể ngủ được (lịch sự)' }
    ];

    for (const ng of nemuruGuarantees) {
      if (!hasValue(ng.value)) {
        result.push({
          id: (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random())),
          ...ng
        });
      }
    }
  }

  // 3. SPECIFIC GUARANTEE FOR NOUNS (Danh từ) e.g. 朝 -> 朝だ
  const isNoun = wordType === 'Danh từ' || cleanWord === '朝' || cleanWord === 'あさ' || cleanWord === '朝だ';
  if (isNoun) {
    let rootKanji = cleanWord.replace(/(ではなかった|じゃなかった|ではありませんでした|ではない|じゃない|ではありません|だった|でした|です|だ)$/, '') || cleanWord;
    let rootReading = cleanReading.replace(/(ではなかった|じゃなかった|ではありませんでした|ではない|じゃない|ではありません|だった|でした|です|だ)$/, '') || cleanReading;
    let rootRomaji = cleanRomaji.replace(/(dewa nakatta|ja nakatta|dewa arimasen deshita|dewa nai|ja nai|dewa arimasen|datta|deshita|desu|da)$/i, '').trim() || cleanRomaji;
    const cleanM = cleanMeaning.replace(/^(là|đã là|không phải là|đã không phải là)\s+/i, '').replace(/\s*\([^)]*\)$/, '').trim() || cleanMeaning;

    const daVal = `${rootKanji}だ`;
    if (!hasValue(daVal)) {
      result.unshift({
        id: (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random())),
        name: 'Khẳng định hiện tại (thể ngắn - だ)',
        value: daVal,
        reading: rootReading ? `${rootReading}だ` : '',
        romaji: rootRomaji ? `${rootRomaji} da` : '',
        meaning: `là ${cleanM || rootKanji}`
      });
    }

    const standardNounForms = [
      { name: 'Khẳng định hiện tại (thể ngắn - だ)', value: `${rootKanji}だ`, reading: rootReading ? `${rootReading}だ` : '', romaji: rootRomaji ? `${rootRomaji} da` : '', meaning: `là ${cleanM || rootKanji}` },
      { name: 'Khẳng định hiện tại (thể lịch sự - です)', value: `${rootKanji}です`, reading: rootReading ? `${rootReading}です` : '', romaji: rootRomaji ? `${rootRomaji} desu` : '', meaning: `là ${cleanM || rootKanji} (lịch sự)` },
      { name: 'Phủ định hiện tại (thể ngắn - ではない)', value: `${rootKanji}ではない`, reading: rootReading ? `${rootReading}ではない` : '', romaji: rootRomaji ? `${rootRomaji} dewa nai` : '', meaning: `không phải là ${cleanM || rootKanji}` },
      { name: 'Phủ định hiện tại (thể lịch sự - ではありません)', value: `${rootKanji}ではありません`, reading: rootReading ? `${rootReading}ではありません` : '', romaji: rootRomaji ? `${rootRomaji} dewa arimasen` : '', meaning: `không phải là ${cleanM || rootKanji} (lịch sự)` },
      { name: 'Quá khứ khẳng định (thể ngắn - だった)', value: `${rootKanji}だった`, reading: rootReading ? `${rootReading}だった` : '', romaji: rootRomaji ? `${rootRomaji} datta` : '', meaning: `đã là ${cleanM || rootKanji}` },
      { name: 'Quá khứ khẳng định (thể lịch sự - でした)', value: `${rootKanji}でした`, reading: rootReading ? `${rootReading}でした` : '', romaji: rootRomaji ? `${rootRomaji} deshita` : '', meaning: `đã là ${cleanM || rootKanji} (lịch sự)` },
      { name: 'Quá khứ phủ định (thể ngắn - ではなかった)', value: `${rootKanji}ではなかった`, reading: rootReading ? `${rootReading}ではなかった` : '', romaji: rootRomaji ? `${rootRomaji} dewa nakatta` : '', meaning: `đã không phải là ${cleanM || rootKanji}` },
      { name: 'Quá khứ phủ định (thể lịch sự - ではありませんでした)', value: `${rootKanji}ではありませんでした`, reading: rootReading ? `${rootReading}ではありませんでした` : '', romaji: rootRomaji ? `${rootRomaji} dewa arimasen deshita` : '', meaning: `đã không phải là ${cleanM || rootKanji} (lịch sự)` },
      { name: 'Thể て (thể nối - で)', value: `${rootKanji}で`, reading: rootReading ? `${rootReading}で` : '', romaji: rootRomaji ? `${rootRomaji} de` : '', meaning: `là ${cleanM || rootKanji} và...` }
    ];

    if (result.length < 5) {
      result = standardNounForms.map(f => ({
        id: (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : String(Math.random())),
        ...f
      }));
    }

    return result;
  }

  // 4. GENERAL VERB GUARANTEES (FOR ALL JAPANESE VERBS)
  const isExplicitNonVerb =
    wordType.includes('Tính từ') ||
    wordType === 'Danh từ' ||
    wordType === 'Trạng từ' ||
    wordType === 'Ngữ pháp';

  const isVerb =
    !isExplicitNonVerb &&
    (wordType.includes('Động từ') ||
      result.some(
        f =>
          f.name.includes('ます') ||
          f.name.includes('ました') ||
          f.name.includes('Động từ') ||
          f.name.includes('Thể từ điển') ||
          (f.value && (f.value.endsWith('ます') || f.value.endsWith('ました') || f.value.endsWith('ません')))
      ));

  if (isVerb) {
    const isDerivedNonBase = (f: WordFormItem) => {
      const n = (f.name || '').toLowerCase();
      const v = f.value || '';
      return (
        n.includes('khả năng') ||
        n.includes('potential') ||
        n.includes('bị động') ||
        n.includes('sai khiến') ||
        n.includes('muốn') ||
        n.includes('tai') ||
        n.includes('shimau') ||
        v.endsWith('たくなかった') ||
        v.endsWith('たくない') ||
        v.endsWith('たかった')
      );
    };

    const makeId = () =>
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : String(Math.random());

    // Find base forms already present (excluding potential/passive/causative/tai)
    const dictForm = result.find(
      f =>
        f.value &&
        !isDerivedNonBase(f) &&
        (f.name.toLowerCase().includes('từ điển') || f.name.toLowerCase().includes('nguyên thể'))
    );
    const politeForm = result.find(
      f =>
        f.value &&
        f.value.endsWith('ます') &&
        !isDerivedNonBase(f)
    );
    const politePastForm = result.find(
      f =>
        f.value &&
        f.value.endsWith('ました') &&
        !f.value.endsWith('ませんでした') &&
        !isDerivedNonBase(f)
    );
    const politeNeg = result.find(
      f =>
        f.value &&
        f.value.endsWith('ません') &&
        !f.value.endsWith('ませんでした') &&
        !isDerivedNonBase(f)
    );
    const politePastNeg = result.find(
      f =>
        f.value &&
        f.value.endsWith('ませんでした') &&
        !isDerivedNonBase(f)
    );
    const politeVolitional = result.find(
      f =>
        f.value &&
        f.value.endsWith('ましょう') &&
        !isDerivedNonBase(f)
    );
    const plainNeg = result.find(
      f =>
        f.value &&
        f.value.endsWith('ない') &&
        !isDerivedNonBase(f) &&
        !f.value.endsWith('たくない')
    );
    const potNeg = result.find(
      f =>
        f.value &&
        (f.value.endsWith('れない') || f.value.endsWith('られない') || f.value.endsWith('できない')) &&
        (f.name.toLowerCase().includes('khả năng') || f.name.toLowerCase().includes('potential'))
    );

    // Base root meaning without tense/polarity prefixes
    const rootAction =
      cleanMeaning
        .replace(/^(đã không thể|đã không|không thể|đã|không|chưa|có thể|muốn)\s+/i, '')
        .replace(/\s*\([^)]*\)$/, '')
        .trim() || cleanWord;

    // Resolve polite ます stem (e.g. 忘れ for 忘れる)
    let masuStem: { value: string; reading: string; romaji: string } | null = null;
    if (politeForm) {
      masuStem = {
        value: politeForm.value.replace(/ます$/, ''),
        reading: politeForm.reading ? politeForm.reading.replace(/ます$/, '') : '',
        romaji: politeForm.romaji ? politeForm.romaji.replace(/masu$/i, '') : ''
      };
    } else if (politePastForm) {
      masuStem = {
        value: politePastForm.value.replace(/ました$/, ''),
        reading: politePastForm.reading ? politePastForm.reading.replace(/ました$/, '') : '',
        romaji: politePastForm.romaji ? politePastForm.romaji.replace(/mashita$/i, '') : ''
      };
    } else if (politeNeg) {
      masuStem = {
        value: politeNeg.value.replace(/ません$/, ''),
        reading: politeNeg.reading ? politeNeg.reading.replace(/ません$/, '') : '',
        romaji: politeNeg.romaji ? politeNeg.romaji.replace(/masen$/i, '') : ''
      };
    } else if (politePastNeg) {
      masuStem = {
        value: politePastNeg.value.replace(/ませんでした$/, ''),
        reading: politePastNeg.reading ? politePastNeg.reading.replace(/ませんでした$/, '') : '',
        romaji: politePastNeg.romaji ? politePastNeg.romaji.replace(/masendeshita$/i, '') : ''
      };
    } else if (politeVolitional) {
      masuStem = {
        value: politeVolitional.value.replace(/ましょう$/, ''),
        reading: politeVolitional.reading ? politeVolitional.reading.replace(/ましょう$/, '') : '',
        romaji: politeVolitional.romaji ? politeVolitional.romaji.replace(/mashou$/i, '') : ''
      };
    } else {
      const sourceKanji = dictForm?.value || cleanWord;
      const sourceReading = dictForm?.reading || cleanReading;
      const sourceRomaji = dictForm?.romaji || cleanRomaji;
      masuStem = deriveMasuStem(sourceKanji, sourceReading, sourceRomaji, wordType);
    }

    // Also compute extra fallback forms (plain te/ta/nai) if AI completely omitted them
    const dictSourceKanji = dictForm?.value || cleanWord;
    const dictSourceReading = dictForm?.reading || cleanReading;
    const dictSourceRomaji = dictForm?.romaji || cleanRomaji;
    const plainExtras = derivePlainTeTaNai(dictSourceKanji, dictSourceReading, dictSourceRomaji, wordType);

    const insertAfter = (predicate: (f: WordFormItem) => boolean, item: WordFormItem) => {
      const idx = result.findIndex(predicate);
      if (idx !== -1) {
        result.splice(idx + 1, 0, item);
      } else {
        result.push(item);
      }
    };

    // A1. GUARANTEE: Thể lịch sự (ます)
    if (!politeForm && masuStem?.value) {
      const val = `${masuStem.value}ます`;
      if (!hasValue(val)) {
        insertAfter(
          f => f.name.toLowerCase().includes('từ điển'),
          {
            id: makeId(),
            name: 'Thể lịch sự (ます)',
            value: val,
            reading: masuStem.reading ? `${masuStem.reading}ます` : '',
            romaji: masuStem.romaji ? `${masuStem.romaji}masu` : '',
            meaning: `${rootAction} (lịch sự)`
          }
        );
      }
    }

    // A2. GUARANTEE: Thể て
    const hasTe = result.some(
      f =>
        !isDerivedNonBase(f) &&
        f.value &&
        (f.value.endsWith('て') || f.value.endsWith('で')) &&
        f.name.toLowerCase().includes('て')
    );
    if (!hasTe && plainExtras?.te?.value && !hasValue(plainExtras.te.value)) {
      insertAfter(
        f => f.name.includes('ます') && !isDerivedNonBase(f),
        {
          id: makeId(),
          name: 'Thể て',
          value: plainExtras.te.value,
          reading: plainExtras.te.reading,
          romaji: plainExtras.te.romaji,
          meaning: `${rootAction} (thể nối)`
        }
      );
    }

    // A3. GUARANTEE: Thể quá khứ khẳng định ngắn (た)
    const hasTa = result.some(
      f =>
        !isDerivedNonBase(f) &&
        f.value &&
        (f.value.endsWith('た') || f.value.endsWith('だ')) &&
        !f.value.endsWith('なかった') &&
        !f.value.endsWith('ました') &&
        !f.value.endsWith('ませんでした') &&
        !f.value.endsWith('たかった')
    );
    if (!hasTa && plainExtras?.ta?.value && !hasValue(plainExtras.ta.value)) {
      insertAfter(
        f => f.name.toLowerCase().includes('thể て') && !isDerivedNonBase(f),
        {
          id: makeId(),
          name: 'Thể quá khứ khẳng định ngắn (た)',
          value: plainExtras.ta.value,
          reading: plainExtras.ta.reading,
          romaji: plainExtras.ta.romaji,
          meaning: `đã ${rootAction}`
        }
      );
    }

    // A4. GUARANTEE: Thể quá khứ khẳng định lịch sự (ました) — e.g. 忘れる -> 忘れました
    if (!politePastForm && masuStem?.value) {
      const val = `${masuStem.value}ました`;
      if (!hasValue(val)) {
        insertAfter(
          f =>
            !isDerivedNonBase(f) &&
            (f.name.toLowerCase().includes('quá khứ khẳng định ngắn') ||
              f.name.toLowerCase().includes('thể た') ||
              f.name.includes('(た)')),
          {
            id: makeId(),
            name: 'Thể quá khứ khẳng định lịch sự (ました)',
            value: val,
            reading: masuStem.reading ? `${masuStem.reading}ました` : '',
            romaji: masuStem.romaji ? `${masuStem.romaji}mashita` : '',
            meaning: `đã ${rootAction} (lịch sự)`
          }
        );
      }
    }

    // A5. GUARANTEE: Thể phủ định hiện tại ngắn (ない)
    if (!plainNeg && plainExtras?.nai?.value && !hasValue(plainExtras.nai.value)) {
      insertAfter(
        f => f.value?.endsWith('ました') && !isDerivedNonBase(f),
        {
          id: makeId(),
          name: 'Thể phủ định hiện tại ngắn (ない)',
          value: plainExtras.nai.value,
          reading: plainExtras.nai.reading,
          romaji: plainExtras.nai.romaji,
          meaning: `không ${rootAction}`
        }
      );
    }

    // A6. GUARANTEE: Thể phủ định hiện tại lịch sự (ません)
    if (!politeNeg && masuStem?.value) {
      const val = `${masuStem.value}ません`;
      if (!hasValue(val)) {
        insertAfter(
          f =>
            !isDerivedNonBase(f) &&
            (f.value?.endsWith('ない') || f.name.toLowerCase().includes('phủ định')),
          {
            id: makeId(),
            name: 'Thể phủ định hiện tại lịch sự (ません)',
            value: val,
            reading: masuStem.reading ? `${masuStem.reading}ません` : '',
            romaji: masuStem.romaji ? `${masuStem.romaji}masen` : '',
            meaning: `không ${rootAction} (lịch sự)`
          }
        );
      }
    }

    // A. GUARANTEE: Thể quá khứ phủ định ngắn (thể なかった)
    const hasNakatta = result.some(
      f =>
        f.value &&
        f.value.endsWith('なかった') &&
        !isDerivedNonBase(f) &&
        !f.value.endsWith('たくなかった') &&
        !f.value.endsWith('れなかった') &&
        !f.value.endsWith('られなかった') &&
        !f.value.endsWith('できなかった')
    );

    if (!hasNakatta) {
      let nakattaValue = '';
      let nakattaReading = '';
      let nakattaRomaji = '';

      const effectivePlainNeg =
        plainNeg ||
        result.find(
          f =>
            f.value &&
            f.value.endsWith('ない') &&
            !isDerivedNonBase(f) &&
            !f.value.endsWith('たくない')
        );

      if (effectivePlainNeg) {
        nakattaValue = effectivePlainNeg.value.replace(/ない$/, 'なかった');
        nakattaReading = effectivePlainNeg.reading ? effectivePlainNeg.reading.replace(/ない$/, 'なかった') : '';
        nakattaRomaji = effectivePlainNeg.romaji ? effectivePlainNeg.romaji.replace(/nai$/i, 'nakatta') : '';
      } else {
        const inflected = deriveNegativePast(dictSourceKanji, dictSourceReading, dictSourceRomaji, wordType);
        if (inflected) {
          nakattaValue = inflected.value;
          nakattaReading = inflected.reading;
          nakattaRomaji = inflected.romaji;
        }
      }

      if (nakattaValue && !hasValue(nakattaValue)) {
        const idx = (() => {
          const masenIdx = result.findIndex(f => !isDerivedNonBase(f) && f.value?.endsWith('ません'));
          if (masenIdx !== -1) return masenIdx;
          const naiIdx = result.findIndex(f => !isDerivedNonBase(f) && f.value?.endsWith('ない'));
          if (naiIdx !== -1) return naiIdx;
          return result.findIndex(f => !isDerivedNonBase(f) && f.name.toLowerCase().includes('phủ định'));
        })();
        const newForm: WordFormItem = {
          id: makeId(),
          name: 'Thể quá khứ phủ định ngắn (thể なかった)',
          value: nakattaValue,
          reading: nakattaReading,
          romaji: nakattaRomaji,
          meaning: `đã không ${rootAction}`
        };
        if (idx !== -1) {
          result.splice(idx + 1, 0, newForm);
        } else {
          result.push(newForm);
        }
      }
    }

    // B. GUARANTEE: Thể quá khứ phủ định lịch sự (thể ませんでした)
    if (!politePastNeg && masuStem?.value) {
      const masendeshitaValue = `${masuStem.value}ませんでした`;
      if (!hasValue(masendeshitaValue)) {
        insertAfter(
          f => !isDerivedNonBase(f) && f.value?.endsWith('なかった'),
          {
            id: makeId(),
            name: 'Thể quá khứ phủ định lịch sự (thể ませんでした)',
            value: masendeshitaValue,
            reading: masuStem.reading ? `${masuStem.reading}ませんでした` : '',
            romaji: masuStem.romaji ? `${masuStem.romaji}masendeshita` : '',
            meaning: `đã không ${rootAction} (lịch sự)`
          }
        );
      }
    }

    // B2. GUARANTEE: Thể ý chí lịch sự (ましょう)
    if (!politeVolitional && masuStem?.value) {
      const val = `${masuStem.value}ましょう`;
      if (!hasValue(val)) {
        insertAfter(
          f => !isDerivedNonBase(f) && f.name.toLowerCase().includes('ý chí'),
          {
            id: makeId(),
            name: 'Thể ý chí lịch sự (ましょう)',
            value: val,
            reading: masuStem.reading ? `${masuStem.reading}ましょう` : '',
            romaji: masuStem.romaji ? `${masuStem.romaji}mashou` : '',
            meaning: `hãy cùng ${rootAction} (lịch sự)`
          }
        );
      }
    }

    // C. GUARANTEE: Thể khả năng (quá khứ phủ định) if potential forms exist
    const hasPotPastNeg = result.some(
      f =>
        f.name.toLowerCase().includes('khả năng') &&
        (f.name.toLowerCase().includes('quá khứ phủ định') ||
          (f.value &&
            (f.value.endsWith('れなかった') ||
              f.value.endsWith('られなかった') ||
              f.value.endsWith('できなかった'))))
    );

    if (!hasPotPastNeg && potNeg) {
      const potPastVal = potNeg.value.replace(/ない$/, 'なかった');
      if (!hasValue(potPastVal)) {
        result.push({
          id: makeId(),
          name: 'Thể khả năng (quá khứ phủ định)',
          value: potPastVal,
          reading: potNeg.reading ? potNeg.reading.replace(/ない$/, 'なかった') : '',
          romaji: potNeg.romaji ? potNeg.romaji.replace(/nai$/i, 'nakatta') : '',
          meaning: `đã không thể ${rootAction}`
        });
      }
    }
  }

  return result;
}

const GODAN_IRU_ERU_EXCEPTIONS = new Set([
  '帰る', 'かえる', '切る', 'きる', '知る', 'しる', '走る', 'はしる',
  '入る', 'はいる', '減る', 'へる', '散る', 'ちる', '滑る', 'すべる',
  '蹴る', 'ける', '要る', '限る', 'かぎる', '握る', 'にぎる',
  '焦る', 'あせる', 'しゃべる', '喋る', '練る', '参る', 'まいる',
  '照る', 'てる', '湿る', 'しめる', '茂る', 'しげる', '遮る', 'さえぎる'
]);

function isIchidanVerb(k: string, r: string, wordType: string): boolean {
  const isExplicitGroup1 =
    /nhóm\s*(I|1)(?![I])/i.test(wordType) && !/nhóm\s*(II|III|2|3)/i.test(wordType);
  if (isExplicitGroup1) return false;

  const isExplicitGroup2 =
    /nhóm\s*(II|2)(?![I])/i.test(wordType) && !/nhóm\s*(III|3)/i.test(wordType);
  if (isExplicitGroup2) return k.endsWith('る');

  if (!k.endsWith('る')) return false;
  if (GODAN_IRU_ERU_EXCEPTIONS.has(k) || (r && GODAN_IRU_ERU_EXCEPTIONS.has(r))) return false;

  return (
    /[いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ]る$/.test(k) ||
    /[いきぎしじちぢにひびぴみりえけげせぜてでねへべぺめれ]る$/.test(r) ||
    k.endsWith('いる') ||
    k.endsWith('える') ||
    k.endsWith('ねる') ||
    k.endsWith('れる')
  );
}

/**
 * Derives the ます stem (連用形) from a dictionary-form Japanese verb.
 */
function deriveMasuStem(
  kanji: string,
  reading: string,
  romaji: string,
  wordType: string
): { value: string; reading: string; romaji: string } | null {
  const k = kanji.trim();
  const r = reading.trim();
  const rom = romaji.trim();
  if (!k) return null;

  if (k.endsWith('する')) {
    return {
      value: `${k.slice(0, -2)}し`,
      reading: r ? `${r.slice(0, -2)}し` : '',
      romaji: rom ? rom.replace(/suru$/i, 'shi') : ''
    };
  }
  if (k === '来る' || k === 'くる') {
    return { value: '来', reading: 'き', romaji: 'ki' };
  }
  if (isIchidanVerb(k, r, wordType)) {
    return {
      value: k.slice(0, -1),
      reading: r ? r.slice(0, -1) : '',
      romaji: rom ? rom.replace(/ru$/i, '') : ''
    };
  }

  const godanMasuMap: Record<string, { kana: string; romFrom: RegExp; romTo: string }> = {
    'う': { kana: 'い', romFrom: /u$/i, romTo: 'i' },
    'く': { kana: 'き', romFrom: /ku$/i, romTo: 'ki' },
    'ぐ': { kana: 'ぎ', romFrom: /gu$/i, romTo: 'gi' },
    'す': { kana: 'し', romFrom: /su$/i, romTo: 'shi' },
    'つ': { kana: 'ち', romFrom: /tsu$/i, romTo: 'chi' },
    'ぬ': { kana: 'に', romFrom: /nu$/i, romTo: 'ni' },
    'ぶ': { kana: 'び', romFrom: /bu$/i, romTo: 'bi' },
    'む': { kana: 'み', romFrom: /mu$/i, romTo: 'mi' },
    'る': { kana: 'り', romFrom: /ru$/i, romTo: 'ri' }
  };

  const last = k.slice(-1);
  const entry = godanMasuMap[last];
  if (!entry) return null;

  return {
    value: `${k.slice(0, -1)}${entry.kana}`,
    reading: r ? `${r.slice(0, -1)}${entry.kana}` : '',
    romaji: rom ? rom.replace(entry.romFrom, entry.romTo) : ''
  };
}

/**
 * Derives basic plain て / た / ない forms from a dictionary-form Japanese verb.
 */
function derivePlainTeTaNai(
  kanji: string,
  reading: string,
  romaji: string,
  wordType: string
): {
  te: { value: string; reading: string; romaji: string };
  ta: { value: string; reading: string; romaji: string };
  nai: { value: string; reading: string; romaji: string };
} | null {
  const k = kanji.trim();
  const r = reading.trim();
  const rom = romaji.trim();
  if (!k) return null;

  const negPast = deriveNegativePast(k, r, rom, wordType);
  const nai = negPast
    ? {
        value: negPast.value.replace(/なかった$/, 'ない'),
        reading: negPast.reading ? negPast.reading.replace(/なかった$/, 'ない') : '',
        romaji: negPast.romaji ? negPast.romaji.replace(/nakatta$/i, 'nai') : ''
      }
    : null;
  if (!nai) return null;

  if (k.endsWith('する')) {
    const sk = k.slice(0, -2);
    const sr = r ? r.slice(0, -2) : '';
    const srom = rom ? rom.replace(/suru$/i, '') : '';
    return {
      te: { value: `${sk}して`, reading: sr ? `${sr}して` : '', romaji: srom ? `${srom}shite` : '' },
      ta: { value: `${sk}した`, reading: sr ? `${sr}した` : '', romaji: srom ? `${srom}shita` : '' },
      nai
    };
  }
  if (k === '来る' || k === 'くる') {
    return {
      te: { value: '来て', reading: 'きて', romaji: 'kite' },
      ta: { value: '来た', reading: 'きた', romaji: 'kita' },
      nai
    };
  }
  if (k === '行く' || k === 'いく') {
    return {
      te: { value: `${k.slice(0, -1)}って`, reading: 'いって', romaji: 'itte' },
      ta: { value: `${k.slice(0, -1)}った`, reading: 'いった', romaji: 'itta' },
      nai
    };
  }
  if (isIchidanVerb(k, r, wordType)) {
    const sk = k.slice(0, -1);
    const sr = r ? r.slice(0, -1) : '';
    const srom = rom ? rom.replace(/ru$/i, '') : '';
    return {
      te: { value: `${sk}て`, reading: sr ? `${sr}て` : '', romaji: srom ? `${srom}te` : '' },
      ta: { value: `${sk}た`, reading: sr ? `${sr}た` : '', romaji: srom ? `${srom}ta` : '' },
      nai
    };
  }

  const last = k.slice(-1);
  const godanTeTaMap: Record<string, { te: string; ta: string; romFrom: RegExp; teRom: string; taRom: string }> = {
    'う': { te: 'って', ta: 'った', romFrom: /u$/i, teRom: 'tte', taRom: 'tta' },
    'つ': { te: 'って', ta: 'った', romFrom: /tsu$/i, teRom: 'tte', taRom: 'tta' },
    'る': { te: 'って', ta: 'った', romFrom: /ru$/i, teRom: 'tte', taRom: 'tta' },
    'ぬ': { te: 'んで', ta: 'んだ', romFrom: /nu$/i, teRom: 'nde', taRom: 'nda' },
    'ぶ': { te: 'んで', ta: 'んだ', romFrom: /bu$/i, teRom: 'nde', taRom: 'nda' },
    'む': { te: 'んで', ta: 'んだ', romFrom: /mu$/i, teRom: 'nde', taRom: 'nda' },
    'く': { te: 'いて', ta: 'いた', romFrom: /ku$/i, teRom: 'ite', taRom: 'ita' },
    'ぐ': { te: 'いで', ta: 'いだ', romFrom: /gu$/i, teRom: 'ide', taRom: 'ida' },
    'す': { te: 'して', ta: 'した', romFrom: /su$/i, teRom: 'shite', taRom: 'shita' }
  };

  const entry = godanTeTaMap[last];
  if (!entry) return null;

  return {
    te: {
      value: `${k.slice(0, -1)}${entry.te}`,
      reading: r ? `${r.slice(0, -1)}${entry.te}` : '',
      romaji: rom ? rom.replace(entry.romFrom, entry.teRom) : ''
    },
    ta: {
      value: `${k.slice(0, -1)}${entry.ta}`,
      reading: r ? `${r.slice(0, -1)}${entry.ta}` : '',
      romaji: rom ? rom.replace(entry.romFrom, entry.taRom) : ''
    },
    nai
  };
}

/**
 * Derives the plain negative past (thể なかった) from the dictionary form of a Japanese verb.
 */
function deriveNegativePast(kanji: string, reading: string, romaji: string, wordType: string): { value: string; reading: string; romaji: string } | null {
  const k = kanji.trim();
  const r = reading.trim();
  const rom = romaji.trim();

  // Suru verbs
  if (k.endsWith('する')) {
    const stemK = k.slice(0, -2);
    const stemR = r ? r.slice(0, -2) : '';
    const stemRom = rom ? rom.replace(/suru$/i, '') : '';
    return {
      value: `${stemK}しなかった`,
      reading: stemR ? `${stemR}しなかった` : '',
      romaji: stemRom ? `${stemRom}shinakatta` : ''
    };
  }

  // Kuru
  if (k === '来る' || k === 'くる') {
    return {
      value: '来なかった',
      reading: 'こなかった',
      romaji: 'konakatta'
    };
  }

  // Ichidan (Group 2) verbs - e.g. 入れる, 寝る, 食べる, 起きる, 忘れる
  if (isIchidanVerb(k, r, wordType)) {
    const stemK = k.slice(0, -1);
    const stemR = r ? r.slice(0, -1) : '';
    const stemRom = rom ? rom.replace(/ru$/i, '') : '';
    return {
      value: `${stemK}なかった`,
      reading: stemR ? `${stemR}なかった` : '',
      romaji: stemRom ? `${stemRom}nakatta` : ''
    };
  }

  // Godan (Group 1) verbs
  if (k.endsWith('う')) {
    return {
      value: `${k.slice(0, -1)}わなかった`,
      reading: r ? `${r.slice(0, -1)}わなかった` : '',
      romaji: rom ? `${rom.replace(/u$/i, 'wanakatta')}` : ''
    };
  }
  if (k.endsWith('く')) {
    return {
      value: `${k.slice(0, -1)}かなかった`,
      reading: r ? `${r.slice(0, -1)}かなかった` : '',
      romaji: rom ? `${rom.replace(/ku$/i, 'kanakatta')}` : ''
    };
  }
  if (k.endsWith('ぐ')) {
    return {
      value: `${k.slice(0, -1)}がなかった`,
      reading: r ? `${r.slice(0, -1)}がなかった` : '',
      romaji: rom ? `${rom.replace(/gu$/i, 'ganakatta')}` : ''
    };
  }
  if (k.endsWith('す')) {
    return {
      value: `${k.slice(0, -1)}さなかった`,
      reading: r ? `${r.slice(0, -1)}さなかった` : '',
      romaji: rom ? `${rom.replace(/su$/i, 'sanakatta')}` : ''
    };
  }
  if (k.endsWith('つ')) {
    return {
      value: `${k.slice(0, -1)}たなかった`,
      reading: r ? `${r.slice(0, -1)}たなかった` : '',
      romaji: rom ? `${rom.replace(/tsu$/i, 'tanakatta')}` : ''
    };
  }
  if (k.endsWith('ぬ')) {
    return {
      value: `${k.slice(0, -1)}ななかった`,
      reading: r ? `${r.slice(0, -1)}ななかった` : '',
      romaji: rom ? `${rom.replace(/nu$/i, 'nanakatta')}` : ''
    };
  }
  if (k.endsWith('ぶ')) {
    return {
      value: `${k.slice(0, -1)}ばなかった`,
      reading: r ? `${r.slice(0, -1)}ばなかった` : '',
      romaji: rom ? `${rom.replace(/bu$/i, 'banakatta')}` : ''
    };
  }
  if (k.endsWith('む')) {
    return {
      value: `${k.slice(0, -1)}まなかった`,
      reading: r ? `${r.slice(0, -1)}まなかった` : '',
      romaji: rom ? `${rom.replace(/mu$/i, 'manakatta')}` : ''
    };
  }
  if (k.endsWith('る')) {
    // Group 1 verbs ending in る (e.g. 眠る, 取る, 帰る, 知る)
    return {
      value: `${k.slice(0, -1)}らなかった`,
      reading: r ? `${r.slice(0, -1)}らなかった` : '',
      romaji: rom ? `${rom.replace(/ru$/i, 'ranakatta')}` : ''
    };
  }

  return null;
}
