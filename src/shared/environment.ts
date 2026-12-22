// Validate the host and client SDK types without starting a DSH session.
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-client-ui-settings'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'

// Compile-time SDK checks only. A profile may omit any of these services.
// The registry reports the provider; it does not expose native input methods.
type NextHostContracts = {
  computerUse: Pick<Context['computerUse'], 'providerName'>
  speechToText: Pick<Context['speechToText'], 'resolve' | 'transcribe'>
  tools: Pick<Context['tools'], 'register'>
  approval: Pick<Context['approval'], 'request'>
}
