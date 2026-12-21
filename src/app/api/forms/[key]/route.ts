import { NextResponse } from 'next/server'
import { getClientIp } from '@/lib/rate-limit'
import { toFieldMap } from '@/lib/web-forms/input'
import { processWebFormSubmission } from '@/lib/web-forms/process'

// Public endpoint for website enquiry forms (migration 074).
//
//  - JSON (the hosted /f/<key> form, or a client's own fetch): answers JSON.
//  - Plain HTML <form method="post"> (urlencoded / multipart): answers with
//    a 303 to the form's own https `redirect` field if given, else to the
//    hosted thank-you page.
// Open CORS: it is called from clients' own websites. The only secret is
// the form's public key, and every write is limited (see process.ts).

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS })
}

export async function POST(request: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params
  const type = request.headers.get('content-type') ?? ''
  const isJson = type.includes('application/json')

  let raw: Record<string, unknown> = {}
  try {
    raw = isJson ? toFieldMap(await request.json()) : toFieldMap(await request.formData())
  } catch {
    return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400, headers: CORS })
  }

  const result = await processWebFormSubmission({ publicKey: key, raw, ip: getClientIp(request) })

  if (!isJson) {
    const base = new URL(request.url)
    if (result.status === 'ok') {
      const to = result.redirect ?? new URL(`/f/${key}?sent=1`, base).toString()
      return NextResponse.redirect(to, { status: 303, headers: CORS })
    }
    const reason = result.status === 'rejected' ? result.reason : result.status
    return NextResponse.redirect(new URL(`/f/${key}?error=${reason}`, base), { status: 303, headers: CORS })
  }

  switch (result.status) {
    case 'ok':
      return NextResponse.json({ ok: true, message: result.successMessage }, { headers: CORS })
    case 'rejected':
      return NextResponse.json({ ok: false, error: result.reason }, { status: 400, headers: CORS })
    case 'limited':
      return NextResponse.json({ ok: false, error: 'limited' }, { status: 429, headers: CORS })
    case 'not_found':
      return NextResponse.json({ ok: false, error: 'not_found' }, { status: 404, headers: CORS })
    default:
      return NextResponse.json({ ok: false, error: 'failed' }, { status: 500, headers: CORS })
  }
}
