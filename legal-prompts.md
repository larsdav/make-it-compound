# Make It Compound — Legal Pages Prompts

Run these after the main site is built. Commit after each one.

---

## Run Order

| # | Prompt | Required By |
|---|---|---|
| 1 | Privacy Policy | Email collection, Cloudflare, Google Analytics |
| 2 | Terms & Conditions | Coaching services, courses, site use |
| 3 | Cookie Policy | Google Analytics, any tracking |
| 4 | Disclaimer | Financial content, coaching advice |
| 5 | Legal Footer Links | Wire all pages into the site footer |

---

## Important Note Before Running

These prompts generate placeholder legal copy as a 
starting point. Before publishing the site, have a 
lawyer review all legal pages — especially the 
disclaimer, as you are providing financial guidance.
The content here is structural scaffolding, not 
legal advice.

---

## 1. Privacy Policy

```
Build a Privacy Policy page at /privacy for 
Make It Compound:

Design:
- Simple, readable layout — no forest green hero 
  on this page, just a clean white page with a 
  slim page header showing "Privacy Policy" and 
  last updated date
- Use Tailwind prose class for body text
- Warm off-white background, warm black text
- Link back to home in the header

Content sections to include:

1. Introduction
   - Who we are: Make It Compound, financial 
     coaching for families
   - Contact email placeholder

2. Information We Collect
   - Information you give us: name, email address 
     via lead magnet form and email signup
   - Information collected automatically: IP address, 
     browser type, pages visited via Cloudflare 
     Web Analytics and Google Analytics
   - Cookies: see our Cookie Policy

3. How We Use Your Information
   - To deliver the Family Budget Starter Kit
   - To send our email newsletter (ConvertKit)
   - To improve the site via analytics
   - To respond to inquiries
   - We never sell your data to third parties

4. Email Marketing
   - Powered by ConvertKit
   - You can unsubscribe at any time via the 
     link in any email
   - Link to ConvertKit privacy policy

5. Third Party Services
   - Google Analytics (site analytics)
   - Cloudflare (hosting and analytics)
   - ConvertKit (email marketing)
   - Calendly (appointment booking)
   - Teachable (online courses)
   - Each collects data per their own privacy policies

6. Data Retention
   - We keep your email until you unsubscribe
   - Analytics data retained per Google/Cloudflare 
     default settings

7. Your Rights
   - Right to access, correct, or delete your data
   - Contact us at [placeholder email] to make 
     a request

8. Children's Privacy
   - Site not intended for children under 13

9. Changes to This Policy
   - We may update this policy, changes posted 
     on this page with updated date

10. Contact
    - Placeholder email and business name
```

---

## 2. Terms & Conditions

```
Build a Terms & Conditions page at /terms for 
Make It Compound:

Design:
- Same clean layout as Privacy Policy page
- Slim header: "Terms & Conditions" with last 
  updated date
- Tailwind prose class for body text

Content sections to include:

1. Acceptance of Terms
   - By using this site you agree to these terms

2. About Our Services
   - Make It Compound provides financial coaching, 
     educational content, and online courses
   - We are a financial coach, not a licensed 
     financial advisor, CPA, or attorney
   - See our Disclaimer for full detail

3. Coaching Services
   - Sessions are booked via Calendly
   - Payment is via invoice — due before or at 
     time of service
   - Cancellation policy: 24 hours notice required 
     for rescheduling, placeholder for no-show policy
   - Results are not guaranteed — outcomes depend 
     on client effort and circumstances

4. Online Courses
   - Sold via Teachable, subject to Teachable's 
     terms
   - Refund policy: placeholder (e.g. 14 day 
     money back guarantee — update before launch)
   - Course access is for personal use only, 
     not for redistribution

5. Free Resources
   - The Family Budget Starter Kit and other free 
     downloads are for personal use only
   - Not to be resold or redistributed

6. Intellectual Property
   - All site content, course materials, and 
     downloads are owned by Make It Compound
   - You may not reproduce or distribute without 
     written permission

7. Email List
   - By submitting your email you agree to receive 
     emails from Make It Compound
   - Unsubscribe anytime

8. Limitation of Liability
   - We are not liable for financial decisions 
     made based on our content or coaching
   - Maximum liability limited to fees paid in 
     the last 3 months

9. Governing Law
   - Placeholder: governed by the laws of 
     [state/country — fill in before launch]

10. Changes to Terms
    - We may update these terms at any time
    - Continued use of the site = acceptance

11. Contact
    - Placeholder email
```

---

## 3. Cookie Policy

