import { afterEach, describe, expect, test } from '@jest/globals';
import { act, cleanup, renderHook } from '@testing-library/react-native';

import { useWebInspection } from '../../src/useWebInspection';

afterEach(cleanup);

describe('useWebInspection', () => {
  test('owns browser visibility, query, and verified preview lifecycle', async () => {
    const { result } = await renderHook(() => useWebInspection());

    expect(result.current.showWebBrowser).toBe(false);
    expect(result.current.webVerified).toBe(false);

    await act(async () => {
      result.current.openWebBrowser('https://example.org/novel');
    });
    expect(result.current.showWebBrowser).toBe(true);
    expect(result.current.browserQuery).toBe('https://example.org/novel');

    await act(async () => {
      result.current.verifyWebPreview('试读正文');
    });
    expect(result.current.webPreview).toBe('试读正文');
    expect(result.current.webVerified).toBe(true);

    await act(async () => {
      result.current.closeWebBrowser();
      result.current.resetWebVerification();
    });
    expect(result.current.showWebBrowser).toBe(false);
    expect(result.current.browserQuery).toBe('https://example.org/novel');
    expect(result.current.webPreview).toBe('');
    expect(result.current.webVerified).toBe(false);
  });
});
