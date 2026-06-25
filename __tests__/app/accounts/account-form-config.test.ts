import {
  editConfigForAccount,
  PROPERTY_EDIT_CONFIG,
  INVESTMENT_CONFIG,
  ADD_FORM_CONFIG,
} from "@/app/(app)/app/accounts/account-form-config";

/**
 * Regression: editing a manual account used to fall into the generic
 * type/subtype editor ("edit options for a regular account", 2026-06-25). Each
 * account kind must now resolve to its own purpose-built, locked edit form —
 * a home especially, which has no business showing the bank type/subtype maze.
 */
describe("editConfigForAccount", () => {
  it("resolves a home/property to the property form (no bank fields, value label)", () => {
    const cfg = editConfigForAccount({ type: "other", subtype: "property" });
    expect(cfg).toBe(PROPERTY_EDIT_CONFIG);
    expect(cfg.type).toBe("other");
    expect(cfg.subtype).toBe("property");
    expect(cfg.showBankFields).toBe(false);
    expect(cfg.balanceLabel).toBe("Current value");
    // The old behavior offered a free type/subtype dropdown — a locked form has
    // a single subtype, not a choice list.
    expect(cfg.subtypeChoices).toBeUndefined();
  });

  it("offers an editable address on the property form (manual homes can edit their address too)", () => {
    // Regression: a manually-valued home had NO way to edit its address — the
    // address was only reachable through the AVM (Plus) "Change address" flow
    // (2026-06-25 report). The property edit form now owns a plain address field.
    expect(PROPERTY_EDIT_CONFIG.showAddressFields).toBe(true);
    expect(editConfigForAccount({ type: "other", subtype: "property" }).showAddressFields).toBe(true);
    // Address editing is property-only — no other kind shows it.
    expect(editConfigForAccount({ type: "depository", subtype: "checking" }).showAddressFields).toBeFalsy();
    expect(editConfigForAccount({ type: "investment", subtype: "other" }).showAddressFields).toBeFalsy();
  });

  it("resolves an investment account to the investment form", () => {
    expect(editConfigForAccount({ type: "investment", subtype: "other" })).toBe(INVESTMENT_CONFIG);
  });

  it("lines each account type up to its own add-form config", () => {
    expect(editConfigForAccount({ type: "depository", subtype: "checking" }).type).toBe("depository");
    expect(editConfigForAccount({ type: "credit", subtype: "credit card" })).toBe(ADD_FORM_CONFIG.credit);
    expect(editConfigForAccount({ type: "loan", subtype: "mortgage" }).type).toBe("loan");
    expect(editConfigForAccount({ type: "other", subtype: "vehicle" })).toBe(ADD_FORM_CONFIG.vehicle);
    expect(editConfigForAccount({ type: "other", subtype: "other" })).toBe(ADD_FORM_CONFIG.other);
  });

  it("every resolved edit form is locked (never the generic editor)", () => {
    // A `config` is what flips AccountForm out of the generic type/subtype
    // dropdowns — so every kind must resolve to a defined config.
    for (const a of [
      { type: "depository", subtype: "savings" },
      { type: "credit", subtype: "credit card" },
      { type: "loan", subtype: "student" },
      { type: "investment", subtype: "other" },
      { type: "other", subtype: "property" },
      { type: "other", subtype: "vehicle" },
      { type: "other", subtype: "other" },
    ]) {
      expect(editConfigForAccount(a)).toBeDefined();
    }
  });

  it("preserves a non-standard subtype so editing doesn't silently retype the account", () => {
    // A depository "money market" isn't in the cash choice list — it must be
    // prepended, not dropped (which would re-save it as "checking").
    const cfg = editConfigForAccount({ type: "depository", subtype: "money market" });
    expect(cfg.subtypeChoices?.[0]).toEqual({ value: "money market", label: "Money Market" });
    expect(cfg.subtypeChoices?.some((c) => c.value === "checking")).toBe(true);
  });
});
