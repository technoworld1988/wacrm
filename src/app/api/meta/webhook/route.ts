import { NextResponse, after } from 'next/server'
import { verifyMetaWebhookSignature, verifyTokenMatches } from '@/lib/whatsapp/webhook-signature'
import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { processLeadgen, type LeadgenChange } from '@/lib/meta/leads'
import { handleInstagramMessaging, type InstagramMessagingEvent } from '@/lib/meta/instagram'
import { handleMessengerMessaging } from '@/lib/meta/messenger'

// Webhooks for Facebook Pages (lead forms) and Instagram messages.
// WhatsApp keeps its own endpoint at /api/whatsapp/webhook.
export const maxDuration = 60

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const challenge = searchParams.get('hub.challenge')
  const token = searchParams.get('hub.verify_token')
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN?.trim()
  if (searchParams.get('hub.mode') === 'subscribe' && challenge && token && expected && verifyTokenMatches(expected, token)) {
    return new Response(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
}

interface MetaEntry {
  id?: string
  changes?: { field?: string; value?: unknown }[]
  messaging?: InstagramMessagingEvent[]
}

export async function POST(request: Request) {
  const raw = await readCappedBody(request)
  if (raw === null) return NextResponse.json({ error: 'Payload too large' }, { status: 413 })
  if (!verifyMetaWebhookSignature(raw, request.headers.get('x-hub-signature-256'))) {
    console.warn('[meta-webhook] rejected request with invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }
  let body: { object?: string; entry?: MetaEntry[] }
  try {
    body = JSON.parse(raw)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  after(async () => {
    for (const entry of body.entry ?? []) {
      try {
        if (body.object === 'page') {
          for (const change of entry.changes ?? []) {
            if (change.field === 'leadgen' && change.value) {
              const outcome = await processLeadgen(change.value as LeadgenChange)
              console.log('[meta-webhook] lead', outcome)
            }
          }
          // Messenger messages to the Page (needs pages_messaging + the
          // Page subscribed to `messages`).
          for (const ev of entry.messaging ?? []) {
            await handleMessengerMessaging(entry.id ?? '', ev)
          }
        } else if (body.object === 'instagram') {
          for (const ev of entry.messaging ?? []) {
            await handleInstagramMessaging(entry.id ?? '', ev)
          }
        }
      } catch (err) {
        console.error('[meta-webhook] entry failed:', err instanceof Error ? err.message : err)
      }
    }
  })
  return NextResponse.json({ status: 'received' })
}
