import * as Schema from "effect/Schema";
import { NonBlankString, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HostDiskSnapshot = Schema.Struct({
  /** Mount point or drive root, such as `/`, `/work`, `/Volumes/External`, or `C:\`. */
  mount: NonBlankString,
  /** Volume label when distinct from the mount path, such as `Samsung T7` or `Windows`. */
  label: Schema.optionalKey(TrimmedNonEmptyString),
  freeBytes: NonNegativeInt,
  totalBytes: NonNegativeInt,
  /** True when T3 Code keeps its data or worktrees on this volume. */
  isT3Storage: Schema.optionalKey(Schema.Boolean),
});
export type HostDiskSnapshot = typeof HostDiskSnapshot.Type;

export const HostResourcesSnapshot = Schema.Struct({
  sampledAt: NonNegativeInt,
  cpuUtilization: Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  cpuCount: NonNegativeInt,
  availableMemoryBytes: NonNegativeInt,
  totalMemoryBytes: NonNegativeInt,
  /** Absent from older servers. */
  diskFreeBytes: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  diskTotalBytes: Schema.optionalKey(Schema.NullOr(NonNegativeInt)),
  /** Mounted local storage volumes on the host; absent from older servers or when unreadable. */
  disks: Schema.optionalKey(Schema.Array(HostDiskSnapshot)),
});
export type HostResourcesSnapshot = typeof HostResourcesSnapshot.Type;
