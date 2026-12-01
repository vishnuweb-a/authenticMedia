import { describe, expect, it } from 'vitest'

import { SERVICE_DEMO_VIDEOS } from '@/features/services'
import { OUR_WORK_ITEMS } from './our-work.data'

describe('OUR_WORK_ITEMS', () => {
  it('has one slide per demo video, in catalogue order, named after its service', () => {
    expect(OUR_WORK_ITEMS.map((item) => item.slug)).toEqual(Object.keys(SERVICE_DEMO_VIDEOS))
    expect(OUR_WORK_ITEMS.map((item) => item.name)).toEqual([
      'Branding & Content',
      'Cyber & Security Basics',
      'Fintech Partner',
    ])
    for (const item of OUR_WORK_ITEMS) expect(item.video).toBe(SERVICE_DEMO_VIDEOS[item.slug])
  })
})
