{
  description = "kb: a repo-native outliner datastore (CLI + browser UI)";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixpkgs-unstable";
    # Keep in step with the `bun2nix` catalog entry in package.json: the CLI
    # writes bun.nix and this input reads it, and the `bun-nix-current`
    # harness holds the two to one release.
    bun2nix = {
      url = "github:nix-community/bun2nix/2.1.2";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };

  outputs =
    {
      self,
      nixpkgs,
      bun2nix,
    }:
    let
      systems = [
        "aarch64-darwin"
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
      kbBun = pkgs: pkgs.callPackage ./nix/bun.nix { };
    in
    {
      packages = forAllSystems (pkgs: {
        kb = pkgs.callPackage ./nix/package.nix {
          bun = kbBun pkgs;
          bun2nix = bun2nix.packages.${pkgs.stdenv.hostPlatform.system}.default;
        };
        default = self.packages.${pkgs.stdenv.hostPlatform.system}.kb;
      });

      checks = forAllSystems (pkgs: {
        inherit (self.packages.${pkgs.stdenv.hostPlatform.system}) kb;
      });

      devShells = forAllSystems (
        pkgs:
        let
          system = pkgs.stdenv.hostPlatform.system;
          # The Android SDK's licence is accepted for these shells alone (`android`
          # and `android-emulator`), and only where androidenv ships its tools
          # (`apps/android/README.md`).
          android =
            nixpkgs.lib.optionalAttrs
              (builtins.elem system [
                "x86_64-linux"
                "aarch64-darwin"
              ])
              (
                (import nixpkgs {
                  inherit system;
                  config = {
                    allowUnfree = true;
                    android_sdk.accept_license = true;
                  };
                }).callPackages
                  ./nix/android-shell.nix
                  { }
              );
        in
        android
        // {
          # `bun` is the one kb runs on everywhere: this shell (so the
          # pre-commit hook), CI, and `packages.kb`'s build. The rest is what
          # the hook and CI call that node_modules does not carry. Nothing kb
          # runs compiles C, so the shell carries no C toolchain: on macOS
          # that is the Apple SDK and clang, most of what a job downloaded.
          default = pkgs.mkShellNoCC {
            packages = [
              (kbBun pkgs)
            ]
            ++ (with pkgs; [
              actionlint
              curl
              git
              jq
              nixfmt
              shellcheck
            ]);
            # Nix sets XDG_DATA_DIRS to the packages' own and puts the host's
            # after them. Where the host set none, the folders that means
            # (XDG Base Directory) went missing, and with them what a host's
            # program reads there: the GSettings schemas, without which
            # Playwright's WebKit loads no page.
            shellHook = ''
              export XDG_DATA_DIRS="$XDG_DATA_DIRS:/usr/local/share:/usr/share"
            '';
          };
        }
      );

      formatter = forAllSystems (pkgs: pkgs.nixfmt);
    };
}
