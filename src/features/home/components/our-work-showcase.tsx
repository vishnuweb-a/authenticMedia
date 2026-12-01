import { ArrowRight, ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type TouchEvent } from 'react'
import { Link } from 'react-router-dom'

import { cn } from '@/lib/cn'
import { servicePath } from '@/routes/paths'
import type { ShowcaseItem } from '../types/home.types'

type PlaybackStatus = 'idle' | 'playing' | 'blocked' | 'error'

/** Horizontal travel that counts as a swipe rather than a tap or a scroll. */
const SWIPE_PX = 50

const NAV_BUTTON =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-pill border border-border bg-surface text-text transition-[background-color,border-color,transform] duration-150 hover:border-border-strong hover:bg-primary-start/10 active:scale-95'

/**
 * A continuous, silent showcase of service demo videos: each plays once and
 * hands over to the next with a crossfade, wrapping after the last. Only the
 * active video plays; it pauses off screen, in a hidden tab, or on request.
 *
 * Nothing is fetched until the showcase is first scrolled into view, and then
 * only the active video and the one after it.
 */
export function OurWorkShowcase({ items }: { items: readonly ShowcaseItem[] }) {
  const rootRef = useRef<HTMLDivElement>(null)
  const videoRefs = useRef<(HTMLVideoElement | null)[]>([])
  const touchStart = useRef<{ x: number; y: number } | null>(null)

  const [active, setActive] = useState(0)
  const [inView, setInView] = useState(false)
  const [entered, setEntered] = useState(false)
  const [tabVisible, setTabVisible] = useState(() => document.visibilityState === 'visible')
  // Reduced motion: wait for a press of Play rather than starting moving content unasked.
  const [userPaused, setUserPaused] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  )
  const [status, setStatus] = useState<PlaybackStatus>('idle')
  const [progress, setProgress] = useState(0)
  // Videos already shown keep their src, so the outgoing one fades out on its
  // last frame instead of blanking, and a second loop is served from cache.
  // shortcut: every visited video stays buffered; window this set if the catalogue grows past a handful of demos.
  const [visited, setVisited] = useState<ReadonlySet<number>>(() => new Set())

  const count = items.length
  const next = (active + 1) % count
  const shouldPlay = inView && tabVisible && !userPaused
  const isPlaying = status === 'playing'
  const canLoad = (i: number) => entered && (i === active || i === next || visited.has(i))

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        const isIntersecting = entry?.isIntersecting ?? false
        setInView(isIntersecting)
        if (isIntersecting) setEntered(true)
      },
      { threshold: 0.35 },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const onChange = () => setTabVisible(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])

  const play = (i: number) => {
    const el = videoRefs.current[i]
    if (!el) return
    el.muted = true
    el.play().catch((err: unknown) => {
      if (!(err instanceof DOMException)) return
      // NotAllowed: autoplay refused, offer a manual play button. NotSupported:
      // the file failed to load. AbortError just means we switched away.
      if (err.name === 'NotAllowedError') setStatus('blocked')
      else if (err.name === 'NotSupportedError') setStatus('error')
    })
  }

  useEffect(() => {
    videoRefs.current.forEach((el, i) => {
      if (i === active && shouldPlay) play(i)
      else el?.pause()
    })
  }, [active, shouldPlay, entered])

  const goTo = (i: number) => {
    const el = videoRefs.current[i]
    if (el) el.currentTime = 0
    setProgress(0)
    setStatus('idle')
    // A single-video showcase "advances" to itself, which changes no state.
    if (i === active) {
      if (shouldPlay) play(i)
    } else {
      if (entered) setVisited((s) => (s.has(active) ? s : new Set(s).add(active)))
      setActive(i)
    }
  }

  const goBy = (delta: number) => goTo((active + delta + count) % count)

  const togglePlay = () => {
    if (isPlaying) {
      setUserPaused(true)
    } else {
      setUserPaused(false)
      // Called inside the click so a strict autoplay policy sees the gesture.
      play(active)
    }
  }

  const retry = () => {
    setStatus('idle')
    videoRefs.current[active]?.load()
    play(active)
  }

  const onTouchStart = (e: TouchEvent) => {
    const t = e.touches[0]
    touchStart.current = t ? { x: t.clientX, y: t.clientY } : null
  }

  const onTouchEnd = (e: TouchEvent) => {
    const start = touchStart.current
    const t = e.changedTouches[0]
    touchStart.current = null
    if (!start || !t) return
    const dx = t.clientX - start.x
    if (Math.abs(dx) >= SWIPE_PX && Math.abs(dx) > Math.abs(t.clientY - start.y)) goBy(dx < 0 ? 1 : -1)
  }

  const item = items[active]
  if (!item) return null

  // shortcut: the frame takes the first video's shape (the demos are all ~6:7 portrait); size it per slide if a landscape demo is added.
  const frame = items[0]?.video ?? item.video
  const ratio = frame.width / frame.height
  const showPlayOverlay = entered && status !== 'error' && !isPlaying && (status === 'blocked' || userPaused)

  return (
    <div
      ref={rootRef}
      role="region"
      aria-roledescription="carousel"
      aria-label="Our work showcase"
      className={cn(
        'mt-14 grid items-center gap-8 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-14',
        'motion-safe:transition-[opacity,transform] motion-safe:duration-700 motion-safe:ease-out',
        !entered && 'motion-safe:translate-y-8 motion-safe:opacity-0',
      )}
    >
      <div className="mx-auto w-full" style={{ maxWidth: `min(100%, calc(70svh * ${ratio}))` }}>
        <div
          className="relative overflow-hidden rounded-card border border-border bg-surface-subtle shadow-[var(--glow-card-hover)]"
          style={{ aspectRatio: `${frame.width} / ${frame.height}` }}
          onTouchStart={onTouchStart}
          onTouchEnd={onTouchEnd}
        >
          {items.map((slide, i) => {
            const isActive = i === active
            return (
              <video
                key={slide.slug}
                ref={(el) => {
                  videoRefs.current[i] = el
                }}
                src={canLoad(i) ? slide.video.src : undefined}
                // The active poster shows before the first scroll and covers any gap before a frame decodes.
                poster={isActive || canLoad(i) ? slide.video.poster : undefined}
                preload={isActive || i === next ? 'auto' : 'none'}
                muted
                playsInline
                disablePictureInPicture
                aria-label={isActive ? `${slide.video.title} (silent demo video)` : undefined}
                aria-hidden={isActive ? undefined : true}
                className={cn(
                  'absolute inset-0 size-full object-contain transition-opacity duration-700 ease-in-out',
                  isActive ? 'opacity-100' : 'opacity-0',
                )}
                onPlaying={() => isActive && setStatus('playing')}
                onPause={() => isActive && setStatus((s) => (s === 'playing' ? 'idle' : s))}
                onEnded={() => isActive && goTo(next)}
                onError={() => isActive && setStatus('error')}
                onTimeUpdate={(e) => {
                  const { currentTime, duration } = e.currentTarget
                  if (isActive && duration > 0) setProgress(currentTime / duration)
                }}
                onVolumeChange={(e) => {
                  e.currentTarget.muted = true
                }}
              />
            )
          })}

          <span className="absolute top-3 left-3 rounded-pill bg-white/90 px-3 py-1 text-xs font-semibold text-text-violet shadow-sm backdrop-blur-sm">
            Service demo
          </span>

          {showPlayOverlay && (
            <button
              type="button"
              onClick={togglePlay}
              aria-label="Play showcase"
              className="bg-gradient-primary shadow-glow-primary absolute top-1/2 left-1/2 inline-flex size-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-pill text-on-primary transition-transform hover:scale-105"
            >
              <Play aria-hidden="true" className="ml-0.5 size-7 fill-current" />
            </button>
          )}

          {status === 'error' ? (
            <div
              role="alert"
              className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/80 p-6 text-center text-white"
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
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause showcase' : 'Play showcase'}
              className="absolute bottom-3 left-3 inline-flex size-10 items-center justify-center rounded-pill bg-black/55 text-white backdrop-blur-sm transition-colors hover:bg-black/75"
            >
              {isPlaying ? (
                <Pause aria-hidden="true" className="size-4 fill-current" />
              ) : (
                <Play aria-hidden="true" className="size-4 fill-current" />
              )}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-col items-center text-center lg:items-start lg:text-left">
        {/* Announce changes the viewer makes, not every automatic advance. */}
        <div aria-live={isPlaying ? 'off' : 'polite'} className="w-full">
          <div key={item.slug} className="motion-safe:animate-[rise-in_450ms_ease-out]">
            <p className="text-xs font-semibold tracking-[0.16em] text-text-subtle uppercase sm:text-[13px]">
              Service demo {active + 1} of {count}
            </p>
            <h3 className="mt-3 text-[28px] sm:text-3xl lg:text-4xl">{item.name}</h3>
            <p className="mt-4 text-base text-text-muted sm:text-[17px]">{item.video.description}</p>
          </div>
        </div>

        <Link
          to={servicePath(item.slug)}
          aria-label={`View Service: ${item.name}`}
          className="bg-gradient-primary shadow-glow-primary mt-7 inline-flex h-12 items-center justify-center gap-2 rounded-pill px-7 text-[15px] font-bold text-on-primary transition-[filter,transform] duration-150 hover:brightness-108 active:scale-[0.98]"
        >
          View Service
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>

        <div className="mt-8 flex items-center gap-3">
          <button type="button" onClick={() => goBy(-1)} aria-label="Previous demo" className={NAV_BUTTON}>
            <ChevronLeft aria-hidden="true" className="size-5" />
          </button>

          <div role="group" aria-label="Choose a demo" className="flex items-center">
            {items.map((slide, i) => {
              const isActive = i === active
              return (
                <button
                  key={slide.slug}
                  type="button"
                  onClick={() => goTo(i)}
                  aria-label={`Show ${slide.name} demo`}
                  aria-current={isActive || undefined}
                  className="group flex h-11 items-center px-1"
                >
                  <span
                    className={cn(
                      'block h-1.5 overflow-hidden rounded-pill bg-border transition-[width,background-color] duration-300',
                      isActive ? 'w-12' : 'w-6 group-hover:bg-border-secondary',
                    )}
                  >
                    <span
                      className="bg-gradient-primary block h-full rounded-pill transition-[width] duration-300 ease-linear"
                      style={{ width: isActive ? `${progress * 100}%` : '0%' }}
                    />
                  </span>
                </button>
              )
            })}
          </div>

          <button type="button" onClick={() => goBy(1)} aria-label="Next demo" className={NAV_BUTTON}>
            <ChevronRight aria-hidden="true" className="size-5" />
          </button>
        </div>
      </div>
    </div>
  )
}
