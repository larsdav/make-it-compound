"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateProfile, saveTimezone } from "@/app/(app)/actions";
import { validateRequired, validateHouseholdSize, hasErrors } from "@/lib/form-validation";
import Input from "@/components/ui/Input";
import CurrencyInput from "@/components/ui/CurrencyInput";
import Combobox from "@/components/ui/Combobox";
import Button from "@/components/ui/Button";
import Alert from "@/components/ui/Alert";
import Card from "@/components/ui/Card";
import AvatarUpload from "@/components/app/AvatarUpload";
import type { ComboboxOption } from "@/components/ui/Combobox";
import { toastActionError } from "@/lib/errors/stale-deployment";
import { logClientError } from "@/lib/log-client";

// ── Timezone options ──────────────────────────────────────────────────────────
// Derived from Intl.supportedValuesOf at build time would be ideal but that API
// isn't available in all environments yet. This covers the ~400 IANA canonical
// zones most relevant to consumers; the auto-detect (TimezoneSync) covers the
// rest silently.
const TZ_OPTIONS: ComboboxOption[] = (() => {
  const raw = [
    "Africa/Abidjan","Africa/Accra","Africa/Addis_Ababa","Africa/Algiers",
    "Africa/Asmara","Africa/Bamako","Africa/Bangui","Africa/Banjul",
    "Africa/Bissau","Africa/Blantyre","Africa/Brazzaville","Africa/Bujumbura",
    "Africa/Cairo","Africa/Casablanca","Africa/Ceuta","Africa/Conakry",
    "Africa/Dakar","Africa/Dar_es_Salaam","Africa/Djibouti","Africa/Douala",
    "Africa/El_Aaiun","Africa/Freetown","Africa/Gaborone","Africa/Harare",
    "Africa/Johannesburg","Africa/Juba","Africa/Kampala","Africa/Khartoum",
    "Africa/Kigali","Africa/Kinshasa","Africa/Lagos","Africa/Libreville",
    "Africa/Lome","Africa/Luanda","Africa/Lubumbashi","Africa/Lusaka",
    "Africa/Malabo","Africa/Maputo","Africa/Maseru","Africa/Mbabane",
    "Africa/Mogadishu","Africa/Monrovia","Africa/Nairobi","Africa/Ndjamena",
    "Africa/Niamey","Africa/Nouakchott","Africa/Ouagadougou","Africa/Porto-Novo",
    "Africa/Sao_Tome","Africa/Tripoli","Africa/Tunis","Africa/Windhoek",
    "America/Adak","America/Anchorage","America/Anguilla","America/Antigua",
    "America/Araguaina","America/Argentina/Buenos_Aires","America/Argentina/Catamarca",
    "America/Argentina/Cordoba","America/Argentina/Jujuy","America/Argentina/La_Rioja",
    "America/Argentina/Mendoza","America/Argentina/Rio_Gallegos","America/Argentina/Salta",
    "America/Argentina/San_Juan","America/Argentina/San_Luis","America/Argentina/Tucuman",
    "America/Argentina/Ushuaia","America/Aruba","America/Asuncion","America/Atikokan",
    "America/Bahia","America/Bahia_Banderas","America/Barbados","America/Belem",
    "America/Belize","America/Blanc-Sablon","America/Boa_Vista","America/Bogota",
    "America/Boise","America/Cambridge_Bay","America/Campo_Grande","America/Cancun",
    "America/Caracas","America/Cayenne","America/Cayman","America/Chicago",
    "America/Chihuahua","America/Costa_Rica","America/Creston","America/Cuiaba",
    "America/Curacao","America/Danmarkshavn","America/Dawson","America/Dawson_Creek",
    "America/Denver","America/Detroit","America/Dominica","America/Edmonton",
    "America/Eirunepe","America/El_Salvador","America/Fort_Nelson","America/Fortaleza",
    "America/Glace_Bay","America/Godthab","America/Goose_Bay","America/Grand_Turk",
    "America/Grenada","America/Guadeloupe","America/Guatemala","America/Guayaquil",
    "America/Guyana","America/Halifax","America/Havana","America/Hermosillo",
    "America/Indiana/Indianapolis","America/Indiana/Knox","America/Indiana/Marengo",
    "America/Indiana/Petersburg","America/Indiana/Tell_City","America/Indiana/Vevay",
    "America/Indiana/Vincennes","America/Indiana/Winamac","America/Inuvik",
    "America/Iqaluit","America/Jamaica","America/Juneau","America/Kentucky/Louisville",
    "America/Kentucky/Monticello","America/Kralendijk","America/La_Paz","America/Lima",
    "America/Los_Angeles","America/Lower_Princes","America/Maceio","America/Managua",
    "America/Manaus","America/Marigot","America/Martinique","America/Matamoros",
    "America/Mazatlan","America/Menominee","America/Merida","America/Metlakatla",
    "America/Mexico_City","America/Miquelon","America/Moncton","America/Monterrey",
    "America/Montevideo","America/Montserrat","America/Nassau","America/New_York",
    "America/Nipigon","America/Nome","America/Noronha","America/North_Dakota/Beulah",
    "America/North_Dakota/Center","America/North_Dakota/New_Salem","America/Nuuk",
    "America/Ojinaga","America/Panama","America/Pangnirtung","America/Paramaribo",
    "America/Phoenix","America/Port-au-Prince","America/Port_of_Spain","America/Porto_Velho",
    "America/Puerto_Rico","America/Punta_Arenas","America/Rainy_River","America/Rankin_Inlet",
    "America/Recife","America/Regina","America/Resolute","America/Rio_Branco",
    "America/Santarem","America/Santiago","America/Santo_Domingo","America/Sao_Paulo",
    "America/Scoresbysund","America/Sitka","America/St_Barthelemy","America/St_Johns",
    "America/St_Kitts","America/St_Lucia","America/St_Thomas","America/St_Vincent",
    "America/Swift_Current","America/Tegucigalpa","America/Thule","America/Thunder_Bay",
    "America/Tijuana","America/Toronto","America/Tortola","America/Vancouver",
    "America/Whitehorse","America/Winnipeg","America/Yakutat","America/Yellowknife",
    "Antarctica/Casey","Antarctica/Davis","Antarctica/DumontDUrville",
    "Antarctica/Macquarie","Antarctica/Mawson","Antarctica/McMurdo","Antarctica/Palmer",
    "Antarctica/Rothera","Antarctica/Syowa","Antarctica/Troll","Antarctica/Vostok",
    "Arctic/Longyearbyen",
    "Asia/Aden","Asia/Almaty","Asia/Amman","Asia/Anadyr","Asia/Aqtau","Asia/Aqtobe",
    "Asia/Ashgabat","Asia/Atyrau","Asia/Baghdad","Asia/Bahrain","Asia/Baku",
    "Asia/Bangkok","Asia/Barnaul","Asia/Beirut","Asia/Bishkek","Asia/Brunei",
    "Asia/Chita","Asia/Choibalsan","Asia/Colombo","Asia/Damascus","Asia/Dhaka",
    "Asia/Dili","Asia/Dubai","Asia/Dushanbe","Asia/Famagusta","Asia/Gaza",
    "Asia/Hebron","Asia/Ho_Chi_Minh","Asia/Hong_Kong","Asia/Hovd","Asia/Irkutsk",
    "Asia/Jakarta","Asia/Jayapura","Asia/Jerusalem","Asia/Kabul","Asia/Kamchatka",
    "Asia/Karachi","Asia/Kathmandu","Asia/Khandyga","Asia/Kolkata","Asia/Krasnoyarsk",
    "Asia/Kuala_Lumpur","Asia/Kuching","Asia/Kuwait","Asia/Macau","Asia/Magadan",
    "Asia/Makassar","Asia/Manila","Asia/Muscat","Asia/Nicosia","Asia/Novokuznetsk",
    "Asia/Novosibirsk","Asia/Omsk","Asia/Oral","Asia/Phnom_Penh","Asia/Pontianak",
    "Asia/Pyongyang","Asia/Qatar","Asia/Qostanay","Asia/Qyzylorda","Asia/Riyadh",
    "Asia/Sakhalin","Asia/Samarkand","Asia/Seoul","Asia/Shanghai","Asia/Singapore",
    "Asia/Srednekolymsk","Asia/Taipei","Asia/Tashkent","Asia/Tbilisi","Asia/Tehran",
    "Asia/Thimphu","Asia/Tokyo","Asia/Tomsk","Asia/Ulaanbaatar","Asia/Urumqi",
    "Asia/Ust-Nera","Asia/Vientiane","Asia/Vladivostok","Asia/Yakutsk",
    "Asia/Yangon","Asia/Yekaterinburg","Asia/Yerevan",
    "Atlantic/Azores","Atlantic/Bermuda","Atlantic/Canary","Atlantic/Cape_Verde",
    "Atlantic/Faroe","Atlantic/Madeira","Atlantic/Reykjavik","Atlantic/South_Georgia",
    "Atlantic/St_Helena","Atlantic/Stanley",
    "Australia/Adelaide","Australia/Brisbane","Australia/Broken_Hill",
    "Australia/Darwin","Australia/Eucla","Australia/Hobart","Australia/Lindeman",
    "Australia/Lord_Howe","Australia/Melbourne","Australia/Perth","Australia/Sydney",
    "Europe/Amsterdam","Europe/Andorra","Europe/Astrakhan","Europe/Athens",
    "Europe/Belgrade","Europe/Berlin","Europe/Bratislava","Europe/Brussels",
    "Europe/Bucharest","Europe/Budapest","Europe/Busingen","Europe/Chisinau",
    "Europe/Copenhagen","Europe/Dublin","Europe/Gibraltar","Europe/Guernsey",
    "Europe/Helsinki","Europe/Isle_of_Man","Europe/Istanbul","Europe/Jersey",
    "Europe/Kaliningrad","Europe/Kiev","Europe/Kirov","Europe/Lisbon",
    "Europe/Ljubljana","Europe/London","Europe/Luxembourg","Europe/Madrid",
    "Europe/Malta","Europe/Mariehamn","Europe/Minsk","Europe/Monaco",
    "Europe/Moscow","Europe/Nicosia","Europe/Oslo","Europe/Paris",
    "Europe/Podgorica","Europe/Prague","Europe/Riga","Europe/Rome",
    "Europe/Samara","Europe/San_Marino","Europe/Sarajevo","Europe/Saratov",
    "Europe/Simferopol","Europe/Skopje","Europe/Sofia","Europe/Stockholm",
    "Europe/Tallinn","Europe/Tirane","Europe/Ulyanovsk","Europe/Uzhgorod",
    "Europe/Vaduz","Europe/Vatican","Europe/Vienna","Europe/Vilnius",
    "Europe/Volgograd","Europe/Warsaw","Europe/Zagreb","Europe/Zaporozhye",
    "Europe/Zurich",
    "Indian/Antananarivo","Indian/Chagos","Indian/Christmas","Indian/Cocos",
    "Indian/Comoro","Indian/Kerguelen","Indian/Mahe","Indian/Maldives",
    "Indian/Mauritius","Indian/Mayotte","Indian/Reunion",
    "Pacific/Apia","Pacific/Auckland","Pacific/Bougainville","Pacific/Chatham",
    "Pacific/Chuuk","Pacific/Easter","Pacific/Efate","Pacific/Enderbury",
    "Pacific/Fakaofo","Pacific/Fiji","Pacific/Funafuti","Pacific/Galapagos",
    "Pacific/Gambier","Pacific/Guadalcanal","Pacific/Guam","Pacific/Honolulu",
    "Pacific/Kiritimati","Pacific/Kosrae","Pacific/Kwajalein","Pacific/Majuro",
    "Pacific/Marquesas","Pacific/Midway","Pacific/Nauru","Pacific/Niue",
    "Pacific/Norfolk","Pacific/Noumea","Pacific/Pago_Pago","Pacific/Palau",
    "Pacific/Pitcairn","Pacific/Pohnpei","Pacific/Port_Moresby","Pacific/Rarotonga",
    "Pacific/Saipan","Pacific/Tahiti","Pacific/Tarawa","Pacific/Tongatapu",
    "Pacific/Wake","Pacific/Wallis",
    "UTC",
  ];
  return raw.map((tz) => ({ value: tz, label: tz.replace(/_/g, " ") }));
})();

