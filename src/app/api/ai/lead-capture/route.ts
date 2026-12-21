import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { cleanLeadFields } from '@/lib/ai/lead-capture'

// AI lead capture settings (migration 075), kept apart from the main AI
// config route so saving them never re-validates or touches the API key.
// GET: any member. PATCH: admin+. Needs an existing ai_configs row.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('ai_configs')
      .select('lead_capture_enabled, lead_fields, lead_pipeline_id, lead_stage_id')
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({
      configured: Boolean(data),
      enabled: data?.lead_capture_enabled === true,
      fields: cleanLeadFields(data?.lead_fields),
      pipeline_id: data?.lead_pipeline_id ?? null,
      stage_id: data?.lead_stage_id ?? null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'invalid_body' }, { status: 400 })

    const fields = cleanLeadFields(body.fields)
    if (fields.length === 0) return NextResponse.json({ error: 'fields_required' }, { status: 400 })
    const pipelineId = typeof body.pipeline_id === 'string' && UUID.test(body.pipeline_id) ? body.pipeline_id : null
    const stageId = typeof body.stage_id === 'string' && UUID.test(body.stage_id) ? body.stage_id : null
    if (Boolean(pipelineId) !== Boolean(stageId)) return NextResponse.json({ error: 'stage_required' }, { status: 400 })

    if (pipelineId && stageId) {
      // The stage must belong to the pipeline, and the pipeline to this account.
      const [{ data: pipeline }, { data: stage }] = await Promise.all([
        supabase.from('pipelines').select('id').eq('id', pipelineId).eq('account_id', accountId).maybeSingle(),
        supabase.from('pipeline_stages').select('id, pipeline_id').eq('id', stageId).maybeSingle(),
      ])
      if (!pipeline || !stage || stage.pipeline_id !== pipelineId) {
        return NextResponse.json({ error: 'invalid_stage' }, { status: 400 })
      }
    }

    const { data, error } = await supabase
      .from('ai_configs')
      .update({
        lead_capture_enabled: body.enabled === true,
        lead_fields: fields,
        lead_pipeline_id: pipelineId,
        lead_stage_id: stageId,
        updated_at: new Date().toISOString(),
      })
      .eq('account_id', accountId)
      .select('account_id')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data || data.length === 0) return NextResponse.json({ error: 'ai_not_configured' }, { status: 409 })
    return NextResponse.json({ ok: true, fields })
  } catch (err) {
    return toErrorResponse(err)
  }
}
