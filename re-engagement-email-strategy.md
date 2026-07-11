# Make It Compound — Re-engagement Sequence

> **2026-07-11 resolution note — the copy-rewrite caveat below is CLOSED.**
> An audit of the production sends found the copy concern already resolved:
>
> - **Production winback (post-cancellation day 1/7/30):** cron
>   `src/workers/cron/winback.ts` enqueues; the copy renders in the `winback`
>   case of `src/workers/queue-consumer.ts`. It is already brand voice —
>   subjects "Your Compound setup is saved" / "Quick check-in from Compound" /
>   "Still here if you need us", warm no-guilt body copy, CTA to
>   `/app/reactivate`, signed "The Compound team". No coach voice, no
>   book-a-call CTAs, no dead pre-pivot routes. **No rewrite was needed.**
> - **AI re-engagement (inactive-but-subscribed users):** the `reengage`
>   queue job renders AI-personalized copy from `lib/ai/reengage.ts` +
>   the method-specific generators in `lib/ai/summaries/*/re-engagement.ts`,
>   CTA to `/app`. Also brand voice.
> - The 2026-05-25 pivot note's copy concerns therefore apply only to the
>   drafted ConvertKit-era sequence preserved below, which **was never
>   shipped** — it is historical reference material, not production copy.
> - The **coach-acquisition re-engagement sequence** (last bullet of the
>   pivot note) is being built separately as its own workstream
>   (`coach-nurture` / coach re-engagement files) — it is not covered by
>   this document.
>
> (Closes marketing-plan Track B3, 2026-07-11.)

> **2026-06-23 platform note.** Marketing/lifecycle email is now on **Resend**,
> not ConvertKit (consolidated 2026-06-23 — ConvertKit was removed). The
> production winback emails are already cron-driven through Resend (consumer
> worker; see CLAUDE.md "Re-engagement emails are cron-driven" + Gap-5 rules).
> The "ConvertKit" platform/setup notes below are historical — if you build this
> sequence as a hands-off automation, use **Resend Broadcasts/Automations**
> targeting the `Newsletter` topic + `audience` segment (see
> specs/marketing-content-legal.md §Newsletter signup). The trigger/copy
> structure is still reusable.

> **2026-05-25 pivot note.** This sequence was written for a consumer-coaching practice that no longer exists. The brand is now a coach-first SaaS — Compound, the budgeting app for financial coaches and the clients they serve. Until the body copy is rewritten, the structure (30-day trigger → check-in → story → "where are you?" segmenting) is reusable but the CTAs and voice should change:
>
> - **Trigger:** keep the 30-day check-in, but the trigger event is "downloaded the kit and did NOT start a Compound trial" rather than "no discovery call booked."
> - **CTAs:** every `[Book a Free Discovery Call]` / `/book` link should become `[Start your free Compound trial]` → `/signup`. The end-state we want is the user inside the app, not on David's calendar.
> - **Voice:** the original copy speaks as a personal coach ("I'd love to talk", "the families I work with"). Reframe to brand voice — "Compound exists because this is hard" / "here's the tool" / "or pair it with a coach already on Compound."
> - **For Email 3's segmenting question:** keep the multi-choice format, but the "ready" answer should route to `/signup` (trial) or `/app/find-a-coach` (matched coach inside the app), not a calendar booking.
> - **Parallel sequence to build:** a coach-acquisition re-engagement — for coaches who applied at `/coaches/apply` but never picked a plan at `/coach/onboarding`. Trigger: 7 days post-approval, no `coach_subscriptions` row.

### Trigger: 30 days after Email 7 with no Compound trial started
### Platform: ConvertKit

---

## How to Set This Up in ConvertKit

Create an automation with this condition:
- Subscriber completed the kit nurture sequence AND
- Does NOT have the tag "trial-started" AND
- Wait 30 days after sequence ends
- Then enroll in this re-engagement sequence

Tag subscribers "trial-started" via the Compound
Stripe-trial webhook + Zapier (or via a hidden form
field at `/signup`) when they begin a trial — this
ensures people who already started the app don't
receive re-engagement emails.

---

## Email 1 — 30 Days After Sequence Ends

**Subject:** Still here, [First Name]
**A/B Variant:** Checking in (no agenda, promise)
**Preview text:** Just wanted to see how things are going with your finances since you grabbed the kit.

---

