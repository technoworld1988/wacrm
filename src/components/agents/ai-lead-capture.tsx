'use client';

// AI Agents → Setup: "Collect lead details" (migration 075). The AI asks
// for these details while chatting, saves them on the contact and puts
// the lead on a sales board.

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { ClipboardCheck, Loader2, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { createClient } from '@/lib/supabase/client';
import { useCan } from '@/hooks/use-can';

interface Settings {
  configured: boolean;
  enabled: boolean;
  fields: string[];
  pipeline_id: string | null;
  stage_id: string | null;
}
type Pipeline = { id: string; name: string; pipeline_stages: { id: string; name: string; position: number }[] };

const selectClass = 'h-9 w-full rounded-md border border-border bg-muted px-2 text-sm text-foreground';

export function AiLeadCapture() {
  const t = useTranslations('Agents.leadCapture');
  const canEdit = useCan('edit-settings');
  const [s, setS] = useState<Settings | null>(null);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [newField, setNewField] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/ai/lead-capture')
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (alive && j) setS(j as Settings);
      })
      .catch(() => undefined);
    void createClient()
      .from('pipelines')
      .select('id, name, pipeline_stages(id, name, position)')
      .order('created_at')
      .then(({ data }) => {
        if (alive) setPipelines((data ?? []) as Pipeline[]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const stages = useMemo(
    () =>
      [...(pipelines.find((p) => p.id === s?.pipeline_id)?.pipeline_stages ?? [])].sort(
        (a, b) => a.position - b.position,
      ),
    [pipelines, s?.pipeline_id],
  );

  if (!s) return null;
  if (!s.configured) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-foreground">
            <ClipboardCheck className="size-5" />
            {t('title')}
          </CardTitle>
          <CardDescription>{t('needsAi')}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const addField = () => {
    const f = newField.trim();
    if (!f || s.fields.length >= 8 || s.fields.some((x) => x.toLowerCase() === f.toLowerCase())) return;
    setS({ ...s, fields: [...s.fields, f.slice(0, 40)] });
    setNewField('');
  };

  const save = async () => {
    setSaving(true);
    const res = await fetch('/api/ai/lead-capture', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: s.enabled,
        fields: s.fields,
        pipeline_id: s.pipeline_id,
        stage_id: s.pipeline_id ? s.stage_id : null,
      }),
    });
    setSaving(false);
    if (!res.ok) return toast.error(t('failed'));
    toast.success(t('saved'));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <ClipboardCheck className="size-5" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('desc')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <label className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-sm">
          <span className="text-foreground">{t('enable')}</span>
          <Switch checked={s.enabled} disabled={!canEdit} onCheckedChange={(v) => setS({ ...s, enabled: v })} />
        </label>

        <div className="space-y-2">
          <Label>{t('fields')}</Label>
          <div className="flex flex-wrap gap-2">
            {s.fields.map((f) => (
              <span
                key={f}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-3 py-1 text-sm text-foreground"
              >
                {f}
                {canEdit && s.fields.length > 1 && (
                  <button
                    type="button"
                    aria-label={t('removeField', { field: f })}
                    onClick={() => setS({ ...s, fields: s.fields.filter((x) => x !== f) })}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </span>
            ))}
          </div>
          {canEdit && s.fields.length < 8 && (
            <div className="flex gap-2">
              <Input
                value={newField}
                maxLength={40}
                placeholder={t('fieldPlaceholder')}
                onChange={(e) => setNewField(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addField();
                  }
                }}
                className="h-9 max-w-xs bg-muted"
              />
              <Button size="sm" variant="outline" onClick={addField} disabled={!newField.trim()}>
                <Plus className="size-4" />
                {t('addField')}
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t('fieldsHint')}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>{t('pipeline')}</Label>
            <select
              value={s.pipeline_id ?? ''}
              disabled={!canEdit}
              onChange={(e) => {
                const p = pipelines.find((x) => x.id === e.target.value);
                const first = [...(p?.pipeline_stages ?? [])].sort((a, b) => a.position - b.position)[0];
                setS({ ...s, pipeline_id: p?.id ?? null, stage_id: first?.id ?? null });
              }}
              className={selectClass}
            >
              <option value="">{t('noPipeline')}</option>
              {pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          {s.pipeline_id && (
            <div className="space-y-1.5">
              <Label>{t('stage')}</Label>
              <select
                value={s.stage_id ?? ''}
                disabled={!canEdit}
                onChange={(e) => setS({ ...s, stage_id: e.target.value || null })}
                className={selectClass}
              >
                {stages.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <p className="text-xs text-muted-foreground">{t('howItWorks')}</p>

        {canEdit && (
          <Button size="sm" onClick={save} disabled={saving}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {t('save')}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
