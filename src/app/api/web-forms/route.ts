import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { newPublicKey } from '@/lib/web-forms/input'
import { parseWebFormSettings } from '@/lib/web-forms/settings'

// Manage website enquiry forms (migration 074).
// GET: any member — forms + latest 50 submissions.
// POST { name }: create (admin+). PATCH { id, ...settings }: update.
// DELETE ?id=: remove a form and its submission log.

const FORM_COLUMNS =
  'id, name, public_key, enabled, title, intro, button_label, success_message, ask_email, ask_message, message_label, tag_id, welcome_template_name, welcome_template_language, welcome_variables, followup_sequence_id, daily_limit, created_at'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const [{ data: forms, error }, { data: submissions }] = await Promise.all([
      supabase.from('web_forms').select(FORM_COLUMNS).eq('account_id', accountId).order('created_at'),
      supabase
        .from('web_form_submissions')
        .select('id, form_id, contact_id, name, phone, email, message, extra, page_url, status, error, created_at')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(50),
    ])
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ forms: forms ?? [], submissions: submissions ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null
    const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'Website enquiry'
    const db = supabaseAdmin()
    const { count } = await db.from('web_forms').select('id', { count: 'exact', head: true }).eq('account_id', accountId)
    if ((count ?? 0) >= 20) return NextResponse.json({ error: 'too_many_forms' }, { status: 400 })
    const { data, error } = await db
      .from('web_forms')
      .insert({ account_id: accountId, name, public_key: newPublicKey() })
      .select(FORM_COLUMNS)
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ form: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const raw = await request.json().catch(() => null)
    const parsed = parseWebFormSettings(raw)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { id, ...patch } = parsed.value
    const { error, count } = await supabaseAdmin()
      .from('web_forms')
      .update({ ...patch, updated_at: new Date().toISOString() }, { count: 'exact' })
      .eq('id', id)
      .eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!count) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const { accountId } = await requireRole('admin')
    const id = new URL(request.url).searchParams.get('id')
    if (!id || !UUID.test(id)) return NextResponse.json({ error: 'invalid_form' }, { status: 400 })
    const { error } = await supabaseAdmin().from('web_forms').delete().eq('id', id).eq('account_id', accountId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
