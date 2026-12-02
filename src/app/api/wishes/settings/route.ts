import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { parseWishSettingsInput } from '@/lib/wishes/input'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// Birthday / anniversary wish templates + send time for the account (admin+).
export async function PUT(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const parsed = parseWishSettingsInput(await request.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: t(`wishes.${parsed.error}`) }, { status: 400 })
  const { error } = await supabaseAdmin()
    .from('wish_settings')
    .upsert({ ...parsed.value, account_id: ctx.accountId, updated_at: new Date().toISOString() })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}
