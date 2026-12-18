import { expect, it } from "vitest";
import { campaignPreview, type Brief } from "../shared/campaignPreview";

const brief: Brief = {
  permission: "documented_marketing",
  suppressed: false,
  frequencyClear: true,
  service: "target",
  locale: "uz",
  variant: "a",
  stage: "intro",
  previous: "none",
};
const scenarios: Record<Brief["stage"], Brief["previous"]> = {
  intro: "none",
  interest: "interest",
  offer: "requested_offer",
  followup: "followup_agreed",
  return: "client",
  consult: "interest",
  handoff: "interest",
};
for (const stage of Object.keys(scenarios) as Brief["stage"][]) {
  it(`only previews ${stage} on a permitted path, including RU/UZ`, () => {
    for (const service of [
      "target",
      "website",
      "telegram",
      "automation",
      "digital",
    ] as const) {
      for (const locale of ["ru", "uz"] as const) {
        const b = {
          ...brief,
          service,
          locale,
          stage,
          previous: scenarios[stage],
        };
        for (const variant of ["a", "b"] as const) {
          const draft = campaignPreview({ ...b, variant })!;
          expect(draft.previewOnly).toBe(true);
          expect(draft.text).toContain("/stop");
          expect(draft.text).not.toMatch(/гарант|kafolat|%|@/u);
          const url = new URL(draft.url);
          expect(url.origin).toBe("https://gptbot.uz");
          expect(Object.fromEntries(url.searchParams)).toEqual({
            utm_source: "tgsender",
            utm_medium: "messaging",
            utm_campaign: `v1_${service}_${stage}`,
            utm_content: `${locale}_${variant}`,
          });
        }
        for (const patch of [
          { permission: "missing" },
          { permission: "revoked" },
          { previous: "refused" },
          { suppressed: true },
          { frequencyClear: false },
          { service: "@contact" },
          { variant: "a@example.invalid" },
        ]) {
          expect(campaignPreview({ ...b, ...patch } as Brief)).toBeNull();
        }
      }
    }
  });
}
it("cannot infer consent to follow up from interest", () => {
  expect(
    campaignPreview({ ...brief, stage: "followup", previous: "interest" })
  ).toBeNull();
});
