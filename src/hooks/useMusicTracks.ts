import { useState, useEffect, useCallback } from 'react';
import {
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  limit,
} from 'firebase/firestore';
import { db, auth, removeUndefined } from '../lib/firebase';
import { MusicTrack } from '../types';
import { getApiEndpoint } from '../utils/playTTS';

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
  };
}

function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(errInfo.error || 'Không thể kết nối dữ liệu nhạc.');
}

export interface UploadM4aParams {
  file: File;
  title: string;
  artist: string;
  album?: string;
  note?: string;
  durationSec?: number;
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

    const { file, title, artist, album, note, durationSec } = params;
    if (!/\.m4a$/i.test(file.name.trim())) {
      throw new Error('Chỉ chấp nhận tệp âm thanh định dạng .m4a');
    }
    if (file.size <= 0) {
      throw new Error('Tệp âm thanh trống.');
    }
    if (file.size > 50 * 1024 * 1024) {
      throw new Error('Dung lượng file .m4a tối đa là 50MB.');
    }

    const idToken = await currentUser.getIdToken();

    const uploadRes = await fetch(getApiEndpoint('/api/music/upload'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'audio/mp4',
        'X-File-Name': encodeURIComponent(file.name),
      },
      body: file,
    });

    const uploadData = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok || !uploadData?.audioUrl || !uploadData?.filename) {
      throw new Error(uploadData?.error || 'Tải tệp nhạc .m4a lên máy chủ thất bại.');
    }

    const serverMeta = uploadData.metadata || {};
    const cleanTitle = (title.trim() || serverMeta.title || file.name.replace(/\.m4a$/i, '')).slice(0, 160);
    const cleanArtist = (artist.trim() || serverMeta.artist || 'Nhạc thư giãn').slice(0, 120);
    const cleanAlbum = (album?.trim() || serverMeta.album || '').slice(0, 160);
    const cleanNote = note?.trim().slice(0, 400);
    const finalDuration =
      typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0
        ? Math.round(durationSec)
        : typeof serverMeta.durationSec === 'number' && serverMeta.durationSec > 0
          ? Math.round(serverMeta.durationSec)
          : undefined;

    if (!cleanTitle) {
      throw new Error('Vui lòng nhập tên bài nhạc.');
    }

    const trackId = `track_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const newTrack: MusicTrack = removeUndefined({
      id: trackId,
      title: cleanTitle,
      artist: cleanArtist,
      ...(cleanAlbum ? { album: cleanAlbum } : {}),
      ...(cleanNote ? { note: cleanNote } : {}),
      audioUrl: uploadData.audioUrl,
      filename: uploadData.filename,
      ...(uploadData.coverUrl ? { coverUrl: uploadData.coverUrl } : {}),
      ...(uploadData.coverFilename ? { coverFilename: uploadData.coverFilename } : {}),
      ...(finalDuration !== undefined ? { durationSec: finalDuration } : {}),
      fileSize: Number(uploadData.fileSize || file.size),
      uploadedByUid: currentUser.uid,
      ...(currentUser.displayName ? { uploadedByName: currentUser.displayName.slice(0, 120) } : {}),
      createdAt: Date.now(),
    });

    try {
      await setDoc(doc(db, 'global_music', trackId), newTrack);
      return newTrack;
    } catch (err) {
      // Roll back uploaded audio & cover files on disk if Firestore write fails
      try {
        const coverQuery = uploadData.coverFilename
          ? `?cover=${encodeURIComponent(uploadData.coverFilename)}`
          : '';
        await fetch(
          getApiEndpoint(`/api/music/file/${encodeURIComponent(uploadData.filename)}${coverQuery}`),
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${idToken}` },
          }
        );
      } catch {}
      handleFirestoreError(err, OperationType.CREATE, `global_music/${trackId}`);
      throw err;
    }
  }, []);

  const updateTrack = useCallback(
    async (
      track: MusicTrack,
      updates: { title: string; artist: string; album?: string; note?: string }
    ) => {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        throw new Error('Yêu cầu đăng nhập quản trị.');
      }

      const cleanTitle = updates.title.trim().slice(0, 160);
      const cleanArtist = (updates.artist.trim() || 'Nhạc thư giãn').slice(0, 120);
      const cleanAlbum = updates.album?.trim().slice(0, 160);
      const cleanNote = updates.note?.trim().slice(0, 400);

      if (!cleanTitle) {
        throw new Error('Tên bài nhạc không được để trống.');
      }

      const nextDoc: Record<string, unknown> = {
        id: track.id,
        title: cleanTitle,
        artist: cleanArtist,
        audioUrl: track.audioUrl,
        filename: track.filename,
        uploadedByUid: track.uploadedByUid,
        createdAt: track.createdAt,
        ...(cleanAlbum ? { album: cleanAlbum } : {}),
        ...(cleanNote ? { note: cleanNote } : {}),
        ...(track.coverUrl ? { coverUrl: track.coverUrl } : {}),
        ...(track.coverFilename ? { coverFilename: track.coverFilename } : {}),
        ...(track.durationSec !== undefined ? { durationSec: track.durationSec } : {}),
        ...(track.fileSize !== undefined ? { fileSize: track.fileSize } : {}),
        ...(track.uploadedByName ? { uploadedByName: track.uploadedByName } : {}),
      };

      try {
        await setDoc(doc(db, 'global_music', track.id), nextDoc);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `global_music/${track.id}`);
      }
    },
    []
  );

  const deleteTrack = useCallback(async (track: MusicTrack) => {
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('Yêu cầu đăng nhập quản trị.');
    }

    try {
      await deleteDoc(doc(db, 'global_music', track.id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `global_music/${track.id}`);
    }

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
  }, []);

  return {
    tracks,
    isLoaded,
    uploadM4aTrack,
    updateTrack,
    deleteTrack,
  };
}
