import { ALL_SERVICES, SERVICE_DEMO_VIDEOS } from '@/features/services'
import type { ShowcaseItem } from '../types/home.types'

/**
 * One slide per entry in SERVICE_DEMO_VIDEOS, in its order: a demo added there
 * joins the homepage showcase with no change here.
 */
export const OUR_WORK_ITEMS: readonly ShowcaseItem[] = Object.entries(SERVICE_DEMO_VIDEOS).map(
  ([slug, video]) => ({
    slug,
    name: ALL_SERVICES.find((service) => service.id === slug)?.title ?? video.title,
    video,
  }),
)
