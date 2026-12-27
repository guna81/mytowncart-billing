// SPDX-License-Identifier: Apache-2.0

/**
 * Lets a code through once per appearance: it must be out of view for `gapMs`
 * before it counts again, so holding a packet still never adds it twice.
 */
export function createScanGate(gapMs = 1500): (code: string, now: number) => boolean {
  const lastSeen = new Map<string, number>();
  return (code, now) => {
    const seen = lastSeen.get(code);
    lastSeen.set(code, now);
    return seen === undefined || now - seen > gapMs;
  };
}
