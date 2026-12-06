---
title: Rights, Licensing & Creators
description: Distinguish license terms from who actually holds commercial rights, plus track Creator merchant tiers.
---

![Enmesh File Detail Drawer with Three.js 3D viewer, multi-plate 3MF metadata, and Rights & Licensing editor](/screenshots/viewer-3mf.png)

A simple "Commercial vs. Non-Commercial" toggle breaks down in real 3D printing libraries—for example, when a client owns exclusive commercial rights to a commissioned part, or when you can sell prints of a creator's models only while your Patreon/Tribes merchant tier is active.

Enmesh tracks **three distinct dimensions** on files and Virtual Model Sets:

## 1. Workspace usage rights (`usageRights`)

| Status | Meaning | Commercial Ready? |
| :--- | :--- | :---: |
| **Owned / Original Design** (`owned`) | Designed by you or your workspace; full rights owned | Yes |
| **Commercial License Held** (`licensed`) | Open commercial license (`CC0`/`CC-BY`) or an active merchant license you hold | Yes |
| **Personal Use Only** (`personal_only`) | Non-commercial license (`CC-BY-NC`, Standard Digital File License) | No |
| **Third-Party / Client Exclusive** (`third_party_exclusive`) | Another party or client holds commercial rights — cannot sell prints | No |
| **Unverified** (`unverified`) | Rights have not been reviewed yet | No |

## 2. Rights holder / licensor (`rightsHolder`)

Explicitly records **who owns the copyright or granted the license** (for example: `Self`, `OrcaStudio`, or `Client: Acme Robotics`), alongside optional **License / Terms URL** (`licenseGrantUrl`) and **Expiration Date** (`licenseExpiresAt`).

## 3. License terms (`licenseSpdx`)

Standard SPDX and maker-ecosystem identifiers (`ORIGINAL-OWNED`, `CC0-1.0`, `CC-BY-4.0`, `CC-BY-SA-4.0`, `CC-BY-NC-4.0`, `ENMESH-COMMERCIAL-MERCHANT`, `THIRD-PARTY-EXCLUSIVE`, `PROPRIETARY-PERSONAL`, `UNKNOWN`).

## Creator-level merchant memberships

Under **Settings → Creators & Licensors**, you can track designers, studios, and clients with their **Commercial Membership Status** (`No Merchant`, `Active Merchant Tier`, or `Expired`), tier name, renewal date, and merchant terms URL.
