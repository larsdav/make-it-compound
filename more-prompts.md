# Make It Compound — Additional Build Prompts

These prompts cover everything needed to go from built to fully launch-ready.
Run after the main PROMPTS.md set is complete.

---

## Run Order

| # | Prompt | When to Run |
|---|---|---|
| 1 | Testimonials Page | After you have 3+ real testimonials |
| 2 | YouTube Integration | After your YouTube channel is live |
| 3 | Social Media Link-in-Bio Page | Before announcing on Instagram/TikTok |
| 4 | Mobile QA Pass | After all pages are built |
| 5 | Email Nurture Sequence | Before lead magnet goes live |
| 6 | Blog Content Strategy | Before writing first post |
| 7 | Launch Checklist | Final step before going live |

---

## 1. Testimonials Page

```
Build a dedicated Testimonials page at /testimonials 
for Make It Compound:

Design:
- PageHero component: forest green background, 
  headline "Real Families. Real Results."
  subheadline: "Here's what happens when you 
  decide to take control of your money."

- Featured testimonial — large hero quote at the 
  top, full width forest green card, large gold 
  quotation mark, name, situation (e.g. "Paid off 
  $18k in 11 months"), avatar placeholder

- Results bar — 4 stat callouts in a horizontal 
  strip with gold numbers:
  "200+ families helped"
  "Average 3.2x savings rate increase"
  "4.9 star average rating"
  "$0 to emergency fund in 90 days (average)"
  (All placeholder — update with real numbers)

- Testimonials grid — masonry or 3 column card 
  grid with:
  - Quote
  - Name and location
  - Coaching package they used
  - Star rating (5 stars default)
  - Avatar placeholder
  Include 6 placeholder cards to show layout

- Video testimonials section — placeholder for 
  3 embedded YouTube video testimonials in a grid
  (can be hidden/commented out until videos exist)

- Before & After section — 2 column cards showing:
  Left: "Before working with Make It Compound"
  bullet points of common pain points
  Right: "After working with Make It Compound"  
  bullet points of outcomes
  Forest green background on the right side

- CTA — forest green band, headline "Ready to 
  write your own story?", gold Book a Call button

Add a link to /testimonials in the main nav 
under a "Results" or "Success Stories" label.
```

---

## 2. YouTube Integration

```
Build an automated YouTube integration for 
Make It Compound that pulls in latest videos:

1. Create lib/youtube.ts — a utility that fetches 
   the latest videos from a YouTube channel using 
   the YouTube Data API v3:
   - Function: getLatestVideos(channelId, maxResults)
   - Returns: video id, title, thumbnail, 
     published date, view count, duration
   - Cache results for 1 hour using Next.js 
     fetch cache to avoid hitting API limits
   - Use env variable YOUTUBE_API_KEY and 
     NEXT_PUBLIC_YOUTUBE_CHANNEL_ID

2. Update the Resources page "Watch & Learn" 
   section to pull real videos from the API 
   instead of placeholders — 3 videos in a grid

3. Update the Home page to show 3 latest YouTube 
   videos in a "Watch & Learn" section between 
   testimonials and the blog section:
   - Each card: thumbnail, title, duration badge, 
     view count
   - Clicking opens the video in a lightbox modal 
     using lite-youtube-embed for performance
   - "See all videos" link to YouTube channel

4. Build a dedicated /videos page:
   - PageHero: "Watch & Learn"
   - Filter bar: category tags (Budgeting, Investing, 
     Debt Payoff, Credit, Retirement)
   - Grid of all fetched videos (up to 20)
   - Each card: thumbnail, title, duration, 
     view count, category tag
   - Lightbox modal on click
   - "Subscribe on YouTube" gold CTA button 
     linking to channel

5. Add env variables needed:
   YOUTUBE_API_KEY=
   NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=

Note: YouTube Data API v3 is free for up to 
10,000 units per day — fetching videos costs 
1 unit each which is plenty for this use case.
Get an API key at console.cloud.google.com.
```

---

## 3. Social Media Link-in-Bio Page

