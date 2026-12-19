'use client';

// Per-form lead settings: a different tag, welcome template or follow-up
// sequence for each Facebook lead form, falling back to the defaults above.

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { countPlaceholders } from '@/lib/followups/schedule';

type Mode = 'default' | 'none' | 'custom';
export interface FormSettings {
  form_id: string;
  form_name: string | null;
  tag_id: string | null;
  welcome_mode: Mode;
  welcome_template_name: string | null;
  welcome_template_language: string;
  welcome_variables: string[];
  followup_mode: Mode;
  followup_sequence_id: string | null;
}
type Tpl = { name: string; language: string | null; body_text: string | null };
type Opt = { id: string; name: string };

const selectClass = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';

export function LeadFormOverrides({
  forms,
  settings,
  templates,
  tags,
  sequences,
  canEdit,
  onSaved,
}: {
  forms: { form_id: string; form_name: string | null }[];
  settings: FormSettings[];
  templates: Tpl[];
  tags: Opt[];
  sequences: Opt[];
  canEdit: boolean;
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.meta');
  const [open, setOpen] = useState<string | null>(null);
  const byForm = useMemo(() => new Map(settings.map((s) => [s.form_id, s])), [settings]);

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <Label>{t('perFormTitle')}</Label>
      <p className="text-xs text-muted-foreground">{t('perFormDesc')}</p>
      <p className="text-xs text-muted-foreground">{t('answersNote')}</p>
      {forms.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('perFormEmpty')}</p>
      ) : (
        <ul className="divide-y divide-border rounded-md border border-border">
          {forms.map((f) => {
            const s = byForm.get(f.form_id);
            return (
              <li key={f.form_id} className="p-2">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 text-left text-sm"
                  onClick={() => setOpen(open === f.form_id ? null : f.form_id)}
                >
                  {open === f.form_id ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <span className="text-foreground">{f.form_name ?? f.form_id}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{s ? t('perFormCustom') : t('perFormUsesDefault')}</span>
                </button>
                {open === f.form_id && (
                  <FormEditor
                    form={f}
                    initial={s ?? null}
                    templates={templates}
                    tags={tags}
                    sequences={sequences}
                    canEdit={canEdit}
                    onSaved={onSaved}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function FormEditor({
  form,
  initial,
  templates,
  tags,
  sequences,
  canEdit,
  onSaved,
}: {
  form: { form_id: string; form_name: string | null };
  initial: FormSettings | null;
  templates: Tpl[];
  tags: Opt[];
  sequences: Opt[];
  canEdit: boolean;
  onSaved: () => void;
}) {
  const t = useTranslations('Settings.meta');
  const [tagId, setTagId] = useState(initial?.tag_id ?? '');
  // Welcome select value: 'default' | 'none' | 'name|lang'
  const [welcome, setWelcome] = useState(
    initial?.welcome_mode === 'custom' && initial.welcome_template_name
      ? `${initial.welcome_template_name}|${initial.welcome_template_language}`
      : (initial?.welcome_mode ?? 'default'),
  );
  const [vars, setVars] = useState<string[]>(initial?.welcome_variables ?? []);
  const [seq, setSeq] = useState(
    initial?.followup_mode === 'custom' && initial.followup_sequence_id
      ? initial.followup_sequence_id
      : (initial?.followup_mode ?? 'default'),
  );
  const [saving, setSaving] = useState(false);
  const byKey = useMemo(() => new Map(templates.map((x) => [`${x.name}|${x.language ?? 'en_US'}`, x])), [templates]);
  const isTemplate = welcome !== 'default' && welcome !== 'none';

  const pick = (v: string) => {
    setWelcome(v);
    const n = v === 'default' || v === 'none' ? 0 : countPlaceholders(byKey.get(v)?.body_text);
    setVars((old) => Array.from({ length: n }, (_, i) => old[i] ?? (i === 0 ? '{{first_name}}' : '')));
  };

  const send = async (body: Record<string, unknown>) => {
    setSaving(true);
    const res = await fetch('/api/meta/pages', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ form_id: form.form_id, ...body }),
    });
    setSaving(false);
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('saved'));
    onSaved();
  };

  const save = () => {
    const [name, language] = isTemplate ? welcome.split('|') : [null, 'en_US'];
    const followupMode = seq === 'default' || seq === 'none' ? seq : 'custom';
    void send({
      form_name: form.form_name,
      tag_id: tagId || null,
      welcome_mode: isTemplate ? 'custom' : welcome,
      welcome_template_name: name,
      welcome_template_language: language,
      welcome_variables: isTemplate ? vars : [],
      followup_mode: followupMode,
      followup_sequence_id: followupMode === 'custom' ? seq : null,
    });
  };

  return (
    <div className="mt-3 space-y-3 pl-5">
      <div className="space-y-1.5">
        <Label>{t('welcomeTemplate')}</Label>
        <select value={welcome} disabled={!canEdit} onChange={(e) => pick(e.target.value)} className={selectClass}>
          <option value="default">{t('useDefault')}</option>
          <option value="none">{t('noWelcome')}</option>
          {templates.map((x) => (
            <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language ?? 'en_US'}`}>
              {x.name} ({x.language})
            </option>
          ))}
        </select>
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
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>{t('tag')}</Label>
          <select value={tagId} disabled={!canEdit} onChange={(e) => setTagId(e.target.value)} className={selectClass}>
            <option value="">{t('useDefault')}</option>
            {tags.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label>{t('sequence')}</Label>
          <select value={seq} disabled={!canEdit} onChange={(e) => setSeq(e.target.value)} className={selectClass}>
            <option value="default">{t('useDefault')}</option>
            <option value="none">{t('noSequence')}</option>
            {sequences.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </div>
      </div>
      {canEdit && (
        <div className="flex gap-2">
          <Button size="sm" onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
          {initial && (
            <Button size="sm" variant="outline" disabled={saving} onClick={() => void send({ reset: true })}>
              {t('perFormReset')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
