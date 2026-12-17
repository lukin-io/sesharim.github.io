---
layout: post
title: "Spec-Driven Development with AI: How I Build Reliable Systems"
date: 2026-12-12
last_modified_at: 2026-12-17
author: Max Lukin
tags: [ai, software-engineering, spec-driven-development, reliability, verification, engineering-leadership]
categories: [engineering, reliability, AI]
description: "How I use AGENTS.md to turn requirements into tests and lessons from incidents into checks an AI coding agent can apply to the next pull request."
published: true
---

**TL;DR** I use spec-driven development with AI coding agents to turn a promise to users into a test. When a bug slips through, I save the question we missed in a guide. On the next pull request, the agent can ask that question again, even if a different engineer wrote the code.

<nav id="contents" class="page-nav gap-4" aria-label="In this article">
  <strong>Jump to</strong>
  <a href="#delivery">From spec to release</a>
  <a href="#memory">Memory trade-offs</a>
  <a href="#retry">The missed retry</a>
  <a href="#pr-review">PR review</a>
  <a href="#exercise">Try the test</a>
  <a href="#start">Get started</a>
</nav>

Our first attempt at reducing memory use worked. A background job held less data in memory during cleanup. It also read twice as many items from a shared cache, making that step **35% slower** in a local test. A different change brought peak process memory down **29%** across a longer benchmark, with the same cache operations as before.

Both changes answered the request to “use less memory.” Only one was worth taking forward.

When I work with an AI coding agent, the most valuable thing I can give it is the reasoning behind decisions like that one. What else depends on this cache? What are we promising the person waiting for a response? What result would make us throw the code away?

**I use `AGENTS.md` to scale the judgment I've developed as a principal engineer and VP of Engineering.** It puts the questions I keep asking in reviews into the repository, where another engineer or an agent can use them while a change is still cheap to reconsider.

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

`AGENTS.md` directs the agent to a short index in `doc/guides/README.md`. The agent picks the relevant guides while planning a change and again when reviewing it. The Rails guide covers shared conventions. A query change brings in the SQL guide.

For the cache work, the worker guide covers memory and the job guide covers completion and recovery. If the cached result depends on who's reading it, the privacy guide adds a question. *Can the cache still serve someone a private result after they lose access?*