```
Build a link-in-bio style page at /start for 
Make It Compound, optimized for Instagram and 
TikTok bio links:

Design requirements:
- Mobile-first — this page is almost always 
  viewed on a phone
- No main site header or footer
- Centered single column layout, max-width 420px
- Forest green and gold brand colors throughout

Sections:

1. Profile header
   - Circular avatar image placeholder (large, 80px)
   - Name: Make It Compound
   - Tagline: "Make everyday dollars compound 
     into lasting wealth."
   - Social icons row: Instagram, YouTube, TikTok

2. Primary CTA card — most prominent item on page
   - Gold background, dark text
   - "🎁 Free Family Budget Starter Kit"
   - Subtitle: "Download the free kit used by 
     500+ families"
   - Large tap target, full width button
   - Links to /free-budget-kit

3. Link buttons — large, full width, easy to tap, 
   rounded-2xl, with icon and label:
   - 📅 Book a Free Discovery Call → /book
   - 🎓 View Courses → /courses  
   - 💬 Work With Me → /work-with-me
   - 📖 Read the Blog → /blog
   - ▶️ Watch on YouTube → placeholder YouTube URL

4. Latest video — pull in most recent YouTube 
   video thumbnail and title, tapping opens YouTube
   Label: "Latest Video"

5. Footer — small text:
   "© Make It Compound"
   Links to /privacy and /terms

Performance notes:
- No heavy animations on this page
- Images must load fast — use next/image with 
  priority on avatar
- Page should feel instant on mobile 3G
```

---

## 4. Mobile QA Pass

```
Perform a thorough mobile QA pass on the entire 
Make It Compound site. Check and fix every page 
for the following issues:

Viewport and layout:
- No horizontal scrolling on any page at 375px 
  width (iPhone SE) or 390px (iPhone 14)
- All sections have appropriate horizontal padding 
  (minimum px-4 on mobile)
- No content overflowing its container
- Hero sections look good at mobile width — 
  text doesn't overflow, images stack correctly

Typography:
- No text smaller than 14px on mobile
- Headings scale down appropriately — h1 should 
  be no larger than text-3xl on mobile
- Line lengths are readable — not too wide or 
  too narrow
- Prose content has appropriate padding

Navigation:
- Mobile hamburger menu opens and closes correctly
- All nav links are tappable (minimum 44px touch target)
- Menu closes when a link is clicked
- Announcement bar dismisses correctly on mobile

Buttons and CTAs:
- All buttons are minimum 44px tall (touch target)
- Buttons are full width on mobile where appropriate
- CTA sections stack vertically on mobile
- No buttons or links clipped by the viewport

Cards and grids:
- 3 column grids drop to 1 column on mobile
- Cards don't have fixed widths that cause overflow
- Card content (text, images) is readable at 
  mobile size

Forms:
- Email capture forms are easy to use on mobile
- Input fields are full width on mobile
- Submit buttons are large and tappable
- Keyboard doesn't cover the submit button

Embeds:
- Calendly embed is usable on mobile
- YouTube embeds maintain aspect ratio (16:9) 
  on mobile
- No embed overflows its container

Images:
- All images use next/image with correct sizes prop
- Images don't stretch or pixelate on mobile
- Hero images with text overlays are still readable

Specific pages to check:
- Home page
- Work With Me
- Book a Call (Calendly embed especially)
- About
- Blog index and single post
- Courses
- Resources
- /free-budget-kit (conversion critical)
- /start (link-in-bio — must be perfect on mobile)
- All legal pages

Fix every issue found. After fixing, list what 
was changed and on which pages.
```

---

## 5. Email Nurture Sequence

