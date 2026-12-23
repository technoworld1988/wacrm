"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Search, Send, ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CATALOG_LIMITS, type ProductPayload } from "@/lib/whatsapp/catalog";

interface Product {
  id: string;
  retailer_id: string;
  name: string;
  price: string | null;
  image_url: string | null;
  available: boolean;
}

/**
 * Send products from the client's WhatsApp catalogue: pick some, or send
 * the whole catalogue. The parent mounts it only while open, so every
 * opening starts fresh.
 */
export function ProductPicker({
  conversationId,
  onClose,
  onSend,
}: {
  conversationId: string;
  onClose: () => void;
  onSend: (payload: ProductPayload) => void;
}) {
  const t = useTranslations("Inbox.productPicker");
  const [data, setData] = useState<{ catalog_id: string | null; products: Product[] } | "error" | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [body, setBody] = useState(() => t("defaultBody"));
  const [title, setTitle] = useState(() => t("defaultTitle"));

  useEffect(() => {
    let alive = true;
    fetch(`/api/whatsapp/catalog?conversation=${conversationId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => alive && setData(j))
      .catch(() => alive && setData("error"));
    return () => {
      alive = false;
    };
  }, [conversationId]);

  const products = useMemo(() => (data && data !== "error" ? data.products : []), [data]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? products.filter((p) => p.name.toLowerCase().includes(q) || p.retailer_id.toLowerCase().includes(q)) : products;
  }, [products, query]);

  const toggle = (id: string) =>
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < CATALOG_LIMITS.maxProducts ? [...c, id] : c));

  const send = (all: boolean) => {
    if (all) onSend({ kind: "catalog", body: body.trim() });
    else {
      const byId = new Map(products.map((p) => [p.retailer_id, p.name]));
      onSend({
        kind: "products",
        body: body.trim(),
        ...(chosen.length > 1 ? { header: title.trim() } : {}),
        items: chosen.map((id) => ({ retailer_id: id, name: byId.get(id) ?? id })),
      });
    }
    onClose();
  };

  const ready = data !== null && data !== "error" && Boolean(data.catalog_id);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        {data === null ? (
          <div className="flex justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : data === "error" ? (
          <p className="py-6 text-sm text-muted-foreground">{t("loadFailed")}</p>
        ) : !data.catalog_id ? (
          <p className="py-6 text-sm text-muted-foreground">{t("notConnected")}</p>
        ) : (
          <div className="max-h-[65vh] space-y-3 overflow-y-auto">
            <div className="space-y-1.5">
              <Label htmlFor="product-body">{t("message")}</Label>
              <Textarea id="product-body" rows={2} maxLength={CATALOG_LIMITS.body} value={body} onChange={(e) => setBody(e.target.value)} className="bg-muted" />
            </div>
            {products.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("noProducts")}</p>
            ) : (
              <>
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search")} aria-label={t("search")} className="h-9 bg-muted pl-8" />
                </div>
                <ul className="divide-y divide-border rounded-md border border-border">
                  {shown.slice(0, 100).map((p) => (
                    <li key={p.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-muted">
                        <input type="checkbox" checked={chosen.includes(p.retailer_id)} onChange={() => toggle(p.retailer_id)} className="h-4 w-4 accent-primary" />
                        {p.image_url ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.image_url} alt="" referrerPolicy="no-referrer" className="h-9 w-9 rounded object-cover" />
                        ) : (
                          <span className="flex h-9 w-9 items-center justify-center rounded bg-muted">
                            <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-foreground">{p.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {[p.price, p.available ? null : t("outOfStock")].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                  {shown.length === 0 && <li className="px-3 py-4 text-sm text-muted-foreground">{t("noMatch")}</li>}
                </ul>
                {shown.length > 100 && <p className="text-xs text-muted-foreground">{t("searchMore")}</p>}
                {chosen.length > 1 && (
                  <div className="space-y-1.5">
                    <Label htmlFor="product-title">{t("listTitle")}</Label>
                    <Input id="product-title" maxLength={CATALOG_LIMITS.header} value={title} onChange={(e) => setTitle(e.target.value)} className="h-9 bg-muted" />
                  </div>
                )}
              </>
            )}
          </div>
        )}
        {ready && (
          <DialogFooter>
            <Button variant="outline" disabled={!body.trim()} onClick={() => send(true)}>
              {t("sendAll")}
            </Button>
            {products.length > 0 && (
              <Button disabled={!body.trim() || chosen.length === 0 || (chosen.length > 1 && !title.trim())} onClick={() => send(false)}>
                <Send className="mr-1 h-4 w-4" />
                {t("sendChosen", { n: chosen.length })}
              </Button>
            )}
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** How a sent product message looks in our own chat. */
export function ProductMessagePreview({ payload }: { payload: ProductPayload }) {
  const t = useTranslations("Inbox.productPicker");
  return (
    <div className="w-full max-w-[260px] overflow-hidden rounded-lg bg-card text-foreground shadow-sm ring-1 ring-border">
      <div className="px-3 py-2">
        {payload.kind === "products" && payload.header && <p className="mb-1 break-words text-sm font-semibold">{payload.header}</p>}
        <p className="whitespace-pre-wrap break-words text-sm">{payload.body}</p>
        {payload.kind === "products" && (
          <ul className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
            {payload.items.map((i) => (
              <li key={i.retailer_id} className="truncate">
                • {i.name}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex items-center justify-center gap-1.5 border-t border-border py-2 text-sm font-medium text-primary">
        <ShoppingBag className="h-3.5 w-3.5" />
        {payload.kind === "catalog" ? t("viewCatalog") : t("viewItems")}
      </div>
    </div>
  );
}
