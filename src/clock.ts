/** How much the clock may be set back without a doubt about the time that has passed */
const SET_BACK_MS = 60_000;

/**
 * Whether the time of something that began at `at` is over. It also is when the
 * clock has been set back since: how long ago it began is not known then, and it
 * would count as recent until the clock reads the same time again. A steady timer
 * is no answer, because on some systems it stands still while the computer sleeps.
 */
export function isOver(at: number, longest: number): boolean {
  const age = Date.now() - at;
  return age > longest || age < -SET_BACK_MS;
}
