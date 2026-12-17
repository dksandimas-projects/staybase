// Per ETT-01 (decision #349, 2026-12-12): single source of truth for
// transactional email triggers, their Settings → Email catalog metadata,
// and fail-open enabled/disabled resolution.
//
// Stored in Firestore at `settings/emailTriggers.triggers` as a map of
// `{ [action]: boolean }`. Missing document, missing key, or invalid value
// resolves to `true` (fail-open). Required triggers (`REQUIRED_EMAIL_TRIGGERS`)
// are excluded from the "Disable all optional emails" bulk switch, but can
// still be toggled individually (e.g. during testing).

export type EmailTriggerAction =
  | "booking-submitted"
  | "payment-confirmed"
  | "payment-rejected"
  | "booking-confirmed"
  | "booking-confirmed-with-balance"
  | "checkin-reminder"
  | "booking-rescheduled"
  | "booking-cancelled"
  | "booking-cancelled-reservation"
  | "booking-refund-processed"
  | "discount-rejected"
  | "corporate-inquiry"
  | "corporate-inquiry-confirmation"
  | "contact-inquiry"
  | "contact-confirmation"
  | "early-checkin-request"
  | "early-checkin-resolve"
  | "voucher-issued"
  | "spark-rewards-email-verification"
  | "store-order-delivered"
  | "store-order-cancelled"
  | "staff-new-booking"
  | "staff-new-payment"
  | "staff-guest-cancellation"
  | "staff-refund-review";

export interface EmailTriggerCatalogItem {
  action: EmailTriggerAction;
  label: string;
  description: string;
  required?: boolean;
  requiredReason?: string;
  locked?: boolean;
  lockedReason?: string;
  offWarning?: string;
}

export interface EmailTriggerGroup {
  label: string;
  triggers: EmailTriggerCatalogItem[];
}

/**
 * Core templates excluded from the "Disable all optional emails" bulk toggle.
 * They can still be toggled off individually (for example during testing).
 */
export const REQUIRED_EMAIL_TRIGGERS: ReadonlySet<EmailTriggerAction> = new Set<EmailTriggerAction>([
  "booking-confirmed",
  "spark-rewards-email-verification"
]);

/**
 * Hard-locked triggers that can never be disabled. Currently empty so admins
 * can disable any template individually during testing.
 */
export const LOCKED_EMAIL_TRIGGERS: ReadonlySet<EmailTriggerAction> = new Set<EmailTriggerAction>();

