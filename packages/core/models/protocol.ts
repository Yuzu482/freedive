export type ModelErrorCode = 'configuration' | 'transport' | 'http' | 'timeout' | 'cancelled' | 'invalid-stream' | 'limit'

/** Never attach a response body, prompt, headers, URL or a transport exception. */
export class ModelError extends Error {
  readonly code: ModelErrorCode
  readonly status?: number

  constructor(code: ModelErrorCode, status?: number) {
    super('model-' + code)
    this.name = 'ModelError'
    this.code = code
    if (status !== undefined) this.status = status
  }
}

export function invalid() { return new ModelError('invalid-stream') }
export function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One instance per request. A text delta never certifies the end of a reply. */
export interface Protocol {
  body: Record<string, unknown>
  accept(data: unknown, event?: string): string | undefined
  finish(): void
}
