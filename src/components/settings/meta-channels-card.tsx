'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, Loader2, Unplug } from 'lucide-react';
import { FacebookIcon as Facebook, InstagramIcon as Instagram } from '@/components/icons/brand-icons';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { createClient } from '@/lib/supabase/client';
import { guardedFbLogin, loadFacebookSdk } from '@/lib/meta/fb-sdk';
import { countPlaceholders } from '@/lib/followups/schedule';
import { useCan } from '@/hooks/use-can';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { useIntlTag } from '@/hooks/use-intl-tag';
import { fmtDateTime } from '@/lib/i18n/format';
import { LeadFormOverrides, type FormSettings } from './lead-form-overrides';

/**
 * Facebook & Instagram: connect Pages (Facebook Login for Business), turn
 * lead forms and Instagram messages on per Page, choose what happens to a
 * new lead, and see the latest leads. Renders nothing until the server has
 * META_PAGES_LOGIN_CONFIG_ID set.
 */

interface PageRow {
  page_id: string;
  page_name: string | null;
  instagram_id: string | null;
  instagram_username: string | null;
  messenger_enabled?: boolean;
  leads_enabled: boolean;
  instagram_enabled: boolean;
  subscribed_at: string | null;
  last_error: string | null;
}
interface LeadRow {
  id: string;
  form_name: string | null;
  ad_name: string | null;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  answers: { name: string; values: string[] }[];
  status: 'received' | 'saved' | 'messaged' | 'no_phone' | 'failed';
  error: string | null;
  contact_id: string | null;
  submitted_at: string | null;
  created_at: string;
}
interface Settings {
  tag_id: string | null;
  welcome_template_name: string | null;
  welcome_template_language: string;
  welcome_variables: string[];
  followup_sequence_id: string | null;
}
interface Payload {
  config: { enabled: boolean; appId: string | null; configId: string | null; graphVersion: string };
  pages: PageRow[];
  settings: Settings | null;
  leads: LeadRow[];
  forms?: { form_id: string; form_name: string | null }[];
  form_settings?: FormSettings[];
}
type Tpl = { name: string; language: string | null; body_text: string | null };

const selectClass = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';

