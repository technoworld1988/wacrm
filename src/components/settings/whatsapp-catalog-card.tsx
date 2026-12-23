'use client';

// Settings → Online store → WhatsApp catalogue (migration 077).

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { BookOpen, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useCan } from '@/hooks/use-can';

interface NumberRow {
  id: string;
  label: string | null;
  display_phone_number: string | null;
  phone_number_id: string;
}
interface Product {
  id: string;
  retailer_id: string;
  name: string;
  price: string | null;
  source: string;
}
type Commerce = { cart: boolean; visible: boolean };

export function WhatsAppCatalogCard() {
  const t = useTranslations('Settings.whatsappCatalog');
  const canEdit = useCan('edit-settings');
  const [numbers, setNumbers] = useState<NumberRow[] | null>(null);
  const [number, setNumber] = useState('');
  const [data, setData] = useState<{ catalog_id: string | null; products: Product[] } | null>(null);
  const [reload, setReload] = useState(0);
  const [typedId, setTypedId] = useState('');
  const [askId, setAskId] = useState(false);
  const [busy, setBusy] = useState(false);
  const [commerce, setCommerce] = useState<Commerce | null>(null);
  const [draft, setDraft] = useState({ retailer_id: '', name: '', price: '' });

  useEffect(() => {
    let alive = true;
    fetch('/api/whatsapp/numbers')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { numbers: NumberRow[] } | null) => {
        if (!alive) return;
        setNumbers(j?.numbers ?? []);
        setNumber(j?.numbers[0]?.id ?? '');
      })
      .catch(() => alive && setNumbers([]));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!number) return;
    let alive = true;
    fetch(`/api/whatsapp/catalog?number=${number}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && setData(j ?? { catalog_id: null, products: [] }))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [number, reload]);

  if (!numbers || numbers.length === 0) return null;

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    const res = await fetch('/api/whatsapp/catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number, ...body }),
    });
    setBusy(false);
    return { ok: res.ok, json: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  };

  const connect = async (id?: string) => {
    const { ok, json } = await post({ action: 'connect', ...(id ? { catalog_id: id } : {}) });
    if (!ok) {
      setAskId(true);
      return toast.error(json.error === 'not_found' ? t('notFound') : json.error === 'invalid_catalog' ? t('badId') : t('failed'));
    }
    setAskId(false);
    setCommerce((json.settings as Commerce | null) ?? null);
    toast.success(typeof json.synced === 'number' ? t('synced', { n: json.synced }) : t('connectedNoRead'));
    setReload((k) => k + 1);
  };

  const saveCommerce = async (next: Commerce) => {
    const before = commerce;
    setCommerce(next);
    const { ok } = await post({ action: 'settings', ...next });
    if (ok) return toast.success(t('saved'));
    setCommerce(before);
    toast.error(t('failed'));
  };

  const add = async () => {
    const { ok } = await post({ action: 'add', ...draft });
    if (!ok) return toast.error(t('failed'));
    setDraft({ retailer_id: '', name: '', price: '' });
    setReload((k) => k + 1);
  };

  const remove = async (product?: string) => {
    if (!product && !(await confirmDialog(t('disconnectConfirm'), { destructive: true, confirmLabel: t('disconnect') }))) return;
    const res = await fetch(`/api/whatsapp/catalog?number=${number}${product ? `&product=${product}` : ''}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(t('failed'));
    setCommerce(null);
    setReload((k) => k + 1);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <BookOpen className="size-5" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {numbers.length > 1 && (
          <select
            aria-label={t('number')}
            value={number}
            onChange={(e) => {
              setData(null);
              setCommerce(null);
              setAskId(false);
              setNumber(e.target.value);
            }}
            className="h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground"
          >
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label || n.display_phone_number || n.phone_number_id}
              </option>
            ))}
          </select>
        )}

        {!data ? (
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        ) : !data.catalog_id ? (
          canEdit && (
            <div className="space-y-3">
              <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
                <li>{t('step1')}</li>
                <li>{t('step2')}</li>
                <li>{t('step3')}</li>
              </ol>
              <Button size="sm" disabled={busy} onClick={() => connect()}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {t('find')}
              </Button>
              {askId && (
                <div className="space-y-1.5">
                  <Label htmlFor="catalog-id">{t('typeId')}</Label>
                  <div className="flex gap-2">
                    <Input id="catalog-id" inputMode="numeric" value={typedId} onChange={(e) => setTypedId(e.target.value)} className="h-9 bg-muted" />
                    <Button size="sm" variant="outline" disabled={busy || !typedId.trim()} onClick={() => connect(typedId.trim())}>
                      {t('connect')}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-foreground">{t('connected', { id: data.catalog_id })}</span>
              {canEdit && (
                <span className="ml-auto flex gap-2">
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => connect(data.catalog_id!)}>
                    <RefreshCw className={`size-4 ${busy ? 'animate-spin' : ''}`} />
                    {t('refresh')}
                  </Button>
                  <Button size="sm" variant="ghost" className="text-red-600" onClick={() => remove()}>
                    {t('disconnect')}
                  </Button>
                </span>
              )}
            </div>
            {commerce && canEdit && (
              <div className="grid gap-2 sm:grid-cols-2">
                {(['cart', 'visible'] as const).map((k) => (
                  <label key={k} className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
                    <span className="text-foreground">{t(k)}</span>
                    <Switch checked={commerce[k]} disabled={busy} onCheckedChange={(x) => saveCommerce({ ...commerce, [k]: x })} />
                  </label>
                ))}
              </div>
            )}
            <div className="space-y-2">
              <Label>{t('products', { n: data.products.length })}</Label>
              {data.products.length > 0 && (
                <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-md border border-border">
                  {data.products.map((p) => (
                    <li key={p.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                      <span className="min-w-0 flex-1 truncate text-foreground">{p.name}</span>
                      <span className="text-xs text-muted-foreground">{[p.price, p.retailer_id].filter(Boolean).join(' · ')}</span>
                      {canEdit && p.source === 'manual' && (
                        <button type="button" aria-label={t('removeProduct', { name: p.name })} onClick={() => remove(p.id)}>
                          <Trash2 className="size-4 text-muted-foreground hover:text-red-600" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && (
                <>
                  <p className="text-xs text-muted-foreground">{t('addHint')}</p>
                  <div className="grid gap-2 sm:grid-cols-[1fr_2fr_1fr_auto]">
                    {(['retailer_id', 'name', 'price'] as const).map((k) => (
                      <Input
                        key={k}
                        value={draft[k]}
                        aria-label={t(`field_${k}`)}
                        placeholder={t(`field_${k}`)}
                        onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                        className="h-9 bg-muted"
                      />
                    ))}
                    <Button size="sm" variant="outline" disabled={busy || !draft.retailer_id.trim() || !draft.name.trim()} onClick={add}>
                      <Plus className="size-4" />
                      {t('add')}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
