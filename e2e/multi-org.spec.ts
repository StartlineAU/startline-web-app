import { test, expect } from "@playwright/test";
import { multiOrganiserLogin } from "./helpers";

const futureDate = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

interface Membership {
  organiserId: string;
  organiserName: string;
  role: string;
}

function eventPayload(title: string, organiserId: string) {
  return {
    title,
    discipline: "running",
    eventDate: futureDate(120),
    startTime: "08:00",
    city: "Melbourne",
    state: "vic",
    format: "individual",
    level: "moderate",
    cap: 250,
    minAge: 16,
    address: "1 Test St, Melbourne VIC 3000",
    registrationType: "external",
    registrationUrl: "https://example.com/reg",
    waves: [{ label: "Entry", price: "50", closes: "", startTime: "" }],
    refundPolicy: "No refunds",
    submit: true,
    organiserId,
  };
}

test.describe("multi-org event scoping", () => {
  test("created event appears only under its scoped organiser", async ({ page }) => {
    await multiOrganiserLogin(page);

    const membershipsRes = await page.request.get("/api/organiser/memberships");
    expect(membershipsRes.ok()).toBeTruthy();
    const membershipsData = await membershipsRes.json();
    const apex    = membershipsData.memberships.find((m: Membership) => m.organiserName === "Apex Endurance Events");
    const coastal = membershipsData.memberships.find((m: Membership) => m.organiserName === "Coastal Fitness Collective");
    expect(apex).toBeTruthy();
    expect(coastal).toBeTruthy();
    expect(membershipsData.activeOrganiserId).toBe(apex.organiserId);

    const listTitles = async () => {
      const res = await page.request.get("/api/organiser/events");
      expect(res.ok()).toBeTruthy();
      return (await res.json()).map((e: { title: string }) => e.title);
    };

    const apexTitle = `E2E Iron Man Apex ${Date.now()}`;
    const createApex = await page.request.post("/api/organiser/events", {
      data: eventPayload(apexTitle, apex.organiserId),
    });
    expect(createApex.ok()).toBeTruthy();
    expect(await listTitles()).toContain(apexTitle);

    const coastalTitle = `E2E Coastal Swim ${Date.now()}`;
    const createScoped = await page.request.post("/api/organiser/events", {
      data: eventPayload(coastalTitle, coastal.organiserId),
    });
    expect(createScoped.ok()).toBeTruthy();
    expect(await listTitles()).not.toContain(coastalTitle);

    const switchRes = await page.request.post("/api/organiser/switch-org", {
      data: { organiserId: coastal.organiserId },
    });
    expect(switchRes.ok()).toBeTruthy();
    await page.reload();
    await page.waitForLoadState("networkidle");

    const afterSwitch = await (await page.request.get("/api/organiser/memberships")).json();
    expect(afterSwitch.activeOrganiserId).toBe(coastal.organiserId);

    let titles = await listTitles();
    expect(titles).toContain(coastalTitle);
    expect(titles).not.toContain(apexTitle);

    const switchBack = await page.request.post("/api/organiser/switch-org", {
      data: { organiserId: apex.organiserId },
    });
    expect(switchBack.ok()).toBeTruthy();
    titles = await listTitles();
    expect(titles).toContain(apexTitle);
    expect(titles).not.toContain(coastalTitle);
  });
});
