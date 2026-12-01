// In-app Google account chooser (installed build only, not Expo Go).
// Needs: @react-native-google-signin/google-signin installed + a rebuilt app,
// and CONFIG.googleWebClientId set (EXPO_PUBLIC_GOOGLE_CLIENT_ID).
// Returns true  -> signed in (the session arrives and the app moves on)
// Returns false -> native Google is not available here, AuthForm falls back to the browser
// Throws        -> cancelled or failed (AuthForm stops the spinner and ignores cancels)
export async function nativeGoogle() {
  // Native Google Sign-In requires a matching Android OAuth client and
  // SHA-1/SHA-256 registration. Until that registration is confirmed, use
  // Supabase browser OAuth instead of opening a native chooser that can
  // immediately fail with DEVELOPER_ERROR.
  return false;
}