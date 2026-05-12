# Make It Compound — Project Context

## Business Overview
**Name:** Make It Compound  
**Type:** Personal finance coaching, education, and content  
**Audience:** Middle-income families  
**Mission:** Empower middle-income families to take control of their finances — building the knowledge, habits, and confidence to turn everyday dollars into lasting wealth.  
**Brand voice:** Motivational, energetic, approachable — not intimidating or overly corporate

## Tech Stack
| Layer | Tool |
|---|---|
| Hosting | Cloudflare Pages |
| Frontend | Next.js + Tailwind CSS |
| CMS/Blog | Sanity |
| Courses | Teachable (external) |
| Booking | Calendly (embedded) |
| Email marketing | ConvertKit or Beehiiv |
| Video | YouTube (embedded, not self-hosted) |
| Payments | Invoice via email — no payment processing on site |
| Auth | None required |
| Database | None required |

## Site Structure
```
/                  → Home (hero, mission, social proof, CTA)
/about             → Story, credentials, who you help
/blog              → SEO content, financial guides (Sanity CMS)
/resources         → Free tools, calculators, lead magnets
/courses           → Links out to Teachable
/work-with-me      → Coaching packages and what to expect
/book              → Calendly embed
```

## Content Strategy
- **YouTube** is the top-of-funnel — free educational content drives discovery
- **Blog/website** handles SEO and email capture
- **Email list** is the owned audience (ConvertKit or Beehiiv)
- **Teachable** hosts paid courses
- **Coaching calls** are the premium offer, booked via Calendly, invoiced via email

## Development Guidelines
- Keep it simple — no backend, no database, no auth needed at this stage
- Deploy via GitHub → Cloudflare Pages (automatic on push to main)
- Use Tailwind for all styling — no CSS modules or styled-components
- Use Next.js App Router (not Pages Router)
- Sanity Studio should be accessible at /studio in dev, excluded from public in prod
- YouTube videos embedded via next/third-parties or lite-youtube-embed for performance
- Calendly embedded as inline widget on /book page
- All images optimized via next/image
- Target Lighthouse score: 90+ across all metrics

## Brand
- **Primary audience:** Middle-income families
- **Tone:** Motivational and energetic — think coach in your corner, not professor at a lectern
- **Key outcome for clients:** Confidence with money
- **Content pillars:** Budgeting, investing basics, debt payoff, retirement accounts, credit

## Environment Variables Needed
```
NEXT_PUBLIC_SANITY_PROJECT_ID=
NEXT_PUBLIC_SANITY_DATASET=
SANITY_API_TOKEN=
NEXT_PUBLIC_CALENDLY_URL=
NEXT_PUBLIC_TEACHABLE_URL=
NEXT_PUBLIC_YOUTUBE_CHANNEL_ID=
```

## Out of Scope (for now)
- User accounts / login
- On-site payment processing
- Custom course platform
- Cloudflare Workers / D1 / KV
- Any backend API routes beyond Sanity webhooks