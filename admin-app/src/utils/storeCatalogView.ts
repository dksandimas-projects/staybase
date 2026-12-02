import type { StoreItem } from "../context/AdminContext";

export type AdminStoreCategoryFilter = StoreItem["category"] | "all";
export type AdminStoreStatusFilter = "all" | "active" | "inactive";
export type AdminStoreStockFilter = "all" | "in-stock" | "low-stock" | "out-of-stock" | "unlimited";
export type AdminStoreSortOption =
  | "name-asc"
  | "name-desc"
  | "price-asc"
  | "price-desc"
  | "stock-asc"
  | "stock-desc"
  | "newest";

export interface AdminStoreFilterOptions {
  search: string;
  category: AdminStoreCategoryFilter;
  status: AdminStoreStatusFilter;
  stock: AdminStoreStockFilter;
  sort: AdminStoreSortOption;
  lowStockThreshold: number;
}

export const ADMIN_STORE_STATUS_OPTIONS: readonly { value: AdminStoreStatusFilter; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" }
];

export const ADMIN_STORE_STOCK_OPTIONS: readonly { value: AdminStoreStockFilter; label: string }[] = [
  { value: "all", label: "All stock" },
  { value: "in-stock", label: "In stock" },
  { value: "low-stock", label: "Low stock" },
  { value: "out-of-stock", label: "Out of stock" },
  { value: "unlimited", label: "Unlimited" }
];

export const ADMIN_STORE_SORT_OPTIONS: readonly { value: AdminStoreSortOption; label: string }[] = [
  { value: "name-asc", label: "Name (A–Z)" },
  { value: "name-desc", label: "Name (Z–A)" },
  { value: "price-asc", label: "Price: Low to High" },
  { value: "price-desc", label: "Price: High to Low" },
  { value: "stock-asc", label: "Stock: Low to High" },
  { value: "stock-desc", label: "Stock: High to Low" },
  { value: "newest", label: "Newest first" }
];

export function hasActiveAdminStoreFilters(
  options: Pick<AdminStoreFilterOptions, "search" | "category" | "status" | "stock">
): boolean {
  return (
    options.search.trim().length > 0 ||
    options.category !== "all" ||
    options.status !== "all" ||
    options.stock !== "all"
  );
}

function stockRank(stock: number | null): number {
  return stock === null ? Number.POSITIVE_INFINITY : stock;
}

function createdAtMs(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function filterAndSortAdminStoreItems(
  items: readonly StoreItem[],
  options: AdminStoreFilterOptions
): StoreItem[] {
  const normalizedQuery = options.search.trim().toLowerCase();
  const threshold = Number.isFinite(options.lowStockThreshold) ? Math.max(0, options.lowStockThreshold) : 0;

  const filtered = items.filter((item) => {
    if (options.category !== "all" && item.category !== options.category) {
      return false;
    }

    if (options.status === "active" && !item.isActive) {
      return false;
    }
    if (options.status === "inactive" && item.isActive) {
      return false;
    }

    if (options.stock === "in-stock" && !(item.stock === null || item.stock > 0)) {
      return false;
    }
    if (options.stock === "low-stock" && !(item.stock !== null && item.stock > 0 && item.stock <= threshold)) {
      return false;
    }
    if (options.stock === "out-of-stock" && item.stock !== 0) {
      return false;
    }
    if (options.stock === "unlimited" && item.stock !== null) {
      return false;
    }

    if (normalizedQuery.length > 0) {
      const haystack = `${item.name} ${item.description}`.toLowerCase();
      if (!haystack.includes(normalizedQuery)) {
        return false;
      }
    }

    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (options.sort) {
      case "name-desc":
        return b.name.localeCompare(a.name);
      case "price-asc":
        return a.price - b.price || a.name.localeCompare(b.name);
      case "price-desc":
        return b.price - a.price || a.name.localeCompare(b.name);
      case "stock-asc": {
        const diff = stockRank(a.stock) - stockRank(b.stock);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      case "stock-desc": {
        const diff = stockRank(b.stock) - stockRank(a.stock);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      case "newest": {
        const diff = createdAtMs(b.createdAt) - createdAtMs(a.createdAt);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
      }
      case "name-asc":
      default:
        return a.name.localeCompare(b.name);
    }
  });
}
