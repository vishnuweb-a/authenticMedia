import type { ServiceDemoVideo } from '../types/services.types'

/**
 * Service slug → demo video. Adding a service's demo is one entry here plus its
 * files in public/videos/; the detail-page button and /services/:slug/demo
 * appear for that slug automatically.
 *
 * The files are re-encoded from the supplied recordings in videos/ with the
 * audio track removed, so playback is silent whatever the browser does.
 */
export const SERVICE_DEMO_VIDEOS: Readonly<Record<string, ServiceDemoVideo>> = {
  'branding-content': {
    src: '/videos/branding-content.mp4',
    poster: '/videos/branding-content-poster.jpg',
    title: 'Branding & Content sample report',
    description:
      'A walkthrough of an illustrative brand snapshot: the brand objective, audience, findings and recommendations we prepare for a fictional business.',
    width: 814,
    height: 952,
  },
  'cyber-security-basics': {
    src: '/videos/cyber-security-basics.mp4',
    poster: '/videos/cyber-security-basics-poster.jpg',
    title: 'Cyber & Security Basics sample report',
    description:
      'A walkthrough of an illustrative security baseline review: its scope, objectives, assessment boundaries and remediation guidance for a fictional organisation.',
    width: 818,
    height: 952,
  },
  'fintech-partner': {
    src: '/videos/fintech-partner.mp4',
    poster: '/videos/fintech-partner-poster.jpg',
    title: 'Fintech Partner sample brief',
    description:
      'A walkthrough of an illustrative fintech solution brief: business and technical goals, integration scope and compliance boundaries for a fictional online merchant.',
    width: 830,
    height: 956,
  },
}

export function getServiceDemoVideo(slug: string): ServiceDemoVideo | null {
  // hasOwn: a slug such as "constructor" must not resolve to a prototype member.
  return Object.hasOwn(SERVICE_DEMO_VIDEOS, slug) ? (SERVICE_DEMO_VIDEOS[slug] ?? null) : null
}
