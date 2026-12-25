/** Where an upload-link file for the regular API lands before it is completed
 *  (POST /api/v1/media/{id}/complete). Keyed by team and id, so complete can
 *  find it without a database row. */
export function apiTempUploadPath(workspaceId: string, id: string): string {
  return `api-temp/${workspaceId}/${id}`;
}
