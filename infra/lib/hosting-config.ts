import { readFileSync } from 'node:fs';

/** Shape of `infra/hosting.config.json`, the single source for the stack and the deploy scripts. */
export interface HostingConfig {
  readonly stackName: string;
  readonly region: string;
  readonly awsProfile: string;
  readonly expectedAccountId: string;
  readonly siteBuildDir: string;
  readonly cloudFront: {
    readonly htmlEdgeTtlSeconds: number;
    readonly hashedAssetsTtlSeconds: number;
  };
  readonly cacheControl: {
    readonly html: string;
    readonly hashedAssets: string;
    readonly otherStatic: string;
  };
  readonly securityHeaders: {
    readonly contentSecurityPolicy: string;
    readonly strictTransportSecurityMaxAgeSeconds: number;
    readonly referrerPolicy: string;
    readonly frameOptions: string;
    readonly permissionsPolicy: string;
    readonly crossOriginOpenerPolicy: string;
    readonly crossOriginResourcePolicy: string;
  };
}

export const hostingConfig: HostingConfig = JSON.parse(
  readFileSync(new URL('../hosting.config.json', import.meta.url), 'utf8'),
) as HostingConfig;
