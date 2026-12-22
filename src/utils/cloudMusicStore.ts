import localforage from 'localforage';
import { doc, getDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import { MusicTrack } from '../types';
import { ParsedM4aCover } from './m4aMetadata';
import { getApiEndpoint } from './playTTS';

export const DEFAULT_MUSIC_CHUNK_BYTES = 256 * 1024; // 256 KB raw -> ~341 KB base64
export const LARGE_MUSIC_CHUNK_BYTES = 460 * 1024; // 460 KB raw for 19.5MB-35MB tracks -> <= 80 chunks
export const MAX_MUSIC_CHUNKS = 80;
export const MAX_CLOUD_MUSIC_BYTES = 35 * 1024 * 1024; // 35 MB (legacy Firestore chunk cap)
export const MAX_R2_MUSIC_BYTES = 100 * 1024 * 1024; // 100 MB (R2/S3 direct binary cap)
export const MAX_HF_MUSIC_BYTES = 28 * 1024 * 1024; // 28 MB (server proxy limit for Hugging Face / Cloud Run)
const MAX_R2_PROXY_FALLBACK_BYTES = 28 * 1024 * 1024;
const MAX_COVER_DATA_URL_CHARS = 800_000;
const DIRECT_COVER_DATA_URL_THRESHOLD = 180_000;
const FIRESTORE_REST_TIMEOUT_MS = 20_000;

const PROJECT_ID = encodeURIComponent(firebaseConfig.projectId);
const DATABASE_ID = encodeURIComponent((firebaseConfig as any).firestoreDatabaseId || '(default)');
const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;

export const FIRESTORE_QUOTA_CONSOLE_URL = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${(firebaseConfig as any).firestoreDatabaseId || '(default)'}/data?openUpgradeDialog=true`;

export class UploadAbortedError extends Error {
  constructor(message = 'Đã hủy tải nhạc lên.') {
    super(message);
    this.name = 'UploadAbortedError';
  }
}

export function isUploadAbortedError(err: unknown): boolean {
  return err instanceof UploadAbortedError || (err instanceof Error && err.name === 'UploadAbortedError');
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new UploadAbortedError();
  }
}

export class FirestoreRestError extends Error {
  httpStatus: number;
  rpcStatus: string;
  rawMessage: string;
  isQuotaExceeded: boolean;
  isPermissionDenied: boolean;
  isAlreadyExists: boolean;
  isInvalidArgument: boolean;

  constructor(params: {
    message: string;
    httpStatus: number;
    rpcStatus?: string;
    rawMessage?: string;
  }) {
    super(params.message);
    this.name = 'FirestoreRestError';
    this.httpStatus = params.httpStatus;
    this.rpcStatus = params.rpcStatus || '';
    this.rawMessage = params.rawMessage || params.message;
    const upper = `${this.rpcStatus} ${this.rawMessage}`.toUpperCase();
    this.isQuotaExceeded =
      params.httpStatus === 429 ||
      upper.includes('RESOURCE_EXHAUSTED') ||
      upper.includes('QUOTA');
    this.isPermissionDenied =
      params.httpStatus === 403 ||
      upper.includes('PERMISSION_DENIED') ||
      upper.includes('INSUFFICIENT PERMISSIONS');
    this.isAlreadyExists =
      params.httpStatus === 409 ||
      upper.includes('ALREADY_EXISTS');
    this.isInvalidArgument =
      params.httpStatus === 400 ||
      upper.includes('INVALID_ARGUMENT');
  }
}

export function isFirestoreQuotaError(err: unknown): boolean {
  if (err instanceof FirestoreRestError && err.isQuotaExceeded) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /RESOURCE_EXHAUSTED|QUOTA|hạn mức|đơn vị ghi/i.test(msg);
}

export function isFirestorePermissionError(err: unknown): boolean {
  if (err instanceof FirestoreRestError && err.isPermissionDenied) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /PERMISSION_DENIED|insufficient permissions|Missing or insufficient permissions/i.test(msg);
}

export async function runAbortableWithTimeout<T>(
  operation: () => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number; timeoutMessage?: string } = {}
): Promise<T> {
  const {
    signal,
    timeoutMs = FIRESTORE_REST_TIMEOUT_MS,
    timeoutMessage = 'Kết nối máy chủ bị gián đoạn khi đồng bộ. Vui lòng thử lại.',
  } = options;
  throwIfAborted(signal);

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new UploadAbortedError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(timeoutMessage));
    }, timeoutMs);

    operation().then(
      (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

const musicAudioStore = localforage.createInstance({
  name: 'kanjiflow-music',
  storeName: 'audio_buffers',
});

const musicCoverStore = localforage.createInstance({
  name: 'kanjiflow-music',
  storeName: 'cover_data_urls',
});

const blobUrlCache = new Map<string, string>();
const coverMemoryCache = new Map<string, string>();
const pendingCoverPromises = new Map<string, Promise<string | null>>();
const pendingAudioPromises = new Map<string, Promise<string>>();

export function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x2000; // 8192 bytes per slice avoids call stack overflow on iOS/Safari
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

export function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const len = binary.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function hasCustomBackend(): boolean {
  if (typeof import.meta === 'undefined') return false;
  const metaEnv = (import.meta as any).env;
  return Boolean(metaEnv?.VITE_BACKEND_URL && String(metaEnv.VITE_BACKEND_URL).trim());
}

export function isStaticExternalHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return (
    host.endsWith('.workers.dev') ||
    host.endsWith('.pages.dev') ||
    host.endsWith('.netlify.app') ||
    host.endsWith('.vercel.app')
  );
}

export function isLegacyServerUrl(url?: string): boolean {
  return Boolean(url && url.startsWith('/api/music/'));
}

export function isTrackStoredInCloud(track: MusicTrack): boolean {
  return Boolean(track.audioUrl && track.audioUrl.startsWith('cloud-music://'));
}

export function normalizeMusicKeyPart(value?: string): string {
  return (value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function computeM4aFileHash(buffer: ArrayBuffer): Promise<string | undefined> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
  try {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return undefined;
  }
}

export interface DuplicateTrackMatch {
  track: MusicTrack;
  reason: 'fileHash' | 'metadata';
}

export function findDuplicateMusicTrack(
  existingTracks: MusicTrack[],
  candidate: {
    fileHash?: string;
    title: string;
    artist?: string;
    album?: string;
    fileSize?: number;
  }
): DuplicateTrackMatch | null {
  const normTitle = normalizeMusicKeyPart(candidate.title);
  const normArtist = normalizeMusicKeyPart(candidate.artist || 'Nhạc thư giãn');
  const normAlbum = normalizeMusicKeyPart(candidate.album);

  for (const track of existingTracks) {
    if (candidate.fileHash && track.fileHash && track.fileHash === candidate.fileHash) {
      return { track, reason: 'fileHash' };
    }

    const trackTitle = normalizeMusicKeyPart(track.title);
    const trackArtist = normalizeMusicKeyPart(track.artist || 'Nhạc thư giãn');
    if (normTitle && trackTitle === normTitle && trackArtist === normArtist) {
      const trackAlbum = normalizeMusicKeyPart(track.album);
      if (
        !normAlbum ||
        !trackAlbum ||
        normAlbum === trackAlbum ||
        (candidate.fileSize && track.fileSize && candidate.fileSize === track.fileSize)
      ) {
        return { track, reason: 'metadata' };
      }
    }
  }

  return null;
}

/**
 * Compresses/normalizes cover artwork extracted from Apple .m4a `covr` atom
 * so it strictly matches Firestore's data-URL rule (`<= 850000` chars).
 */
export async function prepareCoverDataUrl(cover: ParsedM4aCover): Promise<string> {
  const rawBase64 = uint8ToBase64(cover.data);
  const direct = `data:${cover.mimeType};base64,${rawBase64}`;
  const isRuleSupportedMime =
    cover.mimeType === 'image/jpeg' || cover.mimeType === 'image/png';
  if (isRuleSupportedMime && direct.length <= DIRECT_COVER_DATA_URL_THRESHOLD) {
    return direct;
  }

  if (typeof document === 'undefined') {
    if (isRuleSupportedMime && direct.length <= MAX_COVER_DATA_URL_CHARS) return direct;
    throw new Error('Ảnh bìa vượt quá kích thước cho phép.');
  }

  const copy = new Uint8Array(cover.data.length);
  copy.set(cover.data);
  const blobUrl = URL.createObjectURL(new Blob([copy.buffer], { type: cover.mimeType }));

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      const t = window.setTimeout(() => reject(new Error('Hết thời gian đọc ảnh bìa.')), 4000);
      el.onload = () => {
        window.clearTimeout(t);
        resolve(el);
      };
      el.onerror = () => {
        window.clearTimeout(t);
        reject(new Error('Không thể đọc ảnh bìa từ tệp nhạc.'));
      };
      el.src = blobUrl;
    });

    const maxDim = 480;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (isRuleSupportedMime && direct.length <= MAX_COVER_DATA_URL_CHARS) return direct;
      throw new Error('Trình duyệt không hỗ trợ xử lý ảnh bìa.');
    }

    ctx.drawImage(img, 0, 0, width, height);

    let dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    if (dataUrl.length > MAX_COVER_DATA_URL_CHARS) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.7);
    }
    if (dataUrl.length > MAX_COVER_DATA_URL_CHARS) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.55);
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export interface CloudMusicUploadInput {
  trackId: string;
  buffer: ArrayBuffer;
  uid: string;
  cover?: ParsedM4aCover;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export interface CloudMusicUploadResult {
  audioUrl: string;
  coverUrl?: string;
  chunkCount: number;
}

type FirestoreValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null };

function toFirestoreFields(data: Record<string, unknown>): Record<string, FirestoreValue> {
  const fields: Record<string, FirestoreValue> = {};
  for (const [key, val] of Object.entries(data)) {
    if (val === undefined) continue;
    if (val === null) {
      fields[key] = { nullValue: null };
    } else if (typeof val === 'string') {
      fields[key] = { stringValue: val };
    } else if (typeof val === 'boolean') {
      fields[key] = { booleanValue: val };
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      if (Number.isInteger(val)) {
        fields[key] = { integerValue: String(val) };
      } else {
        fields[key] = { doubleValue: val };
      }
    }
  }
  return fields;
}

function createLinkedRequestSignal(parentSignal?: AbortSignal, timeoutMs = FIRESTORE_REST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;
  let userAborted = Boolean(parentSignal?.aborted);

  if (parentSignal?.aborted) {
    controller.abort(new UploadAbortedError());
  }

  const onParentAbort = () => {
    userAborted = true;
    controller.abort(new UploadAbortedError());
  };

  if (parentSignal && !parentSignal.aborted) {
    parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('Hết thời gian kết nối tới máy chủ Firestore.'));
  }, timeoutMs);

  const cleanup = () => {
    window.clearTimeout(timer);
    if (parentSignal) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  };

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    isUserAborted: () => userAborted || Boolean(parentSignal?.aborted),
    cleanup,
  };
}

async function getAuthIdToken(signal?: AbortSignal, forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Bạn cần đăng nhập tài khoản quản trị để đồng bộ nhạc.');
  }
  return runAbortableWithTimeout(() => user.getIdToken(forceRefresh), {
    signal,
    timeoutMs: 12_000,
    timeoutMessage: 'Không thể xác thực phiên đăng nhập Firebase (hết thời gian chờ).',
  });
}

async function parseFirestoreRestError(res: Response): Promise<FirestoreRestError> {
  let rpcStatus = '';
  let rawMessage = `HTTP ${res.status}`;
  try {
    const json = await res.json();
    const errObj = json?.error;
    if (errObj) {
      rpcStatus = String(errObj.status || '');
      rawMessage = String(errObj.message || rawMessage);
    }
  } catch {
    try {
      const txt = await res.text();
      if (txt) rawMessage = txt.slice(0, 300);
    } catch {}
  }

  const upper = `${rpcStatus} ${rawMessage}`.toUpperCase();
  let friendly = rawMessage;

  if (res.status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    friendly =
      'Đã chạm giới hạn lượt ghi miễn phí trong ngày của Firestore (40.000 đơn vị ghi/ngày). ' +
      'File .m4a sau khi mã hóa tiêu tốn nhiều đơn vị ghi nên tạm thời không thể tải thêm hôm nay — vui lòng đợi sau 15:00 (giờ VN) khi hạn mức tự đặt lại hoặc nâng cấp gói Firebase.';
  } else if (res.status === 403 || upper.includes('PERMISSION_DENIED')) {
    friendly = `Không đủ quyền ghi dữ liệu lên Đám mây (${rawMessage}).`;
  } else if (res.status === 409 || upper.includes('ALREADY_EXISTS')) {
    friendly = 'Bài nhạc này đã tồn tại trên hệ thống (trùng mã nhận diện).';
  } else if (res.status === 400 || upper.includes('INVALID_ARGUMENT')) {
    friendly = `Dữ liệu tải lên không đúng định dạng quy định (${rawMessage}).`;
  } else if (res.status === 401 || upper.includes('UNAUTHENTICATED')) {
    friendly = 'Phiên đăng nhập quản trị đã hết hạn, vui lòng đăng nhập lại.';
  }

  return new FirestoreRestError({
    message: friendly,
    httpStatus: res.status,
    rpcStatus,
    rawMessage,
  });
}

async function performFirestoreRestRequest(
  url: string,
  init: Omit<RequestInit, 'signal'>,
  options: { signal?: AbortSignal; timeoutMs?: number; ignoreNotFound?: boolean } = {}
): Promise<void> {
  const { signal, timeoutMs = FIRESTORE_REST_TIMEOUT_MS, ignoreNotFound = false } = options;
  let forceRefreshToken = false;

  for (let attempt = 0; attempt < 2; attempt++) {
    throwIfAborted(signal);
    const idToken = await getAuthIdToken(signal, forceRefreshToken);
    const linked = createLinkedRequestSignal(signal, timeoutMs);

    try {
      const res = await fetch(url, {
        ...init,
        headers: {
          ...(init.headers || {}),
          Authorization: `Bearer ${idToken}`,
        },
        signal: linked.signal,
      });

      if (res.ok || (ignoreNotFound && res.status === 404)) {
        return;
      }

      const restErr = await parseFirestoreRestError(res);

      if (res.status === 401 && attempt === 0) {
        forceRefreshToken = true;
        continue;
      }

      // Never retry quota, permission, conflict, or schema validation errors
      if (
        restErr.isQuotaExceeded ||
        restErr.isPermissionDenied ||
        restErr.isAlreadyExists ||
        restErr.isInvalidArgument ||
        res.status === 401
      ) {
        throw restErr;
      }

      if (attempt === 0 && (res.status >= 500 || res.status === 408)) {
        await new Promise((r) => window.setTimeout(r, 450));
        continue;
      }

      throw restErr;
    } catch (err: any) {
      if (linked.isUserAborted() || isUploadAbortedError(err)) {
        throw new UploadAbortedError();
      }
      if (err instanceof FirestoreRestError) {
        throw err;
      }

      const isTimeout = linked.isTimedOut() || err?.name === 'TimeoutError';
      if (attempt === 0) {
        await new Promise((r) => window.setTimeout(r, 450));
        continue;
      }

      if (isTimeout) {
        throw new Error(
          'Hết thời gian truyền dữ liệu lên Firestore. Vui lòng kiểm tra kết nối mạng (hoặc thử file nhẹ hơn) rồi thử lại.'
        );
      }
      throw new Error(
        err?.message
          ? `Lỗi kết nối khi đồng bộ lên Đám mây: ${err.message}`
          : 'Mất kết nối mạng khi đồng bộ lên Đám mây.'
      );
    } finally {
      linked.cleanup();
    }
  }
}

export async function upsertDocumentRest(
  collectionName: string,
  docId: string,
  data: Record<string, unknown>,
  signal?: AbortSignal
): Promise<void> {
  const url = `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  await performFirestoreRestRequest(
    url,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    },
    { signal }
  );
}

