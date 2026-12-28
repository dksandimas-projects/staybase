/**
 * Reusable in-memory Firestore mock for behavioral API handler tests.
 *
 * Key guarantees:
 * 1. Enforces Firestore's FOL-03 rule inside `runTransaction`: any `transaction.get()`
 *    called after `set` / `update` / `delete` throws the real SDK error.
 * 2. Atomic transactions: writes are staged and only committed if the transaction
 *    callback resolves without throwing.
 * 3. Supports arbitrary collections, subcollections, `where` (`==`, `!=`, `in`,
 *    `not-in`, `<`, `<=`, `>`, `>=`), `limit`, `orderBy`, and `Timestamp`/Date comparisons.
 */

type DocData = Record<string, any>;

interface QueryFilter {
  field: string;
  op: string;
  value: any;
}

interface OrderClause {
  field: string;
  dir: "asc" | "desc";
}

function getFieldPath(obj: DocData | undefined, path: string): any {
  if (!obj) return undefined;
  const parts = path.split(".");
  let cur: any = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

function toComparable(val: any): any {
  if (val == null) return val;
  if (val instanceof Date) return val.getTime();
  if (typeof val === "object" && typeof val.toMillis === "function") return val.toMillis();
  if (typeof val === "object" && typeof val.toDate === "function") return val.toDate().getTime();
  return val;
}

function matchesFilter(doc: DocData, filter: QueryFilter): boolean {
  const actual = toComparable(getFieldPath(doc, filter.field));
  const expected = toComparable(filter.value);
  switch (filter.op) {
    case "==":
      return actual === expected;
    case "!=":
      return actual !== expected;
    case "<":
      return actual != null && expected != null && actual < expected;
    case "<=":
      return actual != null && expected != null && actual <= expected;
    case ">":
      return actual != null && expected != null && actual > expected;
    case ">=":
      return actual != null && expected != null && actual >= expected;
    case "in":
      return Array.isArray(filter.value) && filter.value.map(toComparable).includes(actual);
    case "not-in":
      return Array.isArray(filter.value) && !filter.value.map(toComparable).includes(actual);
    case "array-contains":
      return Array.isArray(actual) && actual.map(toComparable).includes(expected);
    default:
      throw new Error(`Unsupported in-memory Firestore operator: ${filter.op}`);
  }
}

function cloneValue<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return new Date(value.getTime()) as unknown as T;
  if (typeof value === "object" && typeof (value as any).toDate === "function") {
    return value; // preserve Firestore Timestamp instances
  }
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  if (typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) out[k] = cloneValue(v);
    }
    return out as T;
  }
  return value;
}

function applyDotUpdate(target: DocData, patch: DocData): DocData {
  const next = cloneValue(target);
  for (const [key, val] of Object.entries(patch)) {
    if (val === undefined) continue;
    if (key.includes(".")) {
      const parts = key.split(".");
      let cur = next;
      for (let i = 0; i < parts.length - 1; i++) {
        if (!cur[parts[i]] || typeof cur[parts[i]] !== "object") cur[parts[i]] = {};
        cur = cur[parts[i]];
      }
      cur[parts[parts.length - 1]] = cloneValue(val);
    } else {
      next[key] = cloneValue(val);
    }
  }
  return next;
}

export interface InMemoryFirestoreSeed {
  [collectionPath: string]: Record<string, DocData>;
}