```
Write a 7-email nurture sequence for Make It Compound 
to be set up in ConvertKit. This sequence fires 
automatically when someone downloads the Family 
Budget Starter Kit from /free-budget-kit.

For each email write:
- Subject line (and one A/B test variant)
- Preview text (90 characters max)
- Full email body in a warm, motivational, 
  conversational tone — matching the Make It 
  Compound brand voice
- One clear CTA per email

Audience: married couples in their 30s, middle-income 
families, feeling behind with money, want to get 
control but don't know where to start.

Email 1 — Immediate (trigger: form submit)
Subject: Your Family Budget Starter Kit is here 🎉
Goal: Deliver the kit, set expectations, warm welcome
Content: Deliver the download link, introduce yourself 
briefly, tell them what's coming in the next few emails, 
one quick win they can do today with the budget template

Email 2 — Day 2
Subject: The money mistake most families don't see
Goal: Provide value, establish expertise
Content: The #1 budgeting mistake (spending without 
a plan vs. having a plan), relatable story, 1 
actionable tip they can use today

Email 3 — Day 4
Subject: Our story (and why I started Make It Compound)
Goal: Build trust and connection through personal story
Content: Origin story — who you are, where you were 
financially, what changed, why you now help families. 
Human, vulnerable, real.

Email 4 — Day 7
Subject: The compound effect (it's not just for 
investing)
Goal: Teach the core philosophy of the brand
Content: Explain how small consistent financial habits 
compound over time — savings, debt payoff, investing. 
Make the brand name click for them.

Email 5 — Day 10
Subject: Are you making these 3 money mistakes?
Goal: Agitate the pain, position coaching as the solution
Content: 3 common mistakes middle-income families make 
(example: treating savings as what's left over, no 
emergency fund, no investment account). Soft intro 
to coaching at the end.

Email 6 — Day 14
Subject: I want to give you something else for free
Goal: Deliver bonus value, introduce a course or resource
Content: Share a free resource (blog post, YouTube 
video, or secondary lead magnet). Introduce the 
courses as the next step for people who want to 
go deeper.

Email 7 — Day 18
Subject: Ready to stop winging it? (honest question)
Goal: Direct ask — book a discovery call
Content: Direct, warm, no pressure. Remind them 
where they started (downloaded the kit), acknowledge 
that taking action is hard, make the offer clear 
(free 30-min discovery call, no obligation), 
address the 2 main objections (cost, time).

Format each email ready to copy into ConvertKit.
Use [First Name] personalization tag throughout.
Keep emails between 200-350 words — short enough 
to read on a phone, long enough to deliver value.
```

---

## 6. Blog Content Strategy

```
Create a blog content strategy for Make It Compound 
with the following output:

Audience: Married couples in their 30s, middle-income 
families, want to get control of their finances.

Content pillars:
1. Budgeting
2. Debt payoff
3. Saving and emergency funds
4. Investing basics
5. Retirement accounts (401k, IRA)
6. Credit scores and credit cards
7. Couples and money

Deliverables:

1. KEYWORD RESEARCH — For each content pillar 
   identify 5 target keywords that:
   - Have clear search intent from our audience
   - Are specific enough to rank for as a new site
   - Format: keyword | estimated difficulty 
     (low/medium/high) | content type 
     (how-to, list, explainer)

2. CONTENT CALENDAR — 12 blog post ideas 
   (one per month, first year) with:
   - Post title
   - Target keyword
   - Content pillar
   - Brief outline (3-5 bullet points)
   - Suggested internal links to other posts 
     or site pages
   - Lead magnet tie-in where relevant

3. PILLAR POST — Write one full-length SEO 
   optimized blog post targeting the keyword 
   "family budget template" with:
   - SEO title tag and meta description
   - H1, H2, H3 structure
   - 1200-1500 words
   - Natural internal links to /free-budget-kit, 
     /work-with-me, and /courses where relevant
   - Structured for Sanity block content schema
   - Conversational, warm tone matching the 
     Make It Compound brand voice

4. CONTENT BRIEF TEMPLATE — A reusable template 
   for briefing future blog posts including: 
   target keyword, search intent, audience, 
   outline structure, word count, internal links, 
   CTA placement, meta fields.

Save all output as a markdown file that can be 
added to the project for reference.
```

---

## 7. Launch Checklist

