import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'

import { Section } from '@/components/layout'
import { useDocumentMeta } from '@/features/legal'
import {
  CatalogueError,
  DemoVideoPlayer,
  getServiceDemoVideo,
  useService,
  type ServiceDemoVideo,
} from '@/features/services'
import { serviceDemoPath, servicePath } from '@/routes/paths'
import type { Service } from '@/types'
import { NotFoundPage } from './not-found-page'

/** /services/:slug/demo — only slugs with an entry in SERVICE_DEMO_VIDEOS resolve. */
export function ServiceDemoPage() {
  const { slug = '' } = useParams()
  const video = getServiceDemoVideo(slug)
  const { service, isLoading, error } = useService(slug)

  if (!video) return <NotFoundPage />
  if (isLoading) {
    return (
      <Section>
        <p role="status" className="sr-only">
          Loading demo video
        </p>
        <div aria-hidden="true" className="mx-auto h-[520px] max-w-xl animate-pulse rounded-card bg-surface-subtle" />
      </Section>
    )
  }
  if (error) {
    return (
      <Section>
        <h1 className="sr-only">Demo video unavailable</h1>
        <CatalogueError message={error} />
      </Section>
    )
  }
  if (!service) return <NotFoundPage />

  return <ServiceDemo service={service} video={video} />
}

function ServiceDemo({ service, video }: { service: Service; video: ServiceDemoVideo }) {
  useDocumentMeta(
    `${service.title} Demo Video — Authentic Media`,
    `${video.title}. ${video.description}`.slice(0, 160),
    serviceDemoPath(service.id),
  )

  return (
    <Section className="animate-[fade-in_450ms_ease-out]">
      <Link
        to={servicePath(service.id)}
        className="inline-flex items-center gap-1.5 rounded-md text-[15px] font-semibold text-primary-mid hover:text-primary-end"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to Service
      </Link>

      <header className="mx-auto mt-8 max-w-2xl text-center">
        <p className="text-[17px] font-medium text-primary-mid">{service.title}</p>
        <h1 className="mt-2 text-[34px] lg:text-5xl">Demo Video</h1>
        <p className="mt-4 text-[16px] leading-[1.75] text-text-muted">{video.description}</p>
      </header>

      <div className="mt-10">
        <DemoVideoPlayer video={video} />
      </div>

      <p className="mx-auto mt-6 max-w-2xl text-center text-[14px] leading-relaxed text-text-muted">
        This video is illustrative and uses fictional examples. Actual deliverables depend on the
        scope agreed with you in writing.
      </p>

      <div className="mt-8 flex justify-center">
        <Link
          to={servicePath(service.id)}
          className="bg-gradient-primary shadow-glow-primary inline-flex h-[62px] items-center gap-2 rounded-pill px-8 font-bold text-on-primary hover:brightness-108"
        >
          Back to {service.title}
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </Section>
  )
}
