---
layout: post
title: "Spec-Driven Development with AI: How I Build Reliable Systems"
date: 2026-12-12
last_modified_at: 2026-12-13
author: Max Lukin
tags: [ai, software-engineering, spec-driven-development, reliability, verification, engineering-leadership]
categories: [engineering, reliability, AI]
description: "How I use AGENTS.md to turn accepted requirements into tested changes and production lessons into better reviews, with a runnable retry exercise."
published: true
---

We threw away a memory optimization that worked.

It reduced the amount of data a background job held in memory during cleanup. It also doubled the number of items we read from a shared cache and made that step **35% slower** in a local test. A different change brought peak process memory down **29%** across a longer benchmark, with the same cache operations as before.

Both changes answered the request to “use less memory.” Only one was worth taking forward.

When I work with an AI coding agent, the most valuable thing I can give it is the reasoning behind decisions like that one. What else depends on this cache? What are we promising the person waiting for a response? What result would make us throw the code away?

**I use `AGENTS.md` to scale the judgment I've developed as a principal engineer and VP of Engineering.** It puts the questions I keep asking in reviews into the repository, where another engineer or an agent can use them while a change is still cheap to reconsider.

I work in two directions. An accepted requirement tells us what to build and how to check it. A bug we missed teaches us what to ask the next time. Spec-driven development connects the two when we keep the agreement useful after the first release.

