import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({ encrypt: (s: string) => `enc:${s}` }))

import { connectPages, getPagesPublicConfig } from './pages'

function fakeDb(existing: { page_id: string; account_id: string }[]) {
  const upserts: Record<string, unknown>[] = []
  const db = {
    from: () => ({
      select: () => ({ in: async () => ({ data: existing }) }),
      upsert: async (row: Record<string, unknown>) => {
        upserts.push(row)
        return { error: null }
      },
    }),
  }
  return { db: db as never, upserts }
}

describe('getPagesPublicConfig', () => {
  it('stays hidden until the login config id is set', () => {
    expect(getPagesPublicConfig({ META_PLATFORM_APP_ID: '1', META_PLATFORM_APP_SECRET: 's' }).enabled).toBe(false)
    expect(
      getPagesPublicConfig({ META_PLATFORM_APP_ID: '1', META_PLATFORM_APP_SECRET: 's', META_PAGES_LOGIN_CONFIG_ID: 'c' }).enabled,
    ).toBe(true)
  })
})

describe('connectPages', () => {
  const deps = {
    exchangeCode: async () => 'user-token',
    verifyUserToken: async () => 'user-token',
    listPages: async () => [
      { id: 'p1', name: 'Techno World', access_token: 't1', instagram_business_account: { id: 'ig1', username: 'technoworld1988' } },
      { id: 'p2', name: 'Other', access_token: 't2' },
    ],
    subscribe: vi.fn(async () => undefined),
  }

  it('stores pages with encrypted tokens and subscribes them', async () => {
    const { db, upserts } = fakeDb([])
    const r = await connectPages(db, { accountId: 'a1', userId: 'u1', code: 'c' }, deps)
    expect(r.ok).toBe(true)
    expect(upserts).toHaveLength(2)
    expect(upserts[0]).toMatchObject({ page_id: 'p1', page_access_token: 'enc:t1', instagram_username: 'technoworld1988' })
    expect(deps.subscribe).toHaveBeenCalledWith('p1', 't1')
  })

  it('never takes over a Page connected to another account', async () => {
    const { db, upserts } = fakeDb([{ page_id: 'p2', account_id: 'other' }])
    const r = await connectPages(db, { accountId: 'a1', userId: 'u1', code: 'c' }, deps)
    expect(r.ok && r.skippedOtherAccount).toEqual(['Other'])
    expect(upserts.map((u) => u.page_id)).toEqual(['p1'])
  })

  it('reports when no Pages were shared', async () => {
    const { db } = fakeDb([])
    const r = await connectPages(db, { accountId: 'a1', userId: 'u1', code: 'c' }, { ...deps, listPages: async () => [] })
    expect(r).toEqual({ ok: false, error: 'no_pages' })
  })

  it('uses the verified JS SDK token when one is sent (no code exchange)', async () => {
    const { db } = fakeDb([])
    const verifyUserToken = vi.fn(async () => 'long-token')
    const exchangeCode = vi.fn(async () => 'x')
    const listPages = vi.fn(deps.listPages)
    const r = await connectPages(
      db,
      { accountId: 'a1', userId: 'u1', accessToken: 'short' },
      { ...deps, verifyUserToken, exchangeCode, listPages },
    )
    expect(r.ok).toBe(true)
    expect(verifyUserToken).toHaveBeenCalledWith('short')
    expect(exchangeCode).not.toHaveBeenCalled()
    expect(listPages).toHaveBeenCalledWith('long-token')
  })

  it('rejects a token that is not for this app', async () => {
    const { db, upserts } = fakeDb([])
    const r = await connectPages(
      db,
      { accountId: 'a1', userId: 'u1', accessToken: 'foreign' },
      { ...deps, verifyUserToken: async () => { throw new Error('token_not_for_this_app') } },
    )
    expect(r).toMatchObject({ ok: false, error: 'exchange_failed', detail: 'token_not_for_this_app' })
    expect(upserts).toHaveLength(0)
  })
})