export async function createDocumentRest(
  collectionName: string,
  docId: string,
  data: Record<string, unknown>,
  signal?: AbortSignal
): Promise<void> {
  const url = `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}?documentId=${encodeURIComponent(docId)}`;
  await performFirestoreRestRequest(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: toFirestoreFields(data) }),
    },
    { signal }
  );
}

export async function deleteDocumentRest(
  collectionName: string,
  docId: string,
  signal?: AbortSignal
): Promise<void> {
  const url = `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}`;
  await performFirestoreRestRequest(
    url,
    {
      method: 'DELETE',
    },
    { signal, timeoutMs: 12_000, ignoreNotFound: true }
  );
}

export async function uploadTrackToCloud(
  input: CloudMusicUploadInput
): Promise<CloudMusicUploadResult> {
  const { trackId, buffer, uid, cover, signal, onProgress } = input;
  throwIfAborted(signal);

  const totalBytes = buffer.byteLength;
  if (totalBytes <= 0) {
    throw new Error('Tệp nhạc trống.');
  }
  if (totalBytes > MAX_CLOUD_MUSIC_BYTES) {
    throw new Error('Dung lượng file .m4a tối đa để lưu Đám mây là 35MB.');
  }

  const chunkBytes =
    totalBytes <= DEFAULT_MUSIC_CHUNK_BYTES * MAX_MUSIC_CHUNKS
      ? DEFAULT_MUSIC_CHUNK_BYTES
      : LARGE_MUSIC_CHUNK_BYTES;
  const chunkCount = Math.max(1, Math.ceil(totalBytes / chunkBytes));
  if (chunkCount > MAX_MUSIC_CHUNKS) {
    throw new Error('File nhạc vượt quá số phân mảnh cho phép (tối đa 35MB).');
  }

  const bytes = new Uint8Array(buffer);
  const createdAt = Date.now();
  const uploadedChunkIds: string[] = [];
  let uploadedCover = false;

  let coverDataUrl: string | undefined;
  if (cover) {
    try {
      const prepared = await prepareCoverDataUrl(cover);
      if (
        prepared.length <= MAX_COVER_DATA_URL_CHARS &&
        /^data:image\/(jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(prepared)
      ) {
        coverDataUrl = prepared;
      }
    } catch (err) {
      console.warn('[CloudMusic] Cover compression skipped:', err);
    }
  }

  throwIfAborted(signal);

  const totalSteps = chunkCount + (coverDataUrl ? 1 : 0);
  let completedSteps = 0;
  const report = () => {
    completedSteps += 1;
    if (onProgress) {
      onProgress(Math.min(97, Math.max(2, Math.round((completedSteps / totalSteps) * 100))));
    }
  };

  onProgress?.(2);

  try {
    if (coverDataUrl) {
      await upsertDocumentRest(
        'global_music_covers',
        trackId,
        {
          trackId,
          data: coverDataUrl,
          uploadedByUid: uid,
          createdAt,
        },
        signal
      );
      uploadedCover = true;
      report();
    }

    const BATCH_SIZE = 2;
    for (let startIdx = 0; startIdx < chunkCount; startIdx += BATCH_SIZE) {
      throwIfAborted(signal);

      const batchIndices: number[] = [];
      for (let i = startIdx; i < Math.min(startIdx + BATCH_SIZE, chunkCount); i++) {
        batchIndices.push(i);
      }

      await Promise.all(
        batchIndices.map(async (idx) => {
          throwIfAborted(signal);
          const byteStart = idx * chunkBytes;
          const byteEnd = Math.min(byteStart + chunkBytes, totalBytes);
          const slice = bytes.subarray(byteStart, byteEnd);
          const chunkB64 = uint8ToBase64(slice);
          const chunkId = `${trackId}_part_${idx}`;

          await upsertDocumentRest(
            'global_music_chunks',
            chunkId,
            {
              trackId,
              index: idx,
              data: chunkB64,
              uploadedByUid: uid,
              createdAt,
            },
            signal
          );

          uploadedChunkIds.push(chunkId);
          report();
        })
      );
    }

    throwIfAborted(signal);

    // Cache locally right away so playback & artwork work instantaneously with 0 extra reads
    try {
      await musicAudioStore.setItem(trackId, buffer);
      const blobUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/mp4' }));
      blobUrlCache.set(trackId, blobUrl);

      if (coverDataUrl) {
        await musicCoverStore.setItem(trackId, coverDataUrl);
        coverMemoryCache.set(trackId, coverDataUrl);
      }
    } catch {}

    onProgress?.(98);

    return {
      audioUrl: `cloud-music://${trackId}`,
      ...(coverDataUrl ? { coverUrl: `cloud-cover://${trackId}` } : {}),
      chunkCount,
    };
  } catch (err) {
    // Roll back only partial cover/chunks when NOT caused by exhausted daily quota
    if ((uploadedCover || uploadedChunkIds.length > 0) && !isFirestoreQuotaError(err)) {
      await Promise.allSettled([
        ...(uploadedCover ? [deleteDocumentRest('global_music_covers', trackId).catch(() => {})] : []),
        ...uploadedChunkIds.map((id) => deleteDocumentRest('global_music_chunks', id).catch(() => {})),
      ]);
    }
    throw err;
  }
}

export interface R2BackendStatus {
  available: boolean;
  configured: boolean;
  providerType?: 'huggingface' | 'r2' | 's3';
  repoName?: string;
  missingKeys: string[];
  bucketName?: string;
  endpointError?: string;
}

export class R2NotConfiguredError extends Error {
  missingKeys: string[];
  backendUnavailable: boolean;

  constructor(message: string, missingKeys: string[] = [], backendUnavailable = false) {
    super(message);
    this.name = 'R2NotConfiguredError';
    this.missingKeys = missingKeys;
    this.backendUnavailable = backendUnavailable;
  }
}

export async function checkR2BackendStatus(signal?: AbortSignal): Promise<R2BackendStatus> {
  const linked = createLinkedRequestSignal(signal, 6_000);
  try {
    const res = await fetch(getApiEndpoint('/api/music/r2-status'), {
      method: 'GET',
      signal: linked.signal,
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return { available: false, configured: false, missingKeys: [] };
    }
    const json = await res.json();
    const providerType =
      json?.providerType === 'huggingface'
        ? 'huggingface'
        : json?.providerType === 's3'
          ? 's3'
          : 'r2';
    return {
      available: true,
      configured: Boolean(json?.configured),
      providerType,
      repoName: typeof json?.repoName === 'string' ? json.repoName : undefined,
      missingKeys: Array.isArray(json?.missingKeys) ? json.missingKeys : [],
      bucketName: typeof json?.bucketName === 'string' ? json.bucketName : undefined,
      endpointError: typeof json?.endpointError === 'string' ? json.endpointError : undefined,
    };
  } catch {
    return { available: false, configured: false, missingKeys: [] };
  } finally {
    linked.cleanup();
  }
}

class XhrCorsOrNetworkError extends Error {
  constructor(message = 'Lỗi kết nối hoặc CORS khi tải trực tiếp lên Cloudflare R2.') {
    super(message);
    this.name = 'XhrCorsOrNetworkError';
  }
}

function uploadBlobWithXhr(params: {
  url: string;
  method: 'PUT' | 'POST';
  body: Blob | ArrayBuffer;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
}): Promise<{ status: number; responseText: string }> {
  const { url, method, body, headers = {}, signal, onProgress } = params;
  throwIfAborted(signal);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanup = () => {
      if (signal && onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        xhr.abort();
      } catch {}
      reject(new UploadAbortedError());
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    xhr.open(method, url, true);
    xhr.timeout = 180_000; // 3 minutes max per binary object
    for (const [key, val] of Object.entries(headers)) {
      xhr.setRequestHeader(key, val);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        onProgress(evt.loaded, evt.total);
      }
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (xhr.status === 0) {
        reject(new XhrCorsOrNetworkError());
        return;
      }
      resolve({ status: xhr.status, responseText: xhr.responseText || '' });
    };

    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new XhrCorsOrNetworkError());
    };

    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Hết thời gian tải file lên Cloudflare R2. Vui lòng thử lại.'));
    };

    xhr.send(body);
  });
}

