import { test, expect } from "@playwright/test";

const PROD_HOST = "startlineau.com";

const asProduction = (host = PROD_HOST) => ({ headers: { Host: host } });

const WAITLIST_FOOTER = 'aria-label="Legal"';
const SITE_NAV = 'aria-label="Toggle menu"';

test.describe("production waitlist gate", () => {
  test("keeps the athlete homepage on the waitlist", async ({ request }) => {
    const res = await request.get("/", asProduction());

    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).toContain("Cross the start line");
    expect(html).toContain(WAITLIST_FOOTER);
    expect(html).toContain('href="mailto:admin@startlineau.com"');
    expect(html).not.toContain(SITE_NAV);
  });

  test("gates the rest of the athlete site, not only the homepage", async ({ request }) => {
    for (const path of ["/events", "/events/seed-event-001", "/about", "/faq"]) {
      const res = await request.get(path, asProduction());
      expect(res.status(), path).toBe(200);
      const html = await res.text();
      expect(html, path).toContain("Cross the start line");
      expect(html, path).not.toContain(SITE_NAV);
    }
  });

  test("gates the www hostname too", async ({ request }) => {
    const res = await request.get("/events", asProduction("www.startlineau.com"));

    expect(res.status()).toBe(200);
    expect(await res.text()).toContain("Cross the start line");
  });

  test("gates the organiser and admin hostnames too", async ({ request }) => {
    for (const [host, path] of [
      ["organiser.startlineau.com", "/"],
      ["organiser.startlineau.com", "/organiser/dashboard"],
      ["admin.startlineau.com", "/admin/dashboard"],
    ] as const) {
      const res = await request.get(path, asProduction(host));
      expect(res.status(), `${host}${path}`).toBe(200);
      const html = await res.text();
      expect(html, `${host}${path}`).toContain("Cross the start line");
      expect(html, `${host}${path}`).not.toContain(SITE_NAV);
    }
  });

  test("keeps the admin sign-in page reachable", async ({ request }) => {
    const res = await request.get("/admin/login", asProduction("admin.startlineau.com"));

    expect(res.status()).toBe(200);
    expect(await res.text()).not.toContain("Cross the start line");
  });

  test("serves the legal pages in their waitlist layout", async ({ request }) => {
    for (const [path, heading] of [
      ["/terms", "Terms of Service"],
      ["/privacy", "Privacy Policy"],
      ["/cookies", "Cookie Policy"],
    ] as const) {
      const res = await request.get(path, asProduction());
      expect(res.status(), path).toBe(200);
      const html = await res.text();
      expect(html, path).toContain(heading);
      expect(html, path).toContain(WAITLIST_FOOTER);
      expect(html, path).not.toContain(SITE_NAV);
    }
  });

  test("does not swallow callers that cannot sign in", async ({ request }) => {
    const res = await request.post("/api/stripe/webhook", asProduction());

    expect(res.status()).not.toBe(200);
    expect(await res.text()).not.toContain("Cross the start line");
  });

  test("leaves the waitlist itself reachable", async ({ request }) => {
    const res = await request.get("/waitlist", asProduction());

    expect(res.status()).toBe(200);
    expect(await res.text()).toContain("Cross the start line");
  });

  test("keeps the site open where all portals share a host", async ({ request }) => {
    const res = await request.get("/about");

    expect(res.status()).toBe(200);
    const html = await res.text();
    expect(html).not.toContain(WAITLIST_FOOTER);
    expect(html).toContain(SITE_NAV);
  });
});
