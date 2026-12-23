'use client';

// Settings → Online store (migration 076): connect WooCommerce or
// Shopify, choose the WhatsApp message for each step of an order, and
// switch on one reminder for unfinished checkouts.

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, Copy, Download, Loader2, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { createClient } from '@/lib/supabase/client';
import { useCan } from '@/hooks/use-can';
import { useIntlTag } from '@/hooks/use-intl-tag';
import { countPlaceholders } from '@/lib/followups/schedule';
import { fmtDateTime } from '@/lib/i18n/format';
import { itemsText, money } from '@/lib/store/render';
import { WhatsAppCatalogCard } from './whatsapp-catalog-card';
import { STARTERS } from '@/lib/store/starters';
import { MESSAGE_STAGES, type MessageStage, type StageMessage, type StageMessages, type StoreItem, type StorePlatform } from '@/lib/store/types';

interface Store {
  id: string;
  platform: StorePlatform;
  name: string;
  store_url: string | null;
  public_key: string;
  enabled: boolean;
  tag_id: string | null;
  stage_messages: StageMessages;
  cart_enabled: boolean;
  cart_delay_minutes: number;
  daily_limit: number;
  last_event_at: string | null;
  last_error: string | null;
  has_secret: boolean;
}
interface Order {
  id: string;
  source: string;
  order_number: string;
  customer_name: string | null;
  phone: string | null;
  stage: string;
  total: number | null;
  currency: string | null;
  items: StoreItem[];
  created_at: string;
}
interface Cart {
  id: string;
  customer_name: string | null;
  phone: string | null;
  total: number | null;
  currency: string | null;
  items: StoreItem[];
  status: string;
  error: string | null;
  created_at: string;
}
interface Sent {
  order_id: string;
  stage: string;
  status: string;
  error: string | null;
}
type Tpl = { name: string; language: string | null; body_text: string | null };
type Opt = { id: string; name: string };
type StageKey = MessageStage | 'cart';

const selectClass = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';
const WORDS = ['first_name', 'name', 'order', 'total', 'items', 'status', 'tracking', 'tracking_url', 'link', 'store'];

