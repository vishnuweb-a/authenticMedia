import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { ALL_SERVICES } from './catalogue.data'
import { getServiceDemoVideo, SERVICE_DEMO_VIDEOS } from './demo-videos.data'

const publicFile = (url: string) => fileURLToPath(new URL(`../../../../public${url}`, import.meta.url))

describe('SERVICE_DEMO_VIDEOS', () => {
  it('maps exactly the three supplied demos', () => {
    expect(Object.keys(SERVICE_DEMO_VIDEOS).sort()).toEqual([
      'branding-content',
      'cyber-security-basics',
      'fintech-partner',
    ])
  })

  it.each(Object.entries(SERVICE_DEMO_VIDEOS))('%s is a catalogue slug with files on disk', (slug, video) => {
    expect(ALL_SERVICES.some((s) => s.id === slug)).toBe(true)
    expect(existsSync(publicFile(video.src))).toBe(true)
    if (video.poster) expect(existsSync(publicFile(video.poster))).toBe(true)
  })

  it('returns null for services without a demo and for prototype keys', () => {
    expect(getServiceDemoVideo('website-security-audit')).toBeNull()
    expect(getServiceDemoVideo('constructor')).toBeNull()
    expect(getServiceDemoVideo('')).toBeNull()
  })
})
