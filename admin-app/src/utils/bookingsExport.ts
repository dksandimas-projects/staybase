import type { Booking, StoreOrder } from "../context/AdminContext";

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Prevent CSV formula injection in Excel/Sheets
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildBookingsCsv(bookings: Booking[]): string {
  const headers = [
    "Booking Ref",
    "Guest Name",
    "Room",
    "Room Type",
    "Check-In",
    "Check-Out",
    "Nights",
    "Adults",
    "Children",
    "Extra Persons",
    "Total Guests",
    "Status",
    "Total (PHP)",
    "Source"
  ];
  const lines = [headers.map(csvCell).join(",")];
  for (const b of bookings) {
    const adults = typeof b.numAdults === "number" ? b.numAdults : b.numGuests || 0;
    const children = typeof b.numChildren === "number" ? b.numChildren : 0;
    const extra = typeof b.extraBedCount === "number" ? b.extraBedCount : 0;
    lines.push([
      b.bookingRef,
      b.guestName,
      b.roomNumber,
      b.roomType,
      b.checkIn,
      b.checkOut,
      b.numNights,
      adults,
      children,
      extra,
      b.numGuests,
      b.status,
      b.totalPrice,
      b.source || ""
    ].map(csvCell).join(","));
  }
  return lines.join("\n");
}

export function buildStoreOrdersCsv(orders: StoreOrder[]): string {
  const headers = [
    "Order Ref",
    "Room",
    "Guest Name",
    "Items",
    "Total (PHP)",
    "Payment Method",
    "Status"
  ];
  const lines = [headers.map(csvCell).join(",")];
  for (const o of orders) {
    const itemsText = Array.isArray(o.items)
      ? o.items.map((i: any) => `${i.name} x${i.quantity}`).join("; ")
      : "";
    lines.push([
      o.orderRef,
      o.roomNumber,
      o.guestName,
      itemsText,
      o.totalAmount,
      o.paymentMethod || "",
      o.status
    ].map(csvCell).join(","));
  }
  return lines.join("\n");
}

export function triggerCsvDownload(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export type QuickAdvanceStoreStatus = {
  nextStatus: "confirmed" | "out-for-delivery" | "delivered";
  label: string;
};

export function getNextStoreOrderAction(status: string): QuickAdvanceStoreStatus | null {
  if (status === "placed") {
    return { nextStatus: "confirmed", label: "Confirm" };
  }
  if (status === "confirmed") {
    return { nextStatus: "out-for-delivery", label: "Send Out" };
  }
  if (status === "out-for-delivery") {
    return { nextStatus: "delivered", label: "Mark Delivered" };
  }
  return null;
}