export const EMAIL_TRIGGER_GROUPS: EmailTriggerGroup[] = [
  {
    label: "Bookings & payments",
    triggers: [
      {
        action: "booking-submitted",
        label: "Booking Submitted",
        description: "Guest receives acknowledgment when a booking request is submitted"
      },
      {
        action: "payment-confirmed",
        label: "Payment Confirmed",
        description: "Guest notified when their payment is verified and fully paid"
      },
      {
        action: "payment-rejected",
        label: "Payment Rejected",
        description: "Guest receives the rejection reason and a link to upload a corrected proof",
        offWarning: "Guests won't be emailed if their payment proof is rejected — contact them by phone or chat."
      },
      {
        action: "booking-confirmed",
        label: "Booking Confirmed",
        description: "Guest notified when booking is confirmed by front desk (includes receipt PDF)",
        required: true,
        requiredReason: "Required for normal operations — excluded from bulk disable, but can be turned off individually for testing.",
        offWarning: "Required template is off — guests won't receive their booking confirmation or receipt PDF. Turn back on after testing."
      },
      {
        action: "booking-confirmed-with-balance",
        label: "Booking Confirmed (Balance Due)",
        description: "Guest notified when booking is confirmed with a remaining balance due at check-in"
      },
      {
        action: "checkin-reminder",
        label: "Check-in Reminder",
        description: "Scheduled daily cron reminds guests checking in tomorrow"
      },
      {
        action: "booking-rescheduled",
        label: "Booking Rescheduled",
        description: "Guest notified when their booking dates or room are updated"
      },
      {
        action: "booking-cancelled",
        label: "Booking Cancelled",
        description: "Guest receives cancellation confirmation",
        offWarning: "Guests won't receive written cancellation confirmation — notify them directly."
      },
      {
        action: "booking-cancelled-reservation",
        label: "Reservation Cancelled / Updated",
        description: "Guest receives multi-room reservation cancellation or partial-cancel update",
        offWarning: "Guests won't receive written multi-room cancellation updates — notify them directly."
      },
      {
        action: "booking-refund-processed",
        label: "Refund Processed",
        description: "Guest notified when a cancellation refund status changes or completes"
      },
      {
        action: "discount-rejected",
        label: "Discount Rejected",
        description: "Guest notified when their Senior/PWD ID cannot be verified"
      }
    ]
  },
  {
    label: "Requests & promotions",
    triggers: [
      {
        action: "corporate-inquiry",
        label: "Corporate Inquiry — Staff",
        description: "Staff notified when a new corporate inquiry is submitted"
      },
      {
        action: "corporate-inquiry-confirmation",
        label: "Corporate Inquiry — Guest",
        description: "Submitter receives confirmation that their corporate inquiry was received"
      },
      {
        action: "contact-inquiry",
        label: "Contact Inquiry — Staff",
        description: "Staff receives the details from a new public contact-form submission"
      },
      {
        action: "contact-confirmation",
        label: "Contact Inquiry — Guest",
        description: "Submitter receives confirmation that their contact message was received"
      },
      {
        action: "early-checkin-request",
        label: "Early Check-in Request",
        description: "Staff notified when a member requests early check-in"
      },
      {
        action: "early-checkin-resolve",
        label: "Early Check-in Resolution",
        description: "Guest notified when an early check-in request is approved or declined"
      },
      {
        action: "voucher-issued",
        label: "Voucher Issued",
        description: "Guest receives a newly issued promotional voucher and redemption details"
      },
      {
        action: "spark-rewards-email-verification",
        label: "Rewards Email Verification",
        description: "Member receives a verification link to confirm their email address",
        required: true,
        requiredReason: "Required for normal operations — excluded from bulk disable, but can be turned off individually for testing.",
        offWarning: "Required template is off — members won't receive email verification links. Turn back on after testing."
      }
    ]
  },
  {
    label: "In-room store",
    triggers: [
      {
        action: "store-order-delivered",
        label: "Store Order Delivered",
        description: "Guest receives delivery confirmation and a feedback link"
      },
      {
        action: "store-order-cancelled",
        label: "Store Order Cancelled",
        description: "Guest receives cancellation and payment guidance"
      }
    ]
  },
  {
    label: "Staff alerts",
    triggers: [
      {
        action: "staff-new-booking",
        label: "New Online Booking",
        description: "Staff notified when a guest creates a new online booking"
      },
      {
        action: "staff-new-payment",
        label: "New Payment Proof",
        description: "Staff notified when a guest uploads a payment proof"
      },
      {
        action: "staff-guest-cancellation",
        label: "Guest Self-Cancellation",
        description: "Staff notified when a guest cancels their own booking via My Booking"
      },
      {
        action: "staff-refund-review",
        label: "Store Refund Review",
        description: "Staff notified when a guest cancels a paid GCash in-room store order"
      }
    ]
  }
];

export const EMAIL_TRIGGER_ACTIONS: EmailTriggerAction[] = EMAIL_TRIGGER_GROUPS.flatMap((group) =>
  group.triggers.map((trigger) => trigger.action)
);

export type EmailTriggersMap = Record<EmailTriggerAction, boolean>;

export function isRequiredEmailTrigger(action: EmailTriggerAction): boolean {
  return REQUIRED_EMAIL_TRIGGERS.has(action);
}

export function isLockedEmailTrigger(action: EmailTriggerAction): boolean {
  return LOCKED_EMAIL_TRIGGERS.has(action);
}

function normalizeTriggerFlag(raw: unknown): boolean {
  if (raw === false) return false;
  if (typeof raw === "string" && raw.trim().toLowerCase() === "false") return false;
  return true;
}

/**
 * Fail-open check for whether automatic sending is enabled for `action`.
 * Locked triggers always return `true` regardless of stored value.
 */
