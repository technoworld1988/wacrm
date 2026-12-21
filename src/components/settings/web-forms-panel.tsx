'use client';

// Settings → Website forms (migration 074): create enquiry forms for a
// client's website, copy the link / embed code, choose what happens to
// each enquiry (tag, welcome WhatsApp, follow-up), see the latest ones.

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, ClipboardList, Copy, ExternalLink, Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import { createClient } from '@/lib/supabase/client';
import { useCan } from '@/hooks/use-can';
import { countPlaceholders } from '@/lib/followups/schedule';
import { embedSnippets } from '@/lib/web-forms/settings';
import { fmtDateTime } from '@/lib/i18n/format';
import { useIntlTag } from '@/hooks/use-intl-tag';

interface WebForm {
  id: string;
  name: string;
  public_key: string;
  enabled: boolean;
  title: string | null;
  intro: string | null;
  button_label: string | null;
  success_message: string | null;
  ask_email: boolean;
  ask_message: boolean;
  message_label: string | null;
  tag_id: string | null;
  welcome_template_name: string | null;
  welcome_template_language: string;
  welcome_variables: string[];
  followup_sequence_id: string | null;
  daily_limit: number;
}
interface Submission {
  id: string;
  form_id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  message: string | null;
  extra: Record<string, string> | null;
  status: string;
  error: string | null;
  created_at: string;
}
type Tpl = { name: string; language: string | null; body_text: string | null };
type Opt = { id: string; name: string };

const selectClass = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';