export function OnlineStorePanel() {
  const t = useTranslations('Settings.onlineStore');
  const tag = useIntlTag();
  const canEdit = useCan('edit-settings');
  const [data, setData] = useState<{ stores: Store[]; orders: Order[]; carts: Cart[]; messages: Sent[] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState<StorePlatform | null>(null);
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [tags, setTags] = useState<Opt[]>([]);

  useEffect(() => {
    let alive = true;
    fetch('/api/stores')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => alive && setData(j))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [reload]);

  useEffect(() => {
    const db = createClient();
    void db
      .from('message_templates')
      .select('name, language, body_text')
      .eq('status', 'APPROVED')
      .order('name')
      .then(({ data: rows }) => setTemplates((rows ?? []) as Tpl[]));
    void db.from('tags').select('id, name').order('name').then(({ data: rows }) => setTags((rows ?? []) as Opt[]));
  }, []);

  const create = async (platform: StorePlatform) => {
    setCreating(platform);
    const res = await fetch('/api/stores', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform, name: platform === 'shopify' ? 'Shopify' : 'WooCommerce' }),
    });
    setCreating(null);
    if (!res.ok) return toast.error(t('failed'));
    const j = (await res.json()) as { store: Store };
    setOpen(j.store.id);
    setReload((k) => k + 1);
  };

  const problems = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of data?.messages ?? []) if (s.error && !m.has(s.order_id)) m.set(s.order_id, s.error);
    return m;
  }, [data]);

  if (failed) return <p className="py-10 text-center text-sm text-muted-foreground">{t('loadFailed')}</p>;
  if (!data) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <ShoppingBag className="size-5" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.stores.length === 0 && <p className="text-sm text-muted-foreground">{t('empty')}</p>}
          {data.stores.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {data.stores.map((s) => (
                <li key={s.id} className="p-3">
                  <button
                    type="button"
                    aria-expanded={open === s.id}
                    className="flex w-full items-center gap-2 text-left text-sm"
                    onClick={() => setOpen(open === s.id ? null : s.id)}
                  >
                    {open === s.id ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    <span className="font-medium text-foreground">{s.name}</span>
                    <span className="text-xs text-muted-foreground">{s.platform === 'shopify' ? 'Shopify' : 'WooCommerce'}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {!s.enabled ? t('off') : s.last_event_at ? t('lastEvent', { when: fmtDateTime(s.last_event_at, tag) }) : t('waiting')}
                    </span>
                  </button>
                  {s.last_error && <p className="mt-1 pl-6 text-xs text-red-600">{s.last_error}</p>}
                  {open === s.id && (
                    <StoreEditor store={s} templates={templates} tags={tags} canEdit={canEdit} onChanged={() => setReload((k) => k + 1)} />
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {(['woocommerce', 'shopify'] as const).map((p) => (
                <Button key={p} variant="outline" size="sm" onClick={() => create(p)} disabled={creating !== null}>
                  {creating === p ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                  {t('add', { platform: p === 'shopify' ? 'Shopify' : 'WooCommerce' })}
                </Button>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <WhatsAppCatalogCard />

      {(data.stores.length > 0 || data.orders.length > 0) && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('latestOrders')}</CardTitle>
          </CardHeader>
          <CardContent>
            {data.orders.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noOrders')}</p>
            ) : (
              <Rows
                heads={[t('colWhen'), t('colOrder'), t('colWho'), t('colItems'), t('colStatus')]}
                rows={data.orders.map((o) => ({
                  id: o.id,
                  cells: [
                    fmtDateTime(o.created_at, tag),
                    `#${o.order_number}`,
                    [o.customer_name, o.phone].filter(Boolean).join(' · ') || '—',
                    `${itemsText(o.items ?? [])} · ${money(o.total === null ? null : Number(o.total), o.currency)}`,
                    t(`stage.${o.stage}` as 'stage.placed'),
                  ],
                  error: problems.get(o.id),
                }))}
              />
            )}
          </CardContent>
        </Card>
      )}

      {data.carts.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('latestCarts')}</CardTitle>
          </CardHeader>
          <CardContent>
            <Rows
              heads={[t('colWhen'), t('colWho'), t('colItems'), t('colStatus')]}
              rows={data.carts.map((c) => ({
                id: c.id,
                cells: [
                  fmtDateTime(c.created_at, tag),
                  [c.customer_name, c.phone].filter(Boolean).join(' · ') || '—',
                  `${itemsText(c.items ?? [])} · ${money(c.total === null ? null : Number(c.total), c.currency)}`,
                  t(`cartStatus.${c.status}` as 'cartStatus.open'),
                ],
                error: c.error ?? undefined,
              }))}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function Rows({ heads, rows }: { heads: string[]; rows: { id: string; cells: string[]; error?: string }[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr>
            {heads.map((h) => (
              <th key={h} className="py-2 pr-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              {r.cells.map((c, i) => (
                <td key={i} className={`py-2 pr-3 ${i === 0 ? 'whitespace-nowrap text-muted-foreground' : 'text-foreground'}`}>
                  {c}
                  {i === r.cells.length - 1 && r.error && <div className="text-xs text-red-600">{r.error}</div>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StoreEditor({
  store,
  templates,
  tags,
  canEdit,
  onChanged,
}: {
  store: Store;
  templates: Tpl[];
  tags: Opt[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('Settings.onlineStore');
  const [v, setV] = useState<Store>(store);
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Store>(k: K, val: Store[K]) => setV((o) => ({ ...o, [k]: val }));
  const setStage = (k: StageKey, m: StageMessage | null) =>
    setV((o) => {
      const next = { ...o.stage_messages };
      if (m) next[k] = m;
      else delete next[k];
      return { ...o, stage_messages: next };
    });

  const save = async () => {
    setSaving(true);
    const res = await fetch('/api/stores', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: v.id,
        name: v.name,
        store_url: v.store_url ?? '',
        enabled: v.enabled,
        tag_id: v.tag_id ?? '',
        stage_messages: v.stage_messages,
        cart_enabled: v.cart_enabled,
        cart_delay_minutes: v.cart_delay_minutes,
        daily_limit: v.daily_limit,
        ...(secret.trim() ? { secret: secret.trim() } : {}),
      }),
    });
    setSaving(false);
    if (!res.ok) {
      const j = (await res.json().catch(() => null)) as { error?: string } | null;
      const known = ['invalid_url', 'invalid_messages', 'invalid_secret'];
      return toast.error(j?.error && known.includes(j.error) ? t(`errors.${j.error}` as 'errors.invalid_url') : t('failed'));
    }
    setSecret('');
    toast.success(t('saved'));
    onChanged();
  };

  const remove = async () => {
    if (!(await confirmDialog(t('deleteConfirm', { name: store.name }), { destructive: true, confirmLabel: t('delete') }))) return;
    const res = await fetch(`/api/stores?id=${store.id}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('deleted'));
    onChanged();
  };

  return (
    <div className="mt-4 space-y-5 pl-6">
      {canEdit && (store.platform === 'woocommerce' ? <WooSetup storeId={store.id} /> : <ShopifySetup store={store} secret={secret} setSecret={setSecret} />)}

      <section className="grid gap-3 sm:grid-cols-2">
        <Text label={t('name')} value={v.name} max={80} disabled={!canEdit} onChange={(x) => set('name', x)} />
        <Text label={t('url')} value={v.store_url ?? ''} max={300} disabled={!canEdit} placeholder="https://myshop.com" onChange={(x) => set('store_url', x)} />
      </section>

      <section className="space-y-3">
        <div>
          <Label>{t('updatesTitle')}</Label>
          <p className="text-xs text-muted-foreground">{t('updatesHint')}</p>
        </div>
        {MESSAGE_STAGES.map((k) => (
          <StageRow key={k} stage={k} value={v.stage_messages[k]} templates={templates} disabled={!canEdit} onChange={(m) => setStage(k, m)} />
        ))}
        <p className="text-xs text-muted-foreground">{t('words', { list: WORDS.map((w) => `{{${w}}}`).join(' ') })}</p>
      </section>

      <section className="space-y-3">
        <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
          <span>
            <span className="block text-foreground">{t('cartTitle')}</span>
            <span className="block text-xs text-muted-foreground">{t('cartHint')}</span>
          </span>
          <Switch checked={v.cart_enabled} onCheckedChange={(x) => set('cart_enabled', x)} disabled={!canEdit} />
        </label>
        {v.cart_enabled && (
          <>
            <StageRow stage="cart" value={v.stage_messages.cart} templates={templates} disabled={!canEdit} onChange={(m) => setStage('cart', m)} />
            <div className="space-y-1.5">
              <span className="text-xs text-muted-foreground">{t('cartDelay')}</span>
              <select value={v.cart_delay_minutes} disabled={!canEdit} className={selectClass} onChange={(e) => set('cart_delay_minutes', Number(e.target.value))}>
                {[...new Set([30, 60, 180, 720, 1440, v.cart_delay_minutes])]
                  .sort((a, b) => a - b)
                  .map((m) => (
                    <option key={m} value={m}>
                      {m < 60 ? t('minutes', { n: m }) : t('hours', { n: Math.round(m / 60) })}
                    </option>
                  ))}
              </select>
            </div>
            <p className="text-xs text-amber-600">{t('cartConsent')}</p>
          </>
        )}
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t('tag')}</span>
          <select value={v.tag_id ?? ''} disabled={!canEdit} onChange={(e) => set('tag_id', e.target.value || null)} className={selectClass}>
            <option value="">{t('defaultTag')}</option>
            {tags.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t('dailyLimit')}</span>
          <Input
            type="number"
            min={1}
            max={10000}
            value={v.daily_limit}
            disabled={!canEdit}
            onChange={(e) => set('daily_limit', Math.max(1, Math.min(10000, Math.round(Number(e.target.value)) || 1)))}
            className="h-9 bg-muted"
          />
        </div>
        <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
          <span className="text-foreground">{t('enabled')}</span>
          <Switch checked={v.enabled} onCheckedChange={(x) => set('enabled', x)} disabled={!canEdit} />
        </label>
      </section>

      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={save} disabled={saving || !v.name.trim()}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t('save')}
          </Button>
          <Button size="sm" variant="ghost" className="text-red-600" onClick={remove}>
            <Trash2 className="size-4" />
            {t('delete')}
          </Button>
        </div>
      )}
    </div>
  );
}

function StageRow({
  stage,
  value,
  templates,
  disabled,
  onChange,
}: {
  stage: StageKey;
  value: StageMessage | undefined;
  templates: Tpl[];
  disabled: boolean;
  onChange: (m: StageMessage | null) => void;
}) {
  const t = useTranslations('Settings.onlineStore');
  const copy = useCopy();
  const starter = STARTERS[stage];
  const key = value ? `${value.template}|${value.language}` : '';
  const known = templates.some((x) => `${x.name}|${x.language ?? 'en_US'}` === key);
  const pick = (k: string) => {
    if (!k) return onChange(null);
    const [template, language] = k.split('|');
    const n = countPlaceholders(templates.find((x) => `${x.name}|${x.language ?? 'en_US'}` === k)?.body_text);
    onChange({ template, language, variables: Array.from({ length: n }, (_, i) => starter.variables[i] ?? '{{store}}') });
  };
  return (
    <div className="space-y-1.5 rounded-md border border-border p-3">
      <span className="text-sm text-foreground">{t(`stage.${stage}` as 'stage.placed')}</span>
      <select aria-label={t(`stage.${stage}` as 'stage.placed')} value={key} disabled={disabled} onChange={(e) => pick(e.target.value)} className={selectClass}>
        <option value="">{t('noMessage')}</option>
        {value && !known && <option value={key}>{value.template}</option>}
        {templates.map((x) => (
          <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language ?? 'en_US'}`}>
            {x.name} ({x.language})
          </option>
        ))}
      </select>
      {value?.variables.map((val, i) => (
        <div key={i} className="flex items-center gap-2">
          <span className="w-12 text-xs text-muted-foreground">{`{{${i + 1}}}`}</span>
          <Input
            value={val}
            maxLength={200}
            disabled={disabled}
            aria-label={`{{${i + 1}}}`}
            onChange={(e) => onChange({ ...value, variables: value.variables.map((x, j) => (j === i ? e.target.value : x)) })}
            className="h-8 bg-muted"
          />
        </div>
      ))}
      {!value && !disabled && (
        <button type="button" className="text-left text-xs text-primary hover:underline" onClick={() => copy(starter.body)}>
          {t('copyStarter', { category: starter.category === 'MARKETING' ? 'Marketing' : 'Utility' })}
        </button>
      )}
    </div>
  );
}

function useCopy() {
  const t = useTranslations('Settings.onlineStore');
  return async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(t('failed'));
    }
  };
}

function WooSetup({ storeId }: { storeId: string }) {
  const t = useTranslations('Settings.onlineStore');
  const copy = useCopy();
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<{ endpoint: string; secret: string } | null>(null);
  const load = async () => {
    setBusy(true);
    const res = await fetch(`/api/stores?code=${storeId}`);
    setBusy(false);
    if (!res.ok) {
      toast.error(t('failed'));
      return null;
    }
    return (await res.json()) as { endpoint: string; secret: string; code: string };
  };
  return (
    <section className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
      <Label>{t('setup')}</Label>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>{t('woo1')}</li>
        <li>{t('woo2')}</li>
        <li>{t('woo3')}</li>
      </ol>
      <div className="flex flex-wrap gap-2">
        <a href="/downloads/wcrm-connector.zip" download className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm text-foreground hover:bg-muted">
          <Download className="size-4" />
          {t('downloadPlugin')}
        </a>
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={async () => {
            const j = await load();
            if (j) await copy(j.code);
          }}
        >
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Copy className="size-4" />}
          {t('copyCode')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('codeSecret')}</p>
      {!manual ? (
        <button type="button" className="text-xs text-primary hover:underline" onClick={async () => setManual(await load())}>
          {t('manual')}
        </button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">{t('wooManual')}</p>
          <CopyRow label={t('address')} value={manual.endpoint} />
          <CopyRow label={t('secret')} value={manual.secret} hidden />
        </div>
      )}
    </section>
  );
}

function ShopifySetup({ store, secret, setSecret }: { store: Store; secret: string; setSecret: (s: string) => void }) {
  const t = useTranslations('Settings.onlineStore');
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  return (
    <section className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
      <Label>{t('setup')}</Label>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>{t('shop1')}</li>
        <li>{t('shop2')}</li>
        <li>{t('shop3')}</li>
      </ol>
      <CopyRow label={t('address')} value={`${origin}/api/store/${store.public_key}`} />
      <div className="space-y-1.5">
        <span className="text-xs text-muted-foreground">{t('shopSecret')}</span>
        <Input
          type="password"
          autoComplete="off"
          value={secret}
          placeholder={store.has_secret ? t('secretSaved') : ''}
          onChange={(e) => setSecret(e.target.value)}
          className="h-9 bg-background"
        />
      </div>
      {!store.has_secret && <p className="text-xs text-amber-600">{t('secretMissing')}</p>}
    </section>
  );
}

function CopyRow({ label, value, hidden }: { label: string; value: string; hidden?: boolean }) {
  const copy = useCopy();
  return (
    <div className="space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex items-center gap-2">
        <Input readOnly type={hidden ? 'password' : 'text'} value={value} className="h-8 flex-1 bg-background font-mono text-xs" />
        <Button size="sm" variant="outline" aria-label={label} onClick={() => copy(value)}>
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );
}

function Text(props: { label: string; value: string; onChange: (v: string) => void; max: number; disabled?: boolean; placeholder?: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{props.label}</Label>
      <Input value={props.value} maxLength={props.max} placeholder={props.placeholder} disabled={props.disabled} onChange={(e) => props.onChange(e.target.value)} className="h-9 bg-muted" />
    </div>
  );
}
