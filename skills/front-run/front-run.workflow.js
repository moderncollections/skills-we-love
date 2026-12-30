export const meta = {
  name: 'front-run',
  description: 'One wave of a front-run: every agent takes one job from the ledger, does it and records it',
  phases: [
    { title: 'Review', detail: 'try to reject what was fixed' },
    { title: 'Fix', detail: 'one commit per finding, in a worktree of its own' },
    { title: 'Check', detail: 'test each finding independently' },
    { title: 'Build', detail: 'smallest working version of an idea' },
    { title: 'Hunt', detail: 'read the repo, one lane at a time' },
  ],
}

// args is the JSON line `front-run.ts next` printed. The brief lives in the ledger, so nothing
// here has to carry it, and a job that dies is simply handed out again.
const { cli, repo, wave, jobs } = typeof args === 'string' ? JSON.parse(args) : args
// Shell quoting, the same as front-run.ts: a path may hold spaces or an apostrophe.
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
const title = { review: 'Review', fix: 'Fix', check: 'Check', build: 'Build', hunt: 'Hunt' }
const all = Object.entries(jobs).flatMap(([kind, ids]) => ids.split(' ').map((id) => ({ kind, id })))

log(`wave ${wave}: ${all.length} jobs`)
const said = await parallel(all.map(({ kind, id }) => () =>
  agent(
    `Run this and do the job it prints, start to finish, recording results with the commands it gives you:\n\nbun ${q(cli)} work ${id} --repo ${q(repo)}\n\nEnd with one line saying what you recorded.`,
    { label: `${kind} ${id}`, phase: title[kind] },
  ).then((text) => ({ id, ok: text !== null }), () => ({ id, ok: false }))))

const lost = said.filter((x) => !x || !x.ok).map((x) => x && x.id).filter(Boolean)
return { wave, finished: all.length - lost.length, lost }
