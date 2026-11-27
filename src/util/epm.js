// Edits-per-minute as a weighted moving average over the past minute,
// computed from six 10-second windows (recent windows weigh more).
// Same algorithm as the original, but driven by one timer for the app.

const WINDOW_MS = 10_000;
const N = 60_000 / WINDOW_MS;

export class EditRate {
  constructor() {
    this.times = [];
  }

  record(nowMs) {
    this.times.push(nowMs);
  }

  /** @returns {number} smoothed edits per minute */
  compute(nowMs) {
    this.times = this.times.filter((t) => nowMs - t < 60_000);
    let smoothed = 0;
    let denom = 0;
    for (let i = 0; i < N; i++) {
      let count = 0;
      for (const t of this.times) {
        const d = nowMs - t;
        if (d >= i * WINDOW_MS && d < (i + 1) * WINDOW_MS) count++;
      }
      smoothed += count * (N - i) * N;
      denom += N - i;
    }
    return Math.round(smoothed / denom);
  }
}
