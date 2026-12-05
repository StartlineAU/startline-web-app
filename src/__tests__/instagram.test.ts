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
    ["https://www.instagram.com/stories/apexendurance/3141592653/", "apexendurance"],
    ["www.instagram.com/apex.endurance", "apex.endurance"],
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
    // A post, reel or explore link names no account: refused rather than
    // saved as "p" or "reel".
    "https://www.instagram.com/p/ABC123/",
    "instagram.com/reel/xyz",
    "instagram.com/explore/tags/running",
    // Instagram's dot rules.
    ".apex",
    "apex.",
    "apex..endurance",
  ])("rejects %j", (input) => {
    expect(normaliseInstagramHandle(input)).toEqual({ ok: false });
  });
});

describe("instagramUrl", () => {
  it("links to the profile", () => {
    expect(instagramUrl("apexendurance")).toBe("https://www.instagram.com/apexendurance/");
  });
});
