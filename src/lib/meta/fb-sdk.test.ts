import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardedFbLogin, type FbLoginResponse, type FbSdk } from './fb-sdk'

// Minimal window/document stand-ins: the test environment is node.
type Listener = () => void
let listeners: Record<string, Listener[]>
let hasFocus: boolean

function fire(ev: 'blur' | 'focus') {
  for (const l of listeners[ev] ?? []) l()
}

beforeEach(() => {
  vi.useFakeTimers()
  listeners = {}
  hasFocus = true
  vi.stubGlobal('window', {
    addEventListener: (ev: string, l: Listener) => {
      ;(listeners[ev] ??= []).push(l)
    },
    removeEventListener: (ev: string, l: Listener) => {
      listeners[ev] = (listeners[ev] ?? []).filter((x) => x !== l)
    },
  })
  vi.stubGlobal('document', { hasFocus: () => hasFocus })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function fakeFb() {
  let cb: ((r: FbLoginResponse) => void) | null = null
  const FB: FbSdk = {
    init: () => undefined,
    login: (c) => {
      cb = c
    },
  }
  return { FB, answer: (r: FbLoginResponse) => cb?.(r) }
}

describe('guardedFbLogin', () => {
  it('reports a blocked pop-up when the page never loses focus', () => {
    const { FB } = fakeFb()
    const onResponse = vi.fn()
    const onGiveUp = vi.fn()
    guardedFbLogin(FB, {}, onResponse, onGiveUp)
    vi.advanceTimersByTime(2600)
    expect(onGiveUp).toHaveBeenCalledWith('blocked')
    expect(onResponse).not.toHaveBeenCalled()
  })

  it('passes the Facebook answer through and does not give up afterwards', () => {
    const { FB, answer } = fakeFb()
    const onResponse = vi.fn()
    const onGiveUp = vi.fn()
    guardedFbLogin(FB, {}, onResponse, onGiveUp)
    fire('blur')
    answer({ authResponse: { accessToken: 'x' } })
    vi.advanceTimersByTime(10_000)
    fire('focus')
    vi.advanceTimersByTime(10_000)
    expect(onResponse).toHaveBeenCalledTimes(1)
    expect(onGiveUp).not.toHaveBeenCalled()
  })

  it('reports abandoned when the pop-up is closed without an answer', () => {
    const { FB } = fakeFb()
    const onGiveUp = vi.fn()
    guardedFbLogin(FB, {}, vi.fn(), onGiveUp)
    fire('blur')
    hasFocus = false
    vi.advanceTimersByTime(5000) // pop-up open: not "blocked"
    expect(onGiveUp).not.toHaveBeenCalled()
    hasFocus = true
    fire('focus')
    vi.advanceTimersByTime(2100)
    expect(onGiveUp).toHaveBeenCalledWith('abandoned')
  })

  it('a late Facebook answer after returning focus still wins', () => {
    const { FB, answer } = fakeFb()
    const onResponse = vi.fn()
    const onGiveUp = vi.fn()
    guardedFbLogin(FB, {}, onResponse, onGiveUp, { abandonedAfterMs: 8000 })
    fire('blur')
    fire('focus')
    vi.advanceTimersByTime(3000)
    answer({ authResponse: { code: 'c' } })
    vi.advanceTimersByTime(10_000)
    expect(onResponse).toHaveBeenCalledTimes(1)
    expect(onGiveUp).not.toHaveBeenCalled()
  })

  it('cancel stops both outcomes', () => {
    const { FB, answer } = fakeFb()
    const onResponse = vi.fn()
    const onGiveUp = vi.fn()
    const cancel = guardedFbLogin(FB, {}, onResponse, onGiveUp)
    cancel()
    vi.advanceTimersByTime(5000)
    answer({})
    expect(onResponse).not.toHaveBeenCalled()
    expect(onGiveUp).not.toHaveBeenCalled()
  })
})
