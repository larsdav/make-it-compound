import { getStaleLegalDocs } from "@/lib/legal/reaccept";
import { TERMS_VERSION, PRIVACY_VERSION, COACH_AGREEMENT_VERSION } from "@/lib/legal/versions";

describe("getStaleLegalDocs", () => {
  it("returns nothing when every stored version is current", () => {
    expect(
      getStaleLegalDocs({
        terms_version: TERMS_VERSION,
        privacy_version: PRIVACY_VERSION,
        coach_agreement_version: COACH_AGREEMENT_VERSION,
      }),
    ).toEqual([]);
  });

  it("treats NULL stored versions as not-stale (legacy rows / non-coaches)", () => {
    expect(
      getStaleLegalDocs({ terms_version: null, privacy_version: null, coach_agreement_version: null }),
    ).toEqual([]);
  });

  it("flags only the documents on a superseded version", () => {
    expect(
      getStaleLegalDocs({
        terms_version: "2000-01-01",
        privacy_version: PRIVACY_VERSION,
        coach_agreement_version: null,
      }),
    ).toEqual(["terms"]);
  });

  it("flags multiple stale documents, including the coach agreement when set", () => {
    expect(
      getStaleLegalDocs({
        terms_version: "2000-01-01",
        privacy_version: "2000-01-01",
        coach_agreement_version: "2000-01-01",
      }),
    ).toEqual(["terms", "privacy", "coachAgreement"]);
  });
});