async function deleteR2ObjectsBestEffort(keys: {
  audioKey?: string;
  coverKey?: string;
  providerType?: string;
}) {
  if (!keys.audioKey && !keys.coverKey) return;
  try {
    const user = auth.currentUser;
    if (!user) return;
    const idToken = await user.getIdToken();
    await fetch(getApiEndpoint('/api/music/r2-object'), {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(keys),
    });
  } catch {}
}

async function prepareCoverBinaryForR2(
  cover: ParsedM4aCover
): Promise<{ bytes: Uint8Array; ext: 'jpg' | 'png'; mimeType: string; dataUrl: string } | null> {
  try {
    const dataUrl = await prepareCoverDataUrl(cover);
    const match = dataUrl.match(/^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=]+)$/);
    if (!match) return null;
    const ext: 'jpg' | 'png' = match[1] === 'png' ? 'png' : 'jpg';
    const mimeType = ext === 'png' ? 'image/png' : 'image/jpeg';
    return {
      bytes: base64ToUint8(match[2]),
      ext,
      mimeType,
      dataUrl,
    };
  } catch {
    return null;
  }
}

export interface R2MusicUploadInput {
  trackId: string;
  buffer: ArrayBuffer;
  cover?: ParsedM4aCover;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export interface R2MusicUploadResult {
  providerType?: 'huggingface' | 'r2' | 's3';
  audioUrl: string;
  coverUrl?: string;
  r2AudioKey: string;
  r2CoverKey?: string;
}

export async function uploadTrackToR2(input: R2MusicUploadInput): Promise<R2MusicUploadResult> {
  const { trackId, buffer, cover, signal, onProgress } = input;
  throwIfAborted(signal);

  const totalBytes = buffer.byteLength;
  if (totalBytes <= 0) {
    throw new Error('Tệp nhạc trống.');
  }
  if (totalBytes > MAX_R2_MUSIC_BYTES) {
    throw new Error('Dung lượng file .m4a tối đa hỗ trợ là 100MB.');
  }

  onProgress?.(2);

  const preparedCover = cover ? await prepareCoverBinaryForR2(cover) : null;
  throwIfAborted(signal);

  const idToken = await getAuthIdToken(signal);
  const presignController = createLinkedRequestSignal(signal, 15_000);
  let presignData: {
    providerType?: 'huggingface' | 'r2' | 's3';
    repoName?: string;
    audioKey: string;
    audioUploadUrl?: string;
    audioPublicUrl: string;
    coverKey?: string;
    coverUploadUrl?: string;
    coverPublicUrl?: string;
  };

  try {
    const presignRes = await fetch(getApiEndpoint('/api/music/r2-presign'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        trackId,
        hasCover: Boolean(preparedCover),
        coverExt: preparedCover?.ext || 'jpg',
      }),
      signal: presignController.signal,
    });

