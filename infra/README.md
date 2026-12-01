# DirectorCraft hosting

DirectorCraft is a static single-page app. It is served from a private S3 bucket through one CloudFront distribution, over HTTPS only. The infrastructure is defined in TypeScript with AWS CDK (`infra/lib/site-stack.ts`). Deploys run through one command.

Live URL: https://d12234adrvwf8o.cloudfront.net (CloudFront-provided hostname; no custom domain).

## Commands

| Command | What it does |
| --- | --- |
| `pnpm run deploy` | Build, validate, deploy the stack, publish the assets, verify the live site, export the manifest. Add `-- --e2e` to run the browser suite against the live URL at the end. |
| `pnpm run infra:diff` | Template-level diff against the deployed stack. Creates nothing in AWS. |
| `pnpm run infra:synth` | Synthesize the CDK app into `infra/cdk.out`. |
| `pnpm run verify:live` | Verify the live site and re-export the manifest, without deploying. |

`pnpm deploy` without `run` invokes pnpm's built-in deploy command, so use `pnpm run deploy` or `npm run deploy`.

Credentials come only from the AWS CLI profile named in `infra/hosting.config.json` (`<profile>`). The profile must resolve to the account in `expectedAccountId`, and the deploy stops if it does not. Override the profile with `DC_AWS_PROFILE` only when you mean to.

## What one deploy does

1. **Build.** `pnpm build` produces `apps/host/dist`.
2. **Validate.** `infra/deploy/validate-site.mjs` checks the output before anything is uploaded. It requires exactly one module script, no inline scripts or event handlers (the CSP forbids them), no external references, no source maps, no dot-files, content-hashed names under `assets/`, a GLB under 3 MB, no credential-shaped strings, and no AWS account ID.
3. **Deploy infrastructure.** `cdk synth` writes the template, then `aws cloudformation deploy` applies it. The call is idempotent.
4. **Publish.** `infra/deploy/publish.mjs` compares each file's SHA-256 with the stored object. It uploads only changes, hashed assets first and `index.html` last. It invalidates only the changed non-hashed paths, which today means `/index.html`. It waits for the invalidation to finish, then removes hashed assets that the live HTML no longer references. With no changes it uploads nothing and invalidates nothing.
5. **Verify live.** `infra/deploy/verify-live.mjs` runs 15 checks against the public URL. It confirms the served HTML and every asset are byte-identical to the build, checks the security headers and cache policy, and tests direct navigation, the 404 behaviour for a missing asset, the HTTP-to-HTTPS redirect, and compression.
6. **Manifest.** `infra/out/deployment-manifest.json` is written from CloudFormation and the synthesized template (see below).

## Resources

| Logical resource | Type | Purpose |
| --- | --- | --- |
| `SiteBucket` | `AWS::S3::Bucket` (us-east-2) | Private site origin. Block Public Access on, SSE-S3, ACLs disabled, TLS required, versioning with 30-day retention of old versions. Retained on stack deletion. |
| `SiteBucketPolicy` | `AWS::S3::BucketPolicy` | Allows `GetObject` and `ListBucket` only for this distribution, through its OAC. Denies non-TLS access. |
| `SiteDistributionOrigin1S3OriginAccessControl` | `AWS::CloudFront::OriginAccessControl` | SigV4 signing for the S3 origin. |
| `SiteDistribution` | `AWS::CloudFront::Distribution` | HTTPS only, HTTP/2 and HTTP/3, compression, price class 100 (North America and Europe edges), no access logs. |
| `SpaRewrite` | `AWS::CloudFront::Function` | Serves `index.html` for client-side routes (paths whose last segment has no extension). Files pass through, so a missing file returns 404. |
| `HtmlCache` | `AWS::CloudFront::CachePolicy` | HTML: 300 s edge TTL. Browsers always revalidate. |
| `HashedAssetsCache` | `AWS::CloudFront::CachePolicy` | `/assets/*`: one-year TTL, immutable. |
| `SecurityHeaders` | `AWS::CloudFront::ResponseHeadersPolicy` | Security headers and CSP on every response (table below). |

