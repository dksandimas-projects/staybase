import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const bookingsPageSrc = readFileSync(
  resolve(__dirname, "../pages/BookingsPage.tsx"),
  "utf8"
);
const dataTableSrc = readFileSync(
  resolve(__dirname, "../components/DataTable.tsx"),
  "utf8"
);
const drawerSrc = readFileSync(
  resolve(__dirname, "../components/Drawer.tsx"),
  "utf8"
);
const storeOrdersCardSrc = readFileSync(
  resolve(__dirname, "../components/BookingStoreOrdersCard.tsx"),
  "utf8"
);

describe("Booking list & MRB UX improvements", () => {
  it("only renders sort arrows on explicitly sortable columns with an onSort handler", () => {
    expect(dataTableSrc).toMatch(/sortable\?: boolean;/);
    expect(dataTableSrc).toMatch(/column\.sortable && onSort \?/);
  });

  it("gives MRB parent and child rows a left accent rail for visual grouping", () => {
    expect(dataTableSrc).toMatch(/rowVariant\?\.\(row\) === "parent" && "border-l-2 border-l-primary\/70/);
    expect(dataTableSrc).toMatch(/rowVariant\?\.\(row\) === "child" && "border-l-2 border-l-primary\/30"/);
  });

  it("shows individual room number chips under the collapsed MRB room count", () => {
    expect(bookingsPageSrc).toMatch(/row\.listChildBookings\.map\(\(child\) =>/);
    expect(bookingsPageSrc).toMatch(/\{child\.roomNumber\}/);
  });

  it("deduplicates the due amount out of the MRB status pill and surfaces single-room balance in Total", () => {
    const pillFn = bookingsPageSrc.match(
      /const renderReservationPaymentStatusPill = \([\s\S]*?\n  \};/
    );
    expect(pillFn, "expected renderReservationPaymentStatusPill").toBeTruthy();
    expect(pillFn![0]).not.toMatch(/due<\/span>/);
    expect(bookingsPageSrc).toMatch(/const balance = row\.status === "cancelled" \? 0 : getBookingFolio\(row\)\.balance;/);
  });

  it("aggregates ECK and special-request indicators across all child rooms on MRB parent rows", () => {
    expect(bookingsPageSrc).toMatch(
      /\(row\.listChildBookings \|\| \[\]\)\.filter\(\(child\) => child\.earlyCheckIn\?\.status === "requested"\)/
    );
    expect(bookingsPageSrc).toMatch(
      /\(row\.listChildBookings \|\| \[\]\)\.filter\(\(child\) => child\.earlyCheckIn\?\.status === "approved"\)/
    );
    expect(bookingsPageSrc).toMatch(/MessageSquareText/);
  });

  it("formats stay dates cleanly with singular/plural night handling and Title Case status labels", () => {
    expect(bookingsPageSrc).toMatch(/function formatBookingStatusLabel\(status: string\): string/);
    expect(bookingsPageSrc).toMatch(/function formatStayDateRange\(/);
    expect(bookingsPageSrc).toMatch(/numNights === 1 \? "night" : "nights"/);
  });

  it("keeps MRB parent + expanded child rows atomic across pagination", () => {
    expect(bookingsPageSrc).toMatch(/const bookingPaginationGroups = useMemo/);
    expect(bookingsPageSrc).toMatch(/bookingPaginationGroups\.length/);
  });

  it("offers a direct Manage button alongside Show/Hide rooms on MRB parent rows", () => {
    expect(bookingsPageSrc).toMatch(/title="Open group workspace & folio"/);
    expect(bookingsPageSrc).toMatch(/Manage/);
  });

  it("expands Spark Essentials orders card in the booking drawer by default", () => {
    expect(storeOrdersCardSrc).toMatch(/const \[isExpanded, setIsExpanded\] = useState\(true\);/);
    expect(storeOrdersCardSrc).toMatch(/setIsExpanded\(true\);/);
  });

  it("locks background page scroll (body, html, and main) whenever a Drawer is open on desktop or mobile", () => {
    expect(drawerSrc).toMatch(/useLockBodyScroll\(open\);/);
    expect(drawerSrc).toMatch(/document\.querySelector\("main"\)/);
    expect(drawerSrc).toMatch(/overscroll-contain/);
  });
});