Hey [First Name],

No agenda with this one — I just wanted to check in.

It's been a little while since you downloaded the Family Budget Starter Kit, and I've been thinking about the families who grabbed it and wondering how things are going.

Did the budget template help? Did life get busy and the kit end up sitting untouched? Either answer is completely fine — I just want to know where you're at.

Here's what I've seen with the families I work with: most people download resources with the best intentions, get a little momentum, then hit a wall. Not because they're not motivated. Because changing money habits is hard and it's really easy to slip back into autopilot.

If that's where you are right now — I get it. And I want you to know the door is still open.

If you're ready to stop going in circles and actually build a plan that works for your family, **I'd love to have a free 30-minute conversation.**

No pressure. No pitch. Just a conversation.

**👉 [Book Your Free Discovery Call]**

And if now still isn't the right time — that's okay too. Just hit reply and tell me where you're at. I read every one.

[Your Name]
Make It Compound

---

## Email 2 — 7 Days Later

**Subject:** The family that almost waited too long
**A/B Variant:** "We kept saying we'd start next month"
**Preview text:** They had good intentions for three years. Here's what finally changed.

---

Hey [First Name],

I want to tell you about a couple I worked with — I'll call them Mike and Sarah.

They downloaded a budgeting resource a lot like the one you have. They had good intentions. They talked about getting their finances sorted "when things settled down a bit."

That was three years before they reached out to me.

In those three years they didn't make progress on their debt. They didn't start investing. They didn't build their emergency fund. Not because they couldn't — because they kept waiting for the right moment.

When we finally worked together, the first thing Mike said was: "I wish we'd done this three years ago."

I'm not sharing this to make you feel bad. I'm sharing it because I know how easy it is to stay in "I'll get to it" mode. Life is busy. There's always something more urgent.

But your finances don't pause while you wait.

The debt keeps accruing interest. The years you're not investing are years of compound growth you can't get back. The stress doesn't go away on its own.

If any part of you knows it's time to stop waiting — I'm here.

**👉 [Book a Free 30-Minute Call]**

It costs nothing and you'll walk away with clarity regardless of whether we work together.

[Your Name]
Make It Compound

---

## Email 3 — 7 Days Later

**Subject:** One question before I go quiet
**A/B Variant:** Last one from me for a while — wanted to ask this first
**Preview text:** I only want to be in your inbox if it's useful. Here's how to tell me.

---

Hey [First Name],

I'll keep this one short.

I only want to be in your inbox if what I'm sending is actually useful to you. So I want to ask one honest question:

**Where are you right now with your family's finances?**

A) Making progress — the kit helped and things are moving in the right direction
B) Stuck — I know what I should do but I'm not doing it
C) Ready — I actually want help and I'm open to a conversation
D) Not the right time — life is busy and finances are on the back burner

Just hit reply with the letter. That's it.

If it's A — amazing. Keep going. I'll keep sending you useful content.

If it's B or C — let's talk. A free 30-minute call might be exactly what you need to get unstuck. **👉 [Book here]**

If it's D — totally understood. You'll keep hearing from me with tips and resources, and when the time is right, I'll be here.

No wrong answer. I just want to make sure I'm showing up for you in a way that's actually helpful.

Talk soon,

[Your Name]
Make It Compound

---

## ConvertKit Setup Notes

**Tagging system to put in place:**

| Action | Tag to Apply |
|---|---|
| Downloads kit | kit-download |
| Starts a Compound trial | trial-started |
| Becomes a paying customer | paying |
| Applies as a coach at /coaches/apply | coach-applied |
| Replies to any email | engaged |

**After this sequence ends:**
- If still no tag "trial-started" — move to regular
  broadcast list only. Don't send another
  re-engagement sequence — respect their inbox.
- If they reply to Email 3 — tag as "engaged"
  and respond personally

**Sending cadence:**
- Email 1: 30 days after nurture sequence ends
- Email 2: 7 days after Email 1
- Email 3: 7 days after Email 2

**Links to update before going live:**
- All three emails: swap `/book` → `https://makeitcompound.com/signup`
  (the primary CTA is now "start the trial," not "book a call")

**Tone note:**
These emails are warmer and softer than the 
nurture sequence. The goal is to reopen a door, 
not push. If someone hasn't booked after 18 days 
of nurture emails the answer is almost always 
"not ready yet" — meet them there.