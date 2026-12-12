# firefox-addons

Source and update site for my private Firefox add-ons (Mail Checker, ABV Checker).

- `addons/mail-checker/src`, `addons/abv-checker/src`: add-on source.
- `updates.json`: Firefox reads this to find new versions.
- `*.xpi`: add-on files signed by Mozilla.
- `index.html`: install page with the latest version of each add-on.

## Releasing a new version

1. Change the code.
2. Bump the version in `manifest.json` and in `lib/util.js` (`MC.VERSION`). Both must match.
3. Merge to `main`.

The **Sign and publish add-ons** workflow then lints the add-on, signs it with Mozilla
(unlisted), adds `NAME-X.Y.Z.xpi` to the site and lists it in `updates.json`.
Installed copies update themselves within a day.

Batch small fixes into one release. Every version number can be used only once on Mozilla's side.

One-time setup: repository secrets `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, from
https://addons.mozilla.org/developers/addon/api/key/
