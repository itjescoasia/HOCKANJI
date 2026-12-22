import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play,
  Pause,
  Upload,
  Music,
  Trash2,
  Search,
  X,
  Disc3,
  LayoutList,
  LayoutGrid,
  AlertTriangle,
  Link2,
  Cloud,
} from 'lucide-react';
import { MusicTrack } from '../types';
import { useMusicTracks } from '../hooks/useMusicTracks';
import PrettyPantherPlayer from './PrettyPantherPlayer';
import { notify } from '../utils/feedback';
import { parseM4aMetadata } from '../utils/m4aMetadata';
import {
  MAX_HF_MUSIC_BYTES,
  MAX_R2_MUSIC_BYTES,
  FIRESTORE_QUOTA_CONSOLE_URL,
  DuplicateTrackMatch,
  R2BackendStatus,
  R2NotConfiguredError,
  checkR2BackendStatus,
  computeM4aFileHash,
  findDuplicateMusicTrack,
  getCachedAudioUrlSync,
  isFirestoreQuotaError,
  isUploadAbortedError,
  resolveCloudCoverUrl,
  resolveCloudMusicAudioUrl,
  isLegacyServerUrl,
  isStaticExternalHost,
  hasCustomBackend,
} from '../utils/cloudMusicStore';

interface MusicPlayerViewProps {
  isAdmin: boolean;
  isActive: boolean;
  onOpenMusic?: () => void;
}

type PlaylistViewMode = 'list' | 'grid';

function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '00:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function probeM4aDuration(file: File): Promise<number | undefined> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const probe = document.createElement('audio');
    const cleanup = () => {
      probe.removeAttribute('src');
      probe.load();
      URL.revokeObjectURL(objectUrl);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      resolve(undefined);
    }, 4000);

    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      window.clearTimeout(timer);
      const dur = Number.isFinite(probe.duration) ? Math.round(probe.duration) : undefined;
      cleanup();
      resolve(dur);
    };
    probe.onerror = () => {
      window.clearTimeout(timer);
      cleanup();
      resolve(undefined);
    };
    probe.src = objectUrl;
  });
}

function EqualizerBars({
  playing,
  tone = 'accent',
  compact = false,
}: {
  playing: boolean;
  tone?: 'accent' | 'light';
  compact?: boolean;
}) {
  const barBg = tone === 'light' ? 'bg-white' : 'bg-theme-accent';
  const heightClass = compact ? 'h-3.5' : 'h-4';
  const delays = ['0ms', '180ms', '90ms', '260ms'];

  return (
    <span
      className={`inline-flex items-end gap-[2.5px] ${heightClass} shrink-0`}
      aria-hidden="true"
    >
      {delays.map((delay, idx) => (
        <span
          key={idx}
          className={`w-[2.5px] h-full rounded-full ${barBg} ${
            playing ? 'music-eq-bar' : 'music-eq-bar-paused'
          }`}
          style={playing ? { animationDelay: delay } : undefined}
        />
      ))}
    </span>
  );
}

