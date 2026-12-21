'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { CheckCircle2, CreditCard, ExternalLink, Loader2, MessageCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { parseEmbeddedSignupEvent, type EmbeddedSignupFinish } from '@/lib/whatsapp/embedded-signup-event';
import { guardedFbLogin, loadFacebookSdk } from '@/lib/meta/fb-sdk';

/**
 * "Connect WhatsApp" — Meta Embedded Signup.
 *
 * Renders nothing unless the server reports the feature as enabled
 * (META_EMBEDDED_SIGNUP_CONFIG_ID set). The manual credentials form
 * below it keeps working exactly as before.
 */

type PublicConfig = {
  enabled: boolean;
  appId: string | null;
  configId: string | null;
  graphVersion: string;
  extras: Record<string, unknown>;
  coexistence?: boolean;
};

type Done = {
  display: string | null;
  registered: boolean;
  registrationError: string | null;
  paymentUrl: string;
  coexistence: boolean;
  syncOk: boolean | null;
  currency: string | null;
  currencyStatus: 'ok' | 'wrong' | 'unknown';
};

export function ConnectWhatsAppCard({
  alreadyConnected,
  onConnected,
}: {
  alreadyConnected: boolean;
  onConnected?: () => void;
}) {
  const t = useTranslations('Settings.whatsapp.connect');
  const [cfg, setCfg] = useState<PublicConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  // The popup sends its session event and the login callback separately;
  // we need both before finishing on the server.
  const sessionRef = useRef<EmbeddedSignupFinish | null>(null);
  const codeRef = useRef<string | null>(null);
  const finishingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/whatsapp/embedded-signup')
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((j: PublicConfig) => alive && setCfg(j))
      .catch(() => alive && setCfg(null));
    return () => {
      alive = false;
    };
  }, []);

  const finish = useCallback(async () => {
    const session = sessionRef.current;
    const code = codeRef.current;
    if (!session || !code || finishingRef.current) return;
    finishingRef.current = true;
    try {
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: session.wabaId,
          phone_number_id: session.phoneNumberId,
          coexistence: session.coexistence,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.saved) {
        toast.error(j.error || t('failed'));
        return;
      }
      setDone({
        display: j.display_phone_number ?? null,
        registered: Boolean(j.registered),
        registrationError: j.registration_error ?? null,
        paymentUrl: j.payment_method_url,
        coexistence: Boolean(j.coexistence),
        syncOk: j.sync ? Boolean(j.sync.contacts && j.sync.history) : null,
        currency: typeof j.currency === 'string' ? j.currency : null,
        currencyStatus:
          j.currency_status === 'ok' || j.currency_status === 'wrong' ? j.currency_status : 'unknown',
      });
      toast.success(t('connectedToast'));
      onConnected?.();
    } catch {
      toast.error(t('failed'));
    } finally {
      setBusy(false);
      finishingRef.current = false;
      sessionRef.current = null;
      codeRef.current = null;
    }
  }, [onConnected, t]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (typeof event.origin !== 'string' || !event.origin.endsWith('facebook.com')) return;
      const ev = parseEmbeddedSignupEvent(event.data);
      if (!ev) return;
      if (ev.kind === 'finish') {
        sessionRef.current = ev;
        void finish();
      } else if (ev.kind === 'cancel') {
        setBusy(false);
        toast.message(t('cancelled'));
      } else {
        setBusy(false);
        toast.error(ev.message || t('failed'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [finish, t]);

  const launch = useCallback(async () => {
    if (!cfg?.enabled || !cfg.appId || !cfg.configId) return;
    setBusy(true);
    setDone(null);
    try {
      const FB = await loadFacebookSdk(cfg.appId, cfg.graphVersion);
      guardedFbLogin(
        FB,
        {
          config_id: cfg.configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: cfg.extras,
        },
        (response) => {
          const code = response?.authResponse?.code;
          if (!code) {
            setBusy(false);
            return;
          }
          codeRef.current = code;
          void finish();
        },
        (why) => {
          setBusy(false);
          if (why === 'blocked') toast.error(t('popupBlocked'));
          else toast.message(t('cancelled'));
        },
        // Embedded Signup can take minutes inside the pop-up; only treat it as
        // abandoned well after focus returns, and the message listener may still finish.
        { abandonedAfterMs: 8000 },
      );
    } catch {
      setBusy(false);
      toast.error(t('sdkFailed'));
    }
  }, [cfg, finish, t]);

  if (!cfg?.enabled) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <MessageCircle className="size-5" />
          {t('title')}
        </CardTitle>
        <CardDescription className="text-muted-foreground">
          {alreadyConnected ? t('descConnected') : t('desc')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="text-sm text-muted-foreground list-disc pl-5 space-y-1">
          <li>{t('needFacebook')}</li>
          <li>{cfg.coexistence ? t('needNumberCoex') : t('needNumber')}</li>
          <li>{t('needCard')}</li>
        </ul>

        <Button onClick={launch} disabled={busy} className="bg-[#1877f2] hover:bg-[#166fe0] text-white">
          {busy ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
          {alreadyConnected ? t('reconnectButton') : t('button')}
        </Button>

        {done && (
          <Alert className="border-emerald-600/40">
            <CheckCircle2 className="size-4 text-emerald-500" />
            <AlertTitle>
              {done.display ? t('doneWithNumber', { number: done.display }) : t('done')}
            </AlertTitle>
            <AlertDescription className="space-y-2">
              {done.coexistence ? (
                <p>{done.syncOk === false ? t('syncFailed') : t('syncing')}</p>
              ) : null}
              {done.registrationError ? (
                <p className="text-amber-600">{t('registerFailed', { error: done.registrationError })}</p>
              ) : null}
              {done.currencyStatus === 'wrong' ? (
                <p className="text-amber-600">
                  {t('currencyWrong', { currency: done.currency ?? '' })}
                </p>
              ) : done.currencyStatus === 'unknown' ? (
                <p>{t('currencyUnknown')}</p>
              ) : null}
              <p className="flex items-start gap-2">
                <CreditCard className="size-4 mt-0.5 shrink-0" />
                <span>{t('addCard')}</span>
              </p>
              <a
                href={done.paymentUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-primary underline"
              >
                {t('addCardLink')} <ExternalLink className="size-3" />
              </a>
            </AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}