export function MetaChannelsCard() {
  const t = useTranslations('Settings.meta');
  const tag = useIntlTag();
  const canEdit = useCan('edit-settings');
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetch('/api/meta/pages');
    if (r.ok) setData((await r.json()) as Payload);
  }, []);
  useEffect(() => {
    let alive = true;
    fetch('/api/meta/pages')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Payload | null) => {
        if (alive && j) setData(j);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const connect = async () => {
    if (!data?.config.appId || !data.config.configId) return;
    setBusy(true);
    try {
      const FB = await loadFacebookSdk(data.config.appId, data.config.graphVersion);
      guardedFbLogin(
        FB,
        { config_id: data.config.configId },
        (resp) => {
          // Token flow: codes from the JS SDK are bound to a hidden redirect_uri
          // the server can't reproduce, so the server verifies this token instead.
          const accessToken = resp.authResponse?.accessToken;
          if (!accessToken) {
            setBusy(false);
            toast.message(t('cancelled'));
            return;
          }
          void (async () => {
            const res = await fetch('/api/meta/pages', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accessToken }),
            });
            const j = await res.json().catch(() => ({}));
            setBusy(false);
            if (!res.ok) {
              toast.error(j.error === 'no_pages' ? t('noPages') : t('failed'));
              return;
            }
            if (j.skippedOtherAccount?.length) toast.warning(t('otherAccount', { pages: j.skippedOtherAccount.join(', ') }));
            toast.success(t('connected', { count: j.pages?.length ?? 0 }));
            void load();
          })();
        },
        (why) => {
          setBusy(false);
          if (why === 'blocked') toast.error(t('popupBlocked'));
          else toast.message(t('cancelled'));
        },
      );
    } catch {
      setBusy(false);
      toast.error(t('sdkFailed'));
    }
  };

  const toggle = async (pageId: string, field: 'leads_enabled' | 'instagram_enabled' | 'messenger_enabled', value: boolean) => {
    setData((d) => d && { ...d, pages: d.pages.map((p) => (p.page_id === pageId ? { ...p, [field]: value } : p)) });
    const res = await fetch('/api/meta/pages', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page_id: pageId, [field]: value }),
    });
    if (!res.ok) {
      toast.error(t('failed'));
      void load();
    }
  };

  const disconnect = async (pageId: string) => {
    if (!(await confirmDialog(t('disconnectConfirm'), { destructive: true, confirmLabel: t('disconnect') }))) return;
    const res = await fetch(`/api/meta/pages?page_id=${encodeURIComponent(pageId)}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('disconnected'));
    void load();
  };

  if (!data || !data.config.enabled) return null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <Facebook className="h-5 w-5 text-[#1877f2]" />
            <Instagram className="h-5 w-5 text-pink-500" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {data.pages.length === 0 && <p className="text-sm text-muted-foreground">{t('none')}</p>}
          {data.pages.map((p) => (
            <div key={p.page_id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{p.page_name ?? p.page_id}</p>
                <p className="text-xs text-muted-foreground">
                  {p.instagram_username ? `Instagram @${p.instagram_username}` : t('noInstagram')}
                  {!p.subscribed_at && <span className="ml-2 text-amber-600">· {t('notSubscribed')}</span>}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={p.leads_enabled} disabled={!canEdit} onCheckedChange={(v) => toggle(p.page_id, 'leads_enabled', v)} />
                  {t('leadForms')}
                </label>
                {p.instagram_id && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Switch
                      checked={p.instagram_enabled}
                      disabled={!canEdit}
                      onCheckedChange={(v) => toggle(p.page_id, 'instagram_enabled', v)}
                    />
                    {t('instagramMessages')}
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch
                    checked={p.messenger_enabled ?? true}
                    disabled={!canEdit}
                    onCheckedChange={(v) => toggle(p.page_id, 'messenger_enabled', v)}
                  />
                  {t('messengerMessages')}
                </label>
                {canEdit && (
                  <Button variant="ghost" size="sm" onClick={() => disconnect(p.page_id)} aria-label={t('disconnect')}>
                    <Unplug className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          ))}
          {canEdit && (
            <Button onClick={connect} disabled={busy} className="bg-[#1877f2] text-white hover:bg-[#1877f2]/90">
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Facebook className="h-4 w-4" />}
              {data.pages.length ? t('connectMore') : t('connectButton')}
            </Button>
          )}
          <p className="text-xs text-muted-foreground">{t('instagramNote')}</p>
        </CardContent>
      </Card>

      {data.pages.length > 0 && <LeadSettingsCard
          initial={data.settings}
          forms={data.forms ?? []}
          formSettings={data.form_settings ?? []}
          canEdit={canEdit}
          onSaved={load}
        />}

      {data.pages.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('leadsTitle')}</CardTitle>
            <CardDescription>{t('leadsDesc')}</CardDescription>
          </CardHeader>
          <CardContent>
            {data.leads.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noLeads')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-3" />
                      <th className="py-2 pr-3">{t('colWhen')}</th>
                      <th className="py-2 pr-3">{t('colName')}</th>
                      <th className="py-2 pr-3">{t('colPhone')}</th>
                      <th className="py-2 pr-3">{t('colForm')}</th>
                      <th className="py-2">{t('colStatus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.leads.map((l) => (
                      <Fragment key={l.id}>
                        <tr className="cursor-pointer border-t border-border" onClick={() => setOpen(open === l.id ? null : l.id)}>
                          <td className="py-2 pr-1">
                            {open === l.id ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          </td>
                          <td className="whitespace-nowrap py-2 pr-3 text-muted-foreground">
                            {fmtDateTime(l.submitted_at ?? l.created_at, tag)}
                          </td>
                          <td className="py-2 pr-3 text-foreground">
                            {l.contact_id ? (
                              <Link href={`/contacts/${l.contact_id}`} className="hover:underline" onClick={(e) => e.stopPropagation()}>
                                {l.full_name ?? '—'}
                              </Link>
                            ) : (
                              l.full_name ?? '—'
                            )}
                          </td>
                          <td className="py-2 pr-3 text-foreground">{l.phone ?? '—'}</td>
                          <td className="py-2 pr-3 text-muted-foreground">{l.form_name ?? '—'}</td>
                          <td className="py-2">
                            <span
                              className={
                                l.status === 'failed'
                                  ? 'text-destructive'
                                  : l.status === 'no_phone'
                                    ? 'text-amber-600'
                                    : 'text-emerald-600'
                              }
                              title={l.error ?? undefined}
                            >
                              {t(`status_${l.status}`)}
                            </span>
                          </td>
                        </tr>
                        {open === l.id && (
                          <tr>
                            <td />
                            <td colSpan={5} className="pb-3">
                              <dl className="grid gap-1 rounded-md bg-muted p-3 text-xs sm:grid-cols-2">
                                {l.answers.map((a) => (
                                  <div key={a.name} className="flex gap-2">
                                    <dt className="text-muted-foreground">{a.name.replace(/_/g, ' ')}:</dt>
                                    <dd className="text-foreground">{a.values.join(', ')}</dd>
                                  </div>
                                ))}
                                {l.ad_name && (
                                  <div className="flex gap-2">
                                    <dt className="text-muted-foreground">{t('ad')}:</dt>
                                    <dd className="text-foreground">{l.ad_name}</dd>
                                  </div>
                                )}
                                {l.error && <p className="text-destructive sm:col-span-2">{l.error}</p>}
                              </dl>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function LeadSettingsCard({
  initial,
  forms,
  formSettings,
  canEdit,
  onSaved,
}: {
  initial: Settings | null;
  forms: { form_id: string; form_name: string | null }[];
  formSettings: FormSettings[];
  canEdit: boolean;
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.meta');
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [sequences, setSequences] = useState<{ id: string; name: string }[]>([]);
  const [tagId, setTagId] = useState(initial?.tag_id ?? '');
  const [seqId, setSeqId] = useState(initial?.followup_sequence_id ?? '');
  const [tplKey, setTplKey] = useState(
    initial?.welcome_template_name ? `${initial.welcome_template_name}|${initial.welcome_template_language}` : '',
  );
  const [vars, setVars] = useState<string[]>(initial?.welcome_variables ?? []);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const db = createClient();
    void db
      .from('message_templates')
      .select('name, language, body_text')
      .eq('status', 'APPROVED')
      .order('name')
      .then(({ data }) => setTemplates((data ?? []) as Tpl[]));
    void db
      .from('tags')
      .select('id, name')
      .order('name')
      .then(({ data }) => setTags((data ?? []) as { id: string; name: string }[]));
    void db
      .from('followup_sequences')
      .select('id, name')
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => setSequences((data ?? []) as { id: string; name: string }[]));
  }, []);

  const byKey = useMemo(() => new Map(templates.map((x) => [`${x.name}|${x.language ?? 'en_US'}`, x])), [templates]);

  const pick = (key: string) => {
    setTplKey(key);
    const n = countPlaceholders(byKey.get(key)?.body_text);
    setVars((v) => Array.from({ length: n }, (_, i) => v[i] ?? (i === 0 ? '{{first_name}}' : '')));
  };

  const save = async () => {
    setSaving(true);
    const [name, language] = tplKey ? tplKey.split('|') : [null, 'en_US'];
    const res = await fetch('/api/meta/pages', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tag_id: tagId || null,
        followup_sequence_id: seqId || null,
        welcome_template_name: name,
        welcome_template_language: language,
        welcome_variables: vars,
      }),
    });
    setSaving(false);
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('saved'));
    onSaved();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">{t('settingsTitle')}</CardTitle>
        <CardDescription>{t('settingsDesc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label>{t('welcomeTemplate')}</Label>
          <select value={tplKey} disabled={!canEdit} onChange={(e) => pick(e.target.value)} className={selectClass}>
            <option value="">{t('noWelcome')}</option>
            {templates.map((x) => (
              <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language ?? 'en_US'}`}>
                {x.name} ({x.language})
              </option>
            ))}
          </select>
          {tplKey && byKey.get(tplKey)?.body_text && (
            <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">{byKey.get(tplKey)?.body_text}</p>
          )}
          {vars.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-12 text-xs text-muted-foreground">{`{{${i + 1}}}`}</span>
              <Input
                value={v}
                disabled={!canEdit}
                onChange={(e) => setVars((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
                className="h-8 bg-muted"
              />
            </div>
          ))}
          {vars.length > 0 && <p className="text-xs text-muted-foreground">{t.raw("variablesHint")}</p>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t('tag')}</Label>
            <select value={tagId} disabled={!canEdit} onChange={(e) => setTagId(e.target.value)} className={selectClass}>
              <option value="">{t('defaultTag')}</option>
              {tags.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label>{t('sequence')}</Label>
            <select value={seqId} disabled={!canEdit} onChange={(e) => setSeqId(e.target.value)} className={selectClass}>
              <option value="">{t('noSequence')}</option>
              {sequences.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
        </div>
        {canEdit && (
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        )}
        <LeadFormOverrides
          forms={forms}
          settings={formSettings}
          templates={templates}
          tags={tags}
          sequences={sequences}
          canEdit={canEdit}
          onSaved={onSaved}
        />
      </CardContent>
    </Card>
  );
}
