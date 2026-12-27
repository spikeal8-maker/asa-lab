// Timestamps in this fixture are relative to one proxy request. Chromium
// measures its own durations separately. Never subtract clocks across processes.
export type RelayTiming = {
  active: number;
  reused?: boolean;
  socket?: number;
  connected?: number;
  written?: number;
  apiStart?: number;
  apiEnd?: number;
  headers?: number;
};

export function browserTiming(
  entry: Pick<
    PerformanceResourceTiming,
    'startTime' | 'requestStart' | 'responseStart' | 'responseEnd' | 'serverTiming'
  > &
    Partial<Pick<PerformanceResourceTiming, 'connectStart' | 'connectEnd'>>,
  activatedAt: number,
  onlineAt?: number,
) {
  const id = entry.serverTiming.find((metric) => metric.name === 'storm')?.description;
  if (!id || !/^[1-9]\d{0,8}$/.test(id)) return;
  const { startTime, requestStart, responseStart, responseEnd } = entry;
  if (!(startTime <= requestStart && requestStart <= responseStart && responseStart <= responseEnd))
    return;
  const tenth = (n: number) => Math.round(n * 10) / 10;
  const { connectStart, connectEnd } = entry;
  const connection =
    connectStart !== undefined &&
    connectEnd !== undefined &&
    startTime <= connectStart &&
    connectStart <= connectEnd &&
    connectEnd <= requestStart
      ? {
          beforeConnect: tenth(connectStart - startTime),
          connect: tenth(connectEnd - connectStart),
          afterConnect: tenth(requestStart - connectEnd),
        }
      : {};
  return {
    id,
    timing: {
      ...(activatedAt > 0 && startTime >= activatedAt
        ? { sinceActivation: tenth(startTime - activatedAt) }
        : {}),
      ...(onlineAt !== undefined && startTime >= onlineAt
        ? { sinceOnline: tenth(startTime - onlineAt) }
        : {}),
      ...connection,
      beforeSend: tenth(requestStart - startTime),
      firstByte: tenth(responseStart - requestStart),
      body: tenth(responseEnd - responseStart),
      total: tenth(responseEnd - startTime),
    },
  };
}

export type BrowserTiming = NonNullable<ReturnType<typeof browserTiming>>['timing'];
