export { PluginError } from "./errors.ts";
export { definePlugin, isPlugin, makeKernel } from "./kernel.ts";
export type {
  Contribution,
  ContributionEntry,
  Kernel,
  Plugin,
  PluginContext,
  PluginHandle,
  RequirementState,
} from "./kernel.ts";
export {
  PointName,
  Point,
  Service,
  asKeyType,
  contributionKey,
  kernelHosts,
  KERNEL_HOSTS,
  POINT_CARDINALITIES,
  POINT_TIERS,
} from "./keys.ts";
export { memberAt } from "./points.ts";
export { syncPlugins } from "./sync.ts";

export type {
  PointAbout,
  PointKey,
  PointSeen,
  PointSpec,
  PointReference,
  KernelHost,
  ServiceKey,
} from "./keys.ts";

export {
  bindPluginAuthority,
  contextAuthority,
  DEFAULT_REPLACEMENT_PRIORITY,
  type DeclaredSecret,
  type PluginAuthority,
} from "./authority.ts";
export { type RoleCandidate } from "./roles.ts";
export { Role, type RoleKey, type ServiceSpec, type KernelSpec, type RolePolicy } from "./keys.ts";

export { roleCall } from "./role-call.ts";

export { namespaced, rootPluginName } from "./keys.ts";

export { roleSession, type RoleSession } from "./role-session.ts";

export { ROLE_KINDS } from "./roles.ts";

export { EXTENSION_NAME_PATTERN, LOCAL_POINT_NAME_PATTERN } from "./keys.ts";

export type { ContributionKey, InjectKey } from "./keys.ts";