[From requirement to release](#delivery) · [The memory experiment](#memory) · [What a green suite missed](#retry) · [Try the exercise](#exercise) · [Start on your project](#start)

## From an accepted requirement to a release {#delivery}

A background job builds a fresh copy of some data in a cache. While it works, people keep reading the previous copy. Once the replacement is complete and valid, the job switches readers to it. If something goes wrong, we need a way back.

A useful requirement starts with the person using the system. **Someone opening the page during a failed refresh should still see the last complete result.** Now we have a reason to care about what the job holds in memory, when it checks the data and when it lets readers see it.

For this change, I would give the agent a brief like this one.

> Reduce peak memory while rebuilding the cache. Keep the data format, access rules, ordering, expiry and rollback behavior intact. Validate every group. Protect response time and check whether the change adds work to the shared cache.
>
> Before editing, trace one refresh from the first read to the last cleanup step. Show where the entire dataset is in memory at once. Identify the files and tests you'd change, what could get slower, and how you'd detect it. Stop for review.

There are two decisions here. The person responsible for the feature accepts the behavior users can rely on. I review the technical plan and decide which risks justify more evidence. An agent can help draft both and point out contradictions. A change to the promised behavior goes back to its owner.

### What I put in AGENTS.md

When I saw myself repeating the same instructions across tasks, I moved the recurring ones into a shared toolkit for my Rails projects. `AGENTS.md` defines the process. The toolkit also contains verification scripts and templates for the documents other people will use after delivery.

Here is the division of work on a change like this.

| What I ask the agent to do | What I review |
| --- | --- |
| Read the accepted requirement and list the behaviors that must survive. | Which assumptions need a product decision? |
| Follow the code, its callers and existing tests. Find partial fixes. | Can we reuse an existing mechanism? Who else depends on it? |
| Propose the smallest change and a test plan. | Which decisions need approval before editing? |
| Implement the approved scope and compare it with the baseline. | Does the evidence justify the tradeoff? What would stop the release? |
| Record the verified behavior and open questions. | Who will check the deployed result, and how will they recover if it fails? |

In the repository, `doc/requirements/` holds the accepted feature behavior. Those files are read-only during implementation. If the owner approves a change, the revised requirement becomes the input to the next implementation. If the code falls short, the agent has to flag the gap instead of making the requirement easier to satisfy.

I also point the agent to `doc/guides/README.md`. It's a short index of project-specific practices and mistakes we've made. For the cache work, I'd start with the worker guide on memory and the job guide on completion and recovery. A query change would take me to the SQL guide. The Rails guide covers conventions shared across features.

I ask the agent to point out which rule affects the plan. I learn more from “the scan is batched, but validation still loads every group” than from a list of files it read.

[GitHub's Spec Kit](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) gives teams checkpoints for the specification, plan, tasks and implementation. An [AWS team building a drug-discovery assistant](https://aws.amazon.com/blogs/industries/from-spec-to-production-a-three-week-drug-discovery-agent-using-kiro/) describes reviewing those feature decisions while keeping project conventions in separate guidance. That's the distinction I find useful every day. I can change the goal of a task without having to explain our engineering standards all over again.

### Turn a promise into a test

Take the promise that a failed refresh leaves the last complete result available. Here's one of the checks, simplified.

~~~text
Given A is the active copy
When writing part of replacement B fails
Then publication reports failure
And A is still the active copy
~~~

The last line earns its place. A test that only checks for an error can pass even if the job has already made a partial replacement visible. I want the reviewer to see the requirement, the operation that can break it and the assertion that would catch the break.

After implementation I check the change against the accepted requirements. In my Rails repositories, I then run `bin/verify` followed by `bin/contract_audit --all`. The first runs the project's checks, including tests. The second checks for specific forms of drift, such as unexpected requirement edits and interface documentation changes. Both can pass while a business scenario remains untested.

## The memory experiment that changed my review {#memory}

The publisher already read its source in batches. Farther along, validation held all the decoded groups in memory together. Calculating a checksum also created one large JSON string while other large objects were still alive.

We changed the job to validate one decoded group at a time and calculate the same checksum incrementally. We kept the original cleanup logic. In a separate experiment, batching that step had raised the number of component reads from **126 to 252** and median cleanup time from **515.5 to 694.5 ms**. Saving memory at that point would have put more pressure on a resource shared with other work.

For the change we kept, we alternated the order of the old and new code across five pairs of fresh Ruby processes. Each ran against its own Redis instance with the same synthetic input, about 54.5 MB of JSON. Ten operations exercised publishing, validating, renewing, retiring old data and rolling back.

| Local measurement | Median before → after |
| --- | --- |
| Peak resident memory | 1,586.02 → 1,126.67 MiB (−28.96%) |
| Objects allocated | 41.69 → 41.70 million |
| Time for the ten operations | 47.05 → 45.51 s (−3.26%) |
| Time in garbage collection | 5,250 → 3,498 ms (−33.37%) |

**We allocated about 41.7 million objects either way.** Had I used allocation count to judge this change, I would have missed the improvement. What mattered was how much data stayed in memory *at the same time*. Peak memory fell in all five pairs. The checksums, the active and previous copies selected, and the Redis command counts matched at every step.

### What about the person waiting for the page?

Across 10,800 local requests, the response bodies, stable headers and accepted queue work matched in the paired scenarios. Timing moved in both directions. In one fallback case, the 95th percentile rose from 5.13 to 6.61 ms. That was enough to make me look again.

We ran 1,000 requests per case in each of three fresh processes, putting the changed code between two runs of the baseline. The fallback result was **5.27 → 4.88 → 5.10 ms**. The earlier slowdown didn't repeat. On a cache hit, the figures were **4.38 → 4.47 → 4.16 ms**. The changed run was slightly slower than both baselines.

I would take this change to a monitored rollout. All five pairs showed a memory saving, and the largest slowdown we investigated didn't repeat. I couldn't promise identical latency. The November 2026 measurements came from macOS. The memory test began with prepared data, and the request test ran separately. We still needed to observe the full database scan, concurrent traffic and memory limits on the deployed system.

### What I hand over before release

Once verification and the audit pass, I update the feature's existing documents. Imagine a client engineer and a product owner asking about that failed refresh. They need different answers.

- **Flow** describes what the client sends, what comes back, which permissions apply and how errors behave. For this change, the client continues reading the last complete result. It needs no new retry logic.
- **The product requirements document (PRD)** records the user outcome, scope, acceptance criteria and rollout plan. Here, the outcome is continuity during refresh. The release checks include memory under load and response times while publication runs.
- **The changelog** identifies the specific implementation change so someone investigating a later regression can find it.

Some teams begin with a PRD. In my setup the accepted requirement comes first, and Flow and PRD describe what we've verified and what remains open. Each feature keeps the same relative path under `doc/requirements/`, `doc/flow/` and `doc/prd/`. The next ticket updates the same records.

[Birgitta Böckeler](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html) distinguishes *spec-first* work, where the specification guides the initial task, from *spec-anchored* work, where it also guides future maintenance. In *spec-as-source*, humans edit only the specification. My approach is closest to the second. [Simon Martinelli](https://martinelli.ch/the-three-levels-of-spec-driven-development-and-where-the-ai-unified-process-sits/) describes a similar practice of keeping use cases with the code and connecting them to tests.

Before shipping, I want someone to be able to name the running version, check memory and request latency over several refreshes, and know when to roll back. A merged change tells me what we intended to release. Checking the running version tells me which change I'm actually measuring.

## From a missed bug to a better review {#retry}

Sometimes the first sign of a problem is a report from someone using the product. Sometimes it comes from a reviewer just before release. In both cases I start with impact. Can people finish what they came to do? Could we lose data, expose something private or perform an action twice? How often does it happen, and can people recover?

The answers set the priority. An alert count alone tells me very little about that.

### What a green test suite missed

On a separate change to a background job, our standard local checks reported **25,515 examples, zero failures and four pending**. The contract audit passed. Based on those checks, the change looked ready to ship.

A reviewer asked what would happen if a delayed retry arrived *after the work had already finished*.

We had tested whether an unfinished task could recover. The test delivered an old message while the task still needed work. It never delivered that message after success. One small change in the order of events exposed the bug.

1. The task finishes and records its completion.
2. A delayed copy of the original job arrives.
3. The retry path treats it like a fresh request and clears the completion record.
4. The next scan finds work to do and queues the job again.

We reproduced one extra queued job locally. The test stopped before any external call, so we had no evidence that an external action had happened twice. The release recommendation had to wait until we could explain and fix the duplicate.

A tempting fix was to check completion immediately before recording a retry. Another worker could still finish between those two operations. The correction checked the completion record and recorded any necessary retry **in one atomic operation**. A valid completion survived an old delivery. A genuine new request could still initiate work.

After the change, the same scan queued **zero extra jobs**. In a separate local check, two independent Redis clients raced completion against retry handling 25 times. All 25 runs preserved completion. We also tested unfinished work, expired completion records and fresh requests.

The most useful review question was the one our tests had left out. I wanted the next engineer to encounter it before writing the recovery code.

### What goes into an incident record, and what goes into a guide?

For a significant failure, I keep a dated record of the user impact, what we observed, what we could reproduce, the approaches we rejected and what changed. I keep the before-and-after checks in `snippets/` with the inputs, code revision, commands and limitations. A later investigation can then distinguish a local result from something we actually observed after deployment.

The incident record preserves the history. The guide gives the next person a decision they can apply. Here's how I'd condense the retry lesson for our jobs guide.

> **When reviewing retries, reverse the order of events.** Test a retry that arrives before completion and one that arrives afterward. If either order can lose valid work or reopen a completed task, review how the state changes are coordinated. Include a separate test for a genuinely new request.

The worker guide gets a different question from the memory case. *After the last batch has been read, where does the job put the whole dataset back together?*

[Google SRE's postmortem practice](https://sre.google/sre-book/postmortem-culture/) includes reviewing impact, contributing causes and the priority of follow-up actions. [AWS describes how incident lessons shape future readiness reviews](https://docs.aws.amazon.com/wellarchitected/latest/operational-readiness-reviews/iteration.html). I use that same idea at repository scale. I update the relevant guide, link the evidence and keep the index short enough to find it on an ordinary workday.

## Try the missing test yourself {#exercise}

[Download the retry exercise]({{ '/assets/downloads/spec-driven-development/retry_exercise.py' | relative_url }}). It's a single Python 3 file that uses the standard library and synthetic events. Save it as `retry_exercise.py` and run the two commands separately.

~~~sh
python3 retry_exercise.py before
python3 retry_exercise.py after
~~~

The first run deliberately fails one of four tests. The second passes all four. Look at the two cases that contain exactly the same events in a different order.

| Events | Expected jobs on the next scan |
| --- | --- |
| Retry, then completion | Zero |
| Completion, then an old retry | Zero |
| Unfinished task receives a retry | One |
| Completion, then a new request | One |

Try asking an agent to fix the failing case by ignoring every request after completion. The last test explains why that would be wrong. This little exercise models event order in one process. To check concurrent writes, you'd still need a test against the shared store your workers use.

## Start with the next change in your own project {#start}

If you're joining an existing project with incomplete documentation, pick one behavior you're about to change. Ask the agent to reconstruct it from code and tests. Have someone who understands the product decide which parts are intentional. Otherwise it's easy to turn a long-standing bug into a written requirement.

For a first pass, I'd put one short working agreement in `AGENTS.md`, one accepted behavior in a feature document and one known failure in the relevant guide. Give the agent a request you can review before it writes code.

~~~text
Read the accepted behavior and the relevant project guide.
Trace the current behavior through the code and tests.
Show one case the current tests could miss.
Propose the smallest change and how you would verify it.
Wait for my review before editing.

After approval, reproduce the failure and make the change.
Run the project checks. Measure any performance claim.
Show what passed, what got worse and what remains unverified.
Update the feature notes and any reusable guidance.
~~~

When a mistake recurs and the failure is unambiguous, I add a regression test or extend an existing automated check. A failed cache write leaving the wrong copy active is easy to assert. Deciding whether an extra cache read is worth a memory saving still needs someone to weigh the workload and the consequences.

I judge the workflow over a series of comparable changes. Are reviewers still finding the same mistakes? How much work gets rewritten because someone missed an accepted requirement? Which defects reached users, how serious were they, and how long did we watch for them? How much time went into flaky checks and reruns?

I count a misunderstanding caught during planning as useful review. I also keep the engineering measurements separate. The **29%** was a reduction in peak memory for one workload. It tells me nothing about how much faster a team can deliver software with AI.

The next time I review a job that reads data in batches, I want to see where it holds the last batch, what it keeps from the first one and what a failed run leaves behind. When those questions appear in the first plan, before I have to ask them again, that's the part of my experience I've managed to pass on.

*Related reading* · [Contract-first API development]({% post_url 2025-12-02-zero-gap-api-development-with-ai %}) · [Verification in AI-assisted work]({% post_url 2026-10-30-vibe-coding-needs-a-verification-layer %}) · [Production debugging case studies]({% post_url 2026-11-23-sql-caching-memory-concurrency-production-case-studies %})
