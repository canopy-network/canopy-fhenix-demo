"""Build stock Canopy and the escrow plugin and transaction signer in this repo."""
import subprocess

from demo import ROOT, build_plugin

UPSTREAM = "https://github.com/canopy-network/canopy.git"
REVISION = "1c37b13eb4658cd6f6857740ac9d069ed48fcbbe"


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    if not (ROOT / ".git").is_dir():
        subprocess.run(["git", "init", "--quiet"], cwd=ROOT, check=True)
    has_revision = subprocess.run(["git", "cat-file", "-e", REVISION + "^{commit}"],
                                  cwd=ROOT, stderr=subprocess.DEVNULL)
    if has_revision.returncode:
        subprocess.run(["git", "fetch", "--depth=1", UPSTREAM, REVISION], cwd=ROOT, check=True)
    subprocess.run(["git", "checkout", "--detach", REVISION], cwd=ROOT, check=True)
    subprocess.run(["make", "build/canopy", "GO_BIN_DIR=."], cwd=ROOT, check=True)
    build_plugin()
    print("Ready. Run npm run canopy here and npm run web in a second terminal.")
