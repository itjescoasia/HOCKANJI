import localforage from 'localforage';
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { MusicTrack } from '../types';
import { ParsedM4aCover } from './m4aMetadata';
import { getApiEndpoint } from './playTTS';

export const MUSIC_CHUNK_BYTES = 512 * 1024; // 512 KB raw -> ~683 KB base64 (< 800,000 rule limit)
export const MAX_MUSIC_CHUNKS = 80;
export const MAX_CLOUD_MUSIC_BYTES = 35 * 1024 * 1024; // 35 MB (~70 chunks, safely under 80 chunk cap)
const MAX_COVER_DATA_URL_CHARS = 800_000;
const DIRECT_COVER_DATA_URL_THRESHOLD = 350_000;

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
  if (direct.length <= DIRECT_COVER_DATA_URL_THRESHOLD) {
    return direct;
  }

  if (typeof document === 'undefined') {
    if (direct.length <= MAX_COVER_DATA_URL_CHARS) return direct;
    throw new Error('Ảnh bìa vượt quá kích thước cho phép.');
  }

  const copy = new Uint8Array(cover.data.length);
  copy.set(cover.data);
  const blobUrl = URL.createObjectURL(new Blob([copy.buffer], { type: cover.mimeType }));

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể đọc ảnh bìa từ tệp nhạc.'));
      el.src = blobUrl;
    });

    const maxDim = 640;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const width = Math.max(1, Math.round((img.naturalWidth || maxDim) * scale));
    const height = Math.max(1, Math.round((img.naturalHeight || maxDim) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (direct.length <= MAX_COVER_DATA_URL_CHARS) return direct;
      throw new Error('Trình duyệt không hỗ trợ xử lý ảnh bìa.');
    }

    ctx.drawImage(img, 0, 0, width, height);

    let dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    if (dataUrl.length > MAX_COVER_DATA_URL_CHARS) {
      dataUrl = canvas.toDataURL('image/jpeg', 0.72);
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
  onProgress?: (percent: number) => void;
}

export interface CloudMusicUploadResult {
  audioUrl: string;
  coverUrl?: string;
  chunkCount: number;
}

export async function uploadTrackToCloud(
  input: CloudMusicUploadInput
): Promise<CloudMusicUploadResult> {
  const { trackId, buffer, uid, cover, onProgress } = input;
  const totalBytes = buffer.byteLength;
  if (totalBytes <= 0) {
    throw new Error('Tệp nhạc trống.');
  }
  if (totalBytes > MAX_CLOUD_MUSIC_BYTES) {
    throw new Error('Dung lượng file .m4a tối đa để lưu Đám mây là 35MB.');
  }

  const chunkCount = Math.max(1, Math.ceil(totalBytes / MUSIC_CHUNK_BYTES));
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
      if (prepared.length <= MAX_COVER_DATA_URL_CHARS) {
        coverDataUrl = prepared;
      }
    } catch (err) {
      console.warn('[CloudMusic] Cover compression skipped:', err);
    }
  }

  const totalSteps = chunkCount + (coverDataUrl ? 1 : 0);
  let completedSteps = 0;
  const report = () => {
    completedSteps += 1;
    if (onProgress) {
      onProgress(Math.min(98, Math.round((completedSteps / totalSteps) * 100)));
    }
  };

  onProgress?.(2);

  try {
    if (coverDataUrl) {
      await setDoc(doc(db, 'global_music_covers', trackId), {
        trackId,
        data: coverDataUrl,
        uploadedByUid: uid,
        createdAt,
      });
      uploadedCover = true;
      report();
    }

    const BATCH_SIZE = 3;
    for (let startIdx = 0; startIdx < chunkCount; startIdx += BATCH_SIZE) {
      const batchIndices: number[] = [];
      for (let i = startIdx; i < Math.min(startIdx + BATCH_SIZE, chunkCount); i++) {
        batchIndices.push(i);
      }

      await Promise.all(
        batchIndices.map(async (idx) => {
          const byteStart = idx * MUSIC_CHUNK_BYTES;
          const byteEnd = Math.min(byteStart + MUSIC_CHUNK_BYTES, totalBytes);
          const slice = bytes.subarray(byteStart, byteEnd);
          const chunkB64 = uint8ToBase64(slice);
          const chunkId = `${trackId}_part_${idx}`;

          await setDoc(doc(db, 'global_music_chunks', chunkId), {
            trackId,
            index: idx,
            data: chunkB64,
            uploadedByUid: uid,
            createdAt,
          });

          uploadedChunkIds.push(chunkId);
          report();
        })
      );
    }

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

    onProgress?.(100);

    return {
      audioUrl: `cloud-music://${trackId}`,
      ...(coverDataUrl ? { coverUrl: `cloud-cover://${trackId}` } : {}),
      chunkCount,
    };
  } catch (err) {
    // Roll back partial cover & chunks if any step failed
    await Promise.allSettled([
      ...(uploadedCover ? [deleteDoc(doc(db, 'global_music_covers', trackId))] : []),
      ...uploadedChunkIds.map((id) => deleteDoc(doc(db, 'global_music_chunks', id))),
    ]);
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

  const tasks: Promise<unknown>[] = [
    deleteDoc(doc(db, 'global_music_covers', cloudId)).catch(() => {}),
  ];

  const totalChunks = Math.max(0, track.chunkCount || 0);
  for (let i = 0; i < totalChunks; i++) {
    tasks.push(deleteDoc(doc(db, 'global_music_chunks', `${cloudId}_part_${i}`)).catch(() => {}));
  }

  await Promise.allSettled(tasks);
}
