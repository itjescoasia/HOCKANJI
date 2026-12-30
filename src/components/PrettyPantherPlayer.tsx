/*
 * From Uiverse.io by hoshikawamaki - https://uiverse.io/hoshikawamaki/pretty-panther-5
 * MIT License, Copyright (c) hoshikawamaki (Haruhi Yunona)
 */

import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';

export interface PrettyPantherPlayerProps {
  title: string;
  artist: string;
  coverSrc?: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isShuffle: boolean;
  hasTrack: boolean;
  isLoadingAudio?: boolean;
  audioLoadProgress?: number;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleShuffle: () => void;
  onSeek: (timeSec: number) => void;
  onFocusPlaylist?: () => void;
  onDismiss?: () => void;
}

function formatCompactTime(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function DefaultVinylSvg({
  size,
  className,
}: {
  size: 128 | 96 | 72 | 44;
  className: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 128 128"
      className={className}
    >
      <g>
        <rect width="128" height="128" fill="black" />
        <circle cx="20" cy="20" r="2" fill="white" />
        <circle cx="40" cy="30" r="2" fill="white" />
        <circle cx="60" cy="10" r="2" fill="white" />
        <circle cx="80" cy="40" r="2" fill="white" />
        <circle cx="100" cy="20" r="2" fill="white" />
        <circle cx="120" cy="50" r="2" fill="white" />
        <circle cx="90" cy="30" r="10" fill="white" fillOpacity="0.5" />
        <circle cx="90" cy="30" r="8" fill="white" />
        <path
          d="M0 128 Q32 64 64 128 T128 128"
          fill="purple"
          stroke="black"
          strokeWidth="1"
        />
        <path
          d="M0 128 Q32 48 64 128 T128 128"
          fill="mediumpurple"
          stroke="black"
          strokeWidth="1"
        />
        <path
          d="M0 128 Q32 32 64 128 T128 128"
          fill="rebeccapurple"
          stroke="black"
          strokeWidth="1"
        />
        <path
          d="M0 128 Q16 64 32 128 T64 128"
          fill="purple"
          stroke="black"
          strokeWidth="1"
        />
        <path
          d="M64 128 Q80 64 96 128 T128 128"
          fill="mediumpurple"
          stroke="black"
          strokeWidth="1"
        />
      </g>
    </svg>
  );
}

function VinylDisc({
  size,
  coverSrc,
  onImageError,
  className,
}: {
  size: 128 | 96 | 72 | 44;
  coverSrc?: string;
  onImageError: () => void;
  className: string;
}) {
  if (!coverSrc) {
    return <DefaultVinylSvg size={size} className={className} />;
  }

  const sizeClass =
    size === 128
      ? 'w-32 h-32'
      : size === 96
        ? 'w-24 h-24'
        : size === 72
          ? 'w-[72px] h-[72px]'
          : 'w-11 h-11';

  return (
    <div className={`relative bg-zinc-950 ${sizeClass} ${className}`}>
      <img
        src={coverSrc}
        alt=""
        referrerPolicy="no-referrer"
        onError={onImageError}
        className="w-full h-full object-cover"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-full"
        style={{
          background:
            'repeating-radial-gradient(circle at center, rgba(0,0,0,0) 0px, rgba(0,0,0,0) 4px, rgba(255,255,255,0.08) 5px, rgba(0,0,0,0.12) 6px)',
        }}
      />
    </div>
  );
}

function TouchSeekBar({
  currentTime,
  duration,
  disabled,
  onSeek,
}: {
  currentTime: number;
  duration: number;
  disabled: boolean;
  onSeek: (timeSec: number) => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const safeDuration = duration > 0 ? duration : 0;
  const clampedTime = safeDuration > 0 ? Math.min(Math.max(currentTime, 0), safeDuration) : 0;
  const pct = safeDuration > 0 ? (clampedTime / safeDuration) * 100 : 0;

  const seekAtClientX = (clientX: number) => {
    const el = trackRef.current;
    if (!el || disabled || safeDuration <= 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    onSeek(ratio * safeDuration);
  };

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label="Thanh tua thời gian bài nhạc"
      aria-valuemin={0}
      aria-valuemax={Math.round(safeDuration)}
      aria-valuenow={Math.round(clampedTime)}
      aria-disabled={disabled}
      onPointerDown={(e) => {
        if (disabled || safeDuration <= 0) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
        draggingRef.current = true;
        seekAtClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (!draggingRef.current) return;
        seekAtClientX(e.clientX);
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        } catch {}
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
      onKeyDown={(e) => {
        if (disabled || safeDuration <= 0) return;
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          onSeek(Math.min(safeDuration, clampedTime + 5));
        } else if (e.key === 'ArrowLeft') {
          e.preventDefault();
          onSeek(Math.max(0, clampedTime - 5));
        }
      }}
      className={`relative flex-1 h-10 flex items-center touch-none select-none ${
        disabled ? 'opacity-45 cursor-default' : 'cursor-pointer'
      }`}
    >
      <div className="relative w-full h-1.5 rounded-full bg-zinc-300/90">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-indigo-600"
          style={{ width: `${pct}%` }}
        />
        <div
          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-5 h-5 rounded-full bg-white border-2 border-indigo-600 shadow-md pointer-events-none"
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function PrettyPantherPlayer({
  title,
  artist,
  coverSrc,
  currentTime,
  duration,
  isPlaying,
  isShuffle,
  hasTrack,
  isLoadingAudio = false,
  audioLoadProgress = 0,
  onTogglePlay,
  onPrev,
  onNext,
  onToggleShuffle,
  onSeek,
  onFocusPlaylist,
  onDismiss,
}: PrettyPantherPlayerProps) {
  const [coverBroken, setCoverBroken] = useState(false);
  const [isTouchExpanded, setIsTouchExpanded] = useState(false);
  const [isTouchUi, setIsTouchUi] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.matchMedia('(hover: none), (pointer: coarse), (max-width: 767px)').matches;
  });

  useEffect(() => {
    setCoverBroken(false);
  }, [coverSrc]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(hover: none), (pointer: coarse), (max-width: 767px)');
    const sync = () => setIsTouchUi(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  const activeCover = coverSrc && !coverBroken ? coverSrc : undefined;
  const safeDuration = duration > 0 ? duration : 0;
  const sliderMax = safeDuration > 0 ? safeDuration : 100;
  const sliderVal = safeDuration > 0 ? Math.min(currentTime, safeDuration) : 0;
  const progressPct = safeDuration > 0 ? Math.min(100, (sliderVal / safeDuration) * 100) : 0;

  if (isTouchUi) {
    return (
      <div className="w-full flex flex-col items-center sm:items-end">
        {!isTouchExpanded ? (
          <div className="w-full max-w-md bg-white/95 backdrop-blur-md border border-zinc-200/90 rounded-2xl shadow-lg shadow-zinc-900/15 text-zinc-900 overflow-hidden select-none">
            <div className="flex items-center gap-1.5 pl-2.5 pr-1.5 py-1.5">
              <button
                type="button"
                onClick={() => setIsTouchExpanded(true)}
                aria-label="Mở rộng trình phát nhạc"
                className="flex items-center gap-2.5 flex-1 min-w-0 min-h-[44px] text-left touch-manipulation active:opacity-75 cursor-pointer"
              >
                <div className="relative shrink-0">
                  <div
                    className="animate-[spin_3s_linear_infinite]"
                    style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
                  >
                    <VinylDisc
                      size={44}
                      coverSrc={activeCover}
                      onImageError={() => setCoverBroken(true)}
                      className="border-2 rounded-full overflow-hidden shadow-xs border-zinc-400"
                    />
                  </div>
                  <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-3 h-3 bg-white border-2 rounded-full border-zinc-400" />
                </div>

                <div className="min-w-0 flex-1">
                  <p className="text-sm font-bold text-zinc-900 truncate leading-tight">
                    {title}
                  </p>
                  <p className="text-xs text-zinc-600 truncate leading-tight mt-0.5 tabular-nums">
                    {isLoadingAudio
                      ? `Đang tải${audioLoadProgress > 0 ? ` ${audioLoadProgress}%` : '...'}`
                      : artist}
                  </p>
                </div>
              </button>

              <div className="flex items-center shrink-0">
                <button
                  type="button"
                  onClick={onPrev}
                  disabled={!hasTrack}
                  aria-label="Bài trước"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-800 active:bg-zinc-100 active:scale-90 transition touch-manipulation disabled:opacity-35 cursor-pointer"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon points="19 20 9 12 19 4 19 20" />
                    <line x1="5" y1="19" x2="5" y2="5" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  disabled={!hasTrack || isLoadingAudio}
                  aria-label={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full bg-zinc-900 text-white shadow-sm active:scale-90 transition touch-manipulation disabled:opacity-40 cursor-pointer"
                >
                  {isPlaying ? (
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="6" y="4" width="4" height="16" />
                      <rect x="14" y="4" width="4" height="16" />
                    </svg>
                  ) : (
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="translate-x-0.5"
                    >
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  )}
                </button>

                <button
                  type="button"
                  onClick={onNext}
                  disabled={!hasTrack}
                  aria-label="Bài tiếp theo"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-800 active:bg-zinc-100 active:scale-90 transition touch-manipulation disabled:opacity-35 cursor-pointer"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polygon points="5 4 15 12 5 20 5 4" />
                    <line x1="19" y1="5" x2="19" y2="19" />
                  </svg>
                </button>

                <button
                  type="button"
                  onClick={() => setIsTouchExpanded(true)}
                  aria-label="Mở trình phát đầy đủ"
                  className="min-w-[38px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-500 active:bg-zinc-100 active:scale-90 transition touch-manipulation cursor-pointer"
                >
                  <ChevronUp className="w-5 h-5" />
                </button>

                {onDismiss && (
                  <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Ẩn trình phát thu nhỏ (nhạc vẫn phát)"
                    className="min-w-[38px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-400 active:bg-zinc-100 active:text-zinc-700 transition touch-manipulation cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="h-[3px] w-full bg-indigo-100">
              <div
                className="h-full bg-indigo-600 transition-[width] duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        ) : (
          <div className="w-full max-w-md bg-white/98 backdrop-blur-md border border-zinc-200/90 rounded-2xl shadow-xl shadow-zinc-900/20 text-zinc-900 p-3.5 select-none">
            <div className="flex items-center gap-3">
              <div className="relative shrink-0">
                <div
                  className="animate-[spin_3s_linear_infinite]"
                  style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
                >
                  <VinylDisc
                    size={72}
                    coverSrc={activeCover}
                    onImageError={() => setCoverBroken(true)}
                    className="border-4 rounded-full overflow-hidden shadow-md border-zinc-400"
                  />
                </div>
                <div className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-5 h-5 bg-white border-4 rounded-full shadow-sm border-zinc-400" />
              </div>

              <div className="flex-1 min-w-0">
                <p className="text-base font-bold text-zinc-900 truncate" title={title}>
                  {title}
                </p>
                <p className="text-xs text-zinc-600 truncate mt-0.5" title={artist}>
                  {artist}
                </p>
                {isLoadingAudio && (
                  <p className="text-xs font-medium text-indigo-600 mt-1 tabular-nums">
                    Đang tải nhạc{audioLoadProgress > 0 ? ` (${audioLoadProgress}%)` : '...'}
                  </p>
                )}
              </div>

              <div className="flex items-center shrink-0 self-start -mr-1 -mt-1">
                <button
                  type="button"
                  onClick={() => setIsTouchExpanded(false)}
                  aria-label="Thu gọn trình phát"
                  className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-500 active:bg-zinc-100 active:scale-90 transition touch-manipulation cursor-pointer"
                >
                  <ChevronDown className="w-5 h-5" />
                </button>
                {onDismiss && (
                  <button
                    type="button"
                    onClick={onDismiss}
                    aria-label="Ẩn trình phát thu nhỏ (nhạc vẫn phát)"
                    className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-xl text-zinc-400 active:bg-zinc-100 active:text-zinc-700 transition touch-manipulation cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-2.5 px-3 py-1 bg-indigo-50/90 rounded-xl">
              <span className="text-xs font-medium text-zinc-600 tabular-nums shrink-0 min-w-[2.25rem]">
                {formatCompactTime(currentTime)}
              </span>
              <TouchSeekBar
                currentTime={currentTime}
                duration={safeDuration}
                disabled={!hasTrack}
                onSeek={onSeek}
              />
              <span className="text-xs font-medium text-zinc-600 tabular-nums shrink-0 min-w-[2.25rem] text-right">
                {formatCompactTime(safeDuration)}
              </span>
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-1">
              <button
                type="button"
                onClick={onToggleShuffle}
                aria-pressed={isShuffle}
                aria-label={isShuffle ? 'Đang phát ngẫu nhiên' : 'Đang phát lặp lại'}
                className={`min-w-[44px] min-h-[48px] flex-1 flex items-center justify-center rounded-xl active:scale-90 transition touch-manipulation cursor-pointer ${
                  isShuffle
                    ? 'text-indigo-600 bg-indigo-50'
                    : 'text-zinc-600 active:bg-zinc-100'
                }`}
              >
                {isShuffle ? (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="16 3 21 3 21 8" />
                    <line x1="4" y1="20" x2="21" y2="3" />
                    <polyline points="21 16 21 21 16 21" />
                    <line x1="15" y1="15" x2="21" y2="21" />
                    <line x1="4" y1="4" x2="9" y2="9" />
                  </svg>
                ) : (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <polyline points="17 1 21 5 17 9" />
                    <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                    <polyline points="7 23 3 19 7 15" />
                    <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                onClick={onPrev}
                disabled={!hasTrack}
                aria-label="Bài trước"
                className="min-w-[44px] min-h-[48px] flex-1 flex items-center justify-center rounded-xl text-zinc-900 active:bg-zinc-100 active:scale-90 transition touch-manipulation disabled:opacity-35 cursor-pointer"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="19 20 9 12 19 4 19 20" />
                  <line x1="5" y1="19" x2="5" y2="5" />
                </svg>
              </button>

              <button
                type="button"
                onClick={onTogglePlay}
                disabled={!hasTrack || isLoadingAudio}
                aria-label={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
                className="w-12 h-12 shrink-0 flex items-center justify-center rounded-full bg-zinc-900 text-white shadow-md active:scale-90 transition touch-manipulation disabled:opacity-40 cursor-pointer"
              >
                {isPlaying ? (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="6" y="4" width="4" height="16" />
                    <rect x="14" y="4" width="4" height="16" />
                  </svg>
                ) : (
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="translate-x-0.5"
                  >
                    <polygon points="5 3 19 12 5 21 5 3" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                onClick={onNext}
                disabled={!hasTrack}
                aria-label="Bài tiếp theo"
                className="min-w-[44px] min-h-[48px] flex-1 flex items-center justify-center rounded-xl text-zinc-900 active:bg-zinc-100 active:scale-90 transition touch-manipulation disabled:opacity-35 cursor-pointer"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <polygon points="5 4 15 12 5 20 5 4" />
                  <line x1="19" y1="5" x2="19" y2="19" />
                </svg>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsTouchExpanded(false);
                  onFocusPlaylist?.();
                }}
                aria-label="Danh sách phát"
                className="min-w-[44px] min-h-[48px] flex-1 flex items-center justify-center rounded-xl text-zinc-600 active:bg-zinc-100 active:scale-90 transition touch-manipulation cursor-pointer"
              >
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center">
      {/* From Uiverse.io by hoshikawamaki */}
      <div className="relative flex flex-col items-center group/he select-none text-zinc-900">
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Ẩn trình phát thu nhỏ (nhạc vẫn phát)"
            title="Ẩn trình phát thu nhỏ (nhạc vẫn phát)"
            className="absolute -top-2 -right-2 z-50 w-7 h-7 rounded-full bg-white border border-zinc-300 text-zinc-500 hover:text-zinc-900 shadow-sm flex items-center justify-center opacity-0 group-hover/he:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}

        <div className="relative z-0 h-16 -mb-2 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-200 group-hover/he:h-0">
          <div
            className="duration-500 animate-[spin_3s_linear_infinite] transition-[color,background-color,border-color,box-shadow,transform,opacity,filter]"
            style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
          >
            <VinylDisc
              size={128}
              coverSrc={activeCover}
              onImageError={() => setCoverBroken(true)}
              className="border-4 rounded-full overflow-hidden shadow-md border-zinc-400 border-spacing-5"
            />
          </div>
          <div className="absolute z-10 w-8 h-8 bg-white border-4 rounded-full shadow-sm border-zinc-400 top-12 left-12" />
        </div>

        <div className="z-30 flex flex-col w-40 h-20 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-300 bg-white shadow-md group-hover/he:h-40 group-hover/he:w-72 rounded-2xl shadow-zinc-400">
          <div className="flex flex-row w-full h-0 group-hover/he:h-20">
            <div
              className="relative flex items-center justify-center w-24 h-24 shrink-0 group-hover/he:-top-6 group-hover/he:-left-4 opacity-0 group-hover/he:animate-[spin_3s_linear_infinite] group-hover/he:opacity-100 transition-[color,background-color,border-color,box-shadow,transform,opacity,filter] duration-100"
              style={{ animationPlayState: isPlaying ? 'running' : 'paused' }}
            >
              <VinylDisc
                size={96}
                coverSrc={activeCover}
                onImageError={() => setCoverBroken(true)}
                className="duration-500 border-4 rounded-full overflow-hidden shadow-md border-zinc-400 border-spacing-5"
              />
              <div className="absolute z-10 w-6 h-6 bg-white border-4 rounded-full shadow-sm border-zinc-400 top-9 left-9" />
            </div>

            <div className="flex flex-col justify-center w-full min-w-0 pl-3 pr-3 -ml-24 overflow-hidden group-hover/he:-ml-3 text-nowrap">
              <p className="text-xl font-bold text-zinc-900 truncate" title={title}>
                {title}
              </p>
              <p className="text-zinc-600 text-sm truncate" title={artist}>
                {artist}
              </p>
            </div>
          </div>

          <div className="flex flex-row mx-3 mt-3 bg-indigo-100 rounded-md min-h-4 group-hover/he:mt-0 items-center">
            <span className="hidden pl-3 text-sm text-zinc-600 group-hover/he:inline-block tabular-nums shrink-0">
              {formatCompactTime(currentTime)}
            </span>
            <input
              type="range"
              aria-label="Thanh tua thời gian bài nhạc"
              min={0}
              max={sliderMax}
              step={0.5}
              disabled={!hasTrack}
              value={sliderVal}
              onChange={(e) => onSeek(Number(e.target.value))}
              className="w-24 group-hover/he:w-full flex-grow h-3 mx-2 my-auto bg-transparent rounded-full appearance-none cursor-pointer [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-gray-300 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-zinc-400 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:shadow-md disabled:opacity-50"
            />
            <span className="hidden pr-3 text-sm text-zinc-600 group-hover/he:inline-block tabular-nums shrink-0">
              {formatCompactTime(safeDuration)}
            </span>
          </div>

          <div className="flex flex-row items-center justify-center flex-grow mx-3 space-x-5">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-pressed={isShuffle}
              aria-label={isShuffle ? 'Đang phát ngẫu nhiên' : 'Đang phát lặp lại'}
              title={isShuffle ? 'Đang phát ngẫu nhiên' : 'Đang phát lặp lại'}
              className="flex items-center justify-center w-0 h-full cursor-pointer group-hover/he:w-12 overflow-hidden"
            >
              {isShuffle ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#4f46e5"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="feather feather-shuffle"
                >
                  <polyline points="16 3 21 3 21 8" />
                  <line x1="4" y1="20" x2="21" y2="3" />
                  <polyline points="21 16 21 21 16 21" />
                  <line x1="15" y1="15" x2="21" y2="21" />
                  <line x1="4" y1="4" x2="9" y2="9" />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="#777"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="feather feather-repeat"
                >
                  <polyline points="17 1 21 5 17 9" />
                  <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                  <polyline points="7 23 3 19 7 15" />
                  <path d="M21 13v2a4 4 0 0 1-4 4H3" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={onPrev}
              disabled={!hasTrack}
              aria-label="Bài trước"
              title="Bài trước"
              className="flex items-center justify-center w-12 h-full cursor-pointer text-zinc-900 disabled:opacity-40"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="feather feather-skip-back"
              >
                <polygon points="19 20 9 12 19 4 19 20" />
                <line x1="5" y1="19" x2="5" y2="5" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              disabled={!hasTrack || isLoadingAudio}
              aria-label={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
              title={isPlaying ? 'Tạm dừng' : 'Phát nhạc'}
              className="flex items-center justify-center w-12 h-full cursor-pointer text-zinc-900 disabled:opacity-40"
            >
              {isPlaying ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="feather feather-pause"
                >
                  <rect x="6" y="4" width="4" height="16" />
                  <rect x="14" y="4" width="4" height="16" />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="24"
                  height="24"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="feather feather-play"
                >
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              disabled={!hasTrack}
              aria-label="Bài tiếp theo"
              title="Bài tiếp theo"
              className="flex items-center justify-center w-12 h-full cursor-pointer text-zinc-900 disabled:opacity-40"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="24"
                height="24"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="feather feather-skip-forward"
              >
                <polygon points="5 4 15 12 5 20 5 4" />
                <line x1="19" y1="5" x2="19" y2="19" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onFocusPlaylist}
              aria-label="Danh sách phát"
              title="Danh sách phát"
              className="flex items-center justify-center w-0 h-full cursor-pointer group-hover/he:w-12 overflow-hidden"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#777"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="feather feather-list"
              >
                <line x1="8" y1="6" x2="21" y2="6" />
                <line x1="8" y1="12" x2="21" y2="12" />
                <line x1="8" y1="18" x2="21" y2="18" />
                <line x1="3" y1="6" x2="3.01" y2="6" />
                <line x1="3" y1="12" x2="3.01" y2="12" />
                <line x1="3" y1="18" x2="3.01" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {isLoadingAudio && (
        <p className="mt-4 text-xs font-medium text-theme-accent tabular-nums">
          Đang tải nhạc từ đám mây{audioLoadProgress > 0 ? ` (${audioLoadProgress}%)` : '...'}
        </p>
      )}
    </div>
  );
}
