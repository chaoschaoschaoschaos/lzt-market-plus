# Security

## Secrets

Never commit LZT API tokens, browser storage exports, cookies, account credentials,
proxy credentials, database dumps, or generated market datasets containing private
information. The extension stores the API token in `chrome.storage.local`; the
source fallback token is intentionally empty.

## Reporting a vulnerability

Open a GitHub security advisory for vulnerabilities that could expose tokens,
account data, purchase codes, or database contents. Do not include real secrets or
personal data in public issues.

## Scope

This project provides market analytics and user-initiated account-management tools.
It does not implement automatic purchases, credential harvesting, access-control
bypass, or rate-limit evasion.


## Network boundaries

The production extension can contact only the declared LZT API, the public Steam
Store storefront endpoint used for game price enrichment, and configured snapshot
CDNs. Steam requests contain country, language and public app IDs only. They do not
include the LZT token, Steam cookies, browser credentials or page contents.

Store results are cached in `chrome.storage.local` and can be removed through the
extension's clear-cache action. Store enrichment is best-effort and can be disabled
with `ENABLE_STEAM_STORE_PRICES`.
