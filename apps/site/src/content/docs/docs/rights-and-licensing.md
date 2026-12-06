---
title: Rights, Licensing, and Creators
description: Separate license terms from rights holders and track Creator merchant tiers.
---

![Enmesh File Detail Drawer with 3D viewer and rights editor](/screenshots/viewer-3mf.png)

A boolean `"Can Sell Prints"` flag fails in real 3D printing libraries. Clients can own exclusive rights to custom parts, or merchant sales can depend on an active membership.

Enmesh tracks three separate rights fields on files and Virtual Model Sets.

## 1. Workspace Usage Rights (`usageRights`)

| Status | Meaning | Commercial Print Rights |
| :--- | :--- | :---: |
| `owned` | Designed by you or your workspace with full rights | Yes |
| `licensed` | Open commercial license (`CC0` or `CC-BY`) or active merchant tier | Yes |
| `personal_only` | Non-commercial terms (`CC-BY-NC`, Standard Digital File License) | No |
| `third_party_exclusive` | Another client or party holds commercial rights | No |
| `unverified` | Rights have not been reviewed yet | No |

## 2. Rights Holder (`rightsHolder`)

Record who owns the copyright or granted the license (for example `Self`, `OrcaStudio`, or `Client: Acme Robotics`). You can also store an optional Terms URL (`licenseGrantUrl`) and expiration date (`licenseExpiresAt`).

## 3. License Terms (`licenseSpdx`)

Standard SPDX and maker-ecosystem identifiers include `ORIGINAL-OWNED`, `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-NC-4.0`, `ENMESH-COMMERCIAL-MERCHANT`, `THIRD-PARTY-EXCLUSIVE`, `PROPRIETARY-PERSONAL`, and `UNKNOWN`.

## Creator Merchant Memberships

In workspace Creators management, track designers, studios, and clients with a merchant status (`No Merchant`, `Active Merchant Tier`, or `Expired`). Store tier names, renewal dates, and terms URLs.
