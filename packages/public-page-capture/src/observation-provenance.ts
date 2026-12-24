import type { PublicPageCaptureProvenanceV1 } from "@vera/contracts";

/** Internal superset type; version-specific schemas remain the runtime authority. */
type V1 = PublicPageCaptureProvenanceV1;
type Known<T> = { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] };
export type CaptureObservationProvenance = Pick<V1, "recordType" | "identity" | "authorization" | "network" | "change" | "honesty" | "terminal"> & {
  schemaVersion: V1["schemaVersion"] | "public-page-capture-provenance/v2" | "public-page-capture-provenance/v3";
  request: Omit<Known<V1["request"]>, "captureProfileId"> & { captureProfileId: V1["request"]["captureProfileId"] | "vera-public-page-capture-v4" | "vera-public-page-capture-v5" };
  runtime: Omit<Known<V1["runtime"]>, "userAgentProfile" | "viewport" | "deviceScaleFactor"> & {
    userAgentProfile: V1["runtime"]["userAgentProfile"] | "vera-public-page-capture-v4" | "vera-public-page-capture-v5";
    viewport: { width: number; height: number }; deviceScaleFactor: number;
    pageEngine?: { name: string; version: string };
  };
  timing: Omit<Known<V1["timing"]>, "retryBudget"> & { retryBudget: number };
  output: (Omit<Known<NonNullable<V1["output"]>>, "width" | "height"> & { width: number; height: number }) | null;
};
export function observationSchemaVersion(profileVersion: number): CaptureObservationProvenance["schemaVersion"] {
  return profileVersion === 5 ? "public-page-capture-provenance/v3" :
    profileVersion === 4 ? "public-page-capture-provenance/v2" : "public-page-capture-provenance/v1";
}
export function observationProfileName(profileVersion: number): CaptureObservationProvenance["request"]["captureProfileId"] {
  return profileVersion === 5 ? "vera-public-page-capture-v5" :
    profileVersion === 4 ? "vera-public-page-capture-v4" :
    profileVersion === 2 ? "vera-public-page-capture-v2" : "vera-public-page-capture-v1";
}