    const contentType = presignRes.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new R2NotConfiguredError(
        'Trang tĩnh này chưa kết nối máy chủ tải nhạc lên Hugging Face / S3. Vui lòng dùng tab "Dán link HTTPS" hoặc upload qua URL ứng dụng chính.',
        [],
        true
      );
    }

    const json = await presignRes.json();
    if (!presignRes.ok) {
      if (presignRes.status === 503 || json?.code === 'R2_NOT_CONFIGURED') {
        throw new R2NotConfiguredError(
          json?.error || 'Chưa cấu hình HF_TOKEN để tải lên Hugging Face.',
          Array.isArray(json?.missingKeys) ? json.missingKeys : [],
          false
        );
      }
      throw new Error(json?.error || `Không thể khởi tạo tải lên (${presignRes.status}).`);
    }

    presignData = json;
  } catch (err) {
    if (presignController.isUserAborted() || isUploadAbortedError(err)) {
      throw new UploadAbortedError();
    }
    throw err;
  } finally {
    presignController.cleanup();
  }

  let uploadedCoverKey: string | undefined;
  let uploadedAudioKey: string | undefined;

  try {
    if (presignData.providerType === 'huggingface' && totalBytes > MAX_HF_MUSIC_BYTES) {
      throw new Error(
        `File nhạc vượt quá giới hạn 28MB khi đẩy qua web. Với bài dài hơn, hãy đẩy lên "${presignData.repoName || 'Trung95/music'}" bằng CLI rồi dán đường dẫn vào tab "Dán link HTTPS".`
      );
    }

    onProgress?.(5);

    let finalCoverUrl: string | undefined;
    if (preparedCover && presignData.coverKey && presignData.coverPublicUrl) {
      const coverBlob = new Blob([new Uint8Array(preparedCover.bytes).buffer], {
        type: preparedCover.mimeType,
      });

      if (presignData.providerType === 'huggingface') {
        const freshToken = await getAuthIdToken(signal);
        const hfCoverRes = await uploadBlobWithXhr({
          url: getApiEndpoint('/api/music/hf-upload'),
          method: 'POST',
          body: coverBlob,
          headers: {
            Authorization: `Bearer ${freshToken}`,
            'Content-Type': preparedCover.mimeType,
            'X-Track-Id': trackId,
            'X-Upload-Kind': 'cover',
            'X-Cover-Ext': preparedCover.ext,
          },
          signal,
        });
        if (hfCoverRes.status >= 200 && hfCoverRes.status < 300) {
          uploadedCoverKey = presignData.coverKey;
          finalCoverUrl = presignData.coverPublicUrl;
        } else {
          console.warn('[CloudMusic HF] Cover upload skipped:', hfCoverRes.status);
        }
      } else if (presignData.coverUploadUrl) {
        try {
          const directCoverRes = await uploadBlobWithXhr({
            url: presignData.coverUploadUrl,
            method: 'PUT',
            body: coverBlob,
            headers: { 'Content-Type': preparedCover.mimeType },
            signal,
          });
          if (directCoverRes.status < 200 || directCoverRes.status >= 300) {
            throw new Error(`R2 từ chối tải ảnh bìa (${directCoverRes.status}).`);
          }
          uploadedCoverKey = presignData.coverKey;
          finalCoverUrl = presignData.coverPublicUrl;
        } catch (coverErr) {
          if (isUploadAbortedError(coverErr)) throw coverErr;
          if (coverErr instanceof XhrCorsOrNetworkError) {
            const freshToken = await getAuthIdToken(signal);
            const proxyCoverRes = await uploadBlobWithXhr({
              url: getApiEndpoint('/api/music/r2-upload'),
              method: 'POST',
              body: coverBlob,
              headers: {
                Authorization: `Bearer ${freshToken}`,
                'Content-Type': preparedCover.mimeType,
                'X-Track-Id': trackId,
                'X-Upload-Kind': 'cover',
                'X-Cover-Ext': preparedCover.ext,
              },
              signal,
            });
            if (proxyCoverRes.status >= 200 && proxyCoverRes.status < 300) {
              uploadedCoverKey = presignData.coverKey;
              finalCoverUrl = presignData.coverPublicUrl;
            } else {
              console.warn('[CloudMusic S3/R2] Cover upload skipped:', proxyCoverRes.status);
            }
          } else {
            console.warn('[CloudMusic S3/R2] Cover upload skipped:', coverErr);
          }
        }
      }
    }

    onProgress?.(10);
    throwIfAborted(signal);

    const audioBlob = new Blob([buffer], { type: 'audio/mp4' });
    const mapAudioProgress = (loaded: number, total: number) => {
      if (total > 0) {
        onProgress?.(Math.min(94, Math.max(10, 10 + Math.round((loaded / total) * 84))));
      }
    };

    if (presignData.providerType === 'huggingface') {
      const freshToken = await getAuthIdToken(signal);
      const hfAudioRes = await uploadBlobWithXhr({
        url: getApiEndpoint('/api/music/hf-upload'),
        method: 'POST',
        body: audioBlob,
        headers: {
          Authorization: `Bearer ${freshToken}`,
          'Content-Type': 'audio/mp4',
          'X-Track-Id': trackId,
          'X-Upload-Kind': 'audio',
        },
        signal,
        onProgress: mapAudioProgress,
      });
      if (hfAudioRes.status < 200 || hfAudioRes.status >= 300) {
        let errMsg = `Tải file lên Hugging Face thất bại (${hfAudioRes.status}).`;
        try {
          const errJson = JSON.parse(hfAudioRes.responseText);
          if (errJson?.error) errMsg = errJson.error;
        } catch {}
        throw new Error(errMsg);
      }
      uploadedAudioKey = presignData.audioKey;
    } else if (presignData.audioUploadUrl) {
      try {
        const directAudioRes = await uploadBlobWithXhr({
          url: presignData.audioUploadUrl,
          method: 'PUT',
          body: audioBlob,
          headers: { 'Content-Type': 'audio/mp4' },
          signal,
          onProgress: mapAudioProgress,
        });
        if (directAudioRes.status < 200 || directAudioRes.status >= 300) {
          throw new Error(
            `Kho lưu trữ S3 / R2 từ chối lưu file nhạc (${directAudioRes.status}). Vui lòng kiểm tra khóa API hoặc quyền bucket.`
          );
        }
        uploadedAudioKey = presignData.audioKey;
      } catch (audioErr) {
        if (isUploadAbortedError(audioErr)) throw audioErr;

        if (audioErr instanceof XhrCorsOrNetworkError) {
          if (totalBytes <= MAX_R2_PROXY_FALLBACK_BYTES) {
            onProgress?.(12);
            const freshToken = await getAuthIdToken(signal);
            const proxyAudioRes = await uploadBlobWithXhr({
              url: getApiEndpoint('/api/music/r2-upload'),
              method: 'POST',
              body: audioBlob,
              headers: {
                Authorization: `Bearer ${freshToken}`,
                'Content-Type': 'audio/mp4',
                'X-Track-Id': trackId,
                'X-Upload-Kind': 'audio',
              },
              signal,
              onProgress: mapAudioProgress,
            });
            if (proxyAudioRes.status < 200 || proxyAudioRes.status >= 300) {
              let errMsg = `Tải lên qua máy chủ thất bại (${proxyAudioRes.status}).`;
              try {
                const errJson = JSON.parse(proxyAudioRes.responseText);
                if (errJson?.error) errMsg = errJson.error;
              } catch {}
              throw new Error(errMsg);
            }
            uploadedAudioKey = presignData.audioKey;
          } else {
            throw new Error(
              'Trình duyệt bị chặn CORS khi gửi file >28MB trực tiếp lên S3/R2. Hãy bật CORS cho phép PUT trên bucket.'
            );
          }
        } else {
          throw audioErr;
        }
      }
    } else {
      throw new Error('Không nhận được địa chỉ tải lên từ máy chủ.');
    }

    throwIfAborted(signal);
    onProgress?.(96);

    try {
      await musicAudioStore.setItem(trackId, buffer);
      const blobUrl = URL.createObjectURL(new Blob([buffer], { type: 'audio/mp4' }));
      blobUrlCache.set(trackId, blobUrl);

      if (preparedCover?.dataUrl) {
        await musicCoverStore.setItem(trackId, preparedCover.dataUrl);
        coverMemoryCache.set(trackId, preparedCover.dataUrl);
      }
    } catch {}

    return {
      providerType: presignData.providerType,
      audioUrl: presignData.audioPublicUrl,
      ...(finalCoverUrl ? { coverUrl: finalCoverUrl } : {}),
      r2AudioKey: presignData.audioKey,
      ...(uploadedCoverKey ? { r2CoverKey: uploadedCoverKey } : {}),
    };
  } catch (err) {
    if (uploadedAudioKey || uploadedCoverKey) {
      await deleteR2ObjectsBestEffort({
        audioKey: uploadedAudioKey,
        coverKey: uploadedCoverKey,
        providerType: presignData.providerType,
      });
    }
    throw err;
  }
}

