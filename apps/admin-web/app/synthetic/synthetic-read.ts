import { adminRead, type ApiResult } from "../lib/server-api";

/**
 * Reads the dataset folder where it is mounted; where it isn't (503), the
 * same fictional calls as the AC Sandbox imported them into the database.
 * Both answer in one shape, and each answer says where it came from.
 */
export async function syntheticRead<T>(
  suffix: string,
  normalize: (raw: unknown) => T,
): Promise<ApiResult<T>> {
  const folder = await adminRead(
    `/v1/admin/conversation/synthetic${suffix}`,
    normalize,
  );
  if (folder.ok || folder.status !== 503) return folder;
  return adminRead(`/v1/admin/conversation/sandbox-calls${suffix}`, normalize);
}