// ── helpers ───────────────────────────────────────────────────────────────────

/** cents → dollar string for the updateProfile action ("5000.00" or ""). */
function centsToStr(c: number | null): string {
  if (c == null) return "";
  return (c / 100).toFixed(2);
}

// ── types ─────────────────────────────────────────────────────────────────────

interface Props {
  fullName: string | null;
  householdSize: number | null;
  monthlyIncomeCents: number | null;
  pretax401kCents: number | null;
  pretaxMatchCents: number | null;
  pretaxHsaCents: number | null;
  grossIncomeCents: number | null;
  email: string;
  /** IANA timezone string already stored in the profile (may be null). */
  preferredTimezone?: string | null;
  /** Current avatar R2 key, if any — rendered in the identity card above the form fields. */
  avatarKey?: string | null;
}

type FieldErrors = {
  full_name: string | null;
  household_size: string | null;
  monthly_income: string | null;
  pretax_401k: string | null;
  pretax_match: string | null;
  pretax_hsa: string | null;
  gross_income: string | null;
};

const NO_ERRORS: FieldErrors = {
  full_name: null, household_size: null, monthly_income: null,
  pretax_401k: null, pretax_match: null, pretax_hsa: null, gross_income: null,
};

// ── component ─────────────────────────────────────────────────────────────────

