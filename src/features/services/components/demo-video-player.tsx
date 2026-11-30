import { Maximize, Minimize, Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/cn'
import type { ServiceDemoVideo } from '../types/services.types'

type PlaybackStatus = 'loading' | 'playing' | 'paused' | 'blocked' | 'error'

/** iPhone Safari cannot fullscreen an element, only a <video> through this API. */
type IosVideoElement = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

const CONTROL =
  'inline-flex size-10 items-center justify-center rounded-pill bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75'

/**
 * Silent, looping demo player. There are deliberately no native controls, so
 * there is no volume control to unmute — and the encodes carry no audio track
 * at all, so even the iOS native fullscreen player has nothing to play.
 */
export function DemoVideoPlayer({ video }: { video: ServiceDemoVideo }) {
  const frameRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState<PlaybackStatus>('loading')
  const [isFullscreen, setIsFullscreen] = useState(false)

  const play = () => {
    const el = videoRef.current
    if (!el) return
    el.muted = true
    el.play().catch((err: unknown) => {
      // Autoplay policy refusal → offer a manual play button. Load failures
      // reach onError instead; AbortError just means we navigated away.
      if (err instanceof DOMException && err.name === 'NotAllowedError') setStatus('blocked')
    })
  }

  useEffect(() => {
    const el = videoRef.current
    play()
    // Leaving the page stops playback.
    return () => el?.pause()
  }, [video.src])

  useEffect(() => {
    const onChange = () => setIsFullscreen(document.fullscreenElement === frameRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const togglePlay = () => {
    if (videoRef.current?.paused) play()
    else videoRef.current?.pause()
  }

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen()
    } else if (document.fullscreenEnabled && frameRef.current) {
      void frameRef.current.requestFullscreen().catch(() => undefined)
    } else {
      ;(videoRef.current as IosVideoElement | null)?.webkitEnterFullscreen?.()
    }
  }

  const retry = () => {
    setStatus('loading')
    videoRef.current?.load()
    play()
  }

  const isPlaying = status === 'playing'
  const ratio = video.width / video.height

  return (
    <div
      ref={frameRef}
      className={cn(
        'relative mx-auto overflow-hidden bg-black',
        isFullscreen ? 'flex h-full w-full items-center justify-center' : 'rounded-card border border-border',
      )}
      // Fit portrait encodes within the viewport height instead of the full width.
      style={isFullscreen ? undefined : { maxWidth: `min(100%, calc(72svh * ${ratio}))` }}
    >
      <video
        ref={videoRef}
        src={video.src}
        poster={video.poster}
        aria-label={video.title}
        autoPlay
        muted
        playsInline
        loop
        preload="metadata"
        disablePictureInPicture
        className={cn('block', isFullscreen ? 'h-full w-full object-contain' : 'h-auto w-full')}
        style={isFullscreen ? undefined : { aspectRatio: `${video.width} / ${video.height}` }}
        onPlaying={() => setStatus('playing')}
        onPause={() => setStatus((s) => (s === 'error' ? s : 'paused'))}
        onError={() => setStatus('error')}
        onVolumeChange={(e) => {
          e.currentTarget.muted = true
        }}
      />

      {(status === 'blocked' || status === 'paused') && (
        <button
          type="button"
          onClick={play}
          aria-label="Play demo video"
          className="bg-gradient-primary shadow-glow-primary absolute top-1/2 left-1/2 inline-flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-pill text-on-primary transition-transform hover:scale-105"
        >
          <Play aria-hidden="true" className="ml-0.5 size-7 fill-current" />
        </button>
      )}

      {status === 'error' ? (
        <div
          role="alert"
          className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/85 p-6 text-center text-white"
        >
          <p className="max-w-xs text-[15px]">This demo video could not be loaded. Check your connection and try again.</p>
          <button
            type="button"
            onClick={retry}
            className="inline-flex h-10 items-center gap-2 rounded-pill bg-white px-5 text-sm font-semibold text-text hover:bg-white/90"
          >
            <RotateCcw aria-hidden="true" className="size-4" />
            Try again
          </button>
        </div>
      ) : (
        <div className="absolute inset-x-3 bottom-3 flex items-center justify-between">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pause demo video' : 'Play demo video'}
            className={CONTROL}
          >
            {isPlaying ? (
              <Pause aria-hidden="true" className="size-4 fill-current" />
            ) : (
              <Play aria-hidden="true" className="size-4 fill-current" />
            )}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit full screen' : 'Full screen'}
            className={CONTROL}
          >
            {isFullscreen ? (
              <Minimize aria-hidden="true" className="size-4" />
            ) : (
              <Maximize aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      )}
    </div>
  )
}
