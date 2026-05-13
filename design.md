# Make It Compound — Claude Code Build Prompts

Run these in order, one at a time. Commit after each one works before moving to the next.

---

## Run Order

| # | Prompt | Priority |
|---|---|---|
| 1 | Design System | Everything else builds on this |
| 2 | Home Page | First impression, sets the tone |
| 3 | Work With Me | Primary money page |
| 4 | Book a Call | Primary conversion page |
| 5 | About | Trust builder |
| 6 | Lead Magnet Landing Page | Email list growth |
| 7 | Lead Magnet Site Integration | Wire it into the rest of the site |
| 8 | Courses | Revenue page |
| 9 | Resources | SEO + email capture |
| 10 | Blog | Long term SEO engine |
| 11 | Contact / FAQ | Objection handling |
| 12 | SEO + Metadata | Before any real traffic |
| 13 | Thank You Page | Completes the funnel |
| 14 | Performance + Analytics | Before launch |
| 15 | 404 Page | Polish before launch |

---

## 1. Global Design System
> Run this first before building any pages.

```
Before building any pages, set up a global design 
system for Make It Compound:

Create the following shared files:

1. lib/constants.ts — brand colors, fonts, site name, 
   tagline, social links, nav links, Calendly URL, 
   Teachable URL, ConvertKit form ID, lead magnet URL 
   (/free-budget-kit)

2. components/ui/Button.tsx — variants: primary (gold), 
   secondary (outline green), ghost. Sizes: sm, md, lg.

3. components/ui/Card.tsx — base card with shadow-sm, 
   rounded-2xl, white background

4. components/ui/SectionHeading.tsx — centered or left 
   aligned heading with optional gold underline accent 
   and subtitle

5. components/ui/Badge.tsx — small pill for category 
   tags, gold and green variants

6. components/ui/Avatar.tsx — circular image with 
   fallback initials

7. components/layout/AnnouncementBar.tsx — slim 
   dismissable bar that sits above the header:
   - Forest green background, gold text
   - Text: "Free Download: The Family Budget Starter Kit →"
   - Links to /free-budget-kit
   - Dismissable with X button, state saved to 
     localStorage so it stays dismissed on reload

8. components/layout/Header.tsx — sticky, logo left, 
   nav center, Book a Call CTA right, mobile hamburger menu.
   Renders below AnnouncementBar.

9. components/layout/Footer.tsx — 4 column grid: 
   logo+tagline, quick links, resources (include 
   "Free Family Budget Starter Kit" link to 
   /free-budget-kit), social icons. Warm off-white 
   background.

10. components/layout/PageHero.tsx — reusable hero 
    with forest green background, headline, subtitle, 
    optional CTA buttons, optional image slot

11. components/shared/LeadMagnetCard.tsx — reusable 
    lead magnet CTA card used in blog sidebar and 
    throughout the site:
    - Forest green background, white text
    - Headline: "Free Download"
    - Subheading: "The Family Budget Starter Kit"
    - Description: "The exact framework we use to help 
      families take control of their money"
    - Gold CTA button: "Get the Free Kit"
    - Links to /free-budget-kit

12. components/shared/LeadMagnetInline.tsx — mid-content 
    banner version of the lead magnet CTA:
    - Light green surface background #F0F7F4
    - Gold left border accent
    - Text: "Enjoying this? Grab the free Family Budget 
      Starter Kit and put it into practice today"
    - Gold CTA button: "Download Free Kit"
    - Links to /free-budget-kit

13. app/layout.tsx — wire up AnnouncementBar, Header 
    and Footer, set background to #FAF8F4, add Google 
    Fonts (Inter for body, optional serif for headings)

Color tokens to use throughout:
- Forest green: #085041
- Gold: #EF9F27  
- Off-white: #FAF8F4
- Warm black: #1A1A18
- White: #FFFFFF
- Light green surface: #F0F7F4
```

---

## 2. Home Page

```
Redesign the Make It Compound home page with a premium, 
warm, and motivational feel using the design system 
already in place.

Sections to build:

1. Hero — full width, forest green background, large 
   headline, tagline "Make everyday dollars compound 
   into lasting wealth", two CTA buttons (Book a Call 
   in gold, View Courses in outline), below the buttons 
   add a smaller ghost style link: "Or grab the free 
   Family Budget Starter Kit →" linking to 
   /free-budget-kit. Warm lifestyle image placeholder 
   right side.

2. Trust bar — simple row of social proof stats: 
   "200+ families helped", "4.9 star rating", 
   "5 years experience"

3. How It Works — 3 step section with icons and 
   short descriptions: Learn, Plan, Compound

4. Featured In / As Seen On bar — placeholder logos

5. Testimonials — 3 card grid with quote, name, 
   and avatar placeholder

6. Courses preview — 2-3 course cards linking 
   to /courses

7. Latest from the blog — 3 most recent post cards 
   from Sanity

8. CTA section — forest green background, bold 
   headline, gold Book a Call button, below it add: 
   "Not ready yet? Start with the free kit →" as a 
   gold text link to /free-budget-kit

Make it feel like a premium coaching brand, 
not a generic finance site. Warm, human, confident.
```

