---
layout: post
title: "Spec-Driven Development for More Reliable Systems"
date: 2026-12-12
author: Max Lukin
tags: [ai, software-engineering, spec-driven-development, reliability, verification, documentation, engineering-leadership]
categories: [engineering, reliability, AI]
description: "A practical guide to reliable AI-assisted development: accepted requirements, AGENTS.md, curated guides, measured verification, and lessons that improve the next change."
published: true
---

An AI assistant can produce a convincing fix before you have finished explaining the problem. Reviewing that fix often takes longer than expected. Does it preserve authorization? Does the cache still expire correctly? Did the optimization move work from a background job into a web request? What does “tests pass” actually cover?

These are familiar engineering questions. AI makes it easier to generate changes, so I need a repeatable way to ask them before accepting those changes.

I use spec-driven development to connect an agreed outcome to an implementation and the evidence required to accept it. A specification can be a short, precise description of a change. It becomes useful when it guides the plan, tests, review and handoff.

**`AGENTS.md` is how I scale my principal engineer and VP of Engineering experience across AI-assisted work.** It makes recurring expectations explicit: understand the problem, inspect what exists, preserve important behavior, keep the solution small, and show evidence before calling the work complete. I still own the decisions. The document makes more of my judgment available when I am not personally explaining every step.

This article describes two connected workflows from my projects:

1. Deliver a change from accepted requirements through implementation and verification.
2. Turn a verified bug or incident into guidance that improves the next change.

The approach works with an existing codebase and the test tools you already use. You can start with one task, a short working agreement and one useful guide.

## Agree on what success means

Consider a request to reduce memory usage in a background cache publisher. “Use less memory” leaves too much open. An implementation could reduce memory by validating less data, expiring old content sooner or making readers assemble responses on demand. Each might satisfy the sentence while breaking the product.

The first useful specification says what matters to users and what must remain true. For an internal optimization, I would express the agreement like this:

~~~text
Goal: reduce temporary memory during cache publication.

Preserve:
- Complete validation of the data being published.
- Existing response fields, access rules, ordering and freshness.
- Cache format, expiry rules, publication ownership and rollback.
- Existing request-path performance and required background work.

Acceptance:
- Reproduce the costly behavior with a comparable workload.
- Compare correctness, peak memory, duration and shared-cache work.
- Check failure paths and relevant concurrent behavior.
- Record what still needs verification after deployment.
~~~

This is an illustrative task brief, shortened from a real investigation. It tells the implementer which shortcuts would be unacceptable and gives the reviewer something more concrete than “looks better.”

For a new feature, the same conversation starts with the user journey, permissions, valid inputs, outputs and failure behavior. A human accepts that intent before implementation. AI can help find ambiguities and draft acceptance cases, but it should not silently change the requirement to make its code look correct.

In my repositories, accepted requirements are read-only inputs during implementation. If code fails the agreement, we fix the code. If the agreement contradicts an actual business rule or data constraint, we return the discrepancy to its owner. Requirements can evolve; changing them is an explicit decision.

Priority belongs in this conversation too. I start with blocked user flows, affected users, incorrect results, data loss and privacy or security impact. Then I examine frequency, duration, scope, resource pressure and available recovery. A noisy timeout is not automatically more urgent than a quiet correctness defect. An unproven connection to a CPU spike remains a hypothesis.

## Put recurring engineering decisions in AGENTS.md

I noticed that many of my instructions were repetitions of the same review questions. Before adding a service object, check whether the project already has the mechanism. Before optimizing a query, understand its callers. Before changing retries, understand completion and recovery. Before claiming a speed improvement, measure the relevant operation.

Those expectations belong somewhere more durable than a chat history.

My `AGENTS.md` defines how work proceeds: which sources govern behavior, what the agent may edit, where a plan needs review, which checks must run and what a completion report must contain. A shared toolkit keeps that process, verification scripts and documentation templates consistent across my Rails API work.

The useful parts are straightforward:

