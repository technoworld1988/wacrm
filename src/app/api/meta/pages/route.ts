import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { connectPages, getPagesPublicConfig } from '@/lib/meta/pages'
import { parseLeadSettingsInput } from '@/lib/meta/lead-settings-input'
import { parseLeadFormSettingsInput } from '@/lib/meta/lead-form-settings'
import { graphDelete } from '@/lib/meta/graph'
import { decrypt } from '@/lib/whatsapp/encryption'

// Facebook Pages + Instagram + lead form settings for the account.
// GET: any member. POST/PATCH/DELETE: admin+.

export async function GET() {
  let ctx
  try {
    ctx = await requireRole('viewer')
  } catch (err) {
    return toErrorResponse(err)
  }
  const db = supabaseAdmin()
  const [{ data: pages }, { data: settings }, { data: leads }, { data: formSettings }, { data: seenForms }] = await Promise.all([
    db
      .from('meta_pages')
      .select('id, page_id, page_name, instagram_id, instagram_username, leads_enabled, instagram_enabled, messenger_enabled, subscribed_at, last_error, created_at')
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: true }),
    db
      .from('lead_settings')
      .select('tag_id, welcome_template_name, welcome_template_language, welcome_variables, followup_sequence_id')
      .eq('account_id', ctx.accountId)
      .maybeSingle(),
    db
      .from('meta_leads')
      .select('id, form_name, ad_name, full_name, phone, email, answers, status, error, contact_id, submitted_at, created_at')
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: false })
      .limit(50),
    db
      .from('lead_form_settings')
      .select('form_id, form_name, tag_id, welcome_mode, welcome_template_name, welcome_template_language, welcome_variables, followup_mode, followup_sequence_id')
      .eq('account_id', ctx.accountId),
    db
      .from('meta_leads')
      .select('form_id, form_name')
      .eq('account_id', ctx.accountId)
      .not('form_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(500),
  ])
  // Every form that has sent a lead, plus any that already has settings.
  const forms = new Map<string, string | null>()
  for (const f of formSettings ?? []) forms.set(f.form_id as string, (f.form_name as string | null) ?? null)
  for (const l of seenForms ?? []) {
    const id = l.form_id as string
    if (!forms.get(id)) forms.set(id, (l.form_name as string | null) ?? forms.get(id) ?? null)
  }
  const cfg = getPagesPublicConfig()
  return NextResponse.json({
    config: { enabled: cfg.enabled, appId: cfg.appId, configId: cfg.configId, graphVersion: cfg.graphVersion },
    pages: pages ?? [],
    settings: settings ?? null,
    leads: leads ?? [],
    forms: [...forms].map(([form_id, form_name]) => ({ form_id, form_name })),
    form_settings: formSettings ?? [],
  })
}

export async function POST(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  if (!getPagesPublicConfig().enabled) return NextResponse.json({ error: 'not_enabled' }, { status: 409 })
  const body = (await request.json().catch(() => null)) as { code?: unknown; accessToken?: unknown } | null
  const accessToken = typeof body?.accessToken === 'string' && body.accessToken ? body.accessToken : undefined
  const code = typeof body?.code === 'string' && body.code ? body.code : undefined
  if (!accessToken && !code) {
    return NextResponse.json({ error: 'code_required' }, { status: 400 })
  }
  const result = await connectPages(supabaseAdmin(), { accountId: ctx.accountId, userId: ctx.userId, code, accessToken })
  if (!result.ok) {
    console.error('[meta-pages] connect failed:', result.error, result.detail ?? '')
    return NextResponse.json({ error: result.error }, { status: result.error === 'no_pages' ? 404 : 502 })
  }
  return NextResponse.json(result)
}

export async function PATCH(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const raw = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const db = supabaseAdmin()

  // Toggle a page's leads / Instagram / Messenger switch.
  if (raw && typeof raw.page_id === 'string') {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() }
    if (typeof raw.leads_enabled === 'boolean') patch.leads_enabled = raw.leads_enabled
    if (typeof raw.instagram_enabled === 'boolean') patch.instagram_enabled = raw.instagram_enabled
    if (typeof raw.messenger_enabled === 'boolean') patch.messenger_enabled = raw.messenger_enabled
    const { error } = await db.from('meta_pages').update(patch).eq('account_id', ctx.accountId).eq('page_id', raw.page_id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  // Per-form override: save, or { form_id, reset: true } to go back to the default.
  if (raw && typeof raw.form_id === 'string') {
    if (raw.reset === true) {
      const { error } = await db
        .from('lead_form_settings')
        .delete()
        .eq('account_id', ctx.accountId)
        .eq('form_id', raw.form_id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      return NextResponse.json({ ok: true })
    }
    const form = parseLeadFormSettingsInput(raw)
    if (!form.ok) return NextResponse.json({ error: form.error }, { status: 400 })
    const { error } = await db
      .from('lead_form_settings')
      .upsert({ ...form.value, account_id: ctx.accountId, updated_at: new Date().toISOString() })
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true })
  }

  const parsed = parseLeadSettingsInput(raw)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const { error } = await db
    .from('lead_settings')
    .upsert({ ...parsed.value, account_id: ctx.accountId, updated_at: new Date().toISOString() })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request) {
  let ctx
  try {
    ctx = await requireRole('admin')
  } catch (err) {
    return toErrorResponse(err)
  }
  const pageId = new URL(request.url).searchParams.get('page_id')
  if (!pageId) return NextResponse.json({ error: 'page_id_required' }, { status: 400 })
  const db = supabaseAdmin()
  const { data: page } = await db
    .from('meta_pages')
    .select('page_access_token')
    .eq('account_id', ctx.accountId)
    .eq('page_id', pageId)
    .maybeSingle()
  if (!page) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  try {
    await graphDelete(`${pageId}/subscribed_apps`, decrypt(page.page_access_token as string))
  } catch (err) {
    // Token may already be revoked; removing our copy is what matters.
    console.warn('[meta-pages] unsubscribe failed:', err instanceof Error ? err.message : err)
  }
  await db.from('meta_pages').delete().eq('account_id', ctx.accountId).eq('page_id', pageId)
  return NextResponse.json({ ok: true })
}
