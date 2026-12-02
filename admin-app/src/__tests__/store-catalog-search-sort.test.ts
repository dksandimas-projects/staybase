import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { StoreItem } from "../context/AdminContext";
import {
  filterAndSortAdminStoreItems,
  hasActiveAdminStoreFilters,
  type AdminStoreFilterOptions
} from "../utils/storeCatalogView";

const SAMPLE_ITEMS: StoreItem[] = [
  {
    id: "1",
    name: "Bohol Peanut Kisses",
    category: "snacks",
    description: "Classic local Bohol peanut cookies",
    price: 95,
    stock: 12,
    imageUrl: "",
    isActive: true,
    createdAt: "2026-07-01T08:00:00.000Z"
  },
  {
    id: "2",
    name: "Bottled Water",
    category: "drinks",
    description: "500ml purified mineral water",
    price: 35,
    stock: null,
    imageUrl: "",
    isActive: true,
    createdAt: "2026-07-02T08:00:00.000Z"
  },
  {
    id: "3",
    name: "Toothbrush Kit",
    category: "toiletries",
    description: "Travel toothbrush and toothpaste",
    price: 60,
    stock: 3,
    imageUrl: "",
    isActive: true,
    createdAt: "2026-07-05T08:00:00.000Z"
  },
  {
    id: "4",
    name: "Beach Towel Rental",
    category: "rentals",
    description: "Large cotton beach towel",
    price: 150,
    stock: 0,
    imageUrl: "",
    isActive: true,
    createdAt: "2026-07-04T08:00:00.000Z"
  },
  {
    id: "5",
    name: "Mango Juice",
    category: "drinks",
    description: "Chilled Philippine mango nectar",
    price: 80,
    stock: 5,
    imageUrl: "",
    isActive: false,
    createdAt: "2026-07-06T08:00:00.000Z"
  }
];

const DEFAULT_OPTIONS: AdminStoreFilterOptions = {
  search: "",
  category: "all",
  status: "all",
  stock: "all",
  sort: "name-asc",
  lowStockThreshold: 5
};

describe("storeCatalogView — admin store catalog search, filters, and sorting", () => {
  it("matches search trimmed and case-insensitively across name and description", () => {
    const byName = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      search: "  peanut  "
    });
    expect(byName.map((item) => item.id)).toEqual(["1"]);

    const byDescription = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      search: "MINERAL"
    });
    expect(byDescription.map((item) => item.id)).toEqual(["2"]);
  });

  it("filters by category, status, and stock with AND semantics", () => {
    const activeDrinks = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      category: "drinks",
      status: "active"
    });
    expect(activeDrinks.map((item) => item.id)).toEqual(["2"]);

    const inactiveItems = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      status: "inactive"
    });
    expect(inactiveItems.map((item) => item.id)).toEqual(["5"]);

    const lowStock = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      stock: "low-stock",
      lowStockThreshold: 5
    });
    expect(lowStock.map((item) => item.id)).toEqual(["5", "3"]);

    const outOfStock = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      stock: "out-of-stock"
    });
    expect(outOfStock.map((item) => item.id)).toEqual(["4"]);

    const unlimited = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      stock: "unlimited"
    });
    expect(unlimited.map((item) => item.id)).toEqual(["2"]);

    const inStock = filterAndSortAdminStoreItems(SAMPLE_ITEMS, {
      ...DEFAULT_OPTIONS,
      stock: "in-stock"
    });
    expect(inStock.map((item) => item.id)).toEqual(["1", "2", "5", "3"]);
  });

  it("supports all sort options with deterministic alphabetical tie-breaking", () => {
    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "name-asc" }).map((i) => i.name)
    ).toEqual([
      "Beach Towel Rental",
      "Bohol Peanut Kisses",
      "Bottled Water",
      "Mango Juice",
      "Toothbrush Kit"
    ]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "name-desc" }).map((i) => i.name)
    ).toEqual([
      "Toothbrush Kit",
      "Mango Juice",
      "Bottled Water",
      "Bohol Peanut Kisses",
      "Beach Towel Rental"
    ]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "price-asc" }).map((i) => i.id)
    ).toEqual(["2", "3", "5", "1", "4"]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "price-desc" }).map((i) => i.id)
    ).toEqual(["4", "1", "5", "3", "2"]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "stock-asc" }).map((i) => i.id)
    ).toEqual(["4", "3", "5", "1", "2"]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "stock-desc" }).map((i) => i.id)
    ).toEqual(["2", "1", "5", "3", "4"]);

    expect(
      filterAndSortAdminStoreItems(SAMPLE_ITEMS, { ...DEFAULT_OPTIONS, sort: "newest" }).map((i) => i.id)
    ).toEqual(["5", "3", "4", "2", "1"]);
  });

  it("reports active filter state accurately", () => {
    expect(hasActiveAdminStoreFilters({ search: "   ", category: "all", status: "all", stock: "all" })).toBe(false);
    expect(hasActiveAdminStoreFilters({ search: "water", category: "all", status: "all", stock: "all" })).toBe(true);
    expect(hasActiveAdminStoreFilters({ search: "", category: "drinks", status: "all", stock: "all" })).toBe(true);
    expect(hasActiveAdminStoreFilters({ search: "", category: "all", status: "active", stock: "all" })).toBe(true);
    expect(hasActiveAdminStoreFilters({ search: "", category: "all", status: "all", stock: "low-stock" })).toBe(true);
  });

  it("wires search, status/stock filters, sort, and clear-filters into SettingsPage", () => {
    const settingsSrc = fs.readFileSync(
      path.resolve(__dirname, "../pages/SettingsPage.tsx"),
      "utf8"
    );
    expect(settingsSrc).toContain('aria-label="Search store catalog"');
    expect(settingsSrc).toContain('aria-label="Filter catalog by status"');
    expect(settingsSrc).toContain('aria-label="Filter catalog by stock"');
    expect(settingsSrc).toContain('aria-label="Sort store catalog"');
    expect(settingsSrc).toContain("No items match your filters");
  });

  it("wires in-stock filter and sort selector into guest IntercomPage", () => {
    const intercomSrc = fs.readFileSync(
      path.resolve(__dirname, "../../../guest-app/src/pages/IntercomPage.tsx"),
      "utf8"
    );
    expect(intercomSrc).toContain('aria-label="Sort shop items"');
    expect(intercomSrc).toContain("In stock only");
  });
});