export async function resolveCloudCoverUrl(track: MusicTrack): Promise<string | null> {
  const rawCoverUrl = track.coverUrl;
  if (!rawCoverUrl) return null;

  if (rawCoverUrl.startsWith('https://') || rawCoverUrl.startsWith('data:')) {
    return rawCoverUrl;
  }

  if (isLegacyServerUrl(rawCoverUrl)) {
    if (isStaticExternalHost() && !hasCustomBackend()) {
      return null;
    }
    return getApiEndpoint(rawCoverUrl);
  }

  if (!rawCoverUrl.startsWith('cloud-cover://')) {
    return null;
  }

  const coverTrackId = rawCoverUrl.slice('cloud-cover://'.length);
  const memHit = coverMemoryCache.get(coverTrackId);
  if (memHit) return memHit;

  const existingPromise = pendingCoverPromises.get(coverTrackId);
  if (existingPromise) return existingPromise;

  const task = (async (): Promise<string | null> => {
    try {
      const cached = await musicCoverStore.getItem<string>(coverTrackId);
      if (cached && typeof cached === 'string') {
        coverMemoryCache.set(coverTrackId, cached);
        return cached;
      }

      const snap = await getDoc(doc(db, 'global_music_covers', coverTrackId));
      if (!snap.exists()) return null;
      const dataUrl = snap.data()?.data;
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        coverMemoryCache.set(coverTrackId, dataUrl);
        musicCoverStore.setItem(coverTrackId, dataUrl).catch(() => {});
        return dataUrl;
      }
      return null;
    } catch (err) {
      console.warn('[CloudMusic] Resolve cover failed:', coverTrackId, err);
      return null;
    } finally {
      pendingCoverPromises.delete(coverTrackId);
    }
  })();

  pendingCoverPromises.set(coverTrackId, task);
  return task;
}

