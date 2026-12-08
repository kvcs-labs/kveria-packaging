{
  description = "Kveria multi-platform packaging development environment and overlays";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            actionlint
            bun
            codeql
            git
            jq
            just
            lefthook
            nodejs_26
          ];
          shellHook = ''
            echo "Kveria packaging dev shell: bun $(bun --version), node $(node --version)"
          '';
        };
      });

      overlays.default = final: prev: {
        kveria-packaging-env = final.symlinkJoin {
          name = "kveria-packaging-env";
          paths = with final; [
            bun
            just
            nodejs_26
          ];
        };
      };

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