---

## 3. Work With Me

```
Build the Work With Me page for Make It Compound:

- Hero: forest green background, headline about 
  personalized financial coaching
- 3 coaching package cards with gold accent borders:
  1. Clarity Call — single session, discovery
  2. 90 Day Coaching — ongoing weekly sessions  
  3. Family Financial Plan — comprehensive package
- Each card: name, short description, what's included 
  as a checklist, and "Get Started" CTA (no prices — 
  invoice handled separately)
- "Is this for you?" section — 3 column list of who 
  this is a great fit for
- Process section — 4 steps from inquiry to results
- Testimonials — 2 featured quotes in forest green cards
- Final CTA — Book a discovery call
```

---

## 4. Book a Call

```
Build the Book a Call page for Make It Compound:

- Simple, focused layout — no distractions
- Short warm headline and 2-3 sentence description 
  of what to expect on the call
- Calendly inline embed widget centered on the page
  using this placeholder URL: https://calendly.com/makeitcompound
- Below the embed: 3 trust signals with icons — 
  "No pressure", "30 minutes", "Free discovery call"
- Keep the page forest green header, white body
```

---

## 5. About

```
Build the About page for Make It Compound:

- Hero: warm headline "I've Been Where You Are"
  with large portrait image placeholder right side
- Origin story section — 2 column layout, text left, 
  image right, conversational tone
- Credentials/values bar — 4 icons with short labels
- "Who I help" section — description of target 
  audience (married couples in their 30s, middle-income 
  families) with warm empathetic tone
- Mission statement — large pull quote styled in 
  forest green with gold accent: "Make everyday dollars 
  compound into lasting wealth"
- CTA — Book a call or view courses
```

---

## 6. Lead Magnet Landing Page

```
Build a standalone lead magnet landing page at 
/free-budget-kit for Make It Compound:

- No header nav — focused conversion page only, 
  show logo and a plain text link "Back to site"
- No announcement bar on this page
- Hero: bold headline "The Family Budget Starter Kit"
  subheadline about what's inside
- What's included: 4-5 bullet points with gold 
  checkmarks:
  - Monthly budget template (income, fixed, variable, 
    savings)
  - Debt payoff tracker
  - 3-month savings challenge worksheet
  - "Where does our money go?" spending audit guide
  - Bonus: the exact questions to ask before every 
    big purchase
- Email capture form: first name + email + 
  gold "Send Me the Kit" button
  (ConvertKit embed placeholder)
  On submit redirect to /thank-you?type=kit
- Social proof: "Join 500+ families who've 
  downloaded this" 
- Preview mockup: placeholder image of the kit
- Simple footer with privacy note: "No spam, ever. 
  Unsubscribe anytime."
- Forest green and gold throughout
```

---

## 7. Lead Magnet Site Integration
> Run this after home page and blog are built.

```
Add the lead magnet "The Family Budget Starter Kit" 
throughout the Make It Compound site in the following 
locations:

1. ANNOUNCEMENT BAR — confirm AnnouncementBar is 
   rendering above the header on all pages except 
   /free-budget-kit and /thank-you

2. HOME PAGE HERO — confirm the ghost CTA link 
   "Or grab the free Family Budget Starter Kit →" 
   is present below the two main buttons

3. HOME PAGE CTA SECTION — confirm the text link 
   "Not ready yet? Start with the free kit →" is 
   present below the Book a Call button

4. FOOTER — confirm "Free Family Budget Starter Kit" 
   link is present under the Resources column

5. BLOG SIDEBAR — use the LeadMagnetCard component 
   in the sidebar on every single blog post page

6. BLOG INLINE CTA — use the LeadMagnetInline 
   component after the 3rd paragraph on every 
   single blog post page

7. RESOURCES PAGE — make the lead magnet the 
   featured hero card at the top:
   - Full width, forest green background
   - Large headline, description, mockup image 
     placeholder right side
   - Gold CTA button: "Download Free Kit"
   - Email capture inline (first name + email)
   - Links to /free-budget-kit

8. 404 PAGE — add secondary text link at the bottom:
   "Or grab the free Family Budget Starter Kit 
   while you're here →" linking to /free-budget-kit

Make sure all links point to /free-budget-kit.
Keep messaging consistent: always "The Family Budget 
Starter Kit" — never shorten or change the name.
```

---

## 8. Courses

```
Build the Courses page for Make It Compound:

- Hero: headline "Learn at Your Own Pace"
- 2-3 course cards with:
  - Cover image placeholder
  - Course title and short description  
  - What you'll learn — 4 bullet points
  - "Enroll Now" gold CTA button linking to 
    Teachable (placeholder URL for now)
- "Not sure where to start?" section pointing 
  to the Book a Call page
- Student results — 3 short testimonial quotes
- FAQ accordion — 4-5 common questions about 
  the courses
```

---

## 9. Resources

