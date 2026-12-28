import { z } from "zod";
import { isValidIsoDate } from "../utils/stayRange";

export const BOOKING_EDIT_ALLOWED_STATUSES = [
  "pending",
  "payment-uploaded",
  "payment-confirmed",
  "confirmed",
  "checked-in",
] as const;

export const BOOKING_EDIT_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "withdrawn",
] as const;

export type BookingEditRequestStatus = (typeof BOOKING_EDIT_REQUEST_STATUSES)[number];

export const BookingEditChangesSchema = z
  .object({
    guestName: z.string().trim().min(1).max(120).optional(),
    guestEmail: z
      .string()
      .trim()
      .email()
      .max(160)
      .transform((v) => v.toLowerCase())
      .optional(),
    guestPhone: z.string().trim().min(1).max(40).optional(),
    checkIn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((val) => isValidIsoDate(val), "Invalid calendar date.")
      .optional(),
    checkOut: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((val) => isValidIsoDate(val), "Invalid calendar date.")
      .optional(),
    roomId: z.string().trim().min(1).max(64).optional(),
    roomType: z.string().trim().min(1).max(64).optional(),
    numAdults: z.number().int().min(1).max(20).optional(),
    numChildren: z.number().int().min(0).max(20).optional(),
    extraBedCount: z.number().int().min(0).max(20).optional(),
    totalPriceOverride: z.number().finite().min(0).max(1_000_000).nullable().optional(),
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "At least one field change is required.",
  });

export type BookingEditChanges = z.infer<typeof BookingEditChangesSchema>;

export const PaymentCorrectionChangesSchema = z
  .object({
    paymentId: z.string().trim().min(1).max(128),
    paymentPath: z
      .string()
      .trim()
      .regex(/^(reservations|bookings)\/[^/]+\/payments\/[^/]+$/),
    amount: z.number().finite().positive().max(1_000_000),
    method: z.string().trim().min(1).max(64),
    transactionReference: z.string().trim().max(128).nullable().optional(),
  })
  .strict();

export type PaymentCorrectionChanges = z.infer<typeof PaymentCorrectionChangesSchema>;

export const CreateBookingEditRequestSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("booking-edit"),
      bookingId: z.string().trim().min(1).max(64),
      reason: z.string().trim().min(1, "Reason is required").max(500),
      applyImmediately: z.boolean().optional().default(false),
      notifyGuest: z.boolean().optional().default(false),
      changes: BookingEditChangesSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("payment-correction"),
      bookingId: z.string().trim().min(1).max(64),
      reason: z.string().trim().min(1, "Reason is required").max(500),
      applyImmediately: z.boolean().optional().default(false),
      notifyGuest: z.boolean().optional().default(false),
      changes: PaymentCorrectionChangesSchema,
    })
    .strict(),
]);

export type CreateBookingEditRequestInput = z.infer<typeof CreateBookingEditRequestSchema>;

export const WithdrawBookingEditRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(128),
  })
  .strict();

export type WithdrawBookingEditRequestInput = z.infer<typeof WithdrawBookingEditRequestSchema>;

export const ApproveBookingEditRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(128),
    notifyGuest: z.boolean().optional().default(false),
  })
  .strict();

export type ApproveBookingEditRequestInput = z.infer<typeof ApproveBookingEditRequestSchema>;

export const RejectBookingEditRequestSchema = z
  .object({
    requestId: z.string().trim().min(1).max(128),
    rejectionReason: z.string().trim().min(1, "Rejection reason is required").max(500),
  })
  .strict();

export type RejectBookingEditRequestInput = z.infer<typeof RejectBookingEditRequestSchema>;

export interface BookingEditSnapshot {
  guestName?: string;
  guestEmail?: string;
  guestPhone?: string;
  checkIn?: string;
  checkOut?: string;
  roomId?: string;
  roomNumber?: string;
  roomType?: string;
  numAdults?: number;
  numChildren?: number;
  extraBedCount?: number;
  totalPrice?: number;
}

export interface PaymentCorrectionSnapshot {
  paymentId: string;
  paymentPath: string;
  amount: number;
  method: string;
  transactionReference: string | null;
}

export interface BookingEditRequest {
  id: string;
  kind: "booking-edit" | "payment-correction";
  bookingId: string;
  bookingRef: string;
  reservationId: string | null;
  reservationRef: string | null;
  roomNumber: string | null;
  status: BookingEditRequestStatus;
  reason: string;
  before: BookingEditSnapshot | PaymentCorrectionSnapshot;
  after: BookingEditSnapshot | PaymentCorrectionSnapshot;
  changes: BookingEditChanges | PaymentCorrectionChanges;
  priceDelta: number;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  resolvedBy?: string | null;
  resolvedByName?: string | null;
  resolvedAt?: string | null;
  rejectionReason?: string | null;
  notifyGuest?: boolean;
}
