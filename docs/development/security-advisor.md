# TuneTrees Security Advisor

Compare exports from the same Supabase project with the same filters. Keep the
last reviewed export and the new one as separate files outside version control.
Run this after promoting migrations and refreshing the hosted Advisor.

```sh
node scripts/compare-security-advisor.mjs _notes/supabase_security_adviser_warnings.json _notes/current.json
```

To exclude CubeFSRS from both exports, use the following command. It keeps
Storage and project-wide Auth findings, including rows without a schema.

```sh
node scripts/compare-security-advisor.mjs --exclude-cubefsrs _notes/_archive/phase_g_production.json _notes/supabase_security_adviser_warnings.json
```

Keep a copy of the first reviewed post-deployment export at the baseline path
above. If you don't have that local file, substitute your own reviewed export.

The script compares Advisor cache keys, rule names, severity, details and
remediation text. It ignores observation times and row order. New or changed
findings exit nonzero even when the total drops. Review removals too, since
changed filters or rule coverage can hide findings. Keep a new baseline only
after reviewing the differences.

For local verification run `npm run test:rls`, `npm run test:db:sharing`,
`npm run test:db:worker-isolation` and
`npx supabase db advisors --local --type security --level warn`. The local CLI
and hosted dashboard cover different checks. In particular, the local scan
did not report the two authenticated directory functions below.

## December 29 export before Phase G

| Warnings | Scope | Disposition |
| ---: | --- | --- |
| 12 | TuneTrees functions with mutable search paths | Fixed paths and qualified relation names where needed. |
| 18 | Client access to privileged functions | Revoked unnecessary execution or switched to caller privileges. The recursive membership check lives in a private schema. |
| 2 | Authenticated group directory and roster | Retain privileged access to filter Auth accounts. Test membership and nonmember visibility before accepting these warnings. |
| 4 | Two practice cleanup functions, two client roles | Already addressed by the Phase E migration. Verify that the target has received it. |
| 1 | Unconditional sync log policy | Limit authenticated API access to trigger execution. Worker and service policies remain separate. |
| 1 | Public avatar listing | Restrict object selection to the owner's folder. Known public URLs remain public. |
| 32 | Anonymous access across 30 public tables, the sync log and Storage | Recheck after deployment. Nine catalog tables intentionally retain signed-out reads. Review the specific policies in each remaining warning. |
| 10 | CubeFSRS | Separate application sharing the database. Two trigger paths and eight anonymous access findings belong there. |
| 1 | Leaked password protection | Hosted Auth setting. Review project plan and configuration separately. |

## Compatibility and rollout

Migration `20261229120000` preserves the existing sync signatures, columns,
Worker role and owner filters. The browser uses the group directory while
signed in and loads avatars by public URL. Signed-out directory calls now
return permission denied. Keep `tunetrees_private` out of exposed API schemas.

Signed-out requests use `anon`. Guest sessions use `authenticated`. On the 30
tables with formerly public policies, direct authenticated writes now require
an explicit `is_anonymous: false` JWT claim. Guest reads still use existing
visibility filters. The Worker already rejects guest uploads. The restriction
does not change the separate rhythm pattern, goal settings or avatar write
policies.

Follow-up migration `20261230010000` requires the same explicit claim for
avatar listing, uploads, replacements and deletion within the caller's folder.
Public URLs and existing objects remain intact. Older clients may still show
the upload option to guests until they update. Verify that guest uploads fail
and registered uploads succeed before refreshing the hosted baseline.

Supabase documents [anonymous and authenticated roles](https://supabase.com/docs/guides/database/postgres/row-level-security)
and [Storage access policies](https://supabase.com/docs/guides/storage/security/access-control).

Before production promotion, verify on staging with the deployed clients
that a registered user can sync, open a group roster and replace their avatar.
Verify guest catalog reads and signed-out roster denial. Check that any custom
JWT issuer supplies the registered-user claim. Re-export the hosted warnings
and investigate unexpected differences before accepting a new baseline.
