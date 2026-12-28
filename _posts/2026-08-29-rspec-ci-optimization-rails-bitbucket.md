---
layout: post
title: "How We Cut 301,226 SQL Calls from an RSpec Run"
date: 2026-08-29
updated: 2026-12-28
last_modified_at: 2026-12-28
author: Max Lukin
tags: [rails, rspec, ci-cd, bitbucket-pipelines, testing, performance, parallel-tests, factory-bot, test-prof]
categories: [engineering, rails, testing, devops]
description: "We timed 9,371 RSpec examples, traced FactoryBot cascades and checked which changes actually shortened our Rails builds on Bitbucket Pipelines."
---

**TL;DR** We cut **301,226 SQL calls** from a run of 9,371 RSpec examples.
The same examples took **13.6% and 10.4% less time** in two local comparisons.
We shared stable records across examples and kept each write under test
isolated. In one request spec, two lazy fixtures ran **25 times each**.
{: #tldr}

| 548 files, 8 workers | Before | After |
| --- | ---: | ---: |
| Time, original first | 110.13 s | **95.16 s** |
| Time, revision first | 102.00 s | **91.42 s** |
| FactoryBot calls | 55,726 | 45,153 |
| Uncached SQL events | 1,878,722 | 1,577,496 |
| INSERT statements | 160,972 | 129,533 |
| Controller actions | 8,188 | 8,188 |
{: #metrics-at-a-glance}

We timed the runs with profiling off and collected counts separately.
FactoryBot totals include nested calls. SQL totals include transaction
and schema statements. The timings include setup and tell us how long
we waited for tests. API latency is a separate measurement.

<nav id="contents" class="page-nav gap-4" aria-label="In this article">
  <strong>Jump to</strong>
  <a href="#7-diagnose-slow-specs-without-weakening-them">Fixtures</a>
  <a href="#profile">Profiling</a>
  <a href="#8-quality-and-stability-guardrails">Coverage</a>
  <a href="#9-lessons-from-rejected-ideas">What we reverted</a>
  <a href="#10-pipeline-evolution">Bitbucket</a>
  <a href="#11-a-reusable-playbook">Checklist</a>
</nav>

In August we cut a Bitbucket build from **7:09 to 3:51**. By December,
the two RSpec steps ran more than 28,000 examples between them.
We considered dropping both steps after merges.
But two branches can pass independently and break when combined. We kept
the checks and looked for work we did over and over.
{: id="1-purpose-and-constraints"}

The measurements come from the real Rails suite. The examples use a
fictional MMORPG to keep the application private.

## The two lines that made a request spec cheaper
{: id="7-diagnose-slow-specs-without-weakening-them"}

A guild officer can leave a private note about a character. Our request
specs covered creating the note, rejecting a duplicate and preventing one
officer from writing on behalf of another.

The original setup used lazy fixtures.

~~~ruby
let(:officer)   { create(:player, :officer) }
let(:character) { create(:character) }
let(:headers)   { auth_headers_for(officer) }
~~~

RSpec evaluates each `let` on first use and remembers the result for the
rest of that example. The next example starts over. Building the URL
requires `character.id`. Building the headers requires the officer. The
profiler counted 25 calls to each factory, plus the records they created
along the way.

We changed two lines.

~~~ruby
let_it_be(:officer, refind: true) { create(:player, :officer) }
let_it_be(:character, refind: true) { create(:character) }
let(:headers) { auth_headers_for(officer) }
~~~

[TestProf](https://github.com/test-prof/test-prof)'s `let_it_be` creates each
record once for the group. With `refind: true`, each example that uses it
gets a freshly loaded Active Record instance. Our per-example transaction
rolls back database writes. **Refinding a record cannot undo a committed
write.** It also cannot reset a Redis counter keyed by the officer's ID.

The headers still belong to each example. So does the note. Here's how I'd
write the duplicate case to check both the response and the stored row.

~~~ruby
context "when the officer already has a note" do
  let!(:original) do
    create(:character_note, author: officer, character: character, body: "Scout")
  end

  it "rejects a second note and keeps the first" do
    post "/characters/#{character.id}/notes",
      params: { note: "Replace" }, headers: headers, as: :json

    expect(response.status).to eq(400)
    notes = CharacterNote.where(author: officer, character: character)
    expect(notes.pluck(:id, :body)).to eq([[original.id, "Scout"]])
  end
end
~~~

Why keep `let!`? The existing note must be in the database **before** the
POST. Switching to `let` here would leave the request free to create the
first note. The reference to `original` in the last assertion comes too late.

The ID check earns its place, too. A handler could return 400 after deleting
the original and inserting a replacement. A count of one would still pass.
I ran the example above with a deliberately broken handler that overwrote
the note and returned 400. The status check passed. The `pluck` assertion
caught the changed text.

In the real file, uncached SQL events fell from **7,083 to 2,215**.
The file took 2.36 → 0.83 seconds in one comparison and 2.17 → 0.75
in the other.
{: #representative-measured-improvements}

## Find the factory that starts the work {#profile}

Start with a file that repeatedly costs time on a slow worker. A line count
can't tell you whether a factory runs once or a thousand times. RSpec's
`--profile` shows slow examples, but a group can spend much of its time in
shared setup before the first example starts.
{: #file-size-and-let-counts-were-only-clues}

In a Rails project with `test-prof` in the test bundle, load the profiler
and the recipe in your spec support code.

~~~ruby
require "test_prof"
require "test_prof/recipes/rspec/let_it_be"
~~~

Pick a file that runs offline against an isolated test database. Substitute
its path below and keep the example order fixed while you investigate.

~~~bash
file=spec/requests/character_notes_spec.rb
bundle exec rspec "$file" --seed 43277 --profile 10

FPROF=1 bundle exec rspec "$file" --seed 43277

EVENT_PROF=sql.active_record EVENT_PROF_EXAMPLES=1 \
  bundle exec rspec "$file" --seed 43277
~~~

FactoryProf shows which factories your examples call directly and how often
other factories invoke them. EventProf helps locate the examples spending
time in SQL. For the table above we also counted `sql.active_record` events
across workers, excluding cache hits.

In a later profile, **42,319 of 91,528 factory calls were nested**. Imagine
`create(:character)` also creates its owner and a portrait. If the spec
already has an owner, passing `owner: officer` may save a whole tree of
records. First check who is supposed to own the character. Making the
viewer the owner could silently turn an authorization test into a much
easier one.
{: id="2-correct-the-mental-model-first"}

When ranking factories, start with the total time of each **top-level**
call. The character's time already includes the portrait. Adding both
durations would count part of the same work twice.

### Decide which records can be shared {#remove-only-proven-setup-waste}

We reviewed 902 setup sites across the 548 files. We shared 472, kept 428
local and found two already optimized. That changed 337 spec files and
added one shared context.

| What the example checks | Setup I'd use |
| --- | --- |
| A policy predicate that reads two attributes | A plain object or `build_stubbed`, provided the predicate never queries the database |
| Which rows a policy scope returns | Persisted rows for both a permitted and a forbidden actor |
| A stable account used by several requests | A group fixture with rollback and fresh headers per example |
| A transition, a lock or an `after_commit` callback | A fresh record and the real transaction boundary |
| A dropdown listing guild ranks | Just the ranks the test needs, including any excluded or out-of-order rows |

A shared context can make a costly mistake look tidy. Our equivalent of
`"with world data"` built ranks, regions, professions and chat channels.
A test for the order of guild ranks only needs a few carefully chosen
ranks. We gave those specs a narrow context and kept the import process
out of their setup.

We also left 75 setup sites alone because their examples used real commits.
In one earlier 7.03-second group, factories accounted for only 0.92 seconds.
The test needed another connection to see committed rows. Preserving that
behavior mattered more than shaving time off the setup.
{: #keep-behavior-bearing-cost}

## How we checked that the faster suite could still fail
{: id="8-quality-and-stability-guardrails"}

For each comparison we matched example names, files, statuses and how many
times each example ran. A total of 9,371 could hide a missing example if
another ran twice. We also checked that every file belonged to exactly one
CI step and that the tag filters still selected the intended examples.
{: id="3-freeze-coverage-before-changing-scheduling"}

The more interesting check came from the job queue. In a separate run we
matched 8,188 controller actions by HTTP method, action and status. We also
matched 111 email deliveries, 3,109 scheduled jobs and 767 job executions.
Then we found **3,832 fewer immediate job enqueues**.

Had we stopped testing a required side effect? Tracing the jobs back to
their callers accounted for 3,831 of them inside account and character
factories. The last one came from an `after_commit` callback. It still ran,
but it ran during group setup. We replayed the example and verified that
the quota still allowed five actions and rejected the sixth.

One more trap showed up when we removed setup. An assertion about *every*
item passes on an empty array. If a missing fixture leaves a guild roster
empty, the first line below catches it. The second line alone would pass.

~~~ruby
expect(rows.map { |row| row.fetch("id") }).to eq([scout.id, healer.id])
expect(rows).to all(include("visible" => true))
~~~

Here the roster has a defined order. For an unordered collection, I'd use
`contain_exactly` on the IDs.

## How much time did that save? {#one-wall-clock-number-was-not-enough}

We used eight local processes, isolated PostgreSQL databases, the same
file assignments and the same seed within each pair. We restored the worker
databases before each run. Elapsed time included Rails startup and excluded
the database copies.

The original ran first with seed `43277`. We reversed the order for
`54321`. The change saved 14.97 and 10.58 seconds respectively. It also had
a cost. In the second pair, the largest process's peak memory rose from
803 to 827 MiB.

We then timed the complete Unit and Integration groups locally. Here
we used seeds `22019` and `43277`. Unit included 13 pending examples on
both versions.

| Group | Original ran first | Revised ran first |
| --- | ---: | ---: |
| Unit, 18,457 examples | 124.37 → 114.04 s | 118.95 → 113.59 s |
| Integration, 9,743 examples | 114.30 → 101.98 s | 109.28 → 103.79 s |

In Bitbucket, the two builds took 10:32 and 7:27. Unit was the longest step
in both. **Integration actually got 13 seconds slower**, from 7:13 to 7:26.
One hosted run per revision was enough to check that the builds passed.
I'd use the repeated local comparisons to estimate the effect of the code.

### The change we rolled back
{: id="9-lessons-from-rejected-ideas"}

We tried sharing three lookup records in 62 files. Across 1,217 examples
the SQL count dropped by 8,889. Factory calls **rose** from 8,460 to 8,646.
Creating records up front can cost more when only a few examples use them.

The sum of file times went from 271.24 to 271.88 seconds in one comparison
and from 257.27 to 255.74 in another. These totals measure work across
parallel processes. We couldn't show a repeatable saving, so we reverted
the change.

## What changed in Bitbucket as the suite grew
{: id="10-pipeline-evolution"}

Some builds had taken 12 to 14 minutes under different runner conditions.
Our measured August baseline was **7:09**. The final build took **3:51**,
a 46.2% reduction. We added five checks, bringing the selection
from 14,683 to 14,688 examples, including four pending.

These were the three parallel steps at the end of that work.

| August step | Elapsed |
| --- | ---: |
| Lint, security and Swagger | 3:13 |
| Unit and extended contracts, six workers | **3:51** |
| Integration and requests, eight workers | 3:26 |

### Give idle workers the next piece of work
{: id="4-use-runtime-balanced-workers"}

Originally, 317 extended examples ran in sequence after Unit. Five workers
sat idle. Putting the same examples into the existing parallel run cut the
time for that selection from **114.66 to 44.74 seconds**.
{: #fill-idle-capacity-before-buying-more-capacity}

We used [parallel_tests](https://github.com/grosser/parallel_tests) to
assign files by recorded runtime. The timing file had weights for 1,274
of 1,277 paths. A line looked like this.
{: #why-keep-a-1274-line-timing-file}

~~~text
spec/requests/guilds/quests_spec.rb:7.733
~~~

With the worker databases ready, this is how we'd run the request group
using our December filters. The three tags below are specific to our suite.

~~~bash
bundle exec parallel_rspec -n 8 --group-by runtime \
  --runtime-log config/ci/rspec_runtime.log \
  -o '--tag ~full_only --tag ~seeding --tag ~live_external' \
  spec/integration spec/requests
~~~

Unit owned the extended contracts. We kept seed maintenance and live
provider checks opt-in. A file could have a weight even if its examples
were filtered out. We checked test selection separately.

The first timing map covered only the fast tests. When the extended
examples joined Unit, the old weights understated the work. After a
refresh from complete, successful runs, the spread in Unit worker times
fell from 49.0 to 15.5 seconds. Dependency setup also got faster on that run.

In August, six, seven and eight Unit workers took about the same time
once we included preparation. The same 5,522 Integration examples took
59.94 seconds with six workers and 50.17 with eight. By December the
workload had grown enough to justify eight in both groups.
{: #ab-worker-counts-end-to-end}

### Pay for schema setup once per step
{: id="5-prepare-the-database-once"}

We prepared the primary and queue databases once, closed the Rails
connections, then cloned both databases for each remaining worker using
[PostgreSQL templates](https://www.postgresql.org/docs/current/app-createdb.html).
In a local August test, replaying the schema took 6.10–9.57 seconds.
Cloning from the prepared databases took 0.91 seconds for eight workers.

Our helper drops and recreates worker databases. It required a test
environment, derived target names from fixed test database names and
worker suffixes, and stopped on any failure. Each worker still checked
its schema before executing examples.

### Check what Swagger actually runs
{: id="6-schedule-rswag-as-metadata-work"}

I thought `rswag:specs:swaggerize` repeated the request suite. In our
setup [RSwag](https://github.com/rswag/rswag) ran RSpec in dry-run mode.
It read the metadata without executing the requests.
{: #rswag-was-not-executing-requests-twice}

We limited the schema-check exception to dry runs, pointed the test
configuration at an unreachable database port and generated the document.
RSwag discovered 5,522 examples and produced byte-for-byte identical output.

That task took 3.53 seconds locally and 50.08 seconds in CI. Loading files
alone took 35.99 seconds in CI. We ran generation alongside the quality
checks and waited for **both** exit statuses. The step fell from 4:17
to 3:13. Moving Swagger to developers' laptops would have saved no time
on the 3:51 Unit step.
{: #overlap-independent-checks-but-wait-for-both}

## When all eight workers slow down {#more-workers-were-not-automatically-better}

In December, one Integration step took **10:04** and another took **6:53**.
Both completed successfully. Unit failed in the first build. The runs used
different seeds, and the only code change between them was in a Unit spec.
We used the 191-second difference to decide where to investigate next.

| Where the extra time went | Seconds |
| --- | ---: |
| Outside the RSpec command, including setup | 56.65 |
| Inside the command, outside the longest worker's suite time | 9.72 |
| Increase in average suite time across eight workers | **123.69** |
| Increase in the slowest worker's gap above the average | **0.94** |

In the slower run, the longest suite took 15.86 seconds more than the
average. In the faster run the gap was 14.92 seconds. Reassigning files
could shrink that gap, but the change in the gap explained less than a
second of the slowdown. Average worker time rose from 250 to 374 seconds.

The slower run also spent 67 seconds installing gems, partly offset by
other setup costs. We couldn't establish why all eight workers used more CPU.
{: #practical-maintenance-triggers}

We started keeping the worker ID, seed, example count, failures, file load
time, Rails boot time and suite time together in one log entry. Rails boots
while RSpec loads the files, so adding boot time to file load time would
count it twice. Keeping the file assignment alongside the seed also lets
us replay a particular worker's example order.

The faster Integration run was part of a **7:33** build. Unit finished last.
Compared with an earlier 7:45 build, we waited **12 seconds less** and
used **four more build minutes** (62.13 vs. 58.07). The two database steps
ran in parallel on 4× runners. Both consumed billed time. The last one
to finish determined how long we waited.
{: #key-takeaways}

## What I'd try on your next slow build
{: id="11-a-reusable-playbook"}

1. **Find the step that finishes last.** If setup dominates, investigate
   installation and database preparation. If one worker lags, inspect
   its files. If every worker slows down, compare CPU and shared waits.
2. **Pick one repeated factory chain.** Write down which records have to
   exist before the request, which can be shared, and which must change.
3. **Make one small change.** Run the same examples in both orders with
   profiling off. Track elapsed time, CPU, peak memory and side effects.
4. **Try to break the test.** Return an empty collection, use the wrong
   owner or overwrite the original row. Check that the intended assertion
   catches the defect.
5. **Expand only after the result repeats.** Search for the same setup in
   other files. Leave a short explanation wherever the expensive work
   is part of the behavior being tested.

When I review a slow spec now, I ask **which record has to be fresh for
this example to mean anything?** For the private note, the officer could
stay the same across examples. The original note had to exist before
one particular POST. That distinction was worth two lines of Ruby.

## Resources {#resources}

- [RSpec documentation](https://rspec.info/documentation/)
- [TestProf](https://test-prof.evilmartians.io/)
- [FactoryBot](https://github.com/thoughtbot/factory_bot)
- [Bitbucket Pipelines](https://support.atlassian.com/bitbucket-cloud/docs/get-started-with-bitbucket-pipelines/)
