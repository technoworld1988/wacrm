import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateOpenAi, supportsNoReasoning } from './openai'

describe('supportsNoReasoning', () => {
  it('is true for GPT-5.1+ and GPT-6 models', () => {
    for (const m of ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-5.4-mini', 'gpt-5.1', 'GPT-6-luna']) {
      expect(supportsNoReasoning(m)).toBe(true)
    }
  })
  it('is false for models that reject "none"', () => {
    for (const m of ['gpt-5', 'gpt-5-mini', 'o4-mini', 'gpt-4o-mini', 'gpt-4.1-mini', 'gpt-60x']) {
      expect(supportsNoReasoning(m)).toBe(false)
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

  it('turns thinking off for GPT-6 Luna', async () => {
    const body = await bodyFor('gpt-6-luna')
    expect(body.reasoning_effort).toBe('none')
    expect(body.model).toBe('gpt-6-luna')
  })

  it('leaves older models untouched', async () => {
    const body = await bodyFor('gpt-4o-mini')
    expect(body).not.toHaveProperty('reasoning_effort')
  })
})