export function getCachedAudioUrlSync(track: MusicTrack): string | null {
  const rawUrl = track.audioUrl;
  if (!rawUrl) return null;
  if (rawUrl.startsWith('https://') || rawUrl.startsWith('blob:')) {
    return rawUrl;
  }
  if (rawUrl.startsWith('cloud-music://')) {
    const cloudId = rawUrl.slice('cloud-music://'.length);
    return blobUrlCache.get(cloudId) || null;
  }
  return null;
}

export async function resolveCloudMusicAudioUrl(
  track: MusicTrack,
  onProgress?: (percent: number) => void
): Promise<string> {
  const rawUrl = track.audioUrl;
  if (!rawUrl) {
    throw new Error('Bài nhạc không có đường dẫn âm thanh.');
  }

  if (rawUrl.startsWith('https://') || rawUrl.startsWith('blob:')) {
    return rawUrl;
  }

  if (isLegacyServerUrl(rawUrl)) {
    if (isStaticExternalHost() && !hasCustomBackend()) {
      throw new Error(
        'Bài nhạc này được tải lên trước đây (lưu trên máy chủ tạm) nên không phát được trên trang tĩnh. Admin vui lòng xóa và tải lại file .m4a để đồng bộ lên Đám mây!'
      );
    }
    return getApiEndpoint(rawUrl);
  }

  if (!rawUrl.startsWith('cloud-music://')) {
    throw new Error('Định dạng đường dẫn nhạc không hợp lệ.');
  }

  const cloudId = rawUrl.slice('cloud-music://'.length);
  const cachedBlobUrl = blobUrlCache.get(cloudId);
  if (cachedBlobUrl) {
    return cachedBlobUrl;
  }

  const inflight = pendingAudioPromises.get(cloudId);
  if (inflight) {
    return inflight;
  }

  const task = (async (): Promise<string> => {
    try {
      // 1. Check browser IndexedDB cache first
      const cachedBuffer = await musicAudioStore.getItem<ArrayBuffer>(cloudId);
      if (cachedBuffer && cachedBuffer.byteLength > 0) {
        const blobUrl = URL.createObjectURL(new Blob([cachedBuffer], { type: 'audio/mp4' }));
        blobUrlCache.set(cloudId, blobUrl);
        return blobUrl;
      }

      // 2. Fetch chunks from Firestore Cloud in parallel batches
      const totalChunks = Math.max(1, track.chunkCount || 1);
      const chunkArrays: Uint8Array[] = new Array(totalChunks);
      const FETCH_BATCH = 4;
      let loadedCount = 0;

      onProgress?.(5);

      for (let start = 0; start < totalChunks; start += FETCH_BATCH) {
        const indices: number[] = [];
        for (let i = start; i < Math.min(start + FETCH_BATCH, totalChunks); i++) {
          indices.push(i);
        }

        await Promise.all(
          indices.map(async (idx) => {
            const chunkId = `${cloudId}_part_${idx}`;
            const snap = await getDoc(doc(db, 'global_music_chunks', chunkId));
            if (!snap.exists()) {
              throw new Error(`Thiếu dữ liệu âm thanh phần ${idx + 1}/${totalChunks}.`);
            }
            const b64 = snap.data()?.data;
            if (typeof b64 !== 'string' || !b64) {
              throw new Error(`Dữ liệu âm thanh phần ${idx + 1} bị hỏng.`);
            }
            chunkArrays[idx] = base64ToUint8(b64);
            loadedCount += 1;
            onProgress?.(Math.min(98, Math.round((loadedCount / totalChunks) * 100)));
          })
        );
      }

      // 3. Reassemble raw .m4a ArrayBuffer
      const totalLength = chunkArrays.reduce((sum, arr) => sum + arr.length, 0);
      const merged = new Uint8Array(totalLength);
      let cursor = 0;
      for (const arr of chunkArrays) {
        merged.set(arr, cursor);
        cursor += arr.length;
      }

      musicAudioStore.setItem(cloudId, merged.buffer).catch(() => {});

      const blobUrl = URL.createObjectURL(new Blob([merged.buffer], { type: 'audio/mp4' }));
      blobUrlCache.set(cloudId, blobUrl);
      onProgress?.(100);
      return blobUrl;
    } finally {
      pendingAudioPromises.delete(cloudId);
    }
  })();

  pendingAudioPromises.set(cloudId, task);
  return task;
}

