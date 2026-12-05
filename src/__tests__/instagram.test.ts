import { describe, it, expect } from "vitest";
import { instagramUrl, normaliseInstagramHandle } from "@/lib/instagram";

describe("normaliseInstagramHandle", () => {
  it.each([
    ["apexendurance", "apexendurance"],
    ["@ApexEndurance", "apexendurance"],
    ["  @apex.endurance_au  ", "apex.endurance_au"],
    ["instagram.com/apexendurance", "apexendurance"],
    ["https://www.instagram.com/ApexEndurance/", "apexendurance"],
    ["https://instagram.com/apexendurance?igsh=abc123", "apexendurance"],
    ["http://m.instagram.com/apexendurance/reels/", "apexendurance"],
    ["instagr.am/apexendurance", "apexendurance"],
  ])("reads %j as %j", (input, handle) => {
    expect(normaliseInstagramHandle(input)).toEqual({ ok: true, handle });
  });

  it.each(["", "   ", null, undefined])("treats %j as cleared", (input) => {
    expect(normaliseInstagramHandle(input)).toEqual({ ok: true, handle: null });
  });

  it.each([
    "bad handle!",
    "apex-endurance",
    "a".repeat(31),
    "https://www.instagram.com/",
    "https://example.com/apexendurance",
    "@",
  ])("rejects %j", (input) => {
    expect(normaliseInstagramHandle(input)).toEqual({ ok: false });
  });
});

describe("instagramUrl", () => {
  it("links to the profile", () => {
    expect(instagramUrl("apexendurance")).toBe("https://www.instagram.com/apexendurance/");
  });
});
