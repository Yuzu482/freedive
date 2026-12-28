export function nativeTransport(executable: string): {
  request(message: unknown, signal: AbortSignal): Promise<unknown>
  close(): Promise<void>
}
export const windowTransport: typeof nativeTransport
