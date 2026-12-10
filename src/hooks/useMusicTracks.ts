import { useState, useEffect, useCallback } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { db, auth, removeUndefined } from '../lib/firebase';
import { MusicTrack } from '../types';
import { getApiEndpoint } from '../utils/playTTS';
import { parseM4aMetadata } from '../utils/m4aMetadata';
import {
  MAX_CLOUD_MUSIC_BYTES,
  FirestoreRestError,
  computeM4aFileHash,
  createDocumentRest,
  deleteDocumentRest,
  findDuplicateMusicTrack,
  isFirestorePermissionError,
  isFirestoreQuotaError,
  isUploadAbortedError,
  runAbortableWithTimeout,
  throwIfAborted,
  uploadTrackToCloud,
  deleteCloudMusicData,
  isLegacyServerUrl,
  isStaticExternalHost,
  hasCustomBackend,
} from '../utils/cloudMusicStore';

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }>;
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData.map((provider) => ({
          providerId: provider.providerId,
          displayName: provider.displayName,
          email: provider.email,
          photoUrl: provider.photoURL,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

function buildSafeAsciiM4aFilename(rawName: string, trackId: string): string {
  const stem = rawName
    .replace(/\.m4a$/i, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return `${stem || trackId}.m4a`;
}

export interface UploadM4aParams {
  file: File;
  title: string;
  artist: string;
  album?: string;
  note?: string;
  durationSec?: number;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

export function useMusicTracks() {
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let unsubSnapshot: (() => void) | undefined;

    const unsubAuth = auth.onAuthStateChanged((user) => {
      if (unsubSnapshot) {
        unsubSnapshot();
        unsubSnapshot = undefined;
      }

      if (!user) {
        setTracks([]);
        setIsLoaded(true);
        return;
      }

      const q = query(
        collection(db, 'global_music'),
        orderBy('createdAt', 'desc'),
        limit(100)
      );

      unsubSnapshot = onSnapshot(
        q,
        (snapshot) => {
          const list: MusicTrack[] = [];
          snapshot.forEach((docSnap) => {
            list.push({ id: docSnap.id, ...docSnap.data() } as MusicTrack);
          });
          setTracks(list);
          setIsLoaded(true);
        },
        (error) => {
          setIsLoaded(true);
          console.error('Music listener error:', error);
        }
      );
    });

    return () => {
      unsubAuth();
      if (unsubSnapshot) unsubSnapshot();
    };
  }, []);

  const uploadM4aTrack = useCallback(async (params: UploadM4aParams): Promise<MusicTrack> => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Bạn cần đăng nhập tài khoản quản trị để tải nhạc lên.');
    }

    const { file, title, artist, album, note, durationSec, signal, onProgress } = params;
    throwIfAborted(signal);

    if (!/\.m4a$/i.test(file.name.trim())) {
      throw new Error('Chỉ chấp nhận tệp âm thanh định dạng .m4a');
    }
    if (file.size <= 0) {
      throw new Error('Tệp âm thanh trống.');
    }
    if (file.size > MAX_CLOUD_MUSIC_BYTES) {
      throw new Error('Dung lượng file .m4a tối đa để đồng bộ Đám mây là 35MB.');
    }

    const buffer = await file.arrayBuffer();
    throwIfAborted(signal);

    const [parsedMeta, fileHash] = await Promise.all([
      Promise.resolve(parseM4aMetadata(buffer)),
      computeM4aFileHash(buffer),
    ]);
    throwIfAborted(signal);

    const cleanTitle = (title.trim() || parsedMeta.title || file.name.replace(/\.m4a$/i, '')).slice(0, 160);
    const cleanArtist = (artist.trim() || parsedMeta.artist || 'Nhạc thư giãn').slice(0, 120);
    const cleanAlbum = (album?.trim() || parsedMeta.album || '').slice(0, 160);
    const cleanNote = note?.trim().slice(0, 400);
    const finalDuration =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? Math.round(durationSec)
        : typeof parsedMeta.durationSec === 'number' && parsedMeta.durationSec > 0
          ? Math.round(parsedMeta.durationSec)
          : undefined;

    if (!cleanTitle) {
      throw new Error('Vui lòng nhập tên bài nhạc.');
    }

    const trackId = fileHash
      ? `track_${fileHash.slice(0, 28)}`
      : `track_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // Check Firestore before uploading cover or chunks to block duplicate tracks
    if (fileHash) {
      const existingById = await runAbortableWithTimeout(
        () => getDoc(doc(db, 'global_music', trackId)),
        { signal, timeoutMs: 12_000 }
      );
      if (existingById.exists()) {
        const existingTitle = existingById.data()?.title || cleanTitle;
        throw new Error(`Bài nhạc "${existingTitle}" đã có trong danh sách phát (trùng file nhạc).`);
      }
    }

    const serverSnap = await runAbortableWithTimeout(
      () => getDocs(query(collection(db, 'global_music'), orderBy('createdAt', 'desc'), limit(200))),
      { signal, timeoutMs: 15_000 }
    );
    const serverTracks: MusicTrack[] = [];
    serverSnap.forEach((docSnap) => {
      serverTracks.push({ id: docSnap.id, ...docSnap.data() } as MusicTrack);
    });

    const dupMatch = findDuplicateMusicTrack(serverTracks, {
      fileHash,
      title: cleanTitle,
      artist: cleanArtist,
      album: cleanAlbum,
      fileSize: buffer.byteLength,
    });
    if (dupMatch) {
      throw new Error(
        `Bài nhạc "${dupMatch.track.title}" (${dupMatch.track.artist}) đã tồn tại trong danh sách phát — không thể tải trùng.`
      );
    }

    const safeFilename = buildSafeAsciiM4aFilename(file.name, trackId);

    const cloudResult = await (async () => {
      try {
        return await uploadTrackToCloud({
          trackId,
          buffer,
          uid: currentUser.uid,
          cover: parsedMeta.cover,
          signal,
          onProgress,
        });
      } catch (err) {
        if (isUploadAbortedError(err) || isFirestoreQuotaError(err)) {
          throw err;
        }
        if (isFirestorePermissionError(err)) {
          handleFirestoreError(err, OperationType.WRITE, `global_music_chunks/${trackId}`);
        }
        throw err;
      }
    })();

    throwIfAborted(signal);

    const newTrack: MusicTrack = removeUndefined({
      id: trackId,
      title: cleanTitle,
      artist: cleanArtist,
      ...(cleanAlbum ? { album: cleanAlbum } : {}),
      ...(cleanNote ? { note: cleanNote } : {}),
      audioUrl: cloudResult.audioUrl,
      filename: safeFilename,
      ...(cloudResult.coverUrl ? { coverUrl: cloudResult.coverUrl } : {}),
      chunkCount: cloudResult.chunkCount,
      ...(finalDuration !== undefined ? { durationSec: finalDuration } : {}),
      fileSize: buffer.byteLength,
      ...(fileHash ? { fileHash } : {}),
      uploadedByUid: currentUser.uid,
      ...(currentUser.displayName ? { uploadedByName: currentUser.displayName.slice(0, 120) } : {}),
      createdAt: Date.now(),
    });

    try {
      await createDocumentRest('global_music', trackId, newTrack as unknown as Record<string, unknown>, signal);
      onProgress?.(100);
      return newTrack;
    } catch (err) {
      if (isUploadAbortedError(err)) {
        await deleteCloudMusicData(newTrack).catch(() => {});
        throw err;
      }
      if (err instanceof FirestoreRestError && err.isAlreadyExists) {
        const winnerSnap = fileHash
          ? await getDoc(doc(db, 'global_music', trackId)).catch(() => null)
          : null;
        throw new Error(
          `Bài nhạc "${winnerSnap?.data()?.title || cleanTitle}" vừa được tải lên trước đó — không thể tải trùng.`
        );
      }
      const winnerSnap = fileHash
        ? await getDoc(doc(db, 'global_music', trackId)).catch(() => null)
        : null;
      if (winnerSnap?.exists()) {
        throw new Error(
          `Bài nhạc "${winnerSnap.data()?.title || cleanTitle}" vừa được tải lên trước đó — không thể tải trùng.`
        );
      }
      await deleteCloudMusicData(newTrack).catch(() => {});
      if (isFirestoreQuotaError(err)) {
        throw err;
      }
      if (isFirestorePermissionError(err)) {
        handleFirestoreError(err, OperationType.CREATE, `global_music/${trackId}`);
      }
      throw err;
    }
  }, []);

  const deleteTrack = useCallback(async (track: MusicTrack) => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Yêu cầu đăng nhập quản trị.');
    }

    try {
      await deleteDocumentRest('global_music', track.id);
    } catch (err) {
      if (isFirestorePermissionError(err)) {
        handleFirestoreError(err, OperationType.DELETE, `global_music/${track.id}`);
      }
      throw err;
    }

    if (
      track.audioUrl.startsWith('cloud-music://') ||
      track.coverUrl?.startsWith('cloud-cover://')
    ) {
      await deleteCloudMusicData(track);
      return;
    }

    if (isLegacyServerUrl(track.audioUrl) && !(isStaticExternalHost() && !hasCustomBackend())) {
      try {
        const idToken = await currentUser.getIdToken();
        const coverQuery = track.coverFilename
          ? `?cover=${encodeURIComponent(track.coverFilename)}`
          : '';
        await fetch(
          getApiEndpoint(`/api/music/file/${encodeURIComponent(track.filename)}${coverQuery}`),
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${idToken}` },
          }
        );
      } catch (err) {
        console.warn('[Music] File cleanup warning:', err);
      }
    }
  }, []);

  return {
    tracks,
    isLoaded,
    uploadM4aTrack,
    deleteTrack,
  };
}
