# ADR 0011: The award job, not the API, works out who earned an achievement

- **Date:** 2026-12-30
- **Author(s):** @evanpetzoldt

## Amendments

| #   | Date       | Amended by             | What changed                                                                                                                                                                                                                                                        |
| --- | ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 2027-01-02 | Correction to this ADR | The consequences covered only a cadence edit during a run. A metric, threshold or filter edit has the same window: that run awards users who met the rule as the job read it, and those awards stay. The risk is accepted rather than having the API compare rules. |

## Context

An automatic achievement has a rule: a metric such as posts or Qs, a
threshold, a period, and filters on which events count. Someone has to count
every member's attendance against each rule and save an award for those who
met it.

Two questions come with that:

- **Where is the counting done?** It reads attendance for the whole nation, and
  it reads past periods again, because backblasts are often filed late. A run
  is large, happens in the background, and nobody is waiting for it.
- **Who writes the awards?** An award is keyed by achievement, user, year and
  period. Awards given by hand are saved under the same key, so if two writers
  work out the period differently, a member can get the same award twice.

## Decision

**A scheduled job reads the rules from the API, works out who met them from the
published analytics datasets, and sends the API the user ids to award. The API
works out the period and saves the awards. It does not check that a user met
the threshold.**

- The API owns everything about a stored award: the period rule, the award
  date, leaving an existing award unchanged, and skipping missing or inactive
  users. The job sends a date inside the period, never a year and period
  number.
- The job owns the counting: metrics, thresholds and filters.
- The job calls the API with its own key, created with one role and no other:
  `achievement_awards`, whose only permission covers the two endpoints the job
  needs. No other role includes that permission, so an existing admin key
  can't use them ([ADR 0002](0002-permission-based-authorization.md)).
- The endpoints award only active, nation-wide, automatic achievements. The key
  can't give a region's own achievement, or one that isn't automatic.

What the endpoints accept and refuse is in the
[achievement awards spec](../specs/achievement-awards.md).

## Alternatives considered

- **The API counts attendance itself.** Nothing would have to be trusted, and
  the rule would have one implementation. But a count over the nation's
  attendance would run on the live database and inside a web request, next to
  the requests members are waiting for.
- **The API checks each user the job sends.** That repeats the count for each
  award and needs a second implementation of every metric and filter. Whenever
  the two disagreed, or the datasets were a few hours behind the database, a
  correct award would be refused.
- **The job writes to the database directly.** That needs no endpoint, but the
  job would hold database credentials that reach far more than awards, and it
  would need its own copy of the period rule.
- **Give the job an admin key.** That needs no new role, but a leaked key could
  change any org, event or role in the nation.

## Consequences

- Awards are only as right as the job. A bug in its counting saves wrong
  awards, and the API won't catch it.
- A leaked key can give any nation-wide automatic achievement to any active
  user, for any past period. It can't read members' profiles, or change or
  remove an award. Revoking the role stops its next call.
- Every award the job saves records its source, so automatic and backfilled
  awards can be found and corrected, and told apart from those given by hand.
- The API uses the cadence stored when the awards are saved. If an admin changes
  it after the job read the rule, that run's awards are saved for the new kind
  of period. The window is short, and the response names the period used.
  (see [Amendment 1](#amendments))
- Awards appear after the datasets are next published and the job next runs,
  not as soon as someone qualifies.
- A new metric or filter needs a change in the job and in the rule the API
  accepts, but not in how awards are saved.
