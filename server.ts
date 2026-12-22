import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createServer as createViteServer } from 'vite';
import axios from 'axios';
import * as cheerio from 'cheerio';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import OpenAI from 'openai';
import Groq from 'groq-sdk';
import { jsonrepair } from 'jsonrepair';
import * as wanakana from 'wanakana';
import { ensureCompleteForms } from './src/utils/verbConjugation.ts';
import { parseM4aMetadata } from './src/utils/m4aMetadata.ts';
import { uploadFile as uploadHfFile, deleteFiles as deleteHfFiles } from '@huggingface/hub';


async function startServer() {
  const app = express();
  const PORT = 3000;

  // Enable CORS for external hosts (e.g. Cloudflare Workers, custom domains)
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, DELETE');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range, X-File-Name, X-Track-Id, X-Upload-Kind, X-Cover-Ext');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Setup uploads/audio and uploads/music directories
  const AUDIO_DIR = path.join(process.cwd(), 'uploads', 'audio');
  if (!fs.existsSync(AUDIO_DIR)) {
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
  }
  const MUSIC_DIR = path.join(process.cwd(), 'uploads', 'music');
  if (!fs.existsSync(MUSIC_DIR)) {
    fs.mkdirSync(MUSIC_DIR, { recursive: true });
  }
  const RESOLVED_MUSIC_DIR = path.resolve(MUSIC_DIR);
  const MUSIC_COVERS_DIR = path.join(MUSIC_DIR, 'covers');
  if (!fs.existsSync(MUSIC_COVERS_DIR)) {
    fs.mkdirSync(MUSIC_COVERS_DIR, { recursive: true });
  }
  const RESOLVED_COVERS_DIR = path.resolve(MUSIC_COVERS_DIR);

  const FIREBASE_RUNTIME_CONFIG = (() => {
    try {
      const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      }
    } catch (e) {
      console.warn('[MusicAuth] Unable to read firebase-applet-config.json:', e);
    }
    return {};
  })();

  const TRUSTED_ADMIN_EMAILS = new Set([
    'it@jescoasia.vn',
    'nguyenthetrung200126@gmail.com',
  ]);

  async function verifyAdminRequest(req: express.Request): Promise<{
    ok: true;
    uid: string;
    email: string;
  } | {
    ok: false;
    status: number;
    error: string;
  }> {
    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) {
      return { ok: false, status: 401, error: 'Yêu cầu đăng nhập tài khoản quản trị (admin).' };
    }
    const idToken = match[1].trim();
    const apiKey = FIREBASE_RUNTIME_CONFIG.apiKey;
    const projectId = FIREBASE_RUNTIME_CONFIG.projectId;
    const databaseId = FIREBASE_RUNTIME_CONFIG.firestoreDatabaseId || '(default)';

    if (!apiKey || !projectId) {
      return { ok: false, status: 500, error: 'Thiếu cấu hình xác thực Firebase trên máy chủ.' };
    }

    try {
      const lookupRes = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
        }
      );
      if (!lookupRes.ok) {
        return { ok: false, status: 401, error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' };
      }
      const lookupJson: any = await lookupRes.json();
      const fbUser = lookupJson?.users?.[0];
      if (!fbUser?.localId) {
        return { ok: false, status: 401, error: 'Không xác định được tài khoản người dùng.' };
      }

      const uid = String(fbUser.localId);
      const email = String(fbUser.email || '').toLowerCase();
      const emailVerified = Boolean(fbUser.emailVerified);

      if (emailVerified && TRUSTED_ADMIN_EMAILS.has(email)) {
        return { ok: true, uid, email };
      }

      const fsRes = await fetch(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(uid)}`,
        {
          headers: {
            Authorization: `Bearer ${idToken}`,
          },
        }
      );

      if (fsRes.ok) {
        const docJson: any = await fsRes.json();
        const role = docJson?.fields?.role?.stringValue;
        if (role === 'admin') {
          return { ok: true, uid, email };
        }
      }

      return { ok: false, status: 403, error: 'Chỉ tài khoản quản trị (admin) mới được phép tải lên hoặc xóa nhạc.' };
    } catch (err: any) {
      console.error('[MusicAuth] Verification error:', err?.message || err);
      return { ok: false, status: 500, error: 'Không thể xác thực quyền quản trị.' };
    }
  }

  const requireMusicAdmin: express.RequestHandler = async (req, res, next) => {
    const authResult = await verifyAdminRequest(req);
    if (authResult.ok === false) {
      return res.status(authResult.status).json({ error: authResult.error });
    }
    (req as any).adminAuth = authResult;
    next();
  };

  function isValidM4aBuffer(buf: Buffer): boolean {
    if (!buf || buf.length < 12) return false;
    // Standard MP4/M4A ISO BMFF container ('ftyp' at bytes 4..8)
    const boxType = buf.subarray(4, 8).toString('ascii');
    if (boxType === 'ftyp') return true;
    // Fallback check for ADTS AAC stream sometimes saved as .m4a
    if (buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return true;
    return false;
  }

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // Serve static audio files
  app.use('/api/audio', express.static(AUDIO_DIR, {
    maxAge: '30d',
    setHeaders: (res) => {
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=2592000');
    }
  }));

  const GEMINI_FREE_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
  const modelCooldownMap = new Map<string, { until: number; quotaType: 'daily' | 'minute' }>();

  function parseQuotaCooldownInfo(err: any): { quotaType: 'daily' | 'minute'; cooldownMs: number } {
    const rawParts = [
      err?.message || '',
      typeof err?.body === 'string' ? err.body : '',
      err?.errorDetails ? JSON.stringify(err.errorDetails) : '',
      String(err || '')
    ];
    const combined = rawParts.join(' ');
    const lower = combined.toLowerCase();

    const retryMatch = combined.match(/retry\s+in\s+(\d+(?:\.\d+)?)s/i) || combined.match(/"retryDelay"\s*:\s*"(\d+)s"/i);
    const retrySec = retryMatch ? Math.ceil(parseFloat(retryMatch[1])) : 0;

    const hasMinuteSignal = /perminute|per_minute|per minute|\brpm\b|\btpm\b|requests_per_minute|tokens_per_minute/.test(lower);
    const hasDailySignal = /perday|per_day|per day|\brpd\b|requests_per_day/.test(lower);

    // "FreeTier" appears in BOTH per-minute and per-day Google quota strings; only treat as daily when daily signal or no minute/retry signal.
    const isDaily = hasDailySignal && !hasMinuteSignal
      ? true
      : hasMinuteSignal
        ? false
        : retrySec > 0 && retrySec <= 120
          ? false
          : true;

    const cooldownMs = isDaily
      ? 15 * 60 * 1000
      : Math.min(Math.max((retrySec || 60) * 1000, 15 * 1000), 75 * 1000);

    return { quotaType: isDaily ? 'daily' : 'minute', cooldownMs };
  }

  function buildQuotaErrorFromCooldowns(): any {
    const now = Date.now();
    const activeCooldowns = GEMINI_FREE_MODELS
      .map(m => ({ model: m, entry: modelCooldownMap.get(m) }))
      .filter((x): x is { model: (typeof GEMINI_FREE_MODELS)[number]; entry: { until: number; quotaType: 'daily' | 'minute' } } =>
        Boolean(x.entry && now < x.entry.until)
      );

    const minuteEntries = activeCooldowns.filter(x => x.entry.quotaType === 'minute');
    if (minuteEntries.length > 0) {
      const earliestUntil = Math.min(...minuteEntries.map(x => x.entry.until));
      const retryAfterSeconds = Math.max(5, Math.ceil((earliestUntil - now) / 1000));
      const err: any = new Error(
        `Đã chạm giới hạn tốc độ phút (${minuteEntries.map(x => x.model).join(', ')}). Hệ thống có thể tự đợi ${retryAfterSeconds} giây rồi chạy tiếp.`
      );
      err.status = 429;
      err.quotaType = 'minute';
      err.retryAfterSeconds = retryAfterSeconds;
      err.model = minuteEntries[0].model;
      return err;
    }

    const err: any = new Error(
      'Đã hết hạn mức ngày của các model miễn phí (gemini-4-hydrogen & gemini-3.1-flash-lite). Các từ đã làm xong đã được lưu để chạy tiếp sau.'
    );
    err.status = 429;
    err.quotaType = 'daily';
    err.model = 'gemini-4-hydrogen / gemini-3.1-flash-lite';
    return err;
  }

  async function generateGeminiContentWithMeta(
    ai: GoogleGenAI,
    promptText: string
  ): Promise<{ text: string; modelUsed: string }> {
    let lastErr: any = null;
    let sawQuota = false;
    const now = Date.now();

    for (const model of GEMINI_FREE_MODELS) {
      const cooldown = modelCooldownMap.get(model);
      if (cooldown && now < cooldown.until) {
        sawQuota = true;
        continue;
      }

      const thinkingLevel = model === 'gemini-3.1-flash-lite'
        ? ThinkingLevel.MINIMAL
        : ThinkingLevel.LOW;

      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: promptText,
            config: {
              responseMimeType: 'application/json',
              thinkingConfig: { thinkingLevel }
            }
          });
          if (response && response.text) {
            modelCooldownMap.delete(model);
            return { text: response.text, modelUsed: model };
          }
        } catch (err: any) {
          lastErr = err;
          const errMsg = err?.message || String(err);
          const is404 = err?.status === 404 || errMsg.includes('404') || errMsg.includes('no longer available') || errMsg.includes('NOT_FOUND');
          const isQuota = err?.status === 429 || errMsg.includes('429') || errMsg.includes('RESOURCE_EXHAUSTED') || errMsg.includes('Quota exceeded') || errMsg.includes('rate limit');
          const is503 = err?.status === 503 || errMsg.includes('503') || errMsg.includes('high demand') || errMsg.includes('UNAVAILABLE') || errMsg.includes('overloaded');

          if (is404) {
            modelCooldownMap.set(model, { until: Infinity, quotaType: 'daily' });
            break;
          }

          if (isQuota) {
            sawQuota = true;
            const { quotaType, cooldownMs } = parseQuotaCooldownInfo(err);
            modelCooldownMap.set(model, {
              until: Date.now() + cooldownMs,
              quotaType
            });
            // Move immediately to fallback model (e.g. gemini-3.1-flash-lite)
            break;
          }

          if (is503) {
            if (attempt === 0) {
              await new Promise(r => setTimeout(r, 900));
              continue;
            }
            // Try fallback model on persistent 503
            break;
          }

          if (attempt === 0) {
            await new Promise(r => setTimeout(r, 500));
          }
        }
      }
    }

    if (sawQuota) {
      throw buildQuotaErrorFromCooldowns();
    }
    if (!lastErr) {
      throw buildQuotaErrorFromCooldowns();
    }
    throw lastErr;
  }

  async function generateGeminiContentWithFallback(ai: GoogleGenAI, promptText: string): Promise<string> {
    const { text } = await generateGeminiContentWithMeta(ai, promptText);
    return text;
  }

  function parseJsonFlexible(rawText: string): any {
    const cleaned = rawText.replace(/^\s*```json\s*/i, '').replace(/\s*```\s*$/i, '').trim();
    try {
      return JSON.parse(cleaned);
    } catch {
      try {
        return JSON.parse(jsonrepair(cleaned));
      } catch (e2) {
        const startObj = cleaned.indexOf('{');
        const endObj = cleaned.lastIndexOf('}');
        if (startObj !== -1 && endObj !== -1 && endObj > startObj) {
          return JSON.parse(jsonrepair(cleaned.substring(startObj, endObj + 1)));
        }
        const startArr = cleaned.indexOf('[');
        const endArr = cleaned.lastIndexOf(']');
        if (startArr !== -1 && endArr !== -1 && endArr > startArr) {
          return JSON.parse(jsonrepair(cleaned.substring(startArr, endArr + 1)));
        }
        throw e2;
      }
    }
  }

  function normalizeVocabEntry(parsedData: any, fallbackWord: string) {
    if (!parsedData || typeof parsedData !== 'object') return null;

    if (Array.isArray(parsedData.forms)) {
      parsedData.forms = parsedData.forms.map((f: any) => ({
        id: f.id || crypto.randomUUID(),
        name: f.name || '',
        value: f.value || '',
        reading: f.reading || '',
        romaji: f.romaji || '',
        meaning: f.meaning || ''
      }));
    } else {
      parsedData.forms = [];
    }

    if (Array.isArray(parsedData.examples)) {
      parsedData.examples = parsedData.examples.map((ex: any) => ({
        id: ex.id || crypto.randomUUID(),
        sentence: ex.sentence || '',
        furigana: ex.furigana || '',
        reading: ex.reading || '',
        romaji: ex.romaji || '',
        translation: ex.translation || ''
      }));
    } else {
      parsedData.examples = [];
    }

    const cleanWord = String(fallbackWord || '').trim();
    if (!parsedData.kanji) {
      parsedData.kanji = cleanWord;
    }

    const checkKanji = String(parsedData.kanji || cleanWord).trim();
    const checkReading = String(parsedData.reading || '').trim();
    if (checkKanji === '乾かす' || checkReading === 'かわかす' || checkKanji.endsWith('かす') || checkKanji === '沸かす' || checkKanji === '冷やす') {
      if (parsedData.wordType?.startsWith('Động từ')) {
        if (!parsedData.wordType.includes('Tha động từ') && !parsedData.wordType.includes('Tự động từ')) {
          parsedData.wordType = `${parsedData.wordType} (Tha động từ)`;
        }
      } else if (!parsedData.wordType) {
        parsedData.wordType = 'Động từ nhóm I (Tha động từ)';
      }
    } else if (checkKanji === '乾く' || checkReading === 'かわく' || checkKanji === '沸く') {
      if (parsedData.wordType?.startsWith('Động từ')) {
        if (!parsedData.wordType.includes('Tha động từ') && !parsedData.wordType.includes('Tự động từ')) {
          parsedData.wordType = `${parsedData.wordType} (Tự động từ)`;
        }
      } else if (!parsedData.wordType) {
        parsedData.wordType = 'Động từ nhóm I (Tự động từ)';
      }
    } else if (checkKanji === '寝る' || checkReading === 'ねる') {
      if (!parsedData.wordType || parsedData.wordType === 'Động từ') {
        parsedData.wordType = 'Động từ nhóm II (Tự động từ)';
      } else if (!parsedData.wordType.includes('Tha động từ') && !parsedData.wordType.includes('Tự động từ')) {
        parsedData.wordType = `${parsedData.wordType} (Tự động từ)`;
      }
    }

    parsedData.forms = ensureCompleteForms({
      word: parsedData.kanji || cleanWord,
      reading: parsedData.reading,
      romaji: parsedData.romaji,
      meaning: parsedData.meaning,
      wordType: parsedData.wordType,
      forms: parsedData.forms
    });

    return parsedData;
  }

  app.post('/api/generate-vocab', async (req, res) => {
    try {
      const { word } = req.body;
      if (!word) {
        return res.status(400).json({ error: 'Word is required' });
      }

      if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) {
        return res.status(500).json({ error: 'API_KEY is missing. Vui lòng thiết lập GEMINI_API_KEY, OPENAI_API_KEY hoặc GROQ_API_KEY trong Settings.' });
      }

      const prompt = `Bạn là một chuyên gia ngôn ngữ tiếng Nhật. Hãy phân tích từ vựng/ngữ pháp tiếng Nhật sau đây: "${word}".
TUYỆT ĐỐI KHÔNG sử dụng Markdown (như **in đậm**, *in nghiêng*, ### tiêu đề, v.v.) trong bất kỳ giá trị nào. Chỉ sử dụng văn bản thuần túy.
CHÚ Ý CÁC YÊU CẦU QUAN TRỌNG SAU:
1. Trường "sinoVietnamese" (âm Hán Việt) BẮT BUỘC phải điền nếu từ có chứa Kanji. (Ví dụ: 立つ có chữ 立 âm Hán Việt là "Lập", 勉強 có chữ 勉 là "Miễn", 強 là "Cường"). Nếu từ hoàn toàn bằng Hiragana/Katakana thì để trống.
2. Mảng "examples" BẮT BUỘC PHẢI CÓ CHÍNH XÁC 10 CÂU VÍ DỤ (KHÔNG ÍT HƠN, KHÔNG NHIỀU HƠN), ĐƯỢC XẾP TỪ DỄ ĐẾN KHÓ.
3. ĐỐI VỚI BẢNG CHIA CÁC THỂ / CÁC THÌ TRONG MẢNG "forms" (BẮT BUỘC PHẢI ĐẦY ĐỦ CẢ THỂ LỊCH SỰ VÀ THỂ NGẮN):
   - NẾU LÀ ĐỘNG TỪ:
     + "Thể từ điển (ngắn)" (ví dụ: 眠る, 食べる)
     + "Thể lịch sự (ます)" (ví dụ: 眠ります, 食べます)
     + "Thể て" (ví dụ: 眠って, 食べて)
     + "Thể quá khứ khẳng định ngắn (た)" (ví dụ: 眠った, 食べた)
     + "Thể quá khứ khẳng định lịch sự (ました)" (ví dụ: 眠りました, 食べました)
     + "Thể phủ định hiện tại ngắn (ない)" (ví dụ: 眠らない, 食べない)
     + "Thể phủ định hiện tại lịch sự (ません)" (ví dụ: 眠りません, 食べません)
     + "Thể quá khứ phủ định ngắn (thể なかった)" (BẮT BUỘC ĐỐI VỚI MỌI ĐỘNG TỪ, ví dụ: 寝る -> 寝なかった, 眠る -> 眠らなかった, 食べる -> 食べなかった, 行く -> 行かなかった, 飲む -> 飲まなかった, する -> しなかった, 来る -> 来なかった)
     + "Thể quá khứ phủ định lịch sự (thể ませんでした)" (ví dụ: 寝ませんでした, 眠りませんでした, 食べませんでした)
     + "Thể điều kiện (ば/たら)" (ví dụ: 眠れば/眠ったら, 食べれば/食べたら)
     + "Thể ý chí (ngắn - よう)" (ví dụ: 眠ろう, 食べよう)
     + "Thể ý chí lịch sự (ましょう)" (ví dụ: 眠りましょう, 食べましょう)
     + "Thể mệnh lệnh" (ví dụ: 眠れ, 食べろ)
     + "Thể cấm chỉ (thể な)" (ví dụ: 眠るな, 食べるな)
     + "Thể khả năng (khẳng định hiện tại)" (ví dụ: 眠れる, 食べられる)
     + "Thể khả năng (phủ định hiện tại - れない/られない)" (ví dụ: 眠れない, 食べられない)
     + "Thể khả năng (khẳng định quá khứ - れた/られた)" (ví dụ: 眠れた, 食べられた)
     + "Thể khả năng (quá khứ phủ định ngắn - れなかった/られなかった)" (ví dụ: 眠れなかった, 食べられなかった) -> CỰC KỲ QUAN TRỌNG!
     + "Thể khả năng (quá khứ phủ định lịch sự)" (ví dụ: 眠れませんでした, 食べられませんでした)
     + "Thể bị động (受身形 - Ukemi)" (ví dụ: 眠られる, 食べられる)
     + "Thể sai khiến (使役形)" (ví dụ: 眠らせる, 食べさせる)
     + "Thể sai khiến bị động" (ví dụ: 眠らせられる, 食べさせられる)
     + 4 dạng của thể muốn (~たい) nếu có: Khẳng định hiện tại (眠りたい), Phủ định hiện tại (眠りたくない), Khẳng định quá khứ (眠りたかった), Phủ định quá khứ (眠りたくなかった). LƯU Ý: TRỪ TRƯỜNG HỢP CÁC ĐỘNG TỪ KHÔNG TỒN TẠI THỂ ~たい (NHƯ くれる, ある...) THÌ BỎ QUA.
   - NẾU LÀ DANH TỪ (BẮT BUỘC ĐẦY ĐỦ 9 THÌ SAU, ĐẶC BIỆT THỂ THÔNG THƯỜNG / THỂ NGẮN LÀ [TỪ]だ):
     + "Khẳng định hiện tại (thể ngắn - だ)" (ví dụ với 朝: 朝だ, đọc: あさだ, romaji: asa da, nghĩa: là buổi sáng) -> CỰC KỲ QUAN TRỌNG, BẮT BUỘC PHẢI CÓ [TỪ]だ!
     + "Khẳng định hiện tại (thể lịch sự - です)" (ví dụ: 朝です, đọc: あさです, romaji: asa desu, nghĩa: là buổi sáng (lịch sự))
     + "Phủ định hiện tại (thể ngắn - ではない)" (ví dụ: 朝ではない, đọc: あさではない, romaji: asa dewa nai, nghĩa: không phải là buổi sáng)
     + "Phủ định hiện tại (thể lịch sự - ではありません)" (ví dụ: 朝ではありません, đọc: あさではありません, romaji: asa dewa arimasen, nghĩa: không phải là buổi sáng (lịch sự))
     + "Quá khứ khẳng định (thể ngắn - だった)" (ví dụ: 朝だった, đọc: あさだった, romaji: asa datta, nghĩa: đã là buổi sáng)
     + "Quá khứ khẳng định (thể lịch sự - でした)" (ví dụ: 朝でした, đọc: あさでした, romaji: asa deshita, nghĩa: đã là buổi sáng (lịch sự))
     + "Quá khứ phủ định (thể ngắn - ではなかった)" (ví dụ: 朝ではなかった, đọc: あさではなかった, romaji: asa dewa nakatta, nghĩa: đã không phải là buổi sáng)
     + "Quá khứ phủ định (thể lịch sự - ではありませんでした)" (ví dụ: 朝ではありませんでした, đọc: あさではありませんでした, romaji: asa dewa arimasen deshita, nghĩa: đã không phải là buổi sáng (lịch sự))
     + "Thể て (thể nối - で)" (ví dụ: 朝で, đọc: あさで, romaji: asa de, nghĩa: là buổi sáng và...)
   - NẾU LÀ TÍNH TỪ NA:
     + "Khẳng định hiện tại (thể ngắn - だ)" (ví dụ: 静かだ)
     + "Khẳng định hiện tại (thể lịch sự - です)" (ví dụ: 静かです)
     + "Bổ nghĩa danh từ (thể な)" (ví dụ: 静かな)
     + "Phủ định hiện tại (thể ngắn - ではない)" (ví dụ: 静かではない)
     + "Phủ định hiện tại (thể lịch sự - ではありません)" (ví dụ: 静かではありません)
     + "Quá khứ khẳng định (thể ngắn - だった)" (ví dụ: 静かだった)
     + "Quá khứ khẳng định (thể lịch sự - でした)" (ví dụ: 静かでした)
     + "Quá khứ phủ định (thể ngắn - ではなかった)" (ví dụ: 静かではなかった)
     + "Quá khứ phủ định (thể lịch sự - ではありませんでした)" (ví dụ: 静かではありませんでした)
     + "Thể て (thể nối - で)" (ví dụ: 静かで)
   - NẾU LÀ TÍNH TỪ I:
     + "Khẳng định hiện tại (thể ngắn)" (ví dụ: 寒い)
     + "Khẳng định hiện tại (thể lịch sự - です)" (ví dụ: 寒いです)
     + "Phủ định hiện tại (thể ngắn - くない)" (ví dụ: 寒くない)
     + "Phủ định hiện tại (thể lịch sự - くないです)" (ví dụ: 寒くないです)
     + "Quá khứ khẳng định (thể ngắn - かった)" (ví dụ: 寒かった)
     + "Quá khứ khẳng định (thể lịch sự - かったです)" (ví dụ: 寒かったです)
     + "Quá khứ phủ định (thể ngắn - くなかった)" (ví dụ: 寒くなかった)
     + "Quá khứ phủ định (thể lịch sự - くなかったです)" (ví dụ: 寒くなかったです)
     + "Thể て (thể nối - くて)" (ví dụ: 寒くて)
4. NẾU NGƯỜI DÙNG NHẬP VÀO MỘT DẠNG ĐÃ CHIA (ví dụ: "眠れなかった", "食べた", "行かない", "飲みたい", hoặc "朝だ", "朝だった"):
   - Nhận diện chính xác từ gốc (ví dụ: "眠れなかった" là dạng Thể khả năng quá khứ phủ định của "眠る"; "朝だ" là thể ngắn khẳng định hiện tại của danh từ "朝").
   - "meaning": Giải thích chuẩn xác nghĩa của dạng từ đó.
   - "forms": BẮT BUỘC cung cấp đầy đủ bảng chia thể của từ gốc, và ĐẶC BIỆT PHẢI CÓ CHÍNH XÁC dạng người dùng đã nhập (ví dụ: "眠れなかった" hoặc "朝だ").
5. CÁC CÂU VÍ DỤ PHẢI CHÍNH XÁC 100% VỀ NGỮ PHÁP VÀ NGỮ NGHĨA. Phải có chủ ngữ rõ ràng, văn cảnh cụ thể, không được viết câu cụt lủn gây hiểu nhầm.
6. Trường "kanjiExplanation" giải thích Kanji như ví dụ trong JSON mẫu, chú ý nếu từ có Hán tự thì phải giải thích gốc rễ cấu tạo từ các bộ.

Vui lòng trả về thông tin dưới dạng JSON hợp lệ, tuân thủ đúng cấu trúc sau:
{
  "kanji": "GIỮ NGUYÊN TOÀN BỘ TỪ VỰNG GỐC mà người dùng nhập vào (chữ Hán, Hiragana, Katakana, ví dụ: 眠る, 朝, hoặc 眠れなかった, 朝だ)",
  "reading": "cách đọc hiragana của từ vựng gốc (chỉ hiragana, ví dụ: ねむる hoặc あさ)",
  "romaji": "cách đọc romaji tương ứng của từ vựng gốc",
  "sinoVietnamese": "âm Hán Việt của TẤT CẢ các chữ Hán có trong từ (BẮT BUỘC, ví dụ: 眠る có chữ 眠 âm Hán Việt là Miên, 朝 là Triều). Nếu không có Kanji thì để trống.",
  "meaning": "nghĩa tiếng Việt (ngắn gọn, chính xác)",
  "wordType": "loại từ (CHỌN 1 TRONG CÁC GIÁ TRỊ: 'Danh từ', 'Động từ nhóm I (Tha động từ)', 'Động từ nhóm I (Tự động từ)', 'Động từ nhóm I', 'Động từ nhóm II (Tha động từ)', 'Động từ nhóm II (Tự động từ)', 'Động từ nhóm II', 'Động từ nhóm III (Tha động từ)', 'Động từ nhóm III (Tự động từ)', 'Động từ nhóm III', 'Tính từ i', 'Tính từ na', 'Trạng từ', 'Ngữ pháp', 'Khác'). Nếu là động từ, BẮT BUỘC chỉ rõ là Tha động từ hay Tự động từ (ví dụ: 乾かす là 'Động từ nhóm I (Tha động từ)', 乾く là 'Động từ nhóm I (Tự động từ)').",
  "forms": [
    // BẮT BUỘC TRẢ VỀ ĐẦY ĐỦ CÁC THỂ LỊCH SỰ VÀ THỂ NGẮN.
    // Đối với Động từ: "Thể từ điển (ngắn)", "Thể lịch sự (ます)", "Thể て", "Thể quá khứ ngắn (た)", "Thể quá khứ lịch sự (ました)", "Thể phủ định ngắn (ない)", "Thể phủ định lịch sự (ません)", "Thể quá khứ phủ định ngắn (thể なかった)", "Thể quá khứ phủ định lịch sự (thể ませんでした)", "Thể khả năng", "Thể khả năng (phủ định)", "Thể khả năng (quá khứ phủ định)" (ĐẶC BIỆT: 眠れなかった), "Thể điều kiện", "Thể ý chí", "Thể mệnh lệnh", "Thể cấm chỉ", "Thể bị động", "Thể sai khiến", "Thể sai khiến bị động", và 4 dạng của thể muốn (~たい).
    // Đối với Danh từ: "Khẳng định hiện tại (thể ngắn - だ)" (ví dụ: 朝だ), "Khẳng định hiện tại (thể lịch sự - です)" (ví dụ: 朝です), "Phủ định hiện tại (thể ngắn - ではない)", "Phủ định hiện tại (thể lịch sự - ではありません)", "Quá khứ khẳng định (thể ngắn - だった)", "Quá khứ khẳng định (thể lịch sự - でした)", "Quá khứ phủ định (thể ngắn - ではなかった)", "Quá khứ phủ định (thể lịch sự - ではありませんでした)", "Thể て (thể nối - で)".
    // Đối với Tính từ na/i: Đầy đủ các thì khẳng định, phủ định, quá khứ ngắn và lịch sự.
    {
      "name": "Tên thể (ví dụ: Khẳng định hiện tại (thể ngắn - だ) hoặc Thể khả năng (quá khứ phủ định))",
      "value": "cách viết của thể này (ví dụ: 朝だ hoặc 眠れなかった)",
      "reading": "cách đọc hiragana của thể này (ví dụ: あさだ hoặc ねむれなかった)",
      "romaji": "cách đọc romaji (ví dụ: asa da hoặc nemurenakatta)",
      "meaning": "nghĩa tiếng Việt (ví dụ: là buổi sáng hoặc đã không thể ngủ được)"
    }
  ],
  "examples": [
    // BẮT BUỘC TẠO CHÍNH XÁC 10 VÍ DỤ ĐA DẠNG CHO TỪ VỰNG NÀY, ĐI TỪ DỄ ĐẾN KHÓ.
    {
      "sentence": "câu ví dụ tiếng Nhật chứa từ vựng hoặc thể của từ",
      "furigana": "câu ví dụ tiếng Nhật gắn Furigana cho chữ Hán dạng 漢字[かんじ], vd: 食[た]べる",
      "reading": "cách đọc hiragana của cả câu ví dụ",
      "romaji": "cách đọc romaji của cả câu",
      "translation": "nghĩa tiếng Việt của câu ví dụ"
    }
  ]
}`;
      
      let text = '';
      let modelUsed = 'gemini-4-hydrogen';
      let success = false;
      let lastError: any = null;
      if (process.env.GEMINI_API_KEY && !success) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build'
              }
            }
          });
          const resMeta = await generateGeminiContentWithMeta(ai, prompt);
          text = resMeta.text;
          modelUsed = resMeta.modelUsed;
          success = true;
        } catch (e: any) {
          e.provider = 'Gemini';
          lastError = e;
        }
      }

      if (process.env.OPENAI_API_KEY && !success) {
        try {
          const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
          const chatCompletion = await openai.chat.completions.create({
            messages: [{ role: "user", content: prompt }],
            model: "gpt-4o-mini",
            response_format: { type: "json_object" },
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'gpt-4o-mini';
          success = true;
        } catch (e: any) {
          e.provider = 'OpenAI';
          lastError = e;
          if (!e.message.includes('429')) console.error('OpenAI failed:', e.message);
        }
      }
      if (process.env.GROQ_API_KEY && !success) {
        try {
          const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
          const chatCompletion = await groq.chat.completions.create({
            messages: [{ role: "user", content: prompt }],
            model: "llama-3.3-70b-versatile",
            response_format: { type: "json_object" },
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'llama-3.3-70b-versatile';
          success = true;
        } catch (e: any) {
          e.provider = 'Groq';
          lastError = e;
          if (!e.message.includes('429')) console.error('Groq failed:', e.message);
        }
      }

      if (!success) {
        const rawMsg = lastError?.message || String(lastError || 'Không thể kết nối AI');
        const isQuota = lastError?.status === 429 || rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('Quota exceeded') || rawMsg.includes('rate limit');
        const isAuth = lastError?.status === 403 || lastError?.status === 401 || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('API_KEY_INVALID');
        const is503 = lastError?.status === 503 || rawMsg.includes('503') || rawMsg.includes('high demand') || rawMsg.includes('UNAVAILABLE');

        if (isQuota) {
          const isMinute = lastError?.quotaType === 'minute';
          const retryAfterSeconds = lastError?.retryAfterSeconds || (isMinute ? 60 : undefined);
          return res.status(429).json({
            error: isMinute
              ? `Đã chạm giới hạn tốc độ phút (${lastError?.model || 'Gemini'}). Đợi khoảng ${retryAfterSeconds || 60} giây để hệ thống tự chạy tiếp.`
              : 'Đã hết hạn mức ngày của các model miễn phí (429). Các từ đã làm xong đã được lưu — bạn có thể kiểm tra/nâng cấp API Key trả phí trong Settings > Secrets để tăng hạn mức.',
            code: 'QUOTA_EXHAUSTED',
            model: lastError?.model || 'gemini-4-hydrogen',
            quotaType: lastError?.quotaType || 'daily',
            retryAfterSeconds
          });
        }
        if (isAuth) {
          return res.status(403).json({
            error: 'API Key không hợp lệ hoặc không có quyền truy cập. Vui lòng kiểm tra Settings > Secrets.',
            code: 'API_KEY_ERROR'
          });
        }
        if (is503) {
          return res.status(503).json({
            error: 'Hệ thống AI đang quá tải, vui lòng thử lại sau ít phút (503).',
            code: 'UNAVAILABLE'
          });
        }
        return res.status(500).json({
          error: 'Không thể lấy dữ liệu từ AI lúc này. Vui lòng thử lại sau.',
          code: 'AI_FAILED'
        });
      }

      const parsedData = normalizeVocabEntry(parseJsonFlexible(text), String(word || ''));
      if (parsedData) {
        parsedData._modelUsed = modelUsed;
      }
      res.json(parsedData);
    } catch (error: any) {
      let errorMsg = error?.message || 'Failed to generate vocabulary data';
      const isQuota = error?.status === 429 || errorMsg.includes('429') || errorMsg.includes('RESOURCE_EXHAUSTED') || errorMsg.includes('Quota exceeded');
      const is503 = error?.status === 503 || errorMsg.includes('503') || errorMsg.includes('high demand') || errorMsg.includes('UNAVAILABLE');
      if (isQuota) {
        return res.status(429).json({
          error: 'Đã hết hạn mức gọi AI (429). Vui lòng đợi hoặc kiểm tra API Key trong Settings > Secrets.',
          code: 'QUOTA_EXHAUSTED',
          quotaType: error?.quotaType || 'daily',
          retryAfterSeconds: error?.retryAfterSeconds
        });
      }
      if (is503) {
        return res.status(503).json({
          error: 'Hệ thống AI đang quá tải, vui lòng thử lại sau ít phút (503).',
          code: 'UNAVAILABLE'
        });
      }
      res.status(500).json({ error: errorMsg, code: 'AI_FAILED' });
    }
  });

  app.post('/api/explain-kanji', async (req, res) => {
    try {
      const kanji = String(req.body?.kanji || '').trim();
      const relatedWords = Array.isArray(req.body?.relatedWords) ? req.body.relatedWords.slice(0, 6) : [];
      if (!kanji) {
        return res.status(400).json({ error: 'Thiếu chữ Kanji cần giải thích.' });
      }

      if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) {
        return res.status(500).json({ error: 'Chưa cấu hình API Key AI trên máy chủ.' });
      }

      const relatedHint = relatedWords.length > 0
        ? `Các từ vựng liên quan có trong bài: ${relatedWords.map((w: any) => `${w.kanji || ''}${w.reading ? ` (${w.reading})` : ''}: ${w.meaning || ''}`).join('; ')}.`
        : '';

      const prompt = `Bạn là chuyên gia giảng dạy Kanji tiếng Nhật cho người Việt. Hãy phân tích ngắn gọn, súc tích và dễ nhớ nhất cho DUY NHẤT chữ Kanji: "${kanji}".
${relatedHint}
YÊU CẦU:
- Tuyệt đối KHÔNG dùng ký tự Markdown (**in đậm**, *nghiêng*, ###, v.v.). Chỉ dùng văn bản thuần túy, rõ ràng.
- Trả về đúng JSON hợp lệ theo mẫu sau:
{
  "kanji": "${kanji}",
  "sinoVietnamese": "ÂM HÁN VIỆT VIẾT HOA (ví dụ: THỰC, HỌC, NHẬT). Nếu có nhiều âm phổ biến thì cách nhau bằng dấu /",
  "onyomi": "Âm On viết bằng Katakana (ví dụ: ショク・ジキ)",
  "kunyomi": "Âm Kun viết bằng Hiragana (ví dụ: た(べる)・く(う), nếu ít dùng có thể để ngắn gọn)",
  "coreMeaning": "Nghĩa gốc ngắn gọn bằng tiếng Việt (4-10 từ)",
  "explanation": "Phân tích cấu tạo các bộ thủ cấu thành chữ ${kanji} và mẹo liên tưởng ngắn gọn, dễ nhớ bằng tiếng Việt (3-5 câu, súc tích)."
}`;

      let text = '';
      let modelUsed = 'gemini-4-hydrogen';
      let success = false;
      let lastError: any = null;

      if (process.env.GEMINI_API_KEY && !success) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
          });
          const resMeta = await generateGeminiContentWithMeta(ai, prompt);
          text = resMeta.text;
          modelUsed = resMeta.modelUsed;
          success = true;
        } catch (e: any) {
          lastError = e;
        }
      }

      if (process.env.OPENAI_API_KEY && !success) {
        try {
          const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
          const chatCompletion = await openai.chat.completions.create({
            messages: [{ role: 'user', content: prompt }],
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' }
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'gpt-4o-mini';
          success = true;
        } catch (e: any) {
          lastError = e;
        }
      }

      if (process.env.GROQ_API_KEY && !success) {
        try {
          const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
          const chatCompletion = await groq.chat.completions.create({
            messages: [{ role: 'user', content: prompt }],
            model: 'llama-3.3-70b-versatile',
            response_format: { type: 'json_object' }
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'llama-3.3-70b-versatile';
          success = true;
        } catch (e: any) {
          lastError = e;
        }
      }

      if (!success) {
        const rawMsg = lastError?.message || String(lastError || 'Không thể kết nối AI');
        const isQuota = lastError?.status === 429 || rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('Quota exceeded');
        return res.status(isQuota ? 429 : 500).json({
          error: isQuota
            ? 'Đã chạm giới hạn lượt gọi AI lúc này, vui lòng thử lại sau ít phút.'
            : 'Không thể tải giải thích chữ Kanji lúc này.'
        });
      }

      const parsed = parseJsonFlexible(text) || {};
      const cleanStr = (v: unknown) =>
        String(v || '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/__([^_]+)__/g, '$1')
          .trim();

      res.json({
        kanji,
        sinoVietnamese: cleanStr(parsed.sinoVietnamese),
        onyomi: cleanStr(parsed.onyomi),
        kunyomi: cleanStr(parsed.kunyomi),
        coreMeaning: cleanStr(parsed.coreMeaning),
        explanation: cleanStr(parsed.explanation),
        modelUsed
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || 'Lỗi khi giải thích chữ Kanji.' });
    }
  });

  app.post('/api/generate-vocab-batch', async (req, res) => {
    try {
      const rawWords = Array.isArray(req.body?.words) ? req.body.words : [];
      const words: string[] = rawWords
        .map((w: any) => String(w || '').trim())
        .filter(Boolean)
        .slice(0, 5);

      if (words.length === 0) {
        return res.status(400).json({ error: 'Danh sách từ vựng trống.' });
      }

      if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) {
        return res.status(500).json({ error: 'API_KEY is missing. Vui lòng thiết lập GEMINI_API_KEY, OPENAI_API_KEY hoặc GROQ_API_KEY trong Settings.' });
      }

      const wordsListText = words.map((w, idx) => `${idx + 1}. "${w}"`).join('\n');
      const prompt = `Bạn là chuyên gia ngôn ngữ tiếng Nhật. Hãy phân tích ĐỒNG THỜI ${words.length} từ vựng/ngữ pháp tiếng Nhật dưới đây trong MỘT phản hồi JSON duy nhất để tiết kiệm lượt gọi API.

DANH SÁCH TỪ CẦN PHÂN TÍCH (giữ đúng thứ tự):
${wordsListText}

QUY TẮC BẮT BUỘC (chỉ dùng văn bản thuần túy, KHÔNG dùng Markdown):
1. "kanji": Giữ nguyên chính xác từng từ đầu vào ở danh sách trên.
2. "reading": Cách đọc Hiragana chuẩn của từ.
3. "romaji": Cách đọc Romaji tương ứng.
4. "sinoVietnamese": Âm Hán Việt của TẤT CẢ chữ Hán có trong từ (bắt buộc nếu có Kanji; để trống nếu thuần Hiragana/Katakana).
5. "meaning": Nghĩa tiếng Việt ngắn gọn, chính xác.
6. "kanjiExplanation": Nếu từ có Kanji, giải thích ngắn gọn cấu tạo bộ thủ / ý nghĩa từng chữ Hán. Nếu không có Kanji thì để trống.
7. "wordType": CHỌN 1 GIÁ TRỊ: 'Danh từ', 'Động từ nhóm I (Tha động từ)', 'Động từ nhóm I (Tự động từ)', 'Động từ nhóm I', 'Động từ nhóm II (Tha động từ)', 'Động từ nhóm II (Tự động từ)', 'Động từ nhóm II', 'Động từ nhóm III (Tha động từ)', 'Động từ nhóm III (Tự động từ)', 'Động từ nhóm III', 'Tính từ i', 'Tính từ na', 'Trạng từ', 'Ngữ pháp', 'Khác'. Với động từ, BẮT BUỘC ghi rõ Tha động từ hoặc Tự động từ nếu xác định được.
8. "forms": Mảng các thể chia cơ bản quan trọng (hệ thống backend sẽ bổ sung nốt các biến thể chuẩn cho Động từ/Tính từ/Danh từ, nhưng với thể đặc biệt hoặc dạng đã chia như Thể lịch sự, Thể て, Thể ない, Thể quá khứ た, Thể khả năng, Thể bị động, Thể sai khiến, ~たい, [Danh từ]だ... hãy điền đầy đủ { name, value, reading, romaji, meaning }).
9. "examples": Mỗi từ BẮT BUỘC tạo 8 đến 10 câu ví dụ tự nhiên, đúng ngữ pháp, xếp từ dễ đến khó, có chủ ngữ và ngữ cảnh rõ ràng. Mỗi ví dụ gồm { sentence, furigana (dạng 漢字[かんじ]), reading, romaji, translation }.

Trả về JSON hợp lệ theo đúng cấu trúc:
{
  "items": [
    {
      "kanji": "từ gốc đầu vào",
      "reading": "...",
      "romaji": "...",
      "sinoVietnamese": "...",
      "meaning": "...",
      "kanjiExplanation": "...",
      "wordType": "...",
      "forms": [
        { "name": "...", "value": "...", "reading": "...", "romaji": "...", "meaning": "..." }
      ],
      "examples": [
        { "sentence": "...", "furigana": "...", "reading": "...", "romaji": "...", "translation": "..." }
      ]
    }
  ]
}`;

      let text = '';
      let modelUsed = 'gemini-4-hydrogen';
      let success = false;
      let lastError: any = null;

      if (process.env.GEMINI_API_KEY && !success) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build'
              }
            }
          });
          const resMeta = await generateGeminiContentWithMeta(ai, prompt);
          text = resMeta.text;
          modelUsed = resMeta.modelUsed;
          success = true;
        } catch (e: any) {
          e.provider = 'Gemini';
          lastError = e;
        }
      }

      if (process.env.OPENAI_API_KEY && !success) {
        try {
          const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
          const chatCompletion = await openai.chat.completions.create({
            messages: [{ role: 'user', content: prompt }],
            model: 'gpt-4o-mini',
            response_format: { type: 'json_object' }
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'gpt-4o-mini';
          success = true;
        } catch (e: any) {
          e.provider = 'OpenAI';
          lastError = e;
        }
      }

      if (process.env.GROQ_API_KEY && !success) {
        try {
          const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
          const chatCompletion = await groq.chat.completions.create({
            messages: [{ role: 'user', content: prompt }],
            model: 'llama-3.3-70b-versatile',
            response_format: { type: 'json_object' }
          });
          text = chatCompletion.choices[0]?.message?.content || '';
          modelUsed = 'llama-3.3-70b-versatile';
          success = true;
        } catch (e: any) {
          e.provider = 'Groq';
          lastError = e;
        }
      }

      if (!success) {
        const rawMsg = lastError?.message || String(lastError || 'Không thể kết nối AI');
        const isQuota = lastError?.status === 429 || rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('Quota exceeded') || rawMsg.includes('rate limit');
        const isAuth = lastError?.status === 403 || lastError?.status === 401 || rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('API_KEY_INVALID');
        const is503 = lastError?.status === 503 || rawMsg.includes('503') || rawMsg.includes('high demand') || rawMsg.includes('UNAVAILABLE');

        if (isQuota) {
          const isMinute = lastError?.quotaType === 'minute';
          const retryAfterSeconds = lastError?.retryAfterSeconds || (isMinute ? 60 : undefined);
          return res.status(429).json({
            error: isMinute
              ? `Đã chạm giới hạn tốc độ phút (${lastError?.model || 'Gemini'}). Đợi khoảng ${retryAfterSeconds || 60} giây để chạy tiếp.`
              : 'Đã hết hạn mức ngày của các model miễn phí (429). Các từ đã làm xong đã được lưu — bạn có thể kiểm tra/nâng cấp API Key trả phí trong Settings > Secrets để có hạn mức cao hơn.',
            code: 'QUOTA_EXHAUSTED',
            model: lastError?.model || 'gemini-4-hydrogen',
            quotaType: lastError?.quotaType || 'daily',
            retryAfterSeconds
          });
        }
        if (isAuth) {
          return res.status(403).json({
            error: 'API Key không hợp lệ hoặc không có quyền truy cập. Vui lòng kiểm tra Settings > Secrets.',
            code: 'API_KEY_ERROR'
          });
        }
        if (is503) {
          return res.status(503).json({
            error: 'Hệ thống AI đang quá tải, vui lòng thử lại sau ít phút (503).',
            code: 'UNAVAILABLE'
          });
        }
        return res.status(500).json({
          error: 'Không thể lấy dữ liệu hàng loạt từ AI lúc này. Vui lòng thử lại sau.',
          code: 'AI_FAILED'
        });
      }

      const parsed = parseJsonFlexible(text);
      const rawItems = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.items)
          ? parsed.items
          : Array.isArray(parsed?.results)
            ? parsed.results
            : [];

      const usedIndices = new Set<number>();
      const normalizedByWord = words.map((w, idx) => {
        // Prefer exact match on kanji
        let matchedIdx = rawItems.findIndex((it: any, rIdx: number) =>
          !usedIndices.has(rIdx) && String(it?.kanji || '').trim() === w
        );
        // Fallback to positional index if available and unused
        if (matchedIdx === -1 && !usedIndices.has(idx) && rawItems[idx]) {
          matchedIdx = idx;
        }
        if (matchedIdx === -1) {
          return { word: w, data: null };
        }
        usedIndices.add(matchedIdx);
        const normalized = normalizeVocabEntry(rawItems[matchedIdx], w);
        return { word: w, data: normalized };
      });

      res.json({
        items: normalizedByWord,
        modelUsed
      });
    } catch (error: any) {
      const errorMsg = error?.message || 'Failed to generate batch vocabulary data';
      const isQuota = error?.status === 429 || errorMsg.includes('429') || errorMsg.includes('RESOURCE_EXHAUSTED') || errorMsg.includes('Quota exceeded');
      if (isQuota) {
        return res.status(429).json({
          error: 'Đã hết hạn mức gọi AI (429). Vui lòng đợi hoặc kiểm tra API Key trong Settings > Secrets.',
          code: 'QUOTA_EXHAUSTED',
          quotaType: error?.quotaType || 'daily',
          retryAfterSeconds: error?.retryAfterSeconds
        });
      }
      res.status(500).json({ error: errorMsg, code: 'AI_FAILED' });
    }
  });

  // Furigana In-memory Cache
  const furiganaCache = new Map<string, string>();

  app.post('/api/generate-furigana', async (req, res) => {
    try {
      const { sentence } = req.body;
      if (!sentence || !String(sentence).trim()) {
        return res.status(400).json({ error: 'Sentence is required' });
      }

      const cleanSentence = String(sentence).trim();
      
      // If there are no Kanji characters, return immediately
      if (!/[\u4e00-\u9faf々]/.test(cleanSentence)) {
        return res.json({ furigana: cleanSentence, reading: cleanSentence });
      }

      if (furiganaCache.has(cleanSentence)) {
        return res.json({ furigana: furiganaCache.get(cleanSentence) });
      }

      if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY) {
        return res.status(500).json({ error: 'Chưa cấu hình API Key trên server.' });
      }

      const prompt = `Bạn là chuyên gia ngôn ngữ tiếng Nhật. Nhiệm vụ của bạn là thêm Furigana (cách đọc Hiragana) chính xác 100% theo ngữ cảnh cho các chữ Hán (Kanji) trong câu tiếng Nhật sau.

Câu tiếng Nhật:
"${cleanSentence}"

QUY TẮC BẮT BUỘC:
1. Giữ nguyên toàn bộ câu gốc (kể cả trợ từ は, が, を, dấu câu, số, chữ Katakana, Hiragana).
2. Với mỗi chữ Hán (Kanji) hoặc cụm từ Hán ghép, gắn cách đọc Hiragana ngay sau chữ Hán đó trong cặp ngoặc vuông [ ]. Ví dụ: 漢字[かんじ], 勉強[べんきょう]する, 散歩[さんぽ]する.
3. Đối với động từ, tính từ có okurigana, CHỈ đặt Furigana cho chữ Hán:
   - 食[た]べる (thay vì 食べる[たべる])
   - 行[い]く (thay vì 行く[いく])
   - 新[あたら]しい (thay vì 新しい[あたらしい])
   - 楽[たの]しい (thay vì 楽しい[たのしい])
4. Đảm bảo cách đọc CHÍNH XÁC theo ngữ cảnh câu:
   - Phân biệt âm Kun/On và từ nhiều cách đọc (Ví dụ: 行く là 行[い]く hay 行[おこな]う; 一日 là 一日[ついたち] hay 一日[いちにち]; 方 là 方[かた] hay 方[ほう]; 今朝 là 今朝[けさ]; 明日 là 明日[あした] hay 明日[あす]).
5. Trả về đúng định dạng JSON:
{
  "furigana": "câu hoàn chỉnh dạng 漢字[かんじ]",
  "reading": "cách đọc hiragana của toàn bộ câu"
}`;

      let text = '';
      let success = false;
      let lastError: any = null;

      if (process.env.GEMINI_API_KEY && !success) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build'
              }
            }
          });
          text = await generateGeminiContentWithFallback(ai, prompt);
          success = true;
        } catch (e: any) {
          e.provider = 'Gemini';
          lastError = e;
          console.error('Gemini furigana failed:', e.message);
        }
      }

      if (process.env.OPENAI_API_KEY && !success) {
        try {
          const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
          const response = await openai.chat.completions.create({
            model: 'gpt-4o-mini',
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_object' }
          });
          text = response.choices[0].message.content || '';
          success = true;
        } catch (e: any) {
          e.provider = 'OpenAI';
          lastError = e;
        }
      }

      if (process.env.GROQ_API_KEY && !success) {
        try {
          const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
          const response = await groq.chat.completions.create({
            model: 'llama-3.3-70b-versatile',
            messages: [{ role: 'user', content: prompt }],
            response_format: { type: 'json_object' }
          });
          text = response.choices[0].message.content || '';
          success = true;
        } catch (e: any) {
          e.provider = 'Groq';
          lastError = e;
        }
      }

      if (!success) {
        throw lastError || new Error('Không thể tạo Furigana bằng AI.');
      }

      const parsed = JSON.parse(text);
      const furiganaResult = parsed.furigana || cleanSentence;
      furiganaCache.set(cleanSentence, furiganaResult);

      res.json({
        furigana: furiganaResult,
        reading: parsed.reading || ''
      });
    } catch (error: any) {
      console.error('Error generating furigana:', error);
      res.status(500).json({ error: error.message || 'Lỗi khi tạo Furigana từ AI' });
    }
  });

  
  
  // Track if Inworld TTS is out of credits to avoid unnecessary failed calls and noisy error logs
  // When exhausted, will automatically test again after 10 minutes to see if credits are replenished.
  let inworldQuotaExhaustedUntil = 0;
  const isServerInworldAvailable = () => Date.now() > inworldQuotaExhaustedUntil;

  // Helper function to synthesize audio via Google Translate TTS
  async function synthesizeGoogleTTS(text: string): Promise<Buffer> {
    const url = 'https://translate.google.com/translate_tts?ie=UTF-8&q=' + encodeURIComponent(text) + '&tl=ja&client=tw-ob';
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });
    if (!response.ok) {
      throw new Error(`Google TTS failed with status: ${response.status}`);
    }
    const arrayBuf = await response.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  app.post('/api/tts', async (req, res) => {
    try {
      const { text, voiceId = "Hina", speakingRate = 0.85 } = req.body;
      if (!text || !String(text).trim()) {
        return res.status(400).json({ error: 'Text is required' });
      }
      
      const cleanText = String(text).trim();
      const hash = crypto.createHash('md5').update(`${cleanText}_${voiceId}_${speakingRate}`).digest('hex');
      const audioFilename = `tts_${hash}.mp3`;
      const audioFilePath = path.join(AUDIO_DIR, audioFilename);
      const audioUrl = `/api/audio/${audioFilename}`;

      // Check server disk cache first
      if (fs.existsSync(audioFilePath)) {
        try {
          const fileBuffer = fs.readFileSync(audioFilePath);
          return res.json({ 
            audioContent: fileBuffer.toString('base64'),
            audioUrl,
            cached: true 
          });
        } catch (readErr) {
          console.warn("Could not read cached audio file, regenerating:", readErr);
        }
      }

      // Try Inworld TTS only if not temporarily suspended due to credit exhaustion
      const apiKey = process.env.INWORLD_API_KEY;
      let audioBuffer: Buffer | null = null;

      if (apiKey && isServerInworldAvailable()) {
        try {
          const response = await fetch('https://api.inworld.ai/tts/v1/voice', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Basic ${apiKey}`
            },
            body: JSON.stringify({
              text: cleanText,
              voiceId: voiceId,
              modelId: "inworld-tts-1.5-max",
              audioConfig: {
                speakingRate: speakingRate
              },
              temperature: 1
            })
          });

          if (response.ok) {
            const data = await response.json();
            if (data.audioContent) {
              audioBuffer = Buffer.from(data.audioContent, 'base64');
              inworldQuotaExhaustedUntil = 0; // successfully recovered!
            }
          } else {
            if (response.status === 402 || response.status === 429) {
              // Pause Inworld attempts for 10 minutes, then auto-retry
              inworldQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
            }
          }
        } catch (inworldErr) {
          // silently fallback
        }
      }

      // Fallback: Google TTS
      if (!audioBuffer) {
        try {
          audioBuffer = await synthesizeGoogleTTS(cleanText);
        } catch (fallbackErr) {
          console.error('Google TTS fallback also failed:', fallbackErr);
        }
      }

      if (!audioBuffer) {
        return res.status(500).json({ error: 'Không thể tạo âm thanh AI vào lúc này.' });
      }

      // Save to disk cache
      try {
        fs.writeFileSync(audioFilePath, audioBuffer);
      } catch (writeErr) {
        console.warn("Failed to write audio cache file to disk:", writeErr);
      }

      return res.json({ 
        audioContent: audioBuffer.toString('base64'),
        audioUrl 
      });
    } catch (error: any) {
      console.error('Error in /api/tts:', error);
      res.status(500).json({ error: 'Internal server error: ' + error.message });
    }
  });

  // Direct audio streaming for any browser or HTML5 audio
  app.get('/api/tts', async (req, res) => {
    try {
      const text = String(req.query.text || '').trim();
      if (!text) return res.status(400).send('Text is required');
      
      const voiceId = String(req.query.voiceId || 'Hina');
      const speakingRate = 0.85;
      const hash = crypto.createHash('md5').update(`${text}_${voiceId}_${speakingRate}`).digest('hex');
      const audioFilename = `tts_${hash}.mp3`;
      const audioFilePath = path.join(AUDIO_DIR, audioFilename);

      if (fs.existsSync(audioFilePath)) {
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'public, max-age=2592000');
        return fs.createReadStream(audioFilePath).pipe(res);
      }

      const apiKey = process.env.INWORLD_API_KEY;
      let audioBuffer: Buffer | null = null;

      if (apiKey && isServerInworldAvailable()) {
        try {
          const response = await fetch('https://api.inworld.ai/tts/v1/voice', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Basic ${apiKey}`
            },
            body: JSON.stringify({
              text,
              voiceId,
              modelId: "inworld-tts-1.5-max",
              audioConfig: { speakingRate },
              temperature: 1
            })
          });

          if (response.ok) {
            const data = await response.json();
            if (data.audioContent) {
              audioBuffer = Buffer.from(data.audioContent, 'base64');
              inworldQuotaExhaustedUntil = 0;
            }
          } else {
            if (response.status === 402 || response.status === 429) {
              inworldQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
            }
          }
        } catch (e) {
          // ignore and fallback
        }
      }

      if (!audioBuffer) {
        try {
          audioBuffer = await synthesizeGoogleTTS(text);
        } catch (e) {}
      }

      if (audioBuffer) {
        try {
          fs.writeFileSync(audioFilePath, audioBuffer);
        } catch (writeErr) {}
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'public, max-age=2592000');
        return res.send(audioBuffer);
      }
      res.status(500).send('No audio content');
    } catch (err: any) {
      res.status(500).send('Server error: ' + err.message);
    }
  });

  // Endpoint to upload custom user audio files
  app.post('/api/upload-audio', async (req, res) => {
    try {
      const { base64Data, filename } = req.body;
      if (!base64Data) {
        return res.status(400).json({ error: 'base64Data is required' });
      }
      const cleanBase64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      const buffer = Buffer.from(cleanBase64, 'base64');
      const safeName = (filename || 'custom_audio').replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40);
      const uniqueFilename = `custom_${Date.now()}_${safeName}.mp3`;
      const filePath = path.join(AUDIO_DIR, uniqueFilename);
      fs.writeFileSync(filePath, buffer);
      
      const audioUrl = `/api/audio/${uniqueFilename}`;
      res.json({ audioUrl });
    } catch (err: any) {
      console.error('Error in /api/upload-audio:', err);
      res.status(500).json({ error: 'Failed to upload audio: ' + err.message });
    }
  });

  // ==================== RELAXATION MUSIC (.m4a) ROUTES (ADMIN GUARDED) ====================
  app.post(
    '/api/music/upload',
    requireMusicAdmin,
    express.raw({
      type: ['audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'application/octet-stream'],
      limit: '50mb',
    }),
    async (req, res) => {
      try {
        const rawFilename = decodeURIComponent(String(req.headers['x-file-name'] || 'track.m4a'));
        if (!/\.m4a$/i.test(rawFilename.trim())) {
          return res.status(400).json({ error: 'Chỉ hỗ trợ tải lên định dạng nhạc .m4a' });
        }

        const buffer = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buffer || buffer.length === 0) {
          return res.status(400).json({ error: 'Dữ liệu file nhạc trống hoặc không hợp lệ.' });
        }
        if (buffer.length > 50 * 1024 * 1024) {
          return res.status(413).json({ error: 'Dung lượng file .m4a vượt quá giới hạn 50MB.' });
        }
        if (!isValidM4aBuffer(buffer)) {
          return res.status(400).json({ error: 'Nội dung file không đúng định dạng âm thanh .m4a hợp lệ.' });
        }

        const uniqueId = `${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
        const uniqueFilename = `track_${uniqueId}.m4a`;
        const resolvedPath = path.resolve(RESOLVED_MUSIC_DIR, uniqueFilename);
        if (!resolvedPath.startsWith(RESOLVED_MUSIC_DIR + path.sep)) {
          return res.status(400).json({ error: 'Đường dẫn tệp không hợp lệ.' });
        }

        await fs.promises.writeFile(resolvedPath, buffer);

        let parsedMeta: ReturnType<typeof parseM4aMetadata> = {};
        try {
          parsedMeta = parseM4aMetadata(buffer);
        } catch (metaErr) {
          console.warn('[Music] Metadata parse warning:', metaErr);
        }

        let coverUrl: string | undefined;
        let coverFilename: string | undefined;
        if (parsedMeta.cover) {
          const candidateCoverName = `cover_${uniqueId}.${parsedMeta.cover.ext}`;
          const resolvedCoverPath = path.resolve(RESOLVED_COVERS_DIR, candidateCoverName);
          if (resolvedCoverPath.startsWith(RESOLVED_COVERS_DIR + path.sep)) {
            await fs.promises.writeFile(resolvedCoverPath, parsedMeta.cover.data);
            coverFilename = candidateCoverName;
            coverUrl = `/api/music/cover/${candidateCoverName}`;
          }
        }

        res.json({
          audioUrl: `/api/music/stream/${uniqueFilename}`,
          filename: uniqueFilename,
          fileSize: buffer.length,
          ...(coverUrl ? { coverUrl, coverFilename } : {}),
          metadata: {
            ...(parsedMeta.title ? { title: parsedMeta.title } : {}),
            ...(parsedMeta.artist ? { artist: parsedMeta.artist } : {}),
            ...(parsedMeta.album ? { album: parsedMeta.album } : {}),
            ...(parsedMeta.durationSec ? { durationSec: parsedMeta.durationSec } : {}),
          },
        });
      } catch (err: any) {
        console.error('[Music] Upload error:', err);
        res.status(500).json({ error: 'Không thể lưu file nhạc .m4a: ' + (err?.message || 'Lỗi máy chủ') });
      }
    }
  );

  app.get('/api/music/stream/:filename', async (req, res) => {
    try {
      const filename = String(req.params.filename || '');
      if (!/^[a-zA-Z0-9_-]+\.m4a$/i.test(filename)) {
        return res.status(400).json({ error: 'Tên file không hợp lệ' });
      }
      const resolvedPath = path.resolve(RESOLVED_MUSIC_DIR, filename);
      if (!resolvedPath.startsWith(RESOLVED_MUSIC_DIR + path.sep)) {
        return res.status(403).json({ error: 'Truy cập bị từ chối' });
      }

      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(resolvedPath);
      } catch {
        return res.status(404).json({ error: 'Không tìm thấy file nhạc' });
      }

      const fileSize = stat.size;
      const range = req.headers.range;
      res.setHeader('Content-Type', 'audio/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'public, max-age=2592000');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || end >= fileSize || start > end) {
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          return res.status(416).end();
        }

        const chunkSize = end - start + 1;
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
        res.setHeader('Content-Length', chunkSize);
        const stream = fs.createReadStream(resolvedPath, { start, end });
        stream.on('error', () => {
          if (!res.headersSent) res.status(500).end();
        });
        return stream.pipe(res);
      }

      res.status(200);
      res.setHeader('Content-Length', fileSize);
      const stream = fs.createReadStream(resolvedPath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    } catch (err: any) {
      console.error('[Music] Stream error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Lỗi phát file nhạc' });
      }
    }
  });

  app.get('/api/music/cover/:filename', async (req, res) => {
    try {
      const filename = String(req.params.filename || '');
      if (!/^[a-zA-Z0-9_-]+\.(jpg|jpeg|png)$/i.test(filename)) {
        return res.status(400).json({ error: 'Tên ảnh bìa không hợp lệ' });
      }
      const resolvedCoverPath = path.resolve(RESOLVED_COVERS_DIR, filename);
      if (!resolvedCoverPath.startsWith(RESOLVED_COVERS_DIR + path.sep)) {
        return res.status(403).json({ error: 'Truy cập bị từ chối' });
      }

      if (!fs.existsSync(resolvedCoverPath)) {
        return res.status(404).json({ error: 'Không tìm thấy ảnh bìa' });
      }

      const ext = path.extname(filename).toLowerCase();
      res.setHeader('Content-Type', ext === '.png' ? 'image/png' : 'image/jpeg');
      res.setHeader('Cache-Control', 'public, max-age=2592000');
      const stream = fs.createReadStream(resolvedCoverPath);
      stream.on('error', () => {
        if (!res.headersSent) res.status(500).end();
      });
      return stream.pipe(res);
    } catch (err: any) {
      console.error('[Music] Cover stream error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Lỗi tải ảnh bìa' });
      }
    }
  });

  app.delete('/api/music/file/:filename', requireMusicAdmin, async (req, res) => {
    try {
      const filename = String(req.params.filename || '');
      if (!/^[a-zA-Z0-9_-]+\.m4a$/i.test(filename)) {
        return res.status(400).json({ error: 'Tên file không hợp lệ' });
      }
      const resolvedPath = path.resolve(RESOLVED_MUSIC_DIR, filename);
      if (!resolvedPath.startsWith(RESOLVED_MUSIC_DIR + path.sep)) {
        return res.status(403).json({ error: 'Truy cập bị từ chối' });
      }

      if (fs.existsSync(resolvedPath)) {
        await fs.promises.unlink(resolvedPath);
      }

      const coverParam = typeof req.query.cover === 'string' ? req.query.cover : '';
      if (coverParam && /^[a-zA-Z0-9_-]+\.(jpg|jpeg|png)$/i.test(coverParam)) {
        const resolvedCoverPath = path.resolve(RESOLVED_COVERS_DIR, coverParam);
        if (resolvedCoverPath.startsWith(RESOLVED_COVERS_DIR + path.sep) && fs.existsSync(resolvedCoverPath)) {
          await fs.promises.unlink(resolvedCoverPath);
        }
      }

      res.json({ deleted: true });
    } catch (err: any) {
      console.error('[Music] Delete file error:', err);
      res.status(500).json({ error: 'Không thể xóa file nhạc: ' + (err?.message || 'Lỗi máy chủ') });
    }
  });

  // ==================== CLOUDFLARE R2 & SYNOLOGY NAS (S3 / MINIO) MUSIC STORAGE ROUTES ====================
  function parsePublicHttpsHost(raw: string): { ok: boolean; host: string; error?: string } {
    if (!raw) return { ok: false, host: '' };
    const trimmed = raw.trim().replace(/\/+$/, '');
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'https:') {
        return { ok: false, host: '', error: 'S3_ENDPOINT bắt buộc phải sử dụng giao thức HTTPS.' };
      }
      const hostname = parsed.hostname.toLowerCase();
      if (
        !hostname ||
        hostname === 'localhost' ||
        hostname === '::1' ||
        hostname === '0.0.0.0' ||
        /^127\./.test(hostname) ||
        /^10\./.test(hostname) ||
        /^192\.168\./.test(hostname) ||
        /^169\.254\./.test(hostname) ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname) ||
        /^fc00:|^fd00:|^fe80:/i.test(hostname)
      ) {
        return {
          ok: false,
          host: '',
          error: 'S3_ENDPOINT phải là tên miền HTTPS công khai (như DDNS, Tailscale Funnel hoặc Cloudflare Tunnel), không dùng IP nội bộ.',
        };
      }
      return { ok: true, host: parsed.host };
    } catch {
      return { ok: false, host: '', error: 'Định dạng S3_ENDPOINT không hợp lệ.' };
    }
  }

  function getR2RuntimeConfig() {
    const rawEndpoint = String(process.env.S3_ENDPOINT || process.env.R2_ENDPOINT || '').trim();
    const accountId = String(process.env.R2_ACCOUNT_ID || '').trim();
    const usingCustomS3 = Boolean(rawEndpoint);
    const providerType: 'r2' | 's3' = usingCustomS3 ? 's3' : 'r2';

    const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || '').trim();
    const bucketName = String(process.env.S3_BUCKET_NAME || process.env.R2_BUCKET_NAME || '').trim();
    let publicBaseUrl = String(process.env.S3_PUBLIC_URL || process.env.R2_PUBLIC_URL || '')
      .trim()
      .replace(/\/+$/, '');
    if (publicBaseUrl && !/^https?:\/\//i.test(publicBaseUrl)) {
      publicBaseUrl = `https://${publicBaseUrl}`;
    }

    let endpointHost = '';
    let endpointError = '';
    if (rawEndpoint) {
      const parsed = parsePublicHttpsHost(rawEndpoint);
      endpointHost = parsed.host;
      endpointError = parsed.error || '';
    } else if (accountId) {
      endpointHost = `${accountId}.r2.cloudflarestorage.com`;
    }

    const region =
      String(process.env.S3_REGION || process.env.R2_REGION || '').trim() ||
      (usingCustomS3 ? 'us-east-1' : 'auto');

    const missingKeys: string[] = [];
    if (!endpointHost && !endpointError) {
      missingKeys.push(usingCustomS3 ? 'S3_ENDPOINT' : 'S3_ENDPOINT (hoặc R2_ACCOUNT_ID)');
    }
    if (!accessKeyId) missingKeys.push(usingCustomS3 ? 'S3_ACCESS_KEY_ID' : 'S3_ACCESS_KEY_ID / R2_ACCESS_KEY_ID');
    if (!secretAccessKey) missingKeys.push(usingCustomS3 ? 'S3_SECRET_ACCESS_KEY' : 'S3_SECRET_ACCESS_KEY / R2_SECRET_ACCESS_KEY');
    if (!bucketName) missingKeys.push(usingCustomS3 ? 'S3_BUCKET_NAME' : 'S3_BUCKET_NAME / R2_BUCKET_NAME');
    if (!publicBaseUrl) missingKeys.push(usingCustomS3 ? 'S3_PUBLIC_URL' : 'S3_PUBLIC_URL / R2_PUBLIC_URL');

    return {
      configured: missingKeys.length === 0 && Boolean(endpointHost) && !endpointError,
      providerType,
      region,
      accountId,
      accessKeyId,
      secretAccessKey,
      bucketName,
      publicBaseUrl,
      endpointHost,
      endpointError,
      missingKeys,
    };
  }

  function rfc3986Encode(str: string): string {
    return encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  }

  function hmacSha256(key: string | Buffer, data: string): Buffer {
    return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
  }

  function getSigV4Dates(now = new Date()) {
    const iso = now.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
    const dateStamp = iso.slice(0, 10).replace(/-/g, '');
    const amzDate = iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
    return { dateStamp, amzDate };
  }

  function deriveR2SigningKey(secretAccessKey: string, dateStamp: string, region: string): Buffer {
    const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  function createR2PresignedPutUrl(
    cfg: ReturnType<typeof getR2RuntimeConfig>,
    objectKey: string,
    expiresSec = 900
  ): string {
    const { dateStamp, amzDate } = getSigV4Dates();
    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
    const encodedKey = objectKey.split('/').map(rfc3986Encode).join('/');
    const canonicalUri = `/${rfc3986Encode(cfg.bucketName)}/${encodedKey}`;

    const queryPairs: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${cfg.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(expiresSec)],
      ['X-Amz-SignedHeaders', 'host'],
    ];
    queryPairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const canonicalQueryString = queryPairs
      .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`)
      .join('&');

    const canonicalHeaders = `host:${cfg.endpointHost}\n`;
    const canonicalRequest = [
      'PUT',
      canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const canonicalHash = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalHash].join('\n');
    const signingKey = deriveR2SigningKey(cfg.secretAccessKey, dateStamp, cfg.region);
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

    return `https://${cfg.endpointHost}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
  }

  async function executeSignedR2Request(
    cfg: ReturnType<typeof getR2RuntimeConfig>,
    method: 'PUT' | 'DELETE',
    objectKey: string,
    body?: Buffer,
    contentType?: string
  ): Promise<Response> {
    const { dateStamp, amzDate } = getSigV4Dates();
    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
    const encodedKey = objectKey.split('/').map(rfc3986Encode).join('/');
    const canonicalUri = `/${rfc3986Encode(cfg.bucketName)}/${encodedKey}`;
    const payloadHashHex = body
      ? crypto.createHash('sha256').update(body).digest('hex')
      : crypto.createHash('sha256').update('').digest('hex');

    const headersToSign: Record<string, string> = {
      host: cfg.endpointHost,
      'x-amz-content-sha256': payloadHashHex,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      headersToSign['content-type'] = contentType;
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHashHex,
    ].join('\n');

    const canonicalHash = crypto.createHash('sha256').update(canonicalRequest, 'utf8').digest('hex');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, canonicalHash].join('\n');
    const signingKey = deriveR2SigningKey(cfg.secretAccessKey, dateStamp, cfg.region);
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

    const authHeader = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    const fetchHeaders: Record<string, string> = {
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHashHex,
      Authorization: authHeader,
    };
    if (contentType) {
      fetchHeaders['Content-Type'] = contentType;
    }

    return fetch(`https://${cfg.endpointHost}${canonicalUri}`, {
      method,
      headers: fetchHeaders,
      body: body ? new Uint8Array(body) : undefined,
    });
  }

  function isValidImageCoverBuffer(buf: Buffer, ext: 'jpg' | 'png'): boolean {
    if (!buf || buf.length < 16) return false;
    if (ext === 'png') {
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }

  function getHuggingFaceRuntimeConfig() {
    const token = String(process.env.HF_TOKEN || '').trim();
    const rawRepo = String(process.env.HF_DATASET_REPO || 'Trung95/music')
      .trim()
      .replace(/^https?:\/\/huggingface\.co\/datasets\//i, '')
      .replace(/^datasets\//i, '')
      .replace(/\/+$/, '');
    const repoValid = /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(rawRepo);
    const repoName = repoValid ? rawRepo : 'Trung95/music';
    return {
      configured: Boolean(token && repoValid),
      token,
      repoName,
      repoValid,
    };
  }

  app.get('/api/music/r2-status', (_req, res) => {
    const hfCfg = getHuggingFaceRuntimeConfig();
    if (hfCfg.configured) {
      return res.json({
        configured: true,
        providerType: 'huggingface',
        repoName: hfCfg.repoName,
        missingKeys: [],
        publicUrlConfigured: true,
      });
    }

    const cfg = getR2RuntimeConfig();
    if (cfg.configured) {
      return res.json({
        configured: true,
        providerType: cfg.providerType,
        missingKeys: [],
        bucketName: cfg.bucketName || undefined,
        publicUrlConfigured: Boolean(cfg.publicBaseUrl),
      });
    }

    res.json({
      configured: false,
      providerType: 'huggingface',
      repoName: hfCfg.repoName,
      missingKeys: ['HF_TOKEN'],
      s3MissingKeys: cfg.missingKeys,
      publicUrlConfigured: false,
      ...(cfg.endpointError ? { endpointError: cfg.endpointError } : {}),
    });
  });

  app.post('/api/music/r2-presign', requireMusicAdmin, async (req, res) => {
    try {
      const trackId = String(req.body?.trackId || '').trim();
      if (!/^[a-zA-Z0-9_-]{4,128}$/.test(trackId)) {
        return res.status(400).json({ error: 'Mã trackId không hợp lệ.' });
      }

      const hasCover = Boolean(req.body?.hasCover);
      const coverExt: 'jpg' | 'png' = req.body?.coverExt === 'png' ? 'png' : 'jpg';
      const audioKey = `music/${trackId}.m4a`;
      const coverKey = hasCover ? `covers/${trackId}.${coverExt}` : undefined;

      const hfCfg = getHuggingFaceRuntimeConfig();
      if (hfCfg.configured) {
        const baseResolveUrl = `https://huggingface.co/datasets/${hfCfg.repoName}/resolve/main`;
        return res.json({
          providerType: 'huggingface',
          repoName: hfCfg.repoName,
          audioKey,
          audioPublicUrl: `${baseResolveUrl}/${audioKey}`,
          ...(coverKey
            ? {
                coverKey,
                coverPublicUrl: `${baseResolveUrl}/${coverKey}`,
              }
            : {}),
        });
      }

      const cfg = getR2RuntimeConfig();
      if (!cfg.configured) {
        return res.status(503).json({
          error:
            cfg.endpointError ||
            `Chưa cấu hình HF_TOKEN để tải lên Hugging Face (${hfCfg.repoName}). Hãy thêm HF_TOKEN trong Settings → Secrets hoặc dùng tab "Dán link HTTPS".`,
          code: 'R2_NOT_CONFIGURED',
          missingKeys: ['HF_TOKEN'],
        });
      }

      const audioUploadUrl = createR2PresignedPutUrl(cfg, audioKey, 900);
      const audioPublicUrl = `${cfg.publicBaseUrl}/${audioKey}`;

      let coverUploadUrl: string | undefined;
      let coverPublicUrl: string | undefined;
      if (coverKey) {
        coverUploadUrl = createR2PresignedPutUrl(cfg, coverKey, 900);
        coverPublicUrl = `${cfg.publicBaseUrl}/${coverKey}`;
      }

      res.json({
        providerType: cfg.providerType,
        audioKey,
        audioUploadUrl,
        audioPublicUrl,
        ...(coverKey ? { coverKey, coverUploadUrl, coverPublicUrl } : {}),
      });
    } catch (err: any) {
      console.error('[Music Storage] Presign error:', err);
      res.status(500).json({ error: 'Không thể khởi tạo tải lên kho lưu trữ nhạc.' });
    }
  });

  app.post(
    '/api/music/hf-upload',
    requireMusicAdmin,
    express.raw({
      type: [
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/aac',
        'image/jpeg',
        'image/png',
        'application/octet-stream',
      ],
      limit: '35mb',
    }),
    async (req, res) => {
      try {
        const hfCfg = getHuggingFaceRuntimeConfig();
        if (!hfCfg.configured) {
          return res.status(503).json({
            error: `Chưa cấu hình HF_TOKEN để tải nhạc lên Hugging Face (${hfCfg.repoName}).`,
            code: 'R2_NOT_CONFIGURED',
            missingKeys: ['HF_TOKEN'],
          });
        }

        const trackId = String(req.headers['x-track-id'] || '').trim();
        const kind = String(req.headers['x-upload-kind'] || 'audio').trim();
        const coverExt: 'jpg' | 'png' =
          String(req.headers['x-cover-ext'] || '').trim().toLowerCase() === 'png' ? 'png' : 'jpg';

        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(trackId)) {
          return res.status(400).json({ error: 'Mã trackId không hợp lệ.' });
        }

        const buffer = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buffer || buffer.length === 0) {
          return res.status(400).json({ error: 'Dữ liệu tải lên trống.' });
        }

        let objectKey: string;
        let contentType: string;
        if (kind === 'cover') {
          if (buffer.length > 2 * 1024 * 1024) {
            return res.status(413).json({ error: 'Ảnh bìa vượt quá giới hạn 2MB.' });
          }
          if (!isValidImageCoverBuffer(buffer, coverExt)) {
            return res.status(400).json({ error: 'Định dạng ảnh bìa không hợp lệ.' });
          }
          objectKey = `covers/${trackId}.${coverExt}`;
          contentType = coverExt === 'png' ? 'image/png' : 'image/jpeg';
        } else {
          if (buffer.length > 30 * 1024 * 1024) {
            return res.status(413).json({
              error: 'File vượt quá giới hạn 30MB khi đẩy qua web. Bạn có thể đẩy bằng lệnh hf upload rồi dán link HTTPS.',
            });
          }
          if (!isValidM4aBuffer(buffer)) {
            return res.status(400).json({ error: 'Nội dung file không đúng định dạng .m4a hợp lệ.' });
          }
          objectKey = `music/${trackId}.m4a`;
          contentType = 'audio/mp4';
        }

        await uploadHfFile({
          repo: { type: 'dataset', name: hfCfg.repoName },
          accessToken: hfCfg.token,
          file: {
            path: objectKey,
            content: new Blob([new Uint8Array(buffer)], { type: contentType }),
          },
          commitTitle: `Upload ${objectKey}`,
        });

        const publicUrl = `https://huggingface.co/datasets/${hfCfg.repoName}/resolve/main/${objectKey}`;
        res.json({
          providerType: 'huggingface',
          repoName: hfCfg.repoName,
          key: objectKey,
          publicUrl,
          size: buffer.length,
        });
      } catch (err: any) {
        const msg = String(err?.message || err || '');
        console.error('[Music HF] Upload error:', msg);
        if (/401|403|unauthorized|forbidden|invalid.*token/i.test(msg)) {
          return res.status(403).json({
            error: 'HF_TOKEN không hợp lệ hoặc chưa có quyền Write (ghi) vào dataset Hugging Face.',
          });
        }
        res.status(500).json({ error: 'Không thể tải tệp lên Hugging Face: ' + (msg || 'Lỗi máy chủ') });
      }
    }
  );

  app.post(
    '/api/music/r2-upload',
    requireMusicAdmin,
    express.raw({
      type: [
        'audio/mp4',
        'audio/x-m4a',
        'audio/m4a',
        'audio/aac',
        'image/jpeg',
        'image/png',
        'application/octet-stream',
      ],
      limit: '50mb',
    }),
    async (req, res) => {
      try {
        const cfg = getR2RuntimeConfig();
        if (!cfg.configured) {
          return res.status(503).json({
            error: cfg.endpointError || `Chưa cấu hình kho lưu trữ S3 / R2 trên máy chủ (thiếu: ${cfg.missingKeys.join(', ')}).`,
            code: 'R2_NOT_CONFIGURED',
            missingKeys: cfg.missingKeys,
          });
        }

        const trackId = String(req.headers['x-track-id'] || '').trim();
        const kind = String(req.headers['x-upload-kind'] || 'audio').trim();
        const coverExt: 'jpg' | 'png' =
          String(req.headers['x-cover-ext'] || '').trim().toLowerCase() === 'png' ? 'png' : 'jpg';

        if (!/^[a-zA-Z0-9_-]{4,128}$/.test(trackId)) {
          return res.status(400).json({ error: 'Mã trackId không hợp lệ.' });
        }

        const buffer = Buffer.isBuffer(req.body) ? req.body : null;
        if (!buffer || buffer.length === 0) {
          return res.status(400).json({ error: 'Dữ liệu tải lên trống.' });
        }

        let objectKey: string;
        let contentType: string;
        if (kind === 'cover') {
          if (buffer.length > 2 * 1024 * 1024) {
            return res.status(413).json({ error: 'Ảnh bìa vượt quá giới hạn 2MB.' });
          }
          if (!isValidImageCoverBuffer(buffer, coverExt)) {
            return res.status(400).json({ error: 'Định dạng ảnh bìa không hợp lệ.' });
          }
          objectKey = `covers/${trackId}.${coverExt}`;
          contentType = coverExt === 'png' ? 'image/png' : 'image/jpeg';
        } else {
          if (buffer.length > 50 * 1024 * 1024) {
            return res.status(413).json({ error: 'Dung lượng file .m4a vượt quá giới hạn 50MB.' });
          }
          if (!isValidM4aBuffer(buffer)) {
            return res.status(400).json({ error: 'Nội dung file không đúng định dạng .m4a hợp lệ.' });
          }
          objectKey = `music/${trackId}.m4a`;
          contentType = 'audio/mp4';
        }

        const r2Res = await executeSignedR2Request(cfg, 'PUT', objectKey, buffer, contentType);
        if (!r2Res.ok) {
          const detail = await r2Res.text().catch(() => '');
          console.error('[Music S3/R2] Proxy PUT failed:', r2Res.status, detail.slice(0, 300));
          return res.status(502).json({
            error: `Kho lưu trữ S3 / R2 từ chối lưu tệp (${r2Res.status}). Vui lòng kiểm tra khóa truy cập, tên bucket và quyền ghi trên NAS / R2.`,
          });
        }

        res.json({
          providerType: cfg.providerType,
          key: objectKey,
          publicUrl: `${cfg.publicBaseUrl}/${objectKey}`,
          size: buffer.length,
        });
      } catch (err: any) {
        console.error('[Music S3/R2] Proxy upload error:', err);
        res.status(500).json({ error: 'Không thể tải tệp lên NAS S3 / R2: ' + (err?.message || 'Lỗi máy chủ') });
      }
    }
  );

  app.delete('/api/music/r2-object', requireMusicAdmin, async (req, res) => {
    try {
      const keysToDelete: string[] = [];
      const audioKey = typeof req.body?.audioKey === 'string' ? req.body.audioKey.trim() : '';
      const coverKey = typeof req.body?.coverKey === 'string' ? req.body.coverKey.trim() : '';
      const requestedProvider = typeof req.body?.providerType === 'string' ? req.body.providerType.trim() : '';

      if (audioKey && /^music\/[a-zA-Z0-9_-]+\.(m4a|M4A)$/.test(audioKey)) {
        keysToDelete.push(audioKey);
      }
      if (coverKey && /^covers\/[a-zA-Z0-9_-]+\.(jpg|jpeg|png)$/.test(coverKey)) {
        keysToDelete.push(coverKey);
      }

      if (keysToDelete.length === 0) {
        return res.json({ deleted: true, keys: [] });
      }

      const hfCfg = getHuggingFaceRuntimeConfig();
      const s3Cfg = getR2RuntimeConfig();

      if (hfCfg.configured && (!requestedProvider || requestedProvider === 'huggingface')) {
        try {
          await deleteHfFiles({
            repo: { type: 'dataset', name: hfCfg.repoName },
            accessToken: hfCfg.token,
            paths: keysToDelete,
            commitTitle: `Delete ${keysToDelete.join(', ')}`,
          });
          return res.json({ deleted: true, providerType: 'huggingface', keys: keysToDelete });
        } catch (hfErr: any) {
          console.warn('[Music HF] Delete warning:', hfErr?.message || hfErr);
          if (requestedProvider === 'huggingface' || !s3Cfg.configured) {
            return res.json({ deleted: false, skipped: 'HF_DELETE_WARN' });
          }
        }
      }

      if (!s3Cfg.configured) {
        return res.json({ deleted: false, skipped: 'STORAGE_NOT_CONFIGURED' });
      }

      await Promise.allSettled(
        keysToDelete.map(async (key) => {
          const r2Res = await executeSignedR2Request(s3Cfg, 'DELETE', key);
          if (!r2Res.ok && r2Res.status !== 404) {
            console.warn('[Music S3/R2] Delete warning:', key, r2Res.status);
          }
        })
      );

      res.json({ deleted: true, providerType: s3Cfg.providerType, keys: keysToDelete });
    } catch (err: any) {
      console.error('[Music Storage] Delete error:', err);
      res.status(500).json({ error: 'Không thể xóa file trên kho lưu trữ.' });
    }
  });

  app.get('/api/ojad', async (req, res) => {
    try {
      const word = req.query.word;
      if (!word) return res.status(400).json({ error: 'Word is required' });
      
      // Since OJAD scraping is brittle, we return an empty array and let the frontend know
      // Alternatively, we could just return a JSON message
      res.json({ results: [] });
    } catch (err) {
      res.status(500).json({ error: 'Lỗi máy chủ' });
    }
  });

  // ==================== ELEVENLABS TTS API ROUTES ====================

  const CURATED_ELEVENLABS_VOICES = [
    { voice_id: 'pFZP5JQG7iQjIQuC4Bku', name: 'Lily (Nữ tính, nhẹ nhàng - 100% Miễn phí)', category: 'curated', accent: 'japanese' },
    { voice_id: 'cjVigY5qzO86Huf0OWal', name: 'Eric (Nam tính, tự nhiên - 100% Miễn phí)', category: 'curated', accent: 'japanese' },
    { voice_id: 'Xb7hH8MSUJpSbSDYk0k2', name: 'Alice (Nữ, rõ ràng, phát âm chuẩn)', category: 'curated', accent: 'japanese' },
    { voice_id: 'cgSgspJ2msm6clMCkdW9', name: 'Jessica (Nữ trẻ trung, biểu cảm)', category: 'curated', accent: 'japanese' },
    { voice_id: 'MXKtCrra8fvlDUbfKUT1', name: 'Giọng tùy chọn MXKtCrra8fvlDUbfKUT1 (Cần tài khoản trả phí)', category: 'user_selected', accent: 'japanese' },
    { voice_id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George (Nam trầm ấm)', category: 'curated', accent: 'multilingual' }
  ];

  // Helper to synthesize single audio via ElevenLabs
  async function synthesizeElevenLabsAudio(
    text: string, 
    voiceId: string = (process.env.ELEVENLABS_VOICE_ID || 'pFZP5JQG7iQjIQuC4Bku'), 
    modelId: string = (process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2')
  ): Promise<{ buffer: Buffer; filename: string; audioUrl: string; fromCache: boolean }> {
    const cleanText = text.trim();
    if (!cleanText) {
      throw new Error('Văn bản phát âm không được để trống');
    }

    const hash = crypto.createHash('md5').update(`eleven_${cleanText}_${voiceId}_${modelId}`).digest('hex');
    const filename = `eleven_${hash}.mp3`;
    const filePath = path.join(AUDIO_DIR, filename);
    const audioUrl = `/api/audio/${filename}`;

    // 1. Return cached audio if already generated previously
    if (fs.existsSync(filePath)) {
      const buffer = fs.readFileSync(filePath);
      return { buffer, filename, audioUrl, fromCache: true };
    }

    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      throw new Error('Chưa thiết lập ELEVENLABS_API_KEY trong file .env hoặc biến môi trường server.');
    }

    // 2. Call ElevenLabs REST API
    try {
      const response = await axios({
        method: 'POST',
        url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
          'Accept': 'audio/mpeg'
        },
        data: {
          text: cleanText,
          model_id: modelId,
          voice_settings: {
            stability: 0.5,
            similarity_boost: 0.75,
            style: 0.0,
            use_speaker_boost: true
          }
        },
        responseType: 'arraybuffer',
        timeout: 30000
      });

      const buffer = Buffer.from(response.data);
      fs.writeFileSync(filePath, buffer);
      return { buffer, filename, audioUrl, fromCache: false };
    } catch (err: any) {
      let customMsg = err.message || 'Lỗi khi gọi ElevenLabs API';
      if (err.response && err.response.data) {
        try {
          const raw = Buffer.isBuffer(err.response.data)
            ? err.response.data.toString('utf8')
            : (err.response.data instanceof ArrayBuffer
                ? Buffer.from(err.response.data).toString('utf8')
                : String(err.response.data));
          const parsed = JSON.parse(raw);
          if (parsed.detail && parsed.detail.message) {
            customMsg = parsed.detail.message;
            if (customMsg.includes('Free users cannot use library voices')) {
              customMsg = 'Tài khoản ElevenLabs miễn phí không được dùng giọng từ Thư viện (Library Voice ' + voiceId + ') qua API. Vui lòng nâng cấp gói ElevenLabs hoặc chọn các giọng tiếng Nhật mặc định (như Lily hoặc Eric) trong danh sách.';
            }
          }
        } catch (e) {}
      }
      throw new Error(customMsg);
    }
  }

  // 1. Check ElevenLabs configuration status
  app.get('/api/elevenlabs/status', (req, res) => {
    const isConfigured = !!process.env.ELEVENLABS_API_KEY;
    res.json({
      configured: isConfigured,
      defaultVoiceId: process.env.ELEVENLABS_VOICE_ID || 'pFZP5JQG7iQjIQuC4Bku',
      defaultModelId: process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2',
      curatedVoices: CURATED_ELEVENLABS_VOICES
    });
  });

  // 2. List available voices from user's ElevenLabs account (or fallback curated)
  app.get('/api/elevenlabs/voices', async (req, res) => {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
      return res.json({
        configured: false,
        voices: CURATED_ELEVENLABS_VOICES
      });
    }

    try {
      const response = await axios.get('https://api.elevenlabs.io/v1/voices', {
        headers: { 'xi-api-key': apiKey },
        timeout: 10000
      });

      const userVoices = response.data?.voices || [];
      const formattedUserVoices = userVoices.map((v: any) => ({
        voice_id: v.voice_id,
        name: v.name,
        category: v.category,
        accent: v.labels?.accent || v.labels?.language || 'multilingual',
        preview_url: v.preview_url
      }));

      // Combine user voices with curated ones, avoiding duplicates
      const seenIds = new Set(formattedUserVoices.map((v: any) => v.voice_id));
      const combined = [
        ...formattedUserVoices,
        ...CURATED_ELEVENLABS_VOICES.filter(cv => !seenIds.has(cv.voice_id))
      ];

      res.json({
        configured: true,
        voices: combined
      });
    } catch (err: any) {
      console.warn('Failed to fetch ElevenLabs account voices, returning curated list:', err.message);
      res.json({
        configured: true,
        voices: CURATED_ELEVENLABS_VOICES,
        warning: 'Không thể tải danh sách giọng từ tài khoản, dùng danh sách giọng chuẩn.'
      });
    }
  });

  // 3. Synthesize single text
  app.post('/api/elevenlabs/tts', async (req, res) => {
    try {
      const { text, voiceId, modelId } = req.body;
      if (!text) {
        return res.status(400).json({ error: 'Văn bản (text) là bắt buộc' });
      }

      const result = await synthesizeElevenLabsAudio(text, voiceId, modelId);
      res.json({
        audioUrl: result.audioUrl,
        filename: result.filename,
        audioContent: result.buffer.toString('base64'),
        fromCache: result.fromCache
      });
    } catch (err: any) {
      const errMsg = err?.response?.data?.detail?.message || err?.message || String(err);
      console.error('ElevenLabs TTS error:', errMsg);
      res.status(500).json({ error: 'Lỗi tạo âm thanh ElevenLabs: ' + errMsg });
    }
  });

  // 4. Batch synthesize multiple items for a word (word, forms, examples)
  app.post('/api/elevenlabs/batch', async (req, res) => {
    try {
      const { items, voiceId, modelId } = req.body;
      if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'Danh sách items không hợp lệ' });
      }

      const apiKey = process.env.ELEVENLABS_API_KEY;
      if (!apiKey) {
        return res.status(400).json({
          error: 'Chưa thiết lập ELEVENLABS_API_KEY trong file .env hoặc biến môi trường server.'
        });
      }

      const results: any[] = [];
      let successCount = 0;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const cleanText = String(item.text || '').trim();

        if (!cleanText) {
          results.push({
            id: item.id,
            type: item.type,
            index: item.index,
            text: '',
            success: false,
            error: 'Văn bản trống'
          });
          continue;
        }

        try {
          const synth = await synthesizeElevenLabsAudio(cleanText, voiceId, modelId);
          results.push({
            id: item.id,
            type: item.type,
            index: item.index,
            text: cleanText,
            audioUrl: synth.audioUrl,
            fromCache: synth.fromCache,
            success: true
          });
          successCount++;

          // If freshly fetched from ElevenLabs API, wait 250ms to respect rate limits
          if (!synth.fromCache && i < items.length - 1) {
            await new Promise(r => setTimeout(r, 250));
          }
        } catch (itemErr: any) {
          const msg = itemErr?.response?.data?.detail?.message || itemErr?.message || 'Lỗi tạo âm thanh';
          console.warn(`ElevenLabs batch error for item "${cleanText}":`, msg);
          results.push({
            id: item.id,
            type: item.type,
            index: item.index,
            text: cleanText,
            success: false,
            error: msg
          });
        }
      }

      res.json({
        total: items.length,
        successCount,
        results
      });
    } catch (err: any) {
      console.error('ElevenLabs batch error:', err);
      res.status(500).json({ error: 'Lỗi xử lý hàng loạt: ' + err.message });
    }
  });

  // ============================================================================
  // N4 Vocabulary Specialized Scraper & Scientific SRS Backend Persistence
  // ============================================================================
  let DATA_DIR = path.join(process.cwd(), 'data');
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
  } catch {
    DATA_DIR = path.join('/tmp', 'kanjiflow_data');
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  }
  const BUNDLED_N4_DECK_FILE = path.join(process.cwd(), 'src', 'data', 'n4VocabDeck.json');
  const N4_DECK_FILE = path.join(DATA_DIR, 'n4_vocab_deck.json');
  const N4_PROGRESS_FILE = path.join(DATA_DIR, 'n4_vocab_progress.json');
  const N4_SOURCE_URL = 'https://hanoilink.vn/tu-vung-tieng-nhat-n4/';
  let inMemoryN4Deck: N4DeckCachePayload | null = null;
  let inMemoryN4Progress: Record<string, Record<string, N4VocabProgressServer>> | null = null;

  interface N4VocabWordServer {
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

  interface N4VocabTopicServer {
    id: string;
    title: string;
    wordType: string;
    count: number;
  }

  interface N4VocabProgressServer {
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

  interface N4DeckCachePayload {
    sourceUrl: string;
    syncedAt: number;
    topics: N4VocabTopicServer[];
    words: N4VocabWordServer[];
  }

  const N4_TOPIC_META: Array<{ id: string; title: string; wordType: string }> = [
    { id: 'n4_family', title: 'Gia đình & Mối quan hệ', wordType: 'Danh từ' },
    { id: 'n4_body', title: 'Bộ phận cơ thể', wordType: 'Danh từ' },
    { id: 'n4_work', title: 'Công việc & Nghề nghiệp', wordType: 'Danh từ' },
    { id: 'n4_food', title: 'Đồ ăn & Thức uống', wordType: 'Danh từ' },
    { id: 'n4_transport', title: 'Phương tiện giao thông', wordType: 'Danh từ' },
    { id: 'n4_clothing', title: 'Quần áo & Phụ kiện', wordType: 'Danh từ' },
    { id: 'n4_direction', title: 'Phương hướng', wordType: 'Danh từ' },
    { id: 'n4_color', title: 'Màu sắc', wordType: 'Danh từ' },
    { id: 'n4_nature', title: 'Thiên nhiên', wordType: 'Danh từ' },
    { id: 'n4_hobby', title: 'Thể thao & Sở thích', wordType: 'Danh từ' },
    { id: 'n4_animal', title: 'Động vật', wordType: 'Danh từ' },
    { id: 'n4_event', title: 'Sự kiện', wordType: 'Danh từ' },
    { id: 'n4_verbs', title: 'Động từ N4 thông dụng', wordType: 'Động từ' },
    { id: 'n4_adj_i', title: 'Tính từ đuôi い', wordType: 'Tính từ い' },
    { id: 'n4_adj_na', title: 'Tính từ đuôi な', wordType: 'Tính từ な' },
    { id: 'n4_adverbs', title: 'Trạng từ thông dụng', wordType: 'Trạng từ' },
  ];

  function parseInlineFuriganaTerm(rawTerm: string): { kanji: string; reading: string; rawDisplay?: string } {
    const clean = rawTerm.replace(/\s+/g, '').trim();
    if (!clean.includes('(') && !clean.includes('（')) {
      return { kanji: clean, reading: clean };
    }
    const normalized = clean.replace(/（/g, '(').replace(/）/g, ')');
    const kanjiOnly = normalized.replace(/\([^)]*\)/g, '');
    // Replace Kanji blocks immediately followed by (reading) with reading
    const readingOnly = normalized.replace(/[\u4e00-\u9faf々]+?\(([^)]+)\)/g, '$1').replace(/\(([^)]+)\)/g, '$1');
    return {
      kanji: kanjiOnly || normalized,
      reading: readingOnly || kanjiOnly || normalized,
      rawDisplay: normalized,
    };
  }

  async function scrapeHanoilinkN4(): Promise<N4DeckCachePayload> {
    const response = await axios.get(N4_SOURCE_URL, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; KanjiFlowBot/1.0)',
        'Accept': 'text/html,application/xhtml+xml'
      }
    });

    const $ = cheerio.load(response.data);
    const tables = $('table');
    const words: N4VocabWordServer[] = [];
    const topics: N4VocabTopicServer[] = [];
    const seenIds = new Set<string>();

    tables.each((tableIdx, tableEl) => {
      const rows = $(tableEl).find('tr');
      if (rows.length < 3) return;

      const row0Text = $(rows[0]).text().replace(/\s+/g, ' ').trim();
      const headerCells = $(rows[1])
        .find('th, td')
        .map((_, c) => $(c).text().replace(/\s+/g, ' ').trim())
        .get();

      const fallbackMeta = N4_TOPIC_META[tableIdx] || {
        id: `n4_topic_${tableIdx}`,
        title: row0Text || `Chủ đề ${tableIdx + 1}`,
        wordType: 'Từ vựng N4'
      };

      const isTwoCol = headerCells.length === 2;
      let topicCount = 0;

      rows.slice(2).each((rowOffset, tr) => {
        const cells = $(tr)
          .find('th, td')
          .map((_, c) => $(c).text().replace(/\s+/g, ' ').trim())
          .get();

        if (cells.length < 2) return;

        let reading = '';
        let kanji = '';
        let meaning = '';
        let rawDisplay: string | undefined;

        if (isTwoCol) {
          const parsed = parseInlineFuriganaTerm(cells[0] || '');
          kanji = parsed.kanji;
          reading = parsed.reading;
          rawDisplay = parsed.rawDisplay;
          meaning = (cells[1] || '').trim();
        } else if (cells.length >= 4) {
          reading = (cells[1] || '').trim();
          const rawKanji = (cells[2] || '').trim();
          meaning = (cells[3] || '').trim();

          // Normalize empty/dash placeholders in Kanji column (e.g. Katakana words "–", "-")
          if (!rawKanji || rawKanji === '–' || rawKanji === '-' || rawKanji === '—') {
            kanji = reading;
          } else {
            kanji = rawKanji;
          }
        } else {
          return;
        }

        if (!meaning || (!kanji && !reading)) return;
        // Skip duplicated header rows if any
        if (reading.toLowerCase() === 'hiragana' || meaning.toLowerCase().includes('nghĩa tiếng việt')) return;

        const baseHash = crypto
          .createHash('md5')
          .update(`${fallbackMeta.id}|${reading}|${kanji}|${meaning}`)
          .digest('hex')
          .slice(0, 10);

        let id = `n4_${baseHash}`;
        if (seenIds.has(id)) {
          id = `n4_${baseHash}_${rowOffset}`;
        }
        seenIds.add(id);

        const romajiSource = reading || kanji;
        const romaji = wanakana.isKana(romajiSource)
          ? wanakana.toRomaji(romajiSource)
          : wanakana.toRomaji(reading || kanji);

        topicCount++;
        words.push({
          id,
          topicId: fallbackMeta.id,
          topicTitle: fallbackMeta.title,
          wordType: fallbackMeta.wordType,
          kanji: kanji || reading,
          reading: reading || kanji,
          romaji,
          meaning,
          order: words.length + 1,
          ...(rawDisplay ? { rawDisplay } : {}),
        });
      });

      if (topicCount > 0) {
        topics.push({
          id: fallbackMeta.id,
          title: fallbackMeta.title,
          wordType: fallbackMeta.wordType,
          count: topicCount,
        });
      }
    });

    const payload: N4DeckCachePayload = {
      sourceUrl: N4_SOURCE_URL,
      syncedAt: Date.now(),
      topics,
      words,
    };

    inMemoryN4Deck = payload;
    if (words.length > 0) {
      try {
        fs.writeFileSync(N4_DECK_FILE, JSON.stringify(payload, null, 2), 'utf8');
      } catch (writeErr) {
        console.warn('[N4] Could not persist N4 deck to disk, keeping in memory:', writeErr);
      }
    }
    return payload;
  }

  async function getOrLoadN4Deck(): Promise<N4DeckCachePayload> {
    if (inMemoryN4Deck && inMemoryN4Deck.words.length > 0) {
      return inMemoryN4Deck;
    }
    for (const candidateFile of [N4_DECK_FILE, BUNDLED_N4_DECK_FILE]) {
      if (fs.existsSync(candidateFile)) {
        try {
          const raw = fs.readFileSync(candidateFile, 'utf8');
          const parsed = JSON.parse(raw) as N4DeckCachePayload;
          if (Array.isArray(parsed.words) && parsed.words.length > 0) {
            inMemoryN4Deck = parsed;
            return parsed;
          }
        } catch (e) {
          console.warn('[N4] Failed to parse N4 deck candidate:', candidateFile, e);
        }
      }
    }
    return await scrapeHanoilinkN4();
  }

  function readAllN4Progress(): Record<string, Record<string, N4VocabProgressServer>> {
    if (inMemoryN4Progress) return inMemoryN4Progress;
    if (!fs.existsSync(N4_PROGRESS_FILE)) {
      inMemoryN4Progress = {};
      return inMemoryN4Progress;
    }
    try {
      const raw = fs.readFileSync(N4_PROGRESS_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      inMemoryN4Progress = parsed && typeof parsed === 'object' ? parsed : {};
      return inMemoryN4Progress!;
    } catch {
      inMemoryN4Progress = {};
      return inMemoryN4Progress;
    }
  }

  function writeAllN4Progress(store: Record<string, Record<string, N4VocabProgressServer>>) {
    inMemoryN4Progress = store;
    try {
      const tmpPath = `${N4_PROGRESS_FILE}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), 'utf8');
      fs.renameSync(tmpPath, N4_PROGRESS_FILE);
    } catch (writeErr) {
      console.warn('[N4] Could not persist N4 progress to disk, kept in memory:', writeErr);
    }
  }

  function calculateN4ScientificSrs(
    prev: N4VocabProgressServer | undefined,
    wordId: string,
    remembered: boolean
  ): { progress: N4VocabProgressServer; requeueOffset: number } {
    const now = Date.now();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const prevEf = prev?.easeFactor ?? 2.5;
    const prevRep = prev?.repetition ?? 0;
    const prevInterval = prev?.interval ?? 0;
    const prevForgot = prev?.forgotCount ?? 0;
    const prevRemember = prev?.rememberCount ?? 0;

    if (remembered) {
      // "Nhớ — Bỏ qua": mark as skipped & schedule next scientific review far ahead
      const nextRep = prevRep + 1;
      const nextEf = Math.min(3.0, Math.max(1.3, Number((prevEf + 0.1).toFixed(2))));
      let nextIntervalDays = 30;
      if (prevForgot > 0) {
        // Recovering from past forget: Ebbinghaus spaced expansion (3d -> 7d -> interval*EF)
        if (nextRep === 1) nextIntervalDays = 3;
        else if (nextRep === 2) nextIntervalDays = 7;
        else nextIntervalDays = Math.min(180, Math.round(Math.max(7, prevInterval) * nextEf));
      } else if (nextRep >= 2) {
        nextIntervalDays = Math.min(365, Math.round(Math.max(30, prevInterval) * nextEf));
      }

      return {
        progress: {
          wordId,
          status: 'skipped',
          remembered: true,
          interval: nextIntervalDays,
          repetition: nextRep,
          easeFactor: nextEf,
          forgotCount: prevForgot,
          rememberCount: prevRemember + 1,
          nextReviewDate: now + nextIntervalDays * DAY_MS,
          lastReviewedAt: now,
        },
        requeueOffset: 0,
      };
    }

    // "Quên — Lặp lại khoa học": reset repetition, reduce Ease Factor, trigger short Ebbinghaus loop
    const nextForgot = prevForgot + 1;
    const nextEf = Math.max(1.3, Number((prevEf - 0.2).toFixed(2)));
    // Short scientific delay so it stays prioritized at the front of active learning queue
    const shortDelayMs = nextForgot >= 3 ? 3 * 60 * 1000 : 10 * 60 * 1000;
    // Intra-session spacing: re-appear in 2 to 4 cards for active recall reinforcement
    const requeueOffset = nextForgot >= 3 ? 2 : nextForgot === 2 ? 3 : 4;

    return {
      progress: {
        wordId,
        status: 'learning',
        remembered: false,
        interval: 0,
        repetition: 0,
        easeFactor: nextEf,
        forgotCount: nextForgot,
        rememberCount: prevRemember,
        nextReviewDate: now + shortDelayMs,
        lastReviewedAt: now,
      },
      requeueOffset,
    };
  }

  // GET /api/n4-vocab?userId=...
  app.get('/api/n4-vocab', async (req, res) => {
    try {
      const userId = String(req.query.userId || 'anonymous').trim() || 'anonymous';
      const deckPayload = await getOrLoadN4Deck();
      const allProgress = readAllN4Progress();
      const progressMap = allProgress[userId] || {};

      res.json({
        sourceUrl: deckPayload.sourceUrl,
        syncedAt: deckPayload.syncedAt,
        topics: deckPayload.topics,
        words: deckPayload.words,
        progressMap,
      });
    } catch (err: any) {
      console.error('[N4] Error loading N4 vocab:', err?.message || err);
      res.status(500).json({ error: 'Không thể tải dữ liệu từ vựng N4 từ backend: ' + (err?.message || 'Lỗi máy chủ') });
    }
  });

  // POST /api/n4-vocab/sync - Re-scrape directly from HanoiLink
  app.post('/api/n4-vocab/sync', async (req, res) => {
    try {
      const deckPayload = await scrapeHanoilinkN4();
      res.json({
        sourceUrl: deckPayload.sourceUrl,
        syncedAt: deckPayload.syncedAt,
        topics: deckPayload.topics,
        words: deckPayload.words,
        count: deckPayload.words.length,
      });
    } catch (err: any) {
      console.error('[N4] Error syncing from hanoilink.vn:', err?.message || err);
      res.status(500).json({ error: 'Không thể đồng bộ nguồn hanoilink.vn: ' + (err?.message || 'Lỗi kết nối') });
    }
  });

  // POST /api/n4-vocab/review - Compute scientific SRS & persist review state on backend
  app.post('/api/n4-vocab/review', (req, res) => {
    try {
      const userId = String(req.body?.userId || 'anonymous').trim() || 'anonymous';
      const wordId = String(req.body?.wordId || '').trim();
      const remembered = Boolean(req.body?.remembered);
      const clientCurrent = req.body?.currentProgress as N4VocabProgressServer | undefined;

      if (!wordId) {
        return res.status(400).json({ error: 'wordId là bắt buộc' });
      }

      const allProgress = readAllN4Progress();
      const userProgress = allProgress[userId] || {};
      const existing = userProgress[wordId] || clientCurrent;

      // Support explicit un-skip / restore back into learning queue
      if (req.body?.action === 'restore') {
        const restored: N4VocabProgressServer = {
          wordId,
          status: 'learning',
          remembered: false,
          interval: 0,
          repetition: 0,
          easeFactor: existing?.easeFactor ?? 2.5,
          forgotCount: existing?.forgotCount ?? 0,
          rememberCount: existing?.rememberCount ?? 0,
          nextReviewDate: Date.now(),
          lastReviewedAt: Date.now(),
        };
        userProgress[wordId] = restored;
        allProgress[userId] = userProgress;
        writeAllN4Progress(allProgress);
        return res.json({ progress: restored, requeueOffset: 0, serverSavedAt: Date.now() });
      }

      const { progress, requeueOffset } = calculateN4ScientificSrs(existing, wordId, remembered);
      userProgress[wordId] = progress;
      allProgress[userId] = userProgress;
      writeAllN4Progress(allProgress);

      res.json({
        progress,
        requeueOffset,
        serverSavedAt: Date.now(),
      });
    } catch (err: any) {
      console.error('[N4] Error saving review progress:', err);
      res.status(500).json({ error: 'Không thể lưu tiến độ ôn tập về backend: ' + (err?.message || 'Lỗi máy chủ') });
    }
  });

  // POST /api/n4-vocab/sync-progress - Merge client/Firestore progress snapshot with backend storage
  app.post('/api/n4-vocab/sync-progress', (req, res) => {
    try {
      const userId = String(req.body?.userId || 'anonymous').trim() || 'anonymous';
      const clientMap = (req.body?.progressMap && typeof req.body.progressMap === 'object')
        ? (req.body.progressMap as Record<string, N4VocabProgressServer>)
        : {};

      const allProgress = readAllN4Progress();
      const serverMap = allProgress[userId] || {};
      const merged: Record<string, N4VocabProgressServer> = { ...serverMap };

      let updated = false;
      for (const [wId, clientEntry] of Object.entries(clientMap)) {
        if (!clientEntry || typeof clientEntry !== 'object') continue;
        const serverEntry = merged[wId];
        if (!serverEntry || (clientEntry.lastReviewedAt || 0) > (serverEntry.lastReviewedAt || 0)) {
          merged[wId] = clientEntry;
          updated = true;
        }
      }

      if (updated || !allProgress[userId]) {
        allProgress[userId] = merged;
        writeAllN4Progress(allProgress);
      }

      res.json({ progressMap: merged, serverSavedAt: Date.now() });
    } catch (err: any) {
      console.error('[N4] Error syncing progress:', err);
      res.status(500).json({ error: 'Lỗi đồng bộ tiến độ N4 với backend' });
    }
  });

  // POST /api/n4-vocab/reset - Reset progress for a specific list of words or entire user progress
  app.post('/api/n4-vocab/reset', (req, res) => {
    try {
      const userId = String(req.body?.userId || 'anonymous').trim() || 'anonymous';
      const wordIds = Array.isArray(req.body?.wordIds) ? (req.body.wordIds as string[]) : null;

      const allProgress = readAllN4Progress();
      const userMap = allProgress[userId] || {};

      if (wordIds && wordIds.length > 0) {
        for (const id of wordIds) {
          delete userMap[id];
        }
        allProgress[userId] = userMap;
      } else {
        allProgress[userId] = {};
      }

      writeAllN4Progress(allProgress);
      res.json({ progressMap: allProgress[userId], serverSavedAt: Date.now() });
    } catch (err: any) {
      console.error('[N4] Error resetting N4 progress:', err);
      res.status(500).json({ error: 'Không thể đặt lại tiến độ N4 trên backend' });
    }
  });

  // Ensure unhandled /api/* routes return 404 JSON, NEVER falling back to index.html
  app.all('/api/*', (req, res) => {
    res.status(404).json({ error: `API route not found: ${req.method} ${req.originalUrl}` });
  });

  // Global error handler for API routes
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api/')) {
      console.error('[API Error]', req.method, req.path, err);
      return res.status(err.status || 500).json({
        error: err.message || 'Internal Server Error'
      });
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