export async function deleteCloudMusicData(track: MusicTrack): Promise<void> {
  const cloudId = track.audioUrl.startsWith('cloud-music://')
    ? track.audioUrl.slice('cloud-music://'.length)
    : track.id;

  const existingBlob = blobUrlCache.get(cloudId);
  if (existingBlob) {
    blobUrlCache.delete(cloudId);
    try {
      URL.revokeObjectURL(existingBlob);
    } catch {}
  }

  coverMemoryCache.delete(track.id);
  coverMemoryCache.delete(cloudId);

  await Promise.allSettled([
    musicAudioStore.removeItem(cloudId),
    musicCoverStore.removeItem(track.id),
    musicCoverStore.removeItem(cloudId),
  ]);

  if (
    track.storageProvider === 'huggingface' ||
    track.storageProvider === 'r2' ||
    track.storageProvider === 's3' ||
    track.r2AudioKey ||
    track.r2CoverKey
  ) {
    await deleteR2ObjectsBestEffort({
      audioKey: track.r2AudioKey,
      coverKey: track.r2CoverKey,
      providerType: track.storageProvider,
    });
    return;
  }

  const isFirestoreChunkTrack =
    track.audioUrl.startsWith('cloud-music://') ||
    Boolean(track.coverUrl?.startsWith('cloud-cover://'));
  if (!isFirestoreChunkTrack) {
    return;
  }

  const tasks: Promise<unknown>[] = [
    deleteDocumentRest('global_music_covers', cloudId).catch(() => {}),
  ];

  const totalChunks = Math.max(0, track.chunkCount || 0);
  for (let i = 0; i < totalChunks; i++) {
    tasks.push(deleteDocumentRest('global_music_chunks', `${cloudId}_part_${i}`).catch(() => {}));
  }

  await Promise.allSettled(tasks);
}
