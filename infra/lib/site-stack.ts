import { CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps } from 'aws-cdk-lib';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';
import { hostingConfig } from './hosting-config.ts';

/**
 * DirectorCraft static site: a private S3 bucket that only the CloudFront distribution can read (Origin Access Control),
 * HTTPS only, security headers on every response, and cache policies split by content type.
 * Everything is read from infra/hosting.config.json so the deploy scripts and this stack agree on the same values.
 */
export class SiteStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    const cfg = hostingConfig;

    // Private origin. Public access is blocked, there is no website endpoint, ACLs are disabled, and plain HTTP is refused.
    const siteBucket = new s3.Bucket(this, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      // Versioning keeps superseded objects for 30 days, so an accidental overwrite or delete can be recovered.
      versioned: true,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(30), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'DirectorCraft: security headers and content security policy on every response',
      securityHeadersBehavior: {
        strictTransportSecurity: {
          accessControlMaxAge: Duration.seconds(cfg.securityHeaders.strictTransportSecurityMaxAgeSeconds),
          includeSubdomains: false,
          preload: false,
          override: true,
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        contentSecurityPolicy: { contentSecurityPolicy: cfg.securityHeaders.contentSecurityPolicy, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'Permissions-Policy', value: cfg.securityHeaders.permissionsPolicy, override: true },
          { header: 'Cross-Origin-Opener-Policy', value: cfg.securityHeaders.crossOriginOpenerPolicy, override: true },
          { header: 'Cross-Origin-Resource-Policy', value: cfg.securityHeaders.crossOriginResourcePolicy, override: true },
        ],
      },
      removeHeaders: ['Server'],
    });

    // Cache keys ignore query strings, headers and cookies. Both policies accept gzip and brotli, so compressed copies are cached.
    const sharedCacheKey = {
      enableAcceptEncodingBrotli: true,
      enableAcceptEncodingGzip: true,
      queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
      headerBehavior: cloudfront.CacheHeaderBehavior.none(),
      cookieBehavior: cloudfront.CacheCookieBehavior.none(),
    };
    // HTML is short-lived at the edge. Each deploy invalidates /index.html, and the browser always revalidates.
    const htmlCache = new cloudfront.CachePolicy(this, 'HtmlCache', {
      comment: 'DirectorCraft HTML and client routes: short edge TTL, invalidated on deploy',
      minTtl: Duration.seconds(0),
      defaultTtl: Duration.seconds(cfg.cloudFront.htmlEdgeTtlSeconds),
      maxTtl: Duration.seconds(cfg.cloudFront.htmlEdgeTtlSeconds),
      ...sharedCacheKey,
    });
    // Content-hashed assets get a new name whenever their bytes change, so they can be cached for a year.
    const assetsCache = new cloudfront.CachePolicy(this, 'HashedAssetsCache', {
      comment: 'DirectorCraft content-hashed assets: immutable, cached for one year',
      minTtl: Duration.days(1),
      defaultTtl: Duration.seconds(cfg.cloudFront.hashedAssetsTtlSeconds),
      maxTtl: Duration.seconds(cfg.cloudFront.hashedAssetsTtlSeconds),
      ...sharedCacheKey,
    });

    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      comment: 'Answer client-side routes with the application shell; files pass through',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromFile({ filePath: fileURLToPath(new URL('./spa-rewrite.js', import.meta.url)) }),
    });

    const origin = origins.S3BucketOrigin.withOriginAccessControl(siteBucket);

    const distribution = new cloudfront.Distribution(this, 'SiteDistribution', {
      comment: 'DirectorCraft static site (private S3 origin through Origin Access Control)',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      enableIpv6: true,
      enableLogging: false,
      defaultBehavior: {
        origin,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
        cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD_OPTIONS,
        compress: true,
        cachePolicy: htmlCache,
        responseHeadersPolicy: securityHeaders,
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        'assets/*': {
          origin,
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD_OPTIONS,
          cachedMethods: cloudfront.CachedMethods.CACHE_GET_HEAD_OPTIONS,
          compress: true,
          cachePolicy: assetsCache,
          responseHeadersPolicy: securityHeaders,
        },
      },
    });

    // With ListBucket granted to this distribution only, a missing asset returns 404. Without it, S3 answers 403.
    siteBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'AllowThisDistributionToListForNotFound',
        actions: ['s3:ListBucket'],
        resources: [siteBucket.bucketArn],
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        conditions: { StringEquals: { 'AWS:SourceArn': distribution.distributionArn } },
      }),
    );

    new CfnOutput(this, 'SiteUrl', { value: `https://${distribution.distributionDomainName}`, description: 'Public HTTPS URL of the site' });
    new CfnOutput(this, 'DistributionId', { value: distribution.distributionId });
    new CfnOutput(this, 'DistributionArn', { value: distribution.distributionArn });
    new CfnOutput(this, 'DistributionDomainName', { value: distribution.distributionDomainName });
    new CfnOutput(this, 'BucketName', { value: siteBucket.bucketName });
    new CfnOutput(this, 'BucketArn', { value: siteBucket.bucketArn });
    new CfnOutput(this, 'SpaRewriteFunctionArn', { value: spaRewrite.functionArn });

    Tags.of(this).add('Project', 'DirectorCraft');
    Tags.of(this).add('ManagedBy', 'cdk');
  }
}
