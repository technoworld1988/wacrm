import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateOpenAi, reasoningEffortFor } from './openai'

describe('reasoningEffortFor', () => {
  it('uses low thinking for GPT-6 models', () => {
    for (const m of ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'GPT-6-luna']) {
      expect(reasoningEffortFor(m)).toBe('low')
    }
  })
  it('turns thinking off for GPT-5.1+', () => {
    for (const m of ['gpt-5.4-mini', 'gpt-5.1', 'gpt-5.6-luna']) {
      expect(reasoningEffortFor(m)).toBe('none')
    }
  })
  it('sends nothing for models that reject it', () => {
    for (const m of ['gpt-5', 'gpt-5-mini', 'o4-mini', 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-60x']) {
      expect(reasoningEffortFor(m)).toBeNull()
    }
  })
})

describe('generateOpenAi request body', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function bodyFor(model: string) {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Hello!' } }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = await generateOpenAi({
      apiKey: 'k',
      model,
      systemPrompt: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      timeoutMs: 1000,
    } as Parameters<typeof generateOpenAi>[0])
    expect(r.text).toBe('Hello!')
    return JSON.parse(fetchMock.mock.calls[0][1].body as string)
  }

  it('asks GPT-6 Luna for low thinking', async () => {
    const body = await bodyFor('gpt-6-luna')
    expect(body.reasoning_effort).toBe('low')
    expect(body.model).toBe('gpt-6-luna')
  })

  it('leaves older models untouched', async () => {
    const body = await bodyFor('gpt-4o-mini')
    expect(body).not.toHaveProperty('reasoning_effort')
  })
})