export function createInMemoryFirestore(seed: InMemoryFirestoreSeed = {}) {
  const store = new Map<string, DocData>();
  let autoIdSeq = 0;

  const seedData = (data: InMemoryFirestoreSeed) => {
    for (const [collPath, docs] of Object.entries(data)) {
      for (const [docId, docData] of Object.entries(docs)) {
        store.set(`${collPath}/${docId}`, cloneValue(docData));
      }
    }
  };
  seedData(seed);

  const makeDocRef = (path: string): any => {
    const segments = path.split("/");
    const id = segments[segments.length - 1];
    return {
      __kind: "docRef",
      id,
      path,
      get parent() {
        return makeCollectionRef(segments.slice(0, -1).join("/"));
      },
      get: async () => makeDocSnap(path),
      set: async (data: DocData, opts?: { merge?: boolean }) => {
        if (opts?.merge && store.has(path)) {
          store.set(path, applyDotUpdate(store.get(path)!, data));
        } else {
          store.set(path, cloneValue(data));
        }
      },
      update: async (patch: DocData) => {
        const cur = store.get(path);
        if (!cur) throw new Error(`NOT_FOUND: No document to update: ${path}`);
        store.set(path, applyDotUpdate(cur, patch));
      },
      delete: async () => {
        store.delete(path);
      },
      collection: (sub: string) => makeCollectionRef(`${path}/${sub}`)
    };
  };

  const makeDocSnap = (path: string) => {
    const exists = store.has(path);
    const segments = path.split("/");
    const id = segments[segments.length - 1];
    const snapshotData = exists ? cloneValue(store.get(path)!) : undefined;
    return {
      id,
      ref: makeDocRef(path),
      exists,
      data: () => (snapshotData ? cloneValue(snapshotData) : undefined)
    };
  };

  const runQuery = (
    collPath: string,
    filters: QueryFilter[],
    orders: OrderClause[],
    limitCount: number | null
  ) => {
    const prefix = `${collPath}/`;
    const matched: Array<{ path: string; id: string; data: DocData }> = [];
    for (const [path, data] of store.entries()) {
      if (!path.startsWith(prefix)) continue;
      const remainder = path.slice(prefix.length);
      // Direct children only (no nested subcollection docs)
      if (remainder.includes("/")) continue;
      if (filters.every((f) => matchesFilter(data, f))) {
        matched.push({ path, id: remainder, data });
      }
    }
    if (orders.length > 0) {
      matched.sort((a, b) => {
        for (const o of orders) {
          const av = toComparable(getFieldPath(a.data, o.field));
          const bv = toComparable(getFieldPath(b.data, o.field));
          if (av === bv) continue;
          const cmp = av < bv ? -1 : 1;
          return o.dir === "desc" ? -cmp : cmp;
        }
        return 0;
      });
    }
    const sliced = limitCount !== null ? matched.slice(0, limitCount) : matched;
    const docs = sliced.map((entry) => makeDocSnap(entry.path));
    return {
      empty: docs.length === 0,
      size: docs.length,
      docs,
      forEach: (cb: (d: any) => void) => docs.forEach(cb)
    };
  };

  const makeQuery = (
    collPath: string,
    filters: QueryFilter[] = [],
    orders: OrderClause[] = [],
    limitCount: number | null = null
  ): any => ({
    __kind: "query",
    path: collPath,
    where: (field: string, op: string, value: any) =>
      makeQuery(collPath, [...filters, { field, op, value }], orders, limitCount),
    orderBy: (field: string, dir: "asc" | "desc" = "asc") =>
      makeQuery(collPath, filters, [...orders, { field, dir }], limitCount),
    limit: (n: number) => makeQuery(collPath, filters, orders, n),
    get: async () => runQuery(collPath, filters, orders, limitCount)
  });

  const makeCollectionRef = (collPath: string): any => ({
    ...makeQuery(collPath),
    doc: (docId?: string) => {
      const id = docId ?? `auto-${++autoIdSeq}`;
      return makeDocRef(`${collPath}/${id}`);
    },
    add: async (data: DocData) => {
      const id = `auto-${++autoIdSeq}`;
      const path = `${collPath}/${id}`;
      store.set(path, cloneValue(data));
      return makeDocRef(path);
    }
  });

  const db: any = {
    collection: (name: string) => makeCollectionRef(name),
    doc: (path: string) => makeDocRef(path),
    runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
      let hasWritten = false;
      const stagedOps: Array<
        | { type: "set"; path: string; data: DocData; merge?: boolean }
        | { type: "update"; path: string; patch: DocData }
        | { type: "delete"; path: string }
      > = [];

      const tx = {
        get: async (target: any) => {
          if (hasWritten) {
            throw new Error(
              "Firestore transactions require all reads to be executed before all writes"
            );
          }
          if (target?.__kind === "docRef") {
            return makeDocSnap(target.path);
          }
          if (target?.__kind === "query" || typeof target?.get === "function") {
            return await target.get();
          }
          throw new Error("Unsupported transaction.get target");
        },
        set: (ref: any, data: DocData, opts?: { merge?: boolean }) => {
          hasWritten = true;
          stagedOps.push({ type: "set", path: ref.path, data: cloneValue(data), merge: opts?.merge });
          return tx;
        },
        update: (ref: any, patch: DocData) => {
          hasWritten = true;
          stagedOps.push({ type: "update", path: ref.path, patch: cloneValue(patch) });
          return tx;
        },
        delete: (ref: any) => {
          hasWritten = true;
          stagedOps.push({ type: "delete", path: ref.path });
          return tx;
        }
      };

      const result = await fn(tx);

      // Commit atomically only after callback resolves
      for (const op of stagedOps) {
        if (op.type === "set") {
          if (op.merge && store.has(op.path)) {
            store.set(op.path, applyDotUpdate(store.get(op.path)!, op.data));
          } else {
            store.set(op.path, op.data);
          }
        } else if (op.type === "update") {
          const cur = store.get(op.path);
          if (!cur) throw new Error(`NOT_FOUND: No document to update: ${op.path}`);
          store.set(op.path, applyDotUpdate(cur, op.patch));
        } else if (op.type === "delete") {
          store.delete(op.path);
        }
      }
      return result;
    },
    /** Test inspection helpers */
    _store: store,
    _seed: seedData,
    _clear: () => {
      store.clear();
      autoIdSeq = 0;
    },
    _getDoc: (path: string) => (store.has(path) ? cloneValue(store.get(path)!) : undefined),
    _listCollection: (collPath: string) => {
      const prefix = `${collPath}/`;
      const out: Array<{ id: string; data: DocData }> = [];
      for (const [path, data] of store.entries()) {
        if (!path.startsWith(prefix)) continue;
        const remainder = path.slice(prefix.length);
        if (remainder.includes("/")) continue;
        out.push({ id: remainder, data: cloneValue(data) });
      }
      return out;
    }
  };

  return db;
}

export function createMockRes() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: undefined as any,
    setHeader(key: string, val: string) {
      res.headers[key.toLowerCase()] = val;
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: any) {
      res.body = payload;
      return res;
    },
    send(payload: any) {
      res.body = payload;
      return res;
    }
  };
  return res;
}