- **Read before editing.** Load the requirement, relevant project guidance and feature documentation, then inspect the actual branch. A fix may already exist or be partially implemented.
- **Make the plan reviewable.** Identify affected files, preserved behavior, test coverage and material risks before implementation. My planning workflow has an explicit approval gate.
- **Keep the change small.** Reuse established framework primitives and project mechanisms. Explain why a new abstraction is necessary.
- **Define evidence.** State which checks establish correctness, which measurements address performance and which acceptance steps require deployment.
- **Leave a useful handoff.** Record results, limitations and the relationship between requirements, code and tests.

Humans retain responsibility for product intent, requirement approval, architectural tradeoffs and release decisions. The agent can investigate, propose, implement and run checks within that agreement.

A written instruction is only one part of this arrangement. Tests, automated checks and human review need to support it. “Preserve authorization” needs authorization coverage. “Do not edit requirements” needs a diff review or a check. The presence of `AGENTS.md` alone does not guarantee either.

## Give each document a clear job

A folder full of Markdown becomes helpful when people know which question each file answers.

| Document | Question it answers |
| --- | --- |
| Accepted requirements | What behavior have we agreed to deliver and preserve? |
| `AGENTS.md` | How do we investigate, implement, review and verify work here? |
| `doc/guides/README.md` and its linked guides | Which established practices and known mistakes apply to this change? |
| Flow documentation | How does another engineer integrate with the verified feature? |
| PRD documentation | Why does the feature exist, what is its scope, and how is it accepted and rolled out? |
| Incident records and diagnostic snippets | What happened, what evidence supports the explanation, and how can someone reproduce the check? |

**Flow documents** describe endpoints, inputs, responses, authorization, errors and client actions. A frontend engineer should be able to use one without reconstructing the interface from controller code.

**PRD documents**, or product requirements documents, describe purpose, scope, user outcomes, acceptance and rollout. In my project layout, accepted requirements are the incoming authority, while Flow and PRD are derived records updated after implementation passes verification and audit. Many teams use a PRD earlier in planning; this is my repository convention, not a universal definition of PRD.

I keep these records owned by the feature. For example, a task-execution requirement at `doc/requirements/tasks/EXECUTION.md` would have corresponding records at `doc/flow/tasks/EXECUTION.md` and `doc/prd/tasks/EXECUTION.md`. These are illustrative paths. A later ticket updates those records instead of creating a competing description. Requirement documents own feature versions; derived documents reference them.

The practical benefit is easier handoff. The product conversation, integration contract and implementation evidence remain connected without asking one document to serve every reader.

## Workflow one: deliver a change with evidence

The delivery path is short enough to explain in one line:

~~~text
Accepted requirements + relevant guides
  → inspect → plan → implement → verify → update derived docs
~~~

Start by mapping the important requirements to the code and checks they affect. For the cache publisher, the plan needs to identify checksum calculation, validation, publication state and readers. Changing only the writer does not remove the need to inspect what reads its output.

A small traceability table is useful here:

| Agreement | Implementation concern | Evidence to request |
| --- | --- | --- |
| Readers receive the same data | Serialization, ordering and cache format | Compare outputs and digests for identical inputs |
| Invalid data never becomes active | Complete validation and publication state | Invalid-input cases; active state remains safe on failure |
| Rollback remains usable | Previous-generation references and expiry | Publish, renew, retire and roll back through the relevant sequence |
| Memory improves without an unacceptable tradeoff | Retention, duration and shared-cache work | Comparable before/after measurements |

This table is a review aid. It should point to real tests and measurements, not become another checklist that says “done” without evidence.

In my Rails projects, the standard verification sequence is:

~~~sh
bin/verify
bin/contract_audit --all
~~~

The first wrapper runs the repository's configured checks. The second looks for defined forms of contract and documentation drift. Neither can prove every business rule. A targeted reproduction, a performance comparison or a concurrency test may still be necessary for the particular change.

For another stack, use its equivalent build, test and audit commands. The important property is that the reviewer can see what actually ran, its result and its limits.

### A measured example: reduce retained data during publication

A background publisher in one of my projects already read its source in batches. That made the beginning of the job look memory-efficient. Later stages reconstructed complete decoded generations and built a whole-generation JSON string for a checksum while other large structures were still alive.

