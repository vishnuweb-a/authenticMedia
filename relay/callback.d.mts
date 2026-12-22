import type { Server } from 'node:http'

export declare const CALLBACK_PATH: string
export declare function verifyJwt(token: string, key: string, now?: number): Record<string, unknown> | null
export declare function createCallbackServer(options: {
  accessToken: string
  cronSecret: string
  appUrl: string
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
}): Server
