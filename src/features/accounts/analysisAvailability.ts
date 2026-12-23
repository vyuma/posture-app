// Store releases are account-only. TestFlight requires a separate, explicit
// tester build and the matching native feature. No runtime or remote toggle.
export const analysisEnabled = import.meta.env.VITE_DISTRIBUTION_CHANNEL !== 'mac-app-store'
  || import.meta.env.VITE_STORE_TESTER === 'true';
