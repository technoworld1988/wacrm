'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useIntlTag } from '@/hooks/use-intl-tag';
import { CalendarClock, Repeat } from 'lucide-react';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import type { Broadcast } from '@/types';
import type { BroadcastRepeat } from '@/lib/scheduling/schedule';

export function broadcastRepeat(b: Pick<Broadcast, 'audience_filter'>): BroadcastRepeat | null {
  const s = (b.audience_filter as { schedule?: { repeat?: BroadcastRepeat } } | undefined)?.schedule;
  return s?.repeat ?? null;
}

function useWhen(iso: string | undefined): string {
  const locale = useIntlTag();
  if (!iso) return '';
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(new Date(iso));
}

/** One-line "Fri 5 Dec, 10:00 am · Every week" for the broadcast list. */
export function ScheduleLine({ broadcast }: { broadcast: Broadcast }) {
  const t = useTranslations('Broadcasts.wizard.scheduleSend');
  const when = useWhen(broadcast.scheduled_at);
  const repeat = broadcastRepeat(broadcast);
  if (broadcast.status !== 'scheduled' || !when) return null;
  return (
    <span className="mt-0.5 flex items-center gap-1 text-xs font-normal text-muted-foreground">
      <CalendarClock className="h-3 w-3" />
      {when}
      {repeat && repeat !== 'none' && <> · {t(`repeat_${repeat}`)}</>}
    </span>
  );
}

/** Detail-page card for a broadcast still waiting for its time. */
export function ScheduleBanner({ broadcast, onChanged }: { broadcast: Broadcast; onChanged: () => void }) {
  const t = useTranslations('Broadcasts.wizard.scheduleSend');
  const when = useWhen(broadcast.scheduled_at);
  const repeat = broadcastRepeat(broadcast);
  const [busy, setBusy] = useState(false);
  if (broadcast.status !== 'scheduled') return null;

  async function cancel() {
    setBusy(true);
    const { error } = await createClient()
      .from('broadcasts')
      .update({ status: 'draft', updated_at: new Date().toISOString() })
      .eq('id', broadcast.id)
      .eq('status', 'scheduled');
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(t('cancelled'));
    onChanged();
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-500/20 bg-blue-500/5 p-4">
      <div className="text-sm">
        <p className="flex items-center gap-1.5 font-medium text-foreground">
          <CalendarClock className="h-4 w-4 text-blue-400" />
          {t('scheduledFor', { when })}
        </p>
        {repeat && repeat !== 'none' && (
          <p className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
            <Repeat className="h-3.5 w-3.5" />
            {t('repeatsHint', { repeat: t(`repeat_${repeat}`) })}
          </p>
        )}
      </div>
      <Button variant="outline" size="sm" disabled={busy} onClick={cancel} className="border-border">
        {t('cancelSchedule')}
      </Button>
    </div>
  );
}
