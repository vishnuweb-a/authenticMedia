/**
 * Home feature.
 *
 * Reference: inspiration/home.png (truncated at the 16384px capture ceiling —
 * no footer captured; the global footer comes from AppShell).
 *
 * Composition: Hero → Our Core Services → Our Work (service demo video
 * showcase, fed by SERVICE_DEMO_VIDEOS) → Website & Digital Micro-Services.
 * The catalogue data and both card components are owned by features/services
 * and shared, so the Services page renders the same entries through the same
 * cards — Home shows a six-entry subset, Services the full list.
 */
export {
  CoreServicesSection,
  Hero,
  MicroServicesSection,
  OurWorkSection,
  OurWorkShowcase,
} from './components'
export { HOME_CONTENT } from './data/home.data'
export { OUR_WORK_ITEMS } from './data/our-work.data'
export type * from './types/home.types'