```
Build a Cookie Policy page at /cookies for 
Make It Compound:

Design:
- Same clean layout as Privacy Policy
- Slim header: "Cookie Policy" with last 
  updated date
- Tailwind prose class for body text

Content sections to include:

1. What Are Cookies
   - Brief plain-English explanation

2. How We Use Cookies
   - Essential cookies: site functionality
   - Analytics cookies: Google Analytics to 
     understand site traffic and behavior
   - Third party cookies: Calendly, Teachable, 
     ConvertKit may set their own cookies

3. Cookie Table
   Display as a simple HTML table with columns:
   Cookie Name | Provider | Purpose | Duration
   Include rows for:
   - _ga | Google Analytics | Track unique visitors | 2 years
   - _gid | Google Analytics | Track sessions | 24 hours
   - __cf_bm | Cloudflare | Bot detection | 30 minutes
   - __cfruid | Cloudflare | Session identifier | Session
   - Placeholder row for ConvertKit
   - Placeholder row for Calendly

4. Managing Cookies
   - How to disable cookies in Chrome, Firefox, 
     Safari (brief with links to browser help pages)
   - Note that disabling cookies may affect 
     site functionality

5. Cloudflare Web Analytics Note
   - We also use Cloudflare Web Analytics which 
     is privacy-friendly and does not use cookies 
     or track individuals

6. Changes
   - Policy may be updated, check back for changes

7. Contact
   - Placeholder email
```

---

## 4. Disclaimer

```
Build a Disclaimer page at /disclaimer for 
Make It Compound:

Design:
- Same clean layout as other legal pages
- Slim header: "Disclaimer" with last updated date
- Tailwind prose class for body text
- Add a subtle gold left border accent box at the 
  top of the page with the most important statement 
  in slightly larger text — this is the key legal 
  protection

Content sections to include:

1. Not Financial Advice (gold accent box at top)
   - Make It Compound provides financial education 
     and coaching, not licensed financial advice
   - Content on this site, in courses, in emails, 
     and in coaching sessions is for educational 
     and informational purposes only
   - Nothing here constitutes personalized investment 
     advice, tax advice, or legal advice
   - Always consult a licensed financial advisor, 
     CPA, or attorney before making financial decisions

2. No Guarantees
   - Financial results vary based on individual 
     circumstances, effort, and market conditions
   - We do not guarantee any specific financial 
     outcome from coaching or courses
   - Testimonials reflect individual experiences 
     and are not typical results

3. Third Party Links
   - This site may link to third party sites 
     (Teachable, Calendly, etc.)
   - We are not responsible for the content or 
     practices of third party sites

4. Accuracy of Information
   - We make every effort to keep content accurate 
     and up to date
   - Financial laws, tax rules, and regulations 
     change — verify information with a professional
   - We are not liable for errors or outdated 
     information

5. Affiliate Disclosure
   - We may earn a commission from affiliate links 
     on this site at no extra cost to you
   - We only recommend products and services we 
     believe in
   - Placeholder: list any current affiliates 
     before launch

6. Contact
   - Placeholder email
```

---

## 5. Legal Footer Links + Cookie Banner

```
Update the Make It Compound site to wire in all 
legal pages and add a cookie consent banner:

1. FOOTER UPDATE — add a bottom strip below the 
   main footer content:
   - Thin divider line above it
   - Left side: "© 2025 Make It Compound. 
     All rights reserved."
   - Right side: links to Privacy Policy, 
     Terms & Conditions, Cookie Policy, Disclaimer
   - Small text, warm gray color
   - Links to /privacy, /terms, /cookies, /disclaimer

2. COOKIE CONSENT BANNER — add a cookie consent 
   banner component:
   - Appears at the bottom of the screen on first visit
   - Forest green background, white text
   - Text: "We use cookies to improve your experience 
     and analyze site traffic."
   - Two buttons: "Accept" (gold) and "Manage Preferences" 
     (ghost/outline)
   - "Manage Preferences" links to /cookies
   - Acceptance state saved to localStorage so 
     banner doesn't reappear
   - Banner should not show on /free-budget-kit 
     or /thank-you pages

3. LEAD MAGNET FORM — add a checkbox below the 
   email capture form on /free-budget-kit:
   - Unchecked by default
   - Text: "I agree to the Privacy Policy and 
     Terms & Conditions"
   - Links to /privacy and /terms inline
   - Form should not submit unless checked

4. FOOTER LEAD MAGNET PAGE — the /free-budget-kit 
   page has a simple footer with just the copyright 
   line and legal links — make sure those are 
   present and consistent with the main footer
```

---

## Tips

- Fill in placeholder email, state/country, and 
  affiliate details before going live
- Have a lawyer review all pages before launch — 
  especially the Disclaimer given the financial 
  coaching context
- Update the "last updated" date whenever you 
  make changes to any legal page
- GDPR note: if you expect visitors from the EU, 
  the cookie banner needs to block analytics cookies 
  until the user accepts — ask Claude Code to add 
  that conditional loading logic to Google Analytics