/**
 * Lazy-loaded Firebase Auth client helper (@firebase/app + @firebase/auth only).
 * Imported dynamically on the Login page only when Google sign-in is enabled.
 */
import { initializeApp } from "@firebase/app";
import {
  browserPopupRedirectResolver,
  initializeAuth,
  inMemoryPersistence,
  signInWithPopup,
  signOut,
  GoogleAuthProvider,
  type Auth,
} from "@firebase/auth";

export interface FirebaseClientConfig {
  enabled: boolean;
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  appId?: string;
}

let authInstance: Auth | null = null;

function getClientFirebaseAuth(config: FirebaseClientConfig): Auth {
  if (authInstance) return authInstance;

  if (!config.apiKey || !config.projectId) {
    throw new Error("Incomplete Firebase configuration received from server.");
  }

  const app = initializeApp({
    apiKey: config.apiKey,
    authDomain: config.authDomain || `${config.projectId}.firebaseapp.com`,
    projectId: config.projectId,
    appId: config.appId,
  });

  // In memory only: Google proves once who somebody is, and from then on the session of ContainerYard
  // counts. A stored Google user could sign in again after "Log out".
  authInstance = initializeAuth(app, {
    persistence: inMemoryPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  return authInstance;
}

export async function signInWithGooglePopup(config: FirebaseClientConfig): Promise<string> {
  const auth = getClientFirebaseAuth(config);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: "select_account",
  });

  try {
    const credential = await signInWithPopup(auth, provider);
    return await credential.user.getIdToken();
  } finally {
    await signOut(auth).catch(() => undefined);
  }
}
