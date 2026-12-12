import {
  isEmailTriggerEnabled,
  isLockedEmailTrigger,
  type EmailTriggerAction
} from "@spark-inn/shared";
import { adminDb } from "./firebase-admin";

export interface EmailTriggerGateOptions {
  /**
   * True for staff-initiated manual resends from the booking drawer.
   * Manual resends bypass automatic trigger toggles (decision #349).
   */
  bypassTriggerToggle?: boolean;
}

/**
 * Checks `settings/emailTriggers.triggers[action]` on the server.
 * Fail-open: returns `true` if the document is missing, the key is absent,
 * the trigger is locked, or Firestore cannot be read.
 */
export async function isEmailTriggerEnabledServer(
  action: EmailTriggerAction,
  options?: EmailTriggerGateOptions
): Promise<boolean> {
  if (options?.bypassTriggerToggle) return true;
  if (isLockedEmailTrigger(action)) return true;

  try {
    const settingsCollection = adminDb.collection("settings");
    const docRef = settingsCollection?.doc?.("emailTriggers");
    if (!docRef || typeof docRef.get !== "function") {
      return true;
    }
    const snap = await docRef.get();
    if (!snap?.exists) return true;
    const data = snap.data() as { triggers?: Record<string, unknown> } | undefined;
    return isEmailTriggerEnabled(data?.triggers, action);
  } catch (error) {
    console.warn(`[email-triggers] Failed to read settings/emailTriggers for ${action}; failing open:`, error);
    return true;
  }
}