export default function SettingsForm({
  fullName, householdSize, monthlyIncomeCents,
  pretax401kCents, pretaxMatchCents, pretaxHsaCents, grossIncomeCents,
  email, preferredTimezone, avatarKey = null,
}: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [serverError, setServerError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>(NO_ERRORS);

  const [fullNameVal, setFullNameVal] = useState(fullName ?? "");
  const [householdVal, setHouseholdVal] = useState(householdSize ? String(householdSize) : "");

  // CurrencyInput stores cents; submit action expects dollar string.
  const [incomeCents, setIncomeCents] = useState<number | null>(monthlyIncomeCents ?? null);
  const [k401Cents, setK401Cents]     = useState<number | null>(pretax401kCents ?? null);
  const [matchCents, setMatchCents]   = useState<number | null>(pretaxMatchCents ?? null);
  const [hsaCents, setHsaCents]       = useState<number | null>(pretaxHsaCents ?? null);
  const [grossCents, setGrossCents]   = useState<number | null>(grossIncomeCents ?? null);

  // Timezone — auto-detected by TimezoneSync; also manually editable here.
  const [timezone, setTimezone] = useState<string>(preferredTimezone ?? "");

  function clearErr(k: keyof FieldErrors) {
    setFieldErrors((f) => ({ ...f, [k]: null }));
  }

  function validate(): FieldErrors {
    return {
      full_name: validateRequired(fullNameVal, "Full name"),
      household_size: validateHouseholdSize(householdVal),
      // Dollar amounts: these are optional numeric fields. The action validates
      // the 2dp format; we only need to check they're positive numbers when
      // provided.
      monthly_income: null,
      pretax_401k: null,
      pretax_match: null,
      pretax_hsa: null,
      gross_income: null,
    };
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const errors = validate();
    setFieldErrors(errors);
    if (hasErrors(errors)) return;

    setSaving(true);
    setSaved(false);
    setServerError("");

    // Fire timezone save in parallel (best-effort, separate action).
    if (timezone) {
      void saveTimezone(timezone).catch((err) => {
        // Best-effort and parallel to the profile save — the timezone re-syncs
        // on the next portal load (TimezoneSync), so this never blocks or toasts.
        logClientError("settings.timezone_save_failed", err, { module: "app.settings-form" });
      });
    }

    let result: Awaited<ReturnType<typeof updateProfile>>;
    try {
      result = await updateProfile({
        full_name: fullNameVal,
        household_size: householdVal,
        monthly_income: centsToStr(incomeCents),
        pretax_401k: centsToStr(k401Cents),
        pretax_match: centsToStr(matchCents),
        pretax_hsa: centsToStr(hsaCents),
        gross_income: centsToStr(grossCents),
      });
    } catch (err) {
      setSaving(false);
      const msg = "Couldn't reach the server. Check your connection and try again.";
      setServerError(toastActionError(err, msg));
      return;
    }
    setSaving(false);
    if (result.error) {
      if ("fieldErrors" in result && result.fieldErrors) {
        setFieldErrors((prev) => ({ ...prev, ...result.fieldErrors }));
      }
      toast.error(result.error);
      setServerError(result.error);
      return;
    }
    toast.success("Profile saved");
    setSaved(true);
    router.refresh();
    setTimeout(() => setSaved(false), 3000);
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate aria-label="Profile settings">
      {/* ── Identity ──────────────────────────────────────────────────────────
          Avatar, name, email, household + take-home income, and timezone —
          the "who you are / how we reach you" basics. Financial-planning
          inputs (401k/match/HSA/gross income) live in their own card below. */}
      <Card bordered className="p-6 space-y-5">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Profile</h2>

        <div className="pb-5 border-b border-stone-100 dark:border-white/8">
          <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/65 uppercase tracking-wider mb-2">Picture</p>
          <AvatarUpload currentAvatarKey={avatarKey} email={email} fullName={fullName} />
        </div>

        <div className="pb-5 border-b border-stone-100 dark:border-white/8">
          <p className="text-xs font-semibold text-gray-600 dark:text-ink-50/65 uppercase tracking-wider mb-1">Email</p>
          <p className="text-sm text-brand-black dark:text-ink-50">{email}</p>
        </div>

        <Input
          id="sf-full-name"
          name="full_name"
          type="text"
          label="Full Name"
          value={fullNameVal}
          onChange={e => { setFullNameVal(e.target.value); clearErr("full_name"); }}
          placeholder="Jane Smith"
          maxLength={100}
          autoComplete="name"
          aria-required="true"
          error={fieldErrors.full_name ?? undefined}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            id="sf-household"
            name="household_size"
            type="text"
            inputMode="numeric"
            label="Household Size"
            value={householdVal}
            onChange={e => { setHouseholdVal(e.target.value); clearErr("household_size"); }}
            placeholder="2"
            autoComplete="off"
            error={fieldErrors.household_size ?? undefined}
          />
          <CurrencyInput
            id="sf-income"
            name="monthly_income"
            label="Monthly Take-Home Income"
            valueCents={incomeCents}
            onChangeCents={(c) => { setIncomeCents(c); clearErr("monthly_income"); }}
            placeholder="5,000.00"
            hint="After taxes, optional"
            error={fieldErrors.monthly_income ?? undefined}
          />
        </div>

        {/* ── Timezone ────────────────────────────────────────────────────────
            The auto-detect component (TimezoneSync) silently writes the
            browser timezone on every login; this picker lets power users
            override it. Only shown/saved when the user actively selects a
            value. */}
        <Combobox
          id="sf-timezone"
          label="Timezone"
          value={timezone}
          onChange={setTimezone}
          options={TZ_OPTIONS}
          placeholder="Auto-detected (change if needed)"
          hint="Used for billing dates, recurring alerts, and report timing."
        />
      </Card>

      {/* ── Complete your paycheck ──────────────────────────────────────────
          Pre-paycheck saving (401k / match / HSA) never lands in your bank, so
          a cash-flow-only view misses it. Its own card so it reads as an
          optional, clearly-scoped add-on rather than more required profile
          fields — still part of the same submit as the card above. */}
      <Card bordered className="p-6">
        <h2 className="text-sm font-bold text-brand-black dark:text-ink-50">Complete Your Paycheck</h2>
        <p className="text-xs text-gray-500 dark:text-ink-50/65 mt-1 mb-4">
          Grab your latest paystub — these pre-tax amounts never hit your bank account, so we
          can&apos;t see them automatically. Adding them reveals your true savings rate and a
          sharper path to financial independence. All optional, monthly.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <CurrencyInput
            id="sf-401k"
            name="pretax_401k"
            label="401(k) / 403(b)"
            valueCents={k401Cents}
            onChangeCents={(c) => { setK401Cents(c); clearErr("pretax_401k"); }}
            placeholder="600.00"
            hint="Your contribution per month"
            error={fieldErrors.pretax_401k ?? undefined}
          />
          <CurrencyInput
            id="sf-match"
            name="pretax_match"
            label="Employer Match"
            valueCents={matchCents}
            onChangeCents={(c) => { setMatchCents(c); clearErr("pretax_match"); }}
            placeholder="300.00"
            hint="Free money your employer adds"
            error={fieldErrors.pretax_match ?? undefined}
          />
          <CurrencyInput
            id="sf-hsa"
            name="pretax_hsa"
            label="HSA"
            valueCents={hsaCents}
            onChangeCents={(c) => { setHsaCents(c); clearErr("pretax_hsa"); }}
            placeholder="200.00"
            hint="Payroll HSA contributions"
            error={fieldErrors.pretax_hsa ?? undefined}
          />
          <CurrencyInput
            id="sf-gross"
            name="gross_income"
            label="Gross Monthly Income"
            valueCents={grossCents}
            onChangeCents={(c) => { setGrossCents(c); clearErr("gross_income"); }}
            placeholder="7,500.00"
            hint="Before taxes — optional"
            error={fieldErrors.gross_income ?? undefined}
          />
        </div>
      </Card>

      {serverError && (
        <Alert variant="danger">{serverError}</Alert>
      )}

      <div className="flex items-center gap-3">
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={saving}
        >
          {saving ? "Saving…" : "Save Changes"}
        </Button>
        {saved && (
          <span className="text-sm text-brand-green font-medium" role="status" aria-live="polite">
            Saved!
          </span>
        )}
      </div>
    </form>
  );
}
