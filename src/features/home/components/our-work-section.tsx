import { Section, SectionHeading } from '@/components/layout'
import { GradientText } from '@/components/ui'
import { HOME_CONTENT } from '../data/home.data'
import { OUR_WORK_ITEMS } from '../data/our-work.data'
import { OurWorkShowcase } from './our-work-showcase'

/** "Our Work" — the service demo videos as one continuous, silent showcase. */
export function OurWorkSection() {
  const { ourWork } = HOME_CONTENT
  if (OUR_WORK_ITEMS.length === 0) return null

  return (
    <Section>
      <SectionHeading
        eyebrow={ourWork.eyebrow}
        title={
          <>
            {ourWork.title} <GradientText>{ourWork.titleAccent}</GradientText>
          </>
        }
        description={ourWork.description}
      />
      <OurWorkShowcase items={OUR_WORK_ITEMS} />
      <p className="mt-10 text-center text-sm text-text-subtle">{ourWork.disclaimer}</p>
    </Section>
  )
}
