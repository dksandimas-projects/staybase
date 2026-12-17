import { beforeEach, describe, expect, test, vi } from "vitest";
import handler from "../../server/apiRouter";
import {
  sendBookingTrigger,
  sendStaffNewBookingTrigger,
  sendVerificationEmailTrigger
} from "../../server/handlers/email";
import { resend } from "../../server/lib/resend";

let mockEmailTriggersDoc: { exists: boolean; data?: () => any } | Error = { exists: false };
let mockBookingDoc: any = null;

vi.mock("../../server/lib/resend", () => ({
  resend: {
    emails: {
      send: vi.fn().mockResolvedValue({ id: "mock_email_id" })
    }
  }
}));

vi.mock("../../server/lib/firebase-admin", () => {
  return {
    adminDb: {
      collection: vi.fn((name: string) => {
        if (name === "settings") {
          return {
            doc: vi.fn((docId: string) => ({
              get: vi.fn(async () => {
                if (docId === "emailTriggers") {
                  if (mockEmailTriggersDoc instanceof Error) {
                    throw mockEmailTriggersDoc;
                  }
                  return mockEmailTriggersDoc;
                }
                return { exists: false, data: () => ({}) };
              })
            }))
          };
        }
        if (name === "bookings") {
          return {
            doc: vi.fn(() => ({
              get: vi.fn(async () => ({
                exists: Boolean(mockBookingDoc),
                id: mockBookingDoc?.id || "booking_1",
                data: () => mockBookingDoc
              })),
              update: vi.fn().mockResolvedValue(undefined)
            })),
            where: vi.fn(() => ({
              where: vi.fn(() => ({
                get: vi.fn(async () => ({ docs: [] }))
              })),
              limit: vi.fn(() => ({
                get: vi.fn(async () => ({ empty: true, docs: [] }))
              })),
              get: vi.fn(async () => ({ empty: true, docs: [] }))
            }))
          };
        }
        return {
          doc: vi.fn(() => ({
            get: vi.fn(async () => ({ exists: false, data: () => ({}) })),
            update: vi.fn().mockResolvedValue(undefined)
          })),
          add: vi.fn().mockResolvedValue({ id: "mock_id" })
        };
      })
    },
    adminAuth: {
      verifyIdToken: vi.fn().mockResolvedValue({
        uid: "staff_1",
        role: "admin",
        email: "admin@sparkinn.test",
        email_verified: true
      })
    }
  };
});

const baseBooking = {
  id: "booking_1",
  bookingRef: "SI-20261212-00001",
  guestName: "Maria Santos",
  guestEmail: "maria@example.test",
  roomNumber: "101",
  roomName: "Standard Double",
  roomType: "standard-double",
  checkIn: new Date("2026-12-15T00:00:00.000Z"),
  checkOut: new Date("2026-12-17T00:00:00.000Z"),
  numNights: 2,
  totalPrice: 4000,
  paymentMethod: "gcash",
  status: "confirmed"
};

describe("ETT-01 email trigger toggles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = "test-cron-secret";
    mockEmailTriggersDoc = { exists: false };
    mockBookingDoc = { ...baseBooking };
  });

  test("fails open when settings/emailTriggers is missing or errors", async () => {
    mockEmailTriggersDoc = { exists: false };
    await sendBookingTrigger("booking-submitted", baseBooking);
    expect(resend.emails.send).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mockEmailTriggersDoc = new Error("Firestore unavailable");
    await sendStaffNewBookingTrigger(baseBooking);
    expect(resend.emails.send).toHaveBeenCalledTimes(1);
  });

  test("suppresses automatic trigger when explicitly set to false", async () => {
    mockEmailTriggersDoc = {
      exists: true,
      data: () => ({
        triggers: {
          "booking-submitted": false,
          "staff-new-booking": false
        }
      })
    };

    await sendBookingTrigger("booking-submitted", baseBooking);
    await sendStaffNewBookingTrigger(baseBooking);
    expect(resend.emails.send).not.toHaveBeenCalled();
  });

  test("suppresses required triggers when explicitly disabled (e.g. for testing)", async () => {
    mockEmailTriggersDoc = {
      exists: true,
      data: () => ({
        triggers: {
          "booking-confirmed": false,
          "spark-rewards-email-verification": false
        }
      })
    };

    await sendBookingTrigger("booking-confirmed", baseBooking);
    await sendVerificationEmailTrigger({
      guestName: "Maria Santos",
      email: "maria@example.test",
      verificationLink: "https://example.test/verify"
    });
    expect(resend.emails.send).not.toHaveBeenCalled();
  });

  test("cron checkin-reminder skips cleanly when disabled", async () => {
    mockEmailTriggersDoc = {
      exists: true,
      data: () => ({
        triggers: { "checkin-reminder": false }
      })
    };

    const res: any = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      setHeader: vi.fn().mockReturnThis(),
      end: vi.fn().mockReturnThis()
    };
    const req: any = {
      method: "GET",
      url: "/api/email/checkin-reminder",
      headers: {
        host: "localhost",
        authorization: "Bearer test-cron-secret"
      },
      socket: { remoteAddress: "127.0.0.1" }
    };

    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({ sent: 0, disabled: true })
      })
    );
    expect(resend.emails.send).not.toHaveBeenCalled();
  });

  test("staff manual resend bypasses disabled automatic trigger", async () => {
    mockEmailTriggersDoc = {
      exists: true,
      data: () => ({
        triggers: { "booking-submitted": false }
      })
    };

    const res: any = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      setHeader: vi.fn().mockReturnThis(),
      end: vi.fn().mockReturnThis()
    };
    const req: any = {
      method: "POST",
      url: "/api/email/booking-submitted",
      body: { bookingId: "booking_1" },
      headers: {
        host: "localhost",
        authorization: "Bearer staff-token"
      },
      socket: { remoteAddress: "127.0.0.1" }
    };

    await handler(req, res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(resend.emails.send).toHaveBeenCalledTimes(1);
  });
});