The change calculated the same checksum incrementally and validated one decoded group at a time. Complete validation, cache compatibility, publication state and rollback still had to work. The optimization was internal; it did not introduce a new API contract.

We compared the baseline and changed implementation in **five alternating pairs of fresh local Ruby processes**, each using isolated Redis. The synthetic fixture contained about 54.5 MB of raw JSON. Each process exercised ten operations spanning publication, validation, renewal, retirement and rollback.

These are recorded **November 25, 2026 local measurements**. Values show baseline → changed medians:

| Measurement | Local result |
| --- | --- |
| Peak resident process memory | 1,586.02 → 1,126.67 MiB; **28.96% lower** |
| Total time for ten measured operations | 47.05 → 45.51 s; **3.26% lower** |
| Garbage-collection time during operations | 5,250 → 3,498 ms; **33.37% lower** |

Input and publication digests, active and previous publication pointers, and Redis command counts matched for those publication runs. This mattered as much as the memory result: the comparison checked that the implementation was still doing the required work.

There was also an approach we rejected. Batching retirement reduced retained data, but **doubled component reads from 126 to 252** and increased median retirement time from **515.5 to 694.5 milliseconds**, roughly **35% slower**. We removed that change and retained its measurements in the incident record.

Even the accepted implementation did not improve every measurement. Some individual publication phases became slightly slower. Separate request comparisons preserved tested response and queue behavior, while latency moved in both directions. That is evidence to examine, not a basis for claiming that every request became faster.

The memory benchmark ran on macOS and excluded the full source SQL scan, repair work, concurrent publisher/request load and Linux container limits. It demonstrated reduced temporary retention for that workload. It did **not** establish the cause of production out-of-memory failures or prove production recovery.

These numbers measure a particular code change. They do not measure the productivity effect of spec-driven development. What the workflow contributed was a reviewable basis for accepting one approach, rejecting another and defining the remaining deployment checks.

### Stop local verification at a justified boundary

Verification can also become excessive. Once relevant tests, audits and comparable measurements are satisfactory, repeating unrelated local checks does not answer a question that requires a deployed image or real traffic.

The handoff should distinguish “implemented,” “verified locally,” “deployed” and “observed healthy.” For this example, deployment acceptance would include confirming the running image, observing memory over representative publication cycles and checking request latency and shared Redis pressure.

A fix can be ready to release while those checks remain pending. Readiness should state why release is justified and what the operator must observe afterward.

## Workflow two: make the next change benefit from this one

Fixing the publisher addresses one implementation. The reusable lesson is broader: **batching the source query does not bound memory throughout the job**. Large intermediate structures can reappear during serialization, validation, renewal or retirement.

That lesson belongs in the worker guide, where the next developer can find it before making a similar change.

~~~text
Bug, incident or review finding
  → reproduce → fix → verify
  → preserve evidence → update the owning guide
  → apply that lesson to the next change
~~~

My `doc/guides/README.md` is a curated entry point. It routes work to the relevant SQL, Rails, worker and job guides. Before implementation or review, I ask the agent to read the applicable sections and inspect whether an established solution already exists. After a confirmed finding, we update the owning section.

A useful entry for the publication problem would look like this:

~~~text
Pattern: a batched job still retains complete generations later.

Check: follow retained data through serialization, validation,
renewal and retirement, not only the initial database scan.

Preferred approach: process smaller units where complete validation,
ordering and publication guarantees can be preserved.

Verify: compare peak process memory, duration and external I/O
under the same inputs; include rollback and failure cases.

Exception: batching that repeats remote reads can cost more than it saves.

Evidence: link the regression, repeatable benchmark and dated incident.
~~~

The incident record retains the detailed observations, unsuccessful experiments and unresolved questions. The guide contains the current practice and its limits. A runnable diagnostic belongs under `snippets/`, with setup, source identity, commands and measurement boundaries.

On the next large import or cache rebuild, the guide gives the reviewer a concrete question: *where else does this job materialize the entire dataset?* The agent can inspect those stages before proposing another batching helper. The previous investigation has become useful input to everyday development.

