export class TimeoutError extends Error {}

/** The work itself is not stopped, so the caller must still close or kill whatever it was waiting for. */
export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(`${what} timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/** For clean-up, where a failure or a hang must not hide the result or stop the crew. */
export async function settleWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  try {
    await withTimeout(work, ms, "clean-up");
    return true;
  } catch {
    return false;
  }
}
