import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { canAddNumber, listAccountNumbers, numberLimit } from '@/lib/whatsapp/numbers'

// The account's WhatsApp numbers (multi-number, migration 073).
// GET: any member — never returns tokens.
// PATCH { id, label?, make_default? }: admin+.
// Connecting a number: POST /api/whatsapp/config { add_number: true } or
// Connect WhatsApp. Removing one: DELETE /api/whatsapp/config?number=<id>.

const PUBLIC_COLUMNS =
  'id, label, is_default, display_phone_number, phone_number_id, waba_id, status, registered_at, last_registration_error, created_at'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const [numbers, limit] = await Promise.all([
      listAccountNumbers(supabase, accountId, PUBLIC_COLUMNS),
      numberLimit(supabase, accountId),
    ])
    return NextResponse.json({
      numbers,
      limit,
      can_add: canAddNumber(numbers.length, limit),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const id = typeof body?.id === 'string' && UUID.test(body.id) ? body.id : null
    if (!id) return NextResponse.json({ error: 'invalid_number' }, { status: 400 })

    const numbers = await listAccountNumbers(supabase, accountId, 'id, is_default, created_at')
    if (!numbers.some((n) => n.id === id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

    if (body && 'label' in body) {
      const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 40) : null
      const { error } = await supabase
        .from('whatsapp_config')
        .update({ label, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('account_id', accountId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }

    if (body?.make_default === true) {
      // One default per account (partial unique index): clear first.
      const { error: clearErr } = await supabase
        .from('whatsapp_config')
        .update({ is_default: false })
        .eq('account_id', accountId)
        .neq('id', id)
      if (clearErr) return NextResponse.json({ error: clearErr.message }, { status: 500 })
      const { error } = await supabase
        .from('whatsapp_config')
        .update({ is_default: true })
        .eq('id', id)
        .eq('account_id', accountId)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
