import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import nextConfig from "../next.config";

async function cacheControlFor(pathname: string) {
  const rules = (await nextConfig.headers?.()) ?? [];
  const values = rules
    .filter((rule) => getPathMatch(rule.source, { strict: true })(pathname))
    .flatMap((rule) => rule.headers)
    .filter((header) => header.key.toLowerCase() === "cache-control")
    .map((header) => header.value);
  return values.at(-1);
}

describe("next.config Cache-Control", () => {
  it.each(["/", "/login", "/signup", "/dashboard", "/inbox/123", "/settings/team", "/join/abc"])(
    "keeps %s out of shared caches",
    async (pathname) => {
      const value = await cacheControlFor(pathname);
      expect(value).toBe("private, no-store");
      expect(value).not.toMatch(/public|s-maxage|stale-while-revalidate/);
    },
  );

  it("sends no-store on API routes", async () => {
    expect(await cacheControlFor("/api/whatsapp/templates")).toBe("no-store");
  });

  it.each(["/_next/static/chunks/app.js", "/_next/image"])(
    "leaves %s to Next's own caching",
    async (pathname) => {
      expect(await cacheControlFor(pathname)).toBeUndefined();
    },
  );
});

async function headersFor(pathname: string) {
  const rules = (await nextConfig.headers?.()) ?? [];
  const out = new Map<string, string>();
  for (const rule of rules.filter((r) => getPathMatch(r.source, { strict: true })(pathname))) {
    for (const h of rule.headers) out.set(h.key.toLowerCase(), h.value);
  }
  return out;
}

describe("next.config framing", () => {
  it.each(["/", "/login", "/dashboard", "/settings", "/flows", "/follow-ups", "/i/abc", "/api/forms/abc"])(
    "%s can never be framed",
    async (pathname) => {
      const h = await headersFor(pathname);
      expect(h.get("x-frame-options")).toBe("DENY");
      expect(h.get("strict-transport-security")).toBeTruthy();
    },
  );

  it("the website form page can be embedded, and keeps the other protections", async () => {
    const h = await headersFor("/f/0123456789abcdef0123456789abcdef");
    expect(h.has("x-frame-options")).toBe(false);
    expect(h.get("content-security-policy")).toContain("frame-ancestors *");
    expect(h.get("x-content-type-options")).toBe("nosniff");
    expect(h.get("strict-transport-security")).toBeTruthy();
    expect(h.get("cache-control")).toBe("private, no-store");
  });
});
