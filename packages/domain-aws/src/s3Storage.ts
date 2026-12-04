import { z } from 'zod';

/** Storage classes exercised by the general-purpose bucket simulator. Other observed classes remain visible. */
export const STORAGE_CLASSES = ['STANDARD', 'INTELLIGENT_TIERING', 'STANDARD_IA', 'GLACIER_IR', 'GLACIER', 'DEEP_ARCHIVE'] as const;
export type StorageClass = typeof STORAGE_CLASSES[number];
export type StorageProfile = StorageClass | 'mixed' | 'empty' | 'unknown';
export const STORAGE_CLASS_NAMES: Record<StorageClass, string> = {
  STANDARD: 'Standard',
  INTELLIGENT_TIERING: 'Intelligent-Tiering',
  STANDARD_IA: 'Standard-IA',
  GLACIER_IR: 'Glacier Instant Retrieval',
  GLACIER: 'Glacier Flexible Retrieval',
  DEEP_ARCHIVE: 'Glacier Deep Archive',
};
export const StorageCountsSchema = z.record(z.string().min(1), z.number().int().nonnegative());
export type StorageCounts = z.infer<typeof StorageCountsSchema>;
export const MoveObjectSchema = z.object({ from: z.enum(STORAGE_CLASSES), to: z.enum(STORAGE_CLASSES) });
export type MoveObject = z.infer<typeof MoveObjectSchema>;

export function storageCountsOf(props: Readonly<Record<string, unknown>>): StorageCounts | undefined {
  const value = props.objectStorageClasses;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const counts = value as StorageCounts;
  return Object.entries(counts).every(([key, n]) => key.length > 0 && Number.isSafeInteger(n) && n >= 0) ? counts : undefined;
}

export function storageProfileOf(props: Readonly<Record<string, unknown>>): StorageProfile {
  const counts = storageCountsOf(props);
  if (!counts) return 'unknown';
  const occupied = Object.keys(counts).filter((key) => counts[key]! > 0);
  if (occupied.length > 1) return 'mixed';
  if (!occupied.length) return 'empty';
  return STORAGE_CLASSES.find((code) => code === occupied[0]) ?? 'unknown';
}

export function moveProblem(counts: StorageCounts | undefined, move: MoveObject): string | null {
  if (!counts) return 'Object storage classes have not been reported for this bucket.';
  if (move.from === move.to) return 'Choose a different destination class.';
  if (!counts[move.from]) return `The bucket has no objects in ${STORAGE_CLASS_NAMES[move.from]}.`;
  if (counts[move.to] === Number.MAX_SAFE_INTEGER) return 'The destination object count is too large to represent.';
  return null;
}
