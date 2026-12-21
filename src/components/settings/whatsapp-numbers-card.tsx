'use client';

// The account's WhatsApp numbers (multi-number, migration 073): rename,
// choose the default, remove, add another. Hidden until the account has
// a number — the connect form below handles the first one.

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Loader2, Phone, Plus, Star, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCan } from '@/hooks/use-can';

interface NumberRow {
  id: string;
  label: string | null;
  is_default: boolean | null;
  display_phone_number: string | null;
  phone_number_id: string;
  waba_id: string | null;
  status: string;
  last_registration_error: string | null;
}
interface Payload {
  numbers: NumberRow[];
  limit: number | null;
  can_add: boolean;
}

export function WhatsAppNumbersCard() {
  const t = useTranslations('Settings.whatsapp.numbers');
  const canEdit = useCan('edit-settings');
  const [data, setData] = useState<Payload | null>(null);
  const [adding, setAdding] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let alive = true;
    fetch('/api/whatsapp/numbers')
      .then((res) => (res.ok ? (res.json() as Promise<Payload>) : null))
      .then((j) => {
        if (alive && j) setData(j);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  if (!data || data.numbers.length === 0) return null;

  const patch = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/whatsapp/numbers', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('saved'));
    load();
  };

  const remove = async (n: NumberRow) => {
    const ok = await confirmDialog(t('removeConfirm', { number: n.display_phone_number ?? n.phone_number_id }), {
      destructive: true,
      confirmLabel: t('remove'),
    });
    if (!ok) return;
    const res = await fetch(`/api/whatsapp/config?number=${encodeURIComponent(n.id)}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('removed'));
    load();
  };

  const multiWaba = new Set(data.numbers.map((n) => n.waba_id).filter(Boolean)).size > 1;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <Phone className="size-5" />
          {t('title')}
        </CardTitle>
        <CardDescription>
          {data.limit === null
            ? t('usedUnlimited', { used: data.numbers.length })
            : t('used', { used: data.numbers.length, limit: data.limit })}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-xs text-muted-foreground">{t('howItWorks')}</p>
        <ul className="divide-y divide-border rounded-md border border-border">
          {data.numbers.map((n) => (
            <NumberItem
              key={n.id}
              n={n}
              canEdit={canEdit}
              onRename={(label) => patch({ id: n.id, label })}
              onDefault={() => patch({ id: n.id, make_default: true })}
              onRemove={() => remove(n)}
              onlyOne={data.numbers.length === 1}
            />
          ))}
        </ul>
        {multiWaba && <p className="text-xs text-amber-600">{t('multiWaba')}</p>}
        {canEdit &&
          (data.can_add ? (
            adding ? (
              <AddNumberForm
                onDone={() => {
                  setAdding(false);
                  load();
                }}
                onCancel={() => setAdding(false)}
              />
            ) : (
              <Button variant="outline" size="sm" onClick={() => setAdding(true)}>
                <Plus className="size-4" />
                {t('add')}
              </Button>
            )
          ) : (
            <p className="text-xs text-muted-foreground">{t('limitReached', { limit: data.limit ?? 0 })}</p>
          ))}
      </CardContent>
    </Card>
  );
}

function NumberItem({
  n,
  canEdit,
  onlyOne,
  onRename,
  onDefault,
  onRemove,
}: {
  n: NumberRow;
  canEdit: boolean;
  onlyOne: boolean;
  onRename: (label: string) => void;
  onDefault: () => void;
  onRemove: () => void;
}) {
  const t = useTranslations('Settings.whatsapp.numbers');
  const [label, setLabel] = useState(n.label ?? '');
  const connected = n.status === 'connected';
  return (
    <li className="flex flex-wrap items-center gap-2 p-3 text-sm">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-foreground">{n.display_phone_number ?? n.phone_number_id}</span>
          {n.is_default && (
            <Badge variant="secondary" className="gap-1">
              <Star className="size-3" />
              {t('default')}
            </Badge>
          )}
          <span className={connected ? 'text-xs text-emerald-600' : 'text-xs text-amber-600'}>
            {connected ? t('connected') : t('notConnected')}
          </span>
        </div>
        {n.last_registration_error && <p className="text-xs text-amber-600">{n.last_registration_error}</p>}
      </div>
      {canEdit ? (
        <Input
          value={label}
          placeholder={t('labelPlaceholder')}
          aria-label={t('label')}
          maxLength={40}
          onChange={(e) => setLabel(e.target.value)}
          onBlur={() => {
            if (label.trim() !== (n.label ?? '')) onRename(label.trim());
          }}
          className="h-8 w-40 bg-muted"
        />
      ) : (
        n.label && <span className="text-muted-foreground">{n.label}</span>
      )}
      {canEdit && !n.is_default && (
        <Button size="sm" variant="ghost" onClick={onDefault}>
          {t('makeDefault')}
        </Button>
      )}
      {canEdit && !onlyOne && (
        <Button size="icon" variant="ghost" aria-label={t('remove')} onClick={onRemove}>
          <Trash2 className="size-4" />
        </Button>
      )}
    </li>
  );
}

function AddNumberForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const t = useTranslations('Settings.whatsapp.numbers');
  const [label, setLabel] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [token, setToken] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/whatsapp/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        add_number: true,
        label: label.trim() || undefined,
        phone_number_id: phoneNumberId.trim(),
        waba_id: wabaId.trim(),
        access_token: token.trim(),
        pin: pin.trim() || undefined,
      }),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; saved?: boolean };
    setBusy(false);
    if (!res.ok || !j.saved) {
      setError(j.error || t('failed'));
      return;
    }
    toast.success(t('addedToast'));
    onDone();
  };

  return (
    <div className="space-y-3 rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">{t('addHelp')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('label')} value={label} onChange={setLabel} placeholder={t('labelPlaceholder')} />
        <Field label={t('phoneNumberId')} value={phoneNumberId} onChange={setPhoneNumberId} />
        <Field label={t('wabaId')} value={wabaId} onChange={setWabaId} />
        <Field label={t('pin')} value={pin} onChange={setPin} placeholder="123456" />
      </div>
      <Field label={t('token')} value={token} onChange={setToken} type="password" />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button size="sm" onClick={save} disabled={busy || !phoneNumberId.trim() || !token.trim()}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {t('addSave')}
        </Button>
        <Button size="sm" variant="outline" onClick={onCancel} disabled={busy}>
          {t('cancel')}
        </Button>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
        className="h-9 bg-muted"
      />
    </div>
  );
}