function FallbackArtwork({
  title,
  size = 'md',
}: {
  title?: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const iconSize =
    size === 'lg' ? 'w-14 h-14' : size === 'md' ? 'w-6 h-6' : 'w-4 h-4';

  return (
    <div
      className="w-full h-full flex items-center justify-center relative overflow-hidden bg-theme-base-alt"
      aria-label={title ? `Đĩa nhạc ${title}` : 'Ảnh bìa mặc định'}
    >
      <div
        className="absolute inset-0 opacity-45"
        style={{
          background:
            'radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--accent) 28%, transparent), transparent 65%), radial-gradient(circle at 80% 80%, color-mix(in srgb, var(--accent) 18%, transparent), transparent 60%)',
        }}
      />
      <div className="relative flex items-center justify-center w-[72%] h-[72%] rounded-full border border-theme-strong/35 bg-theme-panel/70 shadow-inner">
        <Disc3 className={`${iconSize} text-theme-accent`} />
      </div>
    </div>
  );
}

export default function MusicPlayerView({
  isAdmin,
  isActive,
  onOpenMusic,
}: MusicPlayerViewProps) {
  const { tracks, isLoaded, uploadM4aTrack, addExternalR2Track, deleteTrack } = useMusicTracks();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const playlistSectionRef = useRef<HTMLElement | null>(null);

  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isShuffle, setIsShuffle] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [playlistViewMode, setPlaylistViewMode] = useState<PlaylistViewMode>('list');
  const [brokenCoverIds, setBrokenCoverIds] = useState<Record<string, boolean>>({});
  const [resolvedCovers, setResolvedCovers] = useState<Record<string, string>>({});
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [audioLoadProgress, setAudioLoadProgress] = useState(0);
  const [awayDockVisible, setAwayDockVisible] = useState(false);
  const [dismissedAwayDock, setDismissedAwayDock] = useState(false);

  const activeLoadSeqRef = useRef(0);
  const loadedTrackIdRef = useRef<string | null>(null);
  const shouldAutoPlayRef = useRef(false);
  const lastTimeUpdateRef = useRef(0);

  // Admin upload panel state
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [uploadSourceMode, setUploadSourceMode] = useState<'r2_file' | 'r2_link'>('r2_file');
  const [r2Status, setR2Status] = useState<R2BackendStatus | null>(null);
  const [r2LinkUrl, setR2LinkUrl] = useState('');
  const [r2CoverLinkUrl, setR2CoverLinkUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFileHash, setSelectedFileHash] = useState<string | undefined>(undefined);
  const [detectedDuration, setDetectedDuration] = useState<number | undefined>(undefined);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadArtist, setUploadArtist] = useState('');
  const [uploadAlbum, setUploadAlbum] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [duplicateMatch, setDuplicateMatch] = useState<DuplicateTrackMatch | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadQuotaExceeded, setUploadQuotaExceeded] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // Admin delete state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin || !isUploadOpen) return;
    const ac = new AbortController();
    checkR2BackendStatus(ac.signal).then((status) => {
      if (!ac.signal.aborted) {
        setR2Status(status);
      }
    });
    return () => ac.abort();
  }, [isAdmin, isUploadOpen]);

  useEffect(() => {
    if (isActive) {
      setAwayDockVisible(isPlaying || isLoadingAudio);
      setDismissedAwayDock(false);
    }
  }, [isActive, isPlaying, isLoadingAudio]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    return () => {
      if (coverPreviewUrl) {
        URL.revokeObjectURL(coverPreviewUrl);
      }
    };
  }, [coverPreviewUrl]);

  const markCoverBroken = useCallback((trackId: string) => {
    setBrokenCoverIds((prev) => (prev[trackId] ? prev : { ...prev, [trackId]: true }));
  }, []);

  useEffect(() => {
    let cancelled = false;
    const pending = tracks.filter(
      (t) => t.coverUrl && !resolvedCovers[t.id] && !brokenCoverIds[t.id]
    );
    if (pending.length === 0) return;

    Promise.all(
      pending.map(async (track) => {
        const url = await resolveCloudCoverUrl(track);
        if (!cancelled && url) {
          setResolvedCovers((prev) =>
            prev[track.id] === url ? prev : { ...prev, [track.id]: url }
          );
        }
      })
    );

    return () => {
      cancelled = true;
    };
  }, [tracks, resolvedCovers, brokenCoverIds]);

  const filteredTracks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tracks;
    return tracks.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.artist.toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q) ||
        (t.note || '').toLowerCase().includes(q)
    );
  }, [tracks, searchQuery]);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) || tracks[0] || null,
    [tracks, currentTrackId]
  );

  useEffect(() => {
    if (tracks.length === 0) {
      setCurrentTrackId(null);
      setIsPlaying(false);
      setCurrentTime(0);
      setDuration(0);
      return;
    }
    if (!currentTrackId || !tracks.some((t) => t.id === currentTrackId)) {
      setCurrentTrackId(tracks[0].id);
      setCurrentTime(0);
    }
  }, [tracks, currentTrackId]);

  const loadTrackIntoAudio = useCallback(async (track: MusicTrack, autoPlay: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;

    const seq = ++activeLoadSeqRef.current;

    const syncUrl = getCachedAudioUrlSync(track);
    if (syncUrl) {
      if (
        audio.getAttribute('data-track-id') !== track.id ||
        audio.getAttribute('data-resolved-url') !== syncUrl
      ) {
        audio.setAttribute('data-track-id', track.id);
        audio.setAttribute('data-resolved-url', syncUrl);
        audio.src = syncUrl;
        audio.load();
      }
      loadedTrackIdRef.current = track.id;
      setIsLoadingAudio(false);

      if (autoPlay) {
        try {
          await audio.play();
          if (activeLoadSeqRef.current === seq) {
            setIsPlaying(true);
          }
        } catch (playErr: any) {
          console.warn('[Music] Auto-play deferred by browser:', playErr);
          if (activeLoadSeqRef.current === seq) {
            setIsPlaying(false);
            if (playErr?.name === 'NotAllowedError') {
              notify.info('Bấm nút Phát để bắt đầu nghe nhạc.');
            }
          }
        }
      }
      return;
    }

    setIsLoadingAudio(true);
    setAudioLoadProgress(0);

    try {
      const resolvedUrl = await resolveCloudMusicAudioUrl(track, (pct) => {
        if (activeLoadSeqRef.current === seq) {
          setAudioLoadProgress(pct);
        }
      });

      if (activeLoadSeqRef.current !== seq) return;

      if (
        audio.getAttribute('data-track-id') !== track.id ||
        audio.getAttribute('data-resolved-url') !== resolvedUrl
      ) {
        audio.setAttribute('data-track-id', track.id);
        audio.setAttribute('data-resolved-url', resolvedUrl);
        audio.src = resolvedUrl;
        audio.load();
      }

      loadedTrackIdRef.current = track.id;
      setIsLoadingAudio(false);

      if (autoPlay) {
        try {
          await audio.play();
          if (activeLoadSeqRef.current === seq) {
            setIsPlaying(true);
          }
        } catch (playErr: any) {
          console.warn('[Music] Auto-play deferred by browser:', playErr);
          if (activeLoadSeqRef.current === seq) {
            setIsPlaying(false);
            if (playErr?.name === 'NotAllowedError') {
              notify.info('Đã tải bài nhạc xong — bấm Phát để nghe.');
            }
          }
        }
      }
    } catch (err: any) {
      if (activeLoadSeqRef.current !== seq) return;
      setIsLoadingAudio(false);
      setIsPlaying(false);
      loadedTrackIdRef.current = null;
      audio.removeAttribute('src');
      audio.removeAttribute('data-track-id');
      audio.removeAttribute('data-resolved-url');
      notify.error(err?.message || 'Không thể phát bài nhạc này.');
    }
  }, []);

  const playTrackById = useCallback(
    (trackId: string, autoPlay = true) => {
      shouldAutoPlayRef.current = autoPlay;
      setCurrentTime(0);
      if (currentTrackId === trackId) {
        const target = tracks.find((t) => t.id === trackId);
        if (target) {
          shouldAutoPlayRef.current = false;
          loadTrackIntoAudio(target, autoPlay);
        }
        return;
      }
      setCurrentTrackId(trackId);
      setIsPlaying(autoPlay);
    },
    [currentTrackId, tracks, loadTrackIntoAudio]
  );

  useEffect(() => {
    if (!currentTrack) {
      loadedTrackIdRef.current = null;
      setIsLoadingAudio(false);
      return;
    }

    if (loadedTrackIdRef.current !== currentTrack.id) {
      const autoPlay = shouldAutoPlayRef.current;
      shouldAutoPlayRef.current = false;
      loadTrackIntoAudio(currentTrack, autoPlay);
    }
  }, [currentTrack, loadTrackIntoAudio]);

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
      return;
    }

    if (loadedTrackIdRef.current !== currentTrack.id || !audio.getAttribute('src')) {
      await loadTrackIntoAudio(currentTrack, true);
      return;
    }

    try {
      await audio.play();
      setIsPlaying(true);
    } catch (err) {
      console.warn('[Music] Play failed:', err);
      setIsPlaying(false);
      notify.error('Không thể phát bài nhạc này. Vui lòng thử lại.');
    }
  }, [currentTrack, isPlaying, loadTrackIntoAudio]);

  const handleNext = useCallback(
    (fromEnded = false) => {
      if (tracks.length === 0 || !currentTrack) return;

      if (isShuffle && tracks.length > 1) {
        const candidates = tracks.filter((t) => t.id !== currentTrack.id);
        const randomTrack = candidates[Math.floor(Math.random() * candidates.length)];
        playTrackById(randomTrack.id, true);
        return;
      }

      const idx = tracks.findIndex((t) => t.id === currentTrack.id);
      const nextIdx = idx + 1;

      if (nextIdx >= tracks.length) {
        playTrackById(tracks[0].id, true);
        return;
      }

      playTrackById(tracks[nextIdx].id, true);
    },
    [tracks, currentTrack, isShuffle, playTrackById]
  );

  const handlePrev = useCallback(() => {
    if (tracks.length === 0 || !currentTrack) return;
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      return;
    }

    if (isShuffle && tracks.length > 1) {
      const candidates = tracks.filter((t) => t.id !== currentTrack.id);
      const randomTrack = candidates[Math.floor(Math.random() * candidates.length)];
      playTrackById(randomTrack.id, true);
      return;
    }

    const idx = tracks.findIndex((t) => t.id === currentTrack.id);
    const prevIdx = idx <= 0 ? tracks.length - 1 : idx - 1;
    playTrackById(tracks[prevIdx].id, true);
  }, [tracks, currentTrack, isShuffle, playTrackById]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }

    const rawCover = resolvedCovers[currentTrack.id];
    const coverSrc =
      rawCover && (rawCover.startsWith('https://') || rawCover.startsWith('data:'))
        ? rawCover
        : rawCover && rawCover.startsWith('/')
          ? new URL(rawCover, window.location.origin).toString()
          : undefined;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || 'Nhạc thư giãn Kanji Flow',
        artwork: coverSrc
          ? [
              {
                src: coverSrc,
                sizes: '512x512',
                type: coverSrc.startsWith('data:image/png') || coverSrc.endsWith('.png')
                  ? 'image/png'
                  : 'image/jpeg',
              },
            ]
          : [],
      });
      navigator.mediaSession.setActionHandler('play', () => handleTogglePlay());
      navigator.mediaSession.setActionHandler('pause', () => handleTogglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => handlePrev());
      navigator.mediaSession.setActionHandler('nexttrack', () => handleNext(false));
    } catch {}
  }, [currentTrack, resolvedCovers, handleTogglePlay, handlePrev, handleNext]);

  const handleSeek = useCallback((nextTime: number) => {
    setCurrentTime(nextTime);
    if (audioRef.current && Number.isFinite(nextTime)) {
      audioRef.current.currentTime = nextTime;
    }
  }, []);

  const handleChooseFile = async (file: File | null) => {
    if (!file) return;
    if (!/\.m4a$/i.test(file.name.trim())) {
      notify.error('Chỉ hỗ trợ file nhạc định dạng .m4a');
      return;
    }
    const isHfWebUpload =
      uploadSourceMode === 'r2_file' &&
      (!r2Status || r2Status.providerType === 'huggingface');
    const maxBytes = isHfWebUpload ? MAX_HF_MUSIC_BYTES : MAX_R2_MUSIC_BYTES;
    if (file.size > maxBytes) {
      if (isHfWebUpload) {
        notify.error(
          'File nhạc .m4a vượt quá giới hạn 28MB khi tải qua web lên Hugging Face. Với file lớn hơn, hãy đẩy bằng lệnh "hf upload" rồi dùng tab Dán link HTTPS.'
        );
      } else {
        notify.error('File nhạc .m4a vượt quá dung lượng tối đa 100MB.');
      }
      return;
    }

    setSelectedFile(file);
    setSelectedFileHash(undefined);
    setUploadTitle('');
    setUploadArtist('');
    setUploadAlbum('');
    setDetectedDuration(undefined);
    setDuplicateMatch(null);
    setUploadError(null);
    setUploadQuotaExceeded(false);
    if (coverPreviewUrl) {
      URL.revokeObjectURL(coverPreviewUrl);
      setCoverPreviewUrl(null);
    }

    const fallbackTitle = file.name.replace(/\.m4a$/i, '').replace(/[_]+/g, ' ').trim();

    try {
      const [buf, probedDur] = await Promise.all([
        file.arrayBuffer(),
        probeM4aDuration(file),
      ]);
      const [parsed, fileHash] = await Promise.all([
        Promise.resolve(parseM4aMetadata(buf)),
        computeM4aFileHash(buf),
      ]);

      setSelectedFileHash(fileHash);
      const nextTitle = parsed.title || fallbackTitle;
      const nextArtist = parsed.artist || '';
      const nextAlbum = parsed.album || '';

      setUploadTitle(nextTitle);
      setUploadArtist(nextArtist);
      setUploadAlbum(nextAlbum);
      setDetectedDuration(probedDur ?? parsed.durationSec);

      if (parsed.cover) {
        const copy = new Uint8Array(parsed.cover.data.length);
        copy.set(parsed.cover.data);
        const blob = new Blob([copy.buffer], { type: parsed.cover.mimeType });
        setCoverPreviewUrl(URL.createObjectURL(blob));
      }

      const dup = findDuplicateMusicTrack(tracks, {
        fileHash,
        title: nextTitle,
        artist: nextArtist || 'Nhạc thư giãn',
        album: nextAlbum,
        fileSize: file.size,
      });
      if (dup) {
        setDuplicateMatch(dup);
        notify.warning(`Bài nhạc này bị trùng với "${dup.track.title}" đã có trong danh sách.`);
      }
    } catch {
      setUploadTitle(fallbackTitle);
      const dur = await probeM4aDuration(file);
      setDetectedDuration(dur);
      const dup = findDuplicateMusicTrack(tracks, {
        title: fallbackTitle,
        artist: 'Nhạc thư giãn',
        fileSize: file.size,
      });
      if (dup) {
        setDuplicateMatch(dup);
        notify.warning(`Bài nhạc này bị trùng với "${dup.track.title}" đã có trong danh sách.`);
      }
    }
  };

  const handleCancelUpload = useCallback(() => {
    if (uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
    setIsUploading(false);
    setUploadProgress(0);
    setDuplicateMatch(null);
    setUploadError(null);
    setUploadQuotaExceeded(false);
    setIsUploadOpen(false);
  }, []);

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || isUploading) return;

    if (uploadSourceMode === 'r2_link') {
      const trimmedUrl = r2LinkUrl.trim();
      if (!trimmedUrl) {
        notify.error('Vui lòng dán đường dẫn HTTPS của file .m4a.');
        return;
      }
      if (!uploadTitle.trim()) {
        notify.error('Vui lòng nhập hoặc chọn file .m4a để lấy tên bài nhạc.');
        return;
      }
      if (duplicateMatch) {
        notify.error(`Bài nhạc "${duplicateMatch.track.title}" đã tồn tại — không thể thêm trùng.`);
        return;
      }

      const controller = new AbortController();
      uploadAbortRef.current = controller;
      setIsUploading(true);
      setUploadProgress(40);
      setUploadError(null);
      setUploadQuotaExceeded(false);
      try {
        const created = await addExternalR2Track({
          audioUrl: trimmedUrl,
          coverUrl: r2CoverLinkUrl.trim() || undefined,
          title: uploadTitle,
          artist: uploadArtist || 'Nhạc thư giãn',
          album: uploadAlbum || undefined,
          durationSec: detectedDuration,
          fileSize: selectedFile?.size,
          fileHash: selectedFileHash,
          filename: selectedFile?.name,
          signal: controller.signal,
        });
        notify.success(`Đã thêm "${created.title}" vào danh sách phát!`);
        setR2LinkUrl('');
        setR2CoverLinkUrl('');
        setSelectedFile(null);
        setSelectedFileHash(undefined);
        setDetectedDuration(undefined);
        setDuplicateMatch(null);
        setUploadError(null);
        setUploadQuotaExceeded(false);
        if (coverPreviewUrl) {
          URL.revokeObjectURL(coverPreviewUrl);
          setCoverPreviewUrl(null);
        }
        setUploadTitle('');
        setUploadArtist('');
        setUploadAlbum('');
        if (fileInputRef.current) fileInputRef.current.value = '';
        setIsUploadOpen(false);
        setCurrentTrackId(created.id);
      } catch (err: any) {
        if (isUploadAbortedError(err)) {
          notify.info('Đã hủy thêm bài nhạc.');
        } else {
          const rawMsg = typeof err?.message === 'string' ? err.message : '';
          let displayMsg = rawMsg || 'Không thể lưu bài nhạc từ đường dẫn HTTPS.';
          if (rawMsg.trim().startsWith('{')) {
            try {
              const parsed = JSON.parse(rawMsg);
              if (parsed?.error) displayMsg = `Lỗi quyền hoặc quy tắc Firestore: ${parsed.error}`;
            } catch {}
          }
          const quotaHit = isFirestoreQuotaError(err) || isFirestoreQuotaError(displayMsg);
          setUploadQuotaExceeded(quotaHit);
          setUploadError(displayMsg);
          notify.error(displayMsg);
        }
      } finally {
        if (uploadAbortRef.current === controller) {
          uploadAbortRef.current = null;
        }
        setIsUploading(false);
        setUploadProgress(0);
      }
      return;
    }

    if (!selectedFile) {
      notify.error('Vui lòng chọn một file nhạc .m4a.');
      return;
    }
    if (!uploadTitle.trim()) {
      notify.error('Không đọc được tên bài nhạc từ file .m4a.');
      return;
    }
    if (duplicateMatch) {
      notify.error(`Bài nhạc "${duplicateMatch.track.title}" đã tồn tại — không thể tải trùng.`);
      return;
    }

    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setIsUploading(true);
    setUploadProgress(1);
    setUploadError(null);
    setUploadQuotaExceeded(false);
    try {
      const created = await uploadM4aTrack({
        file: selectedFile,
        title: uploadTitle,
        artist: uploadArtist || 'Nhạc thư giãn',
        album: uploadAlbum,
        durationSec: detectedDuration,
        signal: controller.signal,
        onProgress: setUploadProgress,
      });
      const targetLabel =
        created.storageProvider === 'huggingface'
          ? `Hugging Face (${r2Status?.repoName || 'Trung95/music'})`
          : created.storageProvider === 's3'
            ? 'NAS (MinIO S3)'
            : 'Cloudflare R2';
      notify.success(`Đã tải "${created.title}" lên ${targetLabel} thành công!`);
      setSelectedFile(null);
      setSelectedFileHash(undefined);
      setDetectedDuration(undefined);
      setDuplicateMatch(null);
      setUploadError(null);
      setUploadQuotaExceeded(false);
      if (coverPreviewUrl) {
        URL.revokeObjectURL(coverPreviewUrl);
        setCoverPreviewUrl(null);
      }
      setUploadTitle('');
      setUploadArtist('');
      setUploadAlbum('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setIsUploadOpen(false);
      setCurrentTrackId(created.id);
    } catch (err: any) {
      if (isUploadAbortedError(err)) {
        notify.info('Đã hủy tải nhạc lên.');
      } else {
        const rawMsg = typeof err?.message === 'string' ? err.message : '';
        let displayMsg = rawMsg || 'Không thể tải nhạc lên kho lưu trữ.';
        if (rawMsg.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(rawMsg);
            if (parsed?.error) {
              displayMsg = `Lỗi quyền hoặc quy tắc Firestore: ${parsed.error}`;
            }
          } catch {}
        }
        if (err instanceof R2NotConfiguredError && err.backendUnavailable) {
          setR2Status({ available: false, configured: false, missingKeys: [] });
        }
        const quotaHit = isFirestoreQuotaError(err) || isFirestoreQuotaError(displayMsg);
        setUploadQuotaExceeded(quotaHit);
        setUploadError(displayMsg);
        notify.error(displayMsg);
      }
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
      }
      setIsUploading(false);
      setUploadProgress(0);
    }
  };

  const handleDeleteTrack = async (track: MusicTrack) => {
    if (!isAdmin) return;
    setDeletingId(track.id);
    try {
      if (currentTrack?.id === track.id && audioRef.current) {
        audioRef.current.pause();
        setIsPlaying(false);
      }
      await deleteTrack(track);
      setConfirmDeleteId(null);
      notify.success('Đã xóa bài nhạc.');
    } catch (err: any) {
      notify.error(err?.message || 'Không thể xóa bài nhạc.');
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteTrackRef = useRef(handleDeleteTrack);
  handleDeleteTrackRef.current = handleDeleteTrack;

  const playlistContent = useMemo(() => {
    if (!isLoaded) {
      return (
        <div className="py-16 flex items-center justify-center">
          <div className="w-7 h-7 border-[3px] border-theme-subtle border-t-theme-accent rounded-full animate-spin" />
        </div>
      );
    }

    if (filteredTracks.length === 0) {
      return (
        <div className="py-14 px-4 text-center border border-dashed border-theme-subtle rounded-2xl bg-theme-base-alt/40 space-y-2">
          <Music className="w-10 h-10 text-theme-accent/60 mx-auto" />
          <p className="text-sm font-semibold text-theme-primary">
            {tracks.length === 0 ? 'Danh sách nhạc thư giãn đang trống' : 'Không tìm thấy bài nhạc phù hợp'}
          </p>
          <p className="text-xs text-theme-muted max-w-md mx-auto">
            {tracks.length === 0
              ? isAdmin
                ? 'Hãy tải các file nhạc .m4a yêu thích lên để bạn và học viên nghe thư giãn sau mỗi buổi học.'
                : 'Quản trị viên sẽ sớm cập nhật các bản nhạc thư giãn tại đây.'
              : 'Thử nhập từ khóa khác để tìm kiếm.'}
          </p>
        </div>
      );
    }

    const activeTrackId = currentTrack?.id;
    const isStaticNoBackend = isStaticExternalHost() && !hasCustomBackend();

    if (playlistViewMode === 'list') {
      return (
        <div className="space-y-2.5 max-h-[62vh] overflow-y-auto custom-scrollbar p-1 -m-1">
          {filteredTracks.map((track, idx) => {
            const isActiveRow = activeTrackId === track.id;
            const isConfirmingDelete = confirmDeleteId === track.id;
            const coverSrc = resolvedCovers[track.id];
            const hasCover = Boolean(coverSrc && !brokenCoverIds[track.id]);
            const needsReupload = isLegacyServerUrl(track.audioUrl) && isStaticNoBackend;

            return (
              <div
                key={track.id}
                className={`group relative overflow-hidden rounded-2xl border transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                  isActiveRow
                    ? 'bg-theme-accent/10 border-theme-accent/60 shadow-sm'
                    : 'bg-theme-base-alt/50 border-theme-subtle hover:-translate-y-[2px] hover:bg-theme-hover/90 hover:border-theme-strong/60 hover:shadow-md'
                }`}
              >
                {isActiveRow && hasCover && coverSrc && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-2/3 opacity-[0.1] blur-xl"
                    style={{
                      backgroundImage: `url("${coverSrc}")`,
                      backgroundSize: 'cover',
                      backgroundPosition: 'center',
                      maskImage: 'linear-gradient(to left, black, transparent)',
                      WebkitMaskImage: 'linear-gradient(to left, black, transparent)',
                    }}
                  />
                )}

                <div className="relative flex items-center gap-2 p-2.5 sm:px-3.5 min-h-[72px]">
                  <button
                    type="button"
                    onClick={() => {
                      if (isActiveRow) {
                        handleTogglePlay();
                      } else {
                        playTrackById(track.id, true);
                      }
                    }}
                    className="flex-1 min-w-0 flex items-center gap-3.5 text-left cursor-pointer min-h-[52px]"
                  >
                    <span
                      className={`hidden sm:flex w-6 items-center justify-center text-xs font-semibold tabular-nums shrink-0 transition-opacity ${
                        isActiveRow ? 'text-theme-accent' : 'text-theme-muted/75 group-hover:text-theme-primary'
                      }`}
                    >
                      {isActiveRow && isPlaying ? (
                        <EqualizerBars playing={true} compact />
                      ) : (
                        String(idx + 1).padStart(2, '0')
                      )}
                    </span>

                    <div
                      className={`relative w-14 h-14 rounded-xl overflow-hidden shrink-0 border shadow-xs transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                        isActiveRow
                          ? 'border-theme-accent/60 ring-2 ring-theme-accent/25 scale-[1.03]'
                          : 'border-theme-subtle group-hover:scale-[1.05]'
                      }`}
                    >
                      {hasCover && coverSrc ? (
                        <img
                          src={coverSrc}
                          alt={`Ảnh bìa ${track.title}`}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={() => markCoverBroken(track.id)}
                          className="w-full h-full object-cover transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-110"
                        />
                      ) : (
                        <FallbackArtwork title={track.title} size="md" />
                      )}

                      <div
                        className={`absolute inset-0 bg-black/45 flex items-center justify-center text-white transition-opacity duration-200 ${
                          isActiveRow
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                        }`}
                      >
                        {isActiveRow && isPlaying ? (
                          <Pause className="w-5 h-5" />
                        ) : (
                          <Play className="w-5 h-5 ml-0.5" />
                        )}
                      </div>
                    </div>

                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`text-sm sm:text-[15px] font-semibold truncate transition-colors ${
                            isActiveRow
                              ? 'text-theme-accent'
                              : 'text-theme-primary group-hover:text-theme-accent'
                          }`}
                        >
                          {track.title}
                        </span>
                      </div>
                      <div className="text-xs text-theme-muted truncate tabular-nums">
                        <span>{track.artist}</span>
                        {track.album ? <span> · {track.album}</span> : null}
                        {needsReupload ? (
                          <span className="text-amber-500"> · Cần tải lại để đồng bộ đám mây</span>
                        ) : null}
                      </div>
                    </div>

                    {track.durationSec ? (
                      <span
                        className={`text-xs tabular-nums shrink-0 pl-2 hidden xs:inline-block sm:inline-block ${
                          isActiveRow ? 'font-semibold text-theme-accent' : 'text-theme-muted'
                        }`}
                      >
                        {formatDuration(track.durationSec)}
                      </span>
                    ) : null}
                  </button>

                  {isAdmin && (
                    <div className="flex items-center gap-0.5 shrink-0">
                      {isConfirmingDelete ? (
                        <>
                          <button
                            type="button"
                            disabled={deletingId === track.id}
                            onClick={() => handleDeleteTrackRef.current(track)}
                            className="min-h-[38px] px-2.5 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {deletingId === track.id ? 'Đang xóa...' : 'Xóa'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[38px] px-2 rounded-lg border border-theme-subtle text-xs text-theme-primary hover:bg-theme-hover cursor-pointer"
                          >
                            Hủy
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(track.id)}
                          aria-label={`Xóa bài ${track.title}`}
                          title="Xóa bài nhạc"
                          className="min-h-[40px] min-w-[40px] rounded-xl text-theme-muted hover:text-red-500 hover:bg-red-500/10 flex items-center justify-center transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 p-1 -m-1">
        {filteredTracks.map((track) => {
          const isActiveTrack = activeTrackId === track.id;
          const coverSrc = resolvedCovers[track.id];
          const hasCover = Boolean(coverSrc && !brokenCoverIds[track.id]);
          const isConfirmingDelete = confirmDeleteId === track.id;

          return (
            <div
              key={track.id}
              className={`group relative rounded-2xl border p-2.5 flex flex-col gap-2.5 transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                isActiveTrack
                  ? 'bg-theme-accent/12 border-theme-accent/60 shadow-md'
                  : 'bg-theme-base-alt/55 border-theme-subtle hover:-translate-y-1 hover:bg-theme-hover/90 hover:border-theme-strong/60 hover:shadow-lg'
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  if (isActiveTrack) {
                    handleTogglePlay();
                  } else {
                    playTrackById(track.id, true);
                  }
                }}
                className="text-left flex flex-col gap-2.5 cursor-pointer w-full"
              >
                <div className="relative aspect-square w-full rounded-xl overflow-hidden border border-theme-subtle bg-theme-panel shadow-xs">
                  {hasCover && coverSrc ? (
                    <img
                      src={coverSrc}
                      alt={`Ảnh bìa ${track.title}`}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={() => markCoverBroken(track.id)}
                      className="w-full h-full object-cover transition-transform duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-110"
                    />
                  ) : (
                    <FallbackArtwork title={track.title} size="lg" />
                  )}

                  <div
                    aria-hidden="true"
                    className={`absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent transition-opacity duration-200 ${
                      isActiveTrack ? 'opacity-100' : 'opacity-60 group-hover:opacity-90'
                    }`}
                  />

                  <div className="absolute bottom-2.5 left-2.5 right-14 flex items-center gap-2 text-white text-[11px] font-medium tabular-nums">
                    {isActiveTrack && <EqualizerBars playing={isPlaying} tone="light" compact />}
                    {track.durationSec ? <span>{formatDuration(track.durationSec)}</span> : null}
                  </div>

                  <div
                    className={`absolute bottom-2.5 right-2.5 w-10 h-10 rounded-full bg-theme-accent text-theme-inverted shadow-lg flex items-center justify-center transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
                      isActiveTrack
                        ? 'opacity-100 translate-y-0 scale-100'
                        : 'opacity-0 translate-y-2 scale-90 group-hover:opacity-100 group-hover:translate-y-0 group-hover:scale-100'
                    }`}
                  >
                    {isActiveTrack && isPlaying ? (
                      <Pause className="w-4 h-4" />
                    ) : (
                      <Play className="w-4 h-4 ml-0.5" />
                    )}
                  </div>
                </div>

                <div className="px-0.5 min-w-0 space-y-0.5">
                  <div
                    className={`text-sm font-semibold truncate ${
                      isActiveTrack ? 'text-theme-accent' : 'text-theme-primary group-hover:text-theme-accent'
                    }`}
                  >
                    {track.title}
                  </div>
                  <div className="text-xs text-theme-muted truncate">
                    {track.artist}
                    {track.album ? ` · ${track.album}` : ''}
                  </div>
                </div>
              </button>

              {isAdmin && (
                <div
                  className={`absolute top-4 right-4 z-10 flex items-center gap-1 transition-all duration-200 ${
                    isConfirmingDelete
                      ? 'opacity-100'
                      : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto'
                  }`}
                >
                  {isConfirmingDelete ? (
                    <div className="flex items-center gap-1 bg-black/75 backdrop-blur-md p-1 rounded-full shadow-lg">
                      <button
                        type="button"
                        disabled={deletingId === track.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteTrackRef.current(track);
                        }}
                        className="px-2.5 py-1 rounded-full bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {deletingId === track.id ? 'Đang xóa...' : 'Xóa'}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteId(null);
                        }}
                        className="px-2 py-1 rounded-full bg-white/15 hover:bg-white/25 text-white text-[11px] font-medium cursor-pointer"
                      >
                        Hủy
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteId(track.id);
                      }}
                      aria-label={`Xóa bài ${track.title}`}
                      title="Xóa bài nhạc"
                      className="w-8 h-8 rounded-full bg-black/55 backdrop-blur-md text-white/90 hover:bg-red-600 hover:text-white shadow-md flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }, [
    isLoaded,
    filteredTracks,
    tracks.length,
    isAdmin,
    playlistViewMode,
    currentTrack?.id,
    isPlaying,
    confirmDeleteId,
    deletingId,
    resolvedCovers,
    brokenCoverIds,
    handleTogglePlay,
    playTrackById,
    markCoverBroken,
  ]);

  const effectiveDuration = duration > 0 ? duration : currentTrack?.durationSec || 0;
  const showFloatingDock = isActive || (!dismissedAwayDock && awayDockVisible);

  return (
    <>
      <audio
        ref={audioRef}
        playsInline
        preload="metadata"
        onTimeUpdate={(e) => {
          const now = performance.now();
          if (now - lastTimeUpdateRef.current < 240 && !e.currentTarget.paused) return;
          lastTimeUpdateRef.current = now;
          setCurrentTime(e.currentTarget.currentTime);
        }}
        onLoadedMetadata={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        }}
        onEnded={() => handleNext(true)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={(e) => {
          setIsPlaying(false);
          if (e.currentTarget.getAttribute('src') && currentTrack) {
            notify.error('Không thể phát luồng âm thanh cho bài nhạc này.');
          }
        }}
      />

      {isActive && (
        <div className="w-full max-w-6xl mx-auto px-3 sm:px-5 pt-4 sm:pt-6 pb-40 md:pb-32 flex-1 flex flex-col gap-5">
          {/* Admin Upload Drawer */}
      {isAdmin && isUploadOpen && (
        <form
          onSubmit={handleUploadSubmit}
          className="bg-theme-panel border border-theme-subtle rounded-2xl p-4 sm:p-5 shadow-sm space-y-4 animate-in fade-in"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-theme-primary">
              <Cloud className="w-4 h-4 text-theme-accent shrink-0" />
              <span>
                {r2Status?.configured && r2Status.providerType === 's3'
                  ? 'Thêm nhạc Apple .m4a (NAS MinIO S3)'
                  : r2Status?.configured && r2Status.providerType === 'r2'
                    ? 'Thêm nhạc Apple .m4a (Cloudflare R2)'
                    : `Thêm nhạc Apple .m4a (Hugging Face · ${r2Status?.repoName || 'Trung95/music'})`}
              </span>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-xl bg-theme-base-alt border border-theme-subtle">
              <button
                type="button"
                disabled={isUploading}
                onClick={() => {
                  setUploadSourceMode('r2_file');
                  setUploadError(null);
                }}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  uploadSourceMode === 'r2_file'
                    ? 'bg-theme-panel text-theme-primary shadow-xs border border-theme-subtle'
                    : 'text-theme-muted hover:text-theme-primary'
                }`}
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {r2Status?.configured && r2Status.providerType === 's3'
                    ? 'Tải lên NAS'
                    : r2Status?.configured && r2Status.providerType === 'r2'
                      ? 'Tải lên R2'
                      : 'Tải lên Hugging Face'}
                </span>
              </button>
              <button
                type="button"
                disabled={isUploading}
                onClick={() => {
                  setUploadSourceMode('r2_link');
                  setUploadError(null);
                }}
                className={`min-h-[34px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  uploadSourceMode === 'r2_link'
                    ? 'bg-theme-panel text-theme-primary shadow-xs border border-theme-subtle'
                    : 'text-theme-muted hover:text-theme-primary'
                }`}
              >
                <Link2 className="w-3.5 h-3.5 shrink-0" />
                <span>Dán link HTTPS</span>
              </button>
            </div>
          </div>

          {uploadSourceMode === 'r2_file' && r2Status && !r2Status.configured && (
            <div className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-500/12 border border-amber-500/35 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <div className="space-y-1">
                {r2Status.available ? (
                  r2Status.providerType === 'huggingface' || r2Status.missingKeys.includes('HF_TOKEN') ? (
                    <>
                      <p className="font-semibold">
                        {r2Status.endpointError
                          ? r2Status.endpointError
                          : `Chưa bật tải nhạc trực tiếp lên Hugging Face (${r2Status.repoName || 'Trung95/music'})`}
                      </p>
                      <p className="leading-relaxed">
                        Chỉ cần vào <strong>Settings &rarr; Secrets</strong> thêm 1 biến duy nhất:{' '}
                        <span className="font-mono font-semibold">HF_TOKEN</span> (Access Token quyền{' '}
                        <strong>Write</strong> tạo tại{' '}
                        <span className="font-mono">huggingface.co/settings/tokens</span>) — hoặc chuyển sang tab{' '}
                        <button
                          type="button"
                          onClick={() => setUploadSourceMode('r2_link')}
                          className="underline font-semibold cursor-pointer"
                        >
                          Dán link HTTPS
                        </button>{' '}
                        nếu bạn đã đẩy file bằng lệnh <span className="font-mono">hf upload</span>.
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-semibold">
                        {r2Status.endpointError
                          ? r2Status.endpointError
                          : `Chưa cấu hình đầy đủ kho lưu trữ (thiếu: ${r2Status.missingKeys.join(', ')})`}
                      </p>
                      <p className="leading-relaxed">
                        Bổ sung các biến còn thiếu trong <strong>Settings &rarr; Secrets</strong> hoặc chuyển sang tab{' '}
                        <button
                          type="button"
                          onClick={() => setUploadSourceMode('r2_link')}
                          className="underline font-semibold cursor-pointer"
                        >
                          Dán link HTTPS
                        </button>
                        .
                      </p>
                    </>
                  )
                ) : (
                  <>
                    <p className="font-semibold">Trang tĩnh hiện tại chưa kết nối máy chủ tải file lên Hugging Face</p>
                    <p className="leading-relaxed">
                      Hãy upload từ URL ứng dụng chính (đã bật <span className="font-mono">HF_TOKEN</span>) hoặc chuyển sang tab{' '}
                      <button
                        type="button"
                        onClick={() => setUploadSourceMode('r2_link')}
                        className="underline font-semibold cursor-pointer"
                      >
                        Dán link HTTPS
                      </button>{' '}
                      để lưu ngay đường dẫn HTTPS từ Hugging Face hoặc CDN.
                    </p>
                  </>
                )}
              </div>
            </div>
          )}

          {uploadSourceMode === 'r2_link' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-theme-primary">Link file .m4a (HTTPS từ Hugging Face / CDN) *</span>
                <input
                  type="url"
                  required={uploadSourceMode === 'r2_link'}
                  disabled={isUploading}
                  value={r2LinkUrl}
                  onChange={(e) => {
                    setR2LinkUrl(e.target.value);
                    setUploadError(null);
                  }}
                  placeholder={`https://huggingface.co/datasets/${r2Status?.repoName || 'Trung95/music'}/resolve/main/music/ten-bai.m4a`}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
                />
              </label>
              <label className="block space-y-1.5">
                <span className="text-xs font-semibold text-theme-primary">Link ảnh bìa HTTPS (tùy chọn)</span>
                <input
                  type="url"
                  disabled={isUploading}
                  value={r2CoverLinkUrl}
                  onChange={(e) => setR2CoverLinkUrl(e.target.value)}
                  placeholder={`https://huggingface.co/datasets/${r2Status?.repoName || 'Trung95/music'}/resolve/main/covers/anh-bia.jpg`}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
                />
              </label>
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isUploading) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (isUploading) return;
              const file = e.dataTransfer.files?.[0] || null;
              handleChooseFile(file);
            }}
            onClick={() => {
              if (!isUploading) fileInputRef.current?.click();
            }}
            className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors ${
              isUploading
                ? 'border-theme-subtle bg-theme-base-alt/30 opacity-80 cursor-not-allowed'
                : isDragging
                  ? 'border-theme-accent bg-theme-accent/10 cursor-pointer'
                  : 'border-theme-subtle bg-theme-base-alt/50 hover:border-theme-accent/60 hover:bg-theme-hover cursor-pointer'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              disabled={isUploading}
              accept=".m4a,audio/mp4,audio/x-m4a,audio/m4a"
              className="hidden"
              onChange={(e) => handleChooseFile(e.target.files?.[0] || null)}
            />
            {selectedFile ? (
              <div className="flex flex-col sm:flex-row items-center justify-center gap-4 text-left">
                {coverPreviewUrl ? (
                  <img
                    src={coverPreviewUrl}
                    alt="Ảnh bìa album"
                    referrerPolicy="no-referrer"
                    className="w-20 h-20 rounded-xl object-cover border border-theme-strong shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-xl overflow-hidden border border-theme-subtle shrink-0">
                    <FallbackArtwork size="md" />
                  </div>
                )}
                <div className="space-y-1 text-center sm:text-left min-w-0">
                  <p className="text-sm font-semibold text-theme-primary break-all">{selectedFile.name}</p>
                  <p className="text-xs text-theme-muted tabular-nums">
                    {formatFileSize(selectedFile.size)}
                    {detectedDuration ? ` · ${formatDuration(detectedDuration)}` : ''}
                    {coverPreviewUrl ? ' · Đã nhận ảnh bìa Apple' : ''}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <Music className="w-7 h-7 text-theme-accent mx-auto mb-2" />
                <p className="text-sm font-medium text-theme-primary">
                  {uploadSourceMode === 'r2_link'
                    ? 'Tùy chọn: Chọn file .m4a trên máy để tự đọc tên bài, ca sĩ & album'
                    : (
                      <>
                        Bấm để chọn hoặc kéo thả file nhạc <span className="font-bold text-theme-accent">.m4a</span> vào đây
                      </>
                    )}
                </p>
                <p className="text-xs text-theme-muted">
                  {uploadSourceMode === 'r2_link'
                    ? 'Chỉ đọc thẻ thông tin & kiểm tra trùng file ngay trên trình duyệt — không tốn hạn mức ghi Firestore'
                    : r2Status?.configured && (r2Status.providerType === 's3' || r2Status.providerType === 'r2')
                      ? `Upload trực tiếp file nhị phân gốc lên ${r2Status.providerType === 's3' ? 'NAS (MinIO S3)' : 'Cloudflare R2'} (tối đa 100MB/bài, không Base64)`
                      : `Tự động tách ảnh bìa & tải lên Hugging Face (${r2Status?.repoName || 'Trung95/music'}) — tối đa 28MB/bài qua web; file lớn hơn dùng CLI + tab Dán link HTTPS`}
                </p>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-theme-primary">Tên bài nhạc *</span>
              <input
                type="text"
                required
                readOnly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                aria-readonly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                value={uploadTitle}
                onChange={(e) => {
                  if (uploadSourceMode === 'r2_link' && !selectedFile) {
                    setUploadTitle(e.target.value);
                  }
                }}
                placeholder={uploadSourceMode === 'r2_link' && !selectedFile ? 'Nhập tên bài nhạc' : 'Tự động lấy từ file .m4a'}
                className={`w-full min-h-[44px] px-3.5 rounded-xl border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none ${
                  uploadSourceMode === 'r2_link' && !selectedFile
                    ? 'bg-theme-base-alt focus:border-theme-accent'
                    : 'bg-theme-base-alt/70 cursor-default select-text'
                }`}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-theme-primary">Ca sĩ / Nghệ sĩ</span>
              <input
                type="text"
                readOnly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                aria-readonly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                value={uploadArtist}
                onChange={(e) => {
                  if (uploadSourceMode === 'r2_link' && !selectedFile) {
                    setUploadArtist(e.target.value);
                  }
                }}
                placeholder={uploadSourceMode === 'r2_link' && !selectedFile ? 'Nhập tên ca sĩ' : 'Tự động lấy từ file .m4a'}
                className={`w-full min-h-[44px] px-3.5 rounded-xl border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none ${
                  uploadSourceMode === 'r2_link' && !selectedFile
                    ? 'bg-theme-base-alt focus:border-theme-accent'
                    : 'bg-theme-base-alt/70 cursor-default select-text'
                }`}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-theme-primary">Album</span>
              <input
                type="text"
                readOnly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                aria-readonly={uploadSourceMode === 'r2_file' || Boolean(selectedFile)}
                value={uploadAlbum}
                onChange={(e) => {
                  if (uploadSourceMode === 'r2_link' && !selectedFile) {
                    setUploadAlbum(e.target.value);
                  }
                }}
                placeholder={uploadSourceMode === 'r2_link' && !selectedFile ? 'Nhập tên album (nếu có)' : 'Tự động lấy từ file .m4a'}
                className={`w-full min-h-[44px] px-3.5 rounded-xl border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none ${
                  uploadSourceMode === 'r2_link' && !selectedFile
                    ? 'bg-theme-base-alt focus:border-theme-accent'
                    : 'bg-theme-base-alt/70 cursor-default select-text'
                }`}
              />
            </label>
          </div>

          {duplicateMatch && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-amber-500/12 border border-amber-500/35 text-xs text-amber-700 dark:text-amber-300"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <div>
                <span className="font-semibold">Phát hiện bài nhạc trùng lặp: </span>
                <span>
                  Bài &ldquo;{duplicateMatch.track.title}&rdquo; ({duplicateMatch.track.artist}) đã có sẵn trong danh sách phát nên không thể tải lên lại.
                </span>
              </div>
            </div>
          )}

          {uploadError && !isUploading && (
            <div
              role="alert"
              className="flex items-start gap-2.5 px-3.5 py-2.5 rounded-xl bg-red-500/10 border border-red-500/35 text-xs text-red-600 dark:text-red-300"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-500" />
              <div className="space-y-1">
                <p className="font-semibold">Tải lên chưa thành công</p>
                <p className="leading-relaxed">{uploadError}</p>
                {uploadQuotaExceeded && (
                  <p>
                    <a
                      href={FIRESTORE_QUOTA_CONSOLE_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline font-semibold hover:opacity-80"
                    >
                      Kiểm tra hạn mức / nâng cấp trên Firebase Console
                    </a>
                  </p>
                )}
              </div>
            </div>
          )}

          {isUploading && (
            <div className="space-y-1.5">
              <div className="h-2 w-full rounded-full bg-theme-base-alt overflow-hidden">
                <div
                  className="h-full bg-theme-accent transition-all duration-200 rounded-full"
                  style={{ width: `${Math.max(2, uploadProgress)}%` }}
                />
              </div>
              <p className="text-xs text-theme-muted tabular-nums text-right">
                Đang tải thẳng lên{' '}
                {r2Status?.providerType === 's3'
                  ? 'NAS (MinIO S3)'
                  : r2Status?.providerType === 'r2'
                    ? 'Cloudflare R2'
                    : `Hugging Face (${r2Status?.repoName || 'Trung95/music'})`}{' '}
                ({uploadProgress}%) — có thể bấm Hủy tải lên bất cứ lúc nào
              </p>
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={handleCancelUpload}
              className={`min-h-[44px] px-4 rounded-xl border text-sm font-medium cursor-pointer transition-colors ${
                isUploading
                  ? 'border-red-500/40 text-red-500 hover:bg-red-500/10'
                  : 'border-theme-subtle text-theme-primary hover:bg-theme-hover'
              }`}
            >
              {isUploading ? 'Hủy tải lên' : 'Hủy'}
            </button>
            <button
              type="submit"
              disabled={
                isUploading ||
                Boolean(duplicateMatch) ||
                (uploadSourceMode === 'r2_file' ? !selectedFile : !r2LinkUrl.trim() || !uploadTitle.trim())
              }
              className="min-h-[44px] px-5 rounded-xl bg-theme-accent text-theme-inverted text-sm font-semibold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {isUploading ? (
                <>
                  <span className="w-4 h-4 border-2 border-theme-inverted/40 border-t-theme-inverted rounded-full animate-spin" />
                  <span className="tabular-nums">
                    {uploadProgress > 0 ? `Đang tải lên (${uploadProgress}%)...` : 'Đang xử lý...'}
                  </span>
                </>
              ) : (
                <>
                  {uploadSourceMode === 'r2_link' ? <Link2 className="w-4 h-4" /> : <Upload className="w-4 h-4" />}
                  <span>Lưu &amp; Phát hành</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Full-Width Interactive Playlist */}
      <section
        ref={playlistSectionRef}
        aria-label="Danh sách bài nhạc"
        className="w-full bg-theme-panel border border-theme-subtle rounded-3xl p-4 sm:p-6 shadow-sm flex flex-col gap-4"
      >
        {/* Header + View Switch + Admin Upload Button */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-baseline gap-2">
              <h2 className="text-base sm:text-lg font-bold text-theme-primary">Danh sách phát</h2>
              <span className="text-xs sm:text-sm text-theme-muted tabular-nums">
                · {tracks.length} bài nhạc
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-theme-base-alt border border-theme-subtle">
                <button
                  type="button"
                  onClick={() => setPlaylistViewMode('list')}
                  aria-pressed={playlistViewMode === 'list'}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    playlistViewMode === 'list'
                      ? 'bg-theme-panel text-theme-primary shadow-xs border border-theme-subtle'
                      : 'text-theme-muted hover:text-theme-primary'
                  }`}
                >
                  <LayoutList className="w-3.5 h-3.5 shrink-0" />
                  <span>Danh sách</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPlaylistViewMode('grid')}
                  aria-pressed={playlistViewMode === 'grid'}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                    playlistViewMode === 'grid'
                      ? 'bg-theme-panel text-theme-primary shadow-xs border border-theme-subtle'
                      : 'text-theme-muted hover:text-theme-primary'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
                  <span>Bìa album</span>
                </button>
              </div>

              {isAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    if (isUploadOpen) {
                      handleCancelUpload();
                    } else {
                      setIsUploadOpen(true);
                    }
                  }}
                  aria-label={isUploadOpen ? 'Đóng tải lên' : 'Tải nhạc .m4a lên'}
                  title={isUploadOpen ? 'Đóng tải lên' : 'Tải nhạc .m4a lên'}
                  className="w-[44px] h-[44px] min-h-[44px] min-w-[44px] rounded-xl bg-theme-accent text-theme-inverted flex items-center justify-center shadow-xs hover:opacity-95 transition-opacity cursor-pointer shrink-0"
                >
                  {isUploadOpen ? <X className="w-5 h-5" /> : <Upload className="w-5 h-5" />}
                </button>
              )}
            </div>
          </div>

            <div className="relative w-full">
              <Search className="w-4 h-4 text-theme-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên bài, ca sĩ, tên album..."
                className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent transition-colors"
              />
            </div>
          </div>

          {playlistContent}
      </section>
        </div>
      )}

      {/* Compact Floating Corner Vinyl Dock (persists while switching menus if music is playing) */}
      {showFloatingDock && (
        <div className="fixed inset-x-3 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] sm:inset-x-auto sm:right-6 md:bottom-6 z-[35] flex flex-col items-center sm:items-end pointer-events-none">
          <div className="pointer-events-auto w-full sm:w-auto flex justify-center sm:justify-end">
            <PrettyPantherPlayer
              title={currentTrack ? currentTrack.title : 'Chưa có bài nhạc'}
              artist={
                currentTrack
                  ? currentTrack.album
                    ? `${currentTrack.artist} · ${currentTrack.album}`
                    : currentTrack.artist
                  : 'Chọn bài nhạc .m4a'
              }
              coverSrc={
                currentTrack && !brokenCoverIds[currentTrack.id]
                  ? resolvedCovers[currentTrack.id]
                  : undefined
              }
              currentTime={currentTime}
              duration={effectiveDuration}
              isPlaying={isPlaying}
              isShuffle={isShuffle}
              hasTrack={Boolean(currentTrack)}
              isLoadingAudio={isLoadingAudio}
              audioLoadProgress={audioLoadProgress}
              onTogglePlay={handleTogglePlay}
              onPrev={handlePrev}
              onNext={() => handleNext(false)}
              onToggleShuffle={() => setIsShuffle((prev) => !prev)}
              onSeek={handleSeek}
              onDismiss={!isActive ? () => setDismissedAwayDock(true) : undefined}
              onFocusPlaylist={() => {
                if (isActive) {
                  playlistSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                } else {
                  onOpenMusic?.();
                }
              }}
            />
          </div>
        </div>
      )}
    </>
  );
}
