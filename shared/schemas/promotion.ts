import { z } from "zod";
import { isValidIsoDate } from "../utils/stayRange";

const isoDateField = (label: string) =>
  z.string().refine((val) => isValidIsoDate(val), { message: `Invalid ${label}` });

export const PromotionStatusSchema = z.enum(["draft", "active", "paused"]);
export const PromotionPricingTypeSchema = z.enum(["fixed_rate", "percent_off", "amount_off"]);
export const PromotionApplicationModeSchema = z.enum(["auto", "link_only"]);

export const PromotionWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    slug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens only"),
    tagline: z.string().trim().max(240).default(""),
    badgeLabel: z.string().trim().max(48).default("Promo Rate"),
    termsText: z.string().trim().max(2000).default(""),
    posterImageUrl: z.string().trim().url().max(2048).optional().or(z.literal("")),
    status: PromotionStatusSchema.default("draft"),
    showOnHomepage: z.boolean().default(false),
    applicationMode: PromotionApplicationModeSchema.default("auto"),
    bookingStartDate: isoDateField("booking start date"),
    bookingEndDate: isoDateField("booking end date"),
    stayStartDate: isoDateField("stay start date"),
    stayEndDate: isoDateField("stay end date"),
    pricingType: PromotionPricingTypeSchema,
    rateByRoomType: z.record(z.string(), z.coerce.number().finite().min(0)).default({}),
    discountValue: z.coerce.number().finite().min(0).optional(),
    applicableRoomTypes: z.array(z.string().trim().min(1)).default([]),
    extraBedRateOverride: z.coerce.number().finite().min(0).nullable().optional(),
    includedBreakfastGuestsPerRoom: z.coerce.number().int().min(0).max(20).default(0),
    allowVoucherStacking: z.boolean().default(false),
    allowMemberDiscountStacking: z.boolean().default(false),
    allowWalkIn: z.boolean().default(true),
    beatsSeasonalOverride: z.boolean().default(true),
    repriceOnRescheduleOutsideWindow: z.boolean().default(true),
    priority: z.coerce.number().int().min(-1000).max(1000).default(0),
    // Phase 2 (PRM-09..11): eligibility constraints & booking cap
    minNights: z.coerce.number().int().min(1).max(365).nullable().optional().default(null),
    applicableDaysOfWeek: z
      .array(z.coerce.number().int().min(0).max(6))
      .max(7)
      .optional()
      .default([]),
    blackoutDates: z
      .array(isoDateField("blackout date"))
      .max(365)
      .optional()
      .default([]),
    usageCap: z.coerce.number().int().min(1).max(1_000_000).nullable().optional().default(null),
  })
  .superRefine((data, ctx) => {
    if (data.bookingStartDate > data.bookingEndDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["bookingEndDate"],
        message: "Booking end date must be on or after booking start date",
      });
    }
    if (data.stayStartDate > data.stayEndDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["stayEndDate"],
        message: "Stay end date must be on or after stay start date",
      });
    }
    if (data.pricingType === "fixed_rate") {
      const validRates = Object.values(data.rateByRoomType).filter(
        (v) => Number.isFinite(v) && v >= 0
      );
      if (validRates.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["rateByRoomType"],
          message: "Provide at least one room type promotional rate",
        });
      }
    } else if (data.pricingType === "percent_off") {
      const val = Number(data.discountValue ?? 0);
      if (!Number.isFinite(val) || val < 1 || val > 99) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discountValue"],
          message: "Percent off must be between 1 and 99",
        });
      }
    } else if (data.pricingType === "amount_off") {
      const val = Number(data.discountValue ?? 0);
      if (!Number.isFinite(val) || val <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["discountValue"],
          message: "Amount off must be greater than 0",
        });
      }
    }
  });

export type PromotionWriteInput = z.infer<typeof PromotionWriteSchema>;