export function isEmailTriggerEnabled(
  triggersMap: Partial<Record<string, unknown>> | null | undefined,
  action: EmailTriggerAction
): boolean {
  if (LOCKED_EMAIL_TRIGGERS.has(action)) return true;
  if (!triggersMap || typeof triggersMap !== "object") return true;
  return normalizeTriggerFlag((triggersMap as Record<string, unknown>)[action]);
}

/**
 * Normalizes a raw `settings/emailTriggers.triggers` object into a complete
 * `Record<EmailTriggerAction, boolean>` map, defaulting absent entries to `true`
 * and forcing locked triggers to `true`.
 */
export function normalizeEmailTriggersMap(raw: unknown): EmailTriggersMap {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const result = {} as EmailTriggersMap;
  for (const action of EMAIL_TRIGGER_ACTIONS) {
    result[action] = isEmailTriggerEnabled(source, action);
  }
  return result;
}

export function countActiveEmailTriggers(
  triggersMap: Partial<Record<string, unknown>> | null | undefined
): { active: number; total: number } {
  const normalized = normalizeEmailTriggersMap(triggersMap);
  const total = EMAIL_TRIGGER_ACTIONS.length;
  const active = EMAIL_TRIGGER_ACTIONS.filter((action) => normalized[action]).length;
  return { active, total };
}

/**
 * Returns `true` when every email trigger is disabled.
 */
export function areAllEmailTriggersDisabled(
  triggersMap: Partial<Record<string, unknown>> | null | undefined
): boolean {
  const { active } = countActiveEmailTriggers(triggersMap);
  return active === 0;
}

/**
 * Builds a full `EmailTriggersMap` with every non-locked trigger (including
 * required templates) set to `enabled`.
 */
export function setAllEmailTriggers(enabled: boolean): EmailTriggersMap {
  const result = {} as EmailTriggersMap;
  for (const action of EMAIL_TRIGGER_ACTIONS) {
    result[action] = LOCKED_EMAIL_TRIGGERS.has(action) ? true : enabled;
  }
  return result;
}

/**
 * Counts optional (non-required) and required email triggers.
 */
export function countOptionalEmailTriggers(
  triggersMap: Partial<Record<string, unknown>> | null | undefined
): { active: number; total: number; required: number } {
  const normalized = normalizeEmailTriggersMap(triggersMap);
  const optionalActions = EMAIL_TRIGGER_ACTIONS.filter(
    (action) => !REQUIRED_EMAIL_TRIGGERS.has(action) && !LOCKED_EMAIL_TRIGGERS.has(action)
  );
  const active = optionalActions.filter((action) => normalized[action]).length;
  return {
    active,
    total: optionalActions.length,
    required: EMAIL_TRIGGER_ACTIONS.length - optionalActions.length
  };
}

/**
 * Returns `true` when every optional (non-required) email trigger is disabled.
 * Required triggers are excluded from the bulk toggle and do not affect this check.
 */
export function areAllOptionalEmailTriggersDisabled(
  triggersMap: Partial<Record<string, unknown>> | null | undefined
): boolean {
  const { active } = countOptionalEmailTriggers(triggersMap);
  return active === 0;
}

/**
 * Builds a full `EmailTriggersMap` with all optional (non-required) triggers set
 * to `enabled`. Required triggers preserve their current state from `currentTriggers`
 * (defaulting to `true`), and any hard-locked triggers stay `true`.
 */
export function setAllOptionalEmailTriggers(
  enabled: boolean,
  currentTriggers?: Partial<Record<string, unknown>> | null
): EmailTriggersMap {
  const current = normalizeEmailTriggersMap(currentTriggers);
  const result = {} as EmailTriggersMap;
  for (const action of EMAIL_TRIGGER_ACTIONS) {
    if (LOCKED_EMAIL_TRIGGERS.has(action)) {
      result[action] = true;
    } else if (REQUIRED_EMAIL_TRIGGERS.has(action)) {
      result[action] = current[action];
    } else {
      result[action] = enabled;
    }
  }
  return result;
}
