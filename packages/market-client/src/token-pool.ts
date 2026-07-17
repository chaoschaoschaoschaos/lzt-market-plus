export interface ApiCredential {
  id: string;
  token: string;
  enabled: boolean;
  nextAvailableAt: Date;
  requestCount: number;
  errorCount: number;
}

export class TokenPool {
  constructor(private readonly credentials: ApiCredential[]) {}

  get enabledCount(): number {
    return this.credentials.filter((credential) => credential.enabled).length;
  }

  async acquire(): Promise<ApiCredential> {
    while (true) {
      const enabled = this.credentials.filter((item) => item.enabled);
      if (!enabled.length) throw new Error("No enabled API credentials");

      const now = Date.now();
      const credential = enabled
        .slice()
        .sort((a, b) => a.nextAvailableAt.getTime() - b.nextAvailableAt.getTime())
        .find((item) => item.nextAvailableAt.getTime() <= now);

      if (credential) return credential;

      const nextAt = Math.min(...enabled.map((item) => item.nextAvailableAt.getTime()));
      await sleep(Math.max(25, nextAt - now));
    }
  }

  cooldown(id: string, until: Date): void {
    const credential = this.credentials.find((item) => item.id === id);
    if (credential) credential.nextAvailableAt = until;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
