import { Capacitor } from "@capacitor/core";
import { IndexedDbOfflineStore, MemoryOfflineStore } from "./indexeddb-store";
import { SqliteOfflineStore } from "./sqlite-store";
import type { OfflineStore } from "./types";

let singletonStore: OfflineStore | null = null;

/**
 * Returns the platform-appropriate persistent OfflineStore:
 * - Native Android/iOS -> SQLite (@capacitor-community/sqlite)
 * - Web browser -> IndexedDB
 * - SSR / Node -> Memory store
 */
export function getOfflineStore(): OfflineStore {
  if (singletonStore) return singletonStore;

  if (typeof window === "undefined") {
    singletonStore = new MemoryOfflineStore();
    return singletonStore;
  }

  if (Capacitor.isNativePlatform()) {
    singletonStore = new SqliteOfflineStore();
    return singletonStore;
  }

  if (typeof indexedDB !== "undefined") {
    singletonStore = new IndexedDbOfflineStore();
    return singletonStore;
  }

  singletonStore = new MemoryOfflineStore();
  return singletonStore;
}

