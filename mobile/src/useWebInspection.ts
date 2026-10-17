import { useCallback, useState } from 'react';

export function useWebInspection() {
  const [showWebBrowser, setShowWebBrowser] = useState(false);
  const [browserQuery, setBrowserQuery] = useState('');
  const [webPreview, setWebPreview] = useState('');
  const [webVerified, setWebVerified] = useState(false);

  const openWebBrowser = useCallback((query: string) => {
    setBrowserQuery(query);
    setShowWebBrowser(true);
  }, []);

  const closeWebBrowser = useCallback(() => {
    setShowWebBrowser(false);
  }, []);

  const resetWebVerification = useCallback(() => {
    setWebPreview('');
    setWebVerified(false);
  }, []);

  const verifyWebPreview = useCallback((preview: string) => {
    setWebPreview(preview);
    setWebVerified(true);
  }, []);

  return {
    showWebBrowser,
    browserQuery,
    webPreview,
    webVerified,
    openWebBrowser,
    closeWebBrowser,
    resetWebVerification,
    verifyWebPreview,
  };
}