```
Build the Resources page for Make It Compound:

- Hero with headline "Free Tools to Start Your 
  Financial Journey"
- Featured lead magnet hero card at the top — 
  full width, forest green background, large headline, 
  description, mockup image placeholder right side, 
  gold CTA "Download Free Kit", email capture inline 
  (first name + email), links to /free-budget-kit
- Secondary resources grid: 3-4 cards for free 
  guides/checklists (placeholders) with download CTA
- YouTube section: "Watch & Learn" — 3 embedded 
  YouTube video placeholders in a grid
- Bottom email signup section: full width forest 
  green band with ConvertKit embed placeholder
```

---

## 10. Blog

```
Build the blog index page and single post page for 
Make It Compound with the following design:

Blog index (/blog):
- Page hero with forest green background, headline 
  "Financial Clarity for Real Families"
- 3 column card grid for posts (2 col on mobile)
- Each card: cover image placeholder, category tag 
  in gold, title, excerpt, read time, and author
- Featured post at the top spanning full width
- Email signup banner mid-page: "Get our free 
  weekly money tip" with input and gold CTA button

Single post (/blog/[slug]):
- Large hero image with title overlaid
- Author bio with avatar placeholder, date, read time
- Prose body content (Tailwind prose class)
- Sidebar with: 
  - LeadMagnetCard component (from design system)
  - Related posts
  - "Work With Me" CTA card
- LeadMagnetInline component inserted after the 
  3rd paragraph of every post
- Social share buttons at the bottom
```

---

## 11. Contact / FAQ

```
Build a Contact and FAQ page for Make It Compound:

Contact section:
- Simple centered layout
- Short warm intro: "Have a question? I'd love to 
  help."
- 3 contact options as cards:
  1. Book a Call — links to /book
  2. Email — placeholder email address
  3. Follow on social — Instagram, YouTube, TikTok icons
- No contact form needed — keep it simple

FAQ section below:
- Accordion component with 8-10 questions covering:
  - Who is this for?
  - How does coaching work?
  - How much does it cost?
  - How is this different from a financial advisor?
  - Do I need to have my finances together before starting?
  - How long until I see results?
  - What if I'm in debt?
  - Do you work with couples?
- Forest green accordion headers, smooth open/close animation
```

---

## 12. SEO + Metadata

```
Add SEO and metadata to the Make It Compound site:

1. Default metadata in app/layout.tsx:
   - Title template: "Page Name | Make It Compound"
   - Default description using the tagline
   - Open Graph image placeholder
   - Twitter card meta tags
   - Canonical URL

2. Per-page metadata exports for all pages.
   For /free-budget-kit use:
   - Title: "Free Family Budget Starter Kit | Make It Compound"
   - Description focused on the download and what's inside

3. Create a sitemap.ts at app/sitemap.ts 
   that includes all static routes including 
   /free-budget-kit, plus dynamic blog post 
   slugs from Sanity

4. Create a robots.ts that blocks /studio 
   from indexing

5. Add JSON-LD structured data for:
   - Organization schema on home page
   - Person schema on about page
   - BlogPosting schema on blog posts
```

---

## 13. Thank You Page

```
Build a thank you page at /thank-you for 
Make It Compound:

- No announcement bar on this page
- Two variants handled by query param:
  ?type=kit — 
    Headline: "Your kit is on its way!"
    Message: warm confirmation, check your inbox,
    next steps for using the budget kit
  ?type=call — 
    Headline: "You're on your way!"
    Message: call is booked, how to prepare
- While you wait section: 3 links to top blog 
  posts or YouTube videos
- Follow on social CTA
- Forest green hero, warm white body
```

---

## 14. Performance + Analytics

```
Add performance and analytics setup to 
Make It Compound:

1. Install and configure next/third-parties 
   for Google Analytics (placeholder GA4 ID).
   Track /free-budget-kit form submissions as 
   a conversion event named "lead_magnet_download"

2. Add Cloudflare Web Analytics script 
   (privacy-friendly, no cookies)

3. Lazy load all Calendly and YouTube embeds 
   using next/third-parties or lite embeds

4. Add loading.tsx skeleton screens for 
   blog index and single post pages

5. Add error.tsx boundary pages for blog routes

6. Optimize all images:
   - Use next/image throughout
   - Add blur placeholder to all images
   - Set priority on above-fold hero images
```

---

## 15. 404 Page

```
Build a custom 404 page for Make It Compound:

- Warm, on-brand, not clinical
- Large "404" in forest green
- Friendly headline: "Looks like this page 
  hasn't compounded yet."
- Short message and 3 helpful links:
  Home, Blog, Book a Call
- Gold CTA button back to home
- Secondary text link below: "Or grab the free 
  Family Budget Starter Kit while you're here →"
  linking to /free-budget-kit
```

---

## Tips for Working With Claude Code

- Run one prompt at a time — don't combine them
- Commit after each prompt works: `git add . && git commit -m "add [page name]"`
- If something looks off, ask Claude Code to fix the specific component rather than re-running the whole prompt
- Ask "what's your plan before you write any code" for complex prompts to catch misunderstandings early
- Push to GitHub after each commit to auto-deploy to Cloudflare Pages