export function WebFormsPanel() {
  const t = useTranslations('Settings.webForms');
  const tag = useIntlTag();
  const canEdit = useCan('edit-settings');
  const [forms, setForms] = useState<WebForm[] | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [tags, setTags] = useState<Opt[]>([]);
  const [sequences, setSequences] = useState<Opt[]>([]);

  useEffect(() => {
    let alive = true;
    fetch('/api/web-forms')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive || !j) return;
        setForms(j.forms as WebForm[]);
        setSubs(j.submissions as Submission[]);
      })
      .catch(() => undefined);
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
      .then(({ data }) => setTemplates((data ?? []) as Tpl[]));
    void db.from('tags').select('id, name').order('name').then(({ data }) => setTags((data ?? []) as Opt[]));
    void db
      .from('followup_sequences')
      .select('id, name')
      .order('name')
      .then(({ data }) => setSequences((data ?? []) as Opt[]));
  }, []);

  const create = async () => {
    setCreating(true);
    const res = await fetch('/api/web-forms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: t('defaultName') }),
    });
    setCreating(false);
    if (!res.ok) return toast.error(t('failed'));
    const j = (await res.json()) as { form: WebForm };
    setOpen(j.form.id);
    setReload((k) => k + 1);
  };

  const formName = useMemo(() => new Map((forms ?? []).map((f) => [f.id, f.name])), [forms]);

  if (forms === null) {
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
            <ClipboardList className="size-5" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {forms.length === 0 && <p className="text-sm text-muted-foreground">{t('empty')}</p>}
          {forms.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {forms.map((f) => (
                <li key={f.id} className="p-3">
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 text-left text-sm"
                    onClick={() => setOpen(open === f.id ? null : f.id)}
                  >
                    {open === f.id ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                    <span className="font-medium text-foreground">{f.name}</span>
                    <span className={`ml-auto text-xs ${f.enabled ? 'text-emerald-600' : 'text-muted-foreground'}`}>
                      {f.enabled ? t('on') : t('off')}
                    </span>
                  </button>
                  {open === f.id && (
                    <FormEditor
                      form={f}
                      templates={templates}
                      tags={tags}
                      sequences={sequences}
                      canEdit={canEdit}
                      onChanged={() => setReload((k) => k + 1)}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <Button variant="outline" size="sm" onClick={create} disabled={creating}>
              {creating ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
              {t('create')}
            </Button>
          )}
        </CardContent>
      </Card>

      {forms.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-foreground">{t('latest')}</CardTitle>
          </CardHeader>
          <CardContent>
            {subs.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t('noSubmissions')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr>
                      <th className="py-2 pr-3 font-medium">{t('colWhen')}</th>
                      <th className="py-2 pr-3 font-medium">{t('colWho')}</th>
                      <th className="py-2 pr-3 font-medium">{t('colMessage')}</th>
                      <th className="py-2 pr-3 font-medium">{t('colForm')}</th>
                      <th className="py-2 font-medium">{t('colStatus')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {subs.map((s) => (
                      <tr key={s.id} className="align-top">
                        <td className="py-2 pr-3 whitespace-nowrap text-muted-foreground">{fmtDateTime(s.created_at, tag)}</td>
                        <td className="py-2 pr-3">
                          <div className="text-foreground">{s.name ?? '—'}</div>
                          <div className="text-xs text-muted-foreground">{[s.phone, s.email].filter(Boolean).join(' · ')}</div>
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">
                          {s.message}
                          {s.extra &&
                            Object.entries(s.extra).map(([k, v]) => (
                              <div key={k} className="text-xs">
                                {k}: {v}
                              </div>
                            ))}
                        </td>
                        <td className="py-2 pr-3 text-muted-foreground">{formName.get(s.form_id) ?? ''}</td>
                        <td className="py-2">
                          <span className={s.status === 'failed' ? 'text-red-600' : 'text-foreground'}>
                            {t(`status.${s.status}` as 'status.saved')}
                          </span>
                          {s.error && <div className="text-xs text-red-600">{s.error}</div>}
                        </td>
                      </tr>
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

function FormEditor({
  form,
  templates,
  tags,
  sequences,
  canEdit,
  onChanged,
}: {
  form: WebForm;
  templates: Tpl[];
  tags: Opt[];
  sequences: Opt[];
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations('Settings.webForms');
  const [v, setV] = useState<WebForm>(form);
  const [saving, setSaving] = useState(false);
  const [origin] = useState(() => (typeof window === 'undefined' ? '' : window.location.origin));
  const snippets = useMemo(() => embedSnippets(origin, form.public_key), [origin, form.public_key]);
  const byKey = useMemo(() => new Map(templates.map((x) => [`${x.name}|${x.language ?? 'en_US'}`, x])), [templates]);
  const welcomeKey = v.welcome_template_name ? `${v.welcome_template_name}|${v.welcome_template_language}` : '';

  const set = <K extends keyof WebForm>(k: K, val: WebForm[K]) => setV((old) => ({ ...old, [k]: val }));

  const pickTemplate = (key: string) => {
    if (!key) {
      setV((o) => ({ ...o, welcome_template_name: null, welcome_variables: [] }));
      return;
    }
    const [name, language] = key.split('|');
    const n = countPlaceholders(byKey.get(key)?.body_text);
    setV((o) => ({
      ...o,
      welcome_template_name: name,
      welcome_template_language: language,
      welcome_variables: Array.from({ length: n }, (_, i) => o.welcome_variables[i] ?? (i === 0 ? '{{first_name}}' : '')),
    }));
  };

  const save = async () => {
    setSaving(true);
    const res = await fetch('/api/web-forms', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: v.id,
        name: v.name,
        enabled: v.enabled,
        title: v.title ?? '',
        intro: v.intro ?? '',
        button_label: v.button_label ?? '',
        success_message: v.success_message ?? '',
        ask_email: v.ask_email,
        ask_message: v.ask_message,
        message_label: v.message_label ?? '',
        tag_id: v.tag_id ?? '',
        welcome_template_name: v.welcome_template_name ?? '',
        welcome_template_language: v.welcome_template_language || 'en_US',
        welcome_variables: v.welcome_template_name ? v.welcome_variables : [],
        followup_sequence_id: v.followup_sequence_id ?? '',
        daily_limit: v.daily_limit,
      }),
    });
    setSaving(false);
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('saved'));
    onChanged();
  };

  const remove = async () => {
    const ok = await confirmDialog(t('deleteConfirm', { name: form.name }), { destructive: true, confirmLabel: t('delete') });
    if (!ok) return;
    const res = await fetch(`/api/web-forms?id=${form.id}`, { method: 'DELETE' });
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('deleted'));
    onChanged();
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };

  return (
    <div className="mt-4 space-y-5 pl-6">
      {/* Put it on the website */}
      <section className="space-y-2">
        <Label>{t('shareTitle')}</Label>
        <div className="flex flex-wrap items-center gap-2">
          <Input readOnly value={snippets.link} className="h-9 flex-1 bg-muted font-mono text-xs" />
          <Button size="sm" variant="outline" onClick={() => copy(snippets.link)}>
            <Copy className="size-4" />
            {t('copyLink')}
          </Button>
          <a
            href={snippets.link}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-foreground hover:bg-muted"
          >
            <ExternalLink className="size-4" />
            {t('open')}
          </a>
        </div>
        <p className="text-xs text-muted-foreground">{t('shareHint')}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => copy(snippets.iframe)}>
            <Copy className="size-4" />
            {t('copyEmbed')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => copy(snippets.html)}>
            <Copy className="size-4" />
            {t('copyHtml')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{t('embedHint')}</p>
      </section>

      {/* What the visitor sees */}
      <section className="grid gap-3 sm:grid-cols-2">
        <Field label={t('name')} value={v.name} onChange={(x) => set('name', x)} disabled={!canEdit} max={80} />
        <Field label={t('formTitle')} value={v.title ?? ''} onChange={(x) => set('title', x)} disabled={!canEdit} max={120} placeholder={t('formTitlePh')} />
        <div className="sm:col-span-2 space-y-1.5">
          <Label>{t('intro')}</Label>
          <Textarea value={v.intro ?? ''} maxLength={500} rows={2} disabled={!canEdit} onChange={(e) => set('intro', e.target.value)} className="bg-muted" />
        </div>
        <Field label={t('messageLabel')} value={v.message_label ?? ''} onChange={(x) => set('message_label', x)} disabled={!canEdit} max={80} placeholder={t('messageLabelPh')} />
        <Field label={t('buttonLabel')} value={v.button_label ?? ''} onChange={(x) => set('button_label', x)} disabled={!canEdit} max={40} placeholder={t('buttonLabelPh')} />
        <div className="sm:col-span-2">
          <Field label={t('successMessage')} value={v.success_message ?? ''} onChange={(x) => set('success_message', x)} disabled={!canEdit} max={300} placeholder={t('successMessagePh')} />
        </div>
        <Toggle label={t('askEmail')} checked={v.ask_email} onChange={(x) => set('ask_email', x)} disabled={!canEdit} />
        <Toggle label={t('askMessage')} checked={v.ask_message} onChange={(x) => set('ask_message', x)} disabled={!canEdit} />
      </section>

      {/* What happens to each enquiry */}
      <section className="space-y-3">
        <Label>{t('afterTitle')}</Label>
        <div className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t('welcome')}</span>
          <select value={welcomeKey} disabled={!canEdit} onChange={(e) => pickTemplate(e.target.value)} className={selectClass}>
            <option value="">{t('noWelcome')}</option>
            {templates.map((x) => (
              <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language ?? 'en_US'}`}>
                {x.name} ({x.language})
              </option>
            ))}
          </select>
          {v.welcome_variables.map((val, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="w-12 text-xs text-muted-foreground">{`{{${i + 1}}}`}</span>
              <Input
                value={val}
                disabled={!canEdit}
                onChange={(e) => set('welcome_variables', v.welcome_variables.map((x, j) => (j === i ? e.target.value : x)))}
                className="h-8 bg-muted"
              />
            </div>
          ))}
          {v.welcome_template_name && <p className="text-xs text-muted-foreground">{t.raw('variablesHint')}</p>}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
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
            <span className="text-xs text-muted-foreground">{t('sequence')}</span>
            <select
              value={v.followup_sequence_id ?? ''}
              disabled={!canEdit}
              onChange={(e) => set('followup_sequence_id', e.target.value || null)}
              className={selectClass}
            >
              <option value="">{t('noSequence')}</option>
              {sequences.map((x) => (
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
              max={5000}
              value={v.daily_limit}
              disabled={!canEdit}
              onChange={(e) => set('daily_limit', Math.max(1, Math.min(5000, Number(e.target.value) || 1)))}
              className="h-9 bg-muted"
            />
          </div>
          <Toggle label={t('enabled')} checked={v.enabled} onChange={(x) => set('enabled', x)} disabled={!canEdit} />
        </div>
        <p className="text-xs text-muted-foreground">{t('spamNote')}</p>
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

function Field(props: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  max?: number;
  placeholder?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label>{props.label}</Label>
      <Input
        value={props.value}
        maxLength={props.max}
        placeholder={props.placeholder}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
        className="h-9 bg-muted"
      />
    </div>
  );
}

function Toggle(props: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
      <span className="text-foreground">{props.label}</span>
      <Switch checked={props.checked} onCheckedChange={props.onChange} disabled={props.disabled} />
    </label>
  );
}
