export type FuriganaMode = 'always' | 'hover' | 'off';

export interface KanjiExample {
  id: string;
  sentence: string;
  furigana?: string;
  reading?: string;
  romaji?: string;
  translation: string;
  audioUrl?: string | null;
  hasAudio?: boolean;
  specialNote?: string;
  memo?: string;
  linkedExampleId?: string;
  linkType?: 'same_meaning' | 'pair';
  linkNote?: string;
  mastered?: boolean;
  jaToViMastered?: boolean;
  viToJaMastered?: boolean;
  jaToViNextReviewDate?: number;
  viToJaNextReviewDate?: number;
  jaToViInterval?: number;
  viToJaInterval?: number;
  jaToViFailCount?: number;
  viToJaFailCount?: number;
  jaToViRepetition?: number;
  viToJaRepetition?: number;
  jaToViEaseFactor?: number;
  viToJaEaseFactor?: number;
}

export interface KanjiCard {
  id: string;
  kanji: string;
  reading: string;
  romaji?: string;
  sinoVietnamese?: string;
  kanjiExplanation?: string;
  meaning: string;
  example?: string;
  exampleTranslation?: string;
  audioUrl?: string | null;
  hasAudio?: boolean;
  examples?: KanjiExample[];
  forms?: { id: string; name: string; value: string; reading?: string; romaji?: string; meaning?: string; audioUrl?: string | null; hasAudio?: boolean; }[];
  wordType?: string;
  aiAutoFilledAt?: number;
  freeStudyScore?: number;
  difficultScore?: number;
  lastFreeStudyAt?: number;
  isForgotten?: boolean;
  forgottenAt?: number;
  forgottenCount?: number;
  forgottenMasteryStreak?: number;
  manualStatus?: 'mastered' | 'learning';
  statusUpdatedAt?: number;
  interval: number;
  repetition: number;
  easeFactor: number;
  nextReviewDate: number; 
  createdAt: number;
}

export type WordCategory = 'Danh từ' | 'Động từ nhóm I' | 'Động từ nhóm II' | 'Động từ nhóm III' | 'Tính từ đuôi-i' | 'Tính từ đuôi-na' | 'Ngữ pháp' | 'Trạng từ (副詞)' | 'Khác';

export interface IntensiveExample {
  id: string;
  sentence: string;
  furigana?: string;
  reading?: string;
  romaji?: string;
  translation: string;
  audioUrl?: string | null;
  hasAudio?: boolean;
  specialNote?: string;
  memo?: string;
  speaker?: 'A' | 'B' | string;
  linkedExampleId?: string;
  linkType?: 'same_meaning' | 'pair';
  linkNote?: string;
  mastered?: boolean; // legacy
  jaToViMastered?: boolean;
  viToJaMastered?: boolean;
  jaToViNextReviewDate?: number;
  viToJaNextReviewDate?: number;
  jaToViInterval?: number;
  viToJaInterval?: number;
  jaToViFailCount?: number;
  viToJaFailCount?: number;
  jaToViRepetition?: number;
  viToJaRepetition?: number;
  jaToViEaseFactor?: number;
  viToJaEaseFactor?: number;
}

export interface IntensiveWord {
  id: string;
  word: string;
  reading: string;
  romaji?: string;
  category: WordCategory | string;
  explanation: string;
  examples: IntensiveExample[];
  createdAt: number;
  topicType?: 'vocabulary' | 'conversation' | 'grammar' | string;
  reviewScore?: number;
  order?: number;
  hasAudio?: boolean;
  audioUrl?: string | null;
  isForgotten?: boolean;
  forgottenAt?: number;
  forgottenCount?: number;
  forgottenMasteryStreak?: number;
  manualStatus?: 'mastered' | 'learning';
  statusUpdatedAt?: number;
}

export type ReviewGrade = 'forgot' | 'hard' | 'good' | 'easy';

export interface DialogueSentence {
  hasAudio?: boolean;
  audioUrl?: string | null;
  id: string;
  japanese: string;
  hiragana: string;
  romaji: string;
  vietnamese: string;
  explanation?: string;
  jaToViMastered?: boolean;
  viToJaMastered?: boolean;
  jaToViNextReviewDate?: number;
  viToJaNextReviewDate?: number;
  jaToViInterval?: number;
  viToJaInterval?: number;
  jaToViFailCount?: number;
  viToJaFailCount?: number;
  jaToViRepetition?: number;
  viToJaRepetition?: number;
  jaToViEaseFactor?: number;
  viToJaEaseFactor?: number;
}

export interface Conversation {
  id: string;
  title: string;
  description: string;
  dialogues: DialogueSentence[];
  createdAt: number;
  vocabScores?: Record<string, number>;
  order?: number;
  hasAudio?: boolean;
  audioUrl?: string | null;
}

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  note?: string;
  audioUrl: string;
  filename: string;
  coverUrl?: string;
  coverFilename?: string;
  chunkCount?: number;
  durationSec?: number;
  fileSize?: number;
  fileHash?: string;
  storageProvider?: 'huggingface' | 'r2' | 's3' | 'firestore' | 'server' | 'external';
  r2AudioKey?: string;
  r2CoverKey?: string;
  uploadedByUid: string;
  uploadedByName?: string;
  createdAt: number;
}

export type ViewState = 'dashboard' | 'kanji_study' | 'review' | 'list' | 'add' | 'difficult_review' | 'intensive_vocab' | 'short_study' | 'sentence_review' | 'conversation' | 'quiz' | 'n4_vocab' | 'music';

export interface N4VocabWord {
  id: string;
  topicId: string;
  topicTitle: string;
  wordType: string;
  kanji: string;
  reading: string;
  romaji: string;
  meaning: string;
  order: number;
  rawDisplay?: string;
}

export interface N4VocabTopic {
  id: string;
  title: string;
  wordType: string;
  count: number;
}

export interface N4VocabProgress {
  wordId: string;
  status: 'new' | 'learning' | 'skipped';
  remembered: boolean;
  interval: number;
  repetition: number;
  easeFactor: number;
  forgotCount: number;
  rememberCount: number;
  nextReviewDate: number;
  lastReviewedAt: number;
}

export interface QuizVocabItem {
  kanji: string;
  hira: string;
  romaji: string;
  type: string;
  meaning: string;
}

export interface QuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  fullSentence: string;
  plainSentence?: string;
  translation: string;
  vocab: QuizVocabItem[];
  grammar: string;
  lesson?: string;
  level?: string;
}

export interface QuizTopic {
  id: string;
  title: string;
  subtitle: string;
  level: string;
  questions: QuizQuestion[];
}

export type UserRole = 'admin' | 'user';

export interface UserProfile {
  uid: string;
  id?: string;
  username?: string;
  email: string;
  displayName: string;
  photoURL?: string;
  role: UserRole;
  phoneNumber?: string;
  bio?: string;
  createdAt?: number;
  updatedAt?: number;
}

declare global {
  const __INWORLD_API_KEY__: string;
}
