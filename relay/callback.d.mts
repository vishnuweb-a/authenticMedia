import type { Server } from 'node:http'

export declare const CALLBACK_PATH: string
export declare const FORWARD_URL: string
export declare const STATUS_URL: string
export declare const UNSIGNED_SOURCE_IP: string
export declare function verifyJwt(token: string, key: string, now?: number): Record<string, unknown> | null
export declare function createCallbackServer(options: {
  accessToken: string
  cronSecret: string
  appUrl: string
  relayToken?: string
  forwardEnabled?: boolean
  forwardTimeoutMs?: number
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}): Server
