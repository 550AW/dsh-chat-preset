/** Shared PASS/FAIL reporting for the bundle's self-check scripts. */

const script = process.argv[1].replace(/\\/g, '/')
const label = script.endsWith('/static-check.mjs') ? 'static' : script.endsWith('/selfcheck.mjs') ? 'selfcheck' : 'real'

/** How one step of `selfcheck.mjs` ended: a real exit status, or a signal. */
const fromChild = (child) =>
  child.error
    ? `could not start: ${child.error.message}`
    : child.signal
      ? `died on ${child.signal}`
      : `exit ${child.status}`

/**
 * A script's own verdict, or — in `selfcheck.mjs` — the verdict of each step it
 * ran, so a step that dies before reporting still fails the whole check.
 */
export function createReport(name = label) {
  let failures = 0
  return {
    check(title, condition, detail = '') {
      if (!condition) failures += 1
      console.log(`${condition ? 'PASS' : 'FAIL'} [${name}] ${title}${detail ? ` — ${detail}` : ''}`)
    },
    /** Record a child process by its exit status. */
    step(title, child) {
      this.check(title, child.status === 0, fromChild(child))
    },
    finish() {
      console.log(`\n${failures === 0 ? `ALL PASS (${label})` : `${failures} FAILURE(S) (${label})`}`)
      process.exitCode = failures === 0 ? 0 : 1
    },
    get failures() {
      return failures
    },
  }
}
