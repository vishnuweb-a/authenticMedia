import type { Service } from '@/types'

/** What a catalogue card needs in order to render and add itself to the cart. */
export interface ServiceCardProps {
  service: Service
}

/** A demo video for one service, keyed by the service slug in SERVICE_DEMO_VIDEOS. */
export interface ServiceDemoVideo {
  /** Public URL of a silent H.264 MP4 under public/videos/. */
  src: string
  poster?: string
  title: string
  description: string
  /** Pixel size of the encode; reserves the exact aspect ratio before metadata loads. */
  width: number
  height: number
}

/** Eyebrow + split heading + sub-copy for a Services section. */
export interface ServicesSectionContent {
  eyebrow: string
  /** Heading text preceding the gradient accent. */
  title: string
  /** Gradient-filled accent fragment, rendered inside the same heading. */
  titleAccent: string
  description: string
}

export interface ServicesContent {
  /** The page hero — carries the single <h1>. */
  hero: ServicesSectionContent
  coreOfferings: ServicesSectionContent
  microServices: ServicesSectionContent
}
