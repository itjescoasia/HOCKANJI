import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Repeat,
  Repeat1,
  Shuffle,
  Volume2,
  VolumeX,
  Upload,
  Music,
  Headphones,
  Trash2,
  Search,
  Clock,
  Edit3,
  Check,
  X,
  Plus,
  Disc3,
  Disc,
  User,
} from 'lucide-react';
import { MusicTrack } from '../types';
import { useMusicTracks } from '../hooks/useMusicTracks';
import { getApiEndpoint } from '../utils/playTTS';
import { notify } from '../utils/feedback';
import { parseM4aMetadata } from '../utils/m4aMetadata';

interface MusicPlayerViewProps {
  isAdmin: boolean;
}

type RepeatMode = 'off' | 'all' | 'one';

const BREAK_TIMER_OPTIONS = [
  { label: 'Không hẹn giờ', minutes: 0 },
  { label: '5 phút', minutes: 5 },
  { label: '10 phút', minutes: 10 },
  { label: '15 phút', minutes: 15 },
  { label: '30 phút', minutes: 30 },
];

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

export default function MusicPlayerView({ isAdmin }: MusicPlayerViewProps) {
  const { tracks, isLoaded, uploadM4aTrack, updateTrack, deleteTrack } = useMusicTracks();

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('all');
  const [isShuffle, setIsShuffle] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Break sleep timer
  const [timerMinutes, setTimerMinutes] = useState(0);
  const [timerRemainingSec, setTimerRemainingSec] = useState(0);

  // Admin upload panel state
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [detectedDuration, setDetectedDuration] = useState<number | undefined>(undefined);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadArtist, setUploadArtist] = useState('');
  const [uploadAlbum, setUploadAlbum] = useState('');
  const [uploadNote, setUploadNote] = useState('');
  const [isUploading, setIsUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Admin inline edit & delete state
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editAlbum, setEditAlbum] = useState('');
  const [editNote, setEditNote] = useState('');
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Revoke object URL whenever preview changes or component unmounts
  useEffect(() => {
    return () => {
      if (coverPreviewUrl) {
        URL.revokeObjectURL(coverPreviewUrl);
      }
    };
  }, [coverPreviewUrl]);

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

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.volume = isMuted ? 0 : volume;
    audio.muted = isMuted;
  }, [volume, isMuted]);

  useEffect(() => {
    if (timerRemainingSec <= 0) return;
    const interval = window.setInterval(() => {
      setTimerRemainingSec((prev) => {
        if (prev <= 1) {
          if (audioRef.current) {
            audioRef.current.pause();
          }
          setIsPlaying(false);
          setTimerMinutes(0);
          notify.info('Hết thời gian nghỉ thư giãn. Chúc bạn học tập hiệu quả!');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [timerRemainingSec]);

  const handleSelectBreakTimer = (mins: number) => {
    setTimerMinutes(mins);
    setTimerRemainingSec(mins > 0 ? mins * 60 : 0);
  };

  const playTrackById = useCallback((trackId: string, autoPlay = true) => {
    setCurrentTrackId(trackId);
    setCurrentTime(0);
    setIsPlaying(autoPlay);
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    const targetSrc = getApiEndpoint(currentTrack.audioUrl);
    if (audio.getAttribute('data-track-id') !== currentTrack.id) {
      audio.setAttribute('data-track-id', currentTrack.id);
      audio.src = targetSrc;
      audio.load();
      if (isPlaying) {
        audio.play().catch(() => {
          setIsPlaying(false);
        });
      }
    }
  }, [currentTrack, isPlaying]);

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (isPlaying) {
      audio.pause();
      setIsPlaying(false);
    } else {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch (err) {
        console.warn('[Music] Play failed:', err);
        setIsPlaying(false);
        notify.error('Không thể phát bài nhạc này. Vui lòng thử lại.');
      }
    }
  }, [currentTrack, isPlaying]);

  const handleNext = useCallback(
    (fromEnded = false) => {
      if (tracks.length === 0 || !currentTrack) return;

      if (fromEnded && repeatMode === 'one') {
        const audio = audioRef.current;
        if (audio) {
          audio.currentTime = 0;
          audio.play().catch(() => setIsPlaying(false));
        }
        return;
      }

      if (isShuffle && tracks.length > 1) {
        const candidates = tracks.filter((t) => t.id !== currentTrack.id);
        const randomTrack = candidates[Math.floor(Math.random() * candidates.length)];
        playTrackById(randomTrack.id, true);
        return;
      }

      const idx = tracks.findIndex((t) => t.id === currentTrack.id);
      const nextIdx = idx + 1;

      if (nextIdx >= tracks.length) {
        if (repeatMode === 'all' || !fromEnded) {
          playTrackById(tracks[0].id, true);
        } else {
          setIsPlaying(false);
        }
        return;
      }

      playTrackById(tracks[nextIdx].id, true);
    },
    [tracks, currentTrack, repeatMode, isShuffle, playTrackById]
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

  // Sync Media Session API so iOS Lock Screen / Control Center / Browser displays cover art, artist & album
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }

    const coverSrc = currentTrack.coverUrl
      ? new URL(getApiEndpoint(currentTrack.coverUrl), window.location.origin).toString()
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
                type: currentTrack.coverUrl?.endsWith('.png') ? 'image/png' : 'image/jpeg',
              },
            ]
          : [],
      });
      navigator.mediaSession.setActionHandler('play', () => handleTogglePlay());
      navigator.mediaSession.setActionHandler('pause', () => handleTogglePlay());
      navigator.mediaSession.setActionHandler('previoustrack', () => handlePrev());
      navigator.mediaSession.setActionHandler('nexttrack', () => handleNext(false));
    } catch {}
  }, [currentTrack, handleTogglePlay, handlePrev, handleNext]);

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextTime = Number(e.target.value);
    setCurrentTime(nextTime);
    if (audioRef.current && Number.isFinite(nextTime)) {
      audioRef.current.currentTime = nextTime;
    }
  };

  const handleCycleRepeat = () => {
    setRepeatMode((prev) => (prev === 'all' ? 'one' : prev === 'one' ? 'off' : 'all'));
  };

  const handleChooseFile = async (file: File | null) => {
    if (!file) return;
    if (!/\.m4a$/i.test(file.name.trim())) {
      notify.error('Chỉ hỗ trợ file nhạc định dạng .m4a');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      notify.error('File nhạc .m4a vượt quá dung lượng tối đa 50MB.');
      return;
    }

    setSelectedFile(file);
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
      const parsed = parseM4aMetadata(buf);

      setUploadTitle(parsed.title || fallbackTitle);
      setUploadArtist(parsed.artist || '');
      setUploadAlbum(parsed.album || '');
      setDetectedDuration(probedDur ?? parsed.durationSec);

      if (parsed.cover) {
        const copy = new Uint8Array(parsed.cover.data.length);
        copy.set(parsed.cover.data);
        const blob = new Blob([copy.buffer], { type: parsed.cover.mimeType });
        setCoverPreviewUrl(URL.createObjectURL(blob));
      }
    } catch {
      setUploadTitle(fallbackTitle);
      const dur = await probeM4aDuration(file);
      setDetectedDuration(dur);
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    if (!selectedFile) {
      notify.error('Vui lòng chọn một file nhạc .m4a.');
      return;
    }
    if (!uploadTitle.trim()) {
      notify.error('Vui lòng nhập tên bài nhạc.');
      return;
    }

    setIsUploading(true);
    try {
      const created = await uploadM4aTrack({
        file: selectedFile,
        title: uploadTitle,
        artist: uploadArtist || 'Nhạc thư giãn',
        album: uploadAlbum,
        note: uploadNote,
        durationSec: detectedDuration,
      });
      notify.success(`Đã tải lên "${created.title}" thành công!`);
      setSelectedFile(null);
      setDetectedDuration(undefined);
      if (coverPreviewUrl) {
        URL.revokeObjectURL(coverPreviewUrl);
        setCoverPreviewUrl(null);
      }
      setUploadTitle('');
      setUploadArtist('');
      setUploadAlbum('');
      setUploadNote('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      setIsUploadOpen(false);
      setCurrentTrackId(created.id);
    } catch (err: any) {
      notify.error(err?.message || 'Không thể tải nhạc lên.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleStartEdit = (track: MusicTrack) => {
    setEditingTrackId(track.id);
    setEditTitle(track.title);
    setEditArtist(track.artist);
    setEditAlbum(track.album || '');
    setEditNote(track.note || '');
    setConfirmDeleteId(null);
  };

  const handleSaveEdit = async (track: MusicTrack) => {
    if (!isAdmin) return;
    setIsSavingEdit(true);
    try {
      await updateTrack(track, {
        title: editTitle,
        artist: editArtist,
        album: editAlbum,
        note: editNote,
      });
      setEditingTrackId(null);
      notify.success('Đã cập nhật thông tin bài nhạc.');
    } catch (err: any) {
      notify.error(err?.message || 'Không thể cập nhật.');
    } finally {
      setIsSavingEdit(false);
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

  const effectiveDuration = duration > 0 ? duration : currentTrack?.durationSec || 0;
  const progressPercent =
    effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;

  return (
    <div className="w-full max-w-6xl mx-auto px-3 sm:px-5 py-4 sm:py-6 flex-1 flex flex-col gap-5">
      <audio
        ref={audioRef}
        preload="metadata"
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          const dur = e.currentTarget.duration;
          if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        }}
        onEnded={() => handleNext(true)}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onError={() => {
          setIsPlaying(false);
          if (currentTrack) {
            notify.error('Không thể tải luồng âm thanh cho bài nhạc này.');
          }
        }}
      />

      {/* Page Heading */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-2xl bg-theme-accent/15 border border-theme-accent/30 text-theme-accent flex items-center justify-center shrink-0">
            <Headphones className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg sm:text-2xl font-serif font-bold text-theme-primary leading-tight truncate">
              Góc nghe nhạc thư giãn
            </h1>
            <p className="text-xs sm:text-sm text-theme-muted mt-0.5">
              Nghỉ ngơi nhẹ nhàng sau những giờ ôn luyện Kanji và từ vựng căng thẳng
            </p>
          </div>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={() => setIsUploadOpen((prev) => !prev)}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-theme-accent text-theme-inverted font-semibold text-sm flex items-center gap-2 shadow-xs hover:opacity-95 transition-opacity cursor-pointer shrink-0"
          >
            {isUploadOpen ? <X className="w-4 h-4 shrink-0" /> : <Plus className="w-4 h-4 shrink-0" />}
            <span>{isUploadOpen ? 'Đóng tải lên' : 'Tải nhạc .m4a lên'}</span>
          </button>
        )}
      </div>

      {/* Admin Upload Drawer (Only rendered for Admins) */}
      {isAdmin && isUploadOpen && (
        <form
          onSubmit={handleUploadSubmit}
          className="bg-theme-panel border border-theme-subtle rounded-2xl p-4 sm:p-5 shadow-sm space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-theme-primary">
              <Upload className="w-4 h-4 text-theme-accent" />
              <span>Tải lên file nhạc Apple .m4a (tự động đọc ảnh bìa, ca sĩ &amp; album)</span>
            </div>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0] || null;
              handleChooseFile(file);
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-5 text-center cursor-pointer transition-colors ${
              isDragging
                ? 'border-theme-accent bg-theme-accent/10'
                : 'border-theme-subtle bg-theme-base-alt/50 hover:border-theme-accent/60 hover:bg-theme-hover'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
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
                    className="w-20 h-20 rounded-xl object-cover border border-theme-strong shadow-sm shrink-0"
                  />
                ) : (
                  <div className="w-20 h-20 rounded-xl bg-theme-panel border border-theme-subtle flex items-center justify-center shrink-0">
                    <Music className="w-8 h-8 text-theme-accent" />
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
                  Bấm để chọn hoặc kéo thả file nhạc <span className="font-bold text-theme-accent">.m4a</span> vào đây
                </p>
                <p className="text-xs text-theme-muted">
                  Hệ thống sẽ tự trích xuất ảnh bìa, tên bài, ca sĩ và tên album có sẵn trong tệp .m4a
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
                maxLength={160}
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Tự động điền từ file .m4a"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-theme-primary">Ca sĩ / Nghệ sĩ</span>
              <input
                type="text"
                maxLength={120}
                value={uploadArtist}
                onChange={(e) => setUploadArtist(e.target.value)}
                placeholder="Tự động điền từ file .m4a"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-theme-primary">Album</span>
              <input
                type="text"
                maxLength={160}
                value={uploadAlbum}
                onChange={(e) => setUploadAlbum(e.target.value)}
                placeholder="Tự động điền từ file .m4a"
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-theme-primary">Ghi chú cho người nghe (tùy chọn)</span>
            <input
              type="text"
              maxLength={400}
              value={uploadNote}
              onChange={(e) => setUploadNote(e.target.value)}
              placeholder="Ví dụ: Thích hợp nghe nghỉ ngơi 10 phút sau bài tập Kanji"
              className="w-full min-h-[44px] px-3.5 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
            />
          </label>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => setIsUploadOpen(false)}
              className="min-h-[44px] px-4 rounded-xl border border-theme-subtle text-sm font-medium text-theme-primary hover:bg-theme-hover cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isUploading || !selectedFile}
              className="min-h-[44px] px-5 rounded-xl bg-theme-accent text-theme-inverted text-sm font-semibold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              {isUploading ? (
                <>
                  <span className="w-4 h-4 border-2 border-theme-inverted/40 border-t-theme-inverted rounded-full animate-spin" />
                  <span>Đang tải lên...</span>
                </>
              ) : (
                <>
                  <Upload className="w-4 h-4" />
                  <span>Lưu &amp; Phát hành</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Deck: Now Playing Player */}
        <section
          aria-label="Trình phát nhạc thư giãn"
          className="lg:col-span-5 bg-theme-panel border border-theme-subtle rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col gap-5"
        >
          {/* Album Artwork / Disc + Track Details */}
          <div className="flex flex-col items-center text-center gap-4 pt-1">
            {currentTrack?.coverUrl ? (
              <div
                className={`relative w-44 h-44 sm:w-52 sm:h-52 rounded-2xl overflow-hidden border border-theme-strong shadow-lg bg-theme-base-alt transition-transform duration-500 ${
                  isPlaying ? 'scale-[1.02]' : ''
                }`}
              >
                <img
                  src={getApiEndpoint(currentTrack.coverUrl)}
                  alt={`Ảnh bìa ${currentTrack.title}`}
                  className="w-full h-full object-cover"
                />
              </div>
            ) : (
              <div className="relative flex items-center justify-center">
                <div
                  className={`w-36 h-36 sm:w-44 sm:h-44 rounded-full bg-theme-base-alt border-2 border-theme-strong shadow-inner flex items-center justify-center transition-transform duration-500 ${
                    isPlaying ? 'scale-[1.02]' : ''
                  }`}
                >
                  <div
                    className={`w-24 h-24 sm:w-32 sm:h-32 rounded-full bg-theme-accent/15 border border-theme-accent/40 flex items-center justify-center ${
                      isPlaying ? 'animate-[spin_10s_linear_infinite]' : ''
                    }`}
                  >
                    <Disc3 className="w-12 h-12 sm:w-16 sm:h-16 text-theme-accent" />
                  </div>
                </div>
              </div>
            )}

            {currentTrack ? (
              <div className="w-full min-w-0 space-y-1.5">
                <h2 className="text-lg sm:text-xl font-bold text-theme-primary leading-snug break-words">
                  {currentTrack.title}
                </h2>
                <div className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs sm:text-sm text-theme-muted">
                  <span className="inline-flex items-center gap-1 font-medium text-theme-primary/85">
                    <User className="w-3.5 h-3.5 text-theme-accent shrink-0" />
                    <span>{currentTrack.artist}</span>
                  </span>
                  {currentTrack.album && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Disc className="w-3.5 h-3.5 text-theme-accent shrink-0" />
                        <span>{currentTrack.album}</span>
                      </span>
                    </>
                  )}
                </div>
                {currentTrack.note && (
                  <p className="text-xs text-theme-primary/75 bg-theme-base-alt/70 border border-theme-subtle rounded-xl px-3 py-2 mt-2">
                    {currentTrack.note}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-1">
                <h2 className="text-base font-bold text-theme-primary">Chưa có bài nhạc nào</h2>
                <p className="text-xs text-theme-muted">
                  {isAdmin
                    ? 'Hãy bấm "Tải nhạc .m4a lên" ở góc trên để thêm nhạc thư giãn.'
                    : 'Quản trị viên chưa tải bài nhạc .m4a nào lên danh sách.'}
                </p>
              </div>
            )}
          </div>

          {/* Seek Bar */}
          <div className="space-y-1.5">
            <div className="relative flex items-center h-6">
              <input
                type="range"
                aria-label="Thanh tua thời gian bài nhạc"
                min={0}
                max={effectiveDuration || 100}
                step={0.5}
                disabled={!currentTrack}
                value={Math.min(currentTime, effectiveDuration || 100)}
                onChange={handleSeek}
                className="w-full h-2 rounded-full appearance-none cursor-pointer accent-[var(--theme-accent)] bg-theme-base-alt border border-theme-subtle disabled:opacity-40"
                style={{
                  background: `linear-gradient(to right, var(--theme-accent) ${progressPercent}%, var(--theme-bg-alt) ${progressPercent}%)`,
                }}
              />
            </div>
            <div className="flex items-center justify-between text-xs text-theme-muted tabular-nums">
              <span>{formatDuration(currentTime)}</span>
              <span>{formatDuration(effectiveDuration)}</span>
            </div>
          </div>

          {/* Primary Transport Controls */}
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setIsShuffle((prev) => !prev)}
              disabled={tracks.length < 2}
              aria-pressed={isShuffle}
              aria-label="Phát ngẫu nhiên"
              title="Phát ngẫu nhiên"
              className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                isShuffle
                  ? 'bg-theme-accent/15 text-theme-accent border border-theme-accent/40'
                  : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
              }`}
            >
              <Shuffle className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handlePrev}
                disabled={!currentTrack}
                aria-label="Bài trước"
                title="Bài trước"
                className="min-h-[46px] min-w-[46px] rounded-full border border-theme-subtle bg-theme-base-alt text-theme-primary hover:bg-theme-hover flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
              >
                <SkipBack className="w-5 h-5" />
              </button>

              <button
                type="button"
                onClick={handleTogglePlay}
                disabled={!currentTrack}
                aria-label={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
                className="w-14 h-14 rounded-full bg-theme-accent text-theme-inverted shadow-md hover:opacity-95 flex items-center justify-center transition-transform active:scale-95 cursor-pointer disabled:opacity-40"
              >
                {isPlaying ? <Pause className="w-6 h-6" /> : <Play className="w-6 h-6 ml-0.5" />}
              </button>

              <button
                type="button"
                onClick={() => handleNext(false)}
                disabled={!currentTrack}
                aria-label="Bài tiếp theo"
                title="Bài tiếp theo"
                className="min-h-[46px] min-w-[46px] rounded-full border border-theme-subtle bg-theme-base-alt text-theme-primary hover:bg-theme-hover flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40"
              >
                <SkipForward className="w-5 h-5" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleCycleRepeat}
              aria-label={`Lặp lại: ${repeatMode === 'one' ? 'Một bài' : repeatMode === 'all' ? 'Tất cả' : 'Tắt'}`}
              title={
                repeatMode === 'one'
                  ? 'Đang lặp lại 1 bài'
                  : repeatMode === 'all'
                    ? 'Đang lặp toàn danh sách'
                    : 'Không lặp lại'
              }
              className={`min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                repeatMode !== 'off'
                  ? 'bg-theme-accent/15 text-theme-accent border border-theme-accent/40'
                  : 'text-theme-muted hover:text-theme-primary hover:bg-theme-hover'
              }`}
            >
              {repeatMode === 'one' ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
            </button>
          </div>

          {/* Volume + Break Timer Controls */}
          <div className="pt-4 border-t border-theme-subtle space-y-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsMuted((prev) => !prev)}
                aria-label={isMuted ? 'Bật tiếng' : 'Tắt tiếng'}
                className="min-h-[40px] min-w-[40px] rounded-lg text-theme-muted hover:text-theme-primary hover:bg-theme-hover flex items-center justify-center cursor-pointer shrink-0"
              >
                {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                aria-label="Âm lượng"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setVolume(v);
                  if (v > 0 && isMuted) setIsMuted(false);
                }}
                className="w-full h-1.5 rounded-full appearance-none cursor-pointer accent-[var(--theme-accent)] bg-theme-base-alt border border-theme-subtle"
              />
              <span className="text-xs text-theme-muted tabular-nums w-9 text-right shrink-0">
                {Math.round((isMuted ? 0 : volume) * 100)}%
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1.5 text-xs font-medium text-theme-muted">
                <Clock className="w-3.5 h-3.5 text-theme-accent shrink-0" />
                <span>Hẹn giờ nghỉ:</span>
                {timerRemainingSec > 0 && (
                  <span className="font-bold text-theme-accent tabular-nums">
                    {formatDuration(timerRemainingSec)}
                  </span>
                )}
              </div>
              <select
                aria-label="Chọn thời gian hẹn giờ tắt nhạc"
                value={timerMinutes}
                onChange={(e) => handleSelectBreakTimer(Number(e.target.value))}
                className="min-h-[38px] px-2.5 rounded-lg bg-theme-base-alt border border-theme-subtle text-xs font-medium text-theme-primary focus:outline-none focus:border-theme-accent cursor-pointer"
              >
                {BREAK_TIMER_OPTIONS.map((opt) => (
                  <option key={opt.minutes} value={opt.minutes}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Right List: Playlist */}
        <section
          aria-label="Danh sách bài nhạc"
          className="lg:col-span-7 bg-theme-panel border border-theme-subtle rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col gap-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm font-bold text-theme-primary">
              Danh sách phát <span className="text-theme-muted font-medium">· {tracks.length} bài (.m4a)</span>
            </div>
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-theme-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tên bài, ca sĩ, album..."
                className="w-full min-h-[42px] pl-9 pr-3 rounded-xl bg-theme-base-alt border border-theme-subtle text-sm text-theme-primary placeholder:text-theme-muted/70 focus:outline-none focus:border-theme-accent"
              />
            </div>
          </div>

          {!isLoaded ? (
            <div className="py-12 flex items-center justify-center">
              <div className="w-7 h-7 border-[3px] border-theme-subtle border-t-theme-accent rounded-full animate-spin" />
            </div>
          ) : filteredTracks.length === 0 ? (
            <div className="py-12 px-4 text-center border border-dashed border-theme-subtle rounded-2xl bg-theme-base-alt/40 space-y-2">
              <Music className="w-9 h-9 text-theme-accent/60 mx-auto" />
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
          ) : (
            <div className="space-y-2 max-h-[60vh] overflow-y-auto custom-scrollbar pr-0.5">
              {filteredTracks.map((track, idx) => {
                const isActive = currentTrack?.id === track.id;
                const isEditing = editingTrackId === track.id;
                const isConfirmingDelete = confirmDeleteId === track.id;

                return (
                  <div
                    key={track.id}
                    className={`rounded-xl border transition-colors ${
                      isActive
                        ? 'bg-theme-accent/12 border-theme-accent/50'
                        : 'bg-theme-base-alt/45 border-theme-subtle hover:bg-theme-hover'
                    }`}
                  >
                    {isEditing ? (
                      <div className="p-3 space-y-2.5">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                          <input
                            type="text"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            placeholder="Tên bài nhạc"
                            className="min-h-[40px] px-3 rounded-lg bg-theme-panel border border-theme-subtle text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                          <input
                            type="text"
                            value={editArtist}
                            onChange={(e) => setEditArtist(e.target.value)}
                            placeholder="Ca sĩ"
                            className="min-h-[40px] px-3 rounded-lg bg-theme-panel border border-theme-subtle text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                          <input
                            type="text"
                            value={editAlbum}
                            onChange={(e) => setEditAlbum(e.target.value)}
                            placeholder="Album"
                            className="min-h-[40px] px-3 rounded-lg bg-theme-panel border border-theme-subtle text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                          />
                        </div>
                        <input
                          type="text"
                          value={editNote}
                          onChange={(e) => setEditNote(e.target.value)}
                          placeholder="Ghi chú (tùy chọn)"
                          className="w-full min-h-[40px] px-3 rounded-lg bg-theme-panel border border-theme-subtle text-sm text-theme-primary focus:outline-none focus:border-theme-accent"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingTrackId(null)}
                            className="min-h-[38px] px-3 rounded-lg border border-theme-subtle text-xs font-medium text-theme-primary hover:bg-theme-hover cursor-pointer"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            disabled={isSavingEdit}
                            onClick={() => handleSaveEdit(track)}
                            className="min-h-[38px] px-3.5 rounded-lg bg-theme-accent text-theme-inverted text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Lưu</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 p-2.5 sm:px-3.5 min-h-[64px]">
                        <button
                          type="button"
                          onClick={() => {
                            if (isActive) {
                              handleTogglePlay();
                            } else {
                              playTrackById(track.id, true);
                            }
                          }}
                          className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer min-h-[48px]"
                        >
                          <div className="relative w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-theme-subtle bg-theme-panel flex items-center justify-center">
                            {track.coverUrl ? (
                              <>
                                <img
                                  src={getApiEndpoint(track.coverUrl)}
                                  alt={track.title}
                                  loading="lazy"
                                  className="w-full h-full object-cover"
                                />
                                {isActive && (
                                  <div className="absolute inset-0 bg-black/45 flex items-center justify-center text-white">
                                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                                  </div>
                                )}
                              </>
                            ) : (
                              <span
                                className={`w-full h-full flex items-center justify-center text-xs font-bold tabular-nums ${
                                  isActive ? 'bg-theme-accent text-theme-inverted' : 'text-theme-muted'
                                }`}
                              >
                                {isActive && isPlaying ? (
                                  <Pause className="w-4 h-4" />
                                ) : isActive ? (
                                  <Play className="w-4 h-4 ml-0.5" />
                                ) : (
                                  String(idx + 1).padStart(2, '0')
                                )}
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div
                              className={`text-sm font-semibold truncate ${
                                isActive ? 'text-theme-accent' : 'text-theme-primary'
                              }`}
                            >
                              {track.title}
                            </div>
                            <div className="text-xs text-theme-muted truncate mt-0.5 tabular-nums">
                              {track.artist}
                              {track.album ? ` · ${track.album}` : ''}
                              {track.durationSec ? ` · ${formatDuration(track.durationSec)}` : ''}
                              {track.fileSize ? ` · ${formatFileSize(track.fileSize)}` : ''}
                            </div>
                          </div>
                        </button>

                        {isAdmin && (
                          <div className="flex items-center gap-1 shrink-0">
                            {isConfirmingDelete ? (
                              <>
                                <button
                                  type="button"
                                  disabled={deletingId === track.id}
                                  onClick={() => handleDeleteTrack(track)}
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
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(track)}
                                  aria-label={`Sửa bài ${track.title}`}
                                  title="Chỉnh sửa thông tin"
                                  className="min-h-[40px] min-w-[40px] rounded-lg text-theme-muted hover:text-theme-primary hover:bg-theme-panel flex items-center justify-center cursor-pointer"
                                >
                                  <Edit3 className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(track.id)}
                                  aria-label={`Xóa bài ${track.title}`}
                                  title="Xóa bài nhạc"
                                  className="min-h-[40px] min-w-[40px] rounded-lg text-theme-muted hover:text-red-500 hover:bg-red-500/10 flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