```
Generate a comprehensive pre-launch checklist 
for Make It Compound and check every item 
that can be verified programmatically.

For items that can be checked automatically, 
check them and report pass/fail.
For items that require manual action, list them 
clearly so they can be checked by hand.

CONTENT & COPY
- [ ] No placeholder text remaining on any page 
      (search for "lorem ipsum", "placeholder", 
      "coming soon", "TBD", "your name here")
- [ ] All email addresses are real (not @example.com)
- [ ] All URLs are real (Calendly, Teachable, 
      YouTube, social media)
- [ ] Coaching package descriptions are finalized
- [ ] Course names and descriptions are finalized
- [ ] About page has real story content
- [ ] All testimonials are real (not placeholder)
- [ ] Lead magnet kit actually exists and is 
      ready to deliver via ConvertKit

FUNCTIONALITY
- [ ] All nav links work and go to correct pages
- [ ] All CTA buttons link to correct destinations
- [ ] Lead magnet form submits and redirects 
      to /thank-you?type=kit
- [ ] Calendly embed loads correctly on /book
- [ ] /thank-you?type=kit shows kit variant
- [ ] /thank-you?type=call shows call variant
- [ ] Cookie banner appears on first visit
- [ ] Cookie banner dismisses and stays dismissed
- [ ] Announcement bar dismisses and stays dismissed
- [ ] Mobile hamburger menu opens and closes
- [ ] Blog posts load from Sanity
- [ ] Blog slugs resolve to correct posts
- [ ] 404 page shows for invalid URLs
- [ ] All legal pages are accessible and linked 
      in footer

SEO & METADATA
- [ ] Every page has a unique title tag
- [ ] Every page has a meta description
- [ ] sitemap.xml is accessible at /sitemap.xml
- [ ] robots.txt is accessible at /robots.txt
- [ ] /studio is blocked in robots.txt
- [ ] Open Graph image is set and renders correctly
- [ ] No broken canonical URLs

PERFORMANCE
- [ ] Lighthouse score 90+ on home page
- [ ] Lighthouse score 90+ on /free-budget-kit
- [ ] No console errors on any page
- [ ] All images load correctly
- [ ] No layout shift on page load (CLS score)
- [ ] Fonts load without flash of unstyled text

ANALYTICS & TRACKING
- [ ] Google Analytics firing on page load
- [ ] Lead magnet form submission tracked as 
      "lead_magnet_download" conversion event
- [ ] Cloudflare Web Analytics active
- [ ] Test event shows in GA4 DebugView

LEGAL
- [ ] Privacy Policy is live at /privacy
- [ ] Terms & Conditions live at /terms
- [ ] Cookie Policy live at /cookies
- [ ] Disclaimer live at /disclaimer
- [ ] Lead magnet form has privacy checkbox
- [ ] Footer copyright year is correct
- [ ] Legal pages reviewed (manual — lawyer review)

INTEGRATIONS
- [ ] ConvertKit form ID is real and form exists
- [ ] ConvertKit automation set up for kit download
- [ ] ConvertKit welcome email sequence active
- [ ] Calendly URL is real and calendar is set up
- [ ] Teachable URL is real
- [ ] YouTube channel URL is real
- [ ] Social media links go to real accounts

CLOUDFLARE & DEPLOYMENT
- [ ] Custom domain connected in Cloudflare Pages
- [ ] SSL certificate active (HTTPS)
- [ ] www redirect configured
- [ ] Production environment variables set 
      in Cloudflare Pages dashboard (not just .env.local)
- [ ] Build succeeds with zero errors
- [ ] No .env.local values hardcoded in source code

Print a checklist summary at the end showing 
how many items passed, failed, or need manual 
review. For any failures, show the specific 
issue and how to fix it.
```

---

## Tips

- Run prompts 4 (Mobile QA) and 7 (Launch Checklist) 
  last — they are QA passes that catch issues 
  introduced by earlier prompts
- Prompt 5 (Email Sequence) is run in Claude.ai 
  chat, not Claude Code — it produces copy, 
  not code
- Prompt 6 (Blog Content Strategy) can be run 
  in either Claude.ai or Claude Code — if run 
  in Claude Code it will save the output as a 
  markdown file in the project
- Prompt 2 (YouTube Integration) requires a 
  Google Cloud account and YouTube Data API v3 
  key — get that set up before running
- Have real testimonials, real social URLs, and 
  real ConvertKit/Calendly accounts set up before 
  running prompt 7 (Launch Checklist) or it will 
  flag everything as failed