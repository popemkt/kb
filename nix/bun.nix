# The Bun release kb runs on everywhere: the dev shell (so the pre-commit
# hook and CI) and `packages.kb`, its build and its runtime.
#
# nixpkgs' recipe with the release named here, because nixpkgs follows Bun's
# releases by weeks. When its `bun` reaches this version, delete this file and
# take `pkgs.bun`. To move: the version, and each archive's `sha256` from the
# GitHub release, through `nix hash convert --hash-algo sha256 --to sri`.
# Whoever installs kb's compiled archive pins this version too, by hand: the
# dotfiles do (popemkt/mac-backup, pkgs/kb/bun.nix), and take no new kb until
# theirs has moved.
{
  bun,
  fetchurl,
  stdenvNoCC,
}:

bun.overrideAttrs (
  finalAttrs: previousAttrs:
  let
    archive =
      platform: hash:
      fetchurl {
        url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-${platform}.zip";
        inherit hash;
      };
  in
  {
    version = "1.5.0";
    src = finalAttrs.passthru.sources.${stdenvNoCC.hostPlatform.system};
    passthru = previousAttrs.passthru // {
      sources = {
        aarch64-darwin = archive "darwin-aarch64" "sha256-8ZTCyXwYzzseVbW+hrzG8x2PthThltomaYbfRAJ+bmc=";
        aarch64-linux = archive "linux-aarch64" "sha256-JPAjC8twdHz0iSAZeiK6TgV9Z2NjgaOnZLanf3Bi8Vk=";
        x86_64-linux = archive "linux-x64-baseline" "sha256-leV+7L4V1FcLA1O60Onu4zZWyKTlM67oZ3ga2+LacB0=";
      };
    };
  }
)
