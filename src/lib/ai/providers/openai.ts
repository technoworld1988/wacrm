import { AiError, type ProviderResult } from '../types'
import { MAX_OUTPUT_TOKENS } from '../defaults'
import {
  mergeConsecutive,
  normalizeUsage,
  providerHttpError,
  toNetworkError,
  type ProviderArgs,
} from './shared'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions'

/**
 * How much "thinking" to ask for. Thinking tokens are billed as output,
 * slow the reply and count against MAX_OUTPUT_TOKENS, so WhatsApp replies
 * use as little as works:
 *   - GPT-6 family → "low". Tested 1 Dec 2026 (Playground, WCRM's own
 *     auto-reply prompt): with "none", gpt-6-luna handed every booking
 *     request to a human; with "low" it took the booking naturally and
 *     still handed off complaints and unknown prices. Costs ~50 extra
 *     output tokens (≈ ₹0.002 per reply).
 *   - GPT-5.1+ → "none" (their default; gpt-5.4-mini answered well).
 *   - Anything else (o-series, original GPT-5, GPT-4.x) → not sent, as
 *     those models reject "none" or don't support the parameter.
 */
export function reasoningEffortFor(model: string): 'none' | 'low' | null {
  const m = model.trim().toLowerCase()
  if (/^gpt-6([.\-]|$)/.test(m)) return 'low'
  if (/^gpt-5\.[1-9]\d*([.\-]|$)/.test(m)) return 'none'
  return null
}

interface OpenAiResponse {
  choices?: { message?: { content?: string } }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
  }
}

/**
 * Call OpenAI's Chat Completions endpoint with the caller's own key.
 * Returns the raw assistant text + token usage (handoff parsing happens
 * in `generateReply`).
 */
export async function generateOpenAi(args: ProviderArgs): Promise<ProviderResult> {
  const { apiKey, model, systemPrompt, messages, timeoutMs } = args

  let res: Response
  try {
    res = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          ...mergeConsecutive(messages),
        ],
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        // Keep thinking minimal for short WhatsApp replies — see
        // reasoningEffortFor. GPT-6 Luna defaults to "medium" otherwise.
        ...(reasoningEffortFor(model) ? { reasoning_effort: reasoningEffortFor(model) } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (err) {
    throw toNetworkError(err)
  }

  if (!res.ok) {
    throw await providerHttpError('OpenAI', res)
  }

  const data = (await res.json().catch(() => null)) as OpenAiResponse | null
  const text = data?.choices?.[0]?.message?.content
  if (!text || typeof text !== 'string' || !text.trim()) {
    throw new AiError(t('ai.emptyResponse', { provider: 'OpenAI' }), {
      code: 'empty_response',
    })
  }
  const usage = normalizeUsage({
    prompt: data?.usage?.prompt_tokens,
    completion: data?.usage?.completion_tokens,
    total: data?.usage?.total_tokens,
  })
  return { text, usage }
}
