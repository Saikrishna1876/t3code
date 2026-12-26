# T3 Code Intel Mac fork

## Scope as of 2026-12-26

Sync the latest published stable release from [upstream](https://github.com/pingdotgg/t3code) into [the fork](https://github.com/Saikrishna1876/t3code). The v0.1.18 candidate uses upstream commit `54edf6af83e72fefa86c2977afdd762b9075101c`. Use upstream features. P002, P004 and P006 through P009 are retired. See the [previous fork contract and integration history](https://github.com/Saikrishna1876/t3code/blob/7f5c41acbae71a5f7ae19c4702748a54f40ee095/PATCH.md).

- **P001** Use stock Electron 44.13.3 with the pinned [ANGLE Metal libraries and license](https://github.com/Saikrishna1876/electron-intel-metal-build/releases/tag/angle-metal-159.0.8154.112-1) on Intel macOS. Verify the downloads, including the stock ZIP if Electron’s installer fails. Keep the GPU switches specific to MacBookPro11,5. Before release, verify the signed build loads both libraries and renders WebGL 1 and 2 on the Radeon R9 M370X.
- **P003** Keep the signed Intel release and updater on the fork feed. Verify archive hashes, framework and library UUIDs, signing identity and update metadata. The workflow requires the current fork main SHA even for a signing trial. Never publish a trial.
- **P005** Use GitHub-hosted CI for fork checks. Require green checks and an explicit Greptile 5/5 for the exact head.
- **Upgrade** Existing fork databases have one extra migration at 77. Validate the shifted history, then realign only the migration ledger in a transaction. Leave scheduled tasks and their data in place.