The template has no compute, no IAM roles, no load balancers, no NAT, no logging, and no DNS. The CloudFront Function is the only code that runs at the edge.

### Security headers

| Header | Value |
| --- | --- |
| `Content-Security-Policy` | `default-src 'self'`; `script-src 'self'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `connect-src 'self' blob:`; `media-src 'self' blob:`; `worker-src 'self' blob:`; `object-src 'none'`; `base-uri 'none'`; `form-action 'self'`; `frame-ancestors 'none'`; `upgrade-insecure-requests` |
| `Strict-Transport-Security` | `max-age=31536000` (no `includeSubDomains`, no `preload`: this is a `cloudfront.net` host, and those directives would reach beyond this site) |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, USB, and sensors all denied |
| `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` | `same-origin` |

`style-src` needs `'unsafe-inline'` because React and the app's `<style>` element insert inline styles. The bundle has no `eval`, and the live console check recorded no CSP violations.

## Decisions and evidence

**Region: us-east-2.** A service control policy on the account denies `cloudformation:DescribeStacks`, `ListStacks`, and `ValidateTemplate` in us-east-1 (and in us-west-2). The same calls succeed in us-east-2. Other projects in this account are named for Ohio ("WOM Ohio", "DARKMATTER Ohio"), so the stack goes there too. CloudFront is global, so the region only affects the bucket.

**No `cdk deploy`, no bootstrap.** The account has no CDK bootstrap stack. The default bootstrap creates a CloudFormation execution role with administrator access, plus deploy and file-publishing roles. Creating them is a permission change this run did not get approval for. The stack ships no assets, so `aws cloudformation deploy` can apply the synthesized template with the caller's own credentials. `infra/bin/app.ts` uses `CliCredentialsStackSynthesizer`. Read-only diffs use `cdk diff --method template`. If you later approve bootstrapping, `cdk deploy` can replace the CloudFormation step.

**CloudFront flat-rate Free plan: not applied.** The Free plan is real. It costs $0 a month with no overage charges, and it covers 1 million requests and 100 GB a month, with at most three Free plans per account. It cannot be used here for these reasons:
- The AWS CDK typings (aws-cdk-lib 2.278.0) for CloudFront, CloudFront origins, and WAFv2 expose no pricing-plan property, so CloudFormation cannot subscribe a distribution.
- Subscribing needs the PricingPlanManager API. The account's service control policy explicitly denies `pricingplanmanager:ListSubscriptions`, so this role cannot use that API. Nothing was attempted against it.
- A plan requires an AWS WAF web ACL in us-east-1, where CloudFormation is denied and where an unattached web ACL would bill on its own.
- The limit of three Free plans per account cannot be raised. Other projects in this account would share it.

Pay-as-you-go pricing is used. Costs are below.

**Route 53, certificates, and domains: not used.** The site uses the CloudFront hostname, as the brief required. With CloudFront's default certificate the minimum TLS version is TLSv1, which the live distribution reports, and it cannot be raised. A custom domain later needs an ACM certificate in us-east-1 and a DNS change.

## Caching

| Path | Edge TTL | Browser | Origin `Cache-Control` |
| --- | --- | --- | --- |
| `/`, `/index.html`, client routes | 300 s | must revalidate | `public, max-age=0, s-maxage=300, must-revalidate` |
| `/assets/*` (content-hashed) | 1 year | immutable | `public, max-age=31536000, immutable` |
| Other top-level files | none | must revalidate | `public, max-age=0, must-revalidate` |

The cache key contains only the content encoding (gzip or brotli). Query strings, headers, and cookies are not part of the key, so `/?fixture=1` shares the cached `index.html`. Edge TTLs are read from `infra/hosting.config.json`, and a test checks that the origin headers agree with them.

## Costs

Rates are from the AWS Price List API (read-only), queried on 2026-11-29.

| Item | Rate |
| --- | --- |
| S3 Standard storage, us-east-2 | $0.023 per GB-month |
| S3 PUT, COPY, POST, LIST | $0.005 per 1,000 |
| S3 GET and other requests | $0.004 per 10,000 |
| S3 to CloudFront transfer | free (AWS S3 pricing page: data transferred out to CloudFront) |
| CloudFront data transfer out, US and EU, first 10 TB | $0.085 per GB |
| CloudFront HTTP requests, US | $0.0075 per 10,000 |
| CloudFront HTTPS requests, US / EU | $0.01 / $0.012 per 10,000 |
| CloudFront invalidations | first 1,000 URLs per month free, then $0.005 per URL |
| Route 53, ACM, WAF, CloudWatch logs, Lambda, NAT, load balancers | not used |

**Recurring fixed cost: $0.00 per month.** Nothing in the stack bills while idle. Storage is 2.08 MB, which costs about $0.00005 a month, and retained old versions add little.

**Variable cost.** A full page load transfers about 1 MB (the 1.48 MB script compresses; the 586 KB model does not) and makes about 6 requests. The estimates below assume that and US edge rates. Real traffic will differ.

| Full page loads per month | Data transfer | Requests | Estimated total |
| --- | --- | --- | --- |
| 1,000 | $0.09 | $0.01 | about $0.10 |
| 10,000 | $0.85 | $0.06 | about $0.91 |
| 100,000 | $8.50 | $0.60 | about $9.10 |

These estimates exclude any free allowance. I did not verify CloudFront's current always-free allowance, so the real bill could be lower.

**Actual, measured on 2026-11-29.**
- S3 bucket: 4 objects, 2,077,734 bytes.
- CloudFront, last 24 hours (CloudWatch, `AWS/CloudFront`): 174 requests and 26,558,674 bytes. That is this session's verification traffic: the browser suite, the live checks, and the CSP probe. At the rates above it comes to about $0.002.
- Cost Explorer, account-wide, 2026-11-28 to 2026-11-29: about $0.00 (values of −$0.000000001 and −$0.0000000015, floating-point residue). Billing data lags by up to 24 hours, so this is an early reading. It also covers the other projects in the account.

## AWSCraft integration

`deployment-manifest.json` (schema `directorcraft.deployment-manifest/v1`) records the deployed stack: the stack, its status and outputs, each resource's logical ID, AWS type, physical ID, ARN where AWS reports one, region (`global` for CloudFront), status, and settings taken from the template. It also records every dependency edge from the template (`Ref`, `Fn::GetAtt`, `DependsOn`), plus the build's file hashes. The file contains the account ID and resource identifiers, so it is ignored by git and stays on this machine.

AWSCraft reads it through `packages/domain-aws/src/deployment.ts`. The mapper is pure: `deploymentScene(manifest)` returns entities and edges that use the existing ontology. The S3 bucket becomes an `s3-bucket` entity with an `in` edge to its region (never a subnet edge). The distribution becomes a `cloudfront-distribution` entity, which is the one new archetype, with a `serves` edge to each bucket the template references. OAC, cache policies, and the rewrite function stay in the manifest as supporting configuration. The browser does not yet draw this scene. Publishing the identifiers in the public bundle is a decision for you.

## Residual risks and limits

- **Default certificate.** The minimum is TLSv1 and cannot be raised. Modern browsers still negotiate TLS 1.2 or 1.3.
- **Price class 100.** Viewers outside North America and Europe are served from those edges, with more latency. Changing the price class is a deliberate cost decision.
- **Bundle references Draco decoder path.** `www.gstatic.com` appears in the bundle as drei's default decoder path. The bundled model is not compressed, so the browser never requests it. The validator treats it as a warning, and the live console check recorded no request to it.
- **No request logs.** Access logging is off. Add it when you need it, because it adds S3 storage and CloudWatch cost.
- **Stack protection.** Termination protection is on. The site bucket is retained on stack deletion.
- **Session expiry.** The `aws login` session can expire during a long deploy. Rerun the deploy; it is idempotent.

## Rollback and teardown

- **Roll back content.** Check out a previous commit and run `pnpm run deploy`. Rebuilding the same commit produces the same files, so a redeploy changes nothing that is already live. Old object versions stay in the bucket for 30 days and can be restored by version.
- **Tear down.** Not run, and not part of the workflow. Disable termination protection, delete the stack, then empty and delete the retained bucket by hand. Deleting the bucket removes the site.
