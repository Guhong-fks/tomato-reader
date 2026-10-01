// Local diagnostic component: temporarily register it in index.ts to repeat the
// comparison, then restore App before distributing any build.
import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
// Diagnostic comparison against RN's installed XHR fetch polyfill.
const { fetch: xhrFetch } = require('whatwg-fetch') as { fetch: typeof fetch };

const urls = [
  'https://www.tianyabooks.com/cn/laoshe22/',
  'https://www.biquge5.com/1_1346/',
  'http://101.35.133.34:5000/api/detail?book_id=7143038691944959011',
  'https://fanqienovel.com/page/7143038691944959011',
];

export default function NetworkProbe() {
  const [results, setResults] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    void (async () => {
      for (const url of urls) {
        for (const [name, get] of [['expo', fetch], ['xhr', xhrFetch]] as const) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 10000);
          try {
            const r = await get(url, { signal: controller.signal,
              headers: { Accept: 'text/html,application/json', 'User-Agent': 'Mozilla/5.0' } });
            const bytes = await r.arrayBuffer();
            if (active) setResults((old) => [...old, `${name} ${new URL(url).hostname}: ${r.status}, ${bytes.byteLength} bytes`]);
          } catch (error) {
            if (active) setResults((old) => [...old, `${name} ${new URL(url).hostname}: ${String(error)}`]);
          } finally { clearTimeout(timer); }
        }
      }
    })();
    return () => { active = false; };
  }, []);
  return <ScrollView style={{ padding: 25, paddingTop: 70 }}><Text style={{ fontSize: 22 }}>网络实现对比（诊断）</Text>
    {results.map((result, index) => <View key={index} style={{ marginTop: 15 }}><Text selectable>{result}</Text></View>)}
  </ScrollView>;
}
