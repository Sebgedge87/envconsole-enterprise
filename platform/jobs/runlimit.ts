/**
 * Run limits: runs that read client systems (health checks, audits, discovery) are counted per
 * person and per organisation each hour, so nobody can use up a client's API limits. Counts are
 * kept in memory per instance; each instance enforces its own share.
 */

/** Runs an hour: per person (viewers, everyone else) and per organisation. */
export const RUN_LIMITS = { viewer: 10, person: 60, organisation: 600 };

/** A run was refused because a limit was reached (the API answers 429). */
export class RunLimitError extends Error {}

/** Counts runs in a rolling hour. */
export class RunLimiter {
  private readonly times = new Map<string, number[]>();

  constructor(private readonly limits = RUN_LIMITS) {}

  /** Records a run for a person in an organisation, or throws RunLimitError if a limit is reached. */
  take(orgId: string, person: string, viewer: boolean, now = Date.now()): void {
    const recent = (k: string) => (this.times.get(k) ?? []).filter((t) => now - t < 3_600_000);
    const pk = `${orgId}/${person}`;
    const ok = `${orgId}`;
    const mine = recent(pk);
    const org = recent(ok);
    const personLimit = viewer ? this.limits.viewer : this.limits.person;
    if (mine.length >= personLimit) throw new RunLimitError(`That's ${personLimit} runs in an hour, the most allowed. Try again later, or use the results already kept.`);
    if (org.length >= this.limits.organisation) throw new RunLimitError("Your organisation has reached its runs for this hour. Try again later.");
    mine.push(now);
    org.push(now);
    this.times.set(pk, mine);
    this.times.set(ok, org);
  }
}
