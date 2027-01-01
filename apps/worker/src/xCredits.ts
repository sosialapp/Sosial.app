/**
 * The hosted service charges credits for posts to X. A self-hosted Sosial
 * posts with your own X app, so nothing is charged here.
 */
export async function chargeXPost(_targetId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  return { ok: true };
}

export async function keepXThreadCharge(_targetId: string, _sent: number): Promise<void> {}