Curating matters. Extend an existing rule when it already owns the topic. Correct stale advice. Keep hypotheses out of the anti-pattern index until evidence supports them. Tagging a guide does not authorize unrelated cleanup, and a small bug does not need a full incident report merely to satisfy a folder structure.

## Similar practices in larger engineering organizations

There are recognizable versions of these ideas in larger teams. Their tools and document names differ, but the connections are useful: review intent before execution, preserve project context and turn operational lessons into future review criteria.

**GitHub's Spec Kit describes a structured delivery path.** Its introduction separates specifying behavior, planning, breaking work into tasks and implementing. It emphasizes review at checkpoints and incorporating existing architecture and standards. For daily development, that gives a team an opportunity to correct misunderstood intent before reviewing a large code diff. This is GitHub's published toolkit workflow, not evidence that every GitHub team follows it. [GitHub: Spec-driven development with AI](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/).

**An AWS team used specifications and persistent guidance to build a drug-discovery assistant.** In a February 2026 case study, AWS solutions architects report reviewing and refining requirements, design and tasks before execution with Kiro. They also maintained project-wide steering documents for purpose, structure, technology and conventions. That resembles the distinction between a feature's accepted requirements and reusable project guidance: each change can inherit established decisions. It is one team's reported experience, not a general productivity benchmark. [AWS: From spec to production](https://aws.amazon.com/blogs/industries/from-spec-to-production-a-three-week-drug-discovery-agent-using-kiro/).

**Google SRE uses reviewed postmortems to learn from service incidents.** Its postmortem chapter describes recording impact, contributing causes and preventive actions, reviewing the record, then sharing it more widely. The daily benefit is a body of evidence that later investigations and design reviews can consult. This practice predates AI; it is a useful foundation for the learning workflow described here. [Google SRE: Postmortem Culture](https://sre.google/sre-book/postmortem-culture/).

**AWS connects incident lessons to maintained review guidance.** Its Operational Readiness Review guidance describes using lessons from the Correction of Error process to inform review content, with attention to severity, measurable results and relevance. That is close to what I want from a curated guide: a confirmed failure changes the questions we ask before the next release. [AWS: Iterating on Operational Readiness Reviews](https://docs.aws.amazon.com/wellarchitected/latest/operational-readiness-reviews/iteration.html).

These sources support the practices, not a claim that adopting my folder layout produces the same organizational results. I use a small version that fits the decisions my projects need.

## What changes in daily development

The immediate gain is clearer work. A task begins with accepted behavior and known constraints. A plan exposes assumptions while they are still cheap to correct. A review has named invariants and evidence to examine. The next engineer gets documentation that matches the verified implementation.

I also spend less of the conversation restating recurring expectations. The task can point to the relevant guide and feature contract, then concentrate on what is different this time. That is how the principal-engineering part of the process scales: the judgment behind a previous decision becomes available to the next person or agent, with its context and exceptions.

There are costs. Specifications can be wrong. Guides become stale. Tests miss cases. Too many approval gates slow small changes. A very large instruction file can obscure the few rules that matter to a task. Keep the entry point short, load relevant guidance and make verification proportionate to risk.

I would not claim a universal percentage improvement in delivery speed from this process. Code-generation volume alone tells little about whether delivery became more dependable. Three practical steps make the approach easier to adopt and evaluate.

### Share a small starter that someone can actually use

If you share your workflow with another team, give them one complete example they can work through. A compact starter can make the relationship between the documents and the checks concrete:

| Artifact | What the reader learns |
| --- | --- |
| Short `AGENTS.md` | Responsibilities, edit boundaries, plan review and verification |
| One accepted requirement | Intended behavior, preserved behavior and acceptance criteria |
| One curated guide entry | A known mistake, the preferred approach, exceptions and evidence |
| One implementation and regression test | How the requirement becomes executable evidence |
| Brief Flow and PRD records | How the verified behavior and product outcome are handed over |
| One verification command | How to check the example locally |

A generic scheduled task makes a useful example. Suppose an old queued attempt arrives after the task has completed. The agreement is that completed work must remain complete, its side effect must not run again, and unfinished work must remain recoverable. Those conditions give the reader concrete state and failure cases to investigate.

Walk through the failing regression, a reviewed plan, the smallest fix and the passing check. Then show the guide entry that the next task should consult. This is a suggested structure for a companion example; it does not require readers to adopt an entire documentation hierarchy before trying the approach.

Keep shared examples independent of the original application. Use generic entities and illustrative paths, synthetic inputs and public technology names. Review prose, examples, downloadable files and rendered output before publication.

### Measure the workflow as well as the code

The memory results earlier measure an implementation change. To evaluate the development process, collect a few signals from comparable tasks:

| Signal | What to record |
| --- | --- |
| Avoidable rework | Substantial implementation changes caused by missed accepted requirements or established guidance |
| Repeated review findings | A previously documented failure pattern recurring in a later change |
| Escaped regressions | Defects discovered after acceptance, their user impact and the observation period |
| Verification overhead | Check duration, flaky reruns and manual investigation time |

Start with a short note in the existing task or pull request. Compare similar work and record material differences in complexity. Small samples and changing workloads can suggest where to investigate; they cannot establish a universal productivity percentage.

Distinguish avoidable rework from useful review. Discovering a real ambiguity during planning is a success of the process. Counting every clarification as a failure would encourage people to hide uncertainty. Likewise, faster verification is useful only if it retains the coverage the change needs.

Use the observations to decide which rules help, which need clearer examples and which add cost without meaningful protection.

### Make selected guide rules executable

Recurring review findings can identify good candidates for automation. Choose rules with a clear failure condition and meaningful consequences, then check what the existing test suite and audit already enforce.

| Guide lesson | Suitable evidence or check |
| --- | --- |
| An old queued attempt must preserve valid completion | A regression test for delayed delivery and the relevant race |
| An internal change must preserve responses and access rules | Request and authorization tests |
| Failed publication must leave the previous data usable | A failure-path integration test |
| Implementation must not silently rewrite accepted requirements | A diff/audit check that respects the agreed requirement-handoff process |

Extend existing checks where a demonstrated gap remains. Link each regression to the owning requirement or guide entry, give it an owner and make the failure message explain what agreement was broken.

Contextual decisions still need human review. A search for code tokens cannot reliably decide whether an abstraction is justified or a cache is worthwhile. Timing gates also need controlled workloads and sensible tolerances; otherwise, they create noise that engineers learn to ignore.

For an established project, I would measure the workflow first, use recurring findings to choose additional automated checks, then package the useful parts for other teams. That gives the starter example a basis in observed practice and keeps the process proportionate.

## Start with your next small change

Choose one feature or bug where intended behavior is clear enough to agree on. Write its acceptance criteria and the behavior that must remain unchanged. Add a short `AGENTS.md` covering context, edit boundaries, plan review and verification. Point to one relevant guide, even if that guide contains only a single well-supported lesson.

Then ask for a plan before implementation. Review the assumptions, let the agent make the smallest change, and require evidence that answers the original acceptance criteria. Update the feature's handoff documentation after verification. If the work teaches a reusable lesson, preserve it for the next task.

A compact instruction can be enough to start:

~~~text
Read the accepted requirement, AGENTS.md and the relevant project guide.
Inspect existing code and partial fixes before proposing changes.
Show the affected files, preserved behavior and verification plan.
Wait for plan approval, then implement the smallest effective change.
Run the required checks and measure any claimed performance improvement.
Report evidence and limits; update derived docs after verification.
Preserve verified lessons in the owning guide for the next task.
~~~

On the following change, check whether the guide actually helped the plan or review. If it did not, improve the entry or remove unnecessary process. The goal is a workflow in which engineering experience keeps improving the work, even as AI helps carry out more of it.

For related background, see my earlier articles on [contract-first API development]({% post_url 2025-12-02-zero-gap-api-development-with-ai %}), [a verification layer for AI-assisted work]({% post_url 2026-10-30-vibe-coding-needs-a-verification-layer %}) and [SQL, caching, memory and concurrency investigations]({% post_url 2026-11-23-sql-caching-memory-concurrency-production-case-studies %}). This article brings those ideas together into a starting workflow for everyday development.