[OpenAI calls this kind of work *harness engineering*](https://openai.com/index/harness-engineering/). It means designing the environment an agent works in, including the guidance it can find and the checks it can run. I can tell whether that environment is helping when the agent reads the worker guide, follows the code and says, “The scan is batched, but validation still loads every group.”

[GitHub's Spec Kit](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) gives teams checkpoints for the specification, plan, tasks and implementation. An [AWS team building a drug-discovery assistant](https://aws.amazon.com/blogs/industries/from-spec-to-production-a-three-week-drug-discovery-agent-using-kiro/) describes reviewing those feature decisions while keeping project conventions in separate guidance. That's the distinction I find useful every day. I can change the goal of a task without having to explain our engineering standards all over again.

### What the requirement decides and what I decide

If the requirement already says that a failed refresh must leave the last complete result available, the acceptance criterion is settled. My job is to choose a failure that would put that promise to the test.

~~~text
Given readers can see the complete copy A
When the first part of B is written and the next write fails
Then the refresh reports failure
And a reader still gets the complete contents of A
~~~

The last line tells me what a reader gets **after** the failure. It leaves a gap. What if a reader saw half of B for a fraction of a second before the job restored A? To check that, I'd pause the writer after its first write and read through the same path a customer uses while the job is still running.

I also decide what would make me reject the change **before** I see the numbers. For this job, I'd compare peak memory, the work we ask the cache to do and the time a reader waits. If the memory saving comes at the cost of consistently slower requests, I'd stop there. Those measurements help me choose an implementation. Any new promise to customers goes back to the person who owns the requirement.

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

Before shipping, I ask a practical question. **If we roll back halfway through a refresh, can the old code still read what the new code wrote?** Reverting a binary leaves the cache and queued jobs in place. I want to know which versions can run together, who will watch memory and request times over several refreshes, and how we'll recover if readers start seeing incomplete results.

[Back to contents](#contents)

## From a missed bug to a better review {#retry}

Sometimes the first sign of a problem is a report from someone using the product. Sometimes it comes from a reviewer just before release. In both cases I start with impact. Can people finish what they came to do? Could we lose data, expose something private or perform an action twice? How often does it happen, and can people recover?

One report from someone who can't finish a task can be enough to act immediately. If a retry has already recovered the work, I may decide to watch for recurrence. In that case I write down what would change my mind, such as retries starting to overlap while unrelated jobs wait.

### What a green test suite missed

On a separate change to a background job, our standard local checks reported **25,515 examples, zero failures and four pending**. The contract audit passed. Based on those checks, the change looked ready to ship.

A reviewer asked what would happen if a delayed retry arrived *after the work had already finished*.

We had tested whether an unfinished task could recover. The test delivered an old message while the task still needed work. It never delivered that message after success. One small change in the order of events exposed the bug.

1. The task finishes and records its completion.
2. A delayed copy of the original job arrives.
3. The retry path treats it like a fresh request and clears the completion record.
4. The next scan finds work to do and queues the job again.

### A failing test worth keeping

This is where I use test-driven development (TDD) on an existing system. The first question is whether the new test would have stopped us from shipping the original bug.

**Red.** We ran the missing case locally against the affected code. The test expected zero extra jobs. The scan queued one. That was enough to withdraw the recommendation to ship. The test stopped before any external call, so whether an external action had happened twice remained unknown.

A tempting fix was to check completion immediately before recording a retry. Another worker could still finish between those two operations. The correction checked the completion record and recorded any necessary retry **in one atomic operation**. A valid completion survived an old delivery. A genuine new request could still initiate work.

**Green.** We ran the same scenario with the same expectation. The scan queued **zero extra jobs**. In a separate local check, two independent Redis clients raced completion against retry handling 25 times. All 25 runs preserved completion. We also tested unfinished work, expired completion records and fresh requests.

**Refactor.** Once the test passes, I can simplify the code if that makes the decision easier to follow. I keep the test and rerun it after each change. For a memory optimization where the old code already returns the right answer, I expect the behavior tests to pass on both versions. The benchmark tells me whether the change was worthwhile.

### How I review my own fix

After the checks pass, I give the agent a different job. I ask it to read the diff as a reviewer who is willing to hold up the release.

> Assume every test passes. Find one realistic sequence of events where this change could still break the agreed behavior. Trace it through the code. What would the user observe? Show me the smallest test that would settle the question.

Try that on the retry example. We could make the failing test pass by ignoring **every** request after completion. Now imagine someone deliberately starts a new task. The same guard would silently discard it. That's why I want the test for a genuine new request right next to the one for a delayed retry.

I ask the agent to challenge my own suggestions, too. If I propose the wrong guard, a three-step counterexample is much more useful to me than a polished implementation of it.

### What goes into an incident record, and what goes into a guide?

I keep a dated record of the impact, why we gave the problem its priority, what we observed, what we could reproduce and which approaches we rejected. I save the before-and-after checks in `snippets/` with the inputs, code revision, commands and limitations. A later investigation can then distinguish a local result from something we actually observed after deployment.

The incident record preserves the history. The guide gives the next person a decision they can apply. Here's how I'd condense the retry lesson for our jobs guide.

> **When reviewing retries, reverse the order of events.** Test a retry that arrives before completion and one that arrives afterward. If either order can lose valid work or reopen a completed task, review how the state changes are coordinated. Include a separate test for a genuinely new request.

The worker guide gets a different question from the memory case. *After the last batch has been read, where does the job put the whole dataset back together?*

[Google SRE's postmortem practice](https://sre.google/sre-book/postmortem-culture/) includes reviewing impact, contributing causes and the priority of follow-up actions. [AWS describes how incident lessons shape future readiness reviews](https://docs.aws.amazon.com/wellarchitected/latest/operational-readiness-reviews/iteration.html). I use that same idea at repository scale. I update the relevant guide, link the evidence and keep the index short enough to find it on an ordinary workday.

### How yesterday’s incident improves tomorrow’s code review {#pr-review}

The regression test protects the job we fixed. What protects the next job, written six months later by someone who never saw the incident?

Imagine that engineer is building a file importer. A customer can deliberately import the same file twice. A worker can also retry a failed import. The jobs guide gives us a question to ask during planning. **How will we tell a second request from a second attempt at the first one?**

The file name can't tell us. One answer is to give each import its own ID. A retry keeps that ID. A customer starting another import gets a new one.

When a pull request (PR) is ready, my entire request to the agent fits on one line.

~~~text
Review <PR link> using @AGENTS.md
~~~

In my editor, `@AGENTS.md` points the agent to our working agreement. For a review, it tells the agent to read the requirement, compare the change with its target branch and use the relevant guides and incident history to pick a test. The review comes back to me in chat. I decide which findings to share and whether to merge.

I tested this workflow on a synthetic PR that simplified how a job handles retries. The existing test checked that unfinished work could resume. I put a one-line reminder about late retries in the sample project's incident history. The agent tried the case from the jobs guide, completing the job first and then delivering an old retry.

| Revision | Existing test | Extra jobs queued |
| --- | --- | ---: |
| Before the PR | Passed | 0 |
| Proposed change | Passed | 1 |
| After the fix | Passed | 0 |

The first row is why I ask for a comparison. Without it, I could point to a bug, but I couldn't tell the author whether their change introduced it. Here's the review in brief.

> **Fix before merge.** A late retry clears the completion record and queues the same job again. Preserve the record and skip the retry if the job has finished. Test that a genuine new request still works. The check stopped at the queue, so we don't know whether an external action would have happened twice.

In a second synthetic PR, the rule was that only the current holder of a pass should be able to read its private note. The existing test created a fresh pass for each reader. It passed with the new cache in place.

The agent followed the privacy guide and tried both readers on the **same pass object**, before and after a transfer. The cache remembered what each person had been allowed to see. The former holder could still read the note, and the new holder couldn't.

In both reviews, the most useful thing in the guide was a question about **what happened earlier**. Finish the job before the retry. Open the pass before transferring it. That's the part of the incident I want another engineer to be able to reuse.

[Back to contents](#contents)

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

Try changing the exercise so a new request gets the same treatment as a retry. Predict which test will fail, then run it. This exercise models event order in one process. To check concurrent writes, you'd still need a test against the shared store your workers use.

## Start with the next change in your own project {#start}

If you're joining an existing project with incomplete documentation, pick one behavior you're about to change. Ask the agent to reconstruct it from code and tests. Have someone who understands the product decide which parts are intentional. Otherwise it's easy to turn a long-standing bug into a written requirement.

For a first pass, I'd put one short working agreement in `AGENTS.md`, one accepted behavior in a feature document and one known failure in a guide. Tell the agent when to read that guide. For example, *when a change touches a background job, read the retry guide and check what happens if the same message arrives after success.* Give the agent a request you can review before it writes code.

~~~text
Read the requirement and the relevant project guide.
Show which promise is at risk and who is affected.
Trace the code and tests. Challenge my assumptions.
Propose the smallest change, how to test it and what
would make you reject it. Flag missing product decisions.
Wait for my review before editing.

After approval, reproduce the bug with a failing test
where feasible. Fix it and rerun the same test.
Run the project checks. Measure performance claims.
Review the diff for one credible failure the tests missed.
Test it or explain the remaining risk. Report regressions.
Explain how to verify the release and recover safely.
Record the evidence and update the relevant guide.
~~~

I judge the workflow over a series of comparable changes. Are reviewers still finding the same mistakes? How much work gets rewritten because someone missed an accepted requirement? Which defects reached users, how serious were they, and how long did we watch for them? How much time went into flaky checks and reruns?

I count a misunderstanding caught during planning as useful review. I also keep the engineering measurements separate. The **29%** was a reduction in peak memory for one workload. It tells me nothing about how much faster a team can deliver software with AI.

The next time I review a job that reads data in batches, I want to see where it holds the last batch, what it keeps from the first one and what a failed run leaves behind. When those questions appear in the first plan, before I have to ask them again, that's the part of my experience I've managed to pass on.

[Back to contents](#contents)

*Related reading* · [Contract-first API development]({% post_url 2025-12-02-zero-gap-api-development-with-ai %}) · [Verification in AI-assisted work]({% post_url 2026-10-30-vibe-coding-needs-a-verification-layer %}) · [Production debugging case studies]({% post_url 2026-11-23-sql-caching-memory-concurrency-production-case-studies %})
