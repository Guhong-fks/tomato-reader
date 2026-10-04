type BenchmarkValue = string | number | boolean | null;

const enabled = process.env.EXPO_PUBLIC_READER_BENCHMARK === '1';

export function readerBenchmark(event: string, details: Record<string, BenchmarkValue> = {}): void {
  if (!enabled) return;
  console.info(`READER_BENCHMARK ${JSON.stringify({ event, at: Date.now(), ...details })}`);
}